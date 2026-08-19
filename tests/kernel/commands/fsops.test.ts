import { describe, expect, it } from 'vitest'
import { cp, find, ln, mkdir, mv, rm, rmdir, touch } from '../../../src/kernel/commands/fsops'
import { readFile, statPath } from '../../../src/kernel/syscall'
import { buildFileSystem, updateInode } from '../../../src/kernel/vfs'
import type { KernelState } from '../../../src/kernel/types'

const alice = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }

// mkdir/touch/cp/mv/ln はルート直下に新規エントリを作るテストを含むため、
// ルート（root 所有・既定 0o755）を世界書き込み可能にしてテストの本題に集中する。
function stateWith(entries: Parameters<typeof buildFileSystem>[0], cwd = '/'): KernelState {
  const fs = updateInode(buildFileSystem(entries), 1, { mode: 0o777 })
  return { fs, cwd, users: [alice], currentUser: 1000, umask: 0o022 }
}

describe('mkdir', () => {
  it('ディレクトリを作る', () => {
    const { state } = mkdir(stateWith([]), ['/d'], '')
    expect(statPath(state, '/d').type).toBe('dir')
  })

  it('既に存在すればエラーを返す', () => {
    const state = stateWith([{ path: '/d', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 }])
    const { result } = mkdir(state, ['/d'], '')
    expect(result.exitCode).not.toBe(0)
  })
})

describe('touch', () => {
  it('存在しなければ空ファイルを作る', () => {
    const { state } = touch(stateWith([]), ['/a.txt'], '')
    expect(readFile(state, '/a.txt')).toBe('')
  })

  it('既存のファイルの内容は変えない', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }])
    const { state } = touch(state0, ['/a.txt'], '')
    expect(readFile(state, '/a.txt')).toBe('x')
  })

  it('未対応のフラグをファイル名として扱わない', () => {
    const { state } = touch(stateWith([]), ['-f', '/a.txt'], '')
    expect(readFile(state, '/a.txt')).toBe('')
    expect(() => statPath(state, '/-f')).toThrow()
  })
})

describe('rm / rmdir', () => {
  it('rm はファイルを消す', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { state } = rm(state0, ['/a.txt'], '')
    expect(() => statPath(state, '/a.txt')).toThrow()
  })

  it('rm はディレクトリに対してエラーを返す', () => {
    const state0 = stateWith([{ path: '/d', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 }])
    const { result } = rm(state0, ['/d'], '')
    expect(result.exitCode).not.toBe(0)
  })

  it('rmdir は空ディレクトリを消す', () => {
    const state0 = stateWith([{ path: '/d', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 }])
    const { state } = rmdir(state0, ['/d'], '')
    expect(() => statPath(state, '/d')).toThrow()
  })

  it('rmdir は空でないディレクトリにエラーを返す', () => {
    const state0 = stateWith([
      { path: '/d', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/d/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
    ])
    const { result } = rmdir(state0, ['/d'], '')
    expect(result.exitCode).not.toBe(0)
  })
})

describe('cp / mv', () => {
  it('cp はコピー先に同じ内容を作る', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }])
    const { state } = cp(state0, ['/a.txt', '/b.txt'], '')
    expect(readFile(state, '/a.txt')).toBe('x')
    expect(readFile(state, '/b.txt')).toBe('x')
  })

  it('mv は元の場所から消える', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }])
    const { state } = mv(state0, ['/a.txt', '/b.txt'], '')
    expect(() => statPath(state, '/a.txt')).toThrow()
    expect(readFile(state, '/b.txt')).toBe('x')
  })
})

describe('ln', () => {
  it('-s 無しならハードリンクになる', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }])
    const { state } = ln(state0, ['/a.txt', '/b.txt'], '')
    expect(statPath(state, '/b.txt').type).toBe('file')
  })

  it('-s ありならシンボリックリンクになる', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }])
    const { state } = ln(state0, ['-s', '/a.txt', '/link'], '')
    expect(statPath(state, '/link', { followSymlink: false }).type).toBe('symlink')
  })

  it('リンク元が存在しない場合、エラーメッセージはリンク先ではなくリンク元を指す', () => {
    const state0 = stateWith([])
    const { result } = ln(state0, ['/nope.txt', '/b.txt'], '')
    expect(result.stderr).toContain('nope.txt')
    expect(result.stderr).not.toContain('b.txt')
  })
})

describe('find', () => {
  it('-name にマッチするパスを再帰的に探す', () => {
    const state = stateWith([
      { path: '/a', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/a/report.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/a/b', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/a/b/report.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/a/note.md', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
    ])
    const { result } = find(state, ['/a', '-name', 'report.txt'], '')
    expect(result.stdout).toBe('/a/b/report.txt\n/a/report.txt\n')
  })

  it('権限が無いディレクトリは黙ってスキップし探索を続ける', () => {
    const state = stateWith([
      { path: '/a', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/a/locked', type: 'dir', uid: 1001, gid: 1001, mode: 0o000 },
      { path: '/a/ok.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
    ])
    const { result } = find(state, ['/a', '-name', '*.txt'], '')
    expect(result.stdout).toBe('/a/ok.txt\n')
  })
})
