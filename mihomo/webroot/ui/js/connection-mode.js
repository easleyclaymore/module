/* 版权所有 (c) 2026 easleyclaymore */
// Zashboard clash 驱动的 networkType = `${metadata.type} | ${getNetwork(c)}`。
// 状态页模式统计只使用第一个字段，对当前 /connections 快照聚合。
// 绝不从开关或配置推断类型。
export function summarizeConnectionTypes(data) {
  if (!data || !Array.isArray(data.connections)) throw new Error('连接列表无效');
  if (!data.connections.length) return { label: '暂无连接', types: [], count: 0 };
  const visible = data.connections.filter(c => String(c?.metadata?.type || '').trim().toLowerCase() !== 'inner');
  if (!visible.length) return { label: '暂无连接', types: [], count: 0 };
  // 同一入站在内核里既有 type（tproxy）又有 name（tproxy-in）两种写法，去掉 `-in` 后缀归并到
  // 基础类型再去重，避免标签拼成 `tproxy / tproxy-in` 两段同源 TP。
  const normType = t => String(t || '').trim().replace(/-in$/, '');
  const types = [...new Set(visible.map(c => normType(c?.metadata?.type))
    .filter(type => typeof type === 'string' && type.trim()))]
    .sort((a, b) => a.localeCompare(b));
  return { label: types.length ? types.join(' / ') : '待识别', types, count: visible.length };
}

// 独立、有界的后台采样器。不要在生命周期 ACK 链中等待它。
// 样本绑定 PID + 生命周期 epoch + 配置代次；拒绝旧回复，
// 对每个身份去重，未完成/当前读取最多两个槽位，并
// 在不重绘的情况下更新统计。
export function createConnectionModeTracker({ read, getContext, onChange = () => {}, now = Date.now, interval = 1000 }) {
  let generation = 0, snapshot = null;
  const pending = new Map();
  let lastKey = '', lastAt = -Infinity;
  const key = c => JSON.stringify([String(c.pid || ''), c.epoch || 0, generation]);
  const eligible = c => !!c.running && !c.paused && !c.busy;
  const getLabel = () => {
    const c = getContext();
    if (!c.running) return '暂无连接';
    return snapshot?.key === key(c) ? snapshot.label : '待识别';
  };
  const invalidate = () => { ++generation; snapshot = null; lastKey = ''; lastAt = -Infinity; };
  const refresh = ({ force = false } = {}) => {
    const c = getContext();
    if (!eligible(c)) return Promise.resolve();
    const requestedKey = key(c);
    if (pending.has(requestedKey)) return pending.get(requestedKey);
    // 重启前的慢读取不能扣住新内核的首个样本。
    // 最多一个当前 + 一个过期请求；后续替换要等槽位。
    if (pending.size >= 2) return Promise.resolve();
    if (!force && lastKey === requestedKey && now() - lastAt < interval) return Promise.resolve();
    lastKey = requestedKey; lastAt = now();
    const stillCurrent = () => {
      const current = getContext();
      return eligible(current) && key(current) === requestedKey;
    };
    const publish = result => {
      if (!stillCurrent()) return;
      const changed = snapshot?.key !== requestedKey || snapshot?.label !== result.label;
      // 只存类型字符串和计数：绝不保留主机、ID、IP 或进程元数据。
      snapshot = { key: requestedKey, ...result };
      if (changed) onChange();
    };
    const task = Promise.resolve().then(read).then(data => {
      if (stillCurrent()) publish(summarizeConnectionTypes(data));
    }).catch(() => {
      publish({ label: '读取失败', types: [], count: 0 });
    }).finally(() => {
      pending.delete(requestedKey);
      // 如果旧读取期间确认了新内核/配置，
      // 只要有槽位就立即采样其连接，绝不发布过期回复。
      const current = getContext();
      if (eligible(current) && key(current) !== requestedKey) void refresh();
    });
    pending.set(requestedKey, task);
    return task;
  };
  return { getLabel, refresh, invalidate };
}
