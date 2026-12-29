const SLICE_MS = 20;

/** Тооцоог богино хэсгээр ажиллуулна: event loop түгжигдвэл процессын бусад ажил хүлээнэ. `check` зогсоохдоо алдаа шиднэ. */
export async function unblocked<T>(steps: Generator<undefined, T>, check: () => void): Promise<T> {
  for (;;) {
    const until = performance.now() + SLICE_MS;
    let r = steps.next();
    while (!r.done && performance.now() < until) r = steps.next();
    if (r.done) return r.value;
    check();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
