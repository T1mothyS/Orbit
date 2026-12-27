import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicalendar-user-mail-test-'));
process.env.DATA_DIR = tempDir;
process.env.MAIL_CREDENTIALS_ENCRYPTION_KEY = 'test-only-mail-encryption-key';

const db = await import('./db.js');
const mail = await import('./user-mail-service.js');

await db.initDb();

const userId = 'user-mail-test-user';
const now = new Date().toISOString();
db.createUser({
  id: userId,
  email: 'mail-test@example.com',
  password_hash: 'not-a-real-password',
  role: 'user',
  disabled: 0,
  created_at: now,
  updated_at: now,
});

test('用户 QQ 邮箱授权码加密保存，状态接口不返回秘密', () => {
  const saved = mail.saveUserMailAccount(userId, {
    username: 'reader@qq.com',
    authCode: 'secret-auth-code',
    enabled: true,
  });
  assert.equal(saved.configured, true);
  assert.equal(saved.username, 'reader@qq.com');
  assert.doesNotMatch(JSON.stringify(saved), /secret-auth-code/);
  assert.notEqual(db.getUserMailAccount(userId)?.encrypted_auth_code, 'secret-auth-code');
  assert.match(db.getUserMailAccount(userId)?.encrypted_auth_code || '', /^v1\./);
});

test('日报邮箱读取只读收件箱并返回标准化摘要', async () => {
  let released = false;
  const source = Buffer.from(
    'Subject: =?utf-8?b?5rWL6K+V?=\r\n' +
    'From: sender@example.com\r\n' +
    'Date: Thu, 27 Aug 2026 10:00:00 +0800\r\n' +
    'Content-Type: text/plain; charset=utf-8\r\n\r\n' +
    '请核对内容',
    'utf8',
  );
  const fakeClient = {
    async connect() {},
    async getMailboxLock() {
      return { release: () => { released = true; } };
    },
    async search() { return [7, 8]; },
    async fetchAll() {
      return [{ uid: 8, source }];
    },
    async logout() {},
  };
  const result = await mail.readUserMail(userId, 1, () => fakeClient as any);
  assert.equal(result.status, 'OK');
  assert.equal(result.unreadCount, 1);
  assert.equal(result.messages[0].subject, '测试');
  assert.equal(result.messages[0].snippet, '请核对内容');
  assert.equal(released, true);
  assert.doesNotMatch(JSON.stringify(result), /secret-auth-code/);
});

test('删除邮箱配置后日报读取返回未配置', async () => {
  const status = mail.deleteUserMailAccount(userId);
  assert.equal(status.configured, false);
  const result = await mail.readUserMail(userId);
  assert.equal(result.status, 'UNAVAILABLE');
  assert.equal(result.messages.length, 0);
});

test.after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('Dot 在本人绑定地址仅读信封，按邮箱总量区分未读覆盖并过滤验证码', async () => {
  mail.saveUserMailAccount(userId, { username:'reader@qq.com', authCode:'synthetic-test-code', enabled:true });
  let opened = 0;
  const factory = () => ({
    async connect(){ opened++; },
    async getMailboxLock(folder: string, options: unknown) {
      assert.equal(folder, "INBOX");
      assert.deepEqual(options, {readOnly:true});
      return {release() {}};
    },
    async search(){ return Array.from({length:31},(_,i)=>i+1); },
    async fetchAll(uids: number[], fields: unknown) {
      assert.equal(uids.length,20);
      assert.deepEqual(fields,{uid:true,envelope:true});
      return [{uid:31,envelope:{subject:'验证码 123456'}},{uid:30,envelope:{subject:'请确认项目评审时间'}}];
    },
    async logout(){},
  } as any);
  assert.deepEqual((await mail.dotInbox(userId,'other@qq.com',factory)).rows,[]);
  assert.equal(opened,0);
  const result = await mail.dotInbox(userId,'reader@qq.com',factory);
  assert.match(result.label,/31 封未读/);
  assert.deepEqual(result.rows,['请确认项目评审时间']);
  assert.equal(opened,1);
  const failure = await mail.dotInbox(userId,'reader@qq.com',()=>({...factory(),async search(){return false;}}));
  assert.match(failure.label,/失败/);
  mail.deleteUserMailAccount(userId);
});

test('本人日报只读指定的未读文本段，敏感与同主题信件先过滤，不回传正文、附件或引用',async()=>{
  mail.saveUserMailAccount(userId,{username:'reader@qq.com',authCode:'synthetic-test-code',enabled:true});
  const reads:number[]=[];
  const factory=()=>({
    async connect(){},
    async getMailboxLock(_:string,options:unknown){assert.deepEqual(options,{readOnly:true});return {release(){}};},
    async search(){return [1,2,3,4,5];},
    async fetchAll(uids:number[],fields:any){
      assert.equal(fields.source,undefined);
      if(fields.bodyStructure)return ['转发:评审','验证码 ５１２３','评审','捎个口信','出行'].map((subject,i)=>({
        uid:i+1,flags:new Set(),envelope:{subject,from:[{name:'小路',address:'synthetic@example.org'}]},
        bodyStructure:{type:'multipart/mixed',childNodes:[
          {type:'text/plain',part:'1',disposition:'attachment'},{type:'text/plain',part:'2',encoding:'8bit'},
        ]},
      }));
      reads.push(...uids);
      assert.deepEqual(fields.bodyParts,[{key:'2',maxLength:32768}]);
      const text=uids[0]===3?'独有原文绝不输出。请在周五 18:00 前回复。':uids[0]===4?'无需回复。\n> 请提交材料':'请回复验证码 123456';
      return [{uid:uids[0],flags:new Set(),bodyParts:new Map([['2',Buffer.from(text)]])}];
    },
    async logout(){},
  } as any);
  const result=await mail.dotInbox(userId,'reader@qq.com',factory,()=>true);
  assert.deepEqual(reads,[5,4,3]);
  assert.deepEqual(result.entries?.map(row=>row.action),[undefined,undefined,'周五 18:00 前 · 待回复']);
  assert.doesNotMatch(JSON.stringify(result),/独有原文|验证码|材料|synthetic|123456/);
  assert.match(result.label,/5 封未读 · 检查 5 封 · 展示 3 封/);
  mail.deleteUserMailAccount(userId);
});

test('本人日报不显示读取期间已读、删除或撤销绑定的信件',async()=>{
  mail.saveUserMailAccount(userId,{username:'reader@qq.com',authCode:'synthetic-test-code',enabled:true});
  let permitted=true, revoke=false;
  const reads:number[]=[];
  const factory=()=>({
    async connect(){}, async logout(){},
    async getMailboxLock(){return {release(){}};},
    async search(){return [6,7,8,9];},
    async fetchAll(uids:number[],fields:any){
      if(fields.bodyStructure)return uids.map(uid=>({uid,flags:new Set(uid===6?['\\DELETED']:[]),
        envelope:{subject:'来信'+uid},bodyStructure:{type:'text/plain'}}));
      reads.push(...uids);
      if (revoke) permitted=false;
      return [{uid:uids[0],flags:new Set(uids[0]===9?['\\Seen']:uids[0]===8?['\\deleted']:[]),
        bodyParts:new Map([['1',Buffer.from('请提交评审稿。')]])}];
    },
  } as any);
  const result=await mail.dotInbox(userId,'reader@qq.com',factory,()=>permitted);
  assert.deepEqual(reads,[9,8,7]);
  assert.deepEqual(result.rows,['来信7']);
  reads.length=0; revoke=true;
  const stopped=await mail.dotInbox(userId,'reader@qq.com',factory,()=>permitted);
  assert.deepEqual(reads,[9]);
  assert.deepEqual(stopped.rows,[]);
  assert.match(stopped.label,/变更/);
  mail.deleteUserMailAccount(userId);
});

test('中文 MIME 正文仅输出受控类别和明确的日期，忽略转引、嵌套邮件和命名文件',async()=>{
  const { localMailSummary }=await import('./dot-mail-local.js');
  const parts=[
    {type:'text/plain',parameters:{charset:'gb18030'},encoding:'base64'},
    {type:'text/html',encoding:'quoted-printable'},
    {type:'text/html'},
    {type:'text/plain',disposition:'inline',dispositionParameters:{'filename*0*':'private.txt'}},
    {type:'message/rfc822',childNodes:[{type:'text/plain'}]},
  ];
  const date=new Date('2026-12-23T18:00:00Z');
  const reads:number[]=[];
  const result=await localMailSummary(parts.map((bodyStructure,i)=>({
    uid:i+1,bodyStructure,envelope:{subject:'来信'+(i+1),date},
  })) as any,5,5,async uid=>{
    reads.push(uid);
    // GB18030 for 请回复
    if (uid===1) return Buffer.from(Buffer.from('c7ebbbd8b8b4','hex').toString('base64'));
    if (uid===2) {
      const html='<p>请在明天 18:00 前核对修改意见。</p><img src="https://third.invalid/pixel">';
      return Buffer.from(Buffer.from(html).toString('hex').match(/.{2}/g)!.map((byte,i)=>
        (i && i%24===0?'=\r\n':'')+'='+byte.toUpperCase()).join(''));
    }
    return Buffer.from('<blockquote>请提交评审稿。</blockquote>');
  });
  assert.deepEqual(reads,[3,2,1]);
  assert.deepEqual(result.entries?.map(s=>s.action),[undefined,undefined,undefined,'稿件评审 · 12月25日 18:00 前 · 待确认','待回复']);
  assert.doesNotMatch(JSON.stringify(result),/blockquote|请在|请回复|private|修改意见|third/);
});

test('实际到达只查本次投递的 Message-ID，不搜索主题、读取内容或扩大到其他邮件',async t=>{
  mail.saveUserMailAccount(userId,{username:'reader@qq.com',authCode:'synthetic-test-code',enabled:true});
  t.after(()=>mail.deleteUserMailAccount(userId));
  const id='<synthetic-daily-delivery@example.org>';
  let opened=0,requested=0,current=true,response=id;
  let matches:number[]|false=[41];
  const requests:unknown[]=[];
  const factory=()=>({
    async connect(){opened++;}, async logout(){},
    async getMailboxLock(name:string,options:unknown){requests.push([name,options]);return {release(){}};},
    async search(query:unknown,opts:unknown){requests.push([query,opts]);return matches;},
    async fetchAll(uids:number[],query:unknown,opts:unknown){
      requested++; requests.push([uids,query,opts]);
      return [{uid:41,headers:Buffer.from('Message-Id: '+response+'\r\n\r\n')}];
    },
  } as any);
  const check=(msg=id,to='reader@qq.com')=>mail.checkDotReceipt(userId,to,msg,()=>current,factory);
  assert.equal(await check(''),'unverified');
  assert.equal(await check(id+'\r\nextra'),'unverified');
  assert.equal(await check(id,'different@qq.com'),'unverified');
  current=false;
  assert.equal(await check(),'unverified');assert.equal(opened,0);
  current=true;
  assert.equal(await check(),'confirmed');
  assert.deepEqual(requests,[['INBOX',{readOnly:true}],[{deleted:false,header:{'Message-ID':id}},{uid:true}],
    [[41],{uid:true,headers:['message-id']},{uid:true}]]);
  response='<unrelated-mail-only@example.org>';
  assert.equal(await check(),'unverified');
  matches=[41,42];assert.equal(await check(),'unverified');
  matches=false;assert.equal(await check(),'unverified');
  matches=[];assert.equal(await check(),'unverified');
  assert.equal(requested,2);
});

for (const mode of ['legacy', 'local', 'receipt', 'summary'] as const) {
  test('mailbox revocation ends all further IMAP reads for ' + mode, async t => {
    const address = 'delivery@example.invalid';
    const reads = ['connect', 'lock', 'search', 'fetch', ...(mode === 'local' ? ['part'] : [])];
    const stages = [...reads, 'logout'];
    t.after(() => mail.deleteUserMailAccount(userId));
    for (const stage of stages) {
      mail.saveUserMailAccount(userId, { username: address, authCode: 'synthetic-only', enabled: true });
      const trail: string[] = [];
      const step = (name: string) => {
        trail.push(name);
        if (name === stage) mail.deleteUserMailAccount(userId);
      };
      const id = '<only-this-edition@delivery.invalid>';
      const factory = () => ({
        async connect() { step('connect'); },
        async getMailboxLock() { step('lock'); return { release() { step('unlock'); } }; },
        async search() { step('search'); return [7]; },
        async fetchAll(_ids: number[], fields: { bodyParts?: unknown }) {
          step(fields.bodyParts ? 'part' : 'fetch');
          return [{ uid: 7, flags: new Set<string>(), envelope: { subject: 'private synthetic' },
            headers: Buffer.from('Message-ID: ' + id + '\r\n\r\n'), bodyStructure: { type: 'text/plain' },
            source: Buffer.from('Subject: private synthetic\r\n\r\nprivate synthetic') }];
        },
        async logout() { step('logout'); },
      } as any);
      if (mode === 'receipt') {
        assert.equal(await mail.checkDotReceipt(userId, address, id, () => true, factory), 'unverified');
      } else if (mode === 'summary') {
        const result = await mail.readUserMail(userId, 1, factory);
        assert.equal(result.status, 'UNAVAILABLE');
        assert.deepEqual(result.messages, []);
      } else {
        const result = await mail.dotInbox(userId, address, factory, mode === 'local' ? () => true : undefined);
        assert.deepEqual(result.rows, []);
        assert.doesNotMatch(JSON.stringify(result), /private synthetic/);
      }
      const index = stages.indexOf(stage);
      assert.deepEqual(trail, [...reads.slice(0, index + 1), ...(index ? ['unlock'] : []), 'logout'], stage);
    }
  });
}
