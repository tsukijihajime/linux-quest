import { describe, expect, it } from 'vitest'
import {
  emptyProgress,
  isUnlocked,
  loadProgress,
  parseProgress,
  recordClear,
  saveProgress,
  STORAGE_KEY,
} from '../../src/game/progress'
import type { LoadedStage } from '../../src/stages/types'

function fakeStage(id: string): LoadedStage {
  return { id } as LoadedStage // isUnlocked は id しか見ない
}

describe('parseProgress', () => {
  it('null なら空の進行を返す', () => {
    expect(parseProgress(null)).toEqual(emptyProgress())
  })

  it('壊れた JSON なら空の進行を返す', () => {
    expect(parseProgress('{not json')).toEqual(emptyProgress())
  })

  it('version が違えば空の進行を返す', () => {
    expect(parseProgress(JSON.stringify({ version: 99, cleared: {} }))).toEqual(emptyProgress())
  })

  it('型の合わない記録は個別に捨てる', () => {
    const raw = JSON.stringify({
      version: 1,
      cleared: { good: { stars: 3, bestCommandCount: 5 }, bad: { stars: '3' } },
    })
    const progress = parseProgress(raw)
    expect(progress.cleared.good).toEqual({ stars: 3, bestCommandCount: 5 })
    expect(progress.cleared.bad).toBeUndefined()
  })
})

describe('recordClear', () => {
  it('初回クリアを記録する', () => {
    const progress = recordClear(emptyProgress(), 's1', 3, 5)
    expect(progress.cleared.s1).toEqual({ stars: 3, bestCommandCount: 5 })
  })

  it('より少ないコマンド数なら更新する', () => {
    const p1 = recordClear(emptyProgress(), 's1', 2, 8)
    const p2 = recordClear(p1, 's1', 3, 5)
    expect(p2.cleared.s1).toEqual({ stars: 3, bestCommandCount: 5 })
  })

  it('元の進行を破壊しない', () => {
    const p1 = emptyProgress()
    recordClear(p1, 's1', 3, 5)
    expect(p1.cleared.s1).toBeUndefined()
  })
})

describe('isUnlocked', () => {
  const stages = [fakeStage('s1'), fakeStage('s2'), fakeStage('s3')]

  it('最初のステージは常に解放されている', () => {
    expect(isUnlocked(emptyProgress(), stages, 's1')).toBe(true)
  })

  it('前のステージをクリアしていなければロックされている', () => {
    expect(isUnlocked(emptyProgress(), stages, 's2')).toBe(false)
  })

  it('前のステージをクリアしていれば解放される', () => {
    const progress = recordClear(emptyProgress(), 's1', 3, 1)
    expect(isUnlocked(progress, stages, 's2')).toBe(true)
    expect(isUnlocked(progress, stages, 's3')).toBe(false)
  })
})

describe('loadProgress / saveProgress: storage 障害', () => {
  it('getItem が例外を投げても空の進行を返す', () => {
    const storage = { getItem: () => { throw new Error('boom') } } as unknown as Storage
    expect(loadProgress(storage)).toEqual(emptyProgress())
  })

  it('setItem が例外を投げても呼び出し元は落ちない', () => {
    const storage = { setItem: () => { throw new Error('boom') } } as unknown as Storage
    expect(() => saveProgress(emptyProgress(), storage)).not.toThrow()
  })

  it('storage が無くても動く', () => {
    expect(loadProgress(undefined)).toEqual(emptyProgress())
    expect(() => saveProgress(emptyProgress(), undefined)).not.toThrow()
  })

  it('保存した内容を正しく読み戻す', () => {
    const store = new Map<string, string>()
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    } as unknown as Storage
    const progress = recordClear(emptyProgress(), 's1', 3, 5)
    saveProgress(progress, storage)
    expect(loadProgress(storage)).toEqual(progress)
    expect(store.has(STORAGE_KEY)).toBe(true)
  })
})
