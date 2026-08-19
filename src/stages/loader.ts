import { buildFileSystem } from '../kernel/vfs'
import { parseSolution } from '../kernel/parseSolution'
import type { KernelState, Permission, SnapshotEntry, User } from '../kernel/types'
import type { AbilityCheck, Goal, InvalidStage, LoadedStage } from './types'

const PERMISSIONS: Permission[] = ['read', 'write', 'execute', 'delete']
const INODE_TYPES = ['file', 'dir', 'symlink']

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string')
}

function isPermissionArray(v: unknown): v is Permission[] {
  return Array.isArray(v) && v.every((x) => PERMISSIONS.includes(x as Permission))
}

function isUser(v: unknown): v is User {
  return (
    isRecord(v) &&
    typeof v.name === 'string' &&
    typeof v.uid === 'number' &&
    typeof v.gid === 'number' &&
    Array.isArray(v.groups) &&
    v.groups.every((g) => typeof g === 'number')
  )
}

function isSnapshotEntry(v: unknown): v is SnapshotEntry {
  if (!isRecord(v)) return false
  if (typeof v.path !== 'string') return false
  if (!INODE_TYPES.includes(v.type as string)) return false
  if (typeof v.uid !== 'number' || typeof v.gid !== 'number' || typeof v.mode !== 'number') return false
  if (v.content !== undefined && typeof v.content !== 'string') return false
  // target は symlink のみが持つ意味のあるフィールド（types.ts にコメントの
  // 形でしか強制されていない）。ここで弾いておかないと、target の無い
  // symlink が buildFileSystem を素通りし、syscall.ts の followSymlink_
  // にある `inode.target ?? '/'` というフォールバックにより「黙ってルートを
  // 指す symlink」という気づきにくい誤動作になる。ローダーの責務は
  // まさにこの種の不正なデータを名前付きの理由で弾くことなので、ここで
  // 検証する。
  if (v.type === 'symlink') {
    if (typeof v.target !== 'string') return false
  } else if (v.target !== undefined && typeof v.target !== 'string') {
    return false
  }
  return true
}

function validateGoal(raw: unknown, userNames: Set<string>): Goal | string {
  if (!isRecord(raw)) return 'goal がオブジェクトでない'
  if (raw.type === 'fs') {
    if (!Array.isArray(raw.expected) || !raw.expected.every(isSnapshotEntry)) {
      return 'goal.expected が正しい形式でない'
    }
    if (raw.sameInode !== undefined) {
      const ok = Array.isArray(raw.sameInode) && raw.sameInode.every(isStringArray)
      if (!ok) return 'goal.sameInode が正しい形式でない'
    }
    return { type: 'fs', expected: raw.expected as SnapshotEntry[], sameInode: raw.sameInode as string[][] | undefined }
  }
  if (raw.type === 'stdout') {
    if (typeof raw.expected !== 'string') return 'goal.expected が文字列でない'
    return { type: 'stdout', expected: raw.expected }
  }
  if (raw.type === 'ability') {
    if (!Array.isArray(raw.checks)) return 'goal.checks が配列でない'
    const checks: AbilityCheck[] = []
    for (const c of raw.checks) {
      if (
        !isRecord(c) ||
        typeof c.user !== 'string' ||
        typeof c.path !== 'string' ||
        !isPermissionArray(c.can) ||
        !isPermissionArray(c.cannot)
      ) {
        return 'goal.checks に不正な要素がある'
      }
      if (!userNames.has(c.user)) return `goal.checks が未知の user を参照している: ${c.user}`
      checks.push({ user: c.user, path: c.path, can: c.can, cannot: c.cannot })
    }
    return { type: 'ability', checks }
  }
  return `goal.type が fs でも stdout でも ability でもない: ${String(raw.type)}`
}

function validateStage(raw: unknown): LoadedStage | string {
  if (!isRecord(raw)) return 'ステージがオブジェクトでない'

  for (const field of ['id', 'title', 'lesson', 'currentUser', 'solution'] as const) {
    if (typeof raw[field] !== 'string') return `${field} が文字列でない`
  }
  if (!isStringArray(raw.allowedCommands)) return 'allowedCommands が文字列配列でない'
  if (!isRecord(raw.allowedFlags)) return 'allowedFlags がオブジェクトでない'
  for (const [cmd, flags] of Object.entries(raw.allowedFlags)) {
    if (!isStringArray(flags)) return `allowedFlags.${cmd} が文字列配列でない`
  }
  if (!Array.isArray(raw.initialFs) || !raw.initialFs.every(isSnapshotEntry)) {
    return 'initialFs が正しい形式でない'
  }
  if (!Array.isArray(raw.users) || !raw.users.every(isUser)) return 'users が正しい形式でない'
  const users = raw.users as User[]
  const userNames = new Set(users.map((u) => u.name))
  if (!userNames.has(raw.currentUser as string)) {
    return `currentUser が users の中に無い: ${String(raw.currentUser)}`
  }
  if (raw.umask !== undefined && typeof raw.umask !== 'number') return 'umask が数値でない'

  const goal = validateGoal(raw.goal, userNames)
  if (typeof goal === 'string') return `goal: ${goal}`

  const solutionKeys = parseSolution(raw.solution as string)
  if (solutionKeys.length === 0) return 'solution が空である'

  let fs
  try {
    fs = buildFileSystem(raw.initialFs as SnapshotEntry[])
  } catch (e) {
    return `initialFs: ${(e as Error).message}`
  }

  const currentUserRecord = users.find((u) => u.name === raw.currentUser)!
  const umask = (raw.umask as number | undefined) ?? 0o022
  const initialState: KernelState = { fs, cwd: '/', users, currentUser: currentUserRecord.uid, umask }

  return {
    id: raw.id as string,
    title: raw.title as string,
    lesson: raw.lesson as string,
    allowedCommands: raw.allowedCommands as string[],
    allowedFlags: raw.allowedFlags as Record<string, string[]>,
    initialFs: raw.initialFs as SnapshotEntry[],
    users,
    currentUser: raw.currentUser as string,
    umask: raw.umask as number | undefined,
    goal,
    solution: raw.solution as string,
    par: solutionKeys.length,
    initialState,
  }
}

export function loadStages(raw: unknown): { stages: LoadedStage[]; invalid: InvalidStage[] } {
  if (!Array.isArray(raw)) return { stages: [], invalid: [] }

  const stages: LoadedStage[] = []
  const invalid: InvalidStage[] = []
  const seenIds = new Set<string>()

  for (const item of raw) {
    const result = validateStage(item)
    if (typeof result === 'string') {
      const id = isRecord(item) && typeof item.id === 'string' ? item.id : null
      invalid.push({ id, reason: result })
      continue
    }
    if (seenIds.has(result.id)) {
      invalid.push({ id: result.id, reason: `id が重複している: ${result.id}` })
      continue
    }
    seenIds.add(result.id)
    stages.push(result)
  }

  return { stages, invalid }
}
