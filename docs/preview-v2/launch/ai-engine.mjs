// 浏览器本地规则与模板引擎：一句话解析、分口味/促销/渠道模板文案、选区改写、商品照取色、标题溢出检测。
// 纯函数，不依赖 DOM，可在 Node 中单独测试；GitHub Pages 无后端时在本机完成，并明确标注为模板文案。
import { money, noteAmbiguities, parseOffer, ruleFacts, scopeLabel, validatedCopy } from './workflow.mjs?v=202612043';

export const channelWords = {
  menu: /菜单|点单/,
  poster: /柜台|海报|门店屏|立牌|展架/,
  banner: /banner|横幅|首页图|头图/i,
  social: /朋友圈|社交|小红书|动态|社群/,
  delivery: /外卖主图|外卖图|美团|饿了么/,
};
export const channelNames = { menu: '店内菜单', poster: '柜台海报', banner: '门店 Banner', social: '朋友圈图文', delivery: '外卖主图' };

export const tones = {
  fresh: { label: '清爽', words: /清爽|清新|清透|夏|冰|冷萃|气泡/ },
  warm: { label: '温暖', words: /温暖|暖|冬|热|治愈|可可/ },
  lively: { label: '活泼', words: /活泼|活力|俏皮|热闹|元气|可爱/ },
  premium: { label: '质感', words: /高级|质感|精致|简约|克制|手冲/ },
};

const verbs = /帮我|帮忙|请|做|生成|设计|制作|海报|照片|图片|一张|这张|物料|一版|两版|用这|把/;
const dayWord = /^(?:\d{4}-\d{2}-\d{2}|(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]|[本这下]?(?:周|星期)[一二三四五六日天]|[本这下]?周末|今天|明天|后天|今日|明日|后日)/;
const namePrefix = /^(?:新上|上新|新品|上了|新推出|推出|上架|开卖|主推|上)/;

// 从「桂花拿铁 26 元 周六上新」「冬季热可可，22 元」「明天新上生椰抹茶拿铁」这类自由写法里找商品名。
function looseName(text) {
  const clean = text.normalize('NFKC').trim();
  const patterns = [
    /(?:新上|上新|新品|上了|新推出|推出|主推|上架|开卖)[:：]?\s*([\p{Script=Han}A-Za-z][\p{Script=Han}A-Za-z ]{1,15}?)(?=[，,。；;\s]|\d|$)/u,
    /^([\p{Script=Han}A-Za-z][\p{Script=Han}A-Za-z]{1,15}?)(?=\s*[，,]?\s*[¥￥]?\d)/u,
  ];
  for (const pattern of patterns) {
    let value = clean.match(pattern)?.[1]?.trim();
    if (!value) continue;
    value = value.replace(dayWord, '').replace(namePrefix, '').trim();
    if (value.length >= 2 && !verbs.test(value) && !dayWord.test(value)) return value.slice(0, 36);
  }
  return '';
}

export function parseInstruction(text = '') {
  const note = String(text).slice(0, 300);
  const facts = ruleFacts(note);
  let nameUncertain = false;
  if (!facts.name) {
    facts.name = looseName(note);
    if (facts.name) nameUncertain = true;
  } else if (!/(?:商品名|品名)\s*[:：]/.test(note) && (facts.name.length > 12 || /[的了着]/.test(facts.name))) {
    nameUncertain = true;
  }
  const offerInfo = parseOffer(note, facts);
  const offer = offerInfo.offer;
  const ambiguous = noteAmbiguities(note);
  const requested = Object.keys(channelWords).filter(id => channelWords[id].test(note));
  if (requested.includes('delivery') && !facts.scope && !/仅限堂食|仅堂食|不做外卖/.test(note)) facts.scope = 'all';
  const tone = Object.keys(tones).find(id => tones[id].words.test(note)) ?? 'fresh';
  const offerNeedsCheck = Boolean(offer || offerInfo.ambiguous || offerInfo.unparsed.length || offerInfo.conflict);
  const uncertain = [
    ...(nameUncertain ? ['name'] : []),
    ...(facts.price != null ? ['price'] : []),
    ...(facts.day ? ['day'] : []),
    ...(!facts.scope ? ['scope'] : []),
    ...(offerNeedsCheck ? ['offer'] : []),
  ];
  const recognized = [
    { id: 'name', label: '商品', value: facts.name, missing: '待补充商品名', check: nameUncertain },
    { id: 'price', label: '售价', value: facts.price == null ? '' : money(facts.price), missing: ambiguous.price ? '出现多个价格' : '待补充售价', check: true },
    { id: 'day', label: '上新', value: facts.day, missing: ambiguous.day ? '出现多个日期' : '待补充日期', check: true },
    { id: 'scope', label: '范围', value: facts.scope ? scopeLabel(facts.scope) : '', missing: '待确认销售范围', check: !facts.scope },
    ...(offer || offerInfo.ambiguous || offerInfo.unparsed.length || offerInfo.negated.length ? [{ id: 'offer', label: '促销', value: offer || (offerInfo.ambiguous ? '待补入/核实' : '无促销'), check: offerNeedsCheck }] : []),
    { id: 'channels', label: '渠道', value: requested.length ? requested.map(id => channelNames[id]).join('、') : '全部渠道' },
    { id: 'tone', label: '语气', value: tones[tone].label },
  ];
  return { facts, branding: { brand: '', selling: '', offer }, offer, offerInfo, channels: requested, tone, ambiguous, uncertain, recognized, note };
}

export const firstQuestion = facts => !facts.name ? ['name', '这款商品叫什么？']
  : facts.price == null ? ['price', '这款卖多少钱？'] : !facts.day ? ['day', '哪天开始上新？']
  : !facts.scope ? ['scope', '只做堂食、仅限外卖，还是堂食外卖都有？'] : null;

const toneSets = {
  fresh: {
    menu: { title: '清爽新口味', body: '入口清透顺滑，适合配一段轻松时光。' },
    poster: { title: '来一杯清爽', body: '清透顺口不腻，给午后添一点轻盈。' },
    banner: { title: '清爽上架', body: '清透新口味，欢迎到店尝鲜。' },
    social: { title: '今日份清爽', body: '清透顺口的一杯，适合和朋友慢慢聊。' },
    delivery: { title: '清爽解乏一杯', body: '清透冰爽不厚重，忙碌间隙随手来一杯。' },
  },
  warm: {
    menu: { title: '暖心新口味', body: '温润顺口回香，适合慢慢喝完一整杯。' },
    poster: { title: '捧一杯温暖', body: '温润绵长不甜腻，给微凉时光留一点暖意。' },
    banner: { title: '暖意上架', body: '温润新口味，欢迎来店里坐坐。' },
    social: { title: '微凉的暖意', body: '捧在手心的一杯，适合和朋友慢慢聊。' },
    delivery: { title: '温暖顺口一杯', body: '温润香醇好入口，在工位也能慢下来。' },
  },
  lively: {
    menu: { title: '新口味报到', body: '味道明亮有活力，点一杯试试看！' },
    poster: { title: '元气满满', body: '明亮好喝的一杯，给日常加点轻快能量！' },
    banner: { title: '新口味来啦', body: '元气风味上线，欢迎来尝鲜！' },
    social: { title: '快来尝鲜', body: '新口味上桌啦，约上朋友一起来碰杯！' },
    delivery: { title: '元气随手点', body: '明亮爽口提神，午后加满好心情！' },
  },
  premium: {
    menu: { title: '风味新作入列', body: '风味层次分明，尾韵干净值得细品。' },
    poster: { title: '值得细品', body: '层次分明的风味，留给懂得慢下来的你。' },
    banner: { title: '当季风味新作', body: '风味均衡干净，诚邀细细品鉴。' },
    social: { title: '慢慢品一杯', body: '层次分明的新风味，适合安静的午后时光。' },
    delivery: { title: '质感风味一杯', body: '入口利落余韵悠长，随时享受好风味。' },
  },
};

// 按口味特征定制模板句：只使用商品名或已确认卖点里出现过的风味词，绝不虚构配料。
const flavorProfiles = [
  {
    test: t => /椰/.test(t) && /抹茶/.test(t),
    copy: {
      menu: { title: '茶香遇清椰', body: '微苦茶韵揉进清甜椰香，冰爽顺滑不腻口。' },
      poster: { title: '清冽茶香椰韵', body: '一口清甜椰香，尾韵回甘的清新特调。' },
      banner: { title: '茶椰清新上桌', body: '清甜椰香遇上微苦茶韵，午后解腻首选。' },
      social: { title: '这杯清香太顺口', body: '清甜椰香衬出细腻茶韵，冰凉轻盈很解乏。' },
      delivery: { title: '冰爽茶椰不腻', body: '清甜椰香交织细腻茶感，点单解腻刚好。' },
    },
  },
  {
    test: t => /抹茶/.test(t),
    copy: {
      menu: { title: '微苦清雅茶香', body: '入口细腻清苦回甘，茶香干净轻盈。' },
      poster: { title: '一抹清雅茶韵', body: '鲜爽微苦与顺滑奶香平衡，耐喝不腻。' },
      banner: { title: '清新茶韵新作', body: '细腻茶香入口回甘，给日常添点清凉。' },
      social: { title: '清爽茶香上线', body: '细腻回甘的一杯，配着阳光慢慢喝真舒服。' },
      delivery: { title: '回甘茶香一杯', body: '微苦回甘不厚重，办公午后提神解腻。' },
    },
  },
  {
    test: t => /桂花/.test(t),
    copy: {
      menu: { title: '淡雅花香入杯', body: '清甜花香融入顺滑杯底，温柔耐喝。' },
      poster: { title: '把花香装进杯里', body: '入口清雅带甜韵，余香柔和绵长。' },
      banner: { title: '花香风味上桌', body: '柔和花香与醇厚底韵交融，欢迎品尝。' },
      social: { title: '满杯温柔花香', body: '喝一口自带清雅花香，约上朋友来尝尝吧。' },
      delivery: { title: '清甜花香一杯', body: '柔和花香解乏不甜腻，午后随手来一杯。' },
    },
  },
  {
    test: t => /草莓|莓/.test(t),
    copy: {
      menu: { title: '明亮果香酸甜', body: '清甜果香轻盈爽口，一口喝出好心情。' },
      poster: { title: '鲜亮果香来袭', body: '酸甜平衡不粘腻，视觉与口感都清爽。' },
      banner: { title: '酸甜果香新作', body: '轻盈明亮的果香风味，欢迎进店尝鲜。' },
      social: { title: '这杯果香好明亮', body: '酸甜轻快的一杯，和好友分享刚刚好。' },
      delivery: { title: '酸甜清爽一杯', body: '明亮果香唤醒午后，冰爽解腻好入口。' },
    },
  },
  {
    test: t => /青梅|柠檬|西柚|柚|柑|橘|橙/.test(t),
    copy: {
      menu: { title: '果酸利落生津', body: '清脆果酸带来通透冰感，喝完唇齿留香。' },
      poster: { title: '清爽果感解腻', body: '通透清凉的酸甜层次，一扫闷热疲惫。' },
      banner: { title: '清冽果感上线', body: '利落果香清爽解暑，来店里试一杯。' },
      social: { title: '一口冰凉透心', body: '酸甜利落很解渴，适合午后醒醒神。' },
      delivery: { title: '冰爽果香解腻', body: '清透果酸不甜腻，佐餐或下午茶都合适。' },
    },
  },
  {
    test: t => /气泡|苏打/.test(t),
    copy: {
      menu: { title: '细腻气泡爽口', body: '绵密气泡在舌尖轻快跳动，清凉利落。' },
      poster: { title: '气泡感拉满', body: '冰凉气泡遇上明亮风味，一口清透醒神。' },
      banner: { title: '冰爽气泡上桌', body: '轻盈气泡清爽不厚重，欢迎来尝鲜。' },
      social: { title: '噗嗤一下好清爽', body: '细腻气泡冰冰凉凉，下午来一杯太痛快。' },
      delivery: { title: '冰爽气泡醒神', body: '清冽气泡直冲脑门，午后提神解乏。' },
    },
  },
  {
    test: t => /冷萃/.test(t),
    copy: {
      menu: { title: '低温慢萃清冽', body: '长时间冷浸带来干净顺滑，尾韵清甜柔和。' },
      poster: { title: '干净顺滑冷浸', body: '低苦柔和的清冽层次，越喝越顺口。' },
      banner: { title: '慢萃风味上桌', body: '干净清冽的顺滑口感，欢迎到店细品。' },
      social: { title: '慢萃出的好顺滑', body: '干净利落没有杂味，冰饮党一定会爱上。' },
      delivery: { title: '清冽慢萃提神', body: '顺滑回甘不刺激，随时来一杯清醒状态。' },
    },
  },
  {
    test: t => /手冲|耶加|瑰夏|埃塞|哥伦比亚/.test(t),
    copy: {
      menu: { title: '干净层次手艺', body: '现点现滤保留清透风味，冷热皆有变化。' },
      poster: { title: '一杯见风土', body: '从热饮到微凉展现不同风味层次，值得细品。' },
      banner: { title: '当季单品手艺', body: '干净透亮的层次风味，静待懂杯之人。' },
      social: { title: '坐下来细细品', body: '温度变化间风味层层展开，适合安静慢饮。' },
      delivery: { title: '清透单品风味', body: '干净回甘不厚重，日常也能喝到好风味。' },
    },
  },
  {
    test: t => /奶油|云朵|海盐|芝士/.test(t),
    copy: {
      menu: { title: '绵密顺滑微甜', body: '轻盈绵密顶层包裹醇厚杯底，顺滑不腻。' },
      poster: { title: '云朵般绵密', body: '入口柔和香醇，每一口都顺滑饱满。' },
      banner: { title: '绵密风味上桌', body: '轻盈绵密与醇香交织，欢迎进店尝鲜。' },
      social: { title: '第一口就好绵密', body: '顺滑柔和不厚重，给自己留一段甜润时光。' },
      delivery: { title: '绵密顺滑一杯', body: '醇厚柔和解乏，忙里偷闲的好慰藉。' },
    },
  },
  {
    test: t => /可可|摩卡|焦糖|榛果|拿铁|燕麦/.test(t),
    copy: {
      menu: { title: '醇厚顺滑平衡', body: '香醇柔和与细腻奶感交融，顺口耐喝。' },
      poster: { title: '醇香丝滑上线', body: '平衡顺滑的浓郁风味，冷热都很迷人。' },
      banner: { title: '醇香新作来袭', body: '丝滑醇厚好入口，欢迎来尝新口味。' },
      social: { title: '醇厚丝滑这一杯', body: '香浓顺口刚刚好，和朋友一人一杯很惬意。' },
      delivery: { title: '醇香丝滑解乏', body: '浓郁平衡不腻口，日常提神好搭档。' },
    },
  },
];

// 有促销时给社交/外卖等渠道自然加上同行分享口吻（不重复写数字/日期，具体活动规则由结构化角标呈现）。
function promoTail(offer, channelId) {
  if (!offer) return '';
  if (/买[一二两三\d]+送|第[二2]杯/.test(offer)) {
    if (channelId === 'social') return '拉上同行好友一人一杯刚刚好。';
    if (channelId === 'delivery') return '顺手和身边搭子一起拼单更开心。';
  }
  if (/满.+减|立减|直降|折/.test(offer) && channelId === 'social') return '趁着上新叫上朋友一起来尝尝。';
  return '';
}

// 仅限外卖时彻底清除到店/进店/坐坐/上桌邀请，确保渠道文案与销售范围一致。
function adaptForDelivery(text) {
  return String(text)
    .replace(/欢迎(?:到店|进店|来店里?)(?:尝鲜|细品|坐坐|看看|打卡)/g, '线上下单尝鲜')
    .replace(/来店里(?:试一杯|坐坐|尝尝看吧?)/g, '线上下单尝一杯')
    .replace(/新口味上桌啦/g, '新口味上线啦')
    .replace(/上桌/g, '上线')
    .replace(/路过记得进来坐坐/g, '忙碌间隙随手点单')
    .replace(/约上朋友来店里/g, '拉上身边搭子一起点单')
    .replace(/来坐坐吧/g, '随手点一杯吧')
    .replace(/(?:到店|进店|来店里?|店里|店内|坐坐)/g, '线上下单');
}

// 分口味、分语气、分促销的整套模板文案。结果仍经 validatedCopy 校验，绝不引入未确认配料、价格或日期。
export function toneCopy(facts, tone = 'fresh', branding) {
  const base = toneSets[tone] ?? toneSets.fresh;
  const confirmed = [facts?.name ?? '', branding?.selling ?? ''].join(' ');
  const profile = flavorProfiles.find(item => item.test(confirmed));
  const offer = branding?.offer ?? '';
  const deliveryOnly = facts?.scope === 'delivery';
  const polish = text => deliveryOnly ? adaptForDelivery(text) : text;
  const merged = Object.fromEntries(Object.keys(base).map(id => {
    const entry = profile?.copy[id] ?? base[id];
    const extra = promoTail(offer, id);
    const body = polish(extra && entry.body.length + extra.length <= 42 ? entry.body.replace(/[。！!]$/, '，') + extra : entry.body);
    return [id, { title: polish(entry.title), body }];
  }));
  const checked = validatedCopy(merged, facts, branding);
  if (Object.keys(checked).length >= 4) return checked;
  const fallback = Object.fromEntries(Object.entries(base).map(([id, entry]) => [id, { title: polish(entry.title), body: polish(entry.body) }]));
  return { ...validatedCopy(fallback, facts, branding), ...checked };
}

const titleLimits = { menu: 12, poster: 12, banner: 9, social: 10, delivery: 10 };
export const titleLimit = baseId => titleLimits[baseId] ?? 12;
export const titleOverflow = (title, baseId) => [...String(title ?? '')].length > titleLimit(baseId);

const claim = /[¥￥%％\d]|[一二两三四五六七八九十百千]+\s*(?:元|块|折)|售价|折扣|优惠|免费|半价|限量|特价|秒杀|今天|明天|后天|周[一二三四五六日天]|星期|本周|下周|周末|月\s*\d|外卖|堂食|送到家|配送/;
// 改写候选不得引入任何未确认的价格、日期或销售范围。
export const safeCandidate = text => Boolean(text) && !claim.test(text.normalize('NFKC'));

const pick = (list, seed, avoid) => {
  const options = list.filter(item => item && item !== avoid && safeCandidate(item));
  return options.length ? options[Math.abs(seed) % options.length] : '';
};
const trimTo = (text, limit) => [...text].slice(0, limit).join('');

function shorterTitle(text, name, limit) {
  const parts = text.split(/[\s，,。！!、·]+/).filter(Boolean);
  const short = parts.find(part => [...part].length <= limit && safeCandidate(part));
  if (short && short !== text) return short;
  if (name && [...name].length <= limit && name !== text) return name;
  return trimTo(name || text, limit);
}

// 选中一句后的两种写法：简洁直给 / 轻松亲切。mode 可为 shorter、livelier，seed 用于「换一批」。
export function rewriteCandidates({ text = '', kind = 'title', facts = {}, baseId = 'poster', mode = '', seed = 0 }) {
  const name = facts.name ?? '';
  const source = String(text).trim();
  const limit = titleLimit(baseId);
  let direct;
  let friendly;
  if (kind === 'title') {
    direct = pick([name, `新品${name}`, `${name}上新`, `${name}已上架`], seed, source);
    friendly = pick([`来杯${name}吧`, `今日份${name}`, `和${name}见个面`, `想喝${name}吗`], seed, source);
    if (mode === 'shorter') {
      direct = shorterTitle(source || name, name, Math.min(limit, 8));
      friendly = pick([`嗨，${name}`, `${name}来了`, name], seed + 1, direct) || direct;
    } else if (mode === 'livelier') {
      direct = pick([`${name}来啦！`, `${name}，冲！`], seed, source);
      friendly = pick([`快来尝尝${name}`, `今天就想喝${name}`, `一起喝${name}呀`], seed, source);
    }
    direct = direct ? trimTo(direct, 36) : '';
    friendly = friendly ? trimTo(friendly, 36) : '';
  } else {
    const deliveryOnly = facts?.scope === 'delivery';
    const directSet = deliveryOnly
      ? ['新品上线，欢迎线上下单。', '新口味已上，手机随手来一杯。', '新品上架，随时下单了解。', '一杯新风味，线上下单试试看。']
      : ['新品上架，欢迎点单。', '新口味已上，欢迎来尝。', '门店新品，欢迎了解。', '一杯新风味，等你来试。'];
    const friendlySet = deliveryOnly
      ? ['忙里偷闲点一杯，给自己留一段好时光。', '和身边搭子一起拼单，慢慢喝一杯吧。', '忙了一天，随手点一杯犒劳自己吧。', '在工位或家里，慢慢享受这一杯。']
      : ['路过记得进来坐坐，给自己留一杯好时光。', '约上朋友来店里，慢慢喝一杯吧。', '忙了一天，来一杯犒劳自己吧。', '找个舒服的位置，慢慢享受这一杯。'];
    direct = pick(directSet, seed, source);
    friendly = pick(friendlySet, seed, source);
    if (mode === 'shorter') {
      const first = source.split(/[，,。！!]/).find(part => part.trim().length >= 4);
      direct = first && safeCandidate(first) ? first.trim() + '。' : pick(directSet, seed + 1, source);
      friendly = pick(deliveryOnly ? ['随手点一杯吧。', '线上下单尝尝。', '等你来点单。'] : ['来坐坐吧。', '来尝一杯吧。', '等你来喝。'], seed, source);
    } else if (mode === 'livelier') {
      direct = pick([deliveryOnly ? '新口味上线啦，快来点单！' : '新口味上桌啦，快来尝！', '好喝的新品来啦！'], seed, source);
      friendly = pick(deliveryOnly
        ? ['约上身边搭子，一起点一杯吧！', '这份快乐，从这一杯开始！', '别犹豫，线上下单尝尝看吧！']
        : ['约上好朋友，一起来喝一杯吧！', '这份快乐，从这一杯开始！', '别犹豫，来店里尝尝看吧！'], seed, source);
    }
  }
  return [
    { id: 'direct', label: mode === 'shorter' ? '更短 · 简洁直给' : mode === 'livelier' ? '更活泼 · 直给' : '简洁直给', text: direct },
    { id: 'friendly', label: mode === 'shorter' ? '更短 · 轻松亲切' : mode === 'livelier' ? '更活泼 · 亲切' : '轻松亲切', text: friendly },
  ].filter(candidate => candidate.text && safeCandidate(candidate.text));
}

// ———— 取色配版 ————
const hex = rgb => '#' + rgb.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
const parse = value => [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16));
const mix = (rgb, target, amount) => rgb.map((v, i) => v + (target[i] - v) * amount);
const luminance = rgb => {
  const [r, g, b] = rgb.map(v => { const c = v / 255; return c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; });
  return .2126 * r + .7152 * g + .0722 * b;
};
export function contrastRatio(a, b) {
  const [x, y] = [luminance(parse(a)), luminance(parse(b))].sort((m, n) => n - m);
  return (x + .05) / (y + .05);
}
function saturation([r, g, b]) {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const light = (max + min) / 2;
  return max === min ? 0 : (max - min) / (1 - Math.abs(2 * light - 1));
}

function towards(color, against, target, step) {
  let value = color;
  for (let i = 0; i < 12 && contrastRatio(hex(value), against) < target; i++) value = mix(value, step, .16);
  return hex(value);
}

export const fallbackPalette = { id: 'contrast', label: '高对比', paper: '#16233a', ink: '#ffffff', accent: '#8fb6ff' };

// 从 RGBA 像素统计主色，给出「原片同色」「高对比」两套配色。无可用像素时返回 null。
export function paletteFromPixels(data) {
  const buckets = new Map();
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const rgb = [data[i], data[i + 1], data[i + 2]];
    const key = rgb.map(v => v >> 4).join(',');
    const entry = buckets.get(key) ?? { count: 0, sum: [0, 0, 0] };
    entry.count++;
    rgb.forEach((v, n) => { entry.sum[n] += v; });
    buckets.set(key, entry);
  }
  if (!buckets.size) return null;
  const colors = [...buckets.values()].map(({ count, sum }) => {
    const rgb = sum.map(v => v / count);
    const light = (Math.max(...rgb) + Math.min(...rgb)) / 510;
    return { rgb, count, score: count * (.15 + saturation(rgb)) * (light > .12 && light < .9 ? 1 : .2) };
  });
  const base = colors.sort((a, b) => b.score - a.score)[0].rgb;
  const paper = hex(mix(base, [255, 255, 255], .86));
  const ink = towards(mix(base, [0, 0, 0], .74), paper, 7, [0, 0, 0]);
  const match = { id: 'match', label: '原片同色', paper, ink, accent: towards(base, paper, 3, [0, 0, 0]) };
  const dark = hex(mix(base, [0, 0, 0], .8));
  const contrast = { id: 'contrast', label: '高对比', paper: dark, ink: '#ffffff', accent: towards(mix(base, [255, 255, 255], .4), dark, 4.5, [255, 255, 255]) };
  return { base: hex(base), match, contrast };
}
