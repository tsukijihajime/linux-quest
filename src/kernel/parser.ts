import type { Pipeline, Redirect, SimpleCommand } from './types'

export class ParseError extends Error {}

type Token =
  | { kind: 'word'; value: string }
  | { kind: 'pipe' }
  | { kind: 'redirect'; mode: 'overwrite' | 'append' }

function tokenize(line: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  let current = ''
  let hasCurrent = false

  const flush = (): void => {
    if (hasCurrent) {
      tokens.push({ kind: 'word', value: current })
      current = ''
      hasCurrent = false
    }
  }

  while (i < line.length) {
    const ch = line[i]
    if (ch === ' ' || ch === '\t') {
      flush()
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      const quote = ch
      i += 1
      hasCurrent = true
      while (i < line.length && line[i] !== quote) {
        current += line[i]
        i += 1
      }
      if (i >= line.length) throw new ParseError(`閉じていない引用符: ${quote}`)
      i += 1
      continue
    }
    if (ch === '|') {
      flush()
      tokens.push({ kind: 'pipe' })
      i += 1
      continue
    }
    if (ch === '>') {
      flush()
      if (line[i + 1] === '>') {
        tokens.push({ kind: 'redirect', mode: 'append' })
        i += 2
      } else {
        tokens.push({ kind: 'redirect', mode: 'overwrite' })
        i += 1
      }
      continue
    }
    current += ch
    hasCurrent = true
    i += 1
  }
  flush()
  return tokens
}

function parseSimpleCommand(tokens: Token[], isLast: boolean): SimpleCommand {
  const words: string[] = []
  let redirect: Redirect | null = null

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]
    if (t.kind === 'word') {
      words.push(t.value)
      continue
    }
    if (t.kind === 'redirect') {
      if (!isLast) throw new ParseError('パイプラインの途中ではリダイレクトできない')
      const next = tokens[i + 1]
      if (next === undefined || next.kind !== 'word') throw new ParseError('リダイレクト先が無い')
      redirect = { kind: t.mode, path: next.value }
      i += 1
      continue
    }
    throw new ParseError('パイプはここに書けない')
  }
  if (words.length === 0) throw new ParseError('コマンドが空である')
  return { name: words[0], args: words.slice(1), redirect }
}

export function parsePipeline(line: string): Pipeline {
  const tokens = tokenize(line)
  if (tokens.length === 0) throw new ParseError('コマンドが空である')
  if (tokens[0].kind === 'pipe') throw new ParseError('パイプで始めることはできない')

  const groups: Token[][] = [[]]
  for (const t of tokens) {
    if (t.kind === 'pipe') groups.push([])
    else groups[groups.length - 1].push(t)
  }
  return groups.map((group, index) => parseSimpleCommand(group, index === groups.length - 1))
}
