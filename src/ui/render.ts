import { starsOfClear } from '../game/session'
import type { Session } from '../game/session'

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * lesson は「コマンドの説明」+「今回の問題」を1つの文字列として持つ。
 * 最後の一文（実際に解くべき問題）だけを改行で分けて表示する。
 * 分割位置は最後から2番目の「。」の直後（＝最後の一文の先頭）。
 * 文が1つしかない場合は分割しない。
 */
function lessonHtml(lesson: string): string {
  const periods = [...lesson.matchAll(/。/g)]
  if (periods.length < 2) return escapeHtml(lesson)
  const splitAt = (periods[periods.length - 2].index ?? 0) + 1
  const explanation = lesson.slice(0, splitAt)
  const problem = lesson.slice(splitAt)
  return `${escapeHtml(explanation)}<br>${escapeHtml(problem)}`
}

function promptString(cwd: string, username: string): string {
  return `${username}@quest:${cwd}$`
}

function usernameOf(session: Session): string {
  return session.state.users.find((u) => u.uid === session.state.currentUser)?.name ?? '?'
}

function historyHtml(session: Session, username: string): string {
  return session.history
    .map((entry) => {
      const prompt = promptString(entry.cwd, username)
      const text = entry.output.stdout + entry.output.stderr
      const output = text.length > 0 ? `<pre class="output">${escapeHtml(text)}</pre>` : ''
      return `<div class="entry"><div class="prompt-line">${escapeHtml(prompt)} ${escapeHtml(entry.line)}</div>${output}</div>`
    })
    .join('')
}

function clearedHtml(session: Session, hasNext: boolean): string {
  const stars = starsOfClear(session)
  const starText = '★'.repeat(stars) + '☆'.repeat(3 - stars)
  const hint = hasNext ? 'Enter で次へ / R でリトライ' : 'R でリトライ'
  return `
    <div class="cleared">
      <div class="stars">${starText}</div>
      <div class="count">${session.commandCount} コマンド（par ${session.stage.par}）</div>
      <div class="hint">${hint}</div>
      <button type="button" class="next" ${hasNext ? '' : 'disabled'}>次のステージへ</button>
      <button type="button" class="retry">リトライ</button>
    </div>
  `
}

export type PlayCallbacks = {
  onBack: () => void
  onRetry: () => void
  onNext: (() => void) | null
}

export function renderPlay(container: HTMLElement, session: Session, callbacks: PlayCallbacks): void {
  const username = usernameOf(session)
  const allowed = session.stage.allowedCommands.join(', ')

  const bodyHtml =
    session.status === 'playing'
      ? `
        <div class="input-line">
          <span class="prompt">${escapeHtml(promptString(session.state.cwd, username))}</span>
          <input type="text" class="cmdline" autocomplete="off" spellcheck="false" />
        </div>
        ${session.rejected !== null ? `<div class="rejected">${escapeHtml(session.rejected)}</div>` : ''}
      `
      : clearedHtml(session, callbacks.onNext !== null)

  container.innerHTML = `
    <div class="game">
      <header class="hud-top">
        <button type="button" class="back">← 一覧へ</button>
        <div class="stage-title">${escapeHtml(session.stage.title)}</div>
        <div class="lesson">${lessonHtml(session.stage.lesson)}</div>
        <div class="allowed">使えるコマンド: ${escapeHtml(allowed)}</div>
      </header>
      <div class="terminal">
        <div class="log">${historyHtml(session, username)}</div>
        ${bodyHtml}
      </div>
      <footer class="hud-bottom">
        <div class="counter">${session.commandCount} / ${session.stage.par} コマンド</div>
      </footer>
    </div>
  `

  container.querySelector('.back')?.addEventListener('click', callbacks.onBack)
  container.querySelector('.retry')?.addEventListener('click', callbacks.onRetry)
  const nextButton = container.querySelector<HTMLButtonElement>('.next')
  if (nextButton !== null && callbacks.onNext !== null) {
    nextButton.addEventListener('click', callbacks.onNext)
    nextButton.focus() // 素の Enter だけで次へ進めるように既定フォーカスを当てる
  } else {
    container.querySelector<HTMLButtonElement>('.retry')?.focus()
  }

  container.querySelector<HTMLInputElement>('.cmdline')?.focus()
}
