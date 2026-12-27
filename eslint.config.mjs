import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
  globalIgnores([
    "node_modules",
    "dist",
    ".test-dist",
    "tests",
    "main.js",
    "esbuild.config.mjs",
    "eslint.config.mjs",
    "reference",
  ]),
  ...obsidianmd.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
      },
    },
    rules: {
      "obsidianmd/sample-names": "off",
    },
  },
]);
