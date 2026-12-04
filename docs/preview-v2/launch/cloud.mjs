// 豆包 Seedream 在线生图：经 Cloudflare 云接口（Worker）调用。
// 线上（github.io）直接请求 Worker 绝对地址；本地预览走同源代理 /api/cloud，避免来源限制。
export const WORKER = 'https://cafe-brief.cafe-brief-web.workers.dev';
export const CLOUD_NOTE = '在线 AI 生图经 Cloudflare 云接口，需在非中国大陆网络下使用';
export const CLOUD_DOWN = '在线生图不可用（需非中国大陆网络）· 本地功能照常';
export const STATUS_TIMEOUT = 4500;
export const GENERATE_TIMEOUT = 170_000;   // 旧式同步请求（Worker 未启用后台生成）的等待上限
export const EXPECTED_MS = 90_000;          // 常见耗时，用于估算剩余时间
export const WAIT_LIMIT = 180_000;          // 后台任务最多等 3 分钟，超时给出明确提示与重试
export const POLL_MS = 2500;
const LOST_AFTER = 4;                       // 连续 4 次查不到进度（约 15 秒）才判定断线
const TOKEN_KEY = 'cafe-brief:cloud-token';

export const sceneStyles = [
  { id: 'morning', label: '清晨窗边', style: '清晨窗边自然光' },
  { id: 'bar', label: '咖啡馆吧台', style: '咖啡馆木质吧台' },
  { id: 'autumn', label: '秋日户外', style: '秋日户外暖阳' },
  { id: 'festive', label: '节日氛围', style: '节日暖色灯光氛围' },
  { id: 'studio', label: '纯色影棚', style: '纯色影棚' },
];

export function cloudBase(location = globalThis.location) {
  const host = location?.hostname || '';
  // Worker 的接口在 /api/* 下；本地代理 /api/cloud/* 对应 Worker 的 /api/*。
  return /github\.io$/i.test(host) ? `${WORKER}/api` : `${location?.origin || ''}/api/cloud`;
}

export const absolute = (path, base = cloudBase()) => /^https?:/i.test(path) ? path : `${base}${path.replace(/^\/api/, '')}`;

const messages = {
  QUOTA_EXCEEDED: '今天的 3 次免费在线生图已用完。可输入解锁密码继续，或先用本地场景。',
  PUBLIC_BUDGET_EXCEEDED: '今日公共生图额度已用完，请明天再试；本地场景照常可用。',
  RATE_LIMIT: '操作太频繁了，请一分钟后再试。',
  GENERATION_BUSY: '上一张图还在生成，请稍等完成后再试。',
  MODEL_FAILED: '豆包这次没有生成成功，本次不计次数。可以换个场景再试。',
  INPUT_INVALID: '商品名或价格不符合要求（价格需大于 0），请在「信息核对」里改好再试。',
  SERVER_CONFIG: '在线生图服务暂未配置，先用本地场景。',
  UNLOCK_INVALID: '密码不对。',
  UNLOCK_LIMIT: '错误次数太多，请一小时后再试。',
  ORIGIN_DENIED: '当前网址未获在线生图授权，先用本地场景。',
  IMAGE_INVALID: '生成的图片链接已失效，请重新生成。',
  IMAGE_UNAVAILABLE: '图片暂时取不回来，请稍后重试。',
  GENERATION_LOST: '这次生成在服务器上中断了，没有扣次数，可以直接重试。',
  GENERATION_MISSING: '服务器上查不到这次生成。多半是上传途中刷新或关掉了页面、没有提交成功，这种情况没有扣次数；如果刚切换过网络或代理（出口 IP 变了），也会找不回原来的任务。可以重新生成。',
  SERVER_UNAVAILABLE: '在线生图服务暂时不稳定，本次不计次数，请稍后重试。',
  QUOTA_REPAIR_REQUIRED: '结果还在核对中，没有重复扣次，稍后点「重试」即可找回。',
  OFFLINE: '设备当前没有联网。联网后点「重新检测」。',
  SLOW: '在线生图服务 4.5 秒内没有响应：跨境线路很慢或被干扰。可以稍后重新检测，或先用本地场景。',
  SERVER: '在线生图服务这会儿出错了，不是你的网络问题。请稍后重新检测，或先用本地场景。',
  WAIT_LOST: '网络断了，暂时查不到进度。任务仍在服务器上继续，恢复网络后点「继续等待」即可找回，不会重复扣次。',
};

export function cloudMessage(code, fallback = '') {
  if (code === 'NETWORK') return `连不上在线生图服务（${CLOUD_NOTE}）。本地场景照常可用。`;
  if (code === 'TIMEOUT') return '豆包超过 3 分钟没有返回，已停止等待。失败不计次数；点「重试」会先找回这次结果，没有结果再重新生成。';
  if (code === 'ABORTED') return '已取消生成。';
  return messages[code] || fallback || '在线生图失败，先用本地场景。';
}

// 连不上时说清原因：离线 / 跨境被拦 / 太慢 / 服务端出错。返回 { title, text }。
export function networkReason(code, online = globalThis.navigator?.onLine !== false) {
  if (!online || code === 'OFFLINE') return { code: 'OFFLINE', title: '设备没有联网', text: messages.OFFLINE };
  if (code === 'SLOW' || code === 'TIMEOUT') return { code: 'SLOW', title: '在线生图服务响应太慢', text: messages.SLOW };
  if (code === 'SERVER' || code === 'SERVER_UNAVAILABLE' || code === 'MODEL_FAILED') return { code: 'SERVER', title: '在线生图服务暂时出错', text: messages.SERVER };
  if (code === 'SERVER_CONFIG') return { code, title: '在线生图暂未配置', text: messages.SERVER_CONFIG };
  if (code === 'ORIGIN_DENIED') return { code, title: '当前网址未获授权', text: messages.ORIGIN_DENIED };
  return {
    code: 'BLOCKED', title: '连不上在线生图服务',
    text: '在线生图走 Cloudflare 的 workers.dev 域名，在中国大陆网络下经常被拦截或无法解析。换到非中国大陆网络后点「重新检测」，或先用本地场景：上方 6 个本地场景可直接使用，不需要联网。',
  };
}

export class CloudError extends Error {
  constructor(code, message, extra = {}) {
    super(cloudMessage(code, message));
    this.code = code;
    Object.assign(this, extra);
  }
}

// Worker 可能先发空格心跳再发 JSON，且错误也可能以 200 状态放在正文里。
export function parseCloudBody(text, status = 200) {
  let data;
  try { data = JSON.parse(String(text).trim()); } catch { throw new CloudError(status >= 500 ? 'MODEL_FAILED' : 'NETWORK'); }
  // 任务状态（带 state）里的 failed 由 waitForScene 按「已定论」处理，这里不当作请求失败。
  if (data && data.code && data.error && !data.image_url && !data.scene_url && !data.state) throw new CloudError(data.code, data.error);
  if (status >= 400) throw new CloudError(data?.code || 'MODEL_FAILED', data?.error);
  return data;
}

export const savedToken = () => { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } };
const saveToken = token => { try { token ? localStorage.setItem(TOKEN_KEY, token) : localStorage.removeItem(TOKEN_KEY); } catch {} };

function headers(json) {
  const out = {};
  if (json) out['content-type'] = 'application/json';
  const token = savedToken();
  if (token) out.authorization = `Bearer ${token}`;
  return out;
}

async function call(path, { method = 'GET', body, timeout, signal } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('TIMEOUT'), timeout);
  const relay = () => controller.abort('ABORTED');
  signal?.addEventListener('abort', relay, { once: true });
  try {
    const response = await fetch(absolute(path), {
      method, headers: headers(!!body), body: body && JSON.stringify(body), signal: controller.signal, cache: 'no-store', credentials: 'omit',
    });
    return parseCloudBody(await response.text(), response.status);
  } catch (error) {
    if (error instanceof CloudError) throw error;
    if (controller.signal.aborted) throw new CloudError(controller.signal.reason === 'ABORTED' ? 'ABORTED' : 'TIMEOUT');
    throw new CloudError('NETWORK');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', relay);
  }
}

// 返回 { ok, configured, remaining, unlimited } 或 { ok:false }；绝不抛出，绝不超过 4.5 秒。
export async function cloudStatus(timeout = STATUS_TIMEOUT) {
  try {
    const data = await call('/api/status', { timeout });
    if (savedToken() && !data.unlimited) saveToken('');
    return { ok: !!data.configured, configured: !!data.configured, remaining: data.remaining, unlimited: !!data.unlimited };
  } catch (error) {
    let code = error.code;
    if (globalThis.navigator?.onLine === false) code = 'OFFLINE';
    else if (code === 'TIMEOUT') code = 'SLOW';
    else if (code === 'MODEL_FAILED' || code === 'SERVER_UNAVAILABLE') code = 'SERVER';
    return { ok: false, code, configured: code === 'SERVER_CONFIG' ? false : undefined };
  }
}

export async function unlockCloud(password) {
  const data = await call('/api/unlock', { method: 'POST', body: { password }, timeout: 15_000 });
  if (!data.token) throw new CloudError('UNLOCK_INVALID');
  saveToken(data.token);
  return { unlimited: true, remaining: null };
}

export const newRequestId = () => `cb_${Date.now().toString(36)}_${(crypto.randomUUID?.() ?? Math.random().toString(36).slice(2)).replace(/-/g, '')}`;  // 完整 32 位十六进制（UUIDv4 含 122 bit 随机）

// facts 为本应用格式：{ name, price（分）}；branding：{ brand, selling, offer }。
export function cloudPayload(facts, branding = {}, image, style, requestId = newRequestId()) {
  const cents = Number(facts.price);
  const price = Number.isInteger(cents) && cents > 0 ? (cents % 100 ? (cents / 100).toFixed(2) : String(cents / 100)) : '';
  return {
    product: String(facts.name || '').trim().slice(0, 40),
    shop: String(branding.brand || '').trim().slice(0, 40) || undefined,
    price,
    offer: String(branding.offer || '').trim().slice(0, 300) || undefined,
    highlights: String(branding.selling || '').trim().slice(0, 300) || undefined,
    image,
    style: String(style || '').slice(0, 24),
    platform: 'shop',
    requestId,
  };
}

async function fetchSceneImage(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(absolute(url), { headers: headers(false), signal: controller.signal, cache: 'no-store', credentials: 'omit' });
    if (!response.ok || !/^image\//.test(response.headers.get('content-type') || '')) {
      let code = 'IMAGE_UNAVAILABLE';
      try { code = JSON.parse((await response.text()).trim()).code || code; } catch {}
      throw new CloudError(code);
    }
    return await response.blob();
  } catch (error) {
    throw error instanceof CloudError ? error : new CloudError('IMAGE_UNAVAILABLE');
  } finally { clearTimeout(timer); }
}

const pause = (ms, signal, requestId) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new CloudError('ABORTED', '', { requestId })); }, { once: true });
});

// 查一次任务状态：{ state:'running'|'done'|'failed'|'missing', stage, elapsed_ms, expected_ms, result, code, error }
export function sceneJobStatus(id, { signal } = {}) {
  return call(`/api/generation?id=${encodeURIComponent(id)}`, { timeout: 8000, signal });
}

// 估算进度：常见耗时内线性走到 90%，超出后慢慢逼近 99%，从不假装完成。
export function sceneProgress(elapsed, expected = EXPECTED_MS, limit = WAIT_LIMIT) {
  const seconds = Math.max(0, Math.round(elapsed / 1000));
  if (elapsed < expected) {
    const left = Math.max(5, Math.ceil((expected - elapsed) / 5000) * 5);
    return { value: Math.round(elapsed / expected * 90), seconds, slow: false, text: `已用 ${seconds} 秒 · 预计还需约 ${left} 秒` };
  }
  const extra = Math.min(1, (elapsed - expected) / Math.max(1, limit - expected));
  const left = Math.max(0, Math.ceil((limit - elapsed) / 1000));
  const tail = left > 0 ? `比平时慢，最多再等 ${left} 秒` : '比平时慢，正在确认结果';
  return { value: Math.min(99, 90 + Math.round(extra * 9)), seconds, slow: true, text: `已用 ${seconds} 秒 · ${tail}` };
}

// 轮询直到出结论。onUpdate({ stage, elapsed, reconnecting })；超时抛 TIMEOUT，断线抛 WAIT_LOST（都带 requestId，可续等）。
export async function waitForScene(id, { onUpdate = () => {}, signal, limit = WAIT_LIMIT, pollMs = POLL_MS } = {}) {
  let misses = 0;
  for (;;) {
    if (signal?.aborted) throw new CloudError('ABORTED', '', { requestId: id });
    let status;
    try {
      status = await sceneJobStatus(id, { signal });
      misses = 0;
    } catch (error) {
      if (error.code === 'ABORTED') throw new CloudError('ABORTED', '', { requestId: id });
      if (!['NETWORK', 'TIMEOUT', 'MODEL_FAILED', 'SERVER_UNAVAILABLE'].includes(error.code)) throw Object.assign(error, { requestId: id });
      if (++misses >= LOST_AFTER) throw new CloudError('WAIT_LOST', '', { requestId: id });
      onUpdate({ reconnecting: true, misses });
      await pause(pollMs * misses, signal, id);
      continue;
    }
    if (status.state === 'done') return status;
    if (status.state === 'failed') throw new CloudError(status.code || 'MODEL_FAILED', status.error, { requestId: id, final: true });
    if (status.state === 'missing') throw new CloudError('GENERATION_MISSING', '', { requestId: id, final: true });
    onUpdate({ stage: status.stage || 'queued', elapsed: status.elapsed_ms || 0, expected: status.expected_ms || EXPECTED_MS, limit: status.limit_ms });
    if ((status.elapsed_ms || 0) > limit) throw new CloudError('TIMEOUT', '', { requestId: id });
    await pause(pollMs, signal, id);
  }
}

async function finishScene(data, started, onStage) {
  const url = data.scene_url || data.image_url;
  if (!url) throw new CloudError('MODEL_FAILED');
  onStage('fetch');
  const blob = await fetchSceneImage(url);
  onStage('done');
  return { blob, remaining: data.remaining, unlimited: !!data.unlimited, seconds: Math.round((performance.now() - started) / 100) / 10, timings: data.timings_ms || null };
}

// 生成场景图。onAccepted(requestId, detached) 在提交前后各调一次，调用方据此持久化编号；
// onStage('generate'|'fetch'|'done')，onUpdate 见 waitForScene。返回 { blob, remaining, unlimited, seconds, requestId }。
export async function generateScene(facts, branding, imageDataUrl, style, { onStage = () => {}, onUpdate = () => {}, onAccepted = () => {}, signal, requestId = newRequestId(), pollMs } = {}) {
  const started = performance.now();
  onAccepted(requestId, false);
  onStage('generate');
  // detach=1：Worker 有后台执行时立即回 202 { state:'running' }；没有时退回旧式长连接，直接给结果。
  const data = await call('/api/generate-image?detach=1', { method: 'POST', body: cloudPayload(facts, branding, imageDataUrl, style, requestId), timeout: GENERATE_TIMEOUT, signal })
    .catch(error => { throw Object.assign(error, { requestId }); });
  let result = data;
  if (data.state === 'running') {
    onAccepted(requestId, true);
    result = (await waitForScene(requestId, { onUpdate, signal, pollMs })).result;
  }
  return { ...(await finishScene(result, started, onStage)), requestId };
}

// 刷新或重开页面后找回任务：运行中继续等，已完成直接取图，失败抛出原因。
export async function resumeScene(requestId, { onStage = () => {}, onUpdate = () => {}, signal, limit } = {}) {
  const started = performance.now();
  onStage('generate');
  const status = await waitForScene(requestId, { onUpdate, signal, limit });
  return { ...(await finishScene(status.result, started, onStage)), requestId, elapsed: status.elapsed_ms };
}
