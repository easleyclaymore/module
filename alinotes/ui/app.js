/* 阿林笔记 · 前端逻辑（Obsidian 风格） */
(() => {
'use strict';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const enc = encodeURIComponent;

const store = {
  get(k, d) { try { const v = localStorage.getItem('alin.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('alin.' + k, JSON.stringify(v)); } catch (e) {} },
};

const S = {
  tree: [], files: [], index: new Map(),
  expanded: new Set(store.get('expanded', [])),
  tabs: [], active: null,
  mode: store.get('mode', 'split'),
  theme: store.get('theme', 'dark'),
  sort: store.get('sort', 'name'),
  rb: store.get('rb', 'outline'),
  filter: '',
  searchQ: '',
  palette: { items: [], idx: 0, kind: 'all' },
  graphData: null,
  mobileOpen: false,
};

const editor = $('#editor');
const preview = $('#preview');

/* ============================ 基础 ============================ */
async function api(url, body) {
  const opt = body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  };
  const r = await fetch(url, opt);
  let data = {};
  try { data = await r.json(); } catch (e) {}
  if (data && data.error === 'unauthorized') { location.href = '/login'; throw new Error('unauthorized'); }
  return data;
}

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function highlight(text, q) {
  if (!q) return esc(text);
  const low = text.toLowerCase(), ql = q.toLowerCase();
  let out = '', i = 0;
  while (true) {
    const j = low.indexOf(ql, i);
    if (j < 0) { out += esc(text.slice(i)); break; }
    out += esc(text.slice(i, j)) + '<mark>' + esc(text.slice(j, j + q.length)) + '</mark>';
    i = j + q.length;
  }
  return out;
}

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

function toast(msg, ms = 2200) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  $('#toast-wrap').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; }, ms);
  setTimeout(() => el.remove(), ms + 300);
}

/* ---------- 通用弹窗 ---------- */
let dialogResolve = null;
function showDialog({ title, msg = '', input = null, actions = [{ label: '确定', kind: 'primary' }] }) {
  const modal = $('#dialog-modal');
  $('#dialog-title').textContent = title;
  $('#dialog-msg').textContent = msg;
  const inp = $('#dialog-input');
  inp.hidden = input === null;
  if (input !== null) { inp.value = input; }
  const box = $('#dialog-actions');
  box.innerHTML = '';
  modal.hidden = false;
  return new Promise(resolve => {
    dialogResolve = resolve;
    actions.forEach((a, i) => {
      const b = document.createElement('button');
      b.className = 'btn ' + (a.kind || '');
      b.textContent = a.label;
      b.onclick = () => closeDialog({ index: i, value: inp.hidden ? null : inp.value });
      box.appendChild(b);
    });
    setTimeout(() => { (inp.hidden ? box.querySelector('button') : inp).focus(); if (!inp.hidden) inp.select(); }, 30);
  });
}
function closeDialog(result) {
  $('#dialog-modal').hidden = true;
  const r = dialogResolve; dialogResolve = null;
  if (r) r(result || { index: -1, value: null });
}
$('#dialog-modal').addEventListener('click', e => {
  if (e.target.dataset.close) closeDialog({ index: -1, value: null });
});
$('#dialog-input').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); $('#dialog-actions').querySelector('.btn.primary, .btn.danger, .btn')?.click(); }
});

/* ============================ 主题 / 布局 ============================ */
function applyTheme(t) {
  S.theme = t;
  document.documentElement.dataset.theme = t;
  $('#pyg-css').href = '/assets/pygments.css?theme=' + t;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = t === 'dark' ? '#1e1e1e' : '#ffffff';
  store.set('theme', t);
}
function toggleTheme() { applyTheme(S.theme === 'dark' ? 'light' : 'dark'); }

function setMode(m) {
  if (window.innerWidth <= 860 && m === 'split') m = 'source';
  S.mode = m; store.set('mode', m);
  document.body.classList.remove('mode-source', 'mode-split', 'mode-read');
  document.body.classList.add('mode-' + m);
  $$('.sb-btn[data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === m));
  if (m !== 'source') { if (S.active) renderPreview(); }
}
function cycleMode() {
  const order = window.innerWidth <= 860 ? ['source', 'read'] : ['source', 'split', 'read'];
  const i = order.indexOf(S.mode === 'split' && window.innerWidth <= 860 ? 'source' : S.mode);
  setMode(order[(i + 1) % order.length]);
}

function toggleSidebar(force) {
  const app = $('#app');
  if (window.innerWidth <= 860) {
    S.mobileOpen = force !== undefined ? force : !S.mobileOpen;
    app.classList.toggle('mobile-sidebar', S.mobileOpen);
    $('#mobile-overlay').hidden = !S.mobileOpen;
  } else {
    app.classList.toggle('no-sidebar', force === undefined ? !app.classList.contains('no-sidebar') : !force);
  }
}
function toggleRightbar(force) {
  const app = $('#app');
  if (window.innerWidth <= 860) {
    const on = force !== undefined ? force : !app.classList.contains('force-rightbar');
    app.classList.toggle('force-rightbar', on);
    $('#mobile-overlay').hidden = !on;
    if (on) app.classList.remove('mobile-sidebar');
  } else {
    app.classList.toggle('no-rightbar', force === undefined ? !app.classList.contains('no-rightbar') : !force);
  }
}

/* ============================ 文件树 ============================ */
function buildIndex() {
  S.files = [];
  S.index = new Map();
  (function walk(nodes, dir) {
    for (const n of nodes) {
      if (n.type === 'dir') walk(n.children || [], n.path);
      else {
        const f = { path: n.path, name: n.name, dir: dir, mtime: n.mtime || 0 };
        S.files.push(f);
        if (!S.index.has(n.name)) S.index.set(n.name, []);
        S.index.get(n.name).push(f.path);
      }
    }
  })(S.tree, '');
}

async function loadTree() {
  const r = await api('/api/tree');
  if (r.ok) {
    S.tree = r.tree || [];
    buildIndex();
    $('#vault-count').textContent = (r.count || S.files.length) + ' 篇';
    renderTree();
  }
}

function countFiles(node) {
  if (node._n !== undefined) return node._n;
  const n = (node.children || []).reduce((a, c) => a + (c.type === 'dir' ? countFiles(c) : 1), 0);
  node._n = n;
  return n;
}

function matchesFilter(name, path) {
  if (!S.filter) return true;
  return (name + ' ' + path).toLowerCase().includes(S.filter.toLowerCase());
}

function renderTree() {
  const box = $('#tree');
  box.innerHTML = '';
  const filtering = !!S.filter;

  function fileRow(n) {
    const row = document.createElement('div');
    row.className = 'tree-row' + (n.path === S.active ? ' active' : '');
    row.title = n.path;
    row.dataset.path = n.path;
    row.innerHTML = '<span class="tw"></span><span class="ico">' + ICON.file + '</span>'
      + '<span class="nm">' + highlight(n.name, filtering ? S.filter : '') + '</span>';
    row.onclick = () => openNote(n.path);
    row.oncontextmenu = e => { e.preventDefault(); fileMenu(e, n.path); };
    return row;
  }

  function dirRow(n, open) {
    const row = document.createElement('div');
    row.className = 'tree-row dir' + (open ? ' open' : '');
    row.dataset.dir = n.path;
    row.innerHTML = '<span class="tw">' + ICON.chevron + '</span><span class="ico">' + ICON.folder + '</span>'
      + '<span class="nm">' + esc(n.name) + '</span><span class="cnt">' + countFiles(n) + '</span>';
    row.onclick = () => {
      if (S.expanded.has(n.path)) S.expanded.delete(n.path); else S.expanded.add(n.path);
      store.set('expanded', [...S.expanded]);
      renderTree();
    };
    row.oncontextmenu = e => { e.preventDefault(); dirMenu(e, n.path); };
    return row;
  }

  function walk(nodes, container, depth) {
    const dirs = nodes.filter(n => n.type === 'dir');
    let files = nodes.filter(n => n.type === 'file');
    if (S.sort === 'mtime') files = files.slice().sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
    for (const n of dirs) {
      if (filtering && countFilterHits(n) === 0) continue;
      const open = filtering || S.expanded.has(n.path);
      container.appendChild(dirRow(n, open));
      if (open) {
        const kids = document.createElement('div');
        kids.className = 'tree-children tree-guide';
        walk(n.children || [], kids, depth + 1);
        container.appendChild(kids);
      }
    }
    for (const n of files) {
      if (!matchesFilter(n.name, n.path)) continue;
      container.appendChild(fileRow(n));
    }
  }

  function countFilterHits(n) {
    if (n.type === 'file') return matchesFilter(n.name, n.path) ? 1 : 0;
    return (n.children || []).reduce((a, c) => a + countFilterHits(c), 0);
  }

  if (!S.tree.length) { box.innerHTML = '<div class="tree-empty">还没有笔记</div>'; return; }
  walk(S.tree, box, 0);
  if (!box.children.length) box.innerHTML = '<div class="tree-empty">没有匹配的文件</div>';
  const act = box.querySelector('.tree-row.active');
  if (act) act.scrollIntoView({ block: 'nearest' });
}

/* 简易图标集 */
const ICON = {
  file: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  chevron: '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>',
  cmd: '<svg viewBox="0 0 24 24"><path d="M9 6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3z"/></svg>',
  note: '<svg viewBox="0 0 24 24"><path d="M5 4h14v16H5z"/><path d="M8 9h8M8 13h8M8 17h5"/></svg>',
  link: '<svg viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1"/></svg>',
};

/* ============================ 标签页 ============================ */
function cur() { return S.tabs.find(t => t.path === S.active) || null; }

function renderTabs() {
  const box = $('#tabs');
  box.innerHTML = '';
  S.tabs.forEach(t => {
    const el = document.createElement('div');
    el.className = 'tab' + (t.path === S.active ? ' active' : '');
    el.title = t.path;
    el.innerHTML = (t.dirty ? '<span class="tdot"></span>' : '') + '<span class="tname">' + esc(t.name) + '</span>'
      + '<span class="tclose" title="关闭">' + ICON.chevron.replace('M9 6l6 6-6 6', 'M6 6l12 12M18 6L6 18') + '</span>';
    el.onclick = e => {
      if (e.target.closest('.tclose')) { e.stopPropagation(); closeTab(t.path); return; }
      if (t.path !== S.active) activate(t.path);
    };
    el.onauxclick = e => { if (e.button === 1) { e.preventDefault(); closeTab(t.path); } };
    box.appendChild(el);
  });
  const act = box.querySelector('.tab.active');
  if (act) act.scrollIntoView({ inline: 'nearest', block: 'nearest' });
}

async function closeTab(path) {
  const i = S.tabs.findIndex(t => t.path === path);
  if (i < 0) return;
  const tab = S.tabs[i];
  if (tab.dirty) await saveTab(tab);
  S.tabs.splice(i, 1);
  if (S.active === path) {
    const next = S.tabs[i] || S.tabs[i - 1];
    if (next) activate(next.path);
    else {
      S.active = null;
      editor.value = ''; editor.disabled = true;
      preview.innerHTML = '';
      $('#empty-state').style.display = 'flex';
      $('#sb-path').textContent = '';
      $('#sb-words').textContent = '';
      $('#rb-outline').innerHTML = '<div class="rb-empty">未打开笔记</div>';
      $('#rb-links').innerHTML = '';
      $('#rb-info').innerHTML = '';
      history.replaceState(null, '', location.pathname);
      document.title = '阿林笔记';
    }
  }
  renderTabs();
}

/* ============================ 打开 / 激活笔记 ============================ */
async function openNote(path, opts = {}) {
  path = String(path || '').replace(/\.md$/, '').replace(/^\/+/, '');
  if (!path) return;
  let tab = S.tabs.find(t => t.path === path);
  if (!tab) {
    const r = await api('/api/file?p=' + enc(path + '.md')).catch(() => ({}));
    if (!r.ok) { toast('打开失败：' + (r.error || '文件不存在')); return; }
    tab = { path: r.path.replace(/\.md$/, ''), name: (r.path.split('/').pop() || '').replace(/\.md$/, ''),
            content: r.content, mtime: r.mtime, dirty: false, scroll: 0, meta: r.meta || {} };
    // 统一到树中的标准路径
    if (S.index.has(tab.name)) {
      const cands = S.index.get(tab.name);
      if (!cands.includes(tab.path) && cands.length === 1) tab.path = cands[0];
    }
    S.tabs.push(tab);
    if (S.tabs.length > 12) S.tabs.splice(0, S.tabs.length - 12);
  }
  activate(tab.path, opts);
}

function activate(path, opts = {}) {
  const tab = S.tabs.find(t => t.path === path);
  if (!tab) return;
  if (cur() && cur().path !== path) cur().scroll = editor.scrollTop;
  S.active = path;
  editor.disabled = false;
  editor.value = tab.content;
  $('#empty-state').style.display = 'none';
  $('#sb-path').textContent = tab.path;
  history.replaceState(null, '', '#/note/' + enc(tab.path));
  document.title = tab.name + ' · 阿林笔记';
  renderTabs();
  renderTree();
  setSaveState(tab.dirty ? 'unsaved' : 'saved', tab.dirty ? '未保存' : '已保存');
  updateWordCount();
  renderPreview();
  loadBacklinks();
  renderInfo();
  requestAnimationFrame(() => {
    editor.scrollTop = tab.scroll || 0;
    if (opts.line) jumpToLine(opts.line);
  });
}

/* ============================ 渲染预览 ============================ */
async function renderPreview() {
  const tab = cur();
  if (!tab) return;
  const content = tab.content;
  const r = await api('/api/render', { content, path: tab.path + '.md' }).catch(() => null);
  if (!r || !r.ok) return;
  if (cur() !== tab) return;             // 已切换到别的标签
  preview.innerHTML = r.html || '<p class="rb-empty">（空笔记）</p>';
  tab.meta = r.meta || {};
  enhancePreview();
  buildOutline();
  renderInfo();
}

function resolveTarget(t) {
  const name = String(t || '').trim().replace(/^\/+/, '');
  if (!name) return null;
  if (S.index.has(name)) return S.index.get(name)[0];
  const base = name.split('/').pop();
  if (S.index.has(base)) return S.index.get(base)[0];
  for (const p of S.files) if (p.path.endsWith('/' + name) || p.path.endsWith(name)) return p.path;
  return null;
}

function prepareMobileTables() {
  const mobile = window.innerWidth <= 860;
  preview.querySelectorAll('table').forEach(table => {
    if (!mobile) {
      table.classList.remove('md-table-mobile');
      table.querySelectorAll('[data-label]').forEach(cell => cell.removeAttribute('data-label'));
      table.querySelectorAll('.md-table-head-row').forEach(row => row.classList.remove('md-table-head-row'));
      return;
    }
    table.classList.add('md-table-mobile');
    let headRow = table.querySelector('thead tr');
    if (!headRow) headRow = table.querySelector('tr');
    const labels = headRow ? [...headRow.children].map(cell => cell.textContent.trim()) : [];
    table.classList.toggle('md-table-kv', labels.length === 2);
    table.querySelectorAll('tbody tr').forEach(row => {
      [...row.children].forEach((cell, i) => {
        if (!cell.hasAttribute('data-label') && labels[i]) cell.setAttribute('data-label', labels[i]);
      });
    });
    if (!table.querySelector('thead')) {
      const first = table.querySelector('tr');
      if (first && [...first.children].every(cell => cell.tagName === 'TH')) first.classList.add('md-table-head-row');
    }
  });
}

function enhancePreview() {
  // 标题锚点
  let i = 0;
  preview.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach(h => { h.id = 'h-' + (i++); });
  // 双链
  preview.querySelectorAll('a.wikilink').forEach(a => {
    const target = a.dataset.target || a.textContent;
    const p = resolveTarget(target);
    if (p) {
      a.classList.remove('unresolved');
      a.href = '#/note/' + enc(p);
      a.onclick = e => { e.preventDefault(); openNote(p); };
    } else {
      a.classList.add('unresolved');
      a.title = '未创建：' + target + '（点击新建）';
      a.onclick = e => { e.preventDefault(); createNote(target + '.md'); };
    }
  });
  // 标签
  preview.querySelectorAll('a.tag').forEach(a => {
    a.onclick = e => { e.preventDefault(); runSearch('#' + a.dataset.tag); };
  });
  // 图片
  preview.querySelectorAll('img').forEach(img => {
    img.loading = 'lazy';
    img.onclick = () => window.open(img.src, '_blank');
  });
  // 移动端表格：把宽表转换成按行堆叠的卡片，避免列被压成竖排或横向溢出。
  prepareMobileTables();
  // 外链
  preview.querySelectorAll('a[href^="http"]').forEach(a => {
    a.target = '_blank'; a.rel = 'noopener noreferrer';
  });
  // 内部 md 链接交给路由
  preview.querySelectorAll('a[href^="#/note/"]').forEach(a => {
    a.onclick = e => { e.preventDefault(); openNote(decodeURIComponent(a.getAttribute('href').slice(7))); };
  });
}

/* ============================ 大纲 / 反链 / 信息 ============================ */
function buildOutline() {
  const heads = $$('#preview h1,#preview h2,#preview h3,#preview h4,#preview h5,#preview h6');
  const box = $('#rb-outline');
  if (!heads.length) { box.innerHTML = '<div class="rb-empty">没有标题。用 # 开始写标题。</div>'; return; }
  box.innerHTML = '';
  heads.forEach(h => {
    const lv = +h.tagName.slice(1);
    const item = document.createElement('div');
    item.className = 'rb-item l' + Math.min(lv, 4);
    item.textContent = h.textContent.trim();
    item.title = item.textContent;
    item.onclick = () => scrollToHeading(h);
    box.appendChild(item);
  });
}

function scrollToHeading(h) {
  if (S.mode === 'source') {
    const text = h.textContent.trim();
    const lines = editor.value.split('\n');
    const idx = lines.findIndex(l => /^#{1,6}\s+/.test(l) && l.replace(/^#{1,6}\s+/, '').trim() === text);
    if (idx >= 0) { jumpToLine(idx + 1); return; }
  }
  const el = document.getElementById(h.id);
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function jumpToLine(n) {
  const tab = cur(); if (!tab) return;
  const lines = tab.content.split('\n');
  n = Math.max(1, Math.min(n, lines.length));
  let off = 0;
  for (let i = 0; i < n - 1; i++) off += lines[i].length + 1;
  editor.focus();
  editor.setSelectionRange(off, off + (lines[n - 1] || '').length);
  const lh = parseFloat(getComputedStyle(editor).lineHeight) || 26;
  editor.scrollTop = Math.max(0, (n - 4) * lh);
  if (S.mode === 'source') return;
  // 阅读视图：粗略定位到对应段落
  const text = (lines[n - 1] || '').trim().slice(0, 12);
  if (text) {
    const nodes = $$('#preview p,#preview li,#preview h1,#preview h2,#preview h3,#preview h4,#preview td');
    const hit = nodes.find(el => el.textContent.includes(text));
    if (hit) hit.scrollIntoView({ block: 'center' });
  }
}

async function loadBacklinks() {
  const tab = cur(); if (!tab) return;
  const r = await api('/api/backlinks?p=' + enc(tab.path + '.md')).catch(() => null);
  const box = $('#rb-links');
  if (!r || !r.ok) { box.innerHTML = '<div class="rb-empty">链接信息不可用</div>'; return; }
  let html = '<div class="rb-title">反向链接 · ' + r.backlinks.length + '</div>';
  html += r.backlinks.length
    ? r.backlinks.map(b => '<div class="rb-item" data-p="' + esc(b.path) + '" title="' + esc(b.excerpt || '') + '">'
        + highlight(b.name, '') + '</div>').join('')
    : '<div class="rb-empty">还没有其他笔记链接到这里。用 [[' + esc(tab.name) + ']] 可以建立双链。</div>';
  html += '<div class="rb-title">出链 · ' + r.links.length + '</div>';
  html += r.links.length
    ? r.links.map(b => '<div class="rb-item" data-p="' + esc(b.path) + '">' + esc(b.name) + '</div>').join('')
    : '<div class="rb-empty">没有链接出去的笔记</div>';
  box.innerHTML = html;
  box.querySelectorAll('.rb-item[data-p]').forEach(el => {
    el.onclick = () => openNote(String(el.dataset.p).replace(/\.md$/, ''));
  });
}

function renderInfo() {
  const tab = cur(); if (!tab) return;
  const text = tab.content || '';
  const meta = tab.meta || {};
  const created = meta.created || meta.date || '—';
  const tags = new Set();
  (text.match(/(?:^|\s)#([A-Za-z0-9_\u4e00-\u9fff][\w\u4e00-\u9fff\/-]*)/g) || []).forEach(m => tags.add(m.trim()));
  const fmt = ts => ts ? new Date(ts * 1000).toLocaleString('zh-CN', { hour12: false }) : '—';
  let html = '<div class="rb-title">笔记信息</div>'
    + '<div class="rb-kv"><b>路径</b><span>' + esc(tab.path) + '</span></div>'
    + '<div class="rb-kv"><b>修改</b><span>' + fmt(tab.mtime) + '</span></div>'
    + '<div class="rb-kv"><b>字数</b><span>' + countWords(text).words + '</span></div>'
    + '<div class="rb-kv"><b>字符</b><span>' + text.replace(/\s/g, '').length + '</span></div>';
  if (created !== '—') html += '<div class="rb-kv"><b>创建</b><span>' + esc(created) + '</span></div>';
  if (meta.title) html += '<div class="rb-kv"><b>标题</b><span>' + esc(meta.title) + '</span></div>';
  if (tags.size) html += '<div class="rb-kv"><b>标签</b><span>' + [...tags].join(' ') + '</span></div>';
  $('#rb-info').innerHTML = html;
}

function countWords(text) {
  const cn = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
  const en = (text.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[A-Za-z0-9_'-]+/g) || []).length;
  return { words: cn + en, cn, en };
}

function updateWordCount() {
  const tab = cur(); if (!tab) return;
  const w = countWords(tab.content);
  $('#sb-words').textContent = w.words + ' 字';
}

/* ============================ 保存 ============================ */
function setSaveState(kind, text) {
  const el = $('#sb-save');
  el.textContent = text;
  el.className = 'sb-item save-state ' + (kind === 'saving' || kind === 'unsaved' ? 'saving' : 'saved');
}

async function saveTab(tab, force = false) {
  if (!tab || (!tab.dirty && !force)) return true;
  setSaveState('saving', '保存中…');
  const payload = { path: tab.path + '.md', content: tab.content };
  if (!force) payload.baseMtime = tab.mtime;
  const r = await api('/api/save', payload).catch(() => ({ ok: false, error: '网络错误' }));
  if (r.ok) {
    tab.dirty = false;
    tab.mtime = r.mtime;
    setSaveState('saved', '已保存 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }));
    renderTabs();
    return true;
  }
  if (r.conflict) {
    setSaveState('unsaved', '保存冲突');
    const res = await showDialog({
      title: '文件已在别处被修改',
      msg: '磁盘上的内容比当前编辑器新。要覆盖磁盘内容，还是载入磁盘版本？',
      actions: [{ label: '载入磁盘版本' }, { label: '覆盖磁盘', kind: 'danger' }, { label: '取消' }],
    });
    if (res.index === 0) {
      tab.content = r.content; tab.mtime = r.mtime; tab.dirty = false;
      if (S.active === tab.path) { editor.value = tab.content; renderPreview(); updateWordCount(); }
      setSaveState('saved', '已载入磁盘版本');
      renderTabs(); renderTree();
      return true;
    }
    if (res.index === 1) { tab.mtime = r.mtime; return saveTab(tab, true); }
    return false;
  }
  setSaveState('unsaved', '保存失败');
  toast('保存失败：' + (r.error || '未知错误'));
  return false;
}

const autoSave = debounce(async () => {
  const tab = cur();
  if (tab && tab.dirty) await saveTab(tab);
}, 900);

const refreshPreviewLater = debounce(() => { renderPreview(); }, 320);

editor.addEventListener('input', () => {
  const tab = cur();
  if (!tab) return;
  tab.content = editor.value;
  tab.dirty = true;
  setSaveState('unsaved', '未保存');
  updateWordCount();
  renderTabs();
  refreshPreviewLater();
  autoSave();
});

/* ============================ 编辑器快捷键 ============================ */
function wrapSelection(before, after = before) {
  const s = editor.selectionStart, e = editor.selectionEnd;
  const v = editor.value;
  const sel = v.slice(s, e);
  editor.setRangeText(before + sel + after, s, e, 'select');
  if (!sel) editor.setSelectionRange(s + before.length, s + before.length);
  editor.dispatchEvent(new Event('input'));
}

editor.addEventListener('keydown', ev => {
  const mod = ev.ctrlKey || ev.metaKey;
  if (mod && ev.key.toLowerCase() === 's') { ev.preventDefault(); const t = cur(); if (t) saveTab(t, true); return; }
  if (mod && ev.key.toLowerCase() === 'b') { ev.preventDefault(); wrapSelection('**'); return; }
  if (mod && ev.key.toLowerCase() === 'i') { ev.preventDefault(); wrapSelection('*'); return; }
  if (mod && ev.key.toLowerCase() === 'k') { ev.preventDefault(); wrapSelection('[', '](url)'); return; }
  if (ev.key === 'Tab') {
    ev.preventDefault();
    const s = editor.selectionStart, e = editor.selectionEnd;
    if (s !== e && editor.value.slice(s, e).includes('\n')) {
      const start = editor.value.lastIndexOf('\n', s - 1) + 1;
      const block = editor.value.slice(start, e);
      const changed = ev.shiftKey
        ? block.replace(/^ {1,2}/gm, '')
        : block.replace(/^/gm, '  ');
      editor.setRangeText(changed, start, e, 'select');
      editor.dispatchEvent(new Event('input'));
    } else if (ev.shiftKey) {
      const lineStart = editor.value.lastIndexOf('\n', s - 1) + 1;
      if (editor.value.slice(lineStart, lineStart + 2) === '  ') {
        editor.setRangeText('', lineStart, lineStart + 2, 'end');
        editor.dispatchEvent(new Event('input'));
      }
    } else {
      editor.setRangeText('  ', s, e, 'end');
      editor.dispatchEvent(new Event('input'));
    }
    return;
  }
  if (ev.key === 'Enter' && !ev.shiftKey) {
    const s = editor.selectionStart;
    const lineStart = editor.value.lastIndexOf('\n', s - 1) + 1;
    const line = editor.value.slice(lineStart, s);
    const m = line.match(/^(\s*)([-*+]|\d+\.)\s+(\[[ xX]\]\s+)?/);
    if (m) {
      const indent = m[1];
      const bullet = /\d/.test(m[2]) ? (parseInt(m[2], 10) + 1) + '.' : m[2];
      const box = m[3] ? '[ ] ' : '';
      ev.preventDefault();
      const insert = '\n' + indent + bullet + ' ' + box;
      editor.setRangeText(insert, s, s, 'end');
      editor.dispatchEvent(new Event('input'));
    }
  }
});

/* ============================ 附件上传 ============================ */
function insertAtCursor(text) {
  const s = editor.selectionStart;
  editor.setRangeText(text, s, editor.selectionEnd, 'end');
  editor.dispatchEvent(new Event('input'));
}

async function uploadAndInsert(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    const r = await api('/api/upload', { name: file.name || 'image.png', data: reader.result }).catch(() => ({}));
    if (!r.ok) { toast('上传失败：' + (r.error || '')); return; }
    const isImg = /\.(png|jpe?g|gif|webp|svg)$/i.test(r.name);
    insertAtCursor(isImg ? '\n![' + r.name + '](/media/' + r.name + ')\n' : '\n[' + r.name + '](/media/' + r.name + ')\n');
    toast('已插入 ' + r.name);
  };
  reader.readAsDataURL(file);
}

editor.addEventListener('paste', ev => {
  const items = ev.clipboardData && ev.clipboardData.files;
  if (items && items.length) { ev.preventDefault(); uploadAndInsert(items[0]); }
});
editor.addEventListener('dragover', ev => { ev.preventDefault(); });
editor.addEventListener('drop', ev => {
  const f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
  if (f) { ev.preventDefault(); uploadAndInsert(f); }
});

/* ============================ 新建 / 重命名 / 删除 ============================ */
async function createNote(preset) {
  const tab = cur();
  const dir = tab ? tab.path.split('/').slice(0, -1).join('/') : '';
  const def = preset || (dir ? dir + '/未命名.md' : '未命名.md');
  const res = await showDialog({
    title: '新建笔记', msg: '输入笔记路径，可用 目录/名称 形式', input: def,
    actions: [{ label: '取消' }, { label: '创建', kind: 'primary' }],
  });
  if (res.index !== 1 || !res.value.trim()) return;
  const p = res.value.trim().replace(/^\/+/, '');
  const rel = p.endsWith('.md') ? p : p + '.md';
  const r = await api('/api/create', { path: rel }).catch(() => ({}));
  if (!r.ok) { toast('新建失败：' + (r.error || '')); return; }
  const parent = rel.split('/').slice(0, -1).join('/');
  if (parent) { S.expanded.add(parent); store.set('expanded', [...S.expanded]); }
  await loadTree();
  openNote(rel.replace(/\.md$/, ''));
}

async function createFolder() {
  const tab = cur();
  const dir = tab ? tab.path.split('/').slice(0, -1).join('/') : '';
  const res = await showDialog({
    title: '新建文件夹', msg: '文件夹用于组织笔记', input: dir ? dir + '/新文件夹' : '新文件夹',
    actions: [{ label: '取消' }, { label: '创建', kind: 'primary' }],
  });
  if (res.index !== 1 || !res.value.trim()) return;
  const r = await api('/api/mkdir', { path: res.value.trim() }).catch(() => ({}));
  if (!r.ok) { toast('创建失败'); return; }
  const parent = res.value.trim().split('/').slice(0, -1).join('/');
  if (parent) S.expanded.add(parent);
  S.expanded.add(res.value.trim());
  store.set('expanded', [...S.expanded]);
  await loadTree();
}

async function renamePath(path) {
  const res = await showDialog({
    title: '重命名', msg: '可以同时移动位置（目录/名称）', input: path,
    actions: [{ label: '取消' }, { label: '重命名', kind: 'primary' }],
  });
  if (res.index !== 1) return;
  let np = res.value.trim().replace(/^\/+/, '');
  if (!np || np === path) return;
  const isDir = !S.files.some(f => f.path === path);
  const r = await api('/api/rename', { path: isDir ? path : path + '.md', newPath: isDir ? np : (np.endsWith('.md') ? np : np + '.md') }).catch(() => ({}));
  if (!r.ok) { toast('重命名失败：' + (r.error || '')); return; }
  const newRel = isDir ? np : np.replace(/\.md$/, '');
  S.tabs.forEach(t => {
    if (t.path === path) { t.path = newRel; t.name = newRel.split('/').pop(); }
    else if (isDir && t.path.startsWith(path + '/')) {
      t.path = newRel + t.path.slice(path.length);
      t.name = t.path.split('/').pop();
    }
  });
  if (S.active && (S.active === path || (isDir && S.active.startsWith(path + '/')))) {
    S.active = S.tabs.find(t => t.path === newRel || t.path.startsWith(newRel + '/'))?.path || newRel;
  }
  await loadTree();
  renderTabs();
  if (S.active) activate(S.active);
  toast('已重命名');
}

async function deletePath(path, isDir) {
  const res = await showDialog({
    title: isDir ? '删除文件夹' : '删除笔记',
    msg: '「' + path + '」将被移入回收站，可随时恢复。',
    actions: [{ label: '取消' }, { label: '删除', kind: 'danger' }],
  });
  if (res.index !== 1) return;
  const r = await api('/api/delete', { path: isDir ? path : path + '.md' }).catch(() => ({}));
  if (!r.ok) { toast('删除失败：' + (r.error || '')); return; }
  S.tabs = S.tabs.filter(t => !(t.path === path || (isDir && t.path.startsWith(path + '/'))));
  if (!S.tabs.find(t => t.path === S.active)) {
    S.active = S.tabs.length ? S.tabs[S.tabs.length - 1].path : null;
  }
  await loadTree();
  renderTabs();
  if (S.active) activate(S.active);
  else {
    $('#empty-state').style.display = 'flex';
    editor.value = ''; preview.innerHTML = ''; $('#sb-path').textContent = '';
  }
  toast('已移入回收站');
  if ($('.panel.active')?.dataset.panelView === 'trash') loadTrash();
}

/* 右键菜单 */
function showMenu(x, y, items) {
  const menu = $('#ctx-menu');
  menu.innerHTML = '';
  items.forEach(it => {
    if (it.sep) { const d = document.createElement('div'); d.className = 'ctx-sep'; menu.appendChild(d); return; }
    const el = document.createElement('div');
    el.className = 'ctx-item';
    el.textContent = it.label;
    el.onclick = () => { hideMenu(); it.run(); };
    menu.appendChild(el);
  });
  menu.hidden = false;
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.min(x, window.innerWidth - w - 8) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - h - 8) + 'px';
}
function hideMenu() { $('#ctx-menu').hidden = true; }
document.addEventListener('click', hideMenu);
document.addEventListener('scroll', hideMenu, true);

function fileMenu(e, path) {
  showMenu(e.clientX, e.clientY, [
    { label: '在新标签打开', run: () => openNote(path) },
    { label: '重命名 / 移动', run: () => renamePath(path) },
    { label: '复制路径', run: () => { navigator.clipboard?.writeText(path + '.md'); toast('已复制路径'); } },
    { sep: true },
    { label: '删除', run: () => deletePath(path, false) },
  ]);
}
function dirMenu(e, path) {
  showMenu(e.clientX, e.clientY, [
    { label: '在此新建笔记', run: () => createNote(path + '/未命名.md') },
    { label: '新建子文件夹', run: createFolder },
    { label: '全部展开', run: () => { S.expanded.add(path); store.set('expanded', [...S.expanded]); renderTree(); } },
    { sep: true },
    { label: '重命名 / 移动', run: () => renamePath(path) },
    { label: '删除文件夹', run: () => deletePath(path, true) },
  ]);
}

/* ============================ 搜索 ============================ */
const searchLater = debounce(async q => { await runSearch(q, true); }, 260);

async function runSearch(q, fromInput) {
  q = (q || '').trim();
  S.searchQ = q;
  const input = $('#search-input');
  if (fromInput && input.value !== q) input.value = q;
  if (!q) { $('#search-results').innerHTML = ''; $('#search-meta').textContent = '输入关键词开始搜索'; return; }
  showPanel('search');
  $('#search-meta').textContent = '搜索中…';
  const r = await api('/api/search?q=' + enc(q)).catch(() => null);
  if (!r || !r.ok) { $('#search-meta').textContent = '搜索失败'; return; }
  const res = r.results || [];
  const total = res.reduce((a, x) => a + x.hits.length, 0);
  $('#search-meta').textContent = res.length ? res.length + ' 个文件 · ' + total + ' 处匹配' : '没有匹配结果';
  const box = $('#search-results');
  box.innerHTML = res.map(f => {
    const hits = f.hits.map(h =>
      '<div class="sr-hit" data-p="' + esc(f.path) + '" data-l="' + h.line + '">'
      + '<span class="sr-ln">' + h.line + '</span>' + highlight(h.text, q) + '</div>').join('');
    return '<div class="sr-file"><div class="sr-file-head" data-p="' + esc(f.path) + '">'
      + '<span class="nm sr-name">' + highlight(f.name, q) + '</span>'
      + '<span class="sr-cnt">' + f.hits.length + '</span></div>' + hits + '</div>';
  }).join('') || '<div class="tree-empty">没有匹配</div>';
  box.querySelectorAll('[data-p]').forEach(el => {
    el.onclick = () => openNote(el.dataset.p.replace(/\.md$/, ''), { line: +el.dataset.l || 0 });
  });
}

/* ============================ 标签 / 回收站 ============================ */
async function loadTags() {
  const r = await api('/api/tags').catch(() => null);
  const box = $('#tag-list');
  if (!r || !r.ok) { box.innerHTML = '<div class="tree-empty">标签不可用</div>'; return; }
  box.innerHTML = r.tags.length
    ? r.tags.map(t => '<span class="tag-chip" data-t="' + esc(t.tag) + '">#' + esc(t.tag)
        + ' <span class="n">' + t.count + '</span></span>').join('')
    : '<div class="tree-empty">还没有 #标签</div>';
  box.querySelectorAll('.tag-chip').forEach(c => {
    c.onclick = () => runSearch('#' + c.dataset.t);
  });
}

async function loadTrash() {
  const r = await api('/api/trash').catch(() => null);
  const box = $('#trash-list');
  if (!r || !r.ok) { box.innerHTML = '<div class="tree-empty">回收站不可用</div>'; return; }
  if (!r.items.length) { box.innerHTML = '<div class="tree-empty">回收站是空的</div>'; return; }
  box.innerHTML = r.items.map(it =>
    '<div class="trash-item"><div class="info"><div class="nm">' + esc(it.name) + '</div>'
    + '<div class="meta">' + esc(it.orig) + ' · ' + esc(it.deleted.slice(0, 8)) + '</div></div>'
    + '<button class="mini-btn" data-id="' + esc(it.id) + '">恢复</button></div>').join('');
  box.querySelectorAll('.mini-btn').forEach(b => {
    b.onclick = async () => {
      const res = await api('/api/restore', { id: b.dataset.id }).catch(() => ({}));
      if (!res.ok) { toast('恢复失败'); return; }
      toast('已恢复到 ' + res.path);
      await loadTree();
      loadTrash();
    };
  });
}

/* ============================ 侧栏面板 ============================ */
function showPanel(name, open = true) {
  document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.dataset.panelView === name));
  $$('.rib-btn[data-panel]').forEach(b => b.classList.toggle('active', b.dataset.panel === name));
  if (window.innerWidth <= 860 && open) toggleSidebar(true);
  if (name === 'tags') loadTags();
  if (name === 'trash') loadTrash();
  if (name === 'search') $('#search-input').focus();
}

/* ============================ 命令面板 ============================ */
function fuzzy(str, q) {
  str = str.toLowerCase(); q = q.toLowerCase();
  if (!q) return 1;
  let i = 0, score = 0;
  for (const ch of q) {
    const j = str.indexOf(ch, i);
    if (j < 0) return -1;
    score += (j === i ? 3 : 1) + (j === 0 || str[j - 1] === '/' || str[j - 1] === ' ' ? 4 : 0);
    i = j + 1;
  }
  if (str.startsWith(q)) score += 20;
  if (str.endsWith(q)) score += 6;
  return score;
}

const COMMANDS = [
  { id: 'new', name: '新建笔记', hint: 'Ctrl+N', icon: ICON.note, run: () => createNote() },
  { id: 'folder', name: '新建文件夹', hint: '', icon: ICON.folder, run: createFolder },
  { id: 'graph', name: '打开关系图谱', hint: '', icon: ICON.link, run: () => openGraph() },
  { id: 'search', name: '全文搜索', hint: 'Ctrl+Shift+F', icon: ICON.cmd, run: () => showPanel('search') },
  { id: 'theme', name: '切换深色 / 浅色主题', hint: '', icon: ICON.cmd, run: toggleTheme },
  { id: 'mode', name: '切换编辑 / 阅读视图', hint: 'Ctrl+E', icon: ICON.cmd, run: cycleMode },
  { id: 'trash', name: '打开回收站', hint: '', icon: ICON.cmd, run: () => showPanel('trash') },
  { id: 'logout', name: '退出登录', hint: '', icon: ICON.cmd, run: logout },
];

function openPalette(kind = 'all') {
  S.palette.kind = kind;
  $('#palette-modal').hidden = false;
  const inp = $('#palette-input');
  inp.value = '';
  inp.placeholder = kind === 'files' ? '打开笔记…' : '打开笔记，或输入命令…';
  renderPalette('');
  setTimeout(() => inp.focus(), 20);
}
function closePalette() { $('#palette-modal').hidden = true; }

function renderPalette(q) {
  const items = [];
  if (S.palette.kind !== 'files') {
    COMMANDS.forEach(c => {
      const sc = fuzzy(c.name, q);
      if (sc > 0) items.push({ type: 'cmd', score: sc + 40, label: c.name, hint: c.hint, icon: c.icon, run: c.run });
    });
  }
  S.files.forEach(f => {
    const sc = Math.max(fuzzy(f.name, q), fuzzy(f.path, q) - 2);
    if (sc > 0) items.push({ type: 'file', score: sc, label: f.name, hint: f.dir, path: f.path });
  });
  items.sort((a, b) => b.score - a.score);
  const list = items.slice(0, 40);
  S.palette.items = list;
  S.palette.idx = 0;
  const box = $('#palette-list');
  box.innerHTML = list.length ? '' : '<div class="palette-empty">没有匹配项</div>';
  list.forEach((it, i) => {
    const el = document.createElement('div');
    el.className = 'palette-item' + (i === 0 ? ' sel' : '');
    el.innerHTML = '<span class="p-ico">' + (it.icon || ICON.file) + '</span>'
      + '<span class="p-name">' + highlight(it.label, q) + '</span>'
      + (it.hint ? '<span class="p-dir">' + esc(it.hint) + '</span>' : '');
    el.onclick = () => runPaletteItem(it);
    el.onmouseenter = () => selectPalette(i);
    box.appendChild(el);
  });
}
function selectPalette(i) {
  const els = $$('#palette-list .palette-item');
  if (!els.length) return;
  S.palette.idx = Math.max(0, Math.min(i, els.length - 1));
  els.forEach((e, k) => e.classList.toggle('sel', k === S.palette.idx));
  els[S.palette.idx].scrollIntoView({ block: 'nearest' });
}
function runPaletteItem(it) {
  closePalette();
  if (!it) return;
  if (it.type === 'cmd') it.run();
  else openNote(it.path);
}

$('#palette-input').addEventListener('input', e => renderPalette(e.target.value.trim()));
$('#palette-input').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown') { e.preventDefault(); selectPalette(S.palette.idx + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); selectPalette(S.palette.idx - 1); }
  else if (e.key === 'Enter') { e.preventDefault(); runPaletteItem(S.palette.items[S.palette.idx]); }
  else if (e.key === 'Escape') closePalette();
});
$('#palette-modal').addEventListener('click', e => { if (e.target.dataset.close) closePalette(); });

/* ============================ 图谱 ============================ */
const Graph = {
  nodes: [], links: [], raf: 0, alpha: 1, scale: 1, tx: 0, ty: 0,
  drag: null, hover: null, panning: null, filter: '', running: false,
};

async function openGraph() {
  $('#graph-modal').hidden = false;
  const canvas = $('#graph-canvas');
  if (!S.graphData) {
    const r = await api('/api/graph').catch(() => null);
    if (!r || !r.ok) { toast('图谱数据加载失败'); return; }
    S.graphData = r;
  }
  initGraph();
  resizeCanvas();
  Graph.alpha = 1;
  startGraph();
}
function closeGraph() {
  $('#graph-modal').hidden = true;
  cancelAnimationFrame(Graph.raf);
  Graph.running = false;
}

function initGraph() {
  const W = $('#graph-canvas').clientWidth || window.innerWidth;
  const H = $('#graph-canvas').clientHeight || window.innerHeight;
  const src = S.graphData;
  const nodes = src.nodes.map((n, i) => {
    const a = (i / src.nodes.length) * Math.PI * 2;
    const R = Math.min(W, H) * 0.34;
    return { ...n, x: W / 2 + Math.cos(a) * R * (0.55 + Math.random() * 0.45),
             y: H / 2 + Math.sin(a) * R * (0.55 + Math.random() * 0.45), vx: 0, vy: 0 };
  });
  const map = new Map(nodes.map(n => [n.id, n]));
  const links = src.links.filter(l => map.has(l.s) && map.has(l.t))
    .map(l => ({ a: map.get(l.s), b: map.get(l.t) }));
  Graph.nodes = nodes; Graph.links = links; Graph.scale = 1; Graph.tx = 0; Graph.ty = 0;
  Graph.fitted = false;
  $('#graph-stat').textContent = nodes.length + ' 篇 · ' + links.length + ' 条链接';
}

function simStep() {
  const nodes = Graph.nodes, links = Graph.links;
  const W = $('#graph-canvas').clientWidth, H = $('#graph-canvas').clientHeight;
  const cx = W / 2, cy = H / 2;
  const alpha = Graph.alpha;
  const REP = 2600;
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i];
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j];
      let dx = b.x - a.x, dy = b.y - a.y;
      let d2 = dx * dx + dy * dy;
      if (d2 < 1) { d2 = 1; dx = Math.random() - 0.5; dy = Math.random() - 0.5; }
      if (d2 > 90000) continue;
      const f = (REP / d2) * alpha;
      const d = Math.sqrt(d2);
      const fx = (dx / d) * f, fy = (dy / d) * f;
      a.vx -= fx; a.vy -= fy; b.vx += fx; b.vy += fy;
    }
    a.vx += (cx - a.x) * 0.0022 * alpha;
    a.vy += (cy - a.y) * 0.0022 * alpha;
  }
  for (const l of links) {
    const dx = l.b.x - l.a.x, dy = l.b.y - l.a.y;
    const d = Math.hypot(dx, dy) || 1;
    const f = (d - 70) * 0.012 * alpha;
    const fx = (dx / d) * f, fy = (dy / d) * f;
    l.a.vx += fx; l.a.vy += fy; l.b.vx -= fx; l.b.vy -= fy;
  }
  const damp = 0.86;
  for (const n of nodes) {
    if (Graph.drag === n) { n.vx = 0; n.vy = 0; continue; }
    n.vx *= damp; n.vy *= damp;
    const sp = Math.hypot(n.vx, n.vy);
    if (sp > 12) { n.vx = n.vx / sp * 12; n.vy = n.vy / sp * 12; }
    n.x += n.vx; n.y += n.vy;
  }
  Graph.alpha = Math.max(0.02, Graph.alpha * 0.994);
}

const DIR_HUES = {};
function hueOf(dir) {
  if (dir in DIR_HUES) return DIR_HUES[dir];
  let h = 0;
  for (let i = 0; i < dir.length; i++) h = (h * 31 + dir.charCodeAt(i)) % 360;
  DIR_HUES[dir] = h;
  return h;
}

function drawGraph() {
  const canvas = $('#graph-canvas');
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  if (canvas.width !== Math.floor(W * dpr)) {
    canvas.width = Math.floor(W * dpr); canvas.height = Math.floor(H * dpr);
  }
  const dark = document.documentElement.dataset.theme === 'dark';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.save();
  ctx.translate(Graph.tx, Graph.ty);
  ctx.scale(Graph.scale, Graph.scale);

  const q = Graph.filter.toLowerCase();
  const isMatch = n => !q || (n.name + ' ' + n.dir).toLowerCase().includes(q);
  const hover = Graph.hover;
  const neighbors = new Set();
  if (hover) {
    neighbors.add(hover.id);
    Graph.links.forEach(l => {
      if (l.a === hover) neighbors.add(l.b.id);
      if (l.b === hover) neighbors.add(l.a.id);
    });
  }

  // 边
  for (const l of Graph.links) {
    const active = !hover || (neighbors.has(l.a.id) && neighbors.has(l.b.id));
    const base = dark ? 'rgba(255,255,255,' : 'rgba(0,0,0,';
    ctx.strokeStyle = base + (active ? (hover ? 0.32 : 0.14) : 0.04) + ')';
    ctx.lineWidth = (hover && active ? 1.3 : 0.9) / Graph.scale;
    ctx.beginPath();
    ctx.moveTo(l.a.x, l.a.y); ctx.lineTo(l.b.x, l.b.y);
    ctx.stroke();
  }
  // 点
  for (const n of Graph.nodes) {
    const match = isMatch(n);
    const r = (3 + Math.min(6, Math.sqrt(n.deg) * 1.6));
    const dim = !match || (hover && !neighbors.has(n.id));
    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
    const hue = hueOf(n.dir || '');
    ctx.fillStyle = `hsla(${hue}, ${dark ? 70 : 65}%, ${dark ? 62 : 48}%, ${dim ? 0.16 : 0.92})`;
    ctx.fill();
    if (Graph.hover === n) {
      ctx.strokeStyle = dark ? '#fff' : '#000';
      ctx.lineWidth = 1.6 / Graph.scale;
      ctx.stroke();
    }
  }
  // 标签
  const zoomed = Graph.scale >= 1.6;
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.font = `${11 / Graph.scale}px -apple-system, "PingFang SC", sans-serif`;
  for (const n of Graph.nodes) {
    const match = isMatch(n);
    const show = Graph.filter ? match : (n.deg >= 8 || Graph.hover === n || neighbors.has(n.id) || (zoomed && n.deg >= 2));
    if (!show) continue;
    ctx.fillStyle = dark ? `rgba(230,230,230,${match ? 0.9 : 0.2})` : `rgba(40,40,45,${match ? 0.85 : 0.2})`;
    const text = n.name.length > 14 ? n.name.slice(0, 13) + '…' : n.name;
    ctx.fillText(text, n.x, n.y + 7 + Math.min(6, Math.sqrt(n.deg) * 1.6));
  }
  ctx.restore();
}

function fitGraph() {
  const c = $('#graph-canvas');
  const W = c.clientWidth, H = c.clientHeight;
  if (!Graph.nodes.length) return;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const n of Graph.nodes) {
    minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x);
    minY = Math.min(minY, n.y); maxY = Math.max(maxY, n.y);
  }
  const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY);
  Graph.scale = Math.max(0.25, Math.min(2, Math.min(W / bw, H / bh) * 0.84));
  Graph.tx = W / 2 - ((minX + maxX) / 2) * Graph.scale;
  Graph.ty = H / 2 - ((minY + maxY) / 2) * Graph.scale;
}

function startGraph() {
  if (Graph.running) return;
  Graph.running = true;
  const loop = () => {
    if ($('#graph-modal').hidden) { Graph.running = false; return; }
    if (Graph.alpha > 0.03) { simStep(); }
    if (!Graph.fitted && Graph.alpha < 0.06) { Graph.fitted = true; fitGraph(); }
    else if (!Graph.drag && !Graph.hover) {
      drawGraph(); Graph.running = false; return;
    }
    drawGraph();
    Graph.raf = requestAnimationFrame(loop);
  };
  Graph.raf = requestAnimationFrame(loop);
}

function resizeCanvas() {
  const c = $('#graph-canvas');
  const dpr = window.devicePixelRatio || 1;
  c.width = Math.floor(c.clientWidth * dpr);
  c.height = Math.floor(c.clientHeight * dpr);
  drawGraph();
}

function graphPos(ev) {
  const c = $('#graph-canvas');
  const rect = c.getBoundingClientRect();
  const x = (ev.clientX - rect.left - Graph.tx) / Graph.scale;
  const y = (ev.clientY - rect.top - Graph.ty) / Graph.scale;
  return { x, y };
}
function pickNode(p) {
  let best = null, bd = 18 / Graph.scale;
  for (const n of Graph.nodes) {
    const d = Math.hypot(n.x - p.x, n.y - p.y);
    const r = 3 + Math.min(6, Math.sqrt(n.deg) * 1.6);
    if (d < Math.max(bd, r + 4)) { if (!best || d < bd) { best = n; bd = d; } }
  }
  return best;
}

$('#graph-canvas').addEventListener('mousedown', ev => {
  const p = graphPos(ev);
  const n = pickNode(p);
  if (n) { Graph.drag = n; n._ox = n.x - p.x; n._oy = n.y - p.y; n._moved = false; }
  else { Graph.panning = { x: ev.clientX - Graph.tx, y: ev.clientY - Graph.ty }; }
  $('#graph-canvas').classList.add('dragging');
  Graph.alpha = Math.max(Graph.alpha, 0.04);
  startGraph();
});
window.addEventListener('mousemove', ev => {
  if ($('#graph-modal').hidden) return;
  if (Graph.drag) {
    const p = graphPos(ev);
    if (Math.hypot(Graph.drag.x - (p.x + Graph.drag._ox), Graph.drag.y - (p.y + Graph.drag._oy)) > 2) Graph.drag._moved = true;
    Graph.drag.x = p.x + Graph.drag._ox;
    Graph.drag.y = p.y + Graph.drag._oy;
    Graph.alpha = Math.max(Graph.alpha, 0.05);
    startGraph();
    return;
  }
  if (Graph.panning) {
    Graph.tx = ev.clientX - Graph.panning.x;
    Graph.ty = ev.clientY - Graph.panning.y;
    drawGraph();
    return;
  }
  const p = graphPos(ev);
  const n = pickNode(p);
  if (n !== Graph.hover) {
    Graph.hover = n;
    if (n) { Graph.alpha = Math.max(Graph.alpha, 0.02); }
    startGraph();
  }
});
window.addEventListener('mouseup', () => {
  if (Graph.drag && !Graph.drag._moved) {
    const p = Graph.drag; Graph.drag = null;
    closeGraph();
    openNote(p.id);
    return;
  }
  Graph.drag = null;
  Graph.panning = null;
  $('#graph-canvas').classList.remove('dragging');
});
$('#graph-canvas').addEventListener('wheel', ev => {
  ev.preventDefault();
  const c = $('#graph-canvas').getBoundingClientRect();
  const mx = ev.clientX - c.left, my = ev.clientY - c.top;
  const old = Graph.scale;
  Graph.scale = Math.min(4, Math.max(0.25, Graph.scale * (ev.deltaY < 0 ? 1.12 : 0.89)));
  Graph.tx = mx - (mx - Graph.tx) * (Graph.scale / old);
  Graph.ty = my - (my - Graph.ty) * (Graph.scale / old);
  drawGraph();
}, { passive: false });
$('#graph-filter').addEventListener('input', e => { Graph.filter = e.target.value.trim(); drawGraph(); });
$('#graph-close').onclick = closeGraph;
$('#graph-modal').addEventListener('keydown', e => { if (e.key === 'Escape') closeGraph(); });

/* ============================ 全局事件绑定 ============================ */
$$('.rib-btn[data-panel]').forEach(b => { b.onclick = () => showPanel(b.dataset.panel); });
$$('.mobile-panels button').forEach(b => {
  b.onclick = () => {
    const name = b.dataset.mpanel;
    if (name === 'graph') { toggleSidebar(false); openGraph(); return; }
    showPanel(name);
    $$('.mobile-panels button').forEach(x => x.classList.toggle('active', x === b));
  };
});
$('#rib-graph').onclick = openGraph;
$('#rib-new').onclick = () => createNote();
$('#rib-theme').onclick = toggleTheme;
$('#rib-logout').onclick = logout;

function logout() {
  showDialog({ title: '退出登录', msg: '确定要退出当前账号吗？', actions: [{ label: '取消' }, { label: '退出', kind: 'danger' }] })
    .then(async r => {
      if (r.index !== 1) return;
      await api('/api/logout', {});
      location.href = '/login';
    });
}

$('#btn-new-note').onclick = () => createNote();
$('#btn-new-folder').onclick = createFolder;
$('#btn-expand').onclick = () => {
  (function all(ns) { ns.forEach(n => { if (n.type === 'dir') { S.expanded.add(n.path); all(n.children || []); } }); })(S.tree);
  store.set('expanded', [...S.expanded]); renderTree();
};
$('#btn-collapse-all').onclick = () => { S.expanded.clear(); store.set('expanded', []); renderTree(); };
$('#btn-sort').onclick = () => {
  S.sort = S.sort === 'name' ? 'mtime' : 'name';
  store.set('sort', S.sort);
  toast(S.sort === 'name' ? '按名称排序' : '按修改时间排序');
  renderTree();
};
$('#tree-filter').addEventListener('input', e => { S.filter = e.target.value.trim(); renderTree(); });
$('#sidebar-collapse').onclick = () => toggleSidebar(false);
$('#tab-menu').onclick = () => toggleSidebar();
$('#btn-quickopen').onclick = () => openPalette();
$('#btn-mode').onclick = cycleMode;
$('#btn-rightbar').onclick = () => toggleRightbar();
$('#btn-more').onclick = e => {
  const r = e.currentTarget.getBoundingClientRect();
  showMenu(r.right - 170, r.bottom + 6, [
    { label: '关系图谱', run: openGraph },
    { label: '新建笔记', run: () => createNote() },
    { label: '切换主题', run: toggleTheme },
    { sep: true },
    { label: '重命名当前笔记', run: () => { const t = cur(); if (t) renamePath(t.path); } },
    { label: '删除当前笔记', run: () => { const t = cur(); if (t) deletePath(t.path, false); } },
    { label: '重新载入', run: () => S.active && reloadActive() },
  ]);
};
$('#empty-new').onclick = () => createNote();
$('#empty-graph').onclick = openGraph;
$$('.sb-btn[data-mode]').forEach(b => { b.onclick = () => setMode(b.dataset.mode); });
$$('.rb-tab').forEach(b => {
  b.onclick = () => {
    S.rb = b.dataset.rb; store.set('rb', S.rb);
    $$('.rb-tab').forEach(x => x.classList.toggle('active', x === b));
    ['outline', 'links', 'info'].forEach(k => { $('#rb-' + k).hidden = k !== S.rb; });
  };
});
$('#search-input').addEventListener('input', e => searchLater(e.target.value));
$('#search-input').addEventListener('keydown', e => { if (e.key === 'Enter') runSearch(e.target.value); });
$('#mobile-overlay').onclick = () => {
  S.mobileOpen = false;
  $('#app').classList.remove('mobile-sidebar');
  $('#app').classList.remove('force-rightbar');
  $('#mobile-overlay').hidden = true;
};

async function reloadActive() {
  const tab = cur(); if (!tab) return;
  const r = await api('/api/file?p=' + enc(tab.path + '.md')).catch(() => null);
  if (!r || !r.ok) return;
  tab.content = r.content; tab.mtime = r.mtime; tab.dirty = false;
  editor.value = r.content;
  activate(tab.path);
  toast('已重新载入');
}

/* 键盘快捷键 */
document.addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey;
  const inPalette = !$('#palette-modal').hidden;
  if (e.key === 'Escape') {
    if (inPalette) return closePalette();
    if (!$('#graph-modal').hidden) return closeGraph();
    if (!$('#dialog-modal').hidden) return closeDialog({ index: -1, value: null });
    hideMenu();
    return;
  }
  if (!mod) return;
  const k = e.key.toLowerCase();
  if (k === 'p') { e.preventDefault(); openPalette(); }
  else if (k === 'f' && e.shiftKey) { e.preventDefault(); showPanel('search'); }
  else if (k === 'e' && e.shiftKey) { e.preventDefault(); showPanel('files'); }
  else if (k === 'e') { e.preventDefault(); cycleMode(); }
  else if (k === 'n' && !e.shiftKey) { e.preventDefault(); createNote(); }
  else if (k === 'w') { e.preventDefault(); if (S.active) closeTab(S.active); }
  else if (k === 's') { e.preventDefault(); const t = cur(); if (t) saveTab(t, true); }
});

window.addEventListener('resize', debounce(() => {
  setMode(S.mode);
}, 200));

window.addEventListener('beforeunload', () => {
  const tab = cur();
  if (tab && tab.dirty) {
    try {
      navigator.sendBeacon?.('/api/save', new Blob([JSON.stringify({ path: tab.path + '.md', content: tab.content })],
        { type: 'application/json' }));
    } catch (e) {}
  }
});

window.addEventListener('hashchange', () => {
  const m = location.hash.match(/^#\/note\/(.+)$/);
  if (!m) return;
  const p = decodeURIComponent(m[1]);
  if (p !== S.active) openNote(p);
});

/* ============================ 启动 ============================ */
(async function init() {
  const params = new URLSearchParams(location.search);
  const qTheme = params.get('theme');
  if (qTheme === 'dark' || qTheme === 'light') applyTheme(qTheme);
  else applyTheme(S.theme);
  const qMode = params.get('mode');
  setMode(['source', 'split', 'read'].includes(qMode) ? qMode : S.mode);
  $('#rb-' + S.rb).hidden = false;
  $$('.rb-tab').forEach(b => b.classList.toggle('active', b.dataset.rb === S.rb));
  if (window.innerWidth <= 860) {
    $('#app').classList.add('no-sidebar');
  }
  const me = await api('/api/me').catch(() => ({}));
  if (me.user) $('#sb-user').textContent = me.user;
  await loadTree();

  // 深链：?p=旧格式、#/note/路径、?graph=1
  const legacy = params.get('p');
  const m = location.hash.match(/^#\/note\/(.+)$/);
  const target = legacy || (m ? decodeURIComponent(m[1]) : null);
  if (target) openNote(target);
  else if (S.files.length) {
    const start = S.files.find(f => f.path === 'start');
    if (start) openNote(start.path);
  }
  showPanel(params.get('panel') || 'files', false);
  if (params.get('graph') === '1') openGraph();
})();

})();
