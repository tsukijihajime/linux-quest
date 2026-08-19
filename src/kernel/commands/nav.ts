import { changeDirectory, listDir, readFile } from '../syscall'
import type { CommandFn } from '../types'
import { describeError, fail, linesOutput, tryRun } from './helpers'

export const pwd: CommandFn = (state) => ({
  state,
  result: { stdout: linesOutput([state.cwd]), stderr: '', exitCode: 0 },
})

/** 例: mode=0o644, type='file' → "-rw-r--r--" */
function modeString(mode: number, type: 'file' | 'dir' | 'symlink'): string {
  const typeChar = type === 'dir' ? 'd' : type === 'symlink' ? 'l' : '-'
  const classes = [(mode >> 6) & 0o7, (mode >> 3) & 0o7, mode & 0o7]
  const rendered = classes.map((c) => `${c & 0o4 ? 'r' : '-'}${c & 0o2 ? 'w' : '-'}${c & 0o1 ? 'x' : '-'}`)
  return typeChar + rendered.join('')
}

export const ls: CommandFn = (state, args) => {
  const long = args.includes('-l')
  const target = args.find((a) => !a.startsWith('-')) ?? '.'

  return tryRun(state, 'ls', target, () => {
    const entries = listDir(state, target)
    if (!long) return linesOutput(entries.map((e) => e.name))
    const lines = entries.map((e) => {
      const mode = modeString(e.entry.mode, e.entry.type)
      const suffix = e.entry.type === 'symlink' ? `${e.name} -> ${e.entry.target}` : e.name
      return `${mode} ${e.entry.uid}:${e.entry.gid} ${suffix}`
    })
    return linesOutput(lines)
  })
}

export const cd: CommandFn = (state, args) => {
  const target = args[0] ?? '/'
  try {
    return { state: changeDirectory(state, target), result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('cd', target, e)) }
  }
}

export const cat: CommandFn = (state, args) => {
  if (args.length === 0) return { state, result: fail('cat: ファイルを指定すること') }
  let out = ''
  for (const path of args) {
    try {
      out += readFile(state, path)
    } catch (e) {
      return { state, result: fail(describeError('cat', path, e)) }
    }
  }
  return { state, result: { stdout: out, stderr: '', exitCode: 0 } }
}
