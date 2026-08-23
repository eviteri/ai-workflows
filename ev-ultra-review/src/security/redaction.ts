const patterns: Array<[RegExp, string]> = [
  [/\b(?:ghp|glpat|xox[baprs])_[A-Za-z0-9_-]{16,}\b/g, "[REDACTED_TOKEN]"],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, "[REDACTED_AWS_KEY]"],
  [/(authorization\s*:\s*)(?:bearer|basic)\s+\S+/gi, "$1[REDACTED]"],
  [/(?:password|secret|api[_-]?key)\s*[=:]\s*["']?[^\s"']{8,}/gi, "[REDACTED_SECRET]"]
];

export const redact = (value: string): { value: string; changed: boolean } => {
  let output = value;

  for (const [pattern, replacement] of patterns) {
    output = output.replace(pattern, replacement);
  }

  return { value: output, changed: output !== value };
};

export const validateOutput = (value: string): string[] => {
  const errors: string[] = [];

  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value)) {
    errors.push("control_character");
  }

  if (/[\u202A-\u202E\u2066-\u2069]/u.test(value)) {
    errors.push("bidi_control");
  }

  if (value.length > 100_000) {
    errors.push("too_large");
  }

  if (redact(value).changed) {
    errors.push("secret_pattern");
  }

  return errors;
};
