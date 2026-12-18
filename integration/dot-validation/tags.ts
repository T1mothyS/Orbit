import type { Story } from './reader.js'
export function tags(a:Story){
  return [...new Set([...a.topics.map(t=>'主题 · '+t), ...a.products.map(t=>'产品 · '+t),
    ...a.sources.map(s=>'来源 · '+new URL(s.url).hostname)])]
}
