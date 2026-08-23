import { readFile } from "node:fs/promises";
import path from "node:path";
import { ReviewService } from "./orchestrator/orchestrator.js";
import { JsonlRunStore } from "./persistence/jsonl-run-store.js";
import { renderMarkdown, type ReviewResult } from "./review/renderer.js";

interface Parsed {
  command: string;
  positional: string[];
  flags: Map<string, string | true>;
}

const parse = (argv: string[]): Parsed => {
  const [command = "help", ...rest] = argv;
  const positional: string[] = [];
  const flags = new Map<string, string | true>();

  for (let index = 0; index < rest.length; index += 1) {
    const item = rest[index];

    if (!item) {
      continue;
    }

    if (item.startsWith("--")) {
      const equal = item.indexOf("=");

      if (equal > 0) {
        flags.set(item.slice(2, equal), item.slice(equal + 1));
      } else if (rest[index + 1] && !rest[index + 1]?.startsWith("--")) {
        flags.set(item.slice(2), rest[index + 1] as string);
        index += 1;
      } else {
        flags.set(item.slice(2), true);
      }
    } else {
      positional.push(item);
    }
  }

  return { command, positional, flags };
};

const stringFlag = (parsed: Parsed, name: string): string | undefined => {
  const value = parsed.flags.get(name);

  return typeof value === "string" ? value : undefined;
};

const usage = (): string => `ev-ultra-review 0.4.0

Usage:
  ev-ultra-review review --working-tree [--harness copilot|opencode]
  ev-ultra-review review --range <base...head> [--jira KEY]
  ev-ultra-review review --branch <branch> --target <ref>
  ev-ultra-review review --bitbucket-pr <workspace/repo#id>
  ev-ultra-review inspect <run-id> [--json]
  ev-ultra-review audit <run-id>
  ev-ultra-review resume <run-id>
  ev-ultra-review challenge <run-id> <finding-id> --statement <text>
  ev-ultra-review refresh-jira <run-id>
  ev-ultra-review publish <run-id>
  ev-ultra-review eval --suite all --harness both
  ev-ultra-review qualify --harness <name> --profile <digest> [--live]
`;

export const main = async (argv: string[], cwd = process.cwd()): Promise<void> => {
  const parsed = parse(argv);
  const service = new ReviewService(cwd);
  const store = new JsonlRunStore(cwd);

  if (parsed.command === "help" || parsed.flags.has("help")) {
    process.stdout.write(usage());

    return;
  }

  if (parsed.command === "review") {
    const sources = [
      parsed.flags.has("working-tree"),
      parsed.flags.has("range"),
      parsed.flags.has("branch"),
      parsed.flags.has("bitbucket-pr")
    ].filter(Boolean).length;

    if (sources !== 1) {
      throw new Error("review accepts exactly one change source");
    }

    if (parsed.flags.has("bitbucket-pr")) {
      throw new Error(
        "Bitbucket review requires a qualified capability provider; configure it with skills doctor before review."
      );
    }

    const jira = stringFlag(parsed, "jira");
    const options = jira ? { jiraKeys: [jira] } : {};
    let result: ReviewResult;

    if (parsed.flags.has("working-tree")) {
      result = await service.reviewLocal({ kind: "working_tree" }, options);
    } else if (stringFlag(parsed, "range")) {
      result = await service.reviewLocal(
        { kind: "range", range: stringFlag(parsed, "range") as string },
        options
      );
    } else {
      const branch = stringFlag(parsed, "branch");
      const target = stringFlag(parsed, "target");

      if (!branch || !target) {
        throw new Error("--branch requires --target");
      }

      result = await service.reviewLocal({ kind: "branch", branch, target }, options);
    }

    process.stdout.write(
      `${renderMarkdown(result)}\nRun artifacts: ${path.join(cwd, ".ev-ultra-review", "runs", result.runId)}\n`
    );

    return;
  }

  const runId = parsed.positional[0];

  if (
    ["inspect", "audit", "resume", "challenge", "refresh-jira", "publish"].includes(
      parsed.command
    ) &&
    !runId
  ) {
    throw new Error(`${parsed.command} requires a run ID`);
  }

  if (parsed.command === "inspect") {
    const state = await store.state(runId as string);

    process.stdout.write(
      parsed.flags.has("json")
        ? `${JSON.stringify(state)}\n`
        : `${JSON.stringify(state, null, 2)}\n`
    );

    return;
  }

  if (parsed.command === "audit") {
    const events = await store.events(runId as string);
    const state = await store.state(runId as string);

    process.stdout.write(
      `Audit passed: ${events.length} hash-chained events; finalized=${state.finalized}; revision=${state.reviewRevision}\n`
    );

    return;
  }

  if (parsed.command === "resume") {
    const state = await store.state(runId as string);

    if (state.finalized) {
      process.stdout.write(`Run ${runId} is already finalized.\n`);

      return;
    }

    throw new Error(
      `Run ${runId} replayed safely but cannot resume automatically without its qualified harness/runtime provider; no partial stage was treated as complete.`
    );
  }

  if (parsed.command === "challenge") {
    const statement = stringFlag(parsed, "statement");
    const findingId = parsed.positional[1];

    if (!statement || !findingId) {
      throw new Error("challenge requires finding ID and --statement");
    }

    const state = await store.state(runId as string);
    const artifact = await store.putArtifact(runId as string, "human-challenge", {
      findingId,
      statementDigest: (await import("./security/canonical-digest.js")).canonicalDigest.json(
        "ev.challenge-statement.v1",
        statement
      ),
      channel: "cli",
      actorKind: "human",
      receivedAt: new Date().toISOString()
    });

    await store.append(runId as string, {
      runId: runId as string,
      reviewRevision: state.reviewRevision,
      stepId: "challenge",
      attempt: 1,
      attemptEpoch: 1,
      fencingToken: crypto.randomUUID(),
      type: "challenge_received",
      payloadArtifactId: artifact.artifactId,
      artifactIds: [artifact.artifactId],
      payloadDigest: artifact.digest
    });
    process.stdout.write(
      `Challenge recorded for ${findingId}; downstream finalization is invalidated pending fresh verification.\n`
    );

    return;
  }

  if (parsed.command === "refresh-jira") {
    throw new Error(
      "Jira refresh requires the qualified Jira read/ADF provider recorded by the run; no provider is configured."
    );
  }

  if (parsed.command === "publish") {
    const state = await store.state(runId as string);

    if (!state.finalized || state.stale) {
      throw new Error("Only the fresh latest finalized revision can be published");
    }

    throw new Error(
      "Publication requires a trusted PublicationIdentity, explicit approval/policy, shared fencing lease, and qualified Bitbucket write provider; none may be inferred from CLI environment alone."
    );
  }

  if (parsed.command === "eval" || parsed.command === "qualify") {
    const suite =
      parsed.command === "eval"
        ? "npm run eval"
        : parsed.flags.has("live")
          ? "live qualification requires configured harness credentials and independent signoff"
          : "npm run qualify";

    process.stdout.write(`${suite}\n`);

    return;
  }

  if (parsed.command === "show-review") {
    const result = JSON.parse(
      await readFile(path.join(store.runDir(runId as string), "review.json"), "utf8")
    ) as ReviewResult;

    process.stdout.write(renderMarkdown(result));

    return;
  }

  throw new Error(`Unknown command: ${parsed.command}\n${usage()}`);
};
