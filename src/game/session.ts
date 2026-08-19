import { awk, cut, makeXargs, sed, tr } from '../kernel/commands/text2'
import { cat, cd, ls, pwd } from '../kernel/commands/nav'
import { cp, find, ln, mkdir, mv, rm, rmdir, touch } from '../kernel/commands/fsops'
import { chgrp, chmod, chown, groups, id, stat, umask, whoami } from '../kernel/commands/perm'
import { grep, head, sort, tail, uniq, wc } from '../kernel/commands/text1'
import { parsePipeline } from '../kernel/parser'
import { createShell, execLine } from '../kernel/shell'
import {
  checkExecutable,
  createFile,
  readFile,
  removeDir,
  removeFile,
  statPath,
  writeFile,
  listDir,
} from '../kernel/syscall'
import type { CommandFn, CommandResult, KernelState } from '../kernel/types'
import { walkTree } from '../kernel/vfs'
import type { AbilityCheck, Goal, LoadedStage } from '../stages/types'
import { starsFor } from './scoring'
import type { Stars } from './scoring'

const BASE_COMMANDS: Record<string, CommandFn> = {
  pwd, ls, cd, cat,
  mkdir, touch, rm, rmdir, cp, mv, ln, find,
  grep, wc, head, tail, sort, uniq,
  cut, tr, sed, awk,
  chmod, chown, chgrp, umask, stat, id, whoami, groups,
}

const SHELL = createShell({ ...BASE_COMMANDS, xargs: makeXargs(BASE_COMMANDS) })

export type HistoryEntry = { cwd: string; line: string; output: CommandResult }

export type Session = {
  stage: LoadedStage
  state: KernelState
  status: 'playing' | 'cleared'
  commandCount: number
  history: HistoryEntry[]
  rejected: string | null
}

export function startSession(stage: LoadedStage): Session {
  return {
    stage,
    state: stage.initialState,
    status: 'playing',
    commandCount: 0,
    history: [],
    rejected: null,
  }
}

function isLineAllowed(pipeline: ReturnType<typeof parsePipeline>, stage: LoadedStage): string | null {
  for (const cmd of pipeline) {
    if (!stage.allowedCommands.includes(cmd.name)) return `${cmd.name}: このステージではまだ使わない`
    const allowedFlags = stage.allowedFlags[cmd.name] ?? []
    for (const arg of cmd.args) {
      if (arg.startsWith('-') && !allowedFlags.includes(arg)) return `${arg}: このステージではまだ使わない`
    }
  }
  return null
}

function matchesFsGoal(state: KernelState, goal: Extract<Goal, { type: 'fs' }>): boolean {
  const actual = walkTree(state.fs)
  if (actual.size !== goal.expected.length) return false
  for (const entry of goal.expected) {
    const found = actual.get(entry.path)
    if (found === undefined) return false
    if (found.type !== entry.type || found.uid !== entry.uid || found.gid !== entry.gid || found.mode !== entry.mode) {
      return false
    }
    if (entry.content !== undefined && found.content !== entry.content) return false
    if (entry.target !== undefined && found.target !== entry.target) return false
  }
  if (goal.sameInode !== undefined) {
    for (const group of goal.sameInode) {
      const numbers = group.map((p) => actual.get(p)?.inodeNumber)
      if (numbers.some((n) => n === undefined)) return false
      if (new Set(numbers).size !== 1) return false
    }
  }
  return true
}

/**
 * 指定ユーザーとして実際に syscall を試す。mode の値は一切比較しない。
 *
 * 【ステージ設計上の注意】delete を「空でないディレクトリ」に対して検査する
 * ことは避けること。removeDir は空でないディレクトリに対して、権限の
 * 有無に関わらず常に ENOTEMPTY を投げる（syscall.ts の実装順序として
 * 空チェックが権限チェックより先に行われる）。そのため `cannot:['delete']`
 * は非空ディレクトリに対して常に「真」（削除できない）判定になってしまい、
 * 実際の権限とは無関係な結果になる。delete の ability 検査はファイル、
 * または空ディレクトリに対してのみ書くこと。
 */
function checkPermission(
  state: KernelState,
  userUid: number,
  path: string,
  perm: AbilityCheck['can'][number],
): boolean {
  const asUser: KernelState = { ...state, currentUser: userUid }
  try {
    if (perm === 'read') {
      const entry = statPath(asUser, path, { followSymlink: true })
      if (entry.type === 'dir') listDir(asUser, path)
      else readFile(asUser, path)
      return true
    }
    if (perm === 'write') {
      const entry = statPath(asUser, path, { followSymlink: true })
      if (entry.type === 'dir') {
        // 固定名だと、そのディレクトリに偶然（あるいはステージ作成者が
        // initialFs で）同名のファイルが既に存在した場合、createFile は
        // 既存パスへの書き込みを権限チェック無しで成功扱いにする
        // （Task 4 で確定した「既存パスなら state を変えず成功する」仕様）
        // ため、実際の書き込み権限に関わらず常に「書き込み可能」と
        // 誤判定してしまう。この検査結果は使い捨てで、生成した名前が
        // 実際にファイルとして残ることも無い（asUser への変更は全て
        // 破棄される）ため、都度衝突しない名前を作ることで根本的に防ぐ。
        const probeName = `.__ability_probe_${Date.now()}_${Math.random().toString(36).slice(2)}__`
        createFile(asUser, `${path}/${probeName}`)
      } else {
        writeFile(asUser, path, entry.content ?? '', 'overwrite')
      }
      return true
    }
    if (perm === 'execute') return checkExecutable(asUser, path)
    if (perm === 'delete') {
      const entry = statPath(asUser, path, { followSymlink: false })
      if (entry.type === 'dir') removeDir(asUser, path)
      else removeFile(asUser, path)
      return true
    }
    return false
  } catch {
    return false
  }
}

function matchesAbilityCheck(state: KernelState, check: AbilityCheck): boolean {
  const user = state.users.find((u) => u.name === check.user)
  if (user === undefined) return false
  for (const perm of check.can) {
    if (!checkPermission(state, user.uid, check.path, perm)) return false
  }
  for (const perm of check.cannot) {
    if (checkPermission(state, user.uid, check.path, perm)) return false
  }
  return true
}

function isGoalMet(state: KernelState, result: CommandResult, goal: Goal): boolean {
  if (goal.type === 'stdout') return result.stdout === goal.expected
  if (goal.type === 'fs') return matchesFsGoal(state, goal)
  return goal.checks.every((check) => matchesAbilityCheck(state, check))
}

export function runLine(session: Session, line: string): Session {
  if (session.status === 'cleared') return session

  let pipeline: ReturnType<typeof parsePipeline>
  try {
    pipeline = parsePipeline(line)
  } catch (e) {
    const output = { stdout: '', stderr: (e as Error).message, exitCode: 2 }
    return { ...session, rejected: null, history: [...session.history, { cwd: session.state.cwd, line, output }] }
  }

  const rejectedReason = isLineAllowed(pipeline, session.stage)
  if (rejectedReason !== null) return { ...session, rejected: rejectedReason }

  // プロンプトの cwd は実行前の値を記録する。cd はこの後 state.cwd を
  // 変えうるため、実行後の値を使うと過去の履歴行の表示が現在の cwd に
  // 引きずられてしまう。
  const cwdAtSubmit = session.state.cwd
  const { state, result } = execLine(SHELL, session.state, line)
  const cleared = isGoalMet(state, result, session.stage.goal)

  return {
    ...session,
    state,
    status: cleared ? 'cleared' : 'playing',
    commandCount: session.commandCount + 1,
    history: [...session.history, { cwd: cwdAtSubmit, line, output: result }],
    rejected: null,
  }
}

export function starsOfClear(session: Session): Stars {
  return starsFor(session.commandCount, session.stage.par)
}

function completePathToken(state: KernelState, token: string): string[] {
  const slashIndex = token.lastIndexOf('/')
  const dirPrefix = slashIndex === -1 ? '' : token.slice(0, slashIndex + 1)
  const dirPath = slashIndex === -1 ? '.' : token.slice(0, slashIndex) || '/'
  const namePrefix = slashIndex === -1 ? token : token.slice(slashIndex + 1)
  try {
    return listDir(state, dirPath)
      .filter((e) => e.name.startsWith(namePrefix))
      .map((e) => dirPrefix + e.name)
  } catch {
    return []
  }
}

/**
 * Tab 補完。入力の最初のトークンならステージで使えるコマンド名から、
 * それ以降ならカレントディレクトリの中身から補完する。候補が
 * ちょうど 1 つに絞れたときだけ補完後の文字列を返す（曖昧なら何もしない）。
 */
export function completeInput(session: Session, partial: string): string | null {
  const tokens = partial.split(' ')
  const last = tokens[tokens.length - 1]
  const candidates =
    tokens.length === 1
      ? session.stage.allowedCommands.filter((c) => c.startsWith(last))
      : completePathToken(session.state, last)
  if (candidates.length !== 1) return null
  tokens[tokens.length - 1] = candidates[0]
  return tokens.join(' ')
}
