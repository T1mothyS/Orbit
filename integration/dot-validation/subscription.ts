import { sourceAddress } from './schema.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { canonicalSourceUrl, digestHash } from '../../server/digest-v2-contract.js'

// Internal, provisional adapter. Never mount the account controls on an MCP route.
const plain = z.string().trim().min(1).max(240).transform(s => s.normalize('NFKC').replace(/\s+/gu, ' '))
  .refine(s => !/[<>\p{Cc}\p{Cf}]/u.test(s))
const terms = z.array(plain).max(40)
const channel = z.strictObject({ name: plain, enabled: z.boolean(), priority: z.number().int().min(1).max(10) })
const channels = z.array(channel).min(1).max(20).refine(a => new Set(a.map(x => x.name)).size === a.length)
const preferences = z.strictObject({
  channels, companies: terms, products: terms, topics: terms, exclude: terms,
  paused: z.boolean(), email: z.boolean(), android: z.boolean(),
  timezone: z.string().max(64).refine(tz => {
    try { return Boolean(tz && new Intl.DateTimeFormat('en', { timeZone: tz })) } catch { return false }
  }),
  deliverAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable()
})
export const defaults = () => preferences.parse({
  channels: [{ name: 'AI', enabled: true, priority: 10 }, { name: '科技', enabled: true, priority: 9 }],
  companies: [], products: [], topics: [], exclude: [], paused: false,
  email: false, android: false, timezone: 'Asia/Shanghai', deliverAt: null
})
type Preferences = z.infer<typeof preferences>
const fold = (s: string) => s.toLowerCase().replace(/\s+/gu, '')
const allowed = (s: string, p: Preferences) => !p.exclude.some(x => fold(s).includes(fold(x)))
const day = (ms: number, timeZone: string) => new Intl.DateTimeFormat('sv-SE', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
}).format(ms)
const story = z.strictObject({
  title: plain, channel: plain, summary: plain, source: sourceAddress
    .transform(s => canonicalSourceUrl(s)).refine(Boolean)
})
const draft = z.strictObject({ date: z.iso.date(), edition: z.literal('morning'), revision: z.number().int().positive(),
  stories: z.array(story).min(1).max(30) })
type Draft = z.infer<typeof draft>
type Issue = { revision: number; preferences: Preferences; id: string; book?: { hash: string; content: Draft; receipt: string } }

// A trusted Orbit caller owns this instance. One instance per authenticated account.
// No client-provided account selector, sender, scheduler or production database.
export function subscription(clock = Date.now) {
  let prefs = defaults(), revision = 1, authorized = false
  const issues = new Map<string, Issue>()
  const active = new Map<string, string>()
  function guard() {
    if (!authorized || prefs.paused) throw Error('INACTIVE')
  }
  function find(id: string) {
    guard()
    const date = active.get(id)
    const issue = date && issues.get(date)
    if (!date || !issue || issue.id !== id) throw Error('UNKNOWN')
    return { date, issue }
  }
  function receipt(date: string, issue: Issue) {
    if (!issue.book) return null
    return { date, edition: 'morning', revision: issue.revision, receipt: issue.book.receipt,
      hash: issue.book.hash, state: 'DRAFT', published: false, sent: false } as const
  }
  return {
    orbit: {
      authorize(value: boolean) {
        authorized = value === true
        if (!authorized) active.clear()
      },
      configure(input: Preferences) {
        const next = preferences.parse(input)
        const scheduleChanged = next.deliverAt !== prefs.deliverAt || next.timezone !== prefs.timezone
        prefs = next
        if (prefs.paused) active.clear()
        return { revision: ++revision, scheduleChanged, dotScheduleUpdated: false, deliveryEnabled: false }
      },
      read(id: string) { return structuredClone(find(id).issue.book?.content ?? null) }
    },
    editor: {
      begin() {
        guard()
        const date = day(clock(), prefs.timezone)
        let issue = issues.get(date)
        if (!issue) {
          if (issues.size >= 64) throw Error('CAPACITY')
          issue = { id: randomUUID(), preferences: prefs, revision }
          issues.set(date, issue)
        }
        if (!active.has(issue.id)) issue.id = randomUUID()
        active.set(issue.id, date)
        const p = issue.preferences
        const select = (a: string[]) => a.filter(s => allowed(s, p))
        const recent = [...issues.entries()].filter(([previous]) => previous < date)
          .sort(([a],[b]) => b.localeCompare(a)).slice(0, 2)
          .flatMap(([,v]) => v.book?.content.stories.map(x => x.title) ?? [])
        return structuredClone({ id: issue.id, date, edition: 'morning', revision: issue.revision,
          timezone: p.timezone, targets: { stories: [20,30], deepReads: 2, images: [8,12], pad: false },
          channels: p.channels.filter(c => c.enabled && allowed(c.name, p)).sort((a,b) => b.priority-a.priority),
          companies: select(p.companies), products: select(p.products), topics: select(p.topics),
          exclude: p.exclude, recentTitles: select(recent).slice(0, 30) })
      },
      submit(id: string, input: unknown, dryRun: boolean) {
        const { issue, date } = find(id)
        if (typeof dryRun !== 'boolean') throw Error('MODE')
        const content = draft.parse(input)
        if (content.date !== date || content.revision !== issue.revision) throw Error('EDITION')
        if (!issue.book && day(clock(), issue.preferences.timezone) !== date) throw Error('EXPIRED')
        const p = issue.preferences
        const urls = new Set<string>(), titles = new Set<string>()
        for (const s of content.stories) {
          if (!p.channels.some(c => c.enabled && c.name === s.channel) ||
              !Object.values(s).every(v => allowed(v,p))) throw Error('EXCLUDED')
          if (urls.has(s.source) || titles.has(fold(s.title))) throw Error('DUPLICATE')
          urls.add(s.source); titles.add(fold(s.title))
        }
        const hash = digestHash(content)
        if (issue.book && issue.book.hash !== hash) throw Error('CONFLICT')
        if (dryRun) return { state:'VALIDATED', hash, published:false, sent:false } as const
        if (!issue.book) issue.book = { hash, content, receipt: randomUUID() }
        return receipt(date, issue)!
      },
      lookup(id: string) {
        const { date, issue } = find(id)
        return receipt(date, issue)
      }
    }
  }
}
