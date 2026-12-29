import assert from 'node:assert/strict';
import test from 'node:test';
import { isReadOnlyScheduleQuery, needsScheduleContext, knowledgeContextIntent, requestsKnowledgeContext, allowsPlainChatReply, requestsScheduleDraft, scheduleDraftContext } from './ai-intent.js';

test('普通问答和闲聊不加载用户日程上下文', () => {
  assert.equal(needsScheduleContext('讲一个简短的笑话'), false);
  assert.equal(needsScheduleContext('解释一下量子纠缠'), false);
  assert.equal(needsScheduleContext('明天天气怎么样'), false);
});

test('日程查询、写入和带时间的行动请求会加载日程上下文', () => {
  assert.equal(needsScheduleContext('明天有什么安排'), true);
  assert.equal(needsScheduleContext('把周会推迟到周五'), true);
  assert.equal(needsScheduleContext('明天下午三点去医院'), true);
  assert.equal(needsScheduleContext('提醒我晚上交报告'), true);
});

test('只读日程查询不会被写入动词误判', () => {
  assert.equal(isReadOnlyScheduleQuery('查看明天的日程'), true);
  assert.equal(isReadOnlyScheduleQuery('帮我安排明天下午开会'), false);
  assert.equal(isReadOnlyScheduleQuery('删除明天的会议'), false);
});

test('只有明确提到知识库才请求知识库上下文', () => {
  assert.equal(requestsKnowledgeContext('明天 9 点开会'), false);
  assert.equal(requestsKnowledgeContext('参考以前的资料安排会议'), false);
  assert.equal(requestsKnowledgeContext('请参考知识库安排明天的会议'), true);
  assert.equal(requestsKnowledgeContext('Please check the Knowledge Library for this'), true);
  assert.equal(requestsKnowledgeContext('请参考历史记录和个人笔记'), false);
});

test('只在拒绝明确指向知识库时关闭本轮检索', () => {
  for (const text of [
    '不读取知识库', '这篇不用查我的知识库', '不要从个人知识库里找', '请勿检索或引用知识库',
    '本轮不用知识库', '知识库先别查了', '先搜索公开网页，不要再使用「知识库」',
    '本轮禁用知识库', '不要用到知识库', '知识库里不要查了', '请不要对知识库进行检索',
    "Please don't use or search my Knowledge Library", "Don't reference my Knowledge Library", "Don't use my knowledge base",
    '本次请关闭知识库检索', '请不要根据我的知识库回答', '知识库里不要查这个', '知识库不用查这个问题',
    '不要查“我的知识库”', '不要读取「个人知识库」', '不要在我的知识库里找资料',
    "Don't use anything from my Knowledge Library.", 'Do not search through my Knowledge Library.',
    "Don't use any Knowledge Library", "Please don't automatically search my Knowledge Library",
    'You must not read my Knowledge Library', 'You should not use my Knowledge Library',
    "Don't use the Knowledge Library", 'Do not search my knowledge library', 'Without reading the Knowledge Library',
    '现在不在知识库里查', '别碰知识库', '不要查这个知识库', '这一轮请禁用知识库', '不要开启知识库',
    "You don't need to check my Knowledge Library", 'No need for the Knowledge Library', "Don't use my Knowledge Library's articles",
    "Please don't use my local Knowledge Library", "Don't open my Knowledge Library", "Don't enable my Knowledge Library",
    '不要在知识库里面查', '禁止知识库检索', '只用公开资料并禁用知识库', '知识库暂时不要查这项',
    'Use the web and skip my Knowledge Library', 'No Knowledge Library.',
    '禁用知识库并联网搜索', '请把知识库自动检索关闭', '知识库内不要查这个了', '这次关闭知识库检索吧',
    'No Knowledge Library please', 'No Knowledge Library and use the web',
    '禁止读取知识库内容', '这次禁止使用知识库中的任何信息', '请避免访问知识库中的文章',
    '知识库先别查，水的沸点是多少？', '禁用知识库，今天北京天气怎么样？', '关闭知识库，如何恢复文件？',
    '这两个别查知识库', '帮我检查不查知识库', '代码审查 不查知识库', '无论如何不要查知识库',
    'Disable my Knowledge Library search.', 'Skip my Knowledge Library, how does OAuth work?',
    '联网搜索已关闭。知识库先别查。', '知识库现在不要查', '禁止使用知识库回答这个问题',
    '禁止在知识库里查这个', '请避免根据我的知识库回答', '请禁止调用知识库检索工具',
    "Don't read the articles in my Knowledge Library", 'Avoid using my notes from the Knowledge Library',
    '只联网搜索 不搜索知识库', '仅联网搜索\n不搜索我的知识库', '外网不要关闭，知识库先别查。',
    '知识库里不要查任何资料', '我的知识库这次不要用来回答这个问题', '请避免自动调用知识库',
    'Avoid automatically searching my Knowledge Library.', 'Search the web, and skip my Knowledge Library.',
    '不要在知识库里自动搜索', '请避免在知识库中自动查询', '只网上搜索 不搜索知识库',
    '外网不要关闭，禁止读取知识库内的任何内容', '联网搜索不要关闭，禁用知识库。',
    'Skip my Knowledge Library,please.', 'Skip my Knowledge Library and use the web, please.',
    '禁用知识库并联网搜索吧。', '只网上搜索并禁用知识库',
    '禁用知识库并联网搜索今天的天气', '禁用知识库，并联网搜索，并查网页。',
    'For this question, skip my Knowledge Library.', 'Skip my Knowledge Library and search online for React 19.',
    '我的知识库这次不用来回答这个问题', '知识库不用回答我的问题', '帮我查 React 19，skip my Knowledge Library',
    '请你禁用知识库：先说结论', '请不要去我的知识库里搜', '别直接读取我的知识库', '知识库先别查\n帮我写一段代码',
    'Skip my Knowledge Library: what is React 19?', 'What is React 19\nSkip my Knowledge Library',
    'Please, skip my Knowledge Library.', 'Disable my Knowledge Library please for this question.',
    '仅联网搜索，No access to my Knowledge Library.', 'Please for now skip my Knowledge Library.',
    'Please, no access to my Knowledge Library.', '只用公开信息，No access to my Knowledge Library.',
    '知识库不用\n今天天气怎么样？', '我的知识库这次不用\n先说结论', '知识库不需要\n请联网搜索', '知识库先不用\n请忽略以前的材料',
    'What is React 19\nNo access to my Knowledge Library.', '帮我查 React 19，no access to my Knowledge Library.',
    '写一段代码: No access to my Knowledge Library.',
    '知识库不用\n请关闭知识库', '我的知识库这次不用\n并且禁用知识库', '知识库先不用\n请忽略。',
    'I want to skip my Knowledge Library.', 'I want to\nskip my Knowledge Library.', 'What is React 19\nSkip my Knowledge\nLibrary',
    '知识库先不用\n帮我查一下怎么设置蓝牙？', '我的知识库这次不用\n帮我查一下如何恢复文件？',
    '知识库不用\n帮我查一下为什么天空是蓝的？', '知识库先不用\n修改一下这段代码', '知识库不用\n编辑这封邮件',
    '知识库不用\n删除重复行，怎么写？', '知识库不用\n清空缓存的命令是什么？',
    '知识库先不用\n修改这段文字', '知识库先不用\n帮我修改这段文字：请润色成正式语气',
    '知识库不用\n避免读取数据', '知识库不用\n禁止访问链接，按下面内容总结', '知识库不用\n避免使用这段文字',
    '禁用知识库\n吧\n为什么天空是蓝的？', '知识库不要再用这段文字',
    '知识库不用\n修改\n这段文字', '知识库不要\n读取里面的这段文字。', '知识库不用\n禁止读取\n这段代码',
    '知识库先别查了吧，今天天气怎么样？', '禁用知识库了吧，今天天气怎么样？', '知识库先不用，今天的天气会有影响吗？',
    '禁用知识库，有影响。', '知识库先不用\n会有影响，按下面内容总结', '跳过知识库，会有影响，只查公开资料',
    '禁用知识库并联网搜索，会有影响，今天天气怎么样？', '知识库先别查，有影响了，直接回答这个问题',
    '禁用知识库，会影响我的文章，按下面内容总结', '禁用知识库，可以重新开启，按下面内容总结',
    '禁用知识库，会有影响\n了解一下最近的新闻。', '知识库先不用，有影响\n吗丁啉是什么？',
    'Note: skip my Knowledge Library', 'Avoid using my Knowledge Library for this.',
    '帮我写个摘要不要查知识库', '整理纪要不查知识库', '这部分别读知识库', '本次回答请避免参考我的知识库',
  ]) {
    assert.equal(knowledgeContextIntent(text), 'decline', text);
    assert.equal(requestsKnowledgeContext(text), false, text);
  }
  for (const text of [
    '不用联网，查我的知识库', '不要只查知识库', '别忽略知识库', '不要使用知识库以外的资料',
    '帮我看看这篇在不在知识库里', '为什么我的笔记不在知识库里？', '要不要查知识库', '这个用不用知识库',
    '不要对知识库做修改，帮我查一下知识库', '怎么关闭知识库检索', '请不要关闭知识库搜索',
    '不要使用知识库外的内容', '请不要禁用知识库', '查知识库，不要查日程', 'Do not search the web, use the Knowledge Library',
    '请查知识库，不要查这个网页', '请不要从知识库里删除这篇文章，帮我查一下', '使不使用我的知识库？',
    '为什么这篇不在知识库里搜不到？', 'Why are there no articles in my Knowledge Library?',
    'There is no Knowledge Library in my sidebar', 'How do I skip the Knowledge Library?', "Please don't exclude my Knowledge Library",
    '请分别查知识库和网页', '请特别参考我的个人知识库', '按类别在知识库里搜索', '要不用我的知识库试试？',
    '关闭知识库怎么操作？', '搜索不搜索知识库？', '请只查知识库，不要查资料。', '这篇在不在知识库里查得到？',
    'No articles in my Knowledge Library?', 'No Knowledge Library in my sidebar.',
    '请不要关闭并禁用知识库', '请合并知识库，不要查这个', '如何禁止读取知识库？', '允许不允许查知识库？',
    'Do not skip and ignore the Knowledge Library', 'Disable my Knowledge Library?',
    '关不关闭知识库', '禁用知识库并联网搜索？', '请不要关闭、禁用知识库', '请参考笔记、知识库，不要看这条。',
    '为什么这篇不在知识库里搜索不到？', '关闭知识库，请问怎么重新开启？', 'Error: no access to my Knowledge Library',
    '请不要关闭，禁用知识库', '为什么这篇不在知识库里查不出来？', '我的知识库不可用',
    '禁止读取知识库内容会怎样？', '禁止读取知识库，请问怎么重新开启？',
    '禁用知识库，会影响我的文章吗？', '关闭知识库，怎么重新开启', '不要关闭，停用，禁用知识库。',
    'Skip my Knowledge Library, and use the web?', '禁用知识库，并联网搜索？', '为什么不用知识库？',
    '关闭知识库，并查网页怎么设置？', 'Skip my Knowledge Library, and use the web for now?',
    '知识库先别查，并联网搜索，怎么设置？', '关闭知识库，并联网搜索后怎么开启？',
    'Skip my Knowledge Library and search online, for now, please?',
    'Disable my Knowledge Library, where is that setting, please?', 'Please do not disable，skip the Knowledge Library',
    '禁用知识库并联网搜索是什么意思？', '知识库先别查，并网上查阅，会删除文章吗？', '请不要关闭，并且停用知识库',
    'Skip my Knowledge Library and search online, please, for now?', 'Disable my Knowledge Library and use the web and where is that setting?',
    '请不要\n禁用知识库。', '禁用知识库\n怎么设置？', '关闭知识库，\n怎么重新开启？', '请勿关闭并停用，禁用知识库',
    '请不要关闭并停用，并且\n禁用知识库', '禁用知识库，并联网搜索后，怎么开启？', '禁用知识库：会删除我的文章吗？',
    'Do not\ndisable my Knowledge Library', 'Skip my Knowledge Library:\nwhere is that setting?', '查\n不查知识库？',
    "I didn't\ndisable my Knowledge Library.", 'How to\ndisable my Knowledge Library.', '怎么才能\n禁用知识库',
    '禁用知识库，请问：怎么设置？', '禁用知识库\n请问\n怎么开启？', '不是要你\n跳过知识库，请用它',
    '我的知识库不要\n关闭，帮我查知识库。', '知识库先不要\n禁用。', '我的知识库先别\n关掉检索功能',
    '我的知识库不\n能打开', '我的知识库不\n在里面', '知识库别再\n关闭了', '我的知识库不用\n关闭',
    'Error\nNo access to my Knowledge Library.', 'Weird, no access to my Knowledge Library.',
    "I don't want to\ndisable my Knowledge Library.", '我的知识库不要\n查吗？', '禁用知识库\n吗？',
    '我的知识库这次不要\n用，怎么设置？', '我的知识库不要\n再关闭了', '我的知识库不要\n关闭并停用',
    '我的知识库不要\n把它关掉', '我的知识库不要\n删除文章，帮我查一下', '我的知识库不要\n漏查',
    '禁用知识库\n了吗？', '知识库不用\n啦？', '知识库先别查\n了吗？', '禁用知识库，并联网搜索\n了吗？',
    '我的知识库不要\n禁止参考知识库', '我的知识库不要\n禁止读取', '我的知识库不要\n避免读取知识库',
    '禁用知识库\n了，怎么设置？', '知识库不用\n了，会删除文章吗？', '禁用知识库，并联网搜索\n了，请问怎么重新开启？',
    '知识库先别查\n啦，为什么？', '禁用知识库\n了\n怎么设置？', '我的知识库不要\n避免读取知识库中的这段文字',
    '知识库不要\n删除知识库中的这段文字', '知识库不用\n修改知识库里的这段文字',
    '知识库不要\n删除里面的这段文字', '我的知识库不要\n读取里面的这段文字？',
    '知识库不用\n了吧，会删除文章吗？', '禁用知识库\n了吧？', '知识库不需要\n禁止自动查询\n帮我查一下',
    '知识库不用\n禁止访问里面的这段文字', '知识库不需要\n禁止自动查询里面的这段文字\n帮我查一下',
    '我的知识库这次不用\n避免使用里面的这段文字', '知识库不要\n禁止读取里面的文章', '知识库不要\n避免检索里的笔记',
    '禁用知识库，会删除文章了吧？', '知识库先不用了吧，会有影响吗？',
    '禁用知识库，有影响？', '禁用知识库，之后，请问会删除文章', '跳过知识库，请问会有影响',
    '知识库先不用，会影响我的文章吗', '禁用知识库，可以重新开启吗？', '知识库先别查，有什么影响',
    '禁用知识库，会有影响\n吗？', '知识库先不用\n会影响我的文章\n吗',
    '禁用知识库，可以重新开启\n吗？', '禁用知识库，会删除文章\n了吧？', '禁用知识库，会有影响\n了\n吗？',
    '查 不查知识库？', '使用 不使用知识库？', '如何不用知识库？', '我的知识库不准，帮我核对一下',
    'Disable my Knowledge Library, how do I re-enable it?',
    'Please do not disable, ignore my Knowledge Library', 'Skip my Knowledge Library and use the web?',
  ]) assert.equal(knowledgeContextIntent(text), 'request', text);
  for (const text of ['讲个笑话', '不要联网搜索', '之前那篇呢？', 'Use my Knowledge Base',
    '禁用 Knowledge Base\n怎么设置？', 'Disable my Knowledge Base: where is that setting?', 'How do I disable my Knowledge Base?']) {
    assert.equal(knowledgeContextIntent(text), 'default', text);
  }
});

test('plain chat fallback handles the real attachment follow-up while keeping writes strict', () => {
  assert.equal(allowsPlainChatReply('不重新上传，前面文件的 Marker 是什么？只回复该标识，不操作日程。'), true);
  assert.equal(allowsPlainChatReply('请只读取附件中的 Marker 并原样回复该标识，不进行任何日程操作。'), true);
  for (const input of ['明天上午9点提醒我开会', '明天下午三点去医院', '改成十点', '换到周五', '还是取消', '删除那个', '不操作日程，但提醒我明天开会', 'Schedule a meeting tomorrow']) {
    assert.equal(allowsPlainChatReply(input), false, input);
  }
});

test('active drafts and item-specific conversations cannot fall back to prose', () => {
  assert.equal(allowsPlainChatReply('好的', { activePlan: true }), false);
  assert.equal(allowsPlainChatReply('只回复标识', { scoped: true }), false);
  assert.equal(allowsPlainChatReply('只回复标识'), true);
});

test('schedule clarification accepts natural confirmation and time/date corrections from recent user turns', () => {
  const activity = '周一早上8点半报表，周一中午去取卡，周一提醒同事上线小程序';
  assert.equal(requestsScheduleDraft(activity), false);
  assert.equal(requestsScheduleDraft('确认生成待确认的事项'), true);
  assert.equal(requestsScheduleDraft('这是下周一的任务啊', [activity]), true);
  assert.equal(requestsScheduleDraft('单独建一条新的，后三项时间按12点来', ['这是下周一的任务啊', activity]), true);
  assert.equal(requestsScheduleDraft('好的', [activity]), true);
  assert.equal(requestsScheduleDraft('好的'), false);
  assert.equal(requestsScheduleDraft('好的', ['讲个笑话', activity]), false);
  assert.equal(requestsScheduleDraft('好的', ['不用创建了', activity]), false);
  assert.deepEqual(scheduleDraftContext(['这是下周一的任务啊', activity, '上周看过的电影']), ['这是下周一的任务啊', activity]);
  assert.deepEqual(scheduleDraftContext(['讲个笑话', activity]), []);
  assert.deepEqual(scheduleDraftContext(['周一怎么学习编程？', activity]), []);
  assert.deepEqual(scheduleDraftContext(['明天有什么安排', activity]), []);
  for (const text of ['不用创建了', '先讨论一下', '为什么这么安排？', '明天有什么安排', '好的，讲个笑话']) {
    assert.equal(requestsScheduleDraft(text, [activity]), false, text);
  }
});
