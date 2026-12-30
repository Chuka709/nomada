// Аппын нийтлэг хэсгүүд. Товч ≥ 48 px: бээлийтэй, хөдөлгөөнтэй үед дарахад.
import { type ReactNode, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type TextInputProps,
  type TextProps,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { type Href, useRouter } from 'expo-router';
import { FONT, usePalette } from './theme';
import { t } from '@/i18n/t';

type Tone = 'ink' | 'muted' | 'brand' | 'danger' | 'warning';
type Size = 'title' | 'lead' | 'body' | 'small';
const SIZES = StyleSheet.create({
  title: { fontSize: 26, lineHeight: 32, fontWeight: '600' },
  lead: { fontSize: 17, lineHeight: 24, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 24 },
  small: { fontSize: 14, lineHeight: 20 },
});

export function T({ size = 'body', tone = 'ink', style, ...rest }: TextProps & { size?: Size; tone?: Tone }) {
  const c = usePalette();
  return <Text {...rest} style={[{ fontFamily: FONT, color: c[tone] }, SIZES[size], style]} />;
}

/** Гарчиг. Дэлгэц уншигчид `h1`. */
export const Title = ({ children }: { children: ReactNode }) => (
  <T size="title" role="heading" aria-level={1}>
    {children}
  </T>
);

/** `footer` нь доод ирмэгт, эрхий хуруу хүрэх газар. */
export function Screen({
  children,
  footer,
  tabs,
  back,
  fallback,
  fixed = false,
}: {
  children: ReactNode;
  footer?: ReactNode;
  /** Доод цэс: `Tabs`. */
  tabs?: ReactNode;
  /** Буцах товчтой толгойн гарчиг. */
  back?: string;
  /** Буцах түүхгүй үед очих хуудас. */
  fallback?: Href;
  /** Агуулга нь өөрөө гүйлгэнэ. */
  fixed?: boolean;
}) {
  const c = usePalette();
  const inset = useSafeAreaInsets();
  return (
    <View role="main" style={[styles.screen, { backgroundColor: c.surface, paddingTop: inset.top }]}>
      {back === undefined ? null : <BackBar title={back} fallback={fallback} />}
      {fixed ? (
        <View style={{ flex: 1, minHeight: 0 }}>{children}</View>
      ) : (
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
      )}
      {footer ? (
        <View style={[styles.footer, { paddingBottom: tabs ? 12 : Math.max(inset.bottom, 16) }]}>{footer}</View>
      ) : null}
      {tabs ? (
        <View
          role="navigation"
          style={[styles.tabs, { borderColor: c.border, paddingBottom: Math.max(inset.bottom, 8) }]}
        >
          {tabs}
        </View>
      ) : null}
    </View>
  );
}

function BackBar({ title, fallback = '/home' }: { title: string; fallback?: Href | undefined }) {
  const c = usePalette();
  const router = useRouter();
  return (
    <View style={styles.bar}>
      <Pressable
        role="button"
        aria-label={t('Буцах')}
        onPress={() => {
          // Хуудсыг шууд нээсэн (дахин ачаалсан) бол буцах түүх байхгүй.
          if (router.canGoBack()) router.back();
          else router.replace(fallback);
        }}
        style={({ pressed }) => [styles.back, { backgroundColor: c.sunken, opacity: pressed ? 0.7 : 1 }]}
      >
        <T size="title" style={{ lineHeight: 28 }} aria-hidden>
          ‹
        </T>
      </Pressable>
      <T size="lead" role="heading" aria-level={1} numberOfLines={1} style={{ flex: 1 }}>
        {title}
      </T>
    </View>
  );
}

export function Tab({
  label,
  active,
  badge,
  onPress,
}: {
  label: string;
  active: boolean;
  badge?: { count: number; meaning: string; tone: 'brand' | 'warning' };
  onPress: () => void;
}) {
  const c = usePalette();
  return (
    <Pressable
      role="link"
      aria-current={active ? 'page' : undefined}
      aria-label={badge?.count ? `${label}, ${badge.meaning} ${badge.count}` : label}
      onPress={onPress}
      style={styles.tab}
    >
      <T size="small" tone={active ? 'brand' : 'muted'} style={{ fontWeight: active ? '600' : '400' }}>
        {label}
      </T>
      {badge?.count ? (
        <View style={[styles.badge, { backgroundColor: badge.tone === 'brand' ? c.brandTint : c.warningTint }]}>
          <T size="small" tone={badge.tone} style={{ fontWeight: '600', lineHeight: 18, fontSize: 12 }}>
            {badge.count > 99 ? '99+' : badge.count}
          </T>
        </View>
      ) : null}
    </Pressable>
  );
}

/** Нэг мөрөнд хэд хэдэн сонголт. */
export function Segmented<K extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: K;
  options: readonly { key: K; label: string }[];
  onChange: (key: K) => void;
}) {
  const c = usePalette();
  return (
    <View role="radiogroup" aria-label={label} style={[styles.segments, { backgroundColor: c.sunken }]}>
      {options.map((o) => {
        const on = o.key === value;
        return (
          <Pressable
            key={o.key}
            role="radio"
            aria-checked={on}
            onPress={() => {
              onChange(o.key);
            }}
            style={[styles.segment, on && { backgroundColor: c.surface }]}
          >
            <T size="small" tone={on ? 'ink' : 'muted'} style={{ fontWeight: on ? '600' : '400' }}>
              {o.label}
            </T>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Input({ label, ...rest }: TextInputProps & { label: string }) {
  const c = usePalette();
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <T size="small" tone="muted">
        {label}
      </T>
      <TextInput
        {...rest}
        aria-label={label}
        onFocus={() => {
          setFocused(true);
        }}
        onBlur={() => {
          setFocused(false);
        }}
        style={{
          minHeight: 52,
          padding: 14,
          borderWidth: 1,
          borderColor: focused ? c.brand : c.borderStrong,
          borderRadius: 10,
          fontFamily: FONT,
          fontSize: 16,
          color: c.ink,
          outlineWidth: focused ? 1 : 0,
          outlineStyle: 'solid',
          outlineColor: c.brand,
          textAlignVertical: 'top',
        }}
      />
    </View>
  );
}

export function Button({
  label,
  onPress,
  kind = 'primary',
  busy = false,
  grow,
}: {
  label: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary';
  busy?: boolean;
  /** Мөрөнд эзлэх хувь. */
  grow?: number;
}) {
  const c = usePalette();
  const [focused, setFocused] = useState(false);
  const primary = kind === 'primary';
  return (
    <Pressable
      role="button"
      aria-busy={busy}
      disabled={busy}
      onPress={onPress}
      onFocus={() => {
        setFocused(true);
      }}
      onBlur={() => {
        setFocused(false);
      }}
      style={({ pressed }) => [
        styles.button,
        grow === undefined ? null : { flex: grow, paddingHorizontal: 8 },
        primary ? { backgroundColor: c.brandFill } : { borderWidth: 1, borderColor: c.borderStrong },
        {
          opacity: pressed ? 0.8 : 1,
          outlineStyle: 'solid',
          outlineColor: c.focus,
          outlineWidth: focused ? 2 : 0,
          outlineOffset: 2,
        },
      ]}
    >
      {busy ? <ActivityIndicator color={primary ? c.onBrand : c.ink} /> : null}
      <T size="lead" style={{ color: primary ? c.onBrand : c.ink }}>
        {label}
      </T>
    </Pressable>
  );
}

export function Card({ children, tone }: { children: ReactNode; tone?: 'warning' }) {
  const c = usePalette();
  return (
    <View
      {...(tone ? { role: 'status' as const } : {})}
      style={[styles.card, { backgroundColor: tone ? c.warningTint : c.sunken }]}
    >
      {children}
    </View>
  );
}
export const Row = ({ children }: { children: ReactNode }) => (
  <View style={{ flexDirection: 'row', gap: 8 }}>{children}</View>
);

export function ErrorNote({ children }: { children: ReactNode }) {
  const c = usePalette();
  return (
    <View role="alert" style={[styles.card, { backgroundColor: c.dangerTint }]}>
      <T size="small" tone="danger">
        {children}
      </T>
    </View>
  );
}

export function Loading() {
  const c = usePalette();
  return (
    <View style={[styles.center, { backgroundColor: c.surface }]} role="status" aria-label={t('Ачаалж байна')}>
      <ActivityIndicator size="large" color={c.brand} />
    </View>
  );
}

const styles = StyleSheet.create({
  // Таблет, ширээний хөтчид мөр хэт урт болохгүй.
  screen: { flex: 1, width: '100%', maxWidth: 520, alignSelf: 'center' },
  content: { flexGrow: 1, gap: 20, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 24 },
  footer: { gap: 12, paddingHorizontal: 20, paddingTop: 12 },
  tabs: { flexDirection: 'row', borderTopWidth: 1, paddingTop: 4 },
  tab: { flex: 1, minHeight: 48, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center' },
  badge: {
    minWidth: 20,
    height: 20,
    paddingHorizontal: 6,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingTop: 8 },
  back: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  segments: { flexDirection: 'row', padding: 4, borderRadius: 12 },
  segment: { flex: 1, minHeight: 44, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  button: {
    minHeight: 52,
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    paddingHorizontal: 16,
  },
  card: { gap: 4, padding: 16, borderRadius: 10 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
