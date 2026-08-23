import eslint from "@eslint/js";
import eslintConfigPrettier from "eslint-config-prettier";
import preferArrowFunctions from "eslint-plugin-prefer-arrow-functions";
import tseslint from "typescript-eslint";
import { blankLinesBetweenFunctions } from "./eslint-rules/blank-lines-between-functions.mjs";

const paddingLineBetweenStatements = [
  "error",
  { blankLine: "always", prev: "*", next: "return" },
  { blankLine: "always", prev: ["const", "let"], next: "*" },
  { blankLine: "any", prev: ["const", "let"], next: ["const", "let"] },
  { blankLine: "always", prev: "*", next: "block-like" },
  { blankLine: "always", prev: "block-like", next: "*" }
];

export default tseslint.config(
  {
    ignores: ["dist/**", "node_modules/**", ".ev-ultra-review/**", "harnesses/opencode/package/**"]
  },
  eslint.configs.recommended,
  {
    plugins: {
      "prefer-arrow-functions": preferArrowFunctions,
      "ev-style": { rules: { "blank-lines-between-functions": blankLinesBetweenFunctions } }
    }
  },
  ...tseslint.configs.strictTypeChecked.map((config) => ({ ...config, files: ["**/*.ts"] })),
  {
    files: ["**/*.ts"],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname }
    },
    rules: {
      "@typescript-eslint/no-non-null-assertion": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-unnecessary-condition": "off",
      "@typescript-eslint/no-unnecessary-type-parameters": "off",
      "@typescript-eslint/restrict-template-expressions": "off",
      "@typescript-eslint/no-confusing-void-expression": "off",
      "@typescript-eslint/require-await": "off",
      "@typescript-eslint/no-unnecessary-boolean-literal-compare": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }
      ],
      "func-style": ["error", "expression", { allowArrowFunctions: true }],
      "prefer-arrow-callback": ["error", { allowNamedFunctions: false }],
      "prefer-arrow-functions/prefer-arrow-functions": "error",
      "ev-style/blank-lines-between-functions": "error",
      "prefer-const": "off",
      "no-control-regex": "off",
      curly: ["error", "all"],
      "padding-line-between-statements": paddingLineBetweenStatements
    }
  },
  {
    files: ["**/*.mjs"],
    languageOptions: { globals: { process: "readonly" } },
    rules: {
      "func-style": ["error", "expression", { allowArrowFunctions: true }],
      "prefer-arrow-callback": ["error", { allowNamedFunctions: false }],
      "prefer-arrow-functions/prefer-arrow-functions": "error",
      "ev-style/blank-lines-between-functions": "error",
      curly: ["error", "all"],
      "padding-line-between-statements": paddingLineBetweenStatements
    }
  },
  eslintConfigPrettier,
  {
    files: ["**/*.ts", "**/*.mjs"],
    rules: { curly: ["error", "all"] }
  }
);
