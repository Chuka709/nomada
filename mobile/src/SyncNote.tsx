// Илгээгдээгүй зүйл, хуучирсан жагсаалтыг үргэлж харуулна (ADR-0022 §5).
import { Pressable } from 'react-native';
import { useRouter } from 'expo-router';
import { Button, Card, T } from '@/ui';
import { useWork } from '@/work';
import { t } from '@/i18n/t';

export function SyncNote() {
  const { items, error, notice, clearNotice } = useWork();
  const router = useRouter();
  const stuck = items.filter((i) => i.problem !== null).length;
  const why =
    error?.kind === 'offline'
      ? t('Сүлжээ ормогц илгээгдэнэ.')
      : error
        ? t('Удахгүй дахин оролдоно.')
        : t('Илгээж байна…');
  return (
    <>
      {notice ? (
        <Card tone="warning">
          <T size="small">{notice}</T>
          <Button label={t('Ойлголоо')} kind="secondary" onPress={clearNotice} />
        </Card>
      ) : null}
      {items.length > 0 ? (
        <Pressable
          role="link"
          onPress={() => {
            router.push('/me');
          }}
        >
          <Card tone="warning">
            <T style={{ fontWeight: '600' }}>
              {stuck > 0 ? t('Анхаарах {0} үйлдэл байна', stuck) : t('Илгээгдээгүй: {0}', items.length)}
            </T>
            <T size="small">{stuck > 0 ? t('Дарж шалтгааныг нь үзнэ үү.') : why}</T>
          </Card>
        </Pressable>
      ) : error ? (
        <Card tone="warning">
          <T size="small">
            {error.kind === 'offline' ? t('Сүлжээгүй байна. Сүүлд хадгалсан жагсаалт.') : error.message}
          </T>
        </Card>
      ) : null}
    </>
  );
}
