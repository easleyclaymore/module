/* 版权所有 (c) 2026 easleyclaymore */
// ============================================================
// 状态子页：活动连接 / 运行日志 / 实时规则（入口在配置组）
// ============================================================
import { h, card, note, cmdline, uiToast, copyText, renderKeepScroll, openChildSheet, openSheet, setSheetFooter } from './core.js';
import { controller, getConnections, getConfigs, patchLogLevel, putProxy, closeGroupConnections, localizeError } from './mihomo-api.js';

let pollTimer = null;
let logsInteractCtl = null;
function stopPoll() { if (pollTimer) { clearTimeout(pollTimer); clearInterval(pollTimer); pollTimer = 0; } }

// 错误摘要：localizeError 只给中文分类，这里补上原始 message / HTTP 状态，便于首次读取失败时定位。
function errSummary(e) {
  const msg = String((e && e.message) || e || '').trim();
  const status = e && e.status;
  const base = localizeError(e);
  if (!msg) return base;
  return status ? `${base}（HTTP ${status} · ${msg}）` : `${base}（${msg}）`;
}

function fmtBytes(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < units.length - 1);
  return n.toFixed(n >= 100 ? 0 : 1) + ' ' + units[i];
}

function ago(ts) {
  const t = typeof ts === 'string' ? Date.parse(ts) : Number(ts);
  if (!t || isNaN(t)) return '';
  const s = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (s < 5) return '几秒前';
  if (s < 60) return s + ' 秒前';
  const m = Math.floor(s / 60);
  if (m < 60) return m + ' 分钟前';
  const h = Math.floor(m / 60);
  return h + ' 小时前';
}

// ---------------- 活动连接 ----------------
function connMeta(c) {
  const m = c.metadata || {};
  const host = m.host || m.destinationIP || '';
  return {
    m, host,
    port: m.destinationPort || '',
    net: (m.network || '').toLowerCase(),
    type: m.type || '',
    chains: Array.isArray(c.chains) ? c.chains : [],
    up: Number(c.upload) || 0,
    down: Number(c.download) || 0,
    start: c.start,
    rule: c.rule || m.rule || '',
    inbound: m.inboundUser || m.inboundName || '',
    dstIP: m.destinationIP || '',
    srcIP: m.sourceIP || '',
    srcPort: m.sourcePort || '',
    process: m.process || '',
  };
}

function detailRow(k, v) {
  return h('div', { class: 'detail-row' },
    h('span', { class: 'detail-k', text: k }),
    h('span', { class: 'detail-v', text: v || '—' }));
}

function openConnDetail(c) {
  const meta = connMeta(c);
  let tab = 'overview';

  const ov = h('div', { class: 'detail-body' },
    h('div', { class: 'detail-group' },
      detailRow('ID', String(c.id || '')),
      detailRow('类型', [meta.type, meta.net].filter(Boolean).join(' | ')),
      detailRow('连接时间', ago(meta.start)),
      detailRow('规则', meta.rule),
      detailRow('入站用户', meta.inbound)),
    h('div', { class: 'detail-group' },
      detailRow('源 IP', meta.srcIP),
      detailRow('源端口', meta.srcPort),
      detailRow('主机', meta.port ? `${meta.host}:${meta.port}` : meta.host),
      detailRow('解析地址', meta.dstIP),
      detailRow('解析类型', meta.dstIP.includes(':') ? 'IPv6' : 'IPv4'),
      detailRow('进程', meta.process)),
    h('div', { class: 'detail-group' },
      detailRow('下载', fmtBytes(meta.down)),
      detailRow('上传', fmtBytes(meta.up))));

  const raw = h('pre', { class: 'logbox detail-raw', hidden: true, text: JSON.stringify(c, null, 2) });
  const proxy = h('div', { class: 'detail-body', hidden: true },
    meta.chains.length
      ? meta.chains.map((x, i) => h('div', { class: 'detail-chain' },
          h('span', { class: 'detail-chain-no', text: String(i + 1) }), x))
      : [note('直连，无代理链路')]);

  const tabs = ['overview', 'raw', 'proxy'];
  const labels = { overview: '概览', raw: '原始数据', proxy: '代理' };
  const tabBtns = {};
  const tabBar = h('div', { class: 'detail-tabs' },
    tabs.map(t => {
      const b = h('button', {
        class: `btn sm detail-tab ${t === tab ? 'pri' : ''}`,
        onclick: () => { tab = t; syncTab(); },
      }, labels[t]);
      tabBtns[t] = b;
      return b;
    }));
  function syncTab() {
    ov.hidden = tab !== 'overview';
    raw.hidden = tab !== 'raw';
    proxy.hidden = tab !== 'proxy';
    tabs.forEach(t => tabBtns[t].className = `btn sm detail-tab ${t === tab ? 'pri' : ''}`);
  }

  const close = openChildSheet('连接详情', tabBar, ov, raw, proxy);
  setSheetFooter(
    h('button', { class: 'btn', style: 'flex:1', text: '复制原始数据', onclick: async () => {
      const ok = await copyText(JSON.stringify(c, null, 2));
      uiToast(ok ? '已复制原始数据' : '复制失败，请长按手动选择', 1800);
    } }),
    h('button', { class: 'btn pri', style: 'flex:1', text: '关闭', onclick: close }),
  );
}

export function renderConnections(el) {
  renderKeepScroll(() => {
    stopPoll();
    el.innerHTML = '';
    let conns = [];
    let prev = new Map();       // id → { up, down, at }，算实时速率
    let paused = false;
    let viewTab = 'active';     // active / all
    let sortBy = 'traffic';
    let sortDir = 'desc';
    let filterSel = 'all';
    let query = '';
    let loadedOnce = false;   // 是否已成功取到过一次数据：失败时据此决定保留旧列表还是报错
    let retryDelay = 3000;    // 首次读取失败后缩短重试间隔，成功后恢复常规轮询
    // 内存留痕：出现过的连接在前端累积一份历史，「全部」可看到已断开条目；不落盘、不跨重启。
    const history = new Map();  // key -> { rec, online, lastSeen }
    const HISTORY_CAP = 200;

    function connKey(c) {
      if (c && c.id != null) return 'id:' + c.id;
      const m = connMeta(c);
      return 'k:' + [m.host, m.dstIP, m.chains.join('>')].join('|');
    }

    const list = h('div', { class: 'conn-list' });

    const activeBtn = h('button', { text: '活跃', onclick: () => { viewTab = 'active'; syncTabs(); paint(); } });
    const allBtn = h('button', { text: '全部', onclick: () => { viewTab = 'all'; syncTabs(); paint(); } });
    function syncTabs() {
      activeBtn.classList.toggle('on', viewTab === 'active');
      allBtn.classList.toggle('on', viewTab === 'all');
      const closedCount = [...history.values()].filter(h => !h.online).length;
      allBtn.textContent = `全部 ${conns.length + closedCount}`;
    }
    syncTabs();

    const sortSel = h('select', { class: 'conn-filter-select', onchange: () => { sortBy = sortSel.value; paint(); } },
      h('option', { value: 'traffic', text: '按流量' }),
      h('option', { value: 'time', text: '按连接时间' }),
      h('option', { value: 'host', text: '按主机' }));
    const dirBtn = h('button', { class: 'btn sm', title: '切换升降序', onclick: () => { sortDir = sortDir === 'desc' ? 'asc' : 'desc'; paint(); } }, '⇅');
    const netSel = h('select', { class: 'conn-filter-select', onchange: () => { filterSel = netSel.value; paint(); } },
      h('option', { value: 'all', text: '全部协议' }),
      h('option', { value: 'tcp', text: 'TCP' }),
      h('option', { value: 'udp', text: 'UDP' }));
    const search = h('input', { type: 'text', class: 'log-search', placeholder: '搜索 | Regex', oninput: () => { query = search.value.trim(); paint(); } });

    const pauseBtn = h('button', { class: 'btn sm', onclick: () => {
      paused = !paused;
      pauseBtn.textContent = paused ? '继续' : '暂停';
      pauseBtn.className = `btn sm ${paused ? 'pri' : ''}`;
      if (!paused) load(true);
    } });
    function syncPause() { pauseBtn.textContent = paused ? '继续' : '暂停'; }
    syncPause();
    const closeAllBtn = h('button', { class: 'btn sm', text: '断开全部', onclick: closeAll });

    const seg = h('div', { class: 'seg' }, activeBtn, allBtn);
    const toolRow = h('div', { class: 'log-toolbar' }, seg, h('span', { class: 'flex-spacer' }), pauseBtn, closeAllBtn);
    const filterRow = h('div', { class: 'conn-filter-row' }, sortSel, dirBtn, netSel, search);
    el.append(card(toolRow, filterRow, list));

    // 「活跃」只看当前在线快照；「全部」含当前在线 + 内存历史里已断开的条目。
    function sourceList() {
      if (viewTab === 'active') return conns;
      const openKeys = new Set(conns.map(connKey));
      const closed = [...history.values()]
        .filter(h => !h.online && h.rec && !openKeys.has(connKey(h.rec)))
        .map(h => { h.rec._closed = true; return h.rec; });
      conns.forEach(c => { c._closed = false; });
      return [...conns, ...closed];
    }

    function visible() {
      let arr = sourceList().filter(c => {
        const meta = connMeta(c);
        if (!c._closed && viewTab === 'active' && meta.down + meta.up === 0 && (c._rate.downRate + c._rate.upRate) === 0) return false;
        if (filterSel !== 'all' && meta.net !== filterSel) return false;
        if (query) {
          const hay = [meta.host, meta.dstIP, meta.chains.join(' '), meta.srcIP].join(' ').toLowerCase();
          let ok;
          try { ok = new RegExp(query, 'i').test(hay); } catch (e) { ok = hay.includes(query.toLowerCase()); }
          if (!ok) return false;
        }
        return true;
      });
      arr.sort((a, b) => {
        const ma = connMeta(a), mb = connMeta(b);
        let r = 0;
        if (sortBy === 'time') r = (Number(b.start) || 0) - (Number(a.start) || 0);
        else if (sortBy === 'traffic') r = (mb.down + mb.up) - (ma.down + ma.up);
        else r = ma.host.localeCompare(mb.host);
        return sortDir === 'asc' ? -r : r;
      });
      return arr;
    }

    function connCard(c) {
      const meta = connMeta(c);
      const rate = c._rate || { upRate: 0, downRate: 0 };
      const closed = !!c._closed;
      const chainText = meta.chains.length ? meta.chains.join(' → ') : '直连';
      const closeBtn = h('button', {
        class: 'btn sm conn-close', title: '断开此连接', 'aria-label': '断开此连接',
        onclick: async (ev) => {
          ev.stopPropagation();
          try {
            await controller.request('DELETE', '/connections/' + encodeURIComponent(String(c.id)));
            load(true);
          } catch (e) { uiToast('断开失败：' + localizeError(e), 1800); }
        },
      }, '×');
      const rateText = closed ? '已断开' : `↓ ${fmtBytes(rate.downRate)}/s`;
      return h('div', { class: closed ? 'conn-card conn-closed' : 'conn-card', onclick: () => openConnDetail(c) },
        h('div', { class: 'conn-top' },
          h('span', { class: 'conn-host', text: meta.port ? `${meta.host}:${meta.port}` : meta.host }),
          h('span', { class: 'conn-time', text: closed ? '已断开' : ago(meta.start) })),
        h('div', { class: 'conn-mid' },
          h('span', { text: [meta.type, meta.net].filter(Boolean).join(' | ') }),
          h('span', { class: 'conn-bytes', text: `↓ ${fmtBytes(meta.down)}　↑ ${fmtBytes(meta.up)}` })),
        h('div', { class: 'conn-bot' },
          h('span', { class: 'conn-chain', text: chainText }),
          h('span', { class: 'conn-rate', text: rateText }),
          closed ? null : closeBtn));
    }

    function paint() {
      list.innerHTML = '';
      const arr = visible();
      if (!arr.length) { list.append(note('没有匹配的连接')); return; }
      arr.forEach(c => list.append(connCard(c)));
    }

    async function load(force = false) {
      if (!force && paused) return;
      let data;
      try { data = await getConnections(); }
      catch (e) {
        if (loadedOnce) { retryDelay = 3000; return; }   // 已有上次结果：保留旧列表，不被失败清空
        retryDelay = 1500;                                // 首次还没数据：缩短重试，同时给出错误提示
        list.innerHTML = ''; list.append(note('连接读取失败：' + errSummary(e))); return;
      }
      loadedOnce = true; retryDelay = 3000;
      conns = (data && Array.isArray(data.connections)) ? data.connections : [];
      const now = Date.now();
      // 累积内存历史：当前快照内的条目标记在线，不在快照里的历史条目标记为已断开。
      const snapshotKeys = new Set();
      conns.forEach(c => {
        const k = connKey(c);
        snapshotKeys.add(k);
        const h = history.get(k) || { rec: null, online: false, lastSeen: 0 };
        h.rec = c; h.online = true; h.lastSeen = now;
        history.set(k, h);
      });
      history.forEach(h => { if (!snapshotKeys.has(connKey(h.rec))) h.online = false; });
      // 上限 200 条：超出时挤掉最旧的已断开条目。
      const evict = [...history.entries()].filter(([, h]) => !h.online)
        .sort((a, b) => a[1].lastSeen - b[1].lastSeen);
      let excess = history.size - HISTORY_CAP;
      for (const [k] of evict) { if (excess <= 0) break; history.delete(k); excess--; }
      const nextPrev = new Map();
      conns.forEach(c => {
        const p = prev.get(c.id);
        let upRate = 0, downRate = 0;
        if (p) {
          const dt = Math.max(1, (now - p.at) / 1000);
          upRate = Math.max(0, ((Number(c.upload) || 0) - p.up) / dt);
          downRate = Math.max(0, ((Number(c.download) || 0) - p.down) / dt);
        }
        nextPrev.set(c.id, { up: Number(c.upload) || 0, down: Number(c.download) || 0, at: now });
        c._rate = { upRate, downRate };
      });
      prev = nextPrev;
      syncTabs();
      paint();
    }

    async function closeAll() {
      if (!conns.length) { uiToast('当前没有活动连接'); return; }
      for (const c of conns) {
        try { await controller.request('DELETE', '/connections/' + encodeURIComponent(String(c.id))); }
        catch (e) { /* 逐条失败不中断 */ }
      }
      uiToast('已断开全部连接');
      load(true);
    }

    function schedule() { pollTimer = setTimeout(() => { load(false); schedule(); }, retryDelay); }
    load(true);
    schedule();
  });
}

// ---------------- 实时规则 ----------------
export function renderLiveRules(el) {
  renderKeepScroll(() => {
    stopPoll();
    el.innerHTML = '';
    let rules = [];
    let proxyMap = new Map();   // 代理名 → 代理对象
    let provMap = new Map();    // 规则集名 → 条目数
    let query = '';
    let loadedOnce = false;
    let retryDelay = 3000;

    const list = h('div', { class: 'rule-list' });
    const search = h('input', {
      type: 'text', class: 'log-search', placeholder: '搜索 | Regex',
      oninput: () => { query = search.value.trim(); paint(); },
    });
    el.append(card(h('div', { class: 'log-filter-row' }, search), list));

    function leafDelay(name) {
      const p = proxyMap.get(name);
      const hist = Array.isArray(p?.history) ? p.history : [];
      const v = Number(hist.at(-1)?.delay ?? 0);
      return v > 0 ? v : 0;
    }

    // 沿 now 链走到真正出网的叶子（A→B→C 嵌套组），返回经过的完整路径，带环检测避免死循环。
    function leafPath(name) {
      const seen = new Set();
      const path = [String(name)];
      let cur = String(name);
      for (let i = 0; i < 16; i++) {
        if (seen.has(cur)) return path;
        seen.add(cur);
        const node = proxyMap.get(cur);
        if (!node || !node.now || node.now === node.name) return path;
        if (!proxyMap.has(node.now)) return path;
        cur = String(node.now);
        path.push(cur);
      }
      return path;
    }

    function ruleCard(r, idx) {
      const type = r.type || '';
      const payload = r.payload || '';
      const proxyName = r.proxy || r.policy || '';
      let count = '';
      if (type === 'RuleSet' && provMap.has(payload)) count = ` (${provMap.get(payload)})`;

      const path = proxyName ? leafPath(proxyName) : [];
      const leaf = path.length ? path[path.length - 1] : '';
      const delay = leaf ? leafDelay(leaf) : 0;

      const bot = [];
      path.forEach((seg, i) => {
        if (i > 0) bot.push(h('span', { class: 'rule-arrow', text: '›' }));
        const segNode = proxyMap.get(seg);
        const segIsGroup = !!(segNode && Array.isArray(segNode.all) && segNode.all.length);
        const cls = (i === path.length - 1 ? 'rule-leaf' : 'rule-group') + (segIsGroup ? ' rule-group-btn' : '');
        const attrs = { class: cls, text: seg };
        if (segIsGroup) attrs.onclick = () => openGroupSheet(seg);
        bot.push(h('span', attrs));
      });
      if (delay > 0) bot.push(h('span', { class: 'rule-delay', text: String(delay) }));

      return h('div', { class: 'rule-card' },
        h('div', { class: 'rule-top' },
          h('span', { class: 'rule-no', text: String(idx + 1) }),
          h('span', { class: 'rule-type', text: type }),
          h('span', { class: 'rule-payload', text: payload + count })),
        h('div', { class: 'rule-bot' }, ...bot));
    }

    function paint() {
      list.innerHTML = '';
      const hit = rules.filter(r => {
        if (!query) return true;
        const hay = [r.type, r.payload, r.proxy, r.policy].join(' ').toLowerCase();
        try { return new RegExp(query, 'i').test(hay); }
        catch (e) { return hay.includes(query.toLowerCase()); }
      });
      if (!hit.length) { list.append(note('没有匹配的规则')); return; }
      hit.forEach((r, i) => list.append(ruleCard(r, i)));
    }

    // 点规则行里的代理组：弹出该 selector 的节点网格，可直接切换选中节点。
    function openGroupSheet(groupName) {
      const g = proxyMap.get(groupName);
      if (!g || !Array.isArray(g.all) || !g.all.length) { uiToast('该策略不可切换节点'); return; }

      let sel = '';
      let switching = false;
      const grid = h('div', { class: 'proxy-node-grid' });
      const search = h('input', {
        type: 'text', class: 'log-search', placeholder: '搜索节点 | Regex',
        oninput: () => { sel = search.value.trim(); paintGrid(); },
      });
      const typeText = [g.type, g.udp ? 'udp' : ''].filter(Boolean).join(' / ');
      const meta = h('div', { class: 'rule-sheet-meta' },
        h('span', { text: [typeText, `当前 ${g.now || '未选'} / ${g.all.length}`].filter(Boolean).join(' · ') }));

      function nodeCard(member) {
        const apiProxy = proxyMap.get(member);
        const selected = member === g.now;
        const nType = [apiProxy?.type, apiProxy?.udp ? 'udp' : ''].filter(Boolean).join(' / ');
        const d = leafDelay(member);
        return h('div', {
          class: `proxy-node${selected ? ' selected' : ''}`,
          dataset: { proxyNode: member },
          role: 'button', tabindex: '0',
          onclick: () => selectMember(member),
          onkeydown: (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); selectMember(member); } },
        },
          h('div', { class: 'proxy-node-name', title: member }, h('span', { class: 'proxy-node-name-text', text: member })),
          h('div', { class: 'proxy-node-foot' },
            h('span', { class: 'proxy-node-type', text: nType }),
            h('span', { class: 'proxy-node-delay-tag', text: d > 0 ? String(d) : '' })));
      }

      function paintGrid() {
        grid.innerHTML = '';
        const hit = g.all.filter(m => {
          if (!sel) return true;
          try { return new RegExp(sel, 'i').test(m); }
          catch (e) { return m.toLowerCase().includes(sel.toLowerCase()); }
        });
        if (!hit.length) { grid.append(note('没有匹配的节点')); return; }
        hit.forEach(m => grid.append(nodeCard(m)));
      }

      async function selectMember(member) {
        if (switching || g.now === member) return;
        switching = true;
        try {
          await putProxy(groupName, member);
          g.now = member;
          const live = proxyMap.get(groupName);
          if (live) live.now = member;
          let closed = 0;
          try { closed = await closeGroupConnections(groupName); } catch (_) {}
          uiToast(closed ? `已切换到：${member}（已断开 ${closed} 条连接）` : '已切换到：' + member, 2400);
          paintGrid();
          paint();
        } catch (e) {
          uiToast('切换失败：' + localizeError(e), 3600);
        } finally { switching = false; }
      }

      paintGrid();
      openSheet(groupName, h('div', { class: 'rule-sheet' }, meta, search, grid));
    }

    async function load() {
      const [rulesR, proxR, provR] = await Promise.allSettled([
        controller.request('GET', '/rules', undefined, { timeout: 8000 }),
        controller.request('GET', '/proxies', undefined, { timeout: 25000 }),
        controller.request('GET', '/providers/rules', undefined, { timeout: 8000 }),
      ]);
      if (rulesR.status === 'rejected') {
        if (loadedOnce) { retryDelay = 3000; return; }   // 已有上次规则：保留旧列表，不被失败清空
        retryDelay = 1500;
        list.innerHTML = ''; list.append(note('规则读取失败：' + errSummary(rulesR.reason))); return;
      }
      loadedOnce = true; retryDelay = 3000;
      rules = (rulesR.value && Array.isArray(rulesR.value.rules)) ? rulesR.value.rules : [];
      // 代理快照 / 规则集条目数这两路失败时保留上次的 Map，避免规则链路与条目数跟着闪空。
      if (proxR.status === 'fulfilled' && proxR.value?.proxies) {
        proxyMap = new Map(Object.entries(proxR.value.proxies));
      }
      if (provR.status === 'fulfilled' && provR.value?.providers) {
        const provs = provR.value.providers;
        provMap = new Map(Object.entries(provs).map(([n, v]) => [n, Number(v?.ruleCount ?? v?.count ?? 0)]));
      }
      paint();
    }
    function schedule() { pollTimer = setTimeout(() => { load(); schedule(); }, retryDelay); }
    load();
    schedule();
  });
}

// ---------------- 运行日志 ----------------
const LOG_LV = {
  info: { cls: 'lv-info', tag: 'INFO' },
  warn: { cls: 'lv-warn', tag: 'WARN' },
  error: { cls: 'lv-err', tag: 'ERROR' },
  debug: { cls: 'lv-debug', tag: 'DEBUG' },
};
function logLvKey(lv) {
  if (/warn|warning/i.test(lv)) return 'warn';
  if (/error|fatal|panic/i.test(lv)) return 'error';
  if (/debug/i.test(lv)) return 'debug';
  return 'info';
}
// 前端下拉键 → 内核 log-level 名（mihomo 用 warning，不是 warn；“全部”对应 info 阈值）
const KERNEL_LV = { all: 'info', info: 'info', warn: 'warning', error: 'error', debug: 'debug' };
// 内核 stdout 是 logfmt：time="..." level=info msg="..."；剥掉外壳，只留级别/时间/正文
function parseLogLine(line) {
  const lm = line.match(/\blevel=([a-z]+)/i);
  const lv = lm ? logLvKey(lm[1]) : 'info';
  const tm = line.match(/\btime="([^"]+)"/);
  const time = tm ? tm[1].slice(11, 19) : '';
  let msg = '';
  const mm = line.match(/\bmsg="([\s\S]*)"\s*$/);
  if (mm) msg = mm[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  else msg = line.replace(/\btime="[^"]*"/g, '').replace(/\blevel=[a-z]+/i, '').trim();
  return { lv, time, msg };
}
function logMatch(levelSel, query, entry) {
  if (levelSel !== 'all' && entry.lv !== levelSel) return false;
  if (!query) return true;
  try { return new RegExp(query, 'i').test(entry.msg); }
  catch (e) { return entry.msg.toLowerCase().includes(query.toLowerCase()); }
}

export function renderLogs(el) {
  renderKeepScroll(() => {
    stopPoll();
    el.innerHTML = '';
    let paused = false;
    let interacting = false;
    let entries = [];          // 解析后，旧 → 新
    let levelSel = 'all';
    let query = '';
    let loadedOnce = false;
    let retryDelay = 3000;
    let lastErr = '';          // 首次读取失败的错误摘要，列表为空时展示

    const list = h('div', { class: 'log-entries' });

    const levelSelect = h('select', {
      class: 'log-filter-select',
      onchange: async () => {
        levelSel = levelSelect.value;
        paint();
        try { await patchLogLevel(KERNEL_LV[levelSel] || 'info'); }
        catch (e) { uiToast('日志级别切换未生效：' + localizeError(e), 2200); }
      },
    },
      h('option', { value: 'all', text: '全部级别' }),
      h('option', { value: 'info', text: 'INFO' }),
      h('option', { value: 'warn', text: 'WARN' }),
      h('option', { value: 'error', text: 'ERROR' }),
      h('option', { value: 'debug', text: 'DEBUG' }));
    const search = h('input', {
      type: 'text', class: 'log-search', placeholder: '搜索 | Regex',
      oninput: () => { query = search.value.trim(); paint(); },
    });

    const markInteract = () => { interacting = true; };
    const endInteract = () => { setTimeout(() => { interacting = false; }, 1500); };
    list.addEventListener('pointerdown', markInteract);
    list.addEventListener('touchstart', markInteract, { passive: true });
    if (logsInteractCtl) logsInteractCtl.abort();
    logsInteractCtl = new AbortController();
    document.addEventListener('pointerup', endInteract, { signal: logsInteractCtl.signal });
    document.addEventListener('touchend', endInteract, { passive: true, signal: logsInteractCtl.signal });
    document.addEventListener('touchcancel', endInteract, { passive: true, signal: logsInteractCtl.signal });

    const copyBtn = h('button', { class: 'btn sm', text: '复制', onclick: async () => {
      const txt = currentHit().map(e => e.msg).join('\n');
      if (!txt) { uiToast('日志为空'); return; }
      const ok = await copyText(txt);
      uiToast(ok ? `已复制 ${txt.split('\n').length} 行日志` : '复制失败，请长按手动选择', 2200);
    } });
    const pauseBtn = h('button', { class: 'btn sm', onclick: () => {
      paused = !paused; syncPause();
      uiToast(paused ? '已暂停自动刷新' : '已恢复自动刷新', 1500);
      cmdline(`set log_paused ${paused ? 'true' : 'false'}`).catch(() => {});
      if (!paused) loadLogs(true);
    } });
    function syncPause() {
      pauseBtn.textContent = paused ? '继续' : '暂停';
      pauseBtn.className = `btn sm ${paused ? 'pri' : ''}`;
    }
    // 与状态页日志共用同一暂停设置：刷新 / 重开面板后仍记住。
    cmdline('get log_paused false', { timeout: 4000 }).then(r => {
      paused = String((r && r.stdout) || '').trim() === 'true';
      syncPause();
    }).catch(() => {});
    syncPause();
    const clearBtn = h('button', { class: 'btn sm', text: '清空', onclick: async () => {
      await cmdline('logs-clear');
      entries = []; paint();
      uiToast('已清空运行日志');
    } });

    const toolRow = h('div', { class: 'log-toolbar' }, levelSelect, h('span', { class: 'flex-spacer' }), copyBtn, pauseBtn, clearBtn);
    const filterRow = h('div', { class: 'log-filter-row' }, search);
    el.append(card(toolRow, filterRow, list));

    function currentHit() {
      return entries.map((e, i) => ({ ...e, no: i + 1 }))
        .filter(e => logMatch(levelSel, query, e));
    }

    function paint() {
      list.innerHTML = '';
      const hit = currentHit();
      if (!hit.length) { list.append(note(lastErr || '没有匹配的日志')); return; }
      // 最新在上：反转后渲染，编号保留原始顺序
      hit.slice().reverse().forEach(e => {
        const meta = LOG_LV[e.lv] || LOG_LV.info;
        const head = h('div', { class: 'log-entry-head' },
          h('span', { class: 'log-no', text: String(e.no) }),
          h('span', { class: `log-lvl ${meta.cls}`, text: meta.tag }),
          h('span', { class: 'log-time', text: e.time }));
        const body = h('div', { class: 'log-msg', text: e.msg });
        list.append(h('div', { class: `log-entry ${meta.cls}` }, head, body));
      });
      list.scrollTop = list.scrollHeight;
    }

    async function loadLogs(force = false) {
      if (!force && (paused || interacting)) return;
      const r = await cmdline('logs 120', { timeout: 5000 }).catch(e => ({ errno: -1, stdout: '', stderr: String(e?.message || e) }));
      const errText = String(r?.stderr || '').trim();
      if (!r || Number(r.errno) !== 0) {
        if (loadedOnce) { retryDelay = 3000; return; }   // 已有上次日志：保留旧条目，不被失败清空
        retryDelay = 1500;
        lastErr = '日志读取失败：' + (errText || '执行桥未返回有效结果');
        entries = [];
        paint();
        return;
      }
      loadedOnce = true; retryDelay = 3000; lastErr = '';
      entries = (r.stdout || '').trim() ? r.stdout.split('\n').filter(Boolean).map(parseLogLine) : [];
      paint();
    }
    // 进日志页时若内核还是 silent（老配置/默认），自动放开到 info，否则访问匹配日志写不进 core.log。
    // 读不到或切不动都不阻塞首屏展示；失败静默，交给用户在下拉里手动选一次。
    async function ensureKernelLevel() {
      try {
        const cfg = await getConfigs();
        const cur = String(cfg && cfg['log-level'] || '').toLowerCase();
        if (!cur || cur === 'silent') await patchLogLevel('info');
      } catch (_) { /* ignore */ }
    }
    ensureKernelLevel();
    function schedule() { pollTimer = setTimeout(() => { loadLogs(false); schedule(); }, retryDelay); }
    loadLogs(true);
    schedule();
  });
}
