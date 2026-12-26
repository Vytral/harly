/**
 * Ties each import response to the run that started it. A run that was
 * cancelled (drawer closed or reset) or replaced by a newer one is ignored
 * when it answers.
 */
export function createImportRuns(setRunning: (running: boolean) => void) {
  let current = 0;
  return {
    cancel() {
      current += 1;
      setRunning(false);
    },
    async start<T>(
      request: () => Promise<T>,
      handlers: {
        onResult: (result: T) => void;
        onError: (error: unknown) => void;
      },
    ) {
      const run = ++current;
      setRunning(true);
      let result: T;
      try {
        result = await request();
      } catch (error) {
        if (run !== current) return;
        setRunning(false);
        handlers.onError(error);
        return;
      }
      if (run !== current) return;
      setRunning(false);
      handlers.onResult(result);
    },
  };
}
