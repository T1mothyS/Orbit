const KNOWLEDGE_CONTEXT_TRIGGER = /知识库|knowledge\s+library/i;

// Direct refusals need a matching action and object. “不在知识库” alone describes membership.
const negative = '(?<![要何莫岂]|怎么|为什么)不';
const modifiers = '(?:再|去|主动|自动|直接|额外|尝试|帮我|让模型){0,2}';
const refusal = `(?:${negative}(?:要|用|必|需要|想|允许|准|可|得|许)?|(?<![特分识辨类级差区性鉴组])别|勿|无需)${modifiers}`;
const lookup = '(?:读(?:取)?|阅读|翻阅?|查(?:看|询|找|阅)?|搜(?:索)?|找|检索|参考|引用|调用|使?用到?|启用|开启|访问|看|调取|打开|依赖|碰)';
const library = '(?:我的?|自己|个人|本地|账号|私人|当前|的|这个|这份|该){0,3}知识库(?![以之]?外)';
const location = '(?:中|里面?|内)';
const inside = `${location}?`;
const directObject = `(?:(?:${lookup}(?:或|和|、)){0,2}${lookup}|通过|基于|根据)(?:一下|任何)?${library}`;
const retrieve = `(?:${lookup}|获取|提取|拿|回答|选取|拉取|取用)`;
const inLibrary = `(?:在|对|向|往|去|从)${library}${inside}${modifiers}(?:进行|执行|做)?(?:任何)?${modifiers}`
  + `(?!${retrieve}(?:[不得]到|不[出见]))${retrieve}`;

// Switches and topic-first commands must start a clause. Only an explicit public lookup can join them.
const when = '(?:暂时|先|这一次|这次|这回|这一轮|本次|本轮|现在|今天|这篇|这条|回答时?)';
const turnOff = '(?:关闭|关掉|禁用|停用|跳过|排除|忽略|禁止)';
const lead = `(?:并且?)?(?:请你?|${when}|直接|帮我|麻烦|我想){0,5}`;
const pause = '[,，:：]';
const requestEnd = `(?=$|[。！；.!;]|${pause})`;
const sentence = '(?:^|[。！？；：.!?;:])';
const command = `(?:${sentence}|[，,])${lead}`;
// Keep a negated list together, including “不要关闭并停用，禁用…”.
const topicStart = `${library}${inside}(?:[，,]|${when}|暂|请你?|就|也){0,3}`;
const switchList = `${turnOff}(?:(?:[，,、](?:并且?)?|并且?)${turnOff}){0,2}`;
const enumeration = `${command}(?:${topicStart})?${refusal}${switchList}`;
const switchClause = `(?:${sentence}|[，,](?!(?:并且?)?${turnOff})|(?<!${enumeration})[，,])${lead}`;
const publicSearch = '(?:联网|上网|网上|网页|外网|公开网络|互联网|公开资料|网络)上?(?:查(?:看|阅|找|询)?|搜(?:索)?|检索|看)';
const online = `(?:只|仅)?(?:${publicSearch}|${lookup}(?:公开资料|公开网络|互联网|外网|网页)(?:搜索|检索|查找)?)`;
const switchStart = `${switchClause}(?:${online}并且?(?:请你?|先|暂时)?)?`;
// A comma can introduce an unrelated question. Exclude only questions about the switch itself.
const lookupOption = '(?:自动)?(?:检索|搜索|查询)?(?:功能|工具)?';
const feature = `${library}${lookupOption}`;
const endPattern = new RegExp('^' + requestEnd);
const questionEnd = `(?:[?？]|${requestEnd})`;
const particle = `(?:了${pause}?吧|了|啦|吧)?`;
const publicAction = new RegExp(`^(?:${pause}?并且?${online}${particle})+`);
const after = `(?:之后|以后|后面|然后|那|后)${pause}?`;
const ask = `请问${pause}?`;
const explicitAsk = `(?:${ask}(?:${after}(?:${ask})?)?|${after}${ask})`;
const setting = '(?:再|重新)?(?:恢复|开启?|启用|打开|设置|操作)';
const openQuestion = '(?:为什么|是做什么的|是什么意思|功能(?:在哪(?:里)?|怎么)(?:设置|开启)|会?有(?:什么|啥)影响|'
  + `会(?:怎样|怎么样)|在哪(?:里|儿)?(?:设置|开启?|恢复|改|操作|找)|(?:怎么|如何|能否|能不能)${setting})`;
// “会有影响” alone is a statement, even when the next sentence is a question.
const yesNo = `(?:会?有影响|会(?:影响|删(?:掉|除)?)(?:我的?|已存的?)?(?:文章|笔记|数据|资料|文件)|可以${setting})`;
const suffix = `(?:${feature}|它)?${particle}`;
const aboutSwitch = `(?:${explicitAsk}(?:${openQuestion}|${yesNo})${suffix}|`
  + `(?:${after})?(?:${openQuestion}${suffix}|${yesNo}${suffix}(?=[吗呢?？])))[吗呢]?${questionEnd}`;
const questionMark = `(?:[?？]|[吗呢]${questionEnd})`;
const questionTail = `${particle}(?:${pause}?${aboutSwitch}|${questionMark})`;
const wrappedQuestion = new RegExp(`^${particle}${questionMark}`);
const chineseQuestion = new RegExp(`^${pause}?${questionTail}`);
const publicGap = new RegExp(`(${publicSearch}) (?=不)`, 'g');
const topic = '(?:[这那](?:件事|个问题|个|条|一?项))';
// “这段文字” on its own can mean pasted text. “里面的这段文字” refers back to the library.
const qualifier = '的?(?:任何|所有)?';
const content = '(?:内容|资料|文章|笔记|信息|数据|链接|文件|文档|结果)';
const materialObject = `${qualifier}(?:这段文字|${content})`;
const located = `${location}${materialObject}`;
const resource = `(?:${inside}${materialObject})?`;
const continuationObject = `(?:${located}|${qualifier}${content})?`;
const purpose = `(?:(?:来)?(?:回答|作答)(?:${topic}|(?:我的?|以下)?问题)?|一下|${topic})?`;
const target = `(?:${directObject}|${inLibrary})`;
const details = `${lookupOption}${resource}${purpose}`;
const direct = new RegExp(`(?:${refusal}${target}|(?:${negative}(?:用|要|需要)|无需)${library})`);
const standalone = `(?:${negative}(?:用|要|必|需要)|无需)`;
const completeRefusal = new RegExp(`${topicStart}${standalone}$`);
// “知识库不要 / 关闭” is a negated switch. “知识库不用 / 请关闭” is a second command.
const actionEnd = `(?:${particle}${requestEnd}|${questionTail}|(?=并且?${online}))`;
const avoid = `(?:禁止|避免)${modifiers}`;
const avoidLookup = `${avoid}${target}${details}`;
const topicAction = `(?:${switchList}(?:${feature}|它|这个功能|${lookupOption})|把(?:${feature}|它|这个功能)${turnOff}`
  + `|${avoidLookup}|${avoid}${lookup}${lookupOption}(?:${located}${purpose})?|${lookup}${lookupOption}${continuationObject}${purpose}`
  + `|(?:修改|编辑|删除|清空|漏查|漏掉)(?:${feature}${resource}|它|(?:我的?)?${continuationObject}))`;
const topicContinuation = new RegExp(`^(?:一并|先|暂时)?${modifiers}${topicAction}${actionEnd}`);
const chineseSwitch = new RegExp(
  `(?:${switchStart}(?:${turnOff}${feature}|把${feature}${turnOff}|${avoidLookup})`
  + `|${command}${topicStart}(?!不可${lookup}|不准${particle}${requestEnd})`
  + `(?:${standalone}|${refusal}${lookup}${details}))${particle}(?=并|${requestEnd})`, 'g',
);

// An English comma may also continue a previous phrase (“do not disable, skip…”).
const switchVerb = '(?:disable|turn off|avoid|skip|exclude|ignore)';
const report = '(?:\\b(?:error|warning|weird|failed|failure|denied|problem|exception|notice)|报错|错误|警告|失败|提示)';
const clause = `(?:^|[。！？；.!?;]|(?<!\\b${switchVerb})(?!(?<=${report})${pause} ?no access )${pause})`;
const englishLookup = '(?:use|using|read|reading|check|checking|consult|consulting|search|searching|query|querying|access|accessing'
  + '|reference|referencing|refer to|referring to|rely on|relying on|look(?:ing)?(?: up)?|retrieve|retrieving|include|including'
  + '|pull|pulling|return|returning|browse|browsing|open|opening|enable|enabling)';
const englishLibrary = '(?:(?:my|the|this|that|our|your|personal|private|local|any) ){0,3}knowledge (?:library|base)\\b';
const material = '(?:information|data|content|results|articles|notes|material|documents|files|sources)';
const englishObject = `(?:automatically )?(?:${englishLookup}(?: (?:and|or) ${englishLookup})? )?`
  + `(?:(?:(?:for|at|up) )?(?:anything|this|(?:(?:any|the|my|our|your) )?${material}(?: (?:and|or) ${material})?) )?`
  + `(?:(?:in|from|at|into|through|to) )?${englishLibrary}`;
const englishOnline = '(?:use|search|check|browse) (?:the )?(?:web|internet|online|public sources)';
const skipEnglish = new RegExp(
  '\\b(?:do not|dont|never|without|no need (?:to|for)|must not|mustnt|should not|shouldnt) '
  + `(?:need |(?:need|want) (?:you )?to )?${englishObject}`, 'i',
);
const englishSettings = '(?:and )?(?:how (?:about my (?:data|articles|files|notes)|(?:do|can) i '
  + '(?:re-?enable|enable|turn|undo|restore)(?: (?:it|this|that))?(?: back)?(?: on)?)|where is (?:the|that) setting'
  + '|what does (?:that|this|it) mean|(?:is|will) (?:it|this|that) (?:reversible|permanent|'
  + '(?:delete|remove|affect) (?:my |the )?(?:articles|data|notes|files)))';
const separator = `(?: |${pause} ?)`;
const scope = '(?:this time|for now|for this(?: request| question| turn)?|to answer(?: (?:my|the|this) question| this)?)';
const modifier = `(?:${scope}|please)`;
const courtesy = `(?:${separator}${modifier}){0,2}(?=${questionEnd}| and )`;
const publicEnglish = new RegExp(`^(?:${separator}and (?:then )?${englishOnline}\\b(?:${courtesy})?)+`, 'i');
const englishQuestion = new RegExp(`^(?:[?？]|${separator}${englishSettings}${courtesy})`, 'i');
const englishSwitch = new RegExp(
  `(?:${clause}|note[:：]) ?(?:${modifier}${separator}){0,2}(?:${englishOnline}(?:${separator}and |${pause} ?)(?:then )?(?:${modifier}${separator}){0,2})?`
  + `(?:(?:i want to )?${switchVerb} ${englishObject}|no (?:access to )?${englishLibrary})`
  + `(?: (?:search|retrieval|query|feature|tool))?${courtesy}`, 'giu',
);

// Inspect the ending after the complete command. Settings questions keep the
// original scope. A public search may have its own object with or without a comma.
function declined(text: string, command: RegExp, online: RegExp, question: RegExp) {
  for (const match of text.matchAll(command)) {
    const tail = text.slice(match.index + match[0].length);
    const search = online.exec(tail);
    const end = search ? tail.slice(search[0].length) : tail;
    if (!question.test(end) && (search || endPattern.test(end))) return true;
  }
  return false;
}

const hardBreak = /[\r\n\u2028\u2029]/u;
const continuation = new RegExp(`(?:[,，、:：]|${refusal}|怎么|如何|为何|才能|没有|不是要你|为什么|能否|能不能|并且?|\\b(?:and|or|not|dont|shouldnt|mustnt|didnt|cant|cannot|wont|doesnt|wouldnt|couldnt|never|without|want to|how (?:to|(?:do|can) (?:i|you|we))))$`, 'i');

function compactLine(line: string) {
  return line.replace(/knowledge\s+(?:library|base)/gi, '知识库').replace(/\s/gu, '');
}

function boundary(space: string, index: number, original: string) {
  if (!hardBreak.test(space)) return ' ';
  // Wraps after punctuation or a negation still belong to the same clause.
  const before = original.slice(Math.max(0, index - 48), index).replace(/\s+/gu, ' ');
  const next = index + space.length;
  if (/[,，、:：?？]/.test(original[next])) return ' ';
  // Keep a wrapped question ending together without joining an unrelated request.
  if (/[吗呢了啦吧]/.test(original[next]) && wrappedQuestion.test(compactLine(original.slice(next, next + 48)))) return ' ';
  if (/\bknowledge$/i.test(before) && /^(?:library|base)\b/i.test(original.slice(next, next + 9))) return ' ';
  if (continuation.test(before) || continuation.test(compactLine(before))) {
    // “知识库不用” is already complete. Keep the next line as context
    // for its ending, unlike a wrap in “不要 / 关闭知识库”.
    if (!completeRefusal.test(compactLine(before))) return ' ';
    const following = original.slice(next, next + 128);
    const action = following.split(/[\r\n\u2028\u2029]\s*(?=请|帮我|麻烦)/u, 1)[0];
    if (topicContinuation.test(compactLine(action))) return ' ';
  }
  return ', ';
}

function refuses(words: string, switchesOnly = false) {
  // Mask whole A-not-A words first, then distinguish e.g. “检查不查” from “查不查”.
  const compact = words.replace(/knowledge (?:library|base)/gi, '知识库')
    .replace(publicGap, '$1，')
    .replace(/(\p{Script=Han}{2,3}) ?不 ?\1/gu, '·')
    .replace(/现在(?= ?不 ?在)/gu, '现在·')
    .replace(/([摘纪提纲概主简]要|[应使调启利引]用|[排检审调]查|解读|查看|部分|(?:无论|不管|不论)如何)(?= ?[不别])(?!不[到出见])/gu, '$1·')
    .replaceAll(' ', '').replace(/(\p{Script=Han})不\1/gu, '·');
  return (!switchesOnly && (direct.test(compact) || skipEnglish.test(words)))
    || declined(compact, chineseSwitch, publicAction, chineseQuestion)
    || declined(words, englishSwitch, publicEnglish, englishQuestion);
}

export function knowledgeContextIntent(text: string) {
  if (!/知识库|knowledge\s+(?:library|base)/i.test(text)) return 'default';
  const words = text.replace(/['’]s\b/gi, '').replace(/[「」“”‘’《》"']/gu, '').trim();
  // Direct refusals may wrap anywhere. Only clause-level switches need a
  // second pass that treats separate lines as potential command boundaries.
  if (refuses(words.replace(/\s+/gu, ' ')) || (hardBreak.test(words) && refuses(words.replace(/\s+/gu, boundary), true))) return 'decline';
  // "Knowledge Base" alone does not open private articles.
  return KNOWLEDGE_CONTEXT_TRIGGER.test(text) ? 'request' : 'default';
}

export function requestsKnowledgeContext(text: string): boolean {
  return knowledgeContextIntent(text) === 'request';
}
