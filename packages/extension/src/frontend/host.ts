import type { Backend } from "./rpc-client";

export function workspaceKey(cwd: string) {
  const path = cwd.trim();
  if (/^(?:[a-z]:[\\/]|\\\\)/i.test(path))
    return path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  return path.replace(/\/+$/, "") || path;
}

export type Project = { cwd: string; name: string };

export type Destination = {
  meetingId?: string;
  projectCwd?: string;
  newMeeting?: boolean;
  presetId?: string;
  initialPrompt?: string;
  mic?: boolean;
  keepAudio?: boolean;
  view?: "hub" | "workspace" | "report";
  pageId?: string;
};

export type HostApi = {
  signal: AbortSignal;
  hostTarget?: "desktop" | "web";
  backend: Backend;
  storage: {
    get(): Promise<Record<string, unknown>>;
    onChange(fn: (s: Record<string, unknown>) => void): () => void;
  };
  assets: {
    url?: (path: string) => string | Promise<string>;
    readDataUrl?: (
      path: string,
    ) => Promise<{ dataUrl: string; mimeType: string }>;
  };
  locale?: string;
  colorScheme?: string;
  onLocaleChange?: (fn: (s: string) => void) => () => void;
  onColorSchemeChange?: (fn: (s: string) => void) => () => void;
};

export type Surface = {
  initial?: Destination;
  projects?: () => Project[];
  close?: () => void;
  scrollContainer?: "self" | "host" | "auto";
};

const reportedLocale = new WeakMap<HostApi, string>();

export function listenAppearance(
  api: HostApi,
  doc: Document,
  update: (locale: string, scheme: string) => void,
) {
  const html = doc.documentElement;
  const media = doc.defaultView?.matchMedia?.("(prefers-color-scheme: dark)");
  let locale = reportedLocale.get(api) ?? api.locale;
  let scheme = api.colorScheme;

  const apply = () => {
    const themeAttr = html.getAttribute("data-theme");
    const cssScheme = doc.body ? doc.defaultView?.getComputedStyle(doc.body).colorScheme : undefined;
    const native =
      doc.body?.hasAttribute("data-ds-dark-theme")
        ? "dark"
        : themeAttr === "dark" || themeAttr === "light"
          ? themeAttr
          : html.classList.contains("dark")
            ? "dark"
            : html.classList.contains("light")
              ? "light"
              : cssScheme === "light" || cssScheme === "dark"
                ? cssScheme
                : media?.matches
                  ? "dark"
                  : "light";
    update(locale || html.lang || "en", scheme || native);
  };

  const obs = new MutationObserver(apply);
  obs.observe(html, {
    attributes: true,
    attributeFilter: ["lang", "class", "style", "data-theme"],
  });
  if (doc.body) {
    obs.observe(doc.body, {
      attributes: true,
      attributeFilter: ["data-ds-dark-theme", "class", "style"],
    });
  }
  media?.addEventListener("change", apply);
  const offLocale = api.onLocaleChange?.((s) => {
    reportedLocale.set(api, s);
    locale = s;
    apply();
  });
  const offScheme = api.onColorSchemeChange?.((s) => {
    scheme = s;
    apply();
  });
  apply();
  return () => {
    obs.disconnect();
    offLocale?.();
    offScheme?.();
    media?.removeEventListener("change", apply);
  };
}
