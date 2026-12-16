// story: P22-03 · 08 §5.2 · EC-RT-02 · Deployed environments have Vercel Cron as the safety net
// behind the database poke; on the local stack this timer is that safety net. Mock mode only.
export interface LocalDrainOptions {
  /** One drain. */
  run: () => Promise<unknown>;
  intervalMs: number;
  /** CONNECTOR_MODE: the timer starts only for "mock". */
  env: string;
}

/** Returns a function that stops the timer. */
export function startLocalDrain({ run, intervalMs, env }: LocalDrainOptions): () => void {
  if (env !== 'mock') return () => {};
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void run()
      .catch((error: unknown) => {
        // Name only: a message can carry request data (rule 11).
        console.error(
          JSON.stringify({
            level: 'error',
            msg: 'local drain failed',
            name: error instanceof Error ? error.name : typeof error,
          }),
        );
      })
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  return () => clearInterval(timer);
}
