import { pageTitle, serverText } from '@/i18n/server';
import { t } from '@/i18n/t';
import { Logo } from '@/shell/Logo';

export const generateMetadata = pageTitle(t('Хуудас олдсонгүй'));

// Next-ийн бэлэн 404 нь англи, inline `<style>`-тай (CSP хаадаг). Серверт зурна: клиент хэсэг нь бүх хуудсыг томруулна.
export default async function NotFound() {
  const text = await serverText();
  return (
    <main className="blocked de-link">
      <Logo />
      <div className="blocked__card">
        <h1>{text(t('Хуудас олдсонгүй'))}</h1>
        <p>{text(t('Хаяг буруу, эсвэл хуудсыг устгасан байна.'))}</p>
        {/* Бүрэн ачаална: нэвтрээгүй бол нэвтрэх хуудас руу өөр хаягт чиглүүлнэ. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a className="nm-btn nm-btn--primary blocked__link" href="/">
          {text(t('Эхлэл рүү буцах'))}
        </a>
      </div>
    </main>
  );
}
