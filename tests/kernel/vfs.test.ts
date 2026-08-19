import { describe, expect, it } from 'vitest'
import {
  basename,
  buildFileSystem,
  createFileSystem,
  createInode,
  dirname,
  getInode,
  linkChild,
  lookupChild,
  normalizePath,
  pathSegments,
  unlinkChild,
  updateInode,
  walkTree,
} from '../../src/kernel/vfs'

describe('createFileSystem', () => {
  it('ルートを inode 番号 1 の空ディレクトリとして作る', () => {
    const fs = createFileSystem()
    const root = getInode(fs, 1)
    expect(root.type).toBe('dir')
    expect(root.children?.size).toBe(0)
  })
})

describe('createInode / linkChild / lookupChild', () => {
  it('ファイルを作りディレクトリに紐付けて探せる', () => {
    const fs0 = createFileSystem()
    const { fs: fs1, inodeNumber } = createInode(fs0, {
      type: 'file',
      uid: 1000,
      gid: 1000,
      mode: 0o644,
      content: 'hello',
    })
    const fs2 = linkChild(fs1, 1, 'a.txt', inodeNumber)
    expect(lookupChild(fs2, 1, 'a.txt')).toBe(inodeNumber)
    expect(lookupChild(fs2, 1, 'missing')).toBeNull()
  })

  it('同じ inode を 2 つの名前で参照できる（ハードリンク）', () => {
    const fs0 = createFileSystem()
    const { fs: fs1, inodeNumber } = createInode(fs0, {
      type: 'file',
      uid: 1000,
      gid: 1000,
      mode: 0o644,
      content: 'x',
    })
    const fs2 = linkChild(linkChild(fs1, 1, 'a', inodeNumber), 1, 'b', inodeNumber)
    expect(lookupChild(fs2, 1, 'a')).toBe(lookupChild(fs2, 1, 'b'))
  })

  it('入力の FileSystem を変更しない（純粋性）', () => {
    const fs0 = createFileSystem()
    const before = JSON.stringify([...getInode(fs0, 1).children!.entries()])
    const { fs: fs1, inodeNumber } = createInode(fs0, { type: 'file', uid: 0, gid: 0, mode: 0o644 })
    linkChild(fs1, 1, 'x', inodeNumber)
    expect(JSON.stringify([...getInode(fs0, 1).children!.entries()])).toBe(before)
    expect(getInode(fs0, 1).children?.size).toBe(0)
  })
})

describe('unlinkChild', () => {
  it('ディレクトリエントリを 1 つ消す', () => {
    const fs0 = createFileSystem()
    const { fs: fs1, inodeNumber } = createInode(fs0, { type: 'file', uid: 0, gid: 0, mode: 0o644 })
    const fs2 = linkChild(fs1, 1, 'a', inodeNumber)
    const fs3 = unlinkChild(fs2, 1, 'a')
    expect(lookupChild(fs3, 1, 'a')).toBeNull()
  })

  it('ハードリンクの片方を消してももう片方は残る', () => {
    const fs0 = createFileSystem()
    const { fs: fs1, inodeNumber } = createInode(fs0, {
      type: 'file',
      uid: 0,
      gid: 0,
      mode: 0o644,
      content: 'x',
    })
    const fs2 = linkChild(linkChild(fs1, 1, 'a', inodeNumber), 1, 'b', inodeNumber)
    const fs3 = unlinkChild(fs2, 1, 'a')
    expect(lookupChild(fs3, 1, 'a')).toBeNull()
    expect(lookupChild(fs3, 1, 'b')).toBe(inodeNumber)
    expect(getInode(fs3, inodeNumber).content).toBe('x')
  })
})

describe('updateInode', () => {
  it('mode だけを差し替えて他のフィールドを保つ', () => {
    const fs0 = createFileSystem()
    const { fs: fs1, inodeNumber } = createInode(fs0, {
      type: 'file',
      uid: 1000,
      gid: 1000,
      mode: 0o644,
      content: 'x',
    })
    const fs2 = updateInode(fs1, inodeNumber, { mode: 0o600 })
    const inode = getInode(fs2, inodeNumber)
    expect(inode.mode).toBe(0o600)
    expect(inode.content).toBe('x')
    expect(inode.uid).toBe(1000)
  })
})

describe('normalizePath', () => {
  it('絶対パスはそのまま正規化する', () => {
    expect(normalizePath('/home/alice', '/etc/passwd')).toBe('/etc/passwd')
  })

  it('相対パスは cwd と結合する', () => {
    expect(normalizePath('/home/alice', 'a.txt')).toBe('/home/alice/a.txt')
  })

  it('.. で親へ上がる', () => {
    expect(normalizePath('/home/alice/work', '../../bob')).toBe('/home/bob')
  })

  it('ルートより上へは上がらない', () => {
    expect(normalizePath('/', '../../..')).toBe('/')
  })

  it('. と連続スラッシュを吸収する', () => {
    expect(normalizePath('/home', './a//./b')).toBe('/home/a/b')
  })

  it('末尾スラッシュを取り除く', () => {
    expect(normalizePath('/', '/home/alice/')).toBe('/home/alice')
  })
})

describe('pathSegments / dirname / basename', () => {
  it('セグメントに分解する', () => {
    expect(pathSegments('/home/alice/a.txt')).toEqual(['home', 'alice', 'a.txt'])
    expect(pathSegments('/')).toEqual([])
  })

  it('dirname は親ディレクトリを返す', () => {
    expect(dirname('/home/alice/a.txt')).toBe('/home/alice')
    expect(dirname('/a.txt')).toBe('/')
  })

  it('basename は最後の要素を返す', () => {
    expect(basename('/home/alice/a.txt')).toBe('a.txt')
    expect(basename('/')).toBe('')
  })
})

describe('walkTree', () => {
  it('ルートから辿れる全パスを書き出す', () => {
    const fs0 = createFileSystem()
    const { fs: fs1, inodeNumber: dirIno } = createInode(fs0, { type: 'dir', uid: 0, gid: 0, mode: 0o755 })
    const fs2 = linkChild(fs1, 1, 'home', dirIno)
    const { fs: fs3, inodeNumber: fileIno } = createInode(fs2, {
      type: 'file',
      uid: 1000,
      gid: 1000,
      mode: 0o644,
      content: 'hi',
    })
    const fs4 = linkChild(fs3, dirIno, 'a.txt', fileIno)
    const tree = walkTree(fs4)
    expect(tree.get('/home/a.txt')).toMatchObject({ type: 'file', content: 'hi', inodeNumber: fileIno })
    expect(tree.has('/home')).toBe(true)
    expect(tree.has('/')).toBe(false) // ルート自身はパスとして書き出さない
  })

  it('どこからも参照されない孤立 inode は現れない', () => {
    const fs0 = createFileSystem()
    const { fs: fs1, inodeNumber } = createInode(fs0, { type: 'file', uid: 0, gid: 0, mode: 0o644 })
    // fs1 には作っただけでリンクしていないので walkTree には出ない
    void inodeNumber
    expect(walkTree(fs1).size).toBe(0)
  })
})

describe('buildFileSystem', () => {
  it('フラットなエントリ列から木を組み立てる', () => {
    const fs = buildFileSystem([
      { path: '/home', type: 'dir', uid: 0, gid: 0, mode: 0o755 },
      { path: '/home/alice', type: 'dir', uid: 1000, gid: 1000, mode: 0o700 },
      { path: '/home/alice/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' },
    ])
    const tree = walkTree(fs)
    expect(tree.get('/home/alice/a.txt')?.content).toBe('x')
  })

  it('親ディレクトリが明示されていないと例外を投げる', () => {
    expect(() =>
      buildFileSystem([{ path: '/home/alice/a.txt', type: 'file', uid: 0, gid: 0, mode: 0o644 }]),
    ).toThrow(/親ディレクトリ/)
  })

  it('エントリの順序に依存しない（親を後で書いても通る、ただし依存解決はしない前提を明記）', () => {
    // 設計上は「親が先」を要求する。この確認は例外パスの一貫性だけを見る
    expect(() =>
      buildFileSystem([
        { path: '/a/b.txt', type: 'file', uid: 0, gid: 0, mode: 0o644 },
        { path: '/a', type: 'dir', uid: 0, gid: 0, mode: 0o755 },
      ]),
    ).toThrow(/親ディレクトリ/)
  })
})
