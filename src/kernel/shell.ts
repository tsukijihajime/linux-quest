import { globToRegExp } from './glob'
import { ParseError, parsePipeline } from './parser'
import { writeFile, listDir } from './syscall'
import type { CommandFn, CommandResult, KernelState } from './types'
import { SyscallError } from './types'
import { normalizePath } from './vfs'

export type Shell = { commands: Record<string, CommandFn> }

export function createShell(commands: Record<string, CommandFn>): Shell {
  return { commands }
}

/** グロブパターンをディレクトリの中身へ展開する。マッチが無ければ元の文字列を返す */
function expandGlob(state: KernelState, word: string): string[] {
  if (!/[*?]/.test(word)) return [word]

  const slashIndex = word.lastIndexOf('/')
  const dirPrefix = slashIndex === -1 ? '' : word.slice(0, slashIndex + 1)
  const pattern = slashIndex === -1 ? word : word.slice(slashIndex + 1)
  const listPath = slashIndex === -1 ? '.' : word.slice(0, slashIndex) || '/'

  let entries: Array<{ name: string }>
  try {
    entries = listDir(state, normalizePath(state.cwd, listPath))
  } catch {
    return [word]
  }

  const regex = globToRegExp(pattern)
  const matches = entries
    .filter((e) => {
      if (e.name.startsWith('.') && !pattern.startsWith('.')) return false
      return regex.test(e.name)
    })
    .map((e) => dirPrefix + e.name)
    .sort()

  return matches.length > 0 ? matches : [word]
}

export function execLine(
  shell: Shell,
  state: KernelState,
  line: string,
): { state: KernelState; result: CommandResult } {
  let pipeline
  try {
    pipeline = parsePipeline(line)
  } catch (e) {
    const message = e instanceof ParseError ? e.message : String(e)
    return { state, result: { stdout: '', stderr: message, exitCode: 2 } }
  }

  let currentState = state
  let stdin = ''
  let lastResult: CommandResult = { stdout: '', stderr: '', exitCode: 0 }

  for (const cmd of pipeline) {
    const fn = shell.commands[cmd.name]
    if (fn === undefined) {
      lastResult = { stdout: '', stderr: `${cmd.name}: コマンドが見つからない`, exitCode: 127 }
      break
    }
    const expandedArgs = cmd.args.flatMap((a) => expandGlob(currentState, a))
    const { state: nextState, result } = fn(currentState, expandedArgs, stdin)
    currentState = nextState
    lastResult = result
    stdin = result.stdout

    if (cmd.redirect !== null) {
      try {
        currentState = writeFile(currentState, cmd.redirect.path, result.stdout, cmd.redirect.kind)
        lastResult = { ...result, stdout: '' }
      } catch (e) {
        const message = e instanceof SyscallError ? e.message : String(e)
        lastResult = { stdout: '', stderr: message, exitCode: 1 }
      }
    }
  }

  return { state: currentState, result: lastResult }
}
