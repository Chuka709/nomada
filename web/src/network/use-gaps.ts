'use client';
// Холбоогүй машинуудын тайлбар. Нэмэлт мэдээлэл тул эрхгүй, алдаатай үед чимээгүй: үндсэн дэлгэц хэвээр ажиллана.
import { useEffect, useState } from 'react';
import { type Gap, loadGaps } from './gaps-api';

const EVERY_MS = 10 * 60_000;

export function useGaps(unitIds: readonly string[]): readonly Gap[] {
  const key = [...unitIds].sort().join(',');
  const [gaps, setGaps] = useState<readonly Gap[]>([]);
  useEffect(() => {
    if (key === '') return;
    let gone = false;
    const run = () => {
      loadGaps(key.split(',')).then(
        (list) => {
          if (!gone) setGaps(list);
        },
        (err: unknown) => {
          console.warn('Сүлжээний тайлбар ачаалагдсангүй:', err);
        },
      );
    };
    run();
    const timer = setInterval(() => {
      if (!document.hidden) run();
    }, EVERY_MS);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [key]);
  return gaps;
}
