import { describe, expect, it } from "vitest";
import { CommandRunner } from "./command-runner.js";
describe("CommandRunner", () => {
  it("fails closed without qualified isolation", async () => {
    const result = await new CommandRunner().run(
      {
        id: "c",
        executable: "/bin/echo",
        executableDigest: "bad",
        argv: ["hello"],
        shell: false,
        cwd: "/tmp",
        environment: {},
        readRoots: [],
        writeRoots: [],
        networkOrigins: [],
        definitionSource: "pr_head_proposal",
        policyDigest: "p",
        requestDigest: "r"
      },
      {
        allowedExecutables: {},
        allowedEnvironmentKeys: [],
        allowedReadRoots: [],
        allowedWriteRoots: [],
        timeoutMs: 10,
        maxOutputBytes: 100,
        qualifiedSandbox: false
      }
    );

    expect(result.status).toBe("blocked");
  });
});
