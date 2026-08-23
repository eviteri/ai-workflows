import { canonicalDigest } from "../security/canonical-digest.js";
import type { CoverageUnit } from "../domain/artifacts.js";
import type { LocalSnapshot } from "../adapters/local-git.js";

export const planCoverage = (
  snapshot: LocalSnapshot
): {
  units: CoverageUnit[];
  planDigest: string;
} => {
  const units: CoverageUnit[] = [];
  const sections = snapshot.diff.split(/^diff --git /m).slice(1);

  for (const section of sections) {
    const header = section.match(/^a\/(.+?) b\/(.+)$/m);
    const file = header?.[2];

    if (!file || file.startsWith(".ev-ultra-review/")) {
      continue;
    }

    const binary = /Binary files|GIT binary patch/.test(section);
    const deleted = /deleted file mode/.test(section);
    const generated = /(^|\/)(generated|vendor|dist)\//.test(file) || /\.min\.js$/.test(file);
    const hunkHeaders = [...section.matchAll(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@.*$/gm)].map(
      (match) => match[0]
    );

    if (!hunkHeaders.length) {
      hunkHeaders.push("");
    }

    hunkHeaders.forEach((hunk, index) => {
      const evidence = canonicalDigest.json("ev.diff-hunk.v1", { file, index, hunk });

      units.push({
        unitId: canonicalDigest.json("ev.coverage-unit.v1", {
          file,
          index,
          scope: snapshot.scopeDigest
        }),
        unitKind: binary ? "binary" : deleted ? "deletion" : "hunk",
        path: file,
        disposition: generated ? "exclude" : binary ? "unsupported" : "inspect",
        reason: generated
          ? "package generated/vendor policy"
          : binary
            ? "binary behavior cannot be text-inspected"
            : "reviewable text change",
        evidenceIds: [evidence]
      });
    });
  }

  if (!sections.length && snapshot.changedPaths.length) {
    snapshot.changedPaths.forEach((file, index) =>
      units.push({
        unitId: canonicalDigest.json("ev.coverage-unit.v1", {
          file,
          index,
          scope: snapshot.scopeDigest
        }),
        unitKind: "hunk",
        path: file,
        disposition: "inspect",
        reason: "untracked reviewable file",
        evidenceIds: [
          snapshot.files.find((item) => item.path === file)?.digest ?? snapshot.scopeDigest
        ]
      })
    );
  }

  return { units, planDigest: canonicalDigest.json("ev.coverage-plan.v1", units) };
};
