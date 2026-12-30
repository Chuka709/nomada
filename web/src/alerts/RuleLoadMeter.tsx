// Дүрмийн ачаалал ба хязгаар (M02): машин олон, геозон их дүрэм илүү зай эзэлнэ.
import { t } from '@/i18n/t';
import { loadLevel, loadText } from './rule-load';
import type { RuleLoad } from './rules-api';

const HINT = {
  ok: t('Асаалттай дүрмүүдийн хамрах машины нийлбэр. Геозонтой дүрэм илүү их эзэлнэ.'),
  near: t('Хязгаар дөхсөн. Шинэ дүрэмд бүх машины оронд хэрэгтэй бүлгээ сонгоорой.'),
  over: t(
    'Хязгаарт хүрсэн. Байгаа дүрмүүд ажиллана, шинээр нэмэх, асаахын тулд хэрэггүй дүрмээ унтраах эсвэл машиныг нь цөөлнө үү.',
  ),
} as const;

export function RuleLoadMeter({ load }: { load: RuleLoad }) {
  const level = loadLevel(load);
  return (
    <div className={`ar-load is-${level}`}>
      <p className="ar-load__head">
        <span className="nm-strong">{t('Дүрмийн ачаалал')}</span>
        <span className="nm-num">{loadText(load)}</span>
      </p>
      <div className="ar-load__bar" aria-hidden="true">
        <span style={{ width: `${String(Math.min(100, load.limit > 0 ? (load.cost / load.limit) * 100 : 100))}%` }} />
      </div>
      <p className={level === 'ok' ? 'nm-muted' : 'ar-load__warn'}>{HINT[level]}</p>
    </div>
  );
}
