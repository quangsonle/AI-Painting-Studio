export function renderToolbar(container, engine) {
  container.innerHTML = `
    <div class="tool-group">
      <button data-tool="brush" class="active">Brush</button>
      <button data-tool="eraser">Eraser</button>
      <label>Color <input type="color" id="color-picker" value="#1f2937" /></label>
      <label>Size <input type="range" id="size-picker" min="1" max="40" value="6" /></label>
    </div>
    <div class="tool-group">
      <button id="btn-undo">Undo</button>
      <button id="btn-redo">Redo</button>
      <button id="btn-clear">Clear</button>
      <label class="action-btn">Upload Image <input type="file" id="img-upload" accept="image/*" hidden /></label>
      <span class="fit-group" title="Fill uses 100% of 512x512 sharpness (crops sides); Fit keeps full photo and mirror-pads margins internally for AI">
        <button data-fit="fill" class="active">Fill</button>
        <button data-fit="fit">Fit</button>
      </span>
      <button id="btn-save-drawing">Save Drawing</button>
    </div>
  `;

  container.querySelectorAll('[data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => {
      container.querySelectorAll('[data-tool]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      engine.setTool(btn.dataset.tool);
    });
  });

  container.querySelectorAll('[data-fit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      container.querySelectorAll('[data-fit]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      engine.setFitMode(btn.dataset.fit);
    });
  });

  container.querySelector('#color-picker').addEventListener('input', (e) => engine.setColor(e.target.value));
  container.querySelector('#size-picker').addEventListener('input', (e) => engine.setSize(e.target.value));
  container.querySelector('#btn-undo').addEventListener('click', engine.undo);
  container.querySelector('#btn-redo').addEventListener('click', engine.redo);
  container.querySelector('#btn-clear').addEventListener('click', engine.clearAll);
  container.querySelector('#btn-save-drawing').addEventListener('click', engine.downloadDrawing);
  container.querySelector('#img-upload').addEventListener('change', (e) => {
    if (e.target.files[0]) engine.loadBackgroundImage(e.target.files[0]);
  });
}
