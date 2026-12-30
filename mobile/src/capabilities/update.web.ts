// PWA-ийн шинэчлэл (ADR-0037). Утсанд олон хоног нээлттэй апп хуудсаа дахин ачаалдаггүй тул шинэ хувилбарыг өөрөө асууна.
const CHECK_MS = 60 * 60_000;
const INSTALL_MS = 90_000;
const SWITCH_MS = 10_000;

let ready = false;
const listeners = new Set<(ready: boolean) => void>();
function announce(next: boolean): void {
  if (ready === next) return;
  ready = next;
  for (const tell of listeners) tell(next);
}
export function onUpdate(listener: (ready: boolean) => void): () => void {
  listeners.add(listener);
  listener(ready);
  return () => {
    listeners.delete(listener);
  };
}

const within = <T>(ms: number, wait: Promise<T>): Promise<T> =>
  Promise.race([
    wait,
    new Promise<never>((_, reject) => {
      setTimeout(() => {
        reject(new Error('Шинэ хувилбар хугацаандаа бэлэн болсонгүй'));
      }, ms);
    }),
  ]);

/** Энэ хуудас шинэ хувилбараараа аль хэдийн нээгдсэн үү: сүлжээтэй нээхэд хуудас worker-оосоо түрүүлж шинэчлэгддэг. */
const covers = (worker: ServiceWorker): Promise<boolean> =>
  within(
    SWITCH_MS,
    new Promise<boolean>((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = (e: MessageEvent<unknown>) => {
        port1.close();
        resolve(e.data === true);
      };
      // Хөтчийн өргөтгөлийн нэмсэн скриптийг тооцохгүй.
      const own = `${window.location.origin}/m/`;
      const scripts = [...document.scripts].filter((s) => s.src.startsWith(own)).map((s) => new URL(s.src).pathname);
      worker.postMessage({ type: 'covers', scripts }, [port2]);
    }),
  );

async function inspect(reg: ServiceWorkerRegistration): Promise<void> {
  const { waiting } = reg;
  // Хянагчгүй хуудас: анхны суулгалт, шинэчлэл биш.
  if (!waiting || !navigator.serviceWorker.controller) return;
  if (await covers(waiting)) waiting.postMessage({ type: 'activate', alone: true });
  else announce(true);
}

const settled = (worker: ServiceWorker): Promise<void> =>
  new Promise((resolve, reject) => {
    const look = () => {
      if (worker.state === 'redundant') reject(new Error('Шинэ хувилбар татагдсангүй'));
      else if (worker.state !== 'installing') resolve();
    };
    worker.addEventListener('statechange', look);
    look();
  });

export function watchUpdates(reg: ServiceWorkerRegistration): void {
  const look = () => {
    void inspect(reg).catch(() => undefined);
  };
  look();
  reg.addEventListener('updatefound', () => {
    if (reg.installing) void settled(reg.installing).then(look, () => undefined);
  });
  let checked = Date.now();
  const check = () => {
    if (document.visibilityState !== 'visible' || Date.now() - checked < CHECK_MS) return;
    checked = Date.now();
    void reg.update().catch(() => undefined);
  };
  document.addEventListener('visibilitychange', check);
  setInterval(check, CHECK_MS / 4);
}

export async function update(): Promise<void> {
  const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration('/m/') : undefined;
  if (reg) {
    await within(INSTALL_MS, reg.update());
    if (reg.installing) await within(INSTALL_MS, settled(reg.installing));
    const { waiting } = reg;
    if (waiting) {
      const switched = new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener(
          'controllerchange',
          () => {
            resolve();
          },
          { once: true },
        );
      });
      waiting.postMessage({ type: 'activate', alone: false });
      // Солигдоогүй ч хуудас сүлжээнээс шинэчлэгдэнэ.
      await within(SWITCH_MS, switched).catch(() => undefined);
    }
  }
  window.location.reload();
}
