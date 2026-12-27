import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import sharp from 'sharp';
import type { DotStory } from '../src/utils/dot-reader.js';
import { matchesPhoto, selectPhotos } from './dot-photos.js';

const editions = [
  '多模态/语言模型|3D 场景/开发工具|人形机器人|智能手表|云服务|' +
    '编程语言|游戏本|迷你主机|中国高铁|覆冰|' +
    '卫星|北京城市|温室|掌机|北京地铁|' +
    '机房|自动驾驶|智能眼镜|堆叠内存|模型评测|' +
    '算力/GPU|桌面系统|智能工厂|帛书|月亮与木星',
  '开源语言模型/多模态评测|代码助手/开发者|芯片/数据中心|文件隐私/数据安全|低空无人机|' +
    '安卓手机/长焦镜头|家庭储能/光伏|云服务/算力|空间站/航天|半导体设备/智能制造|' +
    '智能翻译/语音|安全更新/操作系统|公路自动驾驶/电动汽车|大模型安全/幻觉|新能源车/电池|' +
    '开源软件/桌面系统|信息安全/加密|高速铁路/列车|神经网络/机器视觉|生成式图像/摄影|' +
    '智能体/编程|机器人/机械臂|芯片存储/硬盘|天文/射电望远镜|自然科学/蛋白质',
  'GPU/数据中心|AI 评测/开源权重|云计算/开发工具|电动汽车/充电桩|AI 助手/语言模型|' +
    '银行/电子支付|程序员/编程语言|无人机/城市|智能眼镜/可穿戴|智能手机/操作系统|' +
    '新模型/视频生成|卫星/低轨|安全更新/加密|无人驾驶/智能汽车|显卡/内存|' +
    '语音通话/翻译|网络安全/隐私|榜单/幻觉|工业机器人/制造业|图像识别/基因|' +
    '火箭/探月|存储/家庭服务器|软件/开源|电影/摄影|手机/电子书',
  '编程助手/智能体|半导体/晶圆|电力/电网|芯片/处理器|大模型/计算机视觉|' +
    'GPU 机房/云服务|开发工具/安全更新|操作系统/手机|移动支付/零售|云安全/信息安全|' +
    '多模态/评测|显示器/游戏本|卫星通信/手机|视频生成/深度伪造|立体声/耳机|' +
    '基因测序/生命科学|太阳能/风电|数据中心/抗旱节水|人工智能安全/开源|机器学习/自动驾驶|' +
    '量子计算/硬件|大模型/开源权重|开源/数据库|编程/家庭实验室|电子书/书店',
];
const item = (subjects: string, index: number): DotStory => ({
  title:subjects, topics:subjects.split('/'), publisher:'合成测试', summary:'合成', why:'验证离线图片',
  url:'https://news.synthetic.org/news/'+index, time:'2026-01-01T07:00:00Z',
});

for (const hinted of [true,false]) test(
  '外部图库持续不可用，四期不同新闻含重复主题，每一期 25 张图互不重复'+(hinted?'（带图片线索）':'（无图片线索）'), async () => {
  const recent = new Set<string>();
  for (const [day, topics] of editions.entries()) {
    let calls = 0;
    const stories = topics.split('|').map((s,i) => {
      const story = item(s,day*25+i);
      if (hinted) story.imageHints = {query:s};
      return story;
    });
    const {chosen,failures} = await selectPhotos(stories,{recent,intervalMs:0,
      fetcher:async () => { calls++; throw Error('offline'); }});
    assert.equal(calls,2);
    assert.equal(stories.length,25);
    if (hinted) assert.equal(failures.length,25);
    // Without a query these two archive matches precede the provider outage.
    const localOnly = !hinted && (day===0 || day===2) ? 5 : -1;
    assert.deepEqual(failures.map(f=>f.index),stories.map((_,i)=>i).filter(i=>i!==localOnly));
    if (localOnly>=0) {
      const photo = chosen.find(c=>c.index===localOnly)?.photo;
      assert.match(photo?.caption ?? '',day===0?/Programming code/:/Mobile payment/);
    }
    const missing = stories.filter((_,i) => !chosen.some(c => c.index===i)).map(s => s.title);
    assert.deepEqual(missing,[], '第 '+(day+1)+' 期缺图 '+missing.join('、'));
    assert.equal(chosen.length,25);
    for (const {photo,bytes} of chosen) {
      assert.equal(photo.filename,createHash('sha256').update(bytes).digest('hex')+'.jpg');
      assert.ok(!recent.has(photo.filename));
      recent.add(photo.filename);
      if (photo.illustration) assert.match(photo.caption,/AI 专题插画$/);
      else {
        assert.ok(photo.page && photo.author && photo.license && !recent.has(photo.page));
        recent.add(photo.page);
      }
    }
  }
});

test('未知主题或已经用尽的素材不借用无关图，不把 training 当成列车', async () => {
  const articles = ['陌生题目','training regimen',...Array(20).fill('覆冰')].map(item);
  const {chosen,failures} = await selectPhotos(articles,{intervalMs:0,fetcher:async () => new Response(null,{status:429})});
  assert.equal(failures.length,articles.length);
  assert.ok(chosen.length>0 && chosen.length<20);
  assert.ok(chosen.every(c => c.index>=2 && /覆冰/.test(c.photo.caption)));
});

test('区分交通和训练、软件和货运、产品发售和上市公司', async () => {
  const photoFor = async (title: string) => (await selectPhotos([item(title,0)],{
    intervalMs:0, fetcher:async () => new Response(null,{status:429}),
  })).chosen[0]?.photo.caption ?? '';
  for (const text of ['OpenAI trains new language models','train a neural network','train AI models']) {
    assert.match(await photoFor(text),/语言模型|神经网络|人工智能/,text);
  }
  assert.match(await photoFor('high-speed train launch'),/列车/);
  assert.match(await photoFor('passenger train service'),/列车/);
  assert.match(await photoFor('城市轨道交通'),/轨道交通/);
  for (const text of ['Docker container security','shipping software','a new software library',
    'cloud provisioning','code decoding','vision for the future','监管程序更新',
    'greenhouse gas emissions','温室气体减排','新款平板明天上市']) {
    assert.doesNotMatch(await photoFor(text),/港口|阅读|机器视觉|程序开发|软件开发|Programming code|Greenhouse|温室|金融市场/,text);
  }
  assert.match(await photoFor('上市公司财报'),/金融市场/);
  assert.match(await photoFor('货运港口扩建'),/Mannheim-Rheinhafen/);
  assert.match(await photoFor('新型温室种植'),/温室|Greenhouse/);
  assert.match(await photoFor('computer vision'),/视觉/);
});

test('在线配图按完整英文词检索，避免 AI 匹配铁路和 coding 匹配 decoding', () => {
  const match = (title:string,query:string) => matchesPhoto({title,description:''},query);
  assert.equal(match('European railway','AI'),false);
  assert.equal(match('Decoding','coding'),false);
  assert.ok(match('AI computing','AI'));
  assert.ok(match('Wind turbines by a lake','wind turbine'));
  assert.ok(match('A wind turbine','wind turbines'));
  assert.ok(match('海上风机正在建设','海上风机'));
});

test('中英文含义不匹配时不选邻近题材，具体主题优先，耗尽后不串图', async () => {
  async function captions(title: string, n=1) {
    const {chosen} = await selectPhotos(Array.from({length:n},(_,i) => item(title,i)),
      {intervalMs:0,fetcher:async () => new Response(null,{status:429})});
    return chosen.map(c => c.photo.caption);
  }
  for (const text of ['A dramatic rise in emissions','Food processor recall','Mortgage repayment rules change',
    'Lunar New Year holiday travel','Gene encoding and decoding','眼镜蛇',
    'API 封装教程','堆叠货箱提高运力','液冷发动机','公司支付巨额赔偿',
    '航空发动机主动降噪','股票代码调整','刑事诉讼程序','新药获批上市','家用吹风机','火箭队','Python package library',
    'revision for a television spot','prices skyrocket']) {
    assert.deepEqual(await captions(text),[],text);
  }
  assert.doesNotMatch((await captions('无人机充电站',4)).join(' '),/汽车|vehicle/i);
  assert.doesNotMatch((await captions('自动驾驶飞机',4)).join(' '),/汽车|自动驾驶|autonomous/i);
  assert.doesNotMatch((await captions('智能手表/可穿戴',5)).join(' '),/眼镜/);
  assert.deepEqual(await captions('聊天机器人',4),['对话助手 · AI 专题插画']);
  for (const [title,label] of [['空间站','空间站'],['多模态','多模态'],['视频生成','视频生成'],['代码助手','智能编程'],
    ['干细胞银行','细胞研究'],['5G 天线','移动通信'],['细胞重编程','细胞研究'],
    ['Cell reprogramming rejuvenates aged cells','细胞研究'],['新款平板明天上市','平板电脑']]) {
    assert.ok((await captions(title))[0]?.startsWith(label),title);
  }
});

// An unrelated, correctly licensed result must not become a picture by
// changing the subject of the search. No network is used in these cases.
async function commonsSelection(story: DotStory, first: string, second = first) {
  const calls: URL[] = [];
  const image='https://upload.wikimedia.org/wikipedia/commons/a/ab/Archive_photo.jpg';
  const page='https://commons.wikimedia.org/wiki/File:Archive_photo.jpg';
  const lookup=async () => [{address:'8.8.8.8',family:4 as const}];
  const fetcher: typeof fetch = async url => {
    calls.push(new URL(String(url)));
    if (String(url)===image) {
      const bytes=await sharp({create:{width:640,height:400,channels:3,background:'green'}}).jpeg().toBuffer();
      return new Response(new Uint8Array(bytes),{headers:{'content-type':'image/jpeg'}});
    }
    const media={url:image,descriptionurl:page,width:640,height:400,mime:'image/jpeg',mediatype:'BITMAP',
      extmetadata:{Artist:{value:'Synthetic'},LicenseShortName:{value:'CC BY 4.0'},
        LicenseUrl:{value:'https://creativecommons.org/licenses/by/4.0/'},
        ImageDescription:{value:calls.length===1 ? first : second}}};
    return Response.json({query:{pages:[{ns:6,title:'File:Archive photo.jpg',imageinfo:[media]}]}});
  };
  const {chosen}=await selectPhotos([story],{intervalMs:0,fetcher,lookup});
  return {calls,photo:chosen[0]?.photo};
}

test('没有图片线索时不按英文首词、相似字或栏目猜测在线图片', async () => {
  for (const [title,unrelated] of [
    ['聊天机器人','Industrial robot arm'],['对话机器人','Industrial robot arm'],
    ['农业机器人','Industrial robot arm'],['机器人割草机','Industrial robot arm'],
    ['train AI models','Passenger train'],['train a neural network','Passenger train'],
    ['细胞重编程','Programming computer'],['火箭队','Rocket launch'],
    ['量子计算取得进展','科技馆'],['无人驾驶飞机完成试飞','科技馆'],
  ]) {
    const story = {...item(title,0),category:'科技'};
    const {calls,photo}=await commonsSelection(story,unrelated);
    assert.notEqual(photo?.author,'Synthetic',title);
    assert.equal(calls.length,0,title);
  }
});

test('图片二次检查同时核对题材和许可，改变说明后不取图', async () => {
  const story = item('芯片',0);
  const ok = await commonsSelection(story,'Semiconductor wafer');
  assert.equal(ok.photo?.author,'Synthetic');
  assert.equal(ok.calls.length,3);
  assert.equal(ok.calls[0].searchParams.get('gsrsearch'),'semiconductor wafer filetype:bitmap');
  assert.equal(ok.calls[1].searchParams.get('titles'),'File:Archive photo.jpg');
  const changed = await commonsSelection(story,'Semiconductor wafer','Farm photograph');
  assert.equal(changed.calls.length,2);
  assert.notEqual(changed.photo?.author,'Synthetic');
});

test('普通读者用语不会在有图或素材耗尽时误配金价、汽车或实体机械', async () => {
  const select = async (title:string) => (await selectPhotos(Array.from({length:4},(_,i)=>item(title,i)),
    {intervalMs:0,fetcher:async()=>new Response(null,{status:429})})).chosen.map(c=>c.photo.caption);
  for (const title of ['国债基金价格','铂金价格','合金价格','资金价格']) {
    assert.doesNotMatch((await select(title)).join(' '),/黄金/,title);
  }
  for (const title of ['对话机器人研发','聊天机器人感知','聊天机器人研发','客服机器人感知']) {
    assert.doesNotMatch((await select(title)).join(' '),/机器人研发|机器人感知|机械臂/,title);
  }
  assert.doesNotMatch((await select('自动驾驶的飞机')).join(' '),/自动驾驶|智能交通/);
  assert.match((await select('北京CBD')).join(' '),/Beijing/i);
  for (const title of ['quantum computing','quantum computer']) {
    assert.match((await select(title)).join(' '),/量子计算/);
  }
});
