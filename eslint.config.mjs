import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/** Packages are imported through their public entry point only. */
const PUBLIC_ENTRY_POINTS = {
  group: ['@playbook/db/src/*', '@playbook/*/src/*'],
  message: 'Import packages through their public entry point.',
};

/**
 * @playbook/ai depends on @playbook/core, so core never imports it, in any form.
 * Core services reach AI through aiGateway() (packages/core/src/ai-gateway).
 */
const NO_AI_IN_CORE =
  'packages/core never imports @playbook/ai. Call aiGateway() from core/ai-gateway.';
const AI_SPECIFIER = '/^@playbook\\/ai(\\/|$)/';

/**
 * The runner and steps in @playbook/automation import @playbook/core, so core imports only the self-contained
 * validator subpaths, never the package root or any other part of it.
 */
const AUTOMATION_IN_CORE =
  'packages/core imports @playbook/automation only through @playbook/automation/validate, /validate/tools or /explain: the package root brings in the runner, which imports core.';
const AUTOMATION_SPECIFIER =
  '/^@playbook\\/automation(\\/(?!(validate|validate\\/tools|explain)$).*)?$/';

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
      // Hidden folders: local tool data, not part of the project.
      '.*/**',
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
          paths: [
            { name: '@playbook/ai', message: NO_AI_IN_CORE },
            { name: '@playbook/automation', message: AUTOMATION_IN_CORE },
          ],
          patterns: [
            PUBLIC_ENTRY_POINTS,
            { group: ['@playbook/ai/*'], message: NO_AI_IN_CORE },
            {
              // Any subpath but the three, exactly (the root is refused under paths above).
              regex: '^@playbook/automation/(?!(validate|validate/tools|explain)$)',
              message: AUTOMATION_IN_CORE,
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        // import('@playbook/ai'), require('@playbook/ai'), typeof import('@playbook/ai'), import x = require(...)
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
        // The same four forms for @playbook/automation, outside its validator subpaths.
        {
          selector: `ImportExpression[source.value=${AUTOMATION_SPECIFIER}]`,
          message: AUTOMATION_IN_CORE,
        },
        {
          selector: `CallExpression[callee.name='require'][arguments.0.value=${AUTOMATION_SPECIFIER}]`,
          message: AUTOMATION_IN_CORE,
        },
        {
          selector: `TSImportType[argument.literal.value=${AUTOMATION_SPECIFIER}]`,
          message: AUTOMATION_IN_CORE,
        },
        {
          selector: `TSExternalModuleReference[expression.value=${AUTOMATION_SPECIFIER}]`,
          message: AUTOMATION_IN_CORE,
        },
      ],
    },
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly' } },
  },
);
