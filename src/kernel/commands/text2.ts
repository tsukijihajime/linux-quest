import type { CommandFn } from '../types'
import { fail, linesOutput, readInput, splitLines } from './helpers'

function parseFieldSpec(spec: string): number[] {
  const fields: number[] = []
  for (const part of spec.split(',')) {
    if (part.includes('-')) {
      const [a, b] = part.split('-').map(Number)
      for (let i = a; i <= b; i += 1) fields.push(i)
    } else {
      fields.push(Number(part))
    }
  }
  return fields
}

export const cut: CommandFn = (state, args, stdin) => {
  const rest = [...args]
  let delimiter = '\t'
  const dIndex = rest.indexOf('-d')
  if (dIndex !== -1) {
    delimiter = rest[dIndex + 1] ?? delimiter
    rest.splice(dIndex, 2)
  }
  const fIndex = rest.indexOf('-f')
  if (fIndex === -1 || rest[fIndex + 1] === undefined) {
    return { state, result: fail('cut: -f <フィールド番号> を指定すること') }
  }
  const fields = parseFieldSpec(rest[fIndex + 1])
  rest.splice(fIndex, 2)
  const path = rest[0]

  const input = readInput(state, 'cut', path, stdin)
  if (!input.ok) return { state, result: input.result }

  const lines = splitLines(input.content).map((line) => {
    const parts = line.split(delimiter)
    return fields.map((f) => parts[f - 1] ?? '').join(delimiter)
  })
  return { state, result: { stdout: linesOutput(lines), stderr: '', exitCode: 0 } }
}

function expandSet(set: string): string[] {
  const out: string[] = []
  let i = 0
  while (i < set.length) {
    if (set[i + 1] === '-' && set[i + 2] !== undefined) {
      for (let c = set.charCodeAt(i); c <= set.charCodeAt(i + 2); c += 1) out.push(String.fromCharCode(c))
      i += 3
    } else {
      out.push(set[i])
      i += 1
    }
  }
  return out
}

export const tr: CommandFn = (state, args, stdin) => {
  const [set1, set2] = args
  if (set1 === undefined || set2 === undefined) {
    return { state, result: fail('tr: 2 つの文字集合を指定すること') }
  }
  const from = expandSet(set1)
  const to = expandSet(set2)
  const map = new Map(from.map((ch, i) => [ch, to[Math.min(i, to.length - 1)]]))
  const out = [...stdin].map((ch) => map.get(ch) ?? ch).join('')
  return { state, result: { stdout: out, stderr: '', exitCode: 0 } }
}

function parseSedScript(script: string): { pattern: string; replacement: string; global: boolean } | null {
  if (!script.startsWith('s')) return null
  const delimiter = script[1]
  const parts = script.slice(2).split(delimiter)
  if (parts.length < 2) return null
  const [pattern, replacement, flags = ''] = parts
  return { pattern, replacement, global: flags.includes('g') }
}

/**
 * text1.ts の grep と同じ理由（ブラウザのメインスレッドで動く前提で、
 * ユーザーが入力した正規表現をそのまま new RegExp() に渡すため）で、
 * sed もネストした量指定子による破滅的バックトラッキングに晒される。
 * 完全な防御ではないが同じヒューリスティックで典型的なケースを防ぐ。
 * helpers.ts に切り出すほどの複雑さではないため、text1.ts と同じ
 * 3行の関数をそれぞれのファイルに持たせている。
 */
function looksCatastrophic(pattern: string): boolean {
  return /\([^()]*[+*][^()]*\)[+*]/.test(pattern)
}

export const sed: CommandFn = (state, args, stdin) => {
  const [script, path] = args
  if (script === undefined) return { state, result: fail('sed: スクリプトを指定すること') }
  const parsed = parseSedScript(script)
  if (parsed === null) return { state, result: fail(`sed: 認識できないスクリプト: ${script}`) }
  if (looksCatastrophic(parsed.pattern)) {
    return { state, result: fail(`sed: 実行に時間がかかりすぎる可能性がある正規表現: ${parsed.pattern}`) }
  }

  const input = readInput(state, 'sed', path, stdin)
  if (!input.ok) return { state, result: input.result }

  let regex: RegExp
  try {
    regex = new RegExp(parsed.pattern, parsed.global ? 'g' : '')
  } catch {
    return { state, result: fail(`sed: 不正な正規表現: ${parsed.pattern}`) }
  }

  const lines = splitLines(input.content).map((line) => line.replace(regex, parsed.replacement))
  return { state, result: { stdout: linesOutput(lines), stderr: '', exitCode: 0 } }
}

function parseAwkProgram(program: string): number[] | null {
  const match = program.match(/^\{\s*print\s+(.+)\s*\}$/)
  if (match === null) return null
  const indices: number[] = []
  for (const f of match[1].split(',').map((s) => s.trim())) {
    const m = f.match(/^\$(\d+)$/)
    if (m === null) return null
    indices.push(Number(m[1]))
  }
  return indices
}

export const awk: CommandFn = (state, args, stdin) => {
  const rest = [...args]
  let separator: string | RegExp = /\s+/
  const fIndex = rest.indexOf('-F')
  if (fIndex !== -1) {
    separator = rest[fIndex + 1] ?? separator
    rest.splice(fIndex, 2)
  }
  const [program, path] = rest
  if (program === undefined) return { state, result: fail('awk: プログラムを指定すること') }
  const fields = parseAwkProgram(program)
  if (fields === null) return { state, result: fail(`awk: 対応していないプログラム: ${program}`) }

  const input = readInput(state, 'awk', path, stdin)
  if (!input.ok) return { state, result: input.result }

  const lines = splitLines(input.content).map((line) => {
    const parts = line.split(separator)
    return fields.map((f) => (f === 0 ? line : parts[f - 1] ?? '')).join(' ')
  })
  return { state, result: { stdout: linesOutput(lines), stderr: '', exitCode: 0 } }
}

/**
 * xargs はディスパッチテーブルそのものを必要とするため、他のコマンドと違い
 * ファクトリ関数として提供する。呼び出し側（game 層）がテーブルを組み立てた
 * 後に、そのテーブルを渡して xargs 自身を作り、テーブルに追加する。
 */
export function makeXargs(commands: Record<string, CommandFn>): CommandFn {
  return (state, args, stdin) => {
    const [cmdName, ...fixedArgs] = args
    if (cmdName === undefined) return { state, result: fail('xargs: コマンドを指定すること') }
    const fn = commands[cmdName]
    if (fn === undefined) return { state, result: fail(`xargs: ${cmdName}: コマンドが見つからない`) }

    const tokens = stdin.split(/\s+/).filter((t) => t.length > 0)
    let currentState = state
    let combinedStdout = ''
    for (const token of tokens) {
      const { state: nextState, result } = fn(currentState, [...fixedArgs, token], '')
      currentState = nextState
      combinedStdout += result.stdout
      if (result.exitCode !== 0) {
        return { state: currentState, result: { stdout: combinedStdout, stderr: result.stderr, exitCode: result.exitCode } }
      }
    }
    return { state: currentState, result: { stdout: combinedStdout, stderr: '', exitCode: 0 } }
  }
}
