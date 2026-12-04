import { onTestFinished, vi } from "vitest";

/**
 * Clears every timer set for `ms` as soon as it is set, until the test ends or
 * the returned function is called, as a page that passes `clearTimeout` an id
 * it doesn't own, such as one from `requestIdleCallback`, can.
 */
export function clearTimersFor(ms: number): () => void {
  const setTimer = globalThis.setTimeout;
  const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
    ...args: Parameters<typeof setTimeout>
  ) => {
    const timer = setTimer(...args);
    if ((args[1] ?? 0) === ms) clearTimeout(timer);
    return timer;
  }) as typeof setTimeout);
  const stop = () => spy.mockRestore();
  onTestFinished(stop);
  return stop;
}
