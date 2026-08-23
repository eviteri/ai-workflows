export interface HookInput {
  hookEventName?: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  cwd?: string;
}

const allowedCoordinatorTools = new Set([
  "ev_review_start",
  "ev_review_inspect",
  "ev_review_preview",
  "ev_review_challenge"
]);

export const handleHook = (
  input: HookInput
): {
  permissionDecision?: "allow" | "deny";
  permissionDecisionReason?: string;
} => {
  if (input.hookEventName !== "preToolUse") {
    return {};
  }

  if (!input.toolName || !allowedCoordinatorTools.has(input.toolName)) {
    return {
      permissionDecision: "deny",
      permissionDecisionReason:
        "EV reviewer sessions deny every tool outside the application-owned allowlist."
    };
  }

  const args = input.toolArgs ?? {};
  const forbidden = [
    "publishMode",
    "automationPolicy",
    "approval",
    "credential",
    "payload",
    "destination"
  ];

  if (forbidden.some((key) => key in args)) {
    return {
      permissionDecision: "deny",
      permissionDecisionReason:
        "Model-callable review tools cannot carry publication authority or payload fields."
    };
  }

  return { permissionDecision: "allow" };
};

export const main = async (): Promise<void> => {
  let body = "";

  for await (const chunk of process.stdin) {
    body += String(chunk);
  }

  process.stdout.write(`${JSON.stringify(handleHook(JSON.parse(body) as HookInput))}\n`);
};
