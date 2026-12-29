'use client';
import { useEffect, useRef, useState } from 'react';
import { type Address, addressKey, createAddressBook, type LatLon } from './addresses-api';

const book = createAddressBook();
const NONE: ReadonlyMap<string, Address> = new Map();

/**
 * Цэгүүдийн хаяг, `addressKey`-ээр. Ирээгүй, алдаа гарсан бол байхгүй: дуудагч координатаа харуулна. Цэг солигдоход шинэ
 * хариу иртэл өмнөх хариу үлдэнэ. `everyMs` — явж байгаа машинд: үүнээс ойр асуухгүй.
 */
export function useAddresses(points: readonly LatLon[], everyMs = 0): ReadonlyMap<string, Address> {
  const [found, setFound] = useState(NONE);
  const askedAt = useRef(0);
  const asked = useRef(0);
  const shown = useRef(0);
  const keys = [...new Set(points.map(addressKey))].join(' ');
  useEffect(() => {
    if (keys === '') return;
    const ask = () => {
      askedAt.current = Date.now();
      const n = (asked.current += 1);
      const list = keys.split(' ').map((k) => {
        const [lat, lon] = k.split(',').map(Number);
        return { lat: lat ?? 0, lon: lon ?? 0 };
      });
      book.find(list).then(
        (m) => {
          // Цэг дахин солигдсон ч хариуг хаяхгүй: хурдан явж байгаа машинд хэзээ ч хаяг гарахгүй болно.
          if (n < shown.current) return;
          shown.current = n;
          setFound(m);
        },
        (err: unknown) => {
          console.warn('Хаяг ачаалагдсангүй:', err);
          // Хуучин хаягийг шинэ координаттай хамт үлдээхгүй.
          if (n >= shown.current) setFound(NONE);
        },
      );
    };
    const timer = setTimeout(ask, Math.max(0, askedAt.current + everyMs - Date.now()));
    return () => {
      clearTimeout(timer);
    };
  }, [keys, everyMs]);
  return found;
}
