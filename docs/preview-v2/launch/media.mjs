import { artworkTitle, channelCopy, money, scopeLabel } from './workflow.mjs?v=202612043';
import { layoutArt } from './layout.mjs?v=202612043';
import { blocking, busyScore, proofCheck } from './proof.mjs?v=202612043';
import { makeZip } from './zip.mjs?v=202612043';

export const getBlob = (canvas, quality) => new Promise((resolve, reject) => {
  canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('图片编码失败。')), 'image/jpeg', quality);
});

export async function shrinkPhoto(file) {
  const isHeic = /heic|heif/i.test(file.type || '') || /\.(?:heic|heif)$/i.test(file.name || '');
  const allowed = ['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || isHeic;
  if (!allowed || file.size > 15_000_000) {
    throw new Error('请选择 15 MB 以内的 JPG、PNG 或 WebP 照片。');
  }
  const bitmap = await createImageBitmap(file).catch(() => {
    if (isHeic) {
      throw new Error('当前浏览器暂不支持直接解析 iPhone HEIC 照片：请在手机「相册 → 导出/截屏」或微信发原图转为 JPG 后再上传。');
    }
    throw new Error('照片打不开，请重新选择。');
  });
  const scale = Math.min(1, 1500 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await getBlob(canvas, .86);
  if (blob.size > 1_200_000) return getBlob(canvas, .64);
  return blob;
}

export function base64Photo(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(new Error('照片读取失败。'));
    reader.readAsDataURL(blob);
  });
}

let previewUrl;
export async function loadPhoto(blob, target) {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = URL.createObjectURL(blob);
  target.src = previewUrl;
  await target.decode();
}

function roundedPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function photoBox(ctx, picture, x, y, w, h, unit, { full = true, radius = 0, paper = '#f4eee4', shadow = true } = {}) {
  if (picture?.isScene) {
    const density = Math.min(2, Math.max(.25, ctx.getTransform().a));
    ctx.save();
    if (shadow) {
      ctx.shadowColor = '#16110e48';
      ctx.shadowBlur = unit * .022;
      ctx.shadowOffsetY = unit * .010;
    }
    if (radius > 0) {
      roundedPath(ctx, x, y, w, h, radius);
      ctx.clip();
    }
    ctx.drawImage(picture.render(w * density, h * density), x, y, w, h);
    ctx.restore();
    return;
  }
  ctx.save();
  // 去掉旧版暗灰高斯模糊黑边：默认铺满裁切（cover），留白模式也用干净主题底色。
  if (shadow) {
    ctx.shadowColor = '#16110e38';
    ctx.shadowBlur = unit * .022;
    ctx.shadowOffsetY = unit * .010;
  }
  ctx.fillStyle = paper;
  if (radius > 0) {
    roundedPath(ctx, x, y, w, h, radius);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.clip();
  } else {
    ctx.fillRect(x, y, w, h);
    ctx.shadowColor = 'transparent';
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
  }

  const nw = picture.naturalWidth || picture.width || 1;
  const nh = picture.naturalHeight || picture.height || 1;
  const scale = (full ? Math.max : Math.min)(w / nw, h / nh);
  const width = nw * scale;
  const height = nh * scale;
  const dx = x + (w - width) / 2;
  const dy = y + (h - height) * (full ? .46 : .5);
  ctx.drawImage(picture, dx, dy, width, height);
  ctx.restore();
}

function drawPromoBadge(ctx, badge, theme, unit) {
  if (!badge) return;
  ctx.save();
  const font = `700 ${badge.fontSize}px "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif`;
  ctx.font = font;
  const textW = ctx.measureText(badge.text).width;
  const padX = Math.round(badge.fontSize * .72);
  const padY = Math.round(badge.fontSize * .38);
  const bw = textW + padX * 2;
  const bh = badge.fontSize + padY * 2;
  const bx = Math.max(Math.round(unit * .03), badge.x - bw);
  const by = badge.y;
  ctx.shadowColor = 'rgba(20, 14, 10, .26)';
  ctx.shadowBlur = unit * .018;
  ctx.shadowOffsetY = unit * .006;
  ctx.fillStyle = theme.badgeBg || '#D9432C';
  roundedPath(ctx, bx, by, bw, bh, bh / 2);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = theme.badgeInk || '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.fillText(badge.text, bx + padX, by + bh / 2 + 1);
  ctx.restore();
}

export function art(channel, facts, picture, { thumbnail = false, branding, title = facts.name, settings = {}, provisional = false } = {}) {
  const canvas = document.createElement('canvas');
  const { width: w, height: h } = channel;
  const scale = thumbnail ? Math.min(440 / w, 430 / h) : 1;
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', [title, facts.name === title ? '' : facts.name, facts.price == null ? '' : money(facts.price), facts.day, facts.scope ? scopeLabel(facts.scope) : ''].filter(Boolean).join(' · '));
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.scale(canvas.width / w, canvas.height / h);
  const measure = (font, text) => { ctx.font = font; return ctx.measureText(text).width; };
  // 排版与校样共用同一份计算：画出来的每一行，就是导出前核对的那一行。
  const layout = layoutArt(channel, facts, { branding, title, settings, provisional }, measure);
  const { theme, unit, photo, rule, variant, side, p } = layout;

  // 1. 背景底色
  ctx.fillStyle = theme.paper;
  ctx.fillRect(0, 0, w, h);
  if (variant !== 'forest') {
    const wash = ctx.createLinearGradient(0, 0, w, h);
    wash.addColorStop(0, theme.paper);
    wash.addColorStop(1, theme.ink);
    ctx.globalAlpha = variant === 'editorial' ? .04 : .08;
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, w, h);
    ctx.globalAlpha = 1;
  }

  // 2. 商品图（无模糊黑边，按 4 套版式决定满出血或画框）
  const photoRadius = variant === 'forest' || variant === 'vermilion' ? 0 : Math.round(unit * (variant === 'editorial' ? .012 : .02));
  photoBox(ctx, picture, photo.x, photo.y, photo.w, photo.h, unit, {
    full: settings.cover !== false,
    radius: photoRadius,
    paper: theme.paper,
    shadow: variant === 'classic',
  });
  if (settings.scene) {
    ctx.fillStyle = settings.scene === 'amber' ? '#be6b2528' : '#738eaa2a';
    ctx.fillRect(photo.x, photo.y, photo.w, photo.h);
  }

  // 3. 版式专属视觉结构
  if (variant === 'forest') {
    // 深色灯箱风：满出血暗调渐层，保证高对比可读性 + 金色四角折线
    const scrim = side
      ? ctx.createLinearGradient(0, 0, w, 0)
      : ctx.createLinearGradient(0, h * .15, 0, h);
    scrim.addColorStop(0, side ? 'rgba(17, 34, 27, .92)' : 'rgba(17, 34, 27, .06)');
    scrim.addColorStop(side ? .55 : .52, side ? 'rgba(17, 34, 27, .74)' : 'rgba(17, 34, 27, .62)');
    scrim.addColorStop(1, side ? 'rgba(17, 34, 27, .14)' : 'rgba(17, 34, 27, .92)');
    ctx.fillStyle = scrim;
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.strokeStyle = theme.accent;
    ctx.globalAlpha = .55;
    ctx.lineWidth = Math.max(2, unit * .003);
    const m = Math.round(p * .6);
    const arm = Math.round(unit * .045);
    ctx.beginPath();
    ctx.moveTo(m, m + arm); ctx.lineTo(m, m); ctx.lineTo(m + arm, m);
    ctx.moveTo(w - m - arm, h - m); ctx.lineTo(w - m, h - m); ctx.lineTo(w - m, h - m - arm);
    ctx.stroke();
    ctx.restore();
  } else if (variant === 'editorial') {
    // 奶油画报杂志风：细线外框 + 顶栏杂志线
    ctx.save();
    ctx.strokeStyle = theme.accent;
    ctx.globalAlpha = .35;
    ctx.lineWidth = Math.max(1.5, unit * .0025);
    const frame = Math.round(p * .58);
    ctx.strokeRect(frame, frame, w - frame * 2, h - frame * 2);
    if (!side) {
      const barY = Math.round(p * 1.18 + unit * .048);
      ctx.beginPath();
      ctx.moveTo(Math.round(p * 1.18), barY);
      ctx.lineTo(w - Math.round(p * 1.18), barY);
      ctx.stroke();
    }
    ctx.restore();
  } else if (variant === 'vermilion') {
    // 朱砂简报促销风：色块分割条强化视觉冲击
    ctx.save();
    ctx.fillStyle = theme.accent;
    ctx.globalAlpha = .22;
    if (side) ctx.fillRect(photo.x - Math.max(6, unit * .01), 0, Math.max(6, unit * .01), h);
    else ctx.fillRect(0, photo.y + photo.h, w, Math.max(6, unit * .01));
    ctx.restore();
  }

  // 4. 促销高对比角标
  drawPromoBadge(ctx, layout.promoBadge, theme, unit);

  // 5. 文本层（与校样逐行一一对应）
  ctx.textBaseline = 'top';
  for (const line of layout.lines) {
    if (line.role === 'offer' && line.text) {
      // 正文区的促销行也加柔和底条，醒目但不挡文字
      ctx.save();
      ctx.fillStyle = theme.badgeBg || theme.accent;
      ctx.globalAlpha = .16;
      const bw = Math.min(line.width, line.maxWidth) + line.size * .6;
      roundedPath(ctx, line.x - line.size * .22, line.y - line.size * .14, bw, line.size * 1.28, line.size * .28);
      ctx.fill();
      ctx.restore();
    }
    ctx.fillStyle = theme[line.color];
    ctx.font = line.font;
    if (line.text) ctx.fillText(line.text, line.x, line.y, line.maxWidth);
    if (line.role === 'caption') {
      ctx.fillStyle = theme.accent;
      ctx.fillRect(rule.x, rule.y, rule.w, rule.h);
    }
  }
  canvas.layout = layout;
  return canvas;
}

// 导出前逐图校样：只算排版（不画图），用于顶栏「N 项待核对」与核对面板。
let measureContext = null;
function measurer() {
  measureContext ??= document.createElement('canvas').getContext('2d');
  return (font, text) => { measureContext.font = font; return measureContext.measureText(text).width; };
}
const busyCache = new WeakMap();
// 照片「花不花」：缩到 64px 灰度后算相邻像素亮度差；取不到像素（跨域、未载入）时不打分。
export function pictureBusy(picture) {
  if (!picture) return null;
  const key = `${picture.currentSrc || picture.src || ''}|${picture.width}x${picture.height}`;
  const cached = busyCache.get(picture);
  if (cached?.key === key) return cached.score;
  let score = null;
  try {
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(picture, 0, 0, size, size);
    score = busyScore(ctx.getImageData(0, 0, size, size).data, size, size);
  } catch { score = null; }
  busyCache.set(picture, { key, score });
  return score;
}
export function proofWork(draft, channel, picture, settings = draft.artSettings?.[channel.id]) {
  const layout = layoutArt(channel, draft.facts, { branding: draft.branding, title: artworkTitle(draft, channel), settings }, measurer());
  const offerConfirmed = !(draft.unconfirmed ?? []).includes('offer');
  return {
    layout,
    issues: proofCheck(layout, {
      channelId: channel.id, facts: draft.facts, copy: channelCopy(draft, channel),
      branding: draft.branding, offerInfo: draft.offerInfo ?? null, offerConfirmed,
      busy: picture ? pictureBusy(picture) : null,
    }),
  };
}
export class ProofError extends Error {
  constructor(issues) {
    super('导出前校样未通过');
    this.issues = issues;
  }
}

// 校样、整套打包、单件打包、单张存图与分享共用同一份渲染后核验。
export function verifyChannelExport(draft, channel, picture) {
  const offerConfirmed = !(draft.unconfirmed ?? []).includes('offer');
  const image = art(channel, draft.facts, picture, {
    branding: draft.branding, title: artworkTitle(draft, channel), settings: draft.artSettings?.[channel.id],
  });
  const issues = blocking(proofCheck(image.layout, {
    channelId: channel.id, facts: draft.facts, copy: channelCopy(draft, channel),
    branding: draft.branding, offerInfo: draft.offerInfo ?? null, offerConfirmed,
  }));
  return { image, issues };
}

// 打包前对「同一次渲染出的成品图」再核对一遍：有阻断项就整包不导出。
export async function packageAssets(draft, selected, photo, sceneNote = '') {
  const encode = value => new TextEncoder().encode(value.trimEnd().replace(/\r\n?|\n/g, '\n') + '\n');
  const rendered = selected.map(c => {
    const picture = typeof photo === 'function' ? photo(c) : photo;
    return { c, ...verifyChannelExport(draft, c, picture) };
  });
  const blocked = rendered.flatMap(item => item.issues);
  if (blocked.length) throw new ProofError(blocked);
  const files = [];
  for (const { c, image } of rendered) {
    const jpeg = await getBlob(image, .91);
    files.push(
      { name: `${c.title}/成品.jpg`, data: new Uint8Array(await jpeg.arrayBuffer()) },
      { name: `${c.title}/渠道文案.txt`, data: encode(channelCopy(draft, c)) },
    );
  }
  const { facts, revision, productId } = draft;
  const offerText = draft.branding?.offer?.trim();
  const manifest = [
    'Café Brief · 新品上架物料', `商品：${facts.name}`, `售价：${money(facts.price)}`, `上新：${facts.day}`,
    `范围：${scopeLabel(facts.scope)}`, ...(offerText ? [`促销：${offerText}`] : []), `版本：v${revision}`, `草稿编号：${productId}`, '',
    ...selected.map(c => `${c.title} · ${c.width} × ${c.height} 像素 · ${c.use}${draft.edits[c.id] ? ' · 商户已核对文案' : ''}`),
    ...(facts.scope === 'store' ? ['跳过外卖主图：仅限堂食。'] : []),
    sceneNote || '图片使用商户商品照本地排版。', '请按实际发布平台要求核对成品。',
  ];
  files.push({ name: '物料清单.txt', data: encode(manifest.join('\n')) });
  return makeZip(files);
}
