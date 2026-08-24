import { constants } from "node:fs"
import { lstat, open, writeFile } from "node:fs/promises"
import path from "node:path"
import { parseHostArtifact, type HostArtifact } from "../domain/host-artifact.js"

const MAX_HOST_ARTIFACT_BYTES = 25_000_000

export const readBoundedTextFile = async (file: string, cwd = process.cwd()): Promise<string> => {
  const resolved = path.resolve(cwd, file)
  const before = await lstat(resolved)

  if (!before.isFile() || before.isSymbolicLink()) {
    throw new Error(`Host artifact is not a regular non-symlink file: ${file}`)
  }

  if (typeof process.getuid === "function" && before.uid !== process.getuid()) {
    throw new Error(`Host artifact is not owned by the current user: ${file}`)
  }

  const handle = await open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW)

  try {
    const metadata = await handle.stat()

    if (!metadata.isFile()) {
      throw new Error(`Host artifact is not a regular file: ${file}`)
    }

    if (metadata.size > MAX_HOST_ARTIFACT_BYTES) {
      throw new Error(`Host artifact exceeds ${MAX_HOST_ARTIFACT_BYTES} bytes: ${file}`)
    }

    const value = await handle.readFile("utf8")
    const after = await lstat(resolved)

    if (
      after.isSymbolicLink() ||
      metadata.dev !== before.dev ||
      metadata.ino !== before.ino ||
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs
    ) {
      throw new Error(`Host artifact changed during read: ${file}`)
    }

    return value
  } finally {
    await handle.close()
  }
}

export const readBoundedJsonFile = async (file: string, cwd = process.cwd()): Promise<unknown> => {
  try {
    return JSON.parse(await readBoundedTextFile(file, cwd))
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`Host artifact is not valid JSON: ${file}`)
    }

    throw error
  }
}

export const readHostArtifactFile = async (
  file: string,
  cwd = process.cwd()
): Promise<HostArtifact> => parseHostArtifact(await readBoundedJsonFile(file, cwd))

export const writeHostArtifactFile = async (
  file: string,
  artifact: HostArtifact,
  cwd = process.cwd()
): Promise<string> => {
  const destination = path.resolve(cwd, file)

  await writeFile(destination, `${JSON.stringify(artifact, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600
  })

  return destination
}
