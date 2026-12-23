import { Stack } from 'expo-router';
import { useEffect } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { capabilities } from '@/capabilities';
import { usePalette } from '@/theme';

export default function Layout() {
  const c = usePalette();
  useEffect(() => {
    capabilities.start();
  }, []);
  return (
    <SafeAreaProvider style={{ backgroundColor: c.surface }}>
      <Stack
        screenOptions={{ headerShown: false, title: 'Nomada Жолооч', contentStyle: { backgroundColor: c.surface } }}
      />
    </SafeAreaProvider>
  );
}
