// 导出前逐图校样：拿 art() 实际排出的每一行文字（layoutArt 的结果），逐张核对价格、活动条件和边界。
// 纯函数，不读 DOM；「背景太花」的分数由浏览器取像素后传入，只提示不阻断。
import { money } from './workflow.mjs?v=202612043';
import { hasOrphanLine, TITLE_MIN } from './layout.mjs?v=202612043';

// 文字比可排宽度宽 4% 以上，fillText 就会把它横向压扁，肉眼可见变形。
export const SQUEEZE = 1.04;
// 照片区平均亮度梯度（0–1）。示例照片约 0.03–0.06，花纹墙面、杂物堆一类在 0.12 以上。
export const BUSY_LIMIT = 0.12;

const roleNames = {
  caption: '店名', title: '标题', name: '商品名', selling: '卖点', offer: '活动', price: '价格', day: '上新时间', scope: '销售范围',
};
const conditions = new Set(['offer', 'day', 'scope']);
const short = text => (text.length > 14 ? text.slice(0, 13) + '…' : text);
const cents = value => Math.round(Number(value) * 100);

// 明确在报价的写法：¥28、售价 28、仅售 28……；标题里「28 元」也算报价。
// 活动文案（「满 30 元减 5 元」「第二杯 ¥10」）本来就会出现别的金额，不在此检查。
export function statedPrices(text, { bareYuan = false } = {}) {
  const normalized = text.normalize('NFKC');
  const marked = [...normalized.matchAll(/(?:¥|售价|价格|定价|仅售|只要|现价)\s*[:：]?\s*(\d{1,6}(?:\.\d{1,2})?)(?![\d.])/g)].map(m => cents(m[1]));
  const yuan = bareYuan ? [...normalized.matchAll(/(?<![\d.¥])(\d{1,6}(?:\.\d{1,2})?)\s*(?:元|块)/g)].map(m => cents(m[1])) : [];
  return [...new Set([...marked, ...yuan])];
}

const box = line => ({ x: line.x, y: line.y, w: Math.max(1, Math.min(line.width, line.maxWidth)), h: line.size * 1.15 });
const union = rects => {
  if (!rects.length) return null;
  const x = Math.min(...rects.map(r => r.x));
  const y = Math.min(...rects.map(r => r.y));
  return { x, y, w: Math.max(...rects.map(r => r.x + r.w)) - x, h: Math.max(...rects.map(r => r.y + r.h)) - y };
};

export const offerResolutionPending = offerInfo => Boolean(
  offerInfo && !offerInfo.resolved && (offerInfo.ambiguous || offerInfo.conflict || offerInfo.unparsed?.length)
);

export function proofCheck(layout, { channelId, facts, copy = '', branding = null, offerInfo = null, offerConfirmed = false, busy = null }) {
  const issues = [];
  // role：问题出在哪一行（title、price、day、offer、copy……），界面据此跳到对应的修改入口。
  const add = (kind, severity, message, rect = null, fixable = false, role = null) => issues.push({ channelId, kind, severity, message, rect, fixable, role });
  const { h, w, p, lines } = layout;
  const price = lines.find(line => line.role === 'price');
  const titleRect = union(lines.filter(line => line.role === 'title').map(box));
  const conditionRect = role => { const line = lines.find(item => item.role === role); return line ? box(line) : null; };

  // 1. 售价与条件齐全。
  if (!layout.provisional) {
    if (facts.price == null || !price?.text) add('price', 'block', '缺少售价', price ? box(price) : null, false, 'price');
    else if (price.text !== money(facts.price)) add('price', 'block', `价格写成 ${price.text}，应为 ${money(facts.price)}`, box(price), false, 'price');
    if (!facts.day) add('condition', 'block', '缺少上新时间', conditionRect('day'), false, 'day');
    if (!facts.scope) add('condition', 'block', '缺少销售范围（仅堂食、仅外卖或两者都有）', conditionRect('scope'), false, 'scope');
  }

  // 1.5 原文促销事实核对：未覆盖或歧义促销在店主明确补入/纠正前一律阻断（仅勾选已读不可放行）；
  // 否定促销不得泄露；已确认的完整条件必须在图片文字层与渠道文案中完整一致可读。
  if (!layout.provisional) {
    const renderedOffer = lines.filter(line => line.role === 'offer').map(line => line.text).join('');
    const currentOffer = String(branding?.offer ?? renderedOffer ?? '').trim();
    const norm = text => String(text ?? '').replace(/\s+/g, '');

    if (offerResolutionPending(offerInfo)) {
      add('condition', 'block', offerInfo.reviewReason || '促销存在未覆盖内容或歧义，请补入或确认最终条件后再导出', conditionRect('offer'), false, 'offer');
    } else if (offerInfo && (offerInfo.ambiguous || offerInfo.unparsed?.length) && !offerConfirmed) {
      add('condition', 'block', offerInfo.reviewReason || '促销规则尚未确认，请核对后再导出', conditionRect('offer'), false, 'offer');
    }

    if (offerInfo) {
      const allText = [layout.title?.text ?? '', renderedOffer, currentOffer, copy].join('\n');
      for (const denied of offerInfo.negated ?? []) {
        if (!denied || /^(?:不做|不要|无|没有|取消)?(?:促销|优惠|活动|打折|折扣)$/.test(denied)) continue;
        if (allText.includes(denied)) {
          add('offer-negated', 'block', `包含原文已否定的优惠「${denied}」`, conditionRect('offer') ?? titleRect, false, 'offer');
        }
      }
    }

    if (currentOffer) {
      if (norm(renderedOffer) !== norm(currentOffer)) {
        add('condition', 'block', `成品图未完整印出活动条件「${currentOffer}」`, conditionRect('offer'), false, 'offer');
      }
      if (copy && !copy.includes(currentOffer)) {
        add('condition', 'block', `渠道文案未包含完整活动条件「${currentOffer}」`, conditionRect('offer'), false, 'copy');
      }
      const mustHave = [...new Set([...(offerInfo?.limits ?? []), ...(offerInfo?.requiredTerms ?? [])])];
      for (const term of mustHave) {
        if (!currentOffer.includes(term) || !renderedOffer.includes(term) || (copy && !copy.includes(term))) {
          add('condition', 'block', `活动限制「${term}」未完整出现在图或文案中`, conditionRect('offer'), false, 'offer');
        }
      }
    }
  }

  // 1.6 销售范围与文案一致性：仅限外卖时不得邀请顾客到店/进店/来店里。
  if (!layout.provisional && facts.scope === 'delivery') {
    const textCheck = [layout.title?.text ?? '', copy].join('\n');
    if (/到店|来店|进店|店里|店内|坐坐|打卡|上桌/.test(textCheck)) {
      add('scope-copy', 'block', '仅限外卖的物料包含到店邀请文案', titleRect, false, 'copy');
    }
  }

  // 2. 错价：标题、商品名、卖点、店名和渠道文案里写的价格必须等于已确认售价。
  if (facts.price != null) {
    const wrongIn = (text, bareYuan) => statedPrices(text, { bareYuan }).find(value => value !== facts.price);
    const titleWrong = wrongIn(layout.title.text, true);
    if (titleWrong != null) add('price', 'block', `标题写着 ${money(titleWrong)}，与售价 ${money(facts.price)} 不一致`, titleRect, false, 'title');
    for (const line of lines) {
      if (!['caption', 'name', 'selling'].includes(line.role)) continue;
      const wrong = wrongIn(line.text, false);
      if (wrong != null) add('price', 'block', `${roleNames[line.role]}「${short(line.text)}」写着 ${money(wrong)}，与售价 ${money(facts.price)} 不一致`, box(line), false, line.role);
    }
    const copyWrong = wrongIn(copy, false);
    if (copyWrong != null) add('price', 'block', `渠道文案写着 ${money(copyWrong)}，与售价 ${money(facts.price)} 不一致`, null, false, 'copy');
  }

  // 3. 越界：文字超出安全边距（可能被裁掉）或被横向压扁。
  const safeBottom = h - p * .5;
  // 标题已缩到下限仍放不下：价格和条件被挤进边距，标题小到看不清。
  let pushed = !layout.provisional && layout.blockHeight - layout.available > 1;
  if (pushed) {
    add('title-push', 'block', `文字放不下：标题被缩到 ${layout.title.size}px，价格和条件被挤到边缘`,
      union([titleRect, price && box(price)].filter(Boolean)), true, 'title');
  }
  for (const line of lines) {
    if (!line.text) continue;
    const squeezed = line.width > line.maxWidth * SQUEEZE;
    const cropped = line.y < 0 || line.y + line.size > safeBottom || line.x + Math.min(line.width, line.maxWidth) > w;
    if (!squeezed && !cropped) continue;
    const what = `${roleNames[line.role]}「${short(line.text)}」`;
    const how = cropped ? '超出画面，会被裁掉' : '太长，被横向压扁';
    if (line.role === 'price' && cropped && (pushed || layout.title.size <= TITLE_MIN)) {
      if (!pushed) add('title-push', 'block', `标题占了 ${layout.title.count} 行，把价格挤出画面`, union([titleRect, box(line)].filter(Boolean)), true, 'title');
      pushed = true;
    } else if (conditions.has(line.role)) {
      add('condition', 'block', `活动条件 ${what}${how}`, box(line), true, line.role);
    } else {
      add('overflow', 'block', `${what}${how}`, box(line), true, line.role);
    }
  }

  // 3.5 孤字检查：多行标题若最后一行仍只剩 1 个孤字，拦下并支持换留两行版式修复。
  const titleLineTexts = lines.filter(line => line.role === 'title').map(line => line.text);
  if (!layout.provisional && hasOrphanLine(titleLineTexts)) {
    add('orphan', 'block', `标题最后一行只剩孤字「${titleLineTexts.at(-1)}」`, titleRect, true, 'title');
  }

  // 4. 只提示：标题缩得太小（可一键切换留两行版式增大主标题）、背景太花。
  if (!layout.provisional && !pushed && layout.title.size < layout.unit * .04) {
    add('small-title', 'warn', `标题已缩到 ${layout.title.size}px，远看不清`, titleRect, true, 'title');
  }
  if (busy != null && busy > BUSY_LIMIT) add('busy', 'warn', '背景偏花，商品可能不够突出（只提示，不影响导出）', { ...layout.photo });
  return issues;
}

export const blocking = issues => issues.filter(issue => issue.severity === 'block');

// 一键修复只换「留两行」版式（缩小照片区、条件折两行、标题字号随之重排），不改任何文字。
export function fixFor(settings = {}, issues = []) {
  if (settings.fit === 'roomy' || !issues.some(issue => issue.fixable)) return null;
  return { ...settings, fit: 'roomy' };
}

// 照片区「花不花」：缩小后的灰度图上，相邻像素亮度差的平均值（0–1）。
export function busyScore(rgba, width, height) {
  if (width < 2 || height < 2) return 0;
  const luma = new Float32Array(width * height);
  for (let i = 0; i < luma.length; i++) luma[i] = (rgba[i * 4] * .299 + rgba[i * 4 + 1] * .587 + rgba[i * 4 + 2] * .114) / 255;
  let sum = 0;
  let count = 0;
  for (let y = 0; y < height - 1; y++) {
    for (let x = 0; x < width - 1; x++) {
      const i = y * width + x;
      sum += Math.abs(luma[i] - luma[i + 1]) + Math.abs(luma[i] - luma[i + width]);
      count += 2;
    }
  }
  return sum / count;
}
