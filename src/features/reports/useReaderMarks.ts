import { useState } from 'react';

interface Marks {saved:number[];votes:Record<number,'more'|'less'>}
interface Entry extends Marks {hash:string}
const valid=(v:number)=>Number.isInteger(v)&&v>=0&&v<27;

// Store only edition identities and small ordinal sets. No mail, article text,
// agenda, recipient or raw URL is written to the browser's storage.
function previous(key:string):Entry[] {
  try {
    const raw=JSON.parse(localStorage.getItem(key) || '[]');
    if (Array.isArray(raw)) return raw.slice(0,60).filter(v=>v && typeof v.hash==='string' &&
      /^[0-9a-f]{64}$/.test(v.hash) && Array.isArray(v.saved) && v.saved.every(valid) &&
      v.votes && Object.entries(v.votes).every(([i,n])=>valid(+i) && (n==='more'||n==='less')));
  } catch { /* Read-only sessions can still bookmark this issue in memory. */ }
  return [];
}

export function useReaderMarks(owner:string,hash:string) {
  const key='orbit.report.marks.'+owner;
  const [marks,setMarks]=useState<Marks>(()=>previous(key).find(x=>x.hash===hash) ?? {saved:[],votes:{}});
  const [temporary,setTemporary]=useState(false);
  function change(i:number,kind:'saved'|'more'|'less') {
    const next={saved:[...marks.saved],votes:{...marks.votes}};
    if (kind==='saved') next.saved=marks.saved.includes(i)?marks.saved.filter(x=>x!==i):[...marks.saved,i];
    else if (marks.votes[i]===kind) delete next.votes[i];
    else next.votes[i]=kind;
    setMarks(next);
    try {
      const others=previous(key).filter(x=>x.hash!==hash);
      localStorage.setItem(key,JSON.stringify([{hash,...next},...others].slice(0,60)));
      setTemporary(false);
    } catch {setTemporary(true);}
  }
  return {...marks,change,temporary};
}
