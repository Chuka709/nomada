// Илгээж буй мессежүүд, жолоочоор. Өөр яриа руу шилжихэд ч үргэлжилж, бүтээгүй нь буцаж ороход «Дахин илгээх»-тэй харагдана.
// Хуудас хаагдахад арилна.
import { useSyncExternalStore } from 'react';
import type { Outgoing } from './chat-api';

export interface Sending extends Outgoing {
  uri: string | null;
  error: string | null;
}
const NONE: readonly Sending[] = [];
const items = new Map<string, readonly Sending[]>();
const listeners = new Set<() => void>();

export function changeOutbox(driver: string, f: (old: readonly Sending[]) => readonly Sending[]): void {
  items.set(driver, f(items.get(driver) ?? NONE));
  for (const l of listeners) l();
}
export const outboxOf = (driver: string): readonly Sending[] => items.get(driver) ?? NONE;
export const patchOutbox = (driver: string, id: string, error: string | null): void => {
  changeOutbox(driver, (s) => s.map((x) => (x.id === id ? { ...x, error } : x)));
};
/** Илгээгдсэн эсвэл больсон. */
export function dropFromOutbox(driver: string, m: Sending): void {
  changeOutbox(driver, (s) => s.filter((x) => x.id !== m.id));
  if (m.uri) URL.revokeObjectURL(m.uri);
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
export const useOutbox = (driver: string): readonly Sending[] =>
  useSyncExternalStore(
    subscribe,
    () => outboxOf(driver),
    () => NONE,
  );
