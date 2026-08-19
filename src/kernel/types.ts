export type Uid = number
export type Gid = number

export type User = { name: string; uid: Uid; gid: Gid; groups: Gid[] }

/** 12 bit: setuid(0o4000) setgid(0o2000) sticky(0o1000) + rwxrwxrwx */
export type Mode = number

export type InodeType = 'file' | 'dir' | 'symlink'

export type Inode = {
  type: InodeType
  uid: Uid
  gid: Gid
  mode: Mode
  content?: string // file のみ
  target?: string // symlink のみ。絶対パスとして解釈する
  children?: Map<string, number> // dir のみ。名前 → inode 番号
}

export type FileSystem = {
  inodes: Map<number, Inode>
  nextInodeNumber: number
}

export type KernelState = {
  fs: FileSystem
  cwd: string
  users: User[]
  currentUser: Uid
  umask: Mode // 新規作成物の mode から引く値。既定は 0o022
}

export type Permission = 'read' | 'write' | 'execute' | 'delete'

export class SyscallError extends Error {
  constructor(
    public code: 'ENOENT' | 'EACCES' | 'EEXIST' | 'ENOTDIR' | 'EISDIR' | 'ELOOP' | 'ENOTEMPTY' | 'EINVAL',
    message: string,
  ) {
    super(message)
  }
}

export type Redirect = { kind: 'overwrite' | 'append'; path: string }

export type SimpleCommand = { name: string; args: string[]; redirect: Redirect | null }

export type Pipeline = SimpleCommand[]

export type CommandResult = { stdout: string; stderr: string; exitCode: number }

export type CommandFn = (state: KernelState, args: string[], stdin: string) => {
  state: KernelState
  result: CommandResult
}

/** walkTree が返す 1 エントリ分の情報。ゴール判定・stat・ls が共通で使う語彙 */
export type WalkEntry = {
  inodeNumber: number
  type: InodeType
  uid: Uid
  gid: Gid
  mode: Mode
  content?: string
  target?: string
}

/** ステージの初期 FS や fs ゴールを表す、パス付きの 1 エントリ */
export type SnapshotEntry = {
  path: string
  type: InodeType
  uid: Uid
  gid: Gid
  mode: Mode
  content?: string
  target?: string
}
