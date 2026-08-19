import { describe, expect, it } from 'vitest'
import { completeInput, runLine, startSession, starsOfClear } from '../../src/game/session'
import { buildFileSystem, updateInode } from '../../src/kernel/vfs'
import type { LoadedStage } from '../../src/stages/types'

const alice = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }
const bob = { name: 'bob', uid: 1001, gid: 1001, groups: [1001] }

/**
 * initialFs を渡せば initialState は自動でそこから組み立てる
 * （initialFs と initialState が食い違う値を個別に指定できないようにするため、
 * overrides の展開より後にこの 2 つを確定させる）。
 *
 * ルート（inode 1）は buildFileSystem 経由だと root 所有・0o755 になる
 * （実 Unix と同じ既定値）。`rm /a.txt` のようにルート直下への削除・作成を
 * 試すテストが alice の権限で失敗しないよう、世界書き込み可能にしておく。
 * ability ゴールでルート自体の権限を検証したいテストは、initialFs で
 * 別のディレクトリの mode を明示的に指定すること。
 */
function stage(overrides: Partial<Omit<LoadedStage, 'initialFs' | 'initialState'>> & { initialFs?: LoadedStage['initialFs'] }): LoadedStage {
  const defaultFs = [
    { path: '/a.txt', type: 'file' as const, uid: 1000, gid: 1000, mode: 0o644, content: 'hello\n' },
  ]
  const users = overrides.users ?? [alice, bob]
  const initialFs = overrides.initialFs ?? defaultFs
  const fs = updateInode(buildFileSystem(initialFs), 1, { mode: 0o777 })

  return {
    id: 's1',
    title: 't',
    lesson: 'l',
    allowedCommands: ['cat', 'ls', 'cd', 'chmod', 'rm'],
    allowedFlags: {},
    users,
    currentUser: 'alice',
    goal: { type: 'stdout', expected: 'hello\n' },
    solution: 'cat /a.txt',
    par: 1,
    ...overrides,
    initialFs,
    initialState: { fs, cwd: '/', users, currentUser: 1000, umask: 0o022 },
  }
}

describe('runLine: 基本実行', () => {
  it('許可されたコマンドを実行しコマンド数を増やす', () => {
    const session = runLine(startSession(stage({})), 'cat /a.txt')
    expect(session.commandCount).toBe(1)
    expect(session.history.at(-1)?.output.stdout).toBe('hello\n')
  })

  it('stdout ゴールを満たすと cleared になる', () => {
    const session = runLine(startSession(stage({})), 'cat /a.txt')
    expect(session.status).toBe('cleared')
  })

  it('クリア後は追加のコマンドを実行しない', () => {
    const s1 = runLine(startSession(stage({})), 'cat /a.txt')
    const s2 = runLine(s1, 'cat /a.txt')
    expect(s2.commandCount).toBe(1)
  })

  it('各履歴エントリは実行時点の cwd を記録する（cd を挟んでも過去の行の表示が引きずられない）', () => {
    const initialFs = [
      { path: '/d', type: 'dir' as const, uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/d/a.txt', type: 'file' as const, uid: 1000, gid: 1000, mode: 0o644, content: 'x\n' },
    ]
    // goal は既定のまま（'hello\n' を期待する）にして、pwd/cd では
    // 絶対にクリアしないようにし、cwd 記録の検証に集中する
    const s = stage({ allowedCommands: ['pwd', 'cd'], initialFs })
    const s1 = runLine(startSession(s), 'pwd')
    const s2 = runLine(s1, 'cd /d')
    expect(s2.history[0].cwd).toBe('/')
    expect(s2.history[1].cwd).toBe('/')
    const s3 = runLine(s2, 'pwd')
    expect(s3.history[2].cwd).toBe('/d')
    expect(s3.history[0].cwd).toBe('/') // 過去の行は書き換わらない
  })
})

describe('runLine: 許可判定', () => {
  it('許可されていないコマンドは実行せず、コマンド数も増やさない', () => {
    const s = stage({ allowedCommands: ['cat'], goal: { type: 'stdout', expected: 'nope' } })
    const session = runLine(startSession(s), 'ls')
    expect(session.commandCount).toBe(0)
    expect(session.rejected).toContain('ls')
    expect(session.state).toBe(s.initialState) // state が変わっていない（実行していない）
  })

  it('許可されていないフラグを含む行は実行しない', () => {
    const s = stage({ allowedCommands: ['ls'], allowedFlags: {} })
    const session = runLine(startSession(s), 'ls -l')
    expect(session.commandCount).toBe(0)
    expect(session.rejected).toContain('-l')
  })

  it('パイプライン中の 1 つでも許可されていなければ行全体を実行しない', () => {
    const s = stage({ allowedCommands: ['cat'], goal: { type: 'stdout', expected: 'HELLO\n' } })
    const session = runLine(startSession(s), 'cat /a.txt | tr a-z A-Z')
    expect(session.commandCount).toBe(0)
    expect(session.rejected).toContain('tr')
  })
})

describe('runLine: fs ゴール', () => {
  it('ファイルシステムの状態が一致すればクリアする', () => {
    const s = stage({
      allowedCommands: ['rm'],
      goal: { type: 'fs', expected: [] },
      solution: 'rm /a.txt',
    })
    const session = runLine(startSession(s), 'rm /a.txt')
    expect(session.status).toBe('cleared')
  })
})

describe('runLine: ability ゴール（実際に syscall を試す）', () => {
  it('中間ディレクトリの x 不足によるアクセス不可を検出する（対象自身の mode だけでは分からない失敗）', () => {
    const initialFs = [
      { path: '/secret', type: 'dir' as const, uid: 1000, gid: 1000, mode: 0o644 }, // r あり x 無し
      { path: '/secret/a.txt', type: 'file' as const, uid: 1000, gid: 1000, mode: 0o644 }, // 中身自体は誰でも読める mode
    ]
    const s = stage({
      allowedCommands: ['ls'],
      initialFs,
      goal: {
        type: 'ability',
        checks: [{ user: 'bob', path: '/secret/a.txt', can: [], cannot: ['read'] }],
      },
      solution: 'ls /',
    })
    const session = runLine(startSession(s), 'ls /')
    expect(session.status).toBe('cleared')
  })

  it('can が満たされなければクリアしない', () => {
    const initialFs = [{ path: '/a.txt', type: 'file' as const, uid: 1000, gid: 1000, mode: 0o600 }]
    const s = stage({
      allowedCommands: ['ls'],
      initialFs,
      goal: { type: 'ability', checks: [{ user: 'bob', path: '/a.txt', can: ['read'], cannot: [] }] },
      solution: 'ls /',
    })
    const session = runLine(startSession(s), 'ls /')
    expect(session.status).toBe('playing')
  })

  it('検査対象ディレクトリに固定名の同名ファイルが既にあっても write 検査を誤魔化されない', () => {
    const initialFs = [
      { path: '/locked', type: 'dir' as const, uid: 1000, gid: 1000, mode: 0o555 }, // bob には w が無い
      {
        path: '/locked/.__ability_probe__',
        type: 'file' as const,
        uid: 1000,
        gid: 1000,
        mode: 0o644,
      },
    ]
    const s = stage({
      allowedCommands: ['ls'],
      initialFs,
      goal: { type: 'ability', checks: [{ user: 'bob', path: '/locked', can: [], cannot: ['write'] }] },
      solution: 'ls /',
    })
    const session = runLine(startSession(s), 'ls /')
    expect(session.status).toBe('cleared')
  })

  it('ability の検査はセッションの実 state を変えない（chmod を検査に使っても副作用が残らない）', () => {
    const initialFs = [{ path: '/a.txt', type: 'file' as const, uid: 1000, gid: 1000, mode: 0o600 }]
    const s = stage({
      allowedCommands: ['ls'],
      initialFs,
      goal: { type: 'ability', checks: [{ user: 'bob', path: '/a.txt', can: [], cannot: ['delete'] }] },
      solution: 'ls /',
    })
    const before = s.initialState.fs
    runLine(startSession(s), 'ls /')
    expect(s.initialState.fs).toBe(before) // delete を試しても元の state は不変
  })
})

describe('starsOfClear', () => {
  it('par 通りなら 3 になる', () => {
    const session = runLine(startSession(stage({ par: 1 })), 'cat /a.txt')
    expect(starsOfClear(session)).toBe(3)
  })
})

describe('completeInput', () => {
  it('最初のトークンはステージで使えるコマンド名から補完する', () => {
    const s = stage({ allowedCommands: ['cat', 'cd'] })
    expect(completeInput(startSession(s), 'ca')).toBe('cat')
  })

  it('候補が複数あれば補完しない', () => {
    const s = stage({ allowedCommands: ['cp', 'cd', 'cat'] })
    expect(completeInput(startSession(s), 'c')).toBeNull()
  })

  it('2 語目以降はカレントディレクトリの中身から補完する', () => {
    const initialFs = [
      { path: '/report.txt', type: 'file' as const, uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/readme.md', type: 'file' as const, uid: 1000, gid: 1000, mode: 0o644 },
    ]
    const s = stage({ initialFs })
    expect(completeInput(startSession(s), 'cat rep')).toBe('cat report.txt')
  })

  it('マッチが無ければ補完しない', () => {
    const s = stage({})
    expect(completeInput(startSession(s), 'cat zzz')).toBeNull()
  })
})
