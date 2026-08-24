import { cp, mkdir, rm, writeFile } from "node:fs/promises"
import path from "node:path"

const lifecycleShim = ({ installerEntrypoint, mode }) => {
  const argumentsExpression =
    mode === "uninstall"
      ? '["--uninstall", ...process.argv.slice(2).filter((argument) => argument !== "--uninstall")]'
      : "process.argv.slice(2)"

  return `import { main } from "../../${installerEntrypoint}.js"\n\nawait main(${argumentsExpression})\n`
}

const stageLifecycleShims = async ({ harnessRoot, installerEntrypoint }) => {
  await writeFile(
    path.join(harnessRoot, "install.mjs"),
    lifecycleShim({ installerEntrypoint, mode: "install" })
  )
  await writeFile(
    path.join(harnessRoot, "uninstall.mjs"),
    lifecycleShim({ installerEntrypoint, mode: "uninstall" })
  )
}

export const stageHarnessPackages = async ({ workspaceRoot, outputRoot }) => {
  const stagedHarnesses = path.join(outputRoot, "harnesses")
  const canonicalSkills = path.join(workspaceRoot, "shared", "skills")
  const copilotRoot = path.join(stagedHarnesses, "copilot")
  const openCodeRoot = path.join(stagedHarnesses, "opencode")
  const copilotPackage = path.join(copilotRoot, "home")
  const openCodePackage = path.join(openCodeRoot, "home")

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
  await stageLifecycleShims({
    harnessRoot: copilotRoot,
    installerEntrypoint: "copilotInstaller"
  })
  await stageLifecycleShims({
    harnessRoot: openCodeRoot,
    installerEntrypoint: "opencodeInstaller"
  })

  return { copilotPackage, openCodePackage }
}
