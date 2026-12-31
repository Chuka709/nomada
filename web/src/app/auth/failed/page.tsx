import type { Metadata } from 'next';
import { requestLanguage, serverText } from '@/i18n/server';
import { t } from '@/i18n/t';
import { serverEnv, STAFF } from '@/server/env';
import { safeReturnTo } from '@/server/session';
import { Logo } from '@/shell/Logo';

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await serverText())(t('Нэвтрэлт'))} — Nomada`, robots: { index: false } };
}

type Query = Record<string, string | string[] | undefined>;

// Нэвтэрч чадаагүй хүн энд ирнэ (`auth-flow.ts`). Клиент код ачаалахгүй: хэл нь серверт сонгогдоно.
export default async function LoginFailed({ searchParams }: { searchParams: Promise<Query> }) {
  const [text, q, lang] = await Promise.all([serverText(), searchParams, requestLanguage()]);
  const down = q['reason'] === 'server';
  const status = serverEnv().STATUS_URL;
  const to = safeReturnTo(typeof q['to'] === 'string' ? q['to'] : null, STAFF);
  return (
    <main className="blocked de-link" lang={lang}>
      <Logo />
      <div className="blocked__card login-failed">
        <h1>{text(down ? t('Нэвтрэх үйлчилгээ түр ажиллахгүй байна') : t('Нэвтрэлт дуусаагүй байна'))}</h1>
        <p>
          {text(
            down
              ? t('Нэг, хоёр минутын дараа дахин оролдоно уу.')
              : t('Нэвтрэх хуудас удаан нээлттэй байсан, эсвэл өөр цонхонд нээгдсэн байж болно. Дахин нэвтэрнэ үү.'),
          )}
        </p>
        <a className="nm-btn nm-btn--primary blocked__link" href={`/auth/login?to=${encodeURIComponent(to)}`}>
          {text(down ? t('Дахин оролдох') : t('Дахин нэвтрэх'))}
        </a>
        {down ? (
          status && (
            <p className="login-failed__more">
              <a href={status}>{text(t('Системийн төлөв харах'))}</a>
            </p>
          )
        ) : (
          <p className="login-failed__more">
            {text(
              t('Дахин ингэвэл хаягийг өөр апп дотроос биш, Chrome эсвэл Safari хөтчөөр нээж, cookie зөвшөөрнө үү.'),
            )}
          </p>
        )}
      </div>
    </main>
  );
}
