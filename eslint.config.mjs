import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Generated API contract types:
    "src/lib/api/generated.d.ts",
    "src/lib/api/contract/openapi.json",
    // Parity emission artifacts (scripts/csp-parity.mjs) contain full copies of
    // the exported `out/` tree, including minified chunks.
    ".csp-parity/**",
  ]),
  {
    settings: {
      react: { version: "19" },
    },
  },
]);

export default eslintConfig;
