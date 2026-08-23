import { readFile } from "node:fs/promises";
import path from "node:path";

export interface ValidatedSkillBundle {
  name: string;
  description: string;
  referencePaths: string[];
}

export const validateSkillBundle = async (
  root: string,
  expectedName: string
): Promise<ValidatedSkillBundle> => {
  const body = await readFile(path.join(root, "SKILL.md"), "utf8");
  const frontmatter = body.match(/^---\nname: ([a-z0-9-]+)\ndescription: (.+)\n---/);

  if (!frontmatter?.[1] || !frontmatter[2] || frontmatter[1] !== expectedName) {
    throw new Error(`Invalid skill frontmatter for ${expectedName}`);
  }

  if (/TODO|placeholder/i.test(body)) {
    throw new Error(`Unfinished skill content for ${expectedName}`);
  }

  const referencePaths = [...body.matchAll(/\]\((references\/.+?\.md)\)/g)].flatMap((match) =>
    match[1] ? [match[1]] : []
  );

  if (!referencePaths.length) {
    throw new Error(`Skill ${expectedName} has no discoverable references`);
  }

  for (const referencePath of referencePaths) {
    const reference = await readFile(path.join(root, referencePath), "utf8");

    if (reference.length <= 100) {
      throw new Error(`Skill reference is incomplete: ${referencePath}`);
    }
  }

  return { name: frontmatter[1], description: frontmatter[2], referencePaths };
};
