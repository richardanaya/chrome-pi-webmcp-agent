import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const outDir = path.join(rootDir, "extension", "dist");

fs.mkdirSync(outDir, { recursive: true });

// Minimal browser shims for optional Node-only imports that third-party SDKs
// (like openai / @google/genai / @anthropic-ai/sdk) reference behind runtime guards.
const nodeShimPlugin = {
  name: "chrome-ext-node-shims",
  setup(build) {
    const emptyStub = path.join(rootDir, "scripts", "empty-node-shim.mjs");
    const nodeBuiltins = new Set([
      "fs",
      "node:fs",
      "fs/promises",
      "node:fs/promises",
      "path",
      "node:path",
      "os",
      "node:os",
      "http",
      "node:http",
      "https",
      "node:https",
      "net",
      "node:net",
      "tls",
      "node:tls",
      "dns",
      "node:dns",
      "zlib",
      "node:zlib",
      "stream",
      "node:stream",
      "stream/web",
      "node:stream/web",
      "child_process",
      "node:child_process",
      "worker_threads",
      "node:worker_threads",
      "url",
      "node:url",
      "util",
      "node:util",
      "crypto",
      "node:crypto",
      "http-proxy-agent",
      "https-proxy-agent",
      "proxy-agent",
      "undici",
    ]);

    build.onResolve({ filter: /.*/ }, (args) => {
      if (nodeBuiltins.has(args.path)) {
        return { path: emptyStub };
      }
      return null;
    });
  },
};

const result = await Bun.build({
  entrypoints: [path.join(rootDir, "src", "pi-runtime.js")],
  outdir: outDir,
  naming: "pi-runtime.bundle.js",
  target: "browser",
  format: "esm",
  minify: true,
  sourcemap: "none",
  plugins: [nodeShimPlugin],
  define: {
    "process.env.NODE_ENV": '"production"',
  },
});

if (!result.success) {
  console.error("Build failed:");
  for (const log of result.logs) {
    console.error(log);
  }
  process.exit(1);
}

for (const output of result.outputs) {
  const kb = (output.size / 1024).toFixed(1);
  console.log(`Built ${path.relative(rootDir, output.path)} (${kb} KiB)`);
}
