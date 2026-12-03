/* 版权所有 (c) 2026 easleyclaymore */
// 端点语义遵循 zephyruso/zashboard：控制器可达时直连本机 HTTP，
// 失败时自动回退到执行桥。
import { state, DEMO, REMOTE, shell, cmdline, SH, shq, parseJsonLoose, uiLog, setServiceRestartImpl, captureServiceConfigToken, applyServiceConfigSnapshot, CONFIG_PATH, WORKDIR } from './core.js';
import { createControllerClient } from './controller-client.js';

function connection() {
  // 绝不把已保存控制器的密钥发送到未保存的草稿地址。
  if (DEMO || state.dirty) return null;
  const cfg = state.cfg || {};
  let address = String(cfg['external-controller'] || '').trim();
  if (!address || address.startsWith('/')) return null;
  if (address.startsWith(':')) address = '127.0.0.1' + address;
  try {
    const url = new URL(address.includes('://') ? address : 'http://' + address);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    const local = ['0.0.0.0', '127.0.0.1', 'localhost', '[::]', '[::1]'].includes(url.hostname);
    if (local) url.hostname = REMOTE ? window.location.hostname : '127.0.0.1';
    // 回环地址的 http 不受混合内容阻止（Chromium 将其视为安全来源）。
    // http://127.0.0.1 as a trustworthy origin), so the built-in proxies page
    // may take the direct REST path (PUT /proxies/:group) instead of the exec
    // mihomo 默认 CORS（allow-origins: "*", allow-private-
    // network: true）会响应跨域预检。https 页面里的非回环 http 仍会被拒绝：
    // 那确实属于被拦截的混合内容（例如面板位于
    // https 反向代理之后）。
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (window.location.protocol === 'https:' && url.protocol === 'http:' && !loopback) return null;
    // running 会进入控制器客户端的探测键：内核停止期间失败的能力探测，
    // failed while the core was stopped must not pin the whole (persistent) manager
    // 固定到 shell 桥。
    return { url: url.origin, secret: String(cfg.secret || ''), running: !!(state.status && state.status.running) };
  } catch (_) { return null; }
}

async function bridge(method, path, body, opts) {
  // 单次 shell 调用直达执行桥：HTTP 通道天然并发，不再需要后台点火 + 轮询取回。
  // 超时守卫只决定“不等了”，绝不重发（写操作重发等于执行两次）。
  const timeout = Math.max(1, Math.min(90, Math.ceil((opts.timeout || 15000) / 1000)));
  // 新的 API 桥路径复用现有的大响应保护。
  // Provider 历史可能有数 MB，会耗尽原生回调的载荷预算。
  const trim = method === 'GET' && (path === '/proxies' || path === '/providers/proxies');
  // 切模式（PATCH /configs {mode}）顺带把「这次改的是运行模式」告诉脚本：它在
  // 同一次进程里发完 PATCH 就顺手作废过期的首屏快照（run/boot_data.json 内嵌整份
  // status，含旧 mode），前端不必再为这一条 rm 多拉一次 shell —— 慢设备上多一次
  // 就是多解析一遍 9000+ 行的脚本。
  const modeEnv = (method === 'PATCH' && path === '/configs' && body && typeof body.mode === 'string')
    ? `MH_API_MODE=${shq(body.mode)} ` : '';
  const cmd = `${trim ? 'MH_API_TRIM=1 ' : ''}${modeEnv}MH_API_FAIL=1 MH_API_TIMEOUT=${timeout} ${SH} api ${method} ${shq(path)}`
    + (body !== undefined ? ' ' + shq(JSON.stringify(body)) : '');
  let timer;
  let r;
  try {
    r = await Promise.race([
      // 通道层等待上限与本函数自己的竞速超时对齐：底层 fetch 原先固定 15s，
      // 大接口（MH_API_TIMEOUT=25s+）在慢链路上会先被通道掐断、误报超时。
      Promise.resolve().then(() => shell(cmd, { timeout: timeout * 1000 + 5000 })),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(method === 'GET'
          ? `读取 ${path} 超时：执行桥未回包，请检查内核或面板服务日志`
          : '执行桥等待超时，操作可能已生效，请刷新确认；不会自动重发')), timeout * 1000 + 5000);
      }),
    ]);
  } finally { clearTimeout(timer); }
  const raw = String(r && r.stdout || '').trim();
  const data = raw ? parseJsonLoose(raw) : null;
  if (!r || Number(r.errno) !== 0 || (data && (data.error || data.message)) || (raw && !data)) {
    const stderr = String(r?.stderr || '').trim();
    const status = Number(stderr.match(/(?:^|\n)MH_API_HTTP_STATUS=(\d{3})(?:\n|$)/)?.[1] || 0);
    const detail = (data && (data.message || data.error)) || (raw && !data ? raw : '')
      || stderr.replace(/(?:^|\n)MH_API_HTTP_STATUS=\d{3}(?=\n|$)/g, '').trim()
      || (status ? `控制器 HTTP ${status}` : '控制器拒绝请求');
    throw Object.assign(new Error(String(detail)), { status });
  }
  if (method === 'GET' && !data) throw new Error(String(r?.stderr || '').trim() || '控制器未返回有效数据');
  return data;
}

export const controller = createControllerClient({ connection, bridge, onEvent: (level, ...args) => uiLog(level, ...args) });
export const getConfigs = () => controller.request('GET', '/configs');
export const getConnections = () => controller.request('GET', '/connections', undefined, { timeout: 4000 });
export const patchMode = mode => controller.request('PATCH', '/configs', { mode });
// 运行时热改内核日志级别（不重启）：silent/error/warning/info/debug
export const patchLogLevel = level => controller.request('PATCH', '/configs', { 'log-level': level });

// 参考 zashboard 的 src/api/clash.ts：端点与请求体语义保持精确一致。
// 生命周期写操作串行化；API 响应丢失后，绝不停止或启动模块。
let lifecycleBusy = false;
async function lifecycleRequest(method, path, body, timeout) {
  if (lifecycleBusy) throw new Error('已有内核操作进行中，请等待完成');
  lifecycleBusy = true;
  try { return await controller.request(method, path, body, { timeout }); }
  finally { lifecycleBusy = false; controller.reset(); }
}
export const reloadConfigs = () => lifecycleRequest('PUT', '/configs?reload=true', { path: '', payload: '' }, 75000);
// 显式重启模块服务，而不是 API 回退。与配置重载共用生命周期锁，
// 避免两个操作相互竞争。
// restart-json：重启并把现算的状态 JSON 一并带回（action_rc / action_msg 为重启命令
// 本身的退出码与输出），调用方可直接交给 refreshStatus(prefetched) 省一次 status 往返。
// 命令本身的 errno 恒为 0（状态 JSON 总要吐出来），成败看 action_rc。
// 执行桥在「命令还没跑」就失败时（400/5xx、空响应、连接异常），重启到底成没成
// 不能只看这一次请求：用 status 的 pid + uptime 反推。内核是本次操作之后才起来的
// （uptime 不超过「按下到现在」的秒数 + 5s 容差）就认为重启已经生效。
async function serviceLooksRestarted(startedAt) {
  try {
    const r = await cmdline('status', { timeout: 8000 });
    const j = parseJsonLoose(r && r.stdout);
    if (!j || !j.running || !j.pid) return false;
    const up = Number(j.uptime_sec);
    if (!isFinite(up) || up < 0) return false;
    const elapsed = Math.ceil((Date.now() - startedAt) / 1000) + 5;
    return up <= elapsed;
  } catch (e) { return false; }
}

export async function restartService({ transparentMode = null } = {}) {
  if (lifecycleBusy) throw new Error('已有内核操作进行中，请等待完成');
  if (transparentMode !== null && !['tproxy'].includes(transparentMode)) throw new Error('无效透明代理模式');
  lifecycleBusy = true;
  try {
    // UI 提示钩子（app.js 注入 cueServiceRestartUI）：所有重启入口（状态页按钮 /
    // 保存配置后重启）统一在按下瞬间时长归零起表、新 pid 快照
    // 补位，杜绝「重启完成后运行时长从几秒直接跳出来」。
    try { if (typeof window !== 'undefined' && typeof window.__restartUICue === 'function') window.__restartUICue(); } catch (e) { /* UI 提示失败不阻断重启 */ }
    const configToken = captureServiceConfigToken();
    const actionStarted = performance.now();
    // 75s 上限：慢设备上 restart-json 内含配置校验（mihomo -t，大 geodata +
    // memconservative 模式在路由器上可达数十秒），通道层默认 15s 会在校验
    // 还没跑完时就误报「重启未确认」。
    const startedAt = Date.now();
    const cmd = transparentMode ? `restart-json ${transparentMode}` : 'restart-json';
    // 执行桥在「命令还没跑」就失败时（HTTP 400 请求体不完整 / 空响应 / 面板服务重建）
    // 不该让用户看到「服务重启失败」：重发一次，再不行就用 status 反推真实状态。
    // （切代理模式来回互点最容易撞上：重启请求正巧赶上执行桥的一次抖动。）
    // 判定「命令没跑成」的通道级失败：执行桥错误、通道超时，以及裸的 HTTP 状态码
    // （旧版传输层只回 "HTTP 400" 这种文本）。
    const transportFail = d => /^(执行桥|请求超时)/.test(d || '') || /^HTTP\s*\d{3}$/.test(String(d || '').trim());
    let result = null, j = null, lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await new Promise(res => setTimeout(res, 700));
      try {
        result = await cmdline(cmd, { timeout: 75000 });
      } catch (e) {
        lastErr = e;
        result = null;
        continue;
      }
      j = parseJsonLoose(result && result.stdout);
      const rc0 = j && j.action_rc != null ? Number(j.action_rc) : -1;
      if (result && Number(result.errno) === 0 && rc0 === 0) { lastErr = null; break; }
      const d = (j && String(j.action_msg || '').trim())
        || [result?.stdout, result?.stderr].filter(Boolean).join('\n').trim();
      lastErr = new Error(d || '模块服务重启未成功返回');
      if (!transportFail(d)) break;      // 后端真的报错：重发没有意义
      // 执行桥没回包，但内核可能已经重启好了：先确认，确认不了才重发
      // （避免「重启其实成功、只是回包丢了」又被重启一次）
      if (await serviceLooksRestarted(startedAt)) {
        uiLog('warn', '服务重启确认', '执行桥异常，但内核已按新配置重启', d || '执行桥未回包');
        return undefined;
      }
      uiLog('warn', '服务重启重试', d || '执行桥未回包');
      result = null; j = null;
    }
    uiLog('debug', '服务重启耗时', { roundtrip_ms: Math.round(performance.now() - actionStarted), backend_ms: j && j.action_elapsed_ms });
    if (lastErr) {
      // 通道层失败不代表没重启成功：uptime 反推内核是不是本次操作之后起来的
      if (transportFail(String(lastErr.message)) && await serviceLooksRestarted(startedAt)) {
        uiLog('warn', '服务重启确认', '执行桥异常，但内核已按新配置重启', String(lastErr.message));
        return undefined;
      }
      if (j && j.action_rc != null && result) lastErr.actionResult = result;
      throw lastErr;
    }
    applyServiceConfigSnapshot(j, configToken);
    return result;
  } finally { lifecycleBusy = false; controller.reset(); }
}
// TProxy 接管方式改动保存后的重启走这里：与状态页「重启服务」按钮同一入口。
setServiceRestartImpl(restartService);


export const putProxy = (group, name) => controller.request('PUT', '/proxies/' + encodeURIComponent(group), { name });

// 「切换节点断开连接」：只断开经该组建立的连接——/connections 里 chains 含组名的那些，
// 让它们立刻经新节点重建；直连/其他组的连接一概不动（全量 DELETE /connections 会把
// 直播等长连接一起杀掉，同类做法在 clash-party 侧引发过一批 bug 报告）。
export async function closeGroupConnections(group) {
  const data = await controller.request('GET', '/connections', undefined, { timeout: 25000 });
  const conns = (data && Array.isArray(data.connections)) ? data.connections : [];
  const hit = conns.filter(c => c && c.id && Array.isArray(c.chains) && c.chains.includes(group));
  let closed = 0;
  // 与批量测速同档并发：走执行桥时逐条 DELETE 不能串成一条长队。
  for (let i = 0; i < hit.length; i += 8) {
    const rs = await Promise.allSettled(hit.slice(i, i + 8).map(c =>
      controller.request('DELETE', '/connections/' + encodeURIComponent(String(c.id)))));
    closed += rs.filter(r => r.status === 'fulfilled').length;
  }
  return closed;
}

// 全量断开所有存量连接：切换运行模式后用，逼旧会话按新模式重建；fire-and-forget 调用。
export const closeAllConnections = () =>
  controller.request('DELETE', '/connections', undefined, { timeout: 3000 });

export const fetchProxySnapshot = async () => {
  const [p, providers] = await Promise.allSettled([
    controller.request('GET', '/proxies', undefined, { timeout: 25000 }),
    controller.request('GET', '/providers/proxies', undefined, { timeout: 25000 }),
  ]);
  if (p.status === 'rejected') throw p.reason;
  if (!p.value || !p.value.proxies) throw new Error('缺少代理快照');
  return { proxies: p.value, providers: providers.status === 'fulfilled' ? providers.value : null };
};

// 本模块的“全部订阅”合并了 zashboard 的代理与规则更新操作。
// 运行时 provider 列表是权威数据；单次更新失败不能隐藏其他结果。
export const localizeError = e => {
  const m = String((e && e.message) || e || '');
  if (/no such file|not found/i.test(m)) return '文件不存在';
  if (/parse|yaml|syntax/i.test(m)) return '解析异常';
  if (/timeout|deadline|context|timed out/i.test(m)) return '连接超时';
  if (/empty|zero/i.test(m)) return '文件空内容';
  if (/404|403|502|503|504|refused|unreachable/i.test(m)) return '镜像不可达';
  return '加载失败';
};

export async function updateAllProviders(onProgress = () => {}) {
  const emptyGroup = () => ({ done: 0, total: 0, ok: 0, fail: 0, slot: 0 });
  const progress = {
    stage: 'listing', done: 0, total: 0, ok: 0, fail: 0, slot: 0, detail: [],
    listingDone: 0, listingTotal: 2, pendingKinds: ['代理集', '规则集'],
    groups: { proxies: emptyGroup(), rules: emptyGroup() },
  };
  const bump = (kind, field, n = 1) => {
    progress[field] += n;
    const g = progress.groups[kind];
    if (g) g[field] += n;
  };
  const emit = () => onProgress({ ...progress, detail: [...progress.detail], pendingKinds: [...progress.pendingKinds], groups: { proxies: { ...progress.groups.proxies }, rules: { ...progress.groups.rules } } });
  emit();
  const kinds = ['proxies', 'rules'];
  const labels = ['代理集', '规则集'];
  const jobs = [];
  // 每个列表独立发布；较慢的规则列表不能遮住已完成的代理列表。
  await Promise.allSettled(kinds.map(async (kind, i) => {
    try {
      const result = await controller.request('GET', '/providers/' + kind, undefined, { timeout: 25000 });
      if (!result?.providers || typeof result.providers !== 'object') throw new Error('响应格式错误');
      let count = 0;
      Object.entries(result.providers).forEach(([key, provider]) => {
        const name = String(provider?.name || key);
        // 内置兼容组（Compatible）不参与刷新；file 合集与远程快照位都按本地文件重载。
        if (kind === 'proxies' && (name === 'default' || provider?.vehicleType === 'Compatible')) return;
        jobs.push({ kind, name });
        count++;
        progress.groups[kind].total++;
      });
      progress.total = jobs.length;
      progress.detail.push(`✓ ${labels[i]}列表已读取：${count} 项`);
    } catch (e) {
      bump(kind, 'fail');
      progress.detail.push(`✗ ${labels[i]}列表读取失败：${localizeError(e)}`);
    } finally {
      progress.listingDone++;
      progress.pendingKinds = progress.pendingKinds.filter(label => label !== labels[i]);
      emit();
    }
  }));
  if (!jobs.length) {
    progress.stage = 'done';
    progress.detail.push(progress.fail ? '未取得可更新的合集或规则集，请检查上方错误；本次未发起更新。' : '运行时列表中没有可更新的合集或规则集。');
    emit();
    return progress;
  }
  // 本地 file 文件预检：按来源分三类，空槽位不报红、不计失败；
  // 文件不存在 / 文件空内容 / 解析失败直接标中文原因并跳过，不进内核重载。
  // A 自带固定位、B 配了链接的订阅位：缺失=文件不存在，0 字节=文件空内容；
  // B 没配链接、C 本地编辑位：空/缺失 → 空槽位。
  const cfgProviders = (state.cfg && state.cfg['proxy-providers']) || {};
  const cfgRuleProviders = (state.cfg && state.cfg['rule-providers']) || {};
  const BUNDLED_PROVIDERS = new Set();
  const SUBSCRIBED_PROVIDERS = new Set(['国内订阅']);
  const fileState = async abs => {
    try {
      const r = await shell(`if [ -f ${shq(abs)} ]; then if [ -s ${shq(abs)} ]; then echo NONEMPTY; else echo EMPTY; fi; else echo MISSING; fi`);
      return String(r.stdout || '').trim() || 'MISSING';
    } catch (_) { return 'MISSING'; }
  };
  for (const job of jobs) {
    if (job.kind !== 'proxies') continue;
    const cfgProv = cfgProviders[job.name];
    const rel = (cfgProv && cfgProv.path) || `./proxies/${job.name}.yaml`;
    const abs = rel.startsWith('./') ? `${WORKDIR}/${rel.slice(2)}` : `${WORKDIR}/${rel}`;
    const urlAbs = `${WORKDIR}/proxies/${job.name}.url`;
    const st = await fileState(abs);
    let hasUrl = false;
    try {
      const c = await shell(`[ -s ${shq(urlAbs)} ] && echo HASURL || echo NOURL`);
      hasUrl = String(c.stdout || '').trim() === 'HASURL';
    } catch (_) {}
    const bundled = BUNDLED_PROVIDERS.has(job.name);
    const subscribed = SUBSCRIBED_PROVIDERS.has(job.name);
    if (st === 'NONEMPTY') {
      let raw = '';
      try { raw = String((await shell(`cat ${shq(abs)} 2>/dev/null || true`)).stdout || ''); } catch (_) {}
      try {
        globalThis.jsyaml.load(raw);
      } catch (e) {
        const ln = e && e.mark ? (e.mark.line + 1) : '?';
        job.skip = true; bump('proxies', 'fail');
        progress.detail.push(`❌ ${job.name}：解析异常（第 ${ln} 行）`);
      }
      continue;
    }
    // 空槽位：本地编辑位，或订阅位没配链接且文件空/缺失
    const emptySlot = !bundled && (!subscribed || !hasUrl);
    if (emptySlot) {
      job.skip = true; bump('proxies', 'slot');
      progress.detail.push(`○ ${job.name}：空槽位`);
    } else if (st === 'EMPTY') {
      job.skip = true; bump('proxies', 'fail');
      progress.detail.push(`❌ ${job.name}：文件空内容`);
    } else {
      job.skip = true; bump('proxies', 'fail');
      progress.detail.push(`❌ ${job.name}：文件不存在`);
    }
  }
  // 规则集已落本地 .mrs：缺失/空即异常，二进制不做 YAML 预检。
  for (const job of jobs) {
    if (job.kind !== 'rules') continue;
    const cfgRule = cfgRuleProviders[job.name];
    const rel = (cfgRule && cfgRule.path) || `./rules/${job.name}.mrs`;
    const abs = rel.startsWith('./') ? `${WORKDIR}/${rel.slice(2)}` : `${WORKDIR}/${rel}`;
    const rst = await fileState(abs);
    if (rst !== 'NONEMPTY') {
      job.skip = true; bump('rules', 'fail');
      progress.detail.push(`❌ ${job.name}：${rst === 'EMPTY' ? '文件空内容' : '文件不存在'}`);
    }
  }
  emit();
  progress.stage = 'updating';
  emit();
  const netJobs = jobs.map(async job => {
    if (job.skip) { bump(job.kind, 'done'); emit(); return; }
    try {
      await controller.request('PUT', `/providers/${job.kind}/${encodeURIComponent(job.name)}`, undefined, { timeout: 75000 });
      bump(job.kind, 'ok');
      progress.detail.push(`✓ ${job.name}`);
    } catch (e) {
      bump(job.kind, 'fail');
      progress.detail.push(`❌ ${job.name}：${localizeError(e)}`);
    } finally { bump(job.kind, 'done'); emit(); }
  });
  // 全部按本地文件重载（file provider 重读本地 yaml/mrs；不联网拉远程）。
  await Promise.allSettled(netJobs);
  progress.stage = 'refreshing';
  emit();
  // 整批处理完成后刷新一次，包括部分失败。
  const refreshed = await Promise.allSettled([
    fetchProxySnapshot(), controller.request('GET', '/rules', undefined, { timeout: 25000 }),
    controller.request('GET', '/providers/rules', undefined, { timeout: 25000 }),
  ]);
  if (refreshed[0].status === 'fulfilled') {
    window.dispatchEvent(new CustomEvent('mihomo-providers-updated', { detail: refreshed[0].value }));
  }
  refreshed.forEach((r, i) => { if (r.status === 'rejected') progress.detail.push(`⚠ ${['代理', '规则', '规则集'][i]}回读失败：${localizeError(r.reason)}`); });
  progress.stage = 'done';
  emit();
  return progress;
}
