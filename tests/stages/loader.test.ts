import { describe, expect, it } from 'vitest'
import { loadStages } from '../../src/stages/loader'

const alice = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }

function validStage(overrides: Record<string, unknown> = {}) {
  return {
    id: 's1',
    title: 'テスト',
    lesson: 'テスト用ステージ',
    allowedCommands: ['ls', 'cd'],
    allowedFlags: {},
    initialFs: [{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }],
    users: [alice],
    currentUser: 'alice',
    goal: { type: 'stdout', expected: 'x\n' },
    solution: 'cat /a.txt',
    ...overrides,
  }
}

describe('loadStages: 正常系', () => {
  it('妥当なステージを 1 件読み込む', () => {
    const { stages, invalid } = loadStages([validStage()])
    expect(invalid).toEqual([])
    expect(stages).toHaveLength(1)
    expect(stages[0].id).toBe('s1')
  })

  it('par は solution から導出する（データに持たせない）', () => {
    const { stages } = loadStages([validStage({ solution: 'cat /a.txt | wc -l\nls' })])
    expect(stages[0].par).toBe(2)
  })

  it('umask を省略すると 0o022 になる', () => {
    const { stages } = loadStages([validStage()])
    expect(stages[0].initialState.umask).toBe(0o022)
  })

  it('umask を指定すればそれを使う', () => {
    const { stages } = loadStages([validStage({ umask: 0o077 })])
    expect(stages[0].initialState.umask).toBe(0o077)
  })

  it('initialState の cwd はルートになる', () => {
    const { stages } = loadStages([validStage()])
    expect(stages[0].initialState.cwd).toBe('/')
  })
})

describe('loadStages: 型の絞り込み（unknown からの安全な絞り込み）', () => {
  it('ルートが配列でなければ空扱いにする', () => {
    for (const bad of [null, 'x', {}, 42]) {
      const { stages, invalid } = loadStages(bad)
      expect(stages).toEqual([])
      expect(invalid).toEqual([])
    }
  })

  it('ステージがオブジェクトでなければ reject する', () => {
    const { invalid } = loadStages(['not an object'])
    expect(invalid).toHaveLength(1)
    expect(invalid[0].reason).toMatch(/オブジェクト/)
  })

  it('必須の文字列フィールドが欠けていれば reject する', () => {
    const stage = validStage()
    delete (stage as Record<string, unknown>).title
    const { invalid } = loadStages([stage])
    expect(invalid[0].reason).toMatch(/title/)
  })
})

describe('loadStages: フィールドごとの検証とエラーの帰属', () => {
  it('currentUser が users に無ければ reject し、reason に currentUser を含む', () => {
    const { invalid } = loadStages([validStage({ currentUser: 'nobody' })])
    expect(invalid[0].reason).toMatch(/currentUser/)
  })

  it('initialFs の親ディレクトリが無ければ reject し、reason に initialFs を含む', () => {
    const { invalid } = loadStages([
      validStage({ initialFs: [{ path: '/a/b.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }] }),
    ])
    expect(invalid[0].reason).toMatch(/initialFs/)
  })

  it('target の無い symlink は reject し、reason に initialFs を含む', () => {
    const { invalid } = loadStages([
      validStage({
        initialFs: [{ path: '/link', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777 }],
      }),
    ])
    expect(invalid).toHaveLength(1)
    expect(invalid[0].reason).toMatch(/initialFs/)
  })

  it('goal.type が不明なら reject し、reason に goal を含む', () => {
    const { invalid } = loadStages([validStage({ goal: { type: 'nope' } })])
    expect(invalid[0].reason).toMatch(/goal/)
  })

  it('ability の checks に不明な user があれば reject する', () => {
    const { invalid } = loadStages([
      validStage({
        goal: { type: 'ability', checks: [{ user: 'nobody', path: '/a.txt', can: ['read'], cannot: [] }] },
      }),
    ])
    expect(invalid[0].reason).toMatch(/goal/)
  })

  it('solution が空文字列なら reject する', () => {
    const { invalid } = loadStages([validStage({ solution: '' })])
    expect(invalid[0].reason).toMatch(/solution/)
  })
})

describe('loadStages: id の重複', () => {
  it('同一 id の 2 件目以降を reject し、reason に id を含む', () => {
    const { stages, invalid } = loadStages([validStage({ id: 'dup' }), validStage({ id: 'dup' })])
    expect(stages).toHaveLength(1)
    expect(invalid).toHaveLength(1)
    expect(invalid[0].reason).toMatch(/dup/)
  })

  it('非隣接の重複も検出する', () => {
    const { stages, invalid } = loadStages([
      validStage({ id: 'dup' }),
      validStage({ id: 'other' }),
      validStage({ id: 'dup' }),
    ])
    expect(stages.map((s) => s.id)).toEqual(['dup', 'other'])
    expect(invalid).toHaveLength(1)
  })
})
