const DB_NAME = 'ai_paint_handles_v1';
const STORE_NAME = 'handles';
const KEY_NAME = 'ip2p_dir_handle';

function openHandleDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE_NAME);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveDirectoryHandle(handle) {
  try {
    const db = await openHandleDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(handle, KEY_NAME);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore storage errors
  }
}

export async function loadSavedDirectoryHandle() {
  try {
    const db = await openHandleDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(KEY_NAME);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function readFilesFromDirectoryHandle(dirHandle) {
  const getNested = async (parts) => {
    let curr = dirHandle;
    for (let i = 0; i < parts.length - 1; i++) {
      curr = await curr.getDirectoryHandle(parts[i]);
    }
    const fh = await curr.getFileHandle(parts[parts.length - 1]);
    return fh.getFile();
  };

  const textEncoder = await getNested(['text_encoder', 'model.onnx']);
  const vaeEncoder = await getNested(['vae_encoder', 'model.onnx']);
  const unet = await getNested(['unet', 'model.onnx']);
  const vaeDecoder = await getNested(['vae_decoder', 'model.onnx']);
  let unetData = null;
  try {
    unetData = await getNested(['unet', 'model_int8.onnx.data']);
  } catch {
    try {
      unetData = await getNested(['unet', 'model.onnx.data']);
    } catch {
      unetData = null;
    }
  }
  return { textEncoder, vaeEncoder, unet, unetData, vaeDecoder };
}

export function mapFileListToModelFiles(fileList) {
  const files = Array.from(fileList || []);
  const findSuffix = (suffix) =>
    files.find((f) => f.webkitRelativePath.replace(/\\/g, '/').endsWith(suffix)) || null;

  const textEncoder = findSuffix('text_encoder/model.onnx');
  const vaeEncoder = findSuffix('vae_encoder/model.onnx');
  const unet = findSuffix('unet/model.onnx');
  const unetData =
    findSuffix('unet/model_int8.onnx.data') || findSuffix('unet/model.onnx.data') || null;
  const vaeDecoder = findSuffix('vae_decoder/model.onnx');

  if (!textEncoder || !vaeEncoder || !unet || !vaeDecoder) return null;
  return { textEncoder, vaeEncoder, unet, unetData, vaeDecoder };
}
