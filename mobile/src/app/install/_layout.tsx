import { Stack } from 'expo-router';
import { usePalette } from '@/theme';
import { t } from '@/i18n/t';

export default function InstallLayout() {
  const c = usePalette();
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        title: t('Nomada Суурилуулагч'),
        contentStyle: { backgroundColor: c.surface },
      }}
    />
  );
}
