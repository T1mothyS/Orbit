import test from 'node:test';
import assert from 'node:assert/strict';
import {lookupDigestProxyDns} from './digest-v2-dns.js';
import {resolvePublicUpstream} from './daily-report-media-service.js';
import {proxiedDigestFetcher} from './digest-v2-fetch.js';

const answer = (address = '104.20.17.1') => ({Status:0,TC:false,Question:[{name:'api.openverse.org.',type:1}],Answer:[{name:'api.openverse.org.',type:1,data:address}]});
const response = (data: unknown) => new Response(JSON.stringify(data),{headers:{'content-type':'application/dns-json'}});
test('encrypted media DNS checks the fixed endpoint and preserves public IP pinning',async()=>{
  const lookup = async(host:string)=>lookupDigestProxyDns(host,async(url,init)=>{
    assert.equal(String(url),'https://cloudflare-dns.com/dns-query?name=api.openverse.org&type=A');
    assert.equal(init?.redirect,'error');assert.equal(new Headers(init?.headers).get('accept'),'application/dns-json');
    assert.ok(init?.signal);return response(answer());
  });
  assert.equal((await resolvePublicUpstream('https://api.openverse.org/v1/images/',lookup)).url.hostname,'api.openverse.org');
  assert.deepEqual(await lookup('api.openverse.org'),[{address:'104.20.17.1',family:4}]);
});
test('encrypted answers cannot authorize loopback, private or mixed public/private destinations',async()=>{
  for(const ip of ['127.0.0.1','10.0.0.1','169.254.169.254','192.168.0.1']){
    const data=answer();data.Answer.push({...data.Answer[0],data:ip});
    await assert.rejects(resolvePublicUpstream('https://api.openverse.org/',h=>lookupDigestProxyDns(h,async()=>response(data))));
  }
});
test('DNS errors, mismatched questions, redirects, invalid addresses and oversized bodies fail closed',async()=>{
  for(const data of [{...answer(),Status:3},{...answer(),TC:true},{...answer(),Question:[{name:'other.example',type:1}]},{...answer(),Answer:[]},answer('not-an-ip'),{...answer(),Answer:Array(33).fill(answer().Answer[0])}]){
    await assert.rejects(lookupDigestProxyDns('api.openverse.org',async()=>response(data)));
  }
  for(const r of [new Response('',{status:302}),new Response('{}',{headers:{'content-type':'text/html'}}),new Response('x'.repeat(65537),{headers:{'content-type':'application/dns-json'}})]){
    await assert.rejects(lookupDigestProxyDns('api.openverse.org',async()=>r));
  }
  let calls=0;await assert.rejects(lookupDigestProxyDns('api.openverse.org',async()=>{calls++;throw Error('resolver unavailable');}));assert.equal(calls,1);
});
test('caller cancellation is propagated and explicit DNS mode is validated',async()=>{
  const controller=new AbortController();controller.abort();
  await assert.rejects(lookupDigestProxyDns('api.openverse.org',async(_url,options)=>{options?.signal?.throwIfAborted();return response(answer());},controller.signal));
  const previous=process.env.DIGEST_MEDIA_DNS_MODE;
  try{process.env.DIGEST_MEDIA_DNS_MODE='unknown';assert.throws(()=>proxiedDigestFetcher('http://127.0.0.1:17898'),/MEDIA_DNS_CONFIGURATION/);}
  finally{if(previous===undefined)delete process.env.DIGEST_MEDIA_DNS_MODE;else process.env.DIGEST_MEDIA_DNS_MODE=previous;}
  assert.deepEqual(await lookupDigestProxyDns('1.1.1.1',async()=>{throw Error('literal DNS unnecessary');}),[{address:'1.1.1.1',family:4}]);
});

for (const phase of ['headers', 'body', 'cancel']) {
  test(`DNS ${phase} cannot retain a request beyond cancellation or the five second budget`, async t => {
    const { setImmediate: turn } = await import('node:timers/promises');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const outer = new AbortController();
    let result = 'pending', signal!: AbortSignal, cancelled = 0, finish!: (value: Response) => void;
    const stream = new ReadableStream({ cancel() { cancelled++; return new Promise(() => {}); } });
    const job = lookupDigestProxyDns('api.openverse.org', async (_, init) => {
      signal = init!.signal!;
      return new Promise(resolve => { finish = resolve; });
    }, outer.signal).then(() => { result = 'resolved'; }, error => { result = error.message; });
    t.mock.timers.tick(4_000);
    const late = new Response(stream, { headers: { 'content-type': 'application/dns-json' } });
    if (phase !== 'headers') finish(late);
    await turn();
    t.mock.timers.tick(999); await turn();
    assert.equal(result, 'pending');
    if (phase === 'cancel') outer.abort(new Error('parent cancelled'));
    else t.mock.timers.tick(1);
    await turn();
    assert.equal(result, phase === 'cancel' ? 'parent cancelled' : 'MEDIA_DNS_TIMEOUT');
    assert(signal.aborted);
    if (phase === 'headers') finish(late);
    await turn(); await job;
    assert.equal(stream.locked, false);
    assert.equal(cancelled, 1);
  });
}
