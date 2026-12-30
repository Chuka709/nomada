// Mutation тест (docs/14): кодод алдаа оруулж, unit тест барьж байгааг хэмжинэ. `pnpm mutation`; шөнө бүр mutation-nightly.yml.
// Зөвхөн эрх, тооцооны модуль. Тариф, төлбөрийн тооцоо SQL функцэд тул энд орохгүй: db/postgres/tests шалгана.
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  packageManager: 'pnpm',
  plugins: ['@stryker-mutator/vitest-runner'],
  testRunner: 'vitest',
  vitest: { configFile: 'vitest.mutation.config.mts' },
  mutate: [
    'src/access/flags.ts',
    'src/admin/admin-auth.guard.ts',
    'src/auth/{api-key,auth.guard,rate-limiter,token-verifier}.ts',
    'src/alerts/{evaluate,zones,unblocked}.ts',
    'src/history/{trips,track}.ts',
    'src/reports/{segments,signals}.ts',
    'src/sensors/sensor.ts',
  ],
  // Алдаа, log-ийн бичвэрийг өөрчлөх нь тооцоо, эрхийн алдаа биш.
  mutator: { excludedMutations: ['StringLiteral'] },
  // Файл ачаалахад нэг удаа бодогддог тогтмол: mutant бүрд бүх тестийг давтдаг тул хугацааны 90%-ийг иднэ. PIT ч мөн алгасдаг.
  ignoreStatic: true,
  // Босгыг файл бүрээр scripts/ci/mutation-score.py шалгана.
  thresholds: { high: 85, low: 70, break: null },
  reporters: ['html', 'json'],
  tempDirName: '.stryker-tmp',
  concurrency: 3,
};
