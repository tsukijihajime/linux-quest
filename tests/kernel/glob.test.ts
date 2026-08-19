import { describe, expect, it } from 'vitest'
import { globToRegExp } from '../../src/kernel/glob'

describe('globToRegExp', () => {
  it('* は任意の 0 文字以上にマッチする', () => {
    const re = globToRegExp('*.txt')
    expect(re.test('a.txt')).toBe(true)
    expect(re.test('a.md')).toBe(false)
    expect(re.test('.txt')).toBe(true)
  })

  it('? は任意の 1 文字にマッチする', () => {
    const re = globToRegExp('a?.txt')
    expect(re.test('ab.txt')).toBe(true)
    expect(re.test('a.txt')).toBe(false)
    expect(re.test('abc.txt')).toBe(false)
  })

  it('正規表現の特殊文字はリテラルとして扱う', () => {
    const re = globToRegExp('a.txt')
    expect(re.test('aXtxt')).toBe(false)
    expect(re.test('a.txt')).toBe(true)
  })

  it('パターン全体に一致することを要求する（部分一致ではない）', () => {
    const re = globToRegExp('*.txt')
    expect(re.test('a.txt.bak')).toBe(false)
  })
})
