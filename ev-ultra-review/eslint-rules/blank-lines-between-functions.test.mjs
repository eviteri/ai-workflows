import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import { blankLinesBetweenFunctions } from "./blank-lines-between-functions.mjs";

const format = (source) => {
  const linter = new Linter({ configType: "flat" });
  return linter.verifyAndFix(source, {
    plugins: {
      "ev-style": { rules: { "blank-lines-between-functions": blankLinesBetweenFunctions } }
    },
    rules: { "ev-style/blank-lines-between-functions": "error" }
  });
};

describe("blank lines between functions", () => {
  it("separates adjacent top-level arrow functions", () => {
    const result = format("const first = () => {};\nconst second = () => {};\n");

    expect(result.fixed).toBe(true);
    expect(result.output).toBe("const first = () => {};\n\nconst second = () => {};\n");
    expect(result.messages).toEqual([]);
  });

  it("separates adjacent class methods", () => {
    const result = format("class Example {\n  first() {}\n  second() {}\n}\n");

    expect(result.fixed).toBe(true);
    expect(result.output).toBe("class Example {\n  first() {}\n\n  second() {}\n}\n");
    expect(result.messages).toEqual([]);
  });
});
