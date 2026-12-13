// docs/14 «TypeScript»: strict-type-checked; any, @ts-ignore, floating promise = алдаа.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/', 'coverage/', 'eslint.config.mjs'] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      // Nest-ийн @Module() класс хоосон байдаг.
      '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
      // CLAUDE.md дүрэм 9: PostgreSQL-д зөвхөн withTenant()-аар. Pool/Client-ийг шууд ашиглахыг
      // src/db/ (хаалга өөрөө) болон src/seed/ (tenant үүсгэх эзний алхам)-аас бусад газар хориглоно.
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'pg',
              message: 'Санд зөвхөн DatabaseService.withTenant()-аар хандана (CLAUDE.md дүрэм 9).',
              allowTypeImports: true,
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/db/**', 'src/seed/**', 'test/**'],
    rules: { '@typescript-eslint/no-restricted-imports': 'off' },
  },
);
