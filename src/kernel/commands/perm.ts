import { changeGroup, changeMode, changeOwner, currentUserOf, statPath } from '../syscall'
import type { CommandFn } from '../types'
import { describeError, fail, linesOutput } from './helpers'

function parseOctalMode(spec: string): number | null {
  if (!/^[0-7]{3,4}$/.test(spec)) return null
  return parseInt(spec, 8)
}

function parseSymbolicMode(spec: string, currentMode: number): number | null {
  const match = spec.match(/^([ugoa]+)([+\-=])([rwx]+)$/)
  if (match === null) return null
  const [, who, op, perms] = match
  const targets = who.includes('a') ? ['u', 'g', 'o'] : [...new Set(who.split(''))]

  let permBits = 0
  if (perms.includes('r')) permBits |= 0o4
  if (perms.includes('w')) permBits |= 0o2
  if (perms.includes('x')) permBits |= 0o1

  let mode = currentMode
  for (const target of targets) {
    const shift = target === 'u' ? 6 : target === 'g' ? 3 : 0
    const mask = 0o7 << shift
    if (op === '+') mode |= permBits << shift
    else if (op === '-') mode &= ~(permBits << shift)
    else mode = (mode & ~mask) | (permBits << shift)
  }
  return mode
}

export const chmod: CommandFn = (state, args) => {
  const [spec, path] = args
  if (spec === undefined || path === undefined) {
    return { state, result: fail('chmod: モードとパスを指定すること') }
  }

  let currentMode: number
  try {
    currentMode = statPath(state, path).mode
  } catch (e) {
    return { state, result: fail(describeError('chmod', path, e)) }
  }

  const newMode = parseOctalMode(spec) ?? parseSymbolicMode(spec, currentMode)
  if (newMode === null) return { state, result: fail(`chmod: 認識できないモード: ${spec}`) }

  try {
    return { state: changeMode(state, path, newMode), result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('chmod', path, e)) }
  }
}

export const chown: CommandFn = (state, args) => {
  const [who, path] = args
  if (who === undefined || path === undefined) {
    return { state, result: fail('chown: 所有者とパスを指定すること') }
  }
  const user = state.users.find((u) => u.name === who)
  if (user === undefined) return { state, result: fail(`chown: ${who}: そのようなユーザーはいない`) }
  try {
    return { state: changeOwner(state, path, user.uid), result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('chown', path, e)) }
  }
}

export const chgrp: CommandFn = (state, args) => {
  const [gidSpec, path] = args
  if (gidSpec === undefined || path === undefined) {
    return { state, result: fail('chgrp: グループとパスを指定すること') }
  }
  const gid = Number(gidSpec)
  if (!Number.isFinite(gid)) return { state, result: fail(`chgrp: ${gidSpec}: 数値の gid を指定すること`) }
  try {
    return { state: changeGroup(state, path, gid), result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('chgrp', path, e)) }
  }
}

export const umask: CommandFn = (state, args) => {
  const spec = args[0]
  if (spec === undefined) {
    return { state, result: { stdout: linesOutput([state.umask.toString(8).padStart(4, '0')]), stderr: '', exitCode: 0 } }
  }
  // parseInt(spec, 8) は 8 進数として無効な桁（8, 9）が混ざっていても、
  // そこで読み取りを止めて手前までを解釈してしまう（例: parseInt('089', 8)
  // は 0 を返す）。chmod の parseOctalMode と同様、事前に桁を検証してから
  // parseInt する。検証しないと `umask 089` のような入力が静かに
  // `umask 0`（最も緩い設定）として解釈されてしまう。
  if (!/^[0-7]{1,4}$/.test(spec)) return { state, result: fail(`umask: ${spec}: 不正な値`) }
  return { state: { ...state, umask: parseInt(spec, 8) }, result: { stdout: '', stderr: '', exitCode: 0 } }
}

export const stat: CommandFn = (state, args) => {
  const path = args[0]
  if (path === undefined) return { state, result: fail('stat: パスを指定すること') }
  try {
    const entry = statPath(state, path)
    const lines = [
      `File: ${path}`,
      `Type: ${entry.type}`,
      `Mode: ${entry.mode.toString(8)}`,
      `Uid: ${entry.uid} Gid: ${entry.gid}`,
    ]
    return { state, result: { stdout: linesOutput(lines), stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('stat', path, e)) }
  }
}

export const whoami: CommandFn = (state) => {
  const user = currentUserOf(state)
  return { state, result: { stdout: linesOutput([user.name]), stderr: '', exitCode: 0 } }
}

export const id: CommandFn = (state) => {
  const user = currentUserOf(state)
  const supplementary = user.groups.filter((g) => g !== user.gid)
  const line = `uid=${user.uid}(${user.name}) gid=${user.gid} groups=${[user.gid, ...supplementary].join(',')}`
  return { state, result: { stdout: linesOutput([line]), stderr: '', exitCode: 0 } }
}

export const groups: CommandFn = (state) => {
  const user = currentUserOf(state)
  const supplementary = user.groups.filter((g) => g !== user.gid)
  return { state, result: { stdout: linesOutput([[user.gid, ...supplementary].join(' ')]), stderr: '', exitCode: 0 } }
}
