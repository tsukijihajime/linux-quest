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

/**
 * syscall.ts の SyscallError.message は既に発生源のパスを含む形で
 * 組み立てられている（例: `${path}: そのようなファイルはない`）。
 * かつて存在した REASON マップ + 呼び出し側が渡す path 引数の組み合わせは、
 * mv/cp/ln のように「操作対象のパスが複数あり、実際に失敗した側と
 * 呼び出し側が決め打ちで渡す path が食い違いうる」コマンドで、
 * 常に間違った方のパスをエラーメッセージに表示してしまう欠陥があった
 * （例: `ln 存在しないtarget existingLinkPath` が「リンク元」ではなく
 * 常に `linkPath` を「存在しない」と誤表示する）。e.message が既に
 * 正しいパスを持っているので、それをそのまま使うのが正しい。
 * path 引数は呼び出し側のインターフェースを変えないために残すが未使用。
 */
export function describeError(command: string, _path: string, e: unknown): string {
  if (e instanceof SyscallError) return `${command}: ${e.message}`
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
