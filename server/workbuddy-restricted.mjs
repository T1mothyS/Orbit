// Explicit Linux service preload only. Never import into a normal application process.
import wbChildren from 'node:child_process'
import wbFs from 'node:fs'
import wbPath from 'node:path'
import {syncBuiltinESMExports as wbSync} from 'node:module'
const wbSpawn=wbChildren.spawn
import { fileURLToPath } from 'node:url'
if (process.platform !== 'linux') throw Error('Linux WorkBuddy preload required')
const wbRoot=wbFs.realpathSync(fileURLToPath(new URL('../node_modules/@tencent-ai/agent-sdk/cli',import.meta.url)))
const wbEntry=wbPath.join(wbRoot,'dist/codebuddy-headless.js')
const wbGuard=`
 import net from 'node:net'
 const listen=net.Server.prototype.listen
 const internal=process.env.HOME+'/internal.sock'
 let owner
 net.Server.prototype.listen=function(...args){
  const opts=typeof args[0]==='object'?args[0]:{port:args[0],host:args[1]}
  if(owner||opts?.host!=='127.0.0.1'||Number(opts.port)!==0)throw Error('restricted listener')
  owner=this
  this.address=()=>this.listening?{address:'127.0.0.1',family:'IPv4',port:49191}:null
  this.once('close',()=>{owner=undefined})
  const callback=args.at(-1)
  return typeof callback==='function'?listen.call(this,internal,callback):listen.call(this,internal)
 }
 const connect=net.Socket.prototype.connect
 net.Socket.prototype.connect=function(...args){
  const [o,cb]=Array.isArray(args[0])?args[0]:net._normalizeArgs(args)
  if(owner?.listening&&!o.path&&o.host==='127.0.0.1'&&Number(o.port)===49191)return connect.call(this,{path:internal},cb)
  if(o.path||Number(o.port)!==443)throw Error('restricted transport')
  return connect.call(this,{...o,family:4},cb)
 }
`
wbChildren.spawn=function(command,args,options){
 const src=options?.env
 if(!src?.CODEBUDDY_API_KEY&&args?.[0]!==wbEntry)return wbSpawn.apply(this,arguments)
 if(!src?.CODEBUDDY_API_KEY||command!=='node'||!Array.isArray(args)||args[0]!==wbEntry||wbFs.realpathSync(wbEntry)!==wbEntry||
   src.NODE_USE_ENV_PROXY!=='0'||options.shell||!Array.isArray(options.stdio)||options.stdio.join(',')!=='pipe,pipe,pipe')throw Error('unexpected WorkBuddy launcher')
 const tmp=process.env.TMPDIR
 if(!tmp||!wbPath.isAbsolute(tmp)||wbFs.realpathSync(tmp)!==tmp)throw Error('invalid temporary directory')
 const home=wbFs.realpathSync(wbFs.mkdtempSync(wbPath.join(tmp,'wb-')))
 const env={HOME:home,TMPDIR:home,PATH:'/usr/bin:/bin',NODE_USE_ENV_PROXY:'0',
    DISABLE_AUTOUPDATER:'1',CODEBUDDY_DISABLE_AUTO_MEMORY:'1'}
 for(const k of ['CODEBUDDY_API_KEY','CODEBUDDY_INTERNET_ENVIRONMENT','CODEBUDDY_BASE_URL','CODEBUDDY_CODE_ENTRYPOINT','CODEBUDDY_CUSTOM_HEADERS','MAX_THINKING_TOKENS']){
  if(src[k]!==undefined)env[k]=src[k]
 }
 let cleaned=false
 const cleanup=()=>{if(!cleaned)try{wbFs.rmSync(home,{recursive:true,force:true,maxRetries:1});cleaned=true}catch{console.warn('WorkBuddy temporary directory cleanup pending')}}
 try{
  const child=wbSpawn(process.execPath,['--permission','--allow-fs-read='+wbRoot,'--allow-fs-read='+home,
   '--allow-fs-write='+home,'--import','data:text/javascript;base64,'+Buffer.from(wbGuard).toString('base64'),...args],
   {cwd:home,env,signal:options.signal,timeout:options.timeout,killSignal:options.killSignal,stdio:['pipe','pipe','pipe']})
  child.once('error',cleanup)
  child.once('close',cleanup)
  return child
 }catch(e){cleanup();throw e}
}
wbSync()
