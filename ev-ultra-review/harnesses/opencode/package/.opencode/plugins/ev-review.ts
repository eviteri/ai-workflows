import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
export const EvReviewPlugin = async () => ({
  tool: {
    ev_review_start: {
      description: "Start a read-only EV review",
      args: {},
      async execute(_args: unknown, context: { agent?: string }) {
        if (context.agent !== "ev-reviewer") throw new Error("Unauthorized EV tool caller");
        const core = await import("../ev-ultra-review/runtime/core.js");
        return Object.keys(core).includes("ReviewService")
          ? "EV runtime ready"
          : "EV runtime invalid";
      }
    },
    ev_review_inspect: {
      description: "Inspect a local EV run",
      args: {},
      async execute() {
        return "Use the deterministic CLI inspect command.";
      }
    },
    ev_review_preview: {
      description: "Preview an already prepared publication intent",
      args: {},
      async execute() {
        return "Publication payloads are constructed only by the deterministic core.";
      }
    },
    ev_review_challenge: {
      description: "Submit human-origin review counterevidence",
      args: {},
      async execute(_args: unknown, context: { agent?: string }) {
        if (context.agent !== "ev-reviewer") throw new Error("Unauthorized EV tool caller");
        return "Challenge requires explicit human CLI provenance.";
      }
    }
  },
  name: require.resolve ? "ev-ultra-review" : "ev-ultra-review"
});
