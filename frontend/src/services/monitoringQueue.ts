let tail: Promise<unknown> = Promise.resolve();

/** Run one monitoring-page request after the previous one has finished. */
export function runMonitoringRequest<T>(task: () => Promise<T>): Promise<T> {
  const run = tail.then(task, task);
  tail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}
