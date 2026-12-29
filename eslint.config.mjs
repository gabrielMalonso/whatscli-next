import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';
import {
  casts,
  everywhere,
  leftOut,
  plugins,
  product,
} from './eslint.shared.mjs';

export default defineConfig(
  globalIgnores([
    '**/dist/**',
    '**/.private/**',
    '**/.tmp/**',
    '**/auth_info*/**',
    '**/credentials/**',
    '**/sessions/**',
    '**/state/**',
    '**/media/**',
    '**/backups/**',
  ]),
  {
    files: ['eslint.*.mjs'],
    extends: [js.configs.recommended],
  },
  {
    files: ['src/**/*.ts', 'scripts/**/*.ts', 'test/**/*.ts'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins,
    rules: everywhere,
  },
  {
    files: ['src/**/*.ts'],
    rules: { ...product, 'no-restricted-syntax': ['error', casts] },
  },
  {
    files: ['scripts/**/*.ts'],
    rules: { 'no-restricted-syntax': ['error', casts] },
  },
  {
    files: ['test/**/*.ts'],
    rules: { 'no-restricted-syntax': ['error', ...leftOut] },
  },
);
