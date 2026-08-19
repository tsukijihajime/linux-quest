import { describe, expect, it } from 'vitest'
import { ParseError, parsePipeline } from '../../src/kernel/parser'

describe('parsePipeline: 基本', () => {
  it('コマンド名と引数を分割する', () => {
    expect(parsePipeline('ls -la /home')).toEqual([{ name: 'ls', args: ['-la', '/home'], redirect: null }])
  })

  it('連続する空白を 1 つの区切りとして扱う', () => {
    expect(parsePipeline('ls   -la')).toEqual([{ name: 'ls', args: ['-la'], redirect: null }])
  })
})

describe('parsePipeline: クォート', () => {
  it('ダブルクォート内の空白を 1 引数として保つ', () => {
    expect(parsePipeline('grep "hello world" a.txt')).toEqual([
      { name: 'grep', args: ['hello world', 'a.txt'], redirect: null },
    ])
  })

  it('シングルクォートも同様に扱う（変数展開はしないため区別不要）', () => {
    expect(parsePipeline("grep 'a b' x.txt")).toEqual([
      { name: 'grep', args: ['a b', 'x.txt'], redirect: null },
    ])
  })

  it('閉じていないクォートは例外を投げる', () => {
    expect(() => parsePipeline('grep "a')).toThrow(ParseError)
  })
})

describe('parsePipeline: パイプ', () => {
  it('空白なしのパイプも区切りとして認識する', () => {
    expect(parsePipeline('cat a.txt|grep foo|wc -l')).toEqual([
      { name: 'cat', args: ['a.txt'], redirect: null },
      { name: 'grep', args: ['foo'], redirect: null },
      { name: 'wc', args: ['-l'], redirect: null },
    ])
  })
})

describe('parsePipeline: リダイレクト', () => {
  it('> は上書き、>> は追記として解釈する', () => {
    expect(parsePipeline('cat a.txt > b.txt')).toEqual([
      { name: 'cat', args: ['a.txt'], redirect: { kind: 'overwrite', path: 'b.txt' } },
    ])
    expect(parsePipeline('cat a.txt >> b.txt')).toEqual([
      { name: 'cat', args: ['a.txt'], redirect: { kind: 'append', path: 'b.txt' } },
    ])
  })

  it('空白なしのリダイレクトも認識する', () => {
    expect(parsePipeline('cat a.txt>b.txt')).toEqual([
      { name: 'cat', args: ['a.txt'], redirect: { kind: 'overwrite', path: 'b.txt' } },
    ])
  })

  it('パイプラインの最後以外でのリダイレクトは例外を投げる', () => {
    expect(() => parsePipeline('cat a.txt > b.txt | wc -l')).toThrow(ParseError)
  })

  it('リダイレクト先が無ければ例外を投げる', () => {
    expect(() => parsePipeline('cat a.txt >')).toThrow(ParseError)
  })
})

describe('parsePipeline: 異常系', () => {
  it('空のコマンドは例外を投げる', () => {
    expect(() => parsePipeline('')).toThrow(ParseError)
    expect(() => parsePipeline('   ')).toThrow(ParseError)
  })

  it('パイプが先頭に来る場合は例外を投げる', () => {
    expect(() => parsePipeline('| ls')).toThrow(ParseError)
  })
})
