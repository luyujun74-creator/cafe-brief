const catalog = [
  { id: 'menu', title: '店内菜单', width: 1200, height: 900, use: '电子菜单与点单页', leads: ['新品已加入菜单。', '菜单上新，欢迎点单。'], deliveryLeads: ['新品已上线外卖菜单。', '外卖菜单上新，欢迎下单。'] },
  { id: 'poster', title: '柜台海报', width: 1200, height: 1800, use: '柜台展示或门店屏幕', leads: ['新品来了，欢迎到店。', '本店上新，欢迎了解。'], deliveryLeads: ['新品已上线，欢迎下单品尝。', '新品上架，随时下单。'] },
  { id: 'banner', title: '门店 Banner', width: 1600, height: 640, use: '门店首页横幅', leads: ['门店新品上架。', '看看本期新品。'], deliveryLeads: ['外卖新品上架，点击下单。', '看看本期外卖新品。'] },
  { id: 'social', title: '朋友圈图文', width: 1080, height: 1080, use: '门店社交动态', leads: ['店里上新啦，欢迎来店看看！', '新品见面，欢迎来店打卡。'], deliveryLeads: ['新品已上线外卖，线上下单尝鲜吧！', '新品见面，宅家工位随手点一杯！'] },
  { id: 'delivery', title: '外卖主图', width: 1600, height: 1200, use: '外卖商品列表及详情', leads: ['外卖菜单上新。', '新品可在外卖菜单查看。'], deliveryLeads: ['外卖菜单上新，欢迎线上下单。', '新品可在外卖菜单查看并下单。'] },
];

export const fields = { name: '商品名', price: '售价', day: '上新时间', scope: '销售范围' };
export const channels = facts => catalog.filter(c => {
  if (facts.scope === 'all') return true;
  if (facts.scope === 'delivery') return c.id !== 'poster';
  return c.id !== 'delivery';
});
export const money = price => '¥' + (price / 100).toFixed(price % 100 ? 2 : 0);
export const scopeLabel = scope => scope === 'all' ? '堂食和外卖' : scope === 'delivery' ? '仅限外卖' : '仅限堂食';
export const factLine = facts => `${facts.name} · ${money(facts.price)} · ${facts.day} · ${scopeLabel(facts.scope)}`;
const amount = '(\\d{1,4}(?:\\.\\d{1,2})?)';
const dayPattern = '(?:\\d{4}-\\d{2}-\\d{2}|(?:\\d{4}\\s*年\\s*)?\\d{1,2}\\s*月\\s*\\d{1,2}\\s*[日号]|[本这下]?(?:周|星期)[一二三四五六日天]|[本这下]?周末|今天|明天|后天|今日|明日|后日)';
const bounded = (value, size) => typeof value === 'string' && value.trim().length <= size ? value.trim().replace(/[\r\n\t]+/g, ' ') : '';
const cents = value => Math.round(Number(value) * 100);
const validPrice = price => Number.isInteger(price) && price >= 1 && price <= 999999;

export function normalizeFacts(value = {}) {
  return {
    name: bounded(value.name, 36),
    price: validPrice(value.price) ? value.price : null,
    day: bounded(value.day, 32),
    scope: ['store', 'all', 'delivery'].includes(value.scope) ? value.scope : '',
  };
}

// 剔除促销里的满减/加价数字，避免「满30元减5元」「第二杯10元」被误判成商品售价。
const withoutPromoMoney = text => text.normalize('NFKC')
  .replace(/满\s*\d+(?:\.\d+)?\s*(?:元|块)?\s*减\s*\d+(?:\.\d+)?\s*(?:元|块)?/g, ' ')
  .replace(/(?:立减|直降|再减|减免)\s*\d+(?:\.\d+)?\s*(?:元|块)/g, ' ')
  .replace(/(?:第二杯|第2杯|加购|换购)\s*[¥￥]?\s*\d+(?:\.\d+)?\s*(?:元|块)?/g, ' ');
const priceMentions = text => [...new Set([...withoutPromoMoney(text).matchAll(
  /(?:¥\s*|(?:售价|价格|定价)\s*[:：]?\s*)(\d+(?:\.\d+)?)(?![\d.])|(?<![\d.+-])(\d+(?:\.\d+)?)\s*(?:元|块)/g
)].map(match => cents(match[1] ?? match[2])))];
const canonicalDay = date => date.normalize('NFKC').replace(/\s/g, '')
  .replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$1年$2月$3日')
  .replace(/^今日$/, '今天').replace(/^明日$/, '明天').replace(/^后日$/, '后天')
  .replace(/^(?:本|这)周末$/, '周末')
  .replace(/^(本|这)(?=周|星期)/, '').replace(/星期/g, '周').replace(/周天/g, '周日')
  .replace(/(\d)号$/, '$1日').replace(/(^|年|月)0(?=\d)/g, '$1');
// 剔除明确标为活动截止的日期（「周五截止」「截止至周五」），避免与商品上新日期混成冲突。
const withoutDeadlineDates = text => text.normalize('NFKC')
  .replace(new RegExp(`(?:截止|截至)(?:至|到)?\\s*${dayPattern}`, 'g'), ' ')
  .replace(new RegExp(`${dayPattern}\\s*(?:截止|截至|结束)`, 'g'), ' ');
const dateMentions = text => [...new Map([...withoutDeadlineDates(text).matchAll(new RegExp(dayPattern, 'g'))]
  .map(match => [canonicalDay(match[0]), match[0]])).values()];
const scopeMentions = text => [
  /仅限堂食|仅堂食|只做堂食|只上堂食|不做外卖|堂食限定|关闭外卖/.test(text) ? 'store' : '',
  /仅限外卖|仅外卖|只做外卖|只上外卖|外卖限定|纯外卖|不做堂食/.test(text) ? 'delivery' : '',
  /堂食(?:和|及|与|、)外卖|堂食外卖(?:都可|均可|都有|都上|全上)|全渠道|外卖也上|开放外卖|开通外卖|可(?:以)?点外卖|支持外卖|堂食外带(?:都有|都可)/.test(text) ? 'all' : '',
].filter(Boolean);

const PROMO_CORE = '(?:买[一二两三\\d]+送[一二两三\\d]+|第[二2]杯(?:半价|[¥￥]?\\d+(?:\\.\\d+)?(?:元|块|折))|满\\s*\\d+\\s*(?:元|块)?减\\s*\\d+\\s*(?:元|块)?|(?:立减|直降)\\s*\\d+(?:\\.\\d+)?\\s*(?:元|块)|前\\s*\\d+\\s*杯(?:半价|免费|特价|[¥￥]?\\d+(?:\\.\\d+)?(?:元|块)?)|(?:新品|限时|开业|会员)?\\s*\\d(?:\\.\\d)?\\s*折)';
const PROMO_NEGATION = /(?:不做|不搞|不要|不用|不参加|无|没有|取消|停掉|停止|暂停|去掉|移除|免去|不算|非|并非|不是)/;
const PROMO_UNCERTAIN = /(?:不确定|待定|也许|可能|大概|要不要|做不做|或者|还是|[？?]|或(?=(?:买|第|满|立减|直降|前|\d)))/;
const PROMO_TRANSITION = /(?:改做|改成|改为|换成|只做|仅做|而是|但做|改为做)/;
const PROMO_LIMIT_PATTERNS = [
  /仅限(?!堂食(?:[，,。；;\s]|$)|外卖(?:[，,。；;\s]|$))(?:本周|本月|本周末|周末|工作日|会员|新客|老客|当日|当天|今日|明日|明天|堂食会员|外卖会员|到店会员|首单|门店|前\s*\d+\s*(?:名|位|杯|份))/g,
  /(?:会员|新客|老客|到店|堂食|外卖|门店)专享/g,
  /(?:每人|每单|每桌|每日|每天|单笔)?限购[^，,。；;\s]{1,12}/g,
  /(?:每日|每天)?限(?:量|定)?\s*\d+\s*(?:杯|份|单|件)/g,
  /前\s*\d+\s*(?:名|位|杯|份)(?!半价|免费|特价)/g,
  /售完即止|送完即止|数量有限|先到先得/g,
  /不可叠加|不与其他优惠同享|不与.*?同享|节假日除外|周末除外/g,
  /限时[^，,。；;\s]{1,10}|[本这下]周(?:末|内)?有效/g,
  new RegExp(`(?:截止|截至)(?:至|到)?\\s*${dayPattern}|${dayPattern}\\s*(?:截止|截至|结束)`, 'g'),
  /(?:每天|每日)?(?:上午|下午|午后|晚间|早间)?\d{1,2}(?:[:：]\d{2}|[点时](?:\d{1,2}分?)?)(?:(?:到|至|-|—|~)\d{1,2}(?:[:：]\d{2}|[点时](?:\d{1,2}分?)?)?|前|后)/g,
];
const PROMO_HINT_WORD = /促销|优惠|活动|打折|折扣|半价|满.+减|买.+送|立减|直降|减\s*\d+(?:\.\d+)?\s*(?:元|块)|限购|仅限(?!堂食(?:[，,。；;\s]|$)|外卖(?:[，,。；;\s]|$))|截止|截至|售完|送完|叠加|同享|除外|会员|专享|每人|每单|限量|前\d+杯|赠送|免费|免单|领券|凭|出示|自带杯|携带|持.{1,6}(?:证|卡|牌|票)|特惠|福利|暗号|VIP|规则|条件|门槛|特权|核销|集赞|转发|晒图|打卡|以门店为准|送(?:小食|贴纸|周边|杯套|饮品|点心|糕点|同款|一杯|一瓶|一份|一袋|礼|券)/i;

const escapeReg = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const contentChars = s => [...String(s ?? '').normalize('NFKC').replace(/[\s，,。！？!?.、·…：:；;（）()【】\[\]「」『』""''/+&|-]/g, '')];
const SCOPE_PHRASE = /(?:销售范围\s*[:：]?\s*)?(?:仅限堂食|仅堂食|只做堂食|只上堂食|不做外卖|堂食限定|关闭外卖|仅限外卖|仅外卖|只做外卖|只上外卖|外卖限定|纯外卖|不做堂食|堂食(?:和|及|与|、)外卖|堂食外卖(?:都可|均可|都有|都上|全上)|全渠道|外卖也上|开放外卖|开通外卖|可(?:以)?点外卖|支持外卖|堂食外带(?:都有|都可))/g;
const DESIGN_SUBJECT = '(?:风格|整体|色调|配色|语气|画面|排版|字体|版式|设计|海报|文案|视觉|底色|背景|标题|字)';
const DESIGN_ADJ = '(?:清爽|清新|清透|温暖|偏暖|暖色|冷色|暖|冷|活泼|活力|俏皮|热闹|元气|可爱|高级|质感|精致|简约|简洁|克制|干净|明亮|复古|大气|醒目|柔和|温柔|稳重|轻盈|极简|奶油画报|奶油|杂志|画报|深色|浅色|亮色|暗调|夜场|灯箱|朱砂|森林)';
const DESIGN_PHRASE_SRC = `(?:${DESIGN_SUBJECT}(?:偏|走|做成|来点|要|更|用)?${DESIGN_ADJ}(?:风|风格|感|系|调|一点|一些|点|些|的)?|(?:偏|走|做成|来点|用)?${DESIGN_ADJ}(?:风|风格|感|系|调|一点|一些|点|些)|(?:字|标题|留白|配图)(?:大|小|短|多|少|简洁|突出)(?:一点|一些|点|些)?|突出(?:商品|饮品|杯子|主体))`;
const CHANNEL_TOKEN_SRC = '(?:店内菜单|电子菜单|菜单|点单页?|柜台海报|柜台|海报|门店屏|立牌|展架|门店\\s*banner|banner|横幅|首页图|头图|朋友圈图文|朋友圈|社交|小红书|动态|社群|外卖主图|外卖图|美团|饿了么)';
const CHANNEL_DIRECTIVE_SRC = `(?:只要|只做|只出|只需|只需要|仅做|仅出|不要|不用|去掉|跳过|加个|加上|保留|生成|制作|做|出)(?:一套|一张)?${CHANNEL_TOKEN_SRC}(?:(?:和|与|及|、|\\s)+${CHANNEL_TOKEN_SRC})*(?:[一二两三四五\\d]+(?:版|张|件|个))?(?:就行|即可|就好|吧|谢谢)?`;
const BOUNDARY_DESIGN_RE = new RegExp(`(?:^|[且并和、\\s]+)(?:${DESIGN_PHRASE_SRC}|${CHANNEL_DIRECTIVE_SRC})(?=$|[且并和、\\s]+)`, 'gi');
const POLITE_FILLER_RE = /^(?:帮我|帮忙|请)?(?:做|生成|设计|制作|来|出)?(?:一套|一组|一张|几张)?(?:新品|上新)?(?:宣传)?(?:海报|物料|图|图文)?(?:吧|谢谢|感谢)?$/;

function stripBoundaryDesign(text) {
  let out = String(text ?? '').trim();
  let prev;
  do {
    prev = out;
    out = out.replace(BOUNDARY_DESIGN_RE, ' ').trim();
    out = out.replace(/^(?:且|并|并且|而且|还有|以及|、|\s)+|(?:且|并|并且|而且|还有|以及|、|\s)+$/g, '').trim();
  } while (out !== prev);
  if (POLITE_FILLER_RE.test(out)) return '';
  return out;
}

// 从分句中剔除已由商品事实、销售范围、纯设计/渠道指令解释的部分，保留未覆盖的真实剩余文本。
function extractResidual(clause, facts, matchedSegments = []) {
  let text = String(clause ?? '').normalize('NFKC').trim();
  for (const seg of matchedSegments) {
    if (!seg) continue;
    text = text.replace(new RegExp(escapeReg(seg), 'g'), ' ');
  }
  const hasNameOrDay = Boolean(
    (facts?.name && text.includes(facts.name)) || new RegExp(dayPattern).test(text)
  );
  if (facts?.name) text = text.replace(new RegExp(escapeReg(facts.name), 'g'), ' ');
  text = text.replace(/(?:商品名|品名)\s*[:：]?\s*/g, ' ');
  text = text.replace(SCOPE_PHRASE, ' ');
  text = text.replace(new RegExp(`(?:上新时间|上市时间|时间|日期)?\\s*[:：]?\\s*${dayPattern}(?:\\s*(?:起|开始|新上|上新|上市|上架|开卖|主推|推出了?|上了|上))?`, 'g'), ' ');
  // 剔除明确标价（不误删「减3元」「满30减5」等促销金额）
  text = text.replace(/(?:^|(?<![减降立直满抵加换]))(?:售价|价格|定价)?\s*[:：]?\s*(?:[¥￥]\s*\d+(?:\.\d{1,2})?\s*(?:元|块)?|\d+(?:\.\d{1,2})?\s*(?:元|块))/g, (match, offset, full) => {
    const prefix = full.slice(Math.max(0, offset - 3), offset);
    if (/(?:减|降|抵|加购|换购|第二杯|第2杯|满\d*)$/.test(prefix)) return match;
    return ' ';
  });
  if (hasNameOrDay) {
    text = text.replace(/(?:^|\s)(?:新上|上新|新品|上了|新推出|推出|上架|开卖|主推|上)(?=\s|$)/g, ' ');
  }
  text = stripBoundaryDesign(text);
  text = text.replace(/^[，,。；;！!？?、·…：:（）()【】\[\]「」『』""''\s/+&|-]+|[，,。；;！!？?、·…：:（）()【】\[\]「」『』""''\s/+&|-]+$/g, '');
  text = text.replace(/^(?:改做|改成|改为|换成|只做|仅做|而是|但做|改为做|并且|而且|同时|另外|还有|以及|但是|不过|但|而|且|并|享|可享|享受|促销|优惠|活动|做|搞|有|是|的|吧|哦|呀|呢|啦|啊|哈|谢谢|感谢|帮我|帮忙|请)+/g, '');
  text = text.replace(/(?:促销|优惠|活动|吧|哦|呀|呢|啦|啊|哈|谢谢|感谢)+$/g, '');
  text = text.replace(/^[，,。；;！!？?、·…：:（）()【】\[\]「」『』""''\s/+&|-]+|[，,。；;！!？?、·…：:（）()【】\[\]「」『』""''\s/+&|-]+$/g, '');
  if (!text || /^(?:或|或者|还是|不确定|待定|也许|可能|大概|要不要|做不做|和|与|及|的|了|着)$/.test(text)) return '';
  return contentChars(text).length >= 2 ? text : '';
}

// 按分句解析促销：严格区分肯定/否定/冲突、保留全部活动限制与未覆盖原文，供核对与校样防丢。
export function parseOffer(note = '', knownFacts = null) {
  const raw = String(note).normalize('NFKC').trim();
  const empty = {
    offer: '', cores: [], limits: [], negated: [], conflict: false, needsChoice: false,
    ambiguous: false, unparsed: [], raw: '', reviewReason: '', resolved: true, requiredTerms: [], excludedUnparsed: [], confirmedOffer: null,
  };
  if (!raw) return empty;

  const facts = knownFacts ?? ruleFacts(raw);
  // 将同一句中「不做A改做B / 不要A只做B」拆成独立语义段，确保前段否定不误伤后段有效活动。
  const rawClauses = raw.split(/[，,。；;！!\n]+/).flatMap(part =>
    part.trim().split(/(?=(?:改做|改成|改为|换成|只做|仅做|而是|但做|改为做))/)
  ).map(s => s.trim()).filter(Boolean);

  const cores = [];
  const limits = [];
  const negated = [];
  const unparsed = [];
  let ambiguous = false;
  let hasUncertainCore = false;
  const residualCandidates = [];

  const pushUnique = (arr, item) => {
    const clean = String(item ?? '').replace(/\s+/g, '').trim();
    if (clean && !arr.includes(clean)) arr.push(clean);
  };

  for (const clause of rawClauses) {
    const coreMatches = [...clause.matchAll(new RegExp(PROMO_CORE, 'g'))];
    const hasNeg = PROMO_NEGATION.test(clause);
    const hasUncertain = PROMO_UNCERTAIN.test(clause);

    if (coreMatches.length) {
      if (hasUncertain || coreMatches.length > 1) {
        ambiguous = true;
        hasUncertainCore = true;
      }
      const matchedSegs = [];
      let clauseHasActive = false;
      for (const m of coreMatches) {
        const coreText = m[0].replace(/\s+/g, '');
        matchedSegs.push(m[0]);
        const before = clause.slice(0, m.index);
        const coreNegated = new RegExp(`(?:${PROMO_NEGATION.source})\\s*$`).test(before) || (hasNeg && !PROMO_TRANSITION.test(before));
        if (coreNegated) {
          pushUnique(negated, coreText);
        } else {
          pushUnique(cores, coreText);
          clauseHasActive = true;
        }
      }
      // 同一分句内不仅检查促销核心后的限制词，也检查核心前/后的未覆盖资格或凭证（如「穿汉服买一送一」「买一送一凭学生证」）。
      if (clauseHasActive) {
        const tailStart = coreMatches.at(-1).index + coreMatches.at(-1)[0].length;
        const tail = clause.slice(tailStart);
        for (const pattern of PROMO_LIMIT_PATTERNS) {
          for (const lm of tail.matchAll(pattern)) {
            pushUnique(limits, lm[0]);
            matchedSegs.push(lm[0]);
          }
        }
        const strippedNeg = clause.replace(new RegExp(`(?:${PROMO_NEGATION.source})`, 'g'), ' ');
        const leftover = extractResidual(strippedNeg, facts, matchedSegs);
        if (leftover) {
          pushUnique(unparsed, leftover);
          ambiguous = true;
        }
      }
      continue;
    }

    // 不含核心促销词，但属于否定促销声明（如「不做促销」「无活动」「没有优惠」）
    if (hasNeg && /(?:促销|优惠|活动|打折|折扣)/.test(clause)) {
      pushUnique(negated, clause);
      continue;
    }

    // 独立分句的标准活动限制 / 截止条件（如「仅限会员」「每人限购一杯」「周五截止」「售完即止」）
    const clauseLimits = [];
    for (const pattern of PROMO_LIMIT_PATTERNS) {
      for (const lm of clause.matchAll(pattern)) clauseLimits.push(lm[0]);
    }
    if (clauseLimits.length) {
      if (hasUncertain) ambiguous = true;
      const remainder = extractResidual(clause, facts, clauseLimits);
      if (remainder) {
        // 避免半截截断：若该分句还有未覆盖内容，整句（去掉纯设计/事实后）归入待核实原文
        const fullClean = extractResidual(clause, facts, []);
        pushUnique(unparsed, fullClean || clause);
        ambiguous = true;
      } else {
        for (const l of clauseLimits) pushUnique(limits, l);
      }
      continue;
    }

    // 暂存未能归入核心促销、否定声明或标准限制的分句，待第二遍结合整句上下文判断是否未覆盖条件。
    residualCandidates.push({ clause, hasUncertain });
  }

  const conflict = cores.some(c => negated.includes(c));
  if (conflict) ambiguous = true;
  const activeCores = cores.filter(c => !negated.includes(c));
  const sawActivePromo = activeCores.length > 0 || conflict;

  // 第二遍通用兜底：只要整句含有效促销，任何未能被商品事实/销售范围/纯设计/纯渠道解释的分句都不得静默丢弃；
  // 即使没有标准促销核心，只要含资格/凭证/福利线索也一并保留待核实。
  for (const { clause } of residualCandidates) {
    const residual = extractResidual(clause, facts, []);
    if (!residual) continue;
    const isDeliveryOnlyWord = /^(?:配送|外送|送到家|送上门)$/.test(residual);
    if (isDeliveryOnlyWord) continue;
    if (sawActivePromo || PROMO_HINT_WORD.test(residual)) {
      pushUnique(unparsed, residual);
      ambiguous = true;
    }
  }

  const activeLimits = activeCores.length ? limits : [];
  const needsChoice = activeCores.length > 1 || hasUncertainCore;
  const offer = activeCores.length && !conflict ? bounded([...activeCores, ...activeLimits].join('·'), 80) : '';
  const hasUncertainty = Boolean(ambiguous || conflict || unparsed.length);

  const reviewReason = conflict
    ? '原文同时包含启用和否定同一促销，请明确选择最终条件或确认无促销'
    : unparsed.length && needsChoice
      ? `原文含多项待定促销及未覆盖内容（${unparsed.join('、')}），请选定并补入最终条件后再确认`
      : unparsed.length
        ? `发现未覆盖内容（${unparsed.join('、')}），请补入或明确处理最终条件后再确认`
        : needsChoice
          ? '原文促销规则存在多项待定或歧义，请明确最终促销条件后再确认'
          : negated.length && activeCores.length
            ? `已排除「${negated.join('、')}」，保留有效促销，请核对`
            : '';

  return {
    offer,
    cores: activeCores,
    limits: activeLimits,
    negated,
    conflict,
    needsChoice,
    ambiguous: hasUncertainty,
    unparsed,
    raw: (cores.length || limits.length || negated.length || unparsed.length) ? raw : '',
    reviewReason,
    resolved: !hasUncertainty,
    requiredTerms: [...activeLimits],
    excludedUnparsed: [],
    confirmedOffer: null,
  };
}

// 店主补入/纠正最终促销条件时的共用校验：仅勾选已读或留用不完整解析结果不能静默丢掉未覆盖条件。
export function validateOfferResolution(offerInfo, finalOffer, { excludedUnparsed = [], pickedChoice = false } = {}) {
  const clean = bounded(String(finalOffer ?? ''), 80);
  if (!offerInfo || offerInfo.resolved) {
    return { ok: true, offer: clean, offerInfo: offerInfo ? { ...offerInfo, offer: clean, confirmedOffer: clean, resolved: true } : null };
  }
  const initialOffer = offerInfo.offer ?? '';
  const excluded = [...new Set((excludedUnparsed ?? []).filter(Boolean))];
  const unparsed = offerInfo.unparsed ?? [];

  // 检查每条未覆盖片段：必须原样并入、经实质改写体现到新增内容中，或被店主显式标为非促销不写入。
  const addedChars = (() => {
    if (clean === initialOffer) return [];
    let rest = clean;
    for (const part of initialOffer.split('·').filter(Boolean)) {
      rest = rest.replace(part, '');
    }
    return contentChars(rest);
  })();

  const missing = [];
  for (const frag of unparsed) {
    if (excluded.includes(frag)) continue;
    if (clean.includes(frag)) continue;
    const fChars = contentChars(frag);
    const matchedCount = fChars.filter(ch => addedChars.includes(ch)).length;
    const rewrittenIn = addedChars.length > 0 && matchedCount >= Math.min(2, fChars.length) && matchedCount / Math.max(1, fChars.length) >= 0.5;
    if (!rewrittenIn) missing.push(frag);
  }
  if (missing.length) {
    return {
      ok: false,
      reason: `未覆盖内容「${missing.join('、')}」尚未处理：请点「补入条件」、写入最终促销条件，或明确标为「非促销，不写入」。`,
    };
  }
  if (offerInfo.conflict && !pickedChoice && clean === initialOffer) {
    return { ok: false, reason: '原文同时包含启用和否定同一促销，请填写最终促销条件或点选「确认不做促销」。' };
  }
  if (offerInfo.needsChoice && !pickedChoice && clean === initialOffer) {
    return { ok: false, reason: '原文含多项待定促销，请点选其一或直接修改最终促销条件后再确认。' };
  }

  const requiredTerms = [
    ...(offerInfo.limits ?? []).filter(l => clean.includes(l)),
    ...unparsed.filter(u => !excluded.includes(u) && clean.includes(u)),
  ];
  return {
    ok: true,
    offer: clean,
    offerInfo: {
      ...offerInfo,
      offer: clean,
      resolved: true,
      ambiguous: false,
      conflict: false,
      needsChoice: false,
      unparsed: [],
      excludedUnparsed: excluded,
      requiredTerms: [...new Set(requiredTerms)],
      negated: (offerInfo.negated ?? []).filter(d => !clean.includes(d)),
      confirmedOffer: clean,
      reviewReason: '',
    },
  };
}

export function ruleOffer(note = '') {
  return parseOffer(note).offer;
}

export function noteAmbiguities(note) {
  return { price: priceMentions(note).length > 1, day: dateMentions(note).length > 1, scope: scopeMentions(note).length > 1 };
}

const nameVerb = '(?:新上|上新|新品|上了|新推出|推出|上架|开卖|主推|上)';
export function ruleFacts(note) {
  const clean = String(note).normalize('NFKC').trim();
  const explicitName = clean.match(/(?:商品名|品名)\s*[:：]\s*([^，,。；;\n]+)/)?.[1];
  const prefixedName = clean.match(new RegExp('^' + dayPattern + '\\s*' + nameVerb + '\\s*([^，,。；;\\n]+?)(?=[，,。；;\\n]|\\s*\\d|$)'))?.[1];
  const rawName = (explicitName ?? prefixedName ?? '').trim().replace(new RegExp('^' + nameVerb + '\\s*'), '');
  const prices = priceMentions(clean);
  const days = dateMentions(clean);
  const scopes = scopeMentions(clean);
  return normalizeFacts({
    name: rawName, price: prices.length === 1 ? prices[0] : null,
    day: days.length === 1 ? days[0] : '', scope: scopes.length === 1 ? scopes[0] : '',
  });
}

export function ruleChange(command, facts) {
  const normalized = String(command).normalize('NFKC').trim();
  if (!normalized || /不要|不改|不变|暂不|先不|别改|不确定|待定|[？?]/.test(normalized)) return null;
  const clauses = normalized.replace(/[。！!]+$/, '').split(/\s*[，,、；;]\s*/).filter(Boolean);
  if (!clauses.length) return null;
  const values = {};
  for (const clause of clauses) {
    const price = clause.match(new RegExp('^(?:把)?(?:售价|价格|定价)?\\s*(?:改成|改为|调至|调到|改到|定为|卖)\\s*(?:[¥￥]\\s*' + amount + '\\s*(?:元|块)?|' + amount + '\\s*(?:元|块))$'));
    const delta = clause.match(new RegExp('^(?:把)?(?:售价|价格)?\\s*(降价|便宜|下调|少卖|降|减|涨价|上调|提价|加价|涨|贵)\\s*' + amount + '\\s*(?:元|块)$'));
    const day = clause.match(new RegExp('^(?:日期|上新时间)?\\s*(?:改成|改为|改到|改至|延到|推迟到)?\\s*(' + dayPattern + ')(?:\\s*(?:再上|上新|上市|再上架|上架|开卖|起|上))?$'));
    const name = bounded(clause.match(/^(?:把)?(?:商品名|品名)\s*(?:改成|改为|换成)\s*(.+)$/)?.[1], 36);
    const scopeMatch = clause.match(/^(?:销售范围\s*(?:改成|改为)\s*)?(仅限堂食|只做堂食|关闭外卖|不做外卖|开放外卖|开通外卖|堂食和外卖|堂食外卖都有|堂食外卖都可|全渠道|仅限外卖|只做外卖|只上外卖)$/);
    const scope = scopeMatch ? scopeMentions(clause)[0] : '';
    if (name && values.name === undefined && !/[？?]/.test(name)) values.name = name;
    else if (scope && values.scope === undefined) values.scope = scope;
    else if (price && values.price === undefined && validPrice(cents(price[1] ?? price[2]))) values.price = cents(price[1] ?? price[2]);
    else if (delta && values.price === undefined && facts.price != null) {
      const sign = /涨|贵|加|提|上调/.test(delta[1]) ? 1 : -1;
      const next = facts.price + sign * cents(delta[2]);
      if (!validPrice(next)) return null;
      values.price = next;
    } else if (day && values.day === undefined) values.day = day[1];
    else return null;
  }
  return Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== facts[key]));
}

export function modelChange(value, command, facts) {
  if (!value || /不要|不改|不变|不确定|待定|如果|假如|要不要|能不能|是否|[？?]/.test(command)) return {};
  const patch = {};
  const name = bounded(value.name, 36);
  if (name && command.includes(name) && /商品名|品名|改名/.test(command) && name !== facts.name) patch.name = name;
  const scopes = scopeMentions(command);
  if (scopes.length === 1 && scopes[0] === value.scope && value.scope !== facts.scope) patch.scope = value.scope;
  const suggestedDay = bounded(value.day, 32);
  const dates = dateMentions(command);
  if (suggestedDay && command.includes(suggestedDay) && dates.length <= 1) {
    const day = dates[0]?.includes(suggestedDay) ? dates[0] : suggestedDay;
    if (canonicalDay(day) !== canonicalDay(facts.day)) patch.day = day;
  }
  const amounts = priceMentions(command);
  const delta = typeof value.deltaYuan === 'number' ? cents(value.deltaYuan) : 0;
  const absolute = typeof value.priceYuan === 'number' ? cents(value.priceYuan) : 0;
  const down = /便宜|降|下调|减价|少卖/.test(command);
  const up = /涨|上调|贵|加价|提价/.test(command);
  let price;
  if (amounts.length === 1 && delta && amounts[0] === Math.abs(delta) && down !== up) {
    if ((down && delta < 0) || (up && delta > 0)) price = facts.price + delta;
  } else if (amounts.length === 1 && !delta && !down && !up && amounts[0] === absolute) {
    price = absolute;
  }
  if (validPrice(price) && price !== facts.price) patch.price = price;
  return patch;
}

export const normalizeBrand = (value = {}) => ({
  brand: bounded(value.brand, 24),
  selling: bounded(value.selling, 48),
  offer: bounded(value.offer, 80),
});

const copyClaims = /[¥￥%％\d]|[一二两三四五六七八九十百千]+\s*(?:元|块|折)|元[起整]|售价|仅售|折扣|优惠|免费|买.+送|半价|满.+减|领券|赠送|无糖|零糖|低卡|养生|功效|仅限|外卖|堂食|限量|活动|上新日|明日|后日|周末|工作日|本周|下周|本月|下月|今晚|今早|数量有限|售完|抢购|特价|秒杀/;
const ingredients = /烘焙豆|咖啡豆|牛奶|燕麦|豆乳|椰乳|奶油|奶酪|巧克力|可可|焦糖|榛果|香草|肉桂|桂花|茉莉|抹茶|红茶|绿茶|乌龙|蜂蜜|草莓|蓝莓|柠檬|西柚|果汁|糖浆/g;

export function validatedCopy(value, facts, branding) {
  const seen = new Set();
  const confirmed = [facts.name, normalizeBrand(branding).selling].join(' ').normalize('NFKC');
  const invalid = text => {
    const normalized = text.normalize('NFKC');
    return copyClaims.test(normalized) || dateMentions(normalized).length || text.includes(facts.name) ||
      (facts.scope === 'store' && /送到家|送上门|配送|无需出门|下单配送/.test(normalized)) ||
      (facts.scope === 'delivery' && /到店|来店|进店|店里|店内|坐坐|打卡|上桌|堂食/.test(normalized)) ||
      (normalized.match(ingredients) ?? []).some(ingredient => !confirmed.includes(ingredient));
  };
  return Object.fromEntries(channels(facts).flatMap(({ id }) => {
    const entry = value?.[id];
    const legacy = typeof entry === 'string';
    const body = bounded(legacy ? entry : entry?.body, 120);
    const title = bounded(entry?.title, 36);
    const fingerprint = body.replace(/[\p{P}\s]/gu, '');
    const testimonial = id === 'social' && /(?:最近|今天|刚刚)?发现了?一家|(?:我|我们)(?:去过|打卡过|上次去|亲测)/.test(body);
    if (fingerprint.length < 8 || seen.has(fingerprint) || invalid(body) || testimonial ||
        (!legacy && (title.length < 2 || invalid(title)))) return [];
    seen.add(fingerprint);
    return [[id, legacy ? body : { title, body }]];
  }));
}

export function channelLead(draft, channel) {
  const result = draft.generated?.[channel.baseId ?? channel.id];
  const fallbackList = draft.facts?.scope === 'delivery' && channel.deliveryLeads ? channel.deliveryLeads : channel.leads;
  return (typeof result === 'string' ? result : result?.body) ?? fallbackList[draft.choices?.[channel.baseId ?? channel.id]] ?? fallbackList[0];
}

export function artworkTitle(draft, channel) {
  return draft.edits[channel.id]?.title || draft.generated?.[channel.baseId ?? channel.id]?.title || draft.facts.name;
}

export function channelCopy(draft, channel) {
  const title = artworkTitle(draft, channel);
  const brand = normalizeBrand(draft.branding);
  return [factLine(draft.facts), brand.brand, brand.selling, brand.offer, title !== draft.facts.name ? title : '',
    draft.edits[channel.id]?.text ?? channelLead(draft, channel)].filter(Boolean).join('\n\n');
}

export function generatedForFacts(draft, facts) {
  if (facts.name !== draft.facts.name) return {};
  if (facts.scope !== draft.facts.scope) return validatedCopy(draft.generated, facts, draft.branding);
  return draft.generated ?? {};
}

export function applyFacts(draft, values) {
  const facts = { ...draft.facts, ...values };
  const recordHistory = entry => ({ ...entry, history: [...entry.history, draft.facts] });
  const edits = Object.fromEntries(Object.entries(draft.edits).map(([id, edit]) => [
    id, { ...recordHistory(edit), pending: true },
  ]));
  const copyBuffers = Object.fromEntries(Object.entries(draft.copyBuffers ?? {}).map(([id, buffer]) => [id, recordHistory(buffer)]));
  const generated = generatedForFacts(draft, facts);
  return { ...draft, facts, generated, edits, copyBuffers, revision: draft.revision + 1 };
}

export function editCopy(draft, id, text, title = '') {
  return {
    ...draft, revision: draft.revision + 1,
    edits: { ...draft.edits, [id]: { text, title, history: [], pending: false } },
  };
}

export function staleEvidence(edit, text, current) {
  const stale = new Set();
  const amounts = priceMentions(text);
  const days = dateMentions(text).map(canonicalDay);
  const currentDay = canonicalDay(current.day);
  for (const previous of edit.history) {
    if (previous.price !== current.price && amounts.includes(previous.price)) stale.add(money(previous.price));
    if (previous.name && previous.name !== current.name && text.replaceAll(current.name, '').includes(previous.name)) stale.add(previous.name);
    if (previous.scope !== current.scope && scopeMentions(text).includes(previous.scope)) stale.add(scopeLabel(previous.scope));
    const previousDay = canonicalDay(previous.day);
    if (previousDay === currentDay) continue;
    const found = new RegExp('^' + dayPattern + '$').test(previous.day)
      ? days.includes(previousDay) : text.replaceAll(current.day, '').includes(previous.day);
    if (found) stale.add(previous.day);
  }
  if (current.scope) {
    for (const scope of scopeMentions(text)) if (scope !== current.scope) stale.add(scopeLabel(scope));
    if (current.scope === 'delivery' && /到店|来店|进店|店里/.test(text)) stale.add('到店邀请');
  }
  return [...stale];
}
