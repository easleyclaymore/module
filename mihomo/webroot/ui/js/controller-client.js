/* 版权所有 (c) 2026 easleyclaymore */
// 轻量 mihomo REST 传输层；不含 UI、shell 解析或隐式写重试。
export function createControllerClient({ connection, bridge, fetcher = (...args) => fetch(...args), onEvent = () => {} }) {
  let probeKey = '', probePromise = null;
  let selected = 'bridge';
  const report = (level, ...args) => { try { onEvent(level, ...args); } catch (_) { /* diagnostics never fail requests */ } };
  const error = (message, status = 0) => Object.assign(new Error(message), { status });
  async function http(c, method, path, body, timeout) {
    const abort = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(Object.assign(new Error('request deadline'), { name: 'AbortError' }));
      }, timeout);
    });
    try {
      return await Promise.race([(async () => {
      const headers = { Authorization: `Bearer ${c.secret || ''}` };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const response = await fetcher(c.url + path, {
        method, headers, credentials: 'omit', cache: 'no-store', redirect: 'error',
        signal: abort.signal, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await response.text();
      let data;
      try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
      if (!response.ok) throw error((data && (data.message || data.error)) || `控制器 HTTP ${response.status}`, response.status);
      if (text && data === null) throw error('控制器返回的不是有效 JSON', response.status);
      return data;
      })(), deadline]);
    } catch (e) {
      if (e.name === 'AbortError') throw error(method === 'GET' ? '控制器请求超时' : '请求超时，操作可能已生效，请刷新确认');
      if (method !== 'GET' && !e.status) throw error('请求结果未知，操作可能已生效，请刷新确认：' + e.message);
      throw e;
    } finally { clearTimeout(timer); }
  }
  async function transport() {
    const c = connection();
    if (!c || typeof AbortController === 'undefined') { selected = 'bridge'; return null; }
    // 内核运行标志（连接解析器提供时）是探测键的一部分。
    // 管理器 WebView 从不重载，否则内核停止期间失败的探测
    // 会把节点切换固定到执行桥整个会话；
    // 状态轮询报告内核运行后，下一次请求
    // 会重新探测一次直连 HTTP。fetch 确实不可用时，
    // 额外探测也只在每次内核启动时最多执行一次。
    const key = JSON.stringify([c.url, c.secret, !!c.running]);
    if (key !== probeKey || !probePromise) {
      probeKey = key;
      // 只有只读能力探测才允许触发执行桥回退。
      probePromise = http(c, 'GET', '/version', undefined, 1500).then(data => {
        if (!data || typeof data.version !== 'string') return null;
        return c;
      }).catch(e => {
        if (e.status === 401 || e.status === 403) throw e;
        return null;
      });
    }
    const ready = await probePromise;
    selected = ready ? 'direct' : 'bridge';
    return ready;
  }
  return {
    async request(method, path, body, opts = {}) {
      const lifecycle = (method === 'POST' && path === '/restart')
        || (method === 'PUT' && path === '/configs?reload=true');
      const latency = method === 'GET' && /^\/(?:proxies\/[^/?#]+\/delay|group\/[^/?#]+\/delay|providers\/proxies\/[^/?#]+(?:\/[^/?#]+)?\/healthcheck)\?(?:[^#]*)$/.test(path);
      // /connections 读取 + 断开（含按 id 断开）：给「切换节点断开连接」用；
      // 只放行这一个端点，DELETE 不开放给其他路径。
      const connsOp = (method === 'GET' || method === 'DELETE') && /^\/connections(?:\/[^/?#]+)?$/.test(path);
      if (!lifecycle && !latency && !connsOp && (!['GET', 'PUT', 'PATCH'].includes(method) || !/^\/(configs|version|proxies(?:\/[^?#]*)?|providers\/(proxies|rules)(?:\/[^?#]*)?|rules)$/.test(path))) {
        throw error('不支持的控制器操作');
      }
      if (method !== 'GET') report('info', '控制器请求开始', method, path);
      try {
        const c = await transport();
        // 不做捕获后重试：写响应丢失并不代表写入没有生效。
        const result = await (c ? http(c, method, path, body, opts.timeout || 15000)
          : bridge(method, path, body, opts));
        if (method !== 'GET') report('info', '控制器请求完成', method, path);
        return result;
      } catch (e) {
        report('error', '控制器请求失败', method, path, e.status ? `HTTP ${e.status}` : '状态未知', e.message);
        throw e;
      }
    },
    prepare: transport,
    reset() { probeKey = ''; probePromise = null; },
    get transport() { return selected; },
  };
}
