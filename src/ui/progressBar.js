export function renderProgressBar(container, { onCancel }) {
  container.hidden = true;
  container.innerHTML = `
    <div class="progress-card">
      <div class="progress-header">
        <span id="prog-stage">Working...</span>
        <div class="progress-right">
          <span id="prog-timer">0.0s</span>
          <button id="btn-cancel-ai" class="btn-cancel">Cancel</button>
        </div>
      </div>
      <div class="progress-track">
        <div id="prog-fill" class="progress-fill indeterminate"></div>
      </div>
      <div id="prog-detail" class="progress-detail"></div>
    </div>
  `;

  const stageEl = container.querySelector('#prog-stage');
  const timerEl = container.querySelector('#prog-timer');
  const fillEl = container.querySelector('#prog-fill');
  const detailEl = container.querySelector('#prog-detail');
  const cancelBtn = container.querySelector('#btn-cancel-ai');

  let timerId = null;
  let startedAt = 0;

  cancelBtn.addEventListener('click', () => {
    onCancel?.();
  });

  function start(stage = 'Starting...') {
    startedAt = performance.now();
    container.hidden = false;
    stageEl.textContent = stage;
    detailEl.textContent = '';
    fillEl.classList.add('indeterminate');
    fillEl.style.width = '100%';
    timerEl.textContent = '0.0s';
    clearInterval(timerId);
    timerId = setInterval(() => {
      const sec = ((performance.now() - startedAt) / 1000).toFixed(1);
      timerEl.textContent = `${sec}s`;
    }, 100);
  }

  function update({ stage, percent = null, detail = '' }) {
    if (stage) stageEl.textContent = stage;
    if (detail !== undefined) detailEl.textContent = detail;
    if (typeof percent === 'number' && Number.isFinite(percent)) {
      const clamped = Math.max(0, Math.min(100, percent));
      fillEl.classList.remove('indeterminate');
      fillEl.style.width = `${clamped}%`;
    } else {
      fillEl.classList.add('indeterminate');
      fillEl.style.width = '100%';
    }
  }

  function stop() {
    clearInterval(timerId);
    timerId = null;
    container.hidden = true;
  }

  return { start, update, stop };
}
