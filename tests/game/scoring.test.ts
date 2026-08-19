import { describe, expect, it } from 'vitest'
import { starsFor } from '../../src/game/scoring'

describe('starsFor', () => {
  it('par 以内なら 3', () => {
    expect(starsFor(5, 5)).toBe(3)
    expect(starsFor(3, 5)).toBe(3)
  })

  it('par の 1.5 倍以内なら 2（切り捨てで判定する）', () => {
    // par=7 の 1.5 倍は 10.5 → floor で 10。11 は超える。
    expect(starsFor(10, 7)).toBe(2)
    expect(starsFor(11, 7)).toBe(1)
  })

  it('それ以上なら 1', () => {
    expect(starsFor(100, 5)).toBe(1)
  })
})
