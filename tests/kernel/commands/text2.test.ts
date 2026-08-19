import { describe, expect, it } from 'vitest'
import { awk, cut, makeXargs, sed, tr } from '../../../src/kernel/commands/text2'
import { touch } from '../../../src/kernel/commands/fsops'
import { readFile } from '../../../src/kernel/syscall'
import { buildFileSystem, updateInode } from '../../../src/kernel/vfs'
import type { CommandFn, KernelState } from '../../../src/kernel/types'

const alice = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }

// xargs 経由の touch がルート直下に新規ファイルを作るテストがあるため、
// ルートを世界書き込み可能にする（root 所有の既定 0o755 では alice が書けない）。
function stateWith(): KernelState {
  const fs = updateInode(buildFileSystem([]), 1, { mode: 0o777 })
  return { fs, cwd: '/', users: [alice], currentUser: 1000, umask: 0o022 }
}

describe('cut', () => {
  it('-d と -f でフィールドを取り出す', () => {
    const { result } = cut(stateWith(), ['-d', ',', '-f', '2'], 'a,b,c\nx,y,z\n')
    expect(result.stdout).toBe('b\ny\n')
  })

  it('カンマ区切りで複数フィールドを指定できる', () => {
    const { result } = cut(stateWith(), ['-d', ',', '-f', '1,3'], 'a,b,c\n')
    expect(result.stdout).toBe('a,c\n')
  })

  it('範囲指定 (N-M) に対応する', () => {
    const { result } = cut(stateWith(), ['-d', ',', '-f', '1-2'], 'a,b,c\n')
    expect(result.stdout).toBe('a,b\n')
  })
})

describe('tr', () => {
  it('1 文字ずつ対応させて置き換える', () => {
    const { result } = tr(stateWith(), ['abc', 'xyz'], 'aabbcc')
    expect(result.stdout).toBe('xxyyzz')
  })

  it('a-z のような範囲指定に対応する', () => {
    const { result } = tr(stateWith(), ['a-z', 'A-Z'], 'hello')
    expect(result.stdout).toBe('HELLO')
  })
})

describe('sed', () => {
  it('s/pattern/replacement/ は各行の最初の一致だけを置き換える', () => {
    const { result } = sed(stateWith(), ['s/foo/bar/'], 'foo foo\n')
    expect(result.stdout).toBe('bar foo\n')
  })

  it('g フラグで全ての一致を置き換える', () => {
    const { result } = sed(stateWith(), ['s/foo/bar/g'], 'foo foo\n')
    expect(result.stdout).toBe('bar bar\n')
  })

  it('破滅的バックトラッキングを起こしうるパターンは実行せずエラーを返す', () => {
    const { result } = sed(stateWith(), ['s/(a+)+b/x/'], `${'a'.repeat(30)}c\n`)
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr.length).toBeGreaterThan(0)
  })
})

describe('awk', () => {
  it('既定の区切り（空白）でフィールドを取り出す', () => {
    const { result } = awk(stateWith(), ['{print $2}'], 'one two three\n')
    expect(result.stdout).toBe('two\n')
  })

  it('-F で区切り文字を指定できる', () => {
    const { result } = awk(stateWith(), ['-F', ':', '{print $1}'], 'root:x:0:0\n')
    expect(result.stdout).toBe('root\n')
  })

  it('複数フィールドをカンマ区切りで指定できる', () => {
    const { result } = awk(stateWith(), ['{print $1, $3}'], 'a b c\n')
    expect(result.stdout).toBe('a c\n')
  })
})

describe('makeXargs', () => {
  it('標準入力の各語で指定コマンドを繰り返す', () => {
    const record: string[] = []
    const spy: CommandFn = (state, args) => {
      record.push(args.join(' '))
      return { state, result: { stdout: '', stderr: '', exitCode: 0 } }
    }
    const xargs = makeXargs({ spy })
    xargs(stateWith(), ['spy', 'prefix'], 'a b c')
    expect(record).toEqual(['prefix a', 'prefix b', 'prefix c'])
  })

  it('実コマンドと組み合わせて動く（touch を xargs で繰り返す）', () => {
    const xargs = makeXargs({ touch })
    const { state } = xargs(stateWith(), ['touch'], '/a.txt /b.txt')
    expect(readFile(state, '/a.txt')).toBe('')
    expect(readFile(state, '/b.txt')).toBe('')
  })

  it('未知のコマンドはエラーを返す', () => {
    const xargs = makeXargs({})
    const { result } = xargs(stateWith(), ['nope'], 'a')
    expect(result.exitCode).not.toBe(0)
  })
})
