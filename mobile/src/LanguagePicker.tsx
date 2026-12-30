import { changeLanguage } from './capabilities/language';
import { View } from 'react-native';
import { language, LANGUAGE_NAME, LANGUAGES, t } from './i18n/t';
import { Segmented, T } from './ui';

const OPTIONS = LANGUAGES.map((key) => ({ key, label: LANGUAGE_NAME[key] }));

/** Нэвтрэхээс өмнө ч сонгоно: хэл энэ утсанд хадгалагдана. */
export const LanguagePicker = () => (
  <Segmented
    label="Хэл · Language · Язык"
    value={language}
    options={OPTIONS}
    onChange={(l) => {
      if (l !== language) void changeLanguage(l);
    }}
  />
);

export const LanguageSetting = () => (
  <View style={{ gap: 6 }}>
    <T size="small" tone="muted">
      {t('Аппын хэл')}
    </T>
    <LanguagePicker />
  </View>
);
