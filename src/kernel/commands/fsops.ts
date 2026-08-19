import { globToRegExp } from '../glob'
import { copyFile, createFile, hardLink, listDir, makeDir, removeDir, removeFile, renamePath, symLink } from '../syscall'
import type { CommandFn } from '../types'
import { describeError, fail, linesOutput } from './helpers'

export const mkdir: CommandFn = (state, args) => {
  const path = args.find((a) => !a.startsWith('-'))
  if (path === undefined) return { state, result: fail('mkdir: ディレクトリ名を指定すること') }
  try {
    return { state: makeDir(state, path), result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('mkdir', path, e)) }
  }
}

export const touch: CommandFn = (state, args) => {
  const path = args.find((a) => !a.startsWith('-'))
  if (path === undefined) return { state, result: fail('touch: ファイル名を指定すること') }
  try {
    return { state: createFile(state, path), result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('touch', path, e)) }
  }
}

export const rm: CommandFn = (state, args) => {
  const path = args.find((a) => !a.startsWith('-'))
  if (path === undefined) return { state, result: fail('rm: ファイル名を指定すること') }
  try {
    return { state: removeFile(state, path), result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('rm', path, e)) }
  }
}

export const rmdir: CommandFn = (state, args) => {
  const path = args.find((a) => !a.startsWith('-'))
  if (path === undefined) return { state, result: fail('rmdir: ディレクトリ名を指定すること') }
  try {
    return { state: removeDir(state, path), result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('rmdir', path, e)) }
  }
}

export const cp: CommandFn = (state, args) => {
  const [src, dst] = args.filter((a) => !a.startsWith('-'))
  if (src === undefined || dst === undefined) {
    return { state, result: fail('cp: コピー元とコピー先を指定すること') }
  }
  try {
    return { state: copyFile(state, src, dst), result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('cp', src, e)) }
  }
}

export const mv: CommandFn = (state, args) => {
  const [src, dst] = args.filter((a) => !a.startsWith('-'))
  if (src === undefined || dst === undefined) {
    return { state, result: fail('mv: 移動元と移動先を指定すること') }
  }
  try {
    return { state: renamePath(state, src, dst), result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('mv', src, e)) }
  }
}

export const ln: CommandFn = (state, args) => {
  const symbolic = args.includes('-s')
  const [target, linkPath] = args.filter((a) => a !== '-s')
  if (target === undefined || linkPath === undefined) {
    return { state, result: fail('ln: リンク元とリンク先を指定すること') }
  }
  try {
    const next = symbolic ? symLink(state, target, linkPath) : hardLink(state, target, linkPath)
    return { state: next, result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('ln', linkPath, e)) }
  }
}

export const find: CommandFn = (state, args) => {
  const nameIndex = args.indexOf('-name')
  if (nameIndex === -1 || args[nameIndex + 1] === undefined) {
    return { state, result: fail('find: 使い方: find <path> -name <pattern>') }
  }
  const pattern = args[nameIndex + 1]
  const startPath = args.find((_a, i) => i !== nameIndex && i !== nameIndex + 1) ?? '.'
  const regex = globToRegExp(pattern)
  const results: string[] = []

  function walk(path: string): void {
    let entries: ReturnType<typeof listDir>
    try {
      entries = listDir(state, path)
    } catch {
      return // 権限が無いディレクトリは黙ってスキップする（実 find の簡略版）
    }
    for (const e of entries) {
      const childPath = path === '/' ? `/${e.name}` : `${path}/${e.name}`
      if (regex.test(e.name)) results.push(childPath)
      if (e.entry.type === 'dir') walk(childPath)
    }
  }

  walk(startPath)
  return { state, result: { stdout: linesOutput(results.sort()), stderr: '', exitCode: 0 } }
}
