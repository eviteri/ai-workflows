import { open, writeFile } from "node:fs/promises"
import path from "node:path"
import { parseHostArtifact, type HostArtifact } from "../domain/host-artifact.js"

const MAX_HOST_ARTIFACT_BYTES = 25_000_000

export const readBoundedTextFile = async (file: string, cwd = process.cwd()): Promise<string> => {
  const resolved = path.resolve(cwd, file)
  const handle = await open(resolved, "r")

  try {
    const metadata = await handle.stat()

    if (!metadata.isFile()) {
      throw new Error(`Host artifact is not a regular file: ${file}`)
    }

    if (metadata.size > MAX_HOST_ARTIFACT_BYTES) {
      throw new Error(`Host artifact exceeds ${MAX_HOST_ARTIFACT_BYTES} bytes: ${file}`)
    }

    return await handle.readFile("utf8")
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
