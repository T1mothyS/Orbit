import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadImageProcessor } from './runtime/image-processor.js';
import type { DotPhoto, DotStory } from '../src/utils/dot-reader.js';
import { validateDailyReportMediaBuffer } from './daily-report-media-service.js';
import { pictureSubjects, topicPattern } from './dot-topics.js';

// Each entry names a separate editorial illustration, in reading order. Do not
// substitute an unrelated illustration when a topic is missing or exhausted.
const subjects: [RegExp,string][] = [
  [/大模型|语言模型|推理模型|知识图谱|language model|LLM|chatgpt|claude|gemini/i,'语言模型'],
  [/智能语音|语音|翻译|播客|话筒|speech|microphone|voice/i,'声音与语音'],
  [/视觉模型|视觉识别|机器视觉|计算机视觉|图像识别|computer vision|machine vision/i,'机器视觉'],
  [/图像生成|绘图|图像编辑|文生图|生成式图像|image generation/i,'生成式图像'],
  [/智能体|代理模型|智能助理|智能助手|AI\s*助手|AI\s*助理|AI agent|agents?/i,'智能助手'],
  [/模型评测|模型榜单|大模型评估|基准测试|AI\s*评测|benchmark/i,'模型评测'],
  [/AI 安全|幻觉|深度伪造|伦理|辨伪|对齐|deepfake/i,'人工智能与辨伪'],
  [/开源|开放权重|open source|github/i,'开源协作'],
  [/处理器|芯片|显卡|半导体|GPU|CPU|semiconductor|chip|microprocessor/i,'芯片'],
  [/数据中心|算力|机房|云计算|云服务|data cent(?:er|re)|cloud computing/i,'数据中心'],
  [/存储芯片|晶圆|存储|内存|wafer|computer memory/i,'晶圆与存储'],
  [/电网|电力|用电|输电|电缆|铜缆|copper cable|electricity/i,'电力网络'],
  [/编程|源代码|代码编辑|代码仓库|开发者|开发工具|程序员|命令行工具|programming|coding|software developer/i,'软件开发'],
  [/信息安全|网络安全|漏洞|加密|隐私|安全更新|cybersecurity|privacy/i,'数据安全'],
  [/天文|宇宙|望远镜|天体|射电|telescope|astronomy/i,'射电天文'],
  [/农业机器人|自动采摘|农机|agricultural robot/i,'农业机器人'],
  [/手机|安卓|smartphone|iphone|android/i,'智能手机'],
  [/智能眼镜|AI\s*眼镜|头显|smart glasses|VR headset/i,'智能眼镜'],
  [/耳机|耳塞|headphone|earbud/i,'耳机'],
  [/无人机|无人飞行|drone|quadcopter/i,'无人机'],
  [/电动汽车|汽车充电|充电桩|新能源车|electric vehicle/i,'电动汽车'],
  [/高铁|铁路|列车|railway|railroad|(?:high[- ]speed|bullet|passenger|rail|freight) train|train (?:station|travel|delay|service)/i,'高速列车'],
  [/卫星|低轨通信|人造卫星|satellite/i,'人造卫星'],
  [/风电|风能|风力发电|风力涡轮|wind turbine/i,'风力发电'],
  [/基因|遗传|蛋白质|生物学|生命科学|生物技术|genome|biology|DNA/i,'生命科学'],
  [/航运|港口|国际贸易|贸易关税|集装箱|海运货运|container (?:ship|port|terminal)|shipping (?:port|route)|cargo ship/i,'货运港口'],
  [/图书|书店|电子书|读物|文学|阅读器|阅读计划|e-book|public library|bookstore|books/i,'阅读'],
  [/摄影|相机|胶片|镜头|camera|photography/i,'摄影'],
  [/电影|视频|纪录片|电影影像|video|cinema/i,'电影与视频'],
  [/家庭实验室|私有云|家庭服务器|家庭网络|硬盘|home server|homelab|\bNAS\b/i,'家庭服务器'],
  [/城市|东京|市区|都市|skyline|urban/i,'城市'],
  [/太阳能|光伏|solar (?:panel|power|energy)/i,'太阳能'],
  [/水母|海蜇|jellyfish/i,'水母'],
  [/冰川|冰盖|冰山|极冰|glacier/i,'冰川'],
  [/海底光缆|光纤|光通信|submarine cable|fibre optic/i,'海底光缆'],
  [/配送机器人|无人配送|配送车|delivery robot/i,'无人配送'],
  [/机械臂|工业机器人|机械手|robot arm|industrial robot/i,'工业机械臂'],
  [/电子纸|墨水屏|电子书|阅读器|e-book reader|e-ink/i,'电子书阅读器'],
  [/麦克风|播客|话筒|microphone|podcast/i,'录音棚'],
  [/主板|电路|电子元件|微控制器|单片机|嵌入式|circuit|motherboard/i,'电子电路'],
  [/火箭(?!队)|运载器|航天发射|rocket (?:launch|engine)|launch vehicle/i,'火箭发射'],
  [/电池|电芯|储能|battery/i,'电池组'],
  [/全球合作|跨境|国际合作|互联互通|international cooperation/i,'全球互联'],
  [/金融市场|资本市场|股市|上市公司|上市交易|挂牌上市|首次公开募股|股价|证券|交易所|financial district|IPO/i,'金融市场'],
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
  [/城市轨道交通|地铁|轨道交通|subway|metro train/i,'城市轨道交通'],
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

// Additional plates for topics that recur across several days. Keep the four
// rows on each sheet in order, including distinct scenes of the same subject.
const alternate: [RegExp,string][] = [
  // 4 · models and software
  [/大模型|语言模型|语言处理|知识图谱|language model|\bLLMs?\b/i,'语言模型'],
  [/多模态|跨模态|multimodal/i,'多模态模型'],
  [/智能体|智能助理|智能助手|\bagents?\b/i,'智能体'],
  [/评测|跑分|基准测试|benchmark/i,'性能评测'],
  [/开源|开放权重|open source|github/i,'开源开发'],
  [/隐私|数据安全|加密|硬盘安全|data security|encryption/i,'数据保护'],
  [/幻觉|深度伪造|AI\s*安全|模型安全|deepfake/i,'人工智能与辨伪'],
  [/语音|翻译|speech|audio transcription/i,'语音处理'],
  [/机器视觉|计算机视觉|图像识别|视觉检测|machine vision|computer vision/i,'机器视觉'],
  [/对话模型|聊天机器人|语音助手|智能助手|AI\s*助手|chatbot|chatgpt/i,'对话助手'],
  [/视频生成|生成视频|生成式视频|文生视频|视频模型|video generation/i,'视频生成'],
  [/图像生成|生成图像|图片编辑|图像编辑|生成式图像|image generation/i,'生成式图像'],
  [/大模型|推理模型|语言模型|模型训练|model training|language model|\bLLMs?\b/i,'模型训练与推理'],
  [/模型评估|模型评测|AI\s*评测|基准测试|benchmark/i,'模型评测'],
  [/代码助手|编程助手|AI\s*编程|编程智能体|coding agent/i,'智能编程'],
  [/开源|开放权重|软件协作|open source|github/i,'开源协作'],

  // 5 · chips and computation
  [/半导体|晶圆|芯片制造|光刻|wafer|semiconductor/i,'半导体制造'],
  [/加速卡|显卡|算力|GPU|graphics card/i,'计算加速卡'],
  [/机房|数据中心|算力|服务器液冷|液冷服务器|服务器|server rack|data cent(?:er|re)/i,'计算中心'],
  [/云计算|云端|云服务|cloud computing/i,'云服务'],
  [/芯片|微处理器|半导体|microchip|microprocessor/i,'芯片检测'],
  [/处理器|CPU|主板|computer processor|microprocessor|motherboard/i,'处理器'],
  [/内存|DRAM|memory module/i,'内存模组'],
  [/机房|数据中心|算力中心|data cent(?:er|re)/i,'数据中心园区'],
  [/芯片|集成电路|微控制器|半导体|integrated circuit|microchip/i,'集成电路'],
  [/量子计算|量子芯片|量子处理器|quantum comput(?:er|ing)/i,'量子计算'],
  [/云存储|云服务|云端|云计算|cloud storage/i,'云端存储'],
  [/服务器|机房|数据中心|算力|server rack|data cent(?:er|re)/i,'服务器维护'],
  [/硬盘|机械存储|\bHDD\b|hard drive|hard disk/i,'机械硬盘'],
  [/堆叠内存|堆叠芯片|芯片封装|先进封装|存储芯片|HBM|stacked memory/i,'芯片堆叠'],
  [/算力|超算|计算集群|超级计算|服务器|supercomputer|computing cluster/i,'高性能计算'],
  [/半导体|芯片|晶圆|wafer|semiconductor/i,'硅晶圆'],

  // 6 · personal computing and security
  [/开发者|开发工具|编程|程序员|软件开发|源代码|命令行工具|programming|software developer/i,'程序开发'],
  [/桌面系统|操作系统|系统更新|windows|macOS|desktop environment/i,'桌面系统'],
  [/编程|源代码|代码工具|程序员|开发工具|软件开发|软件容器|docker|software developer|coding/i,'程序编写'],
  [/手机|移动影像|smartphone|iphone/i,'手机影像'],
  [/网络安全|信息安全|安全更新|攻击防护|云安全|漏洞|cybersecurity/i,'网络防护'],
  [/加密|数据安全|网络安全|信息安全|密钥|encryption/i,'数据加密'],
  [/开源|软件开发|开放源代码|open source|github/i,'开源社区'],
  [/笔记本电脑|游戏本|laptop|notebook computer/i,'笔记本电脑'],
  [/折叠屏|折叠手机|foldable/i,'折叠屏设备'],
  [/隐私|指纹识别|生物识别|手机安全|privacy|fingerprint/i,'身份与隐私'],
  [/移动支付|手机支付|电子支付|电子钱包|收银台|mobile payment|digital wallet/i,'移动支付'],
  [/(?<!细胞|血液|基因|脐带血)银行|银行信贷|金融机构|banking/i,'银行服务'],
  [/云计算|云服务|云开发|开发工具|软件开发|cloud computing/i,'云端开发'],
  [/数据库|数据存储|数据管理|database/i,'数据库'],
  [/安全更新|操作系统|系统升级|安全补丁|安全漏洞|security update/i,'系统安全'],
  [/开源|开放源代码|软件|开发工具|软件包|软件库|容器镜像|open source|software|docker|container runtime/i,'软件组件'],

  // 7 · devices, mobility and science
  [/电动汽车|电动车|新能源车|新能源汽车|充电桩|electric vehicle/i,'电动汽车'],
  [/自动驾驶|无人驾驶|无人出租|激光雷达|self.driving|autonomous vehicle/i,'自动驾驶'],
  [/工业机器人|机械臂|自动化产线|智能工厂|robot arm|industrial robot/i,'工业机器人'],
  [/卫星|航天|低轨|satellite/i,'卫星通信'],
  [/无人机|无人飞行|农业飞防|drone|quadcopter/i,'无人机'],
  [/语音|智能音箱|翻译|speech|voice assistant/i,'语音技术'],
  [/智能眼镜|增强现实|AR\s*眼镜|smart glasses|augmented reality/i,'智能眼镜'],
  [/手机|安卓|smartphone|android|iphone/i,'智能手机'],
  [/自动驾驶|智慧交通|无人驾驶|车联网|autonomous driving/i,'智能交通'],
  [/风电|太阳能|光伏|风力发电|可再生能源|wind farm|solar panel/i,'新能源发电'],
  [/航天|运载火箭|探月|太空发射|rocket|spaceflight/i,'航天发射'],
  [/耳机|降噪耳塞|earbud|headphone/i,'无线耳机'],
  [/仿生机器人|人形机器人|具身智能|机器人研发|机械手|robotics laboratory|humanoid/i,'机器人研发'],
  [/芯片|晶圆|半导体|wafer|semiconductor/i,'晶圆制造'],
  [/基因|生命科学|遗传|蛋白质|genome|\bDNA\b/i,'生命科学'],
  [/电子书|阅读器|读书|书店|e-book|bookstore/i,'数字阅读'],

  // 8 · additional recurring subjects
  [/云服务|云计算|云端|远程办公|cloud computing/i,'云端互联'],
  [/语言模型|大模型|语音|语言翻译|自然语言|language model|\bLLMs?\b/i,'语言智能'],
  [/编程|程序员|代码开发|开发者|开发工具|coding|programming/i,'软件开发'],
  [/隐私|数据保护|生物识别|privacy/i,'隐私保护'],
  [/数据中心|海底光缆|光通信|通信网络|data cent(?:er|re)|submarine cable/i,'通信基础设施'],
  [/手机|智能终端|安卓|smartphone|iPhone|Android/i,'移动设备'],
  [/神经网络|机器学习|深度学习|人工智能|AI\s*芯片|machine learning|neural net(?:work)?/i,'神经网络'],
  [/芯片|显卡|处理器|GPU|CPU|microprocessor|microchip/i,'计算芯片'],
  [/大模型|语言模型|模型训练|机器学习|model training|language model|\bLLMs?\b/i,'模型训练'],
  [/数据中心|机房|算力|云计算|服务器|data cent(?:er|re)|server room/i,'数据中心网络'],
  [/云服务|云存储|云计算|云平台|cloud computing/i,'云计算平台'],
  [/信息安全|数据安全|网络安全|云安全|加密|cybersecurity/i,'数据安全'],
  [/评测|跑分|性能测试|基准测试|benchmark/i,'性能测试'],
  [/智能体|智能助理|智能助手|AI\s*助手|AI\s*助理|agents?/i,'智能助手'],
  [/操作系统|安全更新|桌面系统|系统更新|软件升级|software update|operating system/i,'软件更新'],
  [/显示器|超宽屏|显示屏|computer monitor/i,'电脑显示器'],

  // 9 · space, privacy and connected devices
  [/空间站|载人航天|航天员|space station/i,'空间站'],
  [/卫星|低轨|星座组网|satellite constellation/i,'低轨卫星'],
  [/探月|月球|登月|lunar (?:lander|rover|mission|probe|surface)|moon landing/i,'月球探测'],
  [/卫星|卫星地面站|卫星天线|卫星通信|satellite/i,'卫星通信'],
  [/云安全|数据安全|网络安全|信息安全|云服务|cloud security/i,'云端防护'],
  [/隐私|邮件安全|数据保护|加密|privacy|encryption/i,'隐私与保密'],
  [/信息安全|网络安全|安全漏洞|云安全|网络防护|cybersecurity/i,'网络安全'],
  [/数据安全|信息安全|网络安全|加密|漏洞|cybersecurity|encryption/i,'信息安全'],
  [/终端安全|手机安全|设备安全|安全更新|隐私|device security/i,'设备保护'],
  [/深度伪造|人脸识别|人脸合成|AI\s*换脸|deepfake|facial recognition/i,'人脸辨识'],
  [/内容溯源|数字水印|图片核查|图像鉴伪|内容认证|content provenance/i,'图像验证'],
  [/移动支付|扫码支付|数字钱包|电子支付|mobile payment/i,'移动支付'],
  [/工业机器人|仓储机器人|智能制造|智能工厂|自动化产线|industrial robot/i,'智能工厂'],
  [/基因|蛋白质|生物学|生命科学|生物技术|protein|genomic/i,'生物计算'],
  [/智能眼镜|智能穿戴眼镜|smart glasses/i,'智能眼镜'],
  [/语音助手|智能音箱|语音|smart speaker/i,'语音助手'],

  // 10 · recurring coverage and weekend reading
  [/语言模型|大模型|模型训练|知识库|language model|\bLLMs?\b/i,'知识与模型'],
  [/推理模型|模型推理|大模型|深度学习|神经网络|reasoning model/i,'人工智能推理'],
  [/智能体|AI\s*助手|智能助手|编程助手|\bagents?\b/i,'智能助理'],
  [/算力|高性能计算|服务器|加速卡|超算|数据中心|GPU|supercomputer|supercomputing/i,'计算集群'],
  [/地铁|城市轨道|轨道交通|metro train|subway/i,'城市轨道交通'],
  [/摄影|长焦|相机|拍摄|photography|camera lens/i,'摄影'],
  [/电影|视频|摄影机|纪录片|影视|cinema|video/i,'影视制作'],
  [/手机|移动终端|安卓|smartphone|android|iphone/i,'智能手机'],
  [/大模型|神经网络|人工智能|机器学习|推理模型|AI\s*(?:模型|应用)|AI model|machine learning|neural net(?:work)?/i,'人工智能'],
  [/编程|开发者|软件开发|开发工具|源代码|命令行工具|programming|software developer/i,'开发工具'],
  [/推理模型|模型推理|算法|神经网络|大模型|reasoning model/i,'算法与推理'],
  [/多模态|跨模态|视觉模型|语音模型|multimodal/i,'多模态技术'],
  [/金融中心|证券交易所|金融市场|financial district/i,'金融中心'],
  [/数据安全|信息安全|隐私|加密|网络安全|data security|cybersecurity|encryption/i,'数据保护'],
  [/社交平台|社交网络|社交媒体|短视频平台|即时通讯|social media/i,'社交网络'],
  [/机器狗|四足机器人|具身智能|robot dog|quadruped robot/i,'四足机器人'],

  // 11 · resources, infrastructure and research
  [/原油|石油|油轮|油价|油气贸易|oil tanker|crude oil/i,'石油运输'],
  [/黄金价格|国际金价|现货金价|黄金储备|黄金交易|金条|(?:^|\s)金价(?!格)|gold bullion|gold price/i,'黄金'],
  [/外汇|汇率|人民币兑|美元兑|foreign exchange|exchange rate/i,'外汇'],
  [/集装箱|海运码头|货运港口|航运|港口|shipping container|container terminal/i,'货运港口'],
  [/眼镜(?!蛇)|光学镜片|eyeglasses|spectacles/i,'眼镜'],
  [/感知机器人|移动机器人|机器人感知|机器人视觉|mobile robot|robot perception/i,'机器人感知'],
  [/平板电脑|平板设备|新款平板|iPad|tablet computer/i,'平板电脑'],
  [/操作系统|系统更新|操作系统升级|软件更新|system update|operating system/i,'系统更新'],
  [/人工智能|模型训练|机器学习|深度学习|神经网络|AI model|machine learning|neural network/i,'模型训练'],
  [/编程|命令行工具|开发者|软件开发|代码编辑器|源代码|software engineer|programming/i,'开发环境'],
  [/[456]G\s*(?:基站|天线|通信|网络)|通信基站|移动通信|蜂窝网络|cell tower|cellular antenna/i,'移动通信'],
  [/细胞|生物医学|细胞学|cell biology|cell reprogramming|microscopy/i,'细胞研究'],
  [/气候变化|减排|碳排放|碳中和|全球变暖|carbon emissions|climate change/i,'气候与排放'],
  [/储能|储电|新能源发电|能源转型|energy storage/i,'储能电站'],
  [/客机|航空公司|飞机|航空运输|民航|airliner|passenger plane/i,'民航'],
  [/徒步|远足|登山|山地旅行|山野|hiking|trekking/i,'户外徒步'],
];

const plates = subjects.concat(alternate).map(([pattern,caption],i) => ({
  pattern:topicPattern(pattern), caption, i, order:i<subjects.length ? -i : i,
}));
// Cache only the identity of each fixed tile. Recent images can then be
// skipped without decoding the entire sheet again on every related story.
const filenames = new Map<number,string>();

export async function topicArt(story: DotStory, used: Set<string>) {
  const headline = pictureSubjects(story);
  // Prefer the most specific phrase at the same position in the first topic.
  const matches = plates.flatMap(plate => {
    const hit = plate.pattern.exec(headline);
    return hit ? [{...plate,pos:hit.index,length:hit[0].length}] : [];
  }).sort((a,b)=>a.pos-b.pos || b.length-a.length || a.order-b.order);
  for (const {i,caption} of matches) {
    const cached = filenames.get(i);
    if (cached && used.has(cached)) continue;
    const file = Math.floor(i / 16) + '.webp';
    const original = fileURLToPath(new URL('../public/dot-art/' + file, import.meta.url));
    const source = existsSync(original) ? original : fileURLToPath(new URL('../dist/dot-art/' + file, import.meta.url));
    const sharp = await loadImageProcessor();
    const bytes = await sharp(source).extract({
      left:i % 4 * 384 + 8, top:Math.floor(i % 16 / 4)*256 + 9,
      width:368, height:238,
    }).jpeg({quality:89}).toBuffer();
    const {filename} = validateDailyReportMediaBuffer(bytes, 'image/jpeg');
    filenames.set(i,filename);
    if (used.has(filename)) continue;
    used.add(filename);
    const photo: DotPhoto = {filename,illustration:true,author:'Orbit',license:'',page:'',licenseUrl:'',
      caption:caption+' · AI 专题插画'};
    return {photo,bytes};
  }
}
