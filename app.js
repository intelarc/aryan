(() => {
  'use strict';

  const BATCH_SIZE = 80;
  const SEARCH_DEBOUNCE_MS = 60;
  const PBTECH_PRODUCT_BASE = 'https://www.pbtech.co.nz/product/';
  const collator = new Intl.Collator('en', { sensitivity: 'base' });

  let cats = [];
  let subs = [];
  let codes = [];
  let escCats = [];
  let escSubs = [];
  let escCodes = [];
  let catEntries = [];
  let allSubEntries = [];
  let catSubEntries = [];

  let allDeals = [];
  let currentRows = [];
  let renderedCount = 0;
  let sortCol = 'score';
  let sortDir = 'desc';
  let searchTimer = null;
  let toastTimer = null;
  let observer = null;

  const els = {
    statTotal: document.getElementById('stat-total'),
    statMaxPct: document.getElementById('stat-max-pct'),
    statMaxSaved: document.getElementById('stat-max-saved'),
    statShowing: document.getElementById('stat-showing'),
    search: document.getElementById('search-input'),
    category: document.getElementById('category-filter'),
    subcategory: document.getElementById('subcategory-filter'),
    sort: document.getElementById('sort-select'),
    minDiscount: document.getElementById('min-discount'),
    maxPrice: document.getElementById('max-price'),
    onlyWas: document.getElementById('only-was'),
    onlyCode: document.getElementById('only-code'),
    filtersToggle: document.getElementById('filters-toggle'),
    toolbarMore: document.getElementById('toolbar-more'),
    tbody: document.getElementById('deals-tbody'),
    sentinel: document.getElementById('scroll-sentinel'),
    tableFooter: document.getElementById('table-footer'),
    tableFooterInfo: document.getElementById('table-footer-info'),
    loadMoreBtn: document.getElementById('load-more-btn'),
    exportCsv: document.getElementById('export-csv'),
    toast: document.getElementById('toast'),
  };

  const ths = Array.from(document.querySelectorAll('th.sortable'));

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 1600);
  }

  function esc(str) {
    const s = String(str ?? '');
    if (!/[&<>"']/.test(s)) return s;
    return s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function buildUrl(sku) {
    if (!sku) return 'https://www.pbtech.co.nz/';
    if (sku.startsWith('http://') || sku.startsWith('https://')) return sku;
    return PBTECH_PRODUCT_BASE + sku;
  }

  function makeDeal(ci, si, product, rawPrice, rawWas, cdi, notes, sku) {
    const price = Number(rawPrice) || 0;
    const wasNum = rawWas != null ? Number(rawWas) : 0;
    const was = wasNum > price ? wasNum : 0;
    const saved = was > 0 ? Math.round((was - price) * 100) / 100 : 0;
    const pct = was > 0 ? Math.round((saved / was) * 1000) / 10 : 0;
    const cheapBonus = price <= 20 ? 12 : price <= 50 ? 8 : price <= 130 ? 4 : 0;
    const score = Math.round((pct * 1.2 + Math.min(saved, 400) * 0.15 + cheapBonus) * 10) / 10;

    const catStr = cats[ci] || '';
    const subStr = si >= 0 ? (subs[si] || '') : '';
    const codeStr = cdi >= 0 ? (codes[cdi] || '') : '';

    return {
      ci,
      si,
      cdi,
      product,
      price,
      was,
      saved,
      pct,
      score,
      notes,
      sku,
      q: `${product} ${catStr} ${subStr} ${codeStr} ${notes}`.toLowerCase(),
    };
  }

  function ingestData(raw) {
    if (raw && !Array.isArray(raw) && raw.v === 2 && Array.isArray(raw.rows)) {
      cats = (raw.cats || []).map((s) => String(s || 'Other').trim());
      subs = (raw.subs || []).map((s) => String(s || '').trim());
      codes = (raw.codes || []).map((s) => String(s || '').trim().toUpperCase());

      const rows = raw.rows;
      const len = rows.length;
      allDeals = new Array(len);
      for (let i = 0; i < len; i++) {
        const r = rows[i];
        const ci = r[0] | 0;
        const si = r[1] != null ? (r[1] | 0) : -1;
        const product = r[2] ? String(r[2]).trim() : '';
        const cdi = r[5] != null ? (r[5] | 0) : 0;
        const notes = r[6] ? String(r[6]).trim() : '';
        const sku = r[7] ? String(r[7]).trim() : '';
        allDeals[i] = makeDeal(ci, si, product, r[3], r[4], cdi, notes, sku);
      }
    } else if (Array.isArray(raw)) {
      // Legacy array-of-objects fallback
      const catMap = new Map();
      const subMap = new Map();
      const codeMap = new Map([['', 0]]);
      cats = [];
      subs = [];
      codes = [''];

      const getIdx = (map, arr, val) => {
        let idx = map.get(val);
        if (idx === undefined) {
          idx = arr.length;
          arr.push(val);
          map.set(val, idx);
        }
        return idx;
      };

      const len = raw.length;
      allDeals = new Array(len);
      for (let i = 0; i < len; i++) {
        const r = raw[i];
        const cat = (r.category || 'Other').trim();
        const sub = (r.subcategory || '').trim();
        const code = (r.code || '').trim().toUpperCase();
        const ci = getIdx(catMap, cats, cat);
        const si = sub ? getIdx(subMap, subs, sub) : -1;
        const cdi = code ? getIdx(codeMap, codes, code) : 0;
        const product = (r.product || '').trim();
        const notes = (r.notes || '').trim();
        const sku = (r.sku || r.url || '').trim();
        allDeals[i] = makeDeal(ci, si, product, r.price, r.was, cdi, notes, sku);
      }
    } else {
      throw new Error('Unrecognized deals_data.json format');
    }

    escCats = cats.map(esc);
    escSubs = subs.map(esc);
    escCodes = codes.map(esc);

    // Pre-compute category & subcategory counts + global stats in one pass
    const catCounts = new Int32Array(cats.length);
    const subCounts = new Int32Array(subs.length);
    const perCatSubMaps = Array.from({ length: cats.length }, () => new Map());

    let maxPct = 0;
    let maxSaved = 0;

    for (let i = 0; i < allDeals.length; i++) {
      const d = allDeals[i];
      if (d.ci >= 0 && d.ci < cats.length) {
        catCounts[d.ci]++;
        if (d.si >= 0 && d.si < subs.length && subs[d.si]) {
          subCounts[d.si]++;
          const m = perCatSubMaps[d.ci];
          m.set(d.si, (m.get(d.si) || 0) + 1);
        }
      }
      if (d.pct > maxPct) maxPct = d.pct;
      if (d.saved > maxSaved) maxSaved = d.saved;
    }

    catEntries = [];
    for (let i = 0; i < cats.length; i++) {
      if (catCounts[i] > 0) catEntries.push([i, catCounts[i]]);
    }
    catEntries.sort((a, b) => collator.compare(cats[a[0]], cats[b[0]]));

    allSubEntries = [];
    for (let i = 0; i < subs.length; i++) {
      if (subCounts[i] > 0) allSubEntries.push([i, subCounts[i]]);
    }
    allSubEntries.sort((a, b) => collator.compare(subs[a[0]], subs[b[0]]));

    catSubEntries = perCatSubMaps.map((m) =>
      Array.from(m.entries()).sort((a, b) => collator.compare(subs[a[0]], subs[b[0]]))
    );

    // Populate static header stats once
    els.statTotal.textContent = allDeals.length.toLocaleString();
    els.statMaxPct.textContent = maxPct > 0 ? `-${Math.round(maxPct)}%` : '—';
    els.statMaxSaved.textContent = maxSaved > 0 ? `$${Math.round(maxSaved).toLocaleString()}` : '—';
  }

  function populateCategories() {
    const opts = [`<option value="-1">All Categories (${allDeals.length.toLocaleString()})</option>`];
    for (let i = 0; i < catEntries.length; i++) {
      const [ci, count] = catEntries[i];
      opts.push(`<option value="${ci}">${escCats[ci]} (${count.toLocaleString()})</option>`);
    }
    els.category.innerHTML = opts.join('');
  }

  function populateSubcategories(catIdx) {
    const prevVal = parseInt(els.subcategory.value, 10);
    const entries = catIdx >= 0 ? (catSubEntries[catIdx] || []) : allSubEntries;

    if (entries.length === 0) {
      els.subcategory.innerHTML = '<option value="-1">All Subcategories</option>';
      els.subcategory.value = '-1';
      els.subcategory.hidden = allSubEntries.length === 0;
      return;
    }

    els.subcategory.hidden = false;
    let totalInScope = 0;
    let keepPrev = false;
    for (let i = 0; i < entries.length; i++) {
      totalInScope += entries[i][1];
      if (entries[i][0] === prevVal) keepPrev = true;
    }

    const opts = [`<option value="-1">All Subcategories</option>`];
    for (let i = 0; i < entries.length; i++) {
      const [si, count] = entries[i];
      opts.push(`<option value="${si}">${escSubs[si]} (${count.toLocaleString()})</option>`);
    }
    els.subcategory.innerHTML = opts.join('');
    els.subcategory.value = keepPrev ? String(prevVal) : '-1';
  }

  function updateHeaderIndicators() {
    for (let i = 0; i < ths.length; i++) {
      const th = ths[i];
      const col = th.dataset.sort;
      const ind = th.querySelector('.sort-ind');
      if (col === sortCol) {
        th.classList.add('sort-active');
        ind.textContent = sortDir === 'asc' ? '▲' : '▼';
      } else {
        th.classList.remove('sort-active');
        ind.textContent = '';
      }
    }

    const key = `${sortCol}:${sortDir}`;
    for (let i = 0; i < els.sort.options.length; i++) {
      if (els.sort.options[i].value === key) {
        els.sort.value = key;
        break;
      }
    }
  }

  function sortCurrentRows() {
    const dir = sortDir === 'asc' ? 1 : -1;
    const col = sortCol;

    if (col === 'product') {
      currentRows.sort((a, b) => {
        const cmp = collator.compare(a.product, b.product);
        return cmp !== 0 ? cmp * dir : b.saved - a.saved || a.price - b.price;
      });
    } else if (col === 'category') {
      currentRows.sort((a, b) => {
        let cmp = collator.compare(cats[a.ci] || '', cats[b.ci] || '');
        if (cmp === 0) cmp = collator.compare(subs[a.si] || '', subs[b.si] || '');
        return cmp !== 0 ? cmp * dir : b.saved - a.saved || a.price - b.price;
      });
    } else if (col === 'was') {
      currentRows.sort((a, b) => {
        const av = a.was > 0 ? a.was : -1;
        const bv = b.was > 0 ? b.was : -1;
        const cmp = av - bv;
        return cmp !== 0 ? cmp * dir : b.saved - a.saved || a.price - b.price;
      });
    } else {
      currentRows.sort((a, b) => {
        const cmp = a[col] - b[col];
        return cmp !== 0 ? cmp * dir : b.saved - a.saved || a.price - b.price;
      });
    }
  }

  function buildRowsHtml(start, end) {
    const parts = new Array(end - start);
    for (let i = start; i < end; i++) {
      const d = currentRows[i];
      const catEsc = escCats[d.ci] || '';
      const subEsc = d.si >= 0 ? (escSubs[d.si] || '') : '';
      const hasDistinctSub = subEsc && subEsc !== catEsc;
      const catCellHtml = hasDistinctSub
        ? `${catEsc}<span class="cat-sep">/</span><span class="cat-sub">${subEsc}</span>`
        : catEsc;
      const catTitle = hasDistinctSub ? `${catEsc} / ${subEsc}` : catEsc;

      const discHtml =
        d.pct > 0
          ? `<span class="steam-disc">-${Math.round(d.pct)}%</span>`
          : '<span class="muted-dash">—</span>';

      const wasHtml = d.was > 0 ? `$${d.was.toFixed(2)}` : '<span class="muted-dash">—</span>';
      const savedHtml =
        d.saved > 0
          ? `<span class="price-saved">$${d.saved.toFixed(2)}</span>`
          : '<span class="muted-dash">—</span>';

      const codeEsc = d.cdi >= 0 ? (escCodes[d.cdi] || '') : '';
      const codeHtml = codeEsc
        ? `<button type="button" class="code-chip" data-copy="${codeEsc}" title="Click to copy ${codeEsc}">${codeEsc}</button>`
        : '';

      const mobMetaParts = [];
      if (d.was > 0) mobMetaParts.push(`<span class="price-was">$${d.was.toFixed(2)}</span>`);
      if (d.saved >= 1) mobMetaParts.push(`<span class="mob-saved">Save $${Math.round(d.saved).toLocaleString()}</span>`);
      if (codeHtml) mobMetaParts.push(codeHtml);
      const mobCatLabel = subEsc || catEsc;
      if (mobCatLabel) mobMetaParts.push(`<span class="mob-cat">${mobCatLabel}</span>`);
      const mobSubHtml = mobMetaParts.length ? `<div class="mob-sub">${mobMetaParts.join('')}</div>` : '';
      const mobDiscHtml = d.pct > 0 ? `<div class="mob-disc">${discHtml}</div>` : '';

      const prodEsc = esc(d.product);
      const notesEsc = d.notes ? esc(d.notes) : '';
      const urlEsc = esc(buildUrl(d.sku));

      parts[i - start] =
        `<tr>` +
        `<td class="col-val">${Math.round(d.score)}</td>` +
        `<td class="col-cat" title="${catTitle}">${catCellHtml}</td>` +
        `<td class="col-prod"><a class="prod-link" href="${urlEsc}" target="_blank" rel="noopener noreferrer">${prodEsc}</a>${mobSubHtml}</td>` +
        `<td class="col-pct num">${discHtml}</td>` +
        `<td class="col-price num price-sale"><div>$${d.price.toFixed(2)}</div>${mobDiscHtml}</td>` +
        `<td class="col-was num price-was">${wasHtml}</td>` +
        `<td class="col-saved num">${savedHtml}</td>` +
        `<td class="col-notes" title="${notesEsc}">${codeHtml}${notesEsc}</td>` +
        `</tr>`;
    }
    return parts.join('');
  }

  function updateFooter() {
    const total = currentRows.length;
    if (renderedCount < total) {
      const remaining = total - renderedCount;
      const nextStep = Math.min(BATCH_SIZE, remaining);
      els.tableFooter.hidden = false;
      els.tableFooterInfo.textContent = `Showing ${renderedCount.toLocaleString()} of ${total.toLocaleString()} deals`;
      els.loadMoreBtn.textContent = `Load more (+${nextStep})`;
    } else {
      els.tableFooter.hidden = true;
    }
  }

  function appendNextBatch() {
    if (renderedCount >= currentRows.length) return;
    const nextEnd = Math.min(renderedCount + BATCH_SIZE, currentRows.length);
    els.tbody.insertAdjacentHTML('beforeend', buildRowsHtml(renderedCount, nextEnd));
    renderedCount = nextEnd;
    updateFooter();
  }

  function renderTableFromCurrent() {
    updateHeaderIndicators();
    els.statShowing.textContent = currentRows.length.toLocaleString();

    if (currentRows.length === 0) {
      renderedCount = 0;
      els.tbody.innerHTML = '<tr><td colspan="8" class="empty-cell">No deals match your filters.</td></tr>';
      els.tableFooter.hidden = true;
      return;
    }

    const initialEnd = Math.min(BATCH_SIZE, currentRows.length);
    els.tbody.innerHTML = buildRowsHtml(0, initialEnd);
    renderedCount = initialEnd;
    updateFooter();
  }

  function filterAndRender() {
    const q = els.search.value.trim().toLowerCase();
    const terms = q ? q.split(/\s+/).filter(Boolean) : null;
    const termCount = terms ? terms.length : 0;
    const catIdx = parseInt(els.category.value, 10);
    const subIdx = parseInt(els.subcategory.value, 10);
    const minPct = parseFloat(els.minDiscount.value) || 0;
    const maxRaw = els.maxPrice.value.trim();
    const maxP = maxRaw !== '' ? parseFloat(maxRaw) : Infinity;
    const onlyWas = els.onlyWas.checked;
    const onlyCode = els.onlyCode.checked;

    if (els.filtersToggle) {
      let extraCount = 0;
      if (minPct > 0) extraCount++;
      if (maxRaw !== '') extraCount++;
      if (onlyWas) extraCount++;
      if (onlyCode) extraCount++;
      els.filtersToggle.textContent = extraCount > 0 ? `Filters (${extraCount})` : 'Filters';
      els.filtersToggle.classList.toggle('has-active', extraCount > 0);
    }

    const out = [];
    for (let i = 0; i < allDeals.length; i++) {
      const d = allDeals[i];
      if (catIdx >= 0 && d.ci !== catIdx) continue;
      if (subIdx >= 0 && d.si !== subIdx) continue;
      if (minPct > 0 && d.pct < minPct) continue;
      if (d.price > maxP) continue;
      if (onlyWas && d.was <= 0) continue;
      if (onlyCode && !(d.cdi >= 0 && codes[d.cdi])) continue;
      if (termCount > 0) {
        let match = true;
        for (let t = 0; t < termCount; t++) {
          if (d.q.indexOf(terms[t]) === -1) {
            match = false;
            break;
          }
        }
        if (!match) continue;
      }
      out.push(d);
    }

    currentRows = out;
    sortCurrentRows();
    renderTableFromCurrent();
  }

  function scheduleFilter() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(filterAndRender, SEARCH_DEBOUNCE_MS);
  }

  function setupObserver() {
    if (!('IntersectionObserver' in window) || !els.sentinel) return;
    observer = new IntersectionObserver(
      (entries) => {
        if (entries[0] && entries[0].isIntersecting && renderedCount < currentRows.length) {
          appendNextBatch();
        }
      },
      { rootMargin: '400px 0px' }
    );
    observer.observe(els.sentinel);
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
    const headers = [
      'Value Score',
      'Category',
      'Subcategory',
      'Product',
      'Sale (NZD)',
      'Was (NZD)',
      '$ Saved',
      '% Off',
      'Promo Code',
      'Notes',
      'URL',
    ];
    const lines = new Array(currentRows.length + 1);
    lines[0] = headers.join(',');

    for (let i = 0; i < currentRows.length; i++) {
      const d = currentRows[i];
      const vals = [
        d.score,
        cats[d.ci] || '',
        d.si >= 0 ? (subs[d.si] || '') : '',
        d.product,
        d.price.toFixed(2),
        d.was > 0 ? d.was.toFixed(2) : '',
        d.saved.toFixed(2),
        d.pct > 0 ? `${d.pct.toFixed(1)}%` : '',
        d.cdi >= 0 ? (codes[d.cdi] || '') : '',
        d.notes,
        buildUrl(d.sku),
      ];
      lines[i + 1] = vals.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',');
    }

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'aryanpcs_pbtech_deals.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function bindEvents() {
    els.search.addEventListener('input', () => {
      if (els.search.value === '') {
        clearTimeout(searchTimer);
        filterAndRender();
      } else {
        scheduleFilter();
      }
    });

    els.search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        clearTimeout(searchTimer);
        filterAndRender();
      }
    });

    els.category.addEventListener('change', () => {
      const catIdx = parseInt(els.category.value, 10);
      populateSubcategories(catIdx);
      filterAndRender();
    });

    els.subcategory.addEventListener('change', filterAndRender);
    els.minDiscount.addEventListener('change', filterAndRender);

    els.maxPrice.addEventListener('input', () => {
      if (els.maxPrice.value === '') {
        clearTimeout(searchTimer);
        filterAndRender();
      } else {
        scheduleFilter();
      }
    });

    els.onlyWas.addEventListener('change', filterAndRender);
    els.onlyCode.addEventListener('change', filterAndRender);

    if (els.filtersToggle && els.toolbarMore) {
      els.filtersToggle.addEventListener('click', () => {
        const open = els.toolbarMore.classList.toggle('open');
        els.filtersToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
    }

    els.sort.addEventListener('change', () => {
      const [col, dir] = els.sort.value.split(':');
      sortCol = col;
      sortDir = dir;
      sortCurrentRows();
      renderTableFromCurrent();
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
        sortCurrentRows();
        renderTableFromCurrent();
      });
    });

    els.loadMoreBtn.addEventListener('click', appendNextBatch);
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
          clearTimeout(searchTimer);
          filterAndRender();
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
      ingestData(raw);
      populateCategories();
      populateSubcategories(-1);
      filterAndRender();
    } catch (err) {
      els.tbody.innerHTML = `<tr><td colspan="8" class="empty-cell">Failed to load deals_data.json (${esc(err.message)})</td></tr>`;
    }
  }

  init();
})();
