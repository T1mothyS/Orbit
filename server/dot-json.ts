// JSON.parse validates syntax. Check each decoded object key before using the parsed value.
export function uniqueKeys(raw: string) {
  const stack: Set<string>[] = []
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (c === '{' || c === '[') {
      if (stack.length >= 20) throw Error()
      stack.push(new Set())
    } else if (c === '}' || c === ']') stack.pop()
    else if (c === '"') {
      const start = i
      while (raw[++i] !== '"') if (raw[i] === '\\') i++
      let next = i + 1
      while (/\s/.test(raw[next])) next++
      if (raw[next] === ':') {
        const key = JSON.parse(raw.slice(start, i + 1))
        const seen = stack.at(-1)!
        if (seen.has(key)) throw Error()
        seen.add(key)
      }
    }
  }
}
