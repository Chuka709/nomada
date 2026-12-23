// web/-тэй ижил дүрэм (docs/14). Хуулсан файлыг тэнд шалгадаг тул энд алгасна.
import { readFileSync } from 'node:fs';
import js from '@eslint/js';
import nextVitals from 'eslint-config-next/core-web-vitals';
import tseslint from 'typescript-eslint';

const copies = readFileSync(new URL('.gitignore', import.meta.url), 'utf8')
  .split('\n')
  .filter((l) => l.startsWith('/src/'))
  .map((l) => l.slice(1));

export default tseslint.config(
  { ignores: ['.next/', 'node_modules/', 'next-env.d.ts', 'eslint.config.mjs', ...copies] },
  ...nextVitals,
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  {
    files: ['scripts/**/*.mjs'],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: { ...tseslint.configs.disableTypeChecked.languageOptions, globals: { console: 'readonly' } },
  },
);
