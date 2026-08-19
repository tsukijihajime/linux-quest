import type { Inode, User } from './types'

type Bits = { read: boolean; write: boolean; execute: boolean }

function bitsFor(inode: Inode, user: User): Bits {
  let shift: number
  if (user.uid === inode.uid) {
    shift = 6 // 所有者ビット (rwx------)
  } else if (user.gid === inode.gid || user.groups.includes(inode.gid)) {
    shift = 3 // グループビット (---rwx---)
  } else {
    shift = 0 // その他ビット (------rwx)
  }
  const masked = (inode.mode >> shift) & 0o7
  return { read: (masked & 0o4) !== 0, write: (masked & 0o2) !== 0, execute: (masked & 0o1) !== 0 }
}

export function canRead(user: User, inode: Inode): boolean {
  if (user.uid === 0) return true
  return bitsFor(inode, user).read
}

export function canWrite(user: User, inode: Inode): boolean {
  if (user.uid === 0) return true
  return bitsFor(inode, user).write
}

export function canExecute(user: User, inode: Inode): boolean {
  if (user.uid === 0) {
    // root はディレクトリの通過は常に許可されるが、ファイルの実行は
    // どこかの実行ビットが立っていなければ許可されない（実 Unix の挙動）。
    if (inode.type === 'dir') return true
    return (inode.mode & 0o111) !== 0
  }
  return bitsFor(inode, user).execute
}

/**
 * 親ディレクトリの書き込み権と通過権だけを見る基礎規則。
 * sticky bit による上書きは syscall.ts 側で追加適用する。
 */
export function canDeleteEntry(user: User, dirInode: Inode): boolean {
  return canWrite(user, dirInode) && canExecute(user, dirInode)
}
