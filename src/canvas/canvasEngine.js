import { getBrushMaskData, getFlattenedImageData } from './imageUtils.js';

export function initCanvasEngine(bgCanvas, drawCanvas) {
  const bgCtx = bgCanvas.getContext('2d');
  const drawCtx = drawCanvas.getContext('2d', { willReadFrequently: true });

  bgCtx.fillStyle = '#ffffff';
  bgCtx.fillRect(0, 0, bgCanvas.width, bgCanvas.height);

  const state = {
    tool: 'brush',
    color: '#1f2937',
    size: 6,
    drawing: false,
    history: [drawCtx.getImageData(0, 0, drawCanvas.width, drawCanvas.height)],
    historyIdx: 0,
  };

  function pushSnapshot() {
    state.history = state.history.slice(0, state.historyIdx + 1);
    state.history.push(drawCtx.getImageData(0, 0, drawCanvas.width, drawCanvas.height));
    if (state.history.length > 25) state.history.shift();
    state.historyIdx = state.history.length - 1;
  }

  function getPos(e) {
    const rect = drawCanvas.getBoundingClientRect();
    const scaleX = drawCanvas.width / rect.width;
    const scaleY = drawCanvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  }

  drawCanvas.addEventListener('pointerdown', (e) => {
    state.drawing = true;
    drawCanvas.setPointerCapture(e.pointerId);
    const { x, y } = getPos(e);
    drawCtx.beginPath();
    drawCtx.moveTo(x, y);
    drawCtx.lineCap = 'round';
    drawCtx.lineJoin = 'round';
    drawCtx.lineWidth = state.size;
    drawCtx.globalCompositeOperation = state.tool === 'eraser' ? 'destination-out' : 'source-over';
    drawCtx.strokeStyle = state.color;
  });

  drawCanvas.addEventListener('pointermove', (e) => {
    if (!state.drawing) return;
    const { x, y } = getPos(e);
    drawCtx.lineTo(x, y);
    drawCtx.stroke();
  });

  const endStroke = () => {
    if (!state.drawing) return;
    state.drawing = false;
    drawCtx.closePath();
    pushSnapshot();
  };
  drawCanvas.addEventListener('pointerup', endStroke);
  drawCanvas.addEventListener('pointercancel', endStroke);

  function downloadDrawing() {
    const out = document.createElement('canvas');
    out.width = bgCanvas.width;
    out.height = bgCanvas.height;
    const ctx = out.getContext('2d');
    ctx.drawImage(bgCanvas, 0, 0);
    ctx.drawImage(drawCanvas, 0, 0);
    out.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ai-paint-drawing-${Date.now()}.png`;
      a.click();
      URL.revokeObjectURL(url);
    }, 'image/png');
  }

  return {
    setTool: (tool) => { state.tool = tool; },
    setColor: (color) => { state.color = color; },
    setSize: (size) => { state.size = Number(size); },
    undo: () => {
      if (state.historyIdx > 0) {
        state.historyIdx -= 1;
        drawCtx.putImageData(state.history[state.historyIdx], 0, 0);
      }
    },
    redo: () => {
      if (state.historyIdx < state.history.length - 1) {
        state.historyIdx += 1;
        drawCtx.putImageData(state.history[state.historyIdx], 0, 0);
      }
    },
    clearAll: () => {
      bgCtx.fillStyle = '#ffffff';
      bgCtx.fillRect(0, 0, bgCanvas.width, bgCanvas.height);
      drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
      pushSnapshot();
    },
    loadBackgroundImage: (file) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        bgCtx.fillStyle = '#ffffff';
        bgCtx.fillRect(0, 0, bgCanvas.width, bgCanvas.height);
        const scale = Math.min(bgCanvas.width / img.width, bgCanvas.height / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        bgCtx.drawImage(img, (bgCanvas.width - w) / 2, (bgCanvas.height - h) / 2, w, h);
        URL.revokeObjectURL(url);
      };
      img.src = url;
    },
    downloadDrawing,
    exportFlattened: (maxSize = 512) => getFlattenedImageData(bgCanvas, drawCanvas, maxSize),
    exportMask: (maxSize = 512) => getBrushMaskData(drawCanvas, maxSize),
  };
}
