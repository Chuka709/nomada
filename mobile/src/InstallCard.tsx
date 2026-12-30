import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { capabilities, type InstallHint } from '@/capabilities';
import { Button, Card, T } from '@/ui';
import { t } from '@/i18n/t';

export function InstallCard() {
  const [hint, setHint] = useState<InstallHint>(null);
  useEffect(() => capabilities.onInstallHint(setHint), []);
  if (!hint) return null;
  return (
    <Card>
      <T size="lead">{t('Нүүр дэлгэцэд нэмэх')}</T>
      <T size="small" tone="muted">
        {hint === 'ios'
          ? t(
              'Safari-ийн «Share» товчийг дараад «Add to Home Screen»-ийг сонгоно. Дараа нь апп шиг нэг дараад нээж, мэдэгдэл авах боломжтой болно.',
            )
          : t('Дараагийн удаа апп шиг нэг дараад нээнэ.')}
      </T>
      {hint === 'prompt' ? (
        <View style={{ marginTop: 8 }}>
          <Button label={t('Нэмэх')} kind="secondary" onPress={() => void capabilities.install()} />
        </View>
      ) : null}
    </Card>
  );
}
