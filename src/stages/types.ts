import type { KernelState, Permission, SnapshotEntry, User } from '../kernel/types'

export type AbilityCheck = {
  user: string
  path: string
  can: Permission[]
  cannot: Permission[]
}

export type Goal =
  | { type: 'fs'; expected: SnapshotEntry[]; sameInode?: string[][] }
  | { type: 'stdout'; expected: string }
  | { type: 'ability'; checks: AbilityCheck[] }

export type Stage = {
  id: string
  title: string
  lesson: string
  allowedCommands: string[]
  allowedFlags: Record<string, string[]>
  initialFs: SnapshotEntry[]
  users: User[]
  currentUser: string
  umask?: number
  goal: Goal
  solution: string
}

export type LoadedStage = Stage & { par: number; initialState: KernelState }
export type InvalidStage = { id: string | null; reason: string }
