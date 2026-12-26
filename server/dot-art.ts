import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import type { DotPhoto, DotStory } from '../src/utils/dot-reader.js';
import { validateDailyReportMediaBuffer } from './daily-report-media-service.js';

// Each entry names a separate editorial illustration, in reading order. Do not
// substitute an unrelated illustration when a topic is missing or exhausted.
const subjects: [RegExp,string][] = [
  [/大模型|语言模型|推理模型|知识图谱|language model|LLM|chatgpt|claude|gemini/i,'语言模型'],
  [/智能语音|语音|翻译|播客|话筒|speech|microphone|voice/i,'声音与语音'],
  [/视觉|识别|多模态|vision/i,'机器视觉'],
  [/图像生成|绘图|图像编辑|文生图|生成式图像|image generation/i,'生成式图像'],
  [/智能体|代理模型|助理|助手|\bagents?\b/i,'智能助手'],
  [/评测|榜单|基准测试|benchmark/i,'模型评测'],
  [/AI 安全|幻觉|深度伪造|伦理|辨伪|对齐|deepfake/i,'人工智能与辨伪'],
  [/开源|开放权重|open source|github/i,'开源协作'],
  [/处理器|芯片|显卡|半导体|GPU|CPU|semiconductor|chip/i,'芯片'],
  [/数据中心|算力|机房|云计算|云服务|data cent|cloud computing/i,'数据中心'],
  [/芯片|晶圆|存储|内存|wafer|memory/i,'晶圆与存储'],
  [/电网|电力|用电|输电|电缆|铜缆|copper cable|electricity/i,'电力网络'],
  [/程序|编程|代码|开发者|开发工具|程序员|programming|coding|developer/i,'软件开发'],
  [/信息安全|网络安全|漏洞|加密|隐私|安全更新|cybersecurity|privacy/i,'数据安全'],
  [/天文|宇宙|望远镜|天体|射电|telescope|astronomy/i,'射电天文'],
  [/农业机器人|自动采摘|农机|agricultural robot/i,'农业机器人'],
  [/手机|安卓|smartphone|iphone|android/i,'智能手机'],
  [/眼镜|头显|可穿戴|smart glasses|headset/i,'智能眼镜'],
  [/耳机|降噪|音频|headphones|earbuds/i,'耳机'],
  [/无人机|无人飞行|drone|quadcopter/i,'无人机'],
  [/电动汽车|充电桩|新能源车|电动车|electric vehicle/i,'电动汽车'],
  [/高铁|铁路|列车|train|railway/i,'高速列车'],
  [/卫星|低轨|航天|空间站|satellite/i,'人造卫星'],
  [/风电|风能|风力发电|风机|wind turbine/i,'风力发电'],
  [/基因|遗传|蛋白质|生物学|生命科学|生物技术|genome|biology|DNA/i,'生命科学'],
  [/航运|港口|贸易|关税|集装箱|货运|container|shipping|cargo/i,'货运港口'],
  [/图书|书店|电子书|读物|文学|阅读器|阅读计划|e-book|library|books/i,'阅读'],
  [/摄影|相机|胶片|镜头|camera|photography/i,'摄影'],
  [/电影|视频|纪录片|影像|视频生成|video|cinema/i,'电影与视频'],
  [/家庭实验室|私有云|家庭服务器|家庭网络|硬盘|home server|homelab|\bNAS\b/i,'家庭服务器'],
  [/城市|东京|市区|都市|skyline|urban/i,'城市'],
  [/太阳能|光伏|可再生能源|solar/i,'太阳能'],
  [/水母|海蜇|jellyfish/i,'水母'],
  [/冰川|冰盖|冰山|极冰|glacier/i,'冰川'],
  [/海底光缆|光纤|光通信|submarine cable|fibre optic/i,'海底光缆'],
  [/配送机器人|无人配送|配送车|delivery robot/i,'无人配送'],
  [/机械臂|工业机器人|机器人|robot arm|robotics/i,'工业机械臂'],
  [/电子纸|墨水屏|电子书|阅读器|e-book reader|e-ink/i,'电子书阅读器'],
  [/麦克风|播客|话筒|microphone|podcast/i,'录音棚'],
  [/主板|电路|电子元件|微控制器|单片机|嵌入式|circuit|motherboard/i,'电子电路'],
  [/火箭|运载器|航天发射|rocket/i,'火箭发射'],
  [/电池|电芯|储能|battery/i,'电池组'],
  [/全球合作|跨境|国际合作|互联互通|international cooperation/i,'全球互联'],
  [/金融|资本市场|股市|上市|股价|证券|交易所|financial district/i,'金融市场'],
  [/云计算|云存储|云服务|云端|cloud computing/i,'云服务'],
  [/生物医|医学|实验室研究|临床研究|显微镜|microscope|laboratory research/i,'实验室研究'],
  [/货机|货运航线|航空运输|飞机|航空公司|cargo plane|airplane/i,'航空运输'],
  [/智能家居|家庭自动化|智能照明|home automation|smart home/i,'智能家居'],
  [/游戏本|笔记本电脑|laptop|macbook/i,'笔记本电脑'],
  [/迷你主机|迷你电脑|mini pc|mini computer/i,'迷你主机'],
  [/掌机|steam deck|handheld console/i,'游戏掌机'],
  [/手表|腕表|手环|智能穿戴|smartwatch/i,'智能手表'],
  [/人形机器人|仿生机器人|具身智能|humanoid robot/i,'人形机器人'],
  [/自动驾驶|无人驾驶|无人货车|autonomous vehicle|self driving/i,'自动驾驶'],
  [/地铁|轨道交通|subway|metro train/i,'城市轨道交通'],
  [/覆冰|除冰|iced power lines/i,'输电线路覆冰'],
  [/3D\s*(场景|动画|建模|设计|model|render)|三维建模|blender/i,'三维建模'],
  [/编程语言|编程工具|AI\s*编程|programming language|computer programming/i,'编程工具'],
  [/近存计算|堆叠内存|堆叠芯片|HBM\d|stacked memory/i,'堆叠存储'],
  [/温室|现代农业|设施农业|greenhouse/i,'温室农业'],
  [/帛书|古籍|文献修复|古文书|manuscript/i,'古代文献'],
  [/月亮|木星|行星|火星|观星|Jupiter|stargazing/i,'月球与行星'],
  [/操作系统|桌面系统|windows|macOS|desktop environment/i,'桌面系统'],
  [/制造业|智能工厂|产线|工业互联网|smart factory/i,'智能制造'],
];

export async function topicArt(story: DotStory, used: Set<string>) {
  const headline = [...story.topics ?? [], story.title, story.imageHints?.query, story.category].join(' ');
  const matches = subjects.map(([pattern],i)=>({i, pos:headline.search(pattern)}))
    .filter(t=>t.pos>=0).sort((a,b)=>a.pos-b.pos || b.i-a.i);
  for (const {i} of matches) {
    const file = Math.floor(i / 16) + '.webp';
    const original = fileURLToPath(new URL('../public/dot-art/' + file, import.meta.url));
    const source = existsSync(original) ? original : fileURLToPath(new URL('../dist/dot-art/' + file, import.meta.url));
    const bytes = await sharp(source).extract({
      left:i % 4 * 384 + 8, top:Math.floor(i % 16 / 4)*256 + 9,
      width:368, height:238,
    }).jpeg({quality:89}).toBuffer();
    const {filename} = validateDailyReportMediaBuffer(bytes, 'image/jpeg');
    if (used.has(filename)) continue;
    used.add(filename);
    const photo: DotPhoto = {filename,illustration:true,author:'Orbit',license:'',page:'',licenseUrl:'',
      caption:subjects[i][1]+' · AI 专题插画'};
    return {photo,bytes};
  }
}
