import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { DocsPage } from '@/api-docs/DocsPage';
import { OperationView } from '@/api-docs/OperationView';
import { findOperation } from '@/api-docs/spec';
import { requestSay, sayer } from '@/api-docs/text';
import { requestLanguage } from '@/i18n/server';
import { serverEnv } from '@/server/env';

export const dynamic = 'force-dynamic';

interface Props {
  params: Promise<{ operation: string }>;
}
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const op = findOperation((await params).operation);
  const say = await requestSay();
  return { title: op ? `${say(op.title)} — Nomada API` : 'Nomada API' };
}

export default async function OperationPage({ params }: Props) {
  const op = findOperation((await params).operation);
  if (!op) notFound();
  const lang = await requestLanguage();
  const say = sayer(lang);
  return (
    <DocsPage say={say} lang={lang} current={`/developers/${op.slug}`}>
      <OperationView op={op} base={serverEnv().API_PUBLIC_URL} say={say} />
    </DocsPage>
  );
}
