// Сервер энэ хувилбарыг хүлээж авахаа больсон (426, ADR-0037). Сүлжээгүй үед шинэчлэх боломжгүй тул хаахгүй: хадгалснаараа ажиллана.
let outdated = false;
const listeners = new Set<() => void>();

export const isOutdated = (): boolean => outdated;
export function setOutdated(next: boolean): void {
  if (outdated === next) return;
  outdated = next;
  for (const tell of listeners) tell();
}
export function onOutdated(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
