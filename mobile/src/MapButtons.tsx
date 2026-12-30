import { View } from 'react-native';
import { capabilities, type MapApp } from '@/capabilities';
import { Button, Row, T } from '@/ui';
import { t } from '@/i18n/t';

const APPS: { app: MapApp; label: string }[] = [
  { app: 'google', label: 'Google' },
  { app: '2gis', label: '2GIS' },
  { app: 'waze', label: 'Waze' },
];
export function MapButtons({ to }: { to: { lat: number; lon: number } }) {
  return (
    <View style={{ gap: 8 }} role="group" aria-label={t('Навигац')}>
      <T size="small" tone="muted">
        {t('Навигац нээх')}
      </T>
      <Row>
        {APPS.map((x) => (
          <Button
            key={x.app}
            label={x.label}
            kind="secondary"
            grow={1}
            onPress={() => {
              capabilities.openMap(x.app, to);
            }}
          />
        ))}
      </Row>
    </View>
  );
}
