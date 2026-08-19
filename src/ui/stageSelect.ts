import type { LoadedStage } from '../stages/types'
import type { Progress } from '../game/progress'

/** Task 16 で本実装に差し替える暫定版。最初のステージへ直接入る */
export function renderStageSelect(
  container: HTMLElement,
  stages: LoadedStage[],
  _progress: Progress,
  onSelect: (stage: LoadedStage) => void,
): void {
  container.innerHTML = '<div>読み込み中…</div>'
  const first = stages[0]
  if (first !== undefined) onSelect(first)
}
