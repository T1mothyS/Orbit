export const edition = {
  schema_version:'experiment/v1', mode:'validation_only', edition_id:'synthetic', edition_date:'2026-06-01',
  timezone:'Asia/Shanghai', window:{ start:'2026-05-30T08:00:00+08:00', end:'2026-06-01T08:00:00+08:00', date_only_policy:'标明日期' },
  summary:['合成摘要'], personal:{fictional:true,tasks:[]},
  items:Array.from({length:10},(_,i)=>({
    id:'story-'+i, category:'科技与互联网', title:'实验新闻 '+i, published_at:'2026-05-31', published_precision:'source_date',
    sources:[{name:'公开来源',url:'https://example.com/article/'+i,role:'primary'}],fact:'合成事实',abstract_zh:'摘要',
    analysis:'合成分析',relevance:'帮助理解本地流程',priority:'中',keywords:['示例'],
    confidence:{level:'中',basis:'模拟'},image_url:null
  }))
};
