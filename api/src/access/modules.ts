// Модуль (ADR-0024 §2): байгууллагад тусад нь асаадаг, үнэтэй хэсэг. Сангийн `app.module` domain-тэй яг ижил байна.
// Үндсэн хэсэг (газрын зураг, түүх, машин, жолооч, цэг, хэрэглэгч, төлбөр) модульгүй, үргэлж нээлттэй.
import { ForbiddenException, SetMetadata } from '@nestjs/common';

export const MODULES = ['alerts', 'reports', 'delivery', 'commands', 'integration'] as const;
export type Module = (typeof MODULES)[number];
export const isModule = (x: string): x is Module => (MODULES as readonly string[]).includes(x);

export const NEEDS_MODULE = 'nomada:needsModule';
/** Модуль унтарсан байгууллагад 403 `module_not_enabled`. Модульд хамаарах controller бүрд (test/int/modules.int.test.ts шалгана). */
export const NeedsModule = (module: Module): MethodDecorator & ClassDecorator => SetMetadata(NEEDS_MODULE, module);

export const moduleOff = (module: Module): ForbiddenException =>
  new ForbiddenException({ statusCode: 403, error: 'Forbidden', code: 'module_not_enabled', message: `Модуль идэвхгүй: ${module}` });
