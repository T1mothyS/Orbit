import sharp from 'sharp'
import { z } from 'zod'
import { sourceAddress as address } from './schema.js'
import { controlledMediaFetch, validateDailyReportMediaBuffer,
  type ControlledDailyReportMediaOptions } from '../../server/daily-report-media-service.js'

const candidates = z.array(z.strictObject({
  source: address, url: address, license: z.enum(['CC0','CC-BY-4.0']),
  credit: z.string().trim().min(1).max(200).regex(/^[^<>\p{Cc}]+$/u)
})).max(12)
type IO = Required<Pick<ControlledDailyReportMediaOptions,'fetcher'|'lookup'>>
// Inject only synthetic transport and Orbit-side license decisions. No batch ID,
// hosted URL, production persistence or fallback to the ordinary network.
export async function pictures(value: unknown, io: IO, approved: (item: z.infer<typeof candidates>[number]) => boolean) {
  const items = candidates.parse(value)
  const { fetcher, lookup } = io
  if (typeof fetcher !== 'function' || typeof lookup !== 'function') throw Error('TRANSPORT')
  const assets = new Map<string,{bytes: Buffer; source: string; credit: string; license: string; url: string}>()
  const rejected: number[] = []
  let total = 0
  for (const [index,item] of items.entries()) {
    try {
      if (approved(Object.freeze(item)) !== true) throw Error('LICENSE')
      let input: Buffer | undefined
      await controlledMediaFetch(item.url, { fetcher, lookup, publicOrigin:'https://preview.invalid',
        authorizeUrl(url) { if (url.href !== new URL(item.url).href) throw Error('ORIGIN') },
        persistMedia(bytes, meta) {
          if (!['image/jpeg','image/png','image/webp'].includes(meta.mimeType)) throw Error('FORMAT')
          input = bytes
          return meta
        }
      })
      if (!input) throw Error('MISSING')
      const bytes = await sharp(input,{limitInputPixels: 16000000, failOn:'warning'})
        .rotate().resize(1280,960,{fit:'inside',withoutEnlargement:true}).webp({quality:78}).toBuffer()
      const { sha256 } = validateDailyReportMediaBuffer(bytes,'image/webp')
      if (assets.has(sha256)) continue
      if (bytes.length > 1024*1024 || total + bytes.length > 6*1024*1024) throw Error('LIMIT')
      assets.set(sha256, { bytes, ...item })
      total += bytes.length
    } catch { rejected.push(index) }
  }
  return { assets, rejected, total }
}
