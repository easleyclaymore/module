/* 版权所有 (c) 2026 easleyclaymore */
import { createCollapseButton, syncCollapseButton, bindCollapsibleCard } from './collapse-ui.js';
// ============================================================
// 配置中心：13 个官方 Wiki 章节 + Smart
// ============================================================
import { h, state, get, set, unset, badge, note, groupTitle, card, chev, switchCtl, ntoast, confirmSheet, openSheet, closeSheet, markDirty, requestServiceRestartOnSave, requestTransparentModeOnSave, setSaveBarSuppressed, deepClone, selectCtl, parseJsonLoose, renderKeepScroll, applyConfigDraft, parseConfigText, marqueeText, observeMarqueeText, stopMarqueeObservation, shell, writeText, WORKDIR, openChildSheet } from './core.js';
import { fieldRow, renderSections, listEditor } from './fields.js';
import { commitConfigEdit, saveConfig } from './core.js';
import { loadState, saveState } from './executor.js';
import { controller, putProxy } from './mihomo-api.js';

// mihomo 的全部内置策略（预置出站），依官方 Wiki「代理组 / 内置策略」列全。
// 代理组成员与规则目标都能用，但成员编辑器是「只能从清单挑选」的，清单里没有就等于
// 填不进去 —— 之前只列了 DIRECT/REJECT，导致配置里明明用着的 PASS 删掉后再也加不回来。
export const BUILTIN_POLICIES = [
  ['DIRECT', '直连，数据直接出站'],
  ['REJECT', '拒绝，拦截数据出站'],
  ['REJECT-DROP', '拒绝，静默抛弃请求，不像 REJECT 那样回应错误'],
  ['PASS', '绕过，跳过当前命中的规则分支继续匹配；在 SUB-RULE 中会跳出子规则回到主规则'],
  ['PASS-RULE', '绕过，同 PASS，但在 SUB-RULE 中不跳出，继续在子规则内向后匹配'],
  ['COMPATIBLE', '兼容，策略组筛选不出节点时出现，等效 DIRECT'],
];
const BUILTIN_DESC = Object.fromEntries(BUILTIN_POLICIES);

export function policyNames() {
  const pool = new Set(BUILTIN_POLICIES.map(([v]) => v));
  (state.cfg['proxy-groups'] || []).forEach(g => g && g.name && pool.add(g.name));
  (state.cfg.proxies || []).forEach(p => p && p.name && pool.add(p.name));
  pool.add('GLOBAL');
  return [...pool];
}

// 给「挑选式」控件用：内置策略带一行说明，代理组/节点标出来源，便于区分同名概念
export function policyOptions(extra = {}) {
  const groups = new Set((state.cfg['proxy-groups'] || []).map(g => g && g.name).filter(Boolean));
  const nodes = new Set((state.cfg.proxies || []).map(p => p && p.name).filter(Boolean));
  return policyNames()
    .filter(n => !(extra.exclude && extra.exclude.includes(n)))
    .map(n => [n, BUILTIN_DESC[n] || (groups.has(n) ? '代理组' : nodes.has(n) ? '节点' : n === 'GLOBAL' ? '内置的全局代理组' : '')]);
}

// 入站「转发到代理/代理组」选择池：策略名 + 现值（现值不在池中时也列出，保证可见可保留）
function proxyTargetOptions(cur) {
  const seen = new Set(['']);
  const opts = [];
  const add = (v, label) => { const s = String(v); if (!s || seen.has(s)) return; seen.add(s); opts.push([s, label ?? s]); };
  policyNames().forEach(n => add(n, BUILTIN_DESC[n] ? `${n}（${BUILTIN_DESC[n]}）` : n));
  if (cur !== undefined && cur !== null) add(cur, String(cur) + '（当前值）');
  return opts;
}

// ============================================================
// 配置中心状态页面（导航）
// ============================================================
export function renderConfigHub(el) { return renderKeepScroll(() => renderConfigHubCore(el)); }

// 常用设置：只保留两个日常功能，高级配置仍可一键进入，避免维护两套配置逻辑。
function renderSimpleConfig(el, cfgPrefs, saveCfgPrefs) {
  el.innerHTML = '';
  const shop = h('div', { class: 'card' });
  const foreignNow = h('div', { class: 'f-desc', text: '正在读取当前节点…' });
  const foreignBtn = h('button', {
    class: 'btn sm', type: 'button', text: '去选择节点',
    onclick: () => { if (window.navTo) window.navTo('page-proxies'); },
  });
  const autoBtn = h('button', {
    class: 'btn sm', type: 'button', text: '自动选择可用节点',
    onclick: async () => {
      autoBtn.disabled = true;
      try {
        const g = await controller.request('GET', '/proxies/' + encodeURIComponent('国外节点'));
        const names = (g && Array.isArray(g.all) ? g.all : []).filter(n => !['直连出口', 'REJECT', 'REJECT-DROP', '国内节点', '剩余节点'].includes(String(n)));
        let best = null;
        for (const n of names) {
          try {
            const d = await controller.request('GET', '/proxies/' + encodeURIComponent(n)
              + '/delay?url=' + encodeURIComponent('https://www.gstatic.com/generate_204') + '&timeout=3000', undefined, { timeout: 5000 });
            const delay = Number(d && d.delay);
            if (delay > 0 && (!best || delay < best.delay)) best = { name: String(n), delay };
          } catch (_) { /* 单节点失败继续试下一个 */ }
        }
        if (best) {
          await putProxy('国外节点', best.name);
          ntoast(`已选择 ${best.name}（${best.delay}ms）`, 2200);
          await refresh();
        } else {
          ntoast('没有可用的国外节点，请先更新订阅', 2600);
        }
      } catch (e) {
        ntoast('自动选择失败：' + ((e && e.message) || e), 2600);
      } finally {
        autoBtn.disabled = false;
      }
    },
  });
  shop.append(
    h('div', { class: 'card-head' }, h('h3', { text: '国外网站代理' })),
    h('div', { class: 'f-label' }, '访问国外网站时使用的出口'),
    foreignNow,
    h('div', { style: 'margin-top:10px;display:flex;gap:8px;flex-wrap:wrap' }, foreignBtn, autoBtn),
  );
  el.append(shop);

  const ad = h('div', { class: 'card' });
  const adNow = h('div', { class: 'f-desc', text: '正在读取广告屏蔽状态…' });
  const adBtn = h('button', { class: 'btn sm', type: 'button', text: '读取中…', disabled: true });
  let adOn = false;
  ad.append(
    h('div', { class: 'card-head' }, h('h3', { text: '屏蔽广告' })),
    h('div', { class: 'f-label' }, '命中广告域名时拒绝连接'),
    adNow,
    h('div', { style: 'margin-top:10px' }, adBtn),
  );
  el.append(ad);

  const mod = h('div', { class: 'card' });
  mod.append(
    h('div', { class: 'card-head' }, h('h3', { text: '模块设置' })),
    h('div', { class: 'f-desc', text: '开机自启 · Tproxy 代理 · 系统 IPv6' }),
    h('div', { style: 'margin-top:10px' }, h('button', {
      class: 'btn sm', type: 'button', text: '打开设置',
      onclick: () => { if (typeof window.openModuleSettingsSheet === 'function') window.openModuleSettingsSheet(); },
    })),
  );
  el.append(mod);

  const advanced = h('div', { class: 'card' });
  advanced.append(
    h('div', { class: 'card-head' }, h('h3', { text: '高级配置' })),
    h('div', { class: 'f-desc', text: 'DNS、规则、订阅、代理组等完整配置' }),
    h('div', { style: 'margin-top:10px' }, h('button', {
      class: 'btn sm', type: 'button', text: '进入高级配置',
      onclick: () => { cfgPrefs.advanced = true; saveCfgPrefs(); renderConfigHubCore(el); },
    })),
  );
  el.append(advanced);

  const refresh = async () => {
    try {
      const [foreign, adGroup] = await Promise.all([
        controller.request('GET', '/proxies/' + encodeURIComponent('国外节点')),
        controller.request('GET', '/proxies/' + encodeURIComponent('广告出口')),
      ]);
      const fNow = String((foreign && foreign.now) || '—');
      foreignNow.textContent = fNow === '直连出口' ? '当前：直连出口（未代理）' : '当前：' + fNow;
      adOn = String((adGroup && adGroup.now) || '') === 'REJECT';
      adNow.textContent = adOn ? '已开启：广告域名会被拒绝' : '已关闭：广告流量会继续按规则分流';
      adBtn.textContent = adOn ? '关闭屏蔽' : '开启屏蔽';
      adBtn.disabled = false;
    } catch (e) {
      foreignNow.textContent = '内核未运行或控制器不可用，启动服务后再试';
      adNow.textContent = '内核未运行或控制器不可用，启动服务后再试';
      adBtn.disabled = true;
    }
  };
  adBtn.onclick = async () => {
    adBtn.disabled = true;
    try {
      await putProxy('广告出口', adOn ? 'PASS' : 'REJECT');
      await refresh();
      ntoast(adOn ? '已关闭广告屏蔽' : '已开启广告屏蔽', 1800);
    } catch (e) {
      adNow.textContent = '切换失败：' + ((e && e.message) || e);
      adBtn.disabled = false;
    }
  };
  refresh();
}

function renderConfigHubCore(el) {
  el.innerHTML = '';
  // 配置页显示偏好：双列表显示、隐藏哪些分区（存 localStorage，跨刷入保留）
  // 双列分组默认开。老设备 localStorage 里可能存着 false，Object.assign 合并出来还是关，
  // 用一次性标记强制顶一次；顶过之后用户自己关掉的不再被改回。
  const cfgPrefs = Object.assign({ twoCol: true, hidden: [], advanced: false }, loadState('cfg-prefs', {}));
  const saveCfgPrefs = () => saveState('cfg-prefs', cfgPrefs);
  if (!cfgPrefs._twoColOnV2) {
    cfgPrefs.twoCol = true;
    cfgPrefs._twoColOnV2 = true;
    saveCfgPrefs();
  }
  if (!cfgPrefs.advanced) { renderSimpleConfig(el, cfgPrefs, saveCfgPrefs); return; }
  const dns = state.cfg.dns || {};
  const sniffOn = !!(state.cfg.sniffer && state.cfg.sniffer.enable);
  const inCnt = Array.isArray(state.cfg.listeners) ? state.cfg.listeners.length : 0;
  const proxies = state.cfg.proxies || [];
  const subs = state.cfg['proxy-providers'] || {};
  const groups = state.cfg['proxy-groups'] || [];
  const rules = state.cfg.rules || [];
  const eps = state.cfg['rule-providers'] || {};
  const subrules = state.cfg['sub-rules'] || {};
  const tunnels = state.cfg.tunnels || [];
  const ntp = state.cfg.ntp || {};
  const portsOn = ['port', 'socks-port', 'mixed-port', 'redir-port', 'tproxy-port'].filter(k => +state.cfg[k] > 0).length;
  const expCnt = state.cfg.experimental ? Object.values(state.cfg.experimental).filter(Boolean).length : 0;

  // 命名与排序完全对照官方 Wiki 配置章节（wiki.metacubex.one/config）；标题仅中文
  const rows = [
    { title: '全局配置', sub: '模式 / API / 日志 / Geo / Smart', page: 'page-c-general' },
    { title: 'DNS', sub: dns.enable ? '已启用 · ' + (dns['enhanced-mode'] || '默认') : '未启用', page: 'page-c-dns' },
    { title: '域名嗅探', sub: sniffOn ? '已启用' : 'TLS/HTTP/QUIC 域名恢复', page: 'page-c-sniff' },
    // 计数一律写成「N 个X」，与「N 个代理组」「N 条隧道」同一句式；为 0 时也读得通
    { title: '入站', sub: `${portsOn} 个端口 · ${inCnt} 个监听器`, page: 'page-c-inbound' },
    { title: '出站代理', sub: `${proxies.length} 个节点`, page: 'page-f-proxies' },
    { title: 'CNS 填写', sub: '新建 cns 出站节点', page: 'page-c-cns' },
    { title: '代理集合', sub: `${Object.keys(subs).length} 个订阅`, page: 'page-f-subs' },
    { title: '代理组', sub: `${groups.length} 个代理组`, page: 'page-f-groups' },
    { title: '路由规则', sub: `${rules.length} 条规则`, page: 'page-f-rules' },
    { title: '规则集合', sub: `${Object.keys(eps).length} 个规则集`, page: 'page-c-ruleproviders' },
    { title: '子规则', sub: `${Object.keys(subrules).length} 组子规则`, page: 'page-c-subrules' },
    { title: '活动连接', sub: '当前活动连接', page: 'page-conns' },
    { title: '运行日志', sub: '内核实时输出', page: 'page-logs' },
    { title: '实时规则', sub: '当前生效规则', page: 'page-live-rules' },
    { title: '流量隧道', sub: tunnels.length ? `${tunnels.length} 条隧道` : 'TCP/UDP 端口转发', page: 'page-c-tunnels' },
    { title: 'NTP', sub: ntp.enable ? '已启用' : '时间同步', page: 'page-c-ntp' },
    { title: '实验性配置', sub: expCnt ? `${expCnt} 项已开` : 'QUIC / 拨号器', page: 'page-c-experimental' },
  ];

  // 排布：功能相近的入口并排放，手机上一屏少滚一半。
  // 每行是一个数组——2 个 = 两列并排，3 个 = 三列并排，1 个 = 独占整行。
  // 按流量走向配对：入站独占一行，出站代理配代理组，代理集合配规则集合，
  // 路由规则配子规则；「全局配置」总入口独占，低频的流量隧道 / NTP /
  // 实验性配置三格并排收尾。
  // 具体列宽由 CSS 的 6 列栅格换算（2 个 → 各 3 列，3 个 → 各 2 列），
  // 窄屏（≤340px）自动退回单列；格子数量变了也不用改脚本。
  const hubLayout = [
    ['全局配置'],
    ['DNS', '域名嗅探'],
    ['入站'],
    ['出站代理', 'CNS 填写'],
    ['代理组'],
    ['代理集合', '规则集合'],
    ['路由规则', '子规则'],
    ['活动连接', '运行日志', '实时规则'],
    ['流量隧道', 'NTP', '实验性配置'],
  ];

  // 6 列栅格：独占整行 → 6 列；两列并排 → 各 3 列；三列并排 → 各 2 列
  const spanClass = (n) => n === 1 ? 'span-6' : n === 2 ? 'span-3' : 'span-2';
  const tiles = new Map(rows.map(r => [r.title, r]));
  // 不再用外层卡片包住所有格子：每格自己就是一张卡片（与代理页代理组卡片同款）
  const list = h('ul', { class: 'rows config-grid' + (cfgPrefs.twoCol ? ' two-col' : '') });
  // 页面要重建：先断开上一轮的长文本观察，别让被替换掉的格子继续被持有
  stopMarqueeObservation();
  // 缺行的兜底：按 title 取不到就跳过（宁可少一格，也不留空位错位）
  const hiddenPages = new Set(cfgPrefs.hidden || []);
  hubLayout.forEach(group => {
    // 先取实际存在的行，再按「分组隐藏」过滤：列宽按过滤后剩下的格子数重算，
    // 同行被藏掉一格后，剩下的那格自动占满整行，不会留空位。
    const items = group.map(t => tiles.get(t)).filter(r => r && !hiddenPages.has(r.page));
    items.forEach(r => {
      // 格子里只有标题与副标题：不放右侧箭头（整格可点），左右边距靠 CSS 的对称 padding。
      // 两者都套上 .marquee：格子窄（三列并排 / 长状态串）放不下时缓慢来回滚，
      // 而不是截断成「3 个端口 · TUN 关 · 12 个…」。
      const titleText = h('span', { class: 'marquee-text' }, r.title);
      if (r.tagPrefix) { titleText.append(' '); titleText.append(badge('Smart 专属', 'p')); }
      const li = h('li', { class: spanClass(items.length) },
        h('div', { class: 'li-main' },
          h('div', { class: 'li-title marquee' }, titleText),
          marqueeText(r.sub, 'li-sub')));
      li.onclick = () => window.navTo(r.page);
      list.append(li);
    });
  });
  // 模块设置：模块级开关（开机自启 / Tproxy 代理 / 系统 IPv6），弹层而非配置子页，
  // 独占一行放在网格末尾；打开逻辑在 app.js 挂到 window.openModuleSettingsSheet。
  const modTile = h('li', { class: 'span-6' },
    h('div', { class: 'li-main' },
      h('div', { class: 'li-title marquee' }, h('span', { class: 'marquee-text', text: '模块设置' })),
      marqueeText('开机自启 · Tproxy 代理 · 系统 IPv6', 'li-sub')));
  modTile.onclick = () => { if (typeof window.openModuleSettingsSheet === 'function') window.openModuleSettingsSheet(); };
  list.append(modTile);
  // 顶部工具条：右侧 ⋯ 打开「配置页显示」（双列表显示 / 分组隐藏）
  // 按钮挂在顶栏副标题右侧（#appbarCfgActions），不再自占页面一行——否则它会掉到
  // 副标题下面一行，和标题栏对不齐。槽缺失时退回页面内的一行工具栏。
  const slot = typeof document !== 'undefined' ? document.getElementById('appbarCfgActions') : null;
  const cfgBar = h('div', { style: 'display:flex;justify-content:flex-end;gap:8px;margin:-2px 0 8px' });
  const cfgMenu = buildCfgMenu(el, rows, cfgPrefs, saveCfgPrefs);
  const backBtn = h('button', { class: 'btn sm', type: 'button', text: '← 常用设置', onclick: () => { cfgPrefs.advanced = false; saveCfgPrefs(); renderConfigHubCore(el); } });
  cfgBar.append(backBtn, cfgMenu);
  if (slot) {
    slot.innerHTML = '';
    slot.append(backBtn, cfgMenu);
    slot.hidden = false;
  } else {
    el.append(cfgBar);
  }
  el.append(list);
  // 布局完成后再量（此时宽度才是真的）；量不到宽度的会在进入视口时补量
  list.querySelectorAll('.marquee').forEach(observeMarqueeText);
}

// ============================================================
// 全局配置
// ============================================================
const GENERAL_SECTIONS = [
  { title: '基础', fields: [
    { path: 'mode', label: '运行模式', type: 'select', optional: true, allowEmpty: true, options: [['rule','规则'],['global','全局'],['direct','直连']], desc: '内核启动时的默认模式；状态页上的模式切换只走控制器 API，不会改动这里' },
    { path: 'log-level', label: '日志等级', type: 'select', optional: true, allowEmpty: true, options: [['silent','silent'],['error','error'],['warning','warning'],['info','info'],['debug','debug']], desc: '内核默认 info' },
    { path: 'ipv6', label: 'IPv6 总开关', type: 'bool', optional: true, def: true, desc: '内核默认开启；关闭则阻断所有 IPv6 连接及 AAAA 记录。注意：模块设置的「系统 IPv6」总开关在切换时会同步改写本开关及 dns.ipv6 并重启服务' },
    { path: 'unified-delay', label: '统一延迟', type: 'bool', optional: true, desc: '去除握手等额外延迟，更换延迟计算方式' },
    { path: 'tcp-concurrent', label: 'TCP 并发', type: 'bool', optional: true, desc: '并发连接所有 IP，使用最快握手' },
    { path: 'allow-lan', label: '允许局域网连接', type: 'bool', optional: true },
    { path: 'bind-address', label: '绑定地址', type: 'text', optional: true, placeholder: '仅 allow-lan 为真时生效' },
    { path: 'interface-name', label: '出口网卡', type: 'text', optional: true, placeholder: '如 wlan0' },
    { path: 'global-client-fingerprint', label: '全局指纹(旧内核)', type: 'select', allowEmpty: true, tag: '新版本已移除', tagCls: 'o', options: [['chrome','chrome'],['firefox','firefox'],['safari','safari'],['ios','ios'],['android','android'],['edge','edge'],['random','random']] },
    { path: 'find-process-mode', label: '进程匹配模式', type: 'select', allowEmpty: true, options: [['always','always 总是匹配'],['strict','strict 自动判断'],['off','off 不匹配']] },
    { path: 'routing-mark', label: '路由标记 routing-mark', type: 'number', optional: true },
    { path: 'global-ua', label: '全局 User-Agent', type: 'text', optional: true, placeholder: '如 clash.meta' },
  ]},
  { title: '局域网访问控制', fields: [
    { path: 'authentication', label: '认证用户(用户:密码)', type: 'list', optional: true, hint: 'user:password' },
    { path: 'skip-auth-prefixes', label: '跳过认证的 IP 段', type: 'list', optional: true, hint: '如 127.0.0.1/8' },
    { path: 'lan-allowed-ips', label: '允许接入的 IP 段', type: 'list', optional: true, hint: '如 0.0.0.0/0' },
    { path: 'lan-disallowed-ips', label: '禁止接入的 IP 段', type: 'list', optional: true, hint: '黑名单优先于白名单' },
  ]},
  { title: '外部控制 / API', fields: [
    { path: 'external-controller', label: 'API 监听地址', type: 'text', optional: true, placeholder: '127.0.0.1:9091', desc: '改地址后需重启内核' },
    { path: 'secret', label: 'API 密钥', type: 'text', optional: true },
    { path: 'external-controller-tls', label: 'API TLS 监听地址', type: 'text', optional: true, placeholder: '127.0.0.1:9443' },
    { path: 'external-controller-unix', label: 'API Unix Socket', type: 'text', optional: true, placeholder: '/tmp/mihomo.sock' },
    { path: 'external-controller-pipe', label: 'API 命名管道', type: 'text', optional: true, placeholder: '\\\\.\\pipe\\mihomo（Windows）' },
    { path: 'external-doh-server', label: 'DoH 服务路径', type: 'text', optional: true, placeholder: '如 /dns-query' },
    { path: 'external-controller-cors.allow-origins', label: 'CORS 允许来源', type: 'list', optional: true, hint: '如 * 或 http://127.0.0.1' },
    { path: 'external-controller-cors.allow-private-network', label: 'CORS 允许私有网络', type: 'bool', optional: true },
  ]},
  { title: 'Geo 数据', fields: [
    { path: 'geox-url.geoip', label: 'GeoIP 下载地址', type: 'text', optional: true },
    { path: 'geox-url.geosite', label: 'GeoSite 下载地址', type: 'text', optional: true },
    { path: 'geox-url.mmdb', label: 'GeoIP MMDB 下载地址', type: 'text', optional: true },
    { path: 'geox-url.asn', label: 'ASN 数据库地址', type: 'text', optional: true },
    { path: 'geo-auto-update', label: 'Geo 数据自动更新', type: 'bool', optional: true },
    { path: 'geo-update-interval', label: '更新间隔(小时)', type: 'number', optional: true },
    { path: 'geosite-matcher', label: 'GeoSite 匹配器', type: 'select', allowEmpty: true, options: [['succinct','succinct(默认)'],['mph','mph(hybrid)']] },
  ]},
  { title: '杂项', fields: [
    { path: 'profile.store-selected', label: '记住节点选择', type: 'bool', optional: true, def: true, asSwitch: true, desc: '内核默认开启' },
    { path: 'profile.store-fake-ip', label: '持久化 fake-ip', type: 'bool', optional: true },
    { path: 'keep-alive-interval', label: 'TCP 保活探测间隔(秒)', type: 'number', optional: true, placeholder: '15' },
    { path: 'keep-alive-idle', label: 'TCP 保活空闲时间(秒)', type: 'number', optional: true, placeholder: '600' },
    { path: 'disable-keep-alive', label: '禁用 TCP 保活', type: 'bool', optional: true },
  ]},
  { title: 'Smart 内核专属（LightGBM 模型）', fields: [
    { path: 'lgbm-auto-update', label: '模型自动更新', type: 'bool', optional: true, desc: '默认关闭' },
    { path: 'lgbm-update-interval', label: '更新间隔(小时)', type: 'number', optional: true, placeholder: '72' },
    { path: 'lgbm-url', label: '模型下载地址', type: 'text', optional: true, placeholder: '模型 bin 文件 URL' },
    { path: 'profile.smart-collector-size', label: '采样数据大小 (MB)', type: 'number', optional: true, placeholder: '100', desc: 'Smart 数据采集缓存大小' },
  ]},
];
export function renderGeneral(el) { return renderKeepScroll(() => renderSections(el, GENERAL_SECTIONS)); }
// ============================================================
const DNS_SECTIONS = [
  { title: '基础', fields: [
    { path: 'dns.enable', label: '启用内置 DNS', type: 'bool', optional: true },
    { path: 'dns.cache-algorithm', label: '缓存算法', type: 'select', allowEmpty: true, options: [['arc','arc'],['lru','lru']] },
    { path: 'dns.prefer-h3', label: '优先 HTTP/3 DoH', type: 'bool', optional: true },
    { path: 'dns.use-hosts', label: '使用 hosts', type: 'select', allowEmpty: true, optional: true, bool: true, options: [[true, '开启'], [false, '关闭']], desc: '回应配置中的 hosts 映射；内核默认开启' },
    { path: 'dns.use-system-hosts', label: '使用系统 hosts', type: 'select', allowEmpty: true, optional: true, bool: true, options: [[true, '开启'], [false, '关闭']], desc: '查询系统 hosts；内核默认开启' },
    { path: 'dns.respect-rules', label: '按规则分流解析', type: 'bool', optional: true, desc: '代理规则使用对应上游解析' },
    { path: 'dns.listen', label: '监听地址', type: 'text', optional: true, placeholder: '0.0.0.0:7874', desc: '内核 DNS 服务器监听' },
    { path: 'dns.ipv6', label: '解析 IPv6 (AAAA)', type: 'bool', optional: true },
  ]},
  { title: '增强模式 / fake-ip', fields: [
    { path: 'dns.enhanced-mode', label: '增强模式', type: 'select', allowEmpty: true, options: [['normal','normal'],['fake-ip','fake-ip'],['redir-host','redir-host']], desc: 'fake-ip=虚拟 IP，加速且便于按域名分流；redir-host=返回真实 IP 并记录域名映射' },
    { path: 'dns.fake-ip-range', label: 'fake-ip 地址池', type: 'text', optional: true, placeholder: '198.18.0.1/16', desc: 'fake-ip 模式的 IPv4 池，默认 198.18.0.1/16' },
    { path: 'dns.fake-ip-range6', label: 'fake-ip v6 地址池', type: 'text', optional: true, placeholder: 'fd00::/108', desc: '可选，未设则不分配 v6 fake-ip' },
    { path: 'dns.fake-ip-filter-mode', label: '过滤模式', type: 'select', allowEmpty: true, options: [['blacklist','blacklist 黑名单'],['whitelist','whitelist 白名单'],['rule','rule 规则']] , desc: 'blacklist=命中走 real-ip；whitelist=仅命中走 fake-ip；rule=按规则逐条匹配 fake-ip/real-ip（与路由规则一致）' },
    { path: 'dns.fake-ip-filter', label: 'fake-ip 过滤', type: 'fakeiprule', optional: true, desc: '按 fake-ip-filter-mode 自动切换：rule 时为结构化规则表（逐条 fake-ip/real-ip，拖动排序，自上而下匹配），blacklist/whitelist 时为域名列表（*.lan / geosite:cn 等）' },
    { path: 'dns.fake-ip-ttl', label: 'fake-ip TTL', type: 'number', optional: true, placeholder: '1', desc: 'fake-ip 响应的 TTL（秒），内核默认 1' },
  ]},
  { title: '上游服务器', fields: [
    { path: 'dns.default-nameserver', label: '默认 DNS(解析上游)', type: 'dnslist', optional: true, dnsIpOnly: true, desc: '引导 DNS：解析下方各服务器域名用，必须为 IP（可为加密 DNS）' },
    { path: 'dns.nameserver', label: '主 DNS 服务器', type: 'dnslist', optional: true },
    { path: 'dns.fallback', label: 'fallback（已弃用）', type: 'dnslist', optional: true, tag: '弃用', tagCls: 'o', desc: '旧版字段，Alpha 内核已弃用' },
    { path: 'dns.proxy-server-nameserver', label: '代理服务器解析 DNS', type: 'dnslist', optional: true, desc: '仅用于解析代理节点的域名，建议国内直连 DNS；不填则遵循 nameserver-policy/nameserver/fallback' },
    { path: 'dns.direct-nameserver', label: '直连规则 DNS', type: 'dnslist', optional: true, desc: 'direct 出口域名解析用，配合 respect-rules 使用' },
    { path: 'dns.direct-nameserver-follow-policy', label: '直连 DNS 遵循策略', type: 'bool', optional: true, desc: 'direct-nameserver 是否遵循 nameserver-policy，内核默认否；仅「直连规则 DNS」非空时生效' },
  ]},
  { title: '按域名分流解析', fields: [
    { path: 'dns.nameserver-policy', label: 'nameserver-policy', type: 'maplist', optional: true, dns: true, desc: '域名/geosite → 专用 DNS 列表' },
    { path: 'dns.proxy-server-nameserver-policy', label: 'proxy-server-nameserver-policy', type: 'maplist', optional: true, dns: true, keyPlaceholder: '节点域名，如 www.yournode.com 或 geosite:cn', desc: '格式同 nameserver-policy，仅用于代理节点的域名解析；当且仅当「代理服务器解析 DNS」非空时生效' },
  ]},
  { title: 'hosts 自定义', fields: [
    { path: 'hosts', label: 'hosts 自定义', type: 'maplist', optional: true, desc: '键=域名（支持 *. 通配），值=IP，多个逗号分隔；类似 /etc/hosts' },
  ]},
];
export function renderDns(el) { return renderKeepScroll(() => renderSections(el, DNS_SECTIONS)); }

const INBOUND_PORTS = [
  { title: '端口（0 或留空 = 禁用该项）', fields: [
    { path: 'port', label: 'HTTP 代理端口', type: 'number', optional: true },
    { path: 'socks-port', label: 'SOCKS5 代理端口', type: 'number', optional: true },
    { path: 'mixed-port', label: 'HTTP+SOCKS 混合端口', type: 'number', optional: true },
    { path: 'redir-port', label: 'Redir 透明代理端口', type: 'number', optional: true },
    { path: 'tproxy-port', label: 'TProxy 端口 (TCP/UDP)', type: 'number', optional: true },
  ]},
];

const NTP_SECTIONS = [
  { title: 'NTP 时间同步', fields: [
    { path: 'ntp.enable', label: '启用 NTP', type: 'bool', optional: true, boolAs: 'pick', desc: 'TLS 握手对时间敏感' },
    { path: 'ntp.server', label: 'NTP 服务器', type: 'text', optional: true, placeholder: 'time.apple.com' },
    { path: 'ntp.port', label: 'NTP 端口', type: 'number', optional: true, placeholder: '123' },
    { path: 'ntp.interval', label: '同步间隔(分钟)', type: 'number', optional: true },
    { path: 'ntp.write-to-system', label: '同步后写入系统时间', type: 'bool', optional: true, boolAs: 'pick', tag: '需 root', tagCls: 'o' },
    { path: 'ntp.dialer-proxy', label: 'NTP 出站代理 dialer-proxy', type: 'select', allowEmpty: true, options: [], desc: '默认 DIRECT；强制 NTP 走指定出站' },
  ]},
];
const NTP_DIALER_FIELD = NTP_SECTIONS[0].fields[NTP_SECTIONS[0].fields.length - 1];

const EXPERIMENTAL_SECTIONS = [
  { note: '实验性开关：前两项为「禁用」语义——打开表示关闭对应优化；默认全关即可。' },
  { title: 'QUIC / 拨号器', fields: [
    { path: 'experimental.quic-go-disable-gso', label: '禁用 QUIC GSO', type: 'bool', optional: true, tri: true, desc: '打开 = 关闭 GSO 分段卸载加速' },
    { path: 'experimental.quic-go-disable-ecn', label: '禁用 QUIC ECN', type: 'bool', optional: true, def: true, desc: '打开 = 关闭 QUIC 的 ECN 显式拥塞通知；部分网络设备会丢弃 ECN 标记包，QUIC 变慢/不通时可开启' },
    { path: 'experimental.dialer-ip4p-convert', label: 'IP4P 地址转换', type: 'bool', optional: true, tri: true, desc: '启用 IP4P 地址转换（natmap 域名访问）' },
  ]},
];

// ============================================================
// TUN（纯 TPROXY 模式：仅保留应用黑白名单载体）
// ============================================================
// TUN 运行时已整体移除（模块只走 TPROXY），tun.enable 恒为 false。
// 这里保留 tun.include-package / tun.exclude-package：TPROXY 的应用
// 黑白名单（tproxy_tun_list）读取这两个字段，删掉会失去名单配置入口。
const TUN_SECTIONS = [
  { title: '应用名单（Tproxy 生效）', fields: [
    { path: 'tun.include-package', label: '仅代理以下应用', type: 'applist', optional: true, desc: '留空 = 全部应用；Tproxy 开启时同样生效（白名单，优先于排除名单）' },
    { path: 'tun.exclude-package', label: '排除以下应用', type: 'applist', optional: true, desc: '被排除应用直连；Tproxy 开启时同样生效（黑名单）' },
  ]},
];




// #KEEP-BEGIN 纯文本函数（供 node 端提取测试，勿依赖模块作用域变量）
// ——— 监听器纯文本定位与摘除 ———
// 用于「入站」列表中删除条目时的纯文本摘除（只摘掉该条目自己的行，块内其余注释与条目逐字不动）。
function entryIndentOf(l) { const m = String(l).match(/^[ \t]*/); return m[0].length; }
// 定位顶层 listeners: 块中特定类型（或全部）条目的行区间 [from,to)（0 基，含尾随空行/注释行）。
// commented=false 找活跃条目；=true 找已注释条目。返回 [{from,to}]。
// 条目分界按「破折号列位」且活跃/注释两类各自跟踪：统一注释风格下嵌套列表行
// （`  #       - wlan2`）的 # 后也有破折号，若按行首缩进会把条目从中切碎。
function listenersEntryRanges(raw, commented, typeName) {
  const lines = String(raw == null ? '' : raw).split('\n');
  // typeName=null：不做类型过滤（用于「删除任意入站」时按行定位条目）
  const isType = (l, cmt) => {
    if (!typeName) return true;
    const t = typeName;
    return cmt
      ? (new RegExp("^[ \\t]*#[ \\t]*type:[ \\t]*['\"]?" + t + "['\"]?").test(l) || new RegExp("^[ \\t]*#[ \\t]*-[ \\t]+type:[ \\t]*['\"]?" + t + "['\"]?").test(l))
      : (new RegExp("^[ \\t]*type:[ \\t]*['\"]?" + t + "['\"]?").test(l) || new RegExp("^[ \\t]*-[ \\t]+type:[ \\t]*['\"]?" + t + "['\"]?").test(l));
  };
  const out = [];
  let inLs = false, baseA = -1, baseC = -1, cur = null;
  const flush = () => {
    if (!cur) return;
    if (cur.cmt === !!commented && lines.slice(cur.from, cur.to).some(l => isType(l, cur.cmt))) {
      out.push({ from: cur.from, to: cur.to });
    }
    cur = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    // 顶格非空白非 # 行 = 顶层键/文档分隔符：结束 listeners 块
    if (l.length && !/^[ \t#]/.test(l)) { flush(); inLs = /^listeners:/.test(l); baseA = -1; baseC = -1; continue; }
    if (!inLs) continue;
    const d = l.replace(/\r$/, '');
    let col = -1, isCmt = false, m = d.match(/^([ \t]*)-(?:[ \t]|$)/);
    if (m) { col = m[1].length; }
    else if ((m = d.match(/^([ \t]*)#([ \t]*)-(?:[ \t]|$)/))) { col = m[1].length + 1 + m[2].length; isCmt = true; }
    if (col >= 0) {
      const base = isCmt ? baseC : baseA;
      if (base < 0 || col <= base) {
        flush();
        if (base < 0 || col < base) { if (isCmt) baseC = col; else baseA = col; }
        cur = { from: i, to: i + 1, cmt: isCmt };
        continue;
      }
    }
    if (cur) cur.to = i + 1;    // 续行：嵌套列表、块内注释、空行
  }
  flush();
  return out;
}
// 找到条目所属的顶层 `listeners:` 头行下标（向上跳过空行/注释/缩进行，撞到另一个顶格键就停）。
function entryHeaderIndex(lines, from) {
  for (let i = from - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.trim() || /^[ \t#]/.test(l)) continue;
    return /^listeners:/.test(l) ? i : -1;
  }
  return -1;
}
// 删除一条入站的纯文本手术：只摘掉该条目自己的行，块内其余内容（注释、别的条目）逐字不动。
// 定位不可信（流式写法、条目数与模型对不上、缩进异常）时返回 null，由调用方退回模型路径。
function inboundRemoveText(raw, idx, expectCount) {
  const ranges = listenersEntryRanges(raw, false, null);
  if (!ranges.length || ranges.length !== expectCount) return null;
  const r = ranges[idx];
  if (!r) return null;
  const lines = String(raw == null ? '' : raw).split('\n');
  const hi = entryHeaderIndex(lines, r.from);
  let to = r.to;
  const entryIndent = entryIndentOf(lines[r.from]);
  while (to - 1 > r.from) {
    const l = lines[to - 1];
    if (!l.trim()) { to--; continue; }
    if (entryIndentOf(l) <= entryIndent && /^[ \t]*#/.test(l)) { to--; continue; }
    break;
  }
  lines.splice(r.from, to - r.from);
  if (hi >= 0 && hi < r.from && /^listeners:[ \t]*$/.test(lines[hi])) {
    let more = false;
    for (let i = hi + 1; i < lines.length; i++) {
      const l = lines[i];
      if (!l.trim() || /^[ \t]*#/.test(l)) continue;
      more = /^[ \t]/.test(l);
      break;
    }
    if (!more) lines[hi] = 'listeners: []';
  }
  return { text: lines.join('\n'), count: 1 };
}
// #KEEP-END

// 删除入站：先做纯文本手术（块内其它行逐字不动），模型只随重解析同步。
// 返回 false 表示这份文本形态不可信（流式写法等），调用方退回「改模型 + markDirty」路径。
function inboundRemoveKeepText(idx) {
  if (state.cfgError) return false;
  const r = inboundRemoveText(state.raw, idx, inArr().length);
  if (!r) return false;
  const p = parseConfigText(r.text);
  if (!p.obj || p.err) return false;      // 手术结果不自洽：宁可不改，也不留下半截文本
  const list = (p.obj.listeners || []);
  if (list.length !== Math.max(inArr().length - 1, 0)) return false;
  return applyConfigDraft(r.text);
}




// ============================================================
// 域名嗅探
// ============================================================
const SNIFF_SECTIONS = [
  { note: '域名嗅探 sniffer：从 TLS/HTTP/QUIC 握手中恢复域名，增强规则匹配（尤其 fake-ip / 纯 IP 场景）。' },
  { title: '基础', fields: [
    { path: 'sniffer.enable', label: '启用嗅探', type: 'bool', optional: true },
    { path: 'sniffer.force-dns-mapping', label: '强制 DNS 映射', type: 'select', allowEmpty: true, optional: true, bool: true, options: [[true, '开启'], [false, '关闭']], desc: '内核默认开启；对解析后 IP 的连接映射回域名再匹配规则' },
    { path: 'sniffer.parse-pure-ip', label: '解析纯 IP 请求', type: 'select', allowEmpty: true, optional: true, bool: true, options: [[true, '开启'], [false, '关闭']], desc: '内核默认开启；目标是纯 IP 的连接也进行嗅探' },
    { path: 'sniffer.override-destination', label: '覆盖目标地址', type: 'select', allowEmpty: true, optional: true, bool: true, options: [[true, '开启'], [false, '关闭']], desc: '内核默认开启；用嗅探出的域名覆盖连接的目标 IP' },
  ]},
  { title: '协议端口与覆盖', fields: [
    { path: 'sniffer.sniff.HTTP.ports', label: 'HTTP 监听端口', type: 'numlist', optional: true, hint: '如 80, 8080-8880（支持范围/逗号）' },
    { path: 'sniffer.sniff.HTTP.override-destination', label: 'HTTP 覆盖目标地址', type: 'bool', optional: true },
    { path: 'sniffer.sniff.TLS.ports', label: 'TLS 监听端口', type: 'numlist', optional: true, hint: '如 443, 8443' },
    { path: 'sniffer.sniff.TLS.override-destination', label: 'TLS 覆盖目标地址', type: 'bool', optional: true },
    { path: 'sniffer.sniff.QUIC.ports', label: 'QUIC 监听端口', type: 'numlist', optional: true, hint: '如 443' },
    { path: 'sniffer.sniff.QUIC.override-destination', label: 'QUIC 覆盖目标地址', type: 'bool', optional: true },
  ]},
  { title: '嗅探名单', fields: [
    { path: 'sniffer.force-domain', label: '强制嗅探的域名', type: 'list', optional: true, hint: '如 +.v2ex.com' },
    { path: 'sniffer.skip-domain', label: '跳过嗅探的域名', type: 'list', optional: true, hint: '如 Mijia Cloud / +.apple.com' },
    { path: 'sniffer.skip-src-address', label: '跳过来源地址段', type: 'list', optional: true, hint: 'CIDR' },
    { path: 'sniffer.skip-dst-address', label: '跳过目标地址段', type: 'list', optional: true, hint: 'CIDR' },
  ]},
];
export function renderSniff(el) { return renderKeepScroll(() => renderSections(el, SNIFF_SECTIONS)); }

// ============================================================
// 入站 listeners 编辑器
// ============================================================
const IN_TYPES = [
  ['http', 'http'],
  ['socks', 'socks'],
  ['mixed', 'mixed 混合'],
  ['redirect', 'redirect 透明'],
  ['tproxy', 'tproxy 透明'],
  ['shadowsocks', 'shadowsocks'],
  ['vmess', 'vmess'],
  ['vless', 'vless'],
  ['trojan', 'trojan'],
  ['anytls', 'anytls'],
  ['mieru', 'mieru'],
  ['sudoku', 'sudoku'],
  ['tuic', 'tuic（v4 token / v5 users）'],
  ['shadowquic', 'shadowquic'],
  ['hysteria2', 'hysteria2'],
  ['hysteria2-realm', 'hysteria2-realm'],
  ['trusttunnel', 'trusttunnel'],
  ['tunnel', 'tunnel 端口转发'],
  ['snell', 'snell'],
  ['cns', 'cns'],
];
const IN_TEMPLATES = {
  mixed:       { name: 'mixed-in', type: 'mixed', port: 7890, listen: '0.0.0.0' },
  http:        { name: 'http-in', type: 'http', port: 7891, listen: '0.0.0.0' },
  socks:       { name: 'socks-in', type: 'socks', port: 7892, listen: '0.0.0.0' },
  redirect:    { name: 'redirect-in', type: 'redirect', port: 7893, listen: '0.0.0.0' },
  tproxy:      { name: 'tproxy-in', type: 'tproxy', port: 7894, listen: '0.0.0.0' },
  tunnel:      { name: 'tunnel-in', type: 'tunnel', port: 10090, listen: '0.0.0.0', network: ['tcp', 'udp'], target: 'www.example.com:80' },
  shadowsocks: { name: 'ss-in', type: 'shadowsocks', port: 10000, listen: '0.0.0.0', cipher: 'aes-256-gcm', password: '密码' },
  vmess:       { name: 'vmess-in', type: 'vmess', port: 10001, listen: '0.0.0.0', users: [{ username: 'user1', uuid: '', alterId: 0 }] },
  vless:       { name: 'vless-in', type: 'vless', port: 10002, listen: '0.0.0.0', users: [{ username: 'user1', uuid: '' }] },
  trojan:      { name: 'trojan-in', type: 'trojan', port: 10003, listen: '0.0.0.0', users: [{ username: 'user1', password: '' }], certificate: './server.crt', 'private-key': './server.key' },
  snell:       { name: 'snell-in', type: 'snell', port: 10815, listen: '0.0.0.0', psk: 'snell-psk', version: 4 },
  anytls:      { name: 'anytls-in', type: 'anytls', port: 10018, listen: '0.0.0.0', users: { user1: 'password1' }, certificate: './server.crt', 'private-key': './server.key' },
  mieru:       { name: 'mieru-in', type: 'mieru', port: 10019, listen: '0.0.0.0', transport: 'TCP', users: { user1: 'password1' } },
  sudoku:      { name: 'sudoku-in', type: 'sudoku', port: 8443, listen: '0.0.0.0', key: 'server-public-key-or-uuid', 'aead-method': 'chacha20-poly1305' },
  trusttunnel: { name: 'trusttunnel-in', type: 'trusttunnel', port: 10021, listen: '0.0.0.0', users: [{ username: 'user1', password: 'pass1' }], certificate: './server.crt', 'private-key': './server.key', 'congestion-controller': 'bbr' },
  hysteria2:   { name: 'hy2-in', type: 'hysteria2', port: 10004, listen: '0.0.0.0', users: { user1: 'password1' }, certificate: './server.crt', 'private-key': './server.key' },
  'hysteria2-realm': { name: 'hy2realm-in', type: 'hysteria2-realm', port: 10820, listen: '0.0.0.0', token: 'public' },
  shadowquic:  { name: 'sq-in', type: 'shadowquic', port: 10822, listen: '0.0.0.0', users: [{ username: 'user', password: 'pass' }], 'jls-upstream': { addr: 'www.example.com:443' } },
  tuic:        { name: 'tuic-in', type: 'tuic', port: 10005, listen: '0.0.0.0', users: { '00000000-0000-0000-0000-000000000000': 'password1' }, certificate: './server.crt', 'private-key': './server.key' },
  cns:         { name: 'cns-in', type: 'cns', port: 23333, listen: '0.0.0.0', key: 'Meng', flag: 'httpUDP', udp: true },
};
// 需要 TLS 证书字段的类型
const IN_TLS_TYPES = new Set(['vmess', 'vless', 'trojan', 'hysteria2', 'tuic', 'anytls', 'trusttunnel', 'hysteria2-realm']);
// 支持 REALITY / 传输层（ws、grpc）的类型
const IN_REALITY_TYPES = new Set(['vmess', 'vless', 'trojan']);
const IN_TRANSPORT_TYPES = new Set(['vmess', 'vless', 'trojan']);
// 支持 mux-option 的类型
const IN_MUX_TYPES = new Set(['vmess', 'vless', 'trojan', 'hysteria2', 'tuic', 'shadowsocks']);
// 支持 shadow-tls / res-tls / jls-config 伪装层的类型
const IN_DISGUISE_TYPES = new Set(['vmess', 'vless', 'trojan']);

// TLS 伪装层：shadow-tls / res-tls / jls-config
const IN_DISGUISE_FIELDS = [
  { path: 'shadow-tls.enable', label: '启用 ShadowTLS', type: 'bool', optional: true },
  { path: 'shadow-tls.version', label: 'ShadowTLS 版本', type: 'select', allowEmpty: true, num: true, options: [['1', 'v1'], ['2', 'v2'], ['3', 'v3']] },
  { path: 'shadow-tls.password', label: 'ShadowTLS 密码(v2)', type: 'text', optional: true },
  { path: 'shadow-tls.handshake.dest', label: 'ShadowTLS 握手目标', type: 'text', optional: true, placeholder: 'www.example.com:443' },
  { path: 'res-tls.enable', label: '启用 RestTLS', type: 'bool', optional: true },
  { path: 'res-tls.dest', label: 'RestTLS 目标', type: 'text', optional: true, placeholder: 'www.example.com:443' },
  { path: 'res-tls.password', label: 'RestTLS 密码', type: 'text', optional: true },
  { path: 'jls-config.enable', label: '启用 JLS', type: 'bool', optional: true },
  { path: 'jls-config.dest', label: 'JLS 回落目标', type: 'text', optional: true, placeholder: 'www.example.com:443' },
  { path: 'jls-config.sni', label: 'JLS SNI', type: 'text', optional: true, desc: '留空时从 dest 推导' },
];

// 无监听端口的类型（接管型）
const IN_NO_PORT = new Set();
const IN_COMMON = [
  { path: 'port', label: '监听端口', type: 'number' },
  { path: 'ports', label: '多端口/端口范围', type: 'text', optional: true, placeholder: '如 10001-10010（与端口二选一）', desc: '可选，段范围字符串' },
  { path: 'listen', label: '监听地址', type: 'text', optional: true, placeholder: '0.0.0.0' },
  { path: 'udp', label: '监听 UDP', type: 'bool', optional: true, def: true, desc: '内核默认开启' },
  { path: 'proxy', label: '转发到代理/代理组', type: 'select', allowEmpty: true, emptyLabel: '默认（走路由规则）', options: [], desc: '入站流量不走路由，直接交给指定代理' },
  { path: 'rule', label: '子规则 sub-rules', type: 'text', optional: true, desc: '指定 sub-rules 中的规则组名' },
  { path: 'routing-mark', label: 'routing-mark', type: 'number', optional: true, desc: '为监听 socket 设置 routing-mark，仅 Linux 有效' },
];
// users 为必填的入站协议 → 其「主字段」名。
// 依据内核结构体：vmess/vless/trojan 的 users 标签无 omitempty。
const IN_USERS_REQUIRED = { vmess: 'uuid', vless: 'uuid', trojan: 'password' };

const IN_EXTRA = {
  http:        [{ path: 'users', label: '用户认证', type: 'userlist', optional: true,
                desc: '留空则沿用全局 authentication；添加后仅对本入站生效',
                columns: [{ key: 'username', label: '用户名', required: true }, { key: 'password', label: '密码', required: true }] }],
  socks:       [{ path: 'users', label: '用户认证', type: 'userlist', optional: true,
                desc: '留空则沿用全局 authentication；添加后仅对本入站生效',
                columns: [{ key: 'username', label: '用户名', required: true }, { key: 'password', label: '密码', required: true }] }],
  mixed:       [{ path: 'users', label: '用户认证', type: 'userlist', optional: true,
                desc: '留空则沿用全局 authentication；添加后仅对本入站生效',
                columns: [{ key: 'username', label: '用户名', required: true }, { key: 'password', label: '密码', required: true }] }],
  shadowsocks: [{ path: 'cipher', label: '加密方式 cipher', type: 'text', optional: true, placeholder: 'aes-256-gcm / 2022-blake3-aes-256-gcm' },
                { path: 'password', label: '密码', type: 'text', optional: true, desc: '2022 系列加密要求 base64 形式的密钥' }],
  vmess:       [{ path: 'users', label: '用户', type: 'userlist',
                desc: '必填，至少一个用户。UUID 为标准 36 位格式，可点「生成」自动创建',
                columns: [{ key: 'username', label: '用户名', placeholder: '任意标识，如 user1' },
                          { key: 'uuid', label: 'UUID', required: true, uuid: true, placeholder: '9d0cb9d0-964f-4ef6-897d-6c6b3ccf9e68' },
                          { key: 'alterId', label: 'alterId', num: true, def: 0, placeholder: '0（新版填 0）' }] },
                { path: 'mkcp-config.enable', label: '启用 mKCP', type: 'bool', optional: true, desc: 'v2ray 兼容的 mKCP 传输层' },
                { path: 'mkcp-config.mtu', label: 'mKCP MTU', type: 'number', optional: true, placeholder: '1350' },
                { path: 'mkcp-config.tti', label: 'mKCP 传输间隔(ms)', type: 'number', optional: true, placeholder: '50' },
                { path: 'mkcp-config.uplink-capacity', label: 'mKCP 上行(MB/s)', type: 'number', optional: true, placeholder: '5' },
                { path: 'mkcp-config.downlink-capacity', label: 'mKCP 下行(MB/s)', type: 'number', optional: true, placeholder: '20' },
                { path: 'mkcp-config.congestion', label: 'mKCP 拥塞控制', type: 'bool', optional: true },
                { path: 'mkcp-config.seed', label: 'mKCP 混淆种子', type: 'text', optional: true },
                { path: 'mkcp-config.header', label: 'mKCP 伪装包头', type: 'select', allowEmpty: true,
                  options: [['none', 'none'], ['srtp', 'srtp'], ['utp', 'utp'], ['wechat-video', 'wechat-video'], ['dtls', 'dtls'], ['wireguard', 'wireguard']] }],
  vless:       [{ path: 'users', label: '用户', type: 'userlist',
                desc: '必填，至少一个用户。另需填 TLS 证书或 reality-config，否则内核拒绝启动',
                columns: [{ key: 'username', label: '用户名', placeholder: '任意标识，如 user1' },
                          { key: 'uuid', label: 'UUID', required: true, uuid: true, placeholder: '9d0cb9d0-964f-4ef6-897d-6c6b3ccf9e68' },
                          { key: 'flow', label: 'flow 流控', placeholder: '留空或 xtls-rprx-vision' }] },
                { path: 'decryption', label: 'VLESS encryption 服务端串', type: 'textarea', optional: true,
                  placeholder: 'mlkem768x25519plus.native/xorpub/random.600s/0s.(私钥)...',
                  desc: '填写后可免 TLS。由 mihomo generate vless-x25519 / vless-mlkem768 生成' },
                { path: 'allow-insecure', label: '允许不加密 allow-insecure', type: 'bool', optional: true,
                  desc: '仅用于前置 nginx/caddy 的场景；否则证书、REALITY、decryption 至少配一项' },
                { path: 'xhttp-config.path', label: 'XHTTP 路径', type: 'text', optional: true, placeholder: '/', desc: '填写后启用 XHTTP 传输层' },
                { path: 'xhttp-config.host', label: 'XHTTP Host', type: 'text', optional: true },
                { path: 'xhttp-config.mode', label: 'XHTTP 模式', type: 'select', allowEmpty: true,
                  options: [['auto', 'auto'], ['stream-one', 'stream-one'], ['stream-up', 'stream-up'], ['packet-up', 'packet-up']] }],
  trojan:      [{ path: 'users', label: '用户', type: 'userlist',
                desc: '必填，至少一个用户。另需填 TLS 证书 / reality-config / ss-option 之一',
                columns: [{ key: 'username', label: '用户名', placeholder: '任意标识，如 user1' },
                          { key: 'password', label: '密码', required: true, placeholder: '连接口令' }] },
                { path: 'ss-option.enabled', label: '启用 Shadowsocks 套壳', type: 'bool', optional: true, desc: '等价 trojan-go 的 shadowsocks 配置' },
                { path: 'ss-option.method', label: 'SS 加密方式', type: 'select', allowEmpty: true,
                  options: [['aes-128-gcm', 'aes-128-gcm'], ['aes-256-gcm', 'aes-256-gcm'], ['chacha20-ietf-poly1305', 'chacha20-ietf-poly1305']] },
                { path: 'ss-option.password', label: 'SS 密码', type: 'text', optional: true },
                { path: 'allow-insecure', label: '允许不加密 allow-insecure', type: 'bool', optional: true,
                  desc: '仅用于前置 nginx/caddy 的场景；否则证书、REALITY、ss-option 至少配一项' }],
  hysteria2:   [{ path: 'users', label: '用户（每行「用户名: 密码」）', type: 'maptext', optional: true,
                placeholder: 'user1: password1\nuser2: password2', desc: '映射形式；需同时配置 TLS 证书' },
                { path: 'masquerade', label: '伪装站点 masquerade', type: 'text', optional: true, placeholder: 'https://bing.com' },
                { path: 'obfs', label: '混淆 obfs', type: 'text', optional: true, placeholder: 'salamander' },
                { path: 'obfs-password', label: '混淆密码', type: 'text', optional: true },
                { path: 'up', label: '上行速率 up', type: 'text', optional: true, placeholder: '1000（默认 Mbps）' },
                { path: 'down', label: '下行速率 down', type: 'text', optional: true, placeholder: '1000（默认 Mbps）' },
                { path: 'ignore-client-bandwidth', label: '忽略客户端带宽', type: 'bool', optional: true, desc: '开启后固定使用 BBR' },
                { path: 'alpn', label: 'ALPN', type: 'list', optional: true, hint: 'h3' },
                { path: 'bbr-profile', label: 'BBR 策略', type: 'select', allowEmpty: true,
                  options: [['standard', 'standard'], ['conservative', 'conservative'], ['aggressive', 'aggressive']] },
                { path: 'max-idle-time', label: '最大空闲(ms)', type: 'number', optional: true },
                { path: 'cwnd', label: '拥塞窗口 cwnd', type: 'number', optional: true }],
  tuic:        [{ path: 'users', label: 'v5 用户（每行「UUID: 密码」）', type: 'maptext', optional: true,
                placeholder: '00000000-0000-0000-0000-000000000000: password1',
                desc: '键必须是 UUID、值是密码；与 token(v4) 至少填一项' },
                { path: 'token', label: 'token v4（与 users 二选一）', type: 'list', optional: true, hint: 'TOKEN' },
                { path: 'congestion-controller', label: '拥塞控制', type: 'select', allowEmpty: true, options: [['cubic','cubic'],['bbr','bbr'],['new_reno','new_reno']] },
                { path: 'max-idle-time', label: '最大空闲（ms）', type: 'number', optional: true },
                { path: 'max-udp-relay-packet-size', label: '最大 UDP 中继包', type: 'number', optional: true },
                { path: 'authentication-timeout', label: '认证超时(ms)', type: 'number', optional: true, placeholder: '1000' },
                { path: 'alpn', label: 'ALPN', type: 'list', optional: true, hint: 'h3' },
                { path: 'cwnd', label: '拥塞窗口 cwnd', type: 'number', optional: true }],
  anytls:      [{ path: 'users', label: '用户（每行「用户名: 密码」）', type: 'maptext', optional: true,
                placeholder: 'user1: password1', desc: '映射形式；certificate 与 private-key 必填' },
                { path: 'padding-scheme', label: '填充策略 padding-scheme', type: 'list', optional: true, hint: '如 stop=8' }],
  tunnel:      [{ path: 'target', label: '转发目标 target', type: 'text', optional: true, placeholder: 'www.example.com:80' },
                { path: 'network', label: '转发网络', type: 'list', optional: true, hint: 'tcp, udp' }],
  snell:       [{ path: 'psk', label: 'PSK 密钥', type: 'text', optional: true },
                { path: 'version', label: '版本 version', type: 'select', allowEmpty: true, options: [['1','v1'],['2','v2'],['3','v3'],['4','v4'],['5','v5']] },
                { path: 'obfs-opts.mode', label: '混淆模式', type: 'select', allowEmpty: true, options: [['http','http'],['tls','tls']] },
                { path: 'obfs-opts.host', label: '混淆 Host', type: 'text', optional: true }],
  mieru:       [{ path: 'transport', label: '传输 transport', type: 'select', allowEmpty: true, options: [['TCP','TCP'],['UDP','UDP']] },
                { path: 'users', label: '用户（每行「用户名: 密码」）', type: 'maptext', optional: true,
                  placeholder: 'user1: password1' },
                { path: 'traffic-pattern', label: '流量模式 traffic-pattern', type: 'text', optional: true },
                { path: 'user-hint-is-mandatory', label: '强制 user-hint', type: 'bool', optional: true }],
  sudoku:      [{ path: 'key', label: '密钥 key', type: 'text', optional: true },
                { path: 'aead-method', label: 'AEAD 算法', type: 'select', allowEmpty: true, options: [['chacha20-poly1305','chacha20-poly1305'],['aes-128-gcm','aes-128-gcm'],['none','none']] },
                { path: 'padding-min', label: '最小填充率', type: 'number', optional: true },
                { path: 'padding-max', label: '最大填充率', type: 'number', optional: true },
                { path: 'table-type', label: '表类型 table-type', type: 'select', allowEmpty: true, options: [['prefer_ascii','prefer_ascii'],['prefer_entropy','prefer_entropy'],['up_ascii_down_entropy','up_ascii_down_entropy'],['up_entropy_down_ascii','up_entropy_down_ascii']] },
                { path: 'enable-pure-downlink', label: '纯 Sudoku 下行', type: 'bool', optional: true },
                { path: 'handshake-timeout', label: '握手超时（秒）', type: 'number', optional: true },
                { path: 'httpmask.disable', label: '禁用 HTTP 伪装', type: 'bool', optional: true },
                { path: 'httpmask.mode', label: 'HTTP 伪装模式', type: 'select', allowEmpty: true, options: [['legacy','legacy'],['stream','stream'],['poll','poll'],['auto','auto'],['ws','ws']] },
                { path: 'httpmask.path-root', label: '伪装路径前缀', type: 'text', optional: true },
                { path: 'fallback', label: 'HTTP 回退地址', type: 'text', optional: true }],
  trusttunnel: [{ path: 'network', label: '网络（http2+http3）', type: 'list', optional: true, hint: 'tcp, udp' },
                { path: 'congestion-controller', label: '拥塞控制', type: 'select', allowEmpty: true, options: [['cubic','cubic'],['bbr','bbr'],['new_reno','new_reno']] },
                { path: 'bbr-profile', label: 'BBR 策略', type: 'select', allowEmpty: true, options: [['standard','standard'],['conservative','conservative'],['aggressive','aggressive']] }],
  'hysteria2-realm': [{ path: 'token', label: 'Bearer token', type: 'text', optional: true },
                { path: 'max-realms', label: '最大 realm 总数', type: 'number', optional: true },
                { path: 'max-realms-per-ip', label: '单 IP 最大 realm 数', type: 'number', optional: true },
                { path: 'trusted-proxy-header', label: '可信代理头', type: 'text', optional: true, placeholder: 'X-Forwarded-For' },
                { path: 'realm-name-pattern', label: 'realm 名称正则', type: 'text', optional: true },
                { path: 'alpn', label: 'ALPN', type: 'list', optional: true, hint: 'h2, http/1.1' }],
  shadowquic:  [{ path: 'jls-upstream.addr', label: 'JLS 上游 jls-upstream.addr', type: 'text', optional: true, placeholder: 'www.example.com:443' },
                { path: 'jls-upstream.sni', label: 'JLS 上游 SNI', type: 'text', optional: true },
                { path: 'alpn', label: 'ALPN', type: 'list', optional: true, hint: 'h3' },
                { path: 'quic-versions', label: 'QUIC 版本', type: 'text', optional: true, placeholder: 'v1' },
                { path: 'zero-rtt', label: '0-RTT', type: 'bool', optional: true },
                { path: 'congestion-controller', label: '拥塞控制', type: 'select', allowEmpty: true, options: [['cubic','cubic'],['bbr','bbr'],['new_reno','new_reno']] },
                { path: 'ignore-client-bandwidth', label: '忽略客户端带宽声明', type: 'bool', optional: true }],
  cns:         [{ path: 'key', label: '密钥 key', type: 'text', optional: true, placeholder: 'Meng', desc: '对应 Proxy_key，省略默认 Meng' },
                { path: 'password', label: '密码 password', type: 'text', optional: true, desc: '对应 Encrypt_password，空则不 XOR' },
                { path: 'flag', label: 'UDP 标志 flag', type: 'text', optional: true, placeholder: 'httpUDP', desc: '对应 Udp_flag；握手里出现该行即走 UDP-over-TCP' }],
};
const IN_TLS_FIELDS = [
  { path: 'certificate', label: '证书 certificate', type: 'text', optional: true, placeholder: './server.crt', desc: 'PEM 内容或证书路径' },
  { path: 'private-key', label: '私钥 private-key', type: 'text', optional: true, placeholder: './server.key', desc: 'PEM 内容或私钥路径，需与证书同时填写' },
  { path: 'client-auth-type', label: 'mTLS 客户端校验', type: 'select', allowEmpty: true, emptyLabel: '不校验（默认）',
    options: [['request', 'request'], ['require-any', 'require-any'], ['verify-if-given', 'verify-if-given'], ['require-and-verify', 'require-and-verify']],
    desc: '选 verify-if-given / require-and-verify 时，下方客户端证书必填' },
  { path: 'client-auth-cert', label: 'mTLS 客户端证书', type: 'text', optional: true, desc: 'PEM 内容或证书路径' },
  { path: 'ech-key', label: 'ECH 密钥 ech-key', type: 'textarea', optional: true,
    placeholder: '-----BEGIN ECH KEYS-----\n...\n-----END ECH KEYS-----', desc: '可由 mihomo generate ech-keypair <域名> 生成' },
];

// REALITY（vmess / vless / trojan 共用）
const IN_REALITY_FIELDS = [
  { path: 'reality-config.dest', label: 'REALITY 目标 dest', type: 'text', optional: true, placeholder: 'test.com:443', desc: '偷取证书的真实站点；填写后即启用 REALITY（不可与证书同时使用）' },
  { path: 'reality-config.private-key', label: 'REALITY 私钥', type: 'text', optional: true, desc: '由 mihomo generate reality-keypair 生成' },
  { path: 'reality-config.short-id', label: 'REALITY short-id', type: 'list', optional: true, hint: '0123456789abcdef' },
  { path: 'reality-config.server-names', label: 'REALITY server-names', type: 'list', optional: true, hint: 'test.com' },
  { path: 'reality-config.max-time-difference', label: '最大时间偏差(μs)', type: 'number', optional: true },
  { path: 'reality-config.proxy', label: 'REALITY 回落出口', type: 'text', optional: true },
];

// 传输层（vmess / vless / trojan 共用）
const IN_TRANSPORT_FIELDS = [
  { path: 'ws-path', label: 'WebSocket 路径 ws-path', type: 'text', optional: true, placeholder: '/', desc: '非空即开启 WebSocket 传输层' },
  { path: 'grpc-service-name', label: 'gRPC 服务名', type: 'text', optional: true, placeholder: 'GunService', desc: '非空即开启 gRPC 传输层' },
];

// Multiplex（多数协议共用）
const IN_MUX_FIELDS = [
  { path: 'mux-option.padding', label: 'Mux 填充', type: 'bool', optional: true },
  { path: 'mux-option.brutal.enabled', label: 'Brutal 拥塞控制', type: 'bool', optional: true },
  { path: 'mux-option.brutal.up', label: 'Brutal 上行(Mbps)', type: 'number', optional: true },
  { path: 'mux-option.brutal.down', label: 'Brutal 下行(Mbps)', type: 'number', optional: true },
];

function inArr() {
  return Array.isArray(state.cfg.listeners) ? state.cfg.listeners : [];
}

// 删除入站后的统一落点：列表空了也保留顶层 listeners 字段（文本层塌缩成 `listeners: []`）。
// 不能再 delete state.cfg.listeners：整块被删后，块内「注释保留」的条目段就丢了它所属的那行
// 顶格 `listeners:`（残注释被挂到上一个顶层键下面），行式手术都以顶格 `listeners:` 定位该块。
function setInboundList(list) {
  state.cfg.listeners = Array.isArray(list) ? list : [];
}

function renderTunCard() {
  let open = false;
  const body = h('div', { class: 'tun-fold-body' });
  const toggle = createCollapseButton(false, () => setOpen(!open), '应用名单');
  const setOpen = (v) => {
    open = !!v;
    body.hidden = !open;
    // 收起时卡体不占高度：.card-head 的 10px 下间距会变成卡片下沿多出来的一条空白，
    // 「应用名单」文字和「展开」按钮看着整体偏上、不居中（工具页锚点面板折叠卡一直是
    // 这么处理的，这里对齐同样的做法）。
    head.style.marginBottom = open ? '' : '0';
    syncCollapseButton(toggle, open, '应用名单');
  };
  toggle.onclick = (e) => { e.stopPropagation(); setOpen(!open); };
  const head = h('div', { class: 'card-head', style: 'cursor:pointer' },
    h('h3', { text: '应用名单' }), toggle);

  // 默认收起；展开后仍沿用原来的字段分组和配置编辑逻辑。
  TUN_SECTIONS.forEach(s => {
    if (s.note) body.append(note(s.note, s.noteCls));
    if (s.title) body.append(groupTitle(s.title));
    (s.fields || []).forEach(f => body.append(fieldRow(f, state.cfg)));
  });
  const c = card();
  c.append(head, body);
  bindCollapsibleCard(c, head, body, toggle, () => setOpen(!open));
  // 明确初始化为收起；仅把按钮文案设为「展开」不会自动隐藏 body。
  setOpen(false);
  return c;
}

export function renderInbound(el) { return renderKeepScroll(() => renderInboundCore(el)); }
function renderInboundCore(el) {
  renderSections(el, INBOUND_PORTS);
  el.append(renderTunCard());
  el.prepend(note('入站接管：<b>代理端口</b>（固定端口）/ <b>应用名单</b>（Tproxy 生效）/ <b>监听器</b>（追加入站，各类协议）。'));
  const list = inArr();

  // 统一为规则集合单卡样式
  const inCard = card();
  const addBtn = h('button', { class: 'btn sm pri', text: '＋ 添加监听器', onclick: () => {
    const t = deepClone(IN_TEMPLATES[IN_TYPES[0][0]]);
    delete t.name;
    editInSheet(list.length, t, true);
  } });
  inCard.append(h('div', { class: 'card-head' }, h('h3', { text: `${list.length} 个监听器` }), addBtn));
  if (!list.length) { inCard.append(h('div', { class: 'empty', text: '暂无监听器，点击右上角添加' })); }
  else {
    list.forEach((l, i) => {
      if (!l || typeof l !== 'object') return;
      if (l.type === 'ebpf') return;   // eBPF 入站已移除：老配置残留条目不在面板展示
      const detail = `${l.listen || '0.0.0.0'}:${l.port ?? (l.ports || '')}${l.proxy ? ' → ' + l.proxy : ''}`;
      inCard.append(h('div', { class: 'rule-item ep-row' },
        h('div', { class: 'ep-main' },
          h('div', { class: 'ep-title' },
            h('span', { class: 'ep-name', text: l.name || '(未命名)' }), badge(l.type || '?', 'b')),
          h('div', { class: 'ep-url', text: detail })),
        h('span', { class: 'ep-acts' },
          h('button', { class: 'mini-btn', text: '✎', onclick: () => editInSheet(i, l, false) }),
          h('button', { class: 'mini-btn', text: '×', onclick: () => {
            confirmSheet('删除监听器', `确定删除「${l.name || l.type || '监听器'}」？`, '删除', () => {
              if (!inboundRemoveKeepText(i)) { list.splice(i, 1); setInboundList(list); markDirty(); }
              requestServiceRestartOnSave();
              renderInbound(el);
            }, '取消', true);
          } }))));
    });
  }
  el.append(inCard);

  function editInSheet(idx, obj, isNew) {
    const target = deepClone(obj);
    const oldName = isNew ? '' : obj.name;

    const nameInput = h('input', { type: 'text', value: oldName || target.name || (isNew ? (target.type || '') + '-in' : ''), placeholder: '监听器名称（唯一），默认按协议生成，可修改', style: 'width:100%' });
    delete target.name;

    // 协议：新建 = 可选（切换后表单就地重建，已填名称保留）；编辑 = 只读
    let protoNode;
    if (isNew) {
      const pSel = selectCtl(IN_TYPES, target.type, { title: '选择监听器协议' });
      pSel.addEventListener('change', () => {
        const t = deepClone(IN_TEMPLATES[pSel.value] || IN_TEMPLATES[IN_TYPES[0][0]]);
        delete t.name;
        const nm = (nameInput.value || '').trim();
        // 名称仍是上一个协议的默认名（没改过）→ 跟随新协议更新；用户改过则保留
        if (nm && nm !== (target.type || '') + '-in') t.name = nm;
        editInSheet(idx, t, true); // openSheet 会整层替换内容，原地重建
      });
      protoNode = h('div', { class: 'f-row', style: 'margin-bottom:6px' },
        h('div', { class: 'f-label' }, '协议类型', h('div', { class: 'f-desc', text: '切换协议会重建表单；未改名的跟随协议更新默认名' })),
        h('div', { class: 'f-ctl', style: 'max-width:60%' }, pSel));
    } else {
      protoNode = h('div', { class: 'kv', style: 'padding:2px 0 8px' }, h('span', { class: 'k', text: '协议类型' }), h('span', { class: 'v', text: target.type }));
    }


    const box = h('div', {});
    // 转发目标：改用选择项弹窗（DIRECT/REJECT/GLOBAL + 代理组 + 节点）
    const inCommon = (IN_NO_PORT.has(target.type) ? IN_COMMON.filter(f => !['port', 'ports', 'listen', 'udp'].includes(f.path)) : IN_COMMON)
      .map(f => (f.path === 'proxy' ? Object.assign({}, f, { options: proxyTargetOptions(target.proxy) }) : f));
    inCommon.forEach(f => box.append(fieldRow(f, target)));
    (IN_EXTRA[target.type] || []).forEach(f => box.append(fieldRow(f, target)));
    const tlsBox = h('div', {});
    if (IN_TLS_TYPES.has(target.type)) IN_TLS_FIELDS.forEach(f => tlsBox.append(fieldRow(f, target)));
    // 传输层 / REALITY / 伪装层 / Mux：按协议能力分段渲染，折叠在各自标题下
    const trBox = h('div', {});
    if (IN_TRANSPORT_TYPES.has(target.type)) IN_TRANSPORT_FIELDS.forEach(f => trBox.append(fieldRow(f, target)));
    const realityBox = h('div', {});
    if (IN_REALITY_TYPES.has(target.type)) IN_REALITY_FIELDS.forEach(f => realityBox.append(fieldRow(f, target)));
    const disgBox = h('div', {});
    if (IN_DISGUISE_TYPES.has(target.type)) IN_DISGUISE_FIELDS.forEach(f => disgBox.append(fieldRow(f, target)));
    const muxBox = h('div', {});
    if (IN_MUX_TYPES.has(target.type)) IN_MUX_FIELDS.forEach(f => muxBox.append(fieldRow(f, target)));

    // 其他/高级参数兜底（表单覆盖之外的任意官方字段）
    const secFields = [
      ...(IN_TLS_TYPES.has(target.type) ? IN_TLS_FIELDS : []),
      ...(IN_TRANSPORT_TYPES.has(target.type) ? IN_TRANSPORT_FIELDS : []),
      ...(IN_REALITY_TYPES.has(target.type) ? IN_REALITY_FIELDS : []),
      ...(IN_DISGUISE_TYPES.has(target.type) ? IN_DISGUISE_FIELDS : []),
      ...(IN_MUX_TYPES.has(target.type) ? IN_MUX_FIELDS : []),
    ];
    // 只取路径首段：嵌套字段（如 reality-config.dest）整棵子树都由表单接管
    const shown = new Set(['name', 'type',
      ...IN_COMMON.map(f => f.path.split('.')[0]),
      ...(IN_EXTRA[target.type] || []).map(f => f.path.split('.')[0]),
      ...secFields.map(f => f.path.split('.')[0])]);
    const advArea = h('textarea', { style: 'width:100%;font-family:ui-monospace,monospace;font-size:12px', placeholder: 'reality-config:\n  short-id: xxxx\n  dest: dl.google.com:443' });
    const rest = {};
    Object.keys(target).forEach(k => { if (k !== 'type' && !shown.has(k)) rest[k] = target[k]; });
    if (Object.keys(rest).length) advArea.value = jsyaml.dump(rest, { lineWidth: -1 });

    const close = openSheet(isNew ? '新建监听器' : `编辑监听器 — ${oldName}`,
      nameInput,
      protoNode,
      box,
      trBox.children.length ? h('div', { class: 'group-title', text: '传输层' }) : null,
      trBox,
      tlsBox.children.length ? h('div', { class: 'group-title', text: 'TLS 证书' }) : null,
      tlsBox,
      realityBox.children.length ? h('div', { class: 'group-title', text: 'REALITY' }) : null,
      realityBox,
      disgBox.children.length ? h('div', { class: 'group-title', text: 'TLS 伪装（ShadowTLS / RestTLS / JLS）' }) : null,
      disgBox,
      muxBox.children.length ? h('div', { class: 'group-title', text: 'Multiplex' }) : null,
      muxBox,
      h('div', { class: 'group-title', text: '其他参数（YAML，可选）' }),
      h('div', { class: 'f-desc', style: 'margin-bottom:6px', text: '表单未覆盖的字段在此补充，保存时并入' }),
      advArea,
      h('div', { style: 'display:flex;gap:10px;margin-top:12px' },
        h('button', { class: 'btn block', text: '取消', onclick: () => close() }),
        h('button', { class: 'btn block pri', text: '加入待保存', onclick: () => {
          const n = nameInput.value.trim();
          if (!n) { ntoast('请填写名称'); return; }
          const adv = advArea.value.trim();
          let extra = {};
          if (adv) {
            try { extra = jsyaml.load(adv) || {}; if (typeof extra !== 'object' || Array.isArray(extra)) throw new Error('需要是键值对象'); }
            catch (e) { ntoast('其他参数 YAML 错误: ' + e.message, 3000); return; }
          }
          // 表单未覆盖的旧键清掉，使用最新的兜底内容
          Object.keys(target).forEach(k => { if (k !== 'type' && !shown.has(k)) delete target[k]; });
          Object.assign(target, extra);
          const arr = inArr();
          if (arr.some((x, xi) => x && x.name === n && xi !== idx && !(isNew && xi === arr.length))) { ntoast('已存在同名监听器'); return; }
          // users 必填校验：这几个协议的 users 字段在内核里没有 omitempty，
          // 缺失或为空会直接报 "listener: has unset fields: users" 并拒绝启动，
          // 与其让用户启动后才发现，不如在保存这一步就拦下。
          const need = IN_USERS_REQUIRED[target.type];
          if (need) {
            const uv = target.users;
            const empty = !uv
              || (Array.isArray(uv) && uv.filter(x => x && typeof x === 'object' && String(x[need] || '').trim()).length === 0)
              || (!Array.isArray(uv) && typeof uv === 'object' && Object.keys(uv).length === 0);
            if (empty) { ntoast(`${target.type} 入站必须至少配置一个用户（${need} 不能为空）`, 3600); return; }
          }
          // 名称固定为 YAML 第一个键
          const out = { name: n, type: target.type };
          Object.keys(target).forEach(k => { if (k !== 'name' && k !== 'type' && target[k] !== undefined) out[k] = target[k]; });
          if (isNew) arr.push(out); else arr[idx] = out;
          state.cfg.listeners = arr;
          if (markDirty() === false) return;
          close(); renderInbound(el);
        } }),
      ));
  }
}

// ============================================================
// NTP / 流量隧道 / 实验性配置
// ============================================================
export function renderNtp(el) { return renderKeepScroll(() => renderNtpCore(el)); }
function renderNtpCore(el) {
  NTP_DIALER_FIELD.options = policyNames().map(p => [p, p]);
  renderSections(el, NTP_SECTIONS);
}

export function renderExperimental(el) { return renderKeepScroll(() => renderSections(el, EXPERIMENTAL_SECTIONS)); }

function miniBtn(t, fn, disabled = false) {
  const b = h('button', { class: 'mini-btn', text: t, onclick: fn });
  if (disabled) { b.style.opacity = .35; b.style.pointerEvents = 'none'; }
  return b;
}

export function renderTunnels(el) { return renderKeepScroll(() => renderTunnelsCore(el)); }
function renderTunnelsCore(el) {
  el.innerHTML = '';
  el.append(note('流量转发隧道：把本地端口流量转发到目标，可经过代理。单行与对象两种写法分开编辑，保存时合并为一个列表（顺序可能变化，语义不变）。'));
  const all = Array.isArray(state.cfg.tunnels) ? state.cfg.tunnels : [];
  const singles = all.filter(t => typeof t === 'string');
  const objs = all.filter(t => t && typeof t === 'object');
  function commit() {
    const merged = singles.concat(objs);
    if (!merged.length) unset(state.cfg, 'tunnels'); else set(state.cfg, 'tunnels', merged);
    markDirty(); renderTunnels(el);
  }

  // ---- 单行写法 ----
  el.append(groupTitle('单行写法（network,address,target,proxy）'));
  const sCard = card();
  const sInput = h('input', { type: 'text', placeholder: '如 tcp,0.0.0.0:8080,example.com:80,DIRECT', style: 'flex:1' });
  sCard.append(h('div', { style: 'display:flex;gap:8px;margin-bottom:10px' }, sInput,
    h('button', { class: 'btn sm pri', text: '添加', onclick: () => {
      const v = sInput.value.trim();
      if (!v) { ntoast('请填写隧道'); return; }
      if (v.split(',').length < 3) { ntoast('格式至少需要 network,address,target'); return; }
      singles.push(v); sInput.value = ''; commit();
    } })));
  if (!singles.length) sCard.append(h('div', { class: 'empty', text: '暂无单行隧道' }));
  singles.forEach((s, i) => {
    sCard.append(h('div', { class: 'rule-item' },
      h('div', { class: 'rule-line', text: s }),
      miniBtn('✎', () => {
        const input = h('input', { type: 'text', value: s, style: 'width:100%' });
        const close = openSheet('编辑隧道',
          input,
          h('div', { style: 'display:flex;gap:10px;margin-top:12px' },
            h('button', { class: 'btn block', text: '取消', onclick: () => close() }),
            h('button', { class: 'btn block pri', text: '加入待保存', onclick: () => {
              const v = input.value.trim();
              if (!v) { ntoast('隧道不能为空'); return; }
              singles[i] = v; close(); commit();
            } })));
      }),
      miniBtn('×', () => { singles.splice(i, 1); commit(); })));
  });
  el.append(sCard);

  // ---- 对象写法 ----
  el.append(groupTitle('对象写法（network / address / target / proxy）'));
  const oCard = card();
  oCard.append(h('div', { style: 'margin-bottom:10px' },
    h('button', { class: 'btn sm pri', text: '＋ 添加', onclick: () => editTunSheet(-1, { network: 'tcp', address: '', target: '' }, true) })));
  if (!objs.length) oCard.append(h('div', { class: 'empty', text: '暂无对象隧道' }));
  objs.forEach((o, i) => {
    const net = Array.isArray(o.network) ? o.network.join('/') : (o.network || '?');
    oCard.append(h('div', { class: 'rule-item' },
      h('div', { style: 'flex:1;min-width:0' },
        h('div', { style: 'font-weight:650;font-size:14px' }, h('span', { text: `${net}  ${o.address || ''} → ${o.target || ''}` })),
        h('div', { style: 'font-size:12px;color:var(--text-3);margin-top:2px', text: o.proxy ? '经由 ' + o.proxy : '直接转发' })),
      miniBtn('✎', () => editTunSheet(i, o, false)),
      miniBtn('×', () => confirmSheet('删除隧道', `删除「${net} ${o.address || ''}」？`, '删除', () => { objs.splice(i, 1); commit(); }, '取消', true))));
  });
  el.append(oCard);

  function editTunSheet(idx, obj, isNew) {
    const t = deepClone(obj);
    if (Array.isArray(t.network)) t.network = t.network.join('/');
    const box = h('div', {});
    [
      { path: 'network', label: '协议 network', type: 'select', options: [['tcp', 'tcp'], ['udp', 'udp'], ['tcp/udp', 'tcp + udp']] },
      { path: 'address', label: '监听地址 address', type: 'text', placeholder: '如 0.0.0.0:8080' },
      { path: 'target', label: '目标地址 target', type: 'text', placeholder: '如 example.com:80' },
      { path: 'proxy', label: '出口代理 proxy（留空直连）', type: 'select', allowEmpty: true, options: policyNames().map(p => [p, p]) },
    ].forEach(f => box.append(fieldRow(f, t)));
    const close = openSheet(isNew ? '添加对象隧道' : '编辑对象隧道', box,
      h('div', { style: 'display:flex;gap:10px;margin-top:12px' },
        h('button', { class: 'btn block', text: '取消', onclick: () => close() }),
        h('button', { class: 'btn block pri', text: '加入待保存', onclick: () => {
          if (!t.address || !t.target) { ntoast('请填写监听地址与目标地址'); return; }
          if (isNew) objs.push(t); else objs[idx] = t;
          close(); commit();
        } })));
  }
}

// ============================================================
// 配置页显示设置：双列表显示 / 分组隐藏
// ============================================================
// 纯面板显示层设置，不写配置、不动内核：存 localStorage 的 cfg-prefs。
// 「分组隐藏」隐藏的是整块分区入口（全局配置 / DNS / 域名嗅探 / 入站 …），
// 隐藏后子页本身仍在，只是配置首页不再显示这一格，勾回来即可恢复。
const SHOWN_CHECK_SVG = '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5 6.5 12 13 4.5"/></svg>';

// 配置页 ⋯ 浮层菜单：与代理页「显示选项」同一套控件（.proxy-menu-wrap + .proxy-menu）。
// 两项：「双列分组」点了打勾；「分组隐藏」点了收起菜单并打开两列勾选弹层。
function buildCfgMenu(el, rows, cfgPrefs, saveCfgPrefs) {
  const wrap = h('div', { class: 'proxy-menu-wrap' });
  const menu = h('div', { class: 'proxy-menu', role: 'menu', hidden: true });

  const onDocDown = (ev) => { if (!menu.hidden && !wrap.contains(ev.target)) closeMenu(); };
  const onDocKey = (ev) => { if (ev.key === 'Escape' && !menu.hidden) { closeMenu(); btn.focus(); } };
  function closeMenu() {
    if (menu.hidden) return;
    menu.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onDocDown, true);
    document.removeEventListener('keydown', onDocKey, true);
  }
  function openMenu() {
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onDocDown, true);
    document.addEventListener('keydown', onDocKey, true);
  }
  // 切页后按钮随顶栏容器一起被隐藏，监听必须摘掉，所以把 closeMenu 挂出去给 showPage 调
  window.__cfgMenuCloser = closeMenu;

  const btn = h('button', {
    class: 'proxy-menu-btn', type: 'button', title: '配置页显示', 'aria-label': '配置页显示设置',
    'aria-haspopup': 'true', 'aria-expanded': 'false',
    // 与代理页 ⋯ 同款：30px 圆底 + 17px 三点 SVG（用字符 ⋯ 会显小、显淡）
    html: '<svg viewBox="0 0 16 16" width="17" height="17" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.65"/><circle cx="8" cy="8" r="1.65"/><circle cx="13" cy="8" r="1.65"/></svg>',
  });
  btn.addEventListener('click', (ev) => {
    if (ev) ev.stopPropagation();
    if (menu.hidden) openMenu(); else closeMenu();
  });

  // ---- 双列分组 ----
  const twoCheck = h('span', { class: 'proxy-menu-check', html: SHOWN_CHECK_SVG });
  const twoItem = h('button', { class: 'proxy-menu-item', type: 'button', role: 'menuitemcheckbox' },
    h('span', { class: 'proxy-menu-label', text: '双列分组' }), twoCheck);
  const syncTwo = () => {
    const on = !!cfgPrefs.twoCol;
    twoItem.classList.toggle('on', on);
    twoItem.setAttribute('aria-checked', on ? 'true' : 'false');
    twoCheck.hidden = !on;
  };
  twoItem.addEventListener('click', () => {
    cfgPrefs.twoCol = !cfgPrefs.twoCol;
    saveCfgPrefs();
    syncTwo();
    renderConfigHubCore(el);
  });
  syncTwo();

  // ---- 分组隐藏（点了收起菜单，打开分区显示弹层）----
  const hiddenCnt = (cfgPrefs.hidden || []).length;
  const hiddenItem = h('button', { class: 'proxy-menu-item', type: 'button', role: 'menuitem' },
    h('span', { class: 'proxy-menu-label', text: '分组隐藏' }),
    hiddenCnt ? h('span', { class: 'proxy-filter-count', text: String(hiddenCnt) }) : null);
  hiddenItem.addEventListener('click', () => {
    closeMenu();
    openCfgHiddenSheet(el, rows, cfgPrefs, saveCfgPrefs);
  });

  menu.append(twoItem, hiddenItem);
  wrap.append(btn, menu);
  return wrap;
}

// 配置页「分组隐藏」子弹层：两列小卡片勾选，结构与代理页「代理组显示」一致。
// 取消勾选的分区不再出现在配置首页；子页本身还在，勾回来即恢复。
function openCfgHiddenSheet(el, rows, cfgPrefs, saveCfgPrefs) {
  const grid = h('div', { class: 'hidden-group-grid' });
  rows.forEach(r => {
    const shown = !(cfgPrefs.hidden || []).includes(r.page);
    const check = h('span', { class: 'proxy-menu-check', html: SHOWN_CHECK_SVG });
    check.hidden = !shown;
    const item = h('button', { class: 'hidden-group-item' + (shown ? ' on' : ''), type: 'button', role: 'menuitemcheckbox', 'aria-checked': shown ? 'true' : 'false' },
      h('span', { class: 'proxy-menu-label', text: r.title }),
      check);
    item.addEventListener('click', () => {
      const list = new Set(cfgPrefs.hidden || []);
      if (list.has(r.page)) list.delete(r.page);
      else {
        // 至少留一格，否则配置首页会变成空白页
        if (rows.length - list.size <= 1) { ntoast('至少保留一个分区', 1600); return; }
        list.add(r.page);
      }
      cfgPrefs.hidden = [...list];
      saveCfgPrefs();
      renderConfigHubCore(el);
      const now = !list.has(r.page);
      item.classList.toggle('on', now);
      item.setAttribute('aria-checked', now ? 'true' : 'false');
      check.hidden = !now;
    });
    grid.append(item);
  });
  return openChildSheet('分区显示', h('div', { style: 'padding:4px 0' }, grid));
}

// ============================================================
// CNS 填写：cns 出站节点快速创建
// ============================================================
// cns 是 mihomo 的私有协议，出站字段见 PROXY_TEMPLATES.cns：
//   { type:'cns', server, port:23333, password, flag:'httpUDP', udp:true }
// 这里把这几项集中成一张表单，保存即写进 cfg.proxies（出站代理的 proxies 数组），
// 存完在「出站代理」页就能看到、能像普通节点一样编辑和挂组。
export function renderCnsFill(el) { return renderKeepScroll(() => renderCnsFillCore(el)); }

function renderCnsFillCore(el) {
  el.innerHTML = '';
  const proxies = Array.isArray(state.cfg.proxies) ? state.cfg.proxies : [];
  const cnsList = proxies.filter(p => p && p.type === 'cns');
  const nextName = () => {
    let i = cnsList.length + 1;
    while (proxies.some(p => p && p.name === `CNS-${i}`)) i += 1;
    return `CNS-${i}`;
  };

  el.append(note('cns 节点：填完保存会写进本地合集「国内节点-本地.yaml」，名字里带 CNS 就会被「国内节点」组的 filter 自动收编，不用再去代理组里手动挂成员。TCP/UDP 走 UDP 规则时也从这个组取节点。'));

  // ---- 新建表单 ----
  const draft = { name: nextName(), server: '', port: 23333, password: '', host: '', flag: 'httpUDP', udp: true };
  const formCard = card();
  formCard.append(h('div', { class: 'card-head' }, h('h3', { text: '新建 cns 节点' })));

  [
    { path: 'name', label: '节点名称', type: 'text', placeholder: '如 CNS-1，同名会覆盖' },
    { path: 'server', label: '服务器 server', type: 'text', placeholder: '如 1.2.3.4' },
    { path: 'port', label: '端口 port', type: 'number', placeholder: '23333' },
    { path: 'password', label: '密码', type: 'text', placeholder: '没有就留空' },
    { path: 'host', label: 'Host（可选）', type: 'text', placeholder: '如 m.toutiao.com，可留空' },
    { path: 'flag', label: 'flag', type: 'text', placeholder: 'httpUDP' },
    { path: 'udp', label: 'UDP', type: 'bool', asSwitch: true },
  ].forEach(f => formCard.append(fieldRow(f, draft)));

  const saveBtn = h('button', {
    class: 'btn pri', type: 'button', text: '保存到国内节点', disabled: false,
    onclick: async () => {
      if (saveBtn.disabled) return;
      const name = String(draft.name || '').trim();
      const server = String(draft.server || '').trim();
      if (!name) { ntoast('节点名称必填', 1800); return; }
      if (!server) { ntoast('服务器 server 必填', 1800); return; }
      // 名字必须带 CNS：国内节点组靠 filter 里的 CNS 关键词收编，改名的就进不了组
      if (!/CNS/i.test(name)) { ntoast('名称里必须含 CNS（如 CNS-1），否则不会归入「国内节点」组', 2600); return; }

      const port = Number(draft.port) > 0 ? Number(draft.port) : 23333;
      const flag = String(draft.flag || '').trim() || 'httpUDP';
      const password = String(draft.password || '').trim();
      const host = String(draft.host || '').trim();
      const udp = !!draft.udp;

      saveBtn.disabled = true;
      saveBtn.textContent = '写入中…';
      try {
        const file = `${WORKDIR}/proxies/国内节点-本地.yaml`;
        const r = await shell(`cat "${file}" 2>/dev/null`);
        let text = (r && r.errno === 0 && r.stdout) ? r.stdout : '';
        if (!text.trim()) text = 'proxies:\n';
        if (!/^\s*proxies\s*:/m.test(text)) {
          // 文件里没有 proxies 键（空文件或被别的键占着）：补一个放在最前面
          text = 'proxies:\n' + text;
        }
        // 同名已存在就不重复写，免得一路积攒一堆 CNS-1
        const dupRe = new RegExp(`name:\\s*["']?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']?\\s*(,|$)`, 'm');
        if (dupRe.test(text)) {
          ntoast(`【${name}】已经在这个合集里了，换个名称再试`, 2600);
          return;
        }
        // 多行 block 写入：密码写进 password（握手密钥）；key 省略走内核默认 Meng；Host 填了才带 headers 段
        const q = (v) => JSON.stringify(String(v));
        const lines = [
          `  - name: ${q(name)}`,
          `    type: cns`,
          `    server: ${q(server)}`,
          `    port: ${port}`,
          `    password: ${q(password)}`,
          `    flag: ${q(flag)}`,
          `    udp: ${udp}`,
        ];
        if (host) lines.push(`    headers:`, `      Host: ${q(host)}`);
        const line = lines.join('\n') + '\n';
        if (!text.endsWith('\n')) text += '\n';
        text += line;

        const w = await writeText(file, text);
        if (w && w.errno !== 0) {
          ntoast('写入失败：' + ((w && w.stderr) || '未知错误'), 3000);
          return;
        }
        // 让本地合集重新解析，节点立刻进「国内节点」组
        try {
          const { controller } = await import('./mihomo-api.js');
          await controller.request('PUT', '/providers/proxies/' + encodeURIComponent('国内节点-本地'), undefined, { timeout: 10000 });
        } catch (e) { /* 刷新失败不影响写入结果 */ }
        ntoast(`已写入国内节点-本地：${name}`, 2000);
        renderCnsFillCore(el);
      } catch (e) {
        ntoast('写入失败：' + ((e && e.message) || e), 3000);
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = '保存到国内节点';
      }
    },
  });
  formCard.append(h('div', { style: 'display:flex;gap:8px;margin-top:10px;flex-wrap:wrap' }, saveBtn));
  el.append(formCard);
}
