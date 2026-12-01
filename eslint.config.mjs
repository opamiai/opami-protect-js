import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["dist/**", "node_modules/**", "coverage/**", ".tmp/**", "test/package/**"],
  },
  { linterOptions: { reportUnusedDisableDirectives: "error" } },
  js.configs.recommended,
  {
    files: ["src/**/*.ts"],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: { project: "./tsconfig.json" },
    },
    rules: {
      "no-console": "error",
      "no-restricted-globals": [
        "error",
        { name: "process", message: "Use the runtime helpers instead of process." },
        { name: "Buffer", message: "Buffer is not available on every runtime." },
        { name: "require", message: "Use ESM imports." },
      ],
    },
  },
  {
    files: ["test/**/*.ts", "*.config.ts", "scripts/**/*.d.mts", "test/smoke/**/*.d.mts"],
    extends: [tseslint.configs.recommended],
  },
  {
    files: ["test/**/*.ts", "test/smoke/**/*.d.mts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    // TS-38: the runtime-neutral smoke files run in workerd, Deno and Bun, so only web-standard globals.
    files: ["test/smoke/**/*.mjs"],
    languageOptions: {
      sourceType: "module",
      globals: { ...globals.serviceworker, Deno: "readonly", Bun: "readonly" },
    },
  },
  {
    files: ["scripts/**/*.mjs", "eslint.config.mjs"],
    languageOptions: { globals: globals.node },
  },
);
