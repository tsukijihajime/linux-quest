import { isUnlocked } from '../game/progress'
import type { Progress } from '../game/progress'
import type { LoadedStage } from '../stages/types'
import { escapeHtml } from './render'

function cardHtml(stage: LoadedStage, unlocked: boolean, progress: Progress): string {
  const record = progress.cleared[stage.id]
  const stars = record !== undefined ? '★'.repeat(record.stars) + '☆'.repeat(3 - record.stars) : ''
  const lock = unlocked ? '' : '🔒'
  return `
    <button type="button" class="card ${unlocked ? 'unlocked' : 'locked'}" data-stage-id="${escapeHtml(stage.id)}" ${unlocked ? '' : 'disabled'}>
      <div class="card-title">${escapeHtml(stage.title)}</div>
      <div class="card-stars">${stars}</div>
      <div class="card-lock">${lock}</div>
    </button>
  `
}

export function renderStageSelect(
  container: HTMLElement,
  stages: LoadedStage[],
  progress: Progress,
  onSelect: (stage: LoadedStage) => void,
): void {
  container.innerHTML = `
    <div class="stage-select">
      <h1>LinuxQuest</h1>
      <p class="intro">ファイルシステムと権限を、実際にコマンドを打って学ぶ。上から順に解放される。</p>
      <div class="stage-list">
        ${stages.map((stage) => cardHtml(stage, isUnlocked(progress, stages, stage.id), progress)).join('')}
      </div>
    </div>
  `

  for (const button of container.querySelectorAll<HTMLButtonElement>('.card.unlocked')) {
    const stageId = button.dataset.stageId
    const stage = stages.find((s) => s.id === stageId)
    if (stage !== undefined) button.addEventListener('click', () => onSelect(stage))
  }
}
