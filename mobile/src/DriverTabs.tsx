import { useRouter } from 'expo-router';
import { useChat } from '@/chat';
import { Tab } from '@/ui';
import { useWork } from '@/work';

export function DriverTabs({ active }: { active: 'home' | 'chat' | 'me' }) {
  const router = useRouter();
  const { items } = useWork();
  const { unread } = useChat();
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
        label="Чат"
        active={active === 'chat'}
        badge={{ count: unread, meaning: 'уншаагүй', tone: 'brand' }}
        onPress={() => {
          router.replace('/chat');
        }}
      />
      <Tab
        label="Би"
        active={active === 'me'}
        badge={{ count: items.length, meaning: 'илгээгдээгүй', tone: 'warning' }}
        onPress={() => {
          router.replace('/me');
        }}
      />
    </>
  );
}
