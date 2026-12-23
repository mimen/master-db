import js from '@eslint/js';
import typescript from '@typescript-eslint/eslint-plugin';
import typescriptParser from '@typescript-eslint/parser';
import importPlugin from 'eslint-plugin-import';
import globals from 'globals';

export default [
  {
    // app/ and apps/imsg/ lint with their own configs (`lint:app`, `lint:imsg`); .claude/ holds agent worktrees and skills.
    ignores: ['**/node_modules/**', '**/convex/_generated/**', '**/dist/**', '**/.worktrees/**', 'app/**', 'apps/**', '.claude/**'],
  },
  js.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      parser: typescriptParser,
      parserOptions: {
        ecmaVersion: 2020,
        sourceType: 'module',
        project: './tsconfig.json',
      },
      globals: {
        process: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        crypto: 'readonly',
        atob: 'readonly',
        btoa: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
      },
    },
    plugins: {
      '@typescript-eslint': typescript,
      'import': importPlugin,
    },
    rules: {
      ...typescript.configs.recommended.rules,
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],
      'import/order': [
        'error',
        {
          groups: ['builtin', 'external', 'internal', 'parent', 'sibling', 'index'],
          'newlines-between': 'always',
          alphabetize: {
            order: 'asc',
            caseInsensitive: true,
          },
        },
      ],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      'no-multiple-empty-lines': ['error', { max: 1, maxEOF: 1, maxBOF: 0 }],
      'no-trailing-spaces': ['error', { skipBlankLines: false, ignoreComments: false }],
    },
    settings: {
      'import/resolver': {
        typescript: {},
      },
    },
  },
  {
    // Every write to a row a device keeps has to reach the change log (convex/comma/changeLog.ts).
    files: ['convex/comma/**/*.ts', 'convex/identity/**/*.ts'],
    // changeLog.ts is the one place that wraps the plain builders.
    ignores: ['**/*.test.ts', '**/*.vitest.ts', 'convex/comma/changeLog.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          group: ['**/_generated/server'],
          importNames: ['mutation', 'internalMutation'],
          message: 'Import it from convex/comma/changeLog, so devices hear about the write.',
        }],
      }],
    },
  },
  {
    files: ['vitest.setup.ts'],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
  },
  {
    files: ['**/*.config.js', '**/*.config.cjs'],
    languageOptions: {
      globals: {
        ...globals.node,
        require: 'readonly',
      },
    },
  },
  {
    // The engine server runs under Bun.
    files: ['engine/**/*.ts'],
    languageOptions: {
      globals: {
        Bun: 'readonly',
      },
    },
  },
  {
    // CLI scripts run under Bun — full Node globals + console output IS the UX.
    files: ['scripts/**/*.ts'],
    languageOptions: {
      globals: {
        ...globals.node,
        Bun: 'readonly',
      },
    },
    rules: {
      'no-console': 'off',
    },
  },
  {
    files: ['**/*.test.ts', '**/*.test.tsx', '**/*.spec.ts', '**/*.spec.tsx', '**/test_utils/**/*.ts'],
    languageOptions: {
      globals: {
        describe: 'readonly',
        test: 'readonly',
        expect: 'readonly',
        it: 'readonly',
        beforeEach: 'readonly',
        afterEach: 'readonly',
        beforeAll: 'readonly',
        afterAll: 'readonly',
        vi: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
      },
    },
  },
];