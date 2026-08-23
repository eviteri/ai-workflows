import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import tseslint from "typescript-eslint";
import { blankLinesBetweenFunctions } from "./blank-lines-between-functions.mjs";

const format = (source) => {
  const linter = new Linter({ configType: "flat" });

  return linter.verifyAndFix(source, {
    languageOptions: { parser: tseslint.parser },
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

  it("separates adjacent top-level type aliases", () => {
    const result = format("type First = string;\ntype Second = number;\n");

    expect(result.fixed).toBe(true);
    expect(result.output).toBe("type First = string;\n\ntype Second = number;\n");
    expect(result.messages).toEqual([]);
  });

  it("separates adjacent top-level interfaces", () => {
    const result = format("interface First {}\ninterface Second {}\n");

    expect(result.fixed).toBe(true);
    expect(result.output).toBe("interface First {}\n\ninterface Second {}\n");
    expect(result.messages).toEqual([]);
  });

  it("separates adjacent top-level classes", () => {
    const result = format("class First {}\nclass Second {}\n");

    expect(result.fixed).toBe(true);
    expect(result.output).toBe("class First {}\n\nclass Second {}\n");
    expect(result.messages).toEqual([]);
  });

  it("separates a type alias from an adjacent function", () => {
    const result = format("type First = string;\nconst second = () => {};\n");

    expect(result.fixed).toBe(true);
    expect(result.output).toBe("type First = string;\n\nconst second = () => {};\n");
    expect(result.messages).toEqual([]);
  });
});
