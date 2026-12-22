import {test} from 'node:test'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('owner-only isolated OAuth, one delivery, duplicate and uncertain result protection',()=>{
  const dir=mkdtempSync(join(tmpdir(),'orbit-dot-owner-'))
  try{
    execFileSync(process.execPath,['--import','tsx','scripts/dot-owner-offline.mjs'],{
      env:{PATH:process.env.PATH,HOME:dir,TMPDIR:dir,DATA_DIR:dir,NODE_ENV:'test',TSX_DISABLE_CACHE:'1'},
      timeout:30000
    })
  }finally{rmSync(dir,{recursive:true,force:true})}
})

test('Dot window rejects inherited authority and closes both listeners on failure',()=>{
  for(const mode of ['old','euid','egid','dir','wrong','early','swap','timeout','eof']){
    execFileSync(process.execPath,['--import','tsx','scripts/dot-window-offline.mjs',mode],{
      env:{PATH:process.env.PATH,NODE_ENV:'test',TSX_DISABLE_CACHE:'1'},timeout:10000
    })
  }
})
