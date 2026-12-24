// docs/14 «TypeScript»: strict-type-checked; any, @ts-ignore, floating promise = алдаа. + Next.js-ийн дүрэм.
import js from '@eslint/js';
import nextVitals from 'eslint-config-next/core-web-vitals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['.next/', 'node_modules/', 'public/maplibre/', 'public/m/', 'next-env.d.ts', 'eslint.config.mjs'] },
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
    // Хөтөч шууд ажиллуулдаг, build-гүй JS.
    files: ['public/alert-sw.js'],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      ...tseslint.configs.disableTypeChecked.languageOptions,
      globals: { self: 'readonly', URL: 'readonly' },
    },
  },
  {
    // Node-ийн туслах скриптүүд (JS): төрлийн мэдээлэлгүй дүрмээр.
    files: ['scripts/**/*.mjs'],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      ...tseslint.configs.disableTypeChecked.languageOptions,
      globals: { console: 'readonly' },
    },
  },
);
