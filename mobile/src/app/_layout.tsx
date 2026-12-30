import { Stack } from 'expo-router';
import { useEffect } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { capabilities } from '@/capabilities';
import { usePalette } from '@/theme';
import { t } from '@/i18n/t';
import { UpdateGate } from '@/Update';

export default function Layout() {
  const c = usePalette();
  useEffect(() => {
    capabilities.start();
  }, []);
  return (
    <SafeAreaProvider style={{ backgroundColor: c.surface }}>
      <UpdateGate>
        <Stack
          screenOptions={{
            headerShown: false,
            title: t('Nomada Жолооч'),
            contentStyle: { backgroundColor: c.surface },
          }}
        />
      </UpdateGate>
    </SafeAreaProvider>
  );
}
