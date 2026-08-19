export type TerminalInputHandlers = {
  onSubmit: (line: string) => void
  onHistoryUp: () => string | null
  onHistoryDown: () => string | null
  onTabComplete: (partial: string) => string | null
}

/**
 * ターミナル入力欄にだけキー処理を仕込む。window 全体を購読しないため、
 * この要素の外（ステージ選択画面のボタン等）のキーボード操作を
 * 一切妨げない。
 */
export function attachTerminalInput(inputEl: HTMLInputElement, handlers: TerminalInputHandlers): () => void {
  const handler = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.altKey || event.metaKey) return

    if (event.key === 'Enter') {
      event.preventDefault()
      handlers.onSubmit(inputEl.value)
      inputEl.value = ''
      return
    }
    if (event.key === 'ArrowUp') {
      const prev = handlers.onHistoryUp()
      if (prev !== null) {
        event.preventDefault()
        inputEl.value = prev
      }
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      inputEl.value = handlers.onHistoryDown() ?? ''
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      const completed = handlers.onTabComplete(inputEl.value)
      if (completed !== null) inputEl.value = completed
      return
    }
    // 文字入力・Backspace・左右矢印などはブラウザの既定動作に任せる
  }
  inputEl.addEventListener('keydown', handler)
  return () => inputEl.removeEventListener('keydown', handler)
}
