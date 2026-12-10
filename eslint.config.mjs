import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const config = [
  ...nextVitals,
  ...nextTs,
  { ignores: [".next/**", "node_modules/**", "next-env.d.ts"] },
  {
    // Test personas and fixture data must never reach the application bundle.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.ts", "src/lib/mock/testing-fixtures.ts"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [{ group: ["**/testing-fixtures"], message: "Test fixtures are for tests only." }] }],
    },
  },
];

export default config;
