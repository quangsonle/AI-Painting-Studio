export function getFlattenedImageData(bgCanvas, drawCanvas, maxSize = 512) {
  const scale = Math.min(1, maxSize / Math.max(bgCanvas.width, bgCanvas.height));
  const w = Math.max(1, Math.round(bgCanvas.width * scale));
  const h = Math.max(1, Math.round(bgCanvas.height * scale));

  const temp = document.createElement('canvas');
  temp.width = w;
  temp.height = h;
  const ctx = temp.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bgCanvas, 0, 0, w, h);
  ctx.drawImage(drawCanvas, 0, 0, w, h);

  return {
    width: w,
    height: h,
    canvas: temp,
    dataUrl: temp.toDataURL('image/png'),
    imageData: ctx.getImageData(0, 0, w, h),
  };
}

export function getBrushMaskData(drawCanvas, maxSize = 512) {
  const scale = Math.min(1, maxSize / Math.max(drawCanvas.width, drawCanvas.height));
  const w = Math.max(1, Math.round(drawCanvas.width * scale));
  const h = Math.max(1, Math.round(drawCanvas.height * scale));

  const temp = document.createElement('canvas');
  temp.width = w;
  temp.height = h;
  const ctx = temp.getContext('2d');
  ctx.drawImage(drawCanvas, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  let hasStrokes = false;
  for (let i = 3; i < imgData.data.length; i += 4) {
    if (imgData.data[i] > 15) {
      hasStrokes = true;
      break;
    }
  }
  return { hasStrokes, maskImageData: hasStrokes ? imgData : null };
}
