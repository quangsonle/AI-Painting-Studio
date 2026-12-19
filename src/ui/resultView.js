function triggerCanvasDownload(canvas, filename) {
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }, 'image/png');
}

export function renderResultView(container) {
  function showMessage(text, isError = false, sourceDataUrl = null) {
    container.innerHTML = '';
    const card = document.createElement('div');
    card.className = `result-card ${isError ? 'error' : ''}`;

    const pre = document.createElement('pre');
    pre.textContent = text;
    card.appendChild(pre);

    if (!isError && text) {
      const actions = document.createElement('div');
      actions.className = 'result-actions';

      const copyBtn = document.createElement('button');
      copyBtn.textContent = 'Copy Text';
      copyBtn.addEventListener('click', () => navigator.clipboard?.writeText(text));
      actions.appendChild(copyBtn);

      if (sourceDataUrl) {
        const cardBtn = document.createElement('button');
        cardBtn.textContent = 'Save Result Card (PNG)';
        cardBtn.addEventListener('click', () => saveTextCard(sourceDataUrl, text));
        actions.appendChild(cardBtn);
      }
      card.appendChild(actions);
    }

    container.appendChild(card);
    return pre;
  }

  function saveTextCard(dataUrl, reviewText) {
    const img = new Image();
    img.onload = () => {
      const cardW = 600;
      const imgH = Math.round((img.height / img.width) * 512) || 512;
      const probe = document.createElement('canvas').getContext('2d');
      probe.font = '16px system-ui, sans-serif';

      const lines = [];
      for (const para of reviewText.split('\n')) {
        let line = '';
        for (const word of para.split(/\s+/)) {
          if (!word) continue;
          const test = line ? `${line} ${word}` : word;
          if (probe.measureText(test).width > 512) {
            if (line) lines.push(line);
            line = word;
          } else {
            line = test;
          }
        }
        lines.push(line);
      }

      const textStartY = 24 + imgH + 32;
      const out = document.createElement('canvas');
      out.width = cardW;
      out.height = textStartY + lines.length * 22 + 28;
      const ctx = out.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, out.width, out.height);
      ctx.drawImage(img, 44, 24, 512, imgH);
      ctx.fillStyle = '#111827';
      ctx.font = '16px system-ui, sans-serif';
      lines.forEach((ln, idx) => ctx.fillText(ln, 44, textStartY + idx * 22));
      triggerCanvasDownload(out, `ai-paint-review-${Date.now()}.png`);
    };
    img.src = dataUrl;
  }

  function showStyledImage({ beforeImageData, afterImageData, note, styleKey }) {
    container.innerHTML = '';
    const card = document.createElement('div');
    card.className = 'result-card';

    const p = document.createElement('p');
    p.textContent = note;
    card.appendChild(p);

    const grid = document.createElement('div');
    grid.className = 'compare-grid';

    const makeBox = (label, imgData) => {
      const box = document.createElement('div');
      box.className = 'compare-box';
      const cap = document.createElement('span');
      cap.textContent = label;
      const c = document.createElement('canvas');
      c.width = imgData.width;
      c.height = imgData.height;
      c.getContext('2d').putImageData(imgData, 0, 0);
      box.append(cap, c);
      return { box, canvas: c };
    };

    const before = makeBox('Original Drawing', beforeImageData);
    const after = makeBox('Generated Style', afterImageData);
    grid.append(before.box, after.box);
    card.appendChild(grid);

    const actions = document.createElement('div');
    actions.className = 'result-actions';
    const dlBtn = document.createElement('button');
    dlBtn.textContent = 'Download Generated Image';
    dlBtn.addEventListener('click', () => {
      triggerCanvasDownload(after.canvas, `ai-paint-${styleKey || 'styled'}-${Date.now()}.png`);
    });
    actions.appendChild(dlBtn);
    card.appendChild(actions);

    container.appendChild(card);
  }

  return { showMessage, showStyledImage };
}
