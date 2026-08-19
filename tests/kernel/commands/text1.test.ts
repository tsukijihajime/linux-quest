import { describe, expect, it } from 'vitest'
import { grep, head, sort, tail, uniq, wc } from '../../../src/kernel/commands/text1'
import { buildFileSystem } from '../../../src/kernel/vfs'
import type { KernelState } from '../../../src/kernel/types'

const alice = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }

function stateWith(entries: Parameters<typeof buildFileSystem>[0] = []): KernelState {
  return { fs: buildFileSystem(entries), cwd: '/', users: [alice], currentUser: 1000, umask: 0o022 }
}

describe('grep', () => {
  it('パターンにマッチする行だけを残す（標準入力から）', () => {
    const { result } = grep(stateWith(), ['foo'], 'foo\nbar\nfoobar\n')
    expect(result.stdout).toBe('foo\nfoobar\n')
  })

  it('-v で反転する', () => {
    const { result } = grep(stateWith(), ['-v', 'foo'], 'foo\nbar\n')
    expect(result.stdout).toBe('bar\n')
  })

  it('ファイル引数があればファイルを対象にする', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x\ny\n' }])
    const { result } = grep(state, ['x', '/a.txt'], '')
    expect(result.stdout).toBe('x\n')
  })

  it('マッチが無ければ exitCode を 0 以外にする', () => {
    const { result } = grep(stateWith(), ['zzz'], 'foo\n')
    expect(result.exitCode).not.toBe(0)
  })

  it('破滅的バックトラッキングを起こしうるパターンは実行せずエラーを返す', () => {
    const { result } = grep(stateWith(), ['(a+)+b'], `${'a'.repeat(30)}c\n`)
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr.length).toBeGreaterThan(0)
  })

  it('ネストしていない通常のパターンは誤検知しない', () => {
    const { result } = grep(stateWith(), ['a+b+'], 'aabb\n')
    expect(result.stdout).toBe('aabb\n')
  })
})

describe('wc', () => {
  const content = 'one two\nthree\n'

  it('既定では行数・単語数・文字数を返す', () => {
    const { result } = wc(stateWith(), [], content)
    expect(result.stdout.trim()).toBe(`2 3 ${content.length}`)
  })

  it('-l は行数だけ返す', () => {
    const { result } = wc(stateWith(), ['-l'], content)
    expect(result.stdout.trim()).toBe('2')
  })
})

describe('head / tail', () => {
  const content = Array.from({ length: 5 }, (_, i) => `line${i + 1}`).join('\n') + '\n'

  it('head は既定で先頭 10 行（5 行しかなければ全部）を返す', () => {
    const { result } = head(stateWith(), [], content)
    expect(result.stdout).toBe(content)
  })

  it('head -n で行数を指定できる', () => {
    const { result } = head(stateWith(), ['-n', '2'], content)
    expect(result.stdout).toBe('line1\nline2\n')
  })

  it('tail -n は末尾から数える', () => {
    const { result } = tail(stateWith(), ['-n', '2'], content)
    expect(result.stdout).toBe('line4\nline5\n')
  })

  it('未対応のフラグの直後に来るファイル引数を値として飲み込まない', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: content }])
    const { result } = head(state, ['-x', '/a.txt'], 'STDIN_CONTENT\n')
    expect(result.stdout).toBe(content)
  })
})

describe('sort', () => {
  it('既定は辞書順', () => {
    const { result } = sort(stateWith(), [], 'banana\napple\ncherry\n')
    expect(result.stdout).toBe('apple\nbanana\ncherry\n')
  })

  it('-r で逆順にする', () => {
    const { result } = sort(stateWith(), ['-r'], 'a\nc\nb\n')
    expect(result.stdout).toBe('c\nb\na\n')
  })

  it('-n で数値順にする', () => {
    const { result } = sort(stateWith(), ['-n'], '10\n2\n1\n')
    expect(result.stdout).toBe('1\n2\n10\n')
  })
})

describe('uniq', () => {
  it('隣接する重複行だけを畳み込む', () => {
    const { result } = uniq(stateWith(), [], 'a\na\nb\na\n')
    expect(result.stdout).toBe('a\nb\na\n')
  })

  it('-c で出現回数を前に付ける', () => {
    const { result } = uniq(stateWith(), ['-c'], 'a\na\nb\n')
    expect(result.stdout).toBe('2 a\n1 b\n')
  })
})
