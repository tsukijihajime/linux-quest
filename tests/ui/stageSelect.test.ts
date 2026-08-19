// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { renderStageSelect } from '../../src/ui/stageSelect'
import { emptyProgress, recordClear } from '../../src/game/progress'
import type { LoadedStage } from '../../src/stages/types'

function fakeStage(id: string, title: string): LoadedStage {
  return { id, title, par: 3 } as LoadedStage // renderStageSelect が読むのは id/title/par だけ
}

describe('renderStageSelect', () => {
  const stages = [fakeStage('s1', '<最初>'), fakeStage('s2', '二番目'), fakeStage('s3', '三番目')]

  it('最初のステージだけが解放され、残りはロック表示になる', () => {
    const container = document.createElement('div')
    renderStageSelect(container, stages, emptyProgress(), () => {})
    const buttons = container.querySelectorAll<HTMLButtonElement>('.card')
    expect(buttons[0].disabled).toBe(false)
    expect(buttons[1].disabled).toBe(true)
    expect(buttons[2].disabled).toBe(true)
    expect(container.textContent).toContain('🔒')
  })

  it('ステージ名は HTML エスケープされる', () => {
    const container = document.createElement('div')
    renderStageSelect(container, stages, emptyProgress(), () => {})
    expect(container.querySelector('最初')).toBeNull()
    expect(container.textContent).toContain('<最初>')
  })

  it('クリア済みのステージには星を表示する', () => {
    const progress = recordClear(emptyProgress(), 's1', 3, 3)
    const container = document.createElement('div')
    renderStageSelect(container, stages, progress, () => {})
    expect(container.textContent).toContain('★★★')
  })

  it('クリアすると次のステージが解放される', () => {
    const progress = recordClear(emptyProgress(), 's1', 2, 4)
    const container = document.createElement('div')
    renderStageSelect(container, stages, progress, () => {})
    const buttons = container.querySelectorAll<HTMLButtonElement>('.card')
    expect(buttons[1].disabled).toBe(false)
    expect(buttons[2].disabled).toBe(true)
  })

  it('解放されたカードをクリックすると onSelect が呼ばれる', () => {
    const onSelect = vi.fn()
    const container = document.createElement('div')
    renderStageSelect(container, stages, emptyProgress(), onSelect)
    container.querySelectorAll<HTMLButtonElement>('.card')[0].click()
    expect(onSelect).toHaveBeenCalledWith(stages[0])
  })

  it('ロックされたカードは disabled なのでクリックしても onSelect が呼ばれない', () => {
    const onSelect = vi.fn()
    const container = document.createElement('div')
    renderStageSelect(container, stages, emptyProgress(), onSelect)
    container.querySelectorAll<HTMLButtonElement>('.card')[1].click()
    expect(onSelect).not.toHaveBeenCalled()
  })
})
