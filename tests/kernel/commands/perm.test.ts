import { describe, expect, it } from 'vitest'
import { chgrp, chmod, chown, groups, id, stat, umask, whoami } from '../../../src/kernel/commands/perm'
import { statPath } from '../../../src/kernel/syscall'
import { buildFileSystem } from '../../../src/kernel/vfs'
import type { KernelState } from '../../../src/kernel/types'

const alice = { name: 'alice', uid: 1000, gid: 1000, groups: [1000, 2000] }
const bob = { name: 'bob', uid: 1001, gid: 1001, groups: [1001] }
const root = { name: 'root', uid: 0, gid: 0, groups: [0] }

function stateWith(entries: Parameters<typeof buildFileSystem>[0], currentUser = alice): KernelState {
  return { fs: buildFileSystem(entries), cwd: '/', users: [root, alice, bob], currentUser: currentUser.uid, umask: 0o022 }
}

describe('chmod', () => {
  it('8 進数表記でモードを設定する', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { state } = chmod(state0, ['600', '/a.txt'], '')
    expect(statPath(state, '/a.txt').mode).toBe(0o600)
  })

  it('シンボリック表記の + は既存の mode に足す', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o600 }])
    const { state } = chmod(state0, ['u+x', '/a.txt'], '')
    expect(statPath(state, '/a.txt').mode).toBe(0o700)
  })

  it('シンボリック表記の - は既存の mode から引く', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { state } = chmod(state0, ['g-r', '/a.txt'], '')
    expect(statPath(state, '/a.txt').mode).toBe(0o604)
  })

  it('シンボリック表記の = は該当クラスを置き換える', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o777 }])
    const { state } = chmod(state0, ['o=r', '/a.txt'], '')
    expect(statPath(state, '/a.txt').mode).toBe(0o774)
  })

  it('a は全クラスに適用する', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o000 }])
    const { state } = chmod(state0, ['a+r', '/a.txt'], '')
    expect(statPath(state, '/a.txt').mode).toBe(0o444)
  })

  it('引数が足りなければエラーにする', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { result } = chmod(state0, ['600'], '')
    expect(result.exitCode).not.toBe(0)
  })

  it('認識できないモード表記はエラーにする', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { result } = chmod(state0, ['zzz', '/a.txt'], '')
    expect(result.exitCode).not.toBe(0)
  })

  it('所有者でなければ変更できない', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }], bob)
    const { state, result } = chmod(state0, ['600', '/a.txt'], '')
    expect(result.exitCode).not.toBe(0)
    expect(statPath(state, '/a.txt').mode).toBe(0o644)
  })

  it('存在しないパスはエラーにする', () => {
    const state0 = stateWith([])
    const { result } = chmod(state0, ['600', '/nope.txt'], '')
    expect(result.exitCode).not.toBe(0)
  })
})

describe('chown / chgrp', () => {
  // chown は syscall.ts の changeOwner（Task 4）により root（uid 0）以外は
  // 常に EACCES で拒否される（design 3.2 節の「chown は root のみ」規則）。
  // ユーザー名解決そのものが機能することを確認するには root として
  // 実行する必要がある。
  it('chown はユーザー名を uid に解決する（root が実行した場合）', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }], root)
    const { state } = chown(state0, ['bob', '/a.txt'], '')
    expect(statPath(state, '/a.txt').uid).toBe(1001)
  })

  it('chown は root 以外だと拒否される', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { result } = chown(state0, ['bob', '/a.txt'], '')
    expect(result.exitCode).not.toBe(0)
  })

  it('chown は存在しないユーザー名をエラーにする', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { result } = chown(state0, ['nobody', '/a.txt'], '')
    expect(result.exitCode).not.toBe(0)
  })

  it('chgrp は数値の gid をそのまま使う', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { state } = chgrp(state0, ['2000', '/a.txt'], '')
    expect(statPath(state, '/a.txt').gid).toBe(2000)
  })

  it('chgrp は所属していないグループを拒否する', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { state, result } = chgrp(state0, ['9999', '/a.txt'], '')
    expect(result.exitCode).not.toBe(0)
    expect(statPath(state, '/a.txt').gid).toBe(1000)
  })

  it('chgrp は数値以外の指定をエラーにする', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { result } = chgrp(state0, ['dev', '/a.txt'], '')
    expect(result.exitCode).not.toBe(0)
  })
})

describe('umask', () => {
  it('引数無しなら現在値を 4 桁の 8 進数文字列で返す', () => {
    const { result } = umask(stateWith([]), [], '')
    expect(result.stdout).toBe('0022\n')
  })

  it('引数があれば値を更新する', () => {
    const { state } = umask(stateWith([]), ['077'], '')
    expect(state.umask).toBe(0o077)
  })

  it('8進数として無効な桁を含む値は静かに解釈せずエラーにする', () => {
    const { state, result } = umask(stateWith([]), ['089'], '')
    expect(result.exitCode).not.toBe(0)
    expect(state.umask).toBe(0o022)
  })
})

describe('stat', () => {
  it('種別・mode・所有者を含む出力を返す', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { result } = stat(state, ['/a.txt'], '')
    expect(result.stdout).toContain('file')
    expect(result.stdout).toContain('644')
  })

  it('存在しないパスはエラーにする', () => {
    const state = stateWith([])
    const { result } = stat(state, ['/nope.txt'], '')
    expect(result.exitCode).not.toBe(0)
  })
})

describe('id / whoami / groups', () => {
  it('whoami は現在のユーザー名を返す', () => {
    const { result } = whoami(stateWith([]), [], '')
    expect(result.stdout).toBe('alice\n')
  })

  it('id は uid/gid/groups を含む', () => {
    const { result } = id(stateWith([]), [], '')
    expect(result.stdout).toContain('uid=1000(alice)')
    expect(result.stdout).toContain('2000')
  })

  it('groups は所属する gid を空白区切りで返す', () => {
    const { result } = groups(stateWith([]), [], '')
    expect(result.stdout).toBe('1000 2000\n')
  })
})
