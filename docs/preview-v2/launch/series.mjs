// 「沿用这套设计，做下一款」：只按白名单带走视觉设置（配色、版式、渠道），商品事实一律从空开始。
// 纯函数，不读 DOM、不写存储，便于在 Node 中验证「旧事实串入 0、原稿不损坏」。
import { channels as channelsFor, normalizeFacts } from './workflow.mjs?v=202612043';
import { styles } from './layout.mjs?v=202612043';

export const BASE_CHANNELS = ['menu', 'poster', 'banner', 'social', 'delivery'];
const SCENE_LIGHTS = ['amber', 'stone'];
const hex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

// 单张图的视觉设置白名单。任何未列出的字段（文字、场景成图、确认记录……）都不会被复制。
export function designOf(settings) {
  if (!settings || typeof settings !== 'object') return null;
  const out = {};
  if (typeof settings.style === 'string' && Object.hasOwn(styles, settings.style)) out.style = settings.style;
  const palette = settings.palette;
  if (palette && hex(palette.paper) && hex(palette.ink) && hex(palette.accent)) {
    out.palette = { paper: palette.paper, ink: palette.ink, accent: palette.accent };
  }
  if (settings.fit === 'roomy') out.fit = 'roomy';
  if (settings.cover === true) out.cover = true;
  if (SCENE_LIGHTS.includes(settings.scene)) out.scene = settings.scene;
  return Object.keys(out).length ? out : null;
}

// 从当前作品提炼「这套设计」：按基础渠道记录配色与版式，副本不单独沿用。
export function seriesDesign(draft) {
  const removed = new Set(draft.removedWorks ?? []);
  // 上一款实际出了哪些图（仅堂食时本就没有外卖图），副本不单独沿用。
  const channels = channelsFor(draft.facts ?? {}).map(item => item.id).filter(id => BASE_CHANNELS.includes(id) && !removed.has(id));
  const artSettings = {};
  for (const id of channels) {
    const design = designOf(draft.artSettings?.[id]);
    if (design) artSettings[id] = design;
  }
  return { channels, artSettings };
}

// 新的一款：全新 ID、空事实表，只挂上沿用的设计和来源款的 ID（用于「回到上一款」）。
export function nextInSeries(draft, productId) {
  return {
    productId, stage: 'intake', revision: 0, note: '', photo: null,
    facts: normalizeFacts(), sources: {}, edits: {}, choices: {}, command: '', unconfirmed: [],
    series: { from: draft.productId, fromName: draft.facts?.name ?? '', design: seriesDesign(draft) },
  };
}

// 生成新一款时套用沿用的设计；只对仍在本款里的渠道生效。
export function seriesArtSettings(series, wantedIds) {
  const source = series?.design?.artSettings ?? {};
  const out = {};
  for (const id of wantedIds) {
    const design = designOf(source[id]);
    if (design) out[id] = design;
  }
  return out;
}

// 本款若没在一句话里点名渠道，就沿用上一款的渠道选择。
export function seriesChannels(series, named = []) {
  if (named?.length) return named;
  const list = series?.design?.channels;
  return Array.isArray(list) ? list.filter(id => BASE_CHANNELS.includes(id)) : named;
}

const styleNames = { '': '原版配色', editorial: '奶油画报', vermilion: '朱砂简报', forest: '森林夜场' };
const channelNames = { menu: '店内菜单', poster: '柜台海报', banner: '门店 Banner', social: '朋友圈图文', delivery: '外卖主图' };

// 首页横幅：左边列沿用了什么，右边列本款还要填什么。
export function seriesSummary(series) {
  const design = series?.design ?? { channels: [], artSettings: {} };
  const looks = Object.values(design.artSettings);
  const palette = looks.some(item => item.palette) ? '自定义配色'
    : styleNames[looks.find(item => item.style)?.style ?? ''] ?? '原版配色';
  const layout = looks.some(item => item.fit === 'roomy') ? '留两行版式' : '标准版式';
  return {
    from: series?.fromName || '上一款',
    kept: [palette, layout, design.channels.map(id => channelNames[id]).join('、') || '默认渠道'],
    todo: ['商品照片', '品名', '售价', '上新时间', '销售范围'],
  };
}
