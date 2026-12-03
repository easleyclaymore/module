/* 版权所有 (c) 2026 easleyclaymore */
import { createCollapseButton, syncCollapseButton, bindCollapsibleCard } from './collapse-ui.js';
import { createConnectionModeTracker } from './connection-mode.js';
import { controller, patchMode, getConfigs, getConnections, restartService, closeAllConnections } from './mihomo-api.js';
import { showUpdateAllProviders } from './subscription-actions.js';
// ============================================================
// Mihomo WebUI — 主程序
// ============================================================
import { h, state, defaultStatus, DEFAULT_CONTROLLER, DEMO, REMOTE, shell, cmdline, loadConfig, saveConfig, ntoast, selectCtl, segCtl, scanAnchorGraph, entryFieldAnchors, uiToast, confirmSheet, openSheet, openChildSheet, closeSheet, setSheetFooter, setSheetFooterFlat, badge, note, groupTitle, card, chev, switchCtl, clearEl, readText, writeText, choiceSelect, pickFileWithFeedback, copyText, hasSelectionIn, CONFIG_PATH, WORKDIR, MODDIR, RUNDIR, set, unset, get, subsSheet, shq, parseJsonLoose, lastJsonRepair, execBrief, uiLog, uiLogBuffer, uiLogDiskFailed, flushUiLogNow, clearUiLog, isInteracting, bumpUiRev, uiRev, deepClone, anchorDefBlock, patchAnchorDefBlock, applyConfigDraft, commitConfigEdit, editConfigSource, flushConfigSource, parseConfigText, tidyMihomoConfig, onConfigDraftChange, onCoreConfigApplied, emitCoreConfigApplied, reloadCoreSilent, renderKeepScroll, setSaveBarSuppressed, b64ToUtf8, applyConfigText, captureServiceConfigToken, applyServiceConfigSnapshot, normalizeRuleMarkers } from './core.js';
import { mountSaveBar, focusTextInput, installTextInputHandling, installCloseOnEscape } from './core.js';
import { renderConfigHub, renderGeneral, renderDns, renderInbound, renderSniff, renderNtp, renderTunnels, renderExperimental, renderCnsFill, policyNames } from './pages-config.js';
import { renderProxies, renderSubs, renderGroups, renderRules, renderRuleProviders, renderSubRules } from './pages-flow.js';
import { renderConnections, renderLogs, renderLiveRules } from './pages-status.js';
import { renderCore } from './pages-core.js';
import { renderProxyPage, invalidateProxyData, refreshProxyDataSoft, markCoreStarting, closeProxyMenu, closeProxyModal, closeProxySticky, collapseProxyGroups, hydrateDelayCache, syncStickyMaskBg } from './page-proxies.js';
import { qrSvg } from './qr.js';
import { REMOTE as IS_REMOTE, getToken, setToken, probeAuth, setUnauthorizedHandler } from './kernelsu.js';

// 所有输入框统一在原生点按结束的同一次手势中请求聚焦。
// 不再拦截 touchstart、切换 readonly、延时 blur/focus 或把光标送到末尾。
installTextInputHandling();

document.addEventListener('DOMContentLoaded', boot);

// 外链点击的等待指示：那一行右侧的箭头临时换成小转圈。
// 外链开在 APK 自带的内置浏览页（另一个 Activity），它盖上来时本页变成 hidden，
// 这时把还亮着的转圈一起收回；另配 3 秒超时兜底，避免一直转。
function spinLinkArrow(row) {
  const arrow = row && row.lastElementChild;
  if (!arrow) return;
  arrow.classList.add('mini-spin');
  clearTimeout(arrow._spinTimer);
  arrow._spinTimer = setTimeout(() => arrow.classList.remove('mini-spin'), 3000);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  document.querySelectorAll('.mini-spin').forEach(el => el.classList.remove('mini-spin'));
});

// ================= 路由 =================
const pages = [...document.querySelectorAll('.page')];
const initialDashboardMarkup = document.getElementById('page-dashboard')?.innerHTML || '正在加载状态…';
const PAGE_RENDER = {};
let current = 'page-nav';
let pageStack = [];
// 切页平移方向的稳定语义（供 showPage 挂滑入类）：状态页面互切按底栏 tab 的左右顺序——往更右的
// tab 走＝向左滑入，往更左的 tab 走＝向右滑入（乒乓连点必然左右交替，不会两跳同向）；
// 子页回状态页面＝出来（向右）；进子页只向左；屏上返回键与手势返回置 navFlipBack 走向右。
const tabIdx = Object.create(null);
document.querySelectorAll('#tabbar .tab[data-page]').forEach((b, i) => { tabIdx[b.dataset.page] = i; });
let navFlipBack = false;
let navRaf = 0;
let navPending = false;
const scrollMem = {};   // 页面 id → 上次离开时的滚动位置：返回时原位续看，长列表不用重新滑
let navScrollTo = -1;   // 内容落位后要恢复的位置（-1 = 无待恢复）

// ============================================================
// 外部面板前台标志：面板内嵌层开着时，WebUI 侧所有周期性工作全部停摆。
// ------------------------------------------------------------
// 面板（zashboard 等）是跨域 iframe，但它与 WebUI 跑在同一个 WebView 里：同一条
// 渲染管线、同一颗 SoC、同一套 GPU/合成带宽。WebUI 若继续在后台干活，面板里每一次
// 滚动、每一次点节点都要和这些活抢帧预算，表现出来就是「面板内卡顿、点按反应慢」：
//   · 日志环每秒一次桥往返（httpd fork → sh → tail/grep → base64），是实打实的
//     进程创建 + IO，占的是同一颗 CPU；
//   · 状态心跳每 5 秒一次 shell + JSON 解析；
//   · 运行时长每秒一次 DOM 写入，触发样式重算与重绘；
//   · 状态点/扫描点/进度条上的常驻 CSS 动画一直在申请合成帧；
//   · 背景文档的 appbar/tabbar 带 backdrop-filter，任何重绘都要重算模糊。
// 处理方式：打开面板即静默（定时器空转跳过、DOM 不写、CSS 停绘制），关闭时一次性补齐。
// 注意：这里只是「不主动干活」，DOM、滚动位置、页面栈全部原样保留——
// 返回时依旧是零重载，改的只是后台的耗电与抢帧。
let panelForeground = false;

const landedRev = {};   // 页面 id → 上次完整渲染时的内容代数
const landedAt = {};    // 页面 id → 上次渲染时间戳（60 秒 TTL：相对时间类文案到期重绘）
function rerenderCurrent() {
  if (PAGE_RENDER[current]) PAGE_RENDER[current](document.getElementById(current));
  landedRev[current] = uiRev();
  landedAt[current] = Date.now();
  afterRenderSettle();
}
function afterRenderSettle() {
  // 内容落位后再校一次滚动：重渲染会拉长内容，落位前的滚动常被钳回顶部
  if (navScrollTo >= 0) {
    const y = navScrollTo; navScrollTo = -1;
    if (Math.abs((window.scrollY || 0) - y) > 2) window.scrollTo({ top: y });
  }
  updateToTop();   // 重渲染后钳位/回位都可能不产生 scroll 事件，落位时补刷
  // 非概览页落地后软性补一次状态（8 秒节流）——延后到首个静默窗口再发：
  // 落地即发的话，回调正好砸进下一次点按的动画帧里（上版「每隔几秒」的来源之一）
  if (!DEMO && !panelForeground && current !== 'page-dashboard' && Date.now() - lastStatusFetchTs > 8000) {
    clearTimeout(idleStatusT);
    idleStatusT = setTimeout(() => {
      if (panelForeground) return;   // 等待期间面板开了：取消这次补刷，等关闭时统一补
      if (document.visibilityState !== 'visible' || userScrollingOrEditing()) return;   // 还在忙：放弃本次，落地时再排
      if (Date.now() - lastStatusFetchTs > 8000) refreshStatus(false, true);
    }, 1700);
  }
}
function pageIsFresh(id) {
  const el = document.getElementById(id);
  return !!(el && el.childElementCount > 0 && landedRev[id] === uiRev() && Date.now() - (landedAt[id] || 0) < 60000);
}

window.rerenderCurrent = rerenderCurrent;
function rerenderCurrentDeferred() {
  cancelAnimationFrame(navRaf);
  navRaf = requestAnimationFrame(() => requestAnimationFrame(() => {
    navPending = false;
    // 内容代数没变 → 目标页 DOM 仍是热的：跳过整页重渲染（来回切页从「每次落地重建一次」
    // 变为纯显隐切换；这正是「切换时顿一下」的最后一段——数百节点重建 + 样式重算撞在入场动画上）
    // 入站页的应用名单卡片有「默认收起」的进入态；再次进入时必须重建，
    // 不能复用上次离开时已经展开的 DOM。
    if (pageIsFresh(current) && current !== 'page-c-inbound') {
      if (current === 'page-dashboard') {
        startDashLogLoop(); refreshDashboardConnectionMode();   // 热缓存落地也立即采样
        // 复用旧 DOM 时按钮态是上一次渲染时的快照：每次落地都按当前护栏重算一次，
        // 别让「保存/重启期间渲染出来的禁用态」跟着缓存一起被复用。
        paintDashboardProxyModeSelection();
        syncServiceRestartButtons();
        syncConfigTestButtons();
      }
      afterRenderSettle();
      return;
    }
    rerenderCurrent();
  }));
}

// 顶栏里那三个代理页专用按钮（⚡ 测速所有节点 / 〰 节点匹配诊断 / ⋯ 显示选项）只在
// 代理页显示。按钮由 page-proxies.js 挂在 #appbarProxyActions 里，切页时在这里统一收放；
// 容器跨页常驻，离开代理页前先收起还开着的 ⋯ 菜单，摘掉它的 document 级监听。
function syncProxyPageActions(id) {
  const slot = document.getElementById('appbarProxyActions');
  if (!slot) return;
  const onProxyPage = id === 'page-proxies';
  // 离开代理页：⋯ 菜单与双排展开浮层都收掉（浮层连同展开态一起清，再进来是干净列表）
  // 离开代理页：⋯ 菜单、双列浮层、吸顶条、以及单列的内联展开一并收回（再进来是干净列表）
  if (!onProxyPage) { closeProxyMenu(); collapseProxyGroups(); }
  slot.hidden = !onProxyPage;
}

// 配置页顶栏槽：右上「⋯ 配置页显示」（双列表显示 / 分组隐藏）。与代理页槽同款管理，
// 容器跨页常驻，只在该页显示；按钮由 pages-config.js 的 renderConfigHubCore 挂进来。
function syncCfgPageActions(id) {
  const slot = document.getElementById('appbarCfgActions');
  if (!slot) return;
  // 离开配置页：⋯ 浮层若开着就地收起（槽隐藏后按钮看不见，document 上的监听就摘不掉了）
  if (id !== 'page-config' && typeof window.__cfgMenuCloser === 'function') window.__cfgMenuCloser();
  slot.hidden = id !== 'page-config';
}

// 顶栏版本号入口已移除（保留空函数与诊断用常量，兼容旧调用）。
const APPBAR_VER = '0.1';
function syncAppbarVersion(pageId) { /* removed */ }

function showPage(id) {
  if (id === current && !navPending && document.getElementById(id) && !document.getElementById(id).hidden) { navFlipBack = false; return; }
  navPending = true;
  lastNavTs = Date.now();   // 切页突发计时：连续点导航栏时把桥留给动画（见 userScrollingOrEditing）
  const sec = document.getElementById(id);
  // 滚动位置记忆：**必须抢在显隐切换前**记录——旧页一 hidden，文档高度塌到新页尺寸，
  // 浏览器立刻把 scrollY 钳到新页可滚上限，那时再读记下的就是钳后的假位置（设置子页普遍
  // 被钳成 0，「没记住滚动」的根源）。记下位置后再切显隐；新页先跳到它的历史位置，
  // 内容落位后（afterRenderSettle）再补一次。
  scrollMem[current] = window.scrollY || window.pageYOffset || 0;
  // —— 切页平移方向：只在「从可见旧页真换了页」时挂类播放（首帧直落不动画）——
  pages.forEach(p => { p.classList.remove('slide-from-right', 'slide-from-left'); });
  const fromEl = current !== id ? document.getElementById(current) : null;
  let back = navFlipBack;
  navFlipBack = false;   // 标志即取即清，绝不让它漏到下一跳
  // 页面切换保留平移动画；管理器 WebView 的卡顿问题只通过减少桥请求处理，
  // 不在这里移除页面过渡效果。
  if (fromEl && !fromEl.hidden) {
    const a = tabIdx[current], b = tabIdx[id];
    if (a !== undefined && b !== undefined) back = b < a;            // 状态页面↔状态页面：tab 顺序定方向
    else if (b !== undefined && fromEl.dataset.parent) back = true;  // 子页直接点回状态页面＝「出来」，算返回
    sec.classList.add(back ? 'slide-from-left' : 'slide-from-right');
  }
  // 标题/返回键先行。内核页、工具页和代理页首次构建较重：若先把空页揭开、再等双 rAF
  // 才填充内容，Android 管理器 WebView 会在平移过程中先画一帧空白，再突然出现整页，
  // 看起来就是「眨眼 / 淡入淡出」。这些页在切换前就于 hidden 状态完成预热构建，
  // 然后再揭开 —— 不用等到落在当前页才加载数据，页面本身的平移动画仍然保留。
  // 配置页等轻页继续走原来的双 rAF 路径。
  document.getElementById('pageTitle').textContent = sec.dataset.title || 'Mihomo';
  document.getElementById('pageSubtitle').textContent = sec.dataset.sub || '';
  syncAppbarVersion(id);
  document.getElementById('backBtn').hidden = !sec.dataset.parent;
  syncProxyPageActions(id);
  syncCfgPageActions(id);
  current = id;
  // 代理页、内核页和工具页在切换前预构建：首次落地即可同步画出内容，
  // 预构建后揭开时第一帧就不是空白，切换平滑秒开。
  const prebuild = !DEMO
    && (id === 'page-core' || id === 'page-tools' || id === 'page-proxies')
    && PAGE_RENDER[id] && !pageIsFresh(id);
  if (prebuild) {
    try {
      PAGE_RENDER[id](sec);
      landedRev[id] = uiRev();
      landedAt[id] = Date.now();
    } catch (e) {
      // 构建失败时仍让原有 deferred 路径重试，不阻断导航。
      console.warn('page prebuild failed', id, e);
    }
  }
  // 内容已经预热后再显隐，切页平移时第一帧就是完整页面；轻页仍先显示空壳再双 rAF 渲染。
  pages.forEach(p => { p.hidden = p.id !== id; });
  navScrollTo = Math.max(0, scrollMem[id] | 0);
  window.scrollTo({ top: navScrollTo });
  updateToTop();   // 位置没变则无滚动事件，切页落地时顺带刷一次按钮
  rerenderCurrentDeferred();
}

// ============================================================
// 手势返回接管（History API）：进入子页压一条历史，系统返回手势/返回键
// 会先弹回上一层页面，而不是直接退出 WebUI；状态页面切换时把欠着的子页
// 历史条目异步清掉（history.go(-depth)），弹无可弹才交还宿主自然退出。
// 返回统一由 popstate 驱动，与屏上返回按钮共用同一条路，栈与历史不分叉。
// ============================================================
const HIST_OK = typeof history !== 'undefined' && typeof history.pushState === 'function';
let popSuppress = 0;   // 待吞掉的历史回退数（状态页面切换清栈时用，累计计数）
let popSuppressUntil = 0;   // 计数只在这个短窗口内有效，过期作废——防止在途吞掉正常返回
function histPin(id) { if (HIST_OK) { try { history.replaceState({ mb: id }, ''); } catch (e) {} } }
function histPush(id) { if (HIST_OK) { try { history.pushState({ mb: id }, ''); } catch (e) {} } }
function histTrim(depth) {
  if (!HIST_OK) return;
  if (Date.now() >= popSuppressUntil) popSuppress = 0;   // 上一窗口的尾数过期作废
  popSuppress += depth;                                    // 连发清栈时累计，保证每笔回退都被吞
  popSuppressUntil = Date.now() + 600;
  if (depth > 0) { try { history.go(-depth); } catch (e) { popSuppress = 0; } }
}
function syncTabActive(id) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.page === id));
}
histPin(current);   // 钉底：首个条目永远携带页 id，重载/回退后状态可复原
window.addEventListener('popstate', (e) => {
  // 弹层（模块设置、订阅链接等）压下的条目：交给 core.js 的监听去关那一层，
  // 这里绝不能当页面返回处理，否则会顺带把当前页也退掉、甚至直接退出 WebUI。
  if (e.state && e.state.mbSheet) return;
  if (popSuppress > 0 && Date.now() < popSuppressUntil) {   // 我们自己发起的清栈回退：吞掉，不切页
    if (--popSuppress === 0) histPin(current);
    return;
  }
  popSuppress = 0;
  const t = e.state && e.state.mb;
  if (!t) { histPin(current); return; }          // 弹到底前夹生的 null 条目：补钉原地
  if (t === current) return;                     // 同页往返：无事发生
  const el = document.getElementById(t);
  if (!el) { histPin(current); return; }         // 未知 id（旧版本残留条目）：补钉忽略
  const i = pageStack.lastIndexOf(t);
  if (i >= 0) pageStack.length = i;              // 回到栈中层：截断上层
  else if (!el.dataset.parent) pageStack = [];   // 回到状态页面：清栈
  if (!el.dataset.parent) syncTabActive(t);      // 落到状态页面：tab 高亮跟着走，别留在旧页上
  navFlipBack = true;                            // 手势返回＝返回向：向右滑入
  showPage(t);
});

function navTo(id) {
  if (id === current && !navPending) return;
  const sec = document.getElementById(id);
  if (sec.dataset.parent) { pageStack.push(current); histPush(id); }   // 子页：压一条历史给手势返回用
  // 状态页面则清空栈（并把欠着的子页历史条目一并清掉，回到状态页面后返回应退出而非翻旧页）
  if (!sec.dataset.parent) {
    histTrim(pageStack.length);
    pageStack = [];
    histPin(id);   // 底条目跟着状态页面走：子页往回弹时 popstate 才能报出正确的「上一层」
    syncTabActive(id);   // 先切高亮，视觉反馈不等待后续渲染
  }
  showPage(id);
}
window.navTo = navTo;

document.getElementById('backBtn').onclick = () => {
  navFlipBack = true;   // 屏上返回＝返回向：新页向右滑入
  // 与系统返回手势同路：历史条目在账上就交给 popstate 驱动切页，栈/历史不分叉
  if (HIST_OK && history.state && history.state.mb === current) { history.back(); return; }
  const back = pageStack.pop();
  if (back) {
    if (!document.getElementById(back).dataset.parent) syncTabActive(back);
    showPage(back);   // 兜底：无历史可弹（异常态）就地回父页
  }
};
// 正常点击切换：只挂 click。少掉 pointerdown 抢先触发，横向滑动掠过标签栏时不再误切页；
// click 在滑动结束抬起手指且未产生横向位移时才会派发，天然防误触。
document.querySelectorAll('.tab').forEach(t => {
  t.addEventListener('click', () => navTo(t.dataset.page));
});

// ---- 底栏收起/展开：默认展开为完整六项 dock；点圆钮可手动收起，不再无操作自动收回 ----
const tabbarEl = document.getElementById('tabbar');
const tabToggle = document.getElementById('tabToggle');
function setTabbarCollapsed(collapsed) {
  if (!tabbarEl) return;
  tabbarEl.classList.toggle('collapsed', collapsed);
}
if (tabToggle) tabToggle.addEventListener('click', () => setTabbarCollapsed(!tabbarEl.classList.contains('collapsed')));

// ================= 主题 =================
const themeBtn = document.getElementById('themeBtn');
function applyTheme() {
  // 固定浅色：深色主题已移除，避免「深色白字 + 白卡」这类对比度问题再出现。
  document.documentElement.setAttribute('data-theme', 'light');
  // 主题一变，透明度那套底色必须按新主题重算，否则深色主题会顶着一层白卡
  try { applyOpacity(currentOpacityPref()); } catch (e) { /* 早期阶段变量未就绪，忽略 */ }
  // 同步浏览器状态栏/地址栏底色。取 CSS 变量 --bg 的真实值，
  // 避免这里写死的颜色与主题表脱节。
  const mc = document.getElementById('themeColor');
  if (mc) {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    if (bg) mc.setAttribute('content', bg);
  }
}
if (themeBtn) themeBtn.onclick = () => {
  return;   // 固定浅色，不再提供主题切换
  const cur = localStorage.getItem('theme') || 'auto';
  const next = cur === 'auto' ? 'light' : cur === 'light' ? 'dark' : 'auto';
  localStorage.setItem('theme', next);
  applyTheme(next);
  uiToast('主题：' + ({ auto: '跟随系统', light: '浅色', dark: '深色' }[next]));
};
// 固定浅色：不再跟随系统深色

// ================= 模块设置（顶栏齿轮） =================
// Tproxy 状态短串 → 可读文本（scripts/mihomo.sh 的 tproxy_state 字段）
// 格式: off | standby | pending | on:port=7894:v6=off:app=all
//       on:port=7894:v6=off:app=include:apps=3[:fb] | holding:port=7894:v6=off:2/6:app=exclude:apps=2[:fb]
// :app 段缺失视为 all（兼容旧版状态文件）；fb = 名单暂未生效、已按全部代理
function tproxyStatusText() {
  const v = state.status && state.status.tproxy_state;
  if (!v || v === 'off') return '当前状态：未开启，流量直连';
  if (v === 'standby') return '当前状态：已开启，内核未运行——启动内核后自动安装转发规则';
  if (v === 'pending') return '当前状态：已开启，但规则未生效（内核未运行，或没识别到 TProxy 端口／端口未监听）——流量仍是直连。点开关旁「诊断 Tproxy」按钮看具体原因';
  // 应用名单后缀 → 可读文本（app=期望名单，apps=包数，fb=名单暂未生效已按全部代理）
  const appText = (mode, n, fb) => {
    if (fb) return '（应用名单暂未生效：已按全部应用代理，名单就绪后自动切换；点开关旁「诊断 Tproxy」按钮看详情）';
    if (mode === 'include') return `，仅代理名单内 ${n} 个应用（名单在入站页「应用名单」卡片配置）`;
    if (mode === 'exclude') return `，名单内 ${n} 个应用直连、其余走代理（名单在入站页「应用名单」卡片配置）`;
    return '';
  };
  const h = /^holding:port=(\d+):v6=(on|off):(\d+)\/(\d+)(?::app=(all|include|exclude)(?::apps=(\d+))?(:fb)?)?$/.exec(v);
  if (h) return `当前状态：TPROXY :${h[1]} 转发中${h[2] === 'on' ? '（含 IPv6）' : ''}（内核端口暂未响应 ${h[3]}/${h[4]}，规则保留中，代理不受影响）${appText(h[5] || 'all', h[6] || '0', h[7])}`;
  const m = /^on:port=(\d+):v6=(on|off)(?::app=(all|include|exclude)(?::apps=(\d+))?(:fb)?)?$/.exec(v);
  if (!m) return '当前状态：' + v;
  return `当前状态：TPROXY :${m[1]} 转发中${m[2] === 'on' ? '（含 IPv6）' : ''}，透明模式互斥在每次启动时校验${appText(m[3] || 'all', m[4] || '0', m[5])}`;
}

// ================= 顶栏「配置源码」按钮 =================
// 源码编辑器常驻在工具页之外（全局单例），这个按钮在任何页面都能把它拉起来。
const srcBtn = document.getElementById('srcBtn');
if (srcBtn) srcBtn.onclick = () => openSourceSheet();

function openModuleSettingsSheet() {
  const st = state.status || {};
  const asOn = st.autostart === 'true';        // 默认开启（后端 get_setting autostart true）
  const v6On = st.system_ipv6 === 'true';      // 默认关闭（后端 get_setting system_ipv6 false）
  const tpOn = st.tproxy === 'true';           // 默认开启（安装补键 tproxy=true）
  // 「当前状态：…」与首选 APN 这类状态行，字号／颜色／字重一律跟上面的说明文字走：
  // 直接挂同一个 .f-desc 类（12px / var(--text-3) / weight 400），只额外留 10px 上间距，
  // 这样以后改说明文字样式，状态行自动跟着变，不会再各自跑偏。
  const STATUS_LINE_CLASS = 'f-desc';
  const STATUS_LINE_STYLE = 'margin-top:10px';
  const tpStatus = h('div', { class: STATUS_LINE_CLASS, style: STATUS_LINE_STYLE, text: tproxyStatusText() });
  // 「系统 IPv6」说明：一句话讲清当前状态做了什么，切换时当场改写（不留旧态文案）。
  // 只保留用户能感知的事实：哪些网卡禁用 / APN 协议 / 配置文件里的开关 / IMS 不受影响。
  const v6DescText = on => on
    ? '已开启：系统 IPv6 保持可用，配置文件中的 IPv6 开关同步打开，Wi-Fi 与蜂窝网卡均可使用 IPv6。代理运行中会自动重启以生效'
    : '已关闭（默认）：Wi-Fi 等非蜂窝网卡禁用 IPv6，上网 APN 协议改为仅 IPv4，配置文件中的 IPv6 开关同时关闭；不影响 IMS 高清通话与短信。代理运行中会自动重启以生效';
  const v6DescMain = h('span', { text: v6DescText(v6On) });
  // 首选 APN 的协议状态（紧跟在说明文字下一行）：系统 IPv6=关 时后端会把上网 APN 的
  // protocol / roaming_protocol 改成仅 IPv4，这里把「现在到底是不是 IPv4」直接摆出来。
  // content 查询每次要拉起一个 JVM，所以只在弹层打开与切换 IPv6 后各取一次，
  // 绝不放进 1.5 秒一次的 mod-state 轮询。
  // 与 Tproxy 的「当前状态：…」同款样式：单独一行、跟说明文字同字号同色，
  // 与说明文字之间留 10px 上间距（不是紧贴在说明最后一行下面）。
  const APN_LINE_STYLE = STATUS_LINE_STYLE;
  const apnStatus = h('div', { class: STATUS_LINE_CLASS, style: APN_LINE_STYLE, text: '首选 APN：读取中…' });
  // Android 的 APN protocol 取值是 IP / IPV6 / IPV4V6（老 ROM 也有 IPV4）：
  // 「IP」就是仅 IPv4，直接印 IP 会让人以为没读出来。
  const apnProtoName = v => {
    const t = String(v || '').trim().toUpperCase();
    if (t === 'IPV4V6' || t === 'IPV4/IPV6') return 'IPv4/IPv6';
    if (t === 'IPV4' || t === 'IP') return 'IPv4';
    if (t === 'IPV6') return 'IPv6';
    return t || '未知';
  };
  const apnLineText = j => {
    if (!j) return '首选 APN：读取失败';
    if (!j.content) return '首选 APN：系统缺少 content 命令，无法读取';
    const items = Array.isArray(j.items) ? j.items : [];
    if (!items.length) return '首选 APN：未查询到（多卡/定制 ROM 可能如此）';
    return items.map(it => '首选 APN「' + String(it.apn || ('id=' + (it.id || '?'))) + '」：协议 '
      + apnProtoName(it.protocol) + '，漫游 ' + apnProtoName(it.roaming)).join('；');
  };
  // 两段式：先用后端缓存秒开（纯文件读，不起 JVM），随后再真查刷新。
  // content 查询每次都要拉起一个 JVM（0.3~1s），等它回来才显示就等于「打开设置先卡一秒」。
  //
  // opts.tries / opts.gap：刚切完系统 IPv6 时用「多读几轮」。原因是 APN 协议的改写
  // 是 content update 写库 + 重新附着数据，库写进去到 content query 读出来之间可能
  // 还有几秒延迟（甚至重启内核期间 JVM 起得很慢、一次 20s 超时被掐掉），只读一次就
  // 很容易把改动前的协议留在界面上——用户看到的就是「关了 IPv6，APN 还写着 IPv4/IPv6」。
  // opts.expect(txt)：这一轮读到什么才算「已经翻篇」（例如关掉 IPv6 时期望不再出现
  // IPv6）。没有 expect 时退化成「连续两轮读数一致即稳定」，正常打开弹层只查一次。
  const refreshApnStatus = async (opts) => {
    const tries = Math.max(1, (opts && opts.tries) || 1);
    const gap = (opts && opts.gap) || 1500;
    const expect = (opts && opts.expect) || null;
    if (DEMO) { apnStatus.textContent = '首选 APN：演示模式下不可读取'; return; }
    let painted = false;
    let cached = null;
    try {
      const c = await cmdline('apn4-json cached', { timeout: 5000 });
      const jc = parseJsonLoose(c && c.stdout);
      if (jc && Array.isArray(jc.items) && jc.items.length) {
        cached = apnLineText(jc); apnStatus.textContent = cached; painted = true;
      }
    } catch (e) { /* 没有缓存就走真查 */ }
    let prev = null;
    for (let i = 0; i < tries; i++) {
      if (i > 0) {
        // 弹层被关/被换掉就别再读了（节点还在，但已经没人看）
        if (sheetClose && !sheetClose.isCurrent()) return;
        await new Promise(res => setTimeout(res, gap));
      }
      let txt = '';
      try {
        const r = await cmdline('apn4-json refresh', { timeout: 20000 });
        const j = parseJsonLoose(r && r.stdout);
        if (j && j.ok) txt = apnLineText(j);
      } catch (e) { /* 超时/被杀：下一轮再试 */ }
      if (!txt) continue;
      apnStatus.textContent = txt;
      painted = true;
      if (expect) {
        if (expect(txt)) return;               // 已经读到期望的读数
      } else {
        if (prev !== null && txt === prev) return;          // 连续两轮一致＝稳定
        if (i === 0 && tries > 1 && txt === cached) return; // 与缓存一致＝没变化
      }
      prev = txt;
    }
    if (!painted) apnStatus.textContent = '首选 APN：读取失败';
  };
  // 诊断按钮工厂（Tproxy / IPv6 各一个）：与配置源码弹窗一致的圆形诊断
  // 按钮（btn sm circle + 脉搏图标），放在各自开关的左旁。不生效时靠人猜很
  // 慢，一键跑后端诊断，把关键状态全部打出来，可直接复制给开发者。
  const makeDiagBtn = (label, cmd, sheetTitle) => {
    const btn = h('button', {
      class: 'btn sm circle', title: label, 'aria-label': label,
      html: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12h4l2 7 4-14 2 7h6"/></svg>',
      onclick: async () => {
        if (btn.disabled) return;
        // 与配置源码弹窗的诊断一致：点击后先显示「正在诊断…」Toast；
        // 圆形图标钮本身再靠禁用态（变淡+不可点）表示进行中。
        btn.disabled = true;
        uiToast('正在诊断…', 1600);
        try {
          const r = await cmdline(cmd);
          const text = ((r && r.stdout) || '') + ((r && r.stderr) ? '\n[stderr]\n' + r.stderr : '');
          const pre = h('pre', {
            class: 'logbox', style: 'max-height:52vh;white-space:pre-wrap;word-break:break-all;font-size:11.5px',
            text: text.trim() || '（无输出）',
          });
          // 复制即收起：这一步已经把内容带走，再留一个「知道了」纯属多余点击。
          // 复制失败时不收起——用户还得靠手动长按选择文本。
          const copyBtn = h('button', { class: 'btn block pri', text: '复制诊断结果', style: 'margin-top:10px' });
          copyBtn.onclick = async () => {
            try {
              await copyText(pre.textContent);
              uiToast('诊断结果已复制');
              closeSheet();
            } catch (e) {
              uiToast('复制失败，请长按选择文本');
            }
          };
          openSheet(sheetTitle, pre, copyBtn);
        } finally {
          btn.disabled = false;
        }
      },
    });
    return btn;
  };
  const tpDiagBtn = makeDiagBtn('诊断 Tproxy', 'tproxy-diag', 'Tproxy 诊断');
  // IPv6 诊断：说清「代理侧 v6 现状 / 配置里与内核在用的 ipv6 / 回退记录」。
  // 碰到「开了系统 IPv6 代理就不接管」先看这张纸。
  const v6DiagBtn = makeDiagBtn('诊断 IPv6', 'ipv6-status', 'IPv6 诊断');
  let busy = false;
  let tpBusy = false;
  let tpQuiet = false;   // Tproxy 开启的重启静默窗是否已压（收尾用 Math.min 收回）
  let sheetClose = null;
  // 状态文案为什么会慢一拍（排查结论）：
  //  · Tproxy 开关：命令返回、提示「已开启」之后，还要 loadConfig + 整页 status（慢设备秒级）
  //    跑完，tpBusy 才放开、文案才改——所以会看到提示已出、下面仍写「正在应用…」。
  //  · 热点开关：靠 300ms 后读一次完整 status，撞上后台对账尚未落盘就停在旧文案。
  // 改为：命令一返回就用后端 mod-state（只读设置/状态文件，很轻）直接改文案，
  // 不等配置重载和完整 status；之后用它做短轮询直到到位。完整 status 带回的旧值不再改写文案。
  let modPollTimer = null;
  let modPolling = false;
  const modSheetAlive = () => !(sheetClose && !sheetClose.isCurrent());
  const refreshModState = async (force = false) => {
    if (DEMO) return;
    if (modPolling && !force) return;
    modPolling = true;
    try {
      const r = await cmdline('mod-state');
      const j = parseJsonLoose(r && r.stdout);
      if (!j || !modSheetAlive()) return;
      if (!state.status) state.status = {};
      for (const k of ['tproxy_state', 'tproxy', 'tproxy_wifi']) {
        if (j[k] != null && (force || !(k === 'tproxy' && tpBusy))) state.status[k] = j[k];
      }
      if (force || !tpBusy) {
        tpStatus.textContent = tproxyStatusText();
        if (tpSwInput && (force || !tpBusy)) tpSwInput.checked = state.status.tproxy === 'true';
        // WiFi 走代理开关（开=WiFi 也走代理，关=WiFi 直连）：Tproxy 关闭时置灰，避免用户改了以为生效
        if (window.__twSync) window.__twSync(state.status.tproxy === 'true');
        const twRow = document.getElementById('row-tproxy-wifi');
        const twInput = twRow && twRow.querySelector('input[type="checkbox"]');
        if (twInput && state.status.tproxy_wifi != null) twInput.checked = state.status.tproxy_wifi === 'all';
      }
    } catch (e) { /* 轻量刷新失败不影响开关，下一拍再取 */ }
    finally { modPolling = false; }
  };
  const stopModPoll = () => { if (modPollTimer) { clearTimeout(modPollTimer); modPollTimer = null; } };
  const startModPoll = (intervalMs = 1500) => {
    stopModPoll();
    const step = async () => {
      if (!modSheetAlive()) { modPollTimer = null; return; }
      await refreshModState();
      if (!modSheetAlive()) { modPollTimer = null; return; }
      modPollTimer = setTimeout(step, intervalMs);
    };
    step();
  };
  let tpSwInput = null;
  let tpPollTimer = null;
  const stopTpPoll = () => { if (tpPollTimer) { clearTimeout(tpPollTimer); tpPollTimer = null; } };
  // Tproxy 状态存在两种「读一次拿不到真值」的窗口：开启时后端先同步重启内核，
  // 之后规则由后台对账逐步安装（端口就绪 + iptables 装好可能要几百毫秒到几秒）；
  // 而 status 走 6 秒 TTL 的热缓存，改完开关后的旧值也可能被顶上几秒。之前 300ms
  // 后只补读一次，撞进这两个窗口里文案就停在 standby/pending 或旧状态，弹层此后
  // 再无人刷新 —— 只能取消重开。改为一小段轮询：读到目标终态才收手（弹层被换/
  // 关闭即停，最多约 14 秒，覆盖后端 12×0.5s 的对账重试 + 热缓存 TTL 余量）。
  const tproxyReached = (want) => {
    const stn = state.status || {};
    const s = String(stn.tproxy_state || '');
    if (want) return stn.tproxy === 'true' && (/^on:/.test(s) || /^holding:/.test(s));
    return stn.tproxy !== 'true' || s === 'off';
  };
  const pollTpStatus = (want, deadline) => {
    stopTpPoll();
    const step = async () => {
      if (sheetClose && !sheetClose.isCurrent()) return;   // 弹层已换/已关：停
      try { await refreshModState(); } catch (e) { /* 状态刷新失败不影响开关 */ }
      if (sheetClose && !sheetClose.isCurrent()) return;   // 往返期间被关/被换：停
      if (!tpBusy && tpSwInput) tpSwInput.checked = !!(state.status && state.status.tproxy === 'true');
      if (!tpBusy) tpStatus.textContent = tproxyStatusText();
      if (tproxyReached(want) || Date.now() >= deadline) { tpPollTimer = null; return; }
      tpPollTimer = setTimeout(step, 900);
    };
    tpPollTimer = setTimeout(step, 350);
  };
  // WiFi 接口分流：Tproxy 开启时，WiFi 口（wlan*，换机自动适配）直连不走代理，
  // 移动数据等其它接口走代理。仅 Tproxy 模式下生效。
  const twStatus = h('div', { class: STATUS_LINE_CLASS, style: STATUS_LINE_STYLE, text: '' });
  sheetClose = openSheet('模块设置',
    // 开机自启：从状态页状态卡挪过来——它是「装完就定一次」的模块级选项，
    // 跟热点共享代理同属模块行为，放一起；状态卡只留运行态与总开关。
    h('div', { class: 'f-row sw-row', style: 'margin-top:6px' },
      h('div', { class: 'f-label' }, '开机自启', h('div', { class: 'f-desc', text: '系统启动完成后自动运行内核（关闭后每次开机需手动开启总开关）' })),
      h('div', { class: 'f-ctl' }, switchCtl(asOn, async (v) => {
        // 先提示，避免等待执行桥回包后才有反馈；写入仍按原流程确认。
        uiToast(v ? '正在开启开机自启…' : '正在关闭开机自启…', 1200);
        await cmdline(`set autostart ${v}`);
        // 同步本地状态：状态页状态签名含 autostart，避免下次轮询把开关弹回旧值
        if (state.status) state.status.autostart = v ? 'true' : 'false';
        uiToast(v ? '开机自启已开启' : '开机自启已关闭');
      }))),
    // Tproxy 代理：开启→识别端口+装 TPROXY 规则；关闭→拆规则
    h('div', { class: 'f-row sw-row' },
      h('div', { class: 'f-label' }, 'Tproxy 代理', h('div', { class: 'f-desc', text: '开启后接管系统流量：自动识别 tproxy-port，安装 TPROXY 规则（代理运行中会自动重启以生效）；关闭则拆除规则、流量恢复直连。应用黑白名单在「分应用」页配置' }), tpStatus),
      h('div', { class: 'f-ctl' }, tpDiagBtn, (() => {
        let sw;
        sw = switchCtl(tpOn, async (v) => {
          if (tpBusy) { sw.querySelector('input').checked = !v; return; }
          tpBusy = true;
          const wasDirty = state.dirty;
          // 开启会重启内核：提示等「新核确认、时长归零」那一帧再弹（见 armUpToast）。
          const tpWasRunning = !!(state.status && state.status.running);
          if (state.status) state.status.tproxy = v ? 'true' : 'false';
          tpStatus.textContent = v ? '当前状态：正在应用 Tproxy 规则并重启内核…' : '当前状态：正在关闭 Tproxy 规则…';
          uiToast(v ? '正在开启 Tproxy…' : '正在关闭 Tproxy…', 1600);
          beginOpToast();
          let tpOk = false;   // 命令成功才允许把待弹提示留给起表那一帧
          try {
            // ★即时反馈（开启）：Tproxy 开启会重启内核——运行时长不在按下瞬间归零起表
            //  （旧值定格，新核确认活时才从 00:00 起表），pid/资源徽标由 quickResPaint 在
            //  新内核一活就补上（关闭不重启内核，时长连续，不动）。权威状态随后照常校正。
            if (v) {
              const dEl = document.getElementById('page-dashboard');
              const tPrevPid = String(state.status?.pid || '');
              if (state.status) {
                // 同系统 IPv6 开关：tproxy-set true 会重启内核，空窗期 running=0 的回包
                // 必须压住（restartUiInFlight）；运行时长同样不在按下瞬间归零/停表——
                // 锚不动＝旧值连续计时，新核确认活时按 pid 变化归零一次、从 00:00 起表。
                restartQuietUntil = Date.now() + 20000;
                tpQuiet = true;
                state.status.pid = '';
                if (current === 'page-dashboard' && dEl) renderDashboard(dEl);
              }
              armUpToast('✅ Tproxy 已开启');
              if (!DEMO && dEl) quickResPaint(dEl, { oldPid: tPrevPid, stillActive: () => tpBusy, reanchor: true, onReady: () => flushPendingUpToast() }).catch(() => {});
            }
            // 关闭时先拆除规则，流量恢复直连。
            const r = await cmdline(v ? 'tproxy-set true' : 'tproxy-set false defer');
            const out = ((r && r.stdout) || '').trim();
            const all = `${out}\n${(r && r.stderr) || ''}`;
            const ok = !!r && r.errno === 0 && !/(^|\n)ERR/.test(all);
            tpOk = ok;
            if (ok) {
              if (state.status) state.status.tproxy = v ? 'true' : 'false';
              refreshModState(true);   // 命令一返回就刷新文案，不等下面的配置重载和完整 status
              // 开启且内核在跑＝会重启：提示交给起表那一帧弹；关闭不重启，立刻弹。
              if (v && tpWasRunning) armUpToast('✅ Tproxy 已开启');
              else { dropPendingUpToast(); toastDoneFallback(v ? '✅ Tproxy 已开启' : '✅ 已还原默认状态'); }
              // 后端改过 config.yaml：重载草稿，
              // 避免旧草稿在下次保存时把手术结果覆盖回去
              let reloaded = false;
              try { await loadConfig(); rerenderCurrent(); reloaded = true; } catch (e) { /* 重载失败不影响开关 */ }
              if (wasDirty) uiToast('⚠️ 配置已由模块修改并重新载入，先前未保存的编辑已丢弃', 4200);
            } else {
              if (state.status) state.status.tproxy = (!v) ? 'true' : 'false';
              sw.querySelector('input').checked = !v;   // 回弹开关显示
              dropPendingUpToast();
              uiToast('⚠️ ' + (out || (r && r.stderr) || '操作失败'), 5000);
            }
            try { await refreshStatus(); } catch (e) { /* 状态刷新失败不影响开关 */ }
            await refreshModState(true);   // 完整 status 可能是旧值：文案以轻量状态为准
            // 规则安装由后台对账完成、且 status 走热缓存：单次补读会撞进中间态窗口，
            // 改为轮询直到读到目标终态（on/holding 或 off），弹层关闭/被换即停。
            if (ok) pollTpStatus(v, Date.now() + 14000);
          } catch (e) {
            // 执行桥异常/超时：回弹开关与乐观状态，避免界面停在"已开启"而后端没写
            if (state.status) state.status.tproxy = (!v) ? 'true' : 'false';
            sw.querySelector('input').checked = !v;
            dropPendingUpToast();
            uiToast('⚠️ ' + ((e && e.message) || '操作失败'), 5000);
          } finally {
            tpBusy = false;
            if (!tpOk) dropPendingUpToast();   // 失败/异常：不留待弹提示
            // 同系统 IPv6：把 20s 长窗收回成 2.5s 补读短窗（Math.min 不挤掉别处的静默窗）
            if (tpQuiet) { restartQuietUntil = Math.min(restartQuietUntil, Date.now() + 2500); tpQuiet = false; }
            refreshModState(true);
          }
        });
        tpSwInput = sw.querySelector('input');
        return sw;
      })())),
    h('div', { class: 'f-row sw-row', id: 'row-tproxy-wifi' },
      h('div', { class: 'f-label' }, 'WiFi 走代理',
        h('div', { class: 'f-desc', text: '开启：连上 WiFi 后，WiFi 流量也走代理' }),
        h('div', { class: 'f-desc', text: '关闭：连上 WiFi 后，WiFi 流量全部直连' }),
        twStatus),
      h('div', { class: 'f-ctl' }, (() => {
        const rowEl = () => document.getElementById('row-tproxy-wifi');
        const syncTw = (tpOnNow) => {
          const tpOn = tpOnNow === undefined ? !!(state.status && state.status.tproxy === 'true') : !!tpOnNow;
          const proxied = !!(state.status && state.status.tproxy_wifi === 'all');
          if (rowEl()) rowEl().style.opacity = tpOn ? '1' : '0.45';
          twStatus.textContent = !tpOn ? '需先开启 Tproxy 代理'
            : (proxied ? '已生效：WiFi 走代理' : '已生效：WiFi 直连');
        };
        const sw = switchCtl(state.status?.tproxy_wifi === 'all', async (v) => {
          if (busy) { sw.querySelector('input').checked = !v; return; }
          busy = true;
          uiToast(v ? '正在设置 WiFi 走代理…' : '正在设置 WiFi 直连…', 1200);
          try {
            const r = await cmdline(`set tproxy_wifi ${v ? 'all' : 'direct'}`);
            const out = ((r && r.stdout) || '').trim();
            if (!!r && r.errno === 0 && !/(^|\n)ERR/.test(out)) {
              if (state.status) state.status.tproxy_wifi = v ? 'all' : 'direct';
              uiToast(v ? '✅ WiFi 已改为走代理（连上 WiFi 约 5 秒后生效）' : '✅ WiFi 已改为直连（连上 WiFi 约 5 秒后生效）');
            } else {
              sw.querySelector('input').checked = !v;
              uiToast('⚠️ ' + (out || (r && r.stderr) || '操作失败'), 4000);
            }
            await refreshModState(true);
            syncTw();   // 切换后立刻按新的 wifi 值刷新文案，不等下一拍轮询
          } finally { busy = false; }
        });
        // 首次挂载：按当前 Tproxy 开关状态同步置灰
        queueMicrotask(() => syncTw(!!(state.status && state.status.tproxy === 'true')));
        // 供 refreshModState 在轮询时同步置灰与开关值
        window.__twSync = (tpOnNow) => syncTw(tpOnNow);
        return sw;
      })())),
    // 系统 IPv6：总开关——sysctl 级开关（disable_ipv6）之外，切换时同步配置里的
    // IPv6 相关开关（顶层 ipv6 / dns.ipv6）并重启服务，
    // 手术与重启都由后端 set system_ipv6 一次完成（见 cfg_ipv6_set_all）。
    h('div', { class: 'f-row sw-row' },
      h('div', { class: 'f-label' }, '系统 IPv6', h('div', { class: 'f-desc' }, v6DescMain), apnStatus,
        // 本机内核在 IPv6 下起不来接管时后端会自动回退成仅 IPv4 代理（见
        // scripts/mihomo.sh 的 ipv6_proxy_guard）。这行必须在界面上说清楚，
        // 否则用户只会看到「系统 IPv6 开着但代理不走 v6」，以为坏了。
        h('div', { class: STATUS_LINE_CLASS, style: APN_LINE_STYLE, hidden: st.ipv6_proxy !== 'fallback',
          text: '代理侧：本机内核无法在 IPv6 下接管，已回退为仅 IPv4 代理（系统 IPv6 与 IMS 不受影响）' })),
      h('div', { class: 'f-ctl' }, v6DiagBtn, (() => {
        let sw;
        sw = switchCtl(v6On, async (v) => {
          if (busy) { sw.querySelector('input').checked = !v; return; }
          busy = true;
          const wasDirty = state.dirty;
          // 说明文字与开关同帧换成目标状态：切完还挂着旧状态的文案，就是在骗人。
          v6DescMain.textContent = v6DescText(v);
          uiToast(v ? '正在启用系统 IPv6：同步配置并重启服务…' : '正在关闭系统 IPv6：同步配置并重启服务…', 3000);
          beginOpToast();
          // 切换会重启内核：运行时长不在按下瞬间归零起表（核心
          // 还没起来就开始计时＝提前计时）——旧值定格，新核确认活时才从 00:00 起表；
          // pid/资源徽标由 quickResPaint 在新内核一活就补上；服务未运行不重启、也不动时长。
          const dEl = document.getElementById('page-dashboard');
          const v6PrevPid = String(state.status?.pid || '');
          let v6Quiet = false;
          if (state.status && state.status.running) {
            // 重启在途守卫：set 里含 restart_core，「旧核已停、新核未起」的空窗期里
            // 心跳/res 会采到 running=0。不压住 restartUiInFlight() 的话，syncUpStart /
            // applyRunningFromRes 的空窗清理会把计时锚拆掉。
            restartQuietUntil = Date.now() + 20000;
            v6Quiet = true;
            // 运行时长不在按下瞬间归零、也不停表：锚不动＝旧值继续连续计时（含整个
            // 重启空窗）；新核确认活/权威 status 到手时由 anchorFresh / syncUpStart
            // 按 pid 变化归零一次、从 00:00 起表（锚定真实启动时刻）。
            state.status.pid = '';
            if (current === 'page-dashboard' && dEl) renderDashboard(dEl);
            armUpToast(v ? '✅ 系统 IPv6 已启用' : '✅ 系统 IPv6 已禁用');
            if (!DEMO && dEl) quickResPaint(dEl, {
              oldPid: v6PrevPid, stillActive: () => busy, reanchor: true,
              onReady: () => flushPendingUpToast(),
            }).catch(() => {});
          }
          try {
            const r = await cmdline(`set system_ipv6 ${v}`);
            const out = ((r && r.stdout) || '').trim();
            const ok = !!r && r.errno === 0 && !/(^|\n)ERR/.test(out);
            if (state.status) state.status.system_ipv6 = v ? 'true' : 'false';
            if (ok) {
              // 后端改过 config.yaml（ipv6 / dns.ipv6）：重载草稿，
              // 避免旧草稿在下次保存时把同步结果覆盖回去
              try { await loadConfig(); rerenderCurrent(); } catch (e) { /* 重载失败不影响开关 */ }
              if (wasDirty) uiToast('⚠️ 配置已由模块修改并重新载入，先前未保存的编辑已丢弃', 4200);
              // 本机内核在 IPv6 下起不来时后端只开系统协议栈、不改配置并回 WARN，
              // toast 必须照实说，不能继续报「配置已同步」
              const skipped = /代理维持仅 IPv4/.test(out);
              const tail = skipped ? '，本机无法在 IPv6 下接管流量，代理维持仅 IPv4'
                : /服务已重启/.test(out) ? '，配置已同步，服务已重启'
                  : /服务未运行/.test(out) ? '，配置已同步（服务未运行，下次启动生效）' : '，配置已同步';
              // 服务确实重启了＝提示等新核起表那一帧；没重启（服务未运行等）就立刻弹。
              const v6Msg = (v ? '✅ 系统 IPv6 已启用' : '✅ 系统 IPv6 已禁用') + tail;
              if (/服务已重启/.test(out)) armUpToast(v6Msg);
              else { dropPendingUpToast(); toastDoneFallback(v6Msg, 3200); }
            } else {
              v6DescMain.textContent = v6DescText(!v);   // 没成功：说明文字退回原状态
              dropPendingUpToast();
              uiToast('⚠️ ' + (out || (r && r.stderr) || '操作失败'), 5000);
            }
            refreshStatus(false, true).catch(() => { /* 补读失败不影响开关 */ });
          } finally {
            busy = false;
            // 收尾只留 2.5s 补读短窗。Math.min：把本次 20s 长窗收回，避免一直挂着盖住
            // 之后真实的「已停止」显示；也不挤掉别处刚按下的更长静默窗。
            if (v6Quiet) restartQuietUntil = Math.min(restartQuietUntil, Date.now() + 2500);
            // APN 协议刚被改写（关）或还原（开）：APN 状态行跟着刷新，不留旧读数。
            // 先把这一行改成「正在重新读取」，避免在 APN 库落盘 / 内核重启的几秒里
            // 一直挂着改动前的协议（「关了系统 IPv6，APN 还写着 IPv4/IPv6」就是这么来的）；
            // 随后多读几轮，读数稳定即停。
            if (sheetClose && sheetClose.isCurrent()) {
              const apnBefore = apnStatus.textContent;
              apnStatus.textContent = '首选 APN：正在重新读取…';
              // 关：APN 协议应变成仅 IPv4（读到不含 IPv6 的读数才算翻篇）；
              // 开：协议按接管前的原值还原，读数与原读数不同即算翻篇。
              void refreshApnStatus({
                tries: 4, gap: 1800,
                expect: v ? (t => t !== apnBefore) : (t => !/IPv6/i.test(t)),
              });
            }
          }
        });
        return sw;
      })())),
  );
  // 底部「取消」：本弹层各开关均为即时生效，取消＝关闭弹层（与点遮罩/下滑关闭等效），
  // 给习惯按钮收尾的用户一个明确出口。走 setSheetFooter 而非内容区按钮：单按钮
  // 动作行不会被 takeActionRow 自动上提（它只识别 2~3 个按钮的行）。
  setSheetFooter(h('button', {
    class: 'btn block', text: '取消',
    onclick: () => { if (sheetClose) sheetClose(); },
  }));
  // 打开弹层时异步刷一次最新状态，确保 Tproxy 与热点对账状态实时呈现
  startModPoll();   // 立即取一次轻量状态（不等完整 status），之后每 1.5 秒一次，关闭即停
  void refreshApnStatus();   // 首选 APN 协议/漫游：打开弹层取一次（content 要拉 JVM，不进轮询）
  refreshStatus().then(async () => {
    if (sheetClose && sheetClose.isCurrent()) await refreshModState();   // status 带回的可能是旧值，文案以轻量状态为准
  }).catch(() => {});
}
const modSettingsBtn = document.getElementById('modSettingsBtn');
if (modSettingsBtn) modSettingsBtn.onclick = openModuleSettingsSheet;
window.openModuleSettingsSheet = openModuleSettingsSheet;

// ================= 状态 =================
window.shellCmd = async (cmd) => cmdline(cmd);

let statusTimer = null;
let lastStatusSig = '';
// 运行时长：设备侧同时给出「采样时刻的 epoch 秒」与「已运行秒数」，两者相减即
// 内核启动的绝对时刻。前端只用这个绝对起点 + 本地时钟显示，不再把设备采样值与
// 本地收包时刻配对，因此命令耗时、回包乱序、命令排队都不会让秒数忽快忽慢。
let upStartMs = null;   // 内核启动时刻（本地时钟毫秒）
let upPid = null;       // 该起点对应的 pid，用于识别内核重启
let upStartPinnedUntil = 0;   // 起表钉锚有效期（15s，anchorFresh 起表时刷新）：窗口内权威漂移校正让路，保证 00:00 起表后连续计数
let restartQuietUntil = 0;    // 重启结束后短暂压住空窗 running=0，避免闪「已停止」
let statusEpoch = 0;          // 每次 cue 重启 +1，作废重启前已发出的 status/res
let opTargetRunning = null;   // 启停命令在途的乐观目标（1/0）：非权威回包与目标矛盾一律不收，防状态卡片横跳
// 通过 API 切换的模式是「运行时」状态，不会写进 config.yaml；
// status 里的 mode 默认来自配置文件，若后端回读 API 失败就会把高亮拽回配置值。
// 这里记住本次切换（绑定 pid），直到状态回读确认、或内核重启（pid 变化）才清除。
// 运行模式（clash mode）白名单归一化：后端/内核回读值可能带大小写、首尾空白或非标准取值，
// 统一成 rule/global/direct，非法值兜底 rule，避免当前模式按钮都不命中 on 高亮。
function normalizeClashMode(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  return ['rule', 'global', 'direct'].includes(s) ? s : 'rule';
}
let modeOverride = null;
let modeBusy = false;
let proxyModeBusy = false;
let proxyModeTarget = null; // UI-only in-flight target; cleared on completion/failure, never a runtime claim.
let svcBusy = false;   // 总开关启停在途：防连击（乐观渲染后用户可能以为没生效再点）
let modeRequestId = 0;

const connectionModeTracker = createConnectionModeTracker({
  read: getConnections,
  getContext: () => ({
    running: !!Number(state.status?.running), pid: state.status?.pid || '', epoch: statusEpoch,
    paused: DEMO || panelForeground || current !== 'page-dashboard'
      || document.visibilityState !== 'visible',
    busy: svcBusy || serviceRestartBusy || serviceRestartChain || !!state.saveBusy,
  }),
  onChange: () => { bumpUiRev(); paintDashboardConnectionMode(); },
});
function paintDashboardConnectionMode() {
  if (panelForeground || current !== 'page-dashboard' || document.visibilityState !== 'visible') return;
  document.querySelectorAll('#page-dashboard [data-connection-proxy-mode]').forEach(el => {
    el.textContent = connectionModeTracker.getLabel();
  });
}
onCoreConfigApplied(() => {
  connectionModeTracker.invalidate();
  paintDashboardConnectionMode();
  queueMicrotask(() => { void connectionModeTracker.refresh({ force: true }); });
});
let connectionModeTimer = null;
function refreshDashboardConnectionMode() {
  paintDashboardConnectionMode();
  void connectionModeTracker.refresh();
}
function startConnectionModeLoop() {
  if (connectionModeTimer) return;
  refreshDashboardConnectionMode();
  connectionModeTimer = setInterval(() => {
    if (userScrollingOrEditing()) return;
    refreshDashboardConnectionMode();
  }, 1000);
}

function fmtDur(sec) {
  const p = n => String(n).padStart(2, '0');
  const d = Math.floor(sec / 86400), hh = Math.floor((sec % 86400) / 3600);
  const mm = Math.floor((sec % 3600) / 60), ss = Math.floor(sec % 60);
  return (d ? `${d}天${p(hh)}` : p(hh)) + `:${p(mm)}:${p(ss)}`;
}
function statusSig(st) {
  // 只把"会改变页面结构"的字段放进签名；uptime 每秒都在变，单独定点更新
  if (!st) return 'null';
  return [st.running, st.pid, st.mode, st.core, st.autostart, st.current_ver,
    st.official_exists, st.official_ver,
    st.controller, st.config_exists, st.tproxy, st.tproxy_state, st.proxy_mode,
    (modeOverride ? modeOverride.pid + ':' + modeOverride.mode : '')].join('|');
}
let warnedJsonRepair = false;      // 同一会话只记一次「已自动修复」，避免刷屏

let lastStatusFetchTs = 0;   // 状态获取节流：5 秒心跳（仅概览页）与「落地补一次」共用
let idleStatusT = 0;           // 落地补刷的延后句柄（合并连发，突发期间不落桥）
function startDashLogLoop() {
  if (dashLogTimer) return;
  dashLogTimer = setInterval(() => {
    if (current !== 'page-dashboard' || document.visibilityState !== 'visible') return;   // 离开不烧桥，也不再自杀（落地复用 DOM 时环还在）
    if (panelForeground) return;   // 面板在前台：桥一次都不发（这是面板内卡顿最大的一路争抢）
    if (!dashLogsFn || dashLogBusy || logsPaused || userScrollingOrEditing()) return;   // 突发/拖动中直接跳过本轮：不吃退避额度，停手后 1 秒内恢复
    if (Date.now() < dashLogSkipUntil) return;
    dashLogBusy = true;
    Promise.resolve(dashLogsFn()).then((changed) => {
      if (changed) { dashLogStreak = 0; dashLogSkipUntil = 0; }
      else { dashLogStreak++; dashLogSkipUntil = Date.now() + Math.min(8000, 1000 << Math.min(3, dashLogStreak - 1)); }
    }).catch(() => { }).finally(() => { dashLogBusy = false; });
  }, 1000);
}

// 后端校验失败输出分段：首行 `ERR_CONFIG: <统称标题>`，次行 `原因：<可读原因>`，
// 其后才是内核原始日志。toast / 启动失败弹层只展示统称标题 + 可读原因，
// 原始日志仍完整留在界面日志与诊断复制里。返回空串表示不是这类输出。
function friendlyConfigMsg(msg) {
  const lines = String(msg || '').split('\n').map(s => s.trim()).filter(Boolean);
  const headIdx = lines.findIndex(l => /^ERR_CONFIG:/.test(l));
  if (headIdx < 0) return '';
  const head = lines[headIdx].replace(/^ERR_CONFIG:\s*/, '');
  const reason = lines.slice(headIdx + 1).find(l => /^原因：/.test(l)) || '';
  return reason ? `${head}；${reason}` : head;
}

// prefetched：启停/重启命令（start-json / stop-json / restart-json）已经把状态 JSON
// 一并带回来了，直接用它，不再多发一次 status 往返（慢设备上省一两百毫秒）。
// 带回的 JSON 多两个字段：action_rc / action_msg —— 命令失败时把原因弹给用户
// （以前总开关启动失败只会默默弹回，用户什么都看不到）。
async function refreshStatus(showErr = false, background = false, prefetched = null) {
  if (panelForeground) return;
  if (panelForeground || (background && userScrollingOrEditing())) return;
  const requestedModeRev = modeRequestId;
  if (DEMO) {
    state.status = defaultStatus();
    if (current === 'page-dashboard') rerenderCurrent();
    return;
  }
  lastStatusFetchTs = Date.now();
  const epoch = statusEpoch;
  const initialLogsP = !prefetched && !state.status && !state.statusErr ? readDashboardLogs() : null;
  let r = prefetched || await cmdline('status');
  if (prefetched && !parseJsonLoose(prefetched && prefetched.stdout)) {
    // 带回的输出不是合法 JSON（老脚本 / 输出被污染）：退回普通 status 读数
    r = await cmdline('status');
  }
  if (initialLogsP) await initialLogsP; // Commit initial status only after logs are cached.
  if (epoch !== statusEpoch) return; // 重启已开始：丢弃重启前发出的 status / status-fast
  if (panelForeground || (background && userScrollingOrEditing())) return;
  let j = parseJsonLoose(r && r.stdout);
  // 配置文本已经由动作入口安全回填，不把 base64 大文本存进长期状态/状态签名。
  if (j && Object.prototype.hasOwnProperty.call(j, 'service_config_b64')) delete j.service_config_b64;
  // 解析靠修复才成功：状态能正常显示，但源头有问题，记一条 WARN 留痕（不打扰用户）
  if (j && lastJsonRepair() && !warnedJsonRepair) {
    warnedJsonRepair = true;
    uiLog('warn', `status 输出含非法字符，${lastJsonRepair()}`, execBrief('status', r, 400));
  }
  if (!j) {
    // 二次尝试：把 stderr 丢掉，并只截取以 { 开头到 } 结尾的那一段再交给前端。
    // 应对「管理器把 stderr 并进 stdout」「环境里有别的东西往 stdout 打字」这类脏输出。
    const r2 = await cmdline("status 2>/dev/null | sed -n '/^{/,/^}/p'");
    const j2 = parseJsonLoose(r2 && r2.stdout);
    if (j2) { uiLog('warn', 'status 首次输出被污染，已用净化模式取回状态', execBrief('status', r, 300)); r = r2; j = j2; }
  }
  if (panelForeground || (background && userScrollingOrEditing())) return;
  if (j) {
    // 启停 ACK 是最小快照；保留已知的安装/版本/配置元数据，严禁在此补发完整 status。
    if (j.status_partial === 1) j = { ...(state.status || {}), ...j };
    if (j.mode != null) j.mode = normalizeClashMode(j.mode);
    // 在已确认的 PATCH 之前发出的状态请求，不能撤销那次写入。
    if (requestedModeRev !== modeRequestId && modeOverride && String(j.pid || '') === modeOverride.pid) {
      j.mode = modeOverride.mode;
      j.mode_src = 'pending';
    }
    const previousMode = state.status?.mode;
    // 网络匹配刚触发启动：res 已把界面打成「启动中」，此时 status 还读不到 pid。
    // 不能用 running=0 把乐观状态盖回去，否则未匹配启用服务会卡在「已停止」好几秒。
    const authoritative = isRestartAuthoritative(prefetched, j);
    if (state.status && state.status.cpu_dbg === 'starting' && !j.running && !authoritative) {
      return;
    }
    // 重启/启停空窗：心跳 / status-fast（也走 prefetched）会读到旧状态（running=0、
    // 仍是旧 pid，或启停在途的反向 running）。只有 start/stop/restart-json（带
    // action_rc）的权威结果才能翻面（见 gapReject）。
    if (gapReject(authoritative, j.running, j.pid)) return;
    // 显隐名单是纯本地面板显示层：状态回包是后端快照，写盘还在后台排队，
    // 不能用尚未确认的旧值把刚在面板上切换的名单回滚。替换前先留存本地名单，替换后回填。
    const keptHidden = state.status ? state.status.hidden_groups : undefined;
    // 后端不再缓存出口 IP（status 里恒为空串），这里保留前端已探测到的值，
    // 否则每次心跳整体替换 status 都会把卡片上的 IP 冲成「—」。
    const keptExit = state.status ? {
      exit_ip: state.status.exit_ip || '', exit_addr: state.status.exit_addr || '',
      proxy_ip: state.status.proxy_ip || '', proxy_addr: state.status.proxy_addr || ''
    } : null;
    state.status = j;
    if (state.status && keptHidden != null) state.status.hidden_groups = keptHidden;
    if (state.status && keptExit && (keptExit.exit_ip || keptExit.proxy_ip)) {
      state.status.exit_ip = keptExit.exit_ip;
      state.status.exit_addr = keptExit.exit_addr;
      state.status.proxy_ip = keptExit.proxy_ip;
      state.status.proxy_addr = keptExit.proxy_addr;
    }
    cacheStatus(state.status);
    if (j.running && j.pid) lastLivePid = String(j.pid);
    // 轻量资源轮询（见 startResourceLoop）曾因后端命令缺席而停摆时，这里给一次重试机会：
    // 状态刷新成功说明后端可用，下一拍就恢复 CPU / 内存的 2 秒刷新。
    resFails = 0;
    maybeScheduleCpuFill(j);   // 见函数注释：尚无值 / 只有占位值时按 cpu_wait_ms 排一次补读
    if (previousMode !== j.mode && typeof window !== 'undefined') window.dispatchEvent(new window.Event('mihomo-mode-changed'));
    state.statusErr = null;
    syncUpStart(state.status);
    // 启停命令带回的结果：失败原因直接给用户看（成功时页面状态变化本身就是反馈）
    if (prefetched && j.action_rc != null && Number(j.action_rc) !== 0) {
      const msg = String(j.action_msg || '').trim();
      uiLog('warn', '启停命令返回失败', msg);
      // 优先展示以 ERR/WARN 开头的首行（如「ERR_CONFIG: 配置校验失败…」）；
      // 首行不像结论时才退回末两行（内核时间戳行 + 超时行，以前经常把
      // 「time=…Geosite Matcher…」这种日志中段当成结果弹给用户）。
      uiToast('操作未成功：' + (() => {
        const friendly = friendlyConfigMsg(msg);
        if (friendly) return friendly;
        const lines = msg.split('\n').filter(Boolean);
        if (lines.length && /^(ERR|WARN)/.test(lines[0])) return lines[0];
        return lines.slice(-2).join(' ') || '请查看运行日志';
      })(), 5000);
    }
  } else {
    state.status = null;
    // 这里以前只弹个 toast 就完事，用户什么证据都留不下。现在必定写一条日志：
    // 落盘失败也会进浏览器缓存，「工具 → 界面日志」一定拿得到。
    state.statusErr = execBrief('status', r, 600);
    uiLog('error', '状态获取失败（status 输出不是合法 JSON）', state.statusErr);
    if (showErr) uiToast('状态获取失败: ' + ((r && (r.stderr || r.stdout)) || '无输出'), 3000);
  }
  // 运行中的实时 mode 由 status 内部从 API 回读；回读成功（与覆盖值一致）即可丢弃覆盖
  if (modeOverride && state.status) {
    if (String(state.status.pid || '') !== String(modeOverride.pid)) modeOverride = null;   // 内核已重启
    else if (state.status.mode === modeOverride.mode) modeOverride = null;                  // 已同步
    else if (state.status.mode_src === 'live') modeOverride = null;                         // 实时回读与覆盖值不符，以内核为准
  }
  if (initialLogsP) bumpUiRev(); // Hidden dashboard skeleton must also be invalidated.
  // 签名比对与「落地缓存作废」必须和当前在哪一页无关：
  // 在内核页下载完内核时状态就变了，若因为不在概览页就提前
  // return，bumpUiRev() 不会执行，概览页的落地缓存仍被 pageIsFresh 判为新鲜 ——
  // 切回状态页复用的是旧 DOM，显示「未安装」，只有重进面板才会刷新。
  void connectionModeTracker.refresh();
  const sig = statusSig(state.status);
  const sigChanged = sig !== lastStatusSig;
  if (sigChanged) {
    lastStatusSig = sig;
    bumpUiRev();            // 运行态变了：所有页面的落地缓存一并作废
  }
  // 概览页：仅当关键状态变化才整体重绘；运行秒数仅定点更新文本，杜绝周期性跳动
  if (document.visibilityState !== 'visible' || current !== 'page-dashboard') return;
  if (sigChanged) rerenderCurrent();
  else { paintUptime(); paintResources(); }
}

// 由「设备采样时刻 - 已运行秒数」得到内核启动的绝对时刻。
// date 与 ps etime 都是整秒截断，各自 ±1 秒，两次轮询的候选值差异最大接近 2 秒；
// 阈值必须严格大于该抖动上限（取 3 秒），否则截断噪声会周期性触发校正，
// 表现为运行时长秒数每隔几次轮询就停顿/回跳一下。真实漂移（换内核之外的异常）才会达到 3 秒。
function restartUiInFlight() {
  return !!(serviceRestartBusy || serviceRestartChain || (typeof state !== 'undefined' && state.saveBusy) || Date.now() < restartQuietUntil);
}
function isRestartAuthoritative(prefetched, j) {
  return !!(prefetched && j && j.action_rc != null);
}
// 重启/启停在途的回包过滤（status 与 res 两个入口共用）：非权威回包里，与启停乐观
// 目标矛盾的 running、空窗里的 running=0、仍是旧实例的 pid 一律不收——只有
// start/stop/restart-json 带回的权威结果（action_rc）才允许翻面；否则旧状态/未起核
// 的回包会把「运行状态卡片」打回去，状态反复横跳。strictPid（res 侧）：running 却
// 没 pid 也不收。
function gapReject(isAuth, running, pid, strictPid) {
  if (isAuth || !restartUiInFlight()) return false;
  if (opTargetRunning != null && !!running !== !!opTargetRunning) return true;
  if (!running) return true;
  if (strictPid && !String(pid || '')) return true;
  if (lastLivePid && String(pid || '') === lastLivePid) return true;
  return false;
}
function syncUpStart(st) {
  if (!st || !st.running) {
    // 重启空窗（旧核已停、新核未起）：别拆掉 cue 钉的 00:00 锚，否则时长会闪成「—」
    if (restartUiInFlight()) return;
    upStartMs = null; upPid = null; upStartPinnedUntil = 0; return;
  }
  const pid = String(st.pid || '');
  const epoch = Number(st.epoch_sec);
  const dev = Number(st.uptime_sec);
  let start = null;
  if (Number.isFinite(epoch) && epoch > 0 && Number.isFinite(dev) && dev >= 0) {
    start = Math.round(epoch * 1000 - dev * 1000);
  } else if (Number.isFinite(dev) && dev >= 0) {
    start = Date.now() - dev * 1000;          // 无 epoch 时的粗略起点
  }
  if (start === null) return;
  const pinned = Date.now() < upStartPinnedUntil;   // 起表钉锚窗口：只挡「同实例」的权威漂移校正
  if (upStartMs === null || pid !== upPid) {
    upStartMs = start;   // 首次 / 换 pid＝新核：必按真实启动时刻归零起表（钉锚不挡换核，反复重启都要重新计时）
    upPid = pid;
    flushPendingUpToast();   // 计时归零这一帧，把待弹的「已开启/已重启」提示一起放出来
    return;
  }  // 首次 / 重启
  if (!pinned && Math.abs(start - upStartMs) >= 3000) { upStartMs = start; upPid = pid; }          // 大幅漂移
}

// 运行时长 = 本地时钟 − 内核启动时刻：严格逐秒 +1，不做任何本地累加
function currentUptimeText() {
  const st = state.status;
  const fromAnchor = () => fmtDur(Math.max(0, Math.floor((Date.now() - upStartMs) / 1000)));
  const rawUptime = () => String((st && st.uptime) || '').replace(/[\x00-\x1f]/g, '').trim();
  if (!st || !st.running) {
    // 重启/启停在途：不要闪「—」。有锚就连续计数（旧值继续走秒，含重启空窗——
    // 不归零也不停表）；锚空＝没有可走的计数（如停止中），给旧值原样或「—」。
    if (restartUiInFlight()) return upStartMs != null ? fromAnchor() : (rawUptime() || '—');
    return '—';
  }
  if (upStartMs === null) return rawUptime() || '—';
  return fromAnchor();
}
function paintUptime() {
  const up = document.querySelector('#page-dashboard [data-uptime]');
  if (!up) return;
  up.textContent = currentUptimeText();
}

// CPU / 内存占用：与 uptime 同款定点更新 —— 数值随心跳每次都在变，放进 statusSig
// 会周期性整页重绘，故只按 data-cpu / data-mem 定点换文本（心跳 5s 一拍）。
// cpu_pct 为跨读数差分：内核刚启动 / 刚刷入模块的第一拍没有基线（cpu_dbg=new/short）
// → 显示「CPU …」；若持续不是数值（后端读取失败），把 cpu_dbg 原因直接显示出来
// （如 CPU !stat12），截图即可定位，不用翻日志。
function resText(kind, st) {
  if (kind === 'cpu') {
    const v = st && st.cpu_pct;
    if (typeof v === 'number' && v >= 0) return 'CPU ' + v.toFixed(1) + '%';
    const dbg = st ? String(st.cpu_dbg || '') : '';
    if (!dbg || dbg === 'new' || dbg === 'short') return 'CPU …';
    return 'CPU !' + dbg;
  }
  const k = st && Number(st.mem_kib);
  if (!Number.isFinite(k) || k <= 0) return 'MEM —';
  return k >= 1024 ? 'MEM ' + (k / 1024).toFixed(1) + ' MiB' : 'MEM ' + Math.round(k) + ' KiB';
}
function resBadge(kind, st) {
  const title = kind === 'cpu'
    ? (st && st.cpu_dbg === 'avg'
      ? 'mihomo 进程 CPU 占用（当前为生命期均值，稍后换成实时值）'
      : 'mihomo 进程 CPU 占用（实时窗口差分，每 2 秒刷新）')
    : 'mihomo 进程常驻内存（RSS，每 2 秒刷新）';
  return h('span', { class: 'badge b', dataset: { [kind]: '1' }, text: resText(kind, st), title });
}
function paintResources() {
  const st = state.status;
  for (const kind of ['cpu', 'mem']) {
    const el = document.querySelector('#page-dashboard [data-' + kind + ']');
    if (el) {
      el.textContent = resText(kind, st);
      // 占位值（生命期均值）与实时值的说明不同，同时把 title 换掉，长按/悬停看到的一直是对的
      const title = kind === 'cpu'
        ? (st && st.cpu_dbg === 'avg'
          ? 'mihomo 进程 CPU 占用（当前为生命期均值，下一拍换成实时值）'
          : 'mihomo 进程 CPU 占用（实时窗口差分，每 2 秒刷新）')
        : 'mihomo 进程常驻内存（RSS，每 2 秒刷新）';
      if (el.title !== title) el.title = title;
    }
  }
}

// ---------------- CPU / 内存实时刷新（状态页徽标） ----------------
// 状态心跳是 5 秒一拍，而且每次都要陪跑完整 status（API 回读 + 配置扫描）；CPU / 内存
// 若只靠它更新，最快也要等 5 秒才动一次。这里给状态页单开一路轻量轮询：后端 `res` 命令
// 只读 /proc（pid 判活 + stat/statm/uptime），取回后只定点换两个徽标的文本 ——
// 不整页重绘、不进 statusSig。
// 节拍 2 秒：与 proc_res_usage 的 2 秒采样窗口对齐（更快只会读到同一个窗口值）。
// 与其它周期工作同一套让路规则：非状态页 / 不可见 / 面板前台 / 正在滑动或切页 / 上一次还没回来
// 一律跳过本轮；后端命令不存在（老脚本）时连挂 3 次即自动停摆，等下一次状态刷新再恢复。
const RES_POLL_MS = 1000;
let resTimer = null, resBusy = false, resFails = 0;
// 取一次轻量资源读数并并入 state.status（返回取回的 JSON，失败为 null）。
// 单次只有一个在飞（resBusy 互斥）；内核换了（重启 / 停止）时这一拍作废，
// 等状态心跳把整页带成新的。
async function fetchResourcesOnce() {
  if (DEMO || resBusy) return null;
  resBusy = true;
  const epoch = statusEpoch;
  try {
    const r = await cmdline('res');
    if (epoch !== statusEpoch) return null;
    const j = parseJsonLoose(r && r.stdout);
    if (!j) { resFails++; return null; }
    resFails = 0;
    const cur = state.status;
    if (!cur) return j;
    const runNow = !!j.running;
    const runWas = !!cur.running;
    const pidNow = String(j.pid || '');
    const pidWas = String(cur.pid || '');
    // 网络匹配后台启停只改 pid 文件。完整 status 要回读控制器 API（内核刚起/刚停
    // 时 curl 能堵 3 秒），以前只触发 refreshStatus 就要等十来秒才换「运行中」。
    // 这里先按 res 的 running/pid 改签名并立刻重绘状态页，再后台拉一次快状态对齐。
    if (runNow !== runWas || (runNow && pidNow && pidNow !== pidWas)) {
      applyRunningFromRes(cur, j);
      return j;
    }
    if (!runNow || pidNow !== pidWas) return null;
    if (typeof j.cpu_pct === 'number') cur.cpu_pct = j.cpu_pct;
    if (typeof j.cpu_dbg === 'string') cur.cpu_dbg = j.cpu_dbg;
    if (typeof j.mem_kib === 'number') cur.mem_kib = j.mem_kib;
    if (current === 'page-dashboard') paintResources();
    return j;
  } catch (e) {
    resFails++;
    return null;
  } finally {
    resBusy = false;
  }
}
function applyRunningFromRes(cur, j) {
  const runNow = j.running ? 1 : 0;
  // 重启/启停空窗 res 会读到 running=0、仍是旧 pid（或启停在途的反向 running）：
  // 不要把乐观面打回去（见 gapReject）。
  if (gapReject(false, runNow, j.pid, true)) return;
  cur.running = runNow;
  cur.pid = j.pid || '';
  if (runNow && cur.pid) lastLivePid = String(cur.pid);
  if (!runNow) {
    cur.cpu_pct = null;
    cur.cpu_dbg = 'stopped';
    cur.cpu_wait_ms = 0;
    cur.mem_kib = 0;
    cur.uptime = '';
    cur.uptime_sec = 0;
    upStartMs = null;
    upPid = null;
  } else {
    if (typeof j.cpu_pct === 'number') cur.cpu_pct = j.cpu_pct;
    if (typeof j.cpu_dbg === 'string') cur.cpu_dbg = j.cpu_dbg;
    if (typeof j.mem_kib === 'number') cur.mem_kib = j.mem_kib;
  }
  const sig = statusSig(cur);
  if (sig !== lastStatusSig) {
    lastStatusSig = sig;
    bumpUiRev();
    if (document.visibilityState === 'visible' && current === 'page-dashboard' && !panelForeground) {
      rerenderCurrent();
    }
  }
  // 还在校验、pid 没落盘：status-fast 会读到 running=0 把「启动中」盖回去
  if (j.cpu_dbg === 'starting') return;
  // 快状态：跳过 api_mode 的 curl，避免刚启停时堵 3 秒把下一次心跳也挤掉
  refreshStatusFast();
}
let statusFastBusy = false;
async function refreshStatusFast() {
  if (DEMO || panelForeground || statusFastBusy) return;
  if (restartUiInFlight()) return;
  statusFastBusy = true;
  const epoch = statusEpoch;
  try {
    const r = await cmdline('status-fast');
    if (epoch !== statusEpoch || restartUiInFlight()) return;
    const j = parseJsonLoose(r && r.stdout);
    if (j) await refreshStatus(false, false, r);
    else refreshStatus(false, false);
  } catch (e) {
    if (epoch !== statusEpoch || restartUiInFlight()) return;
    refreshStatus(false, false);
  } finally {
    statusFastBusy = false;
  }
}
function startResourceLoop() {
  clearInterval(resTimer);
  resTimer = setInterval(() => {
    if (DEMO) return;
    if (current !== 'page-dashboard' || document.visibilityState !== 'visible') return;
    if (panelForeground || userScrollingOrEditing()) return;
    if (resBusy || resFails >= 3) return;
    // 滚动让路不能饿死启停探测：网络匹配的 running 翻转必须每秒都能看到
    fetchResourcesOnce();
  }, RES_POLL_MS);
}

// 心跳对齐到秒的翻转点，让显示恰好在整秒处跳变（而非任意相位）
let upTimer = null;
function startUptimeTicker() {
  clearTimeout(upTimer);
  const tick = () => {
    if (document.visibilityState === 'visible' && current === 'page-dashboard' && !panelForeground) paintUptime();
    const delay = upStartMs === null ? 1000 : (1000 - ((Date.now() - upStartMs) % 1000));
    upTimer = setTimeout(tick, Math.min(1000, Math.max(120, delay)));
  };
  tick();
}
window.refreshStatus = refreshStatus;

// 上述「CPU 基线提速」的补读定时器：同一时刻最多一个，防止多路 status 并发时堆叠。
// delayMs = 后端给的剩余窗口（cpu_wait_ms）+ 一点余量；0 / 缺省 = 老后端，退回原来的 2.5 秒。
// 上限仍是 2.5s、下限 200ms：补读本身要过一次 exec 桥，排得比桥往返还密只会堆请求；
// 后端每次都回报新的 cpu_wait_ms，所以「短窗口 → 真值」是收敛的，不会越排越多。
// 状态页 CPU 出值提速：① 无基线时后端先给「生命期均值」占位（cpu_dbg=avg），首帧即有数；
// ② 尚无值 / 只有占位值时补一次后台读数换成实时窗口值 —— 补读时机不再盲等 2.5s，
//    而是照后端给的 cpu_wait_ms（首次窗口 600ms、稳态 2s 的剩余量）来排；
// ③ 实时值落地后取消未触发的补读。
// 两个入口都要调：boot-data 首屏（进状态页看到的第一份状态）与 status 心跳。
function maybeScheduleCpuFill(st) {
  if (!st || current !== 'page-dashboard') return;
  const hasCpu = typeof st.cpu_pct === 'number' && st.cpu_pct >= 0;
  if (hasCpu && st.cpu_dbg !== 'avg') {          // 真值在手：这一轮结束
    cpuFillTries = 0;
    if (cpuEarlyTimer) { clearTimeout(cpuEarlyTimer); cpuEarlyTimer = null; }
    return;
  }
  if (!hasCpu && !st.running) return;            // 没在跑内核：没有可读的进程
  cpuFillTries = 0;
  scheduleCpuEarlyFetch(Number(st.cpu_wait_ms) > 0 ? Number(st.cpu_wait_ms) + 150 : 0);
}

const CPU_FILL_MAX_TRIES = 5;    // 补读次数上限：防后端一直不给值时无休止排队
let cpuEarlyTimer = null, cpuFillTries = 0;
function scheduleCpuEarlyFetch(delayMs = 0) {
  if (cpuEarlyTimer || cpuFillTries >= CPU_FILL_MAX_TRIES) return;
  const delay = Math.min(2500, Math.max(150, Number(delayMs) || 2500));
  cpuEarlyTimer = setTimeout(async () => {
    cpuEarlyTimer = null;
    if (current !== 'page-dashboard') return;
    if (document.visibilityState !== 'visible' || panelForeground) return;
    // 走轻量 res（后端只读 /proc，零 fork，一次往返十几毫秒），而不是整条 status
    // （status 要回读控制器 API、扫配置、还等首屏日志 —— 慢设备上就是几百毫秒起）。
    // 只为把一个 CPU 数字填上，没必要付那份钱。
    const j = await fetchResourcesOnce();
    if (!j) { refreshStatus(false, true); return; }   // 取不到（老后端 / 异常）：退回完整刷新
    const hasCpu = typeof j.cpu_pct === 'number' && j.cpu_pct >= 0;
    if (hasCpu && j.cpu_dbg !== 'avg') return;        // 真值到手
    // 还没到窗口：按后端给的剩余量再排一次（每次都比上一次更接近出值，收敛）
    cpuFillTries++;
    if (cpuFillTries < CPU_FILL_MAX_TRIES) {
      scheduleCpuEarlyFetch(Number(j.cpu_wait_ms) > 0 ? Number(j.cpu_wait_ms) + 150 : 0);
    }
  }, delay);
}

// ---- 启停/重启结果的即时 toast（新实例一确认就弹；链尾兜底按「操作会话」去重） ----
// 会话化：每次操作开始（beginOpToast）开新号。即时提示与链尾兜底同属一次操作只弹
// 一条；下一次操作（哪怕紧接着）照弹。按固定时间窗去重不可靠——真机重启链尾要
// 3 秒以上才回来，窗口一过期即时提示+链尾就双弹。
function beginOpToast() {
  if (typeof window === 'undefined') return;
  window.__mbOpToastSeq = (window.__mbOpToastSeq || 0) + 1;
  window.__mbDoneToastAt = 0;
}
function toastUpDone(msg) {
  if (typeof window !== 'undefined' && window.__mbDoneToastAt && window.__mbDoneToastSeq === window.__mbOpToastSeq) return;
  if (typeof window !== 'undefined') { window.__mbDoneToastAt = Date.now(); window.__mbDoneToastSeq = window.__mbOpToastSeq; }
  uiToast(msg, 2500);
}
function toastDoneFallback(msg, ms) {
  if (typeof window !== 'undefined' && window.__mbDoneToastAt && window.__mbDoneToastSeq === window.__mbOpToastSeq) return;
  if (typeof window !== 'undefined') { window.__mbDoneToastAt = Date.now(); window.__mbDoneToastSeq = window.__mbOpToastSeq; }
  uiToast(msg, ms || 2800);
}

// ---- 「已开启 / 已重启」类提示与运行时长起表对齐 ----
// toast 要落在运行时长归零的那一帧上。判据不能是「命令返回」：tproxy-set 现在会
// 等规则装好才返回（返回时新核往往已经跑了几秒，时长早已在轮询里归零），按下瞬间
// 归零也不对（核心还没起）。这里登记一条待弹提示，由 anchorFresh / syncUpStart 在
// 「确认新核、计时归零」那一刻统一弹出 —— 谁先发现新核都一样，提示与 00:00 同帧。
// 迟迟等不到新核（服务本来没运行 / 启动失败）则由兜底定时器照实弹出，不会吞掉。
const PENDING_UP_TOAST_MS = 10000;
let pendingUpToast = null;
let pendingUpToastTimer = 0;
function armUpToast(msg) {
  // 本次操作已经弹过完成提示了（另一个入口先到）：不再登记，免得兜底定时器补一条
  if (typeof window !== 'undefined' && window.__mbDoneToastAt
    && window.__mbDoneToastSeq === window.__mbOpToastSeq) return;
  pendingUpToast = msg;
  if (pendingUpToastTimer) clearTimeout(pendingUpToastTimer);
  pendingUpToastTimer = setTimeout(() => {
    pendingUpToastTimer = 0;
    if (!pendingUpToast) return;
    const m = pendingUpToast;
    pendingUpToast = null;
    toastDoneFallback(m, 3200);
  }, PENDING_UP_TOAST_MS);
}
function flushPendingUpToast() {
  if (!pendingUpToast) return;
  const m = pendingUpToast;
  pendingUpToast = null;
  if (pendingUpToastTimer) { clearTimeout(pendingUpToastTimer); pendingUpToastTimer = 0; }
  // 同帧把 00:00 画上去：只弹提示、时长还停在旧值的话，看起来就是「又不同步了」
  try { paintUptime(); } catch (e) { /* 绘制失败不影响提示 */ }
  toastUpDone(m);
}
function dropPendingUpToast() {
  pendingUpToast = null;
  if (pendingUpToastTimer) { clearTimeout(pendingUpToastTimer); pendingUpToastTimer = 0; }
}

// ---- 启停结果报告弹层 ----
// 报告类弹层（启动 / 关闭 / 已停止）挂一个专属类，紧凑与底边留白只对这三个弹层生效，
// 不牵动订阅编辑、源码编辑器等其它共用 #sheet 的弹层。core.js 每次打开新弹层会先摘掉这个类。
// 报告标题配色：启动成功绿、关闭成功红、已停止灰、失败红。
// 标题在轮询里会翻字，所以每次改文案都走这里，顺带把配色刷一遍。
function paintReportTitle(el, text) {
  if (!el) return;
  el.textContent = text;
  el.classList.remove('rt-ok', 'rt-off', 'rt-bad', 'rt-close');
  if (/失败/.test(text)) el.classList.add('rt-bad');
  else if (/启动成功/.test(text)) el.classList.add('rt-ok');
  else if (/关闭成功/.test(text)) el.classList.add('rt-close');
  else if (/已停止/.test(text)) el.classList.add('rt-off');
}

function markReportSheet() {
  const el = document.getElementById('sheet');
  if (el) el.classList.add('sheet-report');
  // 标题行 + 条目列表一起装进一个描边框：外框（粗、近黑），标题与条目之间（细线），
  // 条目之间（细线）。只在报告弹层做，普通弹层不受影响。
  const content = document.getElementById('sheetContent');
  if (!content) return;
  // 打开时先按当前文案上一次色（“正在启动中”这种还没结果的保持默认色）
  const h3 = content.querySelector('.sheet-title-row h3');
  if (h3) paintReportTitle(h3, h3.textContent || '');
  if (content.querySelector('.report-frame')) return;
  const titleRow = content.querySelector('.sheet-title-row');
  const list = content.querySelector('.report-list');
  if (!titleRow && !list) return;
  const frame = document.createElement('div');
  frame.className = 'report-frame';
  content.insertBefore(frame, titleRow || list);
  if (titleRow) frame.appendChild(titleRow);
  if (list) frame.appendChild(list);
}

// 启动：动态面板，按下即弹出，条目随状态轮询逐项点亮，全部就绪后标题翻「模块启动成功」。
// 停止：静态结果面板，列出本次还原项。条件项（Tproxy、系统 IPv6）读 state.status；
// 固定分流/拦截规则来自 config.yaml。
const REPORT_MODE_LABEL = { rule: '规则模式', global: '全局模式', direct: '直连模式' };
const REPORT_PROXY_MODE_LABEL = { tproxy: 'TProxy 模式', none: '无透明接管' };

// 行状态：done 已完成(✓绿) / waiting 启动中(○灰) / skip 不适用(○灰) / fail 未就绪(✕红)
const REPORT_ICON = { done: '✓', waiting: '○', skip: '○', fail: '✕' };
const REPORT_CLS = { done: 'ok', waiting: '', skip: 'muted', fail: 'bad' };

function reportRow(icon, title, sub) {
  return h('div', { class: 'report-row' },
    h('span', { class: 'report-ic', text: icon }),
    h('div', { class: 'report-body' },
      h('div', { class: 'report-t', text: title }),
      sub ? h('div', { class: 'report-s', text: sub }) : null));
}

function reportLabelsOf(s) {
  const modeLabel = REPORT_MODE_LABEL[s.mode] || s.mode || '规则模式';
  const pmLabel = REPORT_PROXY_MODE_LABEL[s.proxy_mode] || s.proxy_mode || '无透明接管';
  // 控制器监听地址 0.0.0.0/* 对外应展示本机回环，与状态页其他位置口径一致
  const ctl = String(s.controller || '9091').replace(/^0\.0\.0\.0/, '127.0.0.1').replace(/^\*/, '127.0.0.1');
  return { modeLabel, pmLabel, ctl };
}

// 启动条目评估：输入状态快照，输出 { state, sub }
function evalStartRow(key, s) {
  const coreUp = Number(s.running) === 1 && !!s.pid;
  const v6On = s.system_ipv6 === 'true';
  const tpSettingOn = s.tproxy === 'true';
  const tpActive = /^(on:|holding:)/.test(String(s.tproxy_state || ''));
  switch (key) {
    case 'core':
      return coreUp ? { state: 'done', sub: s.pid ? `PID ${s.pid}` : '' } : { state: 'waiting', sub: '等待内核进程…' };
    case 'listen':
      return s.mixed_port
        ? { state: 'done', sub: `混合端口 ${s.mixed_port} · 控制器 ${reportLabelsOf(s).ctl}` }
        : { state: 'waiting', sub: '等待本地监听…' };
    case 'mode': {
      const { modeLabel, pmLabel } = reportLabelsOf(s);
      return s.mode ? { state: 'done', sub: `${modeLabel} · ${pmLabel}` } : { state: 'waiting', sub: '等待模式加载…' };
    }
    case 'tproxy':
      if (!tpSettingOn) return { state: 'skip', sub: '未开启 Tproxy，仅本地混合端口' };
      if (tpActive) return { state: 'done', sub: '已接管系统流量，入站 TPROXY 端口 7893' };
      return { state: 'waiting', sub: '规则安装中，待接管' };
    case 'ipv6':
      return coreUp ? { state: 'done', sub: v6On ? '保持开启' : '已禁用 IPv6，防止 v6 绕过代理直连' } : { state: 'waiting', sub: '等待 IPv6 策略…' };
    case 'dns':
      return coreUp ? { state: 'done', sub: '53 端口请求已接入内核，fake-ip 分流解析' } : { state: 'waiting', sub: '等待 DNS 接入…' };
    case 'rules':
      return coreUp ? { state: 'done', sub: '海外域名→国外节点；大陆域名/大陆地址→整机出口；UDP 命中大陆域名/地址→国内节点，其余 UDP→国外节点；本机地址→直连出口；未匹配→整机出口' } : { state: 'waiting', sub: '等待分流规则…' };
    case 'block':
      return coreUp ? { state: 'done', sub: 'UDP 443(QUIC)、STUN 3478/5349、19302 及本机地址网段的 UDP 直接拦截；广告域名→广告出口（该组切到 REJECT 才真正拦），其余 UDP 不拦' } : { state: 'waiting', sub: '等待拦截规则…' };
  }
  return { state: 'waiting', sub: '' };
}

const START_ROW_DEFS = [
  { key: 'core', title: '内核进程已启动' },
  { key: 'listen', title: '本地监听' },
  { key: 'mode', title: '运行与接管方式' },
  { key: 'tproxy', title: 'Tproxy 接管' },
  { key: 'ipv6', title: '系统 IPv6' },
  { key: 'dns', title: 'DNS 接入' },
  { key: 'rules', title: '分流规则' },
  { key: 'block', title: '已拦截' },
];

// 面板内轻量取数：面板前台会挡住 refreshStatus，这里直接走 status-fast 快照，不整页重绘。
async function pollReportStatus() {
  if (DEMO) return null;
  try {
    const r = await cmdline('status-fast');
    return parseJsonLoose(r && r.stdout);
  } catch (e) { return null; }
}

const START_REPORT_TIMEOUT_MS = 8000;

function openStartReport() {
  const rows = START_ROW_DEFS.map(def => {
    const ic = h('span', { class: 'report-ic' });
    const t = h('div', { class: 'report-t', text: def.title });
    const s = h('div', { class: 'report-s' });
    return { def, ic, s, rowEl: h('div', { class: 'report-row' }, ic, h('div', { class: 'report-body' }, t, s)) };
  });
  const msgEl = h('div', { class: 'note danger', hidden: true });
  // 不再挂「知道了」按钮：右上角 × 就够了（过程禁用的按钮对这份只读报告没有意义）
  const close = openSheet('正在启动中',
    h('div', { class: 'report-list' }, ...rows.map(r => r.rowEl)),
    msgEl);
  markReportSheet();

  let failed = false;
  const startedAt = Date.now();
  paint(state.status || {}, {});   // 首帧先按当前快照画一轮，不等第一拍轮询

  function paint(st, opts) {
    const tpTimeout = !!(opts && opts.tpTimeout);
    let settled = true;
    rows.forEach(r => {
      const ev = evalStartRow(r.def.key, st);
      let state = ev.state;
      if (r.def.key === 'tproxy' && state === 'waiting' && tpTimeout) state = 'fail';
      r.ic.textContent = REPORT_ICON[state];
      r.ic.className = `report-ic ${REPORT_CLS[state]}`;
      r.s.textContent = ev.sub || '';
      if (state === 'waiting') settled = false;
    });
    const titleEl = document.querySelector('#sheetContent h3');
    if (failed) {
      paintReportTitle(titleEl, '启动失败');
    } else if (settled) {
      paintReportTitle(titleEl, '模块启动成功');
    } else {
      paintReportTitle(titleEl, '正在启动中');
    }
    return settled;
  }

  const timer = setInterval(async () => {
    const sheetEl = document.getElementById('sheet');
    if (!sheetEl || sheetEl.hidden) { clearInterval(timer); return; }  // 面板已被手动关闭：自清轮询
    const j = await pollReportStatus();
    if (j) paint(j, { tpTimeout: Date.now() - startedAt > START_REPORT_TIMEOUT_MS });
  }, 800);

  return {
    update(st, opts) { paint(st || state.status || {}, opts || {}); },
    fail(msg) {
      failed = true;
      clearInterval(timer);
      if (msg) { msgEl.hidden = false; msgEl.textContent = msg; }
      const titleEl = document.querySelector('#sheetContent h3');
      paintReportTitle(titleEl, '启动失败');
    },
    close() { clearInterval(timer); close(); },
  };
}

// 关闭动态面板：按下总开关即弹出，还原项随内核退出逐项点亮，
// 全部完成后标题翻「模块关闭成功」（与启动报告同一套观感）。
const STOP_ROW_DEFS = [
  { key: 'core', title: '内核进程停止' },
  { key: 'listen', title: '本地监听释放' },
  { key: 'tproxy', title: 'Tproxy 接管规则拆除' },
  { key: 'ipv6', title: '系统 IPv6 还原' },
  { key: 'dns', title: 'DNS 接入还原' },
  { key: 'rules', title: '分流规则与集合清理' },
  { key: 'block', title: '拦截规则释放' },
  { key: 'net', title: '网络环境还原' },
];

function evalStopRow(key, s) {
  const coreUp = Number(s.running) === 1 && !!s.pid;
  const tpActive = /^(on:|holding:)/.test(String(s.tproxy_state || ''));
  switch (key) {
    case 'core':
      return coreUp ? { state: 'waiting', sub: '等待内核退出…' } : { state: 'done', sub: 'PID 已释放' };
    case 'tproxy':
      if (coreUp || tpActive) return { state: 'waiting', sub: '拆除 mangle 链与策略路由…' };
      return { state: 'done', sub: '规则已清理，系统流量恢复直连' };
    case 'listen':
      return coreUp
        ? { state: 'waiting', sub: '等待端口释放…' }
        : { state: 'done', sub: s.mixed_port ? `混合端口 ${s.mixed_port} 与控制器已解除` : '混合端口与控制器已解除' };
    case 'ipv6':
      return coreUp ? { state: 'waiting', sub: '恢复协议栈默认…' } : { state: 'done', sub: '协议栈恢复默认' };
    case 'dns':
      return coreUp ? { state: 'waiting', sub: '摘除 53 端口重定向…' } : { state: 'done', sub: '53 端口重定向已摘除，fake-ip 缓存清理' };
    case 'rules':
      return coreUp ? { state: 'waiting', sub: '删除规则集与集合…' } : { state: 'done', sub: 'ipset/nft 集合与规则集已删除，分流规则随内核退出失效' };
    case 'block':
      return coreUp ? { state: 'waiting', sub: '撤销 UDP 拦截…' } : { state: 'done', sub: 'QUIC/STUN 与本机地址网段的 UDP 拦截已撤销' };
    case 'net':
      return coreUp ? { state: 'waiting', sub: '还原 APN、清理出口 IP 缓存…' } : { state: 'done', sub: 'APN 协议已按记录还原，出口 IP 缓存已清理' };
  }
  return { state: 'waiting', sub: '' };
}

function openStopReport() {
  const rows = STOP_ROW_DEFS.map(def => {
    const ic = h('span', { class: 'report-ic', text: REPORT_ICON.waiting });
    ic.className = 'report-ic';
    const t = h('div', { class: 'report-t', text: def.title });
    const sub = h('div', { class: 'report-s' });
    return { def, ic, sub, rowEl: h('div', { class: 'report-row' }, ic, h('div', { class: 'report-body' }, t, sub)) };
  });
  const msgEl = h('div', { class: 'note danger', hidden: true });
  // 同启动报告：只留右上角 ×
  const close = openSheet('正在关闭中',
    h('div', { class: 'report-list' }, ...rows.map(r => r.rowEl)),
    msgEl);
  markReportSheet();

  let failed = false;
  let timer = null;        // 先声明：paint 可能在定时器创建前就判定 settled
  let reveal = 0;          // 逐项揭示游标：内核一退出就开始按节奏点亮，给出过程感
  const startedAt = Date.now();
  let lastSt = state.status || {};

  function paint(st) {
    if (st) lastSt = st;
    const s = lastSt || {};
    const coreUp = Number(s.running) === 1 && !!s.pid;
    // 内核还在跑：只点亮第一行（等待中）；退出后按 240ms 节奏逐行揭示
    if (!coreUp) reveal = Math.min(rows.length, reveal + 2);   // 8 条按一拍 1 条要 6.4s，放快到一拍 2 条
    let settled = true;
    rows.forEach((r, i) => {
      const shown = i < reveal;
      if (!shown) {
        r.ic.textContent = REPORT_ICON.waiting;
        r.ic.className = 'report-ic';
        r.sub.textContent = evalStopRow(r.def.key, { running: 1, pid: s.pid }).sub || '';
        settled = false;
        return;
      }
      const ev = evalStopRow(r.def.key, s);
      r.ic.textContent = REPORT_ICON[ev.state];
      r.ic.className = `report-ic ${REPORT_CLS[ev.state]}`;
      r.sub.textContent = ev.sub || '';
      if (ev.state === 'waiting') settled = false;
    });
    const titleEl = document.querySelector('#sheetContent h3');
    if (failed) {
      paintReportTitle(titleEl, '关闭失败');
    } else if (settled) {
      paintReportTitle(titleEl, '模块关闭成功');
      if (timer) clearInterval(timer);
    } else {
      paintReportTitle(titleEl, '正在关闭中');
    }
  }

  paint(state.status || {});

  timer = setInterval(async () => {
    const sheetEl = document.getElementById('sheet');
    if (!sheetEl || sheetEl.hidden) { clearInterval(timer); return; }
    const j = await pollReportStatus();
    paint(j || state.status || {});
    if (Date.now() - startedAt > START_REPORT_TIMEOUT_MS + 6000) clearInterval(timer);
  }, 800);

  return {
    update(st) { paint(st || state.status || {}); },
    fail(msg) {
      failed = true;
      clearInterval(timer);
      if (msg) { msgEl.hidden = false; msgEl.textContent = msg; }
      const titleEl = document.querySelector('#sheetContent h3');
      paintReportTitle(titleEl, '关闭失败');
    },
    close() { clearInterval(timer); close(); },
  };
}

// 停止静态结果面板：列出本次关闭还原项。
function showServiceReport(st, opts) {
  const s = st || {};
  const tpBefore = !!(opts && opts.tpBefore);
  const rows = [];
  rows.push(reportRow('●', '内核进程已停止', 'PID 已释放'));
  rows.push(reportRow('●', tpBefore ? 'Tproxy 规则已拆除' : 'Tproxy 未接管', tpBefore ? 'mangle 链与策略路由已清理，系统流量恢复直连' : '无需拆除接管规则'));
  rows.push(reportRow('●', '系统 IPv6 已还原', '协议栈恢复默认，APN 协议按记录还原'));
  rows.push(reportRow('●', '代理规则已失效', 'DNS 劫持与分流规则随内核退出不再作用'));
  rows.push(reportRow('●', '出口 IP 缓存已清理', ''));
  const close = openSheet('模块已停止',
    h('div', { class: 'report-list' }, ...rows));
  markReportSheet();
  return close;
}

// 新实例确认时的时长锚点统一处理（起表只发生在这里或 syncUpStart 的「锚空/换 pid」
// 分支，都锚定真实启动时刻，不在按下瞬间）：换 pid＝新核，必归零起表——连按多次
// 重启每次都必须重新计时（钉锚只让路「同实例」的权威漂移校正，绝不能挡住换核归零，
// 否则反复重启几次后时长会一直续着第一次的旧锚）；同 pid 绝不二次归零
// （否则用户看到「记一秒 → 重新开始计时」）。
function anchorFresh(pidStr, reanchor) {
  const anchoredSamePid = !!pidStr && upPid != null && String(upPid) === String(pidStr);
  const fresh = upStartMs === null || !!(pidStr && !anchoredSamePid);
  if (fresh) {
    upStartMs = Date.now();
    if (state.status) state.status.uptime_sec = 0;
  }
  upStartPinnedUntil = Date.now() + 15000;
  if (pidStr) upPid = String(pidStr);
  if (fresh) flushPendingUpToast();   // 起表那一帧弹提示（与 syncUpStart 二选一，谁先到）
}

// ---------------- 启停在途的「快照补位」（总开关按下即显示 pid/时长/资源） ----------------
// start-json 的返回要陪跑整条启动确认与 status 预算，慢设备上要 2~4 秒；但内核本体
// 一起来（pid 文件落盘、/proc 可读）就足以给出 pid / 运行时长 / 内存 / CPU 占位——
// 重进面板之所以「秒出」，就是轻量 status 早把这些读到了。这里并发一路 res 探测
// （只读 /proc，零 fork，一次往返十几毫秒），内核一活立即回填本地状态并整卡重绘，
// 与启停命令什么时候返回解耦。权威状态随后到手会整卡校正（失败翻回、toast 原因）。
async function quickResPaint(el, opts = {}) {
  const oldPid = String(opts.oldPid || '');                 // 内核重启场景：旧 pid，等它换成新 pid
  const stillActive = opts.stillActive || (() => svcBusy);  // 各自入口的在途判定
  const maxTries = opts.maxTries || 12;
  for (let i = 0; i < maxTries; i++) {
    await new Promise(res => setTimeout(res, 350));
    const st = state.status;
    if (!st) return;
    if (st.running && st.pid && String(st.pid) !== oldPid) {        // 新 pid 已在位：收工
      anchorFresh(String(st.pid), opts.reanchor);
      if (typeof opts.onReady === 'function') { try { opts.onReady(); } catch (e) { /* 提示失败不影响主流程 */ } }
      return;
    }
    if (!stillActive()) return;                        // 命令已返回：权威链路已校正，收工
    let j = null;
    try {
      const r = await cmdline('res');
      j = parseJsonLoose(r && r.stdout);
    } catch (e) { /* 桥异常：下一轮再试 */ }
    if (!j || !j.running || !j.pid) continue;          // 内核还没起来：继续探
    if (oldPid && String(j.pid) === oldPid) continue;  // 仍是旧实例：继续等新内核
    st.running = 1;
    st.pid = String(j.pid);
    if (typeof j.mem_kib === 'number') st.mem_kib = j.mem_kib;
    if (typeof j.cpu_pct === 'number') st.cpu_pct = j.cpu_pct;
    if (typeof j.cpu_dbg === 'string') st.cpu_dbg = j.cpu_dbg;
    if (typeof j.cpu_wait_ms === 'number') st.cpu_wait_ms = j.cpu_wait_ms;
    // 刚起来的内核：时长从此刻起表（anchorFresh 统一处理 cue 钉锚与防二次归零）
    anchorFresh(String(j.pid), opts.reanchor);
    renderDashboard(el);
    maybeScheduleCpuFill(st);   // CPU 占位 → 真值的补读排程（收敛逻辑同心跳入口）
    if (typeof opts.onReady === 'function') { try { opts.onReady(); } catch (e) { /* 提示失败不影响主流程 */ } }
    return;
  }
}

// 用户正在滑动/编辑源码时暂停 5 秒状态心跳：大文本编辑器的滚动重排对周期性
// 轮询很敏感，滑动中每隔几秒一次的 shell 心跳会造成规律性顿挫。
let lastScrollTs = 0;
let scrollSettleTimer = 0;
let lastNavTs = 0;   // 最近一次切页时刻：来回点导航栏时，0.5~1.5s 的间隙比 navPending 宽，轮询专挑缝里钻——
                     // 桥回调落地的那一帧就是「每隔几秒突然顿一下」。用突发冷却把缝也封上。
document.addEventListener('scroll', () => {
  lastScrollTs = Date.now();
  updateToTop();
  document.documentElement.classList.add('is-scrolling');
  clearTimeout(scrollSettleTimer);
  scrollSettleTimer = setTimeout(() => document.documentElement.classList.remove('is-scrolling'), 180);
}, { capture: true, passive: true });

// 回到顶部：滚过约 0.55 屏后右下角浮现；显隐复用上面既有滚动监听顺带刷新，
// 不新增逐事件处理器（resize 罕见、单独挂一个）。点击平滑回顶，程序滚动同样
// 走这条监听，状态自洽。
const toTopBtn = document.getElementById('toTopBtn');
function updateToTop() {
  if (!toTopBtn) return;
  const vh = window.innerHeight || 800;
  const on = (window.scrollY || window.pageYOffset || 0) > Math.max(240, vh * 0.55);
  if (toTopBtn._on !== on) { toTopBtn._on = on; toTopBtn.classList.toggle('on', on); }
}
if (toTopBtn) {
  toTopBtn.onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });
  window.addEventListener('resize', updateToTop, { passive: true });
}
function userScrollingOrEditing() {
  // 外部面板在前台：WebUI 全域静默（见 panelForeground 顶部注释）。
  // 这一条同时罩住日志环、状态心跳、落地补刷与工具页扫描——它们都走这个闸门。
  if (panelForeground) return true;
  if (isInteracting()) return true;   // 拖动排序/长按（core 统一标记）：滚动期间插队的轮询就是「规律性顿一下」
  if (navPending) return true;        // 切页在途（骨架→重渲染→入场动画）：所有周期轮询给过渡让路
  if (Date.now() - lastNavTs < 1600) return true;   // 切页突发冷却：连续点按期间桥完全静默，停手 1.6s 后才恢复
  if (Date.now() - lastScrollTs < 1200) return true;
  const ae = document.activeElement;
  return !!(ae && ae.classList && ae.classList.contains('code-area'));
}

let dotPulseTimer = null;
function pulseStatusDots() {
  if (document.hidden || panelForeground || current !== 'page-dashboard') return;
  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  document.querySelectorAll('#page-dashboard .dot.on').forEach(el => {
    el.classList.remove('pulse');
    void el.offsetWidth;
    el.classList.add('pulse');
  });
}
function startDotPulse() {
  if (dotPulseTimer) return;
  pulseStatusDots();
  dotPulseTimer = setInterval(pulseStatusDots, 2800);
}

function startStatusLoop() {
  clearInterval(statusTimer);
  startDotPulse();
  startConnectionModeLoop();
  // 5 秒心跳只对概览页有意义：以前它在每个页面都跑，一次 status 往返撞上进场动画/切页重渲染，
  // 就是「来回切页每隔几秒顿一下」的主节拍。非概览页改为落地后按需补一次（见 rerenderCurrent）。
  statusTimer = setInterval(() => {
    if (current !== 'page-dashboard') return;
    if (panelForeground) return;   // 面板在前台：状态心跳停摆，配合桥/日志一起让路
    if (document.visibilityState === 'visible' && !userScrollingOrEditing()) {
      refreshStatus(false, true);
      void connectionModeTracker.refresh();
    }
  }, 5000);
  // 运行时长逐秒刷新并对齐到整秒翻转点（不发任何请求）
  startUptimeTicker();
}
// 回到前台时刷新一次状态（无守护进程，不做自动拉起）
// 面板在前台时跳过：从后台切回来不该顺手在面板背后跑一次桥 + 整页重绘
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (!panelForeground) { refreshStatus(false, true); refreshDashboardConnectionMode(); }
});

// 状态页配置校验：先绘制反馈，再进入可能阻塞宿主绘制的原生执行桥。
let configTestBusy = false;
function syncConfigTestButtons() {
  document.querySelectorAll('[data-config-test]').forEach(button => {
    button.disabled = configTestBusy;
    button.textContent = configTestBusy ? '校验中…' : '校验配置';
    button.setAttribute('aria-busy', String(configTestBusy));
  });
}
function waitForConfigTestPaint() {
  return new Promise(resolve => {
    let done = false, frame = null, task = null;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(fallback);
      if (task !== null) clearTimeout(task);
      if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
      resolve();
    };
    // 后台/旧 WebView 可能暂停 rAF；兜底只保证不挂起，不宣称后台也能绘制。
    const fallback = setTimeout(finish, 250);
    if (typeof requestAnimationFrame === 'function') {
      frame = requestAnimationFrame(() => {
        if (done) return;
        frame = requestAnimationFrame(() => {
          if (!done) task = setTimeout(finish, 0);
        });
      });
    } else task = setTimeout(finish, 32);
  });
}
function clearConfigTestToast() {
  const toast = document.getElementById('toast');
  // 不清除用户在等待期间触发的其他通知。
  if (toast?.textContent === '校验中…') toast.hidden = true;
}
async function checkDashboardConfig() {
  if (configTestBusy) return;
  if (state.dirty) { uiToast('请先保存配置'); return; }
  configTestBusy = true;
  syncConfigTestButtons();
  uiToast('校验中…');
  try {
    await waitForConfigTestPaint();
    // 让出绘制期间可能切到配置页产生编辑，不能校验旧的磁盘内容。
    if (state.dirty) { uiToast('请先保存配置'); return; }
    const r = await cmdline('test');
    // stderr 也要收：内核 -t 的报错常走 stderr。
    const out = [(r.stdout || '').trim(), (r.stderr || '').trim()].filter(Boolean).join('\n');
    clearConfigTestToast();
    showTestResult(out);
  } catch (e) {
    clearConfigTestToast();
    uiToast('校验执行失败：' + (e?.message || String(e)), 3200);
  } finally {
    configTestBusy = false;
    syncConfigTestButtons();
    clearConfigTestToast();
  }
}

// 状态页重启完整模块服务：停止/启动及接管规则由模块脚本统一处理。
let serviceRestartBusy = false;    // 按钮态：从按下到「新内核确认活」——决定按钮文案/可点
let serviceRestartChain = false;   // 重入护栏：整条校验链（含状态回填）在飞，期间不再接新重启
let cueToken = 0;                  // cueServiceRestartUI 的世代号：只留最新一轮快照探测
let cueInFlight = false;           // 同一轮重启只 cue 一次（状态页按钮 + restartService 钩子会各调一次）
let lastLivePid = '';              // 最近一次非空 pid：二次 cue 时 status.pid 已被清空，仍能认出旧实例
function syncServiceRestartButtons() {
  document.querySelectorAll('[data-service-restart]').forEach(button => {
    button.disabled = serviceRestartBusy;
    button.textContent = serviceRestartBusy ? '重启中…' : '重启服务';
    button.setAttribute('aria-busy', String(serviceRestartBusy));
  });
}
// 「服务重启」的统一 UI 提示：所有重启入口（状态页按钮 / 保存配置后重启）
// 都经 restartService（mihomo-api.js）。按下瞬间只做「启动中」提示
// （pid/资源徽标由 quickResPaint 在新内核一活就补上），运行时长不在按下瞬间归零、
// 也不停表：锚不动＝旧值继续连续计时（含整个重启空窗）。核心重启要几秒，起表过早
// 会让状态页比真实核心时长多计整段启动时间；新核确认活/权威 status 到手时由
// anchorFresh / syncUpStart 按 pid 变化归零一次、从 00:00 起表（锚定真实启动时刻）。
// 资源快照只更新显示；轻量 lifecycle ACK 返回即释放按钮，不陪跑完整状态扫描。
function cueServiceRestartUI() {
  try {
    // 状态页「重启服务」先 cue 再调 restartService；restartService 入口还会 cue 一次。
    // 第二次会把 pid 已清空当成 oldPid=''，把还没杀掉的旧核当成「新实例」，
    // 立刻弹「服务已重启」，随后真重启又变成「启动中」+ 时长「—」。
    if (cueInFlight) return;
    cueInFlight = true;
    // 重启宽限：所有重启入口（状态页按钮 / 保存配置后重启）
    // 都经这里。从按下瞬间起，代理页把 /proxies 失败静默当「新核还没就绪」轮询等待，
    // 不再弹红字后停死——重启 ACK 时 invalidateProxyData 还会续一段宽限。
    markCoreStarting();
    statusEpoch++;
    restartQuietUntil = Date.now() + 4000;
    beginOpToast();
    const token = ++cueToken;   // 同一时刻只认最新一次提示：重复 cue（按钮入口 + restartService 钩子）只留一轮探测
    const dashEl = document.getElementById('page-dashboard');
    const prevPid = String((state.status && state.status.pid) || lastLivePid || '');
    if (prevPid) lastLivePid = prevPid;
    if (state.status) {
      state.status.running = 1;
      state.status.pid = '';
      state.status.cpu_dbg = 'starting';
      // 运行时长锚不动＝旧值继续连续计时（不归零、不停表，含整个重启空窗）；
      // 新核确认活时由 anchorFresh / syncUpStart 按 pid 变化归零一次、从 00:00 起表。
      // 不写 upStartPinnedUntil——钉锚会挡住 anchorFresh/syncUpStart 的起表校正。
      if (current === 'page-dashboard' && dashEl) renderDashboard(dashEl);
    }
    const finishCue = () => { if (cueToken === token) cueInFlight = false; };
    if (!DEMO && dashEl) {
      quickResPaint(dashEl, {
        oldPid: prevPid,
        reanchor: true,
        stillActive: () => cueToken === token && (serviceRestartBusy || serviceRestartChain || !!state.saveBusy),
        onReady: () => {
          const live = String(state.status?.pid || '');
          if (live) lastLivePid = live;
          // PID 出现只负责绘制；按钮与完成提示由真实 lifecycle ACK 统一释放。
        },
      }).catch(() => {}).finally(finishCue);
    } else {
      finishCue();
    }
  } catch (e) {
    cueInFlight = false;
    /* UI 提示绝不阻断重启主流程 */
  }
}
window.__restartUICue = cueServiceRestartUI;
window.__mbBeginOpToast = beginOpToast;
window.__mbToastUpDone = toastUpDone;
window.__mbToastDoneFallback = toastDoneFallback;
async function restartDashboardService() {
  // state.saveBusy 也要算进来：保存并重启在途时再点重启，
  // 两条链会抢同一把生命周期锁，且先跑完的那条会被后一条的启动空窗盖掉。
  if (serviceRestartBusy || serviceRestartChain || svcBusy || state.saveBusy) {
    uiToast(serviceRestartChain || serviceRestartBusy ? '服务正在重启，请稍候'
      : state.saveBusy ? '正在保存配置，完成后再重启服务' : '服务操作正在进行，请稍候', 2600);
    return;
  }
  if (!state.status?.running) { uiToast('服务未运行，请使用总开关启动'); return; }
  serviceRestartBusy = true;
  serviceRestartChain = true;
  let acknowledged = false;
  // 护栏置起后的一切都在 try 里（含首帧按钮态/提示）：任何一处抛异常都必须走到
  // finally 复位，不能让 serviceRestartChain 永久停在 true 把状态页所有点击挡住。
  try {
    syncServiceRestartButtons();
    uiToast('正在重启服务…');
    // 即时绘制新 PID；可再次操作的时点以已释放后端锁的轻量 ACK 为准。
    cueServiceRestartUI();
    await waitForConfigTestPaint();
    const restarted = await restartService();
    acknowledged = true;
    emitCoreConfigApplied();
    // ACK 已在后端释放生命周期锁；不再追加最多三轮完整 status + 1s 间隔。
    await refreshStatus(false, false, restarted);
    if (state.status?.running) {
      // 与总开关启动流程同款收尾：新核确认活后给代理页补一次软刷新。
      // ACK 时点的那次重拉若已在控制器空窗里重试到放弃，这里就地再拉一轮，
      // 节点立刻上屏，不用切页再切回来。
      refreshProxyDataSoft();
      toastDoneFallback('服务已重启', 3200);
    } else {
      uiToast('重启未确认运行，请查看运行日志', 3200);
    }
  } catch (e) {
    const restartRaw = e?.message || String(e);
    const restartFriendly = friendlyConfigMsg(restartRaw) || restartRaw;
    uiToast((acknowledged ? '重启脚本已执行，但状态刷新失败：' : '服务重启未确认：') + restartFriendly + '；请查看运行状态和日志，不会自动重发', 5000);
  } finally {
    serviceRestartBusy = false;
    serviceRestartChain = false;
    restartQuietUntil = Math.max(restartQuietUntil, Date.now() + 1600);
    syncServiceRestartButtons();
    // 重启失败（成功同理）都要当场把状态页从「重启中」面解放出来：busy 期间渲染的
    // 代理模式按钮是 disabled，只有整页重绘才会恢复可点。此前失败路径不重绘，
    // 只能等状态心跳的签名变化（慢设备上数秒起步），表现为「重启服务后点代理
    // 模式没反应，切一下页面再切回来才行」。
    if (current === 'page-dashboard') rerenderCurrent();
    // cue 打的「启动中」假面（pid 已清空）也要立即用真实状态校正，不等 5s 心跳
    void refreshStatus(false, false).catch(() => {});
    void connectionModeTracker.refresh();
  }
}

// ================= 状态页 =================
PAGE_RENDER['page-dashboard'] = renderDashboard;
let dashLogTimer = null;
let webAccessDispose = null;   // webAccessCard 上一实例的清理入口（全局监听 + 扫描定时器，dispose 里一起清）
let dashInteractCtl = null;   // 状态页全局监听注销句柄：重绘前先 abort 旧的，防逐次叠加
const dashLogCache = { text: '', at: 0 };   // 切页保留已读结果；2.5 秒仅用于控制后台更新频率
let dashboardLogsPending = null;
function readDashboardLogs() {
  if (dashboardLogsPending) return dashboardLogsPending;
  dashboardLogsPending = Promise.resolve().then(() => cmdline('logs 120'))
    .catch(e => ({ errno: -1, stdout: '', stderr: String(e?.message || e) }))
    .then(r => {
      // tail 之类命令的报错末尾常带换行；不裁掉，空行会被逐行卡片画成一张空白卡
      const errText = String(r?.stderr || '').trim();
      const error = !r || Number(r.errno) !== 0
        ? '日志读取失败：' + (errText || '执行桥未返回有效结果') : '';
      dashLogCache.text = error || String(r.stdout || '').trim();
      dashLogCache.at = Date.now();
      return r;
    }).finally(() => { dashboardLogsPending = null; });
  return dashboardLogsPending;
}

// 导出运行记录：仅问题日志（warning/error + 503/timeout/deadline/refused/REJECT）或全量，落盘到工作目录。
async function runLogExport(mode, outEl, btn) {
  btn.disabled = true; btn.textContent = '导出中…';
  try {
    const r = await cmdline(`logs-export ${mode}`, { timeout: 8000 });
    const out = String((r && r.stdout) || '').trim();
    const err = String((r && r.stderr) || '').trim();
    const okLine = out.split('\n').find(l => l.startsWith('OK: '));
    if (!okLine) {
      outEl.textContent = '导出失败：' + (err || out || '后端无响应');
      btn.disabled = false; btn.textContent = '重试';
      return;
    }
    const filePath = okLine.slice(4).trim();
    const linesLine = out.split('\n').find(l => l.startsWith('LINES: '));
    const n = linesLine ? linesLine.slice(6).trim() : '?';
    outEl.textContent = `已导出 ${n} 行\n${filePath}`;
    uiToast('运行记录已导出', 2200);
    btn.disabled = false; btn.textContent = '完成';
  } catch (e) {
    outEl.textContent = '导出失败：' + String(e?.message || e);
    btn.disabled = false; btn.textContent = '重试';
  }
}

function openLogExportSheet() {
  const body = h('div', {});
  const outEl = h('div', { class: 'note', style: 'margin-top:10px;white-space:pre-wrap;word-break:break-all' });
  const issuesBtn = h('button', { class: 'btn block', style: 'margin-top:12px', text: '导出：仅问题日志',
    onclick: () => runLogExport('issues', outEl, issuesBtn) });
  const fullBtn = h('button', { class: 'btn block', style: 'margin-top:10px', text: '导出：全量日志',
    onclick: () => runLogExport('full', outEl, fullBtn) });
  body.append(
    h('div', { class: 'note', style: 'margin-bottom:6px', text: '「仅问题日志」保留警告/报错与 503、超时、拒绝等关键行；「全量日志」原样导出。文件保存在模块工作目录。' }),
    issuesBtn, fullBtn, outEl,
  );
  openSheet('导出运行记录', body);
}
let dashLogsFn = null;        // renderDashboard 装载的取日志闭包（模块级环复用，重绘不重建定时器）
let dashLogBusy = false;
let dashLogSkipUntil = 0;     // 自适应退避：连续无新行时 2s/4s/8s 再问，新行出现立刻回到 1s 节奏
let dashLogStreak = 0;
let logsPaused = false;   // 手动暂停日志自动刷新（复制/阅读长日志时用）
// 暂停状态持久化到模块设置：刷新网页 / 重开面板后仍记住。后端 get 缺省 false。
const LOG_PAUSED_KEY = 'log_paused';
async function loadLogPaused() {
  try {
    const r = await cmdline(`get ${LOG_PAUSED_KEY} false`, { timeout: 4000 });
    logsPaused = String((r && r.stdout) || '').trim() === 'true';
  } catch (e) { /* 读不到按默认 false，不影响使用 */ }
}
async function saveLogPaused() {
  try { await cmdline(`set ${LOG_PAUSED_KEY} ${logsPaused ? 'true' : 'false'}`); } catch (e) { /* 落盘失败不阻断交互 */ }
}

// 选择卡：有效的未保存替换会显示目标模式，并明确
// 标记为草稿。草稿无改动时，后端已确认的模式仍然优先。
// 上方的概览统计只表示连接元数据。
function configuredProxyModeLabel(cfg) {
  // TProxy 是模块设置而非 YAML 监听器：普通草稿编辑不产生接管模式。
  return '无';
}
function proxyModeLabel(st) {
  // clearDirty 在写入后、重启确认前执行：旧状态不能撤销待生效的选择。
  if (proxyModeBusy && proxyModeTarget) return proxyModeTarget;
  const on = v => v === true || v === 'true' || v === 1 || v === '1';
  if (state.dirty && !state.cfgError) {
    const draft = configuredProxyModeLabel(state.cfg);
    // TProxy 是模块设置，不是 YAML 监听器。无关的草稿编辑
    // 不能清除该选择。
    return draft === '无' && (on(st?.tproxy) || st?.proxy_mode === 'tproxy') ? 'tproxy' : draft;
  }
  if (['tproxy', 'none'].includes(st?.proxy_mode)) return st.proxy_mode === 'none' ? '无' : st.proxy_mode;
  if (st && on(st.tproxy)) return 'tproxy';
  return configuredProxyModeLabel(state.cfg);
}
// 状态页「代理模式」卡的按钮态必须随时可从当前护栏重算：
// 卡片是在某一次渲染时按当时的 svcBusy / serviceRestartBusy / serviceRestartChain /
// state.saveBusy 算出 disabled 的，而这些标志位可能在「别处」（保存 →
// 重启）被置起，随后又在一次不触发状态签名变化的收尾里清除。此时页面里留着
// 一批 disabled 的按钮，点上去连 click 都不会派发 —— 用户看到的就是「点了没有任何反应」。
// 所以：① 只有本卡自己的切换在途（proxyModeBusy）才禁用，其它在途一律允许点击并给出
// 明确提示；② 任何护栏释放时（mihomo-service-idle、草稿变更、重启收尾）都重算一次。
function dashboardProxyModeBlocked() {
  return proxyModeBusy || svcBusy || serviceRestartBusy || serviceRestartChain || state.saveBusy;
}
// 具体到「卡在哪一步」的提示文案：分不清原因的「请稍候」等于没说。
function dashboardProxyModeGuardMessage() {
  if (proxyModeBusy) return '正在切换代理模式，请稍候';
  if (state.saveBusy) return '正在保存配置，完成后再切换代理模式';
  if (serviceRestartBusy || serviceRestartChain) return '服务正在重启，完成后再切换代理模式';
  if (svcBusy) return '服务启停进行中，完成后再切换代理模式';
  return '';
}
function syncDashboardProxyModeButtons() {
  document.querySelectorAll('#page-dashboard [data-proxy-mode]').forEach(button => {
    button.disabled = !!proxyModeBusy;
    button.setAttribute('aria-busy', String(!!proxyModeBusy));
    // 其它在途只做视觉弱化，不禁用：点了会走护栏 toast，不再出现「静默无反应」。
    button.classList.toggle('busy-blocked', !proxyModeBusy && !!dashboardProxyModeBlocked());
  });
}
function paintDashboardProxyModeSelection() {
  const switching = proxyModeBusy && !!proxyModeTarget;
  const selected = proxyModeLabel(state.status);
  syncDashboardProxyModeButtons();
  document.querySelectorAll('#page-dashboard [data-proxy-mode]').forEach(button => {
    const on = button.dataset.proxyMode === selected;
    button.classList.toggle('on', on); button.setAttribute('aria-pressed', String(on));
  });
  document.querySelectorAll('#page-dashboard [data-proxy-mode-draft]').forEach(label => {
    label.hidden = !state.dirty && !switching;
    label.textContent = switching ? '切换中…' : '草稿 · 未应用';
  });
}
onConfigDraftChange(paintDashboardProxyModeSelection);
window.addEventListener('mihomo-service-idle', () => {
  paintDashboardProxyModeSelection();
  void connectionModeTracker.refresh({ force: true });
});

async function switchDashboardProxyMode(mode) {
  if (mode !== 'tproxy') return;
  // 被护栏挡下时必须说清「为什么」，绝不静默 return：保存/重启链在途时
  // 回状态页点其它模式，以前只会得到一句笼统的「请稍候」，
  // 慢设备上看起来就跟没反应一样。
  const blocked = dashboardProxyModeGuardMessage();
  if (blocked) { uiToast(blocked, 2800); return; }
  let token;
  try {
    // 捕获快照会 flush 焦点里的输入框；任何一处抛异常都不能让点击静默失效。
    token = captureServiceConfigToken();
  } catch (e) {
    uiToast('代理模式切换失败：' + ((e && e.message) || e) + '；可先保存或放弃未保存的配置再试', 4600);
    return;
  }
  if (token.dirty || token.pending || state.cfgError) {
    uiToast('请先保存或放弃未保存的配置，再切换代理模式', 3800); return;
  }
  // TProxy 是否"真已接管"以后端状态为准：设置为 true 且规则终态 on/holding。
  // 仅靠 proxyModeLabel 可能被热缓存/草稿误导成 Tproxy，规则其实没装上——那种情况下
  // 按钮必须可点、真正去开启，而不是弹"已是 Tproxy 模式"把用户挡住。
  // tproxy 字段在不同接口路径里可能是 true / 'true' / 1 / '1'，判定必须和
  // proxyModeLabel 的宽松口径一致，否则会出现「卡片已显示 Tproxy、点一下却整条
  // 重启链路跑一遍」的怪现象。tproxy_state 为空（状态尚未回填）也算就绪；
  // 只有明确 pending / standby / off 才说明规则没装上，需要重新安装。
  const tpOn = v => v === true || v === 'true' || v === 1 || v === '1';
  const tpState = String((state.status && state.status.tproxy_state) || '');
  const tpReadyState = !tpState || /^on:/.test(tpState) || /^holding:/.test(tpState);
  const tpRunning = !/^(0|false)$/.test(String((state.status && state.status.running) ?? '1'));
  if (state.status && tpOn(state.status.tproxy) && tpReadyState && tpRunning) {
    uiToast('当前已是 Tproxy 模式', 1600); return;
  }
  if (DEMO) { uiToast('演示模式无法切换设备代理方式'); return; }
  proxyModeTarget = mode;
  proxyModeBusy = true;
  serviceRestartChain = true;
  // 护栏置起之后的每一步都放在 try 里：以前首帧重绘在 try 之外，一旦它抛异常，
  // proxyModeBusy / serviceRestartChain 就永远停在 true —— 状态页所有代理模式、
  // 运行模式、重启服务的点击从此全被挡住，只能重进面板，看起来就是「点了没反应」。
  try {
    setSaveBarSuppressed(true);
    syncServiceRestartButtons();
    rerenderCurrent();
    // 与「模块设置 → Tproxy 代理」开关并成同一条链路：后端探测端口/能力 → 写
    // tproxy=true → 重启内核 → 对账装规则。不再走保存草稿 + `restart tproxy`，
    // 两条链路行为一致，避免按钮看着选中、规则却没装上。
    beginOpToast();
    uiToast('正在切换为 Tproxy…', 2200);
    armUpToast('✅ 代理模式已切换为 Tproxy');
    const r = await cmdline('tproxy-set true', { timeout: 75000 });
    const out = ((r && r.stdout) || '').trim();
    const all = `${out}\n${(r && r.stderr) || ''}`;
    const tpOk = !!r && Number(r.errno) === 0 && !/(^|\n)ERR/.test(all);
    if (tpOk) {
      emitCoreConfigApplied();
      // 后端改过 config.yaml（关 TUN 入站）：重载草稿，避免下次保存把手术覆盖回去
      try { await loadConfig(); rerenderCurrent(); } catch (e) { /* 重载失败不阻塞 */ }
      try { await refreshStatus(); } catch (e) { /* 状态刷新失败不阻塞 */ }
    } else {
      dropPendingUpToast();
      uiToast('代理模式切换失败：' + (out || (r && r.stderr) || '未知错误'), 4600);
    }
  } catch (e) {
    dropPendingUpToast();
    uiToast('代理模式切换失败：' + (e?.message || String(e)), 5000);
  } finally {
    proxyModeBusy = false;
    proxyModeTarget = null;
    serviceRestartChain = false;
    setSaveBarSuppressed(false);
    syncServiceRestartButtons();
    rerenderCurrent();
  }
}

function dashboardProxyModeCard(st) {
  const switching = proxyModeBusy && !!proxyModeTarget;
  const box = card();
  box.append(h('div', { class: 'card-head' }, h('h3', { text: '代理模式' }),
    h('span', { class: 'badge b', text: switching ? '切换中…' : '草稿 · 未应用', hidden: !state.dirty && !switching, dataset: { proxyModeDraft: '1' } })));
  const selected = proxyModeLabel(st);
  const blockedNow = !proxyModeBusy && !!dashboardProxyModeBlocked();
  const buttons = [['tproxy', 'Tproxy']].map(([value, label]) => {
    const button = h('button', { type: 'button', text: label,
      class: (selected === value ? 'on' : '') + (blockedNow ? ' busy-blocked' : ''),
      style: 'flex:1',
      // 只有本卡的切换在途才禁用：其它在途（保存/重启）允许点击，由护栏给出具体提示，
      // 避免出现「按钮看着能点、点了什么都没有」的死区。
      disabled: !!proxyModeBusy, 'aria-pressed': String(selected === value),
      'aria-busy': String(proxyModeBusy), dataset: { proxyMode: value } });
    button.addEventListener('click', () => switchDashboardProxyMode(value));
    return button;
  });
  box.append(h('div', { class: 'seg', style: 'width:100%;display:flex' }, buttons));
  return box;
}

// 状态页只显示构建标识；完整诊断仍可点击查看。
function compactCoreVersion(raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim()
    .replace(/^(?:mihomo(?:\s+meta)?|clash(?:[ .-]meta)?)\s*/i, '')
    .replace(/^version[:=\s]+/i, '');
  const version = text.split(' ')[0] || '';
  if (/^(?:android|linux|darwin|windows|freebsd|with)$/i.test(version)) return '';
  return version.length > 48 ? version.slice(0, 45) + '…' : version;
}

function showFullCoreVersion(source, version) {
  const close = openSheet('内核版本', h('pre', {
    class: 'logbox', style: 'max-height:45vh;margin:0;white-space:pre-wrap',
    text: source + '\n' + version,
  }));
  setSheetFooter(h('button', { class: 'btn block', text: '关闭', onclick: close }));
}

function renderDashboard(el) {
  el.innerHTML = '';
  const st = state.status;

  if (!st && !state.statusErr) { el.innerHTML = initialDashboardMarkup; return; }
  if (!st) {
    // 多半不是「模块没装」，而是没连上设备上的面板服务（服务未起 / 令牌被拒），
    // 重刷模块之前先试试重载页面，服务看门狗通常已经把它拉起来了。
    el.append(note('无法与设备上的面板服务通信。请先点「重试」重载页面；若反复不行，在「工具 → 面板服务」里重启服务，或重刷一次模块。', 'danger'));
    // 诊断永远可取回：即使写不进 run/webui.log，这段文字也在界面上，可一键复制
    const diag = state.statusErr || '（本次没有捕获到命令输出，可能是执行桥完全不可用）';
    const diagBox = h('pre', { class: 'logbox', style: 'max-height:180px;margin-top:12px;white-space:pre-wrap;word-break:break-all',
      text: `环境: 面板 HTTP\n${diag}` });
    el.append(diagBox);
    el.append(h('div', { style: 'display:flex;gap:10px;margin-top:10px;flex-wrap:wrap' },
      h('button', { class: 'btn pri', style: 'flex:1 1 120px', text: '重试', onclick: async () => {
        window.location.reload();
      } }),
      h('button', { class: 'btn', style: 'flex:1 1 120px', text: '复制诊断', onclick: async () => {
        await flushUiLogNow();
        const buf = uiLogBuffer();
        await copyText(`【Mihomo 诊断】\n环境: 面板 HTTP\n模块: ${state.moduleVersion || '未知'}\nUA: ${navigator.userAgent}\n${diag}\n\n----- 界面日志 -----\n${buf || '(空)'}`);
        uiToast('诊断信息已复制，可直接粘贴反馈');
      } }),
      h('button', { class: 'btn', style: 'flex:1 1 120px', text: '查看界面日志', onclick: () => { navTo('page-tools'); } }),
    ));
    return;
  }

  const live = !!st.running && !!st.pid && st.cpu_dbg !== 'starting';
  // 「启动中」＝已声明在跑、还没拿到存活证据（pid/资源）。不能把 restartUiInFlight()
  // 算进来：启停命令的静默尾窗会被误判成「启动中」——关闭总开关后卡片/开关会卡在
  // 启动态（静默窗内无人重绘就一直挂着）。停止/空闲一律「已停止」。
  const starting = !live && !!st.running;
  const running = live || starting;
  const coreInstalled = st.official_exists;

  // 代理模式统计值：按 Zashboard 连接页 metadata.type 汇总当前活跃入站类型。
  // 不读取模式开关、待应用配置或运行快照；tcp/udp 是 network，不是模式。
  const modeStatVal = h('div', { class: 'v', text: connectionModeTracker.getLabel(), dataset: { connectionProxyMode: '1' } });

  // ------- 状态卡 -------
  const hero = h('div', { class: 'card hero' });
  hero.append(
    h('div', { class: 'hero-heading' },
      h('div', { class: 'hero-status-line' },
        h('span', { class: 'hero-status-label', text: starting ? '启动中' : (running ? '运行中' : '已停止') }),
        h('span', { class: `dot ${running ? 'on' : 'off'}`, 'aria-hidden': 'true' }),
        running && st.pid ? badge('PID ' + st.pid, 'g') : null,
        running && st.pid ? resBadge('cpu', st) : null,
        running && st.pid ? resBadge('mem', st) : null),
    ),

    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('div', { class: 'k', text: '代理模式' }), modeStatVal),
      h('div', { class: 'stat stat-uptime' }, h('div', { class: 'k', text: '运行时长' }), h('div', { class: 'v', text: currentUptimeText(), dataset: { uptime: '1' } })),
      h('div', { class: 'stat' }, h('div', { class: 'k', text: '混合端口' }), h('div', { class: 'v', text: String(st.mixed_port || state.cfg['mixed-port'] || '—') }))),

    // 主开关：直接启停 mihomo 内核（无守护进程，不会自动拉起或停止）
    h('div', { class: 'big-toggle' },
      h('div', { class: 'lbl' }, '总开关', h('div', { style: 'font-size:12px;color:var(--text-3);font-weight:400', text: running ? '关闭停止代理与接管' : '开启启动 mihomo 内核' })),
      (() => {
        let sw;
        sw = switchCtl(running, async (v) => {
          if (svcBusy || serviceRestartBusy || serviceRestartChain || state.saveBusy) { sw.querySelector('input').checked = !v; return; }   // 在途再点：弹回，不排队
          if (v && !coreInstalled) { uiToast('请先到「内核」页下载内核', 3000); renderDashboard(el); return; }
          // 先给出反馈；启停命令一次往返把状态 JSON 一并带回（start-json / stop-json），
          // 不再串行补发 status —— 总开关从按下到界面翻转只剩内核真正启停的时间。
          uiToast(v ? '正在启动内核…' : '正在停止内核…', 1800);
          beginOpToast();
          svcBusy = true;
          // 启动即开动态报告面板（停止走静态结果面板）；面板自己轮询逐项点亮。
          const rep = (!DEMO) ? (v ? openStartReport() : openStopReport()) : null;
          // ★启停在途保护（与重启 cue 同一套）：作废在途旧回包 + 开静默窗 + 记乐观
          //   目标态。空窗里旧状态/未起核回包与目标矛盾一律不收（gapReject），状态
          //   卡片稳定停在目标面不再横跳；只有 start-json/stop-json 带回的权威结果
          //   （action_rc）才翻面校正。
          statusEpoch++;
          opTargetRunning = v ? 1 : 0;
          const tpBefore = !!(state.status && state.status.tproxy === 'true');
          restartQuietUntil = Date.now() + 20000;
          try {
            // ★即时渲染：按下的瞬间就把服务状态翻到目标值并整卡重绘——运行状态、
            //   说明文案、徽章同步响应，不再干等启停命令返回（实机启停 1~2 秒里界面
            //   一直挂着旧状态，看起来像「面板慢」，其实动作早就完成了）。命令返回后
            //   再用带回的权威状态校正；失败会自动翻回并 toast 原因（refreshStatus 内）。
            if (state.status) {
              state.status.running = v ? 1 : 0;
              if (!v) {
                state.status.pid = '';   // 停止：pid/时长立即回空态
                state.status.uptime = '';
                state.status.uptime_sec = 0;
                upStartMs = null; upPid = null;   // 停止＝本次计时结束，显示「—」
              }
              renderDashboard(el);
            }
            // 启停即时联动代理页：旧运行缓存整体作废。停止后代理组立即消失
            // （不再拿停核后的 /proxies 失败去保旧列表）；启动成功后再补一次
            // 失效，把新内核的代理组立即拉上屏。
            if (v) markCoreStarting();   // 启动宽限：代理页在控制器就绪前静默等待，不弹红字
            invalidateProxyData();
            // ★快照补位（仅启动）：并发一路轻量 res 探测，内核一活就把 pid/运行时长/
            //  资源徽标立即上屏（详见 quickResPaint），不干等 start-json 整条返回。
            const quick = v ? quickResPaint(el) : Promise.resolve();
            const configToken = v ? captureServiceConfigToken() : null;
            const actionStarted = performance.now();
            const r = await cmdline(v ? 'start-json' : 'stop-json', { timeout: 75000 });
            const ack = parseJsonLoose(r && r.stdout);
            if (v) applyServiceConfigSnapshot(ack, configToken);
            uiLog('debug', '服务操作耗时', { action: v ? 'start' : 'stop', roundtrip_ms: Math.round(performance.now() - actionStarted), backend_ms: ack?.action_elapsed_ms });
            await refreshStatus(false, false, r);
            quick.catch(() => {});   // 补位循环自行退出；异常不外抛
            // 结果通知：成功明确告知（失败时 refreshStatus 已按 action_msg toast 原因，不重复）
            const failed = !!(r && r.stdout && /"action_rc"\s*:\s*[1-9]/.test(r.stdout));
            if (!failed && !!state.status?.running === !!v) {
              if (DEMO) {
                toastDoneFallback(v ? '已开启，内核运行中' : '已关闭，内核已停止', 2200);
              } else {
                rep && rep.update(state.status);
              }
            } else if (rep) {
              rep.fail((ack && (friendlyConfigMsg(ack.action_msg) || ack.action_msg)) || '启动失败，请查看日志');
            }
            // 启动成功：内核刚就绪，补拉一次最新数据（延迟历史/选中项/可用性）。
            // 用软刷新原地换内容——不清缓存、不重挂骨架，代理页不再「过一会整页刷新一次」。
            // 若此刻还没有任何数据（首次拉取失败挂着错误态），loadProxyData 成功后同样原地替换。
            if (!failed && v) refreshProxyDataSoft();
          } catch (e) {
            // 命令桥/网络层异常（此前静默冒泡，用户看不到任何结果）。
            // 命令没发出去就没人带回权威结果：立刻放行心跳把真状态拉回来，别让
            // 乐观面多挂 2.5 秒静默窗。
            opTargetRunning = null;
            restartQuietUntil = 0;
            const svcRaw = e?.message || String(e);
            const svcFriendly = friendlyConfigMsg(svcRaw) || svcRaw;
            const errMsg = (v ? '启动失败：' : '停止失败：') + svcFriendly;
            uiToast(errMsg, 5000);
            if (rep) rep.fail(errMsg);
            refreshStatus(false, false).catch(() => {});
          } finally {
            svcBusy = false;
            // 权威结果已经 refreshStatus 落面：清目标、静默窗收短到 2.5s，让心跳把
            // 延迟/资源照常对齐；失败翻回也走同一条收尾。
            opTargetRunning = null;
            restartQuietUntil = Math.min(restartQuietUntil, Date.now() + 2500);
            renderDashboard(el);
          }
        });
        return sw;
      })()),
  );
  // 统计卡渲染完立即填一次运行时长与 CPU/内存（后续由 1 秒心跳 + 5 秒状态心跳接管）
  requestAnimationFrame(() => { paintUptime(); paintResources(); });

  // ------- 模式切换（仅走控制器 API，不写配置、不重载内核）-------
  const modeCard = card();
  modeCard.append(h('div', { class: 'card-head' }, h('h3', { text: '运行模式' })));
  const modes = [['rule', '规则'], ['global', '全局'], ['direct', '直连']];
  // 内核运行时 st.mode 是 status 从 API 回读的实时值；回读不可用时用本会话的切换记忆兜底
  let curMode = normalizeClashMode(st.mode || state.cfg.mode || 'rule');
  if (running && modeOverride && String(modeOverride.pid) === String(st.pid)) curMode = normalizeClashMode(modeOverride.mode);
  const doSwitchMode = async (v, b) => {
    // v === curMode 是「点当前模式」：无动作也不提示。其余在途状态必须给一句原因，
    // 否则用户只感到「点不动」——与代理模式卡同一个坑。
    if (v === curMode) return;
    if (modeBusy || state.saveBusy || serviceRestartBusy || serviceRestartChain || svcBusy || proxyModeBusy) {
      uiToast(dashboardProxyModeGuardMessage() || '模式切换正在进行，请稍候', 2800); return;
    }
    modeBusy = true;
    let id = ++modeRequestId;
    b.setAttribute('aria-busy', 'true');
    // ★即时反馈：按下就翻按钮与本地模式记忆（不等 PATCH 往返——往返要过控制器 API，
    //  慢设备上秒级），失败整组翻回并提示；成功后的回读（getConfigs）照常校正。
    const prevMode = curMode;
    curMode = v;
    modeBtns.forEach((button, i) => button.classList.toggle('on', modes[i][0] === v));
    modeOverride = { pid: String(st.pid || ''), mode: v };
    if (state.status) state.status.mode = v;
    if (typeof window !== 'undefined') window.dispatchEvent(new window.Event('mihomo-mode-changed'));
    lastStatusSig = statusSig(state.status);
    try {
      // 参考 zashboard：先确认 PATCH /configs 成功，再刷新运行配置。
      await patchMode(v);
      const MODE_TO_LABEL = { rule: '规则模式', global: '全局模式', direct: '直连模式' };
      uiToast(`已切换为${MODE_TO_LABEL[v] || v}`, 1400);
      // 全量断一次存量连接，逼旧会话按新模式重建；后端子壳还会补第二轮并清假 IP。
      closeAllConnections().catch(() => {});
      id = ++modeRequestId;
      // 首屏快照（run/boot_data.json，内嵌整份 status）里还是旧 mode：作废即可。
      // 这里特别不能用 live-refresh —— 它会整份重算 status（API 回读 + iptables
      // 状态检查），慢设备上一次就要 1 秒多；切模式这么高频的操作每次白付一个
      // 重进程，还会和状态轮询抢 CPU，状态页反而更卡。一条 fire-and-forget 的 rm
      // 就够，而且不等它返回。
      // 走执行桥时脚本已经在同一次调用里顺手作废了（见 mihomo-api.js 的 MH_API_MODE）。
      const viaBridge = controller.transport === 'bridge';
      if (!viaBridge) shell(`rm -f "${RUNDIR}/boot_data.json"`).catch(() => {});
      // 回读校正：直连 HTTP 时很便宜（本机一次往返），照旧做；走执行桥时再回读
      // 就是又一整个 shell 进程，而状态轮询本来就会带回权威 mode，跳过即可。
      if (viaBridge) return;
      getConfigs().then(config => {
        if (id !== modeRequestId || !config?.mode || String(state.status?.pid || '') !== String(st.pid || '')) return;
        const cfgMode = normalizeClashMode(config.mode);
        curMode = cfgMode;
        modeOverride = { pid: String(st.pid || ''), mode: cfgMode };
        const changedMode = state.status?.mode !== cfgMode;
        if (state.status) state.status.mode = cfgMode;
        if (changedMode && typeof window !== 'undefined') window.dispatchEvent(new window.Event('mihomo-mode-changed'));
        modeBtns.forEach((button, i) => button.classList.toggle('on', modes[i][0] === cfgMode));
        lastStatusSig = statusSig(state.status);
      }).catch(e => { if (id === modeRequestId) uiToast('模式已提交，回读失败：' + e.message, 3000); });
    } catch (e) {
      // 失败：整组翻回上一个模式，本地记忆一并回滚
      curMode = prevMode;
      modeBtns.forEach((button, i) => button.classList.toggle('on', modes[i][0] === prevMode));
      modeOverride = null;
      if (state.status) state.status.mode = prevMode;
      lastStatusSig = statusSig(state.status);
      uiToast('模式切换失败：' + e.message, 3000);
    } finally {
      b.removeAttribute('aria-busy');
      modeBusy = false;
    }
  };
  const modeBtns = modes.map(([v, l]) => {
    const b = h('button', { text: l, class: v === curMode ? 'on' : '', style: 'flex:1' });
    if (!running) { b.disabled = true; b.style.opacity = '.45'; return b; }
    // 正常点击切换：只挂 click，不再用 pointerdown 抢发——横向滑动扫过分段按钮时
    // pointerdown 会在手指落下的那一刻就触发切换，扫一眼就误改运行模式。
    b.addEventListener('click', () => doSwitchMode(v, b));
    return b;
  });
  modeCard.append(h('div', { class: 'seg', style: 'width:100%;display:flex' }, modeBtns));
  // 运行模式卡置顶：这是状态页上最常按的控件（改模式），放在最上面不用滚；
  // 状态卡（运行态/版本/端口/总开关）退到第二张。两者都建好后一起挂载，
  // paintUptime 的 requestAnimationFrame 在挂载之后才跑，取不到元素的问题不存在。
  // 顺序：运行模式 → 系统状态 → 运行中 → 网络状态。
  // 系统状态是"设备底子"（CPU/内存/存储/电池），放在模式选择后面，一屏内先看到资源情况。
  el.append(modeCard);
  renderSysCard(el, st);
  el.append(hero);
  renderNetCard(el, st);
  void connectionModeTracker.refresh();

  // ------- 流量监控卡片 -------
  renderFlowCard(el);

  // ------- 快捷操作 -------
  el.append(groupTitle('快捷操作'));
  const act = card();
  const btn = (text, cls, fn) => h('button', { class: `btn ${cls || ''}`, text, onclick: fn });
  // keep2：窄屏下也保持两列（普通 btn-grid 在 <520px 会被降级为单列）。
  // 排列顺序即 DOM 顺序：重启+校验 一行，更新配置+修改 YAML 配置 一行。
  act.append(h('div', { class: 'btn-grid keep2' },
    h('button', {
      class: 'btn', 'data-service-restart': '1',
      text: serviceRestartBusy ? '重启中…' : '重启服务',
      disabled: serviceRestartBusy, 'aria-busy': String(serviceRestartBusy),
      onclick: restartDashboardService,
    }),
    h('button', {
      class: 'btn', 'data-config-test': '1',
      text: configTestBusy ? '校验中…' : '校验配置',
      disabled: configTestBusy, 'aria-busy': String(configTestBusy),
      onclick: checkDashboardConfig,
    }),
    btn('更新配置', '', async () => {
      if (!running) { uiToast('内核未运行'); return; }
      showUpdateAllProviders();
    }),
    btn('修改 YAML 配置', '', () => openSourceSheet()),
  ));
  el.append(act);

  // ------- 日志 -------
  el.append(groupTitle('运行日志'));
  const logCard = card();
  const logBox = h('pre', { class: 'logbox dashboard-logbox', text: '日志加载中…' });
  let lastLogText = '';       // 上次渲染的文本，用于跳过无变化的重绘
  let logInteracting = false; // 用户是否正在框选/长按（此时暂停刷新，避免选区被销毁）

  const markInteract = () => { logInteracting = true; };
  const endInteract = () => { setTimeout(() => { logInteracting = false; }, 1500); };
  logBox.addEventListener('pointerdown', markInteract);
  logBox.addEventListener('touchstart', markInteract, { passive: true });
  // 这三条挂在 document 上：不加清理，状态页每重绘一次就多一套闭包（只增不减）
  if (dashInteractCtl) dashInteractCtl.abort();
  dashInteractCtl = new AbortController();
  document.addEventListener('pointerup', endInteract, { signal: dashInteractCtl.signal });
  document.addEventListener('touchend', endInteract, { passive: true, signal: dashInteractCtl.signal });
  document.addEventListener('touchcancel', endInteract, { passive: true, signal: dashInteractCtl.signal });

  const copyBtn = h('button', { class: 'btn sm', style: 'padding:6px 10px', text: '复制', onclick: async () => {
    const txt = lastLogText || logBox.textContent || '';
    if (!txt) { uiToast('日志为空'); return; }
    const ok = await copyText(txt);
    uiToast(ok ? `已复制 ${txt.split('\n').length} 行日志` : '复制失败，请长按手动选择', 2200);
  } });
  const pauseBtn = h('button', { class: 'btn sm', style: 'padding:6px 10px', onclick: () => {
    logsPaused = !logsPaused;
    syncPauseBtn();
    saveLogPaused();
    uiToast(logsPaused ? '已暂停自动刷新' : '已恢复自动刷新', 1500);
    if (!logsPaused) { dashLogStreak = 0; dashLogSkipUntil = 0; loadLogs(true); }      // 恢复时立刻补一次，省去等待轮询
  } });
  function syncPauseBtn() {
    pauseBtn.textContent = logsPaused ? '继续' : '暂停';
    pauseBtn.className = `btn sm ${logsPaused ? 'pri' : ''}`;
  }
  syncPauseBtn();                          // 暂停状态跨页面保留，重绘时按钮文案要跟着同步
  const exportBtn = h('button', { class: 'btn sm', style: 'padding:6px 10px', text: '导出', onclick: () => openLogExportSheet() });
  const segWrap = h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;flex-wrap:wrap' },
    h('span', { style: 'font-size:13px;color:var(--text-3);flex:1;white-space:nowrap', text: '运行日志' }),
    copyBtn, pauseBtn, exportBtn,
    h('button', { class: 'btn sm', style: 'padding:6px 10px', text: '清空', onclick: async () => {
      await cmdline('logs-clear');
      lastLogText = '';
      dashLogCache.text = ''; dashLogCache.at = 0;   // 缓存作废：否则切出去再进来会画回旧日志
      logBox.innerHTML = '';
      logBox.scrollTop = 0;
      uiToast('已清空运行日志');
      loadLogs(true);   // 立刻重拉，显示清空后状态（之后新日志照常流入）
    } }));
  logCard.append(segWrap, logBox);
  // 日志环常驻（模块级，幂等启动）；重绘只需换上新闭包并复位退避
  dashLogStreak = 0; dashLogSkipUntil = 0;
  // 日志框是每次重绘都新建的节点，lastLogText/logInteracting 要跟着重置；
  // 重进节流：缓存还新鲜就直接同步画出来（不空窗、不往返）；否则首帧强制拉一次
  const seedable = dashLogCache.at > 0;
  const logsFresh = seedable && Date.now() - dashLogCache.at < 2500;
  const cachedLogText = dashLogCache.text || (running ? '(暂无日志输出)' : '内核未运行');
  lastLogText = seedable ? cachedLogText : '';
  logInteracting = false;
  const logCls = (line) => {
    if (/\bwarning|WARN/i.test(line)) return 'lv-warn';
    if (/\berror|fatal|panic|ERR/i.test(line)) return 'lv-err';
    if (/\bdebug/i.test(line)) return 'lv-debug';
    return 'lv-info';
  };
  async function loadLogs(force = false) {
    if (panelForeground) return false;
    // 用户正在框选 / 长按复制 / 滚动或拖动本页，或手动暂停时，不碰 DOM ——
    // 否则选区被销毁、滚动帧被 120 行的样式重算抢走（日志流入时的「顿一下」）
    if (!force && (logsPaused || logInteracting || hasSelectionIn(logBox) || userScrollingOrEditing())) return false;
    const r = await readDashboardLogs();
    const errText = String(r?.stderr || '').trim();
    const text = !r || Number(r.errno) !== 0
      ? '日志读取失败：' + (errText || '执行桥未返回有效结果')
      : ((r.stdout || '').trim() || (running ? '(暂无日志输出)' : '内核未运行'));
    // readDashboardLogs 已保存结果，切页只影响 DOM 更新。
    if (panelForeground || !logBox.isConnected || (!force && (logsPaused || logInteracting || hasSelectionIn(logBox) || userScrollingOrEditing()))) return false;
    // 内容无变化则完全不动 DOM（连滚动位置都不用碰）
    if (!force && text === lastLogText) return false;
    lastLogText = text;
    paintLogs(text, force);
    return true;
  }
  const paintLogs = (text, follow) => {
    const lines = text.split('\n');
    // 末尾空行（报错文本带的换行）会裂出一张空白日志卡：丢弃
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    // 增量刷新：按行号复用节点，只改写真正变化的行。旧实现每次整盒重建，
    // 而日志几乎每秒都有新行 → 等于每秒一次全量重排，必吃滚动帧
    // 「日志加载中…」占位是纯文本节点，children 看不见它——不清掉会永远卡在首行
    while (logBox.firstChild && logBox.firstChild.nodeType === 3) logBox.removeChild(logBox.firstChild);
    for (let i = 0; i < lines.length; i++) {
      let row = logBox.children[i];
      if (!row) { row = h('div', {}); logBox.append(row); }
      if (row.textContent !== lines[i]) row.textContent = lines[i];
      const cl = logCls(lines[i]);
      if (row.className !== cl) row.className = cl;
    }
    while (logBox.children.length > lines.length) logBox.removeChild(logBox.lastChild);
    // 每次日志内容更新后始终跟随最新一行。
    logBox.scrollTop = logBox.scrollHeight;
  };
  // 先挂载再绘制：脱离 DOM 时 scrollHeight 为 0，无法定位到最新日志。
  el.append(logCard);
  if (seedable) paintLogs(cachedLogText, true);
  dashLogsFn = loadLogs;
  startDashLogLoop();
  if (!logsFresh) loadLogs(true); // 首次读取不能被连续切页饿死；普通日志环仍避让交互。

  // ------- 配置错误提示 -------
  if (state.cfgError) el.append(note('⚠ ' + state.cfgError, 'danger'));

}

// 流量监控卡片
// ------- 网络状态卡：实时网速 / 累计流量 / 当前 IP+地区 -------
let netTimer = null;
let netPrev = { down: 0, up: 0, at: 0 };
let netPrevPid = '';
let netRefs = null;
let ipRefreshBusy = false;

function formatNetBytes(b, dec) {
  b = Number(b) || 0;
  if (b < 1024) return b.toFixed(dec == null ? 0 : dec) + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { b /= 1024; i++; } while (b >= 1024 && i < units.length - 1);
  const d = dec == null ? (b >= 100 ? 0 : 2) : dec;
  return b.toFixed(d) + ' ' + units[i];
}
function formatNetSpeed(bps) { return formatNetBytes(bps, 2) + '/s'; }

// 归属地：服务端 address 形如「中国/广东/广州/中国电信」，全段展示国家/省/市/运营商。
// 部分站点回传的斜杠是转义后的「\ /」，先把反斜杠归一成斜杠再拆段，去掉空段与首尾斜杠。
function netRegionOf(addr) {
  const parts = String(addr || '').replace(/\\/g, '/').split('/').map(s => s.trim()).filter(Boolean);
  return parts.join(' ');
}

// ip.sb 给的是英文库：国家、省州、城市三层各查各的表，运营商保持英文（没有官方中文名）。
// 表里没有的名字原样返回，不猜——宁可显示英文，也不翻错。
const COUNTRY_ZH = {
 "china":  "中国",
 "hong kong":  "中国香港",
 "taiwan":  "中国台湾",
 "macau":  "中国澳门",
 "macao":  "中国澳门",
 "japan":  "日本",
 "south korea":  "韩国",
 "korea, republic of":  "韩国",
 "republic of korea":  "韩国",
 "north korea":  "朝鲜",
 "korea, democratic people's republic of":  "朝鲜",
 "singapore":  "新加坡",
 "malaysia":  "马来西亚",
 "thailand":  "泰国",
 "vietnam":  "越南",
 "viet nam":  "越南",
 "philippines":  "菲律宾",
 "indonesia":  "印度尼西亚",
 "india":  "印度",
 "pakistan":  "巴基斯坦",
 "bangladesh":  "孟加拉国",
 "sri lanka":  "斯里兰卡",
 "nepal":  "尼泊尔",
 "bhutan":  "不丹",
 "cambodia":  "柬埔寨",
 "laos":  "老挝",
 "myanmar":  "缅甸",
 "burma":  "缅甸",
 "mongolia":  "蒙古",
 "maldives":  "马尔代夫",
 "brunei":  "文莱",
 "timor-leste":  "东帝汶",
 "east timor":  "东帝汶",
 "afghanistan":  "阿富汗",
 "kazakhstan":  "哈萨克斯坦",
 "uzbekistan":  "乌兹别克斯坦",
 "turkmenistan":  "土库曼斯坦",
 "tajikistan":  "塔吉克斯坦",
 "kyrgyzstan":  "吉尔吉斯斯坦",
 "israel":  "以色列",
 "palestine":  "巴勒斯坦",
 "turkey":  "土耳其",
 "turkiye":  "土耳其",
 "iran":  "伊朗",
 "iraq":  "伊拉克",
 "saudi arabia":  "沙特阿拉伯",
 "united arab emirates":  "阿联酋",
 "qatar":  "卡塔尔",
 "kuwait":  "科威特",
 "oman":  "阿曼",
 "bahrain":  "巴林",
 "lebanon":  "黎巴嫩",
 "jordan":  "约旦",
 "syria":  "叙利亚",
 "yemen":  "也门",
 "georgia":  "格鲁吉亚",
 "armenia":  "亚美尼亚",
 "azerbaijan":  "阿塞拜疆",
 "united kingdom":  "英国",
 "great britain":  "英国",
 "uk":  "英国",
 "germany":  "德国",
 "france":  "法国",
 "netherlands":  "荷兰",
 "holland":  "荷兰",
 "belgium":  "比利时",
 "switzerland":  "瑞士",
 "austria":  "奥地利",
 "italy":  "意大利",
 "spain":  "西班牙",
 "portugal":  "葡萄牙",
 "ireland":  "爱尔兰",
 "sweden":  "瑞典",
 "norway":  "挪威",
 "denmark":  "丹麦",
 "finland":  "芬兰",
 "iceland":  "冰岛",
 "poland":  "波兰",
 "czechia":  "捷克",
 "czech republic":  "捷克",
 "slovakia":  "斯洛伐克",
 "hungary":  "匈牙利",
 "romania":  "罗马尼亚",
 "bulgaria":  "保加利亚",
 "greece":  "希腊",
 "croatia":  "克罗地亚",
 "serbia":  "塞尔维亚",
 "slovenia":  "斯洛文尼亚",
 "bosnia and herzegovina":  "波黑",
 "montenegro":  "黑山",
 "north macedonia":  "北马其顿",
 "macedonia":  "北马其顿",
 "albania":  "阿尔巴尼亚",
 "kosovo":  "科索沃",
 "estonia":  "爱沙尼亚",
 "latvia":  "拉脱维亚",
 "lithuania":  "立陶宛",
 "ukraine":  "乌克兰",
 "russia":  "俄罗斯",
 "russian federation":  "俄罗斯",
 "belarus":  "白俄罗斯",
 "luxembourg":  "卢森堡",
 "malta":  "马耳他",
 "cyprus":  "塞浦路斯",
 "moldova":  "摩尔多瓦",
 "monaco":  "摩纳哥",
 "liechtenstein":  "列支敦士登",
 "san marino":  "圣马力诺",
 "vatican city":  "梵蒂冈",
 "andorra":  "安道尔",
 "gibraltar":  "直布罗陀",
 "isle of man":  "马恩岛",
 "jersey":  "泽西",
 "guernsey":  "根西",
 "faroe islands":  "法罗群岛",
 "aland islands":  "奥兰群岛",
 "united states":  "美国",
 "usa":  "美国",
 "canada":  "加拿大",
 "mexico":  "墨西哥",
 "brazil":  "巴西",
 "argentina":  "阿根廷",
 "chile":  "智利",
 "colombia":  "哥伦比亚",
 "peru":  "秘鲁",
 "venezuela":  "委内瑞拉",
 "ecuador":  "厄瓜多尔",
 "uruguay":  "乌拉圭",
 "paraguay":  "巴拉圭",
 "bolivia":  "玻利维亚",
 "panama":  "巴拿马",
 "costa rica":  "哥斯达黎加",
 "cuba":  "古巴",
 "dominican republic":  "多米尼加",
 "guatemala":  "危地马拉",
 "honduras":  "洪都拉斯",
 "nicaragua":  "尼加拉瓜",
 "el salvador":  "萨尔瓦多",
 "haiti":  "海地",
 "jamaica":  "牙买加",
 "bahamas":  "巴哈马",
 "barbados":  "巴巴多斯",
 "belize":  "伯利兹",
 "grenada":  "格林纳达",
 "dominica":  "多米尼克",
 "saint lucia":  "圣卢西亚",
 "saint kitts and nevis":  "圣基茨和尼维斯",
 "trinidad and tobago":  "特立尼达和多巴哥",
 "suriname":  "苏里南",
 "guyana":  "圭亚那",
 "bermuda":  "百慕大",
 "greenland":  "格陵兰",
 "puerto rico":  "波多黎各",
 "virgin islands":  "美属维尔京群岛",
 "british virgin islands":  "英属维尔京群岛",
 "cayman islands":  "开曼群岛",
 "aruba":  "阿鲁巴",
 "curacao":  "库拉索",
 "french guiana":  "法属圭亚那",
 "martinique":  "马提尼克",
 "guadeloupe":  "瓜德罗普",
 "australia":  "澳大利亚",
 "new zealand":  "新西兰",
 "fiji":  "斐济",
 "papua new guinea":  "巴布亚新几内亚",
 "samoa":  "萨摩亚",
 "tonga":  "汤加",
 "vanuatu":  "瓦努阿图",
 "solomon islands":  "所罗门群岛",
 "palau":  "帕劳",
 "nauru":  "瑙鲁",
 "tuvalu":  "图瓦卢",
 "kiribati":  "基里巴斯",
 "marshall islands":  "马绍尔群岛",
 "micronesia":  "密克罗尼西亚",
 "guam":  "关岛",
 "new caledonia":  "新喀里多尼亚",
 "french polynesia":  "法属波利尼西亚",
 "northern mariana islands":  "北马里亚纳群岛",
 "south africa":  "南非",
 "egypt":  "埃及",
 "nigeria":  "尼日利亚",
 "kenya":  "肯尼亚",
 "morocco":  "摩洛哥",
 "algeria":  "阿尔及利亚",
 "tunisia":  "突尼斯",
 "ethiopia":  "埃塞俄比亚",
 "ghana":  "加纳",
 "tanzania":  "坦桑尼亚",
 "uganda":  "乌干达",
 "zimbabwe":  "津巴布韦",
 "zambia":  "赞比亚",
 "mauritius":  "毛里求斯",
 "seychelles":  "塞舌尔",
 "mozambique":  "莫桑比克",
 "namibia":  "纳米比亚",
 "botswana":  "博茨瓦纳",
 "angola":  "安哥拉",
 "cameroon":  "喀麦隆",
 "senegal":  "塞内加尔",
 "sierra leone":  "塞拉利昂",
 "liberia":  "利比里亚",
 "togo":  "多哥",
 "benin":  "贝宁",
 "burkina faso":  "布基纳法索",
 "mali":  "马里",
 "niger":  "尼日尔",
 "chad":  "乍得",
 "sudan":  "苏丹",
 "south sudan":  "南苏丹",
 "libya":  "利比亚",
 "rwanda":  "卢旺达",
 "burundi":  "布隆迪",
 "congo":  "刚果（布）",
 "republic of the congo":  "刚果（布）",
 "democratic republic of the congo":  "刚果（金）",
 "dr congo":  "刚果（金）",
 "central african republic":  "中非",
 "equatorial guinea":  "赤道几内亚",
 "gabon":  "加蓬",
 "cote d'ivoire":  "科特迪瓦",
 "ivory coast":  "科特迪瓦",
 "cape verde":  "佛得角",
 "cabo verde":  "佛得角",
 "gambia":  "冈比亚",
 "guinea":  "几内亚",
 "guinea-bissau":  "几内亚比绍",
 "madagascar":  "马达加斯加",
 "malawi":  "马拉维",
 "mauritania":  "毛里塔尼亚",
 "lesotho":  "莱索托",
 "swaziland":  "斯威士兰",
 "eswatini":  "斯威士兰",
 "eritrea":  "厄立特里亚",
 "djibouti":  "吉布提",
 "somalia":  "索马里",
 "comoros":  "科摩罗",
 "saint helena":  "圣赫勒拿",
 "reunion":  "留尼汪",
 "mayotte":  "马约特",
 "sao tome and principe":  "圣多美和普林西比",
 "antarctica":  "南极洲"
};

const REGION_ZH = {
 "alabama":  "阿拉巴马",
 "alaska":  "阿拉斯加",
 "arizona":  "亚利桑那",
 "arkansas":  "阿肯色",
 "california":  "加利福尼亚",
 "colorado":  "科罗拉多",
 "connecticut":  "康涅狄格",
 "delaware":  "特拉华",
 "florida":  "佛罗里达",
 "georgia":  "佐治亚",
 "hawaii":  "夏威夷",
 "idaho":  "爱达荷",
 "illinois":  "伊利诺伊",
 "indiana":  "印第安纳",
 "iowa":  "艾奥瓦",
 "kansas":  "堪萨斯",
 "kentucky":  "肯塔基",
 "louisiana":  "路易斯安那",
 "maine":  "缅因",
 "maryland":  "马里兰",
 "massachusetts":  "马萨诸塞",
 "michigan":  "密歇根",
 "minnesota":  "明尼苏达",
 "mississippi":  "密西西比",
 "missouri":  "密苏里",
 "montana":  "蒙大拿",
 "nebraska":  "内布拉斯加",
 "nevada":  "内华达",
 "new hampshire":  "新罕布什尔",
 "new jersey":  "新泽西",
 "new mexico":  "新墨西哥",
 "new york":  "纽约",
 "north carolina":  "北卡罗来纳",
 "north dakota":  "北达科他",
 "ohio":  "俄亥俄",
 "oklahoma":  "俄克拉何马",
 "oregon":  "俄勒冈",
 "pennsylvania":  "宾夕法尼亚",
 "rhode island":  "罗得岛",
 "south carolina":  "南卡罗来纳",
 "south dakota":  "南达科他",
 "tennessee":  "田纳西",
 "texas":  "得克萨斯",
 "utah":  "犹他",
 "vermont":  "佛蒙特",
 "virginia":  "弗吉尼亚",
 "washington":  "华盛顿",
 "west virginia":  "西弗吉尼亚",
 "wisconsin":  "威斯康星",
 "wyoming":  "怀俄明",
 "district of columbia":  "哥伦比亚特区",
 "alabama usa":  "阿拉巴马",
 "ontario":  "安大略",
 "quebec":  "魁北克",
 "british columbia":  "不列颠哥伦比亚",
 "alberta":  "艾伯塔",
 "manitoba":  "曼尼托巴",
 "saskatchewan":  "萨斯喀彻温",
 "nova scotia":  "新斯科舍",
 "new brunswick":  "新不伦瑞克",
 "newfoundland and labrador":  "纽芬兰与拉布拉多",
 "prince edward island":  "爱德华王子岛",
 "yukon":  "育空",
 "northwest territories":  "西北地区",
 "nunavut":  "努纳武特",
 "hokkaido":  "北海道",
 "aomori":  "青森",
 "iwate":  "岩手",
 "miyagi":  "宫城",
 "akita":  "秋田",
 "yamagata":  "山形",
 "fukushima":  "福岛",
 "ibaraki":  "茨城",
 "tochigi":  "栃木",
 "gunma":  "群马",
 "saitama":  "埼玉",
 "chiba":  "千叶",
 "tokyo":  "东京",
 "kanagawa":  "神奈川",
 "yamanashi":  "山梨",
 "shizuoka":  "静冈",
 "niigata":  "新潟",
 "toyama":  "富山",
 "ishikawa":  "石川",
 "fukui":  "福井",
 "nagano":  "长野",
 "gifu":  "岐阜",
 "aichi":  "爱知",
 "mie":  "三重",
 "shiga":  "滋贺",
 "kyoto":  "京都",
 "osaka":  "大阪",
 "hyogo":  "兵库",
 "nara":  "奈良",
 "wakayama":  "和歌山",
 "tottori":  "鸟取",
 "shimane":  "岛根",
 "okayama":  "冈山",
 "hiroshima":  "广岛",
 "yamaguchi":  "山口",
 "tokushima":  "德岛",
 "kagawa":  "香川",
 "ehime":  "爱媛",
 "kochi":  "高知",
 "fukuoka":  "福冈",
 "saga":  "佐贺",
 "nagasaki":  "长崎",
 "kumamoto":  "熊本",
 "oita":  "大分",
 "miyazaki":  "宫崎",
 "kagoshima":  "鹿儿岛",
 "okinawa":  "冲绳",
 "seoul":  "首尔",
 "busan":  "釜山",
 "incheon":  "仁川",
 "daegu":  "大邱",
 "daejeon":  "大田",
 "gwangju":  "光州",
 "ulsan":  "蔚山",
 "gyeonggi":  "京畿",
 "gangwon":  "江原",
 "chungcheongbuk-do":  "忠清北道",
 "chungcheongnam-do":  "忠清南道",
 "jeollabuk-do":  "全罗北道",
 "jeollanam-do":  "全罗南道",
 "gyeongsangbuk-do":  "庆尚北道",
 "gyeongsangnam-do":  "庆尚南道",
 "jeju":  "济州",
 "baden-wurttemberg":  "巴登-符腾堡",
 "bavaria":  "巴伐利亚",
 "bayern":  "巴伐利亚",
 "berlin":  "柏林",
 "brandenburg":  "勃兰登堡",
 "bremen":  "不来梅",
 "hamburg":  "汉堡",
 "hesse":  "黑森",
 "hessen":  "黑森",
 "lower saxony":  "下萨克森",
 "niedersachsen":  "下萨克森",
 "mecklenburg-vorpommern":  "梅克伦堡-前波美拉尼亚",
 "north rhine-westphalia":  "北莱茵-威斯特法伦",
 "nordrhein-westfalen":  "北莱茵-威斯特法伦",
 "rhineland-palatinate":  "莱茵兰-普法尔茨",
 "saarland":  "萨尔",
 "saxony":  "萨克森",
 "sachsen":  "萨克森",
 "saxony-anhalt":  "萨克森-安哈尔特",
 "schleswig-holstein":  "石勒苏益格-荷尔斯泰因",
 "thuringia":  "图林根",
 "thuringen":  "图林根",
 "england":  "英格兰",
 "scotland":  "苏格兰",
 "wales":  "威尔士",
 "northern ireland":  "北爱尔兰",
 "new south wales":  "新南威尔士",
 "victoria":  "维多利亚",
 "queensland":  "昆士兰",
 "western australia":  "西澳大利亚",
 "south australia":  "南澳大利亚",
 "tasmania":  "塔斯马尼亚",
 "australian capital territory":  "首都直辖区",
 "northern territory":  "北领地",
 "selangor":  "雪兰莪",
 "kuala lumpur":  "吉隆坡",
 "penang":  "槟城",
 "johor":  "柔佛",
 "sabah":  "沙巴",
 "sarawak":  "沙捞越",
 "perak":  "霹雳",
 "bangkok":  "曼谷",
 "chonburi":  "春武里",
 "phuket":  "普吉",
 "chiang mai":  "清迈",
 "nonthaburi":  "暖武里",
 "samut prakan":  "北榄",
 "hanoi":  "河内",
 "ho chi minh":  "胡志明市",
 "ho chi minh city":  "胡志明市",
 "da nang":  "岘港",
 "can tho":  "芹苴",
 "jakarta":  "雅加达",
 "west java":  "西爪哇",
 "central java":  "中爪哇",
 "east java":  "东爪哇",
 "bali":  "巴厘",
 "metro manila":  "马尼拉大都会",
 "cebu":  "宿务",
 "davao":  "达沃",
 "quezon city":  "奎松",
 "maharashtra":  "马哈拉施特拉",
 "karnataka":  "卡纳塔克",
 "tamil nadu":  "泰米尔纳德",
 "delhi":  "德里",
 "uttar pradesh":  "北方邦",
 "gujarat":  "古吉拉特",
 "west bengal":  "西孟加拉",
 "telangana":  "特伦甘纳",
 "andhra pradesh":  "安得拉",
 "rajasthan":  "拉贾斯坦",
 "kerala":  "喀拉拉",
 "haryana":  "哈里亚纳",
 "punjab":  "旁遮普",
 "madhya pradesh":  "中央邦",
 "bihar":  "比哈尔",
 "uttarakhand":  "北阿坎德",
 "moscow":  "莫斯科",
 "moscow city":  "莫斯科",
 "saint petersburg":  "圣彼得堡",
 "st petersburg":  "圣彼得堡",
 "novosibirsk":  "新西伯利亚",
 "dubai":  "迪拜",
 "abu dhabi":  "阿布扎比",
 "sharjah":  "沙迦",
 "ajman":  "阿治曼",
 "ras al khaimah":  "哈伊马角",
 "ile-de-france":  "法兰西岛",
 "auvergne-rhone-alpes":  "奥弗涅-罗讷-阿尔卑斯",
 "provence-alpes-cote d'azur":  "普罗旺斯-阿尔卑斯-蓝色海岸",
 "occitanie":  "奥克西塔尼",
 "nouvelle-aquitaine":  "新阿基坦",
 "lombardy":  "伦巴第",
 "lazio":  "拉齐奥",
 "veneto":  "威尼托",
 "piedmont":  "皮埃蒙特",
 "campania":  "坎帕尼亚",
 "tuscany":  "托斯卡纳",
 "sicily":  "西西里",
 "andalusia":  "安达卢西亚",
 "catalonia":  "加泰罗尼亚",
 "madrid":  "马德里自治区",
 "valencia":  "瓦伦西亚自治区",
 "galicia":  "加利西亚",
 "basque country":  "巴斯克",
 "north holland":  "北荷兰",
 "south holland":  "南荷兰",
 "utrecht":  "乌得勒支",
 "flanders":  "佛兰德",
 "wallonia":  "瓦隆",
 "bavaria de":  "巴伐利亚",
 "oberbayern":  "上巴伐利亚",
 "vienna":  "维也纳州",
 "styria":  "施蒂利亚",
 "salzburg":  "萨尔茨堡州",
 "zurich":  "苏黎世州",
 "geneva":  "日内瓦州",
 "bern":  "伯尔尼州",
 "basel-city":  "巴塞尔城州",
 "vaud":  "沃州",
 "sao paulo":  "圣保罗州",
 "rio de janeiro":  "里约热内卢州",
 "minas gerais":  "米纳斯吉拉斯",
 "bahia":  "巴伊亚",
 "parana":  "巴拉那",
 "rio grande do sul":  "南里奥格兰德",
 "distrito federal":  "联邦区",
 "jalisco":  "哈利斯科",
 "nuevo leon":  "新莱昂",
 "ciudad de mexico":  "墨西哥城",
 "distrito federal mx":  "墨西哥城",
 "buenos aires":  "布宜诺斯艾利斯省",
 "santiago metropolitan":  "圣地亚哥首都大区",
 "bogota":  "波哥大首都区",
 "lima":  "利马大区",
 "gauteng":  "豪登",
 "western cape":  "西开普",
 "kwazulu-natal":  "夸祖鲁-纳塔尔",
 "eastern cape":  "东开普",
 "free state":  "自由邦",
 "hong kong island":  "香港岛",
 "kowloon":  "九龙",
 "new territories":  "新界",
 "taipei":  "台北",
 "new taipei":  "新北",
 "taichung":  "台中",
 "kaohsiung":  "高雄",
 "taoyuan":  "桃园",
 "hsinchu":  "新竹",
 "tainan":  "台南",
 "keelung":  "基隆",
 "chiayi":  "嘉义"
};

const CITY_ZH = {
 "los angeles":  "洛杉矶",
 "east los angeles":  "东洛杉矶",
 "san francisco":  "旧金山",
 "san jose":  "圣何塞",
 "san diego":  "圣迭戈",
 "sacramento":  "萨克拉门托",
 "fresno":  "弗雷斯诺",
 "oakland":  "奥克兰",
 "palo alto":  "帕洛阿尔托",
 "mountain view":  "山景城",
 "sunnyvale":  "森尼韦尔",
 "santa clara":  "圣克拉拉",
 "cupertino":  "库比蒂诺",
 "fremont":  "弗里蒙特",
 "berkeley":  "伯克利",
 "long beach":  "长滩",
 "anaheim":  "阿纳海姆",
 "irvine":  "尔湾",
 "riverside":  "里弗赛德",
 "santa monica":  "圣莫尼卡",
 "las vegas":  "拉斯维加斯",
 "phoenix":  "菲尼克斯",
 "tucson":  "图森",
 "denver":  "丹佛",
 "boulder":  "博尔德",
 "salt lake city":  "盐湖城",
 "seattle":  "西雅图",
 "spokane":  "斯波坎",
 "portland":  "波特兰",
 "eugene":  "尤金",
 "chicago":  "芝加哥",
 "aurora":  "奥罗拉",
 "kansas city":  "堪萨斯城",
 "st louis":  "圣路易斯",
 "saint louis":  "圣路易斯",
 "minneapolis":  "明尼阿波利斯",
 "des moines":  "得梅因",
 "omaha":  "奥马哈",
 "dallas":  "达拉斯",
 "fort worth":  "沃思堡",
 "houston":  "休斯敦",
 "austin":  "奥斯汀",
 "san antonio":  "圣安东尼奥",
 "oklahoma city":  "俄克拉何马城",
 "new orleans":  "新奥尔良",
 "atlanta":  "亚特兰大",
 "miami":  "迈阿密",
 "orlando":  "奥兰多",
 "tampa":  "坦帕",
 "jacksonville":  "杰克逊维尔",
 "charlotte":  "夏洛特",
 "raleigh":  "罗利",
 "richmond":  "里士满",
 "norfolk":  "诺福克",
 "arlington":  "阿灵顿",
 "washington":  "华盛顿",
 "washington dc":  "华盛顿",
 "baltimore":  "巴尔的摩",
 "philadelphia":  "费城",
 "pittsburgh":  "匹兹堡",
 "new york":  "纽约",
 "new york city":  "纽约",
 "brooklyn":  "布鲁克林",
 "buffalo":  "布法罗",
 "rochester":  "罗切斯特",
 "boston":  "波士顿",
 "cambridge":  "剑桥",
 "providence":  "普罗维登斯",
 "hartford":  "哈特福德",
 "newark":  "纽瓦克",
 "jersey city":  "泽西城",
 "cleveland":  "克利夫兰",
 "columbus":  "哥伦布",
 "cincinnati":  "辛辛那提",
 "detroit":  "底特律",
 "indianapolis":  "印第安纳波利斯",
 "milwaukee":  "密尔沃基",
 "nashville":  "纳什维尔",
 "memphis":  "孟菲斯",
 "louisville":  "路易斯维尔",
 "honolulu":  "火奴鲁鲁",
 "anchorage":  "安克雷奇",
 "boise":  "博伊西",
 "fargo":  "法戈",
 "sioux falls":  "苏福尔斯",
 "montgomery":  "蒙哥马利",
 "knoxville":  "诺克斯维尔",
 "baton rouge":  "巴吞鲁日",
 "albuquerque":  "阿尔伯克基",
 "el paso":  "埃尔帕索",
 "santa fe":  "圣菲",
 "cheyenne":  "夏延",
 "tulsa":  "塔尔萨",
 "little rock":  "小石城",
 "jackson":  "杰克逊",
 "columbia":  "哥伦比亚",
 "charleston":  "查尔斯顿",
 "savannah":  "萨凡纳",
 "gainesville":  "盖恩斯维尔",
 "tallahassee":  "塔拉哈西",
 "ashburn":  "阿什本",
 "herndon":  "赫恩登",
 "reston":  "雷斯顿",
 "mclean":  "麦克莱恩",
 "silicon valley":  "硅谷",
 "menlo park":  "门洛帕克",
 "redwood city":  "雷德伍德城",
 "san mateo":  "圣马特奥",
 "hayward":  "海沃德",
 "stockton":  "斯托克顿",
 "modesto":  "莫德斯托",
 "bakersfield":  "贝克斯菲尔德",
 "santa barbara":  "圣巴巴拉",
 "pasadena":  "帕萨迪纳",
 "glendale":  "格伦代尔",
 "burbank":  "伯班克",
 "ontario":  "安大略",
 "chino hills":  "奇诺岗",
 "colorado springs":  "科罗拉多斯普林斯",
 "provo":  "普罗沃",
 "bozeman":  "博兹曼",
 "toronto":  "多伦多",
 "vancouver":  "温哥华",
 "montreal":  "蒙特利尔",
 "ottawa":  "渥太华",
 "calgary":  "卡尔加里",
 "edmonton":  "埃德蒙顿",
 "quebec city":  "魁北克城",
 "quebec":  "魁北克城",
 "winnipeg":  "温尼伯",
 "halifax":  "哈利法克斯",
 "victoria":  "维多利亚",
 "saskatoon":  "萨斯卡通",
 "regina":  "里贾纳",
 "mississauga":  "密西沙加",
 "markham":  "万锦",
 "burnaby":  "本拿比",
 "mexico city":  "墨西哥城",
 "guadalajara":  "瓜达拉哈拉",
 "monterrey":  "蒙特雷",
 "tijuana":  "蒂华纳",
 "queretaro":  "克雷塔罗",
 "sao paulo":  "圣保罗",
 "rio de janeiro":  "里约热内卢",
 "brasilia":  "巴西利亚",
 "fortaleza":  "福塔莱萨",
 "recife":  "累西腓",
 "porto alegre":  "阿雷格里港",
 "curitiba":  "库里蒂巴",
 "buenos aires":  "布宜诺斯艾利斯",
 "cordoba":  "科尔多瓦",
 "santiago":  "圣地亚哥",
 "lima":  "利马",
 "bogota":  "波哥大",
 "quito":  "基多",
 "caracas":  "加拉加斯",
 "montevideo":  "蒙得维的亚",
 "panama city":  "巴拿马城",
 "havana":  "哈瓦那",
 "santo domingo":  "圣多明各",
 "guatemala city":  "危地马拉城",
 "sao bernardo do campo":  "圣贝尔纳多-杜坎普",
 "london":  "伦敦",
 "manchester":  "曼彻斯特",
 "birmingham uk":  "伯明翰（英国）",
 "leeds":  "利兹",
 "liverpool":  "利物浦",
 "newcastle":  "纽卡斯尔",
 "bristol":  "布里斯托",
 "edinburgh":  "爱丁堡",
 "glasgow":  "格拉斯哥",
 "cardiff":  "加的夫",
 "belmullet":  "贝尔马利特",
 "dublin":  "都柏林",
 "amsterdam":  "阿姆斯特丹",
 "rotterdam":  "鹿特丹",
 "brussels":  "布鲁塞尔",
 "paris":  "巴黎",
 "marseille":  "马赛",
 "lyon":  "里昂",
 "toulouse":  "图卢兹",
 "nice":  "尼斯",
 "frankfurt":  "法兰克福",
 "frankfurt am main":  "法兰克福",
 "munich":  "慕尼黑",
 "berlin":  "柏林",
 "hamburg":  "汉堡",
 "dusseldorf":  "杜塞尔多夫",
 "düsseldorf":  "杜塞尔多夫",
 "stuttgart":  "斯图加特",
 "cologne":  "科隆",
 "koln":  "科隆",
 "nuremberg":  "纽伦堡",
 "leipzig":  "莱比锡",
 "dresden":  "德累斯顿",
 "hanover":  "汉诺威",
 "essex":  "埃塞克斯",
 "falkenstein":  "法尔肯施泰因",
 "zurich":  "苏黎世",
 "geneva":  "日内瓦",
 "bern":  "伯尔尼",
 "basel":  "巴塞尔",
 "vienna":  "维也纳",
 "salzburg":  "萨尔茨堡",
 "milan":  "米兰",
 "rome":  "罗马",
 "turin":  "都灵",
 "naples":  "那不勒斯",
 "madrid":  "马德里",
 "barcelona":  "巴塞罗那",
 "valencia":  "瓦伦西亚",
 "lisbon":  "里斯本",
 "porto":  "波尔图",
 "stockholm":  "斯德哥尔摩",
 "oslo":  "奥斯陆",
 "copenhagen":  "哥本哈根",
 "helsinki":  "赫尔辛基",
 "warsaw":  "华沙",
 "prague":  "布拉格",
 "budapest":  "布达佩斯",
 "bucharest":  "布加勒斯特",
 "sofia":  "索菲亚",
 "athens":  "雅典",
 "belgrade":  "贝尔格莱德",
 "zagreb":  "萨格勒布",
 "ljubljana":  "卢布尔雅那",
 "bratislava":  "布拉迪斯拉发",
 "kyiv":  "基辅",
 "kiev":  "基辅",
 "moscow":  "莫斯科",
 "saint petersburg":  "圣彼得堡",
 "st petersburg":  "圣彼得堡",
 "minsk":  "明斯克",
 "riga":  "里加",
 "vilnius":  "维尔纽斯",
 "tallinn":  "塔林",
 "istanbul":  "伊斯坦布尔",
 "ankara":  "安卡拉",
 "izmir":  "伊兹密尔",
 "reykjavik":  "雷克雅未克",
 "luxembourg city":  "卢森堡市",
 "valletta":  "瓦莱塔",
 "nicosia":  "尼科西亚",
 "burgas":  "布尔加斯",
 "tbilisi":  "第比利斯",
 "yerevan":  "埃里温",
 "baku":  "巴库",
 "tokyo":  "东京",
 "osaka":  "大阪",
 "nagoya":  "名古屋",
 "fukuoka":  "福冈",
 "sapporo":  "札幌",
 "yokohama":  "横滨",
 "kobe":  "神户",
 "kyoto":  "京都",
 "sendai":  "仙台",
 "hiroshima":  "广岛",
 "naha":  "那霸",
 "kawasaki":  "川崎",
 "chiba":  "千叶",
 "nagano":  "长野",
 "fuchu":  "府中",
 "shibuya":  "涩谷",
 "seoul":  "首尔",
 "busan":  "釜山",
 "incheon":  "仁川",
 "daegu":  "大邱",
 "daejeon":  "大田",
 "beijing":  "北京",
 "shanghai":  "上海",
 "guangzhou":  "广州",
 "shenzhen":  "深圳",
 "chengdu":  "成都",
 "hangzhou":  "杭州",
 "nanjing":  "南京",
 "wuhan":  "武汉",
 "xian":  "西安",
 "xi'an":  "西安",
 "tianjin":  "天津",
 "suzhou":  "苏州",
 "chongqing":  "重庆",
 "qingdao":  "青岛",
 "xiamen":  "厦门",
 "changsha":  "长沙",
 "zhengzhou":  "郑州",
 "shenyang":  "沈阳",
 "dalian":  "大连",
 "kunming":  "昆明",
 "harbin":  "哈尔滨",
 "urumqi":  "乌鲁木齐",
 "fuzhou":  "福州",
 "hefei":  "合肥",
 "nanchang":  "南昌",
 "jinan":  "济南",
 "taiyuan":  "太原",
 "shijiazhuang":  "石家庄",
 "northern shanxi":  "山西北部",
 "hangzhou city":  "杭州",
 "hong kong":  "香港",
 "kowloon":  "九龙",
 "macau":  "澳门",
 "taipei":  "台北",
 "new taipei":  "新北",
 "taichung":  "台中",
 "kaohsiung":  "高雄",
 "hsinchu":  "新竹",
 "tainan":  "台南",
 "keelung":  "基隆",
 "singapore":  "新加坡",
 "kuala lumpur":  "吉隆坡",
 "selangor":  "雪兰莪",
 "penang":  "槟城",
 "johor bahru":  "新山",
 "ipoh":  "怡保",
 "shah alam":  "莎阿南",
 "cyberjaya":  "赛城",
 "bangkok":  "曼谷",
 "chonburi":  "春武里",
 "phuket":  "普吉",
 "chiang mai":  "清迈",
 "hat yai":  "合艾",
 "nonthaburi":  "暖武里",
 "hanoi":  "河内",
 "ho chi minh city":  "胡志明市",
 "da nang":  "岘港",
 "haiphong":  "海防",
 "jakarta":  "雅加达",
 "surabaya":  "泗水",
 "bandung":  "万隆",
 "manila":  "马尼拉",
 "cebu":  "宿务",
 "davao":  "达沃",
 "quezon city":  "奎松",
 "makati":  "马卡蒂",
 "mumbai":  "孟买",
 "delhi":  "德里",
 "new delhi":  "新德里",
 "bangalore":  "班加罗尔",
 "bengaluru":  "班加罗尔",
 "chennai":  "金奈",
 "hyderabad":  "海得拉巴",
 "kolkata":  "加尔各答",
 "pune":  "浦那",
 "ahmedabad":  "艾哈迈达巴德",
 "noida":  "诺伊达",
 "karachi":  "卡拉奇",
 "lahore":  "拉合尔",
 "islamabad":  "伊斯兰堡",
 "dhaka":  "达卡",
 "colombo":  "科伦坡",
 "kathmandu":  "加德满都",
 "yangon":  "仰光",
 "phnom penh":  "金边",
 "vientiane":  "万象",
 "dubai":  "迪拜",
 "abu dhabi":  "阿布扎比",
 "doha":  "多哈",
 "riyadh":  "利雅得",
 "jeddah":  "吉达",
 "kuwait city":  "科威特城",
 "manama":  "麦纳麦",
 "muscat":  "马斯喀特",
 "tel aviv":  "特拉维夫",
 "jerusalem":  "耶路撒冷",
 "beirut":  "贝鲁特",
 "amman":  "安曼",
 "baghdad":  "巴格达",
 "tehran":  "德黑兰",
 "tashkent":  "塔什干",
 "almaty":  "阿拉木图",
 "astana":  "阿斯塔纳",
 "nur-sultan":  "阿斯塔纳",
 "ulaanbaatar":  "乌兰巴托",
 "sydney":  "悉尼",
 "melbourne":  "墨尔本",
 "brisbane":  "布里斯班",
 "perth":  "珀斯",
 "adelaide":  "阿德莱德",
 "canberra":  "堪培拉",
 "gold coast":  "黄金海岸",
 "hobart":  "霍巴特",
 "darwin":  "达尔文",
 "auckland":  "奥克兰",
 "wellington":  "惠灵顿",
 "christchurch":  "基督城",
 "johannesburg":  "约翰内斯堡",
 "cape town":  "开普敦",
 "durban":  "德班",
 "pretoria":  "比勒陀利亚",
 "nairobi":  "内罗毕",
 "lagos":  "拉各斯",
 "abuja":  "阿布贾",
 "cairo":  "开罗",
 "alexandria":  "亚历山大",
 "casablanca":  "卡萨布兰卡",
 "tunis":  "突尼斯市",
 "algiers":  "阿尔及尔",
 "accra":  "阿克拉",
 "addis ababa":  "亚的斯亚贝巴",
 "dar es salaam":  "达累斯萨拉姆",
 "kampala":  "坎帕拉",
 "lusaka":  "卢萨卡",
 "harare":  "哈拉雷",
 "kigali":  "基加利",
 "dakar":  "达喀尔",
 "abidjan":  "阿比让",
 "kinshasa":  "金沙萨",
 "luanda":  "罗安达",
 "maputo":  "马普托",
 "windhoek":  "温得和克",
 "port louis":  "路易港",
 "blantyre":  "布兰太尔",
 "birmingham":  "伯明翰"
};

// 建表时把每个键归一化一次（只留字母数字、转小写），查表时把查询词同样归一化。
// 于是 "United States"、"UnitedStates"、"united states." 都能命中同一条。
function makeZhMap(dict) {
  const idx = {};
  for (const k in dict) {
    const nk = k.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (nk && !idx[nk]) idx[nk] = dict[k];
  }
  return function (name) {
    const s = String(name || '').trim();
    if (!s) return '';
    return idx[s.toLowerCase().replace(/[^a-z0-9]/g, '')] || s;
  };
}
const zhCountry = makeZhMap(COUNTRY_ZH);
const zhRegion = makeZhMap(REGION_ZH);
const zhCity = makeZhMap(CITY_ZH);

// 国外出口：国家 + 市 + 运营商。国家、市翻中文，运营商保持英文原名；一行放不下由 CSS 省略。
// 城市为空时（如 Hong Kong/Kowloon//）用省州补位，避免中间空一截。
function netRegionShort(addr) {
  const parts = String(addr || '').replace(/\\/g, '/').split('/').map(s => s.trim());
  if (!parts.length || !parts[0]) return '';
  const rawC = parts[0].toLowerCase();
  const country = zhCountry(parts[0]);
  const mid = parts[2] ? zhCity(parts[2]) : (parts[1] ? zhRegion(parts[1]) : '');
  const isp = parts[3] || '';
  const list = [];
  if (country) list.push(country);
  if (mid && mid.toLowerCase() !== rawC && mid !== country) list.push(mid);
  if (isp && isp.toLowerCase() !== rawC && isp !== mid) list.push(isp);
  return list.join(' ');
}

function paintNetStatus(st) {
  if (!netRefs) return;
  const live = !!(st && Number(st.running) && st.pid);
  if (!live) {
    netRefs.upSpeed.textContent = '—'; netRefs.downSpeed.textContent = '—';
    netRefs.upTotal.textContent = '—'; netRefs.downTotal.textContent = '—';
    netRefs.domIp.textContent = '—'; netRefs.domRegion.textContent = '';
    netRefs.forIp.textContent = '—'; netRefs.forRegion.textContent = '';
    netPrev = { down: 0, up: 0, at: 0 }; netPrevPid = '';
    return;
  }
  netRefs.domIp.textContent = st.exit_ip || '—';
  const domRegion = netRegionOf(st.exit_addr);
  netRefs.domRegion.textContent = domRegion ? '· ' + domRegion : '';
  netRefs.forIp.textContent = st.proxy_ip || '—';
  const forRegion = netRegionShort(st.proxy_addr);
  netRefs.forRegion.textContent = forRegion ? '· ' + forRegion : '';
}

async function refreshNetStats() {
  if (!netRefs) return;
  const st = state.status;
  const live = !!(st && Number(st.running) && st.pid);
  paintNetStatus(st);   // IP/地区随心跳 status 更新，先刷这一路
  if (!live) return;
  let data;
  try { data = await getConnections(); } catch (e) { return; }
  if (!data) return;
  const down = Number(data.downloadTotal) || 0;
  const up = Number(data.uploadTotal) || 0;
  const now = Date.now();
  const pid = String(st.pid || '');
  if (netPrevPid !== pid) { netPrevPid = pid; netPrev = { down, up, at: now }; }
  if (netPrev.at > 0) {
    const dt = (now - netPrev.at) / 1000;
    if (dt > 0) {
      const dsp = Math.max(0, down - netPrev.down) / dt;
      const usp = Math.max(0, up - netPrev.up) / dt;
      netRefs.downSpeed.textContent = formatNetSpeed(dsp);
      netRefs.upSpeed.textContent = formatNetSpeed(usp);
      netCurvePush(dsp, usp);
    }
  }
  netPrev = { down, up, at: now };
  netRefs.downTotal.textContent = formatNetBytes(down);
  netRefs.upTotal.textContent = formatNetBytes(up);
}

function startNetLoop() {
  if (netTimer) return;
  void refreshNetStats();
  netTimer = setInterval(() => {
    if (DEMO) return;
    if (current !== 'page-dashboard' || document.visibilityState !== 'visible') return;
    if (panelForeground) return;
    void refreshNetStats();
    void autoProbeExitIpOnce();
  }, 1000);
}

const IP_REFRESH_SVG = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6"/></svg>';

// 页面首次加载（每次打开/刷新）自动静默检测一次出口 IP；之后只读缓存，不再定时重探。
let bootIpProbed = false, autoProbeNextAt = 0, autoProbeFails = 0;

async function autoProbeExitIpOnce() {
  if (!netRefs || ipRefreshBusy) return;
  const st = state.status || {};
  if (!(Number(st.running) && st.pid)) return;          // 没在跑就不探
  const empty = !st.exit_ip && !st.proxy_ip;            // 两路都空：缓存被清或探测没成功
  if (bootIpProbed && !empty) return;                   // 已经有值，不再打扰
  const now = Date.now();
  if (now < autoProbeNextAt) return;
  // 失败 10 秒后再试；连续失败 3 次拉到 60 秒，避免代理本身不通时一直打外网
  autoProbeNextAt = now + (autoProbeFails >= 3 ? 60000 : 10000);
  const ok = await refreshExitIp(true);
  if (ok) { bootIpProbed = true; autoProbeFails = 0; }
  else autoProbeFails++;
}

// 手动刷新 / 首屏自动探测都用实时探测（后端无缓存）。
async function refreshExitIp(silent) {
  if (ipRefreshBusy || !netRefs) return false;
  const live = !!(state.status && Number(state.status.running) && state.status.pid);
  if (!live) { if (!silent) uiToast('服务未运行', 2500); return false; }
  ipRefreshBusy = true;
  netRefs.ipRefresh.disabled = true;
  netRefs.ipRefresh.classList.add('spin');
  try {
    const r = await cmdline('exit-ip-refresh', { timeout: 40000 });
    const j = parseJsonLoose(r && r.stdout);
    if (j) {
      state.status.exit_ip = j.exit_ip || '';
      state.status.exit_addr = j.exit_addr || '';
      state.status.proxy_ip = j.proxy_ip || '';
      state.status.proxy_addr = j.proxy_addr || '';
      paintNetStatus(state.status);
      return true;
    }
    if (!silent) uiToast('刷新失败，请重试', 3000);
    return false;
  } catch (e) {
    if (!silent) uiToast('刷新失败，请重试', 3000);
    return false;
  } finally {
    ipRefreshBusy = false;
    if (netRefs) {
      netRefs.ipRefresh.disabled = false;
      netRefs.ipRefresh.classList.remove('spin');
    }
  }
}

// ---------------- 网络状态：实时吞吐曲线 ----------------
// 下载蓝、上传橙；左上角图例点一下可单独隐藏那条线。
// 5 秒压一个点，60 点 = 最近 5 分钟；数据只在内存里滚，不落盘。
const NET_C_DOWN = '#3B82F6';
const NET_C_UP = '#FF9F0A';
const NET_CURVE_N = 120;      // 120 点
const NET_CURVE_STEP = 1000;  // 1 秒一点 → 窗口 2 分钟
let netCurveData = [];
let netCurveLastAt = 0;
let netCurveMax = 0;
let netCurveShown = { d: true, u: true };
let netCurveRefs = null;
let netCurveResizeBound = false;
let netCurveAnim = 0;      // 补间动画的 rAF 句柄
let netCurveOffset = 0;    // 当前画面相对目标位置的偏移（单位：一个点距）

function netHexA(hex, a) {
  const v = String(hex).replace('#', '');
  const r = parseInt(v.slice(0, 2), 16), g = parseInt(v.slice(2, 4), 16), b = parseInt(v.slice(4, 6), 16);
  return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
}

function netCurvePush(d, u) {
  const now = Date.now();
  if (now - netCurveLastAt < NET_CURVE_STEP - 600) return;   // 1 秒轮询里按 5 秒节流
  netCurveLastAt = now;
  netCurveData.push({ d: Math.max(0, Number(d) || 0), u: Math.max(0, Number(u) || 0) });
  if (netCurveData.length > NET_CURVE_N) netCurveData.shift();
  netCurveScale();
  netCurveAnimate();
}

// 纵轴上限：窗口峰值 ×1.18，下限 1KB/s；峰值过去后慢速回落。
// 只在压点那一刻算，补间动画期间不动它，曲线才不会整条上下弹。
function netCurveScale() {
  let peak = 0;
  for (const p of netCurveData) peak = Math.max(peak, p.d, p.u);
  const target = Math.max(1024, peak * 1.18);
  if (!netCurveMax) netCurveMax = target;
  else if (target > netCurveMax) netCurveMax = target;
  else netCurveMax = netCurveMax * 0.94 + target * 0.06;
}

// 新点天然出现在最右侧一格的右边，这里让它用 260ms 滑到目标位置：
// 每秒一次数据 → 每秒一次 60fps 的短动画，视觉上曲线一直往左流，不是一格一格跳。
function netCurveAnimate() {
  if (netCurveAnim) { cancelAnimationFrame(netCurveAnim); netCurveAnim = 0; }
  const t0 = performance.now();
  // 补间拉长到 700ms（采样 1 秒），用正弦缓动：曲线几乎一直在匀速往左淌，
  // 而不是"跳一下 → 停 0.7 秒 → 再跳一下"那种一帧一帧的观感
  const ease = p => 0.5 - 0.5 * Math.cos(Math.PI * p);
  const step = ts => {
    const p = Math.min(1, (ts - t0) / 700);
    netCurveOffset = 1 - ease(p);
    netCurveDraw(netCurveOffset);
    if (p < 1) {
      netCurveAnim = requestAnimationFrame(step);
    } else {
      netCurveAnim = 0;
      netCurveOffset = 0;
      netCurveDraw(0);
    }
  };
  netCurveAnim = requestAnimationFrame(step);
}

// 图例：放在「网络状态」标题同一行右侧，省掉单独一行的高度
function netLegendEl() {
  const mkLegend = (key, color, text) => {
    const item = h('span', { class: 'net-legend-item' },
      h('i', { style: 'background:' + color }), h('span', { text }));
    item.addEventListener('click', () => {
      netCurveShown[key] = !netCurveShown[key];
      item.classList.toggle('off', !netCurveShown[key]);
      netCurveDraw();
    });
    return item;
  };
  return h('div', { class: 'net-legend in-head' },
    mkLegend('d', NET_C_DOWN, '下载'), mkLegend('u', NET_C_UP, '上传'));
}

function netCurveBlock() {
  const cv = h('canvas', { class: 'net-curve-cv' });
  netCurveRefs = { canvas: cv };
  if (!netCurveResizeBound) {
    netCurveResizeBound = true;
    window.addEventListener('resize', () => netCurveDraw());
  }
  const block = h('div', { class: 'net-curve' }, cv);
  setTimeout(() => netCurveDraw(), 0);
  return block;
}

function netCurveDraw(offsetPts) {
  const off = Number(offsetPts) || 0;
  const cv = netCurveRefs && netCurveRefs.canvas;
  if (!cv || !cv.isConnected) return;
  const w = cv.clientWidth, hh = cv.clientHeight;
  if (!w || !hh) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(hh * dpr)) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(hh * dpr);
  }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, hh);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, hh);
  ctx.clip();

  const padT = 6, padB = 3, H = hh - padT - padB;

  // 背景三条虚线，起个"有刻度"的观感，不画纵轴数字（那会把卡片塞满）
  ctx.strokeStyle = 'rgba(120,120,128,.20)';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 4]);
  for (let g = 1; g <= 3; g++) {
    const y = padT + H * g / 4;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  const n = netCurveData.length;
  if (n < 2) { ctx.restore(); return; }   // 上面 save/clip 过，早退必须还回去

  // 纵轴上限在 netCurveScale() 里按新数据更新；这里只读，动画帧不重算
  const maxV = netCurveMax || 1024;

  // 固定 N 点宽度，新点贴右端；不足 N 点时曲线从右往左长。
  // off（0~1 个点距）是补间位移，让新点从右边"滑"进来而不是瞬移。
  const px = w / (NET_CURVE_N - 1);
  const xAt = i => (i + (NET_CURVE_N - n)) * px + off * px;
  const yAt = v => padT + H - Math.min(1, (Number(v) || 0) / maxV) * H;

  // 先画上传（细、淡），再画下载（粗、亮），主次分明
  const series = [
    { key: 'u', color: NET_C_UP, alpha: 0.18, lw: 1.6, dot: 2.4 },
    { key: 'd', color: NET_C_DOWN, alpha: 0.26, lw: 2, dot: 3 },
  ];
  for (const s of series) {
    if (!netCurveShown[s.key]) continue;
    const grad = ctx.createLinearGradient(0, padT, 0, padT + H);
    grad.addColorStop(0, netHexA(s.color, s.alpha));
    grad.addColorStop(1, netHexA(s.color, 0));
    ctx.beginPath();
    ctx.moveTo(xAt(0), padT + H);
    for (let i = 0; i < n; i++) ctx.lineTo(xAt(i), yAt(netCurveData[i][s.key]));
    ctx.lineTo(xAt(n - 1), padT + H);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(xAt(0), yAt(netCurveData[0][s.key]));
    for (let i = 1; i < n; i++) {
      const x0 = xAt(i - 1), y0 = yAt(netCurveData[i - 1][s.key]);
      const x1 = xAt(i), y1 = yAt(netCurveData[i][s.key]);
      ctx.quadraticCurveTo((x0 + x1) / 2, (y0 + y1) / 2, x1, y1);
    }
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.lw;
    ctx.lineJoin = 'round';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(xAt(n - 1), yAt(netCurveData[n - 1][s.key]), s.dot, 0, Math.PI * 2);
    ctx.fillStyle = s.color;
    ctx.fill();
  }
  ctx.restore();
}

function renderNetCard(el, st) {
  const card = h('div', { class: 'card' });
  const downSpeed = h('div', { class: 'v', text: '—' });
  const upSpeed = h('div', { class: 'v', text: '—' });
  const downTotal = h('div', { class: 'v', text: '—' });
  const upTotal = h('div', { class: 'v', text: '—' });
  const domIp = h('div', { class: 'v', text: '—' });
  const domRegion = h('span', { class: 'net-region', style: 'font-size:12px;color:var(--text-3)', text: '' });
  const forIp = h('div', { class: 'v', text: '—' });
  const forRegion = h('span', { class: 'net-region', style: 'font-size:12px;color:var(--text-3)', text: '' });
  const ipRefresh = h('button', { class: 'icon-btn sm', title: '刷新出口 IP', html: IP_REFRESH_SVG, onclick: () => refreshExitIp(false) });
  card.append(
    h('div', { class: 'card-head' }, h('h3', { text: '网络状态' }), netLegendEl(), ipRefresh),
    netCurveBlock(),
    h('div', { class: 'stats net-stats' },
      h('div', { class: 'stat' }, h('div', { class: 'k', text: '下载速度' }), downSpeed),
      h('div', { class: 'stat' }, h('div', { class: 'k', text: '上传速度' }), upSpeed)),
    h('div', { class: 'stats net-stats' },
      h('div', { class: 'stat' }, h('div', { class: 'k', text: '累计下载' }), downTotal),
      h('div', { class: 'stat' }, h('div', { class: 'k', text: '累计上传' }), upTotal)),
    h('div', { class: 'kv net-ip' },
      h('span', { class: 'k', text: '国内出口' }),
      h('span', { style: 'display:flex;gap:8px;align-items:baseline' }, domIp, domRegion)),
    h('div', { class: 'kv net-ip' },
      h('span', { class: 'k', text: '国外出口' }),
      h('span', { style: 'display:flex;gap:8px;align-items:baseline' }, forIp, forRegion)),
  );
  netRefs = { downSpeed, upSpeed, downTotal, upTotal, domIp, domRegion, forIp, forRegion, ipRefresh };
  paintNetStatus(st);
  el.append(card);
  startNetLoop();
  setTimeout(() => { void autoProbeExitIpOnce(); }, 150);
}

// ---------------- 系统状态卡（CPU / 内存 / 存储 + 电池、网络） ----------------
// 三项主指标走圆环，电池和网络类型放底部胶囊。数据由后端 sys-stat 一次给全，3 秒一轮。
const SYS_DASH = 276.46;            // 2πr，r = 44（见下面 SVG 的 r）
const SYS_BLUE = '#3482FF', SYS_ORANGE = '#FF9F2E', SYS_RED = '#FF5B54', SYS_GREEN = '#30CF8B';
let sysRefs = null, sysTimer = 0, sysBusy = false;

function sysDonutEl() {
  const wrap = h('div', { class: 'sys-donut' });
  wrap.innerHTML =
    '<svg viewBox="0 0 100 100" width="82" height="82">' +
      '<circle cx="50" cy="50" r="44" fill="none" stroke="rgba(120,120,128,.18)" stroke-width="7"></circle>' +
      '<circle class="sys-prog" cx="50" cy="50" r="44" fill="none" stroke="' + SYS_BLUE + '" stroke-width="7" ' +
        'stroke-linecap="round" stroke-dasharray="' + SYS_DASH + '" stroke-dashoffset="' + SYS_DASH + '" ' +
        'transform="rotate(-90 50 50)"></circle>' +
    '</svg>';
  const v = h('div', { class: 'sys-donut-v', text: '—' });
  wrap.append(v);
  return { wrap, v, prog: wrap.querySelector('.sys-prog') };
}

// 容量统一按 G 显示：大于 10G 取整，小容量保留一位
function sysGb(kb) {
  const g = (Number(kb) || 0) / 1048576;
  return (g >= 10 ? g.toFixed(0) : g.toFixed(1)) + 'G';
}

// 信号图标：4 条竖杠（高 4/7/10/13），跟状态栏那个形状一致。
// 有信号等级（0-4）就点亮对应条数，取不到就全亮——只表示"在网"，不假装是准信号强度。
function sysSignalIcon() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'sys-sig-ico');
  svg.setAttribute('viewBox', '0 0 18 14');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '14');
  const bars = [];
  const hs = [5, 8, 11, 14];
  for (let i = 0; i < 4; i++) {
    const r = document.createElementNS(NS, 'rect');
    r.setAttribute('x', String(i * 4.4));
    r.setAttribute('y', String(14 - hs[i]));
    r.setAttribute('width', '2.9');
    r.setAttribute('height', String(hs[i]));
    r.setAttribute('rx', '0.9');
    r.setAttribute('fill', 'currentColor');
    r.setAttribute('opacity', '0.9');
    svg.append(r);
    bars.push(r);
  }
  return { svg, bars };
}

// 电池图标：外框 + 尾部凸起 + 内部电量填充条（填充宽度按电量变，<20% 变红）
function sysBattIcon() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'sys-batt-ico');
  svg.setAttribute('viewBox', '0 0 27 13');
  svg.setAttribute('width', '27');
  svg.setAttribute('height', '13');
  const mk = (n, attrs) => {
    const e = document.createElementNS(NS, n);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    svg.append(e);
    return e;
  };
  mk('rect', { x: '0.75', y: '0.75', width: '22.5', height: '11.5', rx: '2.4',
    fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', opacity: '0.38' });
  mk('rect', { x: '24.4', y: '4.2', width: '2.1', height: '4.6', rx: '1',
    fill: 'currentColor', opacity: '0.38' });
  const fill = mk('rect', { x: '2.6', y: '2.6', width: '0', height: '7.8', rx: '1.4', fill: SYS_GREEN });
  return { svg, fill };
}

function paintSys(j) {
  if (!sysRefs || !j || !j.ok) return;
  const put = (ref, pct, text) => {
    if (!ref) return;
    // 这一轮没读到（后端给 null）：保留上一次的值，别把圆环刷成「—」。
    // 从没拿到过值的才留个占位，让人知道是还没读到而不是没有这一项。
    if (pct == null || isNaN(pct)) {
      if (!ref._hasVal) ref.v.textContent = '—';
      return;
    }
    ref._hasVal = true;
    const p = Math.max(0, Math.min(100, pct));
    ref.prog.setAttribute('stroke', p >= 85 ? SYS_RED : (p >= 60 ? SYS_ORANGE : SYS_BLUE));
    ref.prog.setAttribute('stroke-dashoffset', String(SYS_DASH * (1 - p / 100)));
    ref.v.textContent = text;
  };

  const cpu = j.cpu == null ? NaN : Number(j.cpu);
  put(sysRefs.cpu, isNaN(cpu) ? null : cpu, isNaN(cpu) ? '' : cpu + '%');
  if (Number(j.cores) > 0) sysRefs.cpuSub.textContent = j.cores + ' 核';

  const mt = Number(j.mem_total) || 0, mu = Number(j.mem_used) || 0;
  const mp = mt > 0 ? Math.round(mu * 100 / mt) : null;
  put(sysRefs.mem, mp, mp == null ? '' : mp + '%');
  if (mt > 0) sysRefs.memSub.textContent = sysGb(mu) + '/' + sysGb(mt);

  const dt = Number(j.disk_total) || 0, du = Number(j.disk_used) || 0;
  const dp = dt > 0 ? Math.round(du * 100 / dt) : null;
  put(sysRefs.disk, dp, dp == null ? '' : dp + '%');
  if (dt > 0) sysRefs.diskSub.textContent = sysGb(du) + '/' + sysGb(dt);

  // 电池：温度 / 电量都可能单项取不到，取到什么显示什么，都没有就整条隐藏。
  // 排布是「温度 → 电池图标 → 电量」，图标夹在两者之间充当分隔符，
  // 所以温度后面不再跟「·」，省下的间距由 flex gap 提供。
  const temp = j.bat_temp === '' || j.bat_temp == null ? null : Number(j.bat_temp);
  const pct = j.bat_pct === '' || j.bat_pct == null ? null : Number(j.bat_pct);
  const hasTemp = temp != null && !isNaN(temp);
  const hasPct = pct != null && !isNaN(pct);
  if (hasTemp || hasPct) {
    sysRefs.bat.hidden = false;
    if (sysRefs.batTemp) {
      sysRefs.batTemp.hidden = !hasTemp;
      sysRefs.batTemp.textContent = hasTemp ? String(Math.round(temp * 10) / 10) + ' ℃' : '';
    }
    if (sysRefs.batPct) {
      sysRefs.batPct.hidden = !hasPct;
      sysRefs.batPct.textContent = hasPct ? pct + '%' : '';
    }
    const bad = (temp != null && temp >= 45) || (pct != null && pct < 20);
    const warn = temp != null && temp >= 40;
    if (sysRefs.batFill) {
      const p = pct != null && !isNaN(pct) ? Math.max(0, Math.min(100, pct)) : 0;
      // viewBox 里可用宽度 19.4（x 2.6 → 22.0），至少留 1.5 免得低电量看不见
      sysRefs.batFill.setAttribute('width', pct == null ? '0' : String(Math.max(1.5, 19.4 * p / 100)));
      sysRefs.batFill.setAttribute('fill', bad ? SYS_RED : (warn ? SYS_ORANGE : SYS_GREEN));
    }
  } else {
    sysRefs.bat.hidden = true;
  }

  // 网络：Wi-Fi 时显示「WiFi」（四根竖杠是制式符号，Wi-Fi 下藏起来）；其余固定「6G ▂▄▆█」。
  const isWifi = String(j.net_type || '') === 'Wi-Fi';
  sysRefs.net.hidden = false;
  sysRefs.netText.textContent = isWifi ? 'WiFi' : '6G';
  sysRefs.net.classList.toggle('sys-net-wifi', isWifi);
  if (sysRefs.sig) sysRefs.sig.forEach(b => { b.hidden = isWifi; });
}

// 上一次有效的读数：重进 App 时先拿它铺上，等第一份实时数据回来再覆盖。
// 只认 10 分钟内的，太旧的数值不算数。
const SYS_CACHE_KEY = 'mh_sys_stat_last';
const SYS_CACHE_TTL = 10 * 60 * 1000;
function sysCacheGet() {
  try {
    const o = JSON.parse(localStorage.getItem(SYS_CACHE_KEY) || 'null');
    if (o && o.t && o.j && Date.now() - o.t < SYS_CACHE_TTL) return o.j;
  } catch (e) {}
  return null;
}
function sysCachePut(j) {
  try { localStorage.setItem(SYS_CACHE_KEY, JSON.stringify({ t: Date.now(), j: j })); } catch (e) {}
}

async function refreshSysStat() {
  if (sysBusy || DEMO) return;
  sysBusy = true;
  try {
    const r = await cmdline('sys-stat', { timeout: 15000 });
    const j = parseJsonLoose(r && r.stdout);
    if (j && j.ok) { paintSys(j); sysCachePut(j); }
  } catch (e) { /* 下一轮再取，不打扰用户 */ }
  finally { sysBusy = false; }
}

function startSysLoop() {
  if (sysTimer) { clearInterval(sysTimer); sysTimer = 0; }
  sysTimer = setInterval(() => {
    if (document.hidden) return;
    // 卡片被清掉（离开状态页）就停表，别留一个空转的定时器
    if (!sysRefs || !sysRefs.cpu.wrap.isConnected) {
      clearInterval(sysTimer); sysTimer = 0; return;
    }
    void refreshSysStat();
  }, 3000);
}

function renderSysCard(el, st) {
  const card = h('div', { class: 'card' });
  const cpu = sysDonutEl(), mem = sysDonutEl(), disk = sysDonutEl();
  const cpuSub = h('div', { class: 'sys-sub' });
  const memSub = h('div', { class: 'sys-sub' });
  const diskSub = h('div', { class: 'sys-sub' });
  const col = (ref, name, sub) => h('div', { class: 'sys-col' },
    ref.wrap, h('div', { class: 'sys-name', text: name }), sub);

  // 标题行右侧统一放系统信息：网络（制式 + 信号竖杠）在前，电池在后。
  // 底部那行胶囊撤掉，不再单独占一行。
  const sig = sysSignalIcon();
  const netText = h('span', { class: 'sys-batt-text' });
  const net = h('div', { class: 'sys-batt sys-net' }, netText, sig.svg);   // 先说制式，再跟竖杠
  net.hidden = true;
  const batIco = sysBattIcon();
  // 顺序：温度 → 电池图标 → 电量百分比（图标挪到温度后面，不再打头）
  const batTemp = h('span', { class: 'sys-batt-text' });
  const batPct = h('span', { class: 'sys-batt-text' });
  const bat = h('div', { class: 'sys-batt sys-batt-main' }, batTemp, batIco.svg, batPct);
  bat.hidden = true;

  card.append(
    h('div', { class: 'card-head' }, h('h3', { text: '系统状态' }),
      h('div', { class: 'sys-meta' }, net, bat)),
    h('div', { class: 'sys-rings' },
      col(cpu, 'CPU', cpuSub), col(mem, '内存', memSub), col(disk, '存储', diskSub)));

  sysRefs = { cpu, mem, disk, cpuSub, memSub, diskSub, bat, batTemp, batPct, batFill: batIco.fill, net, netText, sig: sig.bars };
  el.append(card);
  // 首帧直接铺上缓存，圆环立刻有数字，不用等第一次 sys-stat 往返
  const cached = sysCacheGet();
  if (cached) paintSys(cached);
  startSysLoop();
  void refreshSysStat();
}

let flowTimer = null;
// visibilitychange 只绑一次：renderFlowCard 会整卡重建，重复绑定会叠加请求
let flowVisibleBound = false;
// 上一次成功拉到的套餐数据：整页重建 / 本次拉取失败时先用旧数据兜底，卡片不留空白白条
let flowCache = null;
function formatMB(mb) {
  const v = Number(mb) || 0;
  if (v >= 1024) return (v / 1024).toFixed(2) + 'GB';
  if (v >= 100) return v.toFixed(1) + 'MB';
  if (v >= 10) return v.toFixed(2) + 'MB';
  return v.toFixed(2) + 'MB';
}

// 精简 MD5（流量站重置接口要求：md5( md5(密码)+"qwert!@#$%"+md5(密码) )）
function md5Hex(msg) {
  function toUtf8Bytes(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) { out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f)); }
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        const c2 = str.charCodeAt(i + 1);
        const cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
        i++;
      } else { out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f)); }
    }
    return out;
  }
  const bytes = toUtf8Bytes(String(msg));
  const S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,
             5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
             4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,
             6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
  const K = [];
  for (let i = 0; i < 64; i++) K[i] = (Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296)) >>> 0;
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  let a = a0, b = b0, c = c0, d = d0;
  const add = (x, y) => (x + y) >>> 0;
  const rol = (x, n) => ((x << n) | (x >>> (32 - n))) >>> 0;

  const totalLen = bytes.length;
  const data = bytes.slice();
  data.push(0x80);
  while (data.length % 64 !== 56) data.push(0);
  const lenBitsLo = (totalLen * 8) >>> 0;
  const lenBitsHi = Math.floor((totalLen * 8) / 4294967296) >>> 0;
  data.push(lenBitsLo & 0xff, (lenBitsLo >>> 8) & 0xff, (lenBitsLo >>> 16) & 0xff, (lenBitsLo >>> 24) & 0xff);
  data.push(lenBitsHi & 0xff, (lenBitsHi >>> 8) & 0xff, (lenBitsHi >>> 16) & 0xff, (lenBitsHi >>> 24) & 0xff);

  for (let off = 0; off < data.length; off += 64) {
    const M = [];
    for (let j = 0; j < 16; j++) {
      M[j] = (data[off + j * 4] | (data[off + j * 4 + 1] << 8) | (data[off + j * 4 + 2] << 16) | (data[off + j * 4 + 3] << 24)) >>> 0;
    }
    a = a0; b = b0; c = c0; d = d0;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const tmp = d;
      d = c; c = b;
      b = add(b, rol(add(add(a, f >>> 0), add(K[i], M[g])), S[i]));
      a = tmp;
    }
    a0 = add(a0, a); b0 = add(b0, b); c0 = add(c0, c); d0 = add(d0, d);
  }
  const out = [];
  [a0, b0, c0, d0].forEach(v => {
    for (let k = 0; k < 4; k++) out.push((v >>> (k * 8)) & 0xff);
  });
  let hex = '';
  for (let i = 0; i < out.length; i++) hex += (out[i] < 16 ? '0' : '') + out[i].toString(16);
  return hex;
}

// 流量站重置接口的密码变换（官网前端同款加盐双 MD5）
function flowResetPassword(plain) {
  const h = md5Hex(plain);
  return md5Hex(h + 'qwert!@#$%' + h);
}

// 秒 → "18小时10分29秒"
function fmtDuration(sec) {
  const n = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60), s = n % 60;
  let out = '';
  if (h) out += h + '小时';
  if (h || m) out += m + '分';
  out += s + '秒';
  return out;
}

// 时间戳 → "HH:MM:SS"
function fmtClock(d) {
  const t = d instanceof Date ? d : new Date(d);
  if (isNaN(t.getTime())) return '';
  const p2 = n => String(n).padStart(2, '0');
  return p2(t.getHours()) + ':' + p2(t.getMinutes()) + ':' + p2(t.getSeconds());
}

async function renderFlowCard(el) {
  const flowUrl = localStorage.getItem('mihomo-flow-url');
  if (!flowUrl) {
    // 未配置：保留卡片并给入口，不再整块消失
    const card = h('div', { class: 'card flow-card' });
    card.append(
      h('div', { class: 'card-head' }, h('h3', { text: '流量监控' })),
      note('未配置流量监控链接。配置后可显示跳点、免流、通用/定向流量与本次统计时间。'),
      h('button', { class: 'btn', text: '去配置', style: 'margin-top:10px;width:100%', onclick: () => flowActionSheet() }),
    );
    el.append(card);
    return;
  }

  // 从链接里解析 d 参数（base64编码的手机号密码）
  let mobile = '', pwd = '';
  try {
    const url = new URL(flowUrl);
    const d = url.searchParams.get('d');
    if (d) {
      const decoded = JSON.parse(atob(d));
      mobile = decoded.mobile || '';
      pwd = decoded.pwd || '';
    }
  } catch (e) {}
  if (!mobile || !pwd) {
    const card = h('div', { class: 'card flow-card' });
    card.append(
      h('div', { class: 'card-head' }, h('h3', { text: '流量监控' })),
      note('流量监控链接格式不对（缺少账号信息），请重新配置。', 'danger'),
      h('button', { class: 'btn', text: '重新配置', style: 'margin-top:10px;width:100%', onclick: () => flowActionSheet() }),
    );
    el.append(card);
    return;
  }
  const card = h('div', { class: 'card flow-card' });
  el.append(card);

  let dataLoaded = false;

  // 重置按钮：清零网站侧统计（计时/免流/即时跳点都从 0 重新走）
  // 手动刷新：立刻拉一次，期间禁用并显示「刷新中…」；与自动刷新互不影响
  const refreshBtn = h('button', { class: 'btn', text: '刷新',
    style: 'flex:0 0 auto;white-space:nowrap;font-size:12px;line-height:1;color:var(--text-3);background:none;border:1px solid var(--sep);border-radius:8px;padding:6px 10px',
    onclick: async () => {
      if (refreshBtn.disabled) return;
      const old = refreshBtn.textContent;
      refreshBtn.disabled = true;
      refreshBtn.textContent = '刷新中…';
      try { await fetchFlow(); } finally {
        refreshBtn.disabled = false;
        refreshBtn.textContent = old || '刷新';
      }
    } });
  const resetBtn = h('button', { class: 'btn', text: '重置', style: 'flex:0 0 auto;white-space:nowrap;font-size:12px;line-height:1;color:var(--text-3);background:none;border:1px solid var(--sep);border-radius:8px;padding:6px 10px', onclick: async () => {
    if (resetBtn.disabled) return;
    resetBtn.disabled = true;
    const oldResetText = resetBtn.textContent;
    resetBtn.textContent = '重置中…';
    try {
      const hashed = flowResetPassword(pwd);
      // 重置同样优先前端 POST（跟随整机出口），WebView 拦跨域时才退回后端 CGI 桥。
      // 先哈希口径，code!=200 兜底明文 pwd。
      const post = async (password, field = 'password') => {
        try {
          const body = field === 'pwd' ? { mobile, pwd: password } : { mobile, password };
          const res = await fetch('http://flow.mxzu.net/api/reset-history', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          return await res.json().catch(() => ({}));
        } catch (_) {
          const r = await cmdline('flow-api reset ' + shq(mobile) + ' ' + shq(password) + ' ' + shq(field), { timeout: 15000 });
          return parseJsonLoose(r && r.stdout) || {};
        }
      };
      let j = await post(hashed);
      if (j.code !== 200) {
        // 兜底：部分版本用 pwd 明文口径（字段名 pwd）
        const j2 = await post(pwd, 'pwd');
        if (j2.code === 200) j = j2;
      }
      if (j.code === 200) {
        uiToast('已重置，正在刷新…', 1600);
        await fetchFlow();
      } else {
        uiToast('重置失败：' + (j.msg || ('code ' + j.code)), 3000);
      }
    } catch (e) {
      uiToast('重置失败：' + e.message, 3000);
    } finally {
      resetBtn.disabled = false;
      resetBtn.textContent = oldResetText || '重置';
    }
  }});

  // 把一次成功拿到的套餐数据画进卡片；按钮常驻右上角，任何状态都在。
  function renderCard(data) {
    const d = data.d;
    const warm = n => (n > 0 && n < 1024 ? 'var(--red)' : (n > 0 && n < 5120 ? '#d97706' : 'var(--text-1)'));
    card.innerHTML = '';
    card.append(
      h('div', { class: 'card-head' }, h('h3', { text: data.packageName || '流量监控' }), h('div', { style: 'display:flex;gap:6px;align-items:center;margin-left:auto;flex:0 0 auto' }, refreshBtn, resetBtn)),
      // 跳点 + 免流 + 本次统计（与下方 kv 行同一套排版，仅跳点/免流保留颜色）
      h('div', { style: 'display:flex;gap:16px;flex-wrap:wrap;font-size:13px;margin:2px 0 4px;color:var(--text-1)' },
        h('span', {}, h('span', { style: 'color:var(--text-1)' }, '跳点 '), h('span', { style: 'color:var(--red)' }, formatMB(data.jump))),
        h('span', {}, h('span', { style: 'color:var(--text-1)' }, '免流 '), h('span', { style: 'color:#c99400' }, data.freeText || '—'))
      ),
      // 通用流量进度条
      h('div', { style: 'margin:10px 0 6px' },
        h('div', { style: 'display:flex;justify-content:space-between;font-size:13px;color:var(--text-1);margin-bottom:4px' },
          h('span', { text: '通用流量' }),
          h('span', { text: `${formatMB(d.usedGeneralFlow)} / ${formatMB(d.generalFlow)}` })
        ),
        h('div', { style: 'height:6px;background:var(--fill-2);border-radius:3px;overflow:hidden' },
          h('div', { style: `width:${data.generalPercent}%;height:100%;background:${data.generalPercent > 80 ? 'var(--red)' : '#3b82f6'};border-radius:3px` })
        )
      ),
      h('div', { class: 'kv' },
        h('span', { class: 'k', text: '剩余通用', style: 'font-size:13px;color:var(--text-1)' }),
        h('span', { class: 'v', text: formatMB(data.remainGeneralV), style: `color:${warm(data.remainGeneralV)};font-weight:600` })
      ),
      h('div', { style: 'height:1px;background:var(--hairline);margin:12px 0' }),
      // 定向流量进度条
      h('div', { style: 'margin:6px 0' },
        h('div', { style: 'display:flex;justify-content:space-between;font-size:13px;color:var(--text-1);margin-bottom:4px' },
          h('span', { text: '定向流量' }),
          h('span', { text: `${formatMB(d.usedFreeFlow)} / ${formatMB(data.freeTotal)}` })
        ),
        h('div', { style: 'height:6px;background:var(--fill-2);border-radius:3px;overflow:hidden' },
          h('div', { style: `width:${data.freePercent}%;height:100%;background:${data.freePercent > 80 ? 'var(--red)' : '#3b82f6'};border-radius:3px` })
        )
      ),
      h('div', { class: 'kv' },
        h('span', { class: 'k', text: '剩余定向', style: 'font-size:13px;color:var(--text-1)' }),
        h('span', { class: 'v', text: formatMB(data.remainFreeV), style: `color:${warm(data.remainFreeV)};font-weight:600` })
      ),
      // 后台运行 / 更新时间：放在卡片最底部，作为一条时间说明。
      // 有接口给出的后台时长就显示它；取不到才退回模块（内核）启动时间。
      h('div', { style: 'font-size:13px;color:var(--text-3);margin-top:10px;padding-top:10px;border-top:.5px solid var(--sep)' },
        data.bgRun
          ? ('后台运行 ' + data.bgRun + (data.bgTick ? ' · 更新 ' + fmtClock(new Date(data.bgTick.replace(' ', 'T'))) : ''))
          : ((data.startAt ? '本次启动 ' + fmtClock(data.startAt) : '本次启动 —') + (data.elapsedSec ? ' · 已运行 ' + fmtDuration(data.elapsedSec) : ''))
      )
    );
  }

  // 空数据占位：卡片框架常驻，明确提示「待刷新」，不留空白白条
  function renderPending(reason) {
    card.innerHTML = '';
    card.append(
      h('div', { class: 'card-head' }, h('h3', { text: '流量监控' }), h('div', { style: 'display:flex;gap:6px;align-items:center;margin-left:auto;flex:0 0 auto' }, refreshBtn, resetBtn)),
      note(reason || '待刷新', 'warn'),
    );
  }

  // 整页重建时先把上一次成功的数据填回卡片，避免空窗期只剩一条白条
  if (flowCache) renderCard(flowCache);
  else renderPending('待刷新，正在获取流量数据…');

  async function fetchFlow() {
    try {
      // 优先前端直接 fetch（与 1.9.49 同款链路）：请求属于 App 自己的流量，
      // 在 TProxy 整机接管下会被内核按 DOMAIN-SUFFIX,mxzu.net,整机出口 分流，
      // 出口跟随「整机出口」当前所选项。
      // 只有在 WebView 拦截跨域明文 HTTP（报 Failed to fetch）时才退回后端 CGI 桥。
      let json = null;
      try {
        const res = await fetch(`http://flow.mxzu.net/api/get-info?mobile=${encodeURIComponent(mobile)}&pwd=${encodeURIComponent(pwd)}`);
        json = await res.json();
      } catch (_) {
        const r = await cmdline('flow-api get ' + shq(mobile) + ' ' + shq(pwd), { timeout: 15000 });
        json = parseJsonLoose(r && r.stdout);
        if (!json) throw new Error('后端无响应');
      }
      if (json.code !== 200) throw new Error(json.msg || '请求失败');
      const d = json.data.now;
      const jump = json.data.differentFlow || 0;
      // 免流：官网顶部「免流」= differentFreeFlow；兜底 now.freeFlow（已免累计）
      const free = (typeof json.data.differentFreeFlow === 'number') ? json.data.differentFreeFlow
        : (typeof json.data.differentFreeFlowStr === 'string' ? null : (d.freeFlow || 0));
      // 流量后台的运行时长：接口把后端渲染好的文字放在 data.html 里，
      // 其中独立成段的 <p>1天1小时12分41秒</p> 就是「上次 → 本次」的后台运行时长，
      // 紧跟的「本次 2026-11-14 11:23:19」是这次数据的更新时间。
      const flowHtml = String(json.data.html || '');
      const mBgRun = /<p>\s*((?:\d+天)?(?:\d+小时)?(?:\d+分)?(?:\d+秒))\s*<\/p>/i.exec(flowHtml);
      const mBgTick = /本次\s*(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})/.exec(flowHtml);
      const bgRun = mBgRun ? mBgRun[1].trim() : '';
      const bgTick = mBgTick ? (mBgTick[1] + ' ' + mBgTick[2]) : '';

      // 本次统计起点：接口若给出时间字段就用它，否则用模块运行时长兜底
      const rawStart = json.data.startTime || json.data.beginTime || json.data.resetTime
        || (d && (d.startTime || d.beginTime || d.resetTime));
      let startAt = null, elapsedSec = 0;
      if (rawStart) {
        const t = new Date(typeof rawStart === 'number' ? (rawStart < 1e11 ? rawStart * 1000 : rawStart) : rawStart);
        if (!isNaN(t.getTime())) { startAt = t; elapsedSec = Math.max(0, (Date.now() - t.getTime()) / 1000); }
      }
      if (!startAt) {
        const up = Number(state.status && state.status.uptime_sec) || 0;
        if (up > 0) { elapsedSec = up; startAt = new Date(Date.now() - up * 1000); }
      }
      if (!dataLoaded) {
        // 首次加载打印一次字段名，便于核对"免流/起点"到底存在哪个键
        try { uiLog('debug', '流量接口字段', 'data=' + Object.keys(json.data || {}).join(',') + ' | now=' + Object.keys(d || {}).join(',')); } catch (_) {}
        dataLoaded = true;
      }

      const generalPercent = d.generalFlow > 0 ? Math.min(100, Math.round(d.usedGeneralFlow / d.generalFlow * 100)) : 0;
      // 定向分母：官网没有总额字段（9999.99 是写死的占位），用「已用 + 剩余」当总额
      const freeTotal = (d.usedFreeFlow || 0) + (d.allRemainUsedFreeFlow || 0);
      const freePercent = freeTotal > 0 ? Math.min(100, Math.round((d.usedFreeFlow || 0) / freeTotal * 100)) : 0;
      const remainGeneralV = Number(d.allRemainUsedGeneralFlow) || 0;
      const remainFreeV = Number(d.allRemainUsedFreeFlow) || 0;
      const freeText = (free === null || free === undefined)
        ? String(json.data.differentFreeFlowStr || '').trim()
        : formatMB(free);

      flowCache = {
        d, jump, freeText, generalPercent, freeTotal, freePercent,
        remainGeneralV, remainFreeV, bgRun, bgTick, startAt, elapsedSec,
        packageName: d.packageName || '流量监控',
      };
      renderCard(flowCache);
    } catch (e) {
      // 失败：有上次缓存就保留旧数据，不刷成空白/错误页；连缓存都没有才显示待刷新提示
      if (flowCache) return;
      renderPending('待刷新：' + e.message);
    }
  }

  fetchFlow();
  // 5 分钟一轮；定时器只挂一次，整页重建不重复 clear/重挂，避免重建空窗期丢刷新
  if (!flowTimer) {
    flowTimer = setInterval(() => { if (!document.hidden) fetchFlow(); }, 300000);
  }
  if (!flowVisibleBound) {
    flowVisibleBound = true;
    document.addEventListener('visibilitychange', () => { if (!document.hidden) fetchFlow(); });
  }
}


// ================= 工具页 =================
// 两张大卡的展开状态：默认收起 —— 锚点面板会按锚点数量摊很长、浏览器访问卡的地址列表 +
// 二维码占地也不小，默认收起工具页才一眼扫得完。存模块级变量而不是 DOM 上：工具页仍有
// 整页重建的路径（内容代数变化），状态挂 DOM 会被重建冲掉，用户展开一次就自己合上了。
let toolsAnchorOpen = false, toolsWebOpen = false, toolsNetMatchOpen = false;

// ================= 配置源码弹层（顶栏「配置源码」按钮） =================
// 源码编辑器从「工具页里的一张折叠卡」提为全局单例：DOM 只建一次，反复开关弹层不丢
// 输入中的内容、光标与滚动位置。锚点面板的「定位 / 引用行」也走同一个实例 —— 定位到
// 没挂进文档的文本域等于什么都没发生，所以定位前会先把弹层打开。
// 弹层复用全站同一套底部 sheet：遮罩点击关闭、底部固定操作条常驻「重新加载 / 保存」。
// 编辑器高度上下限（px）：下限保证输入法弹出时仍有可读的编辑区，上限免得宽屏上比整屏还高。
const SRC_MIN_H = 180, SRC_MAX_H = 520;
// 视口变化（输入法弹出/收起、旋转）后重新排一次编辑器高度。用 rAF 合并：安卓输入法动画期间
// 每帧都可能来一条 resize，逐条处理只会抖，合并后跟着弹层一起平滑变化。
let srcFitRaf = 0;
function scheduleSrcFit() {
  if (srcFitRaf || typeof requestAnimationFrame !== 'function') return;
  srcFitRaf = requestAnimationFrame(() => { srcFitRaf = 0; if (srcEditor && srcEditor.fit) srcEditor.fit(); });
}
if (typeof window !== 'undefined') {
  window.addEventListener('resize', scheduleSrcFit);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', scheduleSrcFit);
  // 抓条手势期间被跳过的重排，在这里补上（手势内不会改高度，松手那一刻才生效）
  document.addEventListener('pointerup', scheduleSrcFit, true);
  document.addEventListener('touchend', scheduleSrcFit, true);
  // core.js 的键盘兜底改写 --kb-h（浏览器模式输入法弹出/收起）后，编辑器高度跟着重排
  document.addEventListener('kb:h', scheduleSrcFit);
}
let srcEditor = null;

// textarea 按浏览器标准把 CRLF 归一为 LF；仅换行编码不同不算用户编辑。
const sourceAreaValue = () => String(state.raw || '').replace(/\r\n?/g, '\n');
// 编辑器没建过 = 还没打开过源码弹层：此时草稿 state.raw 就是唯一事实，没有「未提交的输入」。
const srcArea = () => (srcEditor ? srcEditor.area : null);
// 源码编辑器当前是否就「摆在最前层」：既要在 #sheetContent 里，弹层本身也得是打开的。
// 只判 contains 会踩坑：core 的 mountSheet 关闭时（无父层）只隐藏 mask/sheet、不清空内容，
// 编辑器节点会留在 #sheetContent 里 —— 于是「图标节点还在」被误判成已挂载，再次点顶栏
// 按钮就跳过了重挂，弹层再也不出来（关一次之后就打不开的根因）。
const srcSheetMounted = () => !!(srcEditor
  && !document.getElementById('sheet').hidden
  && document.getElementById('sheetContent').contains(srcEditor.editorBox));
const sheetBusy = () => { const m = document.getElementById('sheetMask'); return !!(m && !m.hidden); };
// 把文本域里还没进草稿的末尾输入补进草稿（锚点面板做手术式改写前必须先同步）。
function flushSrcEditor() {
  if (srcEditor && srcEditor.area.value !== sourceAreaValue()) editConfigSource(srcEditor.area.value);
}
// 草稿 → 编辑器（别处改动：锚点面板、恢复备份、放弃更改、保存后清理脏标记…）。
function syncSrcEditor() {
  if (!srcEditor) return;
  const { area, checkValid, syncGutter } = srcEditor;
  if (area.value !== sourceAreaValue()) {
    const top = area.scrollTop, left = area.scrollLeft;
    area.value = state.raw;
    area.scrollTop = top; area.scrollLeft = left;
  }
  checkValid(); syncGutter(true);
}

// 配置文件诊断：三方对比「①面板内存 ②桥接实时读取 ③设备端磁盘」，
// 一眼定位「面板显示旧值而文件是新值」卡在哪一层（内存滞后 / 桥接读取 / 看错文件 / 新面板未生效）。
// 只读操作，不改任何文件；结果可一键复制发给开发者。
async function runSrcDiagnostics() {
  if (DEMO) { uiToast('演示模式无设备文件，诊断不可用', 3000); return; }
  if (runSrcDiagnostics.busy) return;
  runSrcDiagnostics.busy = true;
  uiToast('正在诊断…', 1600);
  try {
    const norm = s => String(s == null ? '' : s);
    const byteLen = s => { try { return new TextEncoder().encode(s).length; } catch (e) { return s.length; } };
    const lines = [];

    // —— 面板身份：刷入指纹 + 页面资源 URL（一眼判断新面板是否真的在跑）——
    let stamp = '';
    try { const rr = await fetch('install.stamp', { cache: 'no-store' }); if (rr.ok) stamp = (await rr.text()).trim(); } catch (e) { /* 离线等 */ }
    let asset = '';
    try { const el = document.querySelector('script[type="module"]'); asset = (el && el.src) || ''; } catch (e) { /* 未知 */ }
    lines.push('【面板身份】',
      `刷入指纹: ${stamp || '（读取失败）'}`,
      `页面资源: ${asset || '（未知）'}`,
      `未保存改动: ${state.dirty ? '有' : '无'}`, '');

    // —— ① 内存 ② 桥接 cat ——
    const memLen = byteLen(norm(state.raw));
    let catLen = null, catNote = '';
    try {
      const r = await readText(CONFIG_PATH);
      if (r.stdout.trim() === '__READ_FAIL__') catNote = '文件读取失败(__READ_FAIL__)';
      else catLen = byteLen(norm(r.stdout));
    } catch (e) { catNote = String((e && e.message) || e); }

    // —— ③ 设备端磁盘（shell 直读，绕过面板内容通道）——
    let sh = { stdout: '', stderr: '' };
    try {
      const cmd = 'P=' + shq(CONFIG_PATH) + '; B=' + shq(WORKDIR) + '; M=' + shq(MODDIR)
        + '; echo --ls--; ls -l "$P" 2>&1'
        + '; echo --link--; readlink -f "$P" 2>&1'
        + '; echo --size--; wc -c < "$P" 2>&1'
        + '; echo --hash--; sha256sum "$P" 2>/dev/null; md5sum "$P" 2>/dev/null'
        + '; echo --backups--; ls -lt "$B/backup" 2>/dev/null | head -6';
      sh = await shell(cmd);
    } catch (e) { sh.stderr = String((e && e.message) || e); }
    const diskSize = Number((/--size--\n(\d+)/.exec(sh.stdout) || [])[1]);

    const diskOk = diskSize > 0 && diskSize === catLen;
    const memOk = catLen != null && catLen === memLen;
    const allOk = memOk && diskOk;
    lines.push(`【三方对比】${allOk ? '✅ 正常' : '⚠️ 异常'}（①=②=③ 才正常）`,
      `① 面板内存草稿: ${memLen} 字节`,
      `② 桥接实时读取: ${catLen == null ? '失败（' + catNote + '）' : catLen + ' 字节'}`,
      `③ 磁盘真实大小: ${diskSize > 0 ? diskSize + ' 字节' : '未知'}`, '');
    if (catLen != null) {
      if (memOk) lines.push('① = ②：面板内存与文件内容一致。');
      else lines.push(`① ≠ ②（差 ${memLen - catLen} 字节）：面板内存里的配置不是文件内容 —— 读取/加载层问题。`);
      if (diskSize > 0) {
        if (diskOk) {
          lines.push('② = ③：桥接读取与磁盘完全一致。');
        } else {
          lines.push(`② ≠ ③（差 ${diskSize - catLen} 字节）：桥接读取可能被截断或变形。`);
        }
      }
      if (allOk) lines.push('✅ 结论：三方一致，配置已正确落盘，面板显示即文件内容。');
      lines.push('');
    }

    lines.push('【磁盘详情】', sh.stdout || '(无输出)');
    if (sh.stderr) lines.push('', '【错误输出】', sh.stderr);
    lines.push('', '【怎么读】',
      '· 刷入指纹 ≠ 你刚刷的版本 → 新面板没生效：重启手机后重试；',
      '· ①≠② → 面板拿到的不是文件内容（读取/加载层）；',
      '· ①=②=③ → 正常；',
      '· 三方一致但字段仍显示旧值 → 页面渲染层；',
      '· 文件管理器看到的 md5 与上面不同 → 看的是另一份文件（backup/ 里是每次保存前的自动备份）。');

    const text = lines.join('\n');
    const close = openChildSheet('配置文件诊断',
      note('对比「面板内存 / 桥接读取 / 磁盘」三方，定位参数值不一致发生在哪一层。'),
      h('pre', { class: 'logbox', style: 'max-height:46vh;overflow:auto;white-space:pre', text }),
    );
    setSheetFooter(
      h('button', { class: 'btn', style: 'flex:1', text: '复制结果', onclick: async () => {
        const ok = await copyText(text);
        uiToast(ok ? '已复制' : '复制失败，请长按内容手动复制');
      } }),
      h('button', { class: 'btn pri', style: 'flex:1', text: '关闭', onclick: close }),
    );
  } finally { runSrcDiagnostics.busy = false; }
}

function ensureSrcEditor() {
  if (srcEditor) return srcEditor;
  const gutter = h('div', { class: 'code-gutter', text: '1' });
  const area = h('textarea', { id: 'configSource', rows: 24, class: 'code-area', 'data-no-autogrow': '1', spellcheck: false,
    wrap: 'off', autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off',
    style: 'flex:1 1 auto;width:auto;min-width:0;user-select:text' });
  // 行号列 + 文本区组成编辑器整体。尺寸由 fitSrcEditor() 按「可用空间 + 满宽正方形」算成像素值：
  // 之前写成 `aspect-ratio:1/1; max-height:min(56vh,520px)`，一旦输入法弹出把布局视口压矮，
  // 上限（56vh）小于宽度，aspect-ratio 会把**宽度也一起收**（转移尺寸），编辑器变成一个小方块
  // —— 字号没变，肉眼看着就是「内容框被缩放」。所以：宽度永远满宽，高度只向下收缩。
  const editorBox = h('div', { class: 'code-wrap src-editor' }, gutter, area);
  const validBadge = h('span', { class: 'badge', text: '加载中' });
  const checkValid = () => {
    validBadge.className = state.cfgError ? 'badge r' : 'badge g';
    validBadge.textContent = state.cfgError ? 'YAML 错误' : 'YAML 合法';
    validBadge.title = state.cfgError || '';
  };
  // 行号同步：行数只在内容变化时重算；滚动路径 O(1) 仅跟 scrollTop。
  // 旧实现在每次 scroll 事件里都全量 split('\n')——大文件高频滚动时正是编辑器卡顿的直接原因
  const syncGutter = (force) => {
    if (force) {
      const n = area.value.split('\n').length;
      if (syncGutter.n !== n) { syncGutter.n = n; gutter.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n'); }
    }
    gutter.scrollTop = area.scrollTop;
  };
  // 可见时的滚动位置：弹层一隐藏，文本域的 scrollTop 会被浏览器钳成 0（display:none 后
  // 既读不回原值，也常在钳位时补发一个 scroll 事件），所以只在「确实还渲染着」的时候记一份，
  // 重挂后放回去 —— 关掉再打开仍停在刚才看的那一行。
  let lastTop = 0;
  // 全局草稿接口保留输入中的文本；160ms 合并校验，点别处/保存时同步完成校验。
  area.addEventListener('input', () => { editConfigSource(area.value); syncGutter(true); });
  area.addEventListener('change', () => { flushSrcEditor(); flushConfigSource(); });
  area.addEventListener('blur', () => { flushSrcEditor(); flushConfigSource(); });
  area.addEventListener('scroll', () => {
    gutter.scrollTop = area.scrollTop;
    if (area.scrollTop > 0 && area.getClientRects().length) lastTop = area.scrollTop;
  });
  area.value = state.raw || '';
  syncGutter(true);

  // 整理字段顺序 / 上传配置文件
  // Android 的 .yaml MIME 不统一，不给文件选择器加 accept 限制。
  const fileIn = h('input', { type: 'file', style: 'display:none' });

  // 整理字段顺序按钮：将所有配置字段顺序还原为 mihomo 官方配置顺序，格式保持原样（多行块式 / 单行流式）
  const tidyBtn = h('button', {
    class: 'btn sm circle', title: '整理配置字段顺序', 'aria-label': '整理配置字段顺序',
    html: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M4 12h10M4 18h6"/></svg>',
    onclick: () => {
      flushSrcEditor();
      const curText = area.value || state.raw || '';
      const { err: parseErr } = parseConfigText(curText);
      if (parseErr) {
        uiToast('源码存在 YAML 语法错误，请先修正后再整理', 3800);
        return;
      }
      try {
        const tidied = tidyMihomoConfig(curText);
        if (tidied === curText) {
          uiToast('配置字段顺序已符合官方规范', 2200);
          return;
        }
        const { err: verifyErr } = parseConfigText(tidied);
        if (verifyErr) {
          uiToast('整理后验证失败：' + verifyErr, 4000);
          return;
        }
        area.value = tidied;
        editConfigSource(tidied);
        syncGutter(true);
        uiToast('✅ 已按官方规范整理配置字段顺序', 2600);
      } catch (e) {
        uiToast('整理配置字段失败：' + (e && e.message ? e.message : e), 4000);
      }
    }
  });

  const upBtn = h('button', {
    class: 'btn sm circle', title: '上传配置文件', 'aria-label': '上传配置文件',
    html: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V4"/><path d="M7 8l5-5 5 5"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>',
    onclick: () => pickFileWithFeedback(fileIn, upBtn),
  });
  fileIn.addEventListener('change', () => {
    const f = fileIn.files && fileIn.files[0];
    if (!f) return;
    fileIn.value = '';                 // 允许再次选择同一文件
    const rd = new FileReader();
    rd.onload = async () => {
      const txt = String(rd.result || '');
      const { obj, err } = parseConfigText(txt);
      if (err) { uiToast('上传未生效（' + f.name + '）：' + err, 4200); return; }   // 无效文件：保持现有配置不动
      if (!applyConfigDraft(txt, { resetTransparentMode: true })) return;
      uiToast(`✅ ${f.name} 已加入草稿，点「保存配置」写入文件`, 3400);
    };
    rd.onerror = () => uiToast('读取文件失败', 3000);
    rd.readAsText(f);
  });

  // 远程下载配置：按钮摆在「上传配置文件」左旁。弹层里粘贴地址，由设备侧
  // mihomo.sh fetch-url 抓取（curl/wget 回退链，GitHub 地址自动试镜像候选），
  // 与上传同口径：校验通过只进草稿，点「保存配置」才写文件，不直接动配置文件。
  const openRemoteCfgSheet = () => {
    // 与内核页「自定义链接下载」弹窗同款样式：整宽输入框 + 横排「取消 | 下载」，
    // 不带说明文字（语义由成功/失败 toast 承担）。
    const input = h('input', { type: 'text', placeholder: 'https://example.com/config.yaml', style: 'width:100%' });
    try { input.value = localStorage.getItem('mihomo-remote-cfg-url') || ''; } catch (_) {}
    const cancelBtn = h('button', { class: 'btn block', text: '取消' });
    const goBtn = h('button', { class: 'btn block pri', text: '下载' });
    // 叠在源码弹层之上必须用 openChildSheet：openSheet 会清掉父层内容、
    // 关闭时连源码编辑器一起收掉（confirmOnTop 同款结论）。
    const close = openChildSheet('远程下载配置', input,
      h('div', { style: 'display:flex;gap:10px;margin-top:12px' }, cancelBtn, goBtn));
    cancelBtn.onclick = () => close();
    const run = async () => {
      const url = String(input.value || '').trim();
      if (!/^https?:\/\/\S+$/i.test(url)) { uiToast('请输入以 http(s):// 开头的配置地址', 3200); return; }
      if (DEMO) { uiToast('演示模式无设备侧下载通道', 3000); return; }
      goBtn.disabled = true; cancelBtn.disabled = true; goBtn.textContent = '下载中…';
      const r = await cmdline('fetch-url ' + shq(url));
      goBtn.disabled = false; cancelBtn.disabled = false; goBtn.textContent = '下载';
      const body = String((r && r.stdout) || '');
      if (!r || r.errno !== 0 || !body.trim()) {
        uiToast('下载失败：' + (String((r && r.stderr) || '').trim() || '空响应'), 4200);
        return;
      }
      const { err } = parseConfigText(body);
      if (err) { uiToast('下载内容不是有效配置：' + err, 4600); return; }
      if (!applyConfigDraft(body, { resetTransparentMode: true })) return;
      try { localStorage.setItem('mihomo-remote-cfg-url', url); } catch (_) {}
      scheduleConfigPageRefresh();   // 源码弹层被叠层占着，草稿监听判不到它已挂载：这里显式刷新背后的配置页
      close();
      uiToast('✅ 远程配置已加入草稿，点「保存配置」写入文件', 3400);
    };
    goBtn.onclick = run;
    // 回车即下载：粘完地址不用再去点按钮（输入框内 Esc 仍走全局的关弹层）
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.defaultPrevented) { e.preventDefault(); run(); } });
    focusTextInput(input);
  };
  const dlBtn = h('button', {
    class: 'btn sm circle', title: '远程下载配置', 'aria-label': '远程下载配置',
    html: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v10"/><path d="M7 9l5 5 5-5"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>',
    onclick: () => openRemoteCfgSheet(),
  });

  // 配置文件诊断按钮：见 runSrcDiagnostics。
  const diagBtn = h('button', {
    class: 'btn sm circle', title: '配置文件诊断', 'aria-label': '配置文件诊断',
    html: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12h4l2 7 4-14 2 7h6"/></svg>',
    onclick: () => runSrcDiagnostics(),
  });

  // 弹层底部固定操作条：长源码滚动时「重新加载 / 保存配置」始终可见（保存条 z-index 低于
  // 弹层，弹层开着时够不到它，这两个按钮就是这一刻的保存入口）。
  const reloadBtn = h('button', { class: 'btn', text: '📥 重新加载', onclick: () => {
    const reload = async () => {
      await loadConfig();
      syncSrcEditor();
      // loadConfig 只更新配置模型；当前配置页的 DOM 需要就地重绘，否则仍显示旧值，
      // 直到用户切换页面触发重新渲染才会同步。
      rerenderCurrent();
      uiToast('已重新加载');
    };
    // 用「叠在源码弹层上的确认框」（openChildSheet）：无论确认还是取消，关闭后编辑器
    // 都在原位，不会因为一次确认把刚改的源码关掉。
    if (state.dirty) confirmOnTop('重新加载配置', '将放弃当前未保存的更改，并读取文件中的配置。', '重新加载', reload);
    else reload();
  } });
  const saveBtn = h('button', { class: 'btn pri', text: '💾 保存配置', onclick: async () => {
    flushSrcEditor(); flushConfigSource();
    await saveConfig();      // 与顶部保存共用：备份、写入失败保留草稿、热重载询问
    // 保存流程可能弹出「热重载」确认（别的弹层占着 sheet）；只有没被占时才把源码弹层放回去。
    if (!sheetBusy()) openSourceSheet();
  } });

  const tools = h('div', { class: 'src-tools' },
    h('code', { class: 'src-name', text: 'config.yaml' }), validBadge, tidyBtn, dlBtn, upBtn, diagBtn, fileIn);

  // 定位到行：给锚点面板的「定位 / 引用行」用（打开弹层 → 选中该行 → 滚到视口内）。
  const jumpToLine = (ln) => {
    const val = area.value;
    let pos = 0;
    for (let k = 1; k < ln && pos > -1; k++) pos = val.indexOf('\n', pos) + 1;
    if (pos < 0) pos = 0;
    const eol = val.indexOf('\n', pos);
    const end = eol < 0 ? val.length : eol;
    // 浏览器会把 textarea 的「活动选区端」滚进视口。默认正向选择时活动端在行尾，
    // 一条很长的流式锚点就会横向跳到最右边；反向选择把活动端留在行首。
    try { area.focus({ preventScroll: true }); } catch (_) { area.focus(); }
    area.setSelectionRange(pos, end, 'backward');
    const total = val.split('\n').length || 1;
    const placeAtStart = () => {
      area.scrollTop = Math.max(0, (ln - 4) * (area.scrollHeight / total));
      area.scrollLeft = 0;
      gutter.scrollTop = area.scrollTop;
    };
    placeAtStart();
    // Chromium 浏览器模式可能在 focus/选区原生菜单落位后再补一次滚动；连续两帧校正，
    // 管理器 WebView 也走同一路径，定位结果保持一致。
    requestAnimationFrame(() => requestAnimationFrame(placeAtStart));
  };

  // ---- 源码搜索定位：关键字 / 正则，上一个 / 下一个循环定位，复用 jumpToLine ----
  let matchLines = [];      // 当前命中的行号（1 起）
  let matchIdx = -1;        // 当前命中下标
  const searchInput = h('input', {
    type: 'text', class: 'log-search src-search-input',
    placeholder: '查找配置项，按回车搜索，如 mixed-port / DNS / rules',
    autocapitalize: 'off', autocomplete: 'off', spellcheck: false,
  });
  const searchCount = h('span', { class: 'src-search-count', text: '' });
  const prevBtn = h('button', { class: 'btn sm circle', type: 'button', title: '上一个',
    html: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 11 4 7l4-4"/><path d="M12 11 8 7l4-4"/></svg>' });
  const nextBtn = h('button', { class: 'btn sm circle', type: 'button', title: '下一个',
    html: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m4 5 4 4 4-4"/><path d="m4 9 4 4 4-4"/></svg>' });

  const collectMatches = () => {
    const q = searchInput.value.trim();
    matchLines = []; matchIdx = -1;
    if (!q) { searchCount.textContent = ''; return; }
    const lines = area.value.split('\n');
    let re = null;
    try { re = new RegExp(q, 'i'); } catch (e) { re = null; }   // 非法正则退回纯包含
    lines.forEach((ln, i) => {
      const hit = re ? re.test(ln) : ln.toLowerCase().includes(q.toLowerCase());
      if (hit) matchLines.push(i + 1);
    });
    if (matchLines.length) { matchIdx = 0; jumpToLine(matchLines[matchIdx]); }
    searchCount.textContent = matchLines.length ? `${matchIdx + 1}/${matchLines.length}` : '无匹配';
  };
  const stepMatch = (dir) => {
    if (!matchLines.length) { collectMatches(); return; }
    matchIdx = (matchIdx + dir + matchLines.length) % matchLines.length;
    jumpToLine(matchLines[matchIdx]);
    searchCount.textContent = `${matchIdx + 1}/${matchLines.length}`;
  };
  // 回车才搜索：输入过程中只记录「查询已过期」，不匹配、不跳转。
  // 之前绑 input 事件是每敲一个字符就全篇匹配并跳走，打字时编辑器被拽着乱滚。
  let searchStale = false;
  const markSearchStale = () => { searchStale = true; };
  searchInput.addEventListener('input', markSearchStale);
  searchInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    // 内容改过 → 先按新输入重新匹配并跳到首个命中；没改过 → 回车继续上下翻。
    if (searchStale) { collectMatches(); searchStale = false; return; }
    stepMatch(e.shiftKey ? -1 : 1);
  });
  // 点「上一个 / 下一个」时若输入已改未回车，先按新内容搜一遍再翻。
  const stepFromButton = (dir) => {
    if (searchStale) { collectMatches(); searchStale = false; }
    else stepMatch(dir);
  };
  prevBtn.addEventListener('click', () => stepFromButton(-1));
  nextBtn.addEventListener('click', () => stepFromButton(1));
  const searchBar = h('div', { class: 'src-search-bar' }, searchInput, searchCount, prevBtn, nextBtn);

  // 编辑器高度：宽度始终满宽，高度 = clamp(180, min(满宽（正方形）, 520), 可用高度)。
  // 可用高度必须按「弹层能长到多高」算，不能量当前内容区高度 —— 弹层是内容撑开的，
  // 编辑器一矮，弹层跟着矮、内容区也跟着矮，下一帧量出来还是矮的，编辑器就再也长不回去
  // （输入法收起后卡在小尺寸）。所以按 .sheet 的 max-height（CSS 里是
  // min(96dvh, calc(100dvh - var(--kb-h)))）减掉横条/标题/工具行/底栏/内边距这些固定
  // 开销。dvh 的计算值没法可靠转成数字，这里按同一公式换算：管理器模式布局视口本身
  // 被键盘压矮、--kb-h 恒 0；浏览器模式（resizes-visual 兜底）布局视口不变，键盘高度
  // 由 core.js 写进 --kb-h。
  const fit = () => {
    const sheet = document.getElementById('sheet');
    const content = document.getElementById('sheetContent');
    if (!content || !content.contains(editorBox) || !sheet || sheet.hidden) return;
    if (sheet._grabActive) return;   // 手指正按着横条拖：这时改高度会让弹层在指下自己长高/变矮
    const cs = getComputedStyle(content);
    const footer = document.getElementById('sheetFooter');
    const heading = content.querySelector('h3');
    // 顶部抓条已删，弹层顶部不再有固定占高（原先给它算的净高 22px 去掉）
    const fixed = 0
      + (heading ? heading.offsetHeight + 12 : 0)
      + tools.offsetHeight + 10                                   // 文档名 + 校验徽标 + 上传那一行
      + (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
      + (footer && !footer.hidden ? footer.offsetHeight : 0);
    const vh = document.documentElement.clientHeight || window.innerHeight || 0;
    const kb = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--kb-h')) || 0;
    const maxSheet = Math.min(vh * 0.96, vh - kb) || window.innerHeight;
    const avail = Math.max(0, maxSheet - fixed);
    const want = Math.max(SRC_MIN_H, Math.min(editorBox.clientWidth || SRC_MAX_H, SRC_MAX_H, avail));
    const px = Math.round(want) + 'px';
    if (editorBox.style.height !== px) { editorBox.style.height = px; syncGutter(false); }
  };

  srcEditor = { area, gutter, editorBox, tools, searchBar, validBadge, tidyBtn, upBtn, fileIn, reloadBtn, saveBtn, checkValid, syncGutter, jumpToLine, fit, savedTop: () => lastTop };
  // 草稿被别处改写时同步编辑器；只在建实例时订阅一次（单例常驻，不必反复挂）。
  onConfigDraftChange(syncSrcEditor);
  // 源码弹层里改配置：弹层后面的配置子页（代理集合 / 代理组 / 规则…）也要跟着刷新。
  // 此前草稿只同步到内存，背后那一页不重绘，要切页再回来才看到变化。
  onConfigDraftChange(() => { if (srcSheetMounted()) scheduleConfigPageRefresh(); });
  return srcEditor;
}

// 配置页跟随草稿刷新（防抖）：只重绘「配置」相关页——代理页是运行时数据，与草稿无关，
// 重绘会白白重拉 /proxies；概览/工具页有各自的同步路径。
let cfgPageRefreshT = 0;
function scheduleConfigPageRefresh() {
  clearTimeout(cfgPageRefreshT);
  cfgPageRefreshT = setTimeout(() => {
    cfgPageRefreshT = 0;
    if (!/^page-(c-|f-|config$)/.test(current)) return;
    rerenderCurrent();
  }, 250);
}

// 弹层内的确认框：与 confirmSheet 同款外观，但走 openChildSheet —— 关闭后原样恢复父层。
function confirmOnTop(title, msg, okText, onOk, cancelText = '取消', danger = false) {
  const close = openChildSheet('',
    h('div', { style: 'text-align:center;padding:8px 0 4px;font-size:17px;font-weight:750', text: title }),
    h('div', { class: 'note', style: 'text-align:center;margin-top:8px', text: msg }),
  );
  setSheetFooter(
    h('button', { class: 'btn block', text: cancelText, onclick: () => close() }),
    h('button', { class: `btn block ${danger ? 'danger' : 'pri'}`, text: okText, onclick: () => { close(); onOk && onOk(); } }),
  );
  return close;
}

// 打开源码弹层。opts.line：打开后定位到该行（锚点面板的定位入口）。
function openSourceSheet(opts = {}) {
  const ed = ensureSrcEditor();
  let keepTop = null;
  if (!srcSheetMounted()) {
    // 弹层被别处占用 / 已关闭（内容节点可能还留在 #sheetContent 里）：重新挂载一层，
    // 由 openSheet 负责清内容、重挂节点并让 mask/sheet 显示出来。
    // 重挂会把文本域的滚动位置归零，稍后补回（关着的时候 scrollTop 已被浏览器钳成 0，
    // 所以取的是「可见时记下的那一份」）。
    keepTop = ed.savedTop() || ed.area.scrollTop || 0;
    openSheet('配置源码', ed.tools, ed.searchBar, ed.editorBox);
    setSheetFooter(ed.reloadBtn, ed.saveBtn);
  }
  syncSrcEditor();          // 关闭期间别处可能改过草稿（恢复备份 / 放弃更改 / 面板改写）
  if (opts.line) ed.jumpToLine(opts.line);
  // 挂进文档后 scrollHeight 才有值：行号列跟着内容对齐要等一帧。
  ed.fit();                                  // 先按当前可用高度排一次（避免用旧高度闪一下）
  requestAnimationFrame(() => {
    ed.fit();
    ed.syncGutter(true);
    if (opts.line) return;                                  // 定位行优先，别覆盖跳转后的位置
    if (keepTop) { ed.area.scrollTop = keepTop; ed.gutter.scrollTop = ed.area.scrollTop; }
  });
}

// 共享图标控件保持稳定；切换时绝不重建卡片标题。
function cardToggle(isOpen, onToggle) {
  return createCollapseButton(isOpen, onToggle);
}
const syncToggleBtn = (btn, isOpen) => syncCollapseButton(btn, isOpen);

PAGE_RENDER['page-tools'] = renderTools;

function renderTools(el) {
  // 工具页缓存：首次构建后秒开，后续切回不再重建长列表/编辑器/二维码
  // raw 引用 + 版本 + 远程态 任一变化才重建
  const _sig = `${state.moduleVersion||''}|${IS_REMOTE?1:0}|${state.cfgError||''}`;
  // 源码编辑器已搬进顶栏弹层（全局单例），本页不再镜像 state.raw：草稿变化只需
  // syncToolsDraft 就地刷新锚点面板，不必整页重建（省掉每次改配置后的整页重排）。
  if (el._toolsSig === _sig && el.childElementCount > 0 && !el._toolsForce) {
    // 轻量刷新：面板服务卡片内容按需单次取回，切回时无需重建
    return;
  }
  if (el._toolsUnsub) el._toolsUnsub();
  el._toolsSig = _sig;
  el._toolsForce = false;
  el.innerHTML = '';

  // 内核管理已合并到工具页：不再占底部一级入口，工具页顶部保留直达入口。
  const coreEntryCard = card();
  coreEntryCard.append(
    h('div', { class: 'card-head' }, h('h3', { text: '内核管理' }), badge('mihomo', 'b')),
    h('div', { class: 'f-desc', text: '下载、更新、导入内核，查看内核版本与运行信息' }),
    h('div', { style: 'margin-top:10px' }, h('button', {
      class: 'btn block pri', type: 'button', text: '进入内核管理',
      onclick: () => { if (window.navTo) window.navTo('page-core'); },
    })),
  );
  el.append(coreEntryCard);


  // ---- 锚点可视化：只修改当前草稿，确认后面板与源码同步，保存负责落盘 ----
  // 面板里的定位/引用行走顶栏的配置源码弹层（openSourceSheet），编辑则改草稿后立即同步
  const anchorCard = card();
  // 锚点卡：卡头（h3 + 开关）只建一次、绝不重建。
  // 之前每次展开都 anchorCard.innerHTML='' 整卡重建，正被按着的按钮节点先摘除再插回，
  // .btn:active 的下缩/恢复动画当场截断 —— 真机表现就是「这按钮按下去没反馈」。
  // 展开/收起只切卡体显隐；数量与新建按钮在展开卡体顶部，随卡体隐藏。
  const anchorBody = h('div', {});
  anchorBody.hidden = !toolsAnchorOpen;
  const anchorToggleBtn = cardToggle(toolsAnchorOpen, () => setAnchorOpen(!toolsAnchorOpen));
  // 新建按钮位于展开卡体的稳定工具栏；间接引用接到每次渲染生成的建表函数。
  let anchorCreateFn = null;
  const openCreateSheet = () => {
    if (!toolsAnchorOpen) setAnchorOpen(true);   // 收起时先展开：新锚点就出现在面板里
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (anchorCreateFn) anchorCreateFn();
      else ntoast('源码尚未通过 YAML 校验，先修复再新建锚点');
    }));
  };
  const anchorCount = h('h3', { class: 'anchor-count', text: '— 个锚点' });
  const anchorCreateBtn = h('button', { type: 'button', class: 'btn sm pri', text: '＋ 新建锚点', onclick: () => openCreateSheet() });
  const anchorToolbar = h('div', { class: 'card-head anchor-toolbar' }, anchorCount, anchorCreateBtn);
  const anchorHead = h('div', { class: 'card-head' }, h('h3', { text: '锚点面板' }), anchorToggleBtn);
  anchorHead.style.marginBottom = toolsAnchorOpen ? '' : '0';
  anchorCard.append(anchorHead, anchorBody);
  const setAnchorOpen = (v) => {
    toolsAnchorOpen = !!v;
    syncToggleBtn(anchorToggleBtn, toolsAnchorOpen);   // 文案/aria 立即翻
    anchorBody.hidden = !toolsAnchorOpen;              // 卡体显隐瞬时生效，不碰按钮节点
    anchorHead.style.marginBottom = toolsAnchorOpen ? '' : '0';
    // 锚点扫描是重活：延后两帧等按压动画画出来再跑；只渲卡体
    if (toolsAnchorOpen) requestAnimationFrame(() => requestAnimationFrame(() => renderKeepScroll(renderAnchorBody)));
  };
  bindCollapsibleCard(anchorCard, anchorHead, anchorBody, anchorToggleBtn, () => setAnchorOpen(!toolsAnchorOpen));
  const renderAnchorBody = () => {
    anchorCreateFn = null;   // 校验失败时禁用新建，避免使用旧渲染的创建入口
    if (!toolsAnchorOpen) return;   // 收起不扫锚点（scanAnchorGraph 要整份解析 YAML）
    const body = anchorBody;
    body.innerHTML = '';
    body.append(anchorToolbar);
    anchorCreateBtn.disabled = !!state.cfgError;
    anchorCount.textContent = '— 个锚点';
    if (state.cfgError) {
      body.append(note('源码尚未通过 YAML 校验。修复后面板自动同步，错误源码不会写入文件。', 'danger'));
      return;
    }
    const graph = scanAnchorGraph(state.raw);
    anchorCount.textContent = `${graph.anchors.length} 个锚点`;
    const jumpTo = (ln) => {
      // 源码已搬进顶栏的配置源码弹层：定位前先把它打开，否则光标设在没挂进文档的
      // 文本域里（display:none / 已关闭），用户点了「定位/引用行」什么都看不到。
      openSourceSheet({ line: ln });
    };
    const actBtn = (text, fn, title) => h('button', { class: 'btn sm', text, title: title || '', style: 'padding:3px 8px;font-size:12px', onclick: (ev) => { ev.stopPropagation(); fn(); } });
    // 只更新源码/锚点区域，不销毁 textarea 或整页 DOM，避免丢焦点/滚动位置。
    const afterOp = () => syncToolsDraft();
    // 取锚点定义所在的整块（定义行 + 所有缩进更深的子行；序列项从 '- ' 那行起算）
    const blockRange = (txt, ln, name = null) => {
      const ls = txt.split(/\r?\n/), offsets = [0];
      for (const m of txt.matchAll(/\r?\n/g)) offsets.push(m.index + m[0].length);
      const i = ln - 1;
      if (i < 0 || i >= ls.length) return null;
      const base = ls[i].match(/^[ \t]*/)[0].length;
      let end = i + 1;
      for (; end < ls.length; end++) {
        if (!ls[end].trim()) continue;
        if (ls[end].match(/^[ \t]*/)[0].length <= base) break;
      }
      // 跨行 flow 的闭括号可以与定义行同级；用解析器的真实值范围补足，
      // 不能把闭括号漏掉，或把后面的配置键吃进定义块。
      if (name) {
        const stack = [];
        try { jsyaml.load(txt, { listener(event, st) {
          if (event === 'open') stack.push(st.position);
          else {
            const from = stack.pop();
            if (st.anchor !== name || from < offsets[i] || from > offsets[i] + ls[i].length) return;
            let body = txt.slice(from, st.position), old;
            do { old = body; body = body.replace(/^\s+|^#[^\n]*(?:\n|$)|^&[^\s\[\]{},]+|^!<[^>]+>|^![^\s\[\]{},]+/, ''); } while (old !== body);
            if (/^[{\[]/.test(body)) end = Math.max(end, txt.slice(0, Math.min(st.position, txt.length)).split('\n').length);
          }
        } }); } catch (_) { /* 原文校验仍由共同草稿入口负责 */ }
      }
      while (end > i + 1 && !ls[end - 1].trim()) end--;
      const from = offsets[i], to = offsets[end - 1] + ls[end - 1].length;
      return { ls, i, end, base, from, to, text: txt.slice(from, to), eol: txt.includes('\r\n') ? '\r\n' : '\n' };
    };
    // 只替换目标块的字符范围；其余原文（包括 CRLF、空行、行尾空格）不经过 textarea。
    const applyBlockEdit = (ln, newBlock, name = null) => {
      flushSrcEditor();                 // 文本域里可能还有没进草稿的末尾输入
      if (!flushConfigSource()) return false;
      const r = blockRange(state.raw, ln, name);
      if (!r) { ntoast('定位不到该锚点所在行，请先重新加载'); return false; }
      let body = String(newBlock);
      if (!body.trim()) { ntoast('内容不能为空'); return false; }
      if (r.eol === '\r\n' && !body.includes('\r')) body = body.replace(/\n/g, '\r\n');
      return applyConfigDraft(state.raw.slice(0, r.from) + body + state.raw.slice(r.to));
    };
    const applyOpNow = (op) => {
      const a = srcArea();
      if (a && a.value !== state.raw && !applyConfigDraft(a.value)) return false;
      return commitConfigEdit(null, [op]);
    };
    // YAML 值 → 单行文本（可视化参数行的输入框内容）：null 留空，其余强制全 flow dump。
    // 注意 jsyaml 的 flowLevel 是「≥该层才用 flow」：0=全 flow（必须），99=全块式多行——
    // 多行进单行 input 后换行不可见（「enable: trueurl: …」），应用时解析报错或悄悄写坏。
    const yValText = v => (v === null || v === undefined) ? '' : jsyaml.dump(v, { lineWidth: -1, noRefs: true, flowLevel: 0 }).replace(/\n+$/, '').trim();
    // 多键值组合与非空序列才展开：映射给「键框 + 值框」成对行，序列给「每行一个值」。
    // 单值/纯文本/非法 YAML 没有结构可拆，值框内不再挂「展开」按钮（新建行的空值除外：
    // 那一行还不知道要填什么，留按钮让用户直接把首个键值对开在展开区里）。
    // 展开仍属本张表单；只回填参数框/预览，父层「加入待保存」才提交。
    let valueEditorId = 0;
    const valueKeyOrigins = new WeakMap();   // 键/列表项来源；null 表示明确新建，增删/改名仍保留对应原文
    // 展开只有一层：顶层值框可以展开成「键名 + 值」的行，展开区里的值框不再给「展开」——
    // 需要嵌套映射/列表就直接在那个值框里写 {…} / […]（YAML flow 语法，解析照旧）。
    // depth 语义：顶层参数行 = 0，展开区里的行 = 1，1 起一律不展开。
    const VALUE_DEPTH_MAX = 1;
    const attachValueExpander = (row, keyControl, input, removeButton, onInput, labelOf, depth = 0) => {
      const id = 'anc-values-' + (++valueEditorId);
      row.classList.add('anc-value-row');
      keyControl.classList.add('anc-value-key');
      input.classList.add('anc-value-input');
      if (removeButton) removeButton.classList.add('anc-value-remove');
      const caption = h('div', { class: 'anc-values-caption' });
      const addValueButton = h('button', { type: 'button', class: 'btn sm anc-values-new', text: '＋ 新建值', onclick: () => newValue() });
      const heading = h('div', { class: 'anc-values-head' }, caption);
      const actions = h('div', { class: 'anc-values-actions' }, addValueButton);
      const hint = h('div', { class: 'f-desc anc-values-hint' });
      const columns = h('div', { class: 'anc-map-columns', hidden: true, 'aria-hidden': 'true' },
        h('span', { text: '键名' }), h('span', { text: '值' }));
      const list = h('div', { class: 'anc-values-items' });
      const panel = h('div', { id, class: 'anc-values-panel', hidden: true, role: 'group' }, heading, hint, columns, list, actions);
      const error = h('div', { id: id + '-error', class: 'anc-values-error', hidden: true, role: 'status' });
      const toggle = h('button', { type: 'button', class: 'anc-values-toggle', 'aria-controls': id, 'aria-expanded': 'false', onclick: ev => toggleValues(ev) });
      row.append(panel, error);
      let seenRaw = null, parsed = null, encoded = '', parseError = '', children = null, childKind = '', opened = false, structureEdited = false, mapMode = false, childSerial = 0;
      const message = e => String((e && e.message) || e).split('\n')[0];
      const kindOf = value => Array.isArray(value) ? 'array'
        : Object.prototype.toString.call(value) === '[object Object]' ? 'map' : 'single';
      const entriesOf = value => Array.isArray(value) ? value.map((v, i) => [i, v])
        : kindOf(value) === 'map' ? Object.entries(value) : [];
      // 空集合/非法输入没有成对结构可拆；值框为空时的展开一律从「键框 + 值框」起步。
      const defaultKind = () => (!entriesOf(parsed).length && !parseError && canOpen()) ? 'map' : 'single';
      const viewKind = () => !parseError && entriesOf(parsed).length ? kindOf(parsed) : defaultKind();
      // 「多键值组合」= 真映射。单条目且值是空的映射不算：那是值框里敲了个冒号
      // （2000: → {2000: null}、timeout: → {timeout: null}），键还是数字，展开后只会给
      // 一行没法用的键名框。≥2 项（或单项已填值）才认为用户真的在写多键值。
      const isRealMap = value => {
        if (kindOf(value) !== 'map') return false;
        const keys = Object.keys(value);
        return keys.length >= 2 || (keys.length === 1 && keys[0] !== '__proto__' && value[keys[0]] != null);
      };
      // 序列（列表）一律可展开：展开区本来就支持「每行一个值」，元素是纯文本也行——
      // 模块配置里 &host 的 override-expr 就是一列 jq 表达式，之前按「元素须含映射」判定
      // 没有展开按钮，只能整行硬改。空序列不算可拆结构：跟 {a:} 一样在值框里直接补完。
      const isMultiKV = value => Array.isArray(value) ? value.length > 0 : isRealMap(value);
      // 展开只服务于能拆成结构化行的值：单值/纯文本/非法 YAML 没有键（行）可填，不给按钮，直接在值框里改。
      // 值框为空则恒给（哪怕只填了参数名、或填了半行键值对）——否则填完参数名就再也点不开展开区了。
      // 例外：展开区里的行（depth ≥ 1）一律不再往下套展开——每层新行都自带按钮的话，
      // 点一次生一层，会一路无限嵌下去。嵌套结构在值框里直接写 {…}（VALUE_DEPTH_MAX 封顶）。
      const blankNewPair = () => keyControl.tagName === 'INPUT'
        && !String(keyControl.value || '').trim() && !String(input.value || '').trim();
      const canOpen = () => {
        if (parseError || depth >= VALUE_DEPTH_MAX) return false;   // 只展开一层：更深的写在值框里
        if (isMultiKV(parsed)) return true;
        return keyControl.tagName === 'INPUT' && !String(input.value || '').trim()
          && !(depth > 0 && blankNewPair());
      };
      // 已经展开的行要留住按钮：展开区里刚填出「一项还没填值的键值对」（{onlykey: null}）
      // 按 canOpen 判定不算多键值组合，但此时把按钮和面板抽走会打断正在填的这一行。
      const canExpand = () => opened || canOpen();
      // 展开值与键名都用原生单行 input；不再量高或设置内滚动 textarea。
      const setError = msg => {
        error.textContent = msg || ''; error.hidden = !msg;
        input.setAttribute('aria-invalid', msg ? 'true' : 'false');
        input.setAttribute('aria-describedby', id + '-error');
      };
      const update = () => {
        const label = String(labelOf() || '参数'), expandable = canExpand();
        input.classList.toggle('anc-has-values', expandable);
        input.setAttribute('aria-label', label + ' 的 YAML 值');
        if (expandable) {
          if (toggle.parentNode !== row) row.insertBefore(toggle, removeButton || panel);
          syncCollapseButton(toggle, opened);
          toggle.setAttribute('aria-label', (opened ? '收起' : '展开') + label + ' 的完整值');
          toggle.title = toggle.getAttribute('aria-label');
        } else {
          toggle.remove(); opened = false;
          // 到深度上限时不静默变哑：说清为什么没有按钮（值框本身仍可写完整 {…}）。
          if (depth >= VALUE_DEPTH_MAX && !parseError && (isMultiKV(parsed) || blankNewPair()))
            input.setAttribute('aria-label', label + ' 的 YAML 值（展开区里的值不再往下嵌套，需要键值组合/列表请直接写 {…} 或 […]）');
        }
        panel.hidden = !opened;
        // 展开后即使还没填出合法值，也保持「键框 + 值框」那套行（按钮/列名不来回跳）。
        const kind = children ? childKind : (opened && mapMode ? 'map' : viewKind()), count = children && kind !== 'single' ? children.length : entriesOf(parsed).length;
        columns.hidden = kind !== 'map';
        caption.textContent = label + ' · ' + (kind === 'map' ? count + ' 个键值对' : kind === 'array' ? count + ' 个值' : '完整值');
        addValueButton.textContent = kind === 'map' ? '＋ 新建键值对' : '＋ 新建值';
        addValueButton.setAttribute('aria-label', '在 ' + label + ' 中新建' + (kind === 'map' ? '键值对' : '值'));
        hint.textContent = kind === 'map' ? '左框填键名、右框填值；「新建键值对」再加一对。特殊文本保留引号，空的新行不提交。'
          : '每行一个值；「新建值」追加一项。空的新行不提交。空字符串写两个单引号，空值写 null。';
        if (children && !children.length) {
          mapMode = kind === 'map';
          caption.textContent = label + ' · ' + (kind === 'array' ? '0 个值' : '0 个键值对');
          hint.textContent = kind === 'array' ? '填好值即成为第一项（可先把该行删掉）。'
            : '填好键名与值即成为第一项；键名或值为空的行不提交（可先把该行删掉）。';
        }
        // 末行还空着时「新建」不再追加、改为跳回那一行：在提示里说清楚，别让人以为按钮坏了。
        if (children && children.length && emptyNewRow(children[children.length - 1]))
          hint.textContent += '最后一行还空着，「' + addValueButton.textContent.trim() + '」会先跳到那一行。';
        panel.setAttribute('aria-label', label + ' 的完整值');
      };
      const notify = () => { read(); onInput(); };
      const appendValueRow = (key, value, fresh = false, originKey = key) => {
        const pair = childKind === 'map', label = pair ? (fresh ? '新键' : String(key)) : childKind === 'single' ? '值' : '值 ' + (children.length + 1);
        const inputId = id + '-item-' + (childSerial++);
        const name = pair ? h('input', { type: 'text', class: 'anc-map-key-input', value: fresh ? '' : yValText(String(key)),
          placeholder: '键名（YAML 文本）', 'aria-label': '键名 ' + label })
          : h('label', { class: 'anc-multi-label', for: inputId, text: label });
        const valueInput = h('input', { type: 'text', id: inputId, class: 'anc-multi-input',
          value: fresh ? '' : childKind === 'single' ? input.value : value == null ? 'null' : yValText(value),
          placeholder: fresh ? '新值：空字符串写两个单引号，空值写 null' : 'YAML 值' });
        const remove = h('button', { type: 'button', class: 'mini-btn anc-value-delete', text: '×',
          title: pair ? '删除该键值对' : '删除该值', onclick: () => deleteValue(child) });
        const childRow = h('div', { class: 'anc-value-child' + (pair ? ' anc-map-pair' : '') }, name, valueInput, remove);
        const child = { key, label, name, valueInput, remove, row: childRow, fresh, originKey: fresh ? null : originKey };
        // 键值行仍挂一个编辑器，但只用于值校验/读写（depth + 1 已到上限，不再给「展开」按钮）；
        // 这一行要填键值组合或列表，直接在值框里写 {…} / […]。
        child.editor = attachValueExpander(childRow, name, valueInput, remove, notify,
          () => pair ? name.value : child.label, depth + 1);
        if (pair) {
          child.keyInput = name;
          child.keyError = h('div', { id: inputId + '-key-error', class: 'anc-values-error anc-key-error', hidden: true, role: 'status' });
          name.setAttribute('aria-describedby', inputId + '-key-error');
          name.addEventListener('input', notify); name.addEventListener('change', notify);
          childRow.append(child.keyError);
        }
        children.push(child); list.append(childRow); return child;
      };
      const createChildren = (kind = viewKind(), value = kind === 'map' && parsed && entriesOf(parsed).length === 0 ? {} : parsed) => {
        list.innerHTML = ''; children = []; childKind = kind; structureEdited = false;
        const entries = kind === 'single' ? [[0, value]] : entriesOf(value);
        const origins = kind === 'map' || kind === 'array' ? valueKeyOrigins.get(value) : null;
        for (const [key, item] of entries) appendValueRow(key, item, false, origins && origins.has(key) ? origins.get(key) : key);
      };
      // 仅新建且完全未填写的行可忽略；原有空值保留，半填键值/非法值不能当成空行。
      const emptyNewRow = child => child.fresh && !child.editor.hasInput()
        && (!child.keyInput || !child.keyInput.value.trim());
      const refresh = () => {
        const raw = String(input.value || '');
        if (raw === seenRaw) return;
        seenRaw = raw;
        children = null; childKind = ''; structureEdited = false; list.innerHTML = ''; parseError = ''; encoded = '';
        try { parsed = raw.trim() === '' ? null : jsyaml.load(raw); encoded = yValText(parsed); }
        catch (e) { parsed = null; parseError = message(e); }
        if (opened && canOpen()) {
          try { createChildren(); } catch (e) { opened = false; children = null; parseError = message(e); }
        }
        update(); setError(parseError);
      };
      const read = () => {
        refresh();
        if (children) {
          const active = children.filter(child => !emptyNewRow(child));
          const values = [], keys = [], counts = new Map(), keyErrors = [];
          if (childKind === 'map') {
            for (const child of children) {
              child.keyError.textContent = ''; child.keyError.hidden = true;
              child.keyInput.setAttribute('aria-invalid', 'false');
            }
            for (const child of active) {
              let key, err = '';
              try {
                if (!child.keyInput.value.trim()) throw new Error('键名不能为空');
                key = jsyaml.load(child.keyInput.value);
                if (typeof key !== 'string') throw new Error('键名必须是 YAML 文本，数字等名称请加引号');
              } catch (e) { err = message(e); }
              keys.push(key); keyErrors.push(err);
              if (!err) counts.set(key, (counts.get(key) || 0) + 1);
            }
            active.forEach((child, i) => {
              if (!keyErrors[i] && counts.get(keys[i]) > 1) keyErrors[i] = '键名「' + keys[i] + '」重复';
              child.keyError.textContent = keyErrors[i]; child.keyError.hidden = !keyErrors[i];
              child.keyInput.setAttribute('aria-invalid', keyErrors[i] ? 'true' : 'false');
            });
            const err = keyErrors.find(Boolean);
            if (err) { setError(err); return { err }; }
          }
          for (let i = 0; i < active.length; i++) {
            const child = active[i], r = child.editor.read();
            const raw = String(child.valueInput.value || '');
            const commentOnly = raw.trim() && !raw.replace(/^\s*#[^\r\n]*/gm, '').trim();
            const issue = r.err || (child.fresh && (r.value === undefined || commentOnly) ? '新建值不能只有注释，请填写 YAML 值' : '');
            if (issue) { const err = (childKind === 'map' ? keys[i] : child.label) + '：' + issue; setError(err); return { err }; }
            values.push([childKind === 'map' ? keys[i] : child.key, r.value]);
          }
          // 兜底：childKind 只会是 map/array；'single' 已不可达（非键值组合不给展开），
          // 仍留一支防止历史形态走进来被 Object.fromEntries 悄悄吞掉。
          const value = childKind === 'single' ? (values.length ? values[0][1] : null)
            : childKind === 'array' ? values.map(x => x[1]) : Object.fromEntries(values);
          try {
            const next = yValText(value);
            if (parseError || next !== encoded) {
              input.value = next; seenRaw = next; encoded = next; parsed = value; parseError = '';
            }
            if (childKind === 'map' || (childKind === 'array' && Array.isArray(parsed))) {
              valueKeyOrigins.set(parsed, new Map(values.map((x, i) =>
                [childKind === 'map' ? x[0] : i, active[i].originKey])));
            }
          } catch (e) { const err = message(e); setError(err); return { err }; }
        } else if (parseError) { setError(parseError); return { err: parseError }; }
        setError(''); update(); return { value: parsed };
      };
      const newValue = () => {
        const r = read();
        if (r.err) { onInput(); ntoast('请先修正当前输入再新建：' + r.err, 3800); return; }
        const kind = kindOf(r.value) === 'single' ? (canOpen() ? 'map' : 'single') : kindOf(r.value);
        // 只有映射/序列两种形态：单值不再伪装成「一项列表」，展开按钮本来也就不给它。
        if (!children || (childKind === 'single' && children.length) || childKind !== kind) createChildren(kind, r.value);
        // 末行还空着就不再生新行：连点「新建」会一路堆出没有尽头的空值框（空行本来也不提交，
        // 只会把展开区撑成一片空白输入框）。改为把光标送回那一行，先填完再谈下一行。
        const pending = children.length ? children[children.length - 1] : null;
        if (pending && emptyNewRow(pending)) {
          opened = true; update();
          focusTextInput(pending.keyInput || pending.valueInput, { reveal: true });
          ntoast('最后一行还没填，先填完再新建', 2200);
          return;
        }
        const child = appendValueRow(childKind === 'map' ? '' : children.length, null, true);
        opened = true; update(); notify();
        // 与「＋ 添加参数」共用原生同步聚焦；新增值/键在本次按钮手势内即可输入。
        focusTextInput(child.keyInput || child.valueInput, { reveal: true });
      };
      const deleteValue = child => {
        refresh();
        const index = children ? children.indexOf(child) : -1;
        if (index < 0) return;   // 主框已改写后，不误删新的同位置条目
        children.splice(index, 1); child.row.remove(); structureEdited = true;
        if (childKind !== 'map') children.forEach((item, i) => {
          item.key = i; item.label = childKind === 'single' ? '值' : '值 ' + (i + 1);
          item.name.textContent = item.label;
        });
        // 删除非法项也可修复表单；不重建其他控件，不先拿旧合法值覆盖当前草稿。
        notify(); update();
      };
      const changed = () => { refresh(); onInput(); };
      input.addEventListener('input', changed);
      input.addEventListener('change', changed);
      const toggleValues = ev => {
        ev.stopPropagation(); refresh();
        if (!canOpen()) return;
        if (!opened) {
          // 重开时只在完整值的类型已变且输入合法后切展示形态；非法草稿原样保留。
          const r = children ? read() : null;
          const keepRows = children && childKind !== 'single' && (structureEdited || children.some(x => x.fresh));
          if (!children || (!r.err && !keepRows && childKind !== viewKind())) {
            try { createChildren(); }
            catch (e) { children = null; list.innerHTML = ''; setError('无法展开：' + message(e)); return; }
            mapMode = childKind === 'map';
            // 空框展开就是来填第一对的：直接铺好一行「键框 + 值框」，不用再多点一次「新建」。
            if (!children.length) appendValueRow(childKind === 'map' ? '' : children.length, null, true);
          }
        }
        if (!opened) mapMode = false;
        opened = !opened; update();
      };
      const hasInput = () => {
        const raw = String(input.value || '');
        if (raw !== seenRaw) return !!raw.trim();  // 主框的末次输入优先，哪怕事件尚未派发
        return !!raw.trim() || !!(children && children.some(x => x.editor.hasInput() || (x.keyInput && x.keyInput.value.trim())));
      };
      // 参数名只影响按钮显隐（值框空 → 恒可展开），不碰输入与草稿，父层预览另行同步。
      const editor = { read, hasInput, recompute: () => { update(); } };
      row._valueEditor = editor;
      refresh(); return editor;
    };
    const readValueRow = row => row && row._valueEditor
      ? { ...row._valueEditor.read(), hasInput: row._valueEditor.hasInput() } : { value: null, hasInput: false };

    const anchorEditSheet = (a) => {
      const d = a.defs[0];
      if (!d) { ntoast('该锚点没有定义行'); return; }
      const r = blockRange(state.raw, d.line, a.name);
      if (!r) { ntoast('定位不到定义块，请先「重新加载」'); return; }
      // 可视化解析：定义行须为「键: &名 …」且块体可独立解析；
      // 块内含外部 *引用（unidentified alias）等非自包含形态 → 仅文本模式
      const initialBlock = r.text;
      let layoutBlock = initialBlock;
      const parseViz = (block) => {
        const dm = block.split(/\r?\n/)[0].match(/^(\s*)(?:- )?([^:#]+?)\s*:\s*&([A-Za-z_][A-Za-z0-9_.\-]*)\s*([\s\S]*)$/);
        if (!dm || dm[3] !== a.name) return null;
        try {
          const o = jsyaml.load(block);
          if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
          const ko = jsyaml.load(dm[2] + ': 1');
          if (!ko || typeof ko !== 'object' || Array.isArray(ko)) return null;
          const key = Object.keys(ko)[0];
          if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(o, key)) return null;
          return { ind: dm[1].length, key, value: o[key] };
        } catch (e) { return null; }
      };
      let viz = parseViz(layoutBlock);
      // ---- 可视化区：预览与提交复用同一原文补丁，不用新建块的自动排版 ----
      const rowsBox = h('div', { style: 'display:flex;flex-direction:column;gap:8px' });
      const vBox = h('div', { style: 'display:flex;flex-direction:column;gap:8px' });
      const syncVizRef = { fn: null };
      // 参数名、参数值及展开项都沿用 h()/document 的同一个同步输入入口。
      const addVRow = (kFixed, kVal, vVal, focusK = false) => {
        const kIn = h('input', { type: 'text', value: kVal, readonly: !!kFixed, placeholder: kFixed ? '' : '参数名',
          style: 'flex:1;min-width:0' + (kFixed ? ';opacity:.7' : ''), spellcheck: false,
          autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off' });
        const vIn = h('input', { type: 'text', value: vVal, placeholder: 'YAML 值', style: 'flex:1.4;min-width:0',
          spellcheck: false, autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off' });
        const row = h('div', { class: 'anc-value-row' }, kIn, vIn,
          h('button', { class: 'mini-btn', text: '×', title: '删除该参数', onclick: () => { row.remove(); syncVizRef.fn && syncVizRef.fn(); } }));
        kIn.addEventListener('input', () => { row._valueEditor && row._valueEditor.recompute(); syncVizRef.fn && syncVizRef.fn(); });
        attachValueExpander(row, kIn, vIn, row.children[2], () => syncVizRef.fn && syncVizRef.fn(), () => kIn.value);
        rowsBox.append(row);   // 行只进 rowsBox：必须插在「＋ 添加参数」按钮行上方（曾 append 到 vBox 末尾 → 新行掉到按钮/诊断文字下方、预览卡片上方的文字区里）
        // Android WebView：点完「＋ 添加参数」在按钮手势内直接聚焦新参数名
        if (focusK) focusTextInput(kIn, { reveal: true });
      };
      const readViz = () => {
        const rows = [...rowsBox.children];   // rowsBox 里只有参数行，不再需要过滤按钮行/诊断行
        if (viz && viz.value && typeof viz.value === 'object' && !Array.isArray(viz.value)) {
          const out = {};
          for (const row of rows) {
            const k = (row.children[0].value || '').trim();
            const r = readValueRow(row);
            if (!k && !r.hasInput && !r.err) continue;       // 展开项也完全没填才是空行
            if (!k) return { err: '有参数没填参数名（把这一行删掉或补上）' };
            if (/[:#]/.test(k)) return { err: `参数名「${k}」不能含 : 或 #` };
            if (Object.prototype.hasOwnProperty.call(out, k)) return { err: `参数「${k}」重复` };
            if (r.err) return { err: `参数「${k}」的值不是合法 YAML：${r.err}` };
            out[k] = r.value;
          }
          return { value: out };
        }
        if (viz && Array.isArray(viz.value)) {
          const arr = [];
          for (const row of rows) {
            const r = readValueRow(row);
            if (r.err) return { err: '列表项不是合法 YAML：' + r.err };
            arr.push(r.value);
          }
          return { value: arr };
        }
        const r = readValueRow(rows[0]);
        return r.err ? { err: '值不是合法 YAML：' + r.err } : { value: r.value };
      };
      const vPrev = h('pre', { class: 'logbox', style: 'max-height:160px;margin:0', text: '' });
      const visualBlock = () => {
        const { value, err } = readViz();
        if (err) throw new Error(err);
        return patchAnchorDefBlock(layoutBlock, viz.key, value, jsyaml, valueKeyOrigins);
      };
      const syncViz = () => {
        try { vPrev.textContent = visualBlock(); }
        catch (e) { vPrev.textContent = '⚠ ' + e.message; }
      };
      syncVizRef.fn = syncViz;
      const isMap = viz && viz.value && typeof viz.value === 'object' && !Array.isArray(viz.value);
      const isArr = viz && Array.isArray(viz.value);
      const seedRows = () => {
        rowsBox.innerHTML = '';
        if (viz && viz.value && typeof viz.value === 'object' && !Array.isArray(viz.value)) Object.entries(viz.value).forEach(([k, v]) => addVRow(false, k, yValText(v)));
        else if (viz && Array.isArray(viz.value)) viz.value.forEach((v, i) => addVRow(true, '#' + i, yValText(v)));
        else if (viz) addVRow(true, '(值)', yValText(viz.value));
      };
      seedRows();
      if (viz) {
        vBox.append(rowsBox);   // 参数行容器置顶：行始终在「＋ 添加参数」按钮行上方
        // 展开规则等长串说明已按需求撤掉：按钮语义自明，误输入由展开区内的行内报错兜底
        if (isMap) vBox.append(h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
          h('button', { class: 'btn sm', text: '＋ 添加参数', onclick: () => { addVRow(false, '', '', true); syncViz(); } })));
        syncViz();
      }
      const vWrap = h('div', { style: 'margin-top:12px' }, vBox, h('div', { class: 'f-desc', style: 'margin:4px 0' }, '生成的块（应用前预览）：'), vPrev);
      // ---- 文本区（原有行为：整块 YAML 直接编辑，含 &名 本身） ----
      // 高度随内容自适应（统一规则），不再固定 12 行 + 180px 起步；
      // 长行软换行（.wrap），像 &host 这种整块一行的流式写法不再向右无限延伸
      const ta = h('textarea', { class: 'code-area wrap', spellcheck: false,
        autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off',
        style: 'width:100%;font-family:ui-monospace,monospace;font-size:12px;user-select:text' });
      ta.value = layoutBlock;
      const tBox = h('div', { style: 'margin-top:12px' }, ta);
      let mode = viz ? 'visual' : 'text';
      const textBlock = () => ta.value === layoutBlock.replace(/\r\n?/g, '\n') ? layoutBlock
        : (r.eol === '\r\n' ? ta.value.replace(/\n/g, '\r\n') : ta.value);
      const seg = viz ? segCtl([['visual', '可视化'], ['text', '文本']], 'visual', (v) => {
        if (v === mode) return;
        try {
          if (v === 'text') { layoutBlock = visualBlock(); ta.value = layoutBlock; }
          else {
            const block = textBlock(), next = parseViz(block);
            const shape = x => Array.isArray(x) ? 'seq' : x && typeof x === 'object' ? 'map' : 'scalar';
            if (!next || next.key !== viz.key || shape(next.value) !== shape(viz.value)) throw new Error('此文本无法转为当前可视化表单，请在文本模式提交；输入已保留');
            layoutBlock = block; viz = next; seedRows(); syncViz();
          }
          mode = v; vWrap.hidden = v !== 'visual'; tBox.hidden = v !== 'text';
        } catch (e) {
          ntoast(e.message, 4200);
          [...seg.children].forEach((b, i) => b.classList.toggle('on', i === (mode === 'visual' ? 0 : 1)));
        }
      }) : null;
      // 初始显示状态必须显式设定：可视化模式隐藏文本区、纯文本模式隐藏（空的）可视化区。
      // 此前漏设 → 弹层一打开文本框就裸露在可视化区下方，切到「文本」再切回才消失。
      if (seg) tBox.hidden = true; else vWrap.hidden = true;
      const close = openSheet(`编辑 &${a.name} 定义块`,
        h('div', { class: 'note', text: `${d.path} · 第 ${d.line} 行起共 ${r.end - r.i} 行。应用前做整份 YAML 校验，${a.refs.length} 处引用不受影响。${viz ? '' : '（该块含外部 *引用或形态无法自动解析，仅提供文本模式）'}` }),
        seg,
        vWrap, tBox,
        h('div', { style: 'display:flex;gap:10px;margin-top:12px' },
          h('button', { class: 'btn block', text: '取消', onclick: () => close() }),
          h('button', { class: 'btn block pri', text: '加入待保存', onclick: () => {
            let nextBlock;
            try { nextBlock = viz && !vWrap.hidden ? visualBlock() : textBlock(); }
            catch (e) { ntoast(e.message, 4200); return; }
            // 页外草稿可能令行号移动。按原定义重新定位；目标已变则拒绝旧表单覆盖。
            if (!flushConfigSource()) return;
            const live = scanAnchorGraph(state.raw).anchors.find(x => x.name === a.name);
            const matches = (live ? live.defs : []).map(x => ({ line: x.line, range: blockRange(state.raw, x.line, a.name) }))
              .filter(x => x.range && x.range.text === initialBlock);
            if (matches.length !== 1) { ntoast('该定义块已发生变化，请重新打开编辑，避免覆盖新内容', 4200); return; }
            if (!applyBlockEdit(matches[0].line, nextBlock, a.name)) return;
            close();
            afterOp();
          } })));
    };
    // 编辑单个引用行：可视化（换绑锚点 / 清除继承）↔ 文本（整行 YAML）
    const refEditSheet = (a, r) => {
      flushSrcEditor();
      const ls = sourceAreaValue().split('\n');
      const cur = ls[r.line - 1];
      if (cur === undefined) { ntoast('定位不到该引用行'); return; }
      // 可视化解析：本行恰好只引用 a.name 一个锚点，且是 `<<: *x` / `键: *x` 直接形态
      const viz = (() => {
        const names = [...cur.matchAll(/\*[A-Za-z_][A-Za-z0-9_.\-]*/g)].map(m => m[0].slice(1));
        if (names.length !== 1 || names[0] !== a.name) return null;
        const mMerge = cur.match(/^(\s*)<<\s*:\s*\*[A-Za-z_][A-Za-z0-9_.\-]*\s*(#.*)?$/);
        if (mMerge) return { kind: 'merge', ind: mMerge[1], cmt: mMerge[2] || '' };
        const mVal = cur.match(/^(\s*)([^:\s#][^:]*?)\s*:\s*\*[A-Za-z_][A-Za-z0-9_.\-]*\s*(#.*)?$/);
        if (mVal) return { kind: 'val', ind: mVal[1], key: mVal[2], cmt: mVal[3] || '' };
        return null;
      })();
      const allNames = scanAnchorGraph(state.raw).anchors.map(x => x.name);
      const sel = selectCtl(
        [['', viz && viz.kind === 'merge' ? '(不继承)' : '(选择锚点)']].concat(allNames.map(n => [n, n])),
        allNames.includes(a.name) ? a.name : '', { title: '选择锚点' });
      const vBox = h('div', { style: 'margin-top:12px' },
        h('div', { class: 'f-row' },
          h('div', { class: 'f-label' }, viz ? (viz.kind === 'merge' ? '继承锚点 <<:' : `字段 ${viz.key} 引用 *`) : '锚点引用',
            h('div', { class: 'f-desc', text: viz ? (viz.kind === 'merge' ? '改绑到其它锚点；选「(不继承)」则删除这一行' : '把 *引用 改绑到其它锚点') : '本行形态较复杂，请切「文本」编辑' })),
          h('div', { class: 'f-ctl' }, sel)));
      const tTa = h('textarea', { class: 'code-area wrap', spellcheck: false,
        value: cur, style: 'width:100%;font-family:ui-monospace,monospace;font-size:12px;user-select:text' });
      const tBox = h('div', { style: 'margin-top:12px' }, tTa);
      const seg = viz ? segCtl([['visual', '可视化'], ['text', '文本']], 'visual',
        (v) => { vBox.hidden = v !== 'visual'; tBox.hidden = v !== 'text'; }) : null;
      // 初始显示状态与定义块弹层同理：可视化模式隐藏文本区，纯文本模式隐藏可视化区
      if (seg) tBox.hidden = true; else vBox.hidden = true;
      const close = openSheet(`编辑引用行 L${r.line}`,
        h('div', { class: 'note', text: `${r.path} · ${r.merge ? '<<: 合并继承' : '值引用'} ${a.name}${allNames.includes(a.name) ? '' : '（当前悬空，选一个已有锚点即修复）'}。可视化只改这一行；要改定义内容请用锚点项的「编辑」。${viz ? '' : '（本行形态较复杂，仅提供文本模式）'}` }),
        seg, vBox, tBox,
        h('div', { style: 'display:flex;gap:10px;margin-top:12px' },
          h('button', { class: 'btn block', text: '取消', onclick: () => close() }),
          h('button', { class: 'btn block pri', text: '加入待保存', onclick: () => {
            if (viz && !vBox.hidden) {
              const nm = sel.value;
              if (viz.kind === 'merge' && !nm) {
                // 清除继承 = 删除整行（applyBlockEdit 不接受空块，这里内联同款整份校验）
                const next = [...ls.slice(0, r.line - 1), ...ls.slice(r.line)].join('\n');
                if (!applyConfigDraft(next)) return;
                close();
                afterOp();
                return;
              }
              if (!nm) { ntoast('请先选择锚点'); return; }
              const cmt = viz.cmt ? ' ' + viz.cmt : '';
              const nextLine = viz.kind === 'merge' ? viz.ind + '<<: *' + nm + cmt
                : viz.ind + viz.key + ': *' + nm + cmt;
              if (!applyBlockEdit(r.line, nextLine)) return;
            } else {
              if (!applyBlockEdit(r.line, tTa.value)) return;
            }
            close();
            afterOp();
          } })));
    };
    const anchorCreateSheet = () => {
      // 新建顶层定义块（如 代理合集: &providers {…}）：
      // 顶层条目名 + 锚点名 + 内容参数（键值对逐行可视化编辑）。
      // 「挂到已有条目」已下线：锚点定义统一为顶层块，已有条目的复用走 <<: 继承。
      const NAME_OK = /^[A-Za-z_][A-Za-z0-9_.\-]*$/;

      // ---- 新建顶层定义块 ----
      const ntKeyIn = h('input', { type: 'text', placeholder: '顶层条目名，如 代理合集（配置里不能已有同名键）', style: 'width:100%', spellcheck: false, autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off' });
      const ntNameIn = h('input', { type: 'text', placeholder: '锚点名，如 providers（供 <<: *providers 继承）', style: 'width:100%', spellcheck: false, autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off' });
      const fieldsBox = h('div', { style: 'display:flex;flex-direction:column;gap:8px' });
      const ntPrev = h('pre', { class: 'logbox', style: 'max-height:170px;margin:0', text: '' });
      const ntReadFields = () => {
        const out = {};
        for (const row of fieldsBox.children) {
          const k = (row.children[0].value || '').trim();
          const r = readValueRow(row);
          if (!k && !r.hasInput && !r.err) continue;       // 不丢掉新参数展开中的未完成输入
          if (!k) return { err: '有参数没填参数名（把这一行删掉或补上）' };
          if (/[:#]/.test(k)) return { err: `参数名「${k}」不能含 : 或 #` };
          if (Object.prototype.hasOwnProperty.call(out, k)) return { err: `参数「${k}」重复` };
          if (r.err) return { err: `参数「${k}」的值不是合法 YAML：${r.err}` };
          out[k] = r.value;
        }
        return { obj: out };
      };
      const syncNewtopPreview = () => {
        const k = ntKeyIn.value.trim(), nm = ntNameIn.value.trim();
        const { obj, err } = ntReadFields();
        if (err) { ntPrev.textContent = '⚠ ' + err; return; }
        if (!k || !Object.keys(obj).length) { ntPrev.textContent = '（顶层条目名 + 至少一个内容参数后显示预览）'; return; }
        try {
          const dOpts = { lineWidth: -1, noRefs: true, sortKeys: false };
          const flow = jsyaml.dump({ [k]: obj }, { ...dOpts, flowLevel: 1 }).replace(/\n+$/, '');
          let d;
          if (!flow.includes('\n') && flow.length <= 160) {
            const m0 = flow.match(/^([^:]+):\s*/);
            d = m0 ? [m0[1] + ': &' + (nm || '…') + ' ' + flow.slice(m0[0].length)] : flow.split('\n');
          } else {
            const ds = jsyaml.dump({ [k]: obj }, dOpts).replace(/\n+$/, '').split('\n');
            const m0 = ds[0].match(/^([^:]+):(\s*)$/);
            d = m0 ? [m0[1] + ': &' + (nm || '…'), ...ds.slice(1)] : ds;
          }
          ntPrev.textContent = '# 点「加入待保存」后写入源码框（自动放文件头，供各处 <<: *引用）：\n' + d.join('\n');
        } catch (e) { ntPrev.textContent = '⚠ 预览失败：' + e.message; }
      };
      const addFieldRow = (key = '', value = '', focusK = false) => {
        const kIn = h('input', { type: 'text', value: key, placeholder: '参数名，如 interval', style: 'flex:1;min-width:0', spellcheck: false, autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off' });
        const vIn = h('input', { type: 'text', value: value, placeholder: 'YAML 值：3600 / 文本 / {…} / […]', style: 'flex:1.4;min-width:0', spellcheck: false, autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off' });
        const row = h('div', { class: 'anc-value-row' },
          kIn, vIn,
          h('button', { class: 'mini-btn', text: '×', title: '删除该参数', onclick: () => { row.remove(); syncNewtopPreview(); } }));
        kIn.addEventListener('input', () => { row._valueEditor && row._valueEditor.recompute(); syncNewtopPreview(); });
        attachValueExpander(row, kIn, vIn, row.children[2], syncNewtopPreview, () => kIn.value);
        fieldsBox.append(row);
        // 与定义块弹层同理：点完「＋ 添加参数」在按钮手势内直接聚焦新参数名
        if (focusK) focusTextInput(kIn, { reveal: true });
      };
      addFieldRow();
      ntKeyIn.addEventListener('input', syncNewtopPreview);
      ntNameIn.addEventListener('input', syncNewtopPreview);
      syncNewtopPreview();
      const newtopBox = h('div', {},
        h('div', { class: 'f-row' },
          h('div', { class: 'f-label' }, '顶层条目名', h('div', { class: 'f-desc', text: '配置顶层的一个新键（如 代理合集），确认后立即显示「条目名: &锚点名 …」' })),
          h('div', { class: 'f-ctl' }, ntKeyIn)),
        h('div', { class: 'f-row' }, h('div', { class: 'f-label' }, '锚点名'), h('div', { class: 'f-ctl' }, ntNameIn)),
        h('div', { class: 'f-row', style: 'align-items:flex-start' },
          h('div', { class: 'f-label' }, '内容参数', h('div', { class: 'f-desc', text: '锚点指向的键值对；值按 YAML 解析（数字/文本/{…}/[…]），含 : 的字符串请加引号。值为键值组合、列表或留空时值框带「展开」：映射逐对填「键名 + 值」，列表每行一个值；展开区里的值框不再往下展开，要嵌套就直接写 {…} 或 […]；单值直接在框里改' })),
          h('div', { class: 'f-ctl', style: 'width:100%' }, fieldsBox,
            h('div', { style: 'margin-top:8px' },
              h('button', { class: 'btn sm', text: '＋ 添加参数', onclick: () => { addFieldRow('', '', true); syncNewtopPreview(); } })))),
        h('div', {},
          h('div', { class: 'f-desc', style: 'margin:4px 0' }, '确认后显示的块：'),
          ntPrev));

      // ---- 弹层骨架 ----
      const close = openSheet('新建锚点',
        h('div', { class: 'note', text: '新建一个顶层定义块并逐项填参数。点「加入待保存」后立即显示在面板和源码，点顶部「保存」才写入文件。' }),
        newtopBox,
        h('div', { style: 'display:flex;gap:10px;margin-top:12px' },
          h('button', { class: 'btn block', text: '取消', onclick: () => close() }),
          h('button', { class: 'btn block pri', text: '加入待保存', onclick: () => {
            // 所有配置确认统一提交草稿；不再保留「失败先排队，保存时再做」的分支。
            const a = srcArea();
            if (a && a.value !== state.raw && !applyConfigDraft(a.value)) return;
            const usedNames = scanAnchorGraph(state.raw).anchors.map(a => a.name);
            {
              const k = ntKeyIn.value.trim(), nm = ntNameIn.value.trim();
              if (!k) { ntoast('请填写顶层条目名'); return; }
              if (/[#:&*!|>%@\s`]/.test(k)) { ntoast('顶层条目名不能含空格或 : # & * 等 YAML 特殊符号'); return; }
              if (state.cfg && Object.prototype.hasOwnProperty.call(state.cfg, k)) { ntoast(`配置里已有顶层键「${k}」，请换个名`); return; }
              if (!NAME_OK.test(nm)) { ntoast('锚点名不合法：字母/下划线开头，可含 . - _'); return; }
              if (usedNames.includes(nm)) { ntoast(`&${nm} 已存在，请换个名（或用重命名）`); return; }
              const { obj, err } = ntReadFields();
              if (err) { ntoast(err, 3200); return; }
              if (!Object.keys(obj).length) { ntoast('至少填一个内容参数'); return; }
              // 源码文本级查重：同时拦截刚录入、尚未完成防抖校验的同名顶层键
              const kEsc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              if (sourceAreaValue().split('\n').some(l => new RegExp('^' + kEsc + '\\s*:(\\s|$|#)').test(l))) {
                ntoast(`配置源码里已有顶层键「${k}」（可能来自未保存的手工编辑），请换个名`); return;
              }
              if (!commitConfigEdit(cfg => { cfg[k] = deepClone(obj); },
                [{ kind: 'newtop', key: k, anchor: nm, value: obj }])) return;
              close();
              afterOp();
            }
          } })));
    };
    anchorCreateFn = anchorCreateSheet;   // 挂给稳定工具栏的「＋ 新建锚点」
    if (!graph.anchors.length && !graph.danglers.length) {
      body.append(h('div', { class: 'empty', text: '配置里还没有 YAML 锚点；点「＋ 新建锚点」建顶层定义块，或去各面板编辑器的「YAML 锚点」区配继承/引用' }));
    }
    graph.anchors.forEach(a => {
      const refRows = a.refs.slice(0, 6).map(r => h('div', { class: 'anc-ref' },
        h('span', { class: 'anc-ref-kind', text: r.merge ? '继承' : '引用' }),
        h('span', { class: 'anc-ref-path', text: r.path, title: r.path, onclick: () => jumpTo(r.line) }),
        h('span', { class: 'anc-ln', text: 'L' + r.line, onclick: () => jumpTo(r.line) }),
        h('button', { class: 'anc-mini', text: '编辑', title: '编辑这一行引用（可视化/文本）', onclick: (ev) => { ev.stopPropagation(); refEditSheet(a, r); } })));
      if (a.refs.length > 6) refRows.push(h('div', { class: 'anc-more', text: `… 共 ${a.refs.length} 处引用` }));
      body.append(h('div', { class: 'anc-item' },
        h('div', { class: 'anc-head' },
          h('code', { class: 'anc-name', text: '&' + a.name, title: '&' + a.name }),
          badge(a.defs.length > 1 ? `定义×${a.defs.length}` : '定义', a.defs.length > 1 ? 'r' : 'b'),
          badge(`继承 ${a.mergeCnt} · 引用 ${a.aliasCnt}`, (a.mergeCnt + a.aliasCnt) ? 'g' : '')),
        a.defs[0] ? h('div', { class: 'anc-def', onclick: () => jumpTo(a.defs[0].line) },
          h('span', { class: 'anc-def-path', text: a.defs[0].path, title: a.defs[0].path }),
          h('span', { class: 'anc-ln', text: 'L' + a.defs[0].line })) : null,
        refRows.length ? h('div', { class: 'anc-refs' }, ...refRows) : null,
        h('div', { class: 'anc-acts' },
          actBtn('定位', () => a.defs[0] && jumpTo(a.defs[0].line), '跳到定义行'),
          actBtn('编辑', () => anchorEditSheet(a), '可视化编辑该锚点的定义块（可切换为文本编辑）'),
          actBtn('改名', () => {
            // 输入框必须带标签行（与「＋新建锚点」同款 f-row），否则裸输入框和下面的说明块
            // 长得一样，用户分不清哪个能打字
            const nameIn = h('input', { type: 'text', value: a.name, placeholder: '新锚点名', style: 'width:100%',
              spellcheck: false, autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off' });
            // 条目名（顶层键）：从定义行解析 `key: &名` 的 key；解析不出则只允许改 &名
            const curKey = (() => {
              const d = a.defs[0];
              if (!d) return null;
              const l = String(state.raw).split('\n')[d.line - 1] || '';
              const m = l.match(/^\s*(?:- )?(.+?):\s*&/);
              return m ? m[1].trim().replace(/^["']|["']$/g, '') : null;
            })();
            const keyIn = h('input', { type: 'text', value: curKey || '',
              placeholder: curKey ? '不改则保持当前' : '未能从定义行解析，请在源码框改',
              style: 'width:100%', spellcheck: false, autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off' });
            const close = openSheet(`重命名锚点 &${a.name}`,
              h('div', { class: 'note', text: `改名立即在面板与源码框生效（${a.refs.length} 处引用（<<: 与 *值）一并级联更新；条目名只改定义行的键、不动引用）；点顶部「配置已更改」栏「保存」写入文件` }),
              h('div', { class: 'f-row' },
                h('div', { class: 'f-label' }, '新锚点名', h('div', { class: 'f-desc', text: `当前 &${a.name}` })),
                h('div', { class: 'f-ctl' }, nameIn)),
              h('div', { class: 'f-row' },
                h('div', { class: 'f-label' }, '条目名（顶层键）', h('div', { class: 'f-desc', text: curKey ? `当前 ${curKey}；留空或不变则不改` : '定义行形态无法解析，请在源码框直接改' })),
                h('div', { class: 'f-ctl' }, keyIn)),
              h('div', { style: 'display:flex;gap:10px;margin-top:12px' },
                h('button', { class: 'btn block', text: '取消', onclick: () => close() }),
                h('button', { class: 'btn block pri', text: '加入待保存', onclick: () => {
                  const nm = nameIn.value.trim();
                  const nk = keyIn.value.trim();
                  if (nm === a.name && nk === (curKey || '')) { close(); return; }   // 什么都没改
                  if (nm !== a.name) {
                    if (!/^[A-Za-z_][A-Za-z0-9_.\-]*$/.test(nm)) { ntoast('锚点名不合法'); return; }
                    if (graph.anchors.some(x => x.name === nm)) { ntoast(`&${nm} 已被占用`); return; }
                  }
                  let keyRename = null;
                  if (curKey && nk && nk !== curKey) {
                    // 键合法性用 YAML 往返探测：解析后键不变形才收（中文键如「代理合集」也合法）
                    let probeKey = null;
                    try {
                      const probe = jsyaml.load(nk + ': 1');
                      probeKey = probe && typeof probe === 'object' && !Array.isArray(probe) ? Object.keys(probe)[0] : null;
                    } catch (e) {}
                    if (probeKey !== nk) { ntoast('条目名不合法（YAML 解析会变形），请换一个'); return; }
                    if (state.cfg && Object.prototype.hasOwnProperty.call(state.cfg, nk)) { ntoast(`顶层键「${nk}」已存在，改后会出现重复键`); return; }
                    keyRename = { anchor: nm !== a.name ? nm : a.name, from: curKey, to: nk };
                  }
                  const op = { kind: 'global' };
                  if (nm !== a.name) op.rename = [[a.name, nm]];
                  if (keyRename) op.keyRename = [keyRename];
                  if (!op.rename && !op.keyRename) { close(); return; }
                  if (!applyOpNow(op)) return;
                  close();
                  afterOp();
                } })));
          }),
          actBtn('删除', () => {
            if (a.refs.length) { ntoast(`&${a.name} 还有 ${a.refs.length} 处引用，先迁走再删（可点引用行定位）`); return; }
            confirmSheet('删除锚点定义', `移除 &${a.name} 及其所在的顶层定义块（整块删干净，不留「条目名: 值」残块），面板和源码立即更新；只有该条目是 mihomo 配置段（mixed-port / dns / proxies 等）时才保留块体、仅摘 &名。点顶部「保存」才写入文件。`, '加入待保存', () => {
              const op = { kind: 'global', drop: [a.name] };
              if (!applyOpNow(op)) return;
              afterOp();
            }, '取消', true);
          }))));
    });
    graph.danglers.forEach(d => {
      body.append(h('div', { class: 'anc-item' },
        h('div', { class: 'anc-head' },
          h('code', { class: 'anc-name', text: '*' + d.name, title: '*' + d.name }), badge('悬空引用', 'r')),
        h('div', { class: 'anc-def', style: 'cursor:default' },
          h('span', { class: 'anc-def-path', text: `${d.refs.length} 处引用没有对应 &${d.name} 定义` })),
        h('div', { class: 'anc-refs' },
          ...d.refs.slice(0, 6).map(r => h('div', { class: 'anc-ref' },
            h('span', { class: 'anc-ref-kind', text: r.merge ? '继承' : '引用' }),
            h('span', { class: 'anc-ref-path', text: r.path, title: r.path, onclick: () => jumpTo(r.line) }),
            h('span', { class: 'anc-ln', text: 'L' + r.line, onclick: () => jumpTo(r.line) }),
            h('button', { class: 'anc-mini', text: '改', title: '编辑这一行悬空引用（可视化/文本）', onclick: (ev) => { ev.stopPropagation(); refEditSheet(d, r); } }))))));
    });
  };
  const syncToolsDraft = () => {
    syncSrcEditor();                                          // 源码弹层（全局单例）跟草稿对齐
    if (toolsAnchorOpen) renderKeepScroll(renderAnchorBody);   // 收起时不白扫锚点
  };
  el.append(groupTitle('锚点可视化（YAML &定义 / *引用）'), anchorCard);
  el._toolsUnsub = onConfigDraftChange(syncToolsDraft);
  syncToolsDraft();

  // 浏览器 / 热点共享设备访问
  el.append(groupTitle('面板服务（本机 / 远程访问）'));
  el.append(webAccessCard());

  // 网络匹配
  el.append(groupTitle('网络匹配'));
  el.append(netMatchCard());

  // 备份恢复
  el.append(groupTitle('备份'));
  const bk = card();
  const bkListBox = h('div', { class: 'logbox', style: 'max-height:160px', text: '点击「加载列表」查看自动备份…' });
  const loadBkBtn = h('button', { class: 'btn sm', text: '加载列表', onclick: async () => {
    const r = await shell(`ls -1t ${WORKDIR}/backup/ 2>/dev/null | head -20`);
    bkListBox.textContent = r.stdout.trim() || '暂无备份（首次保存配置时会自动创建）';
  } });
  const bkRestore = h('button', { class: 'btn sm ok', text: '恢复最新备份', onclick: () => confirmSheet('恢复备份',
    '用最新备份替换当前草稿？面板和源码立即更新，点顶部「保存」才覆盖文件；服务运行中将重启应用。', '恢复', async () => {
      const r = await shell(`f=$(ls -1t ${WORKDIR}/backup/config-*.yaml 2>/dev/null | head -1); [ -n "$f" ] && cat "$f"`);
      if (r.errno !== 0 || !(r.stdout || '').trim()) { uiToast('没有可恢复的备份', 3000); return; }
      if (applyConfigDraft(r.stdout, { resetTransparentMode: true })) uiToast('备份已加入草稿，点顶部「保存」应用；服务运行中将重启');
    }) });
  const DEFAULT_CFG = `${MODDIR}/data/config.yaml`;
  const bkDefault = h('button', { class: 'btn sm', text: '恢复默认配置', onclick: () => confirmSheet('恢复默认配置',
    '用模块内置默认配置替换当前草稿？现有节点 / 规则 / 订阅将被替换。\n面板和源码立即更新，点顶部「保存」才覆盖文件；服务运行中将重启应用，保存前可点「放弃」撤回。',
    '恢复默认', async () => {
      const r = await readText(DEFAULT_CFG);
      if (r.errno !== 0 || !(r.stdout || '').trim() || r.stdout.trim() === '__READ_FAIL__') {
        uiToast(`未找到默认配置：${DEFAULT_CFG}`, 3600); return;
      }
      if (applyConfigDraft(r.stdout, { resetTransparentMode: true })) uiToast('默认配置已加入草稿，点顶部「保存」应用；服务运行中将重启');
    }, '取消', true) });
  bk.append(h('div', { style: 'display:flex;gap:8px;margin-bottom:10px;flex-wrap:wrap' }, loadBkBtn, bkRestore, bkDefault), bkListBox);
  el.append(bk);

  el.append(groupTitle('服务操作耗时'));
  const actionTraceBox = h('pre', { class: 'logbox', style: 'max-height:220px;white-space:pre-wrap', text: '点击读取最近一次启停/重启的阶段耗时（毫秒）。HTTP 往返耗时见下方界面日志。' });
  const actionTraceCard = card();
  const readActionTrace = async () => {
    const r = await cmdline('action-trace');
    actionTraceBox.textContent = String(r?.stdout || '').trim() || '暂无记录；请先在状态页操作一次总开关或重启服务。';
  };
  actionTraceCard.append(h('div', { style: 'display:flex;gap:8px;margin-bottom:10px' },
    h('button', { class: 'btn sm', text: '读取耗时', onclick: readActionTrace }),
    h('button', { class: 'btn sm', text: '复制耗时', onclick: async () => { await readActionTrace(); await copyText(actionTraceBox.textContent); uiToast('已复制'); } })), actionTraceBox);
  el.append(actionTraceCard);

  // 界面日志（排障用）：磁盘 run/webui.log 与浏览器缓存两处，任取其一都能看
  el.append(groupTitle('界面日志（普通信息 · 调试 · 警告 · 错误）'));
  const lg = card();
  const lgBox = h('pre', { class: 'logbox', style: 'max-height:220px;white-space:pre-wrap;word-break:break-all',
    text: '点击「查看日志」加载。普通操作提示、调试信息、警告与错误都会记录；日志有容量上限，敏感内容会尽力脱敏。执行通道异常时仍保留浏览器本地记录。' });
  const loadLog = async () => {
    await flushUiLogNow();
    let disk = '';
    if (!DEMO) {
      const rd = await readText(`${WORKDIR}/run/webui.log`);
      const t = (rd && rd.stdout) || '';
      disk = t.includes('__READ_FAIL__') ? '' : t;
    }
    const mem = uiLogBuffer();
    const fails = uiLogDiskFailed();
    const parts = [];
    if (fails > 0) parts.push(`⚠ 有 ${fails} 条日志写不进磁盘（执行通道异常），下面「浏览器本地」一段仍然完整。`);
    parts.push(`----- 磁盘 ${WORKDIR}/run/webui.log -----`, disk.trim() || '(空 / 尚未生成)');
    parts.push('', '----- 浏览器本地留存 -----', mem.trim() || '(空)');
    lgBox.textContent = parts.join('\n');
  };
  lg.append(h('div', { style: 'display:flex;gap:8px;margin-bottom:10px;flex-wrap:wrap' },
    h('button', { class: 'btn sm', text: '查看日志', onclick: loadLog }),
    h('button', { class: 'btn sm', text: '复制日志', onclick: async () => {
      await loadLog();
      await copyText(`【Mihomo 界面日志】\n模块: ${state.moduleVersion || '未知'}\nUA: ${navigator.userAgent}\n\n${lgBox.textContent}`);
      uiToast('已复制');
    } }),
    h('button', { class: 'btn sm danger', text: '清空日志', onclick: () => confirmSheet('清空界面日志', '将同时清除磁盘与浏览器本地留存的日志记录。', '清空', async () => {
      await clearUiLog();
      lgBox.textContent = '(已清空)';
      uiToast('已清空');
    }, '取消', true) }),
  ), lgBox);
  el.append(lg);



  // 关于
  el.append(groupTitle('关于'));
  const about = card();
  about.append(
    h('div', { class: 'card-head' }, h('h3', { text: 'Mihomo' }), badge(state.moduleVersion || '未知', 'b')),
    h('div', { class: 'kv' }, h('span', { class: 'k', text: '配置路径' }), h('span', { class: 'v', text: CONFIG_PATH })),
    h('div', { class: 'kv' }, h('span', { class: 'k', text: '工作目录' }), h('span', { class: 'v', text: WORKDIR })),
    h('div', { class: 'kv' }, h('span', { class: 'k', text: '模块目录' }), h('span', { class: 'v', text: MODDIR })),
  );
  el.append(about);
}


// 外链统一出口：mihomo.sh 的 open-url 子命令，由 root shell 用 am 拉起系统浏览器 / QQ。
// App 内嵌 WebView 不实现多窗口，window.open / target=_blank 点了不会有任何反应，必须走这条路。
async function openExternalUrl(url, label) {
  try {
    const r = await cmdline('open-url ' + shq(url), { timeout: 15000 });
    const text = (String((r && r.stdout) || '') + ' ' + String((r && r.stderr) || '')).replace(/\s+/g, ' ').trim();
    if (!(r && r.errno) && /Starting:/.test(text)) { uiToast('已交给外部应用打开', 1600); return true; }
    throw new Error(text || ('errno=' + String(r && r.errno)));
  } catch (e) {
    Promise.resolve(copyText(url)).catch(() => {});
    uiToast('没能调起外部应用，链接已复制', 2600);
    uiLog((label || '外链') + '打开失败: ' + ((e && e.message) || e));
    return false;
  }
}


// ============================================================
// 面板服务卡片
// 面板本身就是一套常驻 HTTP 服务（管理器跳转 + 浏览器共用同一份页面）。
// 本卡管理：远程访问范围（局域网可见 / 仅本机）、监听端口、访问令牌、
// 访问地址与二维码。服务常驻运行，不提供“关闭服务”——管理器界面依赖它。
// ============================================================

// 网卡名 → 人话。判断顺序有讲究：ap/热点类要排在 wlan 前面，
// 否则 ap0 之类会被 wlan 前缀规则抢走，显示成「Wi-Fi」误导用户。
function ifaceLabel(name) {
  const n = String(name || '').toLowerCase();
  if (n === 'lo' || n === 'lo0')          return { text: '本机浏览器', icon: '📲', hot: false, local: true };
  if (/^(ap|softap|swlan|wlan1)/.test(n)) return { text: '手机热点', icon: '📶', hot: true };
  if (/^(wlan|wifi|wl)/.test(n))          return { text: 'Wi-Fi', icon: '📡', hot: false };
  if (/^(rndis|usb|ncm)/.test(n))         return { text: 'USB 网络共享', icon: '🔌', hot: true };
  if (/^(bt-pan|bnep)/.test(n))           return { text: '蓝牙共享', icon: '🅱', hot: true };
  if (/^(eth|enp|en)/.test(n))            return { text: '以太网', icon: '🖧', hot: false };
  if (/^(rmnet|ccmni|v4-rmnet|ppp)/.test(n)) return { text: '移动数据', icon: '📱', hot: false };
  if (/^(tun|utun|clash|meta)/.test(n))   return { text: '虚拟网卡（VPN/TUN）', icon: '🌀', hot: false };
  return { text: name, icon: '🔗', hot: false };
}

// 地址排序：热点 / Wi-Fi 这类真正能用的排前面，虚拟网卡与移动数据沉底
function addrRank(name) {
  const l = ifaceLabel(name);
  if (l.hot) return 0;
  if (l.local) return 2.5;                 // 本机地址排在真实网卡之后、虚拟/移动数据之前
  if (l.text === 'Wi-Fi' || l.text === '以太网') return 1;
  if (l.text.startsWith('虚拟') || l.text.startsWith('移动')) return 3;
  return 2;
}

function webAccessCard() {
  // 就地清理上一实例（重渲染场景）。旧方案是在 document.body 上挂 subtree MutationObserver——
  // 切页/日志流的每个 DOM 变动都要跑一遍回调，本身就成了全局帧税。
  if (webAccessDispose) { try { webAccessDispose(); } catch (e) { } }
  const c = card();
  const st = badge('读取中…', 'b');
  // 说明行按状态显隐：运行态不显示（状态徽标 + 地址列表自解释），
  // 未开启/异常态才出现（那里是唯一的解释文案位置）
  const hint = h('div', { class: 'note', style: 'margin-top:0' });
  hint.hidden = true;
  const portInput = h('input', { type: 'number', value: '8080', style: 'width:96px', min: '1', max: '65535' });
  const remoteBox = h('div', {});
  const authBox = h('div', {});
  const addrBox = h('div', {});
  const qrBox = h('div', { class: 'qr-box', hidden: true });
  const actionRow = h('div', { style: 'display:flex;gap:10px;margin-top:12px' });
  const subRow = h('div', { style: 'display:flex;gap:8px;margin-top:8px;flex-wrap:wrap' });

  let cur = null;
  let busy = false;            // 用户操作进行中：事件刷新让位，避免与之争抢执行桥
  let lastSig = '';       // 地址签名：内容没变就不重绘，避免事件刷新时闪烁

  // 二维码：给一条地址，弹出大图，另一台设备扫码直接进
  const showQr = (url) => {
    const svg = qrSvg(url, { size: 260 });
    openSheet('扫码访问',
      h('div', { style: 'display:flex;flex-direction:column;align-items:center;gap:12px;padding:4px 0 2px' },
        svg ? h('div', { class: 'qr-pane', html: svg })
            : h('div', { class: 'note warn', text: '地址过长，无法生成二维码，请直接复制链接' }),
        h('div', { style: 'font-size:12.5px;color:var(--text-3);text-align:center;word-break:break-all;font-family:ui-monospace,monospace', text: url }),
        h('div', { class: 'note', style: 'text-align:center', text: '用另一台设备的相机 / 浏览器扫码即可打开。' })),
      h('div', { style: 'display:flex;gap:10px;margin-top:14px' },
        h('button', { class: 'btn block', text: '复制链接', onclick: () => copyAddr(url) }),
        h('button', { class: 'btn block pri', text: '完成', onclick: () => closeSheet() })));
  };

  // 复制地址：无论走 clipboard API 还是 execCommand 回退，都明确给出 toast 反馈
  const copyAddr = async (url) => {
    const ok = await copyText(url);
    if (ok) uiToast('✅ 地址已复制：' + url, 2600);
    else uiToast('复制失败，请长按地址手动复制', 3200);
  };

  const renderAddrs = (j) => {
    addrBox.innerHTML = '';
    qrBox.innerHTML = '';
    qrBox.hidden = true;
    if (!j.running) return;

    const list = (j.urls || []).slice().sort((a, b) => addrRank(a.iface) - addrRank(b.iface));
    // 标题行只有灯 + 文案：自动扫描（事件 + 2 秒轮询）已恢复，不再需要手点刷新
    addrBox.append(h('div', { class: 'sec-cap' }, '访问地址',
      h('span', { class: 'scan-dot' }),
      h('span', { class: 'scan-tip', text: '网络变化自动刷新' })));
    if (j.bind === 'local') {
      addrBox.append(note('远程访问已关闭：服务仅监听 127.0.0.1，管理器与本机浏览器可用，局域网其他设备连不上。', 'warn'));
    }
    if (!list.length) {
      addrBox.append(note('未检测到任何可用地址，请确认服务是否正常运行。', 'warn'));
      return;
    }

    list.forEach((u) => {
      const lb = ifaceLabel(u.iface);
      // 本机回环给「打开」而不是二维码 —— 扫 127.0.0.1 到别的设备上是打不开的
      const act = lb.local
        ? h('button', { class: 'btn xs pri', text: '打开', onclick: (e) => { e.stopPropagation(); window.open(u.url, '_blank'); } })
        : h('button', { class: 'btn xs pri', text: '二维码', onclick: (e) => { e.stopPropagation(); showQr(u.url); } });
      const row = h('div', { class: 'addr-row' },
        h('div', { class: 'addr-ic', text: lb.icon }),
        h('div', { class: 'addr-main' },
          h('div', { class: 'addr-name' }, lb.text,
            lb.hot ? badge('共享设备可用', 'g') : null,
            lb.local ? badge('仅本设备', 'b') : null,
            h('span', { class: 'addr-if', text: u.iface })),
          h('div', { class: 'addr-url', text: 'http://' + u.ip + ':' + j.port + '/' })),
        h('div', { class: 'addr-acts' },
          h('button', { class: 'btn xs', text: '复制', onclick: (e) => { e.stopPropagation(); copyAddr(u.url); } }),
          act));
      row.onclick = () => (lb.local ? window.open(u.url, '_blank') : showQr(u.url));
      addrBox.append(row);
    });

    // 首选地址的二维码直接摊开，最常见用法（拿另一台设备扫）零点击完成。
    // 本机回环地址排除在外：扫过去别的设备根本连不上。
    const first = list.find(u => !ifaceLabel(u.iface).local);
    if (!first) {
      addrBox.append(note('目前只有本机地址可用 —— 连接 Wi-Fi 或打开手机热点后，供其他设备访问的地址会自动出现。', 'warn'));
      return;
    }
    const svg = qrSvg(first.url, { size: 168 });
    if (svg) {
      qrBox.hidden = false;
      qrBox.append(
        h('div', { class: 'qr-pane sm', html: svg }),
        h('div', { class: 'qr-side' },
          h('div', { class: 'qr-title', text: '扫码即可打开' }),
          h('div', { class: 'qr-sub', text: ifaceLabel(first.iface).text + ' · ' + first.ip + ':' + j.port }),
          h('div', { class: 'qr-sub', text: j.auth ? '链接内含访问令牌，扫码后无需再输入。' : '当前未启用令牌，扫码直接进入。' })));
    }
  };

  // ---- 远程访问：开关决定监听范围（服务本身常驻，关掉的只是局域网可见性） ----
  const renderRemote = (j) => {
    remoteBox.innerHTML = '';
    const on = j.bind !== 'local';
    const sw = switchCtl(on, async (v) => {
      busy = true;
      try {
        await cmdline('webui-remote ' + (v ? 'true' : 'false'));
        uiToast(v ? '已开启远程访问（局域网可进）' : '已关闭远程访问（仅本机）', 2600);
      } finally { busy = false; }
      refresh();
    });
    remoteBox.append(h('div', { class: 'f-row' },
      h('div', { class: 'f-label' }, '远程访问',
        h('div', { class: 'f-desc', text: on
          ? '监听 0.0.0.0：同一 Wi-Fi / 热点下的设备可用浏览器远程管理。请只在可信网络下开启。'
          : '仅监听 127.0.0.1：管理器与本机浏览器可用，局域网其他设备连不上。' })),
      h('div', { class: 'f-ctl' }, sw)));
  };

  // ---- 访问令牌：开关 + 自定义（默认关闭） ----
  const editToken = () => {
    const inp = h('input', { type: 'text', value: cur ? cur.token : '', placeholder: '4 位以上，字母/数字/-_.~',
      style: 'width:100%', spellcheck: false, autocapitalize: 'off', autocomplete: 'off' });
    openSheet('自定义访问令牌',
      h('div', { class: 'note', text: '设置一个便于手输的口令（默认为 mihomo）。修改后，已授权的浏览器需要用新令牌重新进入。' }),
      inp,
      h('div', { style: 'display:flex;gap:8px;margin-top:10px;flex-wrap:wrap' },
        h('button', { class: 'btn sm', text: '随机生成', onclick: async () => {
          await cmdline('webui-token-random'); closeSheet(); uiToast('已生成随机令牌'); refresh();
        } })),
      h('div', { style: 'display:flex;gap:10px;margin-top:14px' },
        h('button', { class: 'btn block', text: '取消', onclick: () => closeSheet() }),
        h('button', { class: 'btn block pri', text: '保存', onclick: async () => {
          const v = String(inp.value || '').trim();
          const r = await cmdline('webui-token-set ' + shq(v));
          const line = (r.stdout || r.stderr || '').split('\n').find(x => x.trim()) || '';
          if (/^ERR/.test(line)) { uiToast(line, 3600); return; }
          closeSheet(); uiToast('令牌已更新'); refresh();
        } })));
  };

  const renderAuth = (j) => {
    authBox.innerHTML = '';
    const sw = switchCtl(!!j.auth, async (v) => {
      await cmdline('webui-auth ' + (v ? 'true' : 'false'));
      uiToast(v ? '已启用访问令牌' : '已关闭访问令牌', 2600);
      refresh();
    });
    authBox.append(h('div', { class: 'f-row' },
      h('div', { class: 'f-label' }, '访问令牌',
        h('div', { class: 'f-desc', text: j.auth ? '需要令牌才能访问，链接与二维码已自动带上' : '默认关闭：同网段设备直接用 IP:端口 即可打开（开启后默认令牌 mihomo）' })),
      h('div', { class: 'f-ctl' }, sw)));
    if (j.auth) {
      authBox.append(h('div', { class: 'kv' },
        h('span', { class: 'k', text: '当前令牌' }),
        h('span', { class: 'v', style: 'display:flex;gap:8px;align-items:center;min-width:0' },
          h('span', { style: 'font-family:ui-monospace,monospace;word-break:break-all', text: j.token }),
          h('button', { class: 'btn xs', text: '修改', onclick: editToken }))));
    }
  };

  const render = (j) => {
    cur = j;
    actionRow.innerHTML = '';
    subRow.innerHTML = '';
    remoteBox.innerHTML = '';
    authBox.innerHTML = '';
    addrBox.innerHTML = '';
    qrBox.hidden = true;

    if (!j) {
      st.className = 'badge r'; st.textContent = '不可用';
      hint.hidden = false; hint.textContent = '无法读取服务状态，请稍后重试。';
      subRow.append(h('button', { class: 'btn sm', text: '重试', onclick: refresh }));
      return;
    }
    if (!j.httpd) {
      st.className = 'badge r'; st.textContent = '环境不支持';
      hint.hidden = false;
      hint.innerHTML = '未找到带 <b>httpd</b> 的 busybox。已自动查找 PATH、Magisk（/data/adb/magisk/busybox）、KernelSU、APatch 与 busybox-ndk 模块；都没有则请安装 Busybox 后重试。';
      subRow.append(h('button', { class: 'btn sm', text: '重新检测', onclick: refresh }));
      return;
    }

    renderRemote(j);
    renderAuth(j);

    if (j.running) {
      const localOnly = j.bind === 'local';
      st.className = 'badge g'; st.textContent = '运行中 · :' + j.port + (localOnly ? ' · 仅本机' : '');
      hint.hidden = true;   // 运行态说明已按需求去除：徽标（运行中·端口）+ 地址列表自解释
      // 重启：改端口/令牌后要生效，以及「更新模块后 httpd 还是旧进程」时手动重建。
      const restartBtn = h('button', { class: 'btn block', text: '⟳ 重启服务', onclick: async () => {
        restartBtn.disabled = true; restartBtn.textContent = '重启中…';
        busy = true;
        try {
          const r = await cmdline('webui-restart-json');
          const nj = parseJsonLoose(r && r.stdout);
          if (nj && nj.running) { uiToast('服务已重启'); lastSig = JSON.stringify(nj); render(nj); }
          else {
            const line = (r.stderr || r.stdout || '').split('\n').find(x => /^ERR/.test(x.trim())) || '';
            uiToast(line || '重启失败，请重试', 4000);
            await refresh();
          }
        } finally { busy = false; }
      } });
      actionRow.append(restartBtn);
      renderAddrs(j);
    } else {
      st.className = 'badge'; st.textContent = '未运行';
      hint.hidden = false;
      hint.textContent = '面板服务未在运行。管理器界面与浏览器访问都依赖它，点下面按钮拉起（开关监听通常也会自动拉起）。';
      const startBtn = h('button', { class: 'btn block pri', text: '▶ 启动面板服务', onclick: async () => {
        startBtn.disabled = true; startBtn.textContent = '正在启动…';
        busy = true;                       // 期间不让事件刷新插队
        try {
          // 用 -json 变体：启动 + 取状态一次往返完成，省掉一次执行桥调用。
          const r = await cmdline('webui-start-json');
          const j = parseJsonLoose(r && r.stdout);
          if (j && j.running) {
            uiToast('面板服务已启动');
            lastSig = JSON.stringify(j);
            if (j.port && document.activeElement !== portInput) portInput.value = j.port;
            render(j);                     // 直接用返回的状态渲染，无需再查一次
          } else {
            const line = (r.stderr || r.stdout || '').split('\n').find(x => /^ERR/.test(x.trim())) || '';
            uiToast(line || '启动失败，请重试', 4000);
            await refresh();
          }
        } finally { busy = false; }
      } });
      actionRow.append(startBtn);
    }
  };

  const refresh = async () => {
    const r = await cmdline('webui-status');
    const j = parseJsonLoose(r && r.stdout);
    if (j && j.port && document.activeElement !== portInput) portInput.value = j.port;
    lastSig = j ? JSON.stringify(j) : '';
    render(j);
  };

  // 状态刷新：打开卡片取一次；之后事件即时补取 + 可见时 2 秒轮询兜底，
  // 平时也可点「刷新」按钮。轮询只在盯着工具页看时才发桥调用（见下方守卫）。
  // 只有内容真的变了才重绘（否则二维码闪烁、按钮点不动）。
  const eventScan = async () => {
    if (document.visibilityState !== 'visible') return;
    if (!c.isConnected) return;
    if (document.getElementById('sheet') && !document.getElementById('sheet').hidden) return;
    if (document.getElementById('page-tools')?.hidden) return;   // 人不在工具页：事件压后
    if (userScrollingOrEditing()) return;   // 滚动/拖动/编辑中：让位给手势
    if (!cur || !cur.running) return;   // 服务未运行时没有任何可取
    if (busy) return;   // 用户正在执行操作时跳过本轮
    const r = await cmdline('webui-status');
    const j = parseJsonLoose(r && r.stdout);
    if (!j) return;
    const sig = JSON.stringify(j);
    if (sig === lastSig) return;
    lastSig = sig;
    if (j && j.port && document.activeElement !== portInput) portInput.value = j.port;
    render(j);
  };
  // 即时生效：热点开关、Wi-Fi 切换、页面回到前台时立即取一次，
  // 立即查一次 + 80/600ms 补两次（网卡 IP 刚分配时可能第一次还拿不到）。
  const triggerImmediateScan = () => {
    if (!c.isConnected || !cur || !cur.running) return;
    if (document.getElementById('page-tools')?.hidden) return;   // 人不在工具页：事件压后（回到页面时 onVis 会补取）
    if (busy) return;
    eventScan();
    setTimeout(eventScan, 80);
    setTimeout(eventScan, 600);
  };

  // 「应用」：先本地校验格式，再交给后端做占用检测（占用与否要看设备真实的 socket
  // 表，前端看不到），检测通过才落盘并重建服务。端口被占用时后端整段拒绝、设置
  // 保持不变，这里把输入框拨回当前端口，免得界面停在「看起来已经改好了」的假象。
  const portBtn = h('button', { class: 'btn xs', text: '应用', onclick: async () => {
    const v = String(portInput.value || '').trim();
    if (!/^\d{1,5}$/.test(v) || +v < 1 || +v > 65535) { uiToast('端口范围 1-65535，请填数字', 3200); return; }
    if (cur && String(cur.port) === v) { uiToast('端口未变更'); return; }
    if (busy) return;                     // 上一轮还没回来：不并发发同一条改端口命令
    busy = true;                          // 期间让位给本次操作（与事件刷新互斥）
    const btnText = portBtn.textContent;
    portBtn.disabled = true;
    portBtn.textContent = '检测中…';       // 后端要先看端口占用，慢设备上要等一下
    try {
      const r = await cmdline('webui-port ' + v);
      const line = (r.stdout || r.stderr || '').split('\n').find(x => x.trim()) || '';
      if (/^ERR/.test(line) || !line || (r.errno != null && r.errno !== 0 && !/^OK/.test(line))) {
        if (cur && cur.port) portInput.value = cur.port;   // 未生效：输入框回到真实值
        uiToast(/^ERR/.test(line) ? line : ('端口修改失败：' + (line || '无响应')), 4800);
        return;
      }
      const host = (typeof location !== 'undefined' && location.hostname) || '127.0.0.1';
      uiToast('端口已设为 ' + v + '，服务已重建。正在跳转…', 4000);
      // 端口换了 = 服务搬了家：当前页面还连着旧端口，后续请求会失败。
      // 延迟 1.2 秒让新 httpd 就绪后自动跳转到新端口，免得用户卡在旧端口的死页面上
      setTimeout(() => {
        try {
          if (typeof location !== 'undefined' && location.port && location.port !== v) {
            const newUrl = location.protocol + '//' + location.hostname + ':' + v + (location.pathname || '/') + location.search + location.hash;
            location.href = newUrl;
          }
        } catch (e) {}
      }, 1200);
    } finally {
      portBtn.disabled = false;
      portBtn.textContent = btnText;
      busy = false;
    }
  } });

  // 卡体收起时整体隐藏（与源码/锚点卡同构）；卡头常驻「标题 + 状态徽标 + 开关」，
  // 收起也始终看得到服务运行状态——内部刷新只动徽标与卡体内容，不碰卡头节点。
  const webBody = h('div', {},
    hint,
    h('div', { class: 'kv' }, h('span', { class: 'k', text: '监听端口' }),
      h('span', { class: 'v', style: 'display:flex;gap:8px;align-items:center' }, portInput, portBtn)),
    remoteBox,
    authBox,
    addrBox,
    qrBox,
    actionRow,
    subRow,
  );
  webBody.hidden = !toolsWebOpen;
  let webToggleBtn = null;
  const webHead = h('div', { class: 'card-head' }, h('h3', { text: '面板服务' }),
    h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-left:auto;justify-content:flex-end' }, st,
      (webToggleBtn = cardToggle(toolsWebOpen, () => setWebOpen(!toolsWebOpen)))));
  const setWebOpen = (v) => {
    toolsWebOpen = !!v;
    webBody.hidden = !toolsWebOpen;                 // [hidden] 在 style.css 里是 !important
    webHead.style.marginBottom = toolsWebOpen ? '' : '0';
    if (webToggleBtn) syncToggleBtn(webToggleBtn, toolsWebOpen);
  };
  setWebOpen(toolsWebOpen);
  c.append(webHead, webBody);
  bindCollapsibleCard(c, webHead, webBody, webToggleBtn, () => setWebOpen(!toolsWebOpen));
  refresh();
  // 自动扫描：事件（网络/可见性/切回前台）即时补取 + 可见时 2 秒轮询兜底。
  // 轮询是必需的：开/关热点这类网卡增减在 WebView 里不触发任何事件（不断网、
  // 不切连接类型），纯事件驱动等于没有自动刷新。eventScan 开头的守卫保证人
  // 不在工具页/滚屏/忙时一次桥调用都不发，只有盯着看时才每 2 秒查一次。
  const scanTimer = setInterval(() => { eventScan(); }, 2000);
  const onVis = () => { if (document.visibilityState === 'visible' && c.isConnected) triggerImmediateScan(); };
  const onNet = () => triggerImmediateScan();
  const onFocus = () => triggerImmediateScan();
  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('online', onNet);
  window.addEventListener('offline', onNet);
  window.addEventListener('focus', onFocus);
  window.addEventListener('pageshow', onNet);
  // 部分浏览器热点开启会触发 connection 变化
  try {
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (conn && conn.addEventListener) conn.addEventListener('change', onNet);
  } catch (e) {}
  webAccessDispose = () => {
    try { clearInterval(scanTimer); } catch (e) {}
    document.removeEventListener('visibilitychange', onVis);
    window.removeEventListener('online', onNet);
    window.removeEventListener('offline', onNet);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('pageshow', onNet);
    try {
      const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      if (conn && conn.removeEventListener) conn.removeEventListener('change', onNet);
    } catch (e) {}
    webAccessDispose = null;
  };
  return c;
}

// ============================================================
// 网络匹配卡片（根据当前 Wi-Fi / 移动数据自动启停内核服务）
// ============================================================
function netMatchCard() {
  const c = card();
  const st = badge('读取中…', 'b');
  const body = h('div', {});
  let curCfg = { enabled: false, on_match: 'start', on_mismatch: 'stop', log: false, rules: [] };
  let netStatus = null;
  let logBoxEl = null;
  let noteEl = null;

  const updateStatusBadge = () => {
    st.className = `badge ${curCfg.enabled ? 'g' : ''}`;
    st.textContent = curCfg.enabled ? (netStatus && netStatus.matched ? '已启用 · 匹配中' : '已启用 · 未匹配') : '未启用';
    if (noteEl && netStatus) {
      const netDesc = [
        netStatus.wifi ? `Wi-Fi (${netStatus.ssid || '已连接'}${netStatus.bssid ? ' · ' + netStatus.bssid : ''})` : null,
        netStatus.cellular ? `蜂窝数据 (SIM ${netStatus.sim || 1}${netStatus.mcc_mnc ? ' · ' + netStatus.mcc_mnc : ''})` : null,
      ].filter(Boolean).join(' + ') || '无网络连接';
      noteEl.textContent = `当前网络: ${netDesc} | 匹配状态: ${netStatus.matched ? '已命中条件' : '未命中条件'}`;
    }
  };

  const pollStatusOnly = async () => {
    if (!c.isConnected || document.visibilityState !== 'visible') return;
    if (document.getElementById('page-tools')?.hidden) return;
    try {
      const rSt = await cmdline('netmatch-status');
      const jSt = parseJsonLoose(rSt && rSt.stdout);
      if (jSt) {
        netStatus = jSt;
        updateStatusBadge();
      }
      if (curCfg.log && logBoxEl) {
        const rLog = await cmdline('netmatch-log');
        if (logBoxEl) logBoxEl.textContent = (rLog && rLog.stdout) || '暂无日志';
      }
    } catch (e) {}
  };

  const loadData = async () => {
    try {
      const [rCfg, rSt] = await Promise.all([
        cmdline('netmatch-get'),
        cmdline('netmatch-status'),
      ]);
      const jCfg = parseJsonLoose(rCfg && rCfg.stdout);
      if (jCfg) curCfg = { ...curCfg, ...jCfg };
      netStatus = parseJsonLoose(rSt && rSt.stdout);
      render();
    } catch (e) {
      st.className = 'badge r'; st.textContent = '读取失败';
    }
  };

  const saveConfig = async () => {
    try {
      await cmdline(`netmatch-set ${shq(JSON.stringify(curCfg))}`);
      uiToast('网络匹配设置已更新');
      await loadData();
    } catch (e) {
      uiToast('保存失败: ' + (e?.message || e), 3000);
    }
  };

  const render = () => {
    body.innerHTML = '';
    updateStatusBadge();

    // 1. 启用网络匹配
    const enableSw = switchCtl(!!curCfg.enabled, async (v) => {
      curCfg.enabled = !!v;
      render();
      await saveConfig();
    });
    body.append(h('div', { class: 'f-row' },
      h('div', { class: 'f-label' }, '启用网络匹配',
        h('div', { class: 'f-desc', text: '开启后根据当前网络类型/SSID/运营商自动启停内核' })),
      h('div', { class: 'f-ctl' }, enableSw)));

    // 2. 网络匹配时
    const onMatchSel = selectCtl([['start', '启用服务'], ['stop', '停止服务']], curCfg.on_match || 'start', { title: '网络匹配时' });
    onMatchSel.addEventListener('change', async () => {
      curCfg.on_match = onMatchSel.value;
      await saveConfig();
    });
    body.append(h('div', { class: 'f-row' },
      h('div', { class: 'f-label' }, '网络匹配时'),
      h('div', { class: 'f-ctl' }, onMatchSel)));

    // 3. 网络未匹配时
    const onMismatchSel = selectCtl([['stop', '停止服务'], ['start', '启用服务'], ['none', '不执行操作']], curCfg.on_mismatch || 'stop', { title: '网络未匹配时' });
    onMismatchSel.addEventListener('change', async () => {
      curCfg.on_mismatch = onMismatchSel.value;
      await saveConfig();
    });
    body.append(h('div', { class: 'f-row' },
      h('div', { class: 'f-label' }, '网络未匹配时'),
      h('div', { class: 'f-ctl' }, onMismatchSel)));

    // 4. 启用网络控制日志
    const logSw = switchCtl(!!curCfg.log, async (v) => {
      curCfg.log = !!v;
      render();
      await saveConfig();
    });
    body.append(h('div', { class: 'f-row' },
      h('div', { class: 'f-label' }, '启用网络控制日志',
        h('div', { class: 'f-desc', text: '在状态变更及启停动作触发时记录运行日志' })),
      h('div', { class: 'f-ctl' }, logSw)));

    // 5. 当前网络状态摘要
    const netDesc = [
      netStatus?.wifi ? `Wi-Fi (${netStatus.ssid || '已连接'}${netStatus.bssid ? ' · ' + netStatus.bssid : ''})` : null,
      netStatus?.cellular ? `蜂窝数据 (SIM ${netStatus.sim || 1}${netStatus.mcc_mnc ? ' · ' + netStatus.mcc_mnc : ''})` : null,
    ].filter(Boolean).join(' + ') || '无网络连接';
    noteEl = h('div', { class: 'note', style: 'margin: 8px 0', text: `当前网络: ${netDesc} | 匹配状态: ${netStatus?.matched ? '已命中条件' : '未命中条件'}` });
    body.append(noteEl);

    // 6. 网络匹配条件列表
    body.append(h('div', { class: 'sec-cap', style: 'margin-top:12px' }, '网络匹配条件'));
    const ruleList = h('div', { style: 'display:flex;flex-direction:column;gap:8px;margin-bottom:10px' });
    const RULE_LABELS = {
      wifi: 'Wi-Fi (任意)',
      wifi_ssid: 'Wi-Fi SSID',
      wifi_bssid: 'Wi-Fi BSSID',
      cellular: '蜂窝数据',
      mcc_mnc: 'MCC+MNC',
      sim1: '卡1 蜂窝数据',
      sim2: '卡2 蜂窝数据',
    };

    if (!curCfg.rules || !curCfg.rules.length) {
      ruleList.append(h('div', { class: 'empty', text: '暂无匹配条件，点下方按钮添加' }));
    } else {
      curCfg.rules.forEach((r, idx) => {
        const item = h('div', { class: 'kv', style: 'padding:8px 12px;background:var(--bg-card);border:1px solid var(--border);border-radius:10px;align-items:center' },
          h('span', { class: 'k', style: 'font-weight:600', text: RULE_LABELS[r.type] || r.type }),
          h('span', { class: 'v', style: 'display:flex;align-items:center;gap:8px' },
            r.value ? h('span', { style: 'font-family:ui-monospace,monospace;color:var(--text-2)', text: r.value }) : null,
            h('button', { class: 'btn xs danger', text: '删除', onclick: async () => {
              curCfg.rules.splice(idx, 1);
              render();
              await saveConfig();
            } })
          ));
        ruleList.append(item);
      });
    }
    body.append(ruleList);

    // 7. 添加匹配条件按钮
    const addBtn = h('button', { class: 'btn block pri', text: '＋ 添加网络匹配条件', onclick: () => showAddSheet() });
    body.append(addBtn);

    // 8. 控制日志卡片
    if (curCfg.log) {
      const logCard = h('div', { style: 'margin-top:14px' });
      logBoxEl = h('pre', { class: 'logbox', style: 'max-height:140px', text: '加载中…' });
      const refreshLog = async () => {
        const res = await cmdline('netmatch-log');
        if (logBoxEl) logBoxEl.textContent = (res && res.stdout) || '暂无日志';
      };
      refreshLog();
      logCard.append(
        h('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:6px' },
          h('span', { style: 'font-size:13px;font-weight:600', text: '网络控制日志' }),
          h('div', { style: 'display:flex;gap:6px' },
            h('button', { class: 'btn sm', text: '刷新', onclick: refreshLog }),
            h('button', { class: 'btn sm', text: '清空', onclick: async () => {
              await cmdline('netmatch-clear-log');
              if (logBoxEl) logBoxEl.textContent = '暂无日志';
              uiToast('已清空控制日志');
            } })
          )
        ),
        logBoxEl
      );
      body.append(logCard);
    } else {
      logBoxEl = null;
    }
  };

  const showAddSheet = () => {
    const opts = [
      ['wifi', 'Wi-Fi (任意)'],
      ['wifi_ssid', 'Wi-Fi SSID'],
      ['wifi_bssid', 'Wi-Fi BSSID'],
      ['cellular', '蜂窝数据'],
      ['mcc_mnc', 'MCC+MNC'],
      ['sim1', '卡1 蜂窝数据'],
      ['sim2', '卡2 蜂窝数据'],
    ];

    const list = h('div', { class: 'optlist' });
    opts.forEach(([t, label]) => {
      const opt = h('div', { class: 'opt' },
        h('div', { class: 'li-main' },
          h('div', { class: 'li-title', text: label })));
      opt.onclick = () => {
        closeSheet();
        if (t === 'wifi_ssid') {
          promptValue('输入 Wi-Fi SSID', netStatus?.ssid || '', async (val) => {
            if (!val) return;
            curCfg.rules = curCfg.rules || [];
            curCfg.rules.push({ type: t, value: val });
            render();
            await saveConfig();
          });
        } else if (t === 'wifi_bssid') {
          promptValue('输入 Wi-Fi BSSID (MAC)', netStatus?.bssid || '', async (val) => {
            if (!val) return;
            curCfg.rules = curCfg.rules || [];
            curCfg.rules.push({ type: t, value: val });
            render();
            await saveConfig();
          });
        } else if (t === 'mcc_mnc') {
          promptValue('输入 MCC+MNC (如 46000)', netStatus?.mcc_mnc || '', async (val) => {
            if (!val) return;
            curCfg.rules = curCfg.rules || [];
            curCfg.rules.push({ type: t, value: val });
            render();
            await saveConfig();
          });
        } else {
          curCfg.rules = curCfg.rules || [];
          curCfg.rules.push({ type: t, value: '' });
          render();
          saveConfig();
        }
      };
      list.append(opt);
    });

    openSheet('添加网络匹配条件', list);
  };

  const promptValue = (title, defaultVal, onConfirm) => {
    const input = h('input', { type: 'text', value: defaultVal, style: 'width:100%;margin-top:8px', placeholder: '请输入值' });
    const close = openSheet(title,
      input,
      h('div', { style: 'display:flex;gap:10px;margin-top:14px' },
        h('button', { class: 'btn block', text: '取消', onclick: () => close() }),
        h('button', { class: 'btn block pri', text: '确定', onclick: () => {
          const v = input.value.trim();
          close();
          onConfirm(v);
        } })
      )
    );
  };

  body.hidden = !toolsNetMatchOpen;
  let toggleBtn = null;
  const head = h('div', { class: 'card-head' }, h('h3', { text: '网络匹配' }),
    h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-left:auto;justify-content:flex-end' }, st,
      (toggleBtn = cardToggle(toolsNetMatchOpen, () => setOpen(!toolsNetMatchOpen)))));
  const setOpen = (v) => {
    toolsNetMatchOpen = !!v;
    body.hidden = !toolsNetMatchOpen;
    head.style.marginBottom = toolsNetMatchOpen ? '' : '0';
    if (toggleBtn) syncToggleBtn(toggleBtn, toolsNetMatchOpen);
  };
  setOpen(toolsNetMatchOpen);
  c.append(head, body);
  bindCollapsibleCard(c, head, body, toggleBtn, () => setOpen(!toolsNetMatchOpen));
  loadData();

  const timer = setInterval(() => { pollStatusOnly(); }, 2500);
  const onNet = () => { pollStatusOnly(); };
  window.addEventListener('online', onNet);
  window.addEventListener('offline', onNet);
  document.addEventListener('visibilitychange', onNet);

  return c;
}

// 注册配置各页（含原分流子页）
PAGE_RENDER['page-config'] = renderConfigHub;
PAGE_RENDER['page-proxies'] = renderProxyPage;
PAGE_RENDER['page-core'] = renderCore;
PAGE_RENDER['page-c-general'] = renderGeneral;
PAGE_RENDER['page-c-dns'] = renderDns;
PAGE_RENDER['page-c-inbound'] = renderInbound;
PAGE_RENDER['page-c-ruleproviders'] = renderRuleProviders;
PAGE_RENDER['page-c-subrules'] = renderSubRules;
PAGE_RENDER['page-c-tunnels'] = renderTunnels;
PAGE_RENDER['page-c-ntp'] = renderNtp;
PAGE_RENDER['page-c-experimental'] = renderExperimental;
PAGE_RENDER['page-c-cns'] = renderCnsFill;
PAGE_RENDER['page-c-sniff'] = renderSniff;
PAGE_RENDER['page-f-proxies'] = renderProxies;
PAGE_RENDER['page-f-subs'] = renderSubs;
PAGE_RENDER['page-f-groups'] = renderGroups;
PAGE_RENDER['page-f-rules'] = renderRules;
PAGE_RENDER['page-conns'] = renderConnections;
PAGE_RENDER['page-logs'] = renderLogs;
PAGE_RENDER['page-live-rules'] = renderLiveRules;

// ================= 启动 =================
// ============================================================
// 配置校验结果弹层
// 报错信息是要拿去搜索 / 贴给别人看的，所以：完整展示不截断、
// 可长按选中、并提供一键复制。
// ============================================================
function showTestResult(out) {
  const text = out || '无输出';
  const hasErr = /configuration file .* failed|ERR|error|panic/i.test(text);
  uiLog(hasErr ? 'error' : 'info', '配置校验结果', text);

  const box = h('div', { class: 'logbox dashboard-logbox config-test-logbox', style: 'margin-top:10px' });
  for (const line of text.split('\n')) {
    const level = /\bwarning|WARN/i.test(line) ? 'lv-warn'
      : /\berror|fatal|panic|ERR/i.test(line) ? 'lv-err'
      : /\bdebug/i.test(line) ? 'lv-debug' : 'lv-info';
    box.append(h('div', { class: level, text: line }));
  }
  const doCopy = async () => {
    const ok = await copyText(text);
    uiToast(ok ? '✅ 校验结果已复制' : '复制失败，请长按选中后手动复制', ok ? 2200 : 3200);
  };

  openSheet(hasErr ? '❌ 配置校验未通过' : '✅ 配置校验通过',
    h('div', { class: 'note', text: hasErr
      ? '内核拒绝了当前配置，可使用“复制结果”按钮复制完整输出。'
      : '内核已接受当前配置。' }),
    box,
    h('div', { style: 'display:flex;gap:10px;margin-top:14px' },
      h('button', { class: 'btn block', text: '📋 复制结果', onclick: doCopy }),
      h('button', { class: 'btn block pri', text: '知道了', onclick: () => closeSheet() })));
}

// ============================================================
// PWA：安装到桌面 / 主屏
//
// 注意 Service Worker 只在「安全上下文」可用：https 或 127.0.0.1/localhost。
// 用局域网 IP 走明文 http 打开时，浏览器不提供 SW，也就无法触发安装横幅
// （iOS Safari 例外，它靠「添加到主屏幕」手动完成，不依赖 SW）。
// 因此这里做能力检测，不能装时如实告诉用户原因，而不是给个点了没反应的按钮。
// ============================================================
let swReady = false;

function pwaSupported() {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator && window.isSecureContext;
}

async function initPWA() {
  if (!IS_REMOTE) return;        // 演示模式无后端，不注册 SW
  if (!pwaSupported()) return;
  try {
    const reg = await navigator.serviceWorker.register('sw.js', { scope: '.' });
    swReady = true;
    // 新版本 SW 接管时按需刷新一次：接管 ≠ 当前页是旧的 —— 导航请求是网络优先 +
    // 子资源 URL 带刷入戳，在线时当前页必然已是最新，无脑重载就是每次更新必闪一下。
    // 这里复用刷入指纹的精确比对：真旧才清缓存重载（防循环 guard 在里面，与指纹路径共用一把）。
    // 每次进页面都主动核对一次 SW 是否有新版（浏览器默认检查可能滞后）
    // reg.update() 返回 Promise，try/catch 抓不到异步拒绝：必须挂 .catch，
    // 否则 httpd 重启那一瞬间拉不到 sw.js，就会冒一条「[异步异常] ...ServiceWorker」红条。
    try { const _swu = reg.update(); if (_swu && _swu.catch) _swu.catch(function(){}); } catch (e) { /* 忽略：不影响主流程 */ }
  } catch (e) { swReady = false; }
}

// ============================================================
// 令牌输入页（浏览器远程访问）
// 设备端开启了令牌校验，而浏览器只输入了 IP:端口 时显示。
// 覆盖整屏，验证通过后即进入正常界面，不再走演示模式。
// ============================================================
function tokenGate(onPass) {
  let gate = document.getElementById('tokenGate');
  if (gate) { gate.hidden = false; return; }

  const inp = h('input', {
    type: 'password', placeholder: '请输入访问令牌', spellcheck: false,
    autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off',
    style: 'width:100%;text-align:center;font-family:ui-monospace,monospace;letter-spacing:1px',
  });
  const err = h('div', { class: 'note warn', hidden: true, style: 'margin-top:10px' });
  const btn = h('button', { class: 'btn block pri', style: 'margin-top:14px', text: '进入' });
  const eye = h('button', { class: 'btn xs', text: '👁 显示', onclick: () => {
    const on = inp.type === 'password';
    inp.type = on ? 'text' : 'password';
    eye.textContent = on ? '🙈 隐藏' : '👁 显示';
  } });

  const submit = async () => {
    const v = String(inp.value || '').trim();
    if (!v) { err.hidden = false; err.textContent = '请先输入令牌'; return; }
    btn.disabled = true; btn.textContent = '验证中…';
    setToken(v);
    const r = await probeAuth();
    btn.disabled = false; btn.textContent = '进入';
    if (r === 'ok') {
      gate.hidden = true;
      onPass && onPass();
      return;
    }
    setToken('');
    err.hidden = false;
    err.textContent = r === 'need-token' ? '令牌不正确，请检查后重试' : '无法连接到设备上的服务，请确认服务仍在运行';
    inp.select();
  };
  btn.onclick = submit;
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });

  gate = h('div', { class: 'gate', id: 'tokenGate' },
    h('div', { class: 'gate-card' },
      h('div', { class: 'gate-ic', text: '🔐' }),
      h('div', { class: 'gate-title', text: 'Mihomo' }),
      h('div', { class: 'gate-sub', text: '此设备已启用访问令牌，请输入后继续' }),
      inp,
      h('div', { style: 'display:flex;justify-content:flex-end;margin-top:8px' }, eye),
      err,
      btn));
  document.body.append(gate);
  focusTextInput(inp, { reveal: true });   // 自动聚焦不设重试；实际点按仍走统一手势入口
}

// ============================================================
// 首屏状态缓存：进面板第一帧就直接渲染上次的状态，不再对着一堆灰骨架空等
// boot-data（慢设备上要几百毫秒到一两秒）。boot-data 回来后照常刷新覆盖。
// ============================================================
const STATUS_CACHE_KEY = 'mihomo-status-cache';
// 页面版本戳：index.html 里所有资源都带 ?v=v2023-xxxxxx，刷模块后这个戳会变。
// 缓存里记一份，读的时候对不上就说明是上个版本的旧数据，直接丢掉（等于清缓存）。
const UI_VER = (() => {
  try { return new URL(import.meta.url).searchParams.get('v') || ''; } catch (e) { return ''; }
})();
// 只缓存状态页要用的标量字段：不存 base64 配置、不存日志，避免把 localStorage 撑爆
const STATUS_CACHE_FIELDS = ['running', 'pid', 'mode', 'core', 'autostart', 'current_ver',
  'current_ver_code', 'mixed_port', 'uptime', 'uptime_sec', 'system_ipv6', 'tproxy',
  'current_group', 'ver_geo', 'proxies_total'];
// 写盘节流：运行态/pid/模式/端口没变就不写（正常运行下心跳一拍一次，几十字节也是白写），
// 但每 60 秒兜底写一次，让 uptime 这类会自己走的字段别停在很久以前。
let statusCacheSig = '';
let statusCacheAt = 0;
function cacheStatus(st) {
  if (!st || typeof localStorage === 'undefined') return;
  const sig = [st.running, st.pid, st.mode, st.mixed_port].join('|');
  const now = Date.now();
  if (sig === statusCacheSig && now - statusCacheAt < 60000) return;
  statusCacheSig = sig;
  statusCacheAt = now;
  try {
    const o = { at: now };
    if (UI_VER) o.uiv = UI_VER;
    STATUS_CACHE_FIELDS.forEach(k => { if (st[k] !== undefined) o[k] = st[k]; });
    localStorage.setItem(STATUS_CACHE_KEY, JSON.stringify(o));
  } catch (e) {}
}
// 第二道兜底：设备端把状态落盘成 $WORKDIR/status_cache.json（见 scripts/mihomo.sh 的
// status_cached）。浏览器的 localStorage 在某些 WebView/隐私模式下写不进也读不到，
// 这里直接让设备把文件吐出来，一次执行桥往返（几十毫秒），远快于 boot-data。
async function readDiskStatusCache() {
  if (typeof cmdline !== 'function' || !WORKDIR) return null;
  let r = null;
  try {
    r = await cmdline(`cat "${WORKDIR}/status_cache.json" 2>/dev/null`, { timeout: 3000 });
  } catch (e) { return null; }
  const text = ((r && r.stdout) || '').trim();
  if (!text) return null;
  const lines = text.split('\n');
  const at = Number(lines[0]);           // 第一行是写入时刻（epoch 秒）
  const body = lines.slice(1).join('\n').trim();
  if (!at || !body) return null;
  if (Date.now() - at * 1000 > 3 * 864e5) return null;   // 与 localStorage 缓存同一套有效期
  try {
    const o = JSON.parse(body);
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    o.at = at * 1000;                    // 统一成毫秒，和 readCachedStatus 对齐
    return o;
  } catch (e) { return null; }
}

function readCachedStatus() {
  if (typeof localStorage === 'undefined') return null;
  try {
    const o = JSON.parse(localStorage.getItem(STATUS_CACHE_KEY) || 'null');
    if (!o || !o.at) return null;
    // 页面版本对不上 → 上个版本留下的旧数据，丢掉重来（刷模块即视为清缓存）
    if (o.uiv && UI_VER && o.uiv !== UI_VER) return null;
    // 超过 3 天的旧状态不再预显示（换设备/很久没开机时，宁可走骨架也别摆一份陈数据）
    if (Date.now() - o.at > 3 * 864e5) return null;
    return o;
  } catch (e) { return null; }
}

// ---------------- 面板自检（供诊断框调用） ----------------
// 关键符号自检：脚本被截断/打包漏文件/常量漏定义时，这里能在 boot 早期直接报出来，
// 不用等某个卡片渲染到一半才炸（V713 的 SYS_GREEN 就是这类）。
function mhSymCheck() {
  const miss = [];
  const ref = (label, get) => {
    try {
      const v = get();
      if (v == null || v === '') miss.push(label);
    } catch (e) { miss.push(label); }
  };
  ref('函数 renderDashboard', () => renderDashboard);
  ref('函数 renderNetCard', () => renderNetCard);
  ref('函数 renderSysCard', () => renderSysCard);
  ref('函数 sysBattIcon', () => sysBattIcon);
  ref('函数 netCurveDraw', () => netCurveDraw);
  ref('函数 dnsLookupSheet', () => dnsLookupSheet);
  ref('常量 SYS_BLUE', () => SYS_BLUE);
  ref('常量 SYS_GREEN', () => SYS_GREEN);
  ref('常量 SYS_ORANGE', () => SYS_ORANGE);
  ref('常量 SYS_RED', () => SYS_RED);
  ref('常量 NET_C_DOWN', () => NET_C_DOWN);
  ref('常量 NET_C_UP', () => NET_C_UP);
  ref('常量 APPBAR_VER', () => APPBAR_VER);
  return miss;
}

// 链路自检：逐条命令打一遍，输出「✅/❌ + 耗时 + 摘要」，哪一环断了当场看得出来
window.__MH_SELFTEST = async function () {
  const items = [
    ['状态 status', 'status', 15000],
    ['系统状态 sys-stat', 'sys-stat', 20000],
    ['域名解析 dns-lookup', 'dns-lookup example.com A', 25000],
    ['归属地 ip-geo', 'ip-geo 220.181.7.1', 20000],
    ['出口探测 exit-ip-refresh', 'exit-ip-refresh', 45000],
  ];
  const out = [];
  for (const [label, cmd, tmo] of items) {
    const t0 = performance.now();
    try {
      const r = await cmdline(cmd, { timeout: tmo });
      const ms = Math.round(performance.now() - t0);
      const txt = String((r && r.stdout) || '').trim();
      let ok = !!txt;
      let note = txt ? 'ok' : '空输出';
      if (txt.startsWith('{')) {
        try {
          const j = JSON.parse(txt);
          ok = j.ok !== false;
          note = j.ok === false ? ('失败 ' + (j.reason || j.error || 'ok=false')) : 'ok';
        } catch (e) {
          ok = false;
          note = 'JSON 解析失败';
        }
      }
      out.push((ok ? '✅ ' : '❌ ') + label + ' · ' + ms + 'ms · ' + note);
    } catch (e) {
      out.push('❌ ' + label + ' · ' + Math.round(performance.now() - t0) + 'ms · ' + ((e && e.message) || '异常'));
    }
  }
  return out.join('\n');
};

async function boot() {
  // 诊断框要读的三段版本：面板指纹由 index.html 自己取，这里给模块与 App
  window.__MH_VER = { module: state.moduleVersion || '', app: APPBAR_VER };
  try {
    const miss = mhSymCheck();
    if (miss.length && typeof window.__MH_DIAG === 'function') {
      window.__MH_DIAG('[自检] 脚本不完整，缺少：' + miss.join('、'));
    }
  } catch (e) { /* 自检本身不许中断启动 */ }
  mountSaveBar();
  installCloseOnEscape();   // 桌面端按 Esc 关掉最上面那层弹层

  applyTheme();

  // 恢复上次的日志暂停状态（异步，不阻塞首屏）
  loadLogPaused();

  // 首屏同步：顶栏+底栏与骨架同帧出现，避免内容等待数据时的白屏
  try {
    document.getElementById('pageTitle').textContent = '导航';
    document.getElementById('pageSubtitle').textContent = '站点与服务入口';
    syncAppbarVersion('page-nav');
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.page === 'page-nav'));
    pages.forEach(p => { p.hidden = p.id !== 'page-nav'; });
    current = 'page-nav';
    const dashEl = document.getElementById('page-dashboard');
    // 首屏直铺骨架：设备数据回来后由 boot 末尾的 rerenderCurrent 正常渲染
    if (dashEl && !dashEl.firstChild) {
      dashEl.innerHTML = '<div class="card" style="padding:18px"><div style="height:16px;width:42%;background:var(--fill);border-radius:8px;margin-bottom:12px"></div><div style="height:12px;width:68%;background:var(--fill);border-radius:8px;margin-bottom:10px"></div><div style="display:flex;gap:8px"><div style="flex:1;height:56px;background:var(--fill);border-radius:14px"></div><div style="flex:1;height:56px;background:var(--fill);border-radius:14px"></div><div style="flex:1;height:56px;background:var(--fill);border-radius:14px"></div></div></div><div class="card" style="padding:18px"><div style="height:14px;width:28%;background:var(--fill);border-radius:8px;margin-bottom:10px"></div><div style="height:10px;width:100%;background:var(--fill);border-radius:8px;margin-bottom:8px"></div><div style="height:10px;width:84%;background:var(--fill);border-radius:8px"></div></div>';
    }
    // 有上次的状态就先按它渲染（文字/开关/数字都在），boot-data 回来后再覆盖。
    // 以前这里只有灰骨架，等着 boot-data 往返，视觉上就是「先空白一下才出内容」。
    // localStorage 读不到时再去设备取落盘的那份，两条路总有一条能命中。
    let cached = readCachedStatus();
    // 没有 localStorage 缓存时，去设备取落盘的那份。这里不 await：让它和后面的
    // boot-data 并行赛跑，谁先回来谁先铺，避免桥慢的时候反而把首屏拖长。
    const diskP = cached ? null : readDiskStatusCache();
    if (dashEl && cached) {
      state.status = Object.assign(defaultStatus(), cached);
      delete state.status.at;
      // 缓存里的隐藏名单可能是旧值（写盘还没落）。面板的显示名单以本地快照为准，
      // 这里摘掉它，避免被当成「后端真值」拿去播种、把刚隐藏的组放回来。
      delete state.status.hidden_groups;
      syncUpStart(state.status);
      renderDashboard(dashEl);
    } else if (dashEl && diskP) {
      diskP.then(d => {
        if (!d || state.status) return;    // boot-data 已经先回来铺好了，旧数据就别再插一脚
        try {
          state.status = Object.assign(defaultStatus(), d);
          delete state.status.at;
          delete state.status.hidden_groups;   // 同上：落盘快照也不作播种依据
          syncUpStart(state.status);
          renderDashboard(dashEl);
        } catch (e) {}
      });
    }
  } catch(e) {}

  if (IS_REMOTE) {
    // 桥随时可能因为「后来才开启令牌」而返回 401，届时再次弹出输入页
    setUnauthorizedHandler(() => tokenGate(() => window.location.reload()));
    initPWA();
  }
  // 不调用 fullScreen/enableEdgeToEdge —— 保留系统状态栏与导航栏，非全屏体验更自然

  // 单次高效聚合拉取 boot-data（聚合状态、配置、版本、日志，省去 4 次连续或并发 bridge/CGI 往返）
  if (DEMO) {
    state.status = defaultStatus();
    await loadConfig();
  } else {
    try {
      const bootR = await cmdline('boot-data');
      let bootJ = parseJsonLoose(bootR && bootR.stdout);
      if (!bootJ) {
        const bootR2 = await cmdline("boot-data 2>/dev/null | sed -n '/^{/,/^}/p'");
        bootJ = parseJsonLoose(bootR2 && bootR2.stdout);
      }
      if (bootJ && bootJ.status) {
        if (bootJ.module_version) { state.moduleVersion = bootJ.module_version; if (window.__MH_VER) window.__MH_VER.module = bootJ.module_version; syncAppbarVersion(current); }
        state.status = bootJ.status;
        state.running = !!Number(bootJ.status.running);
        cacheStatus(bootJ.status);
        syncUpStart(state.status);
        // 首屏这一份状态也走同一套「CPU 补读」排程：以前只有 status 心跳里有，
        // 而进状态页看到的第一份状态几乎都来自 boot-data —— 于是刚启动的内核在
        // 状态页上要干等 2 秒资源轮询那一拍才出数字（「过好几秒才显示」的真正来源）。
        maybeScheduleCpuFill(bootJ.status);
        if (bootJ.config_b64) {
          const cfgText = b64ToUtf8(bootJ.config_b64);
          if (cfgText) applyConfigText(cfgText);
        }
        // 日志不采信首屏快照里的 logs_b64：清空后快照可能被后台任务异步重建并嵌回旧尾部，
        // 刷新网页会先把旧日志画回来。日志一律以 logs 120 实时拉取为准，快照只预热状态/配置/版本。
        if (bootJ.logs_b64) {
          dashLogCache.text = ''; dashLogCache.at = 0;
        }
        if (current === 'page-dashboard') rerenderCurrent();
      } else {
        const versionP = shell(`grep '^version=' "${MODDIR}/module.prop" 2>/dev/null | head -1 | cut -d= -f2`).then(r => {
          state.moduleVersion = (r.stdout || '').trim() || null;
          syncAppbarVersion(current);
        }).catch(() => { state.moduleVersion = null; });
        const statusP = refreshStatus();
        const configP = loadConfig();
        await Promise.all([statusP, configP, versionP]);
      }
    } catch (e) {
      const versionP = shell(`grep '^version=' "${MODDIR}/module.prop" 2>/dev/null | head -1 | cut -d= -f2`).then(r => {
        state.moduleVersion = (r.stdout || '').trim() || null;
        syncAppbarVersion(current);
      }).catch(() => { state.moduleVersion = null; });
      const statusP = refreshStatus();
      const configP = loadConfig();
      await Promise.all([statusP, configP, versionP]);
    }
  }

  // 只探测一次控制器直连；失败时保留现有执行桥路径。
  controller.prepare().then(c => uiLog('info', '控制器 API 首次探测', c ? 'HTTP 直连' : '执行桥转发'))
    .catch(e => uiLog('warn', '控制器 API 探测失败', e.message));
  startStatusLoop();
  startResourceLoop();   // CPU / 内存徽标每 2 秒刷新（见 startResourceLoop 注释）
  navPending = false;
  if (current === 'page-dashboard') rerenderCurrent();
  else rerenderCurrentDeferred();

  // 状态页渲染完成后，后台在空闲时预热构建内核页、工具页与代理页，
  // 用户切到对应 Tab 时直接呈现完整数据，无需等待重新加载！
  if (!DEMO) {
    const prewarmIdle = () => {
      for (const pid of ['page-core', 'page-tools', 'page-proxies']) {
        if (current !== 'page-dashboard') break;
        const sec = document.getElementById(pid);
        if (!sec || !PAGE_RENDER[pid] || pageIsFresh(pid)) continue;
        try {
          PAGE_RENDER[pid](sec);
          landedRev[pid] = uiRev();
          landedAt[pid] = Date.now();
        } catch (e) {
          console.warn('idle prewarm failed', pid, e);
        }
      }
    };
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(prewarmIdle, { timeout: 800 });
    } else {
      setTimeout(prewarmIdle, 100);
    }
  }
  // 延迟缓存：后台补读上次落盘的测速结果（localStorage 优先，其次模块目录文件），
  // 不等待、不阻塞首屏；读到后只就地刷新已有节点，不重建卡片。
  hydrateDelayCache();
  window.__MH_BOOT = true;   // 诊断浮层据此判定启动完成，正常时自毁
}

// ---------------- 菜单 · 域名解析 ----------------
// 解析源只有 ip138（原 site.ip138.com，现迁到 ipchaxun.com）。它只给 A 记录的一串 IP，
// 没有 TTL、没有 CNAME 链，别的记录类型查不了，所以这里不再提供多类型选择。
// 记录由后端 dns-lookup 取回，前端只负责渲染：IP + 归属地，点一行复制。

// 输入清洗：去协议头、去路径/参数/锚点、去端口、去空白。剩下的才当域名。
function dnsClean(v) {
  return String(v || '').trim().toLowerCase()
    .replace(/^[a-z0-9+.-]*:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .replace(/\s+/g, '');
}

// 归属地文本规整：百度返回「江苏省苏州市 联通」「北京市北京市 电信」这类串，
// 去掉行政级别字样后按空格分段，相邻重复的段（北京市北京市）合并掉。
function dnsGeoText(loc) {
  const parts = String(loc || '')
    .replace(/自治区/g, ' ').replace(/省/g, ' ').replace(/市/g, ' ')
    .split(/\s+/).filter(Boolean);
  const out = [];
  for (const p of parts) if (out[out.length - 1] !== p) out.push(p);
  return out.join(' ');
}
const DNS_GEO_TTL = 5 * 60 * 1000;      // 归属地内存缓存 5 分钟，同一个 IP 不重复请求
const dnsGeoCache = new Map();

function dnsLookupSheet() {
  let close = null;
  const input = h('input', { class: 'dns-input', type: 'text',
    placeholder: '输入域名，如 example.com', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  const go = h('button', { class: 'dns-go', text: '查询', type: 'button' });
  const result = h('div', { class: 'dns-result' });
  // 失败用红色单独标记，跟普通灰字说明区分开
  const say = (msg, err) => { clearEl(result); result.append(h('div', { class: err ? 'dns-err' : 'dns-sec', text: msg })); };

  const doQuery = async () => {
    const name = dnsClean(input.value);
    if (!name) { uiToast('先输入域名', 1600); input.focus(); return; }
    if (!/^[a-z0-9][a-z0-9.-]*$/.test(name)) { uiToast('域名格式不对', 1800); return; }
    go.disabled = true; go.textContent = '查询中';
    say('查询中…');
    try {
      const r = await cmdline('dns-lookup ' + shq(name) + ' A', { timeout: 25000 });
      const j = parseJsonLoose(r && r.stdout);
      if (!j) { say('查询失败：后端没有返回数据', true); return; }
      if (!j.ok) {
        // 失败分三种说清楚，别一律「请检查网络」——ip138 拒绝时网络是好的
        if (j.reason === 'bad-name') say('域名格式不对', true);
        else if (j.reason === 'timeout') say('连不上 ip138（请求超时），检查网络后再试', true);
        else if (j.reason === 'refused') say('ip138 拒绝返回结果：这个域名可能被它限制查询，热门域名常被拦', true);
        else say('查询失败（' + String(j.reason || '未知原因') + '）', true);
        return;
      }
      const recs = j.records || [];
      if (!recs.length) { say('ip138 没有这个域名的 A 记录', true); return; }
      clearEl(result);
      result.append(h('div', { class: 'dns-sec', text: (j.name || name) + ' · ' + recs.length + ' 条记录' }));
      const pending = [];
      for (const rc of recs) {
        const raw = String(rc.data || '');
        // TXT 的原始数据带转义引号（"\"v=spf1 ...\""），显示前还原并去掉首尾引号
        const val = rc.type === 'TXT'
          ? raw.replace(/\\"/g, '"').replace(/^"+|"+$/g, '').trim()
          : raw.replace(/\.$/, '');
        const geo = h('div', { class: 'dns-geo' });
        const row = h('div', { class: 'dns-rec' },
          h('span', { class: 'dns-badge', text: rc.type || '' }),
          h('div', { class: 'dns-main' },
            h('span', { class: 'dns-val', text: val }), geo),
          h('span', { class: 'dns-ttl', text: rc.ttl ? 'TTL ' + rc.ttl : '' }));
        row.addEventListener('click', () => {
          Promise.resolve(copyText(val)).then(() => uiToast('已复制', 1200)).catch(() => {});
        });
        result.append(row);
        if (/^\d{1,3}(\.\d{1,3}){3}$/.test(val)) pending.push({ ip: val, geo });
      }
      // 归属地逐条补：IP 先出来，省地运营商一条一条填，不阻塞列表
      (async () => {
        for (const it of pending) {
          if (close && !close.isCurrent()) return;   // 弹层已关就别再打接口了
          let loc = null;
          const c = dnsGeoCache.get(it.ip);
          if (c && Date.now() - c.t < DNS_GEO_TTL) loc = c.loc;
          if (loc == null) {
            try {
              const rr = await cmdline('ip-geo ' + shq(it.ip), { timeout: 12000 });
              const jj = parseJsonLoose(rr && rr.stdout);
              if (jj && jj.ok) {
                loc = dnsGeoText(jj.loc);
                dnsGeoCache.set(it.ip, { t: Date.now(), loc });
              } else loc = '';
            } catch (e) { loc = ''; }
          }
          it.geo.textContent = loc || '未知';   // 取不到归属地也占位，不留空白
        }
      })();
    } catch (e) {
      say('查询失败，请检查网络', true);
    } finally {
      go.disabled = false; go.textContent = '查询';
    }
  };

  go.addEventListener('click', doQuery);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); void doQuery(); }
  });

  const content = h('div', {},
    h('div', { class: 'dns-bar' }, input, go),
    result);
  close = openSheet('域名解析', content);
  setTimeout(() => input.focus(), 80);
}

// ================= 菜单页 =================
function renderMenu(el) {
  clearEl(el);

  // ---- 外观设置 ----
  const bgCard = card();
  bgCard.append(h('div', { class: 'card-head' }, h('h3', { text: '外观设置' })));

  // 背景图上传
  const bgRow = h('div', { style: 'display:flex;align-items:center;justify-content:space-between;margin-bottom:14px' });
  bgRow.append(h('span', { text: '面板背景图片', style: 'font-size:15px;font-weight:600' }));
  const fileInput = h('input', { type: 'file', accept: 'image/*', hidden: true });
  fileInput.addEventListener('change', () => {
    const f = fileInput.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = async () => {
      // 手机原图 base64 动辄好几兆：localStorage 一般只给 5MB，setItem 会直接抛
      // QuotaExceededError，后面 applyBgImage 不执行 —— 表现就是「上传了但没反应」。
      // 先缩到最长边 1600 再转 JPEG，通常压到 1MB 以内，然后照常落盘。
      // 最长边 2048、JPEG 0.9：够清晰，体积也不至于把内存拖垮。
      const dataUrl = await shrinkImageDataUrl(reader.result, 2048, 0.9);
      // 优先存 App 私有目录（原生桥），那里不受 localStorage 5MB 限制；
      // 浏览器里没有这个桥，退回 localStorage。
      let saved = false;
      try {
        if (window.MihomoBg && typeof window.MihomoBg.save === 'function') {
          saved = !!window.MihomoBg.save(dataUrl);
        }
      } catch (e) { saved = false; }
      if (saved) {
        try {
          localStorage.removeItem('mihomo-bg-image');
          localStorage.removeItem('mihomo-bg-cleared');
        } catch (e) { /* 清旧键失败不影响 */ }
      } else {
        try {
          localStorage.setItem('mihomo-bg-image', dataUrl);
          localStorage.removeItem('mihomo-bg-cleared');
          saved = true;
        } catch (e) { saved = false; }
      }
      // 存不下也要先把这次换上的图显示出来，不能白点一次。
      applyBgImage(dataUrl);
      try { lockBgSize(); } catch (e) { /* 尺寸兜底失败不影响显示 */ }
      uiToast(saved ? '背景已设置' : '图片太大，本次生效但重启后会恢复', 2000);
    };
    reader.onerror = () => uiToast('读取图片失败，换一张试试', 2000);
    reader.readAsDataURL(f);
  });
  const bgBtn = h('button', { class: 'btn', text: '上传图片', style: 'padding:8px 16px;font-size:13px' });
  bgBtn.addEventListener('click', () => fileInput.click());
  const clearBgBtn = h('button', { class: 'btn', text: '清除', style: 'padding:8px 16px;font-size:13px;margin-left:8px' });
  clearBgBtn.addEventListener('click', () => {
    try { if (window.MihomoBg && typeof window.MihomoBg.clear === 'function') window.MihomoBg.clear(); } catch (e) { /* 桥失败不阻断 */ }
    localStorage.removeItem('mihomo-bg-image');
    localStorage.setItem('mihomo-bg-cleared', '1');
    applyBgImage(null);
    uiToast('背景已清除', 1500);
  });
  bgRow.append(h('div', {}, bgBtn, clearBgBtn));
  bgCard.append(bgRow, fileInput);

  // 透明度滑块
  const opacityRow = h('div', { style: 'margin-bottom:14px' });
  const opacityLabel = h('div', { style: 'display:flex;justify-content:space-between;font-size:14px;margin-bottom:6px' });
  opacityLabel.append(h('span', { text: '卡片透明度' }));
  const opacityVal = h('span', { text: (localStorage.getItem('mihomo-opacity') || '60') + '%' });
  opacityLabel.append(opacityVal);
  const opacitySlider = h('input', { type: 'range', min: '20', max: '100', style: 'width:100%' });
  opacitySlider.value = localStorage.getItem('mihomo-opacity') || 60;
  opacitySlider.addEventListener('input', () => {
    const v = opacitySlider.value;
    opacityVal.textContent = v + '%';
    localStorage.setItem('mihomo-opacity', v);
    applyOpacity(v);
  });
  opacityRow.append(opacityLabel, opacitySlider);
  bgCard.append(opacityRow);

  // 毛玻璃强度
  const blurRow = h('div', {});
  const blurLabel = h('div', { style: 'display:flex;justify-content:space-between;font-size:14px;margin-bottom:6px' });
  blurLabel.append(h('span', { text: '毛玻璃强度' }));
  const blurVal = h('span', { text: (localStorage.getItem('mihomo-blur') || '20') + 'px' });
  blurLabel.append(blurVal);
  const blurSlider = h('input', { type: 'range', min: '0', max: '40', style: 'width:100%' });
  blurSlider.value = localStorage.getItem('mihomo-blur') || 20;
  blurSlider.addEventListener('input', () => {
    const v = blurSlider.value;
    blurVal.textContent = v + 'px';
    localStorage.setItem('mihomo-blur', v);
    applyBlur(v);
  });
  blurRow.append(blurLabel, blurSlider);
  bgCard.append(blurRow);

  el.append(bgCard);

  // ---- 快捷链接卡片 ----
  const linkCard = card();
  linkCard.append(h('div', { class: 'card-head' }, h('h3', { text: '快捷链接' })));

  const linkItem = (icon, title, sub, onclick, external) => {
    const row = h('div', { style: 'display:flex;align-items:center;gap:12px;padding:14px 4px;border-bottom:.5px solid var(--sep);cursor:pointer' });
    row.append(h('div', { style: 'width:36px;height:36px;border-radius:10px;background:var(--fill-2);display:flex;align-items:center;justify-content:center;font-size:18px;flex:none' }, icon));
    row.append(h('div', { style: 'flex:1;min-width:0' },
      h('div', { style: 'font-size:15px;font-weight:600' }, title),
      h('div', { style: 'font-size:12px;color:var(--text-3);margin-top:2px' }, sub)));
    row.append(h('span', { text: '›', style: 'font-size:20px;color:var(--text-3)' }));
    row.addEventListener('click', () => { if (external) spinLinkArrow(row); onclick(); });
    return row;
  };

  linkCard.append(linkItem('🌐', 'IP查询', '查看当前出口IP', () => {
    window.open('https://ip.xxir.com/', '_blank');
  }, true));

  linkCard.append(linkItem('💧', 'IP纯净度', 'ping0.cc IP质量检测', () => {
    window.open('https://ping0.cc/', '_blank');
  }, true));

  linkCard.append(linkItem('🔄', '订阅转换(需挂梯子)', 'sub.v1.mk 订阅格式转换', () => {
    window.open('https://sub.v1.mk/', '_blank');
  }, true));

  linkCard.append(linkItem('🚀', '网速测试', 'netart 一键测带宽', () => {
    window.open('https://net.netart.cn/', '_blank');
  }, true));

  const flowUrl = localStorage.getItem('mihomo-flow-url') || '';
  linkCard.append(linkItem('📊', '流量查询', flowUrl ? '已设置 · 点击管理' : '未设置 Flow 后台链接', () => {
    flowActionSheet();
  }));

  linkCard.append(linkItem('📥', '节点导入', '导入 Vmess/Vless 节点', () => {
    importNodeSheet();
  }));

  linkCard.append(linkItem('🔗', '修改订阅链接', '编辑远程代理订阅地址', () => {
    subLinkSheet();
  }));

  linkCard.append(linkItem('🔀', '一键替换混淆', '统一改节点伪装 Host', () => {
    confuseReplaceSheet();
  }));

  // 快捷加规则并入这张卡（原来单独一张「规则速加」卡只放这一项，白占一张卡）
  linkCard.append(linkItem('⚡', '快捷加规则', '批量粘贴域名 / IP，一键走指定出口', () => {
    quickRuleSheet();
  }));

  linkCard.append(linkItem('🔍', '域名解析', '通过 ip138 查询域名的 A 记录', () => {
    dnsLookupSheet();
  }));

  linkCard.append(linkItem('🩺', '面板诊断', '版本核对 · 链路自检 · 环境信息', () => {
    if (typeof window.__MH_SHOWDIAG === 'function') window.__MH_SHOWDIAG();
    else uiToast('诊断模块未加载', 2000);
  }));

  el.append(linkCard);
}

// ---------------- 一键替换混淆 ----------------
// 只改 HTTP 层伪装域名（http-opts/ws-opts 的 headers.Host、h2-opts.host、http 型节点的 @域名 path），
// 不动 sni/servername —— 那是 TLS 层，改了证书对不上直接连不通。
const CONFUSE_TARGETS = [
  { label: '国内节点', files: ['国内订阅.yaml', '国内节点-本地.yaml'], providers: ['国内订阅', '国内节点-本地'] },
];

// 把单个节点的 Host 换成 host；返回是否命中
function confuseApplyNode(p, host) {
  let hit = false;
  const setVal = (obj, key) => {
    const v = obj[key];
    if (Array.isArray(v)) {
      let any = false;
      for (let i = 0; i < v.length; i++) if (typeof v[i] === 'string' && v[i]) { v[i] = host; any = true; }
      if (any) hit = true;
    } else if (typeof v === 'string' && v) {
      obj[key] = host; hit = true;
    }
  };
  for (const k of ['http-opts', 'ws-opts']) {
    const o = p && p[k];
    if (o && o.headers) {
      if (o.headers.Host !== undefined) setVal(o.headers, 'Host');
      if (o.headers.host !== undefined) setVal(o.headers, 'host');
    }
  }
  const h2 = p && p['h2-opts'];
  if (h2 && h2.host !== undefined) setVal(h2, 'host');
  // HTTP 型节点的 @域名 写法（仅扩展内核支持时生效）
  if (p && p.type === 'http' && typeof p.path === 'string' && p.path.length > 1 && p.path.startsWith('@')) {
    p.path = '@' + host; hit = true;
  }
  return hit;
}

// 统计一个节点有几个可替换的 Host 位
function confuseHasHost(p) {
  const d = JSON.parse(JSON.stringify(p));
  return confuseApplyNode(d, '__probe__');
}

async function confuseReplaceSheet() {
  const savedHost = localStorage.getItem('mihomo-confuse-host') || '';
  const content = h('div', { style: 'padding:2px 0 4px' });

  content.append(note('把选中订阅里节点伪装的 Host 统一换成同一个域名。<br>只动 HTTP 层伪装，不改 sni/servername。'));

  // 输入框
  const input = h('input', { type: 'text', placeholder: '例如 m.toutiao.com', style: 'width:100%;padding:12px;border-radius:12px;border:1px solid var(--sep);background:var(--fill);font-size:14px;box-sizing:border-box' });
  input.value = savedHost;
  content.append(h('div', { text: '混淆域名', style: 'font-size:13px;font-weight:600;margin:14px 0 8px' }), input);

  // 订阅位勾选
  content.append(h('div', { text: '生效范围', style: 'font-size:13px;font-weight:600;margin:16px 0 8px' }));
  const rows = [];
  for (const t of CONFUSE_TARGETS) {
    const cb = h('input', { type: 'checkbox', style: 'width:17px;height:17px;flex:none;margin:0' });
    cb.checked = true;
    const stat = h('span', { text: '读取中…', style: 'font-size:12px;color:var(--text-3);margin-left:auto' });
    const row = h('div', {
      style: 'display:flex;align-items:center;gap:10px;padding:11px 2px;border-bottom:.5px solid var(--sep);cursor:pointer',
      onclick: (e) => { if (e.target !== cb) cb.checked = !cb.checked; },
    }, cb, h('span', { text: t.label, style: 'font-size:14.5px;font-weight:600;color:var(--text-1)' }), stat);
    content.append(row);
    rows.push({ t, cb, stat });
  }
  content.append(note('勾选的订阅位对应的文件（远程快照 + 本地导入）都会改。订阅更新会把 Host 冲回原文，更新完再点一次本功能即可。'));

  const close = openSheet('一键替换混淆', content);

  // 异步统计各订阅位节点数
  (async () => {
    for (const r of rows) {
      let totalNodes = 0, hostNodes = 0, existFiles = 0;
      for (const f of r.t.files) {
        const rd = await shell(`[ -f ${shq(WORKDIR + '/proxies/' + f)} ] && cat ${shq(WORKDIR + '/proxies/' + f)} || echo __MISSING__`);
        if (!rd || rd.errno !== 0) continue;
        const txt = String(rd.stdout || '');
        if (txt.indexOf('__MISSING__') >= 0 || !txt.trim()) continue;
        existFiles++;
        let doc = null;
        try { doc = jsyaml.load(txt); } catch (e) { doc = null; }
        const list = doc && Array.isArray(doc.proxies) ? doc.proxies : [];
        totalNodes += list.length;
        for (const p of list) if (confuseHasHost(p)) hostNodes++;
      }
      if (!existFiles) { r.stat.textContent = '无节点文件'; r.cb.checked = false; r.stat.style.color = 'var(--text-3)'; }
      else { r.stat.textContent = `${totalNodes} 节点·${hostNodes} 带 Host`; }
    }
  })();

  setSheetFooterFlat(true);
  const runBtn = h('button', { class: 'btn pri block', text: '开始替换' });
  runBtn.addEventListener('click', async () => {
    const host = String(input.value || '').trim();
    if (!host) { uiToast('请输入混淆域名', 1600); return; }
    if (!/^[A-Za-z0-9._:\/@-]+$/.test(host)) { uiToast('域名含有非法字符', 1600); return; }
    const picked = rows.filter(r => r.cb.checked).map(r => r.t);
    if (!picked.length) { uiToast('至少勾选一个订阅位', 1600); return; }
    localStorage.setItem('mihomo-confuse-host', host);

    runBtn.disabled = true; runBtn.textContent = '处理中…';
    const report = [];
    const touched = [];
    for (const t of picked) {
      for (const f of t.files) {
        const path = WORKDIR + '/proxies/' + f;
        const rd = await shell(`[ -f ${shq(path)} ] && cat ${shq(path)} || echo __MISSING__`);
        const txt = rd && rd.errno === 0 ? String(rd.stdout || '') : '';
        if (!txt.trim() || txt.indexOf('__MISSING__') >= 0) { report.push(`${f}：文件不存在，跳过`); continue; }
        let doc = null;
        try { doc = jsyaml.load(txt); } catch (e) { report.push(`${f}：YAML 解析失败，跳过`); continue; }
        const list = doc && Array.isArray(doc.proxies) ? doc.proxies : [];
        if (!list.length) { report.push(`${f}：没有节点，跳过`); continue; }
        let changed = 0, noHost = 0;
        for (const p of list) { if (confuseApplyNode(p, host)) changed++; else noHost++; }
        if (!changed) { report.push(`${f}：${list.length} 个节点都没有 Host，未改`); continue; }
        const payload = jsyaml.dump(doc, { lineWidth: -1, noRefs: true }) + '\n';
        const wr = await writeText(path, payload);
        if (!wr || wr.errno !== 0) { report.push(`${f}：写入失败`); continue; }
        report.push(`${f}：改 ${changed} 个${noHost ? `，跳过 ${noHost} 个无 Host` : ''}`);
        const pv = t.providers[t.files.indexOf(f)];
        if (pv) touched.push(pv);
      }
    }

    // 让内核重读改过的合集
    let reloadFail = 0;
    if (touched.length) {
      try {
        const { controller } = await import('./mihomo-api.js');
        for (const name of touched) {
          try { await controller.request('PUT', '/providers/proxies/' + encodeURIComponent(name), undefined, { timeout: 10000 }); }
          catch (e) { reloadFail++; }
        }
      } catch (e) { reloadFail = touched.length; }
    }

    runBtn.disabled = false; runBtn.textContent = '开始替换';
    close();
    const okLine = report.filter(s => s.indexOf('改 ') >= 0).length;
    if (okLine > 0) uiToast(reloadFail ? '替换成功（部分合集重载失败，重启后生效）' : '替换成功', 2200);
    else uiToast('没改到节点（没有带 Host 的节点）', 2200);
    invalidateProxyData();
    refreshProxyDataSoft();
  });
  setSheetFooter(h('div', {}, runBtn));
}

// 官方流量站首页（与面板内缓存的个人后台链接区分开）
const FLOW_OFFICIAL_URL = 'http://flow.mxzu.net/';

// 相对时间：只到「天」，超过 30 天给具体日期
function fmtAgo(ms) {
  if (!ms) return '';
  const d = Date.now() - ms;
  const m = Math.floor(d / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return m + ' 分钟前';
  const hh = Math.floor(m / 60);
  if (hh < 24) return hh + ' 小时前';
  const dd = Math.floor(hh / 24);
  if (dd < 30) return dd + ' 天前';
  const t = new Date(ms);
  return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
}

function flowActionSheet() {
  const current = localStorage.getItem('mihomo-flow-url') || '';
  const savedAt = Number(localStorage.getItem('mihomo-flow-url-ts') || 0);
  const open = (u) => { try { window.open(u, '_blank'); } catch (e) { } };
  let close = null;

  // 从后台链接的 d 参数里解出账号，手机号中间四位打码；解不出就不显示这一行
  let acct = '';
  try {
    const m = /(?:^|[?&])d=([^&]+)/.exec(current);
    if (m) {
      const j = JSON.parse(b64ToUtf8(decodeURIComponent(m[1])));
      const mobile = String(j.mobile || '');
      if (mobile) acct = mobile.replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2');
    }
  } catch (e) { }
  let host = '';
  try { host = new URL(current).host; } catch (e) { }

  const content = h('div', { style: 'padding:2px 0 4px' });

  // 状态行：绿点=已保存，灰点=未配置
  content.append(h('div', { style: 'display:flex;align-items:center;gap:7px;font-size:13px;margin-bottom:10px' },
    h('span', { style: `width:7px;height:7px;border-radius:50%;flex:none;background:${current ? '#22c55e' : 'var(--text-3)'}` }),
    h('span', { style: 'color:var(--text-2)', text: current ? '已保存 Flow 后台' : '尚未配置 Flow 后台' })));

  if (current) {
    // 信息块：后台域名 / 账号 / 保存时间
    const infoRows = [];
    infoRows.push(h('div', {},
      h('span', { style: 'color:var(--text-3)', text: '后台  ' }),
      h('span', { text: host || '已保存链接' })));
    if (acct) infoRows.push(h('div', {},
      h('span', { style: 'color:var(--text-3)', text: '账号  ' }),
      h('span', { text: acct })));
    const ago = fmtAgo(savedAt);
    if (ago) infoRows.push(h('div', {},
      h('span', { style: 'color:var(--text-3)', text: '保存于  ' }),
      h('span', { text: ago })));
    content.append(h('div', { style: 'background:var(--fill);border-radius:12px;padding:10px 14px;margin-bottom:14px;font-size:12.5px;line-height:1.95;color:var(--text-1)' }, ...infoRows));
    content.append(h('button', { class: 'btn pri block', text: '打开流量后台', style: 'margin-bottom:6px', onclick: () => { close(); open(current); } }));
  } else {
    content.append(h('div', { class: 'note', style: 'margin:0 0 14px', text: '设置后，状态页流量卡会显示套餐余量与跳点数据。' }));
    content.append(h('button', { class: 'btn pri block', text: '去设置', style: 'margin-bottom:6px', onclick: () => { close(); flowInputSheet(); } }));
  }

  // 底部文字操作行：官方首页 · 修改链接 · 清除
  const linkText = (text, color, fn) => h('span', { text, style: `font-size:13px;color:${color};padding:6px 4px`, onclick: fn });
  const sepDot = () => h('span', { text: '·', style: 'font-size:13px;color:var(--text-3);opacity:.7' });
  const parts = [linkText('官方首页', 'var(--text-1)', () => { close(); open(FLOW_OFFICIAL_URL); })];
  if (current) {
    parts.push(sepDot());
    parts.push(linkText('修改链接', 'var(--text-1)', () => { close(); flowInputSheet(); }));
    parts.push(sepDot());
    parts.push(linkText('清除', '#e53935', () => {
      close();
      confirmSheet('清除流量后台链接', '清除后状态页流量卡将回到「未配置」状态，可随时重新设置。', '清除', () => {
        localStorage.removeItem('mihomo-flow-url');
        localStorage.removeItem('mihomo-flow-url-ts');
        uiToast('已清除', 1500);
        rerenderCurrent();
      }, '取消', true);
    }));
  }
  content.append(h('div', { style: 'display:flex;justify-content:center;align-items:center;gap:6px;margin-top:6px' }, ...parts));

  close = openSheet('流量查询', content);
}

function flowInputSheet() {
  const current = localStorage.getItem('mihomo-flow-url') || '';
  const input = h('input', { type: 'url', placeholder: 'http://flow.mxzu.net/my?d=...', style: 'width:100%;padding:12px;border-radius:12px;border:1px solid var(--sep);background:var(--fill);font-size:14px;box-sizing:border-box' });
  input.value = current;
  const content = h('div', { style: 'padding:4px 0' },
    h('div', { text: '输入Flow后台链接', style: 'font-size:14px;font-weight:600;margin-bottom:12px' }),
    input);
  const close = openSheet('流量查询', content);

  setSheetFooterFlat(true);
  setSheetFooter(h('div', {},
    h('button', { class: 'btn pri block', text: '保存', onclick: () => {
      const url = input.value.trim();
      if (!url) { uiToast('请输入链接', 1500); return; }
      localStorage.setItem('mihomo-flow-url', url);
      localStorage.setItem('mihomo-flow-url-ts', String(Date.now()));
      close();
      uiToast('已保存', 1500);
      rerenderCurrent();
    }})
  ));
}

// 内核把远程 http provider 的内容缓存在 <workdir>/proxies/<md5(订阅url)>。
// 这里复算 md5，用来把"内核刚拉到的那份缓存"精确复制成可命名的本地文件。
function md5hex(str) {
  const rotl = (x, n) => (x << n) | (x >>> (32 - n));
  const K = [], S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,
    5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
    4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,
    6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
  const data = new TextEncoder().encode(str);
  const nBlocks = Math.floor((data.length + 8) / 64) + 1;
  const bytes = new Uint8Array(nBlocks * 64);
  bytes.set(data);
  bytes[data.length] = 0x80;
  const dv = new DataView(bytes.buffer);
  dv.setUint32(bytes.length - 8, (data.length * 8) >>> 0, true);
  dv.setUint32(bytes.length - 4, Math.floor(data.length / 0x20000000), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let off = 0; off < bytes.length; off += 64) {
    const M = [];
    for (let i = 0; i < 16; i++) M[i] = dv.getUint32(off + i * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      const tmp = D; D = C; C = B;
      B = (B + rotl((A + F + K[i] + M[g]) | 0, S[i])) | 0;
      A = tmp;
    }
    a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
  }
  const hex4 = n => { let out = ''; for (let i = 0; i < 4; i++) out += (((n >>> (i * 8)) & 0xff) + 0x100).toString(16).slice(1); return out; };
  return hex4(a0) + hex4(b0) + hex4(c0) + hex4(d0);
}

// 把 proxies/<订阅名>.yaml 指向内核真正写出的缓存文件。
// 优先 md5(订阅url) 精确命中；命中不了就退一步，取 proxies 目录里最近写出的
// 32 位十六进制缓存（兼容内核换命名规则 / workdir 不同）。返回该文件当前节点数。
async function linkProviderCache(name, url, tries) {
  const snap = `${WORKDIR}/proxies/${name}.yaml`;
  const dirs = [`${WORKDIR}/proxies`, `${WORKDIR}/run/proxies`, `${RUNDIR}/proxies`];
  const md5n = md5hex(url);
  const countOf = async (p) => {
    try {
      const c = await shell(`grep -c 'name:' ${shq(p)} 2>/dev/null||true`);
      return Number(String(c.stdout || '').trim()) || 0;
    } catch (_) { return 0; }
  };
  const rounds = tries || 1;
  for (let t = 0; t < rounds; t++) {
    let hit = '';
    for (const d of dirs) {
      if ((await countOf(`${d}/${md5n}`)) > 0) { hit = `${d}/${md5n}`; break; }
    }
    if (!hit) {
      for (const d of dirs) {
        let list = [];
        try {
          const r = await shell(`ls -t ${shq(d)} 2>/dev/null|grep -E '^[0-9a-f]{32}$'|head -3`);
          list = String(r.stdout || '').trim().split('\n').filter(Boolean);
        } catch (_) {}
        for (const n of list) {
          if ((await countOf(`${d}/${n}`)) > 0) { hit = `${d}/${n}`; break; }
        }
        if (hit) break;
      }
    }
    if (hit) {
      try {
        const st = await shell(`if [ -L ${shq(snap)} ]; then echo link; elif [ -e ${shq(snap)} ]; then echo file; else echo none; fi`);
        const kind = String(st.stdout || '').trim();
        // 普通文件若已有节点（用户手改内容）保留不动；空壳（0 节点）允许挂软链覆盖，
        // 避免之前清空留下的空普通文件永久挡住缓存挂载。
        if (kind !== 'file' || (await countOf(snap)) === 0) {
          await shell(`ln -sfn ${shq(hit)} ${shq(snap)} 2>/dev/null||true`);
        }
      } catch (_) {}
      return countOf(snap);
    }
    if (t < rounds - 1) await new Promise(r => setTimeout(r, 600));
  }
  return 0;
}

// 修改订阅链接：列出所有 http 远程代理订阅，选一条改地址（规则集不在此列）
// 归属反查：哪些组直接 use 了该订阅/分组，哪些组 include-all-providers 全量纳入。
function buildOwnerGroups() {
  const useMap = {};
  const allProvGroups = [];
  ((state.cfg && state.cfg['proxy-groups']) || []).forEach(g => {
    if (g['include-all-providers']) allProvGroups.push(g.name);
    (g.use || []).forEach(u => { (useMap[u] = useMap[u] || []).push(g.name); });
  });
  return (name) => {
    const direct = useMap[name] || [];
    return [...direct, ...allProvGroups.filter(n => !direct.includes(n))];
  };
}

// 归属描述固定口径：国内订阅对外统一标注归属「国内节点」。
const FIXED_OWNER_LABEL = { '国内订阅': '国内节点' };
function ownerLabel(name, ownerGroups) {
  const fixed = FIXED_OWNER_LABEL[name];
  if (fixed) return '归属：' + fixed;
  const owners = ownerGroups(name);
  return owners.length ? '归属：' + owners.join('、') : '';
}


// 订阅/导入回执状态区：一行一个阶段，set(label, text, state) 就地更新
function makeStatusBox() {
  const box = h('div', { style: 'margin:10px 0 0;padding:10px 12px;border-radius:12px;background:var(--fill);font-size:13px;line-height:1.6;display:none' });
  const rows = {};
  return {
    el: box,
    clear() { box.innerHTML = ''; box.style.display = 'none'; Object.keys(rows).forEach(k => delete rows[k]); },
    show(key, label) {
      if (!rows[key]) {
        rows[key] = h('div', { style: 'white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word' });
        box.append(rows[key]);
      }
      rows[key].textContent = label;
      box.style.display = 'block';
      return rows[key];
    }
  };
}

// ===== 订阅内容格式探测 / 节点数轮询（「保存并检测」用来兜底内核不认的格式）=====
// 内核只认 Clash YAML 与带换行的 base64；不少机场把整份订阅压成一行超长 base64，
// 内核会解析出 0 个节点，但内容本身是好的。这类源一般能用查询参数换回 Clash 配置，
// 所以解析失败时先探一遍原文类型，再逐个试这几个参数，命中哪个就用哪个地址。
const SUB_CLASH_PARAMS = ['clash=1', 'target=clash'];

function subUrlWithParam(url, param) {
  const key = String(param).split('=')[0];
  try {
    const u = new URL(url);
    if (u.searchParams.has(key)) return null;   // 已有同名参数：不重复加
  } catch (e) { return null; }
  return url + (url.includes('?') ? '&' : '?') + param;
}

// 用本机 shell 拉原文并判断类型（网页直接 fetch 会被 CORS 拦，所以走 curl/wget 探测链）。
// 注意不要伪装浏览器 UA：不少订阅站按 UA 返回不同格式（浏览器 UA 可能直接给链接列表），
// 用默认 UA 才等于内核实际拿到的内容。
// 返回 { kind: 'CLASH' | 'LINKS' | 'BASE64' | 'UNKNOWN' | 'ERR', count }
async function probeSubUrl(url) {
  const YAML_COUNT = "awk '/^proxies:/{f=1;next} f&&/^[^ ].*:/{f=0} f&&/^ *- /{c++} END{print c+0}'";
  const LINK_COUNT = "grep -c '^[[:space:]]*[a-zA-Z0-9][a-zA-Z0-9+.-]*://'";
  const cmd = [
    'u=' + shq(url),
    "b=''",
    'if command -v curl >/dev/null 2>&1; then b=$(curl -fsSL --connect-timeout 10 --max-time 30 "$u" 2>/dev/null); fi',
    '[ -z "$b" ] && b=$(wget -qO- --timeout=25 "$u" 2>/dev/null)',
    '[ -z "$b" ] && b=$(toybox wget -qO- "$u" 2>/dev/null)',
    '[ -z "$b" ] && b=$(busybox wget -qO- "$u" 2>/dev/null)',
    '[ -z "$b" ] && { echo "ERR|0"; exit 0; }',
    // ① Clash YAML：统计 proxies: 段里的 "- " 条目数（遇到下一个顶层 key 就停）
    'n=$(printf \'%s\' "$b" | ' + YAML_COUNT + ')',
    'n=${n:-0}',
    '[ "$n" -gt 0 ] 2>/dev/null && { echo "CLASH|$n"; exit 0; }',
    // ② 原文本身就是逐行分享链接
    'l=$(printf \'%s\' "$b" | ' + LINK_COUNT + ' 2>/dev/null)',
    'l=${l:-0}',
    '[ "$l" -gt 0 ] 2>/dev/null && { echo "LINKS|$l"; exit 0; }',
    // ③ 整段 base64：解码后再按上面两条判一次
    'd=$(printf \'%s\' "$b" | base64 -d 2>/dev/null)',
    '[ -n "$d" ] && {',
    '  n2=$(printf \'%s\' "$d" | ' + YAML_COUNT + ');',
    '  n2=${n2:-0};',
    '  [ "$n2" -gt 0 ] 2>/dev/null && { echo "CLASH|$n2"; exit 0; };',
    '  l2=$(printf \'%s\' "$d" | ' + LINK_COUNT + ' 2>/dev/null);',
    '  l2=${l2:-0};',
    '  [ "$l2" -gt 0 ] 2>/dev/null && { echo "BASE64|$l2"; exit 0; };',
    '}',
    'echo "UNKNOWN|0"',
  ].join('\n');
  try {
    const r = await shell(cmd);
    const out = String(r.stdout || '').trim().split('\n').pop() || '';
    const parts = out.split('|');
    return { kind: parts[0] || 'UNKNOWN', count: Number(parts[1]) || 0 };
  } catch (e) {
    return { kind: 'ERR', count: 0 };
  }
}

// 每秒查一次该 provider 的节点数，最多等 seconds 秒，拿到 >0 立刻返回
async function waitProviderCount(ctl, name, seconds) {
  const prov = encodeURIComponent(name);
  for (let i = 0; i < seconds; i++) {
    await new Promise(r => setTimeout(r, 1000));
    try {
      const info = await ctl.request('GET', '/providers/proxies/' + prov, undefined, { timeout: 8000 });
      const cnt = ((info && info.proxies) || []).length;
      if (cnt > 0) return cnt;
    } catch (_) {}
  }
  return 0;
}

// 订阅链接持久化：file 模式下 config provider 不带 url，单独存一份纯文本元文件，
// 下次打开弹层回填、保存并检测时复用。
const subUrlPath = name => `${WORKDIR}/proxies/${name}.url`;
async function readSubUrl(name) {
  try {
    const r = await shell(`cat ${shq(subUrlPath(name))} 2>/dev/null || true`);
    return String(r.stdout || '').trim();
  } catch (_) { return ''; }
}
async function writeSubUrl(name, url) {
  try { await shell(`printf '%s' ${shq(url)} > ${shq(subUrlPath(name))}`); } catch (_) {}
}
// 走本机 shell 拉订阅原文（网页直连会被 CORS 拦）；curl 优先，缺命令时逐级回退 wget。
async function fetchSubText(url) {
  const cmd = [
    'u=' + shq(url),
    "b=''",
    'if command -v curl >/dev/null 2>&1; then b=$(curl -fsSL --connect-timeout 10 --max-time 20 "$u" 2>/dev/null); fi',
    '[ -z "$b" ] && b=$(wget -qO- --timeout=20 "$u" 2>/dev/null)',
    '[ -z "$b" ] && b=$(toybox wget -qO- "$u" 2>/dev/null)',
    '[ -z "$b" ] && b=$(busybox wget -qO- "$u" 2>/dev/null)',
    'printf \'%s\' "$b"',
  ].join('; ');
  const r = await shell(cmd, { timeout: 25000 });
  return String(r.stdout || '').trim();
}
// 订阅内容兜底 base64 解码：明文 URI / yaml 原样返回；纯 base64 文本尝试解码。
function maybeDecodeSub(raw) {
  if (/\b(vless|vmess|trojan|ss|ssr|hysteria|hy2|tuic|https?):\/\//i.test(raw)) return raw;
  try {
    const b64 = raw.replace(/\s+/g, '');
    if (/^[A-Za-z0-9+/=_-]+$/.test(b64) && b64.length > 0 && b64.length % 4 === 0) {
      return decodeURIComponent(escape(atob(b64)));
    }
  } catch (_) {}
  return raw;
}

function subLinkSheet() {
  const providers = (state.cfg && state.cfg['proxy-providers']) || {};
  // 只列出可导入/可编辑的远程订阅。
  const entries = Object.entries(providers).filter(([name]) => IMPORT_GROUPS.includes(name));
  const ownerGroups = buildOwnerGroups();

  const content = h('div', { style: 'padding:4px 0' });
  if (!entries.length) {
    content.append(h('div', { class: 'note', style: 'margin:0', text: '暂无远程代理订阅' }));
    openSheet('修改订阅链接', content);
      return;
  }

  content.append(note('订阅节点由对应代理组直接使用；需要前置时请在配置中单独设置 dialer-proxy。'));
  // 选择订阅（与「节点导入」分组下拉同款）
  content.append(h('div', { text: '选择订阅', style: 'font-size:14px;font-weight:600;margin-bottom:8px' }));
  const subItems = entries.map(([name]) => {
    const label = (SUBSCRIPTION_GROUPS[name] && SUBSCRIPTION_GROUPS[name].label) || name;
    const owner = FIXED_OWNER_LABEL[name] || (ownerGroups(name)[0] || '');
    return { value: name, label: owner ? `${label}（归属：${owner}）` : label };
  });
  const subPick = choiceSelect(subItems, subItems.length ? subItems[0].value : '', () => sync());
  content.append(subPick.el);

  // 订阅链接
  content.append(h('div', { text: '订阅链接', style: 'font-size:14px;font-weight:600;margin-bottom:8px' }));
  const input = h('input', { type: 'url', placeholder: 'https://...', style: 'width:100%;padding:12px;border-radius:12px;border:1px solid var(--sep);background:var(--fill);font-size:14px;box-sizing:border-box' });
  content.append(input);

  const sync = async () => {
    const name = subPick.value;
    input.value = (await readSubUrl(name)) || String((providers[name] || {}).url || '');
  };
  sync();

  const status = makeStatusBox();
  content.append(status.el);

  const saveBtn = h('button', { class: 'btn pri', text: '保存并检测', onclick: async () => {
    if (saveBtn.disabled) return;
    const name = subPick.value;
    const url = input.value.trim();
    if (!url) { uiToast('请填写订阅链接', 1500); return; }
    setSaveBarSuppressed(true);
    saveBtn.disabled = true; saveBtn.textContent = '检测中…';
    status.clear();
    try {
      const shownUrl = url.length > 72 ? url.slice(0, 44) + ' … ' + url.slice(-20) : url;
      const linkRow = status.show('link', '链接  ✅ ' + shownUrl);
      if (url.length > 72) {
        linkRow.title = url;
        linkRow.style.cursor = 'pointer';
        linkRow.onclick = () => {
          try { navigator.clipboard.writeText(url); uiToast('已复制完整链接', 1400); } catch (e) {}
        };
      }

      status.show('wait', '拉取  ⏳ 正在拉取订阅…');
      let raw = await fetchSubText(url);
      if (!raw) {
        status.show('wait', '拉取  ❌ 请手动关闭模块后再拉取订阅重试');
        saveBtn.disabled = false; saveBtn.textContent = '重新导入'; return;
      }
      raw = maybeDecodeSub(raw);

      const { parseProxyURIs } = await import('./proxy-uri.js');
      const result = parseProxyURIs(raw);
      const nodes = result.proxies || [];
      if (!nodes.length) {
        status.show('parse', '解析  ❌ 没有可用节点');
        saveBtn.disabled = false; saveBtn.textContent = '重新导入'; return;
      }

      const filepath = `${WORKDIR}/proxies/${name}.yaml`;
      // 覆盖前备份一份 .bak（只留最近一份）
      try {
        await shell(`[ -f ${shq(filepath)} ] && { rm -f ${shq(filepath)}.bak; cp ${shq(filepath)} ${shq(filepath)}.bak; } || true`);
      } catch (_) {}

      const dumpOpts = { lineWidth: -1, noRefs: true };
      const payload = jsyaml.dump({ proxies: nodes }, dumpOpts) + '\n';
      const wr = await writeText(filepath, payload);
      if (wr.errno !== 0) {
        status.show('write', '写入  ❌ 写入文件失败：' + String(wr.stderr || '').slice(0, 80));
        saveBtn.disabled = false; saveBtn.textContent = '重新导入'; return;
      }

      // 持久化订阅链接，供下次回填/拉取
      await writeSubUrl(name, url);

      const { controller } = await import('./mihomo-api.js');
      try { await controller.request('PUT', '/providers/proxies/' + encodeURIComponent(name), undefined, { timeout: 10000 }); } catch (_) {}
      const cnt = await waitProviderCount(controller, name, 10);
      if (cnt > 0) {
        status.show('live', `生效  ✅ 已写入 ${nodes.length} 个节点（当前共 ${cnt} 个）`);
      } else {
        status.show('live', '生效  ⚠️ 文件已写入，内核未完全重载，建议重启一次内核');
      }
      saveBtn.textContent = '完成';
      saveBtn.disabled = false;
      saveBtn.onclick = () => { close(); rerenderCurrent(); };
      rerenderCurrent();
    } finally {
      setSaveBarSuppressed(false);
    }
  }});

  const close = openSheet('修改订阅链接', content);
  setSheetFooterFlat(true);
  setSheetFooter(h('div', { style: 'display:flex;gap:8px;width:100%;box-sizing:border-box;align-items:center' },
    saveBtn,
    h('button', { class: 'btn', text: '清空', style: 'margin-left:auto;color:#ff4444;border-color:#ff4444', onclick: async () => {
      // 清空 = 节点快照写成空、订阅链接元文件一并删除并重载；下次打开链接栏为空。
      const name = subPick.value;
      const label = (SUBSCRIPTION_GROUPS[name] && SUBSCRIPTION_GROUPS[name].label) || name;
      status.clear();
      status.show('live', '清空  ⏳ 正在清空…');
      try {
        const filepath = `${WORKDIR}/proxies/${name}.yaml`;
        await shell(`printf 'proxies: []\n' > ${shq(filepath)}`);
        await shell(`rm -f ${shq(subUrlPath(name))}`);
        input.value = '';
        try {
          const { controller } = await import('./mihomo-api.js');
          await controller.request('PUT', '/providers/proxies/' + encodeURIComponent(name), undefined, { timeout: 10000 });
        } catch (e) { /* 空列表单 provider 重载会被内核 503 拒绝（file doesn't have any proxy），忽略；下面整份热重载兜底 */ }
        // 单 provider 不吃空列表，走整份热重载重读本地 file，把空快照落地成空壳（不重启内核）。
        await reloadCoreSilent({ silentOk: true, failMsg: '节点已清空，但内核重载失败：请重启服务' });
        status.show('live', '清空  ✅ 已清空节点与订阅链接');
        uiToast('已清空 ' + label + ' 的订阅节点与链接', 2000);
        setTimeout(() => rerenderCurrent(), 500);
      } catch (e) {
        status.show('live', '清空  ❌ ' + ((e && e.message) || e));
      }
    } })
  ));
}

// 可导入/可编辑的远程订阅：本地落盘文件名 + 对应的本地 provider 名（用于导入/清空后刷新）。
// 增删一类订阅只改这一处；IMPORT_GROUPS 由键派生，避免分组名单、文件名、provider 名三张表各改一遍。
const SUBSCRIPTION_GROUPS = {
  '国内订阅': { label: '国内订阅', file: '国内节点-本地.yaml', provider: '国内节点-本地' },
};
const IMPORT_GROUPS = Object.keys(SUBSCRIPTION_GROUPS);

function importNodeSheet() {
  const content = h('div', { style: 'padding:4px 0' });
  content.append(note('订阅节点由对应代理组直接使用；需要前置时请在配置中单独设置 dialer-proxy。'));

  // 选择分组
  content.append(h('div', { text: '选择分组', style: 'font-size:14px;font-weight:600;margin-bottom:8px' }));
  const groupItems = IMPORT_GROUPS.map(g => {
    const label = (SUBSCRIPTION_GROUPS[g] && SUBSCRIPTION_GROUPS[g].label) || g;
    const owner = FIXED_OWNER_LABEL[g];
    return { value: g, label: owner ? `${label}（归属：${owner}）` : label };
  });
  const groupPick = choiceSelect(groupItems, groupItems[0].value);
  content.append(groupPick.el);

  // 粘贴节点链接
  content.append(h('div', { text: '粘贴节点链接（支持多行批量导入）', style: 'font-size:14px;font-weight:600;margin-bottom:8px' }));
  // 固定高度的输入视口：粘贴一整份订阅后不跟着内容长高（默认的 textareaAutoGrow
  // 会把框撑到满屏、把下面的状态行和按钮全顶出去），超出的部分在框内滚动。
  const textarea = h('textarea', { 'data-no-autogrow': '1', placeholder: 'vmess://...\nvless://...', style: 'width:100%;height:180px;padding:12px;border-radius:12px;border:1px solid var(--sep);background:var(--fill);font-size:13px;box-sizing:border-box;resize:none;font-family:monospace' });
  content.append(textarea);

  const status = makeStatusBox();
  content.append(status.el);

  const importBtn = h('button', { class: 'btn pri', text: '导入并检测', onclick: async () => {
    if (importBtn.disabled) return;
    const text = textarea.value.trim();
    if (!text) { uiToast('请粘贴节点链接', 1500); return; }
    const group = groupPick.value;
    const filename = SUBSCRIPTION_GROUPS[group].file;
    const providerName = SUBSCRIPTION_GROUPS[group].provider;
    const filepath = `/data/adb/mihomo/proxies/${filename}`;

    importBtn.disabled = true; importBtn.textContent = '检测中…';
    status.clear();
    try {
      // ① 解析
      const { parseProxyURIs } = await import('./proxy-uri.js');
      status.show('parse', '解析  ⏳ 正在解析粘贴内容…');
      const result = parseProxyURIs(text);
      const nodes = result.proxies || [];
      const errs = result.errors || [];
      if (!nodes.length) {
        const first = errs[0];
        status.show('parse', '解析  ❌ 没有可用节点' + (first ? `（第 ${first.line} 行：${first.message}）` : ''));
        importBtn.textContent = '重新导入'; importBtn.disabled = false;
        return;
      }
      status.show('parse', `解析  ✅ ${nodes.length} 个有效` + (errs.length ? `，${errs.length} 行跳过（第 ${errs[0].line} 行：${errs[0].message}${errs.length > 1 ? ' 等' : ''}）` : ''));

      const { shell } = await import('./core.js');
      const { controller } = await import('./mihomo-api.js');
      const prov = encodeURIComponent(providerName);

      // ② 记录导入前的节点数（查不到按 0）
      let n0 = 0;
      try {
        const before = await controller.request('GET', '/providers/proxies/' + prov, undefined, { timeout: 8000 });
        n0 = ((before && before.proxies) || []).length;
      } catch (_) {}

      // ③ 写入本地合集文件
      status.show('write', '写入  ⏳ 正在写入本地合集…');
      const dir = '/data/adb/mihomo/proxies';
      const mk = await shell(`mkdir -p ${dir}`);
      if (mk.errno !== 0) {
        status.show('write', '写入  ❌ 创建目录失败：' + String(mk.stderr || '').slice(0, 80));
        importBtn.textContent = '重新导入'; importBtn.disabled = false; return;
      }
      const dumpOpts = { lineWidth: -1, noRefs: true };

      // 读取已有节点；结构不符合 {proxies: [...]} 时直接拦下：不写入、不自动重建
      let oldNodes = [];
      let fileBroken = false;
      try {
        const cur = await shell(`cat "${filepath}" 2>/dev/null`);
        const raw = String(cur.stdout || '').trim();
        if (raw) {
          // 只有「真损坏」才拦：YAML 解析失败、顶层不是映射、proxies 存在但不是列表。
          // 空文件、只有注释、proxies:（空值）、proxies: [] 都算「0 个节点」，照常写入。
          let parsed = null;
          let parseErr = false;
          try { parsed = jsyaml.load(raw); } catch (e) { parseErr = true; }
          if (parseErr) {
            fileBroken = true;
          } else if (parsed == null) {
            oldNodes = [];
          } else if (typeof parsed !== 'object' || Array.isArray(parsed)) {
            fileBroken = true;
          } else if (parsed.proxies == null) {
            oldNodes = [];
          } else if (Array.isArray(parsed.proxies)) {
            oldNodes = parsed.proxies.filter(p => p && p.name);
          } else {
            fileBroken = true;
          }
        }
      } catch (e) { oldNodes = []; }
      if (fileBroken) {
        status.show('write', '写入  ❌ 原文件结构损坏，未写入：请先点「清空」重置后再导入');
        importBtn.textContent = '重新导入'; importBtn.disabled = false; return;
      }

      const seen = new Set(oldNodes.map(p => String(p.name)));
      const fresh = nodes.filter(n => n && n.name && !seen.has(String(n.name)));
      const dupCount = nodes.length - fresh.length;
      if (!fresh.length) {
        status.show('write', `写入  ⚠️ ${nodes.length} 条全部重复，未写入（文件现有 ${oldNodes.length} 条）`);
        importBtn.textContent = '完成'; importBtn.disabled = false;
        importBtn.onclick = () => { close(); rerenderCurrent(); };
        return;
      }

      // 写入前备份原文件（保留最近 3 份），万一写坏可原样还原
      try {
        await shell(`cp "${filepath}" "${filepath}.bak.$(date +%s)" 2>/dev/null; ls -t "${filepath}".bak.* 2>/dev/null | awk 'NR>3' | while read -r f; do rm -f "$f"; done`);
      } catch (_) {}

      // 整份重写：先写临时文件再原子替换，避免追加造成的结构破坏
      const merged = oldNodes.concat(fresh);
      const payload = jsyaml.dump({ proxies: merged }, dumpOpts) + '\n';
      const wr = await writeText(filepath, payload);
      if (wr.errno !== 0) {
        status.show('write', '写入  ❌ 写入文件失败：' + String(wr.stderr || '').slice(0, 80));
        importBtn.textContent = '重新导入'; importBtn.disabled = false; return;
      }
      // 回读校验：YAML 必须能解析、顶层是 proxies、条数与预期一致，否则还原备份
      let fileCount = null;
      let verifyOk = false;
      try {
        const rc = await shell(`cat "${filepath}" 2>/dev/null`);
        const obj = jsyaml.load(String(rc.stdout || ''));
        if (obj && Array.isArray(obj.proxies)) {
          fileCount = obj.proxies.length;
          verifyOk = fileCount === merged.length;
        }
      } catch (_) { verifyOk = false; }
      if (!verifyOk) {
        const rb = await shell(`ls -t "${filepath}".bak.* 2>/dev/null | head -1`);
        const bak = String(rb.stdout || '').trim();
        if (bak) await shell(`cp "${bak}" "${filepath}"`);
        status.show('write', '写入  ❌ 写入后校验失败，' + (bak ? '已还原原文件' : '且无备份可还原'));
        importBtn.textContent = '重新导入'; importBtn.disabled = false; return;
      }
      status.show('write', `写入  ✅ 写入 ${fresh.length} 条`
        + (dupCount ? `，跳过 ${dupCount} 条重复` : '')
        + `（文件现有 ${fileCount} 条）`);

      // ④ 让内核加载并核对生效
      status.show('live', '生效  ⏳ 正在让内核加载新节点…');
      try { await controller.request('PUT', '/providers/proxies/' + prov, undefined, { timeout: 10000 }); } catch (_) {}
      let n1 = n0;
      for (let i = 0; i < 10; i++) {
        await new Promise(r => setTimeout(r, 1000));
        try {
          const after = await controller.request('GET', '/providers/proxies/' + prov, undefined, { timeout: 8000 });
          n1 = ((after && after.proxies) || []).length;
          if (n1 > n0) break;
        } catch (_) {}
      }
      const added = n1 - n0;
      if (added >= fresh.length) {
        status.show('live', `生效  ✅ 新增 ${added} 个（当前共 ${n1} 个）`);
      } else if (added > 0) {
        status.show('live', `生效  ⚠️ 只生效 ${added} / ${fresh.length} 个（当前共 ${n1} 个）：内核未完全重载，建议重启一次内核`);
      } else {
        status.show('live', `生效  ❌ 未生效（当前仍是 ${n1} 个）：请重启一次内核再确认`);
      }
      // ⑤ 整份热重载：只刷单个 provider 时代理组的成员列表不会重建，
      // 新节点要等轮询甚至重开 App 才冒出来。热重载会按最新文件重建所有组。
      status.show('reload', '重载  ⏳ 正在重载本地配置…');
      let reloaded = false;
      try { reloaded = await reloadCoreSilent({ silentOk: true }); } catch (_) {}
      status.show('reload', reloaded
        ? '重载  ✅ 本地配置已重载，节点已可选用'
        : '重载  ⚠️ 自动重载失败，请重启一次服务再看节点');
      importBtn.textContent = '完成';
      importBtn.disabled = false;
      importBtn.onclick = () => { close(); rerenderCurrent(); };
      setTimeout(() => rerenderCurrent(), 300);
    } catch (e) {
      status.show('live', '失败  ❌ ' + e.message);
      importBtn.textContent = '重新导入'; importBtn.disabled = false;
    }
  }});

  const close = openSheet('节点导入', content);

  setSheetFooterFlat(true);
  setSheetFooter(h('div', { style: 'display:flex;gap:8px;width:100%;box-sizing:border-box;align-items:center' },
    importBtn,
    h('button', { class: 'btn', text: '清空', style: 'margin-left:auto;color:#ff4444;border-color:#ff4444', onclick: async () => {
      const group = groupPick.value;
      const filename = SUBSCRIPTION_GROUPS[group].file;
      // 不弹确认框，点「清空」直接清（2026-11-17 按要求去掉）
      status.clear();
      try {
        const { shell } = await import('./core.js');
        const filepath = `/data/adb/mihomo/proxies/${filename}`;
        await shell(`echo 'proxies: []' > "${filepath}"`);
        try {
          const { controller } = await import('./mihomo-api.js');
          const providerName = SUBSCRIPTION_GROUPS[group].provider;
          await controller.request('PUT', '/providers/proxies/' + encodeURIComponent(providerName), undefined, { timeout: 10000 });
        } catch (e) {}
        await reloadCoreSilent({ silentOk: true, failMsg: '节点已清空，但内核重载失败：请重启服务' });
        status.show('live', '清空  ✅ 已清空本地节点');
        uiToast('已清空 ' + group + ' 的本地节点', 2000);
        setTimeout(() => rerenderCurrent(), 500);
      } catch (e) {
        status.show('live', '清空  ❌ ' + e.message);
      }
    }})
  ));
}

// 把图片数据压到能塞进 localStorage 的尺寸：最长边 maxSide，JPEG 质量 quality。
// 原图本身就够小就直接返回，不重复压（避免无谓的二次损失）。
function shrinkImageDataUrl(src, maxSide, quality) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (!w || !h) { resolve(src); return; }
      const scale = Math.min(1, maxSide / Math.max(w, h));
      if (scale >= 0.999 && src.length < 3 * 1024 * 1024) { resolve(src); return; }
      const cw = Math.max(1, Math.round(w * scale));
      const ch = Math.max(1, Math.round(h * scale));
      const cv = document.createElement('canvas');
      cv.width = cw;
      cv.height = ch;
      const ctx = cv.getContext('2d');
      if (!ctx) { resolve(src); return; }
      ctx.drawImage(img, 0, 0, cw, ch);
      let out = src;
      try { out = cv.toDataURL('image/jpeg', quality); } catch (e) { out = src; }
      // 压完反而更大（极小的 png 之类）就还用原图。
      resolve(out && out.length < src.length ? out : src);
    };
    img.onerror = () => resolve(src);
    img.src = src;
  });
}

function applyBgImage(src) {
  const layer = document.getElementById('bg-layer');
  const img = document.getElementById('bg-img');
  if (!layer || !img) return;
  if (src) {
    img.src = src;
    layer.style.display = '';
  } else {
    img.removeAttribute('src');
    layer.style.display = 'none';
  }
  // 吸顶条上方的补缝层要跟着壁纸换图（它铺的就是同一张图）。
  try { syncStickyMaskBg(); } catch (e) { /* 补缝层同步失败不影响壁纸 */ }
}

// 壁纸层尺寸锁定：记录进入页面时的完整视口宽高，键盘弹起只压矮高度时不重锁，
// 避免 fixed 层跟着变矮、img 重新 cover 裁剪造成局部放大。只有宽度真变（旋转等）才重新量。
let bgBaseW = 0;
function lockBgSize() {
  const layer = document.getElementById('bg-layer');
  if (!layer) return;
  const w = window.innerWidth || document.documentElement.clientWidth || 0;
  const h = window.innerHeight || document.documentElement.clientHeight || 0;
  if (w <= 0 || h <= 0) return;
  layer.style.width = w + 'px';
  layer.style.height = h + 'px';
  bgBaseW = w;
}
function onBgResize() {
  const w = window.innerWidth || document.documentElement.clientWidth || 0;
  if (bgBaseW && Math.abs(w - bgBaseW) > 24) lockBgSize();
}
if (typeof window !== 'undefined') {
  window.addEventListener('resize', onBgResize, { passive: true });
  if (window.visualViewport) window.visualViewport.addEventListener('resize', onBgResize, { passive: true });
}

// 应用透明度——覆盖CSS变量，所有组件自动生效
// 透明度设置要按当前主题取底色：以前这里写死成白色，深色主题（--text 是白的）
// 下卡片底色也被刷成半透明白，结果白字白底整页糊成一片。
// 深色/浅色两套底值集中在这里，切主题时由 applyTheme 重新调用本函数。
function opacityTones() {
  return {
    card: '#ffffff', card2: '#f5f6fa',
    fill: 'rgba(128,128,128,0.12)', fill2: 'rgba(128,128,128,0.2)',
    nav: 'rgba(250,250,252,0.82)',
    node: '#EDEDF3', nodeHover: '#E3E3EC',
  };
}

function currentOpacityPref() {
  const v = Number(localStorage.getItem('mihomo-opacity'));
  return Number.isFinite(v) && v > 0 && v <= 100 ? v : 60;
}

function applyOpacity(v) {
  const raw = Number(v);
  const op = (Number.isFinite(raw) && raw > 0 && raw <= 100 ? raw : 60) / 100;
  const t = opacityTones();
  const root = document.documentElement;
  const mix = base => `color-mix(in srgb, ${base} ${op * 100}%, transparent)`;
  // 报告弹层（启动 / 关闭 / 已停止）在全局基础上再淡 40 个百分点：
  // 滑块 100% → 弹层 60%，滑块 60% → 弹层 20%，滑块 ≤40% → 归零全透。
  // 始终由滑块推出来，不是写死的白度。
  const sheetOp = Math.max(0, op - 0.4);
  root.style.setProperty('--card-sheet', `color-mix(in srgb, ${t.card} ${sheetOp * 100}%, transparent)`);
  root.style.setProperty('--card-opacity', op);
  root.style.setProperty('--card', mix(t.card));
  root.style.setProperty('--card-2', mix(t.card2));
  root.style.setProperty('--fill', mix(t.fill));
  root.style.setProperty('--fill-2', mix(t.fill2));
  root.style.setProperty('--nav-bg', mix(t.nav));
  root.style.setProperty('--node-bg', mix(t.node));
  root.style.setProperty('--node-bg-hover', mix(t.nodeHover));
}

// 应用毛玻璃
function applyBlur(v) {
  document.documentElement.style.setProperty('--card-blur', v + 'px');
  document.documentElement.style.setProperty('--bar-blur', v + 'px');
}

// 启动时恢复设置
(function restoreMenuPrefs() {
  // 「已清除」优先：清壁纸时桥可能没删成功，不能因为还剩个文件就把旧图又顶出来。
  const cleared = localStorage.getItem('mihomo-bg-cleared') === '1';
  // 先问原生桥有没有存过壁纸（file:// 路径，不受 5MB 限制），没有再读旧的位置。
  let bg = '';
  if (!cleared) {
    try {
      if (window.MihomoBg && typeof window.MihomoBg.path === 'function') bg = window.MihomoBg.path() || '';
    } catch (e) { bg = ''; }
    if (!bg) bg = localStorage.getItem('mihomo-bg-image') || '';
  }
  if (bg) applyBgImage(bg);
  else if (cleared) applyBgImage(null);
  else applyBgImage('bg.webp');
  lockBgSize();
  applyOpacity(currentOpacityPref());
  const bl = localStorage.getItem('mihomo-blur');
  applyBlur(bl || 20);
})();

// ================= 导航页（原生） =================
// 导航页与其他页面共用同一套 card()/groupTitle() 组件和动态卡片样式，
// 不再使用独立 iframe，避免 iframe 内外部主题、间距和滚动行为割裂。
function renderNav(el) {
  clearEl(el);
  if (el._navTimer) clearInterval(el._navTimer);
  if (el._navKeyHandler) document.removeEventListener('keydown', el._navKeyHandler);

  const H = (typeof location !== 'undefined' && location.hostname) || '127.0.0.1';
  const groups = [
    {
      name: 'Web 站点',
      items: [
        { icon: h('img', { src: 'img/obsidian.svg', alt: '' }), name: '阿林笔记', desc: 'Markdown 笔记 · 双链 / 图谱', url: `http://${H}:8100/` },
        { icon: '🗂', name: 'AList 网盘', desc: '聚合网盘', url: `http://${H}:5244/` },
        { icon: '🛜', name: 'mihomo 面板', desc: '代理控制面板', url: `http://${H}:8080/` },
        { icon: '⬇️', name: 'AriaNg', desc: 'aria2 下载面板', url: `http://${H}:8080/ariang/` },
      ],
    },
    {
      name: '本机服务',
      items: [
        { icon: h('img', { src: 'img/magpie.png', alt: '' }), name: 'Magpie 管理', desc: 'AI 网关管理 · 需 web key', url: `http://${H}:3430/` },
        { icon: '💼', name: '本地 CRM', desc: '客户管理 · 端口 8000', url: `http://${H}:8000/` },
        { icon: h('img', { src: 'img/dsh.svg', alt: '' }), name: 'DeepSeek Harness', desc: 'DSH Web GUI · 端口 3080', url: `http://${H}:3080/` },
      ],
    },
  ];

  const clock = h('div', { class: 'nav-clock', text: '--:--' });
  const dateLine = h('div', { class: 'nav-date' });
  const q = h('input', { type: 'text', class: 'nav-search', placeholder: '搜索站点、说明…', autocomplete: 'off', spellcheck: false });
  const search = h('div', { class: 'nav-search-wrap' },
    h('span', { class: 'nav-search-ic', html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg>' }),
    q,
    h('kbd', { class: 'nav-search-key', text: '/' }),
  );
  const hero = card();
  hero.classList.add('nav-hero');
  hero.append(clock, dateLine, search);
  el.append(hero);

  const resultHost = h('div', { class: 'nav-results' });
  el.append(resultHost);

  const renderResults = (filter) => {
    clearEl(resultHost);
    const kw = String(filter || '').trim().toLowerCase();
    let total = 0;
    for (const group of groups) {
      const hit = group.items.filter(it => !kw || (it.name + ' ' + it.desc + ' ' + it.url).toLowerCase().includes(kw));
      if (!hit.length) continue;
      total += hit.length;
      const section = h('section', { class: 'nav-section' });
      section.append(groupTitle(group.name));
      const grid = h('div', { class: 'nav-grid' });
      for (const it of hit) {
        const icon = typeof it.icon === 'string'
          ? h('div', { class: 'nav-item-icon', text: it.icon })
          : h('div', { class: 'nav-item-icon' }, it.icon);
        const item = h('a', { class: 'nav-item', href: it.url, target: '_blank', rel: 'noopener' },
          icon,
          h('div', { class: 'nav-item-meta' },
            h('div', { class: 'nav-item-name', text: it.name }),
            h('div', { class: 'nav-item-desc', text: it.desc })),
        );
        grid.append(item);
      }
      section.append(grid);
      resultHost.append(section);
    }
    if (!total) resultHost.append(h('div', { class: 'nav-empty', text: '没有匹配的站点' }));
  };

  q.addEventListener('input', () => renderResults(q.value));

  const onKey = (ev) => {
    if (current !== 'page-nav') return;
    if (ev.key === '/' && document.activeElement !== q) {
      ev.preventDefault();
      q.focus();
      q.select();
    } else if (ev.key === 'Escape' && document.activeElement === q) {
      q.value = '';
      renderResults('');
      q.blur();
    } else if (ev.key === 'Enter' && document.activeElement === q) {
      const first = resultHost.querySelector('a.nav-item');
      if (first) first.click();
    }
  };
  el._navKeyHandler = onKey;
  document.addEventListener('keydown', onKey);

  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const greet = (hour) => {
    if (hour < 5) return '夜深了';
    if (hour < 9) return '早上好';
    if (hour < 12) return '上午好';
    if (hour < 14) return '中午好';
    if (hour < 18) return '下午好';
    if (hour < 23) return '晚上好';
    return '夜深了';
  };
  const tick = () => {
    const d = new Date();
    clock.textContent = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    dateLine.textContent = `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日 · ${week[d.getDay()]} · ${greet(d.getHours())}`;
  };
  tick();
  el._navTimer = setInterval(tick, 10000);
  renderResults('');
}
PAGE_RENDER['page-nav'] = renderNav;
PAGE_RENDER['page-menu'] = renderMenu;

// ============================================================
// 菜单 · 快捷加规则
// 批量粘贴域名/IP → 选出口 → 插入 rules 段 → 保存并热重载
// ============================================================
const QRULE_POS = [
  ['beforeOverseas', '海外域名规则之前（推荐）'],
  ['top', '规则最顶部'],
  ['bottom', 'MATCH 之前（末尾）'],
];

// 规则类型：auto 为自动识别；其余为手动指定，标签里中文附在类型名后面。
const QRULE_TYPES = [
  ['auto', '自动识别（推荐）'],
  ['DOMAIN-SUFFIX', 'DOMAIN-SUFFIX 域名后缀'],
  ['DOMAIN', 'DOMAIN 完整域名'],
  ['DOMAIN-KEYWORD', 'DOMAIN-KEYWORD 域名关键词'],
  ['DOMAIN-WILDCARD', 'DOMAIN-WILDCARD 域名通配'],
  ['IP-CIDR', 'IP-CIDR IPv4 段'],
  ['IP-CIDR6', 'IP-CIDR6 IPv6 段'],
  ['GEOSITE', 'GEOSITE 站点分类库'],
  ['GEOIP', 'GEOIP 国家/地区'],
];

// 出口候选：三个常用出口排前面（缺了就补上），其余代理组跟在后面
const QRULE_PREFERRED = ['国外节点', '国内节点', '直连出口'];

function qrulePolicies() {
  const groups = (state.cfg && state.cfg['proxy-groups']) || [];
  const proxies = (state.cfg && state.cfg.proxies) || [];
  const groupNames = groups.map(g => (g && g.name) || '').filter(Boolean);
  const proxyNames = proxies.map(p => (p && p.name) || '').filter(Boolean);
  // 候选池合并代理组 + proxies 内置伪出站（如「直连出口」是 type: direct 伪出站，不在任何组里），
  // 对齐 pages-config.js policyNames() 的合并口径。
  const all = [...new Set([...groupNames, ...proxyNames])];
  // 对齐独立脚本菜单：常用 3 项排前面（国外节点 / 国内节点 / 直连出口）；
  // 若配置里一个常用项都不在（异常情况），兜底列出全部现有目标，避免下拉空掉。
  const preferred = QRULE_PREFERRED.filter(n => all.indexOf(n) !== -1);
  return preferred.length ? preferred : all;
}

// 输入清洗：换行 / 斜杠 / 逗号 / 空格 / 顿号 都当分隔。
// 逐段处理：先剥协议头，IP 段原样保留，其余按「路径 → 端口 → 首尾点斜杠」清理，
// 再丢掉明显是文件名的片段（a.js / x.png 这种不是域名）。
const QRULE_FILE_EXT = /^[a-z0-9._-]+\.(?:js|mjs|css|png|jpe?g|gif|webp|svg|ico|m3u8|ts|mp4|m4s|json|html?|woff2?|ttf|eot|txt|xml|map|zip|apk|bin)$/i;

function qruleTokens(text, allowBare) {
  const out = [];
  const push = s => { if (s && out.indexOf(s) === -1) out.push(s); };
  String(text || '').split(/[\s,，;；、]+/).forEach(raw => {
    let s = String(raw || '').trim().replace(/^[a-z]+:\/\//i, '');
    if (!s || s.charAt(0) === '#') return;
    // 整段就是一个 IP / 带掩码的 IP 段：直接收
    if (/^[0-9]{1,3}(?:\.[0-9]{1,3}){3}(?:\/[0-9]{1,2})?$/.test(s)) { push(s); return; }
    if (/^\[?[0-9a-f:]+\]?(?:\/[0-9]{1,3})?$/i.test(s) && s.indexOf(':') !== -1) { push(s.replace(/^\[|\]$/g, '')); return; }
    // 其余按 / 切：带协议头的只取第一段（后面一定是路径），否则每段都可能是条目
    s.split(/[\/／]+/).forEach(seg => {
      let t = String(seg || '').trim()
        .replace(/:\d+$/, '')          // 端口
        .replace(/^\.+/, '')           // 前导点
        .replace(/[.]+$/, '');         // 尾点（FQDN 写法）
      if (!t) return;
      if (QRULE_FILE_EXT.test(t)) return;                                     // 文件名
      if (allowBare && t.indexOf('.') === -1 && t.indexOf(':') === -1) { push(t); return; }  // 裸词类别名（cn/gfw 等）
      if (t.indexOf(':') === -1 && !/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(t)) return;  // 不像域名
      push(t);
    });
  });
  return out;
}

// 类型自动判定：IPv4/IPv6 段走 IP-CIDR(6)，其余一律 DOMAIN-SUFFIX
function qruleLine(token, policy, type) {
  if (type && type !== 'auto') return type + ',' + token + ',' + policy;
  if (/^[0-9]{1,3}(?:\.[0-9]{1,3}){3}(?:\/[0-9]{1,2})?$/.test(token)) return 'IP-CIDR,' + token + ',' + policy;
  if (token.indexOf(':') !== -1) return 'IP-CIDR6,' + token + ',' + policy;
  return 'DOMAIN-SUFFIX,' + token + ',' + policy;
}

// 现有 rules 段里已存在的规则行（用于去重）
function qruleExisting(text) {
  const out = [];
  let inBlock = false;
  String(text || '').split('\n').forEach(l => {
    if (!inBlock && /^rules\s*:/.test(l)) { inBlock = true; return; }
    if (!inBlock) return;
    if (l.trim() && !/^\s/.test(l)) { inBlock = false; return; }
    const m = l.match(/^\s*-\s*(.+?)\s*$/);
    if (m) out.push(m[1]);
  });
  return out;
}

// 在 rules 段内按标记栈回放，返回规则行 ruleIdx 所在的最外层标记块开标记行号；不在任何块内返回 -1。
function qruleOuterOpen(arr, start, end, ruleIdx) {
  const OPEN = /^\s*#\s*>>>\s*(.+?)\s*$/;
  const CLOSE = /^\s*#\s*<<</;
  const stack = [];
  for (let i = start + 1; i < end; i++) {
    if (i === ruleIdx) break;
    const om = arr[i].match(OPEN);
    if (om) { stack.push({ openIdx: i, name: om[1].trim() }); continue; }
    if (CLOSE.test(arr[i])) { stack.pop(); continue; }
  }
  return stack.length ? stack[0].openIdx : -1;
}

// 查找已有的同名命名分组块，返回 { open, close }；找不到返回 null。组名比对忽略大小写。
function qruleFindBlock(arr, start, end, label) {
  const OPEN = /^\s*#\s*>>>\s*(.+?)\s*$/;
  const CLOSE = /^\s*#\s*<<</;
  const eqName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  const stack = [];
  for (let i = start + 1; i < end; i++) {
    const om = arr[i].match(OPEN);
    if (om) { stack.push({ openIdx: i, name: om[1].trim() }); continue; }
    if (CLOSE.test(arr[i])) {
      const blk = stack.pop();
      if (blk && eqName(blk.name, label)) return { open: blk.openIdx, close: i };
      continue;
    }
  }
  return null;
}

// 把新规则行插进 YAML 文本的 rules 段；插入点按 pos 决定。
// 同名已有分组 → 并入其闭标记之前；新命名组落到外层大组边界之外，独立成顶层分组。
function qruleInsertInto(text, lines, pos, name) {
  const arr = String(text).split('\n');
  let start = -1;
  for (let i = 0; i < arr.length; i++) { if (/^rules\s*:\s*(#.*)?$/.test(arr[i])) { start = i; break; } }
  if (start < 0) throw new Error('配置里没有 rules: 段，无法插入');
  let end = arr.length;
  for (let i = start + 1; i < arr.length; i++) {
    if (!arr[i].trim()) continue;
    if (!/^\s/.test(arr[i])) { end = i; break; }
  }
  const label = String(name || '').replace(/[\r\n]/g, ' ').trim();
  const ins = lines.map(l => '  - ' + l);

  // ① 同名已有分组块：新规则并入该块闭标记之前，不再新开一对标记（PLAN-21）。
  if (label) {
    const existing = qruleFindBlock(arr, start, end, label);
    if (existing) {
      const next = arr.slice(0, existing.close).concat(ins, arr.slice(existing.close));
      return normalizeRuleMarkers(next.join('\n'));
    }
  }

  // ② 定位锚点规则行。
  let anchorRule = -1;
  if (pos === 'bottom') {
    for (let i = start + 1; i < end; i++) { if (/^\s*-\s*MATCH\b/i.test(arr[i])) { anchorRule = i; break; } }
  } else if (pos !== 'top') {
    for (let i = start + 1; i < end; i++) { if (/(?:RULE-SET|rule-set)\s*,\s*(?:海外域名|大陆域名)/i.test(arr[i])) { anchorRule = i; break; } }
  }

  // 锚点规则若落在某个外层标记块内，新块插到该外层开标记之前，避免被嵌套进外层大组（PLAN-22）。
  let insertAt = end;
  if (pos === 'top') insertAt = start + 1;
  else if (anchorRule >= 0) {
    const outer = qruleOuterOpen(arr, start, end, anchorRule);
    insertAt = outer >= 0 ? outer : anchorRule;
  }

  // 有名称就在这组规则外面包一层注释标记，方便以后在配置里一眼认出、整组删除。
  const marked = label ? ['  # >>> ' + label, ...ins, '  # <<< ' + label] : ins;
  const next = arr.slice(0, insertAt).concat(marked, arr.slice(insertAt));
  return normalizeRuleMarkers(next.join('\n'));
}

// 新增规则写入后：在规则页定位到新增行并临时高亮标注，短时消退。
function flashNewRules(lines) {
  if (!lines || !lines.length) return;
  const want = new Set(lines);
  requestAnimationFrame(() => {
    document.querySelectorAll('.rule-row code').forEach(code => {
      if (!want.has(String(code.textContent || '').trim())) return;
      const row = code.closest('.rule-row');
      if (!row) return;
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      row.classList.add('rule-new-flash');
      setTimeout(() => row.classList.remove('rule-new-flash'), 2600);
    });
  });
}

function quickRuleSheet() {
  const content = h('div', { style: 'padding:4px 0' });
  content.append(note('粘贴域名或 IP：一行一个，也可用 / 、逗号、空格分隔。类型默认自动识别（域名按后缀、IP 按段），也可在上面手动选；自动去掉端口和路径。添加后立即保存并热重载内核。'));

  // 选择出口
  content.append(h('div', { text: '选择出口', style: 'font-size:14px;font-weight:600;margin-bottom:8px' }));
  const pols = qrulePolicies();
  const polPick = choiceSelect(pols.map(v => ({ value: v, label: v })), pols[0] || '国外节点');
  content.append(polPick.el);

  // 选择规则类型
  content.append(h('div', { text: '规则类型', style: 'font-size:14px;font-weight:600;margin:14px 0 8px' }));
  const typePick = choiceSelect(QRULE_TYPES.map(([v, l]) => ({ value: v, label: l })), 'auto');
  content.append(typePick.el);

  // 选择插入位置
  content.append(h('div', { text: '插入位置', style: 'font-size:14px;font-weight:600;margin:14px 0 8px' }));
  const posPick = choiceSelect(QRULE_POS.map(([v, l]) => ({ value: v, label: l })), 'beforeOverseas');
  content.append(posPick.el);

  // 规则组名称（可留空）
  content.append(h('div', { text: '规则名称（备注用，可留空）', style: 'font-size:14px;font-weight:600;margin:14px 0 8px' }));
  // 纯文本输入：以前挂 datalist 想给「备注名」做候选，但它喂的是 config 里的规则分组名，
  // Android WebView 会在输入框右侧长出下拉箭头、点一下就弹分组名列表，纯属干扰，去掉。
  const nameInput = h('input', {
    type: 'text',
    placeholder: '如：某站走国外、Telegram 备用',
    style: 'width:100%;padding:12px;border-radius:12px;border:1px solid var(--sep);background:var(--fill);font-size:14px;box-sizing:border-box;color:var(--text)',
  });
  content.append(nameInput);

  // 粘贴域名 / IP
  content.append(h('div', { text: '粘贴域名 / IP（支持多行，也可用 / 分隔）', style: 'font-size:14px;font-weight:600;margin:14px 0 8px' }));
  const textarea = h('textarea', {
    'data-no-autogrow': '1',
    spellcheck: false,
    placeholder: 'zh.stripchats.io\nassets.chapturist.com:443/a.js\n1.2.3.0/24',
    style: 'width:100%;height:150px;padding:12px;border-radius:12px;border:1px solid var(--sep);background:var(--fill);font-size:13px;box-sizing:border-box;resize:none;font-family:monospace;color:var(--text)',
  });
  content.append(textarea);

  const status = makeStatusBox();
  content.append(status.el);

  function collect() {
    const bare = ['GEOSITE', 'GEOIP', 'DOMAIN-KEYWORD'].indexOf(typePick.value) !== -1;
    const toks = qruleTokens(textarea.value, bare);
    const existing = qruleExisting(state.raw || '');
    const lines = [];
    const dup = [];
    toks.forEach(t => {
      const line = qruleLine(t, polPick.value, typePick.value);
      if (existing.indexOf(line) !== -1 || lines.indexOf(line) !== -1) dup.push(line);
      else lines.push(line);
    });
    return { lines, dup };
  }

  // 预览：不关弹层、不落盘，在状态框干跑罗列将写入的规则行与条数；重复条目标注跳过。
  function showPreview() {
    let res;
    try { res = collect(); }
    catch (e) {
      status.clear();
      status.show('preview', '❌ 预览出错：' + ((e && e.message) || e));
      return false;
    }
    const { lines, dup } = res;
    status.clear();
    if (!lines.length && !dup.length) {
      status.show('preview', '❌ 没有识别到有效域名 / IP');
      return false;
    }
    const parts = [];
    if (lines.length) {
      parts.push(`将新增 ${lines.length} 条：\n` + lines.map(l => '· ' + l).join('\n'));
    }
    if (dup.length) {
      parts.push(`已存在、跳过 ${dup.length} 条：\n` + dup.map(l => '· ' + l).join('\n'));
    }
    status.show('preview', '👁 预览（仅核对，不落盘）\n' + parts.join('\n\n'));
    return true;
  }

  const prevBtn = h('button', { class: 'btn', text: '预览', style: 'margin-left:auto', onclick: () => { showPreview(); } });

  let done = false;   // 保存成功后按钮变「完成」，再点直接关弹层
  const addBtn = h('button', { class: 'btn pri', text: '添加并保存', onclick: async () => {
    if (done) { close(); rerenderCurrent(); return; }
    if (addBtn.disabled) return;
    const { lines } = collect();
    if (!lines.length) { uiToast('没有可添加的规则', 1600); showPreview(); return; }
    if (!state.raw) { uiToast('配置尚未读取，请稍后再试', 2000); return; }
    addBtn.disabled = true; addBtn.textContent = '写入中…';
    status.clear();
    status.show('run', '写入  ⏳ 正在写入规则…');
    let next;
    try { next = qruleInsertInto(state.raw, lines, posPick.value, nameInput.value); }
    catch (e) {
      status.show('run', '写入  ❌ 插入失败：' + ((e && e.message) || e));
      addBtn.textContent = '添加并保存'; addBtn.disabled = false; return;
    }
    if (!applyConfigDraft(next)) {
      status.show('run', '写入  ❌ 配置未通过解析，已取消');
      addBtn.textContent = '添加并保存'; addBtn.disabled = false; return;
    }
    status.show('run', '写入  ✅ 已加入 ' + lines.length + ' 条\n生效  ⏳ 正在保存并热重载…');
    const ok = await saveConfig({});
    if (ok) {
      status.show('run', '写入  ✅ 已加入 ' + lines.length + ' 条\n生效  ✅ 已保存并热重载');
      done = true;
      addBtn.textContent = '完成'; addBtn.disabled = false;
      const newLines = lines.slice();
      setTimeout(() => { rerenderCurrent(); flashNewRules(newLines); }, 300);
    } else {
      status.show('run', '写入  ✅ 已加入 ' + lines.length + ' 条\n生效  ❌ 保存失败，请查看顶部提示');
      addBtn.textContent = '重试保存'; addBtn.disabled = false;
    }
  }});

  const close = openSheet('快捷加规则', content);

  setSheetFooterFlat(true);
  setSheetFooter(h('div', { style: 'display:flex;gap:8px;width:100%;box-sizing:border-box;align-items:center' },
    addBtn,
    prevBtn
  ));

  // 输入或换出口后，上一次的预览作废
  const resetDone = () => { if (done) { done = false; addBtn.textContent = '添加并保存'; addBtn.disabled = false; } };
  textarea.addEventListener('input', () => { status.clear(); resetDone(); });
  nameInput.addEventListener('input', () => { resetDone(); });
  polPick.el.addEventListener('click', () => { status.clear(); resetDone(); });
  typePick.el.addEventListener('click', () => { status.clear(); resetDone(); });
}
