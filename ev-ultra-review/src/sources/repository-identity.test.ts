import { execFile } from "node:child_process"
import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import {
  parseBitbucketRemoteUrl,
  verifyBitbucketRepositoryIdentity
} from "./repository-identity.js"

const exec = promisify(execFile)

const createRepository = async (): Promise<string> => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ev-repository-identity-"))

  await exec("git", ["init", root])

  return root
}

describe("Bitbucket repository identity", () => {
  it("normalizes supported HTTPS, SSH URL, and SCP-style remotes", () => {
    expect(parseBitbucketRemoteUrl("https://bitbucket.org/Example/Service.git")).toEqual({
      workspace: "example",
      repository: "service"
    })
    expect(parseBitbucketRemoteUrl("ssh://git@bitbucket.org/Example/Service.git")).toEqual({
      workspace: "example",
      repository: "service"
    })
    expect(parseBitbucketRemoteUrl("git@bitbucket.org:Example/Service.git")).toEqual({
      workspace: "example",
      repository: "service"
    })
    expect(parseBitbucketRemoteUrl("https://github.com/example/service.git")).toBeUndefined()
  })

  it("verifies one canonical identity without retaining remote URLs", async () => {
    const root = await createRepository()

    await exec("git", [
      "-C",
      root,
      "remote",
      "add",
      "origin",
      "git@bitbucket.org:Example/Service.git"
    ])
    await exec("git", [
      "-C",
      root,
      "remote",
      "add",
      "mirror",
      "https://bitbucket.org/example/service.git"
    ])
    const identity = await verifyBitbucketRepositoryIdentity(root, {
      workspace: "example",
      repository: "service"
    })

    expect(identity.canonicalIdentity).toBe("example/service")
    expect(identity.remoteNames).toEqual(["mirror", "origin"])
    expect(JSON.stringify(identity)).not.toContain("bitbucket.org")
  })

  it("rejects missing, mismatched, and ambiguous Bitbucket identities", async () => {
    const missing = await createRepository()

    await expect(
      verifyBitbucketRepositoryIdentity(missing, {
        workspace: "example",
        repository: "service"
      })
    ).rejects.toThrow("no recognizable Bitbucket remote")

    const mismatched = await createRepository()

    await exec("git", [
      "-C",
      mismatched,
      "remote",
      "add",
      "origin",
      "git@bitbucket.org:other/service.git"
    ])
    await expect(
      verifyBitbucketRepositoryIdentity(mismatched, {
        workspace: "example",
        repository: "service"
      })
    ).rejects.toThrow("does not match")

    await exec("git", [
      "-C",
      mismatched,
      "remote",
      "add",
      "upstream",
      "git@bitbucket.org:example/service.git"
    ])
    await expect(
      verifyBitbucketRepositoryIdentity(mismatched, {
        workspace: "example",
        repository: "service"
      })
    ).rejects.toThrow("ambiguous")
  }, 15_000)
})
