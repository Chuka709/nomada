// docs/14 «TypeScript»: strict-type-checked; any, @ts-ignore, floating promise = алдаа.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const DB_ONLY = 'Санд зөвхөн DatabaseService.withTenant()-аар хандана (CLAUDE.md дүрэм 9).';

// require('pg'), import('pg'), DB_POOL-ийг DI-аас авах замаар тойрохыг хаана (security-auditor №5).
const DIRECT_DB_ACCESS = [
  { selector: "CallExpression[callee.name='require'][arguments.0.value=/^pg(-pool)?($|\\u002F)/]", message: DB_ONLY },
  { selector: "ImportExpression[source.value=/^pg(-pool)?($|\\u002F)/]", message: DB_ONLY },
  { selector: "CallExpression[callee.property.name='get'][arguments.0.name='DB_POOL']", message: DB_ONLY },
];

// SQL текстийг string залгаж үүсгэхгүй — утгыг зөвхөн $1, $2 параметрээр (critical-reviewer №2: SQLi нь
// withTenant-ийн tenant context-ийг нэг statement дотор сольж болзошгүй).
const SQL_MSG = 'SQL текстийг string залгаж үүсгэхгүй — утгыг $1, $2 параметрээр дамжуул.';
const SQL_INTERPOLATION = [
  { selector: "CallExpression[callee.property.name='query'] > TemplateLiteral.arguments:first-child[expressions.length>0]", message: SQL_MSG },
  { selector: "CallExpression[callee.property.name='query'] > BinaryExpression.arguments:first-child", message: SQL_MSG },
  { selector: "CallExpression[callee.property.name='query'] > CallExpression.arguments:first-child[callee.property.name=/^(concat|join|replace)$/]", message: SQL_MSG },
];

export default tseslint.config(
  { ignores: ['dist/', 'coverage/', '.stryker-tmp/', 'reports/', 'eslint.config.mjs', 'stryker.config.mjs'] },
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
            { name: 'pg', message: DB_ONLY, allowTypeImports: true },
            { name: 'pg-pool', message: DB_ONLY },
          ],
          patterns: [{ group: ['pg/*', 'pg-pool/*'], message: DB_ONLY }],
        },
      ],
      'no-restricted-syntax': ['error', ...DIRECT_DB_ACCESS, ...SQL_INTERPOLATION],
    },
  },
  {
    // Хаалга өөрөө ба seed: pg-г шууд ашиглана, гэхдээ SQL-ийг string залгаж үүсгэхгүй.
    files: ['src/db/**', 'src/seed/**'],
    rules: {
      '@typescript-eslint/no-restricted-imports': 'off',
      'no-restricted-syntax': ['error', ...SQL_INTERPOLATION],
    },
  },
  {
    files: ['test/**'],
    rules: { '@typescript-eslint/no-restricted-imports': 'off', 'no-restricted-syntax': 'off' },
  },
);
