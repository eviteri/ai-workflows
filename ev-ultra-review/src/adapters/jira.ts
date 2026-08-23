import { canonicalDigest } from "../security/canonical-digest.js";

export interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
}

export interface NormalizedCriterion {
  issueKey: string;
  jiraIssueId: string;
  fieldId: string;
  adfJsonPointer: string;
  ordinal: number;
  normalizedText: string;
  normalizationVersion: string;
  criterionId: string;
  criterionDigest: string;
}

export interface NormalizedJiraIssue {
  issueKey: string;
  jiraIssueId: string;
  criteria: NormalizedCriterion[];
  ambiguities: Array<{ fieldId: string; adfJsonPointers: string[]; reason: string }>;
  artifactDigest: string;
}

const text = (node: AdfNode): string => node.text ?? (node.content ?? []).map(text).join("");

const normalize = (value: string): string => value.normalize("NFKC").replace(/\s+/gu, " ").trim();

export const extractJiraKeys = (title: string, pattern = "\\b[A-Z][A-Z0-9]+-\\d+\\b"): string[] => {
  const regex = new RegExp(pattern, "gu");

  return [...new Set(title.match(regex) ?? [])];
};

export const decideJiraTitle = (
  title: string,
  pattern?: string
): {
  applicability: "required" | "not_applicable";
  title: string;
  titleDigest: string;
  recognizerVersion: string;
  detectedKeys: string[];
  decisionDigest: string;
} => {
  const detectedKeys = extractJiraKeys(title, pattern);
  const titleDigest = canonicalDigest.json("ev.title.v1", title, "ev.title.v1");
  const base = {
    applicability: detectedKeys.length ? ("required" as const) : ("not_applicable" as const),
    title,
    titleDigest,
    recognizerVersion: "jira-key-v1",
    detectedKeys
  };

  return { ...base, decisionDigest: canonicalDigest.json("ev.jira-title-decision.v1", base) };
};

export const normalizeJiraIssue = (
  issueKey: string,
  jiraIssueId: string,
  fields: Record<string, AdfNode>,
  configuredFieldIds = ["description"],
  headings = ["acceptance criteria"]
): NormalizedJiraIssue => {
  const criteria: NormalizedCriterion[] = [];
  const ambiguities: NormalizedJiraIssue["ambiguities"] = [];
  let ordinal = 0;

  for (const fieldId of configuredFieldIds) {
    const root = fields[fieldId];

    if (!root) {
      continue;
    }

    let underHeading = false;

    const walk = (node: AdfNode, pointer: string): void => {
      if (node.type === "heading") {
        underHeading = headings.includes(normalize(text(node)).toLocaleLowerCase("en"));
      }

      if (underHeading && (node.type === "listItem" || node.type === "taskItem")) {
        const normalizedText = normalize(text(node));

        if (normalizedText) {
          ordinal += 1;
          const base = {
            issueKey,
            jiraIssueId,
            fieldId,
            adfJsonPointer: pointer,
            ordinal,
            normalizedText,
            normalizationVersion: "adf-ac-v1"
          };
          const criterionId = canonicalDigest.json("ev.jira-criterion-id.v1", base);

          criteria.push({
            ...base,
            criterionId,
            criterionDigest: canonicalDigest.json("ev.jira-criterion.v1", { ...base, criterionId })
          });
        } else {
          ambiguities.push({
            fieldId,
            adfJsonPointers: [pointer],
            reason: "Acceptance criterion contains no deterministic text"
          });
        }
      }

      (node.content ?? []).forEach((child, index) => walk(child, `${pointer}/content/${index}`));
    };

    walk(root, `/fields/${fieldId}`);
  }

  const base = { issueKey, jiraIssueId, criteria, ambiguities };

  return {
    ...base,
    artifactDigest: canonicalDigest.json("ev.jira-issue.v1", base, "ev.jira-issue.v1")
  };
};
