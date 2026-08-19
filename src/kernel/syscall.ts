import { canDeleteEntry, canExecute, canRead, canWrite } from './perm'
import type { FileSystem, KernelState, Mode, Uid, User, WalkEntry } from './types'
import { SyscallError } from './types'
import { createInode, dirname, getInode, linkChild, lookupChild, normalizePath, unlinkChild, updateInode } from './vfs'

const MAX_SYMLINK_DEPTH = 40

export type ResolvedPath = { inodeNumber: number; parentInodeNumber: number; name: string }

export function currentUserOf(state: KernelState): User {
  const user = state.users.find((u) => u.uid === state.currentUser)
  if (user === undefined) throw new Error(`currentUser ${state.currentUser} に対応する User が無い`)
  return user
}

export function resolvePath(
  state: KernelState,
  rawPath: string,
  options: { followSymlink?: boolean } = {},
): ResolvedPath {
  return resolveInternal(state, rawPath, options.followSymlink ?? false, 0)
}

function resolveInternal(
  state: KernelState,
  rawPath: string,
  followSymlink: boolean,
  depth: number,
): ResolvedPath {
  const path = normalizePath(state.cwd, rawPath)
  const segments = path.split('/').filter((s) => s.length > 0)
  const user = currentUserOf(state)
  if (segments.length === 0) {
    // ルート自身が対象のケース（例: listDir('/')、statPath('/')）。
    // ルートの「親」は概念上ルート自身とする。
    return { inodeNumber: 1, parentInodeNumber: 1, name: '' }
  }

  let dirInodeNumber = 1
  for (let i = 0; i < segments.length - 1; i += 1) {
    dirInodeNumber = stepInto(state, dirInodeNumber, segments[i], user, depth)
  }

  const name = segments[segments.length - 1]
  const dirInode = getInode(state.fs, dirInodeNumber)
  if (dirInode.type !== 'dir') throw new SyscallError('ENOTDIR', `${name} の親がディレクトリではない`)
  if (!canExecute(user, dirInode)) {
    throw new SyscallError('ENOENT', `${path}: そのようなファイルやディレクトリはない`)
  }

  const rawChildNumber = lookupChild(state.fs, dirInodeNumber, name)
  if (rawChildNumber === null) return { inodeNumber: -1, parentInodeNumber: dirInodeNumber, name }
  if (!followSymlink) return { inodeNumber: rawChildNumber, parentInodeNumber: dirInodeNumber, name }

  return { inodeNumber: followSymlink_(state, rawChildNumber, depth), parentInodeNumber: dirInodeNumber, name }
}

function stepInto(state: KernelState, dirInodeNumber: number, name: string, user: User, depth: number): number {
  const dirInode = getInode(state.fs, dirInodeNumber)
  if (dirInode.type !== 'dir') throw new SyscallError('ENOTDIR', `${name} の親がディレクトリではない`)
  if (!canExecute(user, dirInode)) throw new SyscallError('ENOENT', 'そのようなファイルやディレクトリはない')
  const childNumber = lookupChild(state.fs, dirInodeNumber, name)
  if (childNumber === null) throw new SyscallError('ENOENT', 'そのようなファイルやディレクトリはない')
  const resolved = followSymlink_(state, childNumber, depth)
  if (getInode(state.fs, resolved).type !== 'dir') {
    throw new SyscallError('ENOTDIR', `${name} はディレクトリではない`)
  }
  return resolved
}

/** symlink 名を _ で分けるのは組み込みの Function.name 等と衝突しないため */
function followSymlink_(state: KernelState, inodeNumber: number, depth: number): number {
  const inode = getInode(state.fs, inodeNumber)
  if (inode.type !== 'symlink') return inodeNumber
  if (depth >= MAX_SYMLINK_DEPTH) throw new SyscallError('ELOOP', 'symlink が循環している')
  const resolved = resolveInternal(state, inode.target ?? '/', true, depth + 1)
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', 'symlink の参照先が無い')
  return resolved.inodeNumber
}

function applyUmask(base: Mode, state: KernelState): Mode {
  return base & ~state.umask
}

function canDeleteWithSticky(user: User, dirInode: ReturnType<typeof getInode>, targetInode: ReturnType<typeof getInode>): boolean {
  if (!canDeleteEntry(user, dirInode)) return false
  const sticky = (dirInode.mode & 0o1000) !== 0
  if (!sticky) return true
  return user.uid === 0 || user.uid === targetInode.uid
}

export function readFile(state: KernelState, path: string): string {
  const resolved = resolvePath(state, path, { followSymlink: true })
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなファイルはない`)
  const inode = getInode(state.fs, resolved.inodeNumber)
  if (inode.type !== 'file') throw new SyscallError('EISDIR', `${path} はファイルではない`)
  if (!canRead(currentUserOf(state), inode)) throw new SyscallError('EACCES', `${path}: 読み取り権限が無い`)
  return inode.content ?? ''
}

export function writeFile(
  state: KernelState,
  path: string,
  content: string,
  redirectMode: 'overwrite' | 'append',
): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: true })
  const user = currentUserOf(state)
  if (resolved.inodeNumber === -1) {
    const parentInode = getInode(state.fs, resolved.parentInodeNumber)
    if (!canWrite(user, parentInode)) throw new SyscallError('EACCES', `${path}: 作成できない`)
    const created = createInode(state.fs, {
      type: 'file',
      uid: user.uid,
      gid: user.gid,
      mode: applyUmask(0o666, state),
      content,
    })
    const fs = linkChild(created.fs, resolved.parentInodeNumber, resolved.name, created.inodeNumber)
    return { ...state, fs }
  }
  const inode = getInode(state.fs, resolved.inodeNumber)
  if (inode.type !== 'file') throw new SyscallError('EISDIR', `${path} はファイルではない`)
  if (!canWrite(user, inode)) throw new SyscallError('EACCES', `${path}: 書き込み権限が無い`)
  const nextContent = redirectMode === 'append' ? (inode.content ?? '') + content : content
  const fs = updateInode(state.fs, resolved.inodeNumber, { content: nextContent })
  return { ...state, fs }
}

export function createFile(state: KernelState, path: string): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: true })
  // 既に存在する場合は内容を変えないが、必ず新しい参照を返す
  // （入力の state をそのまま返すと呼び出し側が「変更なし」と参照比較で
  // 誤判定しうるため。純粋関数は常に新しいオブジェクトを返す規約）
  if (resolved.inodeNumber !== -1) return { ...state }
  const user = currentUserOf(state)
  const parentInode = getInode(state.fs, resolved.parentInodeNumber)
  if (!canWrite(user, parentInode)) throw new SyscallError('EACCES', `${path}: 作成できない`)
  const created = createInode(state.fs, {
    type: 'file',
    uid: user.uid,
    gid: user.gid,
    mode: applyUmask(0o666, state),
    content: '',
  })
  const fs = linkChild(created.fs, resolved.parentInodeNumber, resolved.name, created.inodeNumber)
  return { ...state, fs }
}

export function makeDir(state: KernelState, path: string): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: true })
  if (resolved.inodeNumber !== -1) throw new SyscallError('EEXIST', `${path}: 既に存在する`)
  const user = currentUserOf(state)
  const parentInode = getInode(state.fs, resolved.parentInodeNumber)
  if (!canWrite(user, parentInode)) throw new SyscallError('EACCES', `${path}: 作成できない`)
  const created = createInode(state.fs, {
    type: 'dir',
    uid: user.uid,
    gid: user.gid,
    mode: applyUmask(0o777, state),
  })
  const fs = linkChild(created.fs, resolved.parentInodeNumber, resolved.name, created.inodeNumber)
  return { ...state, fs }
}

export function removeFile(state: KernelState, path: string): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: false })
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなファイルはない`)
  const targetInode = getInode(state.fs, resolved.inodeNumber)
  if (targetInode.type === 'dir') throw new SyscallError('EISDIR', `${path} はディレクトリである`)
  const dirInode = getInode(state.fs, resolved.parentInodeNumber)
  const user = currentUserOf(state)
  if (!canDeleteWithSticky(user, dirInode, targetInode)) throw new SyscallError('EACCES', `${path}: 削除できない`)
  const fs = unlinkChild(state.fs, resolved.parentInodeNumber, resolved.name)
  return { ...state, fs }
}

export function removeDir(state: KernelState, path: string): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: false })
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなディレクトリはない`)
  if (resolved.inodeNumber === 1) throw new SyscallError('EACCES', 'ルートは削除できない')
  const targetInode = getInode(state.fs, resolved.inodeNumber)
  if (targetInode.type !== 'dir') throw new SyscallError('ENOTDIR', `${path} はディレクトリではない`)
  if ((targetInode.children?.size ?? 0) > 0) throw new SyscallError('ENOTEMPTY', `${path} は空でない`)
  const dirInode = getInode(state.fs, resolved.parentInodeNumber)
  const user = currentUserOf(state)
  if (!canDeleteWithSticky(user, dirInode, targetInode)) throw new SyscallError('EACCES', `${path}: 削除できない`)
  const fs = unlinkChild(state.fs, resolved.parentInodeNumber, resolved.name)
  return { ...state, fs }
}

/**
 * ancestorInodeNumber 自身、またはその配下（子・孫…）に candidateInodeNumber が
 * 含まれるかを判定する。renamePath の「移動元を移動先の祖先にできない」ガードで使う。
 *
 * これを「正規化した絶対パス文字列の前方一致」で行うと、シンボリックリンク経由の
 * 別名パスで抜け穴ができる。例えば `/L1 -> /` のとき、`/L1/a` は文字列上
 * `/a` の祖先関係が見えないが、実体の inode は `/a` と同じであり、
 * `renamePath('/L1/a', '/a/b')` は実質「`/a` を `/a/b` の下へ移動」という
 * 自己再帰的な移動になり、サブツリー全体がルートから切り離されて消失する
 * （ファズテストで実際に確認された）。inode 番号は経由したパス文字列に
 * 依存しない canonical な識別子なので、この抜け穴が生じない。
 */
function isDescendantInode(fs: FileSystem, ancestorInodeNumber: number, candidateInodeNumber: number): boolean {
  if (ancestorInodeNumber === candidateInodeNumber) return true
  const inode = getInode(fs, ancestorInodeNumber)
  if (inode.type !== 'dir' || inode.children === undefined) return false
  for (const childNumber of inode.children.values()) {
    if (isDescendantInode(fs, childNumber, candidateInodeNumber)) return true
  }
  return false
}

/**
 * mv/cp の宛先が「シンボリックリンク越しも含めて既存ディレクトリか」を判定する。
 * 壊れたシンボリックリンク（`symLink` は作成時にリンク先の存在を検証しないため
 * 作れてしまう）や循環したシンボリックリンクを `followSymlink: true` で解決
 * しようとすると `resolvePath` は ENOENT/ELOOP を投げるが、mv/cp の視点では
 * それは単に「既存ディレクトリではない（＝リンク自体を置き換える通常の
 * 移動/コピー先として扱ってよい）」というだけなので、ここで例外を握りつぶす。
 */
function isExistingDir(state: KernelState, path: string): boolean {
  try {
    const probe = resolvePath(state, path, { followSymlink: true })
    return probe.inodeNumber !== -1 && getInode(state.fs, probe.inodeNumber).type === 'dir'
  } catch {
    return false
  }
}

/**
 * mv 相当。移動先がシンボリックリンク越しも含めて既存ディレクトリの場合は
 * 「その中へ元の名前のまま移動する」（実 mv の挙動: `mv file dir/` は
 * `dir/file` になる。ディレクトリを別ディレクトリで上書きするのではない）。
 * この「宛先がディレクトリか」の判定はシンボリックリンクを辿って行う
 * （実 mv も `mv file symlink-to-dir` を「symlink の指す先の中へ移動」として扱う）。
 * ただし最終的な移動先そのもの（衝突チェック対象）はシンボリックリンクを
 * 辿らずに解決する — 既存のシンボリックリンクへ `mv` した場合、リンク先ではなく
 * リンク自体を置き換えるのが実 mv の挙動のため。
 *
 * ルート自体を移動元にすることは禁止する。過去に `resolvePath('/')` が
 * `{inodeNumber:1, parentInodeNumber:1, name:''}` を返すよう修正された結果、
 * ガード無しでは `renamePath('/', '/n')` が「ルートを自分自身の子として
 * unlink→link」してしまい、fs に循環構造ができて walkTree が
 * スタックオーバーフローする。
 *
 * 移動元が移動先の祖先になる場合（例: `/d` を `/d/sub` の下へ）は
 * `isDescendantInode` で拒否する。移動先が移動元と同一の inode に解決される
 * 場合（同一パス、またはハードリンクで同じ実体を指す別名）は POSIX の
 * rename(2) と同様に何もしない（無変更で返す）。
 */
export function renamePath(state: KernelState, oldPath: string, newPath: string): KernelState {
  const src = resolvePath(state, oldPath, { followSymlink: false })
  if (src.inodeNumber === -1) throw new SyscallError('ENOENT', `${oldPath}: そのようなファイルはない`)
  if (src.inodeNumber === 1) throw new SyscallError('EACCES', 'ルートは移動できない')

  const user = currentUserOf(state)
  const srcDirInode = getInode(state.fs, src.parentInodeNumber)
  const srcInode = getInode(state.fs, src.inodeNumber)
  if (!canDeleteWithSticky(user, srcDirInode, srcInode)) throw new SyscallError('EACCES', `${oldPath}: 移動できない`)

  // 移動先がシンボリックリンク越しも含めて既存ディレクトリなら、その中へ同じ名前で移動する
  let effectiveNewPath = newPath
  if (isExistingDir(state, newPath)) {
    effectiveNewPath = `${normalizePath(state.cwd, newPath)}/${src.name}`
  }

  const dst = resolvePath(state, effectiveNewPath, { followSymlink: false })

  if (isDescendantInode(state.fs, src.inodeNumber, dst.parentInodeNumber)) {
    throw new SyscallError('EACCES', `${newPath}: 自分自身の中には移動できない`)
  }
  if (dst.inodeNumber === src.inodeNumber) return { ...state }

  const dstDirInode = getInode(state.fs, dst.parentInodeNumber)
  if (!canWrite(user, dstDirInode)) throw new SyscallError('EACCES', `${newPath}: 作成できない`)

  if (dst.inodeNumber !== -1) {
    const existingInode = getInode(state.fs, dst.inodeNumber)
    if (existingInode.type === 'dir' && (existingInode.children?.size ?? 0) > 0) {
      throw new SyscallError('ENOTEMPTY', `${newPath} は空でない`)
    }
  }

  let fs = state.fs
  if (dst.inodeNumber !== -1) fs = unlinkChild(fs, dst.parentInodeNumber, dst.name)
  fs = unlinkChild(fs, src.parentInodeNumber, src.name)
  fs = linkChild(fs, dst.parentInodeNumber, dst.name, src.inodeNumber)
  return { ...state, fs }
}

/**
 * cp 用。新しい inode を作って内容をコピーする（ハードリンクにはしない）。
 * mode は umask を適用せず、コピー元の mode をそのまま引き継ぐ
 * （実 Unix の cp と同じ挙動。新規作成一般の umask 規則とは別扱いになる点に注意）。
 * 所有者はコピーを実行した現在のユーザーになる。
 *
 * 移動先がシンボリックリンク越しも含めて既存ディレクトリの場合は renamePath と
 * 同様、その中へ元の名前でコピーする（`cp file dir/` → `dir/file`）。
 * コピー先が（合成後も含めて）既存のディレクトリになる場合は EISDIR で拒否し、
 * 無条件 unlink による中身破壊を防ぐ。コピー元とコピー先が同一の inode に
 * 解決される場合（自分自身へのコピー）は実 cp と同様にエラーにする。
 * copyFile は常に新しい inode を作るだけで既存の inode を書き換えないため、
 * renamePath と違いディレクトリを自身の子孫へ「コピー」して破壊する経路は
 * 存在しない（そもそも srcInode.type === 'dir' は EISDIR で拒否済み）。
 */
export function copyFile(state: KernelState, srcPath: string, dstPath: string): KernelState {
  const src = resolvePath(state, srcPath, { followSymlink: true })
  if (src.inodeNumber === -1) throw new SyscallError('ENOENT', `${srcPath}: そのようなファイルはない`)
  const srcInode = getInode(state.fs, src.inodeNumber)
  if (srcInode.type === 'dir') throw new SyscallError('EISDIR', `${srcPath} はディレクトリである`)
  const user = currentUserOf(state)
  if (!canRead(user, srcInode)) throw new SyscallError('EACCES', `${srcPath}: 読み取り権限が無い`)

  let effectiveDstPath = dstPath
  if (isExistingDir(state, dstPath)) {
    effectiveDstPath = `${normalizePath(state.cwd, dstPath)}/${src.name}`
  }

  // followSymlink:true で inodeNumber を解決するのは、直後の自己コピー判定
  // （symlink 経由で自分自身を指している場合の EINVAL）と、symlink がディレクトリを
  // 指している場合の EISDIR 判定のためだけである。parentInodeNumber/name は
  // 常にこのパスの最終セグメント（symlink 自身の位置）を指すため、実際の
  // unlink/link は常にリンク自体を置き換える対象になる（リンク先には書き込まない）。
  // 壊れた/循環したリンクで resolvePath が例外を投げる場合は、isExistingDir と
  // 同じ理由でリンク自体を置き換える通常のコピー先として扱う
  let dst: ResolvedPath
  try {
    dst = resolvePath(state, effectiveDstPath, { followSymlink: true })
  } catch {
    dst = resolvePath(state, effectiveDstPath, { followSymlink: false })
  }
  if (dst.inodeNumber === src.inodeNumber) {
    throw new SyscallError('EINVAL', `${effectiveDstPath} と ${srcPath} は同一のファイルである`)
  }
  const dstDirInode = getInode(state.fs, dst.parentInodeNumber)
  if (!canWrite(user, dstDirInode)) throw new SyscallError('EACCES', `${effectiveDstPath}: 作成できない`)

  if (dst.inodeNumber !== -1 && getInode(state.fs, dst.inodeNumber).type === 'dir') {
    throw new SyscallError('EISDIR', `${effectiveDstPath} はディレクトリである`)
  }

  const created = createInode(state.fs, {
    type: 'file',
    uid: user.uid,
    gid: user.gid,
    mode: srcInode.mode,
    content: srcInode.content,
  })
  let fs = created.fs
  if (dst.inodeNumber !== -1) fs = unlinkChild(fs, dst.parentInodeNumber, dst.name)
  fs = linkChild(fs, dst.parentInodeNumber, dst.name, created.inodeNumber)
  return { ...state, fs }
}

export function hardLink(state: KernelState, targetPath: string, linkPath: string): KernelState {
  const target = resolvePath(state, targetPath, { followSymlink: true })
  if (target.inodeNumber === -1) throw new SyscallError('ENOENT', `${targetPath}: そのようなファイルはない`)
  if (getInode(state.fs, target.inodeNumber).type === 'dir') {
    throw new SyscallError('EISDIR', 'ディレクトリはハードリンクできない')
  }
  const link = resolvePath(state, linkPath, { followSymlink: false })
  if (link.inodeNumber !== -1) throw new SyscallError('EEXIST', `${linkPath}: 既に存在する`)
  const user = currentUserOf(state)
  const linkDirInode = getInode(state.fs, link.parentInodeNumber)
  if (!canWrite(user, linkDirInode)) throw new SyscallError('EACCES', `${linkPath}: 作成できない`)
  const fs = linkChild(state.fs, link.parentInodeNumber, link.name, target.inodeNumber)
  return { ...state, fs }
}

export function symLink(state: KernelState, targetPath: string, linkPath: string): KernelState {
  const link = resolvePath(state, linkPath, { followSymlink: false })
  if (link.inodeNumber !== -1) throw new SyscallError('EEXIST', `${linkPath}: 既に存在する`)
  const user = currentUserOf(state)
  const linkDirInode = getInode(state.fs, link.parentInodeNumber)
  if (!canWrite(user, linkDirInode)) throw new SyscallError('EACCES', `${linkPath}: 作成できない`)
  const absoluteLinkPath = normalizePath(state.cwd, linkPath)
  const absoluteTarget = targetPath.startsWith('/')
    ? targetPath
    : normalizePath(dirname(absoluteLinkPath), targetPath)
  const created = createInode(state.fs, {
    type: 'symlink',
    uid: user.uid,
    gid: user.gid,
    mode: 0o777,
    target: absoluteTarget,
  })
  const fs = linkChild(created.fs, link.parentInodeNumber, link.name, created.inodeNumber)
  return { ...state, fs }
}

export function statPath(
  state: KernelState,
  path: string,
  options: { followSymlink?: boolean } = { followSymlink: true },
): WalkEntry {
  const resolved = resolvePath(state, path, options)
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなファイルはない`)
  const inode = getInode(state.fs, resolved.inodeNumber)
  return {
    inodeNumber: resolved.inodeNumber,
    type: inode.type,
    uid: inode.uid,
    gid: inode.gid,
    mode: inode.mode,
    content: inode.content,
    target: inode.target,
  }
}

export function changeMode(state: KernelState, path: string, mode: number): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: true })
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなファイルはない`)
  const inode = getInode(state.fs, resolved.inodeNumber)
  const user = currentUserOf(state)
  if (user.uid !== 0 && user.uid !== inode.uid) {
    throw new SyscallError('EACCES', `${path}: 所有者でなければ変更できない`)
  }
  const fs = updateInode(state.fs, resolved.inodeNumber, { mode })
  return { ...state, fs }
}

export function changeGroup(state: KernelState, path: string, gid: number): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: true })
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなファイルはない`)
  const inode = getInode(state.fs, resolved.inodeNumber)
  const user = currentUserOf(state)
  if (user.uid !== 0) {
    if (user.uid !== inode.uid) throw new SyscallError('EACCES', `${path}: 所有者でなければ変更できない`)
    if (!(user.gid === gid || user.groups.includes(gid))) {
      throw new SyscallError('EACCES', '所属していないグループには変更できない')
    }
  }
  const fs = updateInode(state.fs, resolved.inodeNumber, { gid })
  return { ...state, fs }
}

export function changeOwner(state: KernelState, path: string, uid: Uid): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: true })
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなファイルはない`)
  const user = currentUserOf(state)
  if (user.uid !== 0) throw new SyscallError('EACCES', '所有者の変更は root のみ行える')
  const fs = updateInode(state.fs, resolved.inodeNumber, { uid })
  return { ...state, fs }
}

export function listDir(state: KernelState, path: string): Array<{ name: string; entry: WalkEntry }> {
  const resolved = resolvePath(state, path, { followSymlink: true })
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなディレクトリはない`)
  const dirInode = getInode(state.fs, resolved.inodeNumber)
  if (dirInode.type !== 'dir') throw new SyscallError('ENOTDIR', `${path} はディレクトリではない`)
  const user = currentUserOf(state)
  if (!canRead(user, dirInode)) throw new SyscallError('EACCES', `${path}: 読み取り権限が無い`)
  const out: Array<{ name: string; entry: WalkEntry }> = []
  for (const [name, childNumber] of dirInode.children ?? []) {
    const child = getInode(state.fs, childNumber)
    out.push({
      name,
      entry: {
        inodeNumber: childNumber,
        type: child.type,
        uid: child.uid,
        gid: child.gid,
        mode: child.mode,
        content: child.content,
        target: child.target,
      },
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * cd 専用。resolvePath は「対象を格納しているディレクトリ」の x しか見ないため、
 * ここでは対象ディレクトリ自身の x（＝そこへ入れるか）を追加でチェックする。
 * 「名前を知っていれば通れる」中間ディレクトリの規則と、「実際にそこへ移動できるか」は
 * 別の問いである。
 */
export function changeDirectory(state: KernelState, path: string): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: true })
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなディレクトリはない`)
  const inode = getInode(state.fs, resolved.inodeNumber)
  if (inode.type !== 'dir') throw new SyscallError('ENOTDIR', `${path} はディレクトリではない`)
  const user = currentUserOf(state)
  if (!canExecute(user, inode)) throw new SyscallError('EACCES', `${path}: 入れない`)
  return { ...state, cwd: normalizePath(state.cwd, path) }
}

/**
 * ability ゴール専用。「実行できるか」を検証する。プロセスを起動しないため、
 * ディレクトリなら「入れるか」（changeDirectory と同じ判定）、ファイルなら
 * 実行ビットが正しいアクセスクラスで立っているかを見る。例外を投げず
 * 真偽値を返す（呼び出し元の game 層が can/cannot の両方を試すため）。
 */
export function checkExecutable(state: KernelState, path: string): boolean {
  try {
    const resolved = resolvePath(state, path, { followSymlink: true })
    if (resolved.inodeNumber === -1) return false
    const inode = getInode(state.fs, resolved.inodeNumber)
    return canExecute(currentUserOf(state), inode)
  } catch {
    return false
  }
}
