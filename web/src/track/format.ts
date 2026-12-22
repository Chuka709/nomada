// Хөтчүүд `mn-MN`-ийг бүрэн дэмждэггүй (AM/PM гарна) — гараар: «12/16 13:07».
const pad = (n: number): string => String(n).padStart(2, '0');

export const fmtTime = (ms: number): string => {
  const d = new Date(ms);
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
export const fmtDur = (ms: number): string => {
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${String(m)} мин` : `${String(Math.floor(m / 60))} ц ${String(m % 60)} мин`;
};
