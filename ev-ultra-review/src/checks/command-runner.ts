import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";

export interface CommandRequest {
  id: string;
  executable: string;
  executableDigest: string;
  argv: [string, ...string[]];
  shell: false;
  cwd: string;
  environment: Record<string, string>;
  readRoots: string[];
  writeRoots: string[];
  networkOrigins: string[];
  definitionSource: "cli" | "protected_base" | "pr_head_proposal";
  policyDigest: string;
  requestDigest: string;
}

export interface CommandPolicy {
  allowedExecutables: Record<string, string[]>;
  allowedEnvironmentKeys: string[];
  allowedReadRoots: string[];
  allowedWriteRoots: string[];
  timeoutMs: number;
  maxOutputBytes: number;
  qualifiedSandbox: boolean;
}

export interface CheckResult {
  status: "passed" | "failed" | "blocked";
  exitCode?: number;
  output: string;
  reason: string;
}

export interface QualifiedSandboxExecutor {
  readonly qualificationArtifactId: string;
  execute(request: CommandRequest, policy: CommandPolicy): Promise<CheckResult>;
}

export const executableDigest = async (executable: string): Promise<string> => {
  const bytes = await import("node:fs/promises").then(({ readFile }) => readFile(executable));

  return createHash("sha256").update(bytes).digest("hex");
};

export class CommandRunner {
  constructor(private readonly sandbox?: QualifiedSandboxExecutor) {}

  async run(request: CommandRequest, policy: CommandPolicy): Promise<CheckResult> {
    if (!policy.qualifiedSandbox || !this.sandbox?.qualificationArtifactId) {
      return {
        status: "blocked",
        output: "",
        reason: "No qualified OS/process sandbox is configured."
      };
    }

    if (request.shell !== false || request.argv.some((arg) => /[\n\r\0]/.test(arg))) {
      return { status: "blocked", output: "", reason: "Unsafe argv request." };
    }

    const executable = await realpath(request.executable);
    const digest = await executableDigest(executable);

    if (
      digest !== request.executableDigest ||
      !policy.allowedExecutables[executable]?.includes(digest)
    ) {
      return { status: "blocked", output: "", reason: "Executable is not allowlisted by digest." };
    }

    if (
      Object.keys(request.environment).some((key) => !policy.allowedEnvironmentKeys.includes(key))
    ) {
      return {
        status: "blocked",
        output: "",
        reason: "Environment contains a non-allowlisted key."
      };
    }

    return this.sandbox.execute({ ...request, executable }, policy);
  }
}
