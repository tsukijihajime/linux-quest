import './ui/styles.css'
import { loadProgress, recordClear, saveProgress } from './game/progress'
import type { Progress } from './game/progress'
import { completeInput, runLine, startSession, starsOfClear } from './game/session'
import type { Session } from './game/session'
import { loadStages } from './stages/loader'
import stagesJson from './stages/stages.json'
import type { LoadedStage } from './stages/types'
import { attachTerminalInput } from './ui/input'
import { renderPlay } from './ui/render'
import { renderStageSelect } from './ui/stageSelect'

function showFatalError(target: HTMLElement, message: string): void {
  target.innerHTML = `<div class="fatal-error">${message}</div>`
}

function main(): void {
  const appElement = document.querySelector<HTMLElement>('#app')
  if (appElement === null) {
    showFatalError(document.body, '画面を表示できない（#app が見つからない）。ページを再読み込みしてほしい。')
    return
  }
  const app: HTMLElement = appElement

  const { stages, invalid } = loadStages(stagesJson)
  if (invalid.length > 0) console.warn('読み込めないステージがある', invalid)
  if (stages.length === 0) {
    showFatalError(app, '遊べるステージがない。開発者に連絡してほしい。')
    return
  }

  let progress: Progress = loadProgress()
  let session: Session | null = null
  let recorded = false
  let history: string[] = []
  let historyIndex = 0
  let detachInput: (() => void) | null = null

  function nextStageOf(stage: LoadedStage): LoadedStage | null {
    const index = stages.findIndex((s) => s.id === stage.id)
    return stages[index + 1] ?? null
  }

  function showSelect(): void {
    detachInput?.()
    detachInput = null
    session = null
    renderStageSelect(app, stages, progress, startStage)
  }

  function startStage(stage: LoadedStage): void {
    session = startSession(stage)
    recorded = false
    history = []
    historyIndex = 0
    draw()
  }

  function draw(): void {
    const current = session
    if (current === null) return
    const next = nextStageOf(current.stage)
    renderPlay(app, current, {
      onBack: showSelect,
      onRetry: () => startStage(current.stage),
      onNext: next === null ? null : () => startStage(next),
    })

    detachInput?.()
    detachInput = null
    const inputEl = app.querySelector<HTMLInputElement>('.cmdline')
    if (inputEl === null) return

    detachInput = attachTerminalInput(inputEl, {
      onSubmit: (line) => {
        if (line.trim().length === 0) return
        history.push(line)
        historyIndex = history.length
        const before = session
        if (before === null) return
        session = runLine(before, line)
        if (session.status === 'cleared' && !recorded) {
          recorded = true
          const stars = starsOfClear(session)
          progress = recordClear(progress, session.stage.id, stars, session.commandCount)
          saveProgress(progress)
        }
        draw()
      },
      onHistoryUp: () => {
        if (historyIndex === 0) return null
        historyIndex -= 1
        return history[historyIndex]
      },
      onHistoryDown: () => {
        if (historyIndex >= history.length) return null
        historyIndex += 1
        return history[historyIndex] ?? ''
      },
      onTabComplete: (partial) => (session === null ? null : completeInput(session, partial)),
    })
  }

  showSelect()
}

main()
