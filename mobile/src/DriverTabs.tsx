import { useRouter } from 'expo-router';
import { useChat } from '@/chat';
import { Tab } from '@/ui';
import { useWork } from '@/work';
import { t } from '@/i18n/t';

export function DriverTabs({ active }: { active: 'home' | 'chat' | 'me' }) {
  const router = useRouter();
  const { items } = useWork();
  const { unread } = useChat();
  return (
    <>
      <Tab
        label={t('Ажил')}
        active={active === 'home'}
        onPress={() => {
          router.replace('/home');
        }}
      />
      <Tab
        label={t('Чат')}
        active={active === 'chat'}
        badge={{ count: unread, meaning: t('уншаагүй'), tone: 'brand' }}
        onPress={() => {
          router.replace('/chat');
        }}
      />
      <Tab
        label={t('Би')}
        active={active === 'me'}
        badge={{ count: items.length, meaning: t('илгээгдээгүй'), tone: 'warning' }}
        onPress={() => {
          router.replace('/me');
        }}
      />
    </>
  );
}
