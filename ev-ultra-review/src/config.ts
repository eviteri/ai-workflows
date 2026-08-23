import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const feedback = z
  .object({
    maxAttemptsPerSubcheck: z.number().int().min(1).max(3).default(3),
    maxEvidenceRequestsPerSubcheck: z.number().int().min(0).max(2).default(2),
    maxAttemptEpochsPerRun: z.number().int().min(1).max(3).default(3),
    maxInfrastructureRetriesPerCall: z.number().int().min(0).max(2).default(2)
  })
  .strict();

export const configSchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    runStore: z.literal("jsonl").default("jsonl"),
    feedback: feedback.default({
      maxAttemptsPerSubcheck: 3,
      maxEvidenceRequestsPerSubcheck: 2,
      maxAttemptEpochsPerRun: 3,
      maxInfrastructureRetriesPerCall: 2
    }),
    defaultBase: z.string().default("origin/main"),
    exclude: z.array(z.string()).default(["**/generated/**", "**/*.min.js"]),
    commandPolicy: z
      .object({
        timeoutMs: z.number().int().positive().max(600000).default(120000),
        maxOutputBytes: z.number().int().positive().max(10_000_000).default(1_000_000)
      })
      .strict()
      .default({ timeoutMs: 120000, maxOutputBytes: 1_000_000 }),
    context: z
      .object({
        maxFiles: z.number().int().min(1).max(1000).default(80),
        maxBytes: z.number().int().min(1024).max(20_000_000).default(750000)
      })
      .strict()
      .default({ maxFiles: 80, maxBytes: 750000 }),
    jira: z
      .object({ titleKeyPattern: z.string().default("\\b[A-Z][A-Z0-9]+-\\d+\\b") })
      .strict()
      .default({ titleKeyPattern: "\\b[A-Z][A-Z0-9]+-\\d+\\b" })
  })
  .strict();

export type ReviewConfig = z.infer<typeof configSchema>;

export const loadConfig = async (root: string): Promise<ReviewConfig> => {
  const file = path.join(root, ".ev-ultra-review", "config.json");

  try {
    return configSchema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return configSchema.parse({});
    }

    throw error;
  }
};
