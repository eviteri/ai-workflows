import { cp, mkdir, rm } from "node:fs/promises"
import path from "node:path"

export const stageHarnessPackages = async ({ workspaceRoot, outputRoot }) => {
  const stagedHarnesses = path.join(outputRoot, "harnesses")
  const canonicalSkills = path.join(workspaceRoot, "shared", "skills")
  const copilotPackage = path.join(stagedHarnesses, "copilot", "home")
  const openCodePackage = path.join(stagedHarnesses, "opencode", "home")

  await rm(stagedHarnesses, { recursive: true, force: true })
  await mkdir(stagedHarnesses, { recursive: true })
  await mkdir(copilotPackage, { recursive: true })
  await mkdir(openCodePackage, { recursive: true })
  await cp(
    path.join(workspaceRoot, "harnesses", "copilot", "agents"),
    path.join(copilotPackage, "agents"),
    { recursive: true }
  )
  await cp(canonicalSkills, path.join(copilotPackage, "skills"), { recursive: true })
  await cp(
    path.join(workspaceRoot, "harnesses", "opencode", "agents"),
    path.join(openCodePackage, "agents"),
    { recursive: true }
  )
  await cp(
    path.join(workspaceRoot, "harnesses", "opencode", "commands"),
    path.join(openCodePackage, "commands"),
    { recursive: true }
  )
  await cp(canonicalSkills, path.join(openCodePackage, "skills"), {
    recursive: true
  })

  return { copilotPackage, openCodePackage }
}
