import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import {
  casts,
  everywhere,
  leftOut,
  plugins,
  product,
} from '../../eslint.shared.mjs';

/** What the interface may not write. */
const drawing = [
  {
    selector:
      ':matches(JSXAttribute[name.name="dangerouslySetInnerHTML"], Property[key.name="dangerouslySetInnerHTML"])',
    message: 'Draw untrusted text as text, never as HTML.',
  },
  {
    selector:
      'MemberExpression[property.name=/^(innerHTML|outerHTML|insertAdjacentHTML|setHTMLUnsafe|createContextualFragment)$/]',
    message: 'Draw untrusted text as text, never as HTML.',
  },
  {
    selector:
      ':matches(Literal[value=/^(#[0-9a-f]{3,8}$|(rgb|hsl|oklch)a?\\()/i], TemplateElement[value.raw=/\\b(rgb|hsl|oklch)a?\\(/i])',
    message: 'Colors come from src/theme.css.',
  },
];

export default defineConfig(
  globalIgnores([
    '**/dist/**',
    '**/target/**',
    '**/.private/**',
    '**/.tmp/**',
    'src-tauri/gen/**',
  ]),
  {
    files: ['eslint.config.mjs'],
    extends: [js.configs.recommended],
  },
  {
    files: ['scripts/**/*.mjs'],
    extends: [js.configs.recommended],
    languageOptions: {
      globals: { fetch: 'readonly', process: 'readonly', URL: 'readonly' },
    },
  },
  {
    files: ['{src,test,e2e,scripts}/**/*.{ts,tsx}', 'vite.config.ts'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
    ],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins,
    rules: {
      ...everywhere,
      // A value left out of the list is an old one the next time.
      'react-hooks/exhaustive-deps': 'error',
    },
  },
  {
    // Message text is untrusted: it is only ever drawn as text, and nothing is loaded from outside.
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      ...product,
      'no-restricted-globals': [
        'error',
        ...['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource'].map(
          (name) => ({
            name,
            message: 'The window has no network. Ask the Rust side.',
          }),
        ),
      ],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-restricted-syntax': ['error', ...drawing, casts],
    },
  },
  {
    files: ['src/**/*.test.{ts,tsx}'],
    rules: {
      ...Object.fromEntries(Object.keys(product).map((rule) => [rule, 'off'])),
      'no-restricted-syntax': ['error', ...drawing, ...leftOut],
    },
  },
  {
    files: ['{test,e2e}/**/*.{ts,tsx}'],
    rules: { 'no-restricted-syntax': ['error', ...leftOut] },
  },
);
