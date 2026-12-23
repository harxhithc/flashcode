export function raceWithAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new Error("Aborted by user."));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("Aborted by user."));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  if (signal.aborted) {
    return Promise.reject(new Error("Aborted by user."));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Aborted by user."));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function createCancelKey(signal?: AbortSignal): string | undefined {
  if (!signal) return undefined;
  return `cancel-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function withCancelKey<T>(
  signal: AbortSignal | undefined,
  onCancel: (cancelKey: string) => Promise<unknown>,
  fn: (cancelKey: string | undefined) => Promise<T>
): Promise<T> {
  const cancelKey = createCancelKey(signal);
  const onAbort =
    signal && cancelKey
      ? () => {
          void onCancel(cancelKey).catch(() => {});
        }
      : undefined;
  if (signal && onAbort) {
    signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    return await fn(cancelKey);
  } finally {
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  onTimeout: () => T
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(onTimeout()), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
