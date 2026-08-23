import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);

const runSmokeReview = async (harness) => {
  const root = await mkdtemp(path.join(os.tmpdir(), `ev-${harness}-smoke-`));

  await execFileAsync("git", ["init", root]);
  await execFileAsync("git", ["-C", root, "config", "user.email", "smoke@example.com"]);
  await execFileAsync("git", ["-C", root, "config", "user.name", "Smoke"]);
  await writeFile(path.join(root, "README.txt"), "base\n");
  await execFileAsync("git", ["-C", root, "add", "README.txt"]);
  await execFileAsync("git", ["-C", root, "commit", "-m", "base"]);
  await writeFile(path.join(root, "README.txt"), "base\nsafe change\n");
  const cli = path.resolve("bin/ev-ultra-review.mjs");
  const result = await execFileAsync(
    process.execPath,
    [cli, "review", "--working-tree", "--harness", harness],
    { cwd: root, maxBuffer: 10_000_000 }
  );
  const manifest = JSON.parse(await readFile(path.resolve("dist/manifest.json"), "utf8"));

  expect(result.stdout).toContain("No verified findings");
  expect(result.stdout).toContain("Run artifacts:");
  expect(manifest.entrypoints[`${harness}Harness`]).toBeDefined();
};

describe("ev-ultra-review CLI", () => {
  it("completes a Copilot smoke review", async () => runSmokeReview("copilot"));
  it("completes an OpenCode smoke review", async () => runSmokeReview("opencode"));
});
