// Isolated child only. All files, descriptors, identities and sockets are synthetic.
import {EventEmitter} from 'node:events'
import {syncBuiltinESMExports} from 'node:module'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import crypto from 'node:crypto'
const mode=process.argv[2]
let ctl,exits=0,ready=0,permissions=0,opened=0
class Control extends EventEmitter {
 constructor(){super();ctl=this}
 setTimeout(n,f){assert.equal(n,5000);this.lost=f;return this}
 destroy(){this.destroyed=true}
 write(s){assert.equal(s,'READY\n');ready++}
}
class FakeServer extends EventEmitter {
 listen(p,f){this.p=p;opened++;f()}
 close(){this.closed=true}
 closeAllConnections(){this.drained=true}
}
const site='https://example.org'
Object.assign(process.env,{ORBIT_DOT_FDS:'93',ORBIT_DOT_OWNER_ONCE:'true',DOT_BROWSER_GID:'1',DOT_TUNNEL_GID:'2',DOT_DEADLINE_MS:String(Date.now()+30000),DOT_AUTHORIZE_SHA256:crypto.createHash('sha256').update(site+':8443/dot/authorize').digest('hex'),DOT_OWNER_MAIL_HASH:'e'.repeat(64),ORBIT_DOT_USER:'test',ORBIT_DOT_CLIENT_ID:'test',ORBIT_DOT_REDIRECT_URI:'https://chatgpt.com/connector/oauth/fixture'})
const {openDot}=await import('../server/dot-window.ts')
process.geteuid=()=>mode==='euid'?4:3;process.getegid=()=>mode==='egid'?2:3;process.getuid=()=>3;process.getgid=()=>3;process.getgroups=()=>mode==='old'?[3,1,2]:[3]
net.Socket=Control
const files=new Map()
fs.fstatSync=n=>{assert.equal(n,93);return {isSocket:()=>true}}
fs.closeSync=n=>assert.equal(n,93)
fs.realpathSync=p=>p
fs.chmodSync=(p,v)=>{assert.equal(v,0o660);permissions++;files.set(p,v)}
fs.lstatSync=p=>{
 const sock=p.endsWith('.sock'),right=p.includes('tunnel')
 if(sock&&opened<(right?2:1))throw Object.assign(Error(),{code:'ENOENT'})
 return {isDirectory:()=>!sock,isSocket:()=>sock,nlink:1,uid:3,gid:right?(sock&&mode==='wrong'?1:2):1,mode:sock?(files.get(p)??(mode==='early'?0o770:0o700)):mode==='dir'&&right?0o710:0o2710,dev:7,ino:mode==='swap'&&files.has(p)?6:5}
}
syncBuiltinESMExports()
const browser=new FakeServer(),tunnel=new FakeServer()
const run=()=>openDot(()=>({browser,tunnel,stop:()=>exits++}),site)
if(['old','euid','egid','dir'].includes(mode))assert.throws(run,/DOT_CLOSED/)
else{
 const stop=run()
 if(mode==='timeout'||mode==='eof'){
  assert.equal(ready,1);assert.equal(permissions,2)
  const peer=Object.assign(new EventEmitter(),{destroy(){this.destroyed=true}})
  browser.emit('connection',peer)
  if(mode==='timeout')ctl.lost();else ctl.emit('end')
  assert(peer.destroyed)
 }else{assert.equal(ready,0);if(mode==='wrong')assert.equal(permissions,1);if(mode==='early')assert.equal(permissions,0)}
 stop()
}
if(['old','euid','egid'].includes(mode))assert.equal(opened,0)
else assert(ctl.destroyed&&exits===1&&browser.closed&&tunnel.closed&&browser.drained&&tunnel.drained)
