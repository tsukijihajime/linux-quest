import type { CommandFn } from '../types'
import { fail, linesOutput, readInput, splitLines } from './helpers'

function numberFlag(args: string[], flag: string, fallback: number): number {
  const i = args.indexOf(flag)
  if (i === -1) return fallback
  const n = Number(args[i + 1])
  return Number.isFinite(n) ? n : fallback
}

/** -n 10 のような「フラグ + 値」の次に来る値を除いた、最初の非フラグ引数 */
function findFileArg(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '-n') {
      i += 1 // -n の値をスキップする
      continue
    }
    if (args[i].startsWith('-')) continue // 値を取らない（または未対応の）フラグ
    return args[i]
  }
  return undefined
}

/**
 * 破滅的バックトラッキング（ReDoS）を起こしやすい典型的な形
 * （ネストした量指定子: `(x+)+` `(x*)+` `(x+)*` `(x*)*` 等）を検出する。
 * 完全な防御ではないが、このゲームはブラウザのメインスレッドで動く
 * 前提なので、プレイヤーが不用意に打ち込んだパターンでタブごと
 * フリーズする典型的なケースは防いでおく。
 */
function looksCatastrophic(pattern: string): boolean {
  return /\([^()]*[+*][^()]*\)[+*]/.test(pattern)
}

export const grep: CommandFn = (state, args, stdin) => {
  const flags = args.filter((a) => a.startsWith('-'))
  const positional = args.filter((a) => !a.startsWith('-'))
  const [pattern, path] = positional
  if (pattern === undefined) return { state, result: fail('grep: パターンを指定すること') }

  if (looksCatastrophic(pattern)) {
    return { state, result: fail(`grep: 実行に時間がかかりすぎる可能性がある正規表現: ${pattern}`) }
  }

  let regex: RegExp
  try {
    regex = new RegExp(pattern)
  } catch {
    return { state, result: fail(`grep: 不正な正規表現: ${pattern}`) }
  }

  const input = readInput(state, 'grep', path, stdin)
  if (!input.ok) return { state, result: input.result }

  const invert = flags.includes('-v')
  const lines = splitLines(input.content).filter((line) => (invert ? !regex.test(line) : regex.test(line)))
  return { state, result: { stdout: linesOutput(lines), stderr: '', exitCode: lines.length > 0 ? 0 : 1 } }
}

export const wc: CommandFn = (state, args, stdin) => {
  const path = args.find((a) => !a.startsWith('-'))
  const input = readInput(state, 'wc', path, stdin)
  if (!input.ok) return { state, result: input.result }

  const lineCount = splitLines(input.content).length
  const wordCount = input.content.split(/\s+/).filter((w) => w.length > 0).length
  const charCount = input.content.length

  let stdout: string
  if (args.includes('-l')) stdout = linesOutput([String(lineCount)])
  else if (args.includes('-w')) stdout = linesOutput([String(wordCount)])
  else if (args.includes('-c')) stdout = linesOutput([String(charCount)])
  else stdout = linesOutput([`${lineCount} ${wordCount} ${charCount}`])

  return { state, result: { stdout, stderr: '', exitCode: 0 } }
}

export const head: CommandFn = (state, args, stdin) => {
  const n = numberFlag(args, '-n', 10)
  const path = findFileArg(args)
  const input = readInput(state, 'head', path, stdin)
  if (!input.ok) return { state, result: input.result }
  return { state, result: { stdout: linesOutput(splitLines(input.content).slice(0, n)), stderr: '', exitCode: 0 } }
}

export const tail: CommandFn = (state, args, stdin) => {
  const n = numberFlag(args, '-n', 10)
  const path = findFileArg(args)
  const input = readInput(state, 'tail', path, stdin)
  if (!input.ok) return { state, result: input.result }
  const all = splitLines(input.content)
  const lines = n >= all.length ? all : all.slice(all.length - n)
  return { state, result: { stdout: linesOutput(lines), stderr: '', exitCode: 0 } }
}

export const sort: CommandFn = (state, args, stdin) => {
  const path = args.find((a) => !a.startsWith('-'))
  const input = readInput(state, 'sort', path, stdin)
  if (!input.ok) return { state, result: input.result }

  const numeric = args.includes('-n')
  const lines = [...splitLines(input.content)]
  lines.sort((a, b) => (numeric ? Number(a) - Number(b) : a.localeCompare(b)))
  if (args.includes('-r')) lines.reverse()

  return { state, result: { stdout: linesOutput(lines), stderr: '', exitCode: 0 } }
}

export const uniq: CommandFn = (state, args, stdin) => {
  const path = args.find((a) => !a.startsWith('-'))
  const input = readInput(state, 'uniq', path, stdin)
  if (!input.ok) return { state, result: input.result }

  const withCount = args.includes('-c')
  const lines = splitLines(input.content)
  const out: string[] = []
  let prev: string | null = null
  let count = 0

  for (const line of lines) {
    if (line === prev) {
      count += 1
      continue
    }
    if (prev !== null) out.push(withCount ? `${count} ${prev}` : prev)
    prev = line
    count = 1
  }
  if (prev !== null) out.push(withCount ? `${count} ${prev}` : prev)

  return { state, result: { stdout: linesOutput(out), stderr: '', exitCode: 0 } }
}
