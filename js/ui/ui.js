/* GitFiler - all the panels around the canvas:
 * top bar, Explorer / Libraries / Insights sidebar, Details panel, layer bar, legend, settings drawer,
 * welcome + loading screens, context menu, export menu, help, color picker, toasts. */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;
  const V = GF.views;
  const T = GF.theme;
  const A = GF.analyzer;
  const S = GF.sources;
  const el = U.el;
  const $ = U.$;

  const ui = GF.ui = {};
  let App = null;

  const ICON = {
    files: '<svg viewBox="0 0 24 24"><path d="M4 4h6l2 2h8v12H4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    functions: '<svg viewBox="0 0 24 24"><circle cx="6" cy="7" r="2.6" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="18" cy="7" r="2.6" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="17" r="2.6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8.4 8.6l2.4 6M15.6 8.6l-2.4 6M8.6 7h6.8" stroke="currentColor" stroke-width="1.6"/></svg>',
    nested: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><rect x="6" y="9" width="5" height="4" rx="1" fill="currentColor"/><rect x="13" y="13" width="5" height="4" rx="1" fill="currentColor"/><path d="M3 7.5h18" stroke="currentColor" stroke-width="1.5"/></svg>',
    layers: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="2.6" fill="currentColor"/><path d="M10 6v12M15 4v16M20 7v10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-dasharray="2 2.6"/><path d="M7.5 12H20" stroke="currentColor" stroke-width="1.4"/></svg>',
    fit: '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    help: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9.5 9.5a2.6 2.6 0 1 1 3.6 2.4c-.8.4-1.1.9-1.1 1.8M12 16.8v.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    export: '<svg viewBox="0 0 24 24"><path d="M12 3v12M7 8l5-5 5 5M4 15v5h16v-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    relayout: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    doc: '<svg viewBox="0 0 24 24"><path d="M6 3h8l4 4v14H6z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M14 3v4h4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    home: '<svg viewBox="0 0 24 24"><path d="M3.5 11 12 4l8.5 7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M6 9.5V20h4.5v-5.5h3V20H18V9.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    folder: '<svg viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v11H3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    github: '<svg viewBox="0 0 16 16"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38v-1.33c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.71 1.22 1.87.87 2.33.66.07-.52.28-.87.5-1.07-1.78-.2-3.65-.89-3.65-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>',
    eye: '<svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    chev: '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    logo: '<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="10" height="7" rx="1.5"/><rect x="19" y="4" width="10" height="7" rx="1.5"/><rect x="11" y="21" width="10" height="7" rx="1.5"/><path d="M8 11v4.5h16V11M16 15.5V21" stroke-width="1.6"/></svg>',
  };
  ui.ICON = ICON;
  const icon = (name, cls) => el('span', { class: 'ico' + (cls ? ' ' + cls : ''), html: ICON[name] || '' });

  // ------------------------------------------------------------------------------------------
  // init
  // ------------------------------------------------------------------------------------------
  ui.init = function (app) {
    App = app;
    buildTopbar();
    buildSidebar();
    buildStageChrome();
    buildDetails();
    buildSettings();
    App.loading = buildLoading();
    buildDragDrop();
    App.on('model', () => { renderExplorer(); renderLibs(); renderTypes(); renderInsights(); renderDetails(); updateRepoBadge(); });
    App.on('rendered', () => {
      renderLegend(); renderNotes(); renderLayerBar(); renderViewBar(); updateViewTabs(); updateZoomLabel(); stageEmpty();
      if (!document.body.classList.contains('det-idle') && !hasSelection()) renderDetails(); // what was picked is gone
    });
    App.on('group', () => { renderViewBar(); updateViewTabs(); });
    App.on('select', () => { renderDetails(); renderLayerBar(); placeNotes(); syncExplorerSelection(); });
    App.on('highlight', () => { renderLayerBar(); placeNotes(); renderLegend(); });
    App.on('layer', () => renderDetails());
    App.on('filters', () => { renderExplorer(); renderTypes(); renderSettings(); });
    App.on('libs', () => renderLibs());
    App.on('types', () => renderTypes());
    // Collapse all / Expand all (Explorer buttons, right-click menu): the tree on the left folds or opens too
    // a folder opened or closed in the diagram: the same in the tree
    App.on('folderOpen', (dirId, open) => {
      const p = dirId.slice(2);
      if (open) { for (let d = p; d; d = U.dirname(d)) explorerOpen.add(d); } else explorerOpen.delete(p);
      if (ui._drawTree) ui._drawTree();
    });
    App.on('collapseAll', (shut) => { explorerOpen.clear(); explorerOpen.add(''); if (!shut && App.model) for (const d of App.model.dirs.keys()) explorerOpen.add(d); });
    App.on('view', () => updateViewTabs());
    App.on('settings', () => renderSettings());
    App.canvas.on('view', U.throttle(updateZoomLabel, 100));
    App.canvas.on('edge:hover', (e, ev) => App.canvas.showTip(edgeTipHtml(e), ev));
    App.canvas.on('node:hover', U.debounce((id, ev) => { /* tooltips for truncated labels */ const n = App.vg && App.vg.nodes.get(id); if (n && App.canvas._hoverId === id) App.canvas.showTip(nodeTipHtml(n), ev); }, 450));
    App.canvas.on('node:unhover', () => App.canvas.hideTip());
    App.canvas.on('node:context', (id, ev) => openNodeMenu(id, ev));
    App.canvas.on('bg:context', (ev) => openBgMenu(ev));
    App.canvas.on('edge:click', (id) => { const e = App.vg.edges.find((x) => x.id === id); if (e) App.select(e.to); });
    document.addEventListener('pointerdown', (ev) => { if (!ev.target.closest('.menu, .dropdown, [data-menu]')) ui.closeMenus(); }, true);
    window.addEventListener('resize', U.debounce(() => App.minimap.schedule(), 100));
    // the stage narrows / widens when the side panels open, close or get dragged wider
    if (window.ResizeObserver) new ResizeObserver(() => settingsInset()).observe($('#stage'));
    // a panel shown or hidden (body classes): the floating bits step aside
    new MutationObserver(() => settingsInset()).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    // small screens: touching the diagram puts the sidebar away
    $('#stage').addEventListener('pointerdown', (ev) => { if (isCompact() && App.settings.sidebar && !ev.target.closest('#sidebarOpen')) App.applySettings({ sidebar: false }); }, true);
  };

  // ------------------------------------------------------------------------------------------
  // top bar
  // ------------------------------------------------------------------------------------------
  function buildTopbar() {
    const bar = $('#topbar');
    bar.textContent = '';
    const brand = el('div', { class: 'brand', title: 'GitFiler — back to the start screen', onclick: () => App.goHome() }, el('span', { class: 'logo', html: ICON.logo }), el('span', { class: 'brand-name' }, 'Git', el('b', {}, 'Filer')));
    // Home: the start screen (a plain link too, so middle-click / Ctrl+click opens it in a new tab)
    const home = el('a', { class: 'btn icon-btn home-btn', href: location.pathname, title: 'Home: the start screen', 'aria-label': 'Home', onclick: (ev) => { if (plainClick(ev)) { ev.preventDefault(); App.goHome(); } } }, icon('home'));
    const input = el('input', { id: 'repoInput', type: 'text', placeholder: 'owner/repo or GitHub URL', spellcheck: 'false', autocomplete: 'off' });
    const form = el('form', { class: 'repo-form', onsubmit: (ev) => { ev.preventDefault(); submitRepo(input.value); } },
      icon('github', 'gh'), input, el('button', { class: 'btn primary', type: 'submit' }, 'Map it'),
      el('button', { class: 'btn icon-btn', type: 'button', title: 'Open a folder on this computer', onclick: () => pickFolder() }, icon('folder')));
    // Folders / Files / Functions: on/off switches (what is on picks the view), then the Layers view
    const tabs = el('nav', { class: 'view-tabs', id: 'viewTabs' });
    const swIcon = { folders: 'folder', files: 'doc', functions: 'functions' };
    for (const s of V.SWITCHES) {
      tabs.appendChild(el('button', { class: 'vtab vswitch', 'data-switch': s.id, 'aria-pressed': 'false', title: s.desc + ': click to turn on / off (' + s.key + ')', onclick: () => App.model && App.setSwitch(s.id) },
        el('span', { class: 'sw-dot' }), el('span', { class: 'ico', html: ICON[swIcon[s.id]] }), el('span', { class: 'vtab-label' }, s.label)));
    }
    tabs.appendChild(el('span', { class: 'vtab-sep' }));
    const lv = V.VIEWS.find((v) => v.id === 'layers');
    tabs.appendChild(el('button', { class: 'vtab', 'data-view': 'layers', title: lv.desc + ' (4) — click again to go back', onclick: () => { if (!App.model) return; if (App.view === 'layers') App.setView(App.lastView || 'files'); else if (App.layerOrigins().length) App.focusSelection(); else App.setView('layers'); } }, el('span', { class: 'ico', html: ICON.layers }), el('span', { class: 'vtab-label' }, lv.label)));
    const search = el('div', { class: 'search-box' },
      el('input', { id: 'search', type: 'search', placeholder: 'Search files, functions, libraries…  ( / )', autocomplete: 'off', spellcheck: 'false' }),
      el('div', { id: 'searchResults', class: 'dropdown' }));
    const actions = el('div', { class: 'top-actions' },
      el('button', { class: 'btn icon-btn', title: 'Re-run the layout (R) — also clears positions you dragged in this view', onclick: () => App.model && App.resetPositions() }, icon('relayout')),
      el('button', { class: 'btn icon-btn', 'data-menu': 'export', title: 'Export / download', onclick: (ev) => openExportMenu(ev.currentTarget) }, icon('export')),
      el('button', { class: 'btn icon-btn', title: 'Settings: colors, sizes, fonts, lines, what to show', onclick: () => ui.toggleSettings() }, icon('gear')),
      el('button', { class: 'btn icon-btn', title: 'Help & keyboard shortcuts (?)', onclick: () => ui.showHelp() }, icon('help')));
    // how the boxes are grouped and ordered: right of the view tabs (filled in by renderViewBar)
    const viewBar = el('div', { id: 'viewBar', class: 'top-viewbar' });
    const zoom = el('div', { id: 'zoomTop', class: 'zoom-top' }); // the zoom buttons move in here (buildStageChrome)
    bar.append(brand, home, form, tabs, viewBar, search, zoom, actions);
    wireSearch();
  }
  function submitRepo(text) {
    const spec = S.parseRepoInput(text);
    if (!spec) { App.toast('Type a GitHub repo like "lhosk/EUSTASS" or paste its URL.', 'warn'); return; }
    App.load(spec);
  }
  ui.submitRepo = submitRepo;
  function pickFolder() {
    const inp = $('#folderInput');
    inp.value = '';
    inp.onchange = () => { if (inp.files && inp.files.length) App.load({ local: true, items: inp.files }); };
    inp.click();
  }
  ui.pickFolder = pickFolder;
  function updateRepoBadge() {
    const r = App.model && App.model.repo;
    const inp = $('#repoInput');
    if (r && inp && r.source === 'github') inp.value = r.fullName + (r.path ? '/' + r.path : '');
    else if (r && inp) inp.value = '';
  }
  function updateViewTabs() {
    const s = App.switches ? App.switches() : {};
    const inLayers = App.view === 'layers';
    for (const b of document.querySelectorAll('.vtab[data-view]')) b.classList.toggle('active', b.dataset.view === App.view);
    for (const b of document.querySelectorAll('.vswitch')) {
      const on = !!s[b.dataset.switch];
      b.classList.toggle('on', on);
      b.classList.toggle('dim', inLayers);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  // ---- search ----
  function wireSearch() {
    const inp = $('#search'), box = $('#searchResults');
    let items = [], active = 0;
    const draw = () => {
      box.textContent = '';
      if (!items.length) { box.classList.remove('on'); return; }
      items.forEach((it, i) => {
        const row = el('div', { class: 'sr-row' + (i === active ? ' active' : ''), onmousedown: (ev) => { ev.preventDefault(); choose(i); } },
          el('span', { class: 'sr-kind k-' + it.kind }, it.kind),
          el('span', { class: 'sr-label' }, it.label),
          el('span', { class: 'sr-sub' }, it.sub));
        box.appendChild(row);
      });
      box.appendChild(el('div', { class: 'sr-foot' }, '↵ select  ·  Shift+↵ highlight all ' + items.length + '  ·  Esc close'));
      box.classList.add('on');
    };
    const choose = (i) => {
      const it = items[i];
      if (!it) return;
      box.classList.remove('on');
      inp.blur();
      if (it.kind === 'lib') { ui.sideTab('libs'); App.toggleLib(it.id, true); return; }
      App.setSearchHighlight(null);
      App.selectModel(it.id);
    };
    const update = U.debounce(() => {
      if (!App.model) return;
      items = App.search(inp.value, 40);
      active = 0;
      draw();
    }, 90);
    inp.addEventListener('input', update);
    inp.addEventListener('focus', () => { if (inp.value) update(); });
    inp.addEventListener('blur', () => setTimeout(() => box.classList.remove('on'), 120));
    inp.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowDown') { active = Math.min(items.length - 1, active + 1); draw(); ev.preventDefault(); }
      else if (ev.key === 'ArrowUp') { active = Math.max(0, active - 1); draw(); ev.preventDefault(); }
      else if (ev.key === 'Enter') {
        ev.preventDefault();
        if (ev.shiftKey) { App.setSearchHighlight(items.filter((x) => x.kind !== 'lib').map((x) => x.id)); box.classList.remove('on'); inp.blur(); App.toast('Highlighting ' + items.length + ' matches. Esc clears.'); }
        else choose(active);
      } else if (ev.key === 'Escape') { inp.value = ''; items = []; draw(); App.setSearchHighlight(null); inp.blur(); }
    });
  }

  // ------------------------------------------------------------------------------------------
  // sidebar
  // ------------------------------------------------------------------------------------------
  function buildSidebar() {
    const sb = $('#sidebar');
    sb.textContent = '';
    const tabs = el('div', { class: 'side-tabs' });
    const body = el('div', { class: 'side-body' });
    const panes = { explorer: el('div', { class: 'pane', id: 'paneExplorer' }), libs: el('div', { class: 'pane', id: 'paneLibs' }), types: el('div', { class: 'pane', id: 'paneTypes' }), insights: el('div', { class: 'pane', id: 'paneInsights' }) };
    const names = { explorer: 'Explorer', libs: 'Libraries', types: 'Types', insights: 'Insights' };
    for (const k in panes) {
      tabs.appendChild(el('button', { class: 'stab', 'data-tab': k, onclick: () => ui.sideTab(k) }, names[k]));
      body.appendChild(panes[k]);
    }
    tabs.appendChild(el('button', { class: 'stab-x', title: 'Hide sidebar (H)', onclick: () => App.applySettings({ sidebar: false }) }, icon('x')));
    sb.append(tabs, body);
    sb.appendChild(el('div', { class: 'resizer', 'data-resize': 'sidebar' }));
    makeResizable(sb, 'sidebar', 'left');
    ui.sideTab(U.store.get('sideTab', 'explorer'));
    $('#sidebarOpen').addEventListener('click', () => App.applySettings({ sidebar: true }));
    $('#detailsOpen').addEventListener('click', () => App.applySettings({ details: true }));
  }
  ui.sideTab = function (k) {
    for (const b of document.querySelectorAll('.stab')) b.classList.toggle('active', b.dataset.tab === k);
    for (const p of document.querySelectorAll('.side-body .pane')) p.classList.toggle('active', p.id === 'pane' + k[0].toUpperCase() + k.slice(1));
    U.store.set('sideTab', k);
    if (!App.settings.sidebar) App.applySettings({ sidebar: true });
  };
  function makeResizable(panel, key, side) {
    const handle = panel.querySelector('.resizer');
    const saved = U.store.get('w:' + key, null);
    if (saved) panel.style.width = saved + 'px';
    handle.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      handle.setPointerCapture(ev.pointerId);
      const x0 = ev.clientX, w0 = panel.getBoundingClientRect().width;
      const move = (e) => { const w = U.clamp(side === 'left' ? w0 + e.clientX - x0 : w0 - (e.clientX - x0), 220, 720); panel.style.width = w + 'px'; };
      const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); U.store.set('w:' + key, Math.round(panel.getBoundingClientRect().width)); App.minimap.schedule(); };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
  }

  // ---- Explorer ----
  const explorerOpen = new Set(['']);
  let explorerFor = null; // the repo the tree was opened for (its top-level folders start open)
  let explorerFilter = '';
  function renderExplorer() {
    const pane = $('#paneExplorer');
    if (!pane) return;
    const keepScroll = pane.scrollTop;
    pane.textContent = '';
    const model = App.model;
    if (!model) { pane.appendChild(el('div', { class: 'empty-note' }, 'Load a repo to browse its files.')); return; }
    const hidden = new Set(App.filters.hidden);
    const head = el('div', { class: 'pane-head' },
      el('input', { class: 'pane-filter', type: 'search', placeholder: 'Filter files…', value: explorerFilter, oninput: U.debounce((ev) => { explorerFilter = ev.target.value; drawTree(); }, 120) }),
      el('div', { class: 'pane-tools' },
        el('button', { class: 'btn small', title: 'Collapse every folder, here and in the diagram', onclick: () => App.collapseAll(true) }, 'Collapse all'),
        el('button', { class: 'btn small', title: 'Expand every folder, here and in the diagram', onclick: () => App.collapseAll(false) }, 'Expand all'),
        hidden.size ? el('button', { class: 'btn small warn', title: 'Show everything you hid', onclick: () => App.unhideAll() }, 'Unhide ' + hidden.size) : null,
        App.filters.onlyDirs.length ? el('button', { class: 'btn small warn', onclick: () => App.setFilter({ onlyDirs: [] }, { fit: true }) }, 'Show all folders') : null,
        (App.filters.onlyTypes || []).length ? el('button', { class: 'btn small warn', title: 'The Types tab shows only some file types', onclick: () => App.setOnlyTypes([]) }, 'Show all types') : null));
    const tree = el('div', { class: 'tree' });
    pane.append(head, tree);
    const total = model.files.size;
    if (explorerFor !== model) {
      explorerFor = model;
      explorerOpen.clear();
      explorerOpen.add('');
      if (total < 400) for (const d of model.dirs.values()) if (d.depth === 1) explorerOpen.add(d.path);
    }
    const only = App.filters.onlyTypes || [];
    const typeOff = (f) => only.length > 0 && !only.includes(V.fileType(f));
    function drawTree() {
      tree.textContent = '';
      const q = explorerFilter.trim().toLowerCase();
      const matchFile = (f) => !q || f.path.toLowerCase().includes(q);
      const dirHas = new Map();
      if (q) for (const f of model.files.values()) if (matchFile(f)) for (let d = f.dir; ; d = U.dirname(d)) { dirHas.set(d, true); if (!d) break; }
      const walk = (dirPath, depth, offAbove) => { // offAbove: a folder above is hidden, and so is all of this
        const d = model.dirs.get(dirPath);
        if (!d) return;
        const subdirs = d.dirs.slice().sort();
        const files = d.files.map((p) => model.files.get(p)).filter(Boolean).sort((a, b) => (a.name < b.name ? -1 : 1));
        for (const sp of subdirs) {
          if (q && !dirHas.has(sp)) continue;
          const sd = model.dirs.get(sp);
          const open = q ? true : explorerOpen.has(sp);
          const color = App.colorOfDir(sp);
          const isHidden = offAbove || hidden.has(sd.id);
          // some of what is inside is hidden: half-ticked, and a click shows all of it
          const partial = !isHidden && [...hidden].some((id) => id.slice(2).startsWith(sp + '/'));
          const row = el('div', { class: 'trow dir' + (isHidden ? ' hidden' : ''), style: { paddingLeft: 6 + depth * 14 + 'px' }, 'data-id': sd.id },
            el('span', { class: 'twisty' + (open ? ' open' : ''), html: ICON.chev, title: open ? 'Close this folder, here and in the diagram' : 'Open this folder, here and in the diagram', onclick: () => { if (open) explorerOpen.delete(sp); else explorerOpen.add(sp); drawTree(); if (!q) App.setFolderOpen(sd.id, !open); } }),
            Object.assign(el('input', { type: 'checkbox', checked: !isHidden, title: partial ? 'Some of it is hidden: click to show all of it' : 'Show / hide this folder and everything in it', onchange: (ev) => toggleHidden(sd.id, partial ? false : !ev.target.checked) }), { indeterminate: partial }),
            el('span', { class: 'swatch', style: { background: color }, title: 'Change this folder\'s color', onclick: (ev) => { ev.stopPropagation(); pickFolderColor(sp, ev.currentTarget); } }),
            el('span', { class: 'tname', onclick: () => selectDir(sd), ondblclick: () => App.setFilter({ onlyDirs: [sp] }, { fit: true }) }, sd.name),
            el('span', { class: 'tmeta' }, U.fmt(sd.nFiles)));
          tree.appendChild(row);
          if (open) walk(sp, depth + 1, isHidden);
        }
        for (const f of files) {
          if (!matchFile(f)) continue;
          const isHidden = offAbove || hidden.has(f.id);
          const isCode = f.cat === 'code' || f.cat === 'header' || f.parsed;
          const lc = f.lang ? (GF.parse.byId(f.lang) || {}).color : null;
          const row = el('div', { class: 'trow file' + (isHidden ? ' hidden' : '') + (isCode ? '' : ' noncode') + (typeOff(f) ? ' typeoff' : '') + (App.primary === f.id ? ' sel' : ''), style: { paddingLeft: 20 + depth * 14 + 'px' }, 'data-id': f.id, title: f.path + (f.skipReason ? '\nNot parsed: ' + f.skipReason : '') },
            el('input', { type: 'checkbox', checked: !isHidden, onchange: (ev) => toggleHidden(f.id, !ev.target.checked) }),
            el('span', { class: 'ldot', style: { background: lc || 'transparent', borderColor: lc || 'var(--text-faint)' } }),
            el('span', { class: 'tname', onclick: () => { App.selectModel(f.id); if (isCompact()) App.applySettings({ sidebar: false }); } }, f.name),
            el('span', { class: 'tmeta' }, f.lines ? U.fmt(f.lines) : f.size ? U.bytes(f.size) : ''));
          tree.appendChild(row);
        }
      };
      walk('', 0, false);
      if (!tree.children.length) tree.appendChild(el('div', { class: 'empty-note' }, 'No files match.'));
    }
    drawTree();
    pane.scrollTop = keepScroll;
    ui._drawTree = drawTree;
  }
  function selectDir(d) {
    const id = App.vgIdFor(d.id);
    if (id) App.select(id, { zoom: true });
    else App.toast('That folder is not shown in this view. Try the Files view.', 'info');
  }
  function syncExplorerSelection() {
    for (const r of document.querySelectorAll('#paneExplorer .trow.sel')) r.classList.remove('sel');
    const n = App.primary && App.vg && App.vg.nodes.get(App.primary);
    if (!n) return;
    const mid = n.type === 'sym' ? 'f:' + n.ref.file : n.id;
    const row = document.querySelector('#paneExplorer .trow[data-id="' + CSS.escape(mid) + '"]');
    if (row) { row.classList.add('sel'); row.scrollIntoView({ block: 'nearest' }); }
  }
  /** Hide or show a file / folder from the Explorer. Showing a folder brings back everything in it; showing something
   *  inside a hidden folder opens that folder again but keeps the rest of it hidden. */
  function toggleHidden(mid, hide) {
    const model = App.model;
    const before = App.filters.hidden.slice();
    const set = new Set(before);
    if (hide) set.add(mid);
    else {
      set.delete(mid);
      const isDir = mid.startsWith('d:'), path = mid.slice(2);
      if (isDir) for (const id of before) { const p = id.slice(2); if (p.startsWith(path + '/')) set.delete(id); }
      const above = []; // the folders it is in, from the top down
      for (let d = U.dirname(path); d; d = U.dirname(d)) above.unshift(d);
      const top = above.findIndex((d) => set.has('d:' + d));
      if (top >= 0 && model) {
        for (let i = top; i < above.length; i++) {
          set.delete('d:' + above[i]);
          const keep = i + 1 < above.length ? above[i + 1] : path; // the way down to it stays, the rest goes
          const dir = model.dirs.get(above[i]);
          if (!dir) continue;
          for (const sd of dir.dirs) if (sd !== keep) set.add('d:' + sd);
          for (const fp of dir.files) if (fp !== keep) set.add('f:' + fp);
        }
      }
    }
    App.pushUndo({ kind: 'filters', before: { hidden: before }, after: { hidden: [...set] } });
    App.setFilter({ hidden: [...set] });
  }
  function pickFolderColor(dir, anchor) {
    ui.pickColor(App.colorOfDir(dir), (c) => {
      App.repoPrefs.folderColors[dir] = c;
      App.applySettings({}, 'restyle');
      renderExplorer();
    }, () => App.saveRepoPrefs(), anchor);
  }
  ui.pickFolderColor = pickFolderColor;

  // ---- Libraries ----
  const libOpen = new Set();
  function renderLibs() {
    const pane = $('#paneLibs');
    if (!pane) return;
    pane.textContent = '';
    const model = App.model;
    if (!model) { pane.appendChild(el('div', { class: 'empty-note' }, 'Load a repo to see the libraries it uses.')); return; }
    const sel = App.libSel;
    const cols = App.libColors();
    pane.appendChild(el('div', { class: 'pane-intro' }, 'Click a library to light up every file and function that depends on it. Click more than one to compare them, each gets its own color.'));
    const opts = el('div', { class: 'pane-opts' },
      checkbox('Also show indirect users', sel.transitive, (v) => { sel.transitive = v; App.updateHighlight(); }, 'Also light up code that calls code that uses the library'),
      checkbox('Dim everything else', sel.dim, (v) => { sel.dim = v; App.updateHighlight(); }),
      checkbox('Show libraries as boxes in the diagram', App.filters.showLibs, (v) => { App.filters.libNodes = sel.ids.length ? sel.ids : null; App.setFilter({ showLibs: v }); }));
    pane.appendChild(opts);
    if (sel.ids.length) {
      const bar = el('div', { class: 'lib-active' });
      sel.ids.forEach((id, i) => {
        const L = model.libs.get(id);
        if (!L) return;
        bar.appendChild(el('span', { class: 'chip', style: { borderColor: cols[i % cols.length] } }, el('span', { class: 'swatch', style: { background: cols[i % cols.length] }, onclick: (ev) => pickLibColor(i, ev.currentTarget) }), L.name, el('button', { class: 'chip-x', onclick: () => App.toggleLib(id) }, '×')));
      });
      bar.appendChild(el('button', { class: 'btn small', onclick: () => { sel.ids = []; App.updateHighlight(); renderLibs(); } }, 'Clear'));
      pane.appendChild(bar);
    }
    const libs = [...model.libs.values()].filter((l) => !l.parent);
    if (!libs.length) { pane.appendChild(el('div', { class: 'empty-note' }, 'No external libraries were found.')); return; }
    const ecoName = { cpp: 'C / C++', py: 'Python', js: 'JavaScript / TypeScript', javascript: 'JavaScript / TypeScript', go: 'Go', rust: 'Rust', java: 'Java / JVM', ruby: 'Ruby', php: 'PHP' };
    const byEco = U.groupBy(libs, (l) => l.eco);
    for (const [eco, list] of byEco) {
      const sec = el('div', { class: 'lib-sec' }, el('div', { class: 'lib-sec-title' }, ecoName[eco] || eco));
      list.sort((a, b) => (a.kind === 'stdlib') - (b.kind === 'stdlib') || b.files.size - a.files.size || (a.name < b.name ? -1 : 1));
      for (const L of list) sec.appendChild(libRow(L, 0));
      pane.appendChild(sec);
    }
    function libRow(L, depth) {
      const idx = sel.ids.indexOf(L.id);
      const on = idx >= 0;
      const kids = L.children.map((id) => model.libs.get(id)).filter(Boolean).sort((a, b) => b.files.size - a.files.size);
      const open = libOpen.has(L.id);
      const wrap = el('div', { class: 'lib-wrap' });
      const symCount = L.syms.size;
      const row = el('div', { class: 'lib-row' + (on ? ' on' : ''), style: { paddingLeft: 6 + depth * 16 + 'px', borderLeftColor: on ? cols[idx % cols.length] : 'transparent' }, title: topMembers(L) },
        kids.length ? el('span', { class: 'twisty' + (open ? ' open' : ''), html: ICON.chev, onclick: (ev) => { ev.stopPropagation(); if (open) libOpen.delete(L.id); else libOpen.add(L.id); renderLibs(); } }) : el('span', { class: 'twisty-pad' }),
        el('span', { class: 'swatch' + (on ? '' : ' off'), style: { background: on ? cols[idx % cols.length] : 'transparent' } }),
        el('span', { class: 'lib-name' }, L.name),
        el('span', { class: 'lib-kind k-' + L.kind }, L.kind === 'stdlib' ? 'std' : L.kind === 'unknown' ? 'ext' : '3rd'),
        el('span', { class: 'lib-count', title: L.files.size + ' files, ' + symCount + ' functions use it' }, L.files.size + ' · ' + symCount));
      row.addEventListener('click', (ev) => App.toggleLib(L.id, !(ev.ctrlKey || ev.metaKey || ev.shiftKey) && false));
      wrap.appendChild(row);
      if (open) for (const k of kids) wrap.appendChild(libRow(k, depth + 1));
      return wrap;
    }
  }
  function topMembers(L) {
    const m = [...L.members.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
    return L.name + (m.length ? '\nMost used: ' + m.map(([k, v]) => k + ' ×' + v).join(', ') : '');
  }
  function pickLibColor(i, anchor) {
    const cols = App.libColors();
    ui.pickColor(cols[i % cols.length], (c) => { App.colors.libs = Object.assign({}, App.colors.libs, { [i]: c }); App.updateHighlight(); }, () => { App.saveColors(); renderLibs(); }, anchor);
  }

  // ---- File types ----
  function renderTypes() {
    const pane = $('#paneTypes');
    if (!pane) return;
    const keepScroll = pane.scrollTop;
    pane.textContent = '';
    const model = App.model;
    if (!model) { pane.appendChild(el('div', { class: 'empty-note' }, 'Load a repo to see what kinds of files it has.')); return; }
    const sel = App.typeSel, only = App.filters.onlyTypes || [];
    const cols = App.libColors();
    const types = new Map(); // type -> tally
    for (const f of model.files.values()) {
      const k = V.fileType(f);
      let t = types.get(k);
      if (!t) types.set(k, (t = { k, n: 0, lines: 0, code: 0, lang: null, noExt: k === f.name }));
      t.n++;
      t.lines += f.lines || 0;
      if (f.cat === 'code' || f.cat === 'header' || f.parsed) t.code++;
      if (!t.lang && f.lang) t.lang = f.lang;
    }
    const label = (k) => { const t = types.get(k); return t && t.noExt ? k : '.' + k; };
    pane.appendChild(el('div', { class: 'pane-intro' }, 'Click a file type to light up every file of that type and the functions in it; click more than one to compare them. ', el('b', {}, 'Only'), ' shows just that type in the diagrams (Ctrl+click to add more types).'));
    pane.appendChild(el('div', { class: 'pane-opts' }, checkbox('Dim everything else', sel.dim, (v) => { sel.dim = v; App.updateHighlight(); })));
    if (only.length || sel.ids.length) {
      const bar = el('div', { class: 'lib-active' });
      if (only.length) bar.append(el('span', { class: 'type-only-note' }, 'Showing only ' + only.map(label).join(', ')), el('button', { class: 'btn small warn', onclick: () => App.setOnlyTypes([]) }, 'Show all types'));
      if (sel.ids.length) bar.append(el('button', { class: 'btn small', onclick: () => { sel.ids = []; App.updateHighlight(); renderTypes(); } }, 'Clear highlight'));
      pane.appendChild(bar);
    }
    const all = [...types.values()].sort((a, b) => b.n - a.n || (a.k < b.k ? -1 : 1));
    for (const [title, list] of [['Code', all.filter((t) => t.code)], ['Other files', all.filter((t) => !t.code)]]) {
      if (!list.length) continue;
      const sec = el('div', { class: 'lib-sec' }, el('div', { class: 'lib-sec-title' }, title));
      for (const t of list) sec.appendChild(typeRow(t));
      pane.appendChild(sec);
    }
    pane.scrollTop = keepScroll;
    function typeRow(t) {
      const idx = sel.ids.indexOf(t.k), on = idx >= 0, col = on ? cols[idx % cols.length] : null;
      const shown = only.includes(t.k);
      const lang = t.lang && GF.parse ? GF.parse.byId(t.lang) : null;
      const lc = lang && lang.color;
      return el('div', { class: 'lib-row type-row' + (on ? ' on' : '') + (only.length && !shown ? ' muted' : ''), style: { borderLeftColor: col || 'transparent' }, title: U.plural(t.n, label(t.k) + ' file') + (t.lines ? ', ' + U.fmt(t.lines) + ' lines' : ''), onclick: () => App.toggleType(t.k) },
        el('span', { class: 'swatch' + (on ? '' : ' off'), style: { background: col || 'transparent' } }),
        el('span', { class: 'ldot', style: { background: lc || 'transparent', borderColor: lc || 'var(--text-faint)' } }),
        el('span', { class: 'lib-name' }, label(t.k)),
        el('span', { class: 'lib-kind' }, lang ? lang.short || lang.name : t.code ? 'code' : 'file'),
        el('span', { class: 'lib-count', title: U.plural(t.n, 'file') }, U.fmt(t.n)),
        el('button', { class: 'btn small type-only' + (shown ? ' on' : ''), title: shown ? 'Shown. Click to show every type again' : 'Show only ' + label(t.k) + ' files (Ctrl+click: add them to the types shown)', onclick: (ev) => { ev.stopPropagation(); App.onlyType(t.k, ev.ctrlKey || ev.metaKey || ev.shiftKey); } }, shown ? 'Shown' : 'Only'));
    }
  }

  // ---- Insights ----
  function renderInsights() {
    const pane = $('#paneInsights');
    if (!pane) return;
    pane.textContent = '';
    const m = App.model;
    if (!m) { pane.appendChild(el('div', { class: 'empty-note' }, 'Load a repo to see insights.')); return; }
    const r = m.repo;
    const card = el('div', { class: 'repo-card' },
      el('div', { class: 'repo-title' }, r.source === 'github' ? el('a', { href: r.url, target: '_blank', rel: 'noopener' }, icon('github'), ' ', r.fullName) : r.name),
      r.description ? el('div', { class: 'repo-desc' }, r.description) : null,
      el('div', { class: 'repo-meta' }, [r.ref ? '⎇ ' + r.ref : null, r.stars ? '★ ' + U.fmt(r.stars) : null, r.license ? r.license : null, r.via === 'jsdelivr' ? 'loaded via jsDelivr' : null].filter(Boolean).join('  ·  ')));
    pane.appendChild(card);
    const st = m.stats;
    const grid = el('div', { class: 'stat-grid' });
    const stat = (n, label, title) => grid.appendChild(el('div', { class: 'stat', title: title || '' }, el('b', {}, U.fmt(n)), el('span', {}, label)));
    stat(st.files, 'files'); stat(st.lines, 'lines of code'); stat(st.functions, 'functions'); stat(st.types, 'classes / structs');
    stat(st.tests, 'tests'); stat(st.symEdges, 'function links'); stat(st.fileEdges, 'file links'); stat(st.libs, 'libraries');
    pane.appendChild(grid);
    // languages
    const langs = [...m.langs.values()].sort((a, b) => b.lines - a.lines);
    const totalL = langs.reduce((a, l) => a + l.lines, 0) || 1;
    const bar = el('div', { class: 'lang-bar' });
    const legend = el('div', { class: 'lang-legend' });
    for (const l of langs) {
      bar.appendChild(el('span', { style: { width: (100 * l.lines / totalL) + '%', background: l.color }, title: l.name + ' ' + Math.round(100 * l.lines / totalL) + '%' }));
      legend.appendChild(el('span', {}, el('i', { style: { background: l.color } }), l.name + ' ' + (100 * l.lines / totalL).toFixed(1) + '%'));
    }
    pane.append(bar, legend);
    const syms = [...m.symbols.values()];
    const fnish = syms.filter((s) => A.FUNCTIONISH.has(s.kind) && s.kind !== 'toplevel');
    section('Most used functions', 'Called from the most places', fnish.filter((s) => s.fanIn > 0).sort((a, b) => b.fanIn - a.fanIn).slice(0, 12), (s) => symItem(s, s.fanIn + ' callers'), true);
    section('Busiest functions', 'Call the most other code', fnish.filter((s) => s.fanOut > 0 && !s.isTest).sort((a, b) => b.fanOut - a.fanOut).slice(0, 10), (s) => symItem(s, s.fanOut + ' calls'));
    section('Longest functions', 'By number of lines', fnish.filter((s) => !s.isDecl).sort((a, b) => (b.endLine - b.line) - (a.endLine - a.line)).slice(0, 10), (s) => symItem(s, (s.endLine - s.line + 1) + ' lines'));
    const files = [...m.files.values()];
    section('Hub files', 'Files the most other files depend on', files.filter((f) => f.fanIn > 0).sort((a, b) => b.fanIn - a.fanIn).slice(0, 10), (f) => fileItem(f, f.fanIn + ' dependents'));
    if (m.nativeModules.length) section('Native modules (C++ → Python)', 'Built with pybind11 or similar', m.nativeModules, (nm) => el('div', { class: 'ins-item', onclick: () => nm.symId && App.selectModel(nm.symId) }, el('span', { class: 'ins-name' }, nm.name), el('span', { class: 'ins-meta' }, nm.bindings.length + ' bindings · ' + nm.file)), true);
    section('Dependency cycles', 'Files that depend on each other in a loop', m.cycles.files.slice(0, 10), (c) => el('div', { class: 'ins-item', onclick: () => highlightIds(c) }, el('span', { class: 'ins-name' }, c.map((id) => U.basename(id)).join(' → ') + ' → …'), el('span', { class: 'ins-meta' }, c.length + ' files')));
    section('Possibly unused', 'Functions nothing in the repo calls (may still be used from outside)', fnish.filter((s) => s.unused).slice(0, 40), (s) => symItem(s, s.file.split('/').pop()));
    section('Entry points', 'Scripts, tests and other code nothing else calls', syms.filter((s) => s.entry).slice(0, 40), (s) => symItem(s, s.kind === 'toplevel' ? 'script' : V.kindBadge(s)));
    const unres = syms.filter((s) => s.unresolved && s.unresolved.length);
    section('Calls GitFiler could not match', 'Names that are not defined in the repo and are not a known library', unres.slice(0, 30), (s) => el('div', { class: 'ins-item', onclick: () => App.selectModel(s.id) }, el('span', { class: 'ins-name' }, V.symLabel(s, 'functions')), el('span', { class: 'ins-meta mono' }, s.unresolved.slice(0, 6).join(', '))));
    if (m.skipped.length) section('Files not analyzed', 'Skipped for speed or because they are generated / vendored', m.skipped.slice(0, 60), (x) => el('div', { class: 'ins-item' }, el('span', { class: 'ins-name' }, x.path), el('span', { class: 'ins-meta' }, x.reason)));
    if (m.warnings.length) section('Warnings', '', m.warnings.slice(0, 30), (w) => el('div', { class: 'ins-item warn' }, w));
    pane.appendChild(el('div', { class: 'pane-foot' }, 'Analyzed in ' + (st.ms / 1000).toFixed(2) + 's · layout engine: ' + GF.layout.engineKind()));

    function section(title, sub, items, render, open) {
      if (!items.length) return;
      const body = el('div', { class: 'ins-body' });
      for (const it of items) body.appendChild(render(it));
      const det = el('details', { class: 'ins-sec', open: open !== false }, el('summary', {}, title, el('span', { class: 'ins-count' }, items.length)), sub ? el('div', { class: 'ins-sub' }, sub) : null, body);
      pane.appendChild(det);
    }
  }
  function symItem(s, meta) {
    const f = App.model.files.get(s.file);
    return el('div', { class: 'ins-item', onclick: () => App.selectModel(s.id), title: s.file + ':' + s.line },
      el('span', { class: 'kdot', style: { background: App.colorOfDir(f ? f.dir : '') } }),
      el('span', { class: 'ins-name' }, V.symLabel(s, 'functions')), el('span', { class: 'ins-meta' }, meta));
  }
  function fileItem(f, meta) {
    return el('div', { class: 'ins-item', onclick: () => App.selectModel(f.id), title: f.path },
      el('span', { class: 'kdot', style: { background: App.colorOfDir(f.dir) } }), el('span', { class: 'ins-name' }, f.name), el('span', { class: 'ins-meta' }, meta));
  }
  function highlightIds(ids) { App.setSearchHighlight(ids); const vgIds = ids.map((m) => App.vgIdFor(m)).filter(Boolean); if (vgIds.length) App.canvas.focusOn(vgIds, true); }

  // ------------------------------------------------------------------------------------------
  // stage chrome: layer bar, legend, notes, zoom, empty state
  // ------------------------------------------------------------------------------------------
  function buildStageChrome() {
    const z = $('#zoomCtl');
    const top = $('#zoomTop');
    if (top) { top.appendChild(z); z.classList.remove('floaty'); }
    z.append(
      el('button', { class: 'zbtn', title: 'Zoom out (-)', onclick: () => App.canvas.zoomAt(0.8, null, null, true) }, '−'),
      el('button', { class: 'zbtn zlabel', id: 'zoomLabel', title: 'Fit the whole diagram on the screen (F)', onclick: () => App.canvas.fit(true) }, '100%'),
      el('button', { class: 'zbtn', title: 'Zoom in (+)', onclick: () => App.canvas.zoomAt(1.25, null, null, true) }, '+'));
  }
  function updateZoomLabel() { const z = $('#zoomLabel'); if (z) z.textContent = Math.round(App.canvas.k * 100) + '%'; }
  function stageEmpty() {
    const box = $('#stageEmpty');
    box.textContent = '';
    const vg = App.vg;
    box.classList.toggle('on', !!(vg && (vg.empty || !vg.nodes.size)));
    if (!vg || !(vg.empty || !vg.nodes.size)) return;
    if (vg.kind === 'layers') {
      box.append(el('div', { class: 'se-ico', html: ICON.layers }), el('h3', {}, 'Pick a function to see everything it depends on, level by level'),
        el('p', {}, 'Search for it here, or double-click any function in another view (or select it and press ', el('kbd', {}, 'L'), ').'));
      const inp = el('input', { type: 'search', class: 'se-search', placeholder: 'Function or file name…' });
      const list = el('div', { class: 'se-list' });
      inp.addEventListener('input', U.debounce(() => {
        list.textContent = '';
        for (const it of App.search(inp.value, 40).filter((x) => x.kind !== 'lib' && (x.id.startsWith('f:') || App.layer.fnOnly === false || V.isFunctionLike(App.model.symbols.get(x.id), App.filters))).slice(0, 14)) list.appendChild(el('div', { class: 'sr-row', onclick: () => App.focusLayers(it.id) }, el('span', { class: 'sr-kind k-' + it.kind }, it.kind), el('span', { class: 'sr-label' }, it.label), el('span', { class: 'sr-sub' }, it.sub)));
      }, 80));
      // suggestions: most connected
      const sug = [...App.model.symbols.values()].filter((s) => V.isFunctionLike(s, App.filters)).sort((a, b) => (b.fanIn + b.fanOut) - (a.fanIn + a.fanOut)).slice(0, 10);
      for (const s of sug) list.appendChild(el('div', { class: 'sr-row', onclick: () => App.focusLayers(s.id) }, el('span', { class: 'sr-kind k-' + V.kindBadge(s) }, V.kindBadge(s)), el('span', { class: 'sr-label' }, V.symLabel(s, 'functions')), el('span', { class: 'sr-sub' }, s.file + ':' + s.line)));
      box.append(inp, list);
      setTimeout(() => inp.focus(), 50);
    } else if ((App.filters.onlyTypes || []).length) {
      const names = App.filters.onlyTypes.map((k) => ([...App.model.files.values()].some((f) => f.name === k) ? k : '.' + k)).join(', ');
      box.append(el('h3', {}, 'No ' + names + ' files in this view'),
        el('p', {}, App.view === 'files' ? 'The Types tab shows only these.' : 'They have no functions to show here; turn on Files to see them.'),
        el('div', { class: 'se-actions' }, el('button', { class: 'btn', onclick: () => App.setOnlyTypes([]) }, 'Show all types'), App.view !== 'files' ? el('button', { class: 'btn', onclick: () => App.setView('files') }, 'Show files') : null));
    } else {
      box.append(el('h3', {}, 'Nothing to show'), el('p', {}, 'Everything is filtered out. Check the Explorer (hidden items) or Settings → What to show.'));
    }
  }
  function renderNotes() {
    const box = $('#notes');
    box.textContent = '';
    const vg = App.vg;
    const notes = (vg && vg.notes) || [];
    if (App.model && App.model.repo.truncated) notes.push('GitHub only returned part of the file list (very large repo). Open a sub-folder (owner/repo/tree/branch/folder) for complete results.');
    for (const n of notes.slice(0, 3)) box.appendChild(el('div', { class: 'note' }, el('span', {}, n), el('button', { class: 'toast-x', onclick: (ev) => ev.target.closest('.note').remove() }, '×')));
  }

  // ---- view bar: how the boxes are grouped and ordered ----
  function renderViewBar() {
    const bar = $('#viewBar');
    if (!bar) return;
    bar.textContent = '';
    const vg = App.vg;
    bar.classList.remove('on');
    if (!App.model || !vg || vg.empty) { placeNotes(); return; }
    // file boxes that hold functions can be folded: all at once from here
    const boxes = [...vg.nodes.values()].filter((n) => n.fnBox);
    if (boxes.length > 1) {
      const open = boxes.some((n) => !n.folded);
      bar.classList.add('on');
      bar.append(el('button', { class: 'btn small vb-fold', title: open ? 'Fold every file box into one box: an overview of big codebases. Open one again with the arrow on it.' : 'Open every file box again', onclick: () => App.foldAll(open) }, open ? 'Fold files' : 'Open files'));
    }
    placeNotes();
  }
  /** Along the top of the diagram: the view bar on the left, the layer bar centred (in the room right of the
   *  view bar when it does not fit beside it centred, else under it), notices under both. */
  function placeNotes() {
    const stage = $('#stage'), vb = $('#viewBar'), bar = $('#layerBar'), box = $('#notes');
    if (!stage) return;
    const W = stage.clientWidth - (parseFloat(stage.style.getPropertyValue('--over-r')) || 0);
    const vbOn = !!vb && vb.classList.contains('on') && stage.contains(vb); // (it lives in the top bar now)
    const vbR = vbOn ? vb.offsetLeft + vb.offsetWidth : 0, vbB = vbOn ? vb.offsetTop + vb.offsetHeight : 0;
    let bottom = vbB;
    const lg = $('#legend');
    const lgOn = !!lg && lg.offsetParent !== null && lg.offsetWidth > 0 && lg.childElementCount > 0;
    const R = lgOn ? lg.offsetLeft - 12 : W - 12; // right edge of the room beside the legend
    const lgB = lgOn ? lg.offsetTop + lg.offsetHeight : 0;
    if (bar && bar.classList.contains('on')) {
      bar.style.maxWidth = Math.max(260, W - 24) + 'px';
      const bw = bar.offsetWidth;
      let left = (W - bw) / 2, top = 12;
      if (vbOn && left < vbR + 12) {
        const room = W - vbR - 24;
        if (bw <= room) left = vbR + 12 + (room - bw) / 2;
        else top = vbB + 8;
      }
      if (lgOn && top < lgB && left + bw > R) { // would run under the legend: slide left, else go below it
        if (bw <= R - 8) left = Math.min(left, R - bw);
        else { top = lgB + 8; left = (W - bw) / 2; }
      }
      bar.style.left = Math.max(8, Math.round(left)) + 'px';
      bar.style.top = top + 'px';
      bar.style.transform = 'none';
      bottom = Math.max(bottom, top + bar.offsetHeight);
    }
    if (box) {
      let top = bottom ? bottom + 8 : 12;
      const room = 2 * (R - W / 2) - 16; // centred notes that stay left of the legend
      box.style.maxWidth = '';
      if (lgOn && top < lgB) { if (room >= 320) box.style.maxWidth = Math.min(720, room) + 'px'; else top = lgB + 8; }
      box.style.top = top + 'px';
    }
  }
  ui.placeTopBars = placeNotes;
  // ---- layer bar ----
  function renderLayerBar() {
    const bar = $('#layerBar');
    bar.textContent = '';
    const info = App.layerInfo;
    const vg = App.vg;
    const inLayersView = vg && vg.kind === 'layers' && !vg.empty;
    const selNode = App.primary && vg && vg.nodes.get(App.primary);
    const canLayer = selNode && (selNode.type === 'sym' || selNode.type === 'file');
    if (!inLayersView && (!canLayer || (App._layerClosedFor && App._layerClosedFor === App.primary))) { bar.classList.remove('on'); return; } // (closed with its x)
    bar.classList.add('on');
    const st = App.style();
    const L = App.layer;
    const originId = info ? info.origin : (selNode && selNode.id);
    const nameOf = (id) => {
      if (!id || !App.model) return '';
      const s = App.model.symbols.get(id);
      if (s) return V.symLabel(s, 'functions');
      const f = App.model.files.get(id.replace(/^f:/, ''));
      return f ? f.name : id;
    };
    // Ctrl+click several: their layers together
    const origins = (info && info.origins) || [];
    const originName = nameOf(originId) + (origins.length > 1 ? ' + ' + (origins.length - 1) : '');
    if (!L.active && !inLayersView) {
      bar.append(el('button', { class: 'btn small primary', onclick: () => App.setLayer({ active: true }) }, 'Show layers for ' + originName));
      return;
    }
    bar.appendChild(el('button', { class: 'lb-origin', title: origins.length > 1 ? 'Layers of ' + origins.map(nameOf).join(', ') + '. Click to trace one function instead.' : 'Pick another function to trace', style: { borderColor: st.layerColors[0] }, onclick: (ev) => pickFunction(ev.currentTarget) },
      el('i', { style: { background: st.layerColors[0] } }), el('span', { class: 'lb-oname' }, originName), el('span', { class: 'lb-caret' }, '▾')));
    const seg = (items, cur, on) => {
      const s = el('div', { class: 'seg' });
      for (const [val, label, title] of items) s.appendChild(el('button', { class: val === cur ? 'on' : '', title: title || '', onclick: () => on(val) }, label));
      return s;
    };
    bar.appendChild(seg([['out', 'Depends on →', 'What it calls / imports, and what those call … (O)'], ['in', '← Used by', 'What calls / imports it, and so on (I)'], ['both', 'Both', 'Both directions (B)']], L.dir, (v) => App.setLayer({ dir: v })));
    const max = info ? Math.max(L.dir === 'in' ? info.maxIn : L.dir === 'out' ? info.maxOut : Math.max(info.maxIn, info.maxOut), 0) : 0;
    const spec = L.spec;
    bar.appendChild(seg([['range', 'Up to', 'Layer 1 through the layer you click'], ['only', 'Only', 'Just the layer you click']], spec.mode === 'only' ? 'only' : spec.mode === 'set' ? '' : 'range', (v) => {
      const cur = spec.mode === 'only' ? spec.n : spec.to || 1;
      App.setLayer({ spec: v === 'only' ? { mode: 'only', n: cur || 1 } : { mode: 'range', from: 1, to: cur || 1 } });
    }));
    const chips = el('div', { class: 'lb-chips' });
    if (!max) {
      chips.appendChild(el('span', { class: 'lb-none' }, L.dir === 'out' ? originName + ' does not call or import anything else in this repo. Try "← Used by".' : L.dir === 'in' ? 'Nothing in this repo uses ' + originName + '. Try "Depends on →".' : 'No connections in this repo.'));
    } else {
      const countAt = (d) => { if (!info) return 0; let n = 0; for (const c of info.counts) if ((L.dir === 'out' && c.depth === d) || (L.dir === 'in' && c.depth === -d) || (L.dir === 'both' && Math.abs(c.depth) === d)) n += c.n; return n; };
      for (let d = 1; d <= Math.min(max, 12); d++) {
        const on = V.layerSelected(spec, d);
        const col = L.dir === 'in' ? st.inLayerColors[Math.min(d, st.inLayerColors.length - 1)] : st.layerColors[Math.min(d, st.layerColors.length - 1)];
        chips.appendChild(el('button', {
          class: 'lchip' + (on ? ' on' : ''), style: on ? { background: col, borderColor: col, color: U.readableOn(col) } : { borderColor: col },
          title: 'Layer ' + d + ': ' + countAt(d) + ' items. Click: ' + (spec.mode === 'only' ? 'only this layer' : 'layers 1–' + d) + '. Ctrl+click: add/remove. Shift+click: range.',
          onclick: (ev) => chipClick(d, ev),
        }, el('b', {}, String(d)), el('span', {}, String(countAt(d)))));
      }
      if (max > 12) chips.appendChild(el('span', { class: 'lb-none' }, '+' + (max - 12) + ' deeper'));
      chips.appendChild(el('button', { class: 'lchip all' + (spec.mode === 'all' ? ' on' : ''), title: 'Every layer', onclick: () => App.setLayer({ spec: { mode: 'all' } }) }, 'All'));
    }
    bar.appendChild(chips);
    if (!String(originId || '').startsWith('f:')) bar.appendChild(toggleBtn('Functions only', L.fnOnly !== false, 'Only functions and methods: leave out classes, modules and top-level script code', (v) => App.setLayer({ fnOnly: v })));
    if (inLayersView) {
      bar.appendChild(toggleBtn('Paths', L.ghosts, 'Show the hidden layers as small dots so you can follow the path', (v) => App.setLayer({ ghosts: v })));
      bar.appendChild(toggleBtn('Cross links', L.cross, 'Also draw links that skip or go back a layer', (v) => App.setLayer({ cross: v })));
    } else {
      bar.appendChild(el('button', { class: 'btn small', title: 'Open the Layers view for ' + (origins.length > 1 ? 'all of them' : 'this') + ' (L)', onclick: () => App.focusSelection(originId) }, 'Open in Layers view'));
    }
    const backTo = App.lastView && App.lastView !== 'layers' ? App.lastView : 'files';
    bar.appendChild(el('button', { class: 'lb-x', title: inLayersView ? 'Back to the ' + (V.VIEWS.find((v) => v.id === backTo) || {}).label + ' view' : 'Stop showing layers', html: ICON.x, onclick: () => { if (inLayersView) App.leaveLayers(App.focus); else App.closeLayerBar(); } }));
  }
  /** Searchable function picker under the anchor; picking one opens it in the Layers view. */
  function pickFunction(anchor) {
    ui.closeMenus();
    if (!App.model) return;
    const r = anchor.getBoundingClientRect();
    const m = el('div', { class: 'menu fn-pick', style: { left: Math.round(r.left) + 'px', top: Math.round(r.bottom + 6) + 'px' } });
    const inp = el('input', { type: 'search', class: 'fp-input', placeholder: 'Type a function name…', spellcheck: 'false' });
    const list = el('div', { class: 'fp-list' });
    const fnOK = (id) => { const s = App.model.symbols.get(id); return App.layer.fnOnly === false ? !!s : V.isFunctionLike(s, App.filters); };
    let rows = [], act = 0;
    const go = (id) => { ui.closeMenus(); App.focusLayers(id); };
    const fill = () => {
      list.textContent = '';
      const q = inp.value.trim();
      const items = q
        ? App.search(q, 80).filter((x) => fnOK(x.id)).slice(0, 40)
        : [...App.model.symbols.values()].filter((s) => fnOK(s.id)).sort((a, b) => (b.fanIn + b.fanOut) - (a.fanIn + a.fanOut)).slice(0, 40)
          .map((s) => ({ id: s.id, label: V.symLabel(s, 'functions'), sub: s.file + ':' + s.line, kind: V.kindBadge(s) }));
      rows = items.map((it, i) => el('div', { class: 'sr-row' + (i === 0 ? ' active' : ''), onclick: () => go(it.id) },
        el('span', { class: 'sr-kind k-' + it.kind }, it.kind), el('span', { class: 'sr-label' }, it.label), el('span', { class: 'sr-sub' }, it.sub)));
      act = 0;
      if (rows.length) list.append(...rows); else list.appendChild(el('div', { class: 'empty-note small' }, 'No function matches "' + q + '".'));
    };
    inp.addEventListener('input', U.debounce(fill, 60));
    inp.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if ((ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && rows.length) {
        ev.preventDefault();
        rows[act].classList.remove('active');
        act = (act + (ev.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length;
        rows[act].classList.add('active');
        rows[act].scrollIntoView({ block: 'nearest' });
      } else if (ev.key === 'Enter') { ev.preventDefault(); if (rows[act]) rows[act].click(); } else if (ev.key === 'Escape') ui.closeMenus();
    });
    m.append(el('div', { class: 'menu-title' }, q0()), inp, list);
    function q0() { return inp.value ? 'Matches' : 'Pick a function to trace · most connected first'; }
    document.body.appendChild(m);
    fill();
    const mr = m.getBoundingClientRect();
    if (mr.right > window.innerWidth - 8) m.style.left = Math.max(8, window.innerWidth - 8 - mr.width) + 'px';
    setTimeout(() => inp.focus(), 20);
  }
  ui.pickFunction = pickFunction;
  function chipClick(d, ev) {
    const spec = App.layer.spec;
    if (ev.ctrlKey || ev.metaKey) {
      let set = spec.mode === 'set' ? spec.set.slice() : spec.mode === 'only' ? [spec.n] : spec.mode === 'all' ? [] : U.uniq(Array.from({ length: (spec.to || 1) - (spec.from || 1) + 1 }, (_, i) => (spec.from || 1) + i));
      if (set.includes(d)) set = set.filter((x) => x !== d); else set.push(d);
      if (!set.length) set = [d];
      return App.setLayer({ spec: { mode: 'set', set: set.sort((a, b) => a - b) } });
    }
    if (ev.shiftKey) {
      const a = spec.mode === 'only' ? spec.n : spec.mode === 'range' ? spec.from || 1 : 1;
      return App.setLayer({ spec: { mode: 'range', from: Math.min(a, d), to: Math.max(a, d) } });
    }
    if (spec.mode === 'only' || spec.mode === 'set') return App.setLayer({ spec: { mode: 'only', n: d } });
    return App.setLayer({ spec: { mode: 'range', from: 1, to: d } });
  }
  function toggleBtn(label, on, title, fn) {
    return el('button', { class: 'tbtn' + (on ? ' on' : ''), title, onclick: () => fn(!on) }, el('i'), label);
  }

  // ---- legend ----
  function renderLegend() {
    const box = $('#legend');
    if (!box) return;
    box.textContent = '';
    const vg = App.vg;
    if (!vg || !App.model) return;
    const st = App.style();
    const collapsed = U.store.get('legendCollapsed', window.matchMedia('(max-width: 640px)').matches); // phones: starts folded
    const head = el('div', { class: 'lg-head', onclick: () => { U.store.set('legendCollapsed', !collapsed); renderLegend(); } }, el('span', {}, 'Legend'), el('span', { class: 'lg-tog' }, collapsed ? '▸' : '▾'));
    box.appendChild(head);
    if (collapsed) return;
    // edge types present in this view (+ the hidden ones so they can be turned back on)
    const counts = new Map();
    for (const e of vg.edges) for (const t in e.types) counts.set(t, (counts.get(t) || 0) + 1);
    const types = A.EDGE_TYPES.filter((t) => counts.has(t.id) || App.filters.edgeTypes[t.id] === false);
    if (types.length) {
      const sec = el('div', { class: 'lg-sec' }, el('div', { class: 'lg-title' }, 'Lines', App.settings.edgeColorBy === 'type' ? null : el('span', { class: 'lg-hint' }, 'colored by ' + App.settings.edgeColorBy)));
      for (const t of types) {
        const on = App.filters.edgeTypes[t.id] !== false;
        const col = st.edgeColors[t.id];
        const dash = T.EDGE_DASH[t.id];
        const sample = U.svg('svg', { width: 28, height: 10, class: 'lg-line' });
        sample.appendChild(U.svg('path', { d: 'M1,5H22', stroke: col, 'stroke-width': 1.8, 'stroke-dasharray': dash || null, fill: 'none' }));
        sample.appendChild(U.svg('path', { d: 'M21,1.8L27,5L21,8.2Z', fill: col }));
        const row = el('div', { class: 'lg-row' + (on ? '' : ' off'), title: t.desc },
          el('span', { class: 'lg-sw', title: 'Change this color', onclick: (ev) => { ev.stopPropagation(); pickEdgeColor(t.id, ev.currentTarget); } }, sample),
          el('span', { class: 'lg-label', onclick: () => toggleEdgeType(t.id) }, t.label),
          el('span', { class: 'lg-n' }, counts.get(t.id) || 0),
          el('button', { class: 'lg-eye' + (on ? '' : ' off'), title: on ? 'Hide this kind of line' : 'Show this kind of line', html: ICON.eye, onclick: () => toggleEdgeType(t.id) }));
        sec.appendChild(row);
      }
      box.appendChild(sec);
    }
    // node colors
    const sec2 = el('div', { class: 'lg-sec' });
    const by = App.settings.nodeColorBy;
    if (by === 'folder') {
      sec2.appendChild(el('div', { class: 'lg-title' }, 'Folders'));
      const dirs = new Map();
      for (const n of vg.nodes.values()) {
        const key = n.colorKey;
        if (key == null || key === '#lib') continue;
        const top = key.split('/')[0];
        dirs.set(top, (dirs.get(top) || 0) + 1);
      }
      const list = [...dirs.keys()].sort();
      const wrap = el('div', { class: 'lg-chips' });
      for (const d of list.slice(0, 14)) {
        wrap.appendChild(el('span', { class: 'lg-chip' },
          el('span', { class: 'swatch', title: 'Change this color', style: { background: App.colorOfDir(d) }, onclick: (ev) => pickFolderColor(d, ev.currentTarget) }),
          el('span', { class: 'lg-label', title: 'Show ' + (d || 'the top level'), onclick: () => { const id = App.vgIdFor('d:' + d); if (id) App.select(id, { zoom: true }); } }, d || '(top level)')));
      }
      sec2.appendChild(wrap);
      if (list.length > 14) sec2.appendChild(el('div', { class: 'lg-more' }, '+' + (list.length - 14) + ' more in the Explorer'));
    } else if (by === 'language') {
      sec2.appendChild(el('div', { class: 'lg-title' }, 'Languages'));
      const langs = new Set();
      for (const n of vg.nodes.values()) if (n.lang) langs.add(n.lang);
      const wrap = el('div', { class: 'lg-chips' });
      for (const l of langs) { const L = GF.parse.byId(l); wrap.appendChild(el('span', { class: 'lg-chip' }, el('span', { class: 'swatch', style: { background: st.langColor(l) } }), el('span', { class: 'lg-label' }, L ? L.name : l))); }
      sec2.appendChild(wrap);
    } else if (by === 'kind') {
      sec2.appendChild(el('div', { class: 'lg-title' }, 'Kinds'));
      const kinds = new Set();
      for (const n of vg.nodes.values()) if (n.type === 'sym') kinds.add(n.ref && n.ref.isTest ? 'test' : n.kind);
      const wrap = el('div', { class: 'lg-chips' });
      sec2.appendChild(wrap);
      for (const k of kinds) wrap.appendChild(el('span', { class: 'lg-chip' }, el('span', { class: 'swatch', title: 'Change this color', style: { background: st.kindColor(k) }, onclick: (ev) => ui.pickColor(st.kindColor(k), (c) => { App.colors.kinds = Object.assign({}, App.colors.kinds, { [k]: c }); App.applySettings({}, 'restyle'); }, () => App.saveColors(), ev.currentTarget) }), el('span', { class: 'lg-label' }, (A.SYMBOL_KINDS[k] || { label: k }).label)));
    } else if (by === 'heat') {
      sec2.appendChild(el('div', { class: 'lg-title' }, 'How much it is used'));
      sec2.appendChild(el('div', { class: 'heat-bar', style: { background: 'linear-gradient(90deg,' + [0, 0.33, 0.66, 1].map((t) => T.heat(t, st.dark)).join(',') + ')' } }));
      sec2.appendChild(el('div', { class: 'heat-labels' }, el('span', {}, 'rarely'), el('span', {}, 'everywhere')));
    }
    if (sec2.children.length) box.appendChild(sec2);
    // layers
    const info = App.layerInfo;
    if (info) {
      const sec3 = el('div', { class: 'lg-sec' }, el('div', { class: 'lg-title' }, 'Layers'));
      const wrap = el('div', { class: 'lg-chips' });
      sec3.appendChild(wrap);
      const ds = info.counts.map((c) => c.depth).filter((d) => (App.layer.dir === 'out' ? d > 0 : App.layer.dir === 'in' ? d < 0 : true));
      const rows = [0].concat(ds.sort((a, b) => Math.abs(a) - Math.abs(b) || b - a)).slice(0, 10);
      for (const d of rows) {
        const col = d === 0 ? st.layerColors[0] : d > 0 ? st.layerColors[Math.min(d, st.layerColors.length - 1)] : st.inLayerColors[Math.min(-d, st.inLayerColors.length - 1)];
        wrap.appendChild(el('span', { class: 'lg-chip', title: d === 0 ? 'The function you picked' : d > 0 ? 'Layer ' + d + ': what it depends on, ' + d + ' step' + (d > 1 ? 's' : '') + ' away' : 'Used by, ' + -d + ' step' + (d < -1 ? 's' : '') + ' away' },
          el('span', { class: 'swatch', title: 'Change this color', style: { background: col }, onclick: (ev) => pickLayerColor(d, ev.currentTarget) }),
          el('span', { class: 'lg-label' }, d === 0 ? 'Selected' : d > 0 ? 'Layer ' + d : 'Used by ' + -d)));
      }
      box.appendChild(sec3);
    }
  }
  function toggleEdgeType(id) {
    const et = Object.assign({}, App.filters.edgeTypes);
    et[id] = et[id] === false;
    App.setFilter({ edgeTypes: et });
  }
  function pickEdgeColor(type, anchor) {
    const st = App.style();
    ui.pickColor(st.edgeColors[type], (c) => { App.colors.edge = Object.assign({}, App.colors.edge, { [type]: c }); App.applySettings({}, 'restyle'); }, () => { App.saveColors(); renderSettings(); }, anchor);
  }
  ui.pickEdgeColor = pickEdgeColor;
  function pickLayerColor(d, anchor) {
    const st = App.style();
    const incoming = d < 0;
    const idx = Math.abs(d);
    const cur = incoming ? st.inLayerColors[idx] : st.layerColors[idx];
    ui.pickColor(cur, (c) => {
      if (incoming) App.colors.inLayers = Object.assign({}, App.colors.inLayers, { [idx]: c });
      else App.colors.layers = Object.assign({}, App.colors.layers, { [idx]: c });
      App.applySettings({}, 'restyle');
    }, () => App.saveColors(), anchor);
  }
  ui.pickLayerColor = pickLayerColor;

  // ---- tooltips ----
  function edgeTipHtml(e) {
    const vg = App.vg, st = App.style();
    const a = vg.nodes.get(e.from), b = vg.nodes.get(e.to);
    const types = Object.keys(e.types).sort((x, y) => (A.EDGE_TYPE[y] || {}).prio - (A.EDGE_TYPE[x] || {}).prio);
    let h = '<div class="tt-title">' + U.esc(a ? a.label : e.from) + ' <span class="tt-arrow">→</span> ' + U.esc(b ? b.label : e.to) + '</div>';
    for (const t of types) h += '<div class="tt-row"><i style="background:' + st.edgeColors[t] + '"></i>' + U.esc((A.EDGE_TYPE[t] || { label: t }).label) + ' <b>×' + e.types[t] + '</b></div>';
    if (e.conf < 1) h += '<div class="tt-dim">Matched by name only (' + Math.round(e.conf * 100) + '% sure)</div>';
    // sample of underlying links
    const model = App.model;
    const samples = [];
    for (const mid of e.model || []) {
      const me = model.symEdges.find((x) => x.id === mid) || model.fileEdges.find((x) => x.id === mid);
      if (!me) continue;
      const fa = model.symbols.get(me.from), fb = model.symbols.get(me.to);
      if (fa && fb && (fa.id !== e.from || fb.id !== e.to)) samples.push(V.symLabel(fa, 'functions') + ' → ' + V.symLabel(fb, 'functions'));
      else if (me.lines && me.lines.length && !fa) samples.push('line ' + me.lines.slice(0, 4).join(', '));
      if (samples.length >= 6) break;
    }
    if (samples.length) h += '<div class="tt-list">' + samples.map((s) => '<div>' + U.esc(s) + '</div>').join('') + (e.model.length > samples.length ? '<div class="tt-dim">… ' + (e.model.length - samples.length) + ' more</div>' : '') + '</div>';
    return h;
  }
  function nodeTipHtml(n) {
    if (n.ghost) {
      return '<div class="tt-title">' + U.esc(n.label) + '</div><div class="tt-dim">On the path to the layers you picked (layer ' + Math.abs(n.layer) + ' is hidden)</div>';
    }
    const r = n.ref;
    let h = '<div class="tt-title">' + U.esc(n.label) + '</div>';
    if (n.type === 'sym' && r) {
      h += '<div class="tt-dim">' + U.esc((A.SYMBOL_KINDS[r.kind] || { label: r.kind }).label) + ' · ' + U.esc(r.file) + ':' + r.line + '</div>';
      if (r.signature) h += '<div class="tt-code">' + U.esc(U.truncate(r.signature, 160)) + '</div>';
      if (r.doc) h += '<div class="tt-doc">' + U.esc(U.truncate(r.doc.split('\n\n')[0], 220)) + '</div>';
      h += '<div class="tt-dim">' + r.fanIn + ' callers · ' + r.fanOut + ' calls</div>';
    } else if (n.type === 'file' && r) {
      h += '<div class="tt-dim">' + U.esc(r.path) + '</div><div class="tt-dim">' + U.esc(n.sub || '') + '</div><div class="tt-dim">' + r.fanIn + ' files depend on it · depends on ' + r.fanOut + '</div>';
    } else if (n.type === 'dir') {
      const open = n.isGroup && n.children && n.children.length;
      h += '<div class="tt-dim">' + U.esc(n.path || '(top level)') + (n.sub ? ' · ' + U.esc(n.sub) : '') + '</div><div class="tt-dim">' + (open ? 'Double-click to fold it into one box' : 'Double-click to open it') + '</div>';
    } else if (n.type === 'lib' && r) {
      h += '<div class="tt-dim">' + r.files.size + ' files · ' + r.syms.size + ' functions use it</div>';
    }
    return h;
  }

  // ------------------------------------------------------------------------------------------
  // details panel
  // ------------------------------------------------------------------------------------------
  function buildDetails() {
    const d = $('#details');
    d.textContent = '';
    d.appendChild(el('div', { class: 'resizer', 'data-resize': 'details' }));
    d.appendChild(el('div', { class: 'det-body', id: 'detBody' }));
    makeResizable(d, 'details', 'right');
  }
  /** Is something picked (the details panel only shows then)? */
  function hasSelection() {
    return !!App.model && (App.selection.length > 1 || !!(App.primary && App.vg && App.vg.nodes.has(App.primary)));
  }
  function renderDetails() {
    const body = $('#detBody');
    if (!body) return;
    body.textContent = '';
    // nothing picked: no panel (How to use, what it showed then, is behind the ? button in the top bar)
    const idle = !hasSelection();
    const wasIdle = document.body.classList.contains('det-idle');
    document.body.classList.toggle('det-idle', idle);
    if (idle) return;
    // the panel takes room from the diagram: keep what was picked in sight
    if (wasIdle && App.settings.details) requestAnimationFrame(() => { if (App.primary && App.vg && App.vg.nodes.has(App.primary)) App.canvas.reveal(App.primary); });
    const close = el('button', { class: 'det-close', title: 'Hide details (D)', html: ICON.x, onclick: () => App.applySettings({ details: false }) });
    body.appendChild(close);
    if (App.selection.length > 1) return renderMulti(body);
    const n = App.vg.nodes.get(App.primary);
    if (n.type === 'sym') return renderSym(body, n.ref);
    if (n.type === 'file') return renderFile(body, n.ref);
    if (n.type === 'dir') return renderDir(body, n.ref, n);
    if (n.type === 'lib') return renderLib(body, n.ref);
    header(body, n.type || 'Box', n.label || n.id, null, 'var(--text-faint)');
  }
  /** How to use GitFiler (the ? button) */
  function howToUse() {
    return el('ul', { class: 'help-list' },
      el('li', {}, el('b', {}, 'Click'), ' a box to see its details and light up its layers; ', el('b', {}, 'Ctrl+click'), ' more boxes to light up their layers together.'),
      el('li', {}, el('b', {}, 'Drag on empty space'), ' to select everything in an area. ', el('b', {}, 'Right-drag'), ' (or Space+drag) moves around.'),
      el('li', {}, el('b', {}, 'Folders'), ', ', el('b', {}, 'Files'), ' and ', el('b', {}, 'Functions'), ' (top bar) are on/off switches: turn on what you want boxes for. Folders alone shows folders inside folders, with the links between them.'),
      el('li', {}, el('b', {}, 'Double-click'), ' a function or file to jump between its Layers view and the normal view (in the Layers view, double-click empty space to go back); double-click a folder to fold it.'),
      el('li', {}, el('b', {}, 'Drag'), ' boxes to move them (lines re-route themselves); drag the corner of a selected box to resize it.'),
      el('li', {}, el('b', {}, 'Swap'), ' two boxes: drag one onto the other, or Ctrl+click both, right-click and pick ', el('b', {}, 'Swap places'), '.'),
      el('li', {}, el('b', {}, 'Right-click'), ' for more (hide, fold, recolor, open on GitHub …).'),
      el('li', {}, el('b', {}, 'Phone / tablet'), ': pinch to zoom, drag to move around, tap a box to select it, double-tap for its Layers view, hold a box to move it (or let go for its menu).'),
      el('li', {}, el('b', {}, 'Explorer'), ': untick a folder or file to hide it; open or close a folder with its arrow and it opens or closes in the diagram too; ', el('b', {}, 'Collapse all'), ' / ', el('b', {}, 'Expand all'), ' do it for every folder.'),
      el('li', {}, el('b', {}, 'Libraries'), ': click a library to light up everything that uses it. ', el('b', {}, 'Types'), ': click a file type (.cpp, .py, .csv …) to light up those files, or ', el('b', {}, 'Only'), ' to show just them.'),
      el('li', {}, el('kbd', {}, '1'), ' ', el('kbd', {}, '2'), ' ', el('kbd', {}, '3'), ' Folders / Files / Functions on or off · ', el('kbd', {}, '4'), ' Layers · ', el('kbd', {}, 'F'), ' fit to screen · ', el('kbd', {}, '/'), ' search · ', el('kbd', {}, '?'), ' this help'));
  }
  function header(body, kicker, title, sub, color) {
    body.appendChild(el('div', { class: 'det-kicker' }, el('span', { class: 'kdot', style: { background: color } }), kicker));
    body.appendChild(el('h2', { class: 'det-title', title }, title));
    if (sub) body.appendChild(sub);
  }
  function actions(body, list) {
    const row = el('div', { class: 'det-actions' });
    for (const a of list) if (a) row.appendChild(el(a.href ? 'a' : 'button', { class: 'btn small' + (a.primary ? ' primary' : ''), href: a.href, target: a.href ? '_blank' : null, rel: a.href ? 'noopener' : null, title: a.title || '', onclick: a.fn }, a.icon ? icon(a.icon) : null, a.label));
    body.appendChild(row);
  }
  function section(body, title, count, content, open) {
    const det = el('details', { class: 'det-sec', open: open !== false }, el('summary', {}, title, count != null ? el('span', { class: 'det-count' }, count) : null));
    det.appendChild(content);
    body.appendChild(det);
    return det;
  }
  function fileLink(path, line) {
    return el('a', { class: 'flink', href: '#', onclick: (ev) => { ev.preventDefault(); App.selectModel('f:' + path); } }, path + (line ? ':' + line : ''));
  }
  function ghLink(path, line) {
    const url = App.source && App.source.fileUrl && App.source.fileUrl(path, line);
    return url ? { label: 'GitHub', icon: 'github', href: url, title: 'Open on GitHub' } : null;
  }
  function layerSummary(body, mid) {
    const model = App.model;
    const out = V.layersFrom(model, mid, { dir: 'out', filters: App.filters, maxDepth: 30, fnOnly: App.layer.fnOnly });
    const inn = V.layersFrom(model, mid, { dir: 'in', filters: App.filters, maxDepth: 30, fnOnly: App.layer.fnOnly });
    const st = App.style();
    const wrap = el('div', { class: 'det-layers' });
    const row = (label, L, sign, dir) => {
      const r = el('div', { class: 'dl-row' }, el('span', { class: 'dl-label' }, label));
      const max = sign > 0 ? L.maxOut : L.maxIn;
      if (!max) r.appendChild(el('span', { class: 'dl-none' }, 'none'));
      let total = 0;
      for (let d = 1; d <= Math.min(max, 10); d++) {
        const n = (L.byLayer.get(sign * d) || []).length;
        total += n;
        const col = sign > 0 ? st.layerColors[Math.min(d, st.layerColors.length - 1)] : st.inLayerColors[Math.min(d, st.inLayerColors.length - 1)];
        r.appendChild(el('button', { class: 'dl-chip', style: { borderColor: col }, title: 'Show only layer ' + d, onclick: () => { App.setLayer({ dir, spec: { mode: 'only', n: d }, active: true }); } }, el('i', { style: { background: col } }), 'L' + d + ' ', el('b', {}, n)));
      }
      if (max > 10) r.appendChild(el('span', { class: 'dl-none' }, '…'));
      if (total) r.appendChild(el('span', { class: 'dl-total' }, total + ' total'));
      return r;
    };
    wrap.append(row('Depends on', out, 1, 'out'), row('Used by', inn, -1, 'in'));
    section(body, 'Layers', null, wrap);
  }
  /** Everything a function depends on (or, with "← Used by", everything that uses it): a tree to unfold, or a list per level. */
  function depTree(body, rootId) {
    const model = App.model, st = App.style();
    const dir = App.layer.dir === 'in' ? 'in' : 'out';
    const sign = dir === 'out' ? 1 : -1;
    const L = V.layersFrom(model, rootId, { dir, filters: App.filters, maxDepth: 30, fnOnly: App.layer.fnOnly });
    const total = L.layer.size - 1;
    const levels = dir === 'out' ? L.maxOut : L.maxIn;
    const name = (id) => { const s = model.symbols.get(id); return s ? V.symLabel(s, 'functions') : id; };
    const lvOf = (id) => Math.abs(L.layer.get(id));
    const colOf = (d) => (sign > 0 ? st.layerColors : st.inLayerColors)[Math.min(d, (sign > 0 ? st.layerColors : st.inLayerColors).length - 1)];
    const kidsOf = (id) => {
      const es = (dir === 'out' ? L.adj.out.get(id) : L.adj.in.get(id)) || [];
      const seen = new Set(), out = [];
      for (const e of es) {
        const k = dir === 'out' ? e.to : e.from;
        if (k === id || k === rootId || seen.has(k) || !L.layer.has(k) || Math.sign(L.layer.get(k)) !== sign) continue;
        seen.add(k);
        out.push(k);
      }
      return out.sort((a, b) => lvOf(a) - lvOf(b) || name(a).localeCompare(name(b)));
    };
    const locate = (id) => {
      const vid = App.vgIdFor(id);
      const n = vid && App.vg && App.vg.nodes.get(vid);
      if (!n || n.ghost) { App.toast('Not in the diagram right now. Click "All" in the layer bar (or loosen the filters) to see it.', 'warn'); return; }
      App.canvas.focusOn([vid], true);
      const g = App.canvas.els.get(vid);
      if (g) { g.classList.remove('flash'); void g.getBoundingClientRect(); g.classList.add('flash'); setTimeout(() => g.classList.remove('flash'), 1500); }
    };
    const lvChip = (d) => el('span', { class: 'dt-lv', style: { background: colOf(d), color: U.readableOn(colOf(d)) }, title: 'Level ' + d + ': ' + d + (d === 1 ? ' step' : ' steps') + ' away' }, 'L' + d);
    const meta = (id) => { const s = model.symbols.get(id); return s ? s.file.split('/').pop() + ':' + s.line : ''; };
    const goBtn = (id) => el('button', { class: 'dt-go', title: 'Trace from this function instead', html: ICON.layers, onclick: (ev) => { ev.stopPropagation(); App.focusLayers(id); } });
    const word = dir === 'out' ? 'depends on' : 'is used by';
    const wrap = el('div', { class: 'dtree' });
    if (!total) {
      wrap.appendChild(el('div', { class: 'empty-note small' }, dir === 'out' ? 'Does not call any other function in this repo.' : 'No function in this repo uses it.'));
      section(body, dir === 'out' ? 'All dependencies' : 'All users', 0, wrap);
      return;
    }
    const mode = U.store.get('depTreeMode', 'tree');
    const head = el('div', { class: 'dt-head' }, el('span', { class: 'dt-sum' }, total + (total === 1 ? ' function' : ' functions') + ' over ' + levels + (levels === 1 ? ' level' : ' levels')));
    const segBox = el('div', { class: 'seg small' });
    for (const [k, label] of [['tree', 'Tree'], ['levels', 'By level']]) segBox.appendChild(el('button', { class: k === mode ? 'on' : '', onclick: () => { U.store.set('depTreeMode', k); renderDetails(); } }, label));
    head.appendChild(segBox);
    wrap.appendChild(head);
    if (mode === 'levels') {
      for (let d = 1; d <= levels; d++) {
        const ids = (L.byLayer.get(sign * d) || []).slice().sort((a, b) => name(a).localeCompare(name(b)));
        if (!ids.length) continue;
        const grp = el('details', { class: 'dt-level', open: d <= 2 }, el('summary', {}, lvChip(d), el('span', { class: 'dt-lvname' }, 'Level ' + d), el('span', { class: 'dt-n' }, ids.length)));
        for (const id of ids.slice(0, 300)) grp.appendChild(el('div', { class: 'dt-row', onclick: () => locate(id) }, el('span', { class: 'dt-name', title: (model.symbols.get(id) || {}).qname || id }, name(id)), el('span', { class: 'dt-meta' }, meta(id)), goBtn(id)));
        if (ids.length > 300) grp.appendChild(el('div', { class: 'empty-note small' }, '… ' + (ids.length - 300) + ' more'));
        wrap.appendChild(grp);
      }
      section(body, dir === 'out' ? 'All dependencies' : 'All users', total, wrap);
      return;
    }
    const tools = el('div', { class: 'dt-tools' });
    const rootList = el('div', { class: 'dt-kids root' });
    function node(id, depth, path) {
      const loop = path.has(id);
      const kids = loop ? [] : kidsOf(id);
      const d = lvOf(id);
      const tog = el('button', { class: 'dt-tog' + (kids.length ? '' : ' leaf'), title: kids.length ? 'Show what it ' + word : 'Nothing further' }, kids.length ? '▸' : '•');
      const row = el('div', { class: 'dt-row', style: { paddingLeft: (depth * 14 + 2) + 'px' }, onclick: () => locate(id) },
        tog, lvChip(d), el('span', { class: 'dt-name', title: ((model.symbols.get(id) || {}).qname || id) + ' · click to find it in the diagram' }, name(id)),
        loop ? el('span', { class: 'dt-note', title: 'It leads back to a function above it (a loop)' }, '↻ loop') : null,
        kids.length ? el('span', { class: 'dt-n', title: kids.length + ' direct' }, kids.length) : null,
        el('span', { class: 'dt-meta' }, meta(id)), goBtn(id));
      const sub = el('div', { class: 'dt-kids' });
      const w = el('div', { class: 'dt-node' }, row, sub);
      let open = false;
      w._id = id; w._kids = kids; w._sub = sub;
      w._open = (v) => {
        if (!kids.length || v === open) return;
        open = v;
        tog.textContent = open ? '▾' : '▸';
        sub.textContent = '';
        if (open) { const p = new Set(path); p.add(id); for (const k of kids) sub.appendChild(node(k, depth + 1, p)); }
      };
      tog.onclick = (ev) => { ev.stopPropagation(); w._open(!open); };
      return w;
    }
    for (const k of kidsOf(rootId)) rootList.appendChild(node(k, 0, new Set([rootId])));
    const expandAll = () => {
      let budget = 600;
      const done = new Set();
      const q = [...rootList.children];
      while (q.length && budget > 0) {
        const w = q.shift();
        if (!w._kids || !w._kids.length || done.has(w._id)) continue;
        done.add(w._id); // a function seen twice unfolds once (the closest place); the others stay folded
        w._open(true);
        budget -= w._kids.length;
        q.push(...w._sub.children);
      }
    };
    tools.append(
      el('button', { class: 'btn small', title: 'Unfold every level (each function once)', onclick: expandAll }, 'Expand all'),
      el('button', { class: 'btn small', onclick: () => { for (const w of rootList.children) w._open(false); } }, 'Collapse'));
    wrap.append(tools, rootList);
    section(body, dir === 'out' ? 'All dependencies' : 'All users', total, wrap);
  }
  function edgeList(items, st, emptyText) {
    const box = el('div', { class: 'elist' });
    if (!items.length) { box.appendChild(el('div', { class: 'empty-note small' }, emptyText)); return box; }
    for (const it of items.slice(0, 200)) {
      const col = st.edgeColors[it.type] || st.theme.edge;
      box.appendChild(el('div', { class: 'erow', title: it.title || '', onclick: () => App.selectModel(it.id) },
        el('span', { class: 'etype', style: { background: col }, title: (A.EDGE_TYPE[it.type] || { label: it.type }).label }),
        el('span', { class: 'ename' }, it.label),
        el('span', { class: 'emeta' }, it.meta || ''),
        it.n > 1 ? el('span', { class: 'ecount' }, '×' + it.n) : null));
    }
    if (items.length > 200) box.appendChild(el('div', { class: 'empty-note small' }, '… ' + (items.length - 200) + ' more'));
    return box;
  }
  function symEdgesOf(id, dirOut) {
    const model = App.model;
    const out = [];
    for (const e of model.symEdges) {
      if (dirOut ? e.from !== id : e.to !== id) continue;
      if (e.from === e.to) continue;
      const other = model.symbols.get(dirOut ? e.to : e.from);
      if (!other) continue;
      out.push({ id: other.id, type: e.type, n: e.n, label: V.symLabel(other, 'functions'), meta: other.file.split('/').pop() + ':' + other.line, title: Object.keys(e.types).map((t) => (A.EDGE_TYPE[t] || { label: t }).label + ' ×' + e.types[t]).join(', ') + (e.lines.length ? ' · line ' + e.lines.slice(0, 6).join(', ') : '') });
    }
    return out.sort((a, b) => (A.EDGE_TYPE[b.type] || {}).prio - (A.EDGE_TYPE[a.type] || {}).prio || (a.label < b.label ? -1 : 1));
  }
  function libChips(map) {
    const model = App.model;
    const box = el('div', { class: 'chips' });
    const entries = [...(map || new Map()).entries()].map(([id, n]) => ({ L: model.libs.get(id), n })).filter((x) => x.L);
    // show leaf-most entries first (e.g. <cmath>, numpy) and skip parents that only repeat a child
    entries.sort((a, b) => (b.L.depth - a.L.depth) || b.n - a.n);
    const shown = new Set();
    for (const { L, n } of entries) {
      if (L.children.some((c) => shown.has(c))) continue;
      shown.add(L.id);
      const on = App.libSel.ids.includes(L.id);
      box.appendChild(el('button', { class: 'chip lib' + (on ? ' on' : ''), title: 'Highlight everything that uses ' + L.name, onclick: () => { App.toggleLib(L.id); renderDetails(); } }, L.name, el('span', { class: 'chip-n' }, '×' + n)));
    }
    if (!box.children.length) box.appendChild(el('div', { class: 'empty-note small' }, 'No external libraries.'));
    return box;
  }
  function renderSym(body, s) {
    const model = App.model, st = App.style();
    const f = model.files.get(s.file);
    const color = App.colorOfDir(f.dir);
    const kindLabel = (A.SYMBOL_KINDS[s.kind] || { label: s.kind }).label + (s.isTest && s.kind !== 'test' ? ' (test)' : '') + (s.isDecl ? ' · declaration only' : '') + (s.isStatic ? ' · static' : '') + (s.isAsync ? ' · async' : '');
    header(body, kindLabel, V.symLabel(s, 'functions'), el('div', { class: 'det-sub' }, fileLink(s.file, s.line), s.qname && s.qname !== s.name && s.kind !== 'test' ? el('span', { class: 'mono dim' }, ' · ' + s.qname) : null), color);
    actions(body, [
      { label: 'Layers', primary: true, title: 'Open the Layers view for this (L)', fn: () => App.focusLayers(s.id) },
      { label: 'Zoom to', fn: () => { const id = App.vgIdFor(s.id); if (id) App.canvas.focusOn([id], true); } },
      { label: 'Hide', fn: () => { const id = App.vgIdFor(s.id); if (id) App.hide([id]); } },
      { label: 'Copy name', fn: () => U.copyText(s.qname).then(() => App.toast('Copied ' + s.qname)) },
      ghLink(s.file, s.line),
    ]);
    if (s.signature) body.appendChild(el('pre', { class: 'det-sig' }, s.signature));
    if (s.doc) body.appendChild(el('div', { class: 'det-doc' }, s.doc));
    const flags = [];
    if (s.bound) flags.push(['Callable from Python', 'This C++ code is exposed to Python through a binding']);
    if (s.libDispatch) flags.push(['Called by ' + s.libDispatch, 'It implements ' + s.libDispatch + ', so a library or the language runtime calls it (formatting, dropping, comparing, lifecycle callbacks …)']);
    if (s.recursive) flags.push(['Recursive', 'Calls itself']);
    if (s.inCycle) flags.push(['In a cycle', 'Part of a loop of calls']);
    if (s.unused) flags.push(['Possibly unused', 'Nothing in this repo calls it']);
    if (s.entry) flags.push(['Entry point', 'Nothing calls it: it starts things (script, test, main …)']);
    if (s.decorators) flags.push(['@' + s.decorators.join(' @'), 'Decorators']);
    if (flags.length) body.appendChild(el('div', { class: 'chips' }, flags.map(([t, title]) => el('span', { class: 'chip flag', title }, t))));
    layerSummary(body, s.id);
    depTree(body, s.id);
    const outs = symEdgesOf(s.id, true), ins = symEdgesOf(s.id, false);
    section(body, 'Depends on', outs.length, edgeList(outs, st, 'Does not call anything else in this repo.'));
    section(body, 'Used by', ins.length, edgeList(ins, st, 'Nothing in this repo calls it.'));
    section(body, 'Libraries it uses', null, libChips(model.symLib.get(s.id)));
    if (s.decls && s.decls.length) section(body, 'Declared in', s.decls.length, el('div', { class: 'elist' }, s.decls.map((d) => el('div', { class: 'erow', onclick: () => App.selectModel('f:' + d.file) }, el('span', { class: 'ename' }, d.file + ':' + d.line), el('span', { class: 'emeta mono' }, U.truncate(d.signature || '', 60))))), false);
    const bindings = [];
    for (const nm of model.nativeModules) for (const b of nm.bindings) if (b.targets.includes(s.id)) bindings.push(nm.name + '.' + b.pyName);
    if (bindings.length) section(body, 'Python name', bindings.length, el('div', { class: 'chips' }, bindings.map((b) => el('span', { class: 'chip mono' }, b))));
    if (s.fileRefs && s.fileRefs.length) section(body, 'Data files it reads / mentions', s.fileRefs.length, el('div', { class: 'elist' }, s.fileRefs.map((p) => el('div', { class: 'erow', onclick: () => App.selectModel('f:' + p) }, el('span', { class: 'etype', style: { background: st.edgeColors.reference } }), el('span', { class: 'ename' }, p)))));
    if (s.fields) section(body, 'Fields', s.fields.length, el('div', { class: 'elist' }, s.fields.map((x) => el('div', { class: 'erow' }, el('span', { class: 'ename mono' }, x.name), el('span', { class: 'emeta mono' }, x.type || '')))), false);
    if (s.unresolved && s.unresolved.length) section(body, 'Calls not matched', s.unresolved.length, el('div', { class: 'chips' }, s.unresolved.map((u) => el('span', { class: 'chip mono dim' }, u))), false);
    sourceSection(body, s.file, s.line, s.endLine);
  }
  function sourceSection(body, path, from, to) {
    const text = App.model.contents && App.model.contents.get(path);
    const host = el('div', { class: 'src-host' });
    const det = section(body, 'Source', null, host);
    if (text == null) { host.appendChild(el('div', { class: 'empty-note small' }, App.model.files.get(path) && App.model.files.get(path).skipReason ? 'Not downloaded (' + App.model.files.get(path).skipReason + ').' : 'Not downloaded (not a source file GitFiler reads).')); return; }
    const F = App.model.files.get(path);
    const draw = () => GF.renderSource(host, F && F.derivedSource ? text : text, { lang: F ? F.lang : null, path: F ? F.path : null, from, to, around: Math.max(60, (to || from) - from + 40) });
    if (det.open) draw(); else det.addEventListener('toggle', function once() { if (det.open) { draw(); det.removeEventListener('toggle', once); } });
  }
  function renderFile(body, f) {
    const model = App.model, st = App.style();
    const color = App.colorOfDir(f.dir);
    header(body, (f.langName || f.cat) + (f.isTest ? ' · test' : '') + (f.isHeader ? ' · header' : ''), f.name, el('div', { class: 'det-sub' }, el('span', { class: 'mono dim' }, f.path)), color);
    actions(body, [
      { label: 'Layers', primary: true, title: 'Open the Layers view for this file (L)', fn: () => App.focusLayers(f.id) },
      { label: 'Zoom to', fn: () => { const id = App.vgIdFor(f.id); if (id) App.canvas.focusOn([id], true); } },
      { label: 'Hide', fn: () => { const id = App.vgIdFor(f.id); if (id) App.hide([id]); } },
      { label: 'Copy path', fn: () => U.copyText(f.path).then(() => App.toast('Copied ' + f.path)) },
      ghLink(f.path),
    ]);
    const meta = [];
    if (f.lines) meta.push(U.fmt(f.lines) + ' lines');
    if (f.size) meta.push(U.bytes(f.size));
    meta.push(f.symbols.length + ' symbols');
    if (f.skipReason) meta.push('not analyzed: ' + f.skipReason);
    if (f.parseError) meta.push('parse error: ' + f.parseError);
    body.appendChild(el('div', { class: 'det-meta' }, meta.join(' · ')));
    layerSummary(body, f.id);
    const outs = [], ins = [];
    for (const e of model.fileEdges) {
      if (e.from === f.id) { const o = model.files.get(e.to.slice(2)); if (o) outs.push({ id: o.id, type: e.type, n: e.n, label: o.name, meta: U.dirname(o.path), title: Object.keys(e.types).map((t) => (A.EDGE_TYPE[t] || { label: t }).label + ' ×' + e.types[t]).join(', ') }); }
      if (e.to === f.id) { const o = model.files.get(e.from.slice(2)); if (o) ins.push({ id: o.id, type: e.type, n: e.n, label: o.name, meta: U.dirname(o.path), title: Object.keys(e.types).map((t) => (A.EDGE_TYPE[t] || { label: t }).label + ' ×' + e.types[t]).join(', ') }); }
    }
    section(body, 'Depends on', outs.length, edgeList(outs, st, 'Does not depend on other files in this repo.'));
    section(body, 'Used by', ins.length, edgeList(ins, st, 'No other file depends on it.'));
    section(body, 'Libraries it uses', null, libChips(model.fileLib.get(f.path)));
    if (f.imports.length) {
      section(body, 'Imports / includes', f.imports.length, el('div', { class: 'elist' }, f.imports.map((im) => {
        const L = im.lib && model.libs.get(im.lib);
        return el('div', { class: 'erow', onclick: () => { if (im.path) App.selectModel('f:' + im.path); else if (L) App.toggleLib(L.id); } },
          el('span', { class: 'etype', style: { background: im.path ? st.edgeColors.import : st.edgeColors.library } }),
          el('span', { class: 'ename mono' }, im.spec), el('span', { class: 'emeta' }, im.path ? (im.native ? 'native module · ' : '') + im.path : L ? L.name : ''));
      })), false);
    }
    const syms = f.symbols.map((id) => model.symbols.get(id)).filter(Boolean).sort((a, b) => a.line - b.line);
    if (syms.length) section(body, 'Inside this file', syms.length, el('div', { class: 'elist' }, syms.map((s) => el('div', { class: 'erow', onclick: () => App.selectModel(s.id) },
      el('span', { class: 'kbadge' }, V.kindBadge(s)), el('span', { class: 'ename' }, V.symLabel(s, 'nested')), el('span', { class: 'emeta' }, 'L' + s.line + (s.fanIn ? ' · ' + s.fanIn + ' callers' : ''))))));
    sourceSection(body, f.path, 1, 1);
  }
  function renderDir(body, d, n) {
    const model = App.model;
    header(body, 'Folder', d.path || '(top level)', el('div', { class: 'det-sub' }, U.fmt(d.nFiles) + ' files · ' + U.fmt(d.lines) + ' lines'), App.colorOfDir(d.path));
    actions(body, [
      { label: n.collapsed ? 'Expand' : 'Collapse', primary: true, fn: () => App.toggleCollapse(d.id) },
      { label: 'Only this folder', fn: () => App.setFilter({ onlyDirs: [d.path] }, { fit: true }) },
      { label: 'Color…', fn: (ev) => pickFolderColor(d.path, ev.currentTarget) },
      { label: 'Hide', fn: () => App.hide([n.id]) },
    ]);
    const files = [...model.files.values()].filter((f) => f.path.startsWith(d.path ? d.path + '/' : '')).sort((a, b) => b.lines - a.lines);
    section(body, 'Biggest files', files.length, el('div', { class: 'elist' }, files.slice(0, 60).map((f) => el('div', { class: 'erow', onclick: () => App.selectModel(f.id) }, el('span', { class: 'ename' }, f.path.slice(d.path ? d.path.length + 1 : 0)), el('span', { class: 'emeta' }, f.lines ? U.fmt(f.lines) + ' lines' : U.bytes(f.size))))));
    const libs = new Map();
    for (const f of files) for (const [id, c] of model.fileLib.get(f.path) || []) libs.set(id, (libs.get(id) || 0) + c);
    section(body, 'Libraries used here', null, libChips(libs));
  }
  function renderLib(body, L) {
    const model = App.model;
    header(body, 'Library · ' + (L.kind === 'stdlib' ? 'standard' : L.kind === 'unknown' ? 'external' : 'third-party'), L.name, null, App.style().edgeColors.library);
    actions(body, [{ label: App.libSel.ids.includes(L.id) ? 'Stop highlighting' : 'Highlight users', primary: true, fn: () => { App.toggleLib(L.id); renderDetails(); } }]);
    const mem = [...L.members.entries()].sort((a, b) => b[1] - a[1]);
    if (mem.length) section(body, 'Most used parts', mem.length, el('div', { class: 'chips' }, mem.slice(0, 60).map(([k, v]) => el('span', { class: 'chip mono' }, k, el('span', { class: 'chip-n' }, '×' + v)))));
    section(body, 'Files', L.files.size, el('div', { class: 'elist' }, [...L.files].slice(0, 200).map((p) => el('div', { class: 'erow', onclick: () => App.selectModel('f:' + p) }, el('span', { class: 'ename' }, p)))));
    section(body, 'Functions', L.syms.size, el('div', { class: 'elist' }, [...L.syms].slice(0, 200).map((id) => { const s = model.symbols.get(id); return s ? el('div', { class: 'erow', onclick: () => App.selectModel(id) }, el('span', { class: 'ename' }, V.symLabel(s, 'functions')), el('span', { class: 'emeta' }, s.file.split('/').pop())) : null; })), false);
  }
  function renderMulti(body) {
    const vg = App.vg;
    const nodes = App.selection.map((id) => vg.nodes.get(id)).filter(Boolean);
    const origins = App.layerOrigins();
    const fnCount = nodes.filter((n) => n.type === 'sym').length, fileCount = nodes.filter((n) => n.type === 'file').length;
    const what = fnCount && !fileCount ? U.plural(fnCount, 'function') : fileCount && !fnCount ? U.plural(fileCount, 'file') : U.plural(nodes.length, 'item');
    header(body, 'Selection', what, null, App.style().theme.select);
    actions(body, [
      origins.length > 1 ? { label: 'Layers of all', primary: true, fn: () => App.focusSelection() } : null,
      { label: 'Zoom to', primary: origins.length < 2, fn: () => App.canvas.focusOn(App.selection, true) },
      { label: 'Hide all', fn: () => App.hide(App.selection.slice()) },
      { label: 'Clear', fn: () => App.select(null) },
    ].filter(Boolean));
    // what they reach together (the layers lit up in the diagram)
    const info = App.layerInfo;
    if (info && info.inPlace && origins.length > 1) {
      const dirOut = App.layer.dir !== 'in';
      const reach = info.counts.filter((c) => (dirOut ? c.depth > 0 : c.depth < 0)).reduce((t, c) => t + c.n, 0);
      const levels = dirOut ? info.maxOut : info.maxIn;
      body.appendChild(el('p', { class: 'det-doc' }, 'Together they ' + (dirOut ? 'depend on ' : 'are used by ') + U.plural(reach, fileCount && !fnCount ? 'file' : 'function') + (levels ? ' over ' + U.plural(levels, 'level') : '') + ' (lit up in the diagram).'));
    }
    body.appendChild(el('div', { class: 'elist' }, nodes.map((n) => el('div', { class: 'erow', title: 'Click: select only this one', onclick: () => App.select(n.id) },
      el('span', { class: 'kbadge' }, n.badge || n.type), el('span', { class: 'ename' }, n.label), el('span', { class: 'emeta' }, n.sub || ''),
      el('button', { class: 'chip-x', title: 'Take it out of the selection', onclick: (ev) => { ev.stopPropagation(); App.select(n.id, { toggle: true }); } }, '×')))));
    body.appendChild(el('p', { class: 'det-doc dim' }, 'Ctrl+click adds or removes a box; drag on empty space to select an area. Drag any selected box to move them all.'));
  }

  // ------------------------------------------------------------------------------------------
  // settings drawer
  // ------------------------------------------------------------------------------------------
  function buildSettings() {
    const d = $('#settings');
    d.textContent = '';
    d.appendChild(el('div', { class: 'drawer-head' }, el('h3', {}, 'Settings'), el('button', { class: 'det-close', html: ICON.x, onclick: () => ui.toggleSettings(false) })));
    d.appendChild(el('div', { class: 'drawer-body', id: 'settingsBody' }));
    renderSettings();
  }
  ui.toggleSettings = function (on) {
    const d = $('#settings');
    const open = on == null ? !d.classList.contains('on') : on;
    d.classList.toggle('on', open);
    if (open) renderSettings();
    settingsInset();
  };
  /** How much of the diagram the open settings drawer covers: the zoom buttons, minimap and layer bar move clear of it. */
  function settingsInset() {
    const d = $('#settings'), stage = $('#stage');
    if (!d || !stage) return;
    let over = 0;
    if (d.classList.contains('on')) over = Math.max(0, Math.round(stage.getBoundingClientRect().right - (window.innerWidth - d.offsetWidth)));
    // small screens: the details panel floats over the right of the diagram (not on phones, where it is a sheet at the bottom)
    const det = $('#details');
    if (det && isCompact() && getComputedStyle(det).display !== 'none' && det.offsetHeight > stage.clientHeight * 0.8) {
      over = Math.max(over, Math.round(stage.getBoundingClientRect().right - det.getBoundingClientRect().left));
    }
    stage.style.setProperty('--over-r', over + 'px');
    placeNotes();
  }
  ui.settingsInset = settingsInset;
  /** a narrow window (tablet / phone): the side panels float over the diagram */
  function isCompact() { return window.matchMedia('(max-width: 1000px)').matches; }
  ui.isCompact = isCompact;
  function checkbox(label, value, fn, title) {
    const id = U.uid('cb');
    return el('label', { class: 'cb', for: id, title: title || '' }, el('input', { id, type: 'checkbox', checked: !!value, onchange: (ev) => fn(ev.target.checked) }), el('span', { class: 'cb-box' }), el('span', {}, label));
  }
  ui.checkbox = checkbox;
  function renderSettings() {
    const body = $('#settingsBody');
    if (!body || !$('#settings').classList.contains('on')) return;
    // never rebuild under a slider / text box the user is working with
    const ae = document.activeElement;
    if (ae && body.contains(ae) && /^(range|number|password|text)$/.test(ae.type || '')) return;
    const scroll = body.scrollTop;
    body.textContent = '';
    const st = App.settings, f = App.filters;
    const sec = (title, ...kids) => body.appendChild(el('div', { class: 'set-sec' }, el('h4', {}, title), ...kids));
    const range = (label, key, min, max, step, how, fmt) => {
      const val = el('span', { class: 'set-val' }, fmt ? fmt(st[key]) : String(st[key]));
      const inp = el('input', { type: 'range', min, max, step, value: st[key] });
      const apply = U.debounce((v) => App.applySettings({ [key]: v }, how), how === 'relayout' ? 280 : 30);
      inp.addEventListener('input', () => { const v = +inp.value; val.textContent = fmt ? fmt(v) : String(v); apply(v); });
      return el('div', { class: 'set-row' }, el('label', {}, label), inp, val);
    };
    const seg = (label, key, options, how, target) => {
      const obj = target || st;
      const s = el('div', { class: 'seg' });
      for (const [v, l, t] of options) s.appendChild(el('button', { class: obj[key] === v ? 'on' : '', title: t || '', onclick: () => { if (target) { App.setFilter({ [key]: v }); } else App.applySettings({ [key]: v }, how); renderSettings(); } }, l));
      return el('div', { class: 'set-row' }, el('label', {}, label), s);
    };
    const select = (label, key, options, how) => {
      const s = el('select', { onchange: (ev) => { App.applySettings({ [key]: ev.target.value }, how); renderSettings(); } });
      for (const [v, l] of options) s.appendChild(el('option', { value: v, selected: st[key] === v }, l));
      return el('div', { class: 'set-row' }, el('label', {}, label), s);
    };
    const toggleS = (label, key, how, title) => el('div', { class: 'set-row' }, checkbox(label, st[key], (v) => App.applySettings({ [key]: v }, how), title));
    const toggleF = (label, key, title, invert) => el('div', { class: 'set-row' }, checkbox(label, invert ? !f[key] : f[key], (v) => App.setFilter({ [key]: invert ? !v : v }), title));

    sec('Look',
      select('Theme', 'theme', Object.keys(T.THEMES).map((k) => [k, T.THEMES[k].name]), 'restyle'),
      range('Font size', 'fontSize', 8, 26, 1, 'relayout', (v) => v + 'px'),
      range('Box size', 'nodeScale', 0.6, 2.4, 0.05, 'relayout', (v) => Math.round(v * 100) + '%'),
      range('Widest box', 'maxLabelWidth', 120, 640, 10, 'relayout', (v) => v + 'px'),
      range('Spacing', 'spacing', 0.4, 3, 0.05, 'relayout', (v) => Math.round(v * 100) + '%'),
      range('Gap between columns', 'layerSpacing', 0.3, 3.5, 0.05, 'relayout', (v) => Math.round(v * 100) + '%'),
      seg('Flow direction', 'direction', [['RIGHT', '→ Right'], ['DOWN', '↓ Down'], ['LEFT', '← Left'], ['UP', '↑ Up']], 'relayout'),
      select('Font', 'fontFamily', [['Inter, "Segoe UI", system-ui, -apple-system, Roboto, sans-serif', 'System sans'], ['"JetBrains Mono", "Cascadia Code", Consolas, monospace', 'Monospace'], ['Georgia, "Times New Roman", serif', 'Serif'], ['"Segoe UI Rounded", "Nunito", "Varela Round", system-ui, sans-serif', 'Rounded']], 'relayout'));
    sec('Lines',
      seg('Line style', 'edgeRouting', [['POLYLINE', 'Straight', 'One straight line from box to box'], ['ORTHOGONAL', 'Right angles', 'Lines run along the gaps between boxes, bundled into cables'], ['SPLINES', 'Curved', 'One smooth curve from box to box']], 'relayout'),
      range('Line width', 'lineWidth', 0.5, 4.5, 0.1, 'restyle', (v) => v.toFixed(1)),
      // the rest only mean something for right-angle lines
      st.edgeRouting === 'ORTHOGONAL' ? range('Corner rounding', 'cornerRadius', 0, 30, 1, 'restyle', (v) => v + 'px') : null,
      st.edgeRouting === 'ORTHOGONAL' ? toggleS('Hop over lines that cross', 'hops', 'restyle') : null,
      toggleS('Arrowheads', 'arrows', 'restyle'),
      st.edgeRouting === 'ORTHOGONAL' ? toggleS('Cables between boxes', 'bundleEdges', 'relayout', 'Folders and Files on: all lines between the same two folders / files travel together as one cable through the gaps, then fan out to their files') : null,
      st.edgeRouting === 'ORTHOGONAL' ? toggleS('Merge lines that share an end', 'mergeEdges', 'relayout', 'Lines that start or end at the same box share one trunk (Functions and Layers views)') : null,
      select('Color lines by', 'edgeColorBy', [['type', 'Kind of connection'], ['source', 'Folder they start in'], ['target', 'Folder they end in'], ['single', 'One color']], 'restyle'));
    // colors
    const colorBox = el('div', { class: 'set-colors' });
    const ec = T.edgeColors(st.theme, App.colors.edge);
    for (const t of A.EDGE_TYPES) {
      colorBox.appendChild(el('div', { class: 'set-color' }, el('span', { class: 'swatch big', style: { background: ec[t.id] }, onclick: (ev) => pickEdgeColor(t.id, ev.currentTarget) }), el('span', {}, t.label)));
    }
    const lc = T.layerColors(st.theme, App.colors.layers, false);
    const layerBox = el('div', { class: 'set-colors' });
    for (let i = 0; i <= 6; i++) layerBox.appendChild(el('div', { class: 'set-color' }, el('span', { class: 'swatch big', style: { background: lc[i] }, onclick: (ev) => pickLayerColor(i, ev.currentTarget) }), el('span', {}, i === 0 ? 'Selected' : 'Layer ' + i)));
    sec('Colors',
      select('Color boxes by', 'nodeColorBy', [['folder', 'Folder'], ['language', 'Language'], ['kind', 'Kind (function, class, test …)'], ['heat', 'How much it is used'], ['single', 'One color']], 'restyle'),
      select('Folder palette', 'palette', Object.keys(T.PALETTES).map((k) => [k, T.PALETTES[k].name]), 'restyle'),
      el('div', { class: 'set-label' }, 'Connection colors'), colorBox,
      el('div', { class: 'set-label' }, 'Layer colors'), layerBox,
      el('div', { class: 'set-row' }, el('button', { class: 'btn small', onclick: () => { App.colors = { edge: {}, layers: {}, inLayers: {}, kinds: {} }; App.saveColors(); App.applySettings({}, 'restyle'); renderSettings(); } }, 'Reset line & layer colors'),
        el('button', { class: 'btn small', onclick: () => { App.repoPrefs.folderColors = {}; App.saveRepoPrefs(); App.applySettings({}, 'restyle'); renderExplorer(); } }, 'Reset folder colors')));
    sec('What to show',
      toggleF('Tests', 'showTests'),
      toggleF('Classes and structs', 'showTypes'),
      toggleF('Top-level script code', 'showTopLevel', 'Code that runs when a file runs (Python scripts, notebooks …)'),
      toggleF('Macros', 'showMacros'),
      toggleF('Declarations with no body', 'showDecls'),
      toggleF('Unconnected boxes', 'hideIsolated', 'Boxes with no lines at all', true),
      el('div', { class: 'set-row' }, checkbox('Probable calls (matched by name only)', f.minConf < 0.5, (v) => App.setFilter({ minConf: v ? 0 : 0.5 }), 'Calls GitFiler could only match by name, because the type of the object was unknown')),
      seg('Other files (data, docs, config)', 'nonCode', [['none', 'None'], ['connected', 'If linked'], ['all', 'All']], null, f),
      toggleF('Class boxes (Files + Functions on)', 'groupClasses'),
      toggleF('File-to-file links (Folders + Files + Functions)', 'fileLinksInNested', 'Imports, header ↔ source and data files'),
      toggleF('Smart file links (Files view)', 'viaInterfaces', 'Draw calls into foo.cpp to the foo.hpp the caller includes, and Python → C++ calls to the file that defines the binding. Fewer, clearer lines; the counts stay in the tooltips.'),
      el('div', { class: 'set-row' }, el('label', {}, 'Most boxes per view'), el('input', { type: 'number', min: 50, max: 20000, step: 50, value: f.maxNodes, onchange: (ev) => App.setFilter({ maxNodes: U.clamp(+ev.target.value || 900, 50, 20000) }) })));
    sec('Navigation',
      seg('Mouse wheel', 'wheel', [['zoom', 'Zooms'], ['pan', 'Scrolls']], null),
      seg('Left-drag on empty space', 'leftDrag', [['select', 'Selects', 'Draw a box to select what is inside it; right-drag moves the view'], ['pan', 'Moves the view', 'Shift+drag selects instead']], null),
      toggleS('Minimap', 'minimap'),
      toggleS('Legend', 'legend'),
      toggleS('Animate zooming', 'animate'));
    // GitHub
    const tok = el('input', { type: 'password', placeholder: 'ghp_… (optional)', value: S.token(), autocomplete: 'off' });
    sec('GitHub & data',
      el('p', { class: 'set-note' }, 'Without a token GitHub allows 60 repo loads per hour (GitFiler needs 2 requests per repo). A token raises that to 5,000 and lets you open private repos. It is stored only in this browser.'),
      el('div', { class: 'set-row' }, tok, el('button', { class: 'btn small primary', onclick: () => { S.setToken(tok.value); App.toast(tok.value ? 'Token saved in this browser.' : 'Token removed.', 'ok'); } }, 'Save')),
      el('div', { class: 'set-row' }, el('label', {}, 'Most files to analyze'), el('input', { type: 'number', min: 100, max: 50000, step: 100, value: st.maxFiles, onchange: (ev) => App.applySettings({ maxFiles: U.clamp(+ev.target.value || 6000, 100, 50000) }) })),
      toggleS('Also analyze vendored / third-party folders', 'parseVendored'),
      el('div', { class: 'set-row' }, el('button', { class: 'btn small', onclick: async () => { await U.idb.clear('blobs'); await U.idb.clear('meta'); App.toast('Download cache cleared.', 'ok'); } }, 'Clear download cache'),
        el('button', { class: 'btn small', onclick: () => { if (App.model) { App.repoPrefs.positions = {}; App.saveRepoPrefs(); App.invalidate(); App.refresh({ fit: true }); App.toast('Moved boxes reset for this repo.'); } } }, 'Reset all moved boxes')));
    sec('Layout engine',
      range('Effort', 'thoroughness', 1, 30, 1, 'relayout', (v) => String(v)),
      select('Box placement', 'nodePlacement', [['BRANDES_KOEPF', 'Balanced'], ['NETWORK_SIMPLEX', 'Short lines'], ['LINEAR_SEGMENTS', 'Straight runs'], ['SIMPLE', 'Simple']], 'relayout'),
      el('div', { class: 'set-row' }, el('button', { class: 'btn small', onclick: () => { App.settings = Object.assign({}, App.DEFAULT_SETTINGS, { maxFiles: App.settings.maxFiles }); App.applySettings({}, 'relayout'); renderSettings(); } }, 'Reset all settings')));
    body.scrollTop = scroll;
  }

  // ------------------------------------------------------------------------------------------
  // welcome + loading
  // ------------------------------------------------------------------------------------------
  function buildLoading() {
    const wel = $('#welcome'), load = $('#loading');
    const STEPS = [['list', 'Read the file list'], ['download', 'Download source files'], ['parse', 'Find functions, classes and imports'], ['resolve', 'Connect calls, imports and libraries'], ['layout', 'Lay out the diagram']];
    let rows = {};
    const L = {
      t0: 0,
      welcome(force) {
        if (App.model && !force) return;
        load.classList.remove('on');
        renderWelcome();
        wel.classList.add('on');
      },
      show(label) {
        L.t0 = Date.now();
        wel.classList.remove('on');
        load.textContent = '';
        rows = {};
        const card = el('div', { class: 'load-card' });
        card.appendChild(el('div', { class: 'load-title' }, el('span', { class: 'spin' }), el('span', {}, 'Mapping '), el('b', {}, label)));
        const list = el('div', { class: 'load-steps' });
        for (const [id, text] of STEPS) {
          const r = el('div', { class: 'lstep' }, el('span', { class: 'lst-ico' }), el('div', { class: 'lst-main' }, el('div', { class: 'lst-text' }, text), el('div', { class: 'lst-msg' }), el('div', { class: 'lst-bar' }, el('i'))));
          rows[id] = r;
          list.appendChild(r);
        }
        card.appendChild(list);
        card.appendChild(el('div', { class: 'load-note' }));
        card.appendChild(el('div', { class: 'load-actions' }, el('button', { class: 'btn', onclick: () => { App.cancelLoad(); if (!App.model) L.welcome(); } }, 'Cancel')));
        load.appendChild(card);
        load.classList.add('on');
      },
      step(id, state, msg, frac) {
        const r = rows[id];
        if (!r) return;
        r.className = 'lstep ' + state;
        if (msg != null) r.querySelector('.lst-msg').textContent = msg;
        const bar = r.querySelector('.lst-bar i');
        bar.style.width = frac != null ? Math.round(frac * 100) + '%' : state === 'done' ? '100%' : '0%';
        r.querySelector('.lst-bar').classList.toggle('on', frac != null && state === 'active');
      },
      note(msg) { const n = load.querySelector('.load-note'); if (n) n.textContent = msg; },
      hide() { load.classList.remove('on'); wel.classList.remove('on'); },
      error(e) {
        const card = load.querySelector('.load-card');
        if (!card) return;
        for (const id in rows) if (rows[id].classList.contains('active')) rows[id].className = 'lstep error';
        const box = el('div', { class: 'load-error' }, el('b', {}, 'Could not map this repo'), el('p', {}, e.message || String(e)));
        if (e.rateLimited || e.badToken || e.notFound) {
          const tok = el('input', { type: 'password', placeholder: 'GitHub token (ghp_…)', value: S.token() });
          box.appendChild(el('p', { class: 'dim' }, e.notFound ? 'Check the spelling. For a private repo, paste a token:' : 'A free GitHub token raises the limit to 5,000 requests per hour:'));
          box.appendChild(el('div', { class: 'row' }, tok, el('button', { class: 'btn primary', onclick: () => { S.setToken(tok.value); App.load(lastSpec()); } }, 'Save & retry')));
          box.appendChild(el('a', { href: 'https://github.com/settings/tokens?type=beta', target: '_blank', rel: 'noopener', class: 'dim' }, 'Create a token (no permissions needed for public repos) ↗'));
        }
        card.querySelector('.load-title .spin') && card.querySelector('.load-title .spin').remove();
        card.querySelector('.load-actions').replaceWith(el('div', { class: 'load-actions' },
          el('button', { class: 'btn primary', onclick: () => App.load(lastSpec()) }, 'Try again'),
          el('button', { class: 'btn', onclick: () => { if (App.model) L.hide(); else L.welcome(); } }, App.model ? 'Back to the diagram' : 'Back')));
        card.insertBefore(box, card.querySelector('.load-actions'));
      },
    };
    let last = null;
    const origLoad = App.load;
    App.load = function (spec) { last = spec; return origLoad(spec); };
    const lastSpec = () => last;
    return L;
  }
  function renderWelcome() {
    const wel = $('#welcome');
    wel.textContent = '';
    const input = el('input', { type: 'text', placeholder: 'owner/repo  ·  github.com/owner/repo  ·  …/tree/branch/folder', spellcheck: 'false', autocomplete: 'off', autofocus: true });
    const recent = App.recent();
    const card = el('div', { class: 'wel-card' },
      el('div', { class: 'wel-logo', html: ICON.logo }),
      el('h1', {}, 'Git', el('span', {}, 'Filer')),
      el('p', { class: 'wel-tag' }, 'Map a repository: its files, its functions, the libraries they pull in, and how all of it connects.'),
      el('form', { class: 'wel-form', onsubmit: (ev) => { ev.preventDefault(); submitRepo(input.value); } }, icon('github', 'gh'), input, el('button', { class: 'btn primary big', type: 'submit' }, 'Map it')),
      el('div', { class: 'wel-try' }, el('span', {}, 'Try'),
        S.EXAMPLES.map((r, i) => el('a', { class: 'chip' + (i === 0 ? ' hero' : ''), href: repoHref(r), onclick: (ev) => { if (plainClick(ev)) { ev.preventDefault(); submitRepo(r); } } }, r))),
      el('div', { class: 'wel-or' }, el('button', { class: 'btn', onclick: () => pickFolder() }, icon('folder'), ' Open a folder on this computer'), el('span', { class: 'dim' }, 'or drop a folder anywhere on this page')),
      recent.length ? el('div', { class: 'wel-recent' }, el('div', { class: 'wel-sub' }, 'Recently mapped'),
        recent.slice(0, 8).map((r) => el('a', { class: 'recent', href: repoHref(r.fullName + (r.path ? '/' + r.path : ''), r.ref), onclick: (ev) => { if (plainClick(ev)) { ev.preventDefault(); App.load(Object.assign(S.parseRepoInput(r.fullName + (r.path ? '/' + r.path : '')), { ref: r.ref })); } } }, el('b', {}, r.fullName), r.description ? el('span', {}, U.truncate(r.description, 70)) : null))) : null,
      el('div', { class: 'wel-feats' },
        feat('folder', 'Folders', 'Folders inside folders, with the links between them.'),
        feat('doc', 'Files', 'Every file inside its folder, with imports, calls and data files between them.'),
        feat('functions', 'Functions', 'The call graph across the whole repo, bindings between languages included.'),
        feat('layers', 'Layers', 'Pick a function and follow everything it depends on, layer by layer.')),
      el('p', { class: 'wel-foot' }, 'Runs entirely in your browser. It only talks to GitHub (or jsDelivr) to download the repo, and caches files locally.'));
    wel.appendChild(card);
    setTimeout(() => input.focus(), 30);
    function feat(ic, title, text) { return el('div', { class: 'feat' }, el('span', { class: 'ico', html: ICON[ic] }), el('b', {}, title), el('span', {}, text)); }
  }

  /** a link that opens GitFiler on a repo (middle-click / Ctrl+click: in a new tab) */
  function repoHref(repo, ref) {
    const enc = (s) => encodeURIComponent(s).replace(/%2F/g, '/');
    return '#repo=' + enc(repo) + (ref ? '&ref=' + enc(ref) : '');
  }
  /** a plain left click (no Ctrl / Shift / Cmd): open it here instead of following the link */
  function plainClick(ev) { return ev.button === 0 && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && !ev.altKey; }
  function buildDragDrop() {
    let depth = 0;
    const veil = $('#dropVeil');
    window.addEventListener('dragenter', (ev) => { if (!ev.dataTransfer || ![...ev.dataTransfer.types].includes('Files')) return; depth++; veil.classList.add('on'); ev.preventDefault(); });
    window.addEventListener('dragover', (ev) => { if (veil.classList.contains('on')) ev.preventDefault(); });
    window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) veil.classList.remove('on'); });
    window.addEventListener('drop', async (ev) => {
      if (!veil.classList.contains('on')) return;
      ev.preventDefault();
      depth = 0;
      veil.classList.remove('on');
      const items = await S.collectDropped(ev.dataTransfer);
      if (!items.length) return App.toast('Nothing to read in what was dropped.', 'warn');
      App.load({ local: true, items, label: items[0].path.split('/')[0] });
    });
  }

  // ------------------------------------------------------------------------------------------
  // context menus
  // ------------------------------------------------------------------------------------------
  ui.closeMenus = function () { for (const m of document.querySelectorAll('.menu')) m.remove(); };
  function menu(items, x, y) {
    ui.closeMenus();
    const m = el('div', { class: 'menu' });
    for (const it of items) {
      if (!it) continue;
      if (it === '-') { m.appendChild(el('div', { class: 'menu-sep' })); continue; }
      if (it.title) { m.appendChild(el('div', { class: 'menu-title' }, it.title)); continue; }
      m.appendChild(el('button', { class: 'menu-item' + (it.danger ? ' danger' : ''), disabled: it.disabled, onclick: (ev) => { ui.closeMenus(); it.fn(ev); } }, el('span', {}, it.label), it.key ? el('kbd', {}, it.key) : null));
    }
    document.body.appendChild(m);
    const r = m.getBoundingClientRect();
    m.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px';
    m.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px';
    return m;
  }
  ui.menu = menu;
  function openNodeMenu(id, ev) {
    const n = App.vg.nodes.get(id);
    if (!n) return;
    if (!App.selection.includes(id)) App.select(id);
    const r = n.ref;
    const path = n.type === 'sym' ? r.file : n.type === 'file' ? r.path : n.type === 'dir' ? r.path : null;
    const dir = n.type === 'dir' ? r.path : n.colorKey;
    const url = path && n.type !== 'dir' && App.source && App.source.fileUrl ? App.source.fileUrl(path, n.type === 'sym' ? r.line : null) : null;
    // two boxes picked (Ctrl+click) that sit in the same box: they can trade places
    const pair = App.selection.length === 2 && App.selection.includes(id) ? App.selection.map((x) => App.vg.nodes.get(x)) : null;
    const canSwap = !!pair && pair.every((x) => x && !x.ghost) && (pair[0].parent || null) === (pair[1].parent || null) && App.view !== 'layers';
    menu([
      { title: n.label },
      canSwap ? { label: 'Swap places', fn: () => App.canvas.swapBoxes(pair[0].id, pair[1].id) } : null,
      canSwap ? '-' : null,
      (n.type === 'sym' || n.type === 'file') ? (App.selection.length > 1 && App.selection.includes(id) && App.layerOrigins().length > 1
        ? { label: 'Show their layers (Layers view)', key: 'L', fn: () => App.focusSelection(id) }
        : { label: 'Show its layers (Layers view)', key: 'L', fn: () => App.focusLayers(id) }) : null,
      n.fnBox ? { label: n.folded ? 'Open this file box' : 'Fold this file box', fn: () => App.toggleFold(id) } : null,
      (n.type === 'sym' || n.type === 'file') && App.view !== 'layers' ? { label: 'Light up its layers here', fn: () => { App.select(id); App.setLayer({ active: true }); } } : null,
      { label: 'Zoom to it', fn: () => App.canvas.focusOn([id], true) },
      n.type === 'dir' ? { label: n.collapsed ? 'Expand folder' : 'Collapse folder', fn: () => App.toggleCollapse(id) } : null,
      n.type === 'dir' ? { label: 'Show only this folder', fn: () => App.setFilter({ onlyDirs: [r.path] }, { fit: true }) } : null,
      '-',
      dir != null && dir !== '#lib' ? { label: 'Change folder color…', fn: () => pickFolderColor(n.type === 'dir' ? r.path : dir.split('/')[0] === dir ? dir : dir, null) } : null,
      { label: 'Hide', key: 'Del', fn: () => App.hide(App.selection.includes(id) ? App.selection.slice() : [id]) },
      n.userW ? { label: 'Reset size', fn: () => { n.userW = n.userH = null; App.resetPositions(); } } : null,
      '-',
      url ? { label: 'Open on GitHub', fn: () => window.open(url, '_blank', 'noopener') } : null,
      n.type === 'sym' ? { label: 'Copy name', fn: () => U.copyText(r.qname) } : null,
      path ? { label: 'Copy path', fn: () => U.copyText(path) } : null,
    ], ev.clientX, ev.clientY);
  }
  function openBgMenu(ev) {
    if (!App.model) return;
    const hidden = App.filters.hidden.length;
    menu([
      { label: 'Fit to screen', key: 'F', fn: () => App.canvas.fit(true) },
      { label: 'Re-run layout (forget moved boxes)', key: 'R', fn: () => App.resetPositions() },
      hidden ? { label: 'Unhide ' + hidden + ' hidden items', fn: () => App.unhideAll() } : null,
      App.filters.onlyDirs.length ? { label: 'Show all folders again', fn: () => App.setFilter({ onlyDirs: [] }, { fit: true }) } : null,
      '-',
      { label: 'Select all', key: 'Ctrl+A', fn: () => App.selectMany([...App.vg.nodes.values()].filter((n) => !(n.isGroup && n.children.length) && !n.ghost).map((n) => n.id)) },
      '-',
      { label: 'Collapse all folders', fn: () => App.collapseAll(true) },
      { label: 'Expand all folders', fn: () => App.collapseAll(false) },
      [...App.vg.nodes.values()].some((n) => n.fnBox) ? { label: 'Fold all file boxes', fn: () => App.foldAll(true) } : null,
      [...App.vg.nodes.values()].some((n) => n.folded) ? { label: 'Open all file boxes', fn: () => App.foldAll(false) } : null,
      '-',
      { label: 'Export as SVG', fn: () => GF.exporter.svg() },
      { label: 'Export as PNG', fn: () => GF.exporter.png() },
    ], ev.clientX, ev.clientY);
  }
  function openExportMenu(anchor) {
    const r = anchor.getBoundingClientRect();
    menu([
      { title: 'Download this diagram' },
      { label: 'SVG image (sharp at any size)', fn: () => GF.exporter.svg() },
      { label: 'PNG image (2× resolution)', fn: () => GF.exporter.png(2) },
      { label: 'Copy PNG to clipboard', fn: () => GF.exporter.copyPng() },
      '-',
      { title: 'As text' },
      { label: 'Mermaid diagram (.mmd)', fn: () => GF.exporter.mermaid() },
      { label: 'Graphviz DOT (.dot)', fn: () => GF.exporter.dot() },
      { label: 'Graph data (.json)', fn: () => GF.exporter.json() },
      { label: 'Repo report (.md)', fn: () => GF.exporter.report() },
    ], r.right - 260, r.bottom + 6);
  }

  // ------------------------------------------------------------------------------------------
  // color picker (native input, positioned near the swatch)
  // ------------------------------------------------------------------------------------------
  ui.pickColor = function (initial, onInput, onDone, anchor) {
    let inp = $('#colorPick');
    const fresh = inp.cloneNode(false);
    inp.replaceWith(fresh);
    inp = fresh;
    inp.value = /^#[0-9a-f]{6}$/i.test(initial) ? initial : U.rgbToHex(U.hexToRgb(initial).r, U.hexToRgb(initial).g, U.hexToRgb(initial).b);
    if (anchor) { const r = anchor.getBoundingClientRect(); inp.style.left = r.left + 'px'; inp.style.top = r.bottom + 'px'; }
    inp.addEventListener('input', () => onInput(inp.value));
    inp.addEventListener('change', () => { onInput(inp.value); if (onDone) onDone(inp.value); });
    inp.click();
  };

  // ------------------------------------------------------------------------------------------
  // help
  // ------------------------------------------------------------------------------------------
  ui.showHelp = function () {
    const h = $('#help');
    h.textContent = '';
    const keys = [
      ['Click', 'Select; lights up its layers'], ['Ctrl / Shift + click', 'Add or remove: their layers light up together'],
      ['Drag on empty space', 'Select everything inside the box you draw (Ctrl: add)'], ['Right-drag', 'Move around (also Space + drag, middle button)'], ['Right-click', 'Menu'],
      ['Drag', 'Move boxes (selected boxes move together)'], ['Drag corner', 'Resize the selected box'],
      ['1 / 2 / 3', 'Folders / Files / Functions on or off'], ['4', 'Layers view'], ['Double-click', 'Layers view ⇄ normal view · fold/unfold a folder'], ['Double-click empty space', 'Layers view: back to the normal view'], ['L', 'Layers view ⇄ normal view for the selection'], ['O / I / B', 'Layers: depends on / used by / both'],
      ['F', 'Fit to screen'], ['+ / −  · wheel', 'Zoom'], ['/  or Ctrl+K', 'Search'], ['Shift+Enter in search', 'Highlight every match'],
      ['Del', 'Hide the selection'], ['Ctrl+Z / Ctrl+Y', 'Undo / redo moves and hides'], ['R', 'Re-run the layout'], ['T', 'Next color theme'],
      ['H / D / M', 'Toggle sidebar / details / minimap'], ['Ctrl+A', 'Select everything'], ['Esc', 'Clear selection and search'],
    ];
    const card = el('div', { class: 'help-card' },
      el('div', { class: 'drawer-head' }, el('h3', {}, 'How to use GitFiler'), el('button', { class: 'det-close', html: ICON.x, onclick: () => h.classList.remove('on') })),
      el('div', { class: 'help-cols' },
        el('div', {},
          el('h4', {}, 'How to use'),
          howToUse(),
          el('h4', {}, 'Views'),
          el('p', {}, el('b', {}, 'Folders'), ' — folder boxes inside folder boxes. ', el('b', {}, 'Files'), ' — a box per file; lines show includes, calls between files, Python → C++ bindings and data files the code reads. ', el('b', {}, 'Functions'), ' — a box per function. Turn on any mix: Folders + Files + Functions puts functions inside their files inside their folders. ', el('b', {}, 'Layers'), ' — one function in the middle, what it uses (layer 1, 2 …) to its right, what uses it to its left.'),
          el('p', {}, 'Boxes are colored by folder; lines by the kind of link (legend, top right). Click any swatch to change a color.')),
        el('div', {}, el('h4', {}, 'Keyboard & mouse'), el('table', { class: 'keys' }, keys.map(([k, v]) => el('tr', {}, el('td', {}, k.split(' / ').map((x, i) => [i ? ' / ' : '', el('kbd', {}, x)])), el('td', {}, v)))))));
    h.appendChild(card);
    h.classList.add('on');
    h.onclick = (ev) => { if (ev.target === h) h.classList.remove('on'); };
  };
})(typeof window !== 'undefined' ? window : globalThis);
