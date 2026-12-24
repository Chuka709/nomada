// Шинэ анхааруулгыг дуу, компьютерын мэдэгдлээр хүргэнэ.
import { canSound, chime } from './chime';
import type { Incoming } from './popups';
import { pushRegistration } from './push';
import { claim, desktopText, readPrefs, soundFor, taken } from './signal';

/** Харагдаж буй таб түрүүлж авах зай: тэнд цонх гарсан бол компьютерын мэдэгдэл илүү. */
const HIDDEN_WAIT_MS = 700;

export async function announce(list: readonly Incoming[], open: (href: string) => void): Promise<void> {
  const prefs = readPrefs();
  const ids = list.map((a) => a.id);
  const visible = document.visibilityState === 'visible';
  if (!visible) await new Promise((r) => setTimeout(r, HIDDEN_WAIT_MS));

  let silent = true;
  if (soundFor(list, prefs.sound)) {
    // Дуу гаргаж чадахгүй таб (шинээр нээгээд дараагүй) авбал чадах нь чимээгүй үлдэнэ.
    if (await canSound()) {
      const mine = await claim('sound', ids);
      const kind = soundFor(
        list.filter((a) => mine.includes(a.id)),
        prefs.sound,
      );
      if (kind) await chime(kind);
    } else {
      // Аль ч таб дуугараагүй бол системийн өөрийн дуу орлоно.
      silent = taken('sound', ids);
    }
  }

  const mine = await claim('desktop', ids);
  if (visible || !prefs.desktop || !('Notification' in window) || Notification.permission !== 'granted') return;
  const text = desktopText(list.filter((a) => mine.includes(a.id)));
  if (!text) return;
  try {
    // Chrome SVG тэмдэг харуулдаггүй.
    const look = {
      body: text.body,
      tag: text.tag,
      icon: '/apple-icon.png',
      silent,
      requireInteraction: text.critical,
    };
    const push = await pushRegistration();
    if (push) {
      await push.showNotification(text.title, { ...look, data: { path: text.href } });
      return;
    }
    const n = new Notification(text.title, look);
    n.onclick = () => {
      window.focus();
      n.close();
      open(text.href);
    };
  } catch {
    // Android Chrome энэ аргыг дэмждэггүй: апп доторх цонх хэвээр.
  }
}
