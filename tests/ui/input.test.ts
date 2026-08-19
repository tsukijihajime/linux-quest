// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { attachTerminalInput } from '../../src/ui/input'

function fireKey(el: HTMLElement, key: string, extra: Partial<KeyboardEventInit> = {}): void {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }))
}

describe('attachTerminalInput', () => {
  it('Enter で入力内容を submit し、入力欄を空にする', () => {
    const input = document.createElement('input')
    const onSubmit = vi.fn()
    attachTerminalInput(input, { onSubmit, onHistoryUp: () => null, onHistoryDown: () => null, onTabComplete: () => null })
    input.value = 'ls -l'
    fireKey(input, 'Enter')
    expect(onSubmit).toHaveBeenCalledWith('ls -l')
    expect(input.value).toBe('')
  })

  it('ArrowUp で履歴を辿る', () => {
    const input = document.createElement('input')
    attachTerminalInput(input, {
      onSubmit: () => {},
      onHistoryUp: () => 'previous command',
      onHistoryDown: () => null,
      onTabComplete: () => null,
    })
    fireKey(input, 'ArrowUp')
    expect(input.value).toBe('previous command')
  })

  it('Tab で補完結果があれば入力欄を差し替える', () => {
    const input = document.createElement('input')
    input.value = 'ca'
    attachTerminalInput(input, {
      onSubmit: () => {},
      onHistoryUp: () => null,
      onHistoryDown: () => null,
      onTabComplete: (partial) => (partial === 'ca' ? 'cat' : null),
    })
    fireKey(input, 'Tab')
    expect(input.value).toBe('cat')
  })

  it('Ctrl/Alt/Meta を伴うキーは奪わない（ブラウザショートカットを潰さない）', () => {
    const input = document.createElement('input')
    const onSubmit = vi.fn()
    attachTerminalInput(input, { onSubmit, onHistoryUp: () => null, onHistoryDown: () => null, onTabComplete: () => null })
    const event = new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, bubbles: true, cancelable: true })
    input.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('通常の文字入力はブラウザの既定動作に任せる（preventDefault しない）', () => {
    const input = document.createElement('input')
    attachTerminalInput(input, { onSubmit: () => {}, onHistoryUp: () => null, onHistoryDown: () => null, onTabComplete: () => null })
    const event = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true })
    input.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  it('返り値を呼ぶと購読を解除する', () => {
    const input = document.createElement('input')
    const onSubmit = vi.fn()
    const detach = attachTerminalInput(input, { onSubmit, onHistoryUp: () => null, onHistoryDown: () => null, onTabComplete: () => null })
    detach()
    input.value = 'ls'
    fireKey(input, 'Enter')
    expect(onSubmit).not.toHaveBeenCalled()
  })
})
