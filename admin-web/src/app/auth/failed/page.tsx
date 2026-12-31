import type { Metadata } from 'next';
import { serverEnv } from '@/server/env';

export const metadata: Metadata = { title: 'Нэвтрэлт' };

// Нэвтэрч чадаагүй ажилтан энд ирнэ (`web/src/server/auth-flow.ts`).
export default async function LoginFailed({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const down = (await searchParams)['reason'] === 'server';
  const status = serverEnv().STATUS_URL;
  return (
    <main className="nm-empty">
      <strong>{down ? 'Нэвтрэх үйлчилгээ түр ажиллахгүй байна' : 'Нэвтрэлт дуусаагүй байна'}</strong>
      <p>
        {down
          ? 'Нэг, хоёр минутын дараа дахин оролдоно уу.'
          : 'Нэвтрэх хуудас удаан нээлттэй байсан, эсвэл өөр цонхонд нээгдсэн байж болно. Дахин нэвтэрнэ үү.'}
      </p>
      <a className="nm-btn nm-btn--primary" href="/auth/login">
        {down ? 'Дахин оролдох' : 'Дахин нэвтрэх'}
      </a>
      {down && status && <a href={status}>Системийн төлөв харах</a>}
    </main>
  );
}
