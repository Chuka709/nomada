// Аппын нийтлэг хэсгүүд. Товч ≥ 48 px: бээлийтэй, хөдөлгөөнтэй үед дарахад.
import { type ReactNode, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, type TextProps, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FONT, usePalette } from './theme';

type Tone = 'ink' | 'muted' | 'brand' | 'danger';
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
export function Screen({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  const c = usePalette();
  const inset = useSafeAreaInsets();
  return (
    <View role="main" style={[styles.screen, { backgroundColor: c.surface, paddingTop: inset.top }]}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {children}
      </ScrollView>
      {footer ? <View style={[styles.footer, { paddingBottom: Math.max(inset.bottom, 16) }]}>{footer}</View> : null}
    </View>
  );
}

export function Button({
  label,
  onPress,
  kind = 'primary',
  busy = false,
}: {
  label: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary';
  busy?: boolean;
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

export function Card({ children }: { children: ReactNode }) {
  const c = usePalette();
  return <View style={[styles.card, { backgroundColor: c.sunken }]}>{children}</View>;
}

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
    <View style={[styles.center, { backgroundColor: c.surface }]} role="status" aria-label="Ачаалж байна">
      <ActivityIndicator size="large" color={c.brand} />
    </View>
  );
}

const styles = StyleSheet.create({
  // Таблет, ширээний хөтчид мөр хэт урт болохгүй.
  screen: { flex: 1, width: '100%', maxWidth: 520, alignSelf: 'center' },
  content: { flexGrow: 1, gap: 20, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 24 },
  footer: { gap: 12, paddingHorizontal: 20, paddingTop: 12 },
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
