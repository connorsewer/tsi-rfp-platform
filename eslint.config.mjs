import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const NEXT_LINK = { name: "next/link", message: "Import Link from @/components/ui/link: it fetches a page ahead only when a person points at the link (D-556)." };
// Provider-neutral (D-011): every model call goes through the Vercel AI SDK and checkedModel, never a provider's own SDK or an agent framework.
const PROVIDER_MESSAGE = "Models are reached only through the Vercel AI SDK and checkedModel (provider-neutral, D-011).";
const PROVIDER_SDKS = ["@anthropic-ai/sdk", "@anthropic-ai/claude-agent-sdk", "openai"].map((name) => ({ name, message: PROVIDER_MESSAGE }));
const PROVIDER_SUBPATHS = { group: ["@anthropic-ai/*", "openai/*"], message: PROVIDER_MESSAGE };
// D-142: the mailer is the one place mail leaves the app, behind the Email switch.
const MAIL_MESSAGE = "Send mail only through src/lib/email/mailer.ts, which holds the Email switch (D-142).";
const MAIL = { name: "nodemailer", message: MAIL_MESSAGE };
const MAIL_SUBPATHS = { group: ["nodemailer/*"], message: MAIL_MESSAGE };
const LIB_NOT_COMPONENTS = { group: ["@/components/*", "**/components/*"], message: "lib must not import from components; move the helper into lib and re-export it from the component." };
/**
 * The import rule for one block. A later block's rule replaces an earlier one for its files, so every block builds
 * its rule here and keeps the app-wide bans. `mail` is true only for the mailer, `link` only for the Link wrapper. This rule reads import and export
 * statements; it does not see require() or a dynamic import(), which src does not use for these modules.
 */
const restrictedImports = ({ mail = false, link = false, patterns = [] } = {}) => [
  "error",
  { paths: [...(link ? [] : [NEXT_LINK]), ...PROVIDER_SDKS, ...(mail ? [] : [MAIL])], patterns: [PROVIDER_SUBPATHS, ...(mail ? [] : [MAIL_SUBPATHS]), ...patterns] },
];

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
  // never on sight. That file alone may import next/link, and keeps every other ban.
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": restrictedImports(),
    },
  },
  {
    files: ["src/components/ui/link.tsx"],
    rules: {
      "no-restricted-imports": restrictedImports({ link: true }),
    },
  },
  // Server code never reaches into components (CONVENTIONS.libNotComponents, rules.ts): the pure helpers live in lib and
  // components re-export them. CI runs lint on every PR, so this rule is the one guard for that line.
  {
    files: ["src/lib/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": restrictedImports({ patterns: [LIB_NOT_COMPONENTS] }),
    },
  },
  // Ask's composer takes the question; a turn's refusal, steps, answer and acts belong to the turn's own parts.
  {
    files: ["src/components/ask/composer.tsx"],
    rules: {
      "no-restricted-imports": restrictedImports({
        patterns: [{ group: ["./turn-view", "./work-line", "./answer", "./act-card", "./turn-changes", "./undo-turn", "@/components/ask/turn-view", "@/components/ask/work-line", "@/components/ask/answer", "@/components/ask/act-card", "@/components/ask/turn-changes", "@/components/ask/undo-turn"], message: "The composer draws no part of a turn; that belongs to turn-view and its parts." }],
      }),
    },
  },
  // The mailer is the one file that may import nodemailer; it keeps the lib rule's other paths and patterns.
  {
    files: ["src/lib/email/mailer.ts"],
    rules: {
      "no-restricted-imports": restrictedImports({ mail: true, patterns: [LIB_NOT_COMPONENTS] }),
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
