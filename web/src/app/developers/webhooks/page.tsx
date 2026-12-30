import type { Metadata } from 'next';
import { DocsPage } from '@/api-docs/DocsPage';
import { sayer } from '@/api-docs/text';
import { WebhookGuide } from '@/api-docs/WebhookGuide';
import { requestLanguage } from '@/i18n/server';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Webhook — Nomada API' };

export default async function WebhooksPage() {
  const lang = await requestLanguage();
  const say = sayer(lang);
  return (
    <DocsPage say={say} lang={lang} current="/developers/webhooks">
      <WebhookGuide say={say} />
    </DocsPage>
  );
}
