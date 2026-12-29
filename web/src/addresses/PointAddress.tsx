'use client';
// Нэг байршил: хаяг (өөрийн геозон эхэнд), доор нь координат. Хаяг мэдэгдэхгүй бол координат ганцаараа.
import { addressKey, addressText, type LatLon } from './addresses-api';
import { useAddresses } from './use-addresses';

const EVERY_MS = 10_000;

export function PointAddress({ at }: { at: LatLon }) {
  const found = useAddresses([at], EVERY_MS);
  // Явж байхад шинэ хаяг иртэл сүүлийнхийг үлдээнэ: мөр анивчиж, самбар үсрэхгүй.
  const text = addressText(found.get(addressKey(at)) ?? [...found.values()][0]);
  const coordinates = `${at.lat.toFixed(5)}, ${at.lon.toFixed(5)}`;
  if (text === null) return coordinates;
  return (
    <>
      {text}
      <small className="point-address__at">{coordinates}</small>
    </>
  );
}
