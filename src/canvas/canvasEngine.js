import { exportCanvasPack } from './imageUtils.js';

export function initCanvasEngine(bgCanvas, drawCanvas, onBlankChange = null) {
  const bgCtx = bgCanvas.getContext('2d');
  const drawCtx = drawCanvas.getContext('2d', { willReadFrequently: true });

  bgCtx.fillStyle = '#ffffff';
  bgCtx.fillRect(0, 0, bgCanvas.width, bgCanvas.height);

  const state = {
    tool: 'brush',
    color: '#1f2937',
    size: 6,
    fitMode: 'fill',
    bgImage: null,
    bgUrl: null,
    photoRect: null,
    drawing: false,
    history: [drawCtx.getImageData(0, 0, drawCanvas.width, drawCanvas.height)],
    historyIdx: 0,
  };

  function checkIsBlank() {
    if (state.bgImage) return false;
    const data = drawCtx.getImageData(0, 0, drawCanvas.width, drawCanvas.height).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 15) return false;
    }
    return true;
  }

  function notifyBlank() {
    onBlankChange?.(checkIsBlank());
  }

  function drawBackground() {
    const cw = bgCanvas.width;
    const ch = bgCanvas.height;
    bgCtx.fillStyle = '#ffffff';
    bgCtx.fillRect(0, 0, cw, ch);

    if (!state.bgImage) {
      state.photoRect = null;
      return;
    }

    const img = state.bgImage;
    if (state.fitMode === 'fill') {
      const scale = Math.max(cw / img.width, ch / img.height);
      const dw = img.width * scale;
      const dh = img.height * scale;
      bgCtx.drawImage(img, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
      state.photoRect = { x: 0, y: 0, w: cw, h: ch };
    } else {
      const scale = Math.min(cw / img.width, ch / img.height);
      const dw = Math.round(img.width * scale);
      const dh = Math.round(img.height * scale);
      const dx = Math.round((cw - dw) / 2);
      const dy = Math.round((ch - dh) / 2);
      bgCtx.drawImage(img, dx, dy, dw, dh);
      state.photoRect = { x: dx, y: dy, w: dw, h: dh };
    }
  }

  function pushSnapshot() {
    state.history = state.history.slice(0, state.historyIdx + 1);
    state.history.push(drawCtx.getImageData(0, 0, drawCanvas.width, drawCanvas.height));
    if (state.history.length > 25) state.history.shift();
    state.historyIdx = state.history.length - 1;
  }

  function getPos(e) {
    const rect = drawCanvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (drawCanvas.width / rect.width),
      y: (e.clientY - rect.top) * (drawCanvas.height / rect.height),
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
    notifyBlank();
  };
  drawCanvas.addEventListener('pointerup', endStroke);
  drawCanvas.addEventListener('pointercancel', endStroke);

  function downloadDrawing() {
    const pack = exportCanvasPack(bgCanvas, drawCanvas, state.photoRect, 512);
    pack.cleanCanvas.toBlob((blob) => {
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
    setFitMode: (mode) => {
      state.fitMode = mode === 'fit' ? 'fit' : 'fill';
      drawBackground();
    },
    undo: () => {
      if (state.historyIdx > 0) {
        state.historyIdx -= 1;
        drawCtx.putImageData(state.history[state.historyIdx], 0, 0);
        notifyBlank();
      }
    },
    redo: () => {
      if (state.historyIdx < state.history.length - 1) {
        state.historyIdx += 1;
        drawCtx.putImageData(state.history[state.historyIdx], 0, 0);
        notifyBlank();
      }
    },
    clearAll: () => {
      if (state.bgUrl) {
        URL.revokeObjectURL(state.bgUrl);
        state.bgUrl = null;
      }
      state.bgImage = null;
      state.photoRect = null;
      drawBackground();
      drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
      pushSnapshot();
      notifyBlank();
    },
    loadBackgroundImage: (file) => {
      if (state.bgUrl) URL.revokeObjectURL(state.bgUrl);
      const url = URL.createObjectURL(file);
      state.bgUrl = url;
      const img = new Image();
      img.onload = () => {
        state.bgImage = img;
        drawBackground();
        notifyBlank();
      };
      img.src = url;
    },
    downloadDrawing,
    exportFlattened: (maxSize = 512) => exportCanvasPack(bgCanvas, drawCanvas, state.photoRect, maxSize),
  };
}
