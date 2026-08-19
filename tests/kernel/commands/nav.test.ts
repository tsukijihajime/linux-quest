import { describe, expect, it } from 'vitest'
import { cat, cd, ls, pwd } from '../../../src/kernel/commands/nav'
import { buildFileSystem } from '../../../src/kernel/vfs'
import type { KernelState } from '../../../src/kernel/types'

const alice = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }
const bob = { name: 'bob', uid: 1001, gid: 1001, groups: [1001] }

function stateWith(entries: Parameters<typeof buildFileSystem>[0], cwd = '/'): KernelState {
  return { fs: buildFileSystem(entries), cwd, users: [alice, bob], currentUser: 1000, umask: 0o022 }
}

describe('pwd', () => {
  it('現在の cwd を返す', () => {
    const { result } = pwd(stateWith([], '/home/alice'), [], '')
    expect(result.stdout).toBe('/home/alice\n')
  })
})

describe('ls', () => {
  it('ディレクトリの中身を改行区切りで返す', () => {
    const state = stateWith([
      { path: '/b.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
    ])
    const { result } = ls(state, [], '')
    expect(result.stdout).toBe('a.txt\nb.txt\n')
  })

  it('読み取り権限が無ければエラーメッセージを返す（例外は投げない）', () => {
    const state = stateWith([{ path: '/secret', type: 'dir', uid: 1001, gid: 1001, mode: 0o111 }])
    const { result } = ls(state, ['/secret'], '')
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('secret')
  })

  it('-l を渡すと mode の 10 文字表記を含む', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { result } = ls(state, ['-l'], '')
    expect(result.stdout).toContain('-rw-r--r--')
  })

  it('-l は symlink を \'l\' と対象パス付きで表示する', () => {
    const state = stateWith([
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/link', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777, target: '/a.txt' },
    ])
    const { result } = ls(state, ['-l'], '')
    expect(result.stdout).toContain('lrwxrwxrwx')
    expect(result.stdout).toContain('link -> /a.txt')
  })
})

describe('cd', () => {
  it('cwd を変更する', () => {
    const state = stateWith([{ path: '/home', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 }])
    const { state: next } = cd(state, ['/home'], '')
    expect(next.cwd).toBe('/home')
  })

  it('存在しないディレクトリはエラーにし cwd を変えない', () => {
    const state = stateWith([])
    const { state: next, result } = cd(state, ['/nope'], '')
    expect(next.cwd).toBe('/')
    expect(result.exitCode).not.toBe(0)
  })
})

describe('cat', () => {
  it('ファイルの内容を返す', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'hi' }])
    const { result } = cat(state, ['/a.txt'], '')
    expect(result.stdout).toBe('hi')
  })

  it('複数ファイルを連結する', () => {
    const state = stateWith([
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'a' },
      { path: '/b.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'b' },
    ])
    const { result } = cat(state, ['/a.txt', '/b.txt'], '')
    expect(result.stdout).toBe('ab')
  })

  it('読み取り権限が無ければエラーを返す', () => {
    const state = stateWith([{ path: '/secret.txt', type: 'file', uid: 1001, gid: 1001, mode: 0o600 }])
    const { result } = cat(state, ['/secret.txt'], '')
    expect(result.exitCode).not.toBe(0)
  })
})
