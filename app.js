(() => {
  'use strict';

  const INITIAL_ROWS = 100;

  let allDeals = [];
  let currentRows = [];
  let showAll = false;
  let sortCol = 'score';
  let sortDir = 'desc';

  const els = {
    statTotal: document.getElementById('stat-total'),
    statMaxPct: document.getElementById('stat-max-pct'),
    statMaxSaved: document.getElementById('stat-max-saved'),
    statShowing: document.getElementById('stat-showing'),
    search: document.getElementById('search-input'),
    category: document.getElementById('category-filter'),
    sort: document.getElementById('sort-select'),
    maxPrice: document.getElementById('max-price'),
    onlyWas: document.getElementById('only-was'),
    onlyCode: document.getElementById('only-code'),
    tbody: document.getElementById('deals-tbody'),
    tableFooter: document.getElementById('table-footer'),
    tableFooterInfo: document.getElementById('table-footer-info'),
    showAllBtn: document.getElementById('show-all-btn'),
    exportCsv: document.getElementById('export-csv'),
    toast: document.getElementById('toast'),
  };

  const ths = Array.from(document.querySelectorAll('th.sortable'));
  let toastTimer = null;

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 1600);
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function enrich(raw) {
    const price = Number(raw.price) || 0;
    const was = raw.was != null && Number(raw.was) > price ? Number(raw.was) : null;
    const saved = was ? +(was - price).toFixed(2) : 0;
    const pct = was ? +((saved / was) * 100).toFixed(1) : 0;
    const cheapBonus = price <= 20 ? 12 : price <= 50 ? 8 : price <= 130 ? 4 : 0;
    const score = +(pct * 1.2 + Math.min(saved, 400) * 0.15 + cheapBonus).toFixed(1);
    const category = (raw.category || 'Other').trim();
    const product = (raw.product || '').trim();
    const code = (raw.code || '').trim().toUpperCase();
    const notes = (raw.notes || '').trim();
    const url = raw.url || 'https://www.pbtech.co.nz/';
    return {
      category,
      product,
      price,
      was,
      saved,
      pct,
      score,
      code,
      notes,
      url,
      blob: `${product} ${category} ${code} ${notes}`.toLowerCase(),
    };
  }

  function populateCategories() {
    const counts = new Map();
    for (const d of allDeals) {
      counts.set(d.category, (counts.get(d.category) || 0) + 1);
    }
    const sorted = Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    els.category.innerHTML =
      `<option value="ALL">All Categories (${allDeals.length})</option>` +
      sorted.map(([c, n]) => `<option value="${esc(c)}">${esc(c)} (${n})</option>`).join('');
  }

  function updateHeaderIndicators() {
    ths.forEach((th) => {
      const col = th.dataset.sort;
      const ind = th.querySelector('.sort-ind');
      if (col === sortCol) {
        th.classList.add('sort-active');
        ind.textContent = sortDir === 'asc' ? '▲' : '▼';
      } else {
        th.classList.remove('sort-active');
        ind.textContent = '';
      }
    });

    const key = `${sortCol}:${sortDir}`;
    const matchingOpt = Array.from(els.sort.options).find((o) => o.value === key);
    if (matchingOpt) els.sort.value = key;
  }

  function compareRows(a, b) {
    const dir = sortDir === 'asc' ? 1 : -1;
    let cmp = 0;

    if (sortCol === 'product' || sortCol === 'category') {
      cmp = a[sortCol].localeCompare(b[sortCol]);
    } else if (sortCol === 'was') {
      const av = a.was ?? -1;
      const bv = b.was ?? -1;
      cmp = av - bv;
    } else {
      cmp = a[sortCol] - b[sortCol];
    }

    if (cmp !== 0) return cmp * dir;
    return b.saved - a.saved || a.price - b.price;
  }

  function render(resetLimit = false) {
    if (resetLimit) showAll = false;

    const q = els.search.value.trim().toLowerCase();
    const terms = q ? q.split(/\s+/).filter(Boolean) : [];
    const cat = els.category.value;
    const maxRaw = els.maxPrice.value.trim();
    const maxP = maxRaw !== '' ? parseFloat(maxRaw) : Infinity;
    const onlyWas = els.onlyWas.checked;
    const onlyCode = els.onlyCode.checked;

    currentRows = allDeals.filter((d) => {
      if (cat !== 'ALL' && d.category !== cat) return false;
      if (d.price > maxP) return false;
      if (onlyWas && !d.was) return false;
      if (onlyCode && !d.code) return false;
      if (terms.length && !terms.every((t) => d.blob.includes(t))) return false;
      return true;
    });

    currentRows.sort(compareRows);
    updateHeaderIndicators();

    // Update stats
    els.statTotal.textContent = allDeals.length;
    els.statShowing.textContent = currentRows.length;
    const maxPct = Math.max(0, ...allDeals.map((d) => d.pct));
    const maxSaved = Math.max(0, ...allDeals.map((d) => d.saved));
    els.statMaxPct.textContent = maxPct > 0 ? `-${Math.round(maxPct)}%` : '—';
    els.statMaxSaved.textContent = maxSaved > 0 ? `$${Math.round(maxSaved)}` : '—';

    if (currentRows.length === 0) {
      els.tbody.innerHTML = '<tr><td colspan="8" class="empty-cell">No deals match your filters.</td></tr>';
      els.tableFooter.hidden = true;
      return;
    }

    const limit = showAll ? currentRows.length : Math.min(INITIAL_ROWS, currentRows.length);
    const slice = currentRows.slice(0, limit);

    els.tbody.innerHTML = slice
      .map((d) => {
        const discHtml =
          d.pct > 0
            ? `<span class="steam-disc">-${Math.round(d.pct)}%</span>`
            : '<span class="muted-dash">—</span>';

        const wasHtml = d.was ? `$${d.was.toFixed(2)}` : '<span class="muted-dash">—</span>';
        const savedHtml =
          d.saved > 0
            ? `<span class="price-saved">$${d.saved.toFixed(2)}</span>`
            : '<span class="muted-dash">—</span>';

        const codeHtml = d.code
          ? `<button type="button" class="code-chip" data-copy="${esc(d.code)}" title="Click to copy ${esc(d.code)}">${esc(d.code)}</button>`
          : '';

        const mobMetaParts = [];
        if (d.was) mobMetaParts.push(`<span class="price-was">$${d.was.toFixed(2)}</span>`);
        if (d.code) mobMetaParts.push(codeHtml);
        if (d.category) mobMetaParts.push(`<span class="mob-cat">${esc(d.category)}</span>`);
        const mobSubHtml = mobMetaParts.length ? `<div class="mob-sub">${mobMetaParts.join('')}</div>` : '';
        const mobDiscHtml = d.pct > 0 ? `<div class="mob-disc">${discHtml}</div>` : '';

        return `
          <tr>
            <td class="col-val">${d.score.toFixed(0)}</td>
            <td class="col-cat" title="${esc(d.category)}">${esc(d.category)}</td>
            <td class="col-prod"><a class="prod-link" href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">${esc(d.product)}</a>${mobSubHtml}</td>
            <td class="col-pct num">${discHtml}</td>
            <td class="col-price num price-sale"><div>$${d.price.toFixed(2)}</div>${mobDiscHtml}</td>
            <td class="col-was num price-was">${wasHtml}</td>
            <td class="col-saved num">${savedHtml}</td>
            <td class="col-notes" title="${esc(d.notes)}">${codeHtml}${esc(d.notes)}</td>
          </tr>
        `;
      })
      .join('');

    if (limit < currentRows.length) {
      els.tableFooter.hidden = false;
      els.tableFooterInfo.textContent = `Showing ${limit} of ${currentRows.length} deals`;
      els.showAllBtn.textContent = `Show All (${currentRows.length})`;
    } else {
      els.tableFooter.hidden = true;
    }
  }

  async function copyCode(code) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(code);
      } else {
        const ta = document.createElement('textarea');
        ta.value = code;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      showToast(`Copied ${code}`);
    } catch {
      showToast(`Code: ${code}`);
    }
  }

  function exportCsv() {
    const headers = ['Value Score', 'Category', 'Product', 'Sale (NZD)', 'Was (NZD)', '$ Saved', '% Off', 'Promo Code', 'Notes', 'URL'];
    const lines = [headers.join(',')];
    currentRows.forEach((d) => {
      const vals = [
        d.score,
        d.category,
        d.product,
        d.price.toFixed(2),
        d.was ? d.was.toFixed(2) : '',
        d.saved.toFixed(2),
        d.pct > 0 ? `${d.pct.toFixed(1)}%` : '',
        d.code,
        d.notes,
        d.url,
      ];
      lines.push(vals.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','));
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'aryanpcs_pbtech_deals.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function bindEvents() {
    els.search.addEventListener('input', () => render(true));
    els.category.addEventListener('change', () => render(true));
    els.maxPrice.addEventListener('input', () => render(true));
    els.onlyWas.addEventListener('change', () => render(true));
    els.onlyCode.addEventListener('change', () => render(true));

    els.sort.addEventListener('change', () => {
      const [col, dir] = els.sort.value.split(':');
      sortCol = col;
      sortDir = dir;
      render(false);
    });

    // Clickable SteamDB-style column headers
    ths.forEach((th) => {
      th.addEventListener('click', () => {
        const col = th.dataset.sort;
        if (sortCol === col) {
          sortDir = sortDir === 'desc' ? 'asc' : 'desc';
        } else {
          sortCol = col;
          sortDir = col === 'price' || col === 'product' || col === 'category' ? 'asc' : 'desc';
        }
        render(false);
      });
    });

    els.showAllBtn.addEventListener('click', () => {
      showAll = true;
      render(false);
    });

    els.exportCsv.addEventListener('click', exportCsv);

    els.tbody.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-copy]');
      if (!btn) return;
      copyCode(btn.dataset.copy);
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && document.activeElement !== els.search && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
        e.preventDefault();
        els.search.focus();
      } else if (e.key === 'Escape' && document.activeElement === els.search) {
        if (els.search.value) {
          els.search.value = '';
          render(true);
        }
        els.search.blur();
      }
    });
  }

  async function loadMeta() {
    try {
      const res = await fetch(`./deals_meta.json?t=${Date.now()}`);
      if (!res.ok) return;
      const meta = await res.json();
      const line = document.getElementById('scraped-line');
      const label = document.getElementById('last-scraped');
      if (meta && meta.last_scraped && line && label) {
        label.textContent = meta.last_scraped;
        line.hidden = false;
      }
    } catch {}
  }

  async function init() {
    bindEvents();
    loadMeta();
    try {
      const res = await fetch(`./deals_data.json?t=${Date.now()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = await res.json();
      allDeals = raw.map(enrich);
      populateCategories();
      render(true);
    } catch (err) {
      els.tbody.innerHTML = `<tr><td colspan="8" class="empty-cell">Failed to load deals_data.json (${esc(err.message)})</td></tr>`;
    }
  }

  init();
})();
