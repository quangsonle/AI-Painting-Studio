function reflectIndex(pos, len) {
  if (len <= 1) return 0;
  const period = 2 * len;
  let m = ((pos % period) + period) % period;
  if (m >= len) m = period - 1 - m;
  return m;
}

export function cropImageData(imageData, rect) {
  if (!rect) return imageData;
  const { x, y, w, h } = rect;
  if (x === 0 && y === 0 && w === imageData.width && h === imageData.height) {
    return imageData;
  }
  const src = document.createElement('canvas');
  src.width = imageData.width;
  src.height = imageData.height;
  src.getContext('2d').putImageData(imageData, 0, 0);

  const dst = document.createElement('canvas');
  dst.width = w;
  dst.height = h;
  dst.getContext('2d').drawImage(src, x, y, w, h, 0, 0, w, h);
  return dst.getContext('2d').getImageData(0, 0, w, h);
}

function mirrorPadFromRect(flatImageData, rect, size = 512) {
  const src = flatImageData.data;
  const out = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    const sy = rect.y + reflectIndex(y - rect.y, rect.h);
    for (let x = 0; x < size; x++) {
      const sx = rect.x + reflectIndex(x - rect.x, rect.w);
      const sIdx = (sy * size + sx) * 4;
      const dIdx = (y * size + x) * 4;
      out[dIdx] = src[sIdx];
      out[dIdx + 1] = src[sIdx + 1];
      out[dIdx + 2] = src[sIdx + 2];
      out[dIdx + 3] = 255;
    }
  }
  return new ImageData(out, size, size);
}

function findStrokeBounds(drawCanvas) {
  const w = drawCanvas.width;
  const h = drawCanvas.height;
  const data = drawCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 15) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

function unionRects(a, b, maxW, maxH) {
  const x0 = Math.max(0, Math.min(a.x, b.x));
  const y0 = Math.max(0, Math.min(a.y, b.y));
  const x1 = Math.min(maxW, Math.max(a.x + a.w, b.x + b.w));
  const y1 = Math.min(maxH, Math.max(a.y + a.h, b.y + b.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function exportCanvasPack(bgCanvas, drawCanvas, photoRect, maxSize = 512) {
  const flatCanvas = document.createElement('canvas');
  flatCanvas.width = maxSize;
  flatCanvas.height = maxSize;
  const ctx = flatCanvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, maxSize, maxSize);
  ctx.drawImage(bgCanvas, 0, 0, maxSize, maxSize);
  ctx.drawImage(drawCanvas, 0, 0, maxSize, maxSize);

  const flatImageData = ctx.getImageData(0, 0, maxSize, maxSize);
  const strokeBox = findStrokeBounds(drawCanvas);
  const isBlank = !photoRect && !strokeBox;

  let cropRect = null;
  if (photoRect) {
    let r = {
      x: Math.max(0, Math.round(photoRect.x)),
      y: Math.max(0, Math.round(photoRect.y)),
      w: Math.max(1, Math.min(maxSize, Math.round(photoRect.w))),
      h: Math.max(1, Math.min(maxSize, Math.round(photoRect.h))),
    };
    if (strokeBox) r = unionRects(r, strokeBox, maxSize, maxSize);
    if (r.x !== 0 || r.y !== 0 || r.w !== maxSize || r.h !== maxSize) {
      cropRect = r;
    }
  }

  const aiImageData = cropRect ? mirrorPadFromRect(flatImageData, cropRect, maxSize) : flatImageData;

  let cleanCanvas = flatCanvas;
  let cleanImageData = flatImageData;
  if (cropRect) {
    cleanImageData = cropImageData(flatImageData, cropRect);
    cleanCanvas = document.createElement('canvas');
    cleanCanvas.width = cropRect.w;
    cleanCanvas.height = cropRect.h;
    cleanCanvas.getContext('2d').putImageData(cleanImageData, 0, 0);
  }

  return {
    width: maxSize,
    height: maxSize,
    isBlank,
    cropRect,
    aiImageData,
    cleanImageData,
    cleanCanvas,
    cleanDataUrl: cleanCanvas.toDataURL('image/png'),
  };
}
