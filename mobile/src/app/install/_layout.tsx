import { Stack } from 'expo-router';
import { usePalette } from '@/theme';

export default function InstallLayout() {
  const c = usePalette();
  return (
    <Stack
      screenOptions={{ headerShown: false, title: 'Nomada Суурилуулагч', contentStyle: { backgroundColor: c.surface } }}
    />
  );
}
