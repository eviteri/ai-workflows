import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstat, open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { canonicalDigest } from "../security/canonical-digest.js";

const execFileAsync = promisify(execFile);

export type LocalSource =
  | { kind: "working_tree" }
  | { kind: "range"; range: string }
  | { kind: "branch"; branch: string; target: string };

export interface SnapshotFileRecord {
  path: string;
  digest: string;
  mode: number;
  size: number;
  symlink: boolean;
  bytesBase64url: string;
}

export interface LocalSnapshot {
  source: LocalSource;
  repositoryRoot: string;
  headSha: string;
  baseSha?: string;
  diff: string;
  changedPaths: string[];
  files: SnapshotFileRecord[];
  scopeDigest: string;
  limitation?: string;
}

const git = async (root: string, argv: string[]): Promise<string> => {
  const result = await execFileAsync("git", ["-C", root, ...argv], {
    encoding: "utf8",
    maxBuffer: 20_000_000,
    env: { PATH: process.env.PATH ?? "" }
  });

  return result.stdout;
};

const safePath = (value: string): string => {
  const normalized = value.replaceAll("\\", "/");

  if (
    path.posix.isAbsolute(normalized) ||
    normalized.split("/").some((part) => part === ".." || part === ".") ||
    normalized.startsWith(".ev-ultra-review/")
  ) {
    throw new Error(`Unsafe snapshot path: ${value}`);
  }

  return normalized;
};

export class LocalGitAdapter {
  async collect(cwd: string, source: LocalSource): Promise<LocalSnapshot> {
    const root = (await git(cwd, ["rev-parse", "--show-toplevel"])).trim();
    const repositoryRoot = await realpath(root);
    const headSha = (await git(root, ["rev-parse", "HEAD"])).trim();
    let baseSha: string | undefined;
    let diff: string;
    let changed: string[];

    if (source.kind === "working_tree") {
      const before = await git(root, ["status", "--porcelain=v2", "-z"]);
      const staged = await git(root, ["diff", "--cached", "--binary", "--no-ext-diff"]);
      const unstaged = await git(root, ["diff", "--binary", "--no-ext-diff"]);
      const untracked = (await git(root, ["ls-files", "--others", "--exclude-standard", "-z"]))
        .split("\0")
        .filter((item) => Boolean(item) && !item.startsWith(".ev-ultra-review/"));

      diff = `${staged}${unstaged}`;
      changed = [...new Set([...parseDiffPaths(diff), ...untracked])]
        .filter((item) => !item.startsWith(".ev-ultra-review/"))
        .sort();
      const files = await this.readFiles(repositoryRoot, changed);
      const after = await git(root, ["status", "--porcelain=v2", "-z"]);

      if (before !== after || headSha !== (await git(root, ["rev-parse", "HEAD"])).trim()) {
        throw new Error("Working tree changed during snapshot acquisition");
      }

      const scopeDigest = canonicalDigest.json(
        "ev.scope.v1",
        {
          repositoryRoot,
          headSha,
          diff,
          files: files.map(({ bytesBase64url: _, ...record }) => record),
          bytes: files.map((record) => record.bytesBase64url),
          exclusions: [".ev-ultra-review/**"]
        },
        "ev.scope.v1"
      );

      return {
        source,
        repositoryRoot,
        headSha,
        diff,
        changedPaths: changed.filter((item) => !item.startsWith(".ev-ultra-review/")),
        files,
        scopeDigest,
        limitation:
          "Working-tree collection detects ordinary concurrent edits but is not an OS-atomic hostile-process snapshot."
      };
    }

    const range = source.kind === "range" ? source.range : `${source.target}...${source.branch}`;
    const parts = range.split("...");

    baseSha = (await git(root, ["rev-parse", parts[0] ?? range])).trim();
    const resolvedHead = (await git(root, ["rev-parse", parts[1] ?? range])).trim();

    diff = await git(root, ["diff", "--binary", "--no-ext-diff", `${baseSha}...${resolvedHead}`]);
    changed = parseDiffPaths(diff);
    const files = await this.readFiles(repositoryRoot, changed);

    return {
      source,
      repositoryRoot,
      headSha: resolvedHead,
      baseSha,
      diff,
      changedPaths: changed,
      files,
      scopeDigest: canonicalDigest.json(
        "ev.scope.v1",
        {
          repositoryRoot,
          baseSha,
          headSha: resolvedHead,
          diff,
          exclusions: [".ev-ultra-review/**"]
        },
        "ev.scope.v1"
      )
    };
  }

  private async readFiles(root: string, paths: string[]): Promise<SnapshotFileRecord[]> {
    const records: SnapshotFileRecord[] = [];

    for (const raw of paths) {
      const relative = safePath(raw);

      if (relative.startsWith(".ev-ultra-review/")) {
        continue;
      }

      const absolute = path.join(root, relative);
      let pre;

      try {
        pre = await lstat(absolute);
      } catch {
        continue;
      }

      if (pre.isDirectory()) {
        continue;
      }

      const handle = await open(absolute, "r");

      try {
        const opened = await handle.stat();
        const bytes = await handle.readFile();
        const after = await handle.stat();
        const post = await stat(absolute);

        if (
          opened.dev !== after.dev ||
          opened.ino !== after.ino ||
          after.size !== post.size ||
          after.mtimeMs !== post.mtimeMs
        ) {
          throw new Error(`File changed during read: ${relative}`);
        }

        records.push({
          path: relative,
          digest: canonicalDigest.bytes("ev.snapshot-file.v1", bytes),
          mode: pre.mode,
          size: bytes.byteLength,
          symlink: pre.isSymbolicLink(),
          bytesBase64url: bytes.toString("base64url")
        });
      } finally {
        await handle.close();
      }
    }

    return records.sort((a, b) => a.path.localeCompare(b.path, "en"));
  }
}

export const parseDiffPaths = (diff: string): string[] =>
  [
    ...new Set(
      [...diff.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)].map((match) => safePath(match[2] ?? ""))
    )
  ]
    .filter(Boolean)
    .filter((item) => !item.startsWith(".ev-ultra-review/"))
    .sort();
