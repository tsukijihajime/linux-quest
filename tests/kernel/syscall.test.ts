import { describe, expect, it } from 'vitest'
import { buildFileSystem, updateInode, walkTree } from '../../src/kernel/vfs'
import {
  changeDirectory,
  changeGroup,
  changeMode,
  changeOwner,
  checkExecutable,
  copyFile,
  createFile,
  hardLink,
  listDir,
  makeDir,
  readFile,
  removeDir,
  removeFile,
  renamePath,
  resolvePath,
  statPath,
  symLink,
  writeFile,
} from '../../src/kernel/syscall'
import type { KernelState, User } from '../../src/kernel/types'
import { SyscallError } from '../../src/kernel/types'

const alice: User = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }
const bob: User = { name: 'bob', uid: 1001, gid: 1001, groups: [1001] }
const root: User = { name: 'root', uid: 0, gid: 0, groups: [0] }

function stateWith(
  entries: Parameters<typeof buildFileSystem>[0],
  currentUser = alice,
  cwd = '/',
): KernelState {
  const fs = updateInode(buildFileSystem(entries), 1, { mode: 0o777 })
  return {
    fs,
    cwd,
    users: [alice, bob, root],
    currentUser: currentUser.uid,
    umask: 0o022,
  }
}

describe('パス解決: x と r の使い分け', () => {
  it('中間ディレクトリに x があれば r が無くても最終ファイルを開ける', () => {
    const state = stateWith([
      { path: '/secret', type: 'dir', uid: 1001, gid: 1001, mode: 0o111 }, // r 無し x あり
      { path: '/secret/a.txt', type: 'file', uid: 1001, gid: 1001, mode: 0o644 },
    ])
    expect(readFile(state, '/secret/a.txt')).toBe('')
  })

  it('中間ディレクトリに x が無ければ、r があっても ENOENT になる', () => {
    const state = stateWith([
      { path: '/secret', type: 'dir', uid: 1001, gid: 1001, mode: 0o444 }, // r あり x 無し
      { path: '/secret/a.txt', type: 'file', uid: 1001, gid: 1001, mode: 0o644 },
    ])
    expect(() => readFile(state, '/secret/a.txt')).toThrow(SyscallError)
    try {
      readFile(state, '/secret/a.txt')
    } catch (e) {
      expect((e as SyscallError).code).toBe('ENOENT')
    }
  })

  it('r が無いディレクトリでも ls は失敗する（列挙には r が要る）', () => {
    const state = stateWith([{ path: '/secret', type: 'dir', uid: 1001, gid: 1001, mode: 0o111 }])
    expect(() => listDir(state, '/secret')).toThrow(SyscallError)
  })
})

describe('symlink', () => {
  it('symlink は読み書きで透過的に対象を指す', () => {
    const state = stateWith([
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'hello' },
      { path: '/link', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777, target: '/a.txt' },
    ])
    expect(readFile(state, '/link')).toBe('hello')
    const state2 = writeFile(state, '/link', 'bye', 'overwrite')
    expect(readFile(state2, '/a.txt')).toBe('bye')
  })

  it('ls は symlink 自身を辿らず種別として表示する', () => {
    const state = stateWith([
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/link', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777, target: '/a.txt' },
    ])
    const entries = listDir(state, '/')
    const link = entries.find((e) => e.name === 'link')
    expect(link?.entry.type).toBe('symlink')
    expect(link?.entry.target).toBe('/a.txt')
  })

  it('rm は symlink 自身を消し、対象は残す', () => {
    const state = stateWith([
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' },
      { path: '/link', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777, target: '/a.txt' },
    ])
    const state2 = removeFile(state, '/link')
    expect(readFile(state2, '/a.txt')).toBe('x')
    expect(() => statPath(state2, '/link')).toThrow(SyscallError)
  })

  it('循環した symlink は ELOOP になる', () => {
    const state = stateWith([
      { path: '/a', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777, target: '/b' },
      { path: '/b', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777, target: '/a' },
    ])
    try {
      readFile(state, '/a')
      throw new Error('ELOOP を期待した')
    } catch (e) {
      expect((e as SyscallError).code).toBe('ELOOP')
    }
  })
})

describe('削除は親ディレクトリの w + x で決まる', () => {
  it('ファイル自身に書き込み権が無くても、親ディレクトリに書き込み権があれば削除できる', () => {
    const state = stateWith([
      { path: '/dir', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/dir/readonly.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o444 },
    ])
    const state2 = removeFile(state, '/dir/readonly.txt')
    expect(() => statPath(state2, '/dir/readonly.txt')).toThrow(SyscallError)
  })

  it('ファイルが書き込み可能でも、親ディレクトリに書き込み権が無ければ削除できない', () => {
    const state = stateWith([
      { path: '/dir', type: 'dir', uid: 1000, gid: 1000, mode: 0o555 },
      { path: '/dir/writable.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o666 },
    ])
    expect(() => removeFile(state, '/dir/writable.txt')).toThrow(SyscallError)
  })
})

describe('sticky bit', () => {
  it('sticky なディレクトリでは、書き込み権があっても他人のファイルは消せない', () => {
    const state = stateWith(
      [
        { path: '/tmp', type: 'dir', uid: 0, gid: 0, mode: 0o1777 },
        { path: '/tmp/bob.txt', type: 'file', uid: 1001, gid: 1001, mode: 0o644 },
      ],
      alice,
    )
    expect(() => removeFile(state, '/tmp/bob.txt')).toThrow(SyscallError)
  })

  it('sticky なディレクトリでも自分のファイルは消せる', () => {
    const state = stateWith(
      [
        { path: '/tmp', type: 'dir', uid: 0, gid: 0, mode: 0o1777 },
        { path: '/tmp/alice.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      ],
      alice,
    )
    const state2 = removeFile(state, '/tmp/alice.txt')
    expect(() => statPath(state2, '/tmp/alice.txt')).toThrow(SyscallError)
  })

  it('root は sticky でも他人のファイルを消せる', () => {
    const state = stateWith(
      [
        { path: '/tmp', type: 'dir', uid: 0, gid: 0, mode: 0o1777 },
        { path: '/tmp/bob.txt', type: 'file', uid: 1001, gid: 1001, mode: 0o644 },
      ],
      root,
    )
    expect(() => removeFile(state, '/tmp/bob.txt')).not.toThrow()
  })
})

describe('chmod / chown / chgrp の権限差', () => {
  it('chmod は所有者本人ができる', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const state2 = changeMode(state, '/a.txt', 0o600)
    expect(statPath(state2, '/a.txt').mode).toBe(0o600)
  })

  it('chmod は所有者以外はできない', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1001, gid: 1001, mode: 0o644 }])
    expect(() => changeMode(state, '/a.txt', 0o600)).toThrow(SyscallError)
  })

  it('chgrp は所有者なら自分が所属するグループへ変更できる', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 9999, mode: 0o644 }])
    const state2 = changeGroup(state, '/a.txt', 1000)
    expect(statPath(state2, '/a.txt').gid).toBe(1000)
  })

  it('chgrp は所有者でも所属していないグループへは変更できない', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    expect(() => changeGroup(state, '/a.txt', 1001)).toThrow(SyscallError)
  })

  it('chown は所有者本人でもできない', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    expect(() => changeOwner(state, '/a.txt', 1001)).toThrow(SyscallError)
  })

  it('chown は root ならできる', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }], root)
    const state2 = changeOwner(state, '/a.txt', 1001)
    expect(statPath(state2, '/a.txt').uid).toBe(1001)
  })
})

describe('ハードリンクとシンボリックリンクの違い', () => {
  it('ln は同じ inode を指す名前を増やす', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }])
    const state2 = hardLink(state, '/a.txt', '/b.txt')
    expect(resolvePath(state2, '/a.txt').inodeNumber).toBe(resolvePath(state2, '/b.txt').inodeNumber)
  })

  it('cp 相当（別 inode に同内容をコピー）は inode が別になる', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }])
    const state2 = createFile(state, '/b.txt')
    const state3 = writeFile(state2, '/b.txt', 'x', 'overwrite')
    expect(resolvePath(state3, '/a.txt').inodeNumber).not.toBe(resolvePath(state3, '/b.txt').inodeNumber)
  })
})

describe('umask', () => {
  it('新規ファイルは 666 から umask を引いた mode になる', () => {
    const state = stateWith([])
    const state2 = createFile(state, '/a.txt')
    expect(statPath(state2, '/a.txt').mode).toBe(0o644) // 666 & ~022
  })

  it('新規ディレクトリは 777 から umask を引いた mode になる', () => {
    const state = stateWith([])
    const state2 = makeDir(state, '/d')
    expect(statPath(state2, '/d').mode).toBe(0o755) // 777 & ~022
  })
})

describe('renamePath', () => {
  it('移動先の親ディレクトリに書き込み権が無ければ失敗する', () => {
    const state = stateWith([
      { path: '/src.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/dst', type: 'dir', uid: 1001, gid: 1001, mode: 0o555 },
    ])
    expect(() => renamePath(state, '/src.txt', '/dst/x.txt')).toThrow(SyscallError)
  })

  it('ルート自身を移動しようとすると失敗する（fs 循環による walkTree の無限再帰を防ぐ）', () => {
    const state = stateWith([])
    expect(() => renamePath(state, '/', '/n')).toThrow(SyscallError)
  })

  // 移動先 '/' は「既存ディレクトリ（ルート）の中へ元の名前のまま移動する」分岐に
  // 合流するため、ルート直下のファイルを '/' へ移動する操作は自分自身への
  // no-op になる（データは失われない）。
  it('ルート直下のファイルを移動先 "/" へ移動すると、既存ディレクトリへのマージとして安全な no-op になる', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }])
    const state2 = renamePath(state, '/a.txt', '/')
    expect(readFile(state2, '/a.txt')).toBe('x')
  })

  it('ディレクトリを自分自身の子孫へ移動しようとすると失敗する', () => {
    const state = stateWith([
      { path: '/d', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/d/sub', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
    ])
    expect(() => renamePath(state, '/d', '/d/sub/x')).toThrow(SyscallError)
  })

  it('移動先が既存ディレクトリなら、その中へ元の名前のまま移動する', () => {
    const state = stateWith([
      { path: '/dst', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'hi' },
    ])
    const state2 = renamePath(state, '/a.txt', '/dst')
    expect(readFile(state2, '/dst/a.txt')).toBe('hi')
    expect(() => statPath(state2, '/a.txt')).toThrow(SyscallError)
  })

  it('移動先ディレクトリ内に同名の空でないディレクトリが既にあれば ENOTEMPTY で失敗する', () => {
    const state = stateWith([
      { path: '/dst', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/dst/a.txt', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/dst/a.txt/nested.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
    ])
    try {
      renamePath(state, '/a.txt', '/dst')
      throw new Error('ENOTEMPTY を期待した')
    } catch (e) {
      expect((e as SyscallError).code).toBe('ENOTEMPTY')
    }
  })

  it('シンボリックリンク経由の別名パスでは子孫チェックをすり抜けられない（fs 破壊の回帰テスト）', () => {
    const state = stateWith([
      { path: '/a', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/a/b', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/L1', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777, target: '/' },
    ])
    const beforeCount = walkTree(state.fs).size
    // '/L1/a' は文字列上は '/a/b' の祖先に見えないが、L1 は '/' を指すので
    // 実体は '/a' そのもの。これを '/a/b' の下へ移動するのは自己再帰的な操作。
    try {
      renamePath(state, '/L1/a', '/a/b')
      throw new Error('SyscallError を期待した')
    } catch (e) {
      expect((e as SyscallError).code).toBe('EACCES')
    }
    // 拒否された結果、fs のエントリ数（サブツリーの消失の有無）は変化していない
    expect(walkTree(state.fs).size).toBe(beforeCount)
  })

  it('mv はシンボリックリンク越しのディレクトリ宛先を正しく扱う（symlink 自体は置き換えない）', () => {
    const state = stateWith([
      { path: '/d', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/ld', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777, target: '/d' },
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'hi' },
    ])
    const state2 = renamePath(state, '/a.txt', '/ld')
    expect(readFile(state2, '/d/a.txt')).toBe('hi')
    expect(resolvePath(state2, '/ld', { followSymlink: false })).toMatchObject({ name: 'ld' })
    expect(statPath(state2, '/ld', { followSymlink: false }).type).toBe('symlink')
  })

  it('移動先が壊れたシンボリックリンク（リンク先が存在しない）でも、リンク自体を置き換えて成功する', () => {
    const state = stateWith([
      { path: '/f.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' },
      { path: '/bl', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777, target: '/nonexistent' },
    ])
    const state2 = renamePath(state, '/f.txt', '/bl')
    expect(statPath(state2, '/bl', { followSymlink: false }).type).not.toBe('symlink')
    expect(readFile(state2, '/bl')).toBe('x')
  })

  it('移動先が循環したシンボリックリンクでも、ELOOP にならずリンク自体を置き換えて成功する', () => {
    const state = stateWith([
      { path: '/f.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' },
      { path: '/loop', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777, target: '/loop' },
    ])
    const state2 = renamePath(state, '/f.txt', '/loop')
    expect(statPath(state2, '/loop', { followSymlink: false }).type).not.toBe('symlink')
    expect(readFile(state2, '/loop')).toBe('x')
  })
})

describe('rmdir', () => {
  it('空でないディレクトリは削除できない', () => {
    const state = stateWith([
      { path: '/d', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/d/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
    ])
    expect(() => removeDir(state, '/d')).toThrow(SyscallError)
  })
})

describe('changeDirectory', () => {
  it('通過できても対象自身に x が無ければ入れない', () => {
    // 親 / には x があるので resolvePath 自体は通るが、/locked 自身の x が無い
    const state = stateWith([{ path: '/locked', type: 'dir', uid: 1001, gid: 1001, mode: 0o644 }])
    expect(() => changeDirectory(state, '/locked')).toThrow(SyscallError)
  })

  it('x があれば cwd を更新する', () => {
    const state = stateWith([{ path: '/open', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 }])
    const state2 = changeDirectory(state, '/open')
    expect(state2.cwd).toBe('/open')
  })
})

describe('copyFile', () => {
  it('別 inode に同じ内容をコピーする', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o600, content: 'x' }])
    const state2 = copyFile(state, '/a.txt', '/b.txt')
    expect(resolvePath(state2, '/a.txt').inodeNumber).not.toBe(resolvePath(state2, '/b.txt').inodeNumber)
    expect(readFile(state2, '/b.txt')).toBe('x')
  })

  it('umask ではなくコピー元の mode をそのまま引き継ぐ', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o600, content: 'x' }])
    const state2 = copyFile(state, '/a.txt', '/b.txt')
    expect(statPath(state2, '/b.txt').mode).toBe(0o600)
  })

  it('コピー先の所有者はコピーを実行したユーザーになる', () => {
    const state = stateWith(
      [{ path: '/a.txt', type: 'file', uid: 1001, gid: 1001, mode: 0o644, content: 'x' }],
      alice,
    )
    const state2 = copyFile(state, '/a.txt', '/b.txt')
    expect(statPath(state2, '/b.txt').uid).toBe(1000)
  })

  it('コピー先が既存ディレクトリなら、その中へ元の名前のままコピーする', () => {
    const state = stateWith([
      { path: '/dst', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'hi' },
    ])
    const state2 = copyFile(state, '/a.txt', '/dst')
    expect(readFile(state2, '/dst/a.txt')).toBe('hi')
    expect(readFile(state2, '/a.txt')).toBe('hi') // コピー元は残る
  })

  it('コピー先ディレクトリ内に同名の既存ディレクトリがあれば EISDIR で失敗する', () => {
    const state = stateWith([
      { path: '/dst', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/dst/a.txt', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/dst/a.txt/nested.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
    ])
    try {
      copyFile(state, '/a.txt', '/dst')
      throw new Error('EISDIR を期待した')
    } catch (e) {
      expect((e as SyscallError).code).toBe('EISDIR')
    }
  })

  it('コピー元とコピー先が同一ファイルの場合は EINVAL で失敗する', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }])
    try {
      copyFile(state, '/a.txt', '/a.txt')
      throw new Error('SyscallError を期待した')
    } catch (e) {
      expect((e as SyscallError).code).toBe('EINVAL')
    }
  })

  it('コピー先が壊れたシンボリックリンクでも、リンク自体を置き換えて成功する', () => {
    const state = stateWith([
      { path: '/f.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' },
      { path: '/bl', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777, target: '/nonexistent' },
    ])
    const state2 = copyFile(state, '/f.txt', '/bl')
    expect(statPath(state2, '/bl', { followSymlink: false }).type).not.toBe('symlink')
    expect(readFile(state2, '/bl')).toBe('x')
    expect(readFile(state2, '/f.txt')).toBe('x') // コピー元は残る
  })
})

describe('createFile', () => {
  it('既に存在するパスへの再作成は内容を変えないが、必ず新しい参照を返す', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }])
    const state2 = createFile(state, '/a.txt')
    const state3 = createFile(state2, '/a.txt')
    expect(state2).not.toBe(state)
    expect(state3).not.toBe(state2)
    expect(readFile(state3, '/a.txt')).toBe('x')
  })
})

describe('checkExecutable', () => {
  it('実行ビットが立っているファイルは true', () => {
    const state = stateWith([{ path: '/a.sh', type: 'file', uid: 1000, gid: 1000, mode: 0o744 }])
    expect(checkExecutable(state, '/a.sh')).toBe(true)
  })

  it('実行ビットが無いファイルは false', () => {
    const state = stateWith([{ path: '/a.sh', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    expect(checkExecutable(state, '/a.sh')).toBe(false)
  })

  it('中間ディレクトリに x が無ければ false（例外にはしない）', () => {
    const state = stateWith([
      { path: '/locked', type: 'dir', uid: 1001, gid: 1001, mode: 0o644 },
      { path: '/locked/a.sh', type: 'file', uid: 1001, gid: 1001, mode: 0o755 },
    ])
    expect(checkExecutable(state, '/locked/a.sh')).toBe(false)
  })

  it('ディレクトリは changeDirectory と同じ基準で判定する', () => {
    const state = stateWith([{ path: '/d', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 }])
    expect(checkExecutable(state, '/d')).toBe(true)
  })
})

describe('symlink の作成', () => {
  it('相対パスの target はリンクの位置基準で絶対パスに変換する', () => {
    const state = stateWith([
      { path: '/a', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/a/target.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' },
    ])
    const state2 = symLink(state, 'target.txt', '/a/link')
    expect(readFile(state2, '/a/link')).toBe('x')
  })
})
