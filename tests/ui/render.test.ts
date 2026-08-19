// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { escapeHtml, renderPlay } from '../../src/ui/render'
import { runLine, startSession } from '../../src/game/session'
import { buildFileSystem } from '../../src/kernel/vfs'
import type { LoadedStage } from '../../src/stages/types'

const alice = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }

function stage(overrides: Partial<Omit<LoadedStage, 'initialFs' | 'initialState'>> & { initialFs?: LoadedStage['initialFs'] }): LoadedStage {
  const initialFs = overrides.initialFs ?? [
    { path: '/a.txt', type: 'file' as const, uid: 1000, gid: 1000, mode: 0o644, content: 'hi\n' },
  ]
  return {
    id: 's1',
    title: 'テスト <ステージ>',
    lesson: 'レッスン & 説明',
    allowedCommands: ['cat', 'ls'],
    allowedFlags: {},
    users: [alice],
    currentUser: 'alice',
    goal: { type: 'stdout', expected: 'hi\n' },
    solution: 'cat /a.txt',
    par: 1,
    ...overrides,
    initialFs,
    initialState: { fs: buildFileSystem(initialFs), cwd: '/', users: [alice], currentUser: 1000, umask: 0o022 },
  }
}

describe('escapeHtml', () => {
  it('HTML の特殊文字をエスケープする', () => {
    expect(escapeHtml('<script>alert(1)</script>')).not.toContain('<script>')
    expect(escapeHtml('a & b')).toBe('a &amp; b')
  })
})

describe('renderPlay: 通常時', () => {
  it('ステージ情報と入力欄を描画する', () => {
    const container = document.createElement('div')
    renderPlay(container, startSession(stage({})), { onBack: () => {}, onRetry: () => {}, onNext: null })
    expect(container.textContent).toContain('レッスン & 説明')
    expect(container.querySelector('.cmdline')).not.toBeNull()
  })

  it('ステージ文言に含まれる HTML はエスケープされ、タグとして解釈されない', () => {
    const container = document.createElement('div')
    renderPlay(container, startSession(stage({})), { onBack: () => {}, onRetry: () => {}, onNext: null })
    expect(container.querySelector('script')).toBeNull()
    expect(container.textContent).toContain('テスト <ステージ>')
  })

  it('コマンド出力もエスケープして表示する', () => {
    const s = stage({
      initialFs: [{ path: '/x', type: 'file' as const, uid: 1000, gid: 1000, mode: 0o644, content: '<b>x</b>\n' }],
      goal: { type: 'stdout', expected: 'zzz' },
    })
    const session = runLine(startSession(s), 'cat /x')
    const container = document.createElement('div')
    renderPlay(container, session, { onBack: () => {}, onRetry: () => {}, onNext: null })
    expect(container.querySelector('b')).toBeNull()
    expect(container.textContent).toContain('<b>x</b>')
  })

  it('拒否理由があればフラッシュ表示する', () => {
    const s = stage({ allowedCommands: ['cat'] })
    const session = runLine(startSession(s), 'ls')
    const container = document.createElement('div')
    renderPlay(container, session, { onBack: () => {}, onRetry: () => {}, onNext: null })
    expect(container.textContent).toContain('ls')
  })

  it('一覧へ戻るボタンをクリックすると onBack が呼ばれる', () => {
    const onBack = vi.fn()
    const container = document.createElement('div')
    renderPlay(container, startSession(stage({})), { onBack, onRetry: () => {}, onNext: null })
    container.querySelector<HTMLButtonElement>('.back')?.click()
    expect(onBack).toHaveBeenCalled()
  })
})

describe('renderPlay: クリア時', () => {
  it('星と次へ/リトライを表示する', () => {
    const session = runLine(startSession(stage({})), 'cat /a.txt')
    const container = document.createElement('div')
    renderPlay(container, session, { onBack: () => {}, onRetry: () => {}, onNext: () => {} })
    expect(container.textContent).toContain('★')
    expect(container.querySelector('.cmdline')).toBeNull() // 入力欄は消える
  })

  it('次のステージが無ければ次へボタンを disabled にし、ヒントにも出さない', () => {
    const session = runLine(startSession(stage({})), 'cat /a.txt')
    const container = document.createElement('div')
    renderPlay(container, session, { onBack: () => {}, onRetry: () => {}, onNext: null })
    const nextButton = container.querySelector<HTMLButtonElement>('.next')
    expect(nextButton?.disabled).toBe(true)
    expect(container.querySelector('.hint')?.textContent).not.toContain('次へ')
  })

  it('リトライボタンをクリックすると onRetry が呼ばれる', () => {
    const onRetry = vi.fn()
    const session = runLine(startSession(stage({})), 'cat /a.txt')
    const container = document.createElement('div')
    renderPlay(container, session, { onBack: () => {}, onRetry, onNext: null })
    container.querySelector<HTMLButtonElement>('.retry')?.click()
    expect(onRetry).toHaveBeenCalled()
  })
})
