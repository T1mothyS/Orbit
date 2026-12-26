import { settingKeywords, searchSettings, type SearchableSetting } from './settings-search.js';
// Stable IDs are shared by the settings UI, search and read-only AI recall. No values or secrets.
const definitions = [
  {id:'ai-chat-model',section:'ai',label:'对话模型',description:'选择主对话使用的服务和模型。',admin:false},
  {id:'home-ai-settings',section:'ai',label:'首页智能推荐',description:'当前账号的首页推荐开关、模型与个人偏好授权。',admin:false},
  {id:'ai-api-usage',section:'ai',label:'API 用量与费用',description:'当前账号的模型调用与已报告费用，包含首页推荐。',admin:false},
  {id:'advanced-mail-import',section:'advanced-features',label:'邮箱导入',description:'收集邮箱事务，核对后确认导入。',admin:false},
  {id:'advanced-experience',section:'advanced-features',label:'记录经历',description:'复盘个人经历，预览后确认保存。',admin:false},
  {id:'advanced-research',section:'advanced-features',label:'研究与观点',description:'管理研究记录与已确认观点。',admin:false},
  {id:'statistics-filters',section:'statistics',label:'默认统计筛选',description:'个人活动报告的默认事项类型与日报来源；不改变自动周报或已保存快照。',admin:false},
  {id:'statistics-history',section:'statistics',label:'已保存报告',description:'查看当前账号保存的个人活动报告。',admin:false},
  { id: 'account-password', section: 'account', label: '修改密码', description: '验证当前密码，更新后所有 Orbit 登录失效；独立授权保留。', admin: false },
  {id:'android-push-enabled',section:'notifications',label:'Android 手机提醒',description:'独立账号开关，默认关闭；普通日程和周期事务通过 FCM 发送标题与时间。',admin:false},
  {id:'android-notification-permission',section:'notifications',label:'系统权限',description:'Android 系统通知、闹钟和提醒权限与电池优化。',admin:false},
  {id:'android-notification-diagnostics',section:'notifications',label:'通知诊断',description:'测试 Android 本地提醒与推送服务，查看设备注册和实机记录。',admin:false},
  { id: 'library-full-export', section: 'library', label: '导出全库', description: '下载当前账号的完整知识库 JSON。', admin: false },
  { id: 'library-personal-preferences', section: 'account', label: '个人资料', description: '身份、背景、专业兴趣与表达偏好。用于 Cloud 日报；首页推荐仅在单独授权后参考有限摘录。', admin: false },
  {
    "id": "setting-account-m2enu0",
    "section": "account",
    "label": "登录邮箱",
    "description": "",
    "admin": false
  },
  {
    "id": "setting-account-3jrccd",
    "section": "account",
    "label": "用户 ID",
    "description": "",
    "admin": false
  },
  {
    "id": "setting-account-1icbw7k",
    "section": "account",
    "label": "登录状态",
    "description": "",
    "admin": false
  },
  {
    "id": "setting-ai-1l45kwl",
    "section": "ai",
    "label": "AI 连接状态",
    "description": "",
    "admin": false
  },
  {
    "id": "setting-ai-8qd2c6",
    "section": "ai",
    "label": "个人 API Key",
    "description": "仅保存到当前账号，服务器不使用全局默认 Key。",
    "admin": false
  },
  {
    "id": "setting-ai-1xetp3u",
    "section": "ai",
    "label": "ChatGPT 套餐连接",
    "description": "保留 Orbit 账号登录，使用 ChatGPT 套餐进行手动聊天。仅主账号试点；不会自动接管日报或后台提醒。",
    "admin": false
  },
  {
    "id": "setting-ai-ixhew3",
    "section": "ai",
    "label": "WorkBuddy 默认解析模型",
    "description": "用于识别和整理日程，对话模型可单独选择。",
    "admin": false
  },
  {
    "id": "setting-ai-1s7nb9w",
    "section": "ai",
    "label": "联网搜索",
    "description": "Tavily 基础搜索；每轮最多两次，每月达到上限或服务额度不足时停止。请在服务商账户关闭自动付费。",
    "admin": false
  },
  {
    "id": "ai-model-capabilities",
    "section": "ai",
    "label": "测试模型能力",
    "description": "用少量模型额度测试是否支持图片和工具。",
    "admin": false
  },
  {
    "id": "setting-notifications-x4nqrq",
    "section": "notifications",
    "label": "提醒收件邮箱",
    "description": "每日摘要、周期提醒和日报使用同一个接收邮箱，默认使用注册邮箱。",
    "admin": false
  },
  {
    "id": "setting-notifications-aqnlsu",
    "section": "notifications",
    "label": "开启每日提醒",
    "description": "每天发送日程摘要；切换后立即保存。",
    "admin": false
  },
  {
    "id": "setting-notifications-1fhsl",
    "section": "notifications",
    "label": "提醒时间",
    "description": "",
    "admin": false
  },
  {
    "id": "setting-notifications-1ov9hhr",
    "section": "report-email",
    "label": "日报邮件",
    "description": "与每日摘要、提醒渠道和免打扰独立。开启后，新发布或更新的内容版本会入队，同一版本不会重复发送。切换后立即保存。",
    "admin": false
  },
  {
    "id": "setting-notifications-jguncx",
    "section": "notifications",
    "label": "常驻城市或区县",
    "description": "用于每日邮件天气和未指定地点的天气提问。只保存地点名称与坐标。",
    "admin": false
  },
  {
    "id": "setting-notifications-1q1t6v5",
    "section": "notifications",
    "label": "通知渠道",
    "description": "邮件、站内和浏览器通知渠道切换后立即保存。免打扰开启后可以调整时段。",
    "admin": false
  },
  {
    "id": "setting-notifications-receipts",
    "section": "notifications",
    "label": "投递记录",
    "description": "查看邮件、站内和浏览器通知的回执，暂停、恢复或核对单条提醒。",
    "admin": false
  },
  {
    "id": "setting-notifications-1tv1uzi",
    "section": "notifications",
    "label": "免打扰时段",
    "description": "期间的提醒会延迟到结束时间，不会被删除。",
    "admin": false
  },
  {
    "id": "setting-daily-report-mnulcn",
    "section": "daily-report",
    "label": "日报令牌",
    "description": "",
    "admin": false
  },
  {
    "id": "setting-daily-report-16vp9eg",
    "section": "daily-report",
    "label": "来源接收与转发",
    "description": "只控制哪些已写入生产服务器的日报进入正式网页和邮件；不会暂停本地或 Work Cloud 任务。保存后从下一次正式发布生效，不追溯发送。",
    "admin": false
  },
  {
    "id": "setting-daily-report-17lgo36",
    "section": "daily-report",
    "label": "日报个性化",
    "description": "编辑阅读偏好、近期关注、Watchlist 与 Cloud 研究框架。",
    "admin": false
  },
  {
    "id": "setting-library-16152wn",
    "section": "library",
    "label": "知识库发布令牌",
    "description": "用于外部工具发布和更新知识库。",
    "admin": false
  },
  {
    "id": "setting-tools-ulpim8",
    "section": "tools",
    "label": "Tools 工具中心",
    "description": "进入挂载应用菜单，选择要打开的网页工具。",
    "admin": false
  },
  {
    "id": "setting-mail-14p42mn",
    "section": "mail",
    "label": "QQ 邮箱账号",
    "description": "",
    "admin": false
  },
  {
    "id": "setting-mail-1egbdbh",
    "section": "mail",
    "label": "客户端授权码",
    "description": "在 QQ 邮箱中开启 IMAP 并获取客户端授权码。",
    "admin": false
  },
  {
    "id": "setting-mail-vapwyd",
    "section": "mail",
    "label": "启用日报读取",
    "description": "",
    "admin": false
  },
  {
    "id": "setting-mail-89jpyf",
    "section": "mail",
    "label": "配置状态",
    "description": "",
    "admin": false
  },
  {
    "id": "setting-caldav-ezvd0v",
    "section": "caldav",
    "label": "同步状态",
    "description": "",
    "admin": false
  },
  {
    "id": "setting-caldav-8fgfpw",
    "section": "caldav",
    "label": "自动同步",
    "description": "",
    "admin": false
  },
  {
    "id": "setting-data-vbr49b",
    "section": "data",
    "label": "可读数据导出",
    "description": "JSON 包含非敏感业务数据；CSV 为日程表。附件文件请使用加密备份。",
    "admin": false
  },
  {
    "id": "setting-data-nx5ki4",
    "section": "data",
    "label": "创建加密备份",
    "description": "设置至少 8 位的备份密码，下载当前账号的数据和附件。",
    "admin": false
  },
  {
    "id": "setting-data-wo8caa",
    "section": "data",
    "label": "从备份恢复",
    "description": "先选择备份文件，再输入密码检查内容并选择恢复方式。",
    "admin": false
  },
  {
    "id": "setting-admin-13rzxe9",
    "section": "admin",
    "label": "管理面板",
    "description": "管理用户、查看调试日志与全站备份。",
    "admin": true
  },
  {
    "id": "setting-guides-chaq97",
    "section": "guides",
    "label": "稳定联动规则",
    "description": "该版本规则同时注入日程助手和结构化导入，避免设置页文案与实际行为漂移。",
    "admin": false
  },
  {
    "id": "setting-guides-q3wrbv",
    "section": "guides",
    "label": "示例提示词",
    "description": "示例只读展示，可复制到 AI 对话中；提示词不会写入系统配置。",
    "admin": false
  },
  {
    "id": "setting-notifications-1s4l7g6",
    "section": "notifications",
    "label": "自动周报",
    "description": "回顾最近七天。开启后可以调整发送星期与时间，修改立即保存。",
    "admin": false
  },
  {
    "id": "setting-account-i5oc5l",
    "section": "account",
    "label": "用户头像",
    "description": "上传、更换或移除个人头像",
    "admin": false
  }
];
export const SETTINGS_REGISTRY: Array<SearchableSetting & {admin:boolean}> = definitions.map(item=>({...item,keywords:settingKeywords(item.label)}));
export const visibleSettings=(admin=false)=>SETTINGS_REGISTRY.filter(item=>admin||!item.admin);
export const findSettings=(query:string,admin=false)=>searchSettings(visibleSettings(admin),query);
export const settingDefinition=(section:string,label:string)=>SETTINGS_REGISTRY.find(item=>item.section===section&&item.label===label);
