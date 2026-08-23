import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
interface OwnedFile {
  path: string;
  digest: string;
}
interface OwnershipManifest {
  schemaVersion: 1;
  packageVersion: string;
  buildManifestDigest: string;
  files: OwnedFile[];
}
const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const packageRoot =
  path.basename(moduleDirectory) === "dist"
    ? path.resolve(moduleDirectory, "..")
    : path.resolve(moduleDirectory, "../..");

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const exists = async (file: string): Promise<boolean> => {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
};

export const installOpenCode = async (
  target: string,
  mode: "install" | "uninstall" = "install",
  force = false
): Promise<{ changed: string[]; preserved: string[] }> => {
  const root = path.resolve(target);
  const namespace = path.join(root, ".opencode", "ev-ultra-review");
  const manifestPath = path.join(namespace, "install-manifest.json");
  const changed: string[] = [];
  const preserved: string[] = [];
  let prior: OwnershipManifest | undefined;
  if (await exists(manifestPath))
    prior = JSON.parse(await readFile(manifestPath, "utf8")) as OwnershipManifest;
  if (mode === "uninstall") {
    if (!prior) return { changed, preserved };
    for (const file of prior.files) {
      const absolute = path.join(root, file.path);
      if ((await exists(absolute)) && digest(await readFile(absolute)) === file.digest) {
        await rm(absolute);
        changed.push(file.path);
      } else preserved.push(file.path);
    }
    if (!preserved.length) await rm(namespace, { recursive: true, force: true });
    return { changed, preserved };
  }
  const buildManifest = JSON.parse(
    await readFile(path.join(packageRoot, "dist", "manifest.json"), "utf8")
  ) as {
    manifestDigest: string;
    entrypoints: {
      core: { path: string; digest: string };
      opencodeHarness: { path: string; digest: string };
    };
  };
  const sources: Array<[string, string]> = [
    [
      path.join(packageRoot, buildManifest.entrypoints.core.path),
      ".opencode/ev-ultra-review/runtime/core.js"
    ],
    [
      path.join(packageRoot, buildManifest.entrypoints.opencodeHarness.path),
      ".opencode/ev-ultra-review/runtime/opencode-harness.js"
    ],
    [
      path.join(packageRoot, "harnesses", "opencode", "model-policy.json"),
      ".opencode/ev-ultra-review/model-policy.json"
    ],
    [
      path.join(
        packageRoot,
        "harnesses",
        "opencode",
        "template",
        ".opencode",
        "plugins",
        "ev-review.ts"
      ),
      ".opencode/plugins/ev-review.ts"
    ],
    [
      path.join(
        packageRoot,
        "harnesses",
        "opencode",
        "template",
        ".opencode",
        "commands",
        "ev-review.md"
      ),
      ".opencode/commands/ev-review.md"
    ],
    ...["ev-reviewer", "ev-intent-reader", "ev-risk-analyzer", "ev-finding-verifier"].map(
      (name): [string, string] => [
        path.join(
          packageRoot,
          "harnesses",
          "opencode",
          "template",
          ".opencode",
          "agents",
          `${name}.md`
        ),
        `.opencode/agents/${name}.md`
      ]
    ),
    ...[
      ["ev-codebase-context", "SKILL.md"],
      ["ev-codebase-context", "references/context-selection.md"],
      ["ev-finding-verification", "SKILL.md"],
      ["ev-finding-verification", "references/evidence-contract.md"]
    ].map(([skill, file]): [string, string] => [
      path.join(packageRoot, "skills", skill as string, file as string),
      `.opencode/skills/${skill}/${file}`
    ])
  ];
  const files: OwnedFile[] = [];
  for (const [source, relative] of sources) {
    const destination = path.join(root, relative);
    const bytes = await readFile(source);
    const nextDigest = digest(bytes);
    const owned = prior?.files.find((item) => item.path === relative);
    if (
      (await exists(destination)) &&
      digest(await readFile(destination)) !== nextDigest &&
      (!owned || digest(await readFile(destination)) !== owned.digest) &&
      !force
    )
      throw new Error(`Refusing to overwrite unowned or modified file: ${relative}`);
    await mkdir(path.dirname(destination), { recursive: true });
    await cp(source, destination);
    files.push({ path: relative, digest: nextDigest });
    changed.push(relative);
  }
  const manifest: OwnershipManifest = {
    schemaVersion: 1,
    packageVersion: "0.4.0",
    buildManifestDigest: buildManifest.manifestDigest,
    files
  };
  await mkdir(namespace, { recursive: true });
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { changed, preserved };
};

export const main = async (args = process.argv.slice(2)): Promise<void> => {
  const mode = args.includes("--uninstall") ? "uninstall" : "install";
  const targetIndex = args.indexOf("--target");
  const target = targetIndex >= 0 ? args[targetIndex + 1] : process.cwd();
  if (!target) throw new Error("--target requires a path");
  const result = await installOpenCode(target, mode, args.includes("--force"));
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
};
