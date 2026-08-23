import { describe, expect, it } from "vitest";
import { decideJiraTitle, extractJiraKeys, normalizeJiraIssue } from "./jira.js";
describe("Jira intent", () => {
  it("uses ordered distinct title keys only", () => {
    expect(extractJiraKeys("PROJ-12 fix OPS2-7 PROJ-12")).toEqual(["PROJ-12", "OPS2-7"]);
    expect(decideJiraTitle("no issue here").applicability).toBe("not_applicable");
  });
  it("preserves ADF pointers and stable criterion digests", () => {
    const fields = {
      description: {
        type: "doc",
        content: [
          { type: "heading", content: [{ type: "text", text: "Acceptance Criteria" }] },
          {
            type: "bulletList",
            content: [
              {
                type: "listItem",
                content: [{ type: "paragraph", content: [{ type: "text", text: "Works offline" }] }]
              }
            ]
          }
        ]
      }
    };
    const issue = normalizeJiraIssue("APP-1", "100", fields);

    expect(issue.criteria).toHaveLength(1);
    expect(issue.criteria[0]?.adfJsonPointer).toContain("/content/1/content/0");
    expect(normalizeJiraIssue("APP-1", "100", fields).artifactDigest).toBe(issue.artifactDigest);
  });
});
