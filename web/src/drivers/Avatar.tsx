/* eslint-disable @next/next/no-img-element -- зураг session cookie-той proxy-гоор ирдэг, илгээхдээ багасгасан */
import { initialsOf } from './driver-form';
import { photoUrl } from './drivers-api';

/** Жолоочийн зураг; байхгүй бол нэрийн эхний үсэг. Нэр нь хажууд бичигддэг тул дэлгэц уншигчид нууна. */
export function Avatar({
  driver,
  size,
}: {
  driver: { id: string; name: string; photo_id: string | null };
  size?: 'lg';
}) {
  const src = photoUrl(driver);
  return (
    <span className={size ? `drv-avatar drv-avatar--${size}` : 'drv-avatar'} aria-hidden="true">
      {src ? <img src={src} alt="" loading="lazy" decoding="async" /> : initialsOf(driver.name)}
    </span>
  );
}
