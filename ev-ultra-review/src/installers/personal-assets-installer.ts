import { createHash } from "node:crypto"
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"

interface OwnedFile {
  path: string
  digest: string
}

interface OwnershipManifest {
  schemaVersion: 1
  harness: "copilot" | "opencode"
  packageVersion: string
  buildManifestDigest: string
  files: OwnedFile[]
}

export interface PersonalAssetInstallOptions {
  force?: boolean
  harness: "copilot" | "opencode"
  mode?: "install" | "uninstall"
  packageRoot: string
  targetRoot: string
}

const digest = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex")

const exists = async (file: string): Promise<boolean> => {
  try {
    await stat(file)

    return true
  } catch {
    return false
  }
}

const collectFiles = async (root: string, current = root): Promise<string[]> => {
  const files: string[] = []

  for (const entry of await readdir(current, { withFileTypes: true })) {
    const absolute = path.join(current, entry.name)

    if (entry.isDirectory()) {
      files.push(...(await collectFiles(root, absolute)))
    } else {
      files.push(path.relative(root, absolute))
    }
  }

  return files.sort()
}

export const installPersonalAssets = async ({
  force = false,
  harness,
  mode = "install",
  packageRoot,
  targetRoot
}: PersonalAssetInstallOptions): Promise<{ changed: string[]; preserved: string[] }> => {
  const target = path.resolve(targetRoot)
  const manifestDirectory = path.join(target, "ev-ultra-review")
  const manifestPath = path.join(manifestDirectory, "install-manifest.json")
  const changed: string[] = []
  const preserved: string[] = []
  const prior = (await exists(manifestPath))
    ? (JSON.parse(await readFile(manifestPath, "utf8")) as OwnershipManifest)
    : undefined

  if (prior && prior.harness !== harness) {
    throw new Error(`Install manifest belongs to ${prior.harness}, not ${harness}`)
  }

  if (mode === "uninstall") {
    if (!prior) {
      return { changed, preserved }
    }

    for (const file of prior.files) {
      const absolute = path.join(target, file.path)

      if ((await exists(absolute)) && digest(await readFile(absolute)) === file.digest) {
        await rm(absolute)
        changed.push(file.path)
      } else if (await exists(absolute)) {
        preserved.push(file.path)
      }
    }

    if (!preserved.length) {
      await rm(manifestDirectory, { recursive: true, force: true })
    }

    return { changed, preserved }
  }

  const buildManifest = JSON.parse(
    await readFile(path.join(packageRoot, "dist", "manifest.json"), "utf8")
  ) as { manifestDigest: string }
  const assetsRoot = path.join(packageRoot, "dist", "harnesses", harness, "home")
  const ownedFiles: OwnedFile[] = []

  for (const relative of await collectFiles(assetsRoot)) {
    const source = path.join(assetsRoot, relative)
    const destination = path.join(target, relative)
    const bytes = await readFile(source)
    const nextDigest = digest(bytes)
    const previouslyOwned = prior?.files.find((file) => file.path === relative)

    if (await exists(destination)) {
      const currentDigest = digest(await readFile(destination))
      const safeToReplace =
        currentDigest === nextDigest || currentDigest === previouslyOwned?.digest || force

      if (!safeToReplace) {
        throw new Error(`Refusing to overwrite unowned or modified file: ${relative}`)
      }
    }

    await mkdir(path.dirname(destination), { recursive: true })
    await cp(source, destination)
    ownedFiles.push({ path: relative, digest: nextDigest })
    changed.push(relative)
  }

  const manifest: OwnershipManifest = {
    schemaVersion: 1,
    harness,
    packageVersion: "0.5.0",
    buildManifestDigest: buildManifest.manifestDigest,
    files: ownedFiles
  }

  await mkdir(manifestDirectory, { recursive: true })
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)

  return { changed, preserved }
}
