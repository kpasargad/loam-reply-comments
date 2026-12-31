// Pure helpers for formatting, anchoring, and syncing passage comments with a
// thread's composer draft.

export function quoteText(raw) {
  const lines = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
  while (lines.length && lines[0].trim() === '') lines.shift()
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop()
  return lines.join('\n')
}

export function formatQuoteLines(quote) {
  const clean = quoteText(quote)
  if (!clean) return ''
  return clean
    .split('\n')
    .map((line) => (line.trim() === '' ? '>' : `> ${line}`))
    .join('\n')
}

export function formatCommentBlock(quote, comment) {
  const quoted = formatQuoteLines(quote)
  const note = String(comment ?? '').trim()
  if (!quoted || !note) return ''
  return `${quoted}\n\n${note}`
}

export function appendCommentToDraft(draftValue, quote, comment) {
  const block = formatCommentBlock(quote, comment)
  if (!block) return String(draftValue ?? '')
  const existing = String(draftValue ?? '').replace(/\s+$/, '')
  return existing ? `${existing}\n\n${block}` : block
}

export function removeCommentFromDraft(draftValue, blockText) {
  const current = String(draftValue ?? '')
  const target = String(blockText ?? '').trim()
  if (!current || !target) return current
  const index = current.indexOf(target)
  if (index < 0) return current
  const before = current.slice(0, index).replace(/\n+$/, '')
  const after = current.slice(index + target.length).replace(/^\n+/, '')
  if (!before) return after
  if (!after) return before
  return `${before}\n\n${after}`
}

export function snippetOf(text, max = 56) {
  const single = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (single.length <= max) return single
  return `${single.slice(0, Math.max(1, max - 1)).trimEnd()}…`
}

export function textContextAround(fullText, start, end, radius = 24) {
  const source = String(fullText ?? '')
  const from = Math.max(0, Math.min(start, source.length))
  const to = Math.max(from, Math.min(end, source.length))
  return {
    prefix: source.slice(Math.max(0, from - radius), from),
    suffix: source.slice(to, Math.min(source.length, to + radius)),
  }
}

export function findQuoteOccurrence(fullText, quote, prefix = '', suffix = '') {
  const source = String(fullText ?? '')
  const needle = String(quote ?? '')
  if (!source || !needle) return -1

  const candidates = []
  let pos = 0
  while (pos <= source.length - needle.length) {
    const idx = source.indexOf(needle, pos)
    if (idx < 0) break
    candidates.push(idx)
    pos = idx + 1
  }
  if (candidates.length === 0) {
    // Fallback: match collapsed whitespace if DOM rendering added/folded spaces.
    const collapsedNeedle = needle.replace(/\s+/g, ' ').trim()
    if (!collapsedNeedle) return -1
    return source.indexOf(collapsedNeedle)
  }
  if (candidates.length === 1 || (!prefix && !suffix)) return candidates[0]

  let best = candidates[0]
  let bestScore = -1
  for (const idx of candidates) {
    let score = 0
    if (prefix) {
      const actualPrefix = source.slice(Math.max(0, idx - prefix.length), idx)
      if (actualPrefix === prefix) score += 2
      else if (actualPrefix.endsWith(prefix.slice(-8))) score += 1
    }
    if (suffix) {
      const end = idx + needle.length
      const actualSuffix = source.slice(end, end + suffix.length)
      if (actualSuffix === suffix) score += 2
      else if (actualSuffix.startsWith(suffix.slice(0, 8))) score += 1
    }
    if (score > bestScore) {
      bestScore = score
      best = idx
    }
  }
  return best
}

export function syncNotesWithDraft(notes, draftValue) {
  const list = Array.isArray(notes) ? notes : []
  const draft = String(draftValue ?? '')
  if (!draft.trim()) return []
  return list.filter((note) => {
    if (!note) return false
    if (note.blockText && draft.includes(note.blockText)) return true
    const quoted = formatQuoteLines(note.quote)
    return Boolean(quoted && draft.includes(quoted))
  })
}
