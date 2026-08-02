export function createPausableDelay(ms) {
  let remaining = ms;
  let timeoutId = null;
  let startedAt = null;
  let settled = false;
  let resolveFn;
  let rejectFn;

  const promise = new Promise((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });

  function start() {
    startedAt = performance.now();
    timeoutId = setTimeout(() => {
      settled = true;
      resolveFn();
    }, remaining);
  }

  function pause() {
    if (settled || timeoutId === null) return;
    clearTimeout(timeoutId);
    timeoutId = null;
    remaining -= performance.now() - startedAt;
  }

  function resume() {
    if (settled || timeoutId !== null) return;
    start();
  }

  function cancel() {
    if (settled) return;
    settled = true;
    if (timeoutId !== null) clearTimeout(timeoutId);
    rejectFn(new DOMException('Aborted', 'AbortError'));
  }

  start();
  return { promise, pause, resume, cancel };
}
