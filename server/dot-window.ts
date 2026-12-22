import {Socket} from 'node:net'
import {chmodSync,closeSync,fstatSync,lstatSync,realpathSync} from 'node:fs'
import {createHash} from 'node:crypto'
import type {wireDot} from './application.js'
const digest=(s:string)=>createHash('sha256').update(s).digest('hex')
const closed=()=>{throw new Error('DOT_CLOSED')}
let consumed=false
export function openDot(wire:typeof wireDot,origin:string) {
  if(process.env.ORBIT_DOT_FDS!=='93')return ()=>{}
  delete process.env.ORBIT_DOT_FDS
  const owned=new Set([93])
  const release=(n:number)=>{if(owned.delete(n))try{closeSync(n)}catch{}}
  try{return attach(wire,origin,owned)}
  finally{for(const n of owned)release(n)}
}
function attach(wire:typeof wireDot,origin:string,owned:Set<number>) {
  const env=process.env
  if(env.ORBIT_DOT_OWNER_ONCE!=='true') return ()=>{}
  if(consumed) return closed()
  consumed=true
  const uid=process.getuid?.()
  const primary=process.getgid?.()
  const groups=process.getgroups?.()
  const gids=[Number(env.DOT_BROWSER_GID),Number(env.DOT_TUNNEL_GID)]
  const left=Number(env.DOT_DEADLINE_MS)-Date.now()
  if(!uid || primary!==uid || process.geteuid?.()!==uid || process.getegid?.()!==primary ||
    !groups || groups.some(g=>g!==primary) ||
    gids[0]===gids[1] || gids.some(g=>!Number.isSafeInteger(g)||g<=0||g===primary) ||
    env.ORBIT_DOT_VALIDATE==='true'||env.ORBIT_DOT_LOCAL==='true'|| !Number.isSafeInteger(left)||left<=0||left>180000||
    digest(origin+':8443/dot/authorize')!==env.DOT_AUTHORIZE_SHA256||
    !/^[a-f0-9]{64}$/.test(env.DOT_OWNER_MAIL_HASH||'')||
    !env.ORBIT_DOT_USER||!env.ORBIT_DOT_CLIENT_ID||!env.ORBIT_DOT_REDIRECT_URI||
    !/^https:\/\/chatgpt\.com\/connector\/oauth\/[\w-]+$/.test(env.ORBIT_DOT_REDIRECT_URI)||
    !fstatSync(93).isSocket()) return closed()
  const h=wire({browserGid:gids[0],tunnelGid:gids[1]})
  const servers=[h.browser,h.tunnel]
  const peers=new Set<import('node:stream').Duplex>()
  const ctl=new Socket({fd:93,readable:true,writable:true})
  owned.delete(93)
  let stopped=false, ready=0
  const stop=()=>{
    if(stopped)return
    stopped=true
    clearTimeout(deadline)
    h.stop()
    for(const s of servers){s.close();s.closeAllConnections()}
    for(const p of peers)p.destroy()
    ctl.destroy()
  }
  const deadline=setTimeout(stop,Math.max(1,Number(env.DOT_DEADLINE_MS)-Date.now()))
  try {
  ctl.on('close',stop).on('end',stop).on('error',stop).setTimeout(5000,stop)
  let replied=false
  ctl.on('data',(buf:Buffer)=>{
    if(stopped)return
    if(!buf.length||buf.length>8||buf.some(b=>b!==1))return stop()
    const r=h.receipt()
    if(r&&!replied){replied=true;ctl.write(JSON.stringify(r)+'\n')}
  })
    for(const [i,s] of servers.entries()){
      const dir='/run/orbit-dot-'+['browser','tunnel'][i]
      const st=lstatSync(dir)
      if(realpathSync(dir)!==dir||!st.isDirectory()||st.uid!==uid||st.gid!==gids[i]||(st.mode&0o7777)!==0o2710)return closed()
      const path=dir+'/ingress.sock'
      try{lstatSync(path);return closed()}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
      s.on('connection',p=>{
        if(stopped||ready!==2||peers.size>=16)return p.destroy()
        peers.add(p);p.once('close',()=>peers.delete(p))
      })
      s.on('error',stop).on('close',stop)
      s.listen(path,()=>{
        try{
          if(stopped){s.close();return}
          // The setgid directory assigns the role. The long-lived process never joins it.
          const created=lstatSync(path)
          if(!created.isSocket()||created.nlink!==1||created.uid!==uid||created.gid!==gids[i]||(created.mode&0o022)!==0)return stop()
          chmodSync(path,0o660)
          const f=lstatSync(path)
          if(f.dev!==created.dev||f.ino!==created.ino||!f.isSocket()||f.nlink!==1||f.uid!==uid||f.gid!==gids[i]||(f.mode&0o7777)!==0o660)return stop()
          if(Date.now()>=Number(env.DOT_DEADLINE_MS))return stop()
          if(++ready===2)ctl.write('READY\n')
        }catch{stop()}
      })
    }
  }catch{stop();return closed()}
  return stop
}
