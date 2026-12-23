import { expiryOf } from './driver-form';

/** Үнэмлэхийн хугацаа: хэвийн үед огноо, дөхсөн/дууссан үед анхааруулга. */
export function LicenceExpiry({ day, withDate }: { day: string | null; withDate?: boolean }) {
  const e = expiryOf(day, new Date());
  if (!e) return null;
  if (e.level === 'ok') return <span className="nm-num">{e.text}</span>;
  return (
    <>
      {withDate && <span className="nm-num">{day} </span>}
      <span className="drv-expiry" data-level={e.level}>
        {e.text}
      </span>
    </>
  );
}
