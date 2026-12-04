/**
 * Returns true when `onFinish` declares at least one parameter and therefore
 * needs the server-fetched thread head. A zero-arity `onFinish` is treated as
 * side-effect-only and does not trigger a post-stream `getHistory` when
 * branching history is not enabled.
 *
 * Note: functions with only default parameters report `.length === 0` in
 * JavaScript; if you need the thread state, declare at least one non-default
 * parameter (e.g. `(state)` or `(_state, run)`).
 */
export function onFinishRequiresThreadState(onFinish: unknown): boolean {
  if (typeof onFinish !== "function") return false;
  return onFinish.length > 0;
}

export function unique<T>(array: T[]) {
  return [...new Set(array)] as T[];
}

export function findLast<T>(array: T[], predicate: (item: T) => boolean) {
  for (let i = array.length - 1; i >= 0; i -= 1) {
    if (predicate(array[i])) return array[i];
  }
  return undefined;
}

/**
 * Runs `callback` in a later task, as `setTimeout(callback, 0)` would, but
 * out of reach of `clearTimeout`. Code that passes `clearTimeout` an id it
 * doesn't own, such as one from `requestIdleCallback`, can clear a live timer.
 * Unlike a timer, the task can run before timers that are already due.
 */
export function queueTask(callback: () => void): void {
  if (typeof MessageChannel === "undefined") {
    setTimeout(callback, 0);
    return;
  }
  const { port1, port2 } = new MessageChannel();
  // Chaining now, not when the message lands, keeps `callback` in the
  // caller's zone.js zone, as a timer would. zone.js leaves `MessagePort`
  // unpatched.
  void new Promise<void>((resolve) => {
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
  }).then(callback);
  port2.postMessage(null);
}

/**
 * Calls `callback` once, `ms` from now, as `setTimeout(callback, ms)` would,
 * and returns a function that cancels it. Other code can clear the timer, and
 * nothing would set it again, so an `AbortSignal.timeout` runs `callback` too.
 * Chromium and Firefox keep those out of reach of `clearTimeout`. Whichever
 * fires first runs `callback`.
 */
export function runAfter(callback: () => void, ms: number): () => void {
  let pending = true;
  const cancel = () => {
    pending = false;
    clearTimeout(timer);
  };
  const run = () => {
    if (!pending) return;
    cancel();
    callback();
  };
  const timer = setTimeout(run, ms);
  // It takes only whole milliseconds that a timer can wait.
  const wait = Math.ceil(ms);
  if (wait >= 0 && wait < 2 ** 31) {
    AbortSignal.timeout?.(wait).addEventListener("abort", run);
  }
  return cancel;
}

export async function* filterStream<T, TReturn>(
  stream: AsyncGenerator<T, TReturn>,
  filter: (event: T) => boolean
): AsyncGenerator<T, TReturn> {
  while (true) {
    const { value, done } = await stream.next();
    if (done) return value as TReturn;
    if (filter(value)) yield value as T;
  }
}

/**
 * Calls `fn` once, `ms` after the first `schedule()` since it last ran or
 * was canceled, however many `schedule()` calls come in between.
 */
export function batchCalls(fn: () => void, ms: number) {
  let timers: ReturnType<typeof setTimeout>[] = [];
  let lostAt = 0;
  const cancel = () => {
    for (const timer of timers) clearTimeout(timer);
    timers = [];
  };
  return {
    schedule: () => {
      // Other code can clear the pending timer, which would then drop every
      // later call. A timer more than a second overdue may be lost, so add
      // another but keep it, since one that is only late still fires. The
      // first to fire clears the rest and runs `fn`.
      if (timers.length > 0 && Date.now() < lostAt) return;
      lostAt = Date.now() + ms + 1_000;
      timers.push(
        setTimeout(() => {
          cancel();
          fn();
        }, ms)
      );
    },
    cancel,
  };
}
