// nginx-ийн `release` хэлбэрийн мөр → хүсэлтийн үр дүн.
export type Ring = 'stable' | 'canary';
export interface Sample {
  /** unix мс */
  at: number;
  ring: Ring;
  bad: boolean;
  /** Хариу эхлэх хүртэл, с; серверт хүрээгүй бол байхгүй. */
  seconds: number | null;
}

/** Хэрэглэгч хүлээж чадалгүй салсан (499) хүсэлт үүнээс удаан бол манай алдаа; богино нь хуудас сольсон. */
const HUNG_S = 5;

export function parseLine(line: string): Sample | null {
  const [msec, ring, status, total, header] = line.trim().split(' ');
  const at = Number(msec) * 1000;
  const code = Number(status);
  if (!Number.isFinite(at) || at <= 0 || !Number.isInteger(code) || (ring !== 'stable' && ring !== 'canary')) return null;
  // Нөөц файлыг хоёр хувилбараас асуухад «0.001 : 0.002» болдог; `-` — серверт хүрээгүй.
  const seconds = Number(header);
  const bad = code >= 500 || (code === 499 && Number(total) >= HUNG_S);
  return { at, ring, bad, seconds: header && Number.isFinite(seconds) ? seconds : null };
}
