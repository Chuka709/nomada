'use client';
// Нэг байршил: хаяг (өөрийн геозон эхэнд), доор нь координат. Хаяг мэдэгдэхгүй бол координат ганцаараа.
import { addressKey, addressText, type LatLon } from './addresses-api';
import { useAddresses } from './use-addresses';

const EVERY_MS = 10_000;

/** Нэг цэгийн хаяг; мэдэгдэхгүй бол `null`. Явж байхад шинэ хаяг иртэл сүүлийнхийг үлдээнэ: мөр анивчиж, самбар үсрэхгүй. */
export function usePointAddress(at: LatLon | null): string | null {
  const found = useAddresses(at ? [at] : [], EVERY_MS);
  return at && addressText(found.get(addressKey(at)) ?? [...found.values()][0]);
}

export function PointAddress({ at }: { at: LatLon }) {
  const text = usePointAddress(at);
  const coordinates = `${at.lat.toFixed(5)}, ${at.lon.toFixed(5)}`;
  if (text === null) return coordinates;
  return (
    <>
      {text}
      <small className="point-address__at">{coordinates}</small>
    </>
  );
}
