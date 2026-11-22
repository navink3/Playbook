import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/** Packages are imported through their public entry point only. */
const PUBLIC_ENTRY_POINTS = {
  group: ['@hub/db/src/*', '@hub/*/src/*'],
  message: 'Import packages through their public entry point.',
};

/**
 * Change request 022 C: @hub/ai depends on @hub/core, so core never imports it, in any form.
 * Core services reach AI through aiGateway() (packages/core/src/ai-gateway).
 */
const NO_AI_IN_CORE = 'packages/core never imports @hub/ai. Call aiGateway() from core/ai-gateway.';
const AI_SPECIFIER = '/^@hub\\/ai(\\/|$)/';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/.next/**',
      '**/dist/**',
      'packages/db/migrations/**',
      'test-results/**',
      'playwright-report/**',
      'apps/web/next-env.d.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-restricted-imports': [
        'error',
        {
          patterns: [PUBLIC_ENTRY_POINTS],
        },
      ],
    },
  },
  {
    files: ['packages/core/src/**/*.{ts,tsx,mts,cts,js,mjs}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [{ name: '@hub/ai', message: NO_AI_IN_CORE }],
          patterns: [PUBLIC_ENTRY_POINTS, { group: ['@hub/ai/*'], message: NO_AI_IN_CORE }],
        },
      ],
      'no-restricted-syntax': [
        'error',
        // import('@hub/ai'), require('@hub/ai'), typeof import('@hub/ai'), import x = require(...)
        { selector: `ImportExpression[source.value=${AI_SPECIFIER}]`, message: NO_AI_IN_CORE },
        {
          selector: `CallExpression[callee.name='require'][arguments.0.value=${AI_SPECIFIER}]`,
          message: NO_AI_IN_CORE,
        },
        {
          selector: `TSImportType[argument.literal.value=${AI_SPECIFIER}]`,
          message: NO_AI_IN_CORE,
        },
        {
          selector: `TSExternalModuleReference[expression.value=${AI_SPECIFIER}]`,
          message: NO_AI_IN_CORE,
        },
      ],
    },
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly' } },
  },
);
