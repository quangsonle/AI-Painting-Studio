// Guarantees only one heavy model occupies WebGPU VRAM at a time
let activeWorkerCleanup = null;

export async function acquireModelSlot(cleanupFn) {
  if (activeWorkerCleanup && activeWorkerCleanup !== cleanupFn) {
    await activeWorkerCleanup();
  }
  activeWorkerCleanup = cleanupFn;
}
