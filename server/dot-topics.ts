import type { DotStory } from '../src/utils/dot-reader.js';

function splitWords(text: string) {
  return text.normalize('NFKC').replace(/([a-z])(?=\p{Script=Han})|(\p{Script=Han})(?=[a-z])/giu,'$1$2 ');
}

// Keep hints separate so no phrase can join parts of two different fields.
export function pictureSubjects(story: DotStory) {
  return [...story.topics ?? [], story.title, story.imageHints?.query]
    .filter((s): s is string => typeof s === 'string' && !!s.trim())
    .map(s => splitWords(s)
      .replace(/温室(?:气体|效应)|\bgreenhouse[- ](?:gas(?:es)?|effect)\b/gi,' ')
      .replace(/(细胞|基因|表观遗传)重编程/g,'$1')
      .replace(/(?:聊天|对话|客服|问答)机器人/g,' chatbot ')
      .replace(/(?:自动驾驶|无人驾驶)(?=的?(?:飞机|飞行器|船舶|列车|无人机))/g,' '))
    .join(' · ');
}

// Only authored patterns and escaped terms in the bundled credits are compiled.
// English words can be plural but cannot match the middle of another word.
export function topicPattern(term: RegExp | string) {
  const source = typeof term === 'string' ? splitWords(term).replace(/[.*+?^$(){}|[\]\\]/g,'\\$&') : term.source;
  return new RegExp('(?<![a-z])(?:'+source+')s?(?![a-z])','i');
}
