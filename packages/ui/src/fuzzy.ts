// Fuzzy matching for short lists such as commands. Files are matched on the server.

export type FuzzyMatch = { score: number; indices: number[] }

const SEPARATORS = new Set([" ", "/", "_", "-", ".", ":"])

/** Whether char `i` starts a word: after a separator, or an upper case letter after a lower case one. */
function wordStart(chars: string[], i: number): boolean {
  if (i === 0) return true
  const prev = chars[i - 1]!
  const ch = chars[i]!
  return SEPARATORS.has(prev) || (prev === prev.toLowerCase() && ch !== ch.toLowerCase())
}

/**
 * Matches the query's chars in order, ignoring case. Every place the first
 * char occurs is tried as a start; the best scoring match wins. Word starts
 * and runs of consecutive chars score higher; gaps cost a little.
 */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const q = [...query.toLowerCase()]
  if (q.length === 0) return { score: 0, indices: [] }
  const chars = [...text]
  const lower = chars.map((c) => c.toLowerCase())
  let best: FuzzyMatch | null = null
  for (let start = lower.indexOf(q[0]!); start >= 0; start = lower.indexOf(q[0]!, start + 1)) {
    const indices = [start]
    for (let i = 1, at = start + 1; i < q.length; i++, at++) {
      at = lower.indexOf(q[i]!, at)
      if (at < 0) break
      indices.push(at)
    }
    if (indices.length < q.length) break
    let score = 0
    indices.forEach((at, n) => {
      score += 1
      if (wordStart(chars, at)) score += 8
      if (n > 0) score += at === indices[n - 1]! + 1 ? 5 : -0.1 * (at - indices[n - 1]! - 1)
    })
    if (!best || score > best.score) best = { score, indices }
  }
  return best
}
