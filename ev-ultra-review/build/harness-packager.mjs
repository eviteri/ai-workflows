import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";

export const stageHarnessPackages = async ({ workspaceRoot, outputRoot }) => {
  const stagedHarnesses = path.join(outputRoot, "harnesses");
  const canonicalSkills = path.join(workspaceRoot, "shared", "skills");
  const copilotPackage = path.join(stagedHarnesses, "copilot", "package");
  const openCodePackage = path.join(stagedHarnesses, "opencode", "package");

  await rm(stagedHarnesses, { recursive: true, force: true });
  await mkdir(stagedHarnesses, { recursive: true });
  await cp(path.join(workspaceRoot, "harnesses", "copilot", "package"), copilotPackage, {
    recursive: true
  });
  await cp(canonicalSkills, path.join(copilotPackage, "skills"), { recursive: true });
  await cp(path.join(workspaceRoot, "harnesses", "opencode", "package"), openCodePackage, {
    recursive: true
  });
  await cp(canonicalSkills, path.join(openCodePackage, ".opencode", "skills"), {
    recursive: true
  });

  return { copilotPackage, openCodePackage };
};
