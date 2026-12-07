import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const extensionDir = path.join(rootDir, "extension");
const siteDir = path.join(rootDir, "site");
const downloadDir = path.join(siteDir, "download");

const manifest = JSON.parse(fs.readFileSync(path.join(extensionDir, "manifest.json"), "utf8"));
const version = String(manifest.version || "0.0.0").trim();
const zipName = "pi-webmcp-agent-extension.zip";
const zipPath = path.join(downloadDir, zipName);
const versionedZipName = `pi-webmcp-agent-extension-v${version}.zip`;
const versionedZipPath = path.join(downloadDir, versionedZipName);

if (!fs.existsSync(path.join(extensionDir, "dist", "pi-runtime.bundle.js"))) {
  console.error("Missing extension/dist/pi-runtime.bundle.js — run the build first.");
  process.exit(1);
}

fs.mkdirSync(downloadDir, { recursive: true });
for (const stale of [zipPath, versionedZipPath]) {
  if (fs.existsSync(stale)) fs.rmSync(stale);
}

const zip = spawnSync("zip", ["-r", "-q", "-X", zipPath, "."], {
  cwd: extensionDir,
  encoding: "utf8",
});
if (zip.status !== 0) {
  console.error(zip.stderr || "zip failed");
  process.exit(zip.status || 1);
}
fs.copyFileSync(zipPath, versionedZipPath);

const bytes = fs.readFileSync(zipPath);
const sha256 = createHash("sha256").update(bytes).digest("hex");
const metadata = {
  name: manifest.name,
  version,
  filename: zipName,
  versionedFilename: versionedZipName,
  sizeBytes: bytes.length,
  sha256,
  builtAt: new Date().toISOString(),
  source: process.env.GITHUB_REPOSITORY || "richardanaya/chrome-pi-webmcp-agent",
  manifestVersion: manifest.manifest_version,
};

fs.writeFileSync(
  path.join(downloadDir, "latest.json"),
  `${JSON.stringify(metadata, null, 2)}\n`,
  "utf8"
);

console.log(`Packaged ${zipName} (v${version}, ${(bytes.length / 1024).toFixed(1)} KiB)`);
console.log(`SHA-256 ${sha256}`);
