import { build } from "esbuild";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { stageHarnessPackages } from "./build/harness-packager.mjs";

const outdir = "dist";

await mkdir(outdir, { recursive: true });
const entryPoints = {
  cli: "src/cli.ts",
  core: "src/index.ts",
  copilotHarness: "harnesses/copilot/src/copilot-harness.ts",
  copilotInstaller: "src/installers/copilot-installer.ts",
  copilotHook: "harnesses/copilot/src/hook-handler.ts",
  opencodeHarness: "harnesses/opencode/src/opencode-harness.ts",
  opencodeInstaller: "src/installers/opencode-installer.ts"
};

await build({
  entryPoints,
  outdir,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: true,
  external: ["@github/copilot-sdk", "@opencode-ai/sdk"],
  logLevel: "info"
});

await stageHarnessPackages({ workspaceRoot: process.cwd(), outputRoot: outdir });

const collectFiles = async (root) => {
  const files = [];

  for (const entry of await readdir(root, { withFileTypes: true })) {
    const absolute = path.join(root, entry.name);

    if (entry.isDirectory()) {
      files.push(...(await collectFiles(absolute)));
    } else {
      files.push(absolute);
    }
  }

  return files;
};

const files = [
  ...(await readdir(outdir))
    .filter((name) => name.endsWith(".js"))
    .map((name) => path.join(outdir, name)),
  ...(await collectFiles(path.join(outdir, "harnesses")))
].sort();
const payloadOutputDigests = {};

for (const file of files) {
  payloadOutputDigests[`dist/${path.relative(outdir, file).split(path.sep).join("/")}`] =
    createHash("sha256")
      .update(await readFile(file))
      .digest("hex");
}

const semanticEntries = Object.fromEntries(
  Object.keys(entryPoints).map((key) => {
    const output = `dist/${key}.js`;

    return [
      key,
      {
        path: output,
        digest: payloadOutputDigests[output],
        allowedHostExternals: key.startsWith("copilot")
          ? ["@github/copilot-sdk"]
          : key.startsWith("opencode")
            ? ["@opencode-ai/sdk"]
            : []
      }
    ];
  })
);
const sourceFiles = [];

for (const root of [
  "src",
  "harnesses/copilot/src",
  "harnesses/opencode/src",
  "harnesses/copilot/package",
  "harnesses/opencode/package",
  "shared"
]) {
  for (const entry of await readdir(root, { recursive: true })) {
    if (/\.(?:json|md|mjs|ts)$/u.test(entry) && !entry.includes(".test.")) {
      sourceFiles.push(path.join(root, entry));
    }
  }
}

sourceFiles.sort();
const sourceHash = createHash("sha256");

for (const file of sourceFiles) {
  sourceHash.update(file).update(await readFile(file));
}

const fileDigest = async (file) =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex");

const toolchainDigests = {
  source: sourceHash.digest("hex"),
  packageLock: await fileDigest("package-lock.json"),
  tsconfig: await fileDigest("tsconfig.json"),
  esbuildConfig: await fileDigest("esbuild.config.mjs")
};
const manifestBase = {
  schemaVersion: 1,
  nodeRange: "^22.18.0 || ^24.0.0",
  toolchainDigests,
  entrypoints: semanticEntries,
  payloadOutputDigests
};
const manifestDigest = createHash("sha256").update(JSON.stringify(manifestBase)).digest("hex");

await writeFile(
  path.join(outdir, "manifest.json"),
  `${JSON.stringify({ ...manifestBase, manifestDigest }, null, 2)}\n`
);
