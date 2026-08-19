import { describe, expect, it } from 'vitest'
import { canDeleteEntry, canExecute, canRead, canWrite } from '../../src/kernel/perm'
import type { Inode, User } from '../../src/kernel/types'

const alice: User = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }
const bob: User = { name: 'bob', uid: 1001, gid: 1001, groups: [1001, 2000] }
const root: User = { name: 'root', uid: 0, gid: 0, groups: [0] }

function file(mode: number, uid = 1000, gid = 1000): Inode {
  return { type: 'file', uid, gid, mode }
}

function dir(mode: number, uid = 1000, gid = 1000): Inode {
  return { type: 'dir', uid, gid, mode, children: new Map() }
}

describe('アクセスクラスの判定', () => {
  it('所有者は所有者ビットで判定する', () => {
    expect(canRead(alice, file(0o600))).toBe(true)
    expect(canWrite(alice, file(0o600))).toBe(true)
    expect(canRead(alice, file(0o000))).toBe(false)
  })

  it('gid が一致すればグループビットで判定する', () => {
    expect(canRead(alice, file(0o640, 2000, 1000))).toBe(true)
    expect(canWrite(alice, file(0o640, 2000, 1000))).toBe(false)
  })

  it('groups に含まれていればグループビットで判定する', () => {
    expect(canRead(bob, file(0o640, 9999, 2000))).toBe(true)
  })

  it('所有者でもグループでもなければその他ビットで判定する', () => {
    expect(canRead(bob, file(0o604, 1000, 1000))).toBe(true)
    expect(canWrite(bob, file(0o604, 1000, 1000))).toBe(false)
  })

  it('所有者ビットが対象でも、他のビットは無視する', () => {
    // 所有者クラスに該当したら group/other ビットは一切見ない
    expect(canWrite(alice, file(0o066, 1000, 1000))).toBe(false)
  })
})

describe('root の特権', () => {
  it('読み書きは常に許可する', () => {
    expect(canRead(root, file(0o000))).toBe(true)
    expect(canWrite(root, file(0o000))).toBe(true)
  })

  it('ディレクトリの通過は常に許可する', () => {
    expect(canExecute(root, dir(0o000))).toBe(true)
  })

  it('ファイルは実行ビットが 1 つも無ければ root でも実行できない', () => {
    expect(canExecute(root, file(0o666))).toBe(false)
    expect(canExecute(root, file(0o601))).toBe(true)
  })
})

describe('canExecute（非 root）', () => {
  it('ディレクトリは通過権として判定する', () => {
    expect(canExecute(alice, dir(0o100))).toBe(true)
    expect(canExecute(alice, dir(0o600))).toBe(false)
  })

  it('ファイルは実行ビットとして判定する', () => {
    expect(canExecute(alice, file(0o744))).toBe(true)
    expect(canExecute(bob, file(0o744, 1000, 1000))).toBe(false)
  })
})

describe('canDeleteEntry（親ディレクトリの w + x のみを見る基礎規則）', () => {
  it('親ディレクトリに書き込み権と通過権があれば削除できる', () => {
    expect(canDeleteEntry(alice, dir(0o755))).toBe(true)
  })

  it('親ディレクトリに書き込み権が無ければ削除できない', () => {
    expect(canDeleteEntry(bob, dir(0o755, 1000, 1000))).toBe(false)
  })

  it('書き込み権があっても通過権が無ければ削除できない', () => {
    expect(canDeleteEntry(alice, dir(0o600))).toBe(false)
  })
})
