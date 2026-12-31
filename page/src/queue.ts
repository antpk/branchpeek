// Runs at most so many tasks at once, the others in the order they came. Pure.

export function createQueue(limit: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  /** An aborted task that still waits is dropped, and never starts. */
  return async <T>(task: () => Promise<T>, signal: AbortSignal): Promise<T> => {
    signal.throwIfAborted();
    if (running < limit) running++;
    else {
      await new Promise<void>((resolve, reject) => {
        const start = () => {
          signal.removeEventListener("abort", stop);
          resolve();
        };
        const stop = () => {
          waiting.splice(waiting.indexOf(start), 1);
          reject(signal.reason);
        };
        waiting.push(start);
        signal.addEventListener("abort", stop, { once: true });
      });
    }
    try {
      return await task();
    } finally {
      // The turn is handed on, or given back.
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}
