import path from "node:path";
import { canonicalDigest } from "../security/canonical-digest.js";
import type { LocalSnapshot } from "../adapters/local-git.js";

export interface Detection {
  detectorId: string;
  kind: "language" | "framework" | "build" | "test" | "package" | "generated";
  value: string;
  evidenceIds: string[];
}

export interface RepositoryProfile {
  scopeDigest: string;
  detections: Detection[];
  packageRoots: string[];
  instructionEvidenceIds: string[];
  commands: Array<{ argv: string[]; purpose: string; provenance: string; trusted: boolean }>;
  profileDigest: string;
}

const languages: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".java": "java",
  ".py": "python",
  ".go": "go",
  ".kt": "kotlin",
  ".swift": "swift",
  ".sql": "sql"
};

export const profileRepository = (snapshot: LocalSnapshot): RepositoryProfile => {
  const detections: Detection[] = [];
  const unique = new Set<string>();

  for (const file of snapshot.files) {
    const language = languages[path.extname(file.path).toLowerCase()] ?? "unknown";

    if (!unique.has(`language:${language}`)) {
      detections.push({
        detectorId: "extension-v1",
        kind: "language",
        value: language,
        evidenceIds: [file.digest]
      });
      unique.add(`language:${language}`);
    }

    if (/package\.json$/.test(file.path)) {
      detections.push({
        detectorId: "manifest-v1",
        kind: "package",
        value: "npm",
        evidenceIds: [file.digest]
      });
    }

    if (/(^|\/)pom\.xml$/.test(file.path) || /build\.gradle/.test(file.path)) {
      detections.push({
        detectorId: "manifest-v1",
        kind: "build",
        value: "jvm",
        evidenceIds: [file.digest]
      });
    }

    if (/(^|\/)go\.mod$/.test(file.path)) {
      detections.push({
        detectorId: "manifest-v1",
        kind: "package",
        value: "go",
        evidenceIds: [file.digest]
      });
    }

    if (/(^|\/)(requirements.*\.txt|pyproject\.toml)$/.test(file.path)) {
      detections.push({
        detectorId: "manifest-v1",
        kind: "package",
        value: "python",
        evidenceIds: [file.digest]
      });
    }
  }

  const packageRoots = [
    ...new Set(
      snapshot.files
        .filter((file) => /(^|\/)(package\.json|pom\.xml|go\.mod|pyproject\.toml)$/.test(file.path))
        .map((file) => path.posix.dirname(file.path))
    )
  ].sort();
  const base = {
    scopeDigest: snapshot.scopeDigest,
    detections,
    packageRoots: packageRoots.length ? packageRoots : ["."],
    instructionEvidenceIds: [],
    commands: []
  };

  return { ...base, profileDigest: canonicalDigest.json("ev.repository-profile.v1", base) };
};
