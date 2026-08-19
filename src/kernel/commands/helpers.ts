import { readFile } from '../syscall'
import { SyscallError } from '../types'
import type { CommandResult, KernelState } from '../types'

export function linesOutput(lines: string[]): string {
  return lines.length === 0 ? '' : lines.join('\n') + '\n'
}

export function ok(stdout: string): CommandResult {
  return { stdout, stderr: '', exitCode: 0 }
}

export function fail(stderr: string, exitCode = 1): CommandResult {
  return { stdout: '', stderr, exitCode }
}

const REASON: Record<string, string> = {
  ENOENT: 'そのようなファイルやディレクトリはない',
  EACCES: '権限が無い',
  EEXIST: '既に存在する',
  ENOTDIR: 'ディレクトリではない',
  EISDIR: 'ディレクトリである',
  ELOOP: 'シンボリックリンクが多すぎる',
  ENOTEMPTY: 'ディレクトリが空でない',
}

export function describeError(command: string, path: string, e: unknown): string {
  if (e instanceof SyscallError) return `${command}: ${path}: ${REASON[e.code] ?? e.message}`
  throw e
}

export function tryRun(
  state: KernelState,
  command: string,
  path: string,
  fn: () => string,
): { state: KernelState; result: CommandResult } {
  try {
    return { state, result: ok(fn()) }
  } catch (e) {
    return { state, result: fail(describeError(command, path, e)) }
  }
}

export function tryMutate(
  state: KernelState,
  command: string,
  path: string,
  fn: () => KernelState,
): { state: KernelState; result: CommandResult } {
  try {
    return { state: fn(), result: ok('') }
  } catch (e) {
    return { state, result: fail(describeError(command, path, e)) }
  }
}

export type InputResult = { ok: true; content: string } | { ok: false; result: CommandResult }

/**
 * `cmd [flags] [file]` という形のコマンド（wc / head / tail / sort / uniq）が
 * 共有する入力解決ロジック。ファイル引数があればその内容を、
 * 無ければ標準入力（パイプの前段の出力）を対象にする。
 */
export function readInput(
  state: KernelState,
  command: string,
  path: string | undefined,
  stdin: string,
): InputResult {
  if (path === undefined) return { ok: true, content: stdin }
  try {
    return { ok: true, content: readFile(state, path) }
  } catch (e) {
    return { ok: false, result: fail(describeError(command, path, e)) }
  }
}

/**
 * linesOutput の逆変換。末尾に改行を持つ規約の文字列を行の配列へ戻す。
 * text1.ts と text2.ts の両方が使う共通ロジックなのでここに置く。
 */
export function splitLines(content: string): string[] {
  if (content === '') return []
  const parts = content.split('\n')
  if (parts[parts.length - 1] === '') parts.pop()
  return parts
}
