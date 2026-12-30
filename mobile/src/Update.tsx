// Аппын шинэчлэл (ADR-0037): хэт хуучирсан бол заавал, эс бол сануулга.
import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { capabilities } from '@/capabilities';
import { t } from '@/i18n/t';
import { isOutdated, onOutdated } from '@/outdated';
import { Button, Card, ErrorNote, Screen, T, Title } from '@/ui';

function useUpdate(): { busy: boolean; failed: boolean; run: () => void } {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return {
    busy,
    failed,
    run: () => {
      setBusy(true);
      setFailed(false);
      // Амжилттай бол апп дахин нээгдэнэ.
      void capabilities.update().catch(() => {
        setFailed(true);
        setBusy(false);
      });
    },
  };
}

/** Доорх дэлгэц хэвээр үлдэнэ: сүлжээ тасарвал бичиж байсан газраасаа үргэлжлүүлнэ. */
export function UpdateGate({ children }: { children: ReactNode }) {
  const outdated = useSyncExternalStore(onOutdated, isOutdated);
  return (
    <>
      <View style={{ flex: 1, display: outdated ? 'none' : 'flex' }}>{children}</View>
      {outdated ? <UpdateScreen /> : null}
    </>
  );
}

function UpdateScreen() {
  const { busy, failed, run } = useUpdate();
  return (
    <Screen footer={<Button label={t('Шинэчлэх')} busy={busy} onPress={run} />}>
      <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
        <Title>{t('Аппаа шинэчилнэ үү')}</Title>
        <T>{t('Энэ хувилбар хуучирсан тул цааш ажиллахгүй. Шинэчлэхэд нэг минут хүрэхгүй.')}</T>
        <T tone="muted">{t('Илгээгдээгүй үйлдэл, зураг, ноорог тань утсанд хэвээр үлдэж, дараа нь илгээгдэнэ.')}</T>
        {failed ? (
          <ErrorNote>{t('Шинэ хувилбарыг татаж чадсангүй. Сүлжээгээ шалгаад дахин оролдоно уу.')}</ErrorNote>
        ) : null}
        <T size="small" tone="muted">
          {t('Энэ дэлгэц дахин гарвал хэдэн минутын дараа дахин оролдоно уу.')}
        </T>
      </View>
    </Screen>
  );
}

export function UpdateCard() {
  const [ready, setReady] = useState(false);
  const { busy, failed, run } = useUpdate();
  useEffect(() => capabilities.onUpdate(setReady), []);
  if (!ready) return null;
  return (
    <Card>
      <T size="lead">{t('Шинэ хувилбар бэлэн')}</T>
      <T size="small" tone="muted">
        {t('Илгээгдээгүй үйлдэл, ноорог тань хэвээр үлдэнэ.')}
      </T>
      {failed ? (
        <T size="small" tone="danger">
          {t('Шинэ хувилбарыг татаж чадсангүй. Сүлжээгээ шалгаад дахин оролдоно уу.')}
        </T>
      ) : null}
      <View style={{ marginTop: 8 }}>
        <Button label={t('Шинэчлэх')} kind="secondary" busy={busy} onPress={run} />
      </View>
    </Card>
  );
}
