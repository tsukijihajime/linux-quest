function escapeRegExpChar(ch: string): string {
  return /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch
}

/** glob パターン（* と ? のみ）を、全体一致を要求する正規表現へ変換する */
export function globToRegExp(pattern: string): RegExp {
  let out = '^'
  for (const ch of pattern) {
    if (ch === '*') out += '.*'
    else if (ch === '?') out += '.'
    else out += escapeRegExpChar(ch)
  }
  return new RegExp(`${out}$`)
}
