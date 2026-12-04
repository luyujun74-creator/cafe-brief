import {
  applyFacts, artworkTitle, channelCopy, channelLead, channels, editCopy, factLine, fields, money, normalizeBrand, normalizeFacts,
  generatedForFacts, ruleChange, ruleFacts, scopeLabel, staleEvidence, validateOfferResolution,
} from './workflow.mjs?v=202612043';
import { art, getBlob, base64Photo, loadPhoto, packageAssets, ProofError, proofWork, shrinkPhoto, verifyChannelExport } from './media.mjs?v=202612043';
import { blocking, fixFor, offerResolutionPending } from './proof.mjs?v=202612043';
import { works, duplicateWork, deleteWork, restoreWork } from './works.mjs?v=202612043';
import { mountCanvas } from './canvas-board.mjs?v=202612043';
import {
  clearPendingScene, listDrafts, loadDraft, loadPendingScene, openDraftStore, putBackDraft, removeDraft, saveDraft, savePendingScene,
} from './storage.mjs?v=202612043';
import { ARCHIVE_PREFIX, SESSION_KEY, UNDO_MS, continueStage, draftSummary, recentDrafts, resumeStage, sceneDraft } from './landing.mjs?v=202612043';
import { nextInSeries, seriesArtSettings, seriesChannels, seriesSummary } from './series.mjs?v=202612043';
import {
  channelNames, fallbackPalette, firstQuestion, paletteFromPixels, parseInstruction, rewriteCandidates, titleLimit, titleOverflow, toneCopy, tones,
} from './ai-engine.mjs?v=202612043';
import { drawIllustration, illustrationFile, illustrationTone } from './illustration.mjs?v=202612043';
import { CLOUD_DOWN, EXPECTED_MS, WAIT_LIMIT, cloudMessage, cloudStatus, generateScene, networkReason, resumeScene, sceneProgress, sceneStyles, unlockCloud } from './cloud.mjs?v=202612043';

const $ = id => document.getElementById(id);
const formScope = () => $('factsForm').querySelector('input[name="scope"]:checked')?.value ?? '';
const emptyDraft = () => ({
  productId: crypto.randomUUID(), stage: 'intake', revision: 0, note: '', photo: null,
  facts: normalizeFacts(), sources: {}, edits: {}, choices: {}, command: '', unconfirmed: [],
});
let draft = emptyDraft();
let db;
let activeChannel;
let lastChannel;
let lastPreview;
let busy = false;
// 启动完成：放开 index.html 里的早期点击拦截，并补执行启动期间被接住的那一下。
function replayEarlyClick() {
  window.__cbReady = true;
  delete document.documentElement.dataset.booting;
  const button = window.__cbEarly;
  window.__cbEarly = null;
  if (!button) return;
  button.removeAttribute('aria-busy');
  if (draft.stage === 'intake' && button.isConnected && !button.disabled) button.click();
}
let saveNumber = 0;
let lastSavedToken = null;
let saveQueue = Promise.resolve();
// 连续改动（拖动、滚轮缩放、逐字输入）合并成一次写入：400ms 内只写最后一份快照，离开页面前立即写。
const SAVE_DELAY = 400;
let saveTimer = null;
let pendingSave = null;
let anotherTabSaved = false;
const mobile = matchMedia('(max-width: 760px)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const stages = ['intake', 'facts', 'review'];
const currentWorks = () => works(draft);
const choices = id => currentWorks().find(channel => channel.id === id);
const sourceItem = { id: 'source', title: '商品原片' };
const canvasItems = () => [sourceItem, ...currentWorks()];
const pending = () => currentWorks().filter(c => draft.edits[c.id]?.pending);
const buffers = () => draft.copyBuffers ?? {};
const unconfirmed = () => draft.unconfirmed ?? [];
const allReady = () => Boolean(draft.photo && draft.revision > 0 && Object.values(draft.facts).every(Boolean) && !unconfirmed().length && !offerResolutionPending(draft.offerInfo));
const valueText = (id, value) => id === 'price' ? money(value) : id === 'scope' ? scopeLabel(value) : value;
const notice = message => {
  const review = draft.stage === 'review';
  $('notice').textContent = review ? '' : message;
  $('reviewNotice').textContent = review ? message : '';
};

const canvas = mountCanvas({
  viewport: $('canvasViewport'),
  world: $('board'),
  controls: { out: $('zoomOut'), zoomIn: $('zoomIn'), fit: $('fitCanvas'), percent: $('zoomValue') },
  onCamera(camera) { if (draft.stage === 'review') persist({ ...draft, camera }); },
  onMove(id, point) { persist({ ...draft, positions: { ...draft.positions, [id]: point } }); },
});

function remember(productId) {
  try {
    if (productId) sessionStorage.setItem(SESSION_KEY, productId);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch { /* 隐私模式下无会话存储时，刷新会回到首页。 */ }
}

function persist(next) {
  draft = { ...next, updatedAt: Date.now() };
  remember(draft.productId);
  if (!db) {
    $('saved').textContent = '浏览器存储不可用';
    return;
  }
  // 快照在改动当下就取好，之后即使 draft 换成别的一款，写入的仍是这一刻的内容。
  pendingSave = { ...draft, saveToken: crypto.randomUUID() };
  $('saved').textContent = '正在保存';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, SAVE_DELAY);
}

// 立即写入尚未落盘的快照；返回的 Promise 在所有写入完成后兑现。读取或改动存储前先 await flushSave()。
function flushSave() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const payload = pendingSave;
  pendingSave = null;
  if (!payload || !db) return saveQueue;
  const number = ++saveNumber;
  saveQueue = saveQueue.then(async () => {
    try {
      if (!anotherTabSaved) {
        anotherTabSaved = !(await saveDraft(db, payload, lastSavedToken));
        if (!anotherTabSaved) lastSavedToken = payload.saveToken;
      }
      if (number === saveNumber) $('saved').textContent = anotherTabSaved
        ? '另一标签页已保存。本页改动尚未保存，可先导出再刷新。' : '草稿已保存于本机浏览器';
    } catch {
      if (number === saveNumber) $('saved').textContent = '草稿保存失败，请先导出物料';
    }
  });
  return saveQueue;
}
addEventListener('pagehide', () => void flushSave());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void flushSave(); });

function show(stage, focus = true) {
  document.body.dataset.stage = stage;
  if (stage !== 'intake') dropRecover();
  for (const id of stages) $(id).hidden = id !== stage;
  if (stage === 'intake') {
    void renderSceneRecover();
    $('resumeFirstDraft').hidden = !draft.photo || draft.stage !== 'facts';
    renderSeries();
    scheduleHomePreview();
    if (openTool !== 'recent') dockRecent(false);
  }
  syncRecentVisibility();
  if (stage === 'intake' || openTool === 'recent') void renderRecent();
  if (stage === 'facts') renderFacts();
  if (stage === 'review') {
    activeChannel = draft.focusedWork === undefined && mobile.matches ? currentWorks()[0]?.id ?? 'source' : draft.focusedWork;
    lastChannel = draft.lastWork;
    renderReview();
  }
  renderTool();
  if (focus) {
    notice('');
    $(stage + 'Title').focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

function setBusy(value) {
  busy = value;
  for (const id of stages) {
    $(id).inert = value;
    $(id).setAttribute('aria-busy', String(value));
  }
  // 整套流水线跑着时，左侧工具栏（手机为底栏）和画布常用操作一并锁住，避免中途打开换背景等面板看到半成品状态。
  $('rail').inert = value;
  // 已展开的工具面板（商品/换背景等）同样锁住并变淡，否则生成中仍能改商品、点按钮。
  $('toolPanel').inert = value;
  for (const dock of document.querySelectorAll('.canvas-dock')) dock.inert = value;
  syncReview();
}

async function withProgress(message, execute, button) {
  if (busy) return;
  if (button) button.disabled = true;
  setBusy(true);
  const start = performance.now();
  notice(message);
  const timer = setInterval(() => notice(`${message}（已用时 ${Math.floor((performance.now() - start) / 1000)} 秒）`), 1000);
  try {
    return await execute();
  } catch (error) {
    notice(error.message);
  } finally {
    clearInterval(timer);
    setBusy(false);
    if (button) button.disabled = false;
  }
}

async function request(action, body, timeout = 68_000) {
  const response = await fetch('/api/launch/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  }).catch(error => { void refreshStatus(); throw error; });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || '本机服务不可用，请重试。');
  const result = await response.json();
  if (result.source === 'rules' && result.reason) void refreshStatus();
  return result;
}

// GitHub Pages 是纯静态托管，没有本机大模型服务：直接用内置文案引擎，不发注定 404 的探测请求。
const staticHost = location.hostname.endsWith('github.io');

async function refreshStatus() {
  if (staticHost) {
    modelReady = false;
    setAiStatus();
    return;
  }
  try {
    const response = await fetch('/api/launch/status', { signal: AbortSignal.timeout(2700) });
    if (!response.ok) throw new Error();
    const status = await response.json();
    modelReady = Boolean(status.available);
  } catch {
    modelReady = false;
  }
  setAiStatus();
}
// 顶栏状态：无本机大模型时如实标注「本地排版就绪」，只在真连上本机模型时标 AI。
let modelReady = false;
function setAiStatus(text) {
  const status = $('modelStatus');
  status.lastChild.textContent = text ?? (modelReady ? '本机 AI 就绪' : '本地排版就绪');
  status.dataset.ready = text ? 'busy' : modelReady ? 'model' : 'local';
}

async function showPhoto() {
  const picture = $('photoPreview');
  picture.hidden = !draft.photo;
  $('clearPhoto').hidden = !draft.photo;
  if (draft.photo) {
    await loadPhoto(draft.photo, picture);
    $('photoState').textContent = draft.illustrated ? '示意插画 · 可换成实拍照' : (draft.photoName ?? '商品照片') + ' · 已载入';
  } else {
    picture.removeAttribute('src');
    $('photoState').textContent = mobile.matches ? '选相册或拍照 · 不传也能出稿' : '选照片或拖入 · 不传也能出稿';
  }
}
$('clearPhoto').addEventListener('click', async () => {
  if (busy) return;
  persist({ ...draft, photo: null, photoName: '', illustrated: false });
  await showPhoto();
  $('photo').focus({ preventScroll: true });
});

async function acceptPhoto(file, note, illustrated = false) {
  const photo = await shrinkPhoto(file);
  persist({ ...draft, photo, photoName: file.name, illustrated, note: note ?? draft.note, paletteSuggest: null, scene: null });
  scenePic = null;
  if (note != null) $('aiPrompt').value = note;
  await showPhoto();
  notice('');
}

const submitPhoto = file => withProgress('正在读取商品照片', async () => {
  await acceptPhoto(file);
  if (draft.stage === 'facts') renderFacts();
  if (draft.stage === 'intake') {
    $('photoState').textContent = (draft.photoName ?? '商品照片') + ' · 已载入，再说一句商品名和价格';
    $('aiPrompt').focus({ preventScroll: true });
  }
});
$('photo').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (file) await submitPhoto(file);
});
const carriesFiles = event => event.dataTransfer.types.includes('Files');
window.addEventListener('dragover', event => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = busy || $('productDialog').open ? 'none' : 'copy';
});
window.addEventListener('drop', event => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  if (busy || $('productDialog').open) return;
  const file = event.dataTransfer.files[0];
  if (!file) return;
  if (draft.stage === 'review') void replacePhoto(file);
  else void submitPhoto(file);
});

$('replacement').addEventListener('change', event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  if (draft.stage === 'review') void replacePhoto(file);
  else void submitPhoto(file);
});
async function replacePhoto(file) {
  await withProgress('正在读取新照片', async () => {
    await acceptPhoto(file);
    persist({ ...draft, revision: draft.revision + 1 });
    renderReview();
    notice('照片已替换，整套物料已更新。');
  });
}

// ———— 一句话生成整套：识别商品 → 写文案 → 排版 → 出图，每步显示真实进度与用时 ————
const wait = ms => new Promise(resolve => setTimeout(resolve, reducedMotion.matches ? 0 : ms));
const allChannelIds = () => channels({ scope: 'all' }).map(channel => channel.id);
const announce = text => { $('announcer').textContent = text; };
let runToken = 0;
let runShown = false;

function stepState(id, state, detail = '') {
  const item = $('aiSteps').querySelector(`[data-step="${id}"]`);
  item.dataset.state = state;
  item.querySelector('small').textContent = detail;
}

$('aiRunMore').addEventListener('click', () => {
  const open = $('aiRun').dataset.collapsed === 'true';
  $('aiRun').dataset.collapsed = String(!open);
  $('aiRunMore').setAttribute('aria-expanded', String(open));
});

function resetRun(label) {
  runShown = true;
  $('aiRun').hidden = false;
  $('aiRunLabel').textContent = label;
  $('aiRunTime').textContent = '';
  for (const item of $('aiSteps').children) stepState(item.dataset.step, 'pending');
  $('aiChips').replaceChildren();
  delete $('aiRun').dataset.collapsed;
  $('aiRunMore').hidden = true;
  streamCount = 0;
  $('aiStream').replaceChildren();
  $('aiFallback').hidden = true;
  $('aiSuggest').hidden = true;
}

// 真实耗时执行每一步，不再人为添加假“思考”延时。
async function timedStep(id, work) {
  stepState(id, 'active');
  const start = performance.now();
  const result = await work();
  const ms = performance.now() - start;
  stepState(id, result?.failed ? 'failed' : 'done', result?.detail ?? (ms < 100 ? '<0.1 秒' : (ms / 1000).toFixed(1) + ' 秒'));
  return result;
}

let chipPlan = null;
function factChips(facts, plan, pendingChecks) {
  const wanted = plan.channels?.length ? plan.channels.map(id => channelNames[id]).join('、') : '全部渠道';
  const offer = normalizeBrand(draft.branding).offer;
  const rows = [
    ['商品', facts.name, 'name'], ['售价', facts.price == null ? '' : money(facts.price), 'price'], ['上新', facts.day, 'day'],
    ['范围', facts.scope ? scopeLabel(facts.scope) : '', 'scope'],
    ...(offer ? [['促销', offer]] : []),
    ['渠道', wanted], ['语气', tones[plan.tone]?.label ?? '清爽'],
  ];
  return rows.map(([label, value, id]) => {
    const chip = document.createElement('span');
    const term = document.createElement('b');
    term.textContent = label;
    chip.append(term, (value || '待补充') + (id && pendingChecks.includes(id) ? ' · 待确认' : ''));
    if (!value || (id && pendingChecks.includes(id))) chip.dataset.missing = '';
    return chip;
  });
}

// AI 助手只展开画布当前选中作品的文案；其余作品折叠成一行「其余 N 件 ›」，点开可切换。
let streamCount = 0;
function streamItem(work, compact = false) {
  const item = document.createElement('li');
  const label = document.createElement('small');
  label.textContent = work.title;
  const title = document.createElement('strong');
  title.textContent = artworkTitle(draft, work);
  if (compact) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ai-stream-pick';
    button.dataset.work = work.id;
    button.append(label, title);
    button.addEventListener('click', () => { openChannel(work.id, false); selectPane('assist'); });
    item.append(button);
    return item;
  }
  const body = document.createElement('span');
  body.textContent = channelLead(draft, work);
  item.dataset.selected = '';
  item.append(label, title, body);
  return item;
}

function renderStream() {
  const list = $('aiStream');
  const shown = currentWorks().slice(0, streamCount);
  if (!shown.length) { if (!list.querySelector('.skeleton')) list.replaceChildren(); return; }
  const primary = shown.find(work => work.id === activeChannel) ?? shown[0];
  const rest = shown.filter(work => work !== primary);
  const open = list.querySelector('details')?.open ?? false;
  const nodes = [Object.assign(document.createElement('ul'), { className: 'ai-stream-main' })];
  nodes[0].append(streamItem(primary));
  if (rest.length) {
    const more = document.createElement('details');
    more.className = 'ai-stream-more';
    more.open = open;
    const summary = document.createElement('summary');
    summary.textContent = `其余 ${rest.length} 件`;
    const others = document.createElement('ul');
    others.append(...rest.map(work => streamItem(work, true)));
    more.append(summary, others);
    nodes.push(more);
  }
  list.replaceChildren(...nodes);
}

async function streamCopy() {
  streamCount = currentWorks().length;
  renderStream();
}

async function photoPalette() {
  try {
    if (new URLSearchParams(location.search).has('paletteFail')) throw new Error('取色失败');
    const image = $('photoPreview');
    if (!image.complete || !image.naturalWidth) await image.decode();
    const sample = document.createElement('canvas');
    sample.width = sample.height = 48;
    const context = sample.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0, 48, 48);
    const result = paletteFromPixels(context.getImageData(0, 0, 48, 48).data);
    if (!result) throw new Error('没有可用像素');
    return { ok: true, base: result.base, options: [result.match, result.contrast] };
  } catch {
    return { ok: false, options: [fallbackPalette] };
  }
}

async function runPipeline(facts, plan, pendingChecks, { template = false } = {}) {
  if (busy) return;
  const token = ++runToken;
  const started = performance.now();
  const availableIds = channels(facts).map(c => c.id);
  const wanted = (plan.channels ?? []).filter(id => availableIds.includes(id));
  const removedWorks = wanted.length ? availableIds.filter(id => !wanted.includes(id)) : [];
  persist({
    ...draft, stage: 'review', facts, extracted: { ...facts }, plan, generated: {}, copySource: 'template', choices: {}, edits: {}, copyBuffers: {},
    removedWorks, planRemoved: removedWorks, variants: [], positions: {}, layers: {}, unconfirmed: pendingChecks, proposal: null,
    // 「沿用这套设计」只带配色与版式；其余（文字、场景成图、确认记录）都已在新草稿里清空。
    artSettings: seriesArtSettings(draft.series, wanted.length ? wanted : availableIds),
    previousFacts: null, focusedWork: mobile.matches ? undefined : null, lastWork: null, paletteSuggest: null, ambiguous: null, revision: draft.revision + 1,
  });
  activeChannel = mobile.matches ? currentWorks()[0]?.id ?? null : null;
  setAiStatus(modelReady ? '本机文案生成中' : '正在排版');
  show('review', false);
  resetRun(modelReady ? 'AI 正在生成整套物料' : '正在生成整套物料');
  for (const tile of $('board').children) tile.dataset.generating = '';
  setBusy(true);
  try {
    await timedStep('detect', async () => {
      chipPlan = plan;
      $('aiChips').replaceChildren(...factChips(facts, plan, pendingChecks));
      return { detail: draft.illustrated ? '示意插画' : '已读取照片' };
    });
    const copy = await timedStep('write', async () => {
      if (template) return { generated: toneCopy(facts, plan.tone, draft.branding), source: 'template', detail: '模板文案' };
      try {
        const result = await compose(facts, draft.branding, plan.tone);
        return { ...result, detail: result.source === 'model' ? '本机 AI' : '模板文案 · ' + (tones[plan.tone]?.label ?? '清爽') };
      } catch {
        return { failed: true, generated: {}, source: 'template', detail: '暂不可用' };
      }
    });
    if (token !== runToken) return;
    persist({ ...draft, generated: copy.generated, copySource: copy.source ?? 'template', copyReason: copy.failed ? 'AI 文案暂不可用' : copy.reason ?? (template ? '已选择模板' : '') });
    if (copy.failed) {
      streamCount = 0;
      $('aiStream').replaceChildren();
      $('aiFallback').hidden = false;
    } else await streamCopy();
    await timedStep('layout', async () => {
      const palette = await photoPalette();
      persist({ ...draft, paletteSuggest: palette });
      return { detail: currentWorks().length + ' 个尺寸' };
    });
    await timedStep('render', async () => {
      renderReview();
      canvas.fit();
      for (const tile of $('board').children) delete tile.dataset.generating;
      return { detail: currentWorks().length + ' 件' };
    });
    const elapsed = (performance.now() - started) / 1000;
    const seconds = elapsed < .1 ? '<0.1' : elapsed.toFixed(1);
    $('aiRunLabel').textContent = copy.failed ? '版式已生成，文案待补'
      : `已生成 ${currentWorks().length} 件物料（${copy.source === 'model' ? 'AI 文案' : '模板文案'}）`;
    $('aiRunTime').textContent = '用时 ' + seconds + ' 秒';
    // 生成完成后把四步进度和商品要点收成一行，首屏留给当前作品文案和下一步操作。
    $('aiRun').dataset.collapsed = 'true';
    $('aiRunMore').hidden = false;
    $('aiRunMore').setAttribute('aria-expanded', 'false');
    $('aiSuggest').hidden = false;
    announce(`${$('aiRunLabel').textContent}，用时 ${seconds} 秒。` + (pendingChecks.length ? '导出前请确认价格与日期。' : ''));
  } finally {
    for (const tile of $('board').children) delete tile.dataset.generating;
    setBusy(false);
    setAiStatus();
    canvas.reveal();
  }
}

async function generate(prompt) {
  if (busy) return;
  const text = prompt.trim();
  if (!text) {
    notice('先说一句：卖什么、多少钱、哪天上。也可以点下面的示例。');
    $('aiPrompt').focus();
    return;
  }
  const parsed = parseInstruction(text);
  const facts = normalizeFacts(parsed.facts);
  if (parsed.ambiguous.price) facts.price = null;
  if (parsed.ambiguous.day) facts.day = '';
  const prevBrand = normalizeBrand(draft.branding);
  const branding = normalizeBrand({ brand: prevBrand.brand, selling: prevBrand.selling, offer: parsed.offer });
  const offerInfo = parsed.offerInfo;
  persist({ ...draft, note: text, branding, offerInfo });
  if (!draft.photo || draft.illustrated) {
    try {
      await acceptPhoto(await illustrationFile(text), text, true);
    } catch {
      notice('浏览器无法生成示意图，请上传一张商品照片。');
      return;
    }
  }
  const plan = { channels: seriesChannels(draft.series, parsed.channels), tone: parsed.tone };
  const question = parsed.ambiguous.day ? 'day' : parsed.ambiguous.price ? 'price' : firstQuestion({ ...facts, scope: facts.scope || 'all' })?.[0];
  if (question) {
    persist({ ...draft, stage: 'facts', facts, branding, offerInfo, extracted: { ...facts }, sources: {}, plan, ambiguous: parsed.ambiguous, extractionReason: null });
    show('facts');
    const field = question === 'scope' ? $('factsForm').querySelector('input[type=radio]') : $(question);
    field.focus({ preventScroll: true });
    return;
  }
  const pendingChecks = [...new Set([...(parsed.uncertain ?? []), 'price', 'day', ...(facts.scope ? [] : ['scope'])])];
  await runPipeline({ ...facts, scope: facts.scope || 'all' }, plan, pendingChecks);
}

$('aiForm').addEventListener('submit', event => {
  event.preventDefault();
  void generate($('aiPrompt').value);
});
$('aiPrompt').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('aiForm').requestSubmit();
  }
});
// 首页实时预览：按输入框里这句话（空着就用占位示例）本地排出 4 个渠道的缩略图，不联网、不写草稿。
const PREVIEW_IDS = ['menu', 'poster', 'banner', 'social'];
const previewPictures = new Map();
let previewTimer = 0;
function previewPicture(text) {
  const photo = $('photoPreview');
  if (!photo.hidden && photo.naturalWidth) return photo;
  const hot = /热|暖|冬/.test(text) && !/冰|冷/.test(text);
  const key = illustrationTone(text) + (hot ? ':hot' : '');
  if (!previewPictures.has(key)) previewPictures.set(key, drawIllustration(illustrationTone(text), { hot }));
  return previewPictures.get(key);
}
function renderHomePreview() {
  previewTimer = 0;
  if (draft.stage !== 'intake' && document.body.dataset.stage !== 'intake') return;
  const text = $('aiPrompt').value.trim() || $('aiPrompt').placeholder;
  const parsed = parseInstruction(text);
  const facts = normalizeFacts(parsed.facts);
  if (parsed.ambiguous.price) facts.price = null;
  const looks = seriesArtSettings(draft.series, PREVIEW_IDS);
  const picture = previewPicture(text);
  const wanted = seriesChannels(draft.series, parsed.channels);
  const named = wanted.length ? wanted : PREVIEW_IDS;
  $('homePreviewList').replaceChildren(...channels({ ...facts, scope: 'all' }).filter(item => PREVIEW_IDS.includes(item.id)).map(channel => {
    const item = document.createElement('li');
    item.dataset.channel = channel.id;
    if (!named.includes(channel.id)) item.dataset.skipped = 'true';
    const image = art(channel, { ...facts, name: facts.name || '今日新品' }, picture, { thumbnail: true, branding: parsed.branding, settings: looks[channel.id] ?? {}, provisional: facts.price == null || !facts.day });
    image.setAttribute('aria-hidden', 'true');
    image.removeAttribute('role');
    const caption = document.createElement('p');
    const name = document.createElement('strong');
    name.textContent = channel.title;
    const size = document.createElement('small');
    size.textContent = named.includes(channel.id) ? `${channel.width} × ${channel.height}` : '这句话没点名，不生成';
    caption.append(name, size);
    item.append(image, caption);
    return item;
  }));
}
function scheduleHomePreview(delay = 0) {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    if ('requestIdleCallback' in window) requestIdleCallback(renderHomePreview, { timeout: 400 });
    else renderHomePreview();
  }, delay);
}
$('aiPrompt').addEventListener('input', () => scheduleHomePreview(180));
$('photoPreview').addEventListener('load', () => scheduleHomePreview());

// 快捷示例胶囊只填入输入框并刷新实时预览，不抢跑生成，也绝不覆盖已上传的实拍照。
for (const chip of document.querySelectorAll('[data-prompt]')) chip.addEventListener('click', () => {
  if (busy) return;
  $('aiPrompt').value = chip.dataset.prompt;
  renderHomePreview();
  notice('已填入示例话术，确认或上传照片后点「生成整套」。');
  $('aiPrompt').focus({ preventScroll: true });
});

// 示例照片：悬停/聚焦时预取，6 秒没到就改用示意插画继续，不再卡在「signal timed out」。
const samplePrompt = '周五上冰奶油拿铁，28 元，仅限堂食，清爽一点。';
let samplePhoto = null;
function prefetchSample() {
  samplePhoto ??= fetch(new URL('../assets/sample-photo.webp', import.meta.url), { signal: AbortSignal.timeout(6000) })
    .then(response => { if (!response.ok) throw new Error('示例照片不可用'); return response.blob(); })
    .then(blob => new File([blob], '示例-冰奶油拿铁.webp', { type: blob.type || 'image/webp' }))
    .catch(() => { samplePhoto = null; return null; });
  return samplePhoto;
}
for (const type of ['pointerenter', 'focus', 'touchstart']) $('sample').addEventListener(type, () => void prefetchSample(), { passive: true });
$('sample').addEventListener('click', async () => {
  if (busy) return;
  const keepUploaded = Boolean(draft.photo && !draft.illustrated);
  $('sample').disabled = true;
  if (!keepUploaded) $('photoState').textContent = '正在载入示例照片…';
  try {
    if (!keepUploaded) {
      const file = new URLSearchParams(location.search).has('sampleFail') ? null
        : await Promise.race([prefetchSample(), new Promise(resolve => setTimeout(() => resolve(null), 6000))]);
      if (file) await acceptPhoto(file, samplePrompt);
      else persist({ ...draft, photo: null, photoName: '', illustrated: false });
      $('aiPrompt').value = samplePrompt;
      await generate(samplePrompt);
      if (!file) notice('示例照片加载较慢，已改用示意插画继续生成，可随时换成实拍照。');
    } else {
      $('aiPrompt').value = samplePrompt;
      await generate(samplePrompt);
      notice('已保留你上传的商品照，并套用示例文案生成。');
    }
  } finally {
    $('sample').disabled = false;
  }
});
$('textSample').addEventListener('click', async () => {
  if (busy) return;
  const text = $('aiPrompt').placeholder;
  if (!draft.photo || draft.illustrated) persist({ ...draft, photo: null, photoName: '', illustrated: false });
  $('aiPrompt').value = text;
  await generate(text);
});

$('writeOwn').addEventListener('click', () => {
  const first = currentWorks()[0];
  if (!first) return;
  openChannel(first.id, false);
  $('artTitle').focus();
});
$('retryCopy').addEventListener('click', async () => {
  const result = await withProgress('AI 正在重写文案', () => compose(draft.facts, draft.branding, draft.plan?.tone), $('retryCopy'));
  if (!result) {
    $('aiFallback').hidden = false;
    return;
  }
  persist({ ...draft, generated: result.generated, copyReason: result.reason ?? '', revision: draft.revision + 1 });
  $('aiFallback').hidden = true;
  stepState('write', 'done', '已重试');
  renderReview();
  await streamCopy();
  $('aiRunLabel').textContent = `已生成 ${currentWorks().length} 件物料`;
  notice('AI 文案已补上。');
});
$('openPalette').addEventListener('click', () => openToolPanel('template'));
$('openChannels').addEventListener('click', () => openToolPanel('channels'));
$('openScene').addEventListener('click', () => openToolPanel('scene'));
// 换背景分三步：一次只摊开一步，默认停在「选场景」（打开面板时已自动快速抠图）。
function sceneStep(step) {
  const panel = document.querySelector('[data-panel="scene"]');
  panel.dataset.step = step;
  for (const button of panel.querySelectorAll('[data-scene-step]')) button.setAttribute('aria-pressed', String(button.dataset.sceneStep === step));
}
for (const button of document.querySelectorAll('[data-scene-step]')) button.addEventListener('click', () => sceneStep(button.dataset.sceneStep));
$('openAiScene').addEventListener('click', () => {
  openToolPanel('scene');
  requestAnimationFrame(() => $('aiScene').scrollIntoView({ block: 'nearest', behavior: reducedMotion.matches ? 'auto' : 'smooth' }));
});

// ———— 右侧面板：两个标签（AI 助手 / 当前作品）；信息核对并入顶栏「核对并导出」————
const panes = ['assist', 'work'];
let pane = 'assist';
function selectPane(name, focus = false) {
  pane = panes.includes(name) ? name : 'assist';
  for (const tab of $('panelTabs').querySelectorAll('[role="tab"]')) {
    const on = tab.dataset.pane === pane;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    if (on && focus) tab.focus();
  }
  for (const id of panes) $('pane-' + id).hidden = id !== pane;
}
for (const tab of $('panelTabs').querySelectorAll('[role="tab"]')) tab.addEventListener('click', () => {
  selectPane(tab.dataset.pane);
  openDrawer(true);
});
$('panelTabs').addEventListener('keydown', event => {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
  const index = panes.indexOf(pane);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? panes.length - 1 : step ? (index + step + panes.length) % panes.length : -1;
  if (next < 0) return;
  event.preventDefault();
  selectPane(panes[next], true);
});
// 手机：右侧面板在展开时放进半高非模态 <dialog id="mobileSheet">（≤44dvh），确保上半屏海报始终可见。
const actionsHome = $('actions').parentElement;
function openDrawer(open) {
  const panel = $('actions');
  const sheet = $('mobileSheet');
  if (mobile.matches) {
    if (open) {
      if (panel.parentElement !== sheet) sheet.append(panel);
      panel.dataset.drawer = 'open';
      if (!sheet.open) sheet.show();
      document.body.dataset.mobileSheet = 'open';
    } else {
      if (sheet.open) sheet.close();
      if (panel.parentElement !== actionsHome) actionsHome.append(panel);
      panel.dataset.drawer = 'closed';
      delete document.body.dataset.mobileSheet;
    }
  } else {
    if (sheet.open) sheet.close();
    if (panel.parentElement !== actionsHome) actionsHome.append(panel);
    panel.dataset.drawer = open ? 'open' : 'closed';
    delete document.body.dataset.mobileSheet;
  }
  $('drawerToggle').setAttribute('aria-expanded', String(open));
  $('drawerToggle').querySelector('.sr-only').textContent = open ? '收起面板' : '展开面板';
}
openDrawer(false);
$('drawerToggle').addEventListener('click', () => openDrawer($('actions').dataset.drawer !== 'open'));
mobile.addEventListener('change', () => {
  if (!mobile.matches) openDrawer(false);
  else if ($('actions').dataset.drawer === 'open') openDrawer(true);
});

function readySteps() {
  const conflicts = pending();
  const unsaved = currentWorks().filter(c => c.id in buffers());
  return [
    { id: 'photo', label: '商品照片', short: '商品照片', done: Boolean(draft.photo) },
    { id: 'copy', label: '文案与版式', short: '文案版式', done: draft.revision > 0 && currentWorks().length > 0 },
    { id: 'facts', label: '商品信息齐全', short: '补全商品信息', done: Object.values(draft.facts).every(Boolean) },
    ...(unconfirmed().includes('name') ? [{ id: 'name', label: '商品名已确认', short: '确认商品名', done: false, fact: true }] : []),
    { id: 'price', label: '售价已确认', short: '确认售价', done: !unconfirmed().includes('price'), fact: true },
    { id: 'day', label: '上新日期已确认', short: '确认日期', done: !unconfirmed().includes('day'), fact: true },
    { id: 'scope', label: '销售范围已确认', short: '确认范围', done: !unconfirmed().includes('scope'), fact: true },
    ...((unconfirmed().includes('offer') || offerResolutionPending(draft.offerInfo)) ? [{ id: 'offer', label: '促销与活动条件已核实', short: offerResolutionPending(draft.offerInfo) ? '补入或核实促销条件' : '核实促销条件', done: false, fact: true }] : []),
    { id: 'edits', label: '手改文案已保存', short: '保存手改文案', done: !conflicts.length && !unsaved.length },
    ...(draft.proposal ? [{ id: 'proposal', label: '整套变更预览待处理', short: '确认或取消改价预览', done: false }] : []),
  ];
}
// 顶栏「核对并导出」：信息核对 + 逐张校样 + 打包，合成一个入口。
let proofCache = { key: null, results: [] };
function proofResults() {
  const key = JSON.stringify([draft.revision, draft.facts, draft.branding, draft.offerInfo, draft.unconfirmed, draft.artSettings, draft.edits, draft.generated, draft.removedWorks, draft.scene?.applyTo, Boolean(scenePic)]);
  if (proofCache.key !== key) {
    proofCache = { key, results: currentWorks().map(work => ({ work, ...proofWork(draft, work, pictureFor(work)) })) };
  }
  return proofCache.results;
}
const proofBlocks = () => proofResults().flatMap(result => blocking(result.issues));
function renderReady() {
  const steps = readySteps();
  const left = steps.filter(step => !step.done);
  const done = steps.length - left.length;
  const blocks = draft.stage === 'review' ? proofBlocks() : [];
  const todo = left.length + blocks.length;
  $('readyCount').textContent = `${done}/${steps.length}`;
  $('readyHint').textContent = !left.length && !blocks.length
    ? `全部就绪 · ${currentWorks().length} 件物料可导出`
    : !left.length ? `还差 ${blocks.length} 处校样问题，修好再导出`
    : `还差 ${left.length} 项：${left.map(step => step.short).join('、')}`;
  $('readyHint').dataset.state = todo ? 'todo' : 'ready';
  // 还差的项已在 readyHint 一句话列出，不再铺一排胶囊。
  $('readySteps').hidden = true;
  $('proofPill').hidden = !todo;
  $('proofPill').textContent = `${todo} 项待核对`;
  for (const badge of document.querySelectorAll('[data-proof-badge]')) {
    badge.hidden = !todo;
    badge.textContent = String(todo);
  }
  $('approve').disabled = $('approve').disabled || blocks.length > 0;
  if ($('proofDialog').open) renderProofList();
}
function openProof() {
  if (draft.stage !== 'review') return;
  $('exportStatus').textContent = '';
  $('proofZoom').hidden = true;
  proofFocus = null;
  syncReview();
  renderProofList();
  if (!$('proofDialog').open) $('proofDialog').showModal();
  const first = $('proofDialog').querySelector('#offerIncludeConfirm, #offerResolveInput, #factCheckList button.primary, #proofList button[data-severity="block"]') ?? $('approve');
  (first.disabled ? $('proofClose') : first).focus();
}
$('proofOpen').addEventListener('click', openProof);
$('proofPill').addEventListener('click', openProof);
// 点击遮罩关闭：closedby="any" 不支持时补上（Safari）。
if (!('closedBy' in HTMLDialogElement.prototype)) {
  const outside = (event, dialog) => {
    const rect = dialog.getBoundingClientRect();
    return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
  };
  let pressedOutside = false;
  $('proofDialog').addEventListener('pointerdown', event => { pressedOutside = outside(event, $('proofDialog')); });
  $('proofDialog').addEventListener('pointerup', event => { if (pressedOutside && outside(event, $('proofDialog'))) $('proofDialog').close(); });
}
if (!('commandForElement' in HTMLButtonElement.prototype)) $('proofClose').addEventListener('click', () => $('proofDialog').close());

let proofFocus = null;
function renderProofList() {
  const results = proofResults();
  const blocks = results.flatMap(result => blocking(result.issues));
  const warns = results.flatMap(result => result.issues.filter(issue => issue.severity === 'warn'));
  $('proofSummary').textContent = blocks.length ? `${blocks.length} 处必须修改` + (warns.length ? ` · ${warns.length} 条提示` : '')
    : warns.length ? `可以导出 · ${warns.length} 条提示` : `${results.length} 张全部通过`;
  $('proofSummary').dataset.state = blocks.length ? 'todo' : 'ready';
  $('proofList').replaceChildren(...results.map(({ work, issues }) => {
    const row = document.createElement('li');
    const head = document.createElement('div');
    head.className = 'proof-row-head';
    const name = document.createElement('strong');
    name.textContent = work.title;
    const meta = document.createElement('small');
    meta.textContent = `${work.width} × ${work.height}`;
    const state = document.createElement('span');
    const blocked = issues.some(issue => issue.severity === 'block');
    state.className = 'proof-state';
    state.dataset.state = blocked ? 'block' : issues.length ? 'warn' : 'ok';
    state.textContent = blocked ? '需修改' : issues.length ? '可导出 · 有提示' : '通过';
    const share = document.createElement('button');
    share.type = 'button';
    share.className = 'proof-share';
    share.textContent = '存图 / 分享';
    share.disabled = blocked || !allReady() || Boolean(draft.proposal) || Boolean(draft.edits[work.id]?.pending || work.id in buffers());
    share.setAttribute('aria-label', `存图或分享 ${work.title}`);
    share.addEventListener('click', () => void shareOrDownloadJpeg(work, text => { $('exportStatus').textContent = text; }));
    head.append(name, meta, state, share);
    row.append(head);
    if (issues.length) {
      const list = document.createElement('div');
      list.className = 'proof-issues';
      for (const [index, issue] of issues.entries()) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.severity = issue.severity;
        button.textContent = issue.message;
        button.setAttribute('aria-pressed', String(proofFocus?.channelId === work.id && proofFocus?.index === index));
        button.addEventListener('click', () => showProofIssue(work.id, index));
        list.append(button);
      }
      row.append(list);
    }
    return row;
  }));
  if (proofFocus) showProofIssue(proofFocus.channelId, proofFocus.index, false);
}
// 问题定位：按成品尺寸画出该图，裁出问题区域放大显示并描红框。
function showProofIssue(channelId, index, scroll = true) {
  const result = proofResults().find(item => item.work.id === channelId);
  const issue = result?.issues[index];
  if (!issue) { proofFocus = null; $('proofZoom').hidden = true; return; }
  proofFocus = { channelId, index };
  for (const button of $('proofList').querySelectorAll('button')) button.setAttribute('aria-pressed', 'false');
  $('proofList').querySelectorAll('li')[proofResults().indexOf(result)]?.querySelectorAll('button')[index]?.setAttribute('aria-pressed', 'true');
  const { work } = result;
  const image = art(work, draft.facts, pictureFor(work), artOptions(work));
  const pad = Math.round(Math.min(work.width, work.height) * .06);
  const rect = issue.rect ?? { x: 0, y: 0, w: work.width, h: work.height };
  const sx = Math.max(0, Math.floor(rect.x - pad));
  const sy = Math.max(0, Math.floor(rect.y - pad));
  const sw = Math.min(work.width - sx, Math.ceil(rect.w + pad * 2));
  const sh = Math.min(work.height - sy, Math.ceil(rect.h + pad * 2));
  const preview = $('proofPreview');
  const scale = Math.min(640 / sw, 360 / sh, 2);
  preview.width = Math.max(1, Math.round(sw * scale));
  preview.height = Math.max(1, Math.round(sh * scale));
  const ctx = preview.getContext('2d');
  ctx.drawImage(image, sx, sy, sw, sh, 0, 0, preview.width, preview.height);
  if (issue.rect) {
    ctx.strokeStyle = issue.severity === 'block' ? '#D54941' : '#ED7B2F';
    ctx.lineWidth = 3;
    ctx.setLineDash([8, 5]);
    ctx.strokeRect((rect.x - sx) * scale, (rect.y - sy) * scale, rect.w * scale, rect.h * scale);
  }
  preview.setAttribute('aria-label', `${work.title}局部预览：${issue.message}`);
  const settings = draft.artSettings?.[work.id] ?? {};
  const fix = issue.fixable ? fixFor(settings, [issue]) : null;
  $('proofIssue').textContent = `${work.title} · ${issue.message}` + (issue.fixable && !fix ? '。已是留两行版式，请缩短文字。' : '');
  $('proofIssue').dataset.severity = issue.severity;
  $('proofFix').hidden = !fix;
  $('proofEdit').hidden = issue.kind === 'busy';
  $('proofZoom').hidden = false;
  if (scroll) $('proofZoom').scrollIntoView({ block: 'nearest', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
}
// 一键修复只换「留两行」版式：照片区缩小、条件折两行、标题字号随之重排，文字一字不改。
$('proofFix').addEventListener('click', () => {
  if (!proofFocus || busy) return;
  const result = proofResults().find(item => item.work.id === proofFocus.channelId);
  const issues = result?.issues.filter(issue => issue.fixable) ?? [];
  const next = fixFor(draft.artSettings?.[proofFocus.channelId] ?? {}, issues);
  if (!next) return;
  const id = proofFocus.channelId;
  persist({ ...draft, artSettings: { ...draft.artSettings, [id]: next }, revision: draft.revision + 1 });
  renderReview();
  const after = proofResults().find(item => item.work.id === id);
  const left = blocking(after?.issues ?? []);
  proofFocus = null;
  $('proofZoom').hidden = true;
  renderProofList();
  $('exportStatus').textContent = left.length ? `${result.work.title}已换成留两行版式，仍有 ${left.length} 处要改文字。` : `${result.work.title}已换成留两行版式，问题已解决。`;
});
// 「去改文字」：商品信息里的字段（售价、日期、促销、卖点、店名）去编辑商品信息；标题与发布文案去当前作品。
const proofFactFields = { price: 'editPrice', day: 'editDay', scope: 'editScope', offer: 'editOffer', selling: 'editSelling', caption: 'editBrand', name: 'editName' };
$('proofEdit').addEventListener('click', () => {
  if (!proofFocus) return;
  const { channelId, index } = proofFocus;
  const issue = proofResults().find(item => item.work.id === channelId)?.issues[index];
  $('proofDialog').close();
  if (issue?.role in proofFactFields) { editFact(proofFactFields[issue.role]); return; }
  openChannel(channelId);
  selectPane('work');
  openDrawer(true);
  $(issue?.role === 'copy' ? 'copy' : 'artTitle').focus({ preventScroll: true });
});

function renderWorkList() {
  $('workEmpty').hidden = Boolean(activeChannel);
  $('workList').replaceChildren(...canvasItems().map(item => {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    const name = document.createElement('strong');
    name.textContent = item.title;
    const meta = document.createElement('small');
    meta.textContent = item.id === 'source' ? '上传照片' : draft.edits[item.id]?.pending ? '待核对手改文案' : `${item.width} × ${item.height}${sceneApplies(item) ? ' · 已换背景' : ''}`;
    button.append(name, meta);
    button.addEventListener('click', () => openChannel(item.id));
    row.append(button);
    return row;
  }));
}

// ———— 价格与日期核对：AI 识别的售价和日期确认前不进入导出图 ————
const factFields = { name: 'editName', price: 'editPrice', day: 'editDay', scope: 'editScope' };
let offerResolveState = null;
function syncOfferResolveState() {
  const offerInfo = draft.offerInfo ?? null;
  const key = `${draft.productId}|${offerInfo?.raw ?? ''}|${normalizeBrand(draft.branding).offer}`;
  if (!offerResolutionPending(offerInfo)) {
    offerResolveState = null;
    return null;
  }
  if (offerResolveState?.key !== key) {
    offerResolveState = {
      key,
      value: normalizeBrand(draft.branding).offer,
      excluded: new Set(offerInfo.excludedUnparsed ?? []),
      picked: false,
      msg: '',
    };
  }
  return offerResolveState;
}
function mergeOfferFragment(base, fragment) {
  const cleanBase = String(base ?? '').trim();
  const cleanFrag = String(fragment ?? '').trim();
  if (!cleanFrag) return cleanBase;
  if (!cleanBase) return cleanFrag;
  if (cleanBase.includes(cleanFrag)) return cleanBase;
  return `${cleanBase}·${cleanFrag}`;
}
function commitOfferResolution(finalText, { excluded = [], picked = false } = {}) {
  const offerInfo = draft.offerInfo ?? null;
  const result = validateOfferResolution(offerInfo, finalText, { excludedUnparsed: excluded, pickedChoice: picked });
  if (!result.ok) {
    if (offerResolveState) offerResolveState.msg = result.reason;
    const msgEl = $('offerResolveMsg');
    if (msgEl) msgEl.textContent = result.reason;
    $('offerResolveInput')?.focus({ preventScroll: true });
    return false;
  }
  const branding = normalizeBrand({ ...draft.branding, offer: result.offer });
  const generated = toneCopy(draft.facts, draft.plan?.tone ?? 'fresh', branding);
  offerResolveState = null;
  persist({
    ...draft,
    branding,
    offerInfo: result.offerInfo,
    unconfirmed: unconfirmed().filter(id => id !== 'offer'),
    generated,
    copySource: draft.copySource === 'model' ? 'template' : (draft.copySource ?? 'template'),
    copyReason: '已按确认后的促销条件刷新文案',
    revision: draft.revision + 1,
  });
  renderReview();
  notice(result.offer ? `已确认最终促销条件「${result.offer}」，整套图片与文案已同步更新。` : '已确认无促销，整套图片与文案已同步更新。');
  return true;
}
function confirmFacts(ids) {
  const safeIds = offerResolutionPending(draft.offerInfo) ? ids.filter(id => id !== 'offer') : ids;
  persist({ ...draft, unconfirmed: unconfirmed().filter(id => !safeIds.includes(id)) });
  syncReview();
  if (!unconfirmed().length && !offerResolutionPending(draft.offerInfo)) notice('售价、日期和范围已确认，可以导出了。');
}
function editFact(field) {
  $('editProduct').click();
  $(field)?.focus();
}
function renderFactCheck() {
  const list = unconfirmed();
  const offerInfo = draft.offerInfo ?? null;
  const offerNeedsResolve = offerResolutionPending(offerInfo);
  $('factCheckHint').textContent = offerNeedsResolve
    ? (offerInfo.reviewReason || '促销存在未覆盖内容或歧义，请补入或修改最终条件后再确认导出')
    : list.length ? `还有 ${list.length} 项待确认，确认后才能导出` : '全部已确认 · 可随时修改';
  // 原文促销有未覆盖内容或歧义时，禁止「全部确认」一键跳过，必须先完成补入/纠正。
  $('confirmAll').hidden = !list.length || offerNeedsResolve;
  $('confirmAll').disabled = !list.length || offerNeedsResolve;
  const rows = Object.entries(fields).map(([id, label]) => {
    const row = document.createElement('div');
    row.className = 'kv-row';
    const wait = list.includes(id);
    row.dataset.state = wait ? 'pending' : 'ok';
    const term = document.createElement('dt');
    term.textContent = label;
    const value = document.createElement('dd');
    const text = document.createElement('span');
    text.className = 'kv-value';
    text.textContent = draft.facts[id] ? valueText(id, draft.facts[id]) : '未填写';
    const state = document.createElement('small');
    state.className = 'kv-state';
    state.textContent = wait ? (id === 'scope' ? '默认值 · 待确认' : '识别结果 · 待确认') : '已确认';
    const actions = document.createElement('span');
    actions.className = 'kv-actions';
    if (wait) {
      const confirm = document.createElement('button');
      confirm.type = 'button';
      confirm.className = 'primary';
      confirm.textContent = '确认';
      confirm.setAttribute('aria-label', `确认${label} ${text.textContent}`);
      confirm.addEventListener('click', () => confirmFacts([id]));
      actions.append(confirm);
    }
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = '改';
    edit.setAttribute('aria-label', '修改' + label);
    edit.addEventListener('click', () => editFact(factFields[id]));
    actions.append(edit);
    value.append(text, state, actions);
    row.append(term, value);
    return row;
  });
  const offer = normalizeBrand(draft.branding).offer;
  const showOfferRow = Boolean(offer || offerInfo?.negated?.length || offerNeedsResolve || list.includes('offer'));
  const offerRow = showOfferRow ? (() => {
    const row = document.createElement('div');
    row.className = 'kv-row';
    const wait = list.includes('offer') || offerNeedsResolve;
    row.dataset.state = wait ? 'pending' : 'ok';
    const term = document.createElement('dt');
    term.textContent = '促销';
    const value = document.createElement('dd');

    if (offerNeedsResolve) {
      value.className = 'offer-resolve-dd';
      const ui = syncOfferResolveState();
      const text = document.createElement('span');
      text.className = 'kv-value';
      text.textContent = offer ? `当前识别：${offer}` : '待补入最终促销条件';
      const state = document.createElement('small');
      state.className = 'kv-state';
      state.textContent = offerInfo.reviewReason || '发现未覆盖内容或歧义，请补入或修改最终条件后再确认';

      const box = document.createElement('div');
      box.className = 'offer-resolve';

      if (offerInfo.unparsed?.length) {
        const uList = document.createElement('div');
        uList.className = 'offer-uncovered-list';
        for (const frag of offerInfo.unparsed) {
          const item = document.createElement('div');
          item.className = 'offer-uncovered-item';
          const fragText = document.createElement('span');
          fragText.className = 'offer-uncovered-text';
          fragText.textContent = `未覆盖：「${frag}」`;
          const includeBtn = document.createElement('button');
          includeBtn.type = 'button';
          includeBtn.className = 'soft offer-include-btn';
          includeBtn.dataset.fragment = frag;
          includeBtn.textContent = '补入条件';
          includeBtn.addEventListener('click', () => {
            ui.excluded.delete(frag);
            ui.value = mergeOfferFragment(ui.value, frag);
            ui.msg = '';
            renderFactCheck();
            $('offerResolveInput')?.focus({ preventScroll: true });
          });
          const ignoreBtn = document.createElement('button');
          ignoreBtn.type = 'button';
          ignoreBtn.className = 'offer-ignore-btn';
          ignoreBtn.dataset.fragment = frag;
          const isExcluded = ui.excluded.has(frag);
          ignoreBtn.setAttribute('aria-pressed', String(isExcluded));
          ignoreBtn.textContent = isExcluded ? '已标非促销（撤销）' : '非促销，不写入';
          ignoreBtn.addEventListener('click', () => {
            if (ui.excluded.has(frag)) ui.excluded.delete(frag);
            else ui.excluded.add(frag);
            ui.msg = '';
            renderFactCheck();
          });
          item.append(fragText, includeBtn, ignoreBtn);
          uList.append(item);
        }
        box.append(uList);
      }

      if (offerInfo.cores?.length > 1 || offerInfo.conflict) {
        const choiceRow = document.createElement('div');
        choiceRow.className = 'offer-choice-row';
        for (const core of offerInfo.cores ?? []) {
          const pick = document.createElement('button');
          pick.type = 'button';
          pick.className = 'soft offer-pick-btn';
          pick.textContent = `仅用「${core}」`;
          pick.addEventListener('click', () => {
            const kept = (offerInfo.unparsed ?? []).filter(u => !ui.excluded.has(u) && ui.value.includes(u));
            ui.value = [...new Set([core, ...(offerInfo.limits ?? []), ...kept])].join('·');
            ui.picked = true;
            ui.msg = '';
            renderFactCheck();
            $('offerResolveInput')?.focus({ preventScroll: true });
          });
          choiceRow.append(pick);
        }
        if (offerInfo.conflict) {
          const noneBtn = document.createElement('button');
          noneBtn.type = 'button';
          noneBtn.className = 'soft offer-pick-btn';
          noneBtn.textContent = '确认不做促销';
          noneBtn.addEventListener('click', () => {
            ui.value = '';
            ui.picked = true;
            ui.msg = '';
            renderFactCheck();
          });
          choiceRow.append(noneBtn);
        }
        box.append(choiceRow);
      }

      const label = document.createElement('label');
      label.className = 'offer-resolve-label';
      label.htmlFor = 'offerResolveInput';
      label.textContent = '最终促销条件（将完整印在图片与文案中）';

      const input = document.createElement('input');
      input.id = 'offerResolveInput';
      input.type = 'text';
      input.maxLength = 80;
      input.value = ui.value;
      input.placeholder = '例如 买一送一·凭学生证（留空表示无促销）';
      input.addEventListener('input', () => {
        ui.value = input.value;
        ui.msg = '';
        const msgEl = $('offerResolveMsg');
        if (msgEl) msgEl.textContent = '';
      });
      input.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        // 中文输入法候选确认时阻止提前提交（兼容 Safari keyCode 229）。
        if (event.isComposing || event.keyCode === 229) return;
        commitOfferResolution(input.value, { excluded: [...ui.excluded], picked: ui.picked });
      });

      const msg = document.createElement('small');
      msg.id = 'offerResolveMsg';
      msg.className = 'offer-resolve-msg';
      msg.setAttribute('role', 'status');
      msg.textContent = ui.msg || '';

      const actions = document.createElement('div');
      actions.className = 'offer-resolve-actions';
      const remainingUnparsed = (offerInfo.unparsed ?? []).filter(u => !ui.excluded.has(u));
      const canQuickInclude = !offerInfo.conflict && !offerInfo.needsChoice && remainingUnparsed.length > 0;
      if (canQuickInclude) {
        const quickBtn = document.createElement('button');
        quickBtn.id = 'offerIncludeConfirm';
        quickBtn.type = 'button';
        quickBtn.className = 'primary';
        quickBtn.textContent = remainingUnparsed.length === 1
          ? `并入「${remainingUnparsed[0]}」并确认`
          : '并入全部未覆盖条件并确认';
        quickBtn.addEventListener('click', () => {
          let combined = input.value.trim() || offer;
          for (const frag of remainingUnparsed) combined = mergeOfferFragment(combined, frag);
          commitOfferResolution(combined, { excluded: [...ui.excluded], picked: true });
        });
        actions.append(quickBtn);
      }
      const saveBtn = document.createElement('button');
      saveBtn.id = 'offerSaveConfirm';
      saveBtn.type = 'button';
      saveBtn.className = canQuickInclude ? 'soft' : 'primary';
      saveBtn.textContent = '保存最终条件并确认';
      saveBtn.addEventListener('click', () => {
        commitOfferResolution(input.value, { excluded: [...ui.excluded], picked: ui.picked });
      });
      actions.append(saveBtn);

      box.append(label, input, msg, actions);
      value.append(text, state, box);
      row.append(term, value);
      return [row];
    }

    const text = document.createElement('span');
    text.className = 'kv-value';
    text.textContent = offer || (offerInfo?.negated?.length ? `无促销（已排除：${offerInfo.negated.join('、')}）` : '未设置促销');
    const state = document.createElement('small');
    state.className = 'kv-state';
    state.textContent = wait
      ? (offerInfo?.reviewReason || '请对照原文核对全部限制条件')
      : offer ? '已确认 · 将完整印在成品与文案中' : '已确认无促销';
    const actions = document.createElement('span');
    actions.className = 'kv-actions';
    if (wait) {
      const confirm = document.createElement('button');
      confirm.type = 'button';
      confirm.className = 'primary';
      confirm.textContent = '确认';
      confirm.setAttribute('aria-label', '确认促销 ' + text.textContent);
      confirm.addEventListener('click', () => confirmFacts(['offer']));
      actions.append(confirm);
    }
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = '改';
    edit.setAttribute('aria-label', '修改促销');
    edit.addEventListener('click', () => editFact('editOffer'));
    actions.append(edit);
    value.append(text, state, actions);
    row.append(term, value);
    return [row];
  })() : [];
  const rawRow = (showOfferRow && draft.note) ? (() => {
    const row = document.createElement('div');
    row.className = 'kv-row';
    row.dataset.state = 'raw';
    const term = document.createElement('dt');
    term.textContent = '原始输入';
    const value = document.createElement('dd');
    const text = document.createElement('span');
    text.className = 'kv-value';
    text.textContent = draft.note;
    value.append(text);
    row.append(term, value);
    return [row];
  })() : [];
  const works = document.createElement('div');
  works.className = 'kv-row';
  works.dataset.state = 'info';
  const term = document.createElement('dt');
  term.textContent = '渠道';
  const value = document.createElement('dd');
  const text = document.createElement('span');
  text.className = 'kv-value';
  text.textContent = currentWorks().map(c => c.title).join('、') || '—';
  value.append(text);
  works.append(term, value);
  $('factCheckList').replaceChildren(...rows, ...offerRow, ...rawRow, works);
}
$('confirmAll').addEventListener('click', () => {
  if (offerResolutionPending(draft.offerInfo)) return;
  confirmFacts(['name', 'price', 'day', 'scope', 'offer']);
});
$('editAllFacts').addEventListener('click', () => $('editProduct').click());

// ———— 左侧工具栏：一键收起/展开，状态记在本机 ————
const RAIL_KEY = 'cafe-brief:rail';
function syncRail() {
  const open = document.documentElement.dataset.rail !== 'collapsed';
  $('railToggle').setAttribute('aria-expanded', String(open));
  $('railToggle').querySelector('.rail-label').textContent = open ? '收起工具栏' : '展开工具栏';
  $('railToggle').setAttribute('aria-label', open ? '收起工具栏' : '展开工具栏');
}
$('railToggle').addEventListener('click', () => {
  const next = document.documentElement.dataset.rail === 'collapsed' ? 'expanded' : 'collapsed';
  document.documentElement.dataset.rail = next;
  try { localStorage.setItem(RAIL_KEY, next); } catch { /* 无本机存储时仅本次有效。 */ }
  syncRail();
  setTimeout(() => canvas.fitIfAutomatic(), 220);
});
syncRail();

let openTool = null;
const toolTitles = { upload: '上传/商品', ai: 'AI 生成', template: '模板版式', scene: '换背景', text: '文字', channels: '渠道适配', recent: '最近草稿' };
const reviewTools = ['ai', 'template', 'scene', 'text', 'channels'];
const recentHome = { parent: $('recent').parentElement, next: $('recent').nextElementSibling };

function dockRecent(inPanel) {
  const section = $('recent');
  if (inPanel && section.parentElement !== $('recentSlot')) $('recentSlot').append(section);
  if (!inPanel && section.parentElement === $('recentSlot')) recentHome.parent.insertBefore(section, recentHome.next);
}
function syncRecentVisibility() {
  const section = $('recent');
  section.hidden = section.parentElement === $('recentSlot') ? false : document.body.dataset.stage !== 'intake' || !section.dataset.filled;
}
function openToolPanel(name) {
  if (openTool !== name) toggleTool(name);
}
function toggleTool(name) {
  openTool = openTool === name || !name ? null : name;
  if (openTool && mobile.matches) openDrawer(false);
  renderTool();
  if (openTool) $('toolTitle').focus({ preventScroll: true });
  setTimeout(() => canvas.fitIfAutomatic(), 220);
}
function renderTool() {
  const panel = $('toolPanel');
  panel.hidden = !openTool;
  document.body.dataset.tool = openTool ?? '';
  for (const button of document.querySelectorAll('.rail-item')) button.setAttribute('aria-pressed', String(button.dataset.tool === openTool));
  syncDock();
  dockRecent(openTool === 'recent');
  syncRecentVisibility();
  const waiting = Boolean(openTool) && reviewTools.includes(openTool) && draft.stage !== 'review';
  if (openTool !== 'scene' || waiting) sceneTools?.close();
  if (!openTool) return;
  $('toolTitle').textContent = toolTitles[openTool];
  for (const section of panel.querySelectorAll('[data-panel]')) section.hidden = waiting || section.dataset.panel !== openTool;
  $('toolEmpty').hidden = !waiting;
  if (!waiting) renderToolBody();
}
function renderToolBody() {
  if (openTool === 'upload') renderUploadPanel();
  if (openTool === 'template') renderTemplatePanel();
  if (openTool === 'scene') void openScenePanel();
  if (openTool === 'text') renderTextPanel();
  if (openTool === 'channels') renderChannelPanel();
  if (openTool === 'recent') void renderRecent();
}
// 「核对导出」不再是侧栏面板，直接打开顶栏同一个核对弹窗。
for (const button of document.querySelectorAll('.rail-item')) button.addEventListener('click', () => {
  if (button.dataset.tool !== 'export') { toggleTool(button.dataset.tool); return; }
  if (draft.stage === 'review') openProof();
  else notice('先在中间输入一句话或上传商品照，生成后再核对导出。');
});
// 画布上方的浮动操作条：最常用的 5 个动作，不用左右跨屏找按钮。
const dockActions = {
  scene: () => toggleTool('scene'),
  template: () => toggleTool('template'),
  text: () => toggleTool('text'),
  rewrite: () => $('writeCopy').click(),
  download: () => $('downloadOne').click(),
};
for (const button of document.querySelectorAll('[data-dock]')) button.addEventListener('click', () => dockActions[button.dataset.dock]());
function syncDock() {
  for (const button of document.querySelectorAll('[data-dock]')) {
    const tool = button.dataset.dock;
    if (tool in toolTitles) button.setAttribute('aria-pressed', String(openTool === tool));
    if (tool === 'rewrite') button.disabled = $('writeCopy').disabled;
    if (tool === 'download') button.disabled = $('downloadOne').disabled;
  }
}
$('closeTool').addEventListener('click', () => {
  const tool = openTool;
  toggleTool(null);
  document.querySelector(`.rail-item[data-tool="${tool}"]`)?.focus({ preventScroll: true });
});
$('toolPanel').addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  event.stopPropagation();
  $('closeTool').click();
});

function renderUploadPanel() {
  const picture = $('toolPhoto');
  picture.hidden = !draft.photo;
  if (draft.photo) picture.src = $('photoPreview').src;
  const ready = draft.stage === 'review' && draft.facts.name;
  $('toolProduct').textContent = draft.facts.name || (draft.photo ? '未命名商品' : '还没有商品');
  $('toolFacts').textContent = ready ? factLine(draft.facts) + (draft.illustrated ? ' · 示意插画' : '')
    : draft.photo ? (draft.illustrated ? '示意插画，可换成实拍照' : '照片已载入') : '上传照片或在中间输入一句话';
  $('editProduct').hidden = draft.stage !== 'review';
}

// 模板版式：从商品照取主色，给出「原片同色」「高对比」两套可预览配色。
function paletteTargets() {
  return choices(activeChannel) ? [activeChannel] : currentWorks().map(work => work.id);
}
function setArtSettings(update) {
  const artSettings = { ...draft.artSettings };
  for (const id of paletteTargets()) artSettings[id] = update({ ...(artSettings[id] ?? {}) });
  persist({ ...draft, artSettings, revision: draft.revision + 1 });
  renderReview();
}
function renderTemplatePanel() {
  const suggest = draft.paletteSuggest;
  const target = choices(activeChannel) ?? currentWorks()[0];
  if (!target) return;
  if (!suggest) {
    $('paletteCards').replaceChildren();
    $('paletteStatus').textContent = '正在从商品照取色…';
    void photoPalette().then(palette => {
      persist({ ...draft, paletteSuggest: palette });
      if (openTool === 'template') renderTemplatePanel();
    });
    return;
  }
  const current = draft.artSettings?.[target.id] ?? {};
  $('paletteCards').replaceChildren(...suggest.options.map(option => {
    const card = document.createElement('article');
    card.className = 'palette-card';
    const active = current.palette?.paper === option.paper && current.palette?.ink === option.ink;
    if (active) card.dataset.active = '';
    const preview = art(target, draft.facts, pictureFor(target), {
      ...artOptions(target, draft, true), settings: { ...current, style: '', palette: option },
    });
    const swatches = document.createElement('div');
    swatches.className = 'swatches';
    for (const color of [option.paper, option.ink, option.accent]) {
      const swatch = document.createElement('i');
      swatch.style.background = color;
      swatches.append(swatch);
    }
    const name = document.createElement('strong');
    name.textContent = option.label;
    const apply = document.createElement('button');
    apply.type = 'button';
    apply.className = active ? '' : 'soft';
    apply.textContent = active ? '已应用' : '应用';
    apply.disabled = busy || Boolean(draft.proposal);
    apply.setAttribute('aria-label', `应用${option.label}配色到${choices(activeChannel) ? target.title : '整套'}`);
    apply.addEventListener('click', () => {
      setArtSettings(settings => ({ ...settings, style: '', palette: { paper: option.paper, ink: option.ink, accent: option.accent } }));
      $('paletteStatus').textContent = `已应用「${option.label}」配色，可随时换回原版。`;
    });
    card.append(preview, name, swatches, apply);
    return card;
  }));
  $('paletteStatus').textContent = suggest.ok ? `取自商品照主色 ${suggest.base}，预览为「${target.title}」。`
    : '没能从照片取色，先给你一版高对比配色，应用后仍可修改。';
  for (const button of $('styleCards').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(!current.palette && (current.style ?? '') === button.dataset.style));
    button.disabled = busy || Boolean(draft.proposal);
  }
}
for (const button of $('styleCards').querySelectorAll('button')) button.addEventListener('click', () => {
  if (busy || draft.proposal) return;
  setArtSettings(settings => {
    const next = { ...settings, style: button.dataset.style };
    delete next.palette;
    return next;
  });
});

// 文字：列出每件作品的标题和文案，点一下即可让 AI 改写。
function renderTextPanel() {
  $('textList').replaceChildren(...currentWorks().map(work => {
    const item = document.createElement('li');
    const head = document.createElement('div');
    head.className = 'row';
    const name = document.createElement('small');
    name.textContent = work.title;
    head.append(name);
    const title = document.createElement('strong');
    title.textContent = buffers()[work.id]?.title || artworkTitle(draft, work);
    const body = document.createElement('small');
    body.textContent = buffers()[work.id]?.text ?? draft.edits[work.id]?.text ?? channelLead(draft, work);
    const actions = document.createElement('div');
    actions.className = 'row';
    for (const [kind, label] of [['title', '改写标题'], ['body', '改写文案']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'link-button';
      button.textContent = label;
      button.setAttribute('aria-label', label + '：' + work.title);
      button.disabled = busy || Boolean(draft.proposal);
      button.addEventListener('click', () => {
        openChannel(work.id, false);
        if (mobile.matches) toggleTool(null);
        openRewrite(kind, true);
      });
      actions.append(button);
    }
    item.append(head, title, body, actions);
    return item;
  }));
}

// ———— 选区改写：两种写法并排比较，只替换选中部分，可撤销 ————
let rewriteState = null;
let rewriteUndo = null;
let lastField = 'title';
const rewriteField = kind => $(kind === 'title' ? 'artTitle' : 'copy');

function openRewrite(kind, whole = false) {
  const work = choices(activeChannel);
  if (!work || draft.proposal || busy) return;
  const field = rewriteField(kind);
  let start = whole ? 0 : field.selectionStart ?? 0;
  let end = whole ? field.value.length : field.selectionEnd ?? 0;
  if (start === end) [start, end] = [0, field.value.length];
  if (!field.value) field.value = kind === 'title' ? artworkTitle(draft, work) : channelLead(draft, work);
  if (end === 0) end = field.value.length;
  rewriteState = { kind, start, end, source: field.value.slice(start, end), fieldValue: field.value, channel: activeChannel, mode: '', seed: 0 };
  $('rewriteFloat').hidden = true;
  $('rewriteUndoRow').hidden = true;
  $('rewriteTitle').textContent = kind === 'title' ? '改写标题 · 比较两种写法' : '改写文案 · 比较两种写法';
  $('rewrite').hidden = false;
  renderRewrite();
  $('rewrite').scrollIntoView({ block: 'nearest' });
  $('rewriteOptions').querySelector('button')?.focus({ preventScroll: true });
}
function renderRewrite() {
  const state = rewriteState;
  if (!state) return;
  const work = choices(state.channel);
  const stale = rewriteField(state.kind).value !== state.fieldValue;
  $('rewriteSource').textContent = state.source;
  $('rewriteStale').hidden = !stale;
  $('rewriteStale').textContent = (state.kind === 'title' ? '标题' : '文案') + '已更新，请与当前版本对比后再应用';
  for (const chip of $('rewrite').querySelectorAll('[data-mode]')) chip.setAttribute('aria-pressed', String(chip.dataset.mode === state.mode));
  const candidates = rewriteCandidates({ text: state.source, kind: state.kind, facts: draft.facts, baseId: work.baseId ?? work.id, mode: state.mode, seed: state.seed });
  $('rewriteOptions').replaceChildren(...candidates.map(candidate => {
    const card = document.createElement('article');
    card.className = 'rewrite-option';
    const label = document.createElement('small');
    label.textContent = candidate.label;
    const text = document.createElement('p');
    text.textContent = candidate.text;
    const adopt = document.createElement('button');
    adopt.type = 'button';
    adopt.className = 'primary';
    adopt.textContent = '采用这版';
    adopt.disabled = stale;
    adopt.setAttribute('aria-label', '采用这版：' + candidate.text);
    adopt.addEventListener('click', () => adoptRewrite(candidate.text));
    card.append(label, text, adopt);
    return card;
  }));
  if (!candidates.length) $('rewriteOptions').textContent = '这句暂时想不出更好的写法，可以点「换一批」。';
}
function closeRewrite() {
  rewriteState = null;
  $('rewrite').hidden = true;
  $('rewriteFloat').hidden = true;
}
function adoptRewrite(text) {
  const state = rewriteState;
  if (!state || state.channel !== activeChannel) return;
  const field = rewriteField(state.kind);
  if (field.value !== state.fieldValue) {
    renderRewrite();
    return;
  }
  rewriteUndo = { channel: activeChannel, edit: draft.edits[activeChannel], buffer: buffers()[activeChannel], revision: draft.revision };
  field.value = field.value.slice(0, state.start) + text + field.value.slice(state.end);
  closeRewrite();
  bufferCopy();
  $('editCopy').requestSubmit();
  $('rewriteDone').textContent = `已采用「${text}」`;
  $('rewriteUndoRow').hidden = false;
  $('rewriteUndo').focus({ preventScroll: true });
}
$('rewriteUndo').addEventListener('click', () => {
  const previous = rewriteUndo;
  if (!previous || busy) return;
  const edits = { ...draft.edits };
  const copyBuffers = { ...buffers() };
  if (previous.edit) edits[previous.channel] = previous.edit;
  else delete edits[previous.channel];
  if (previous.buffer) copyBuffers[previous.channel] = previous.buffer;
  else delete copyBuffers[previous.channel];
  rewriteUndo = null;
  persist({ ...draft, edits, copyBuffers, revision: draft.revision + 1 });
  $('rewriteUndoRow').hidden = true;
  renderReview();
  $('detailStatus').textContent = '已撤销改写，恢复原来的写法。';
});
$('closeRewrite').addEventListener('click', () => {
  const kind = rewriteState?.kind ?? 'title';
  closeRewrite();
  rewriteField(kind).focus({ preventScroll: true });
});
for (const chip of $('rewrite').querySelectorAll('[data-mode]')) chip.addEventListener('click', () => {
  const state = rewriteState;
  if (!state) return;
  const field = rewriteField(state.kind);
  if (field.value !== state.fieldValue) Object.assign(state, { start: 0, end: field.value.length, source: field.value, fieldValue: field.value });
  if (chip.dataset.mode === 'again') state.seed += 1;
  else state.mode = state.mode === chip.dataset.mode ? '' : chip.dataset.mode;
  renderRewrite();
});
for (const button of document.querySelectorAll('[data-rewrite]')) button.addEventListener('click', () => openRewrite(button.dataset.rewrite));

function placeFloat(kind) {
  const field = rewriteField(kind);
  const float = $('rewriteFloat');
  if (field.readOnly || field.selectionStart === field.selectionEnd || document.activeElement !== field) {
    float.hidden = true;
    return;
  }
  lastField = kind;
  float.hidden = false;
  float.style.top = Math.max(0, field.offsetTop - float.offsetHeight - 4) + 'px';
  float.style.left = Math.max(0, field.offsetLeft + field.offsetWidth - float.offsetWidth) + 'px';
}
for (const kind of ['title', 'body']) {
  const field = rewriteField(kind);
  for (const type of ['select', 'mouseup', 'keyup']) field.addEventListener(type, () => placeFloat(kind));
  field.addEventListener('blur', () => setTimeout(() => {
    if (document.activeElement !== $('rewriteFloat')) $('rewriteFloat').hidden = true;
  }, 120));
  field.addEventListener('input', () => {
    $('rewriteFloat').hidden = true;
    if (rewriteState?.kind === kind) renderRewrite();
  });
}
$('rewriteFloat').addEventListener('pointerdown', event => event.preventDefault());
$('rewriteFloat').addEventListener('click', () => openRewrite(lastField));

// ———— 渠道适配：5 种尺寸逐个出缩略图，只有标题超长的版本提示缩短 ————
let channelRender = 0;
function shortTitleFor(work, title) {
  return rewriteCandidates({ text: title, kind: 'title', facts: draft.facts, baseId: work.baseId ?? work.id, mode: 'shorter' })
    .map(candidate => candidate.text).find(text => !titleOverflow(text, work.baseId ?? work.id)) ?? [...draft.facts.name].slice(0, titleLimit(work.baseId ?? work.id)).join('');
}
function renderChannelPanel() {
  const number = ++channelRender;
  const removed = draft.removedWorks ?? [];
  const list = channels({ scope: 'all' });
  let overflowCount = 0;
  const rows = list.map(work => {
    const available = (work.id !== 'delivery' || draft.facts.scope !== 'store') && (work.id !== 'poster' || draft.facts.scope !== 'delivery');
    const included = available && !removed.includes(work.id);
    const row = document.createElement('li');
    if (!included) row.dataset.off = '';
    const thumb = document.createElement('div');
    thumb.className = 'channel-thumb';
    const info = document.createElement('div');
    info.className = 'channel-info';
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = included;
    box.disabled = !available || busy || Boolean(draft.proposal);
    box.addEventListener('change', () => toggleChannel(work.id, box.checked));
    label.append(box, work.title);
    const size = document.createElement('small');
    size.textContent = available ? `${work.width} × ${work.height}` : work.id === 'delivery' ? '仅限堂食，不做外卖图' : '仅限外卖，不做柜台海报';
    info.append(label, size);
    row.append(thumb, info);
    const title = buffers()[work.id]?.title || artworkTitle(draft, work);
    if (included && titleOverflow(title, work.id)) {
      overflowCount++;
      const badge = document.createElement('span');
      badge.className = 'overflow-badge';
      badge.textContent = `标题超出 · ${[...title].length}/${titleLimit(work.id)} 字`;
      info.append(badge);
      const fix = document.createElement('div');
      fix.className = 'channel-fix';
      const shorten = document.createElement('button');
      shorten.type = 'button';
      shorten.textContent = 'AI 缩短标题';
      shorten.addEventListener('click', () => {
        const candidate = shortTitleFor(work, title);
        const text = document.createElement('span');
        text.textContent = '建议：' + candidate;
        const apply = document.createElement('button');
        apply.type = 'button';
        apply.className = 'primary';
        apply.textContent = '应用';
        apply.addEventListener('click', () => {
          if (busy || draft.proposal) return;
          const body = buffers()[work.id]?.text ?? draft.edits[work.id]?.text ?? channelLead(draft, work);
          const copyBuffers = { ...buffers() };
          delete copyBuffers[work.id];
          persist({ ...editCopy(draft, work.id, body, candidate), copyBuffers });
          renderReview();
          $('channelStatus').textContent = `${work.title}标题已缩短为「${candidate}」。`;
        });
        fix.replaceChildren(text, apply);
        apply.focus();
      });
      fix.append(shorten);
      row.append(fix);
    }
    if (included) setTimeout(() => {
      if (number !== channelRender) return;
      thumb.replaceChildren(art(work, draft.facts, pictureFor(work), artOptions(work, draft, true)));
    }, 80 * (list.indexOf(work) + 1));
    return row;
  });
  $('channelPanel').replaceChildren(...rows);
  const count = currentWorks().filter(work => !work.baseId || work.baseId === work.id).length;
  $('channelStatus').textContent = `已适配 ${count} 个尺寸` + (overflowCount ? `，${overflowCount} 个标题超出` : '，标题长度都合适') + '。';
}
function toggleChannel(id, on) {
  if (busy || draft.proposal) return;
  const removed = (draft.removedWorks ?? []).filter(item => item !== id);
  if (!on) {
    if (currentWorks().length <= 1) {
      $('channelStatus').textContent = '至少保留一个渠道。';
      renderChannelPanel();
      return;
    }
    removed.push(id);
  }
  if (activeChannel === id && !on) activeChannel = null;
  persist({ ...draft, removedWorks: removed, revision: draft.revision + 1, focusedWork: activeChannel });
  renderReview();
}

// ———— AI 生成面板：换语气重新出候选，确认「应用到整套」后才改画布 ————
let regenTone = null;
let regenCandidate = null;
for (const chip of $('regenForm').querySelectorAll('[data-tone]')) chip.addEventListener('click', () => {
  regenTone = regenTone === chip.dataset.tone ? null : chip.dataset.tone;
  for (const other of $('regenForm').querySelectorAll('[data-tone]')) other.setAttribute('aria-pressed', String(other.dataset.tone === regenTone));
});
$('regenForm').addEventListener('submit', event => {
  event.preventDefault();
  if (busy || draft.stage !== 'review') return;
  const text = $('regenPrompt').value.trim();
  const parsed = parseInstruction(text);
  const tone = regenTone ?? (text && tones[parsed.tone]?.words.test(text) ? parsed.tone : draft.plan?.tone ?? 'fresh');
  const generated = toneCopy(draft.facts, tone, draft.branding);
  regenCandidate = { generated, tone, channels: parsed.channels };
  $('regenTone').textContent = tones[tone].label + (parsed.channels.length ? ' · 仅' + parsed.channels.map(id => channelNames[id]).join('、') : '');
  const preview = { ...draft, generated };
  $('regenList').replaceChildren(...currentWorks().filter(work => !parsed.channels.length || parsed.channels.includes(work.baseId ?? work.id)).map(work => {
    const item = document.createElement('li');
    const label = document.createElement('small');
    label.textContent = work.title + (draft.edits[work.id] ? ' · 已手改，不会覆盖' : '');
    const title = document.createElement('strong');
    title.textContent = artworkTitle({ ...preview, edits: {} }, work);
    const body = document.createElement('span');
    body.textContent = channelLead(preview, work);
    item.append(label, title, body);
    return item;
  }));
  $('regenPreview').hidden = false;
  $('regenStatus').textContent = '候选只在这里预览，点「应用到整套」才会改画布。';
});
$('regenApply').addEventListener('click', () => {
  if (!regenCandidate || busy || draft.proposal) return;
  const { generated, tone, channels: wanted } = regenCandidate;
  const availableIds = channels(draft.facts).map(c => c.id);
  const usable = wanted.filter(id => availableIds.includes(id));
  const removedWorks = usable.length ? availableIds.filter(id => !usable.includes(id)) : draft.removedWorks;
  persist({ ...draft, generated, copySource: 'template', plan: { ...draft.plan, tone, channels: usable.length ? usable : draft.plan?.channels ?? [] }, removedWorks, choices: {}, revision: draft.revision + 1 });
  regenCandidate = null;
  $('regenPreview').hidden = true;
  renderReview();
  $('regenStatus').textContent = `已应用「${tones[tone].label}」文案到整套，手改过的文案保持不变。`;
});
$('regenDismiss').addEventListener('click', () => {
  regenCandidate = null;
  $('regenPreview').hidden = true;
  $('regenStatus').textContent = '';
});

$('resumeFirstDraft').addEventListener('click', () => {
  persist({ ...draft, stage: 'facts' });
  show('facts');
});

$('back').addEventListener('click', () => {
  persist({ ...draft, stage: 'intake' });
  show('intake');
});

function renderFacts() {
  const { facts, extractionReason } = draft;
  const ask = draft.ambiguous?.day ? ['day', '活动从哪天开始？'] : draft.ambiguous?.price ? ['price', '这款实际卖多少钱？']
    : firstQuestion(facts) ?? [null, '核对商品信息'];
  $('factsTitle').textContent = ask[1];
  $('factsTitle').dataset.field = ask[0] ?? '';
  const branding = normalizeBrand(draft.branding);
  $('brand').value = branding.brand;
  $('selling').value = branding.selling;
  $('offer').value = branding.offer;
  const opt = $('factsForm').querySelector('.optional-facts');
  if (opt && (branding.brand || branding.selling || branding.offer || offerResolutionPending(draft.offerInfo))) opt.open = true;
  if ($('offerHint')) $('offerHint').textContent = offerResolutionPending(draft.offerInfo) ? (draft.offerInfo.reviewReason || '') : '';
  $('name').value = facts.name;
  $('price').value = facts.price == null ? '' : money(facts.price).slice(1);
  $('day').value = facts.day;
  for (const radio of $('factsForm').querySelectorAll('input[type=radio]')) radio.checked = facts.scope === radio.value;
  const poster = channels(draft.facts).find(item => item.id === 'poster');
  $('firstDraft').replaceChildren(art(poster, normalizeFacts(), $('photoPreview'), {
    thumbnail: true, title: '今日新品', provisional: true, settings: { style: 'editorial', cover: true },
  }));
  $('extractionSource').textContent = draft.ambiguous?.day ? '这句话里出现了多个日期。请填写开始日期，可写成「11月28日起至12月5日」。'
    : draft.ambiguous?.price ? '这句话里出现了多个价格，请填写实际售价。'
    : extractionReason ?? '已从你的描述里识别出下面的信息，补齐后 AI 继续生成。';
  updateFactHints();
}

function updateFactHints() {
  for (const [id, value] of Object.entries(draft.facts)) {
    $('source-' + id).textContent = !value ? '待补充' : draft.extracted?.[id] !== value ? '商户填写'
      : 'AI 从你的描述识别';
  }
  $('factPlan').textContent = draft.facts.scope
    ? channels(draft.facts).map(c => c.title).join('、') + (draft.facts.scope === 'store' ? '。仅限堂食，跳过外卖主图。' : '。')
    : '确认销售范围后确定渠道。';
}

function readFacts() {
  return normalizeFacts({
    name: $('name').value, price: Math.round(Number($('price').value) * 100),
    day: $('day').value, scope: formScope(),
  });
}

$('factsForm').addEventListener('input', event => {
  event.target.setCustomValidity?.('');
  persist({ ...draft, facts: readFacts(), branding: normalizeBrand({ brand: $('brand').value, selling: $('selling').value, offer: $('offer').value }) });
});
$('factsForm').addEventListener('change', updateFactHints);

$('factsForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  const facts = readFacts();
  const missing = Object.keys(fields).find(id => !facts[id]);
  if (missing) {
    const field = missing === 'scope' ? $('factsForm').querySelector('input[type=radio]') : $(missing);
    field.setCustomValidity(missing === 'price' ? '请输入 0.01 至 9999.99 元。' : '请补充' + fields[missing] + '。');
    field.reportValidity();
    return;
  }
  const branding = normalizeBrand({ brand: $('brand').value, selling: $('selling').value, offer: $('offer').value });
  let nextOfferInfo = draft.offerInfo ?? null;
  let pendingOffer = [];
  if (offerResolutionPending(draft.offerInfo)) {
    const res = validateOfferResolution(draft.offerInfo, branding.offer, { pickedChoice: branding.offer !== normalizeBrand(draft.branding).offer });
    if (res.ok) nextOfferInfo = res.offerInfo;
    else pendingOffer = ['offer'];
  }
  persist({ ...draft, branding, offerInfo: nextOfferInfo, ambiguous: null });
  await runPipeline(facts, draft.plan ?? { channels: [], tone: 'fresh' }, pendingOffer, { template: event.submitter?.id === 'template' });
});

// 写文案：本机大模型可用时先试（限时），否则用本地模板文案并如实标注「模板文案」，结果一律经过事实校验。
let failOnce = new URLSearchParams(location.search).has('aiFail');
async function compose(facts, branding, tone = draft.plan?.tone ?? 'fresh', deadline = 6000) {
  if (failOnce) {
    failOnce = false;
    throw new Error('AI 文案暂不可用');
  }
  const local = toneCopy(facts, tone, branding);
  if (!modelReady) return { generated: local, source: 'template' };
  try {
    const result = await request('compose', { facts, branding }, deadline);
    const generated = { ...local, ...(result.generated ?? {}) };
    return { generated, source: Object.keys(result.generated ?? {}).length ? 'model' : 'template' };
  } catch {
    return { generated: local, source: 'template', reason: '本机大模型超时，已改用模板文案' };
  }
}

$('editProduct').addEventListener('click', () => {
  const { name, price, day, scope } = draft.facts;
  const { brand, selling, offer } = normalizeBrand(draft.branding);
  $('editName').value = name;
  $('editPrice').value = money(price).slice(1);
  $('editDay').value = day;
  $('editScope').value = scope;
  $('editBrand').value = brand;
  $('editSelling').value = selling;
  $('editOffer').value = offer;
  if ($('editOfferHint')) $('editOfferHint').textContent = offerResolutionPending(draft.offerInfo) ? (draft.offerInfo.reviewReason || '') : '';
  $('productError').textContent = '';
  $('productDialog').showModal();
});
$('cancelProduct').addEventListener('click', () => $('productDialog').close());
$('productForm').addEventListener('submit', event => {
  event.preventDefault();
  const facts = normalizeFacts({ name: $('editName').value, price: Math.round(Number($('editPrice').value) * 100),
    day: $('editDay').value, scope: $('editScope').value });
  if (Object.values(facts).some(value => !value)) {
    $('productError').textContent = '请填写商品名、上新时间和 0.01 至 9999.99 元范围内的售价。';
    return;
  }
  const branding = normalizeBrand({ brand: $('editBrand').value, selling: $('editSelling').value, offer: $('editOffer').value });
  const patch = Object.fromEntries(Object.entries(facts).filter(([id, value]) => value !== draft.facts[id]));
  const brandChanged = Object.entries(branding).some(([id, value]) => value !== normalizeBrand(draft.branding)[id]);
  const offerEdited = branding.offer !== normalizeBrand(draft.branding).offer;
  const offerPending = offerResolutionPending(draft.offerInfo);
  let resolvedOfferInfo = draft.offerInfo ?? null;
  let keepOfferUnconfirmed = false;
  if (offerPending) {
    if (offerEdited) {
      const check = validateOfferResolution(draft.offerInfo, branding.offer, { pickedChoice: true });
      if (!check.ok) {
        $('productError').textContent = check.reason;
        $('editOffer').focus();
        return;
      }
      resolvedOfferInfo = check.offerInfo;
    } else if (!Object.keys(patch).length && !brandChanged) {
      $('productError').textContent = draft.offerInfo.reviewReason || '促销尚有未覆盖条件，请补入「已确认促销」或回到核对页处理。';
      $('editOffer').focus();
      return;
    } else {
      keepOfferUnconfirmed = true;
    }
  } else if (draft.offerInfo) {
    resolvedOfferInfo = {
      ...draft.offerInfo,
      offer: branding.offer,
      resolved: true,
      ambiguous: false,
      unparsed: [],
      negated: offerEdited ? (draft.offerInfo.negated ?? []).filter(d => !branding.offer.includes(d)) : (draft.offerInfo.negated ?? []),
      limits: branding.offer ? (draft.offerInfo.limits ?? []).filter(l => branding.offer.includes(l)) : [],
      requiredTerms: branding.offer ? (draft.offerInfo.requiredTerms ?? []).filter(t => branding.offer.includes(t)) : [],
      confirmedOffer: branding.offer,
    };
  }
  $('productDialog').close();
  if (!Object.keys(patch).length && !brandChanged) {
    if (unconfirmed().length) {
      persist({ ...draft, unconfirmed: keepOfferUnconfirmed ? ['offer'] : [] });
      renderReview();
      notice('售价、日期和范围已确认，可以导出了。');
    }
    return;
  }
  const updated = Object.keys(patch).length ? applyFacts(draft, patch) : { ...draft, revision: draft.revision + 1 };
  const rebuilt = (brandChanged || patch.name || patch.scope || !Object.keys(updated.generated ?? {}).length)
    ? toneCopy(updated.facts, draft.plan?.tone ?? 'fresh', branding)
    : updated.generated;
  persist({ ...updated, branding, offerInfo: resolvedOfferInfo, proposal: null, unconfirmed: keepOfferUnconfirmed ? ['offer'] : [], previousFacts: Object.keys(patch).length ? draft.facts : draft.previousFacts,
    generated: rebuilt, copySource: (brandChanged || patch.name || patch.scope) ? 'template' : (draft.copySource ?? 'template'),
    copyReason: brandChanged || patch.name || patch.scope ? '已按新资料更新模板文案' : draft.copyReason });
  renderReview();
  notice(keepOfferUnconfirmed ? '商品资料已更新；促销未覆盖内容仍需在核对页处理。' : '商品资料已更新，整套文案已同步刷新。');
});
$('writeCopy').addEventListener('click', () => openTool === 'ai' ? $('regenPrompt').focus() : toggleTool('ai'));

// ———— 换背景：合成结果存进草稿（商品透明图 + 背景），按渠道照片框比例现场合成 ————
let scenePic = null;
let sceneTools = null;
const sceneHistory = [];
const sceneApplies = channel => Boolean(scenePic && draft.scene && channel?.id !== 'source'
  && (draft.scene.applyTo === 'all' || draft.scene.applyTo?.includes(channel.id)));
const pictureFor = channel => sceneApplies(channel) ? scenePic : $('photoPreview');
function sceneNote(selected) {
  const used = selected.filter(sceneApplies);
  if (!used.length) return '';
  const label = draft.scene.label || '场景背景';
  const rest = used.length < selected.length ? '其余使用商户商品照本地排版。' : '';
  return `${used.map(c => c.title).join('、')}已换背景（${label}），商品为原片抠图合成。${rest}`;
}
const bitmap = blob => blob ? createImageBitmap(blob) : null;
async function rebuildScenePicture() {
  const scene = draft.scene;
  if (!scene) { scenePic = null; return; }
  try {
    const [{ scenePicture }, product, background] = await Promise.all([
      import('./scenes.mjs?v=202612043'), bitmap(scene.product), bitmap(scene.background),
    ]);
    if (draft.scene !== scene) return;
    scenePic = scenePicture(scene.state, { product, background });
  } catch {
    scenePic = null;
  }
}
async function setScene(next, message) {
  sceneHistory.push(draft.scene ?? null);
  if (sceneHistory.length > 12) sceneHistory.shift();
  persist({ ...draft, scene: next });
  await rebuildScenePicture();
  lastPreview = null;
  renderReview();
  sceneTools?.sync();
  if (message) notice(message);
}
async function undoScene() {
  if (!sceneHistory.length) return;
  persist({ ...draft, scene: sceneHistory.pop() });
  await rebuildScenePicture();
  lastPreview = null;
  renderReview();
  sceneTools?.sync();
  notice('已撤销上一步换背景。');
}
function focusedWork() {
  const id = activeChannel ?? lastChannel;
  return id && id !== 'source' ? choices(id) : null;
}
async function openScenePanel() {
  if (!draft.photo) {
    $('cutoutStatus').textContent = '先上传商品照，才能抠出商品换背景。';
    return;
  }
  if (!sceneTools) {
    $('cutoutStatus').textContent = '正在打开换背景工具…';
    try {
      const { mountScenePanel } = await import('./scene-panel.mjs?v=202612043');
      sceneTools = mountScenePanel({
        $, notice, reducedMotion,
        photo: () => $('photoPreview'),
        draft: () => draft,
        focusedWork,
        isOpen: () => openTool === 'scene',
        apply: setScene,
        undo: undoScene,
        canUndo: () => sceneHistory.length > 0,
        fitCanvas: () => canvas.fitIfAutomatic(),
      });
    } catch {
      $('cutoutStatus').textContent = '换背景工具加载失败，请刷新后重试。';
      return;
    }
  }
  if (openTool === 'scene') sceneTools.open();
}

// ———— 豆包 Seedream 在线生图：经 Cloudflare 云接口；探测失败就明确说明，绝不停在等待态————
// 后台任务（Worker 启用 GENERATOR 时）：提交即拿到请求编号并存在本机，刷新/重开后凭编号找回，
// 运行中继续等、已完成直接取图、失败说清原因，服务端按编号去重，不会重复扣次。
let cloud = { ok: false, pending: true };
let sceneStyle = sceneStyles[0].id;
let sceneJob = null;     // { controller, requestId, detached, label }
let sceneResult = null;
let sceneAlert = null;   // { tone, title, text, retry: { kind:'probe'|'resume'|'new', label, requestId?, style?, sceneLabel? } }
const SCENE_STEPS = { queued: '排队中，马上开始', scene: '豆包正在绘制', settling: '正在保存成图', done: '正在取回成图' };
function renderSceneStyles() {
  for (const group of document.querySelectorAll('[data-style-group]')) group.replaceChildren(...sceneStyles.map(style => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = style.label;
    chip.setAttribute('aria-pressed', String(style.id === sceneStyle));
    chip.addEventListener('click', () => { sceneStyle = style.id; renderSceneStyles(); });
    return chip;
  }));
}
renderSceneStyles();
function quotaText() {
  if (cloud.pending) return cloud.retrying ? '正在重新检测…' : '正在连接豆包…';
  if (!cloud.ok) return cloud.configured === false ? '在线生图暂未配置 · 本地场景照常' : '在线生图不可用 · 本地场景照常';
  return cloud.unlimited ? '已解锁 · 不限次数' : `今日还可生成 ${cloud.remaining ?? 0} 次`;
}
function renderSceneAlert() {
  const box = $('aiSceneAlert');
  box.hidden = !sceneAlert;
  if (!sceneAlert) return;
  box.dataset.tone = sceneAlert.tone;
  $('aiSceneAlertTitle').textContent = sceneAlert.title;
  $('aiSceneAlertText').textContent = sceneAlert.text;
  $('aiSceneRetry').hidden = !sceneAlert.retry;
  $('aiSceneRetry').textContent = sceneAlert.retry?.label ?? '';
}
// 首页「取回」横幅正在进行的取回任务；renderCloud 会读取，故先声明。
let recoverJob = null;
function renderCloud() {
  const status = $('cloudStatus');
  // 首页「取回」横幅在等结果时也算生图进行中（取回成功、拿到图片后才算结束）。
  const recovering = Boolean(recoverJob && !recoverJob.blob);
  const running = Boolean(sceneJob) || recovering;
  const runningLabel = sceneJob?.label ?? recoverJob?.pending.label ?? '豆包';
  status.hidden = false;
  // 云生图进行中优先显示「生图中…」：与左侧「本机文案生成中」分开，且不再停在绿底「剩 N 次」。
  status.dataset.state = running ? 'running' : cloud.pending ? 'busy' : cloud.ok ? 'ok' : 'down';
  // 顶栏只放短胶囊；为什么不可用、经哪条线路，点开胶囊在弹层里看。
  $('cloudText').textContent = running ? '生图中…' : cloud.pending ? '生图 · 检测中' : cloud.ok ? `生图 · ${cloud.unlimited ? '已解锁' : `剩 ${cloud.remaining ?? 0} 次`}` : '生图不可用';
  $('cloudDetail').textContent = running ? (sceneJob ? `豆包正在生成「${runningLabel}」场景图，进度在「换背景」面板里；刷新或关掉页面回来也会自动找回。` : `正在取回「${runningLabel}」场景图，进度在首页「取回」横幅里，不会重复扣次。`)
    : cloud.pending ? (cloud.retrying ? '正在重新检测云接口…' : '正在检测云接口…') : cloud.ok ? quotaText() : CLOUD_DOWN;
  // 不可用文案本身已写明「需非中国大陆网络」，此时不再叠加 Cloudflare 小标注，弹层里只留一条。
  $('cloudHint').hidden = !cloud.ok && !cloud.pending;
  $('cloudStatus').setAttribute('aria-label', $('cloudText').textContent + '，查看说明');
  $('aiSceneQuota').textContent = quotaText();
  $('aiSceneQuota').dataset.state = status.dataset.state;
  const checking = cloud.pending && (cloud.retrying || sceneStarting);
  const busyCloud = Boolean(sceneJob || checking);
  for (const id of ['aiSceneGo', 'aiSceneFromAi']) {
    $(id).disabled = busyCloud;
    $(id).lastChild.textContent = checking ? '检测中…' : running ? '生成中…' : id === 'aiSceneGo' ? '生成 AI 场景' : '生成场景图';
  }
  $('aiSceneCancel').hidden = !sceneJob;
  $('aiSceneCancel').textContent = sceneJob?.detached ? '停止等待' : '取消生成';
  // 连不上时把原因与退路放进场景卡：离线 / 跨境被拦 / 太慢 / 服务出错，各给「重新检测」与「改用本地场景」。
  if (!cloud.pending && !cloud.ok && !running && (!sceneAlert || sceneAlert.retry?.kind === 'probe')) {
    const reason = networkReason(cloud.configured === false ? 'SERVER_CONFIG' : cloud.code);
    sceneAlert = { tone: 'warn', title: reason.title, text: reason.text, retry: reason.code === 'SERVER_CONFIG' || reason.code === 'ORIGIN_DENIED' ? null : { kind: 'probe', label: '重新检测' } };
  } else if (cloud.ok && sceneAlert?.retry?.kind === 'probe') sceneAlert = null;
  if (running) $('aiSceneAlert').hidden = true;
  else renderSceneAlert();
}
// 生图结果（新生成或取回）带回的余量写回顶栏状态；没带余量时保持原值。
function syncQuota(result) {
  if (result.remaining !== undefined || result.unlimited) cloud = { ...cloud, ok: true, pending: false, remaining: result.remaining ?? cloud.remaining, unlimited: Boolean(result.unlimited) };
}
// 同一时刻只跑一次探测；生成前若探测还没出结果，就等这次结果（≤4.5 秒），不发注定挂起的请求。
let cloudProbe = null;
function probeCloud(retrying = false) {
  if (cloudProbe && !retrying) return cloudProbe;
  cloud = { ...cloud, pending: true, retrying };
  renderCloud();
  const probe = cloudProbe = (async () => {
    const result = await cloudStatus();
    if (cloudProbe !== probe) return;
    cloud = { ...result, pending: false };
    cloudProbe = null;
    renderCloud();
  })();
  return probe;
}
// 当前这份草稿正在看的任务才可以写界面；切走的草稿（或已被放下的任务）一律静默。
const sceneLive = job => sceneJob === job && !job.dropped && job.productId === draft.productId;
function sceneStage(id, state, detail = '') {
  const item = $('aiSceneStages').querySelector(`[data-step="${id}"]`);
  item.dataset.state = state;
  item.querySelector('small').textContent = detail;
}
// 进度：服务端给已用时长，本地每秒平滑推进；超出常见耗时后改说「比平时慢」，从不假装完成。
function sceneMeter(job, clientLimit = WAIT_LIMIT) {
  const detached = job.detached;
  let base = 0, at = performance.now(), step = 'queued', reconnecting = false, serverLimit = Infinity;
  const paint = () => {
    if (!sceneLive(job)) return;
    const elapsed = base + (performance.now() - at);
    // 「最多再等」按本次真正的上限算：客户端等待上限与服务端判定中断的时限取较小者。
    const progress = sceneProgress(elapsed, EXPECTED_MS, Math.min(clientLimit, serverLimit));
    $('aiSceneBar').value = progress.value;
    $('aiSceneProgress').dataset.slow = String(progress.slow);
    $('aiSceneProgressLabel').textContent = reconnecting ? '网络不稳，正在重连…' : SCENE_STEPS[step] ?? SCENE_STEPS.scene;
    $('aiSceneEta').textContent = progress.text;
    sceneStage('generate', 'active', `${progress.seconds} 秒`);
  };
  $('aiSceneProgress').hidden = false;
  $('aiSceneSafe').textContent = detached ? '可以刷新或关掉页面，回来后会自动找回，不会重复扣次。' : '请勿刷新，约 1–2 分钟。';
  paint();
  const timer = setInterval(paint, 1000);
  return {
    update(info) {
      reconnecting = Boolean(info.reconnecting);
      if (info.stage) step = info.stage;
      if (Number.isFinite(info.limit) && info.limit > 0) serverLimit = info.limit;
      if (Number.isFinite(info.elapsed)) { base = info.elapsed; at = performance.now(); }
      paint();
    },
    detach() { if (sceneLive(job)) $('aiSceneSafe').textContent = '可以刷新或关掉页面，回来后会自动找回，不会重复扣次。'; },
    stop() { clearInterval(timer); if (!job.dropped) $('aiSceneProgress').hidden = true; },
  };
}
function showSceneResult(result, label, resumed = false) {
  sceneStage('generate', 'done');
  sceneStage('fetch', 'done');
  sceneStage('done', 'done', resumed ? '已找回' : `共 ${result.seconds} 秒`);
  sceneResult = { blob: result.blob, label, requestId: result.requestId, productId: draft.productId };
  URL.revokeObjectURL($('aiSceneImage').src);
  $('aiSceneImage').src = URL.createObjectURL(result.blob);
  $('aiSceneResult').hidden = false;
  syncQuota(result);
  const quota = result.unlimited ? '' : result.remaining == null ? '' : `今日还可生成 ${result.remaining} 次。`;
  $('aiSceneStatus').textContent = resumed
    ? `已找回上次的「${label}」场景图，没有重复扣次。${quota}`
    : `豆包已生成「${label}」场景图，用时 ${result.seconds} 秒。${quota}`;
}
// 失败时按原因给出明确提示与下一步：可续等的保留编号，已定论的清掉编号、允许重新生成。
function sceneFailure(error, job) {
  for (const item of $('aiSceneStages').children) if (item.dataset.state === 'active') sceneStage(item.dataset.step, 'failed', '未完成');
  const requestId = error.requestId ?? job.requestId;
  // 后台任务、或旧式长连接等超时：服务端可能仍在跑，保留编号以便续等找回。
  const keep = (job.detached || error.code === 'TIMEOUT') && !error.final && ['ABORTED', 'TIMEOUT', 'WAIT_LOST', 'NETWORK', 'SERVER_UNAVAILABLE', 'MODEL_FAILED', 'IMAGE_UNAVAILABLE'].includes(error.code);
  const message = error.message || cloudMessage('MODEL_FAILED');
  const resume = { kind: 'resume', requestId, style: job.style, sceneLabel: job.label };
  if (!keep) clearPendingScene(requestId);
  if (error.code === 'QUOTA_EXCEEDED') { cloud = { ...cloud, remaining: 0 }; $('unlockRow').hidden = false; }
  if (keep && error.code === 'ABORTED') {
    sceneAlert = { tone: 'info', title: '已停止等待', text: '豆包仍在后台生成，成功后才会扣次，结果不会丢。点「继续等待」找回结果，刷新或重新打开页面也会自动找回。', retry: { ...resume, label: '继续等待' } };
  } else if (error.code === 'ABORTED') {
    sceneAlert = null;
  } else if (keep && error.code === 'TIMEOUT') {
    sceneAlert = { tone: 'warn', title: '等待超时（超过 3 分钟）', text: cloudMessage('TIMEOUT'), retry: { ...resume, label: '重试' } };
  } else if (keep) {
    sceneAlert = { tone: 'warn', title: '暂时查不到进度', text: cloudMessage('WAIT_LOST'), retry: { ...resume, label: '继续等待' } };
  } else if (error.code === 'TIMEOUT') {
    sceneAlert = { tone: 'warn', title: '等待超时', text: message, retry: { kind: 'new', label: '重试' } };
  } else if (error.code === 'NETWORK') {
    cloud = { ok: false, pending: false, code: 'NETWORK' };
    const reason = networkReason('NETWORK');
    sceneAlert = { tone: 'warn', title: reason.title, text: reason.text, retry: { kind: 'probe', label: '重新检测' } };
  } else {
    sceneAlert = { code: error.code, tone: 'error', title: error.code === 'GENERATION_MISSING' ? '找不到上次的生成任务' : '这次没有生成成功', text: message, retry: error.code === 'QUOTA_EXCEEDED' ? null : { kind: 'new', label: '重新生成' } };
  }
  $('aiSceneStatus').textContent = error.code === 'ABORTED' ? message : `${sceneAlert?.title ?? message}。上方 6 个本地场景可直接使用。`;
}
// 返回是否拿到成图。
async function watchScene(job, run, { limit } = {}) {
  sceneJob = job;
  sceneAlert = null;
  $('unlockRow').hidden = true;
  $('aiSceneResult').hidden = true;
  $('aiSceneStages').hidden = false;
  renderCloud();
  const meter = sceneMeter(job, limit);
  try {
    const result = await run(meter);
    // 期间切到了别的商品：成图不写进当前界面，只记下「已完成」，回到原商品时再取回。
    if (!sceneLive(job)) {
      savePendingScene({ requestId: result.requestId, productId: job.productId, style: job.style, label: job.label, detached: true, phase: 'done', savedAt: job.savedAt });
      return false;
    }
    showSceneResult(result, job.label, job.resumed);
    if (job.detached) savePendingScene({ requestId: result.requestId, productId: job.productId, style: job.style, label: job.label, detached: true, phase: 'done', savedAt: job.savedAt });
    else clearPendingScene(result.requestId);
    return true;
  } catch (error) {
    if (!sceneLive(job)) {
      if (error.final) clearPendingScene(error.requestId ?? job.requestId);
      return false;
    }
    sceneFailure(error, job);
    return false;
  } finally {
    meter.stop();
    if (sceneJob === job) sceneJob = null;
    renderCloud();
  }
}
// 切草稿 / 回首页：放下当前任务（后台任务停止前端轮询，本机编号保留，回到原商品时续接），清空场景图界面。
function resetSceneUi() {
  const job = sceneJob;
  if (job) {
    job.dropped = true;
    sceneJob = null;
    if (job.detached || job.resumed) job.controller.abort();
  }
  sceneResult = null;
  sceneAlert = null;
  const image = $('aiSceneImage');
  if (image.src) URL.revokeObjectURL(image.src);
  image.removeAttribute('src');
  $('aiSceneResult').hidden = true;
  for (const item of $('aiSceneStages').children) sceneStage(item.dataset.step, 'pending');
  $('aiSceneStages').hidden = true;
  $('aiSceneProgress').hidden = true;
  $('aiSceneStatus').textContent = '';
  $('unlockRow').hidden = true;
  renderCloud();
}
let sceneStarting = false;
async function runAiScene() {
  if (sceneJob || sceneStarting || (cloud.pending && cloud.retrying)) return;
  if (!draft.photo) { $('aiSceneStatus').textContent = '先上传商品照，豆包会以它为参考生成场景。'; return; }
  if (draft.stage !== 'review') { $('aiSceneStatus').textContent = '先生成一套物料，再做 AI 场景图。'; return; }
  if (cloud.pending) {
    // 首次探测还没出结果：先等它（最多 4.5 秒），连不上就直接给原因和退路，不进入「生成中」。
    sceneStarting = true;
    $('aiSceneStatus').textContent = '正在检测在线生图服务，稍等几秒…';
    renderCloud();
    const productId = draft.productId;
    try { await (cloudProbe ?? probeCloud()); } finally { sceneStarting = false; renderCloud(); }
    if (draft.productId !== productId || sceneJob) return;
    if (!cloud.ok) { $('aiSceneStatus').textContent = `${sceneAlert?.title ?? '连不上在线生图服务'}。上方 6 个本地场景可直接使用。`; return; }
  } else if (!cloud.ok) {
    $('aiSceneStatus').textContent = '正在重新检测云接口连接…';
    for (const id of ['aiSceneGo', 'aiSceneFromAi']) $(id).disabled = true;
    try {
      await probeCloud(true);
    } finally {
      for (const id of ['aiSceneGo', 'aiSceneFromAi']) $(id).disabled = false;
    }
    if (!cloud.ok) { $('aiSceneStatus').textContent = cloud.configured === false ? cloudMessage('SERVER_CONFIG') : cloudMessage('NETWORK'); return; }
  }
  const style = sceneStyles.find(item => item.id === sceneStyle) ?? sceneStyles[0];
  const job = { controller: new AbortController(), requestId: null, detached: false, style: style.id, label: style.label, productId: draft.productId, savedAt: Date.now() };
  for (const item of $('aiSceneStages').children) sceneStage(item.dataset.step, 'pending');
  const facts = draft.facts, branding = draft.branding ?? {}, photo = draft.photo;
  await watchScene(job, async meter => {
    const started = performance.now();
    sceneStage('prepare', 'active');
    $('aiSceneStatus').textContent = `正在用「${style.label}」风格生成。`;
    const image = `data:${photo.type || 'image/jpeg'};base64,${await base64Photo(photo)}`;
    if (job.dropped) throw Object.assign(new Error('ABORTED'), { code: 'ABORTED' });
    sceneStage('prepare', 'done', `${Math.round((performance.now() - started) / 100) / 10} 秒`);
    return generateScene(facts, branding, image, style.style, {
      signal: job.controller.signal,
      onAccepted(requestId, detached) {
        job.requestId = requestId;
        job.detached = detached;
        // 提交前就记下编号：上传途中刷新也能凭编号确认「没提交 / 已在跑」。
        savePendingScene({ requestId, productId: job.productId, style: job.style, label: job.label, detached, phase: 'running', savedAt: job.savedAt });
        // 已切走的草稿：后台任务停止前端轮询（编号已存好，回到原商品再续接）。
        if (job.dropped) { if (detached) job.controller.abort(); return; }
        if (detached) { meter.detach(); renderCloud(); $('aiSceneStatus').textContent = `豆包正在后台生成「${style.label}」，可以离开或刷新页面。`; }
      },
      onUpdate: info => meter.update(info),
      onStage(stage) {
        if (!sceneLive(job)) return;
        if (stage === 'fetch') { sceneStage('generate', 'done'); sceneStage('fetch', 'active'); }
        if (stage === 'done') sceneStage('fetch', 'done');
      },
    });
  });
}
// 找回一个已提交的任务。limit 为本次最多再等多久（服务端已用时长计）。
// retrying：超时后点「重试」续等，文案说「继续等待」，不再提刷新。
async function followScene(pending, { limit, retrying = false } = {}) {
  if (sceneJob || pending.productId !== draft.productId) return false;
  const job = { controller: new AbortController(), requestId: pending.requestId, detached: true, resumed: true, style: pending.style, label: pending.label || '豆包', productId: pending.productId, savedAt: pending.savedAt };
  sceneStage('prepare', 'done', '已提交');
  for (const step of ['generate', 'fetch', 'done']) sceneStage(step, 'pending');
  $('aiSceneStatus').textContent = retrying ? `正在继续等待「${job.label}」的生成结果…`
    : pending.phase === 'done' ? `正在取回上次生成的「${job.label}」场景图…` : `正在找回上次的「${job.label}」生成任务…`;
  return watchScene(job, meter => resumeScene(pending.requestId, {
    signal: job.controller.signal, limit,
    onUpdate: info => meter.update(info),
    onStage(stage) {
      if (!sceneLive(job)) return;
      if (stage === 'fetch') { sceneStage('generate', 'done'); sceneStage('fetch', 'active'); }
    },
  }), { limit });
}
// 关页重开 / 回首页：本机草稿库里有这次生图对应的商品、且已在审阅阶段，才能整份恢复后续接。
async function pendingSceneDraft(pending = loadPendingScene()) {
  if (!pending || !db) return null;
  const match = sceneDraft(await listDrafts(db).catch(() => []), pending);
  return match && continueStage(match.draft) === 'review' ? match : null;
}
// 首页「取回」横幅：有未过期的生图编号就一定露出，绝不静默丢掉（recoverJob 声明在 renderCloud 之前）。
function dropRecover() {
  if (!recoverJob) return;
  recoverJob.controller.abort();
  const image = $('sceneRecoverImage');
  if (image.src) URL.revokeObjectURL(image.src);
  image.removeAttribute('src');
  $('sceneRecoverResult').hidden = true;
  recoverJob = null;
  renderCloud();
}
async function renderSceneRecover() {
  const box = $('sceneRecover');
  const pending = loadPendingScene();
  if (!pending || sceneJob) { if (!recoverJob) box.hidden = true; return; }
  if (recoverJob?.pending.requestId === pending.requestId) { box.hidden = false; return; }
  const match = await pendingSceneDraft(pending);
  if (document.body.dataset.stage !== 'intake' || recoverJob) return;
  const title = match ? draftSummary(match.draft).title : '';
  $('sceneRecoverText').textContent = `「${pending.label || '豆包'}」风格${title ? ` · ${title}` : ''} · ${pending.phase === 'done' ? '已生成，还没取回' : '可能仍在生成'}。`
    + (match ? '点「取回」打开对应草稿并接着等结果，不会重复扣次。' : '本机找不到对应草稿，点「取回」单独取图，可保存或用作商品照，不会重复扣次。');
  $('sceneRecoverGo').disabled = false;
  $('sceneRecoverGo').hidden = false;
  $('sceneRecoverResult').hidden = true;
  box.hidden = false;
}
$('sceneRecoverGo').addEventListener('click', async () => {
  const pending = loadPendingScene();
  if (!pending || recoverJob || busy) { void renderSceneRecover(); return; }
  const match = await pendingSceneDraft(pending);
  if (match) { $('sceneRecover').hidden = true; await resumeDraft(match.key, match.draft); return; }
  const job = recoverJob = { controller: new AbortController(), pending, blob: null };
  const text = $('sceneRecoverText');
  $('sceneRecoverGo').disabled = true;
  renderCloud();
  text.textContent = `正在取回「${pending.label || '豆包'}」场景图…`;
  try {
    const result = await resumeScene(pending.requestId, {
      signal: job.controller.signal, limit: 300_000,
      onUpdate(info) {
        if (recoverJob !== job) return;
        text.textContent = info.reconnecting ? '网络不稳，正在重连…' : `豆包仍在生成 · ${sceneProgress(info.elapsed ?? 0, EXPECTED_MS, Math.min(300_000, info.limit || Infinity)).text}`;
      },
    });
    if (recoverJob !== job) return;
    job.blob = result.blob;
    savePendingScene({ ...pending, phase: 'done' });
    // 取回不扣次，但服务端会带回当前余量：顶栏立刻同步，不必等刷新。
    syncQuota(result);
    $('sceneRecoverGo').hidden = true;
    renderCloud();
    $('sceneRecoverImage').src = URL.createObjectURL(result.blob);
    $('sceneRecoverResult').hidden = false;
    text.textContent = `已取回「${pending.label || '豆包'}」场景图，没有重复扣次。保存到本机，或用作新商品的照片。`;
  } catch (error) {
    if (recoverJob !== job) return;
    recoverJob = null;
    renderCloud();
    if (error.final) clearPendingScene(pending.requestId);
    $('sceneRecoverGo').disabled = Boolean(error.final);
    text.textContent = error.code === 'ABORTED' ? '已停止取回。' : cloudMessage(error.code, error.message);
    if (error.final) $('sceneRecoverGo').hidden = true;
  }
});
$('sceneRecoverDrop').addEventListener('click', () => {
  const pending = loadPendingScene();
  dropRecover();
  if (pending) clearPendingScene(pending.requestId);
  $('sceneRecover').hidden = true;
  $('sceneRecoverGo').hidden = false;
});
$('sceneRecoverSave').addEventListener('click', () => {
  if (recoverJob?.blob) saveBlob(recoverJob.blob, `CafeBrief_场景图_${recoverJob.pending.label || '豆包'}.png`);
});
$('sceneRecoverUse').addEventListener('click', async () => {
  const job = recoverJob;
  if (!job?.blob || busy) return;
  const file = new File([job.blob], `场景图_${job.pending.label || '豆包'}.png`, { type: job.blob.type || 'image/png' });
  clearPendingScene(job.pending.requestId);
  dropRecover();
  $('sceneRecover').hidden = true;
  await submitPhoto(file);
});
// 刷新/重开后：同一份草稿、已在审阅阶段，才自动找回；打开换背景面板但不抢焦点。
function resumePendingScene() {
  const pending = loadPendingScene();
  if (!pending || sceneJob) return;
  if (pending.productId !== draft.productId || draft.stage !== 'review') return;
  if (openTool !== 'scene') { openTool = 'scene'; renderTool(); }
  void followScene(pending);
}
$('aiSceneGo').addEventListener('click', () => void runAiScene());
$('aiSceneFromAi').addEventListener('click', () => {
  openToolPanel('scene');
  requestAnimationFrame(() => $('aiScene').scrollIntoView({ block: 'nearest' }));
  void runAiScene();
});
$('aiSceneCancel').addEventListener('click', () => sceneJob?.controller.abort());
$('aiSceneRetry').addEventListener('click', async () => {
  const retry = sceneAlert?.retry;
  if (!retry || sceneJob) return;
  if (retry.kind === 'probe') { sceneAlert = null; await probeCloud(true); return; }
  if (retry.kind === 'new') { sceneAlert = null; renderSceneAlert(); await runAiScene(); return; }
  // 续等：再给 2 分钟；服务端若已判定失败或从未收到，就清掉编号重新生成（不会重复扣次）。
  const stored = loadPendingScene();
  const pending = stored?.productId === draft.productId ? stored : { requestId: retry.requestId, productId: draft.productId, style: retry.style, label: retry.sceneLabel, detached: true, phase: 'running', savedAt: Date.now() };
  const found = await followScene(pending, { limit: 300_000, retrying: true });
  // 「重试」= 先找回；服务端确认这次已中断或根本没收到（都没扣次），才自动重新生成。
  if (!found && retry.label === '重试' && ['GENERATION_LOST', 'GENERATION_MISSING'].includes(sceneAlert?.code)) { sceneAlert = null; await runAiScene(); }
});
$('aiSceneLocal').addEventListener('click', () => {
  const first = $('sceneGrid').querySelector('button');
  first?.scrollIntoView({ block: 'nearest', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
  first?.focus({ preventScroll: true });
});
$('aiSceneWhole').addEventListener('click', async () => {
  if (!sceneResult || busy || sceneResult.productId !== draft.productId) return;
  clearPendingScene(sceneResult.requestId);
  const file = new File([sceneResult.blob], `豆包场景-${sceneResult.label}.jpg`, { type: sceneResult.blob.type || 'image/jpeg' });
  await withProgress('正在换成豆包场景图', async () => {
    sceneHistory.length = 0;
    await acceptPhoto(file);
    persist({ ...draft, revision: draft.revision + 1 });
    lastPreview = null;
    renderReview();
    sceneTools?.reset();
  });
  $('aiSceneStatus').textContent = '已把豆包场景图设为商品照，整套物料已更新。';
});
$('aiSceneBg').addEventListener('click', () => {
  if (!sceneResult || sceneResult.productId !== draft.productId) return;
  clearPendingScene(sceneResult.requestId);
  sceneTools?.useBackground(sceneResult.blob, 'ai', `豆包 AI 场景 · ${sceneResult.label}`);
});
$('unlockGo').addEventListener('click', async () => {
  const password = $('unlockPassword').value;
  if (!password) return;
  $('unlockGo').disabled = true;
  try {
    await unlockCloud(password);
    $('unlockPassword').value = '';
    $('unlockRow').hidden = true;
    cloud = { ...cloud, ok: true, unlimited: true };
    $('aiSceneStatus').textContent = '已解锁，可以继续生成。';
  } catch (error) {
    $('aiSceneStatus').textContent = error.message || cloudMessage('UNLOCK_INVALID');
  } finally {
    $('unlockGo').disabled = false;
    renderCloud();
  }
});
$('unlockPassword').addEventListener('keydown', event => { if (event.key === 'Enter') $('unlockGo').click(); });

function sourceImage() {
  const photo = document.createElement('img');
  photo.src = $('photoPreview').src;
  photo.alt = '商品原片';
  photo.draggable = false;
  return photo;
}

function renderReview() {
  const fixtures = currentWorks();
  const items = canvasItems();
  if (activeChannel && !items.some(item => item.id === activeChannel)) activeChannel = fixtures[0]?.id ?? 'source';
  if (lastChannel && !items.some(item => item.id === lastChannel)) lastChannel = activeChannel;
  const tiles = items.map(channel => {
    const tile = document.createElement('article');
    tile.className = 'tile';
    tile.dataset.channel = channel.id;
    tile.dataset.base = channel.baseId ?? channel.id;
    tile.style.setProperty('--level', draft.layers?.[channel.id] ?? 0);
    tile.dataset.conflict = String(Boolean(draft.edits[channel.id]?.pending));

    const artwork = document.createElement('button');
    artwork.type = 'button';
    artwork.className = 'tile-art';
    artwork.setAttribute('aria-label', '聚焦' + channel.title);
    artwork.addEventListener('click', () => openChannel(channel.id));

    const caption = document.createElement('div');
    caption.className = 'tile-caption';
    const title = document.createElement('strong');
    title.textContent = channel.title;
    const meta = document.createElement('small');
    if (channel.id === 'source') {
      artwork.append(sourceImage());
      meta.textContent = '上传照片';
    }
    const move = document.createElement('button');
    move.type = 'button';
    move.className = 'move';
    move.dataset.move = channel.id;
    move.textContent = '⠿';
    move.setAttribute('aria-label', '移动' + channel.title + '，可用方向键');
    caption.append(title, meta, move);
    tile.append(artwork, caption);
    return tile;
  });
  lastPreview = Symbol('new tiles');
  canvas.render(tiles, draft.positions);
  $('channelList').replaceChildren(...items.map(channel => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.focus = channel.id;
    button.textContent = channel.title;
    button.addEventListener('click', () => openChannel(channel.id, false));
    return button;
  }));
  renderMode();
  $('excluded').hidden = draft.facts.scope === 'all';
  if (draft.facts.scope === 'store') $('excluded').textContent = '仅限堂食 · 跳过外卖主图';
  else if (draft.facts.scope === 'delivery') $('excluded').textContent = '仅限外卖 · 跳过柜台海报';
  $('version').textContent = 'v' + draft.revision;
  const editedCount = fixtures.filter(c => draft.edits[c.id]).length;
  const isModel = draft.copySource === 'model';
  const modelCount = isModel ? fixtures.filter(c => !draft.edits[c.id] && draft.generated?.[c.baseId ?? c.id]).length : 0;
  const templateCount = fixtures.length - editedCount - modelCount;
  const summary = [
    `${fixtures.length} 件作品`,
    editedCount ? `${editedCount} 份手改文案` : '',
    modelCount ? `${modelCount} 份 AI 文案` : '',
    templateCount ? `${templateCount} 份模板文案` + (!modelCount && draft.copyReason ? '（' + draft.copyReason + '）' : '') : '',
  ];
  $('planSource').textContent = summary.filter(Boolean).join(' · ');
  if (activeChannel) renderDetail();
  $('command').value = draft.command;
  renderDiff();
  syncReview();
  if (openTool && openTool !== 'recent' && openTool !== 'ai') renderToolBody();
}

function syncReview() {
  if (chipPlan && draft.facts && $('aiChips').childElementCount) $('aiChips').replaceChildren(...factChips(draft.facts, chipPlan, unconfirmed()));
  const conflicts = pending();
  const unsaved = currentWorks().filter(c => c.id in buffers());
  const pendingIds = [...new Set([...unconfirmed(), ...(offerResolutionPending(draft.offerInfo) ? ['offer'] : [])])];
  const messages = [
    conflicts.length ? `待核对 ${conflicts.map(c => c.title).join('、')}的手改文案。` : '',
    unsaved.length ? `请保存 ${unsaved.map(c => c.title).join('、')}的文案再打包。` : '',
    pendingIds.length ? `请先确认${pendingIds.map(id => fields[id] ?? (id === 'offer' ? '促销条件' : id)).join('、')}，确认后才能导出。` : '',
  ].filter(Boolean);
  $('conflict').hidden = messages.length === 0;
  $('conflict').textContent = messages.join(' ');
  $('approve').disabled = busy || !allReady() || !currentWorks().length || messages.length > 0 || Boolean(draft.proposal);
  syncDetailExports();
  $('undo').hidden = !draft.previousFacts;
  $('canvasRecovery').hidden = !(draft.removedWorks ?? []).some(id => !(draft.planRemoved ?? []).includes(id));
  renderFactCheck();
  renderReady();
  renderWorkList();
}

function renderImpact() {
  const proposal = draft.proposal;
  if (lastPreview === proposal) return;
  lastPreview = proposal;
  const preview = previewDraft();
  for (const tile of $('board').children) {
    const channel = choices(tile.dataset.channel);
    if (!channel) continue;
    tile.dataset.impact = String(Boolean(proposal));
    tile.querySelector('.tile-art').replaceChildren(art(channel, preview.facts, pictureFor(channel), artOptions(channel, preview, true)));
    tile.querySelector('small').textContent = proposal
      ? Object.entries(proposal.patch).map(([id, value]) => valueText(id, draft.facts[id]) + ' → ' + valueText(id, value)).join(' · ')
      : draft.edits[channel.id]?.pending ? '待核对手改文案' : channel.width + ' × ' + channel.height;
  }
}

function renderDiff() {
  renderImpact();
  $('diff').hidden = !draft.proposal;
  if (!draft.proposal) return;
  $('diffList').replaceChildren(...Object.entries(draft.proposal.patch).map(([id, value]) => {
    const row = document.createElement('li');
    row.textContent = `${fields[id]} ${valueText(id, draft.facts[id])} → ${valueText(id, value)}`;
    return row;
  }));
  const affected = currentWorks();
  const count = affected.filter(c => draft.edits[c.id] || c.id in buffers()).length;
  const deliveryImpact = draft.proposal.patch.scope
    ? (draft.proposal.patch.scope === 'all' ? '包含堂食与外卖全套渠道。' : draft.proposal.patch.scope === 'delivery' ? '切换为仅限外卖渠道。' : '移除外卖主图。') : '';
  $('diffImpact').textContent = `更新 ${affected.length} 件物料。` + deliveryImpact +
    (count ? `${count} 件手改文案待核对。` : '') +
    (draft.proposal.source === 'model' ? ' 本机大模型已解析。' : ' 规则已解析。');
  $('apply').textContent = draft.proposal.patch.price != null ? '确认改价' : '应用到整套';
}

$('command').addEventListener('input', () => {
  const hadProposal = Boolean(draft.proposal);
  persist({ ...draft, command: $('command').value, proposal: null });
  renderDiff();
  syncReview();
  if (hadProposal && openTool && openTool !== 'recent' && openTool !== 'ai') renderToolBody();
});
$('change').addEventListener('submit', async event => {
  event.preventDefault();
  const command = $('command').value.trim();
  const facts = draft.facts;
  let result = ruleChange(command, facts);
  let source = 'rules';
  if (!result) {
    const reply = await withProgress('正在理解改动', async () => modelReady ? request('change', { facts, command }, 8000)
      : { patch: {}, source: 'rules', reason: '没有识别到明确改动' }, event.submitter);
    if (!reply) return;
    result = reply.patch;
    source = reply.source;
    if (!Object.keys(result).length && reply.reason) {
      notice(`${reply.reason}。请使用明确写法，例如「改成 26 元，周六再上」或「降 2 块，下周一上」。`);
      return;
    }
  }
  if (!Object.keys(result).length) {
    notice('当前信息无需变更，或本次没有识别到明确改动。可写「改成 26 元，周六再上」。');
    return;
  }
  notice('');
  persist({ ...draft, proposal: { patch: result, source } });
  renderDiff();
  syncReview();
  if (openTool && openTool !== 'recent' && openTool !== 'ai') renderToolBody();
  $('apply').focus({ preventScroll: true });
});
$('dismiss').addEventListener('click', () => {
  persist({ ...draft, proposal: null });
  renderDiff();
  syncReview();
  if (openTool && openTool !== 'recent' && openTool !== 'ai') renderToolBody();
  $('command').focus();
});
$('apply').addEventListener('click', () => {
  if (busy || !draft.proposal) return;
  const updated = applyFacts(draft, draft.proposal.patch);
  const settled = Object.keys(draft.proposal.patch);
  const generated = !Object.keys(updated.generated ?? {}).length || draft.proposal.patch.name || draft.proposal.patch.scope
    ? toneCopy(updated.facts, draft.plan?.tone ?? 'fresh', draft.branding)
    : updated.generated;
  persist({ ...updated, generated, previousFacts: draft.facts, proposal: null, command: '', unconfirmed: unconfirmed().filter(id => !settled.includes(id)) });
  renderReview();
  notice(`已更新整套物料至 v${draft.revision}。`);
  $('undo').focus({ preventScroll: true });
});
$('undo').addEventListener('click', () => {
  if (busy || !draft.previousFacts) return;
  const updated = applyFacts(draft, draft.previousFacts);
  const generated = !Object.keys(updated.generated ?? {}).length
    ? toneCopy(updated.facts, draft.plan?.tone ?? 'fresh', draft.branding)
    : updated.generated;
  persist({ ...updated, generated, previousFacts: null, proposal: null });
  renderReview();
  notice(`已恢复上一版的商品事实，手改文案仍保留。当前 v${draft.revision}。`);
  $('command').focus({ preventScroll: true });
});

function detailExportBlocked() {
  const work = choices(activeChannel);
  const hasBlock = Boolean(work && blocking(proofResults().find(item => item.work.id === work.id)?.issues ?? []).length);
  return busy || !work || !allReady() || hasBlock ||
    Boolean(draft.edits[activeChannel]?.pending || draft.proposal || activeChannel in buffers());
}

function syncDetailExports() {
  const blocked = detailExportBlocked();
  $('downloadOne').disabled = blocked;
  $('downloadJpeg').disabled = blocked;
  syncDock();
}

function detailEvidence(text) {
  const history = [
    ...(draft.edits[activeChannel]?.history ?? []),
    ...(buffers()[activeChannel]?.history ?? []),
  ];
  return staleEvidence({ history }, text, draft.facts);
}

let wasFocused = false;
function renderMode() {
  const focused = Boolean(activeChannel);
  $('canvasViewport').hidden = focused;
  $('canvasZoom').hidden = focused;
  $('canvasHelp').hidden = focused;
  $('focusView').hidden = !focused;
  $('focusControls').hidden = !focused;
  $('canvasMode').hidden = focused;
  $('jumpToWork').hidden = !focused || activeChannel === 'source';
  $('deleteWork').hidden = !focused || activeChannel === 'source';
  $('detail').hidden = !focused || activeChannel === 'source';
  $('sourceDetail').hidden = activeChannel !== 'source';
  $('aiRun').hidden = !runShown;
  if (focused !== wasFocused) selectPane(focused ? 'work' : pane === 'work' ? 'assist' : pane);
  wasFocused = focused;
  renderWorkList();
  if (streamCount) renderStream();
  $('canvasOverview').setAttribute('aria-pressed', String(!focused));
  $('canvasFocus').setAttribute('aria-pressed', String(focused));
  for (const button of $('channelList').children) {
    button.setAttribute('aria-pressed', String(button.dataset.focus === activeChannel));
  }
}

function renderDetail() {
  syncDetailExports();
  const list = canvasItems();
  $('focusCount').textContent = `${list.findIndex(item => item.id === activeChannel) + 1} / ${list.length}`;
  if (activeChannel === 'source') {
    $('previewSlot').replaceChildren(sourceImage());
    $('sourceFilename').textContent = draft.photoName ?? '商品照片';
    return;
  }
  const channel = choices(activeChannel);
  const edit = draft.edits[activeChannel];
  const settings = draft.artSettings?.[activeChannel] ?? {};
  $('artStyle').value = settings.style ?? '';
  $('artScene').value = settings.scene ?? '';
  $('artCover').checked = Boolean(settings.cover);
  $('peekPhoto').setAttribute('aria-pressed','false');
  $('phonePreview').hidden = (channel.baseId ?? channel.id) !== 'delivery';
  const preview = previewDraft();
  const generated = preview.generated?.[channel.baseId ?? channel.id];
  $('copySource').textContent = edit ? '已手改' : (generated && draft.copySource === 'model') ? 'AI 文案' : '模板文案';
  for (const id of ['duplicate','raiseWork','lowerWork','deleteWork','artStyle','artScene','artCover']) $(id).disabled = Boolean(draft.proposal);
  $('duplicate').disabled ||= (draft.variants?.length ?? 0) >= 24;
  $('detailTitle').textContent = channel.title;
  $('detailFacts').textContent = factLine(preview.facts) + (draft.proposal ? ' · 变更预览' : '');
  $('artTitle').value = buffers()[activeChannel]?.title ?? edit?.title ?? generated?.title ?? '';
  $('artTitle').readOnly = Boolean(draft.proposal);
  renderFocusedArt(channel, preview);
  $('copy').value = buffers()[activeChannel]?.text ?? edit?.text ?? channelLead(preview, channel);
  $('copy').readOnly = Boolean(draft.proposal);
  $('editCopy').querySelector('[type="submit"]').disabled = Boolean(draft.proposal);
  $('resetCopy').disabled = Boolean(draft.proposal);
  const evidence = detailEvidence([$('artTitle').value, $('copy').value].join('\n'));
  $('detailConflict').hidden = !edit?.pending && !evidence.length;
  $('detailConflict').textContent = evidence.length ? `原稿与当前资料冲突 ${evidence.join('、')}，修改后保存。` : '商品信息已更新，请核对手改文案。';
  $('detailStatus').textContent = draft.proposal ? '先回全景应用或取消变更，之后可编辑文案。' : '';
}

function openChannel(id, focus = true) {
  if (busy || (id !== 'source' && !choices(id))) return;
  lastChannel = activeChannel = id;
  persist({ ...draft, focusedWork: id, lastWork: id });
  renderMode();
  renderDetail();
  const view = $('focusView');
  view.classList.remove('is-entering');
  requestAnimationFrame(() => { if (activeChannel === id) view.classList.add('is-entering'); });
  const strip = $('channelList');
  const selected = strip.querySelector(`[data-focus="${id}"]`);
  if (selected) {
    const tile = selected.getBoundingClientRect();
    const visible = strip.getBoundingClientRect();
    strip.scrollLeft += Math.min(0, tile.left - visible.left) || Math.max(0, tile.right - visible.right);
  }
  if (focus) $(id === 'source' ? 'sourceTitle' : 'detailTitle').focus({ preventScroll: true });
}

function showOverview(returnFocus = false) {
  const previous = activeChannel;
  activeChannel = null;
  persist({ ...draft, focusedWork: null });
  renderMode();
  canvas.fitIfAutomatic();
  if (returnFocus) $('canvasOverview').focus({ preventScroll: true });
  else if (previous && document.activeElement?.closest('#detail')) $('canvasOverview').focus({ preventScroll: true });
}

function switchChannel(direction) {
  const list = canvasItems();
  const index = list.findIndex(c => c.id === activeChannel);
  const next = index < 0 ? (direction > 0 ? 0 : list.length - 1) : (index + direction + list.length) % list.length;
  openChannel(list[next].id, false);
}

$('canvasOverview').addEventListener('click', () => showOverview());
// 手机「面板」：展开底部抽屉并滚到它，不改变画布当前是全景还是聚焦。
$('review').querySelector('.jump').addEventListener('click', event => {
  event.preventDefault();
  openDrawer(true);
  $('actions').scrollTop = 0;
  $('drawerToggle').focus({ preventScroll: true });
});
$('canvasFocus').addEventListener('click', () => openChannel(lastChannel ?? currentWorks()[0]?.id ?? 'source', false));
$('closeDetail').addEventListener('click', () => {
  showOverview(true);
  $('canvasOverview').scrollIntoView({ block: 'nearest' });
});
$('jumpToWork').addEventListener('click', () => {
  selectPane('work');
  if (mobile.matches) openDrawer(true);
  else $('detail').scrollIntoView({ block: 'start' });
  $('detailTitle').focus({ preventScroll: true });
});
$('returnWorkspace').addEventListener('click', () => {
  persist({ ...draft, focusedWork: activeChannel ?? null });
  void goHome();
});
$('previousChannel').addEventListener('click', () => switchChannel(-1));
$('nextChannel').addEventListener('click', () => switchChannel(1));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && activeChannel && !$('productDialog').open && !busy) showOverview(true);
});
let swipe;
$('focusView').addEventListener('touchstart', event => {
  swipe = event.touches.length === 1 ? event.touches[0] : null;
}, { passive: true });
$('focusView').addEventListener('touchend', event => {
  if (!swipe || event.touches.length) { swipe = null; return; }
  const touch = event.changedTouches[0];
  const dx = touch.clientX - swipe.clientX;
  const dy = touch.clientY - swipe.clientY;
  swipe = null;
  if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.5) switchChannel(dx < 0 ? 1 : -1);
}, { passive: true });
$('focusView').addEventListener('touchcancel', () => { swipe = null; });
function previewDraft() {
  if (!draft.proposal) return draft;
  const facts = { ...draft.facts, ...draft.proposal.patch };
  return { ...draft, facts, generated: generatedForFacts(draft, facts) };
}

function artOptions(channel, version = draft, thumbnail = false) {
  return { thumbnail, branding: version.branding, title: artworkTitle(version, channel), settings: version.artSettings?.[channel.id] };
}
function renderFocusedArt(channel, version = draft) {
  const options = artOptions(channel, version);
  $('previewSlot').replaceChildren(art(channel, version.facts, pictureFor(channel), {
    ...options, title: $('artTitle').value.trim() || options.title,
  }));
}

function bufferCopy() {
  if (!activeChannel || draft.proposal) return;
  const buffer = { history: buffers()[activeChannel]?.history ?? [], text: $('copy').value, title: $('artTitle').value };
  persist({ ...draft, copyBuffers: { ...buffers(), [activeChannel]: buffer } });
  syncReview();
}
$('copy').addEventListener('input', bufferCopy);
$('artTitle').addEventListener('input', () => {
  bufferCopy();
  const channel = choices(activeChannel);
  if (channel) renderFocusedArt(channel);
});
function withoutBuffer() {
  const copyBuffers = { ...buffers() };
  delete copyBuffers[activeChannel];
  return copyBuffers;
}
$('editCopy').addEventListener('submit', event => {
  event.preventDefault();
  if (busy || !activeChannel || draft.proposal) return;
  const text = $('copy').value.trim();
  const title = $('artTitle').value.trim();
  const evidence = detailEvidence([title, text].join('\n'));
  if (!text || evidence.length) {
    $('detailStatus').textContent = text ? `还需核对 ${evidence.join('、')}，请改成当前信息。` : '请填写渠道文案。';
    $('copy').focus();
    return;
  }
  persist({ ...editCopy(draft, activeChannel, text, title), copyBuffers: withoutBuffer() });
  renderReview();
  $('detailStatus').textContent = '已保存当前渠道文案。';
});
$('resetCopy').addEventListener('click', () => {
  if (busy || !activeChannel || draft.proposal) return;
  const edits = { ...draft.edits };
  delete edits[activeChannel];
  persist({ ...draft, edits, copyBuffers: withoutBuffer(), revision: draft.revision + 1 });
  renderReview();
  $('detailStatus').textContent = '已恢复默认标题和文案。';
});

function selectedWork() {
  return !busy && !draft.proposal && choices(activeChannel);
}

$('duplicate').addEventListener('click', () => {
  if (!selectedWork() || (draft.variants?.length ?? 0) >= 24) return;
  const [next, id] = duplicateWork(draft, activeChannel, canvas.positionOf(activeChannel));
  persist(next);
  openChannel(id, false);
  renderReview();
});
$('deleteWork').addEventListener('click', () => {
  if (!selectedWork()) return;
  persist(deleteWork(draft, activeChannel));
  showOverview();
  renderReview();
  $('undoDelete').focus();
});
$('undoDelete').addEventListener('click', () => {
  const id = draft.removedWorks?.at(-1);
  if (busy || !id) return;
  persist(restoreWork(draft));
  renderReview();
  ($('channelList').querySelector(`[data-focus="${id}"]`) ?? $('canvasOverview')).focus({ preventScroll: true });
  notice('作品已恢复。');
});
for (const [id, direction] of [['raiseWork', 1], ['lowerWork', -1]]) $(id).addEventListener('click', () => {
  if (!selectedWork()) return;
  const layers = draft.layers ?? {};
  const edge = direction > 0 ? Math.max : Math.min;
  persist({ ...draft, layers: { ...layers, [activeChannel]: edge(0, ...Object.values(layers)) + direction } });
  renderReview();
});
for (const id of ['artStyle','artScene','artCover']) $(id).addEventListener('change', () => {
  if (!selectedWork()) return;
  const previous = draft.artSettings?.[activeChannel] ?? {};
  const settings = { ...previous, style: $('artStyle').value, scene: $('artScene').value, cover: $('artCover').checked };
  if (settings.style !== (previous.style ?? '')) delete settings.palette;
  persist({ ...draft, revision: draft.revision + 1, artSettings: { ...draft.artSettings, [activeChannel]: settings } });
  renderReview();
});
$('peekPhoto').addEventListener('click', () => {
  if (!choices(activeChannel)) return;
  const original = $('peekPhoto').getAttribute('aria-pressed') === 'true';
  $('peekPhoto').setAttribute('aria-pressed', String(!original));
  if (original) renderFocusedArt(choices(activeChannel), previewDraft());
  else $('previewSlot').replaceChildren(sourceImage());
});
$('phonePreview').addEventListener('click', () => {
  const work = choices(activeChannel);
  if ((work?.baseId ?? work?.id) !== 'delivery') return;
  $('phoneArt').replaceChildren(art(work, draft.facts, pictureFor(work), artOptions(work, draft, true)));
  $('phoneProduct').textContent = draft.facts.name;
  $('phonePrice').textContent = money(draft.facts.price);
  $('phoneDialog').showModal();
});
async function shareOrDownloadJpeg(work, feedback = text => { $('detailStatus').textContent = text; }) {
  if (!work || busy || !allReady() || draft.proposal || draft.edits[work.id]?.pending || work.id in buffers()) return;
  const { image, issues: blocked } = verifyChannelExport(draft, work, pictureFor(work));
  if (blocked.length) {
    feedback(`没有导出：${blocked[0].message}。点顶栏「核对并导出」查看并修复。`);
    if (!$('proofDialog').open) openProof();
    return;
  }
  setBusy(true);
  try {
    const blob = await getBlob(image, .91);
    const filename = `${(draft.facts.name || '新品').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')}_${work.title}.jpg`;
    const file = new File([blob], filename, { type: 'image/jpeg' });
    if (mobile.matches && navigator.share && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: `${draft.facts.name} · ${work.title}` });
        feedback(`已调起系统分享 / 存图：${work.title}。`);
        return;
      } catch (err) {
        if (err?.name === 'AbortError') {
          feedback('已取消分享。');
          return;
        }
      }
    }
    saveBlob(blob, filename);
    feedback(`已保存单张 JPG：${work.title}。`);
  } catch {
    feedback('图片导出失败，请重试。');
  } finally {
    setBusy(false);
  }
}
$('downloadJpeg').addEventListener('click', () => {
  if (detailExportBlocked()) return;
  void shareOrDownloadJpeg(choices(activeChannel));
});
$('copyText').addEventListener('click', async () => {
  const work = choices(activeChannel);
  if (!work) return;
  const text = channelCopy(draft, work);
  try {
    await navigator.clipboard.writeText(text);
    $('detailStatus').textContent = `已复制「${work.title}」完整发布文案。`;
  } catch {
    $('copy').select();
    $('detailStatus').textContent = '已全选文案，可手动复制。';
  }
});
function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

async function download(selected, feedback = text => { $('exportStatus').textContent = text; }) {
  if (busy || !allReady() || draft.proposal || selected.some(c => draft.edits[c.id]?.pending || c.id in buffers())) return;
  setBusy(true);
  const snapshot = draft;
  try {
    feedback('正在打包当前版本。');
    const blob = await packageAssets(snapshot, selected, pictureFor, sceneNote(selected));
    const name = snapshot.facts.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
    saveBlob(blob, `CafeBrief_${name}${selected.length === 1 ? '_' + selected[0].title : ''}_v${snapshot.revision}.zip`);
    feedback(`已打包 v${snapshot.revision}，包含 ${selected.length} 个渠道的图片和中文文案。`);
  } catch (error) {
    if (!(error instanceof ProofError)) { feedback('打包失败，请重试。'); return; }
    const first = error.issues[0];
    feedback(`没有导出：${choices(first.channelId)?.title ?? ''}${first.message}${error.issues.length > 1 ? `，另有 ${error.issues.length - 1} 处` : ''}。`);
    if (!$('proofDialog').open) openProof();
  } finally {
    setBusy(false);
  }
}
$('approve').addEventListener('click', () => download(currentWorks()));
$('downloadOne').addEventListener('click', () => {
  if (detailExportBlocked()) return;
  void download([choices(activeChannel)], text => { $('detailStatus').textContent = text; });
});
$('restart').addEventListener('click', async () => {
  await goHome();
  $('photo').focus({ preventScroll: true });
});

// 回到工作室首页：当前作品已存在本机，作为「最近草稿」列在上传入口下方。
// next：「沿用这套设计」已存好的下一款；不传则是一份空白草稿。
async function goHome(next = null) {
  draft = next ?? emptyDraft();
  remember(next ? next.productId : null);
  activeChannel = null;
  lastChannel = null;
  canvas.restore(null);
  $('aiPrompt').value = '';
  closeRewrite();
  runShown = false;
  $('aiRun').hidden = true;
  $('saved').textContent = '';
  // 换背景的合成图和撤销栈属于上一份草稿，回首页时一并清掉，避免串到下一份。
  scenePic = null;
  sceneHistory.length = 0;
  sceneTools?.reset();
  resetSceneUi();
  openDrawer(false);
  openTool = null;
  renderTool();
  await showPhoto();
  show('intake');
}

// 「沿用这套设计，做下一款」：另存一份全新 ID 的草稿。原稿由 saveDraft 在同一事务里移入「最近草稿」；
// 空间不足时整个事务回滚，原稿仍是当前草稿，只提示先导出。
async function startSeries() {
  if (busy) return;
  const status = $('exportStatus');
  if (!db) {
    status.textContent = '浏览器存储不可用，无法另起一款。请先导出整套 ZIP。';
    return;
  }
  await flushSave();
  if (anotherTabSaved) {
    status.textContent = '另一标签页改过这份草稿，为免覆盖，请刷新后再做下一款。';
    return;
  }
  const payload = { ...nextInSeries(draft, crypto.randomUUID()), updatedAt: Date.now(), saveToken: crypto.randomUUID() };
  try {
    if (!(await saveDraft(db, payload, lastSavedToken))) {
      anotherTabSaved = true;
      status.textContent = '另一标签页改过这份草稿，为免覆盖，请刷新后再做下一款。';
      return;
    }
  } catch (error) {
    status.textContent = error?.name === 'QuotaExceededError'
      ? '本机存储空间不足，原稿已保留。请先导出整套 ZIP，再到「最近草稿」删掉不用的稿子。'
      : '没能另起一款，原稿已保留，请重试。';
    return;
  }
  lastSavedToken = payload.saveToken;
  if ($('proofDialog').open) $('proofDialog').close();
  await goHome(payload);
  announce(`已沿用「${draft.series.fromName || '上一款'}」的设计，填好本款的照片和商品信息即可生成。`);
  $('aiPrompt').focus({ preventScroll: true });
}
$('seriesNext').addEventListener('click', () => void startSeries());

function renderSeries() {
  const series = draft.stage === 'intake' ? draft.series : null;
  $('seriesBanner').hidden = !series;
  if (!series) return;
  const summary = seriesSummary(series);
  $('seriesFrom').textContent = summary.from;
  const items = list => list.map(text => Object.assign(document.createElement('li'), { textContent: text }));
  $('seriesKept').replaceChildren(...items(summary.kept));
  $('seriesTodo').replaceChildren(...items(summary.todo));
}

$('seriesBack').addEventListener('click', async () => {
  const from = draft.series?.from;
  if (!from || !db || busy) return;
  await flushSave();
  const entry = (await listDrafts(db).catch(() => [])).find(item => item.key === ARCHIVE_PREFIX + from || (item.key === 'current' && item.draft.productId === from));
  if (!entry) {
    $('notice').textContent = '上一款已不在本机草稿里（可能已被删除）。';
    return;
  }
  await resumeDraft(entry.key, entry.draft);
});
$('seriesDrop').addEventListener('click', () => {
  if (!draft.series) return;
  const { series, ...rest } = draft;
  persist(rest);
  renderSeries();
  announce('已改用默认设计。');
});

let recentRender = 0;
async function renderRecent() {
  const number = ++recentRender;
  const section = $('recent');
  let entries = [];
  if (db) {
    await flushSave();
    entries = recentDrafts(await listDrafts(db).catch(() => []), draft.photo ? draft.productId : null);
  }
  if (number !== recentRender) return;
  for (const url of section.querySelectorAll('img')) URL.revokeObjectURL(url.src);
  $('recentList').replaceChildren(...entries.map(recentItem));
  section.dataset.filled = entries.length || pendingRemoval ? 'true' : '';
  syncRecentVisibility();
  $('recentEmpty').hidden = entries.length > 0;
}

function recentItem({ key, draft: saved }) {
  const summary = draftSummary(saved);
  const item = document.createElement('li');
  item.className = 'recent-item';
  item.dataset.key = key;
  const thumb = document.createElement('img');
  thumb.className = 'recent-thumb';
  thumb.alt = '';
  thumb.width = 48;
  thumb.height = 48;
  thumb.decoding = 'async';
  if (saved.photo instanceof Blob) thumb.src = URL.createObjectURL(saved.photo);
  const text = document.createElement('div');
  text.className = 'recent-text';
  const title = document.createElement('strong');
  title.textContent = summary.title;
  const facts = document.createElement('span');
  facts.textContent = summary.facts;
  const meta = document.createElement('small');
  meta.textContent = summary.meta;
  text.append(title, facts, meta);
  const actions = document.createElement('div');
  actions.className = 'row recent-actions';
  const resume = document.createElement('button');
  resume.type = 'button';
  resume.className = 'primary';
  resume.textContent = '继续编辑';
  resume.setAttribute('aria-label', '继续编辑：' + summary.title);
  resume.addEventListener('click', () => void resumeDraft(key, saved));
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'recent-delete';
  remove.textContent = '删除草稿';
  remove.setAttribute('aria-label', '删除草稿：' + summary.title);
  remove.addEventListener('click', () => void deleteDraft(key, saved, summary.title));
  actions.append(resume, remove);
  item.append(thumb, text, actions);
  return item;
}

async function resumeDraft(key, saved) {
  if (busy) return;
  await finishRemoval();
  if (openTool === 'recent') openTool = null;
  runShown = false;
  const stage = continueStage(saved);
  if (key === 'current') {
    draft = saved;
    remember(saved.productId);
  } else {
    persist({ ...saved, stage });
  }
  draft = { ...draft, stage };
  canvas.restore(saved.camera ?? null);
  $('aiPrompt').value = draft.note ?? '';
  $('saved').textContent = '已打开本机草稿';
  scenePic = null;
  sceneHistory.length = 0;
  sceneTools?.reset();
  resetSceneUi();
  await showPhoto();
  await rebuildScenePicture();
  show(stage);
  resumePendingScene();
}

let pendingRemoval = null;
async function deleteDraft(key, saved, title) {
  if (busy || !db) return;
  await finishRemoval();
  await flushSave();
  try {
    await removeDraft(db, key);
  } catch {
    $('recentStatus').textContent = '删除失败，请重试。';
    return;
  }
  if (key === 'current') lastSavedToken = null;
  pendingRemoval = { key, saved, timer: setTimeout(() => void finishRemoval(), UNDO_MS) };
  $('recentStatus').textContent = `已删除「${title}」草稿。`;
  $('undoDraftDelete').hidden = false;
  await renderRecent();
  $('undoDraftDelete').focus({ preventScroll: true });
}

async function finishRemoval() {
  if (!pendingRemoval) return;
  clearTimeout(pendingRemoval.timer);
  pendingRemoval = null;
  const hadFocus = document.activeElement === $('undoDraftDelete');
  $('undoDraftDelete').hidden = true;
  $('recentStatus').textContent = '';
  await renderRecent();
  if (hadFocus) ($('recent').hidden ? $('aiPrompt') : $('recentTitle')).focus({ preventScroll: true });
}

$('undoDraftDelete').addEventListener('click', async () => {
  if (!pendingRemoval || !db) return;
  const { key, saved, timer } = pendingRemoval;
  clearTimeout(timer);
  pendingRemoval = null;
  await flushSave();
  const target = await putBackDraft(db, key, saved);
  if (target === 'current') lastSavedToken = saved.saveToken ?? null;
  $('undoDraftDelete').hidden = true;
  $('recentStatus').textContent = '已恢复草稿。';
  await renderRecent();
  $('recentList').querySelector('button')?.focus({ preventScroll: true });
});

// 启动时不再锁住首页：早于就绪的点击由 index.html 接住，启动完成后补执行。
void refreshStatus();
renderCloud();
setTimeout(() => void probeCloud(), 600);
try {
  db = await openDraftStore();
  const restored = await loadDraft(db);
  lastSavedToken = restored?.saveToken ?? null;
  let sessionProductId = null;
  try { sessionProductId = sessionStorage.getItem(SESSION_KEY); } catch { /* 无会话存储时按新打开处理。 */ }
  const navigationType = performance.getEntriesByType('navigation')[0]?.type ?? 'navigate';
  const stage = resumeStage({ navigationType, sessionProductId, stored: restored });
  if (stage) {
    draft = { ...restored, stage };
    if (restored.camera) canvas.restore(restored.camera);
    $('saved').textContent = '已恢复本机草稿';
  } else {
    remember(null);
  }
  $('aiPrompt').value = draft.note ?? '';
  await showPhoto();
  await rebuildScenePicture();
  // 关掉页面再打开：有未过期的生图编号、且本机草稿库里有对应商品，就直接打开那份草稿继续跟进；
  // 找不到草稿时首页横幅会提示「取回」。
  const sceneMatch = stage ? null : await pendingSceneDraft();
  if (sceneMatch) await resumeDraft(sceneMatch.key, sceneMatch.draft);
  else {
    show(draft.stage, false);
    resumePendingScene();
  }
} catch {
  db = null;
  draft = emptyDraft();
  $('saved').textContent = '浏览器无法恢复草稿';
  await showPhoto();
  show('intake', false);
} finally {
  replayEarlyClick();
}
