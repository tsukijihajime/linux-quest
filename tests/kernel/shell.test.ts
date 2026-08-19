import { describe, expect, it } from 'vitest'
import { createShell, execLine } from '../../src/kernel/shell'
import { buildFileSystem, updateInode } from '../../src/kernel/vfs'
import type { CommandFn, KernelState } from '../../src/kernel/types'

const alice = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }

// ルートは既定で root 所有・0o755 になる（vfs.ts の createFileSystem）。
// alice を currentUser とするテストでリダイレクト（> out.txt）がルート直下への
// 書き込みを試みるため、ルートの権限自体を検証する意図が無い限り世界書き込み
// 可能にしておく。
function stateWith(entries: Parameters<typeof buildFileSystem>[0], cwd = '/'): KernelState {
  const fs = updateInode(buildFileSystem(entries), 1, { mode: 0o777 })
  return { fs, cwd, users: [alice], currentUser: 1000, umask: 0o022 }
}

/** テスト専用のダミーコマンド群 */
const echo: CommandFn = (state, args) => ({ state, result: { stdout: args.join(' '), stderr: '', exitCode: 0 } })
const upper: CommandFn = (state, _args, stdin) => ({
  state,
  result: { stdout: stdin.toUpperCase(), stderr: '', exitCode: 0 },
})
const fakeLs: CommandFn = (state, args) => ({
  state,
  result: { stdout: `ls:${args.join(',')}`, stderr: '', exitCode: 0 },
})

describe('execLine: 単純実行', () => {
  it('コマンドを実行して標準出力を返す', () => {
    const shell = createShell({ echo })
    const state = stateWith([])
    const { result } = execLine(shell, state, 'echo hello world')
    expect(result.stdout).toBe('hello world')
    expect(result.exitCode).toBe(0)
  })

  it('未知のコマンドはエラーにする', () => {
    const shell = createShell({})
    const { result } = execLine(shell, stateWith([]), 'nope')
    expect(result.exitCode).toBe(127)
    expect(result.stderr).toContain('nope')
  })

  it('コマンド実装が想定外の例外を投げても execLine 自体は例外を投げない', () => {
    const broken: CommandFn = () => {
      throw new Error('boom')
    }
    const shell = createShell({ broken })
    const { result } = execLine(shell, stateWith([]), 'broken')
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('boom')
  })
})

describe('execLine: パイプ', () => {
  it('前段の標準出力が次段の標準入力になる', () => {
    const shell = createShell({ echo, upper })
    const { result } = execLine(shell, stateWith([]), 'echo hi | upper')
    expect(result.stdout).toBe('HI')
  })
})

describe('execLine: リダイレクト', () => {
  it('> でファイルに書き込み、画面には出さない', () => {
    const shell = createShell({ echo })
    const { state, result } = execLine(shell, stateWith([]), 'echo hi > out.txt')
    expect(result.stdout).toBe('')
    const fs = state.fs
    const entries = [...fs.inodes.values()]
    expect(entries.some((e) => e.content === 'hi')).toBe(true)
  })

  it('>> は追記する', () => {
    const shell = createShell({ echo })
    const state1 = execLine(shell, stateWith([]), 'echo a > out.txt').state
    const state2 = execLine(shell, state1, 'echo b >> out.txt').state
    const content = [...state2.fs.inodes.values()].find((e) => e.type === 'file')?.content
    expect(content).toBe('ab')
  })

  it('リダイレクト先が既存のディレクトリなら例外を投げずエラーを返す', () => {
    const shell = createShell({ echo })
    const state = stateWith([{ path: '/sub', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 }])
    const { result } = execLine(shell, state, 'echo hi > sub')
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr.length).toBeGreaterThan(0)
  })
})

describe('execLine: glob 展開', () => {
  it('* をディレクトリの中身に展開する', () => {
    const shell = createShell({ fakeLs: fakeLs })
    const state = stateWith([
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/b.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/c.md', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
    ])
    const { result } = execLine(shell, state, 'fakeLs *.txt')
    expect(result.stdout).toBe('ls:a.txt,b.txt')
  })

  it('マッチが無ければパターンをそのまま渡す', () => {
    const shell = createShell({ fakeLs: fakeLs })
    const state = stateWith([])
    const { result } = execLine(shell, state, 'fakeLs *.zzz')
    expect(result.stdout).toBe('ls:*.zzz')
  })

  it('ドットファイルは明示的なパターンでなければ除外する', () => {
    const shell = createShell({ fakeLs: fakeLs })
    const state = stateWith([
      { path: '/.hidden', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
    ])
    const { result } = execLine(shell, state, 'fakeLs *')
    expect(result.stdout).toBe('ls:a.txt')
  })
})

describe('execLine: パースエラー', () => {
  it('パースに失敗したら stderr に理由を返し例外は投げない', () => {
    const shell = createShell({ echo })
    const { result } = execLine(shell, stateWith([]), 'echo "unterminated')
    expect(result.exitCode).toBe(2)
    expect(result.stderr.length).toBeGreaterThan(0)
  })
})
