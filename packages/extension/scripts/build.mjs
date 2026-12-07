import { build, transform } from "esbuild";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import postcss from "postcss";
import prefix from "postcss-prefix-selector";

const backendOnly = process.argv.includes("--backend-only");

async function buildBackend(output) {
  await mkdir(output + "/backend", { recursive: true });
  await build({
    entryPoints: ["src/backend/index.mjs"],
    outfile: output + "/backend/index.mjs",
    format: "esm",
    platform: "node",
    target: "node22",
    bundle: true,
    minify: true,
    external: ["node:*"],
  });
}

async function buildFrontend(output) {
  const rawCss = await readFile("src/frontend/style.css", "utf8");
  const root = ".museion-ext-root";
  const scoped = await postcss([
    prefix({
      prefix: root,
      transform(_prefix, selector, prefixed) {
        if (selector.startsWith(root)) return selector;
        if (/^(?:html|body|:root)\b/.test(selector)) {
          return selector.replace(/^(?:html|body|:root)/, root);
        }
        if (selector.startsWith("[data-theme")) return root + selector;
        if (selector.startsWith("@")) return selector;
        return prefixed;
      },
    }),
    {
      postcssPlugin: "museion-container-responsive",
      OnceExit(cssRoot) {
        cssRoot.walkAtRules("media", (atRule) => {
          const match = atRule.params.match(
            /^(?:screen\s+and\s+)?\(\s*max-width\s*:\s*([^)]+)\)$/i,
          );
          if (match) {
            atRule.name = "container";
            atRule.params = `(max-width: ${match[1].trim()})`;
          }
        });
        cssRoot.walkDecls((decl) => {
          if (decl.value.includes("vw") && !decl.value.includes("100vw")) {
            decl.value = decl.value.replace(/(\d(?:\.\d+)?|\.\d+)vw\b/g, "$1cqw");
          }
        });
      },
    },
  ]).process(rawCss, { from: undefined });

  const css = (await transform(scoped.css, { loader: "css", minify: true })).code;
  const widgetCss = (
    await transform(await readFile("src/entries/widget.css", "utf8"), {
      loader: "css",
      minify: true,
    })
  ).code;
  const desktopCss = (
    await transform(await readFile("src/entries/desktop.css", "utf8"), {
      loader: "css",
      minify: true,
    })
  ).code;
  const commandCss = (
    await transform(await readFile("src/entries/composer.css", "utf8"), {
      loader: "css",
      minify: true,
    })
  ).code;

  for (const target of ["page", "widget", "web", "desktop"]) {
    const dir = output + "/" + target;
    const isDesktop = target === "desktop";
    await mkdir(dir, { recursive: true });
    await build({
      entryPoints: ["src/entries/" + target + ".tsx"],
      outfile: dir + (isDesktop ? "/index.js" : "/index.mjs"),
      format: isDesktop ? "iife" : "esm",
      platform: "browser",
      target: "es2022",
      bundle: true,
      minify: true,
      charset: "utf8",
      define: {
        "process.env.NODE_ENV": JSON.stringify("production"),
        __MUSEION_CSS__: JSON.stringify(css),
      },
      plugins:
        target === "web"
          ? [
              {
                name: "shared-page",
                setup(b) {
                  b.onResolve({ filter: /^\.\/page$/ }, () => ({
                    path: "../page/index.mjs",
                    external: true,
                  }));
                },
              },
            ]
          : [],
    });

    const styleBody =
      target === "widget"
        ? widgetCss
        : target === "desktop"
          ? desktopCss + commandCss
          : target === "web"
            ? css + commandCss
            : css;
    await writeFile(dir + "/style.css", styleBody);
  }
}

const stage = "dist.staging";
await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });
await buildBackend(stage);
if (!backendOnly) {
  await buildFrontend(stage);
  await cp("manifest.json", stage + "/manifest.json");
  await cp("assets", stage + "/assets", { recursive: true });
}
await rm("dist", { recursive: true, force: true });
await rename(stage, "dist");
console.log("Built dist/ cleanly.");
