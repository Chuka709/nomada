import { ConflictException } from '@nestjs/common';

/** Анхааруулгын дүрэм ашиглаж буй бүлэг, геозоныг устгахад FK (`alert_rule_uses_*`) татгалзана → ойлгомжтой 409. */
export async function guardRuleUse<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const e = err as { code?: unknown; constraint?: unknown } | null;
    if (e?.code === '23503' && typeof e.constraint === 'string' && e.constraint.startsWith('alert_rule_uses_')) {
      throw new ConflictException('Анхааруулгын дүрэмд ашиглагдаж байна. Эхлээд дүрмээс хасна уу');
    }
    throw err;
  }
}
