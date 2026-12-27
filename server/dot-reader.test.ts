import test from 'node:test';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import express from 'express';
import sharp from 'sharp';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import type { IndexClose, DotStory } from '../src/utils/dot-reader.js';

const user='reader-owner', other='reader-other', address='reader@example.org';
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
Object.assign(process.env,{
  DATA_DIR:createTemporaryFixture('orbit-dot-reader-'),NODE_ENV:'test',APP_ENV:'development',APP_URL:'https://orbit.synthetic.org',
  ORBIT_DOT_DAILY:'true',ORBIT_DOT_USER:user,DOT_OWNER_MAIL_HASH:digest(address),SMTP_PASS:'fixture',
});
const db=await import('./db.js');
const store=await import('./activity-store.js');
const schedules=await import('./schedule-store.js');
const reminders=await import('./reminder-store.js');
const {inspectEdition,parseEdition}=await import('./dot-edition.js');
const {marketOverview}=await import('./dot-market.js');
const {canCheckReport,confirmsClose}=await import('./dot-market-reports.js');
const {selectPhotos,matchesPhoto}=await import('./dot-photos.js');
const {archivePhoto}=await import('./dot-archive.js');
const {prepareDot,waitForDotPreparation}=await import('./dot-prepare.js');
const {submitDot}=await import('./dot-submit.js');
const {processNotificationQueue}=await import('./notification-service.js');
const {dotDay,dotPersonal}=await import('./dot-personal.js');
const {createReportsReadRouter}=await import('./routes/reports-read.js');
const {createAuth}=await import('./auth.js');
const {generateDailyReportToken}=await import('./daily-report-token-service.js');
const {readPublicIssue,recentIssues}=await import('./dot-snapshot.js');
const {dailyReportMediaRoot}=await import('./daily-report-media-service.js');
const {setEmailTransportForTests}=await import('./email-service.js');
const {createUserBackup,restoreUserBackup}=await import('./backup-service.js');
const {toDailyReportView}=await import('./daily-report-service.js');
const {searchAll}=await import('./search-service.js');
await db.initDb();
await schedules.initScheduleDb();
await reminders.initReminderDb();
await store.initActivityDb();

const date='2026-12-25', at=date+'T16:45:00+08:00';
const settings={id:'read-pref',user_id:user,enabled:0,hour:8,minute:0,reminder_email:address,
  report_email_enabled:1,daily_report_delivery_sources:'["cloud"]',timezone:'Asia/Shanghai',created_at:at,updated_at:at};
for (const id of [user,other]) db.createUser({id,email:id===user?address:'other@example.org',role:'user',disabled:0,
  password_hash:'test',created_at:at,updated_at:at});
db.upsertReminder(settings);

const topics=['芯片','高铁','语音','空间站','眼镜','感知机器人','电动汽车','神经网络大模型','数据中心','电网','编程','网络安全','射电望远镜','相机',
  '耳机','图书','基因','火箭','无人机','风电','太阳能','电影','石油贸易','智能家居','水母','冰川','智能助手'];
const story=(i:number)=>({
  section:i<3?'lead':i<15?'brief':i<18?'focus':i<20?'deep':i<23?'watch':'extra',
  title:topics[i]+'的新进展',category:'科技',priority:i+1,summary:'合成摘要 '+i,why:'供本地演练 '+i,
  publisher:'合成通讯社',url:'https://news.synthetic.org/item/'+i,published_at:at,
  imageHints:{query:topics[i]},eventKey:'story-'+i,
  paragraphs:['本地合成的完整段落 '+i],sources:[{publisher:'另一家',url:'https://other.synthetic.org/story/'+i}],
});
const draft=(count=25)=>({date,items:Array.from({length:count},(_,i)=>story(i))});
const text=(s:string,type='text/csv')=>new Response(s,{headers:{'content-type':type}});
const provider:typeof fetch=async url=>{
  const u=new URL(String(url));
  if (u.host==='api.frankfurter.dev') {
    const base=u.searchParams.get('base'),quote=u.searchParams.get('quotes');
    return Response.json([19,21,22,23,24,25].reverse().map(day=>({base,quote,date:'2026-12-'+day,rate:day})));
  }
  if (u.host==='raw.githubusercontent.com') return text('Date,Price\n2026-12-23,70\n2026-12-24,69.3\n');
  if (u.host==='www.news.cn') {
    const [symbol,day,close] = u.pathname.split('/')[2].split('x');
    const label = symbol==='IXIC'?'纳斯达克综合指数':symbol==='HSI'?'恒生指数':'沪指';
    return text('<article>2026-12-'+day+' 收盘，'+label+'收报'+Number(close).toFixed(2)+'点</article>', 'text/html');
  }
  return new Response(null,{status:429});
};
const lookup=async()=>[{address:'8.8.8.8',family:4 as const}];
const equity=(day:string,close:number,symbol:IndexClose['symbol']='SSEC'):IndexClose[] =>
  ['www.news.cn','finance.sina.com.cn'].map(host=>({symbol,date:day,close,url:'https://'+host+'/'+
    day.replaceAll('-','')+'/'+symbol+'x'+day.slice(-2)+'x'+close+'xsample/c.html'}));

test('扩展稿按栏目与优先级排序，保护旧格式与公开来源边界',t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(at)});
  const original=draft(27);
  const publication=inspectEdition({...original,items:[...original.items].reverse()});
  const parsed=parseEdition(publication.body)!;
  assert.equal(parsed.items[0].title,story(0).title);
  assert.equal(parsed.items.length,27);
  assert.equal(parsed.items[19].section,'deep');
  assert.equal(parsed.items[24].paragraphs?.length,1);
  assert.equal(parseEdition(publication.body.replace('个人日报','其他日报')),null);
  assert.throws(()=>inspectEdition(draft(28)));
  const two=draft(2);
  for (const invalid of [
    {eventKey:'STORY-0'},{title:story(0).title+'！'},{section:'feature'},{priority:0},
    {sources:[{publisher:'重用主链接',url:story(1).url}]},{imageHints:{query:'city',page:'http://localhost/'}},
    {imageHints:{query:'port',page:'https://127.0.0.1/a'}},{imageHints:{query:'port',page:'https://a.org/t?token=123'}},
    {paragraphs:['<script>']},{paragraphs:['秘密 alice@example.org']},{paragraphs:Array(6).fill('长'.repeat(1000))},
    {image:{filename:'../../a'}},{published_at:'2026-12-24T08:00:00Z'},{published_at:'2026-12-26T08:00:00Z'},
  ]) assert.throws(()=>inspectEdition({...two,items:[story(0),{...story(1),...invalid}]}));
  assert.throws(()=>inspectEdition({...two,marketNote:{text:'伪造',publisher:'来源',url:story(1).url,published_at:'2026-12-30T00:00:00Z'}}));
  const {title,publisher,summary,why,url,published_at}=story(1);
  const old=inspectEdition({date,items:[{title,publisher,summary,why,url,published_at}]});
  assert.match(old.body,/^# AI 与科技日报/);
  assert.equal(parseEdition(old.body)?.rich,undefined);
});

test('七天内的旧链接、相同标题和没有进展的重复事件退出正刊，显式加更单独保留',t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(at)});
  const earlier=parseEdition(inspectEdition(draft(3)).body)!.items;
  const current=draft(5);
  current.items[0].url+='?utm_source=reader';
  current.items[1].url+='?chapter=2';
  current.items[2].url+='?chapter=3';
  current.items[2].title+='新版';
  const issue=inspectEdition(current,()=>earlier);
  assert.equal(issue.count,2);
  assert.equal(parseEdition(issue.body)?.items[0].section,'lead');
  const follow={...current,items:[{...current.items[2],followUp:'新增公开试用'}]};
  assert.equal(inspectEdition(follow,()=>earlier).count,1);
  assert.throws(()=>inspectEdition(draft(3),()=>earlier),/NO_NEW_ARTICLES/);
  assert.equal(inspectEdition({...draft(3),update:1},()=>earlier).count,3);
});

test('行情只读取指定媒体的静态文章，必须在可见正文确认指数、收盘日和点位',()=>{
  const [row]=equity(date,105);
  assert.ok(canCheckReport(row.url));
  for (const url of [row.url+'?a=1',row.url.replace('www.','proxy.'),row.url.replace('/20261225/','/admin/'),
    'https://www.news.cn/','https://127.0.0.1/'+row.url.split('/').slice(3).join('/')]) assert.equal(canCheckReport(url),false);
  const body='2026年12月25日，截至收盘，沪指报105.00点。';
  assert.ok(confirmsClose(body,row));
  assert.ok(confirmsClose(body.replace('沪指报','沪指涨0.14%，收报'),row));
  assert.ok(confirmsClose(body.replace('105.00',' <strong>105.00</strong> '),row));
  const overnight='2026-12-25 06:00 新华社纽约12月24日电，截至收盘，纳指上涨18.00点，收于105.00点。';
  assert.ok(confirmsClose(overnight,{...row,symbol:'IXIC',date:'2026-12-24'}));
  assert.ok(!confirmsClose(overnight,{...row,symbol:'IXIC'}));
  assert.ok(!confirmsClose(overnight,{...row,symbol:'IXIC',date:'2026-12-24',close:18}));
  for (const invalid of ['<script>'+body+'</script>','<!--'+body+'-->',body.replace('25日','24日'),body.replace('沪指','恒指'),
    body.replace('沪指报','沪指上涨'),body.replace('沪指报','沪指昨日收于'),
    body.replace('沪指报','沪指涨1%，深成指报'),body.replace('沪指报','沪指涨1%，北证50收于'),
    body.replace('截至收盘','12月24日收盘'),body.replace('截至收盘','2026-12-24收盘'),
    body.replace('截至收盘','24日收盘'),body.replace('截至收盘','午间收盘'),
    body.replace('截至收盘','昨日收盘'),body.replace('沪指报','沪指报102点，后者收于'),
    body.replace('105','1105'),body.replace('收盘','午盘'),body.replace('105.00点','105.00%')]) {
    assert.equal(confirmsClose(invalid,row),false);
  }
});

test('六项行情分开处理，独立来源、开市前、冲突、休市、日期和价格方向',async()=>{
  const previous='2026-12-24';
  const rows:IndexClose[]=[...equity(date,105),...equity(previous,100),
    ...equity(date,98,'HSI'),...equity(previous,100,'HSI'),...equity(previous,90,'IXIC'),...equity('2026-12-23',100,'IXIC')];
  const result=await marketOverview(date,rows,provider,[],Date.parse(at));
  assert.equal(result.quotes.length,6);
  assert.deepEqual(result.quotes.slice(0,3).map(q=>q.change),[5,-2,-10]);
  assert.equal(result.quotes[3].points.length,5);
  assert.equal(result.quotes[3].points[0].date,'2026-12-21');
  assert.equal(result.quotes[5].change,-1);
  const paths:string[]=[];
  const direct=await marketOverview(date,[],async(url,opts)=>{
    const u=new URL(String(url));
    paths.push(u.hostname);
    if (u.hostname!=='api.github.com') return provider(url,opts);
    assert.equal(new Headers(opts?.headers).get('accept'),'application/vnd.github.raw+json');
    assert.equal(opts?.redirect,'error');
    assert.equal(u.pathname,'/repos/datasets/oil-prices/contents/data/brent-daily.csv');
    return text('Date,Price\n2026-12-23,70\n2026-12-24,69.3\n');
  });
  assert.deepEqual(direct.quotes.at(-1),result.quotes.at(-1));
  assert.ok(!paths.includes('raw.githubusercontent.com'));
  const broken:typeof fetch=async()=>text('bad');
  const conflicts=await marketOverview(date,[...equity(date,100),...equity(date,101),...equity(date,99,'IXIC'),
    equity(previous,12,'HSI')[0],{...equity(previous,12,'HSI')[0],url:'https://xinhuanet.com/news'}],broken,[],Date.parse(at));
  assert.deepEqual(conflicts.quotes,[]);
  assert.equal(conflicts.missing.length,6);
  const pricesOnly:typeof fetch=async url=>new URL(String(url)).host==='www.news.cn'?provider(url):broken(url);
  const stale=await marketOverview(date,[...equity('2026-12-21',99),...equity('2026-12-05',99,'HSI')],pricesOnly,[],Date.parse(at));
  assert.equal(stale.quotes.length,1);
  assert.equal(stale.quotes[0].stale,true);
  assert.equal(stale.quotes[0].change,null);
  const early=await marketOverview(date,equity(date,105),pricesOnly,[],Date.parse(date+'T14:00+08:00'));
  assert.equal(early.quotes.length,0);
  const fake=await marketOverview(date,equity(date,105).map(r=>({...r,close:106})),pricesOnly,[],Date.parse(at));
  assert.equal(fake.quotes.length,0);
  const cached=await marketOverview(date,rows,broken,[result],Date.parse(at));
  assert.deepEqual(cached.quotes,result.quotes.slice(0,3));
});

test('贴题授权图按原报道页两次核验，拒绝第三方线索、失效许可、跳转和重复图',async()=>{
  assert.ok(!matchesPhoto({title:'The number of publications about large language models',description:''},'large language model'));
  assert.ok(!matchesPhoto({title:'Cloud computing',description:'a diagram'},'cloud computing'));
  const original=await sharp({create:{width:600,height:400,channels:3,background:'blue'}}).jpeg().toBuffer();
  const page='https://news.synthetic.org/public',image='https://news.synthetic.org/wafer.jpg';
  const story:DotStory={title:'芯片进展',time:at,why:'演练',summary:'合成',publisher:'合成',url:'https://news.synthetic.org/story',
    imageHints:{query:'semiconductor wafer',page}};
  const hits:string[]=[];
  let revoked=false,redirect=false,changedTitle=false;
  const fetcher:typeof fetch=async url=>{
    hits.push(String(url));
    if (String(url)===page) return text('<script type="application/ld+json">'+JSON.stringify({
      '@type':'ImageObject',name:changedTitle && hits.length===2?'Farm photograph':'Semiconductor wafer',
      author:'Synthetic',contentUrl:image,
      license:revoked && hits.length===2?'':'https://creativecommons.org/licenses/by/4.0/',
    })+'</script>','text/html');
    if (String(url)===image) return redirect?Response.redirect('https://example.org/wafer.jpg'):
      new Response(new Uint8Array(original),{headers:{'content-type':'image/jpeg'}});
    return new Response(null,{status:429});
  };
  const opts={fetcher,lookup,intervalMs:0};
  const matched=await selectPhotos([story,story],opts);
  assert.deepEqual(hits.slice(0,3),[page,page,image]);
  assert.equal(matched.chosen[0].photo.page,page);
  assert.notEqual(matched.chosen[1]?.photo.filename,matched.chosen[0].photo.filename);
  assert.equal(matched.chosen[0].photo.author,'Synthetic');
  hits.length=0; changedTitle=true;
  assert.ok((await selectPhotos([story],opts)).chosen[0].photo.illustration);
  assert.deepEqual(hits.slice(0,2),[page,page]);
  assert.ok(!hits.includes(image));
  hits.length=0; changedTitle=false; revoked=true;
  assert.ok((await selectPhotos([story],opts)).chosen[0].photo.illustration);
  assert.ok(!hits.includes(image));
  hits.length=0; revoked=false; redirect=true;
  assert.ok((await selectPhotos([story],opts)).chosen[0].photo.illustration);
  assert.ok(!hits.includes('https://example.org/wafer.jpg'));
  hits.length=0;
  const otherPage={...story,imageHints:{query:'semiconductor wafer',page:'https://other.synthetic.org/asset'}};
  const fallback=await selectPhotos([otherPage,otherPage],opts);
  assert.equal(hits.length,1);
  assert.equal(new URL(hits[0]).hostname,'commons.wikimedia.org');
  assert.equal(fallback.failures.length,2);
  assert.ok(fallback.failures.every(f=>f.reason==='limited'));
});

test('图库逐图验证文件、署名与许可，图库不可达时优先选用贴题资料照并跨版本去重',async()=>{
  const dir=path.resolve('public/dot-library');
  const {records}=JSON.parse(fs.readFileSync(path.join(dir,'credits.json'),'utf8'));
  assert.ok(records.length>=22);
  assert.equal(new Set(records.map((r:any)=>r.photo.page)).size,records.length);
  assert.equal(new Set(records.map((r:any)=>r.photo.filename)).size,records.length);
  assert.deepEqual(fs.readdirSync(dir).filter(f=>f.endsWith('.jpg')).sort(),records.map((r:any)=>r.photo.filename).sort());
  const base:DotStory={title:'',summary:'合成',why:'合成',publisher:'测试',url:'https://news.synthetic.org/test',time:at};
  for(const {subjects,photo} of records) {
    const match=archivePhoto({...base,title:subjects[0]},new Set(records.map((r:any)=>r.photo.filename).filter((f:string)=>f!==photo.filename)));
    assert.deepEqual(match?.photo,photo);
    assert.equal(digestBytes(match!.bytes)+'.jpg',photo.filename);
    assert.equal((await sharp(match!.bytes).metadata()).format,'jpeg');
    assert.ok(photo.author && photo.license && photo.page && photo.licenseUrl);
  }
  function digestBytes(bytes:Buffer) { return createHash('sha256').update(bytes).digest('hex'); }
  let calls=0;
  const outage:typeof fetch=async()=>{calls++;throw Error('offline');};
  const a={...base,title:'北京地铁列车增开'}; const b={...base,title:'轻量化智能手表'};
  const result=await selectPhotos([a,b,a,b],{fetcher:outage,intervalMs:0});
  assert.equal(calls,2);
  assert.match(result.chosen[0].photo.caption,/Beijing/i);
  assert.ok(result.chosen[1].photo.license);
  assert.notEqual(result.chosen[0].photo.filename,result.chosen[2].photo.filename);
  const denied=new Set(result.chosen.map(c=>c.photo.page));
  assert.equal(archivePhoto(a,denied),undefined);
  assert.ok(!archivePhoto({...base,title:'济滨高铁通车'},new Set())?.photo.caption.includes('Jakarta'));
  assert.equal(archivePhoto({...base,title:'陌生主题'},new Set()),undefined);
});

test('日程含跨日和时间冲突，已结束放后，待办分组，不混用其他账号',t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(at)});
  const base={user_id:user,calendar_id:'personal',all_day:false,category:'work',priority:'medium' as const,
    is_completed:false,is_repeated:false,reminders:[],is_high_risk:false};
  const event=(id:string,start:string,end:string,owner=user)=>schedules.createSchedule({...base,id,user_id:owner,
    type:'event',title:id,start_time:start,end_time:end,location:'合成会场'});
  event('上午场',date+'T09:00:00',date+'T12:00:00');
  event('会议甲',date+'T17:00:00',date+'T18:00:00');
  event('会议乙',date+'T17:30:00',date+'T18:30:00');
  event('跨日值班','2026-12-24T17:00:00',date+'T17:00:00');
  event('非本人日程',date+'T17:00:00',date+'T18:00:00',other);
  for(const [id,day] of [['明日','26'],['到期','25'],['逾期','24']]) schedules.createSchedule({...base,id,title:id,
    type:'todo',start_time:'2026-12-'+day+'T12:00:00'});
  const day=dotDay(user,date);
  assert.deepEqual(day.events.map(e=>e.title),['跨日值班','会议甲','会议乙','上午场']);
  assert.ok(day.events[1].conflict && day.events[2].conflict);
  assert.ok(day.events[3].ended);
  assert.deepEqual(day.tasks.map(t=>t.title),['逾期','到期','明日']);
  assert.match(day.tasks[1].href,/^\/schedule/);
  for (const suffix of ['', 'T00:00:00']) {
    const id = '全天活动'+suffix;
    schedules.createSchedule({...base,id,title:id,type:'event',all_day:true,
      start_time:'2026-12-24'+suffix,end_time:'2026-12-27'+suffix});
    const ongoing=dotDay(user,date).events.find(e=>e.title===id);
    assert.ok(ongoing && !ongoing.conflict && !ongoing.ended);
    assert.ok(!dotDay(user,'2026-12-27').events.some(e=>e.title===id));
  }
});

test('个人简报只合并同一邮箱绑定的并发读取，同毫秒换绑不复用旧结果',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(at)});
  t.after(()=>{db.deleteUserMailAccount(user);});
  // 地址始终与收件人不同，测试不连接邮箱。
  const account={id:'reader-mail',user_id:user,provider:'qq' as const,username:'other@example.invalid',
    encrypted_auth_code:'fixture-a',enabled:1,created_at:at,updated_at:at};
  const read=()=>dotPersonal(user,address,date);
  for (const change of [{enabled:0},{username:'changed@example.invalid'},{encrypted_auth_code:'fixture-b'}]) {
    db.upsertUserMailAccount(account);
    const before=read();
    db.upsertUserMailAccount({...account,...change});
    const [old,current,shared]=await Promise.all([before,read(),read()]);
    assert.deepEqual(old.inbox,{label:'邮箱设置已变更',rows:[]});
    assert.equal(current.inbox.label,change.enabled===0?'未开启未读摘要':'读取邮箱与收件地址不同');
    // 即使两种绑定返回相同的拒绝文案，也不能共用原先的并发任务。
    assert.notStrictEqual(current.weather,old.weather);
    assert.strictEqual(current,shared);
    assert.notStrictEqual(await read(),current);
  }
});

test('25 篇从交稿到冻结与唯一投递，收件视图只读本人、公私隔离、恢复保留图片',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(at)});
  const sent:any[]=[];
  setEmailTransportForTests({async sendMail(options){
    sent.push(options);return {accepted:[address],envelope:{to:[address]}};
  }});
  const input={...draft(),closes:equity(date,101),marketNote:{text:'合成市场解读',publisher:'测试',url:'https://news.synthetic.org/price',published_at:at}};
  const receipt=submitDot(user,input);
  assert.equal(receipt.status,'QUEUED');
  const report=store.getDailyReportCandidate(user,date,'cloud',receipt.contentHash)!;
  const notification=store.getNotification(report.emailNotificationId!,user)!;
  const listRow=toDailyReportView(report,false);
  assert.equal(listRow.excerpt,input.items[0].summary);
  assert.doesNotMatch(JSON.stringify(listRow),/imageHints|eventKey|orbit\.dot\.v2/);
  const search=(query:string)=>searchAll(user,{query,scope:'report'}).results;
  assert.equal(search('imageHints').length,0);
  const [found]=search(input.items[0].title);
  assert.match(found.snippet,/芯片的新进展/);
  assert.doesNotMatch(found.snippet,/imageHints|eventKey|orbit\.dot\.v2|published_at/);
  assert.equal(found.target.path,'/reports/'+date+'?edition='+receipt.contentHash);
  assert.equal(toDailyReportView(report).preparation,'preparing');
  assert.equal(prepareDot(notification,undefined,{fetcher:provider,intervalMs:0}),'pending');
  assert.equal(prepareDot(notification,undefined,{fetcher:provider,intervalMs:0}),'pending');
  assert.equal((await processNotificationQueue()).claimed,0);
  assert.equal(store.getNotification(notification.id)?.attempts,0);
  assert.equal(submitDot(user,input).status,'ALREADY_RESERVED');
  await waitForDotPreparation();
  const snapshot=readPublicIssue(report,25)!;
  assert.equal(snapshot.media.length,25);
  assert.equal(store.listDigestArtifacts(user,'production').length,1);
  assert.equal(prepareDot(notification),'ready');
  assert.equal((await processNotificationQueue()).sent,1);
  assert.equal((await processNotificationQueue()).sent,0);
  assert.equal(sent.length,1);
  assert.equal(sent[0].to,address);
  assert.equal(store.getNotification(notification.id)?.attempts,1);
  assert.equal(sent[0].attachments.filter((a:any)=>a.contentType==='image/jpeg').length,25);
  assert.ok(Buffer.byteLength(sent[0].html)<94*1024);
  assert.match(sent[0].html,/cid:article-24@orbit/);
  assert.match(sent[0].html,/article=18/);
  assert.match(sent[0].html,/合成市场解读/);
  assert.match(sent[0].html,/合成会场/);
  assert.match(sent[0].html,/时间重叠/);
  assert.match(sent[0].text,/时间重叠/);
  assert.doesNotMatch(sent[0].html+sent[0].text,/非本人日程|imageHints|orbit\.dot\.v2|<img[^>]+src="http/);
  assert.doesNotMatch(JSON.stringify(snapshot)+notification.body,/邮箱|会议甲|合成会场/);
  const app=express();
  const {authenticate,signUserToken}=createAuth({secret:digest('synthetic reader session'),getUserById:db.getUserById});
  app.use(createReportsReadRouter({authenticate}));
  const session=(id:string)=>({headers:{authorization:'Bearer '+signUserToken(db.getUserById(id)!)}});
  const server=app.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const addr=server.address(); assert.ok(addr && typeof addr!=='string');
  const url='http://127.0.0.1:'+addr.port+'/api/daily-reports/'+date;
  const detail=await (await fetch(url+'?edition='+receipt.contentHash,session(user))).json();
  assert.equal(detail.report.stories.length,25);
  assert.equal(detail.report.stories[0].image.filename,snapshot.media[0].filename);
  assert.doesNotMatch(JSON.stringify(detail),/imageHints|eventKey|orbit\.dot\.v2|非本人日程/);
  const personal=url+'/personal?edition='+receipt.contentHash;
  assert.equal((await fetch(personal)).status,401);
  const limited=generateDailyReportToken(user);
  assert.equal((await fetch(personal,{headers:{authorization:'Bearer '+limited.token}})).status,401);
  assert.equal((await fetch(personal,session(other))).status,404);
  assert.equal((await fetch(personal+'bad',session(user))).status,404);
  const ok=await fetch(personal,session(user));
  assert.equal(ok.status,200);
  assert.match(ok.headers.get('cache-control')!,/no-store/);
  assert.equal((await ok.json()).inbox.label,'未开启未读摘要');
  db.upsertReminder({...settings,report_email_enabled:0});
  assert.equal((await fetch(personal,session(user))).status,404);
  db.upsertReminder(settings);
  t.mock.timers.tick(86400000);
  assert.equal((await fetch(personal,session(user))).status,404);
  store.expireDigestSnapshots();
  const old=await (await fetch(url+'?edition='+receipt.contentHash,session(user))).json();
  assert.equal(old.report.agenda,undefined);
  assert.deepEqual(old.report.market,detail.report.market);
  const backup=createUserBackup(user,'synthetic-reader-password');
  const media=path.join(dailyReportMediaRoot(false),snapshot.media[0].filename);
  fs.unlinkSync(media);
  restoreUserBackup(user,backup,'synthetic-reader-password','replace');
  assert.ok(fs.existsSync(media));
  const restored=store.getDailyReportCandidate(user,date,'cloud',receipt.contentHash)!;
  assert.deepEqual(readPublicIssue(restored,25),snapshot);
  assert.equal((await processNotificationQueue()).sent,0);
  const next={...restored,id:'new-day',reportDate:'2026-12-26'};
  const recent=recentIssues(next);
  assert.ok(snapshot.media.every(m=>recent.used.has(m.filename)));
  assert.ok(recent.markets.length);
  assert.ok(!recentIssues({...next,userId:other}).markets.length);
  assert.equal(recentIssues({...next,reportDate:'2026-12-29'}).used.size,0);
});

test('准备过程中撤销投递或换绑，停止访问外部并且不能发送',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(at)});
  db.upsertReminder(settings);
  const receipt=submitDot(user,{...draft(1),update:2,closes:[...equity(date,102),...equity('2026-12-24',99)]});
  const report=store.getDailyReportCandidate(user,date,'cloud',receipt.contentHash)!;
  const item=store.getNotification(report.emailNotificationId!,user)!;
  const sent:any[]=[];
  setEmailTransportForTests({async sendMail(options){sent.push(options);throw Error('should never run');}});
  const requests:string[]=[];
  const track:typeof fetch=async (url,init)=>{
    requests.push(new URL(String(url)).hostname);
    return provider(url,init);
  };
  assert.equal(prepareDot(item,undefined,{fetcher:track,intervalMs:0}),'pending');
  assert.ok(requests.includes('api.github.com') && requests.includes('www.news.cn'));
  const before=[...requests];
  db.upsertReminder({...settings,reminder_email:'different@example.org'});
  await waitForDotPreparation();
  assert.deepEqual(requests,before);
  assert.equal(readPublicIssue(report,1),null);
  assert.equal((await processNotificationQueue()).sent,0);
  assert.equal(sent.length,0);
  db.upsertReminder(settings);
  assert.equal((await processNotificationQueue()).sent,0);
  assert.equal(store.getNotification(item.id)?.status,'failed');
});
