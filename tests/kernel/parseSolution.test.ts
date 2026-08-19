import { describe, expect, it } from 'vitest'
import { parseSolution } from '../../src/kernel/parseSolution'

describe('parseSolution', () => {
  it('改行区切りの各行を 1 コマンドとして返す', () => {
    expect(parseSolution('ls\ncd /home\ncat a.txt')).toEqual(['ls', 'cd /home', 'cat a.txt'])
  })

  it('空行を無視する', () => {
    expect(parseSolution('ls\n\n\ncd /home\n')).toEqual(['ls', 'cd /home'])
  })

  it('各行の前後の空白を取り除く', () => {
    expect(parseSolution('  ls -la  \n  cd /home  ')).toEqual(['ls -la', 'cd /home'])
  })

  it('パイプでつないだ 1 行は 1 コマンドとして数える', () => {
    expect(parseSolution('cat a.txt | grep foo | wc -l')).toEqual(['cat a.txt | grep foo | wc -l'])
  })

  it('空文字列は空配列になる', () => {
    expect(parseSolution('')).toEqual([])
    expect(parseSolution('   \n  \n')).toEqual([])
  })

  it('CRLF 改行も扱える', () => {
    expect(parseSolution('ls\r\ncd /home')).toEqual(['ls', 'cd /home'])
  })
})
