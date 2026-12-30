import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Image } from 'react-native';
import { chatPhotoUrl } from '@/api';
import { ErrorNote, Screen } from '@/ui';
import { t } from '@/i18n/t';

export default function Photo() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [failed, setFailed] = useState(false);
  return (
    <Screen back={t('Зураг')} fallback="/chat">
      {failed ? <ErrorNote>{t('Зургийг ачаалж чадсангүй. Сүлжээгээ шалгаад дахин нээнэ үү.')}</ErrorNote> : null}
      <Image
        source={{ uri: chatPhotoUrl(id) }}
        alt={t('Чатын зураг')}
        resizeMode="contain"
        style={{ flex: 1, minHeight: 320 }}
        onError={() => {
          setFailed(true);
        }}
      />
    </Screen>
  );
}
