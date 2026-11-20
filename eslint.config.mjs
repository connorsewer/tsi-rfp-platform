import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const NEXT_LINK = { name: "next/link", message: "Import Link from @/components/ui/link: it fetches a page ahead only when a person points at the link (D-556)." };

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // A leading underscore marks a value left out on purpose (a destructured field dropped from a copy).
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", ignoreRestSiblings: true }],
    },
  },
  // D-556: every link goes through components/ui/link.tsx, which fetches a page ahead on a person's intent,
  // never on sight. The blocks below that set this rule for their own files repeat the path, since a later
  // block's rule replaces this one for those files.
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/components/ui/link.tsx"],
    rules: {
      "no-restricted-imports": ["error", { paths: [NEXT_LINK] }],
    },
  },
  // Server code never reaches into components (AGENTS.md "Conventions"): the pure helpers live in lib and
  // components re-export them. CI runs lint on every PR, so this rule is the one guard for that line.
  {
    files: ["src/lib/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [NEXT_LINK], patterns: [{ group: ["@/components/*", "**/components/*"], message: "lib must not import from components; move the helper into lib and re-export it from the component." }] },
      ],
    },
  },
  // Ask's composer takes the question; a turn's refusal, steps, answer and acts belong to the turn's own parts.
  {
    files: ["src/components/ask/composer.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [NEXT_LINK], patterns: [{ group: ["./turn-view", "./work-line", "./answer", "./act-card", "./turn-changes", "./undo-turn", "@/components/ask/turn-view", "@/components/ask/work-line", "@/components/ask/answer", "@/components/ask/act-card", "@/components/ask/turn-changes", "@/components/ask/undo-turn"], message: "The composer draws no part of a turn; that belongs to turn-view and its parts." }] },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
