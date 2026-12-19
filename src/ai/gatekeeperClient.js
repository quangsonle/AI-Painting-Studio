let worker = new Worker(new URL('../workers/gatekeeper.worker.js', import.meta.url), {
  type: 'module',
});
let currentRun = null;

function respawnWorker() {
  worker.terminate();
  worker = new Worker(new URL('../workers/gatekeeper.worker.js', import.meta.url), {
    type: 'module',
  });
}

export function cancelGatekeeper() {
  if (!currentRun) return;
  const { resolve } = currentRun;
  currentRun = null;
  respawnWorker();
  resolve({ ok: false, cancelled: true, reason: 'Cancelled by user.' });
}

export function checkPromptAndImage(prompt, imageData, { needRoute = false, onProgress } = {}) {
  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    currentRun = { id, resolve };

    const cleanup = () => {
      worker.removeEventListener('message', onMsg);
      worker.removeEventListener('error', onErr);
      worker.removeEventListener('messageerror', onErr);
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
      respawnWorker();
      resolve({
        ok: false,
        reason: `Smart Auto worker error: ${err?.message || 'Failed to load classifier worker.'}`,
      });
    };

    worker.addEventListener('message', onMsg);
    worker.addEventListener('error', onErr);
    worker.addEventListener('messageerror', onErr);
    worker.postMessage({ id, prompt, needRoute });
  });
}
