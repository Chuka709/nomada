import { useRouter } from 'expo-router';
import { Tab } from '@/ui';
import { useWork } from '@/work';

export function DriverTabs({ active }: { active: 'home' | 'me' }) {
  const router = useRouter();
  const { items } = useWork();
  return (
    <>
      <Tab
        label="Ажил"
        active={active === 'home'}
        onPress={() => {
          router.replace('/home');
        }}
      />
      <Tab
        label="Би"
        active={active === 'me'}
        badge={items.length}
        onPress={() => {
          router.replace('/me');
        }}
      />
    </>
  );
}
