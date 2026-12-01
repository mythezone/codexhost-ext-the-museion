import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { writeZip } from "../src/backend/zip.ts";

const digest = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");

const out = "dist-release";
const members = new Map();

async function walk(relative = "") {
  for (const name of (await readdir(path.join("dist", relative))).sort()) {
    if (
      name.startsWith(".") ||
      name === "__MACOSX" ||
      name === "Thumbs.db" ||
      name === "desktop.ini"
    )
      continue;
    const key = path.posix.join(relative, name);
    const file = path.join("dist", key);
    const info = await lstat(file);
    if (info.isDirectory()) await walk(key);
    else if (info.isFile()) members.set(key, await readFile(file));
    else throw Error("Unexpected release file: " + key);
  }
}

await walk();
const manifestBytes = members.get("manifest.json");
if (!manifestBytes) throw Error("Missing dist/manifest.json");
const manifest = JSON.parse(manifestBytes.toString("utf8"));

const declared = [
  manifest.page?.entry,
  manifest.page?.style,
  manifest.widget?.entry,
  manifest.widget?.style,
  manifest.web?.entry,
  manifest.web?.style,
  manifest.desktop?.script,
  manifest.desktop?.style,
  manifest.backend?.entry,
  manifest.icon,
  ...(manifest.screenshots || []),
].filter(Boolean);

for (const member of declared) {
  if (!members.has(member)) {
    throw Error("Missing " + member + ". Run npm run build before packing.");
  }
}

const zipName = manifest.id + ".zip";
const files = new Map([[zipName, writeZip(members)]]);
if (manifest.icon) {
  files.set(path.basename(manifest.icon), members.get(manifest.icon));
}
for (const shot of manifest.screenshots || []) {
  files.set(path.basename(shot), members.get(shot));
}
files.set(
  "sources-" + manifest.id + ".json",
  Buffer.from(
    JSON.stringify(
      {
        id: manifest.id,
        repository: manifest.repository,
        trustTier: "community",
        asset: zipName,
      },
      null,
      2,
    ) + "\n",
  ),
);

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const [name, bytes] of files) {
  await writeFile(path.join(out, name), bytes);
}
await writeFile(
  path.join(out, "SHA256SUMS.txt"),
  [...files].map(([name, b]) => digest(b) + "  " + name).join("\n") + "\n",
);
console.log(
  zipName +
    " (" +
    files.get(zipName).length +
    " bytes, " +
    members.size +
    " members)",
);
