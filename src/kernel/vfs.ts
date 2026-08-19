import type { FileSystem, Inode, SnapshotEntry, WalkEntry } from './types'

type NewInode = Omit<Inode, 'children'> & { children?: Map<string, number> }

export function createFileSystem(): FileSystem {
  const root: Inode = { type: 'dir', uid: 0, gid: 0, mode: 0o755, children: new Map() }
  return { inodes: new Map([[1, root]]), nextInodeNumber: 2 }
}

export function getInode(fs: FileSystem, inodeNumber: number): Inode {
  const inode = fs.inodes.get(inodeNumber)
  if (inode === undefined) throw new Error(`inode ${inodeNumber} が存在しない`)
  return inode
}

export function lookupChild(fs: FileSystem, dirInodeNumber: number, name: string): number | null {
  const dir = getInode(fs, dirInodeNumber)
  if (dir.type !== 'dir' || dir.children === undefined) return null
  return dir.children.get(name) ?? null
}

export function createInode(fs: FileSystem, inode: NewInode): { fs: FileSystem; inodeNumber: number } {
  const inodeNumber = fs.nextInodeNumber
  const inodes = new Map(fs.inodes)
  inodes.set(inodeNumber, {
    ...inode,
    children: inode.type === 'dir' ? (inode.children ?? new Map()) : undefined,
  })
  return { fs: { inodes, nextInodeNumber: inodeNumber + 1 }, inodeNumber }
}

export function linkChild(
  fs: FileSystem,
  dirInodeNumber: number,
  name: string,
  childInodeNumber: number,
): FileSystem {
  const dir = getInode(fs, dirInodeNumber)
  if (dir.type !== 'dir') throw new Error('ディレクトリではない')
  const children = new Map(dir.children)
  children.set(name, childInodeNumber)
  const inodes = new Map(fs.inodes)
  inodes.set(dirInodeNumber, { ...dir, children })
  return { inodes, nextInodeNumber: fs.nextInodeNumber }
}

export function unlinkChild(fs: FileSystem, dirInodeNumber: number, name: string): FileSystem {
  const dir = getInode(fs, dirInodeNumber)
  if (dir.type !== 'dir') throw new Error('ディレクトリではない')
  const children = new Map(dir.children)
  children.delete(name)
  const inodes = new Map(fs.inodes)
  inodes.set(dirInodeNumber, { ...dir, children })
  return { inodes, nextInodeNumber: fs.nextInodeNumber }
}

export function updateInode(fs: FileSystem, inodeNumber: number, patch: Partial<Inode>): FileSystem {
  const inode = getInode(fs, inodeNumber)
  const inodes = new Map(fs.inodes)
  inodes.set(inodeNumber, { ...inode, ...patch })
  return { inodes, nextInodeNumber: fs.nextInodeNumber }
}

export function pathSegments(path: string): string[] {
  return path.split('/').filter((s) => s.length > 0)
}

export function normalizePath(cwd: string, path: string): string {
  const base = path.startsWith('/') ? path : `${cwd}/${path}`
  const stack: string[] = []
  for (const seg of pathSegments(base)) {
    if (seg === '.') continue
    if (seg === '..') {
      stack.pop()
      continue
    }
    stack.push(seg)
  }
  return '/' + stack.join('/')
}

export function dirname(path: string): string {
  const segs = pathSegments(path)
  segs.pop()
  return '/' + segs.join('/')
}

export function basename(path: string): string {
  const segs = pathSegments(path)
  return segs[segs.length - 1] ?? ''
}

/** ルート（inode 1）から辿れる全パスを書き出す。ルート自身は含まない */
export function walkTree(fs: FileSystem): Map<string, WalkEntry> {
  const out = new Map<string, WalkEntry>()
  function visit(inodeNumber: number, path: string): void {
    const inode = getInode(fs, inodeNumber)
    if (path !== '') {
      out.set(path, {
        inodeNumber,
        type: inode.type,
        uid: inode.uid,
        gid: inode.gid,
        mode: inode.mode,
        content: inode.content,
        target: inode.target,
      })
    }
    if (inode.type === 'dir' && inode.children !== undefined) {
      for (const [name, childNumber] of inode.children) {
        visit(childNumber, `${path}/${name}`)
      }
    }
  }
  visit(1, '')
  return out
}

/**
 * フラットなエントリ列から木を組み立てる。親ディレクトリは
 * 子より前に列挙されていなければならない（依存解決はしない）。
 * ステージ作者が意図しない既定値を持つ中間ディレクトリを
 * 生まないよう、あえて自動生成しない。
 */
export function buildFileSystem(entries: SnapshotEntry[]): FileSystem {
  let fs = createFileSystem()
  const inodeNumberOf = new Map<string, number>([['/', 1]])

  for (const entry of entries) {
    const parentPath = dirname(entry.path)
    const parentInodeNumber = inodeNumberOf.get(parentPath)
    if (parentInodeNumber === undefined) {
      throw new Error(`親ディレクトリが見つからない: ${entry.path} の親 ${parentPath}`)
    }
    const created = createInode(fs, {
      type: entry.type,
      uid: entry.uid,
      gid: entry.gid,
      mode: entry.mode,
      content: entry.content,
      target: entry.target,
    })
    fs = linkChild(created.fs, parentInodeNumber, basename(entry.path), created.inodeNumber)
    inodeNumberOf.set(entry.path, created.inodeNumber)
  }
  return fs
}
