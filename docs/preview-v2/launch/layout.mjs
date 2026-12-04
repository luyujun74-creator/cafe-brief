// 成品图排版的纯计算：art() 用它画图，导出前校样用它逐行核对位置与边界。
// 不依赖 DOM，measure(font, text) 由调用方提供（浏览器里是 canvas.measureText，测试里是替身）。
import { money, normalizeBrand, scopeLabel } from './workflow.mjs?v=202612043';

export const FONT = '"PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
export const SERIF = '"Songti SC", "Noto Serif CJK SC", Georgia, serif';
export const TITLE_MIN = 18;

export const artThemes = {
  menu: { paper: '#faf1df', ink: '#342a20', accent: '#805534', badgeBg: '#D9432C', badgeInk: '#ffffff', tab: '菜单上新', ratio: .47 },
  poster: { paper: '#37291f', ink: '#fff0d7', accent: '#e5bc82', badgeBg: '#F4C57A', badgeInk: '#2B1A10', tab: '柜台菜单', ratio: .56 },
  banner: { paper: '#23372e', ink: '#f8efd7', accent: '#c9dba6', badgeBg: '#F3C978', badgeInk: '#1D2E25', tab: '门店上新', ratio: .52 },
  social: { paper: '#f2e4d2', ink: '#382923', accent: '#8b5238', badgeBg: '#D9432C', badgeInk: '#ffffff', tab: '本店上新', ratio: .48 },
  delivery: { paper: '#e8eddf', ink: '#28382d', accent: '#4c654a', badgeBg: '#D9432C', badgeInk: '#ffffff', tab: '外卖上新', ratio: .50 },
};

// 4 套风格不仅换配色，还各自带不同版式（classic / editorial / vermilion / forest）。
export const styles = {
  editorial: { paper: '#f7efe2', ink: '#2f2118', accent: '#8c4a27', badgeBg: '#8c4a27', badgeInk: '#fff8ef', serif: true, variant: 'editorial' },
  vermilion: { paper: '#98212b', ink: '#fff4e4', accent: '#ffd699', badgeBg: '#ffd699', badgeInk: '#6b121a', variant: 'vermilion' },
  forest: { paper: '#192d25', ink: '#f7f0e0', accent: '#c9e0a2', badgeBg: '#e8c47a', badgeInk: '#182820', variant: 'forest' },
};

const hex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

export function artTheme(channel, settings = {}) {
  const palette = settings.palette && hex(settings.palette.paper)
    ? { paper: settings.palette.paper, ink: settings.palette.ink, accent: settings.palette.accent } : {};
  return { variant: 'classic', ...artThemes[channel.baseId ?? channel.id], ...styles[settings.style], ...palette };
}

const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('zh-CN', { granularity: 'word' }) : null;
const contentLen = text => [...String(text).replace(/[\s，,。！？!?.、·…：:；;（）()「」""'']/g, '')].length;

function tokenize(value) {
  if (!segmenter) return [...value];
  const out = [];
  for (const { segment } of segmenter.segment(value)) out.push(segment);
  return out;
}

// 中文按词断行，并做防孤字平衡：最后一行只剩 1 个汉字时，从上一行匀 1–2 字下来，避免「生椰抹茶拿 / 铁」。
export function wrapText(measure, font, value, width) {
  const text = String(value ?? '');
  if (!text) return [''];
  if (measure(font, text) <= width) return [text];
  const lines = [];
  let line = '';
  for (const token of tokenize(text)) {
    if (!line || measure(font, line + token) <= width) {
      line += token;
      continue;
    }
    if (measure(font, token) <= width) {
      lines.push(line);
      line = token;
      continue;
    }
    // 单个词本身超宽，退回逐字拆。
    for (const ch of token) {
      if (line && measure(font, line + ch) > width) {
        lines.push(line);
        line = '';
      }
      line += ch;
    }
  }
  if (line) lines.push(line);

  // 防孤字平衡：如果最后一行有效字数只有 1 个字，从上一行末尾借 1–2 字（不超出可排宽度且上一行至少留 2 字）。
  if (lines.length >= 2 && contentLen(lines[lines.length - 1]) === 1) {
    const prevChars = [...lines[lines.length - 2]];
    const last = lines[lines.length - 1];
    for (const move of [1, 2]) {
      if (prevChars.length - move < 2) break;
      const head = prevChars.slice(0, prevChars.length - move).join('');
      const tail = prevChars.slice(prevChars.length - move).join('') + last;
      if (contentLen(head) >= 2 && contentLen(tail) >= 2 && measure(font, tail) <= width) {
        lines[lines.length - 2] = head;
        lines[lines.length - 1] = tail;
        break;
      }
    }
  }
  return lines;
}

export const hasOrphanLine = lines => lines.length >= 2 && contentLen(lines[lines.length - 1]) === 1;

// 「留两行」版式（settings.fit === 'roomy'）：照片区缩小两成，卖点和活动条件最多折成两行，不再横向压扁。
export function layoutArt(channel, facts, { branding, title = facts.name, settings = {}, provisional = false } = {}, measure) {
  const theme = artTheme(channel, settings);
  const variant = theme.variant ?? 'classic';
  const roomy = settings.fit === 'roomy';
  const headlineFont = theme.serif ? SERIF : FONT;
  const { brand, selling, offer } = normalizeBrand(branding);
  const { width: w, height: h } = channel;
  const unit = Math.min(w, h);
  const p = Math.round(unit * .059);
  const side = w / h > 1.15;
  const hasCompactSecondary = !side && !roomy && !selling && (facts.name !== title || Boolean(offer));

  // 4 套版式真正区分构图：
  // - classic：右图左文（横）/ 上图下文（竖方）；普通含促销方图自动压缩照片占比，保主标题视觉层级
  // - editorial：杂志画报风（横图左图右文+双框线；竖图顶部留刊头+居中留白相框）
  // - vermilion：促销大字风（大图占 60% 居中偏上/偏右 + 高对比卡片底托 + 醒目促销角标）
  // - forest：门店灯箱满出血暗调风（满出血全幅底图 + 渐变暗层叠字）
  let photo;
  let textX = p;
  let max;
  let contentStart;
  let available;

  if (variant === 'forest') {
    photo = { x: 0, y: 0, w, h };
    const ratio = roomy ? .64 : .56;
    textX = Math.round(p * 1.15);
    max = side ? Math.round(w * ratio) : w - textX * 2;
    contentStart = side ? p : Math.round(h * (roomy ? .30 : hasCompactSecondary ? .34 : .42));
    available = h - p - contentStart;
  } else if (variant === 'editorial') {
    const inset = Math.round(p * 1.18);
    const ratio = roomy ? theme.ratio * .78 : theme.ratio * .94;
    if (side) {
      const photoWidth = Math.round(w * ratio);
      photo = { x: inset, y: inset, w: photoWidth, h: h - inset * 2 };
      textX = inset + photoWidth + p;
      max = w - textX - inset;
      contentStart = inset;
      available = h - inset * 2;
    } else {
      const topBar = Math.round(unit * .068);
      const photoHeight = Math.round(h * (roomy ? .35 : hasCompactSecondary ? .36 : .44));
      photo = { x: inset, y: inset + topBar, w: w - inset * 2, h: photoHeight };
      textX = inset;
      max = w - inset * 2;
      contentStart = inset + topBar + photoHeight + Math.round(p * (hasCompactSecondary ? .55 : .85));
      available = h - inset - contentStart;
    }
  } else if (variant === 'vermilion') {
    const ratio = roomy ? theme.ratio * .82 : Math.min(.58, theme.ratio + .06);
    if (side) {
      const photoWidth = Math.round(w * ratio);
      photo = { x: w - photoWidth, y: 0, w: photoWidth, h };
      textX = p;
      max = w - photoWidth - p * 2;
      contentStart = p;
      available = h - p * 2;
    } else {
      const photoHeight = Math.round(h * (roomy ? .38 : hasCompactSecondary ? .40 : .46));
      photo = { x: 0, y: 0, w, h: photoHeight };
      textX = p;
      max = w - p * 2;
      contentStart = photoHeight + Math.round(p * (hasCompactSecondary ? .55 : .75));
      available = h - p - contentStart;
    }
  } else {
    const ratio = roomy ? theme.ratio * .8 : hasCompactSecondary ? Math.max(.38, theme.ratio - .08) : theme.ratio;
    const photoWidth = side ? Math.round(w * ratio) : w - p * 2;
    const photoHeight = side ? h - p * 2 : Math.round(h * ratio);
    photo = { x: side ? w - p - photoWidth : p, y: p, w: photoWidth, h: photoHeight };
    textX = p;
    max = side ? w - photoWidth - p * 3 : w - p * 2;
    contentStart = side ? p : photo.y + photoHeight + Math.round(p * (hasCompactSecondary ? .55 : 1));
    available = h - p - contentStart;
  }

  const captionSize = Math.round(unit * .028);
  const priceSize = Math.round(unit * (variant === 'vermilion' ? .074 : .065));
  const detailSize = Math.round(unit * .032);
  const captionFont = `650 ${captionSize}px ${FONT}`;
  const detailFont = `550 ${detailSize}px ${FONT}`;
  const priceFont = `700 ${priceSize}px ${FONT}`;
  const twoLines = text => { const wrapped = wrapText(measure, detailFont, text, max); return wrapped.length > 2 ? [wrapped[0], wrapped.slice(1).join('')] : wrapped; };

  const secondary = [['name', facts.name !== title ? facts.name : ''], ['selling', selling], ['offer', offer]]
    .filter(([, text]) => text)
    .flatMap(([role, text]) => {
      if (!roomy) return [[role, text]];
      return twoLines(text).map(line => [role, line]);
    });
  const dayText = facts.day ?? '';
  const dayLines = roomy && dayText ? twoLines(dayText) : [dayText];
  const fixedHeight = unit * .062 + priceSize * 1.34 + detailSize * (2.6 + secondary.length * 1.24 + (dayLines.length - 1) * 1.32);
  let size = Math.floor(unit * .086);
  let titleLines;
  while (true) {
    titleLines = wrapText(measure, `750 ${size}px ${headlineFont}`, title, max);
    const fits = fixedHeight + size * (titleLines.length * 1.10 + .40) <= available;
    const orphan = hasOrphanLine(titleLines);
    if ((fits && !orphan) || size <= TITLE_MIN) break;
    size -= 2;
  }
  const blockHeight = fixedHeight + size * (titleLines.length * 1.10 + .40);
  const lines = [];
  const put = (role, text, font, fontSize, y, color) => lines.push({
    role, text, font, size: fontSize, x: textX, y, maxWidth: max, width: measure(font, text), color,
  });

  const alignFactor = variant === 'forest' && !side ? .82 : variant === 'editorial' ? .42 : .53;
  let y = contentStart + Math.max(0, (available - blockHeight) * alignFactor);
  const rule = { x: textX, y: y - unit * .015, w: unit * .09, h: Math.max(2, unit * .004) };
  put('caption', brand || (provisional ? '海报首稿' : theme.tab), captionFont, captionSize, y, 'accent');
  y += unit * .062;
  const titleFont = `750 ${size}px ${headlineFont}`;
  for (const line of titleLines) {
    put('title', line, titleFont, size, y, 'ink');
    y += size * 1.10;
  }
  y += size * .40;
  for (const [role, text] of secondary) {
    put(role, text, detailFont, detailSize, y, 'ink');
    y += detailSize * 1.24;
  }
  if (!provisional) {
    put('price', facts.price == null ? '' : money(facts.price), priceFont, priceSize, y, 'accent');
    y += priceSize * 1.34;
    for (const line of dayLines) {
      put('day', line, detailFont, detailSize, y, 'ink');
      y += detailSize * 1.32;
    }
    put('scope', facts.scope ? scopeLabel(facts.scope) : '', detailFont, detailSize, y, 'ink');
  }
  // 有促销时在照片右上角放醒目角标：超过 12 字时角标只提炼核心活动词避免截断成「…」，全部限制条件完整印在下方文字层。
  const badgeText = offer.length <= 12 ? offer : (offer.split('·')[0].length <= 12 ? offer.split('·')[0] : offer.slice(0, 11) + '…');
  const promoBadge = !provisional && offer ? {
    text: badgeText,
    x: photo.x + photo.w - Math.round(unit * .03),
    y: photo.y + Math.round(unit * .03),
    fontSize: Math.round(unit * .031),
  } : null;

  return {
    w, h, p, unit, side, roomy, variant, theme, headlineFont, photo, rule, lines, max, contentStart, available, blockHeight, promoBadge,
    title: { size, count: titleLines.length, text: title, lines: titleLines }, provisional,
  };
}
