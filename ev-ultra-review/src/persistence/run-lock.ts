import { randomUUID } from "node:crypto"
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { chmod, lstat, open } from "node:fs/promises"
import path from "node:path"

export interface RunLockLease {
  fencingToken: string
  lockPath: string
  device: number
  inode: number
  process: ChildProcessWithoutNullStreams
}

const LOCK_HOLDER_SOURCE = `
process.stdout.write("LOCKED\\n")
process.stdin.resume()
process.stdin.on("end", () => process.exit(0))
process.on("SIGTERM", () => process.exit(0))
`

const waitForLock = async (child: ChildProcessWithoutNullStreams): Promise<void> =>
  new Promise((resolve, reject) => {
    let output = ""
    let errors = ""

    const timeout = setTimeout(() => {
      child.kill("SIGTERM")
      reject(new Error("Timed out acquiring run store lock"))
    }, 5_000)

    const cleanup = (): void => {
      clearTimeout(timeout)
      child.stdout.off("data", onData)
      child.stderr.off("data", onErrorData)
      child.off("exit", onExit)
      child.off("error", onError)
    }

    const onData = (chunk: Buffer): void => {
      output += chunk.toString("utf8")

      if (output.includes("LOCKED\n")) {
        cleanup()
        resolve()
      }
    }

    const onErrorData = (chunk: Buffer): void => {
      errors = `${errors}${chunk.toString("utf8")}`.slice(-2_000)
    }

    const onExit = (code: number | null): void => {
      cleanup()
      reject(new Error(`Run store lock unavailable (${code ?? "signal"}): ${errors.trim()}`))
    }

    const onError = (error: Error): void => {
      cleanup()
      reject(error)
    }

    child.stdout.on("data", onData)
    child.stderr.on("data", onErrorData)
    child.once("exit", onExit)
    child.once("error", onError)
  })

const lockCommand = (lockPath: string): { command: string; args: string[] } => {
  if (process.platform === "darwin") {
    return {
      command: "/usr/bin/lockf",
      args: ["-s", "-t", "0", "-k", lockPath, process.execPath, "-e", LOCK_HOLDER_SOURCE]
    }
  }

  if (process.platform === "linux") {
    return {
      command: "/usr/bin/flock",
      args: ["-n", lockPath, process.execPath, "-e", LOCK_HOLDER_SOURCE]
    }
  }

  throw new Error(`Run locking is not qualified on ${process.platform}`)
}

export class PlatformRunLockProvider {
  async acquire(runDirectory: string): Promise<RunLockLease> {
    const directory = await lstat(runDirectory)

    if (!directory.isDirectory() || directory.isSymbolicLink()) {
      throw new Error("Run directory must be a real directory")
    }

    if (typeof process.getuid === "function" && directory.uid !== process.getuid()) {
      throw new Error("Run directory is not owned by the current user")
    }

    const lockPath = path.join(runDirectory, "run.lock")
    const handle = await open(lockPath, "a+", 0o600)

    await handle.close()
    await chmod(lockPath, 0o600)
    const identity = await lstat(lockPath)

    if (!identity.isFile() || identity.isSymbolicLink()) {
      throw new Error("Run lock must be a regular file")
    }

    if (typeof process.getuid === "function" && identity.uid !== process.getuid()) {
      throw new Error("Run lock is not owned by the current user")
    }

    const invocation = lockCommand(lockPath)
    const child = spawn(invocation.command, invocation.args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    })

    await waitForLock(child)
    const heldIdentity = await lstat(lockPath)

    if (
      heldIdentity.isSymbolicLink() ||
      heldIdentity.dev !== identity.dev ||
      heldIdentity.ino !== identity.ino
    ) {
      child.stdin.end()
      child.kill("SIGTERM")
      throw new Error("Run lock path identity changed during acquisition")
    }

    return {
      fencingToken: randomUUID(),
      lockPath,
      device: identity.dev,
      inode: identity.ino,
      process: child
    }
  }

  async assertHeld(lease: RunLockLease): Promise<void> {
    if (lease.process.exitCode !== null || lease.process.killed) {
      throw new Error("Run store lock ownership was lost")
    }

    const identity = await lstat(lease.lockPath)

    if (
      identity.isSymbolicLink() ||
      identity.dev !== lease.device ||
      identity.ino !== lease.inode
    ) {
      throw new Error("Run store lock path was replaced while held")
    }
  }

  async release(lease: RunLockLease): Promise<void> {
    if (lease.process.exitCode !== null) {
      return
    }

    lease.process.stdin.end()

    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        lease.process.kill("SIGTERM")
      }, 1_000)

      lease.process.once("exit", () => {
        clearTimeout(timeout)
        resolve()
      })
    })
  }
}
