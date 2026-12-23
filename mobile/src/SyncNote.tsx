// Илгээгдээгүй зүйл, хуучирсан жагсаалтыг үргэлж харуулна (ADR-0022 §5).
import { Pressable } from 'react-native';
import { useRouter } from 'expo-router';
import { Button, Card, T } from '@/ui';
import { useWork } from '@/work';

export function SyncNote() {
  const { items, error, notice, clearNotice } = useWork();
  const router = useRouter();
  const stuck = items.filter((i) => i.problem !== null).length;
  const why =
    error?.kind === 'offline' ? 'Сүлжээ ормогц илгээгдэнэ.' : error ? 'Удахгүй дахин оролдоно.' : 'Илгээж байна…';
  return (
    <>
      {notice ? (
        <Card tone="warning">
          <T size="small">{notice}</T>
          <Button label="Ойлголоо" kind="secondary" onPress={clearNotice} />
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
              {stuck > 0 ? `Анхаарах ${stuck} үйлдэл байна` : `Илгээгдээгүй: ${items.length}`}
            </T>
            <T size="small">{stuck > 0 ? 'Дарж шалтгааныг нь үзнэ үү.' : why}</T>
          </Card>
        </Pressable>
      ) : error ? (
        <Card tone="warning">
          <T size="small">{error.kind === 'offline' ? 'Сүлжээгүй байна. Сүүлд хадгалсан жагсаалт.' : error.message}</T>
        </Card>
      ) : null}
    </>
  );
}
