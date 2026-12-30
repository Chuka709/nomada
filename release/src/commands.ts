// Хүний өгөх тушаалууд. Алдаа бол `Refused` — шалтгааныг нь хэлээд юу ч өөрчлөхгүй.
import type { Stages } from './stage.ts';

export class Refused extends Error {}

/** `early` үе шатанд хамгийн багадаа. */
export const MIN_EARLY_MS = 30 * 60_000;
const PROBE_TIMEOUT_MS = 5_000;

export interface Targets {
  canaryWeb: string;
  canaryApi: string;
}

async function healthy(name: string, url: string): Promise<void> {
  let status: number;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), redirect: 'manual' });
    status = res.status;
    await res.body?.cancel();
  } catch {
    throw new Refused(`Шинэ хувилбарын ${name} хариу өгөхгүй байна: ${url}`);
  }
  if (status >= 400) throw new Refused(`Шинэ хувилбарын ${name} ${status} буцаалаа: ${url}`);
}

const needWatcher = (stages: Stages): void => {
  if (!stages.watched()) throw new Refused('Хянагч ажиллахгүй байна (pnpm watch): автомат буцаалтгүйгээр гаргахгүй.');
};
const check = async (t: Targets): Promise<void> => {
  await healthy('вэб', `${t.canaryWeb}/`);
  await healthy('API', `${t.canaryApi}/healthz`);
};

export async function start(stages: Stages, targets: Targets, reason: string): Promise<void> {
  if (stages.current() !== 'off') throw new Refused(`Гаргалт аль хэдийн явж байна: ${stages.current()}`);
  needWatcher(stages);
  await check(targets);
  stages.set('early', reason);
}

export async function promote(stages: Stages, targets: Targets, reason: string, early: boolean, now = Date.now()): Promise<void> {
  if (stages.current() !== 'early') throw new Refused(`Эхлээд start: одоо ${stages.current()}`);
  needWatcher(stages);
  const left = MIN_EARLY_MS - (now - (stages.since() ?? now));
  if (left > 0 && !early) throw new Refused(`Цөөн байгууллагад 30 минут ажиллуулна: ${Math.ceil(left / 60_000)} минут үлдсэн (--now алгасна).`);
  await check(targets);
  // Шалгаж байх хооронд хянагч (эсвэл хүн) буцаасан бол түүнийг дарахгүй.
  if (stages.current() !== 'early') throw new Refused('Энэ хооронд буцаагдсан: pnpm release status');
  stages.set('all', reason);
}

/** Хүн хэзээ ч, ямар ч нөхцөлд буцааж чадна. */
export const rollback = (stages: Stages, reason: string): void => {
  stages.set('off', `буцаалт: ${reason}`);
};

/** Одоогийн хувилбарын серверүүд шинэчлэгдсэний дараа: дараагийн гаргалтад бэлэн. */
export function finish(stages: Stages, reason: string): void {
  if (stages.current() !== 'all') throw new Refused(`Бүгдэд гараагүй байна: ${stages.current()}`);
  stages.set('off', `дууссан: ${reason}`);
}
