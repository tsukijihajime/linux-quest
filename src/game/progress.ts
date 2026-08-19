import type { Stars } from './scoring'
import type { LoadedStage } from '../stages/types'

export type ClearRecord = { stars: Stars; bestCommandCount: number }
export type Progress = { version: 1; cleared: Record<string, ClearRecord> }

export const STORAGE_KEY = 'linuxquest:progress'

export function emptyProgress(): Progress {
  return { version: 1, cleared: {} }
}

function isClearRecord(v: unknown): v is ClearRecord {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  return (
    typeof r.stars === 'number' &&
    r.stars >= 1 &&
    r.stars <= 3 &&
    typeof r.bestCommandCount === 'number'
  )
}

export function parseProgress(raw: string | null): Progress {
  if (raw === null) return emptyProgress()
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return emptyProgress()
    const obj = parsed as Record<string, unknown>
    if (obj.version !== 1) return emptyProgress()
    if (typeof obj.cleared !== 'object' || obj.cleared === null) return emptyProgress()

    const cleared: Record<string, ClearRecord> = {}
    for (const [id, record] of Object.entries(obj.cleared as Record<string, unknown>)) {
      if (isClearRecord(record)) cleared[id] = record
    }
    return { version: 1, cleared }
  } catch {
    return emptyProgress()
  }
}

export function recordClear(
  progress: Progress,
  stageId: string,
  stars: Stars,
  commandCount: number,
): Progress {
  const existing = progress.cleared[stageId]
  const bestCommandCount = existing === undefined ? commandCount : Math.min(existing.bestCommandCount, commandCount)
  const bestStars = existing === undefined ? stars : (Math.max(existing.stars, stars) as Stars)
  return {
    ...progress,
    cleared: { ...progress.cleared, [stageId]: { stars: bestStars, bestCommandCount } },
  }
}

export function isUnlocked(progress: Progress, stages: LoadedStage[], stageId: string): boolean {
  const index = stages.findIndex((s) => s.id === stageId)
  if (index <= 0) return true
  return progress.cleared[stages[index - 1].id] !== undefined
}

function defaultStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

export function loadProgress(storage: Storage | undefined = defaultStorage()): Progress {
  if (storage === undefined) return emptyProgress()
  try {
    return parseProgress(storage.getItem(STORAGE_KEY))
  } catch {
    return emptyProgress()
  }
}

export function saveProgress(progress: Progress, storage: Storage | undefined = defaultStorage()): void {
  if (storage === undefined) return
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(progress))
  } catch {
    // 保存できなくてもゲームは続行する
  }
}
