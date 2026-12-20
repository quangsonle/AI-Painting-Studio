let worker = null;
let currentRun = null;

function ensureWorker() {
  if (!worker) {
    worker = new Worker(new URL('../workers/gatekeeper.worker.js', import.meta.url), {
      type: 'module',
    });
  }
  return worker;
}

export function releaseGatekeeper() {
  if (currentRun) return;
  if (worker) {
    worker.terminate();
    worker = null;
  }
}

export function cancelGatekeeper() {
  if (!currentRun) return;
  const { resolve } = currentRun;
  currentRun = null;
  if (worker) {
    worker.terminate();
    worker = null;
  }
  resolve({ ok: false, cancelled: true, reason: 'Cancelled by user.' });
}

export function checkPromptAndImage(prompt, imageData, { needRoute = false, onProgress } = {}) {
  const w = ensureWorker();
  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    currentRun = { id, resolve };

    const cleanup = () => {
      w.removeEventListener('message', onMsg);
      w.removeEventListener('error', onErr);
      w.removeEventListener('messageerror', onErr);
      if (currentRun?.id === id) currentRun = null;
    };

    const onMsg = (e) => {
      if (e.data?.id !== id) return;
      if (e.data.type === 'progress') {
        onProgress?.(e.data);
      } else if (e.data.type === 'done' || e.data.ok !== undefined) {
        cleanup();
        resolve(e.data);
      }
    };

    const onErr = (err) => {
      cleanup();
      releaseGatekeeper();
      resolve({
        ok: false,
        reason: `Smart Auto worker error: ${err?.message || 'Failed to load classifier worker.'}`,
      });
    };

    w.addEventListener('message', onMsg);
    w.addEventListener('error', onErr);
    w.addEventListener('messageerror', onErr);
    w.postMessage({ id, prompt, needRoute });
  });
}
