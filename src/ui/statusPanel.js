import {
  clearAllModelCaches,
  deleteModelGroup,
  deleteUnusedGroups,
  inspectCachedModels,
} from '../core/cacheManager.js';

export function renderStatusPanel(container, caps) {
  const ramText = caps.ramGB ? `~${caps.ramGB} GB` : 'Managed by browser';
  const diskText = caps.storageFreeMB !== null ? `${caps.storageFreeMB} MB free` : 'Available';

  container.innerHTML = `
    <div class="status-grid">
      <div><strong>Device Speed:</strong> ${caps.estimates.label}</div>
      <div><strong>Memory:</strong> ${ramText}</div>
      <div id="storage-quota-cell"><strong>Offline Storage:</strong> ${diskText}</div>
      <div><strong>Est. Time:</strong> Style ${caps.estimates.styleSec} | Review ${caps.estimates.vlmSec}</div>
    </div>
    ${caps.estimates.warning ? `<p class="warn-banner">${caps.estimates.warning}</p>` : ''}
    <details id="cache-drawer" class="cache-drawer">
      <summary>Manage Downloaded AI Models (Inspect / Free Storage)</summary>
      <div id="cache-body" class="cache-body">Click to inspect browser cache...</div>
    </details>
  `;

  const drawer = container.querySelector('#cache-drawer');
  const body = container.querySelector('#cache-body');
  const quotaCell = container.querySelector('#storage-quota-cell');

  async function refreshCacheList() {
    body.textContent = 'Scanning browser storage...';
    const info = await inspectCachedModels(caps);
    if (info.freeMB !== null) {
      quotaCell.innerHTML = `<strong>Offline Storage:</strong> ${info.freeMB} MB free (${info.usedMB} MB used)`;
    }

    if (info.groups.length === 0) {
      body.innerHTML = '<p>No downloaded models cached in this browser.</p>';
      return;
    }

    body.innerHTML = `
      <div class="cache-actions">
        <span>Total browser cache used by this site: <strong>${info.usedMB ?? '?'} MB</strong></span>
        <button id="btn-clean-unused">Delete Unused / Incompatible Models</button>
        <button id="btn-clean-all" class="btn-cancel">Delete All Cached Models</button>
      </div>
      <div class="cache-list">
        ${info.groups
          .map(
            (g, idx) => `
          <div class="cache-row">
            <div>
              <strong>${g.repo}</strong>
              <span class="badge ${g.usable ? 'badge-ok' : 'badge-unused'}">${
                g.usable ? 'Compatible' : 'Unused / Incompatible'
              }</span>
              <div class="cache-sub">Cache: ${g.cacheName} · ${g.files.length} file(s)${
                g.knownBytes ? ` · ${(g.knownBytes / 1e6).toFixed(1)} MB` : ''
              }</div>
            </div>
            <button class="btn-del-group" data-idx="${idx}">Delete</button>
          </div>
        `
          )
          .join('')}
      </div>
    `;

    body.querySelector('#btn-clean-unused').addEventListener('click', async () => {
      await deleteUnusedGroups(caps);
      await refreshCacheList();
    });
    body.querySelector('#btn-clean-all').addEventListener('click', async () => {
      if (!window.confirm('Delete all downloaded AI models from browser storage? (Saved presets stay intact.)')) return;
      await clearAllModelCaches();
      await refreshCacheList();
    });
    body.querySelectorAll('.btn-del-group').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await deleteModelGroup(info.groups[Number(btn.dataset.idx)]);
        await refreshCacheList();
      });
    });
  }

  drawer.addEventListener('toggle', () => {
    if (drawer.open) refreshCacheList();
  });
}
