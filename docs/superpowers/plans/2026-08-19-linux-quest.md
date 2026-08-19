# LinuxQuest Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ブラウザで動く Linux コマンド・権限学習ゲームを作る。VimQuest の姉妹作。

**Architecture:** `kernel`（VFS + 権限判定 + シェル解釈。DOM 非依存の純粋 TypeScript）→ `stages`（JSON データ）→ `game`（進行とゴール判定）→ `ui`（描画と入力）の一方向依存。コマンドは `syscall` 層の関数だけを呼び、VFS を直接操作しない。

**Tech Stack:** Vite / TypeScript (strict) / Vitest / UI フレームワークなしの素の DOM

**Spec:** `docs/superpowers/specs/2026-08-19-linux-quest-design.md`

## この計画を読む前に: VimQuest からの教訓

姉妹作 VimQuest の開発で見つかった問題を、ここでは最初から計画に埋め込んである。実装者が同じ罠を踏まないよう、根拠として明記しておく。

1. **`npm test`（Vitest/esbuild）は型チェックをしない。** `noUnusedLocals` 違反や `vite.config.ts` の型エラーはテストが全部緑でも見逃される。`npm run build` を毎タスクの完了条件にする。
2. **`vite.config.ts` の `defineConfig` は `vite` からではなく `vitest/config` から取る。** `vite` 版は `test` キーを知らず `tsc --noEmit` が型エラーで落ちる。Task 1 から正しい形で作る。
3. **純粋関数の「常に新しい値を返す」は例外なく守る。** 入力の参照をそのまま返す関数は、将来のスナップショット機構（今回で言えば `undo` 相当は無いが、ゴール判定のスナップショット比較がある）を静かに壊す。
4. **境界条件のテストを最初から書く。** 「よくある入力」だけでなく「末尾」「空」「count 超過」に相当する形（今回なら「パスの中間ディレクトリが無い」「symlink が循環する」「親と子で権限が矛盾する」）を必ずテーブルに含める。
5. **正解を 1 つの値に固定しない。** `ability` ゴールは mode の値ではなく能力を検査する（設計 5.2 節参照）。テストの期待値も同様に、可能な範囲で「性質」を検証する形にする。
6. **ステージの想定解の検証は全探索にしない。** VimQuest で BFS 全探索が 8GB のヒープでも OOM した。特定のキー列（今回はコマンド列）を replay する形に最初から設計する（Task 15 参照）。
7. **キーボード入力は要素の種類で分岐する。** VimQuest は最後の最終レビューで「入力欄以外のボタンがキーボードで押せない」というブロッカーを出した。今回は Task 13 で `input.ts` を書く時点からこれを踏まえ、フォーカスがターミナル入力欄にあるときだけキーを奪う設計にする。
8. **バッファ相当の文字列（今回は標準出力・ファイル内容・ステージ文言）は必ず HTML エスケープしてから DOM に入れる。**

## Global Constraints

- TypeScript は `strict: true`。`any` を書かない。
- `src/kernel/` は DOM API・ブラウザ API を一切参照しない。`window` `document` `localStorage` の名前が出たら設計違反。
- `src/kernel/` の関数は全て純粋関数とする。引数を破壊的に変更しない。`Map` や配列を変更する際は必ず新しいインスタンスを作る。
- コマンド実装（`src/kernel/commands/*.ts`）は `src/kernel/vfs.ts` を直接 import してはならない。`src/kernel/syscall.ts` の関数だけを呼ぶ。
- 依存の向きは `ui → game → stages → kernel` の一方向のみ。逆向きの import を書かない。
- ファイルシステムの inode 番号は 1 始まりの整数とし、ルートディレクトリの inode 番号は常に `1` とする。
- パスは常に絶対パス（`/` 始まり）を基本とし、相対パスは `cwd` と結合してから絶対パスに正規化してから扱う。正規化は `.` `..` の解決と、末尾スラッシュの除去、連続スラッシュの圧縮を含む。
- キーは正規化済みの文字列で表す（UI 層）。印字可能文字は 1 文字、それ以外は `'Escape'` `'Enter'` `'Backspace'` `'Tab'` `'ArrowUp'` `'ArrowDown'` の 6 種のみを意味のあるキーとして扱う。
- コミットメッセージは日本語で書く。件名は 70 文字以内に収め、簡潔にする（下限はない）。
- **コミット前に `npm run build` を通すこと。** `npm test`（Vitest）は esbuild 変換なので型チェックをしない。型エラーやテストが緑でもビルドが赤ならタスクは未完了である。
- 各タスクの最後で必ずコミットする。

---

## File Structure

| ファイル | 責務 |
|---|---|
| `src/kernel/types.ts` | 全ての型定義。他の kernel ファイルはここから型を取る |
| `src/kernel/parseSolution.ts` | ステージの `solution` 文字列を行（コマンド）配列へ展開する。ステージ層とテストが使う |
| `src/kernel/vfs.ts` | inode ツリーに対する純粋な生成・パス解決・読み書き。権限を判定しない |
| `src/kernel/perm.ts` | アクセス判定（`canRead` `canWrite` `canExecute` `canDelete`）。バッファを変更しない |
| `src/kernel/syscall.ts` | `open` `read` `write` `create` `unlink` `mkdir` `stat` `chmod` `chown` `chgrp` 等。`vfs` と `perm` を合成する。コマンドが直接触れるのはここだけ |
| `src/kernel/parser.ts` | コマンドラインの字句解析（トークン分割、クォート、パイプ/リダイレクトの検出）。**FS 状態に触れない純粋な文字列処理** |
| `src/kernel/glob.ts` | glob パターン（`*` `?`）を正規表現へ変換する純粋関数。`shell.ts`（引数展開）と `commands/fsops.ts`（`find -name`）が共有する |
| `src/kernel/shell.ts` | パース結果を受け取り、glob パターンを `KernelState` に対して展開してからパイプラインを実行する。コマンド名 → 実装のディスパッチテーブルを持つ |
| `src/kernel/commands/helpers.ts` | 全コマンド共通のエラー変換とレスポンス生成（`ok` `fail` `linesOutput` `describeError` `tryRun` `tryMutate`） |
| `src/kernel/commands/nav.ts` | `pwd` `ls` `cd` `cat` |
| `src/kernel/commands/fsops.ts` | `mkdir` `touch` `rm` `rmdir` `cp` `mv` `ln` `find` |
| `src/kernel/commands/text1.ts` | `grep` `wc` `head` `tail` `sort` `uniq` |
| `src/kernel/commands/text2.ts` | `cut` `tr` `xargs` `sed` `awk` |
| `src/kernel/commands/perm.ts` | `chmod` `chown` `chgrp` `umask` `stat` `id` `whoami` `groups` |
| `src/stages/types.ts` | `Stage` `LoadedStage` の型 |
| `src/stages/loader.ts` | JSON の検証と `LoadedStage` への変換 |
| `src/stages/stages.json` | 全 24 ステージのデータ |
| `src/game/session.ts` | 1 ステージのプレイ状態。コマンド実行とゴール判定 |
| `src/game/scoring.ts` | ☆ 評価 |
| `src/game/progress.ts` | localStorage への進行保存 |
| `src/ui/render.ts` | ターミナルと HUD の描画 |
| `src/ui/input.ts` | ターミナル入力欄への `keydown` 購読（Enter 送信・履歴・Tab 補完）。window は購読しない |
| `src/ui/stageSelect.ts` | ステージ選択画面 |
| `src/ui/styles.css` | 配色とレイアウト |
| `src/main.ts` | 画面遷移の結線 |

---

## Task 1: プロジェクト基盤と型定義

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`
- Create: `src/kernel/types.ts`, `src/kernel/parseSolution.ts`
- Test: `tests/kernel/parseSolution.test.ts`

**Interfaces:**
- Consumes: なし（最初のタスク）
- Produces: 後続の全タスクが `src/kernel/types.ts` の型を import する。
  `WalkEntry` `SnapshotEntry` もここに置く（`vfs.ts` の出力と `stages` の
  スナップショットが共有する語彙のため、他の型と同じ場所に集約する）。
  `parseSolution(solution: string): string[]` を公開する（ステージデータと
  ソルバビリティテストの両方が使う）。

- [ ] **Step 1: プロジェクトを初期化して依存を入れる**

```bash
npm init -y
npm install --save-dev vite typescript vitest @types/node happy-dom
```

- [ ] **Step 2: 設定ファイルを 4 つ作る**

`package.json` の `scripts` と主要フィールドを書き換える:

```json
{
  "name": "linuxquest",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc --noEmit && vite build",
    "preview": "vite preview",
    "test": "vitest run",
    "test:watch": "vitest"
  }
}
```

`tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2022", "DOM"],
    "strict": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "noFallthroughCasesInSwitch": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "noEmit": true,
    "skipLibCheck": true
  },
  "include": ["src", "tests", "vite.config.ts"]
}
```

`vite.config.ts`（**`vitest/config` から `defineConfig` を取ること。`vite` から取ると
`test` キーが型に無く `tsc --noEmit` が `TS2769` で落ちる — VimQuest で実際に踏んだ罠）:

```ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
})
```

`index.html`:

```html
<!doctype html>
<html lang="ja">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>LinuxQuest</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

- [ ] **Step 3: `src/main.ts` に暫定スタブを置く**

Task 13 で本実装に差し替える。`vite build` が `index.html` のスクリプト参照を
解決できるようにするためだけの 2 行。

```ts
// Task 13 で本実装に差し替える暫定スタブ
console.log('LinuxQuest initialized')
```

- [ ] **Step 4: 型定義を書く**

`src/kernel/types.ts`:

```ts
export type Uid = number
export type Gid = number

export type User = { name: string; uid: Uid; gid: Gid; groups: Gid[] }

/** 12 bit: setuid(0o4000) setgid(0o2000) sticky(0o1000) + rwxrwxrwx */
export type Mode = number

export type InodeType = 'file' | 'dir' | 'symlink'

export type Inode = {
  type: InodeType
  uid: Uid
  gid: Gid
  mode: Mode
  content?: string // file のみ
  target?: string // symlink のみ。絶対パスとして解釈する
  children?: Map<string, number> // dir のみ。名前 → inode 番号
}

export type FileSystem = {
  inodes: Map<number, Inode>
  nextInodeNumber: number
}

export type KernelState = {
  fs: FileSystem
  cwd: string
  users: User[]
  currentUser: Uid
  umask: Mode // 新規作成物の mode から引く値。既定は 0o022
}

export type Permission = 'read' | 'write' | 'execute' | 'delete'

export class SyscallError extends Error {
  constructor(
    public code: 'ENOENT' | 'EACCES' | 'EEXIST' | 'ENOTDIR' | 'EISDIR' | 'ELOOP' | 'ENOTEMPTY' | 'EINVAL',
    message: string,
  ) {
    super(message)
  }
}

export type Redirect = { kind: 'overwrite' | 'append'; path: string }

export type SimpleCommand = { name: string; args: string[]; redirect: Redirect | null }

export type Pipeline = SimpleCommand[]

export type CommandResult = { stdout: string; stderr: string; exitCode: number }

export type CommandFn = (state: KernelState, args: string[], stdin: string) => {
  state: KernelState
  result: CommandResult
}

/** walkTree が返す 1 エントリ分の情報。ゴール判定・stat・ls が共通で使う語彙 */
export type WalkEntry = {
  inodeNumber: number
  type: InodeType
  uid: Uid
  gid: Gid
  mode: Mode
  content?: string
  target?: string
}

/** ステージの初期 FS や fs ゴールを表す、パス付きの 1 エントリ */
export type SnapshotEntry = {
  path: string
  type: InodeType
  uid: Uid
  gid: Gid
  mode: Mode
  content?: string
  target?: string
}
```

- [ ] **Step 5: `parseSolution` のテストを書く**

`tests/kernel/parseSolution.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { parseSolution } from '../../src/kernel/parseSolution'

describe('parseSolution', () => {
  it('改行区切りの各行を 1 コマンドとして返す', () => {
    expect(parseSolution('ls\ncd /home\ncat a.txt')).toEqual(['ls', 'cd /home', 'cat a.txt'])
  })

  it('空行を無視する', () => {
    expect(parseSolution('ls\n\n\ncd /home\n')).toEqual(['ls', 'cd /home'])
  })

  it('各行の前後の空白を取り除く', () => {
    expect(parseSolution('  ls -la  \n  cd /home  ')).toEqual(['ls -la', 'cd /home'])
  })

  it('パイプでつないだ 1 行は 1 コマンドとして数える', () => {
    expect(parseSolution('cat a.txt | grep foo | wc -l')).toEqual(['cat a.txt | grep foo | wc -l'])
  })

  it('空文字列は空配列になる', () => {
    expect(parseSolution('')).toEqual([])
    expect(parseSolution('   \n  \n')).toEqual([])
  })

  it('CRLF 改行も扱える', () => {
    expect(parseSolution('ls\r\ncd /home')).toEqual(['ls', 'cd /home'])
  })
})
```

- [ ] **Step 6: テストを実行して失敗を確認する**

```bash
npm test
```

Expected: FAIL — `Failed to resolve import "../../src/kernel/parseSolution"`

- [ ] **Step 7: `parseSolution` を実装する**

`src/kernel/parseSolution.ts`:

```ts
/**
 * solution 文字列（改行区切り、1 行 = 1 パイプライン）をコマンド列へ展開する。
 * par はこの配列の長さから導出する（データに持たせない）。
 */
export function parseSolution(solution: string): string[] {
  return solution
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}
```

- [ ] **Step 8: テストを実行して通ることを確認する**

```bash
npm test
```

Expected: PASS — 6 tests

- [ ] **Step 9: ビルドを確認する**

```bash
npm run build
```

Expected: `tsc --noEmit` がエラーなく終わり、`vite build` が成功する

- [ ] **Step 10: コミット**

```bash
git add -A
git commit -m "プロジェクト基盤と kernel の型定義・solution パーサを追加"
```

---

## Task 2: VFS プリミティブ

このタスクは inode ツリーに対する**構造操作のみ**を扱う。権限判定は一切しない
（`perm.ts` の責務）。パス解決の途中で `x` 権限を要求する規則（設計 3.2 節）は
このタスクでは実装しない。ここで作るのは「名前で 1 段だけ探す」until の
低レベル操作と、文字列としてのパス正規化である。

**ハードリンクの扱いに関する重要な設計判断:** inode の参照カウントは実装しない。
`rm` は該当ディレクトリの `children` からエントリを 1 つ消すだけで、
inode 自体は `inodes` map に残り続けてよい。他の名前（ハードリンク）から
まだ参照されていれば実害はなく、どこからも参照されなくなった孤立 inode も、
`walkTree`（ルートから辿れる範囲だけを見る）には決して現れないので
ゴール判定を汚さない。ステージ規模のデータでメモリを気にする必要もない。
これにより `rm` の実装が「ディレクトリエントリを消すだけ」で正しくなり、
ハードリンクの意味論を自然に満たす。

**Files:**
- Create: `src/kernel/vfs.ts`
- Test: `tests/kernel/vfs.test.ts`

**Interfaces:**
- Consumes: `types.ts` の `FileSystem` `Inode` `InodeType` `Uid` `Gid` `Mode`
- Produces: 以下を公開する。`perm.ts` と `syscall.ts` がこれらだけを使って
  ツリーを読み書きする。

```ts
createFileSystem(): FileSystem
getInode(fs: FileSystem, inodeNumber: number): Inode
lookupChild(fs: FileSystem, dirInodeNumber: number, name: string): number | null
createInode(fs: FileSystem, inode: NewInode): { fs: FileSystem; inodeNumber: number }
linkChild(fs: FileSystem, dirInodeNumber: number, name: string, childInodeNumber: number): FileSystem
unlinkChild(fs: FileSystem, dirInodeNumber: number, name: string): FileSystem
updateInode(fs: FileSystem, inodeNumber: number, patch: Partial<Inode>): FileSystem
walkTree(fs: FileSystem): Map<string, WalkEntry>
normalizePath(cwd: string, path: string): string
pathSegments(path: string): string[]
dirname(path: string): string
basename(path: string): string
buildFileSystem(entries: SnapshotEntry[]): FileSystem
```

`NewInode` は `children` を除いた `Inode`（dir なら `createInode` 内部で
空の `Map` を補う）。`WalkEntry` と `SnapshotEntry` は Task 1 の `types.ts` に
定義済みなので、ここでは import して使うだけでよい。

- [ ] **Step 1: 失敗するテストを書く**

`tests/kernel/vfs.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import {
  basename,
  buildFileSystem,
  createFileSystem,
  createInode,
  dirname,
  getInode,
  linkChild,
  lookupChild,
  normalizePath,
  pathSegments,
  unlinkChild,
  updateInode,
  walkTree,
} from '../../src/kernel/vfs'

describe('createFileSystem', () => {
  it('ルートを inode 番号 1 の空ディレクトリとして作る', () => {
    const fs = createFileSystem()
    const root = getInode(fs, 1)
    expect(root.type).toBe('dir')
    expect(root.children?.size).toBe(0)
  })
})

describe('createInode / linkChild / lookupChild', () => {
  it('ファイルを作りディレクトリに紐付けて探せる', () => {
    const fs0 = createFileSystem()
    const { fs: fs1, inodeNumber } = createInode(fs0, {
      type: 'file',
      uid: 1000,
      gid: 1000,
      mode: 0o644,
      content: 'hello',
    })
    const fs2 = linkChild(fs1, 1, 'a.txt', inodeNumber)
    expect(lookupChild(fs2, 1, 'a.txt')).toBe(inodeNumber)
    expect(lookupChild(fs2, 1, 'missing')).toBeNull()
  })

  it('同じ inode を 2 つの名前で参照できる（ハードリンク）', () => {
    const fs0 = createFileSystem()
    const { fs: fs1, inodeNumber } = createInode(fs0, {
      type: 'file',
      uid: 1000,
      gid: 1000,
      mode: 0o644,
      content: 'x',
    })
    const fs2 = linkChild(linkChild(fs1, 1, 'a', inodeNumber), 1, 'b', inodeNumber)
    expect(lookupChild(fs2, 1, 'a')).toBe(lookupChild(fs2, 1, 'b'))
  })

  it('入力の FileSystem を変更しない（純粋性）', () => {
    const fs0 = createFileSystem()
    const before = JSON.stringify([...getInode(fs0, 1).children!.entries()])
    const { fs: fs1, inodeNumber } = createInode(fs0, { type: 'file', uid: 0, gid: 0, mode: 0o644 })
    linkChild(fs1, 1, 'x', inodeNumber)
    expect(JSON.stringify([...getInode(fs0, 1).children!.entries()])).toBe(before)
    expect(getInode(fs0, 1).children?.size).toBe(0)
  })
})

describe('unlinkChild', () => {
  it('ディレクトリエントリを 1 つ消す', () => {
    const fs0 = createFileSystem()
    const { fs: fs1, inodeNumber } = createInode(fs0, { type: 'file', uid: 0, gid: 0, mode: 0o644 })
    const fs2 = linkChild(fs1, 1, 'a', inodeNumber)
    const fs3 = unlinkChild(fs2, 1, 'a')
    expect(lookupChild(fs3, 1, 'a')).toBeNull()
  })

  it('ハードリンクの片方を消してももう片方は残る', () => {
    const fs0 = createFileSystem()
    const { fs: fs1, inodeNumber } = createInode(fs0, {
      type: 'file',
      uid: 0,
      gid: 0,
      mode: 0o644,
      content: 'x',
    })
    const fs2 = linkChild(linkChild(fs1, 1, 'a', inodeNumber), 1, 'b', inodeNumber)
    const fs3 = unlinkChild(fs2, 1, 'a')
    expect(lookupChild(fs3, 1, 'a')).toBeNull()
    expect(lookupChild(fs3, 1, 'b')).toBe(inodeNumber)
    expect(getInode(fs3, inodeNumber).content).toBe('x')
  })
})

describe('updateInode', () => {
  it('mode だけを差し替えて他のフィールドを保つ', () => {
    const fs0 = createFileSystem()
    const { fs: fs1, inodeNumber } = createInode(fs0, {
      type: 'file',
      uid: 1000,
      gid: 1000,
      mode: 0o644,
      content: 'x',
    })
    const fs2 = updateInode(fs1, inodeNumber, { mode: 0o600 })
    const inode = getInode(fs2, inodeNumber)
    expect(inode.mode).toBe(0o600)
    expect(inode.content).toBe('x')
    expect(inode.uid).toBe(1000)
  })
})

describe('normalizePath', () => {
  it('絶対パスはそのまま正規化する', () => {
    expect(normalizePath('/home/alice', '/etc/passwd')).toBe('/etc/passwd')
  })

  it('相対パスは cwd と結合する', () => {
    expect(normalizePath('/home/alice', 'a.txt')).toBe('/home/alice/a.txt')
  })

  it('.. で親へ上がる', () => {
    expect(normalizePath('/home/alice/work', '../../bob')).toBe('/home/bob')
  })

  it('ルートより上へは上がらない', () => {
    expect(normalizePath('/', '../../..')).toBe('/')
  })

  it('. と連続スラッシュを吸収する', () => {
    expect(normalizePath('/home', './a//./b')).toBe('/home/a/b')
  })

  it('末尾スラッシュを取り除く', () => {
    expect(normalizePath('/', '/home/alice/')).toBe('/home/alice')
  })
})

describe('pathSegments / dirname / basename', () => {
  it('セグメントに分解する', () => {
    expect(pathSegments('/home/alice/a.txt')).toEqual(['home', 'alice', 'a.txt'])
    expect(pathSegments('/')).toEqual([])
  })

  it('dirname は親ディレクトリを返す', () => {
    expect(dirname('/home/alice/a.txt')).toBe('/home/alice')
    expect(dirname('/a.txt')).toBe('/')
  })

  it('basename は最後の要素を返す', () => {
    expect(basename('/home/alice/a.txt')).toBe('a.txt')
    expect(basename('/')).toBe('')
  })
})

describe('walkTree', () => {
  it('ルートから辿れる全パスを書き出す', () => {
    const fs0 = createFileSystem()
    const { fs: fs1, inodeNumber: dirIno } = createInode(fs0, { type: 'dir', uid: 0, gid: 0, mode: 0o755 })
    const fs2 = linkChild(fs1, 1, 'home', dirIno)
    const { fs: fs3, inodeNumber: fileIno } = createInode(fs2, {
      type: 'file',
      uid: 1000,
      gid: 1000,
      mode: 0o644,
      content: 'hi',
    })
    const fs4 = linkChild(fs3, dirIno, 'a.txt', fileIno)
    const tree = walkTree(fs4)
    expect(tree.get('/home/a.txt')).toMatchObject({ type: 'file', content: 'hi', inodeNumber: fileIno })
    expect(tree.has('/home')).toBe(true)
    expect(tree.has('/')).toBe(false) // ルート自身はパスとして書き出さない
  })

  it('どこからも参照されない孤立 inode は現れない', () => {
    const fs0 = createFileSystem()
    const { fs: fs1, inodeNumber } = createInode(fs0, { type: 'file', uid: 0, gid: 0, mode: 0o644 })
    // fs1 には作っただけでリンクしていないので walkTree には出ない
    void inodeNumber
    expect(walkTree(fs1).size).toBe(0)
  })
})

describe('buildFileSystem', () => {
  it('フラットなエントリ列から木を組み立てる', () => {
    const fs = buildFileSystem([
      { path: '/home', type: 'dir', uid: 0, gid: 0, mode: 0o755 },
      { path: '/home/alice', type: 'dir', uid: 1000, gid: 1000, mode: 0o700 },
      { path: '/home/alice/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' },
    ])
    const tree = walkTree(fs)
    expect(tree.get('/home/alice/a.txt')?.content).toBe('x')
  })

  it('親ディレクトリが明示されていないと例外を投げる', () => {
    expect(() =>
      buildFileSystem([{ path: '/home/alice/a.txt', type: 'file', uid: 0, gid: 0, mode: 0o644 }]),
    ).toThrow(/親ディレクトリ/)
  })

  it('エントリの順序に依存しない（親を後で書いても通る、ただし依存解決はしない前提を明記）', () => {
    // 設計上は「親が先」を要求する。この確認は例外パスの一貫性だけを見る
    expect(() =>
      buildFileSystem([
        { path: '/a/b.txt', type: 'file', uid: 0, gid: 0, mode: 0o644 },
        { path: '/a', type: 'dir', uid: 0, gid: 0, mode: 0o755 },
      ]),
    ).toThrow(/親ディレクトリ/)
  })
})
```

- [ ] **Step 2: テストを実行して失敗を確認する**

```bash
npm test -- vfs
```

Expected: FAIL — `Failed to resolve import "../../src/kernel/vfs"`

- [ ] **Step 3: 実装を書く**

`src/kernel/vfs.ts`:

```ts
import type { FileSystem, Inode, SnapshotEntry, WalkEntry } from './types'

type NewInode = Omit<Inode, 'children'> & { children?: Map<string, number> }

export function createFileSystem(): FileSystem {
  const root: Inode = { type: 'dir', uid: 0, gid: 0, mode: 0o755, children: new Map() }
  return { inodes: new Map([[1, root]]), nextInodeNumber: 2 }
}

export function getInode(fs: FileSystem, inodeNumber: number): Inode {
  const inode = fs.inodes.get(inodeNumber)
  if (inode === undefined) throw new Error(`inode ${inodeNumber} が存在しない`)
  return inode
}

export function lookupChild(fs: FileSystem, dirInodeNumber: number, name: string): number | null {
  const dir = getInode(fs, dirInodeNumber)
  if (dir.type !== 'dir' || dir.children === undefined) return null
  return dir.children.get(name) ?? null
}

export function createInode(fs: FileSystem, inode: NewInode): { fs: FileSystem; inodeNumber: number } {
  const inodeNumber = fs.nextInodeNumber
  const inodes = new Map(fs.inodes)
  inodes.set(inodeNumber, {
    ...inode,
    children: inode.type === 'dir' ? (inode.children ?? new Map()) : undefined,
  })
  return { fs: { inodes, nextInodeNumber: inodeNumber + 1 }, inodeNumber }
}

export function linkChild(
  fs: FileSystem,
  dirInodeNumber: number,
  name: string,
  childInodeNumber: number,
): FileSystem {
  const dir = getInode(fs, dirInodeNumber)
  if (dir.type !== 'dir') throw new Error('ディレクトリではない')
  const children = new Map(dir.children)
  children.set(name, childInodeNumber)
  const inodes = new Map(fs.inodes)
  inodes.set(dirInodeNumber, { ...dir, children })
  return { inodes, nextInodeNumber: fs.nextInodeNumber }
}

export function unlinkChild(fs: FileSystem, dirInodeNumber: number, name: string): FileSystem {
  const dir = getInode(fs, dirInodeNumber)
  if (dir.type !== 'dir') throw new Error('ディレクトリではない')
  const children = new Map(dir.children)
  children.delete(name)
  const inodes = new Map(fs.inodes)
  inodes.set(dirInodeNumber, { ...dir, children })
  return { inodes, nextInodeNumber: fs.nextInodeNumber }
}

export function updateInode(fs: FileSystem, inodeNumber: number, patch: Partial<Inode>): FileSystem {
  const inode = getInode(fs, inodeNumber)
  const inodes = new Map(fs.inodes)
  inodes.set(inodeNumber, { ...inode, ...patch })
  return { inodes, nextInodeNumber: fs.nextInodeNumber }
}

export function pathSegments(path: string): string[] {
  return path.split('/').filter((s) => s.length > 0)
}

export function normalizePath(cwd: string, path: string): string {
  const base = path.startsWith('/') ? path : `${cwd}/${path}`
  const stack: string[] = []
  for (const seg of pathSegments(base)) {
    if (seg === '.') continue
    if (seg === '..') {
      stack.pop()
      continue
    }
    stack.push(seg)
  }
  return '/' + stack.join('/')
}

export function dirname(path: string): string {
  const segs = pathSegments(path)
  segs.pop()
  return '/' + segs.join('/')
}

export function basename(path: string): string {
  const segs = pathSegments(path)
  return segs[segs.length - 1] ?? ''
}

/** ルート（inode 1）から辿れる全パスを書き出す。ルート自身は含まない */
export function walkTree(fs: FileSystem): Map<string, WalkEntry> {
  const out = new Map<string, WalkEntry>()
  function visit(inodeNumber: number, path: string): void {
    const inode = getInode(fs, inodeNumber)
    if (path !== '') {
      out.set(path, {
        inodeNumber,
        type: inode.type,
        uid: inode.uid,
        gid: inode.gid,
        mode: inode.mode,
        content: inode.content,
        target: inode.target,
      })
    }
    if (inode.type === 'dir' && inode.children !== undefined) {
      for (const [name, childNumber] of inode.children) {
        visit(childNumber, `${path}/${name}`)
      }
    }
  }
  visit(1, '')
  return out
}

/**
 * フラットなエントリ列から木を組み立てる。親ディレクトリは
 * 子より前に列挙されていなければならない（依存解決はしない）。
 * ステージ作者が意図しない既定値を持つ中間ディレクトリを
 * 生まないよう、あえて自動生成しない。
 */
export function buildFileSystem(entries: SnapshotEntry[]): FileSystem {
  let fs = createFileSystem()
  const inodeNumberOf = new Map<string, number>([['/', 1]])

  for (const entry of entries) {
    const parentPath = dirname(entry.path)
    const parentInodeNumber = inodeNumberOf.get(parentPath)
    if (parentInodeNumber === undefined) {
      throw new Error(`親ディレクトリが見つからない: ${entry.path} の親 ${parentPath}`)
    }
    const created = createInode(fs, {
      type: entry.type,
      uid: entry.uid,
      gid: entry.gid,
      mode: entry.mode,
      content: entry.content,
      target: entry.target,
    })
    fs = linkChild(created.fs, parentInodeNumber, basename(entry.path), created.inodeNumber)
    inodeNumberOf.set(entry.path, created.inodeNumber)
  }
  return fs
}
```

- [ ] **Step 4: テストを実行して通ることを確認する**

```bash
npm test
```

Expected: PASS — `parseSolution.test.ts` と `vfs.test.ts` の全件が緑

- [ ] **Step 5: ビルドを確認してコミット**

```bash
npm run build
git add -A
git commit -m "VFS プリミティブ（inode ツリーの構造操作）を追加"
```

---

## Task 3: 権限判定

このゲームの主題そのものにあたる層である。3 つのアクセスクラス
（所有者・グループ・その他）を判定し、`rwx` の 1 ビットが立っているかを見る。

**このタスクで扱わない複合規則（Task 4 で扱う）:**
sticky bit による削除の特例は「ディレクトリの sticky bit」と「削除対象ファイルの
所有者」の両方を要るため、ここでは実装しない。`canDeleteEntry` は
「親ディレクトリに書き込み権と通過権があるか」という基礎規則のみを見る。
sticky bit の上書きは `syscall.ts` の `unlink`/`rename` が
`canDeleteEntry` の結果に追加のガードとして重ねる。

**root の扱い:** uid 0 は特権ユーザーとする。読み取り・書き込みは常に許可する。
実行（ディレクトリの通過を含む）は、ディレクトリなら常に許可するが、
**ファイルの実行はどこかの実行ビットが 1 つでも立っていなければ root でも許可しない**
（実 Unix の挙動に合わせる。「実行ビットが 1 つも無いファイルは root でも動かせない」
という、しばしば見落とされる事実をテストで固定する）。

**Files:**
- Create: `src/kernel/perm.ts`
- Test: `tests/kernel/perm.test.ts`

**Interfaces:**
- Consumes: `types.ts` の `User` `Inode` `Uid`。`vfs.ts` には依存しない
  （`Inode` を直接受け取る設計にし、パス解決の関心を持ち込まない）。
- Produces:

```ts
canRead(user: User, inode: Inode): boolean
canWrite(user: User, inode: Inode): boolean
canExecute(user: User, inode: Inode): boolean
canDeleteEntry(user: User, dirInode: Inode): boolean
```

- [ ] **Step 1: 失敗するテストを書く**

`tests/kernel/perm.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { canDeleteEntry, canExecute, canRead, canWrite } from '../../src/kernel/perm'
import type { Inode, User } from '../../src/kernel/types'

const alice: User = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }
const bob: User = { name: 'bob', uid: 1001, gid: 1001, groups: [1001, 2000] }
const root: User = { name: 'root', uid: 0, gid: 0, groups: [0] }

function file(mode: number, uid = 1000, gid = 1000): Inode {
  return { type: 'file', uid, gid, mode }
}

function dir(mode: number, uid = 1000, gid = 1000): Inode {
  return { type: 'dir', uid, gid, mode, children: new Map() }
}

describe('アクセスクラスの判定', () => {
  it('所有者は所有者ビットで判定する', () => {
    expect(canRead(alice, file(0o600))).toBe(true)
    expect(canWrite(alice, file(0o600))).toBe(true)
    expect(canRead(alice, file(0o000))).toBe(false)
  })

  it('gid が一致すればグループビットで判定する', () => {
    expect(canRead(alice, file(0o640, 2000, 1000))).toBe(true)
    expect(canWrite(alice, file(0o640, 2000, 1000))).toBe(false)
  })

  it('groups に含まれていればグループビットで判定する', () => {
    expect(canRead(bob, file(0o640, 9999, 2000))).toBe(true)
  })

  it('所有者でもグループでもなければその他ビットで判定する', () => {
    expect(canRead(bob, file(0o604, 1000, 1000))).toBe(true)
    expect(canWrite(bob, file(0o604, 1000, 1000))).toBe(false)
  })

  it('所有者ビットが対象でも、他のビットは無視する', () => {
    // 所有者クラスに該当したら group/other ビットは一切見ない
    expect(canWrite(alice, file(0o066, 1000, 1000))).toBe(false)
  })
})

describe('root の特権', () => {
  it('読み書きは常に許可する', () => {
    expect(canRead(root, file(0o000))).toBe(true)
    expect(canWrite(root, file(0o000))).toBe(true)
  })

  it('ディレクトリの通過は常に許可する', () => {
    expect(canExecute(root, dir(0o000))).toBe(true)
  })

  it('ファイルは実行ビットが 1 つも無ければ root でも実行できない', () => {
    expect(canExecute(root, file(0o666))).toBe(false)
    expect(canExecute(root, file(0o601))).toBe(true)
  })
})

describe('canExecute（非 root）', () => {
  it('ディレクトリは通過権として判定する', () => {
    expect(canExecute(alice, dir(0o100))).toBe(true)
    expect(canExecute(alice, dir(0o600))).toBe(false)
  })

  it('ファイルは実行ビットとして判定する', () => {
    expect(canExecute(alice, file(0o744))).toBe(true)
    expect(canExecute(bob, file(0o744, 1000, 1000))).toBe(false)
  })
})

describe('canDeleteEntry（親ディレクトリの w + x のみを見る基礎規則）', () => {
  it('親ディレクトリに書き込み権と通過権があれば削除できる', () => {
    expect(canDeleteEntry(alice, dir(0o755))).toBe(true)
  })

  it('親ディレクトリに書き込み権が無ければ削除できない', () => {
    expect(canDeleteEntry(bob, dir(0o755, 1000, 1000))).toBe(false)
  })

  it('書き込み権があっても通過権が無ければ削除できない', () => {
    expect(canDeleteEntry(alice, dir(0o600))).toBe(false)
  })
})
```

- [ ] **Step 2: テストを実行して失敗を確認する**

```bash
npm test -- perm
```

Expected: FAIL — `Failed to resolve import "../../src/kernel/perm"`

- [ ] **Step 3: 実装を書く**

`src/kernel/perm.ts`:

```ts
import type { Inode, User } from './types'

type Bits = { read: boolean; write: boolean; execute: boolean }

function bitsFor(inode: Inode, user: User): Bits {
  let shift: number
  if (user.uid === inode.uid) {
    shift = 6 // 所有者ビット (rwx------)
  } else if (user.gid === inode.gid || user.groups.includes(inode.gid)) {
    shift = 3 // グループビット (---rwx---)
  } else {
    shift = 0 // その他ビット (------rwx)
  }
  const masked = (inode.mode >> shift) & 0o7
  return { read: (masked & 0o4) !== 0, write: (masked & 0o2) !== 0, execute: (masked & 0o1) !== 0 }
}

export function canRead(user: User, inode: Inode): boolean {
  if (user.uid === 0) return true
  return bitsFor(inode, user).read
}

export function canWrite(user: User, inode: Inode): boolean {
  if (user.uid === 0) return true
  return bitsFor(inode, user).write
}

export function canExecute(user: User, inode: Inode): boolean {
  if (user.uid === 0) {
    // root はディレクトリの通過は常に許可されるが、ファイルの実行は
    // どこかの実行ビットが立っていなければ許可されない（実 Unix の挙動）。
    if (inode.type === 'dir') return true
    return (inode.mode & 0o111) !== 0
  }
  return bitsFor(inode, user).execute
}

/**
 * 親ディレクトリの書き込み権と通過権だけを見る基礎規則。
 * sticky bit による上書きは syscall.ts 側で追加適用する。
 */
export function canDeleteEntry(user: User, dirInode: Inode): boolean {
  return canWrite(user, dirInode) && canExecute(user, dirInode)
}
```

- [ ] **Step 4: テストを実行して通ることを確認する**

```bash
npm test
```

Expected: PASS — `perm.test.ts` の全件が緑

- [ ] **Step 5: ビルドを確認してコミット**

```bash
npm run build
git add -A
git commit -m "権限判定（所有者・グループ・その他ビットと root 特権）を追加"
```

---

## Task 4: syscall 層

`vfs.ts` と `perm.ts` を合成し、パス文字列から実際の読み書きまでを行う層。
**コマンド実装がファイルシステムに触れる唯一の入口になる。**

### 4.1 パス解決の規則（実装前に必ず読むこと）

- パスの各要素を探すたびに、**そのディレクトリの `x`** を要求する。
  これは最終要素の 1 つ前までのディレクトリだけでなく、
  **最終要素そのものを格納しているディレクトリにも同様にかかる**。
  持っていなければ `ENOENT` を投げる（`EACCES` ではない — 存在の有無を
  区別させないためにあえて `ENOENT` にする、という設計判断であり、
  実際に権限が無いのか存在しないのか player には見分けがつかない。
  これが「知らないと詰む」ではなく「試行錯誤で気づく」体験を作る）。
- 特定の名前を**知っていて**探す操作は、そのディレクトリの `r` を要求しない。
  `r` が要るのは中身を**列挙する**（`ls`）ときだけである。
- symlink はディレクトリ経路の途中にあれば辿ってよい。最終要素については
  呼び出し側が `followSymlink` オプションで選ぶ。**辿る回数の上限は
  チェーン全体を通じて共有する 1 つのカウンタで管理する。** 個々の
  再帰呼び出しでカウンタをリセットしてはならない —
  そうしないと `a → b → a` のような循環を検出できずスタックオーバーフローする。
- 削除・リネームは対象自身の権限を見ない。親ディレクトリの `w` + `x`
  （sticky bit があれば追加で「所有者本人か root であること」）で決まる。
- `chmod` は所有者本人か root。`chgrp` は所有者本人なら**自分が所属する
  グループへのみ**、root なら任意のグループへ。`chown` は **root のみ**。
- `ls` の列挙結果は symlink を辿らない（symlink 自身の種別と参照先文字列を返す）。
  `cat` や `chmod` 等、中身や属性を扱う操作は既定で辿る。

**Files:**
- Create: `src/kernel/syscall.ts`
- Test: `tests/kernel/syscall.test.ts`

**Interfaces:**
- Consumes: `vfs.ts` の全関数、`perm.ts` の全関数、`types.ts` の型
- Produces: 後続の全コマンド実装（Task 7〜10）がこれらだけを呼ぶ。

```ts
resolvePath(state: KernelState, path: string, options?: { followSymlink?: boolean }): ResolvedPath
currentUserOf(state: KernelState): User
readFile(state: KernelState, path: string): string
writeFile(state: KernelState, path: string, content: string, redirectMode: 'overwrite' | 'append'): KernelState
createFile(state: KernelState, path: string): KernelState
makeDir(state: KernelState, path: string): KernelState
removeFile(state: KernelState, path: string): KernelState
removeDir(state: KernelState, path: string): KernelState
renamePath(state: KernelState, oldPath: string, newPath: string): KernelState
copyFile(state: KernelState, srcPath: string, dstPath: string): KernelState
hardLink(state: KernelState, targetPath: string, linkPath: string): KernelState
symLink(state: KernelState, targetPath: string, linkPath: string): KernelState
statPath(state: KernelState, path: string, options?: { followSymlink?: boolean }): WalkEntry
changeMode(state: KernelState, path: string, mode: number): KernelState
changeOwner(state: KernelState, path: string, uid: number): KernelState
changeGroup(state: KernelState, path: string, gid: number): KernelState
listDir(state: KernelState, path: string): Array<{ name: string; entry: WalkEntry }>
changeDirectory(state: KernelState, path: string): KernelState
checkExecutable(state: KernelState, path: string): boolean
```

`ResolvedPath` は `{ inodeNumber: number; parentInodeNumber: number; name: string }`。
`inodeNumber` が `-1` のときは「親までは解決できたが、その名前は存在しない」ことを表す
（新規作成系の呼び出し元が使う）。全ての関数は失敗時に `SyscallError` を投げる。

- [ ] **Step 1: 失敗するテストを書く**

`tests/kernel/syscall.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { buildFileSystem, updateInode } from '../../src/kernel/vfs'
import {
  changeDirectory,
  changeGroup,
  changeMode,
  changeOwner,
  checkExecutable,
  copyFile,
  createFile,
  hardLink,
  listDir,
  makeDir,
  readFile,
  removeDir,
  removeFile,
  renamePath,
  resolvePath,
  statPath,
  symLink,
  writeFile,
} from '../../src/kernel/syscall'
import type { KernelState, User } from '../../src/kernel/types'
import { SyscallError } from '../../src/kernel/types'

const alice: User = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }
const bob: User = { name: 'bob', uid: 1001, gid: 1001, groups: [1001] }
const root: User = { name: 'root', uid: 0, gid: 0, groups: [0] }

/**
 * ルート（inode 1）は buildFileSystem 経由だと root 所有・0o755 になる
 * （実 Unix と同じ既定値。vfs.ts の createFileSystem が決める）。
 * これは正しい挙動だが、alice を currentUser とする単体テストの大半は
 * 「ルート直下に新規作成できるか」自体を検証したいわけではないので、
 * ルートを世界書き込み可能にしてテストの本題に集中できるようにする。
 * ルート自身の権限を検証したいテストは、必要な mode を明示的に entries で
 * 別のディレクトリとして用意すること。
 */
function stateWith(
  entries: Parameters<typeof buildFileSystem>[0],
  currentUser = alice,
  cwd = '/',
): KernelState {
  const fs = updateInode(buildFileSystem(entries), 1, { mode: 0o777 })
  return {
    fs,
    cwd,
    users: [alice, bob, root],
    currentUser: currentUser.uid,
    umask: 0o022,
  }
}

describe('パス解決: x と r の使い分け', () => {
  it('中間ディレクトリに x があれば r が無くても最終ファイルを開ける', () => {
    const state = stateWith([
      { path: '/secret', type: 'dir', uid: 1001, gid: 1001, mode: 0o111 }, // r 無し x あり
      { path: '/secret/a.txt', type: 'file', uid: 1001, gid: 1001, mode: 0o644 },
    ])
    expect(readFile(state, '/secret/a.txt')).toBe('')
  })

  it('中間ディレクトリに x が無ければ、r があっても ENOENT になる', () => {
    const state = stateWith([
      { path: '/secret', type: 'dir', uid: 1001, gid: 1001, mode: 0o444 }, // r あり x 無し
      { path: '/secret/a.txt', type: 'file', uid: 1001, gid: 1001, mode: 0o644 },
    ])
    expect(() => readFile(state, '/secret/a.txt')).toThrow(SyscallError)
    try {
      readFile(state, '/secret/a.txt')
    } catch (e) {
      expect((e as SyscallError).code).toBe('ENOENT')
    }
  })

  it('r が無いディレクトリでも ls は失敗する（列挙には r が要る）', () => {
    const state = stateWith([{ path: '/secret', type: 'dir', uid: 1001, gid: 1001, mode: 0o111 }])
    expect(() => listDir(state, '/secret')).toThrow(SyscallError)
  })
})

describe('symlink', () => {
  it('symlink は読み書きで透過的に対象を指す', () => {
    const state = stateWith([
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'hello' },
      { path: '/link', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777, target: '/a.txt' },
    ])
    expect(readFile(state, '/link')).toBe('hello')
    const state2 = writeFile(state, '/link', 'bye', 'overwrite')
    expect(readFile(state2, '/a.txt')).toBe('bye')
  })

  it('ls は symlink 自身を辿らず種別として表示する', () => {
    const state = stateWith([
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/link', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777, target: '/a.txt' },
    ])
    const entries = listDir(state, '/')
    const link = entries.find((e) => e.name === 'link')
    expect(link?.entry.type).toBe('symlink')
    expect(link?.entry.target).toBe('/a.txt')
  })

  it('rm は symlink 自身を消し、対象は残す', () => {
    const state = stateWith([
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' },
      { path: '/link', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777, target: '/a.txt' },
    ])
    const state2 = removeFile(state, '/link')
    expect(readFile(state2, '/a.txt')).toBe('x')
    expect(() => statPath(state2, '/link')).toThrow(SyscallError)
  })

  it('循環した symlink は ELOOP になる', () => {
    const state = stateWith([
      { path: '/a', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777, target: '/b' },
      { path: '/b', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777, target: '/a' },
    ])
    try {
      readFile(state, '/a')
      throw new Error('ELOOP を期待した')
    } catch (e) {
      expect((e as SyscallError).code).toBe('ELOOP')
    }
  })
})

describe('削除は親ディレクトリの w + x で決まる', () => {
  it('ファイル自身に書き込み権が無くても、親ディレクトリに書き込み権があれば削除できる', () => {
    const state = stateWith([
      { path: '/dir', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/dir/readonly.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o444 },
    ])
    const state2 = removeFile(state, '/dir/readonly.txt')
    expect(() => statPath(state2, '/dir/readonly.txt')).toThrow(SyscallError)
  })

  it('ファイルが書き込み可能でも、親ディレクトリに書き込み権が無ければ削除できない', () => {
    const state = stateWith([
      { path: '/dir', type: 'dir', uid: 1000, gid: 1000, mode: 0o555 },
      { path: '/dir/writable.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o666 },
    ])
    expect(() => removeFile(state, '/dir/writable.txt')).toThrow(SyscallError)
  })
})

describe('sticky bit', () => {
  it('sticky なディレクトリでは、書き込み権があっても他人のファイルは消せない', () => {
    const state = stateWith(
      [
        { path: '/tmp', type: 'dir', uid: 0, gid: 0, mode: 0o1777 },
        { path: '/tmp/bob.txt', type: 'file', uid: 1001, gid: 1001, mode: 0o644 },
      ],
      alice,
    )
    expect(() => removeFile(state, '/tmp/bob.txt')).toThrow(SyscallError)
  })

  it('sticky なディレクトリでも自分のファイルは消せる', () => {
    const state = stateWith(
      [
        { path: '/tmp', type: 'dir', uid: 0, gid: 0, mode: 0o1777 },
        { path: '/tmp/alice.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      ],
      alice,
    )
    const state2 = removeFile(state, '/tmp/alice.txt')
    expect(() => statPath(state2, '/tmp/alice.txt')).toThrow(SyscallError)
  })

  it('root は sticky でも他人のファイルを消せる', () => {
    const state = stateWith(
      [
        { path: '/tmp', type: 'dir', uid: 0, gid: 0, mode: 0o1777 },
        { path: '/tmp/bob.txt', type: 'file', uid: 1001, gid: 1001, mode: 0o644 },
      ],
      root,
    )
    expect(() => removeFile(state, '/tmp/bob.txt')).not.toThrow()
  })
})

describe('chmod / chown / chgrp の権限差', () => {
  it('chmod は所有者本人ができる', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const state2 = changeMode(state, '/a.txt', 0o600)
    expect(statPath(state2, '/a.txt').mode).toBe(0o600)
  })

  it('chmod は所有者以外はできない', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1001, gid: 1001, mode: 0o644 }])
    expect(() => changeMode(state, '/a.txt', 0o600)).toThrow(SyscallError)
  })

  it('chgrp は所有者なら自分が所属するグループへ変更できる', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 9999, mode: 0o644 }])
    const state2 = changeGroup(state, '/a.txt', 1000)
    expect(statPath(state2, '/a.txt').gid).toBe(1000)
  })

  it('chgrp は所有者でも所属していないグループへは変更できない', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    expect(() => changeGroup(state, '/a.txt', 1001)).toThrow(SyscallError)
  })

  it('chown は所有者本人でもできない', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    expect(() => changeOwner(state, '/a.txt', 1001)).toThrow(SyscallError)
  })

  it('chown は root ならできる', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }], root)
    const state2 = changeOwner(state, '/a.txt', 1001)
    expect(statPath(state2, '/a.txt').uid).toBe(1001)
  })
})

describe('ハードリンクとシンボリックリンクの違い', () => {
  it('ln は同じ inode を指す名前を増やす', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }])
    const state2 = hardLink(state, '/a.txt', '/b.txt')
    expect(resolvePath(state2, '/a.txt').inodeNumber).toBe(resolvePath(state2, '/b.txt').inodeNumber)
  })

  it('cp 相当（別 inode に同内容をコピー）は inode が別になる', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }])
    const state2 = createFile(state, '/b.txt')
    const state3 = writeFile(state2, '/b.txt', 'x', 'overwrite')
    expect(resolvePath(state3, '/a.txt').inodeNumber).not.toBe(resolvePath(state3, '/b.txt').inodeNumber)
  })
})

describe('umask', () => {
  it('新規ファイルは 666 から umask を引いた mode になる', () => {
    const state = stateWith([])
    const state2 = createFile(state, '/a.txt')
    expect(statPath(state2, '/a.txt').mode).toBe(0o644) // 666 & ~022
  })

  it('新規ディレクトリは 777 から umask を引いた mode になる', () => {
    const state = stateWith([])
    const state2 = makeDir(state, '/d')
    expect(statPath(state2, '/d').mode).toBe(0o755) // 777 & ~022
  })
})

describe('renamePath', () => {
  it('移動先の親ディレクトリに書き込み権が無ければ失敗する', () => {
    const state = stateWith([
      { path: '/src.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/dst', type: 'dir', uid: 1001, gid: 1001, mode: 0o555 },
    ])
    expect(() => renamePath(state, '/src.txt', '/dst/x.txt')).toThrow(SyscallError)
  })
})

describe('rmdir', () => {
  it('空でないディレクトリは削除できない', () => {
    const state = stateWith([
      { path: '/d', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/d/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
    ])
    expect(() => removeDir(state, '/d')).toThrow(SyscallError)
  })
})

describe('changeDirectory', () => {
  it('通過できても対象自身に x が無ければ入れない', () => {
    // 親 / には x があるので resolvePath 自体は通るが、/locked 自身の x が無い
    const state = stateWith([{ path: '/locked', type: 'dir', uid: 1001, gid: 1001, mode: 0o644 }])
    expect(() => changeDirectory(state, '/locked')).toThrow(SyscallError)
  })

  it('x があれば cwd を更新する', () => {
    const state = stateWith([{ path: '/open', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 }])
    const state2 = changeDirectory(state, '/open')
    expect(state2.cwd).toBe('/open')
  })
})

describe('copyFile', () => {
  it('別 inode に同じ内容をコピーする', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o600, content: 'x' }])
    const state2 = copyFile(state, '/a.txt', '/b.txt')
    expect(resolvePath(state2, '/a.txt').inodeNumber).not.toBe(resolvePath(state2, '/b.txt').inodeNumber)
    expect(readFile(state2, '/b.txt')).toBe('x')
  })

  it('umask ではなくコピー元の mode をそのまま引き継ぐ', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o600, content: 'x' }])
    const state2 = copyFile(state, '/a.txt', '/b.txt')
    expect(statPath(state2, '/b.txt').mode).toBe(0o600)
  })

  it('コピー先の所有者はコピーを実行したユーザーになる', () => {
    const state = stateWith(
      [{ path: '/a.txt', type: 'file', uid: 1001, gid: 1001, mode: 0o644, content: 'x' }],
      alice,
    )
    const state2 = copyFile(state, '/a.txt', '/b.txt')
    expect(statPath(state2, '/b.txt').uid).toBe(1000)
  })
})

describe('checkExecutable', () => {
  it('実行ビットが立っているファイルは true', () => {
    const state = stateWith([{ path: '/a.sh', type: 'file', uid: 1000, gid: 1000, mode: 0o744 }])
    expect(checkExecutable(state, '/a.sh')).toBe(true)
  })

  it('実行ビットが無いファイルは false', () => {
    const state = stateWith([{ path: '/a.sh', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    expect(checkExecutable(state, '/a.sh')).toBe(false)
  })

  it('中間ディレクトリに x が無ければ false（例外にはしない）', () => {
    const state = stateWith([
      { path: '/locked', type: 'dir', uid: 1001, gid: 1001, mode: 0o644 },
      { path: '/locked/a.sh', type: 'file', uid: 1001, gid: 1001, mode: 0o755 },
    ])
    expect(checkExecutable(state, '/locked/a.sh')).toBe(false)
  })

  it('ディレクトリは changeDirectory と同じ基準で判定する', () => {
    const state = stateWith([{ path: '/d', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 }])
    expect(checkExecutable(state, '/d')).toBe(true)
  })
})

describe('symlink の作成', () => {
  it('相対パスの target はリンクの位置基準で絶対パスに変換する', () => {
    const state = stateWith([
      { path: '/a', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/a/target.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' },
    ])
    const state2 = symLink(state, 'target.txt', '/a/link')
    expect(readFile(state2, '/a/link')).toBe('x')
  })
})
```

- [ ] **Step 2: テストを実行して失敗を確認する**

```bash
npm test -- syscall
```

Expected: FAIL — `Failed to resolve import "../../src/kernel/syscall"`

- [ ] **Step 3: 実装を書く**

`src/kernel/syscall.ts`:

```ts
import { canDeleteEntry, canExecute, canRead, canWrite } from './perm'
import type { FileSystem, KernelState, Mode, Uid, User, WalkEntry } from './types'
import { SyscallError } from './types'
import { basename, createInode, dirname, getInode, linkChild, lookupChild, normalizePath, unlinkChild, updateInode } from './vfs'

const MAX_SYMLINK_DEPTH = 40

export type ResolvedPath = { inodeNumber: number; parentInodeNumber: number; name: string }

export function currentUserOf(state: KernelState): User {
  const user = state.users.find((u) => u.uid === state.currentUser)
  if (user === undefined) throw new Error(`currentUser ${state.currentUser} に対応する User が無い`)
  return user
}

export function resolvePath(
  state: KernelState,
  rawPath: string,
  options: { followSymlink?: boolean } = {},
): ResolvedPath {
  return resolveInternal(state, rawPath, options.followSymlink ?? false, 0)
}

function resolveInternal(
  state: KernelState,
  rawPath: string,
  followSymlink: boolean,
  depth: number,
): ResolvedPath {
  const path = normalizePath(state.cwd, rawPath)
  const segments = path.split('/').filter((s) => s.length > 0)
  const user = currentUserOf(state)
  if (segments.length === 0) throw new SyscallError('EACCES', 'ルートは対象にできない')

  let dirInodeNumber = 1
  for (let i = 0; i < segments.length - 1; i += 1) {
    dirInodeNumber = stepInto(state, dirInodeNumber, segments[i], user, depth)
  }

  const name = segments[segments.length - 1]
  const dirInode = getInode(state.fs, dirInodeNumber)
  if (dirInode.type !== 'dir') throw new SyscallError('ENOTDIR', `${name} の親がディレクトリではない`)
  if (!canExecute(user, dirInode)) {
    throw new SyscallError('ENOENT', `${path}: そのようなファイルやディレクトリはない`)
  }

  const rawChildNumber = lookupChild(state.fs, dirInodeNumber, name)
  if (rawChildNumber === null) return { inodeNumber: -1, parentInodeNumber: dirInodeNumber, name }
  if (!followSymlink) return { inodeNumber: rawChildNumber, parentInodeNumber: dirInodeNumber, name }

  return { inodeNumber: followSymlink_(state, rawChildNumber, depth), parentInodeNumber: dirInodeNumber, name }
}

function stepInto(state: KernelState, dirInodeNumber: number, name: string, user: User, depth: number): number {
  const dirInode = getInode(state.fs, dirInodeNumber)
  if (dirInode.type !== 'dir') throw new SyscallError('ENOTDIR', `${name} の親がディレクトリではない`)
  if (!canExecute(user, dirInode)) throw new SyscallError('ENOENT', 'そのようなファイルやディレクトリはない')
  const childNumber = lookupChild(state.fs, dirInodeNumber, name)
  if (childNumber === null) throw new SyscallError('ENOENT', 'そのようなファイルやディレクトリはない')
  const resolved = followSymlink_(state, childNumber, depth)
  if (getInode(state.fs, resolved).type !== 'dir') {
    throw new SyscallError('ENOTDIR', `${name} はディレクトリではない`)
  }
  return resolved
}

/** symlink 名を _ で分けるのは組み込みの Function.name 等と衝突しないため */
function followSymlink_(state: KernelState, inodeNumber: number, depth: number): number {
  const inode = getInode(state.fs, inodeNumber)
  if (inode.type !== 'symlink') return inodeNumber
  if (depth >= MAX_SYMLINK_DEPTH) throw new SyscallError('ELOOP', 'symlink が循環している')
  const resolved = resolveInternal(state, inode.target ?? '/', true, depth + 1)
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', 'symlink の参照先が無い')
  return resolved.inodeNumber
}

function applyUmask(base: Mode, state: KernelState): Mode {
  return base & ~state.umask
}

function canDeleteWithSticky(user: User, dirInode: ReturnType<typeof getInode>, targetInode: ReturnType<typeof getInode>): boolean {
  if (!canDeleteEntry(user, dirInode)) return false
  const sticky = (dirInode.mode & 0o1000) !== 0
  if (!sticky) return true
  return user.uid === 0 || user.uid === targetInode.uid
}

export function readFile(state: KernelState, path: string): string {
  const resolved = resolvePath(state, path, { followSymlink: true })
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなファイルはない`)
  const inode = getInode(state.fs, resolved.inodeNumber)
  if (inode.type !== 'file') throw new SyscallError('EISDIR', `${path} はファイルではない`)
  if (!canRead(currentUserOf(state), inode)) throw new SyscallError('EACCES', `${path}: 読み取り権限が無い`)
  return inode.content ?? ''
}

export function writeFile(
  state: KernelState,
  path: string,
  content: string,
  redirectMode: 'overwrite' | 'append',
): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: true })
  const user = currentUserOf(state)
  if (resolved.inodeNumber === -1) {
    const parentInode = getInode(state.fs, resolved.parentInodeNumber)
    if (!canWrite(user, parentInode)) throw new SyscallError('EACCES', `${path}: 作成できない`)
    const created = createInode(state.fs, {
      type: 'file',
      uid: user.uid,
      gid: user.gid,
      mode: applyUmask(0o666, state),
      content,
    })
    const fs = linkChild(created.fs, resolved.parentInodeNumber, resolved.name, created.inodeNumber)
    return { ...state, fs }
  }
  const inode = getInode(state.fs, resolved.inodeNumber)
  if (inode.type !== 'file') throw new SyscallError('EISDIR', `${path} はファイルではない`)
  if (!canWrite(user, inode)) throw new SyscallError('EACCES', `${path}: 書き込み権限が無い`)
  const nextContent = redirectMode === 'append' ? (inode.content ?? '') + content : content
  const fs = updateInode(state.fs, resolved.inodeNumber, { content: nextContent })
  return { ...state, fs }
}

export function createFile(state: KernelState, path: string): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: true })
  // 既に存在する場合は内容を変えないが、必ず新しい参照を返す
  // （入力の state をそのまま返すと呼び出し側が「変更なし」と参照比較で
  // 誤判定しうるため。純粋関数は常に新しいオブジェクトを返す規約）
  if (resolved.inodeNumber !== -1) return { ...state }
  const user = currentUserOf(state)
  const parentInode = getInode(state.fs, resolved.parentInodeNumber)
  if (!canWrite(user, parentInode)) throw new SyscallError('EACCES', `${path}: 作成できない`)
  const created = createInode(state.fs, {
    type: 'file',
    uid: user.uid,
    gid: user.gid,
    mode: applyUmask(0o666, state),
    content: '',
  })
  const fs = linkChild(created.fs, resolved.parentInodeNumber, resolved.name, created.inodeNumber)
  return { ...state, fs }
}

export function makeDir(state: KernelState, path: string): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: true })
  if (resolved.inodeNumber !== -1) throw new SyscallError('EEXIST', `${path}: 既に存在する`)
  const user = currentUserOf(state)
  const parentInode = getInode(state.fs, resolved.parentInodeNumber)
  if (!canWrite(user, parentInode)) throw new SyscallError('EACCES', `${path}: 作成できない`)
  const created = createInode(state.fs, {
    type: 'dir',
    uid: user.uid,
    gid: user.gid,
    mode: applyUmask(0o777, state),
  })
  const fs = linkChild(created.fs, resolved.parentInodeNumber, resolved.name, created.inodeNumber)
  return { ...state, fs }
}

export function removeFile(state: KernelState, path: string): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: false })
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなファイルはない`)
  const targetInode = getInode(state.fs, resolved.inodeNumber)
  if (targetInode.type === 'dir') throw new SyscallError('EISDIR', `${path} はディレクトリである`)
  const dirInode = getInode(state.fs, resolved.parentInodeNumber)
  const user = currentUserOf(state)
  if (!canDeleteWithSticky(user, dirInode, targetInode)) throw new SyscallError('EACCES', `${path}: 削除できない`)
  const fs = unlinkChild(state.fs, resolved.parentInodeNumber, resolved.name)
  return { ...state, fs }
}

export function removeDir(state: KernelState, path: string): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: false })
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなディレクトリはない`)
  if (resolved.inodeNumber === 1) throw new SyscallError('EACCES', 'ルートは削除できない')
  const targetInode = getInode(state.fs, resolved.inodeNumber)
  if (targetInode.type !== 'dir') throw new SyscallError('ENOTDIR', `${path} はディレクトリではない`)
  if ((targetInode.children?.size ?? 0) > 0) throw new SyscallError('ENOTEMPTY', `${path} は空でない`)
  const dirInode = getInode(state.fs, resolved.parentInodeNumber)
  const user = currentUserOf(state)
  if (!canDeleteWithSticky(user, dirInode, targetInode)) throw new SyscallError('EACCES', `${path}: 削除できない`)
  const fs = unlinkChild(state.fs, resolved.parentInodeNumber, resolved.name)
  return { ...state, fs }
}

/**
 * ancestorInodeNumber 自身、またはその配下（子・孫…）に candidateInodeNumber が
 * 含まれるかを判定する。renamePath の「移動元を移動先の祖先にできない」ガードで使う。
 *
 * これを「正規化した絶対パス文字列の前方一致」で行うと、シンボリックリンク経由の
 * 別名パスで抜け穴ができる。例えば `/L1 -> /` のとき、`/L1/a` は文字列上
 * `/a` の祖先関係が見えないが、実体の inode は `/a` と同じであり、
 * `renamePath('/L1/a', '/a/b')` は実質「`/a` を `/a/b` の下へ移動」という
 * 自己再帰的な移動になり、サブツリー全体がルートから切り離されて消失する
 * （ファズテストで実際に確認された）。inode 番号は経由したパス文字列に
 * 依存しない canonical な識別子なので、この抜け穴が生じない。
 */
function isDescendantInode(fs: FileSystem, ancestorInodeNumber: number, candidateInodeNumber: number): boolean {
  if (ancestorInodeNumber === candidateInodeNumber) return true
  const inode = getInode(fs, ancestorInodeNumber)
  if (inode.type !== 'dir' || inode.children === undefined) return false
  for (const childNumber of inode.children.values()) {
    if (isDescendantInode(fs, childNumber, candidateInodeNumber)) return true
  }
  return false
}

/**
 * mv/cp の宛先が「シンボリックリンク越しも含めて既存ディレクトリか」を判定する。
 * 壊れたシンボリックリンク（`symLink` は作成時にリンク先の存在を検証しないため
 * 作れてしまう）や循環したシンボリックリンクを `followSymlink: true` で解決
 * しようとすると `resolvePath` は ENOENT/ELOOP を投げるが、mv/cp の視点では
 * それは単に「既存ディレクトリではない（＝リンク自体を置き換える通常の
 * 移動/コピー先として扱ってよい）」というだけなので、ここで例外を握りつぶす。
 */
function isExistingDir(state: KernelState, path: string): boolean {
  try {
    const probe = resolvePath(state, path, { followSymlink: true })
    return probe.inodeNumber !== -1 && getInode(state.fs, probe.inodeNumber).type === 'dir'
  } catch {
    return false
  }
}

/**
 * mv 相当。移動先がシンボリックリンク越しも含めて既存ディレクトリの場合は
 * 「その中へ元の名前のまま移動する」（実 mv の挙動: `mv file dir/` は
 * `dir/file` になる。ディレクトリを別ディレクトリで上書きするのではない）。
 * この「宛先がディレクトリか」の判定はシンボリックリンクを辿って行う
 * （実 mv も `mv file symlink-to-dir` を「symlink の指す先の中へ移動」として扱う）。
 * ただし最終的な移動先そのもの（衝突チェック対象）はシンボリックリンクを
 * 辿らずに解決する — 既存のシンボリックリンクへ `mv` した場合、リンク先ではなく
 * リンク自体を置き換えるのが実 mv の挙動のため。
 *
 * ルート自体を移動元にすることは禁止する。過去に `resolvePath('/')` が
 * `{inodeNumber:1, parentInodeNumber:1, name:''}` を返すよう修正された結果、
 * ガード無しでは `renamePath('/', '/n')` が「ルートを自分自身の子として
 * unlink→link」してしまい、fs に循環構造ができて walkTree が
 * スタックオーバーフローする。
 *
 * 移動元が移動先の祖先になる場合（例: `/d` を `/d/sub` の下へ）は
 * `isDescendantInode` で拒否する。移動先が移動元と同一の inode に解決される
 * 場合（同一パス、またはハードリンクで同じ実体を指す別名）は POSIX の
 * rename(2) と同様に何もしない（無変更で返す）。
 */
export function renamePath(state: KernelState, oldPath: string, newPath: string): KernelState {
  const src = resolvePath(state, oldPath, { followSymlink: false })
  if (src.inodeNumber === -1) throw new SyscallError('ENOENT', `${oldPath}: そのようなファイルはない`)
  if (src.inodeNumber === 1) throw new SyscallError('EACCES', 'ルートは移動できない')

  const user = currentUserOf(state)
  const srcDirInode = getInode(state.fs, src.parentInodeNumber)
  const srcInode = getInode(state.fs, src.inodeNumber)
  if (!canDeleteWithSticky(user, srcDirInode, srcInode)) throw new SyscallError('EACCES', `${oldPath}: 移動できない`)

  // 移動先がシンボリックリンク越しも含めて既存ディレクトリなら、その中へ同じ名前で移動する
  let effectiveNewPath = newPath
  if (isExistingDir(state, newPath)) {
    effectiveNewPath = `${normalizePath(state.cwd, newPath)}/${src.name}`
  }

  const dst = resolvePath(state, effectiveNewPath, { followSymlink: false })

  if (isDescendantInode(state.fs, src.inodeNumber, dst.parentInodeNumber)) {
    throw new SyscallError('EACCES', `${newPath}: 自分自身の中には移動できない`)
  }
  if (dst.inodeNumber === src.inodeNumber) return { ...state }

  const dstDirInode = getInode(state.fs, dst.parentInodeNumber)
  if (!canWrite(user, dstDirInode)) throw new SyscallError('EACCES', `${newPath}: 作成できない`)

  if (dst.inodeNumber !== -1) {
    const existingInode = getInode(state.fs, dst.inodeNumber)
    if (existingInode.type === 'dir' && (existingInode.children?.size ?? 0) > 0) {
      throw new SyscallError('ENOTEMPTY', `${newPath} は空でない`)
    }
  }

  let fs = state.fs
  if (dst.inodeNumber !== -1) fs = unlinkChild(fs, dst.parentInodeNumber, dst.name)
  fs = unlinkChild(fs, src.parentInodeNumber, src.name)
  fs = linkChild(fs, dst.parentInodeNumber, dst.name, src.inodeNumber)
  return { ...state, fs }
}

/**
 * cp 用。新しい inode を作って内容をコピーする（ハードリンクにはしない）。
 * mode は umask を適用せず、コピー元の mode をそのまま引き継ぐ
 * （実 Unix の cp と同じ挙動。新規作成一般の umask 規則とは別扱いになる点に注意）。
 * 所有者はコピーを実行した現在のユーザーになる。
 *
 * 移動先がシンボリックリンク越しも含めて既存ディレクトリの場合は renamePath と
 * 同様、その中へ元の名前でコピーする（`cp file dir/` → `dir/file`）。
 * コピー先が（合成後も含めて）既存のディレクトリになる場合は EISDIR で拒否し、
 * 無条件 unlink による中身破壊を防ぐ。コピー元とコピー先が同一の inode に
 * 解決される場合（自分自身へのコピー）は実 cp と同様にエラーにする。
 * copyFile は常に新しい inode を作るだけで既存の inode を書き換えないため、
 * renamePath と違いディレクトリを自身の子孫へ「コピー」して破壊する経路は
 * 存在しない（そもそも srcInode.type === 'dir' は EISDIR で拒否済み）。
 */
export function copyFile(state: KernelState, srcPath: string, dstPath: string): KernelState {
  const src = resolvePath(state, srcPath, { followSymlink: true })
  if (src.inodeNumber === -1) throw new SyscallError('ENOENT', `${srcPath}: そのようなファイルはない`)
  const srcInode = getInode(state.fs, src.inodeNumber)
  if (srcInode.type === 'dir') throw new SyscallError('EISDIR', `${srcPath} はディレクトリである`)
  const user = currentUserOf(state)
  if (!canRead(user, srcInode)) throw new SyscallError('EACCES', `${srcPath}: 読み取り権限が無い`)

  let effectiveDstPath = dstPath
  if (isExistingDir(state, dstPath)) {
    effectiveDstPath = `${normalizePath(state.cwd, dstPath)}/${src.name}`
  }

  // followSymlink:true で inodeNumber を解決するのは、直後の自己コピー判定
  // （symlink 経由で自分自身を指している場合の EINVAL）と、symlink がディレクトリを
  // 指している場合の EISDIR 判定のためだけである。parentInodeNumber/name は
  // 常にこのパスの最終セグメント（symlink 自身の位置）を指すため、実際の
  // unlink/link は常にリンク自体を置き換える対象になる（リンク先には書き込まない）。
  // 壊れた/循環したリンクで resolvePath が例外を投げる場合は、isExistingDir と
  // 同じ理由でリンク自体を置き換える通常のコピー先として扱う
  let dst: ResolvedPath
  try {
    dst = resolvePath(state, effectiveDstPath, { followSymlink: true })
  } catch {
    dst = resolvePath(state, effectiveDstPath, { followSymlink: false })
  }

  if (dst.inodeNumber === src.inodeNumber) {
    throw new SyscallError('EINVAL', `${effectiveDstPath} と ${srcPath} は同一のファイルである`)
  }
  const dstDirInode = getInode(state.fs, dst.parentInodeNumber)
  if (!canWrite(user, dstDirInode)) throw new SyscallError('EACCES', `${effectiveDstPath}: 作成できない`)

  if (dst.inodeNumber !== -1 && getInode(state.fs, dst.inodeNumber).type === 'dir') {
    throw new SyscallError('EISDIR', `${effectiveDstPath} はディレクトリである`)
  }

  const created = createInode(state.fs, {
    type: 'file',
    uid: user.uid,
    gid: user.gid,
    mode: srcInode.mode,
    content: srcInode.content,
  })
  let fs = created.fs
  if (dst.inodeNumber !== -1) fs = unlinkChild(fs, dst.parentInodeNumber, dst.name)
  fs = linkChild(fs, dst.parentInodeNumber, dst.name, created.inodeNumber)
  return { ...state, fs }
}

export function hardLink(state: KernelState, targetPath: string, linkPath: string): KernelState {
  const target = resolvePath(state, targetPath, { followSymlink: true })
  if (target.inodeNumber === -1) throw new SyscallError('ENOENT', `${targetPath}: そのようなファイルはない`)
  if (getInode(state.fs, target.inodeNumber).type === 'dir') {
    throw new SyscallError('EISDIR', 'ディレクトリはハードリンクできない')
  }
  const link = resolvePath(state, linkPath, { followSymlink: false })
  if (link.inodeNumber !== -1) throw new SyscallError('EEXIST', `${linkPath}: 既に存在する`)
  const user = currentUserOf(state)
  const linkDirInode = getInode(state.fs, link.parentInodeNumber)
  if (!canWrite(user, linkDirInode)) throw new SyscallError('EACCES', `${linkPath}: 作成できない`)
  const fs = linkChild(state.fs, link.parentInodeNumber, link.name, target.inodeNumber)
  return { ...state, fs }
}

export function symLink(state: KernelState, targetPath: string, linkPath: string): KernelState {
  const link = resolvePath(state, linkPath, { followSymlink: false })
  if (link.inodeNumber !== -1) throw new SyscallError('EEXIST', `${linkPath}: 既に存在する`)
  const user = currentUserOf(state)
  const linkDirInode = getInode(state.fs, link.parentInodeNumber)
  if (!canWrite(user, linkDirInode)) throw new SyscallError('EACCES', `${linkPath}: 作成できない`)
  const absoluteLinkPath = normalizePath(state.cwd, linkPath)
  const absoluteTarget = targetPath.startsWith('/')
    ? targetPath
    : normalizePath(dirname(absoluteLinkPath), targetPath)
  const created = createInode(state.fs, {
    type: 'symlink',
    uid: user.uid,
    gid: user.gid,
    mode: 0o777,
    target: absoluteTarget,
  })
  const fs = linkChild(created.fs, link.parentInodeNumber, link.name, created.inodeNumber)
  return { ...state, fs }
}

export function statPath(
  state: KernelState,
  path: string,
  options: { followSymlink?: boolean } = { followSymlink: true },
): WalkEntry {
  const resolved = resolvePath(state, path, options)
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなファイルはない`)
  const inode = getInode(state.fs, resolved.inodeNumber)
  return {
    inodeNumber: resolved.inodeNumber,
    type: inode.type,
    uid: inode.uid,
    gid: inode.gid,
    mode: inode.mode,
    content: inode.content,
    target: inode.target,
  }
}

export function changeMode(state: KernelState, path: string, mode: number): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: true })
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなファイルはない`)
  const inode = getInode(state.fs, resolved.inodeNumber)
  const user = currentUserOf(state)
  if (user.uid !== 0 && user.uid !== inode.uid) {
    throw new SyscallError('EACCES', `${path}: 所有者でなければ変更できない`)
  }
  const fs = updateInode(state.fs, resolved.inodeNumber, { mode })
  return { ...state, fs }
}

export function changeGroup(state: KernelState, path: string, gid: number): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: true })
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなファイルはない`)
  const inode = getInode(state.fs, resolved.inodeNumber)
  const user = currentUserOf(state)
  if (user.uid !== 0) {
    if (user.uid !== inode.uid) throw new SyscallError('EACCES', `${path}: 所有者でなければ変更できない`)
    if (!(user.gid === gid || user.groups.includes(gid))) {
      throw new SyscallError('EACCES', '所属していないグループには変更できない')
    }
  }
  const fs = updateInode(state.fs, resolved.inodeNumber, { gid })
  return { ...state, fs }
}

export function changeOwner(state: KernelState, path: string, uid: Uid): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: true })
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなファイルはない`)
  const user = currentUserOf(state)
  if (user.uid !== 0) throw new SyscallError('EACCES', '所有者の変更は root のみ行える')
  const fs = updateInode(state.fs, resolved.inodeNumber, { uid })
  return { ...state, fs }
}

export function listDir(state: KernelState, path: string): Array<{ name: string; entry: WalkEntry }> {
  const resolved = resolvePath(state, path, { followSymlink: true })
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなディレクトリはない`)
  const dirInode = getInode(state.fs, resolved.inodeNumber)
  if (dirInode.type !== 'dir') throw new SyscallError('ENOTDIR', `${path} はディレクトリではない`)
  const user = currentUserOf(state)
  if (!canRead(user, dirInode)) throw new SyscallError('EACCES', `${path}: 読み取り権限が無い`)
  const out: Array<{ name: string; entry: WalkEntry }> = []
  for (const [name, childNumber] of dirInode.children ?? []) {
    const child = getInode(state.fs, childNumber)
    out.push({
      name,
      entry: {
        inodeNumber: childNumber,
        type: child.type,
        uid: child.uid,
        gid: child.gid,
        mode: child.mode,
        content: child.content,
        target: child.target,
      },
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * cd 専用。resolvePath は「対象を格納しているディレクトリ」の x しか見ないため、
 * ここでは対象ディレクトリ自身の x（＝そこへ入れるか）を追加でチェックする。
 * 「名前を知っていれば通れる」中間ディレクトリの規則と、「実際にそこへ移動できるか」は
 * 別の問いである。
 */
export function changeDirectory(state: KernelState, path: string): KernelState {
  const resolved = resolvePath(state, path, { followSymlink: true })
  if (resolved.inodeNumber === -1) throw new SyscallError('ENOENT', `${path}: そのようなディレクトリはない`)
  const inode = getInode(state.fs, resolved.inodeNumber)
  if (inode.type !== 'dir') throw new SyscallError('ENOTDIR', `${path} はディレクトリではない`)
  const user = currentUserOf(state)
  if (!canExecute(user, inode)) throw new SyscallError('EACCES', `${path}: 入れない`)
  return { ...state, cwd: normalizePath(state.cwd, path) }
}

/**
 * ability ゴール専用。「実行できるか」を検証する。プロセスを起動しないため、
 * ディレクトリなら「入れるか」（changeDirectory と同じ判定）、ファイルなら
 * 実行ビットが正しいアクセスクラスで立っているかを見る。例外を投げず
 * 真偽値を返す（呼び出し元の game 層が can/cannot の両方を試すため）。
 */
export function checkExecutable(state: KernelState, path: string): boolean {
  try {
    const resolved = resolvePath(state, path, { followSymlink: true })
    if (resolved.inodeNumber === -1) return false
    const inode = getInode(state.fs, resolved.inodeNumber)
    return canExecute(currentUserOf(state), inode)
  } catch {
    return false
  }
}
```

- [ ] **Step 4: テストを実行して通ることを確認する**

```bash
npm test
```

Expected: PASS — `syscall.test.ts` の全件が緑

- [ ] **Step 5: ビルドを確認してコミット**

```bash
npm run build
git add -A
git commit -m "syscall 層（パス解決・symlink 追跡・sticky bit・所有権変更）を追加"
```

---

## Task 5: コマンドラインの字句解析

**FS 状態に一切触れない純粋な文字列処理。** glob 展開はディレクトリの中身を
見る必要があるため、ここでは行わない（Task 6 の `shell.ts` が担当する）。

**Files:**
- Create: `src/kernel/parser.ts`
- Test: `tests/kernel/parser.test.ts`

**Interfaces:**
- Consumes: `types.ts` の `SimpleCommand` `Pipeline` `Redirect`
- Produces:

```ts
export class ParseError extends Error {}
parsePipeline(line: string): Pipeline
```

- [ ] **Step 1: 失敗するテストを書く**

`tests/kernel/parser.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { ParseError, parsePipeline } from '../../src/kernel/parser'

describe('parsePipeline: 基本', () => {
  it('コマンド名と引数を分割する', () => {
    expect(parsePipeline('ls -la /home')).toEqual([{ name: 'ls', args: ['-la', '/home'], redirect: null }])
  })

  it('連続する空白を 1 つの区切りとして扱う', () => {
    expect(parsePipeline('ls   -la')).toEqual([{ name: 'ls', args: ['-la'], redirect: null }])
  })
})

describe('parsePipeline: クォート', () => {
  it('ダブルクォート内の空白を 1 引数として保つ', () => {
    expect(parsePipeline('grep "hello world" a.txt')).toEqual([
      { name: 'grep', args: ['hello world', 'a.txt'], redirect: null },
    ])
  })

  it('シングルクォートも同様に扱う（変数展開はしないため区別不要）', () => {
    expect(parsePipeline("grep 'a b' x.txt")).toEqual([
      { name: 'grep', args: ['a b', 'x.txt'], redirect: null },
    ])
  })

  it('閉じていないクォートは例外を投げる', () => {
    expect(() => parsePipeline('grep "a')).toThrow(ParseError)
  })
})

describe('parsePipeline: パイプ', () => {
  it('空白なしのパイプも区切りとして認識する', () => {
    expect(parsePipeline('cat a.txt|grep foo|wc -l')).toEqual([
      { name: 'cat', args: ['a.txt'], redirect: null },
      { name: 'grep', args: ['foo'], redirect: null },
      { name: 'wc', args: ['-l'], redirect: null },
    ])
  })
})

describe('parsePipeline: リダイレクト', () => {
  it('> は上書き、>> は追記として解釈する', () => {
    expect(parsePipeline('cat a.txt > b.txt')).toEqual([
      { name: 'cat', args: ['a.txt'], redirect: { kind: 'overwrite', path: 'b.txt' } },
    ])
    expect(parsePipeline('cat a.txt >> b.txt')).toEqual([
      { name: 'cat', args: ['a.txt'], redirect: { kind: 'append', path: 'b.txt' } },
    ])
  })

  it('空白なしのリダイレクトも認識する', () => {
    expect(parsePipeline('cat a.txt>b.txt')).toEqual([
      { name: 'cat', args: ['a.txt'], redirect: { kind: 'overwrite', path: 'b.txt' } },
    ])
  })

  it('パイプラインの最後以外でのリダイレクトは例外を投げる', () => {
    expect(() => parsePipeline('cat a.txt > b.txt | wc -l')).toThrow(ParseError)
  })

  it('リダイレクト先が無ければ例外を投げる', () => {
    expect(() => parsePipeline('cat a.txt >')).toThrow(ParseError)
  })
})

describe('parsePipeline: 異常系', () => {
  it('空のコマンドは例外を投げる', () => {
    expect(() => parsePipeline('')).toThrow(ParseError)
    expect(() => parsePipeline('   ')).toThrow(ParseError)
  })

  it('パイプが先頭に来る場合は例外を投げる', () => {
    expect(() => parsePipeline('| ls')).toThrow(ParseError)
  })
})
```

- [ ] **Step 2: テストを実行して失敗を確認する**

```bash
npm test -- parser
```

Expected: FAIL — `Failed to resolve import "../../src/kernel/parser"`

- [ ] **Step 3: 実装を書く**

`src/kernel/parser.ts`:

```ts
import type { Pipeline, Redirect, SimpleCommand } from './types'

export class ParseError extends Error {}

type Token =
  | { kind: 'word'; value: string }
  | { kind: 'pipe' }
  | { kind: 'redirect'; mode: 'overwrite' | 'append' }

function tokenize(line: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  let current = ''
  let hasCurrent = false

  const flush = (): void => {
    if (hasCurrent) {
      tokens.push({ kind: 'word', value: current })
      current = ''
      hasCurrent = false
    }
  }

  while (i < line.length) {
    const ch = line[i]
    if (ch === ' ' || ch === '\t') {
      flush()
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      const quote = ch
      i += 1
      hasCurrent = true
      while (i < line.length && line[i] !== quote) {
        current += line[i]
        i += 1
      }
      if (i >= line.length) throw new ParseError(`閉じていない引用符: ${quote}`)
      i += 1
      continue
    }
    if (ch === '|') {
      flush()
      tokens.push({ kind: 'pipe' })
      i += 1
      continue
    }
    if (ch === '>') {
      flush()
      if (line[i + 1] === '>') {
        tokens.push({ kind: 'redirect', mode: 'append' })
        i += 2
      } else {
        tokens.push({ kind: 'redirect', mode: 'overwrite' })
        i += 1
      }
      continue
    }
    current += ch
    hasCurrent = true
    i += 1
  }
  flush()
  return tokens
}

function parseSimpleCommand(tokens: Token[], isLast: boolean): SimpleCommand {
  const words: string[] = []
  let redirect: Redirect | null = null

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]
    if (t.kind === 'word') {
      words.push(t.value)
      continue
    }
    if (t.kind === 'redirect') {
      if (!isLast) throw new ParseError('パイプラインの途中ではリダイレクトできない')
      const next = tokens[i + 1]
      if (next === undefined || next.kind !== 'word') throw new ParseError('リダイレクト先が無い')
      redirect = { kind: t.mode, path: next.value }
      i += 1
      continue
    }
    throw new ParseError('パイプはここに書けない')
  }
  if (words.length === 0) throw new ParseError('コマンドが空である')
  return { name: words[0], args: words.slice(1), redirect }
}

export function parsePipeline(line: string): Pipeline {
  const tokens = tokenize(line)
  if (tokens.length === 0) throw new ParseError('コマンドが空である')
  if (tokens[0].kind === 'pipe') throw new ParseError('パイプで始めることはできない')

  const groups: Token[][] = [[]]
  for (const t of tokens) {
    if (t.kind === 'pipe') groups.push([])
    else groups[groups.length - 1].push(t)
  }
  return groups.map((group, index) => parseSimpleCommand(group, index === groups.length - 1))
}
```

- [ ] **Step 4: テストを実行して通ることを確認する**

```bash
npm test
```

Expected: PASS — `parser.test.ts` の全件が緑

- [ ] **Step 5: ビルドを確認してコミット**

```bash
npm run build
git add -A
git commit -m "コマンドラインの字句解析（クォート・パイプ・リダイレクト）を追加"
```

---

## Task 6: シェル — glob 展開とパイプライン実行

glob パターンを正規表現へ変換する部分は `src/kernel/glob.ts` という
独立した純粋関数に切り出す。`shell.ts`（引数展開）と Task 8 の
`commands/fsops.ts`（`find -name`）の両方がこれを使うため、
どちらか一方に埋め込むと重複するか、奇妙な依存関係が生まれる。

**Files:**
- Create: `src/kernel/glob.ts`, `src/kernel/shell.ts`
- Test: `tests/kernel/glob.test.ts`, `tests/kernel/shell.test.ts`

**Interfaces:**
- Consumes（`glob.ts`）: なし。純粋な文字列処理
- Consumes（`shell.ts`）: `parser.ts` の `parsePipeline` `ParseError`、
  `syscall.ts` の `writeFile` `listDir`、`vfs.ts` の `normalizePath`、
  `glob.ts` の `globToRegExp`、`types.ts` の `CommandFn` `CommandResult` `KernelState`
- Produces（`glob.ts`）:

```ts
globToRegExp(pattern: string): RegExp
```

- Produces（`shell.ts`）:

```ts
type Shell = { commands: Record<string, CommandFn> }
createShell(commands: Record<string, CommandFn>): Shell
execLine(shell: Shell, state: KernelState, line: string): { state: KernelState; result: CommandResult }
```

コマンド名 → 実装のディスパッチテーブルは Task 7〜10 が個々のコマンドを
実装した後、Task 12（game 層）が組み立てて `createShell` に渡す。
このタスクでは**ダミーのコマンド**（`echo` 相当の最小実装をテスト内に用意する）
だけでテストする。実コマンドとの結線は行わない。

- [ ] **Step 1: 失敗するテストを書く（`glob.ts` から）**

`tests/kernel/glob.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { globToRegExp } from '../../src/kernel/glob'

describe('globToRegExp', () => {
  it('* は任意の 0 文字以上にマッチする', () => {
    const re = globToRegExp('*.txt')
    expect(re.test('a.txt')).toBe(true)
    expect(re.test('a.md')).toBe(false)
    expect(re.test('.txt')).toBe(true)
  })

  it('? は任意の 1 文字にマッチする', () => {
    const re = globToRegExp('a?.txt')
    expect(re.test('ab.txt')).toBe(true)
    expect(re.test('a.txt')).toBe(false)
    expect(re.test('abc.txt')).toBe(false)
  })

  it('正規表現の特殊文字はリテラルとして扱う', () => {
    const re = globToRegExp('a.txt')
    expect(re.test('aXtxt')).toBe(false)
    expect(re.test('a.txt')).toBe(true)
  })

  it('パターン全体に一致することを要求する（部分一致ではない）', () => {
    const re = globToRegExp('*.txt')
    expect(re.test('a.txt.bak')).toBe(false)
  })
})
```

- [ ] **Step 2: テストを実行して失敗を確認する**

```bash
npm test -- glob
```

Expected: FAIL — `Failed to resolve import "../../src/kernel/glob"`

- [ ] **Step 3: `glob.ts` を実装する**

`src/kernel/glob.ts`:

```ts
function escapeRegExpChar(ch: string): string {
  return /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch
}

/** glob パターン（* と ? のみ）を、全体一致を要求する正規表現へ変換する */
export function globToRegExp(pattern: string): RegExp {
  let out = '^'
  for (const ch of pattern) {
    if (ch === '*') out += '.*'
    else if (ch === '?') out += '.'
    else out += escapeRegExpChar(ch)
  }
  return new RegExp(`${out}$`)
}
```

- [ ] **Step 4: `glob.test.ts` が通ることを確認する**

```bash
npm test -- glob
```

Expected: PASS — `glob.test.ts` の全件が緑

- [ ] **Step 5: 失敗するテストを書く（`shell.ts` から）**

`tests/kernel/shell.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { createShell, execLine } from '../../src/kernel/shell'
import { buildFileSystem, updateInode } from '../../src/kernel/vfs'
import type { CommandFn, KernelState } from '../../src/kernel/types'

const alice = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }

// ルートは既定で root 所有・0o755 になる（vfs.ts の createFileSystem）。
// alice を currentUser とするテストでリダイレクト（> out.txt）がルート直下への
// 書き込みを試みるため、ルートの権限自体を検証する意図が無い限り世界書き込み
// 可能にしておく。
function stateWith(entries: Parameters<typeof buildFileSystem>[0], cwd = '/'): KernelState {
  const fs = updateInode(buildFileSystem(entries), 1, { mode: 0o777 })
  return { fs, cwd, users: [alice], currentUser: 1000, umask: 0o022 }
}

/** テスト専用のダミーコマンド群 */
const echo: CommandFn = (state, args) => ({ state, result: { stdout: args.join(' '), stderr: '', exitCode: 0 } })
const upper: CommandFn = (state, _args, stdin) => ({
  state,
  result: { stdout: stdin.toUpperCase(), stderr: '', exitCode: 0 },
})
const fakeLs: CommandFn = (state, args) => ({
  state,
  result: { stdout: `ls:${args.join(',')}`, stderr: '', exitCode: 0 },
})

describe('execLine: 単純実行', () => {
  it('コマンドを実行して標準出力を返す', () => {
    const shell = createShell({ echo })
    const state = stateWith([])
    const { result } = execLine(shell, state, 'echo hello world')
    expect(result.stdout).toBe('hello world')
    expect(result.exitCode).toBe(0)
  })

  it('未知のコマンドはエラーにする', () => {
    const shell = createShell({})
    const { result } = execLine(shell, stateWith([]), 'nope')
    expect(result.exitCode).toBe(127)
    expect(result.stderr).toContain('nope')
  })

  it('コマンド実装が想定外の例外を投げても execLine 自体は例外を投げない', () => {
    const broken: CommandFn = () => {
      throw new Error('boom')
    }
    const shell = createShell({ broken })
    const { result } = execLine(shell, stateWith([]), 'broken')
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('boom')
  })
})

describe('execLine: パイプ', () => {
  it('前段の標準出力が次段の標準入力になる', () => {
    const shell = createShell({ echo, upper })
    const { result } = execLine(shell, stateWith([]), 'echo hi | upper')
    expect(result.stdout).toBe('HI')
  })
})

describe('execLine: リダイレクト', () => {
  it('> でファイルに書き込み、画面には出さない', () => {
    const shell = createShell({ echo })
    const { state, result } = execLine(shell, stateWith([]), 'echo hi > out.txt')
    expect(result.stdout).toBe('')
    const fs = state.fs
    const entries = [...fs.inodes.values()]
    expect(entries.some((e) => e.content === 'hi')).toBe(true)
  })

  it('>> は追記する', () => {
    const shell = createShell({ echo })
    const state1 = execLine(shell, stateWith([]), 'echo a > out.txt').state
    const state2 = execLine(shell, state1, 'echo b >> out.txt').state
    const content = [...state2.fs.inodes.values()].find((e) => e.type === 'file')?.content
    expect(content).toBe('ab')
  })

  it('リダイレクト先が既存のディレクトリなら例外を投げずエラーを返す', () => {
    const shell = createShell({ echo })
    const state = stateWith([{ path: '/sub', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 }])
    const { result } = execLine(shell, state, 'echo hi > sub')
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr.length).toBeGreaterThan(0)
  })
})

describe('execLine: glob 展開', () => {
  it('* をディレクトリの中身に展開する', () => {
    const shell = createShell({ fakeLs: fakeLs })
    const state = stateWith([
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/b.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/c.md', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
    ])
    const { result } = execLine(shell, state, 'fakeLs *.txt')
    expect(result.stdout).toBe('ls:a.txt,b.txt')
  })

  it('マッチが無ければパターンをそのまま渡す', () => {
    const shell = createShell({ fakeLs: fakeLs })
    const state = stateWith([])
    const { result } = execLine(shell, state, 'fakeLs *.zzz')
    expect(result.stdout).toBe('ls:*.zzz')
  })

  it('ドットファイルは明示的なパターンでなければ除外する', () => {
    const shell = createShell({ fakeLs: fakeLs })
    const state = stateWith([
      { path: '/.hidden', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
    ])
    const { result } = execLine(shell, state, 'fakeLs *')
    expect(result.stdout).toBe('ls:a.txt')
  })
})

describe('execLine: パースエラー', () => {
  it('パースに失敗したら stderr に理由を返し例外は投げない', () => {
    const shell = createShell({ echo })
    const { result } = execLine(shell, stateWith([]), 'echo "unterminated')
    expect(result.exitCode).toBe(2)
    expect(result.stderr.length).toBeGreaterThan(0)
  })
})
```

- [ ] **Step 6: テストを実行して失敗を確認する**

```bash
npm test -- shell
```

Expected: FAIL — `Failed to resolve import "../../src/kernel/shell"`

- [ ] **Step 7: 実装を書く**

`src/kernel/shell.ts`:

```ts
import { globToRegExp } from './glob'
import { ParseError, parsePipeline } from './parser'
import { writeFile, listDir } from './syscall'
import type { CommandFn, CommandResult, KernelState } from './types'
import { SyscallError } from './types'
import { normalizePath } from './vfs'

export type Shell = { commands: Record<string, CommandFn> }

export function createShell(commands: Record<string, CommandFn>): Shell {
  return { commands }
}

/** グロブパターンをディレクトリの中身へ展開する。マッチが無ければ元の文字列を返す */
function expandGlob(state: KernelState, word: string): string[] {
  if (!/[*?]/.test(word)) return [word]

  const slashIndex = word.lastIndexOf('/')
  const dirPrefix = slashIndex === -1 ? '' : word.slice(0, slashIndex + 1)
  const pattern = slashIndex === -1 ? word : word.slice(slashIndex + 1)
  const listPath = slashIndex === -1 ? '.' : word.slice(0, slashIndex) || '/'

  let entries: Array<{ name: string }>
  try {
    entries = listDir(state, normalizePath(state.cwd, listPath))
  } catch {
    return [word]
  }

  const regex = globToRegExp(pattern)
  const matches = entries
    .filter((e) => {
      if (e.name.startsWith('.') && !pattern.startsWith('.')) return false
      return regex.test(e.name)
    })
    .map((e) => dirPrefix + e.name)
    .sort()

  return matches.length > 0 ? matches : [word]
}

export function execLine(
  shell: Shell,
  state: KernelState,
  line: string,
): { state: KernelState; result: CommandResult } {
  let pipeline
  try {
    pipeline = parsePipeline(line)
  } catch (e) {
    const message = e instanceof ParseError ? e.message : String(e)
    return { state, result: { stdout: '', stderr: message, exitCode: 2 } }
  }

  let currentState = state
  let stdin = ''
  let lastResult: CommandResult = { stdout: '', stderr: '', exitCode: 0 }

  for (const cmd of pipeline) {
    const fn = shell.commands[cmd.name]
    if (fn === undefined) {
      lastResult = { stdout: '', stderr: `${cmd.name}: コマンドが見つからない`, exitCode: 127 }
      break
    }
    const expandedArgs = cmd.args.flatMap((a) => expandGlob(currentState, a))
    // CommandFn は「例外を投げない」契約だが、describeError（commands/helpers.ts）は
    // 想定外の非 SyscallError を意図的に再スローする設計になっている（本物のバグを
    // 隠さないため）。この契約が個々のコマンド実装のミスで破られても execLine 全体は
    // クラッシュしないよう、ここが最後の安全網になる。
    let result: CommandResult
    try {
      const stepResult = fn(currentState, expandedArgs, stdin)
      currentState = stepResult.state
      result = stepResult.result
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      lastResult = { stdout: '', stderr: `${cmd.name}: 内部エラー: ${message}`, exitCode: 1 }
      break
    }
    lastResult = result
    stdin = result.stdout

    if (cmd.redirect !== null) {
      // writeFile はリダイレクト先がディレクトリだったり書き込み権限が無ければ
      // SyscallError を投げる。execLine は parsePipeline の ParseError と同様、
      // 例外を投げず必ず { state, result } を返す契約なので、ここも握りつぶして
      // CommandResult 化する（UI 層・game 層がこの契約に依存する）。
      try {
        currentState = writeFile(currentState, cmd.redirect.path, result.stdout, cmd.redirect.kind)
        lastResult = { ...result, stdout: '' }
      } catch (e) {
        const message = e instanceof SyscallError ? e.message : String(e)
        lastResult = { stdout: '', stderr: message, exitCode: 1 }
      }
    }
  }

  return { state: currentState, result: lastResult }
}
```

- [ ] **Step 8: テストを実行して通ることを確認する**

```bash
npm test
```

Expected: PASS — `glob.test.ts` と `shell.test.ts` の全件が緑

- [ ] **Step 9: ビルドを確認してコミット**

```bash
npm run build
git add -A
git commit -m "glob マッチングとシェル層（パイプライン実行・ディスパッチ）を追加"
```

---

## Task 7: コマンド共通ヘルパーとナビゲーション系コマンド

`CommandFn` は例外を投げてはならない（`shell.ts` はコマンドが例外を投げない前提で
書かれている）。`syscall.ts` は `SyscallError` を投げるので、全コマンドが
同じ変換ロジックを重複させないよう、ここで共通ヘルパーを作る。

**Files:**
- Create: `src/kernel/commands/helpers.ts`, `src/kernel/commands/nav.ts`
- Test: `tests/kernel/commands/nav.test.ts`

**Interfaces:**
- Consumes: `syscall.ts` の全関数、`types.ts` の `CommandFn` `CommandResult` `SyscallError`
- Produces:

```ts
// helpers.ts
linesOutput(lines: string[]): string
ok(stdout: string): CommandResult
fail(stderr: string, exitCode?: number): CommandResult
describeError(command: string, path: string, e: unknown): string
tryRun(state: KernelState, command: string, path: string, fn: () => string): { state: KernelState; result: CommandResult }
tryMutate(state: KernelState, command: string, path: string, fn: () => KernelState): { state: KernelState; result: CommandResult }
readInput(state: KernelState, command: string, path: string | undefined, stdin: string): InputResult
splitLines(content: string): string[]

// nav.ts
pwd: CommandFn
ls: CommandFn
cd: CommandFn
cat: CommandFn
```

`linesOutput` は行の配列を「各行 + `\n`」の文字列に変換する（実 Unix の
ユーティリティと同じく、最終行にも改行を付ける）。`wc -l` が改行の数を
数えれば済むようにするための約束事である。

- [ ] **Step 1: 失敗するテストを書く**

`tests/kernel/commands/nav.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { cat, cd, ls, pwd } from '../../../src/kernel/commands/nav'
import { buildFileSystem } from '../../../src/kernel/vfs'
import type { KernelState } from '../../../src/kernel/types'

const alice = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }
const bob = { name: 'bob', uid: 1001, gid: 1001, groups: [1001] }

function stateWith(entries: Parameters<typeof buildFileSystem>[0], cwd = '/'): KernelState {
  return { fs: buildFileSystem(entries), cwd, users: [alice, bob], currentUser: 1000, umask: 0o022 }
}

describe('pwd', () => {
  it('現在の cwd を返す', () => {
    const { result } = pwd(stateWith([], '/home/alice'), [], '')
    expect(result.stdout).toBe('/home/alice\n')
  })
})

describe('ls', () => {
  it('ディレクトリの中身を改行区切りで返す', () => {
    const state = stateWith([
      { path: '/b.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
    ])
    const { result } = ls(state, [], '')
    expect(result.stdout).toBe('a.txt\nb.txt\n')
  })

  it('読み取り権限が無ければエラーメッセージを返す（例外は投げない）', () => {
    const state = stateWith([{ path: '/secret', type: 'dir', uid: 1001, gid: 1001, mode: 0o111 }])
    const { result } = ls(state, ['/secret'], '')
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('secret')
  })

  it('-l を渡すと mode の 10 文字表記を含む', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { result } = ls(state, ['-l'], '')
    expect(result.stdout).toContain('-rw-r--r--')
  })

  it('-l は symlink を \'l\' と対象パス付きで表示する', () => {
    const state = stateWith([
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/link', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777, target: '/a.txt' },
    ])
    const { result } = ls(state, ['-l'], '')
    expect(result.stdout).toContain('lrwxrwxrwx')
    expect(result.stdout).toContain('link -> /a.txt')
  })
})

describe('cd', () => {
  it('cwd を変更する', () => {
    const state = stateWith([{ path: '/home', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 }])
    const { state: next } = cd(state, ['/home'], '')
    expect(next.cwd).toBe('/home')
  })

  it('存在しないディレクトリはエラーにし cwd を変えない', () => {
    const state = stateWith([])
    const { state: next, result } = cd(state, ['/nope'], '')
    expect(next.cwd).toBe('/')
    expect(result.exitCode).not.toBe(0)
  })
})

describe('cat', () => {
  it('ファイルの内容を返す', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'hi' }])
    const { result } = cat(state, ['/a.txt'], '')
    expect(result.stdout).toBe('hi')
  })

  it('複数ファイルを連結する', () => {
    const state = stateWith([
      { path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'a' },
      { path: '/b.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'b' },
    ])
    const { result } = cat(state, ['/a.txt', '/b.txt'], '')
    expect(result.stdout).toBe('ab')
  })

  it('読み取り権限が無ければエラーを返す', () => {
    const state = stateWith([{ path: '/secret.txt', type: 'file', uid: 1001, gid: 1001, mode: 0o600 }])
    const { result } = cat(state, ['/secret.txt'], '')
    expect(result.exitCode).not.toBe(0)
  })
})
```

- [ ] **Step 2: テストを実行して失敗を確認する**

```bash
npm test -- commands/nav
```

Expected: FAIL — `Failed to resolve import ".../commands/nav"`

- [ ] **Step 3: 実装を書く**

`src/kernel/commands/helpers.ts`:

```ts
import { readFile } from '../syscall'
import { SyscallError } from '../types'
import type { CommandResult, KernelState } from '../types'

export function linesOutput(lines: string[]): string {
  return lines.length === 0 ? '' : lines.join('\n') + '\n'
}

export function ok(stdout: string): CommandResult {
  return { stdout, stderr: '', exitCode: 0 }
}

export function fail(stderr: string, exitCode = 1): CommandResult {
  return { stdout: '', stderr, exitCode }
}

/**
 * syscall.ts の SyscallError.message は既に発生源のパスを含む形で
 * 組み立てられている（例: `${path}: そのようなファイルはない`）。
 * かつて存在した REASON マップ + 呼び出し側が渡す path 引数の組み合わせは、
 * mv/cp/ln のように「操作対象のパスが複数あり、実際に失敗した側と
 * 呼び出し側が決め打ちで渡す path が食い違いうる」コマンドで、
 * 常に間違った方のパスをエラーメッセージに表示してしまう欠陥があった
 * （例: `ln 存在しないtarget existingLinkPath` が「リンク元」ではなく
 * 常に `linkPath` を「存在しない」と誤表示する）。e.message が既に
 * 正しいパスを持っているので、それをそのまま使うのが正しい。
 * path 引数は呼び出し側のインターフェースを変えないために残すが未使用。
 */
export function describeError(command: string, _path: string, e: unknown): string {
  if (e instanceof SyscallError) return `${command}: ${e.message}`
  throw e
}

export function tryRun(
  state: KernelState,
  command: string,
  path: string,
  fn: () => string,
): { state: KernelState; result: CommandResult } {
  try {
    return { state, result: ok(fn()) }
  } catch (e) {
    return { state, result: fail(describeError(command, path, e)) }
  }
}

export function tryMutate(
  state: KernelState,
  command: string,
  path: string,
  fn: () => KernelState,
): { state: KernelState; result: CommandResult } {
  try {
    return { state: fn(), result: ok('') }
  } catch (e) {
    return { state, result: fail(describeError(command, path, e)) }
  }
}

export type InputResult = { ok: true; content: string } | { ok: false; result: CommandResult }

/**
 * `cmd [flags] [file]` という形のコマンド（wc / head / tail / sort / uniq）が
 * 共有する入力解決ロジック。ファイル引数があればその内容を、
 * 無ければ標準入力（パイプの前段の出力）を対象にする。
 */
export function readInput(
  state: KernelState,
  command: string,
  path: string | undefined,
  stdin: string,
): InputResult {
  if (path === undefined) return { ok: true, content: stdin }
  try {
    return { ok: true, content: readFile(state, path) }
  } catch (e) {
    return { ok: false, result: fail(describeError(command, path, e)) }
  }
}

/**
 * linesOutput の逆変換。末尾に改行を持つ規約の文字列を行の配列へ戻す。
 * text1.ts と text2.ts の両方が使う共通ロジックなのでここに置く。
 */
export function splitLines(content: string): string[] {
  if (content === '') return []
  const parts = content.split('\n')
  if (parts[parts.length - 1] === '') parts.pop()
  return parts
}
```

`src/kernel/commands/nav.ts`:

```ts
import { changeDirectory, listDir, readFile } from '../syscall'
import type { CommandFn } from '../types'
import { describeError, fail, linesOutput, tryRun } from './helpers'

export const pwd: CommandFn = (state) => ({
  state,
  result: { stdout: linesOutput([state.cwd]), stderr: '', exitCode: 0 },
})

/** 例: mode=0o644, type='file' → "-rw-r--r--" */
function modeString(mode: number, type: 'file' | 'dir' | 'symlink'): string {
  const typeChar = type === 'dir' ? 'd' : type === 'symlink' ? 'l' : '-'
  const classes = [(mode >> 6) & 0o7, (mode >> 3) & 0o7, mode & 0o7]
  const rendered = classes.map((c) => `${c & 0o4 ? 'r' : '-'}${c & 0o2 ? 'w' : '-'}${c & 0o1 ? 'x' : '-'}`)
  return typeChar + rendered.join('')
}

export const ls: CommandFn = (state, args) => {
  const long = args.includes('-l')
  const target = args.find((a) => !a.startsWith('-')) ?? '.'

  return tryRun(state, 'ls', target, () => {
    const entries = listDir(state, target)
    if (!long) return linesOutput(entries.map((e) => e.name))
    const lines = entries.map((e) => {
      const mode = modeString(e.entry.mode, e.entry.type)
      const suffix = e.entry.type === 'symlink' ? `${e.name} -> ${e.entry.target}` : e.name
      return `${mode} ${e.entry.uid}:${e.entry.gid} ${suffix}`
    })
    return linesOutput(lines)
  })
}

export const cd: CommandFn = (state, args) => {
  const target = args[0] ?? '/'
  try {
    return { state: changeDirectory(state, target), result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('cd', target, e)) }
  }
}

export const cat: CommandFn = (state, args) => {
  if (args.length === 0) return { state, result: fail('cat: ファイルを指定すること') }
  let out = ''
  for (const path of args) {
    try {
      out += readFile(state, path)
    } catch (e) {
      return { state, result: fail(describeError('cat', path, e)) }
    }
  }
  return { state, result: { stdout: out, stderr: '', exitCode: 0 } }
}
```

この 4 つのコマンドが以降の Task 8〜11 の標準パターンを示している。
**読み取り専用で単一の syscall 呼び出しに収まるものは `tryRun` を使い
（`ls` がその例）、成功時に state が変わる・複数の syscall 呼び出しを
順に試す必要があるものは `try { ... } catch (e) { return { state, result: fail(describeError(...)) } }`
を直接書く**（`cd` と `cat` がその例）。`tryMutate` は Task 8 以降の
「1 回の syscall 呼び出しで完結する状態変更コマンド」（`mkdir` `touch` など）で使う。

- [ ] **Step 4: テストを実行して通ることを確認する**

```bash
npm test
```

Expected: PASS — `nav.test.ts` の全件が緑

- [ ] **Step 5: ビルドを確認してコミット**

```bash
npm run build
git add -A
git commit -m "コマンド共通ヘルパーと pwd/ls/cd/cat を追加"
```

---

## Task 8: ファイル操作コマンド

`mkdir` `touch` `rm` `rmdir` `cp` `mv` `ln` `find` を実装する。
いずれも Task 4 の syscall と Task 7 の `helpers.ts` を組み合わせるだけで書ける。

**Files:**
- Create: `src/kernel/commands/fsops.ts`
- Test: `tests/kernel/commands/fsops.test.ts`

**Interfaces:**
- Consumes: `syscall.ts` の `makeDir` `createFile` `removeFile` `removeDir` `copyFile`
  `renamePath` `hardLink` `symLink` `listDir`、`glob.ts` の `globToRegExp`、
  `commands/helpers.ts` の `describeError` `fail` `linesOutput`
- Produces: `mkdir` `touch` `rm` `rmdir` `cp` `mv` `ln` `find`（すべて `CommandFn`）

`find` は `-name <pattern>` のみに対応する（`-type` 等は対象外）。
巡回中に権限エラーで listDir が失敗したディレクトリは、
実 find と同じく黙ってスキップし、探索全体は止めない。

- [ ] **Step 1: 失敗するテストを書く**

`tests/kernel/commands/fsops.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { cp, find, ln, mkdir, mv, rm, rmdir, touch } from '../../../src/kernel/commands/fsops'
import { readFile, statPath } from '../../../src/kernel/syscall'
import { buildFileSystem, updateInode } from '../../../src/kernel/vfs'
import type { KernelState } from '../../../src/kernel/types'

const alice = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }

// mkdir/touch/cp/mv/ln はルート直下に新規エントリを作るテストを含むため、
// ルート（root 所有・既定 0o755）を世界書き込み可能にしてテストの本題に集中する。
function stateWith(entries: Parameters<typeof buildFileSystem>[0], cwd = '/'): KernelState {
  const fs = updateInode(buildFileSystem(entries), 1, { mode: 0o777 })
  return { fs, cwd, users: [alice], currentUser: 1000, umask: 0o022 }
}

describe('mkdir', () => {
  it('ディレクトリを作る', () => {
    const { state } = mkdir(stateWith([]), ['/d'], '')
    expect(statPath(state, '/d').type).toBe('dir')
  })

  it('既に存在すればエラーを返す', () => {
    const state = stateWith([{ path: '/d', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 }])
    const { result } = mkdir(state, ['/d'], '')
    expect(result.exitCode).not.toBe(0)
  })
})

describe('touch', () => {
  it('存在しなければ空ファイルを作る', () => {
    const { state } = touch(stateWith([]), ['/a.txt'], '')
    expect(readFile(state, '/a.txt')).toBe('')
  })

  it('既存のファイルの内容は変えない', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }])
    const { state } = touch(state0, ['/a.txt'], '')
    expect(readFile(state, '/a.txt')).toBe('x')
  })

  it('未対応のフラグをファイル名として扱わない', () => {
    const { state } = touch(stateWith([]), ['-f', '/a.txt'], '')
    expect(readFile(state, '/a.txt')).toBe('')
    expect(() => statPath(state, '/-f')).toThrow()
  })
})

describe('rm / rmdir', () => {
  it('rm はファイルを消す', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { state } = rm(state0, ['/a.txt'], '')
    expect(() => statPath(state, '/a.txt')).toThrow()
  })

  it('rm はディレクトリに対してエラーを返す', () => {
    const state0 = stateWith([{ path: '/d', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 }])
    const { result } = rm(state0, ['/d'], '')
    expect(result.exitCode).not.toBe(0)
  })

  it('rmdir は空ディレクトリを消す', () => {
    const state0 = stateWith([{ path: '/d', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 }])
    const { state } = rmdir(state0, ['/d'], '')
    expect(() => statPath(state, '/d')).toThrow()
  })

  it('rmdir は空でないディレクトリにエラーを返す', () => {
    const state0 = stateWith([
      { path: '/d', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/d/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
    ])
    const { result } = rmdir(state0, ['/d'], '')
    expect(result.exitCode).not.toBe(0)
  })
})

describe('cp / mv', () => {
  it('cp はコピー先に同じ内容を作る', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }])
    const { state } = cp(state0, ['/a.txt', '/b.txt'], '')
    expect(readFile(state, '/a.txt')).toBe('x')
    expect(readFile(state, '/b.txt')).toBe('x')
  })

  it('mv は元の場所から消える', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }])
    const { state } = mv(state0, ['/a.txt', '/b.txt'], '')
    expect(() => statPath(state, '/a.txt')).toThrow()
    expect(readFile(state, '/b.txt')).toBe('x')
  })
})

describe('ln', () => {
  it('-s 無しならハードリンクになる', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }])
    const { state } = ln(state0, ['/a.txt', '/b.txt'], '')
    expect(statPath(state, '/b.txt').type).toBe('file')
  })

  it('-s ありならシンボリックリンクになる', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }])
    const { state } = ln(state0, ['-s', '/a.txt', '/link'], '')
    expect(statPath(state, '/link', { followSymlink: false }).type).toBe('symlink')
  })

  it('リンク元が存在しない場合、エラーメッセージはリンク先ではなくリンク元を指す', () => {
    const state0 = stateWith([])
    const { result } = ln(state0, ['/nope.txt', '/b.txt'], '')
    expect(result.stderr).toContain('nope.txt')
    expect(result.stderr).not.toContain('b.txt')
  })
})

describe('find', () => {
  it('-name にマッチするパスを再帰的に探す', () => {
    const state = stateWith([
      { path: '/a', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/a/report.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/a/b', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/a/b/report.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/a/note.md', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
    ])
    const { result } = find(state, ['/a', '-name', 'report.txt'], '')
    expect(result.stdout).toBe('/a/b/report.txt\n/a/report.txt\n')
  })

  it('権限が無いディレクトリは黙ってスキップし探索を続ける', () => {
    const state = stateWith([
      { path: '/a', type: 'dir', uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/a/locked', type: 'dir', uid: 1001, gid: 1001, mode: 0o000 },
      { path: '/a/ok.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 },
    ])
    const { result } = find(state, ['/a', '-name', '*.txt'], '')
    expect(result.stdout).toBe('/a/ok.txt\n')
  })
})
```

- [ ] **Step 2: テストを実行して失敗を確認する**

```bash
npm test -- commands/fsops
```

Expected: FAIL — `Failed to resolve import ".../commands/fsops"`

- [ ] **Step 3: 実装を書く**

`src/kernel/commands/fsops.ts`:

```ts
import { globToRegExp } from '../glob'
import { copyFile, createFile, hardLink, listDir, makeDir, removeDir, removeFile, renamePath, symLink } from '../syscall'
import type { CommandFn } from '../types'
import { describeError, fail, linesOutput } from './helpers'

export const mkdir: CommandFn = (state, args) => {
  const path = args.find((a) => !a.startsWith('-'))
  if (path === undefined) return { state, result: fail('mkdir: ディレクトリ名を指定すること') }
  try {
    return { state: makeDir(state, path), result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('mkdir', path, e)) }
  }
}

export const touch: CommandFn = (state, args) => {
  const path = args.find((a) => !a.startsWith('-'))
  if (path === undefined) return { state, result: fail('touch: ファイル名を指定すること') }
  try {
    return { state: createFile(state, path), result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('touch', path, e)) }
  }
}

export const rm: CommandFn = (state, args) => {
  const path = args.find((a) => !a.startsWith('-'))
  if (path === undefined) return { state, result: fail('rm: ファイル名を指定すること') }
  try {
    return { state: removeFile(state, path), result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('rm', path, e)) }
  }
}

export const rmdir: CommandFn = (state, args) => {
  const path = args.find((a) => !a.startsWith('-'))
  if (path === undefined) return { state, result: fail('rmdir: ディレクトリ名を指定すること') }
  try {
    return { state: removeDir(state, path), result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('rmdir', path, e)) }
  }
}

export const cp: CommandFn = (state, args) => {
  const [src, dst] = args.filter((a) => !a.startsWith('-'))
  if (src === undefined || dst === undefined) {
    return { state, result: fail('cp: コピー元とコピー先を指定すること') }
  }
  try {
    return { state: copyFile(state, src, dst), result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('cp', src, e)) }
  }
}

export const mv: CommandFn = (state, args) => {
  const [src, dst] = args.filter((a) => !a.startsWith('-'))
  if (src === undefined || dst === undefined) {
    return { state, result: fail('mv: 移動元と移動先を指定すること') }
  }
  try {
    return { state: renamePath(state, src, dst), result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('mv', src, e)) }
  }
}

export const ln: CommandFn = (state, args) => {
  const symbolic = args.includes('-s')
  const [target, linkPath] = args.filter((a) => a !== '-s')
  if (target === undefined || linkPath === undefined) {
    return { state, result: fail('ln: リンク元とリンク先を指定すること') }
  }
  try {
    const next = symbolic ? symLink(state, target, linkPath) : hardLink(state, target, linkPath)
    return { state: next, result: { stdout: '', stderr: '', exitCode: 0 } }
  } catch (e) {
    return { state, result: fail(describeError('ln', linkPath, e)) }
  }
}

export const find: CommandFn = (state, args) => {
  const nameIndex = args.indexOf('-name')
  if (nameIndex === -1 || args[nameIndex + 1] === undefined) {
    return { state, result: fail('find: 使い方: find <path> -name <pattern>') }
  }
  const pattern = args[nameIndex + 1]
  const startPath = args.find((_a, i) => i !== nameIndex && i !== nameIndex + 1) ?? '.'
  const regex = globToRegExp(pattern)
  const results: string[] = []

  function walk(path: string): void {
    let entries: ReturnType<typeof listDir>
    try {
      entries = listDir(state, path)
    } catch {
      return // 権限が無いディレクトリは黙ってスキップする（実 find の簡略版）
    }
    for (const e of entries) {
      const childPath = path === '/' ? `/${e.name}` : `${path}/${e.name}`
      if (regex.test(e.name)) results.push(childPath)
      if (e.entry.type === 'dir') walk(childPath)
    }
  }

  walk(startPath)
  return { state, result: { stdout: linesOutput(results.sort()), stderr: '', exitCode: 0 } }
}
```

- [ ] **Step 4: テストを実行して通ることを確認する**

```bash
npm test
```

Expected: PASS — `fsops.test.ts` の全件が緑

- [ ] **Step 5: ビルドを確認してコミット**

```bash
npm run build
git add -A
git commit -m "mkdir/touch/rm/rmdir/cp/mv/ln/find を追加"
```

---

## Task 9: テキスト処理コマンド（フィルタ系）

`grep` `wc` `head` `tail` `sort` `uniq` を実装する。全て
「ファイル引数があればそれを、無ければ標準入力を対象にする」という
共通の形を持つ。パイプでつないだときに正しく振る舞うことが最重要である。

**`uniq` は隣接する重複行だけを畳み込む**（実 Unix と同じ）。ソートされていない
入力では重複が離れて出現するため潰せないことがある。これは仕様であり、
「`sort | uniq` と組み合わせる」という学びをそのステージのレッスンで教える。

**Files:**
- Create: `src/kernel/commands/text1.ts`
- Test: `tests/kernel/commands/text1.test.ts`

**Interfaces:**
- Consumes: `commands/helpers.ts` の `readInput` `linesOutput` `fail`
- Produces: `grep` `wc` `head` `tail` `sort` `uniq`（すべて `CommandFn`）

`grep` のパターンは JavaScript の正規表現としてそのまま解釈する
（`new RegExp(pattern)`）。POSIX の正規表現と完全に同じではないが、
リテラル文字列や `.` `^` `$` `[abc]` 程度の基本的な範囲では違いが出ない。

- [ ] **Step 1: 失敗するテストを書く**

`tests/kernel/commands/text1.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { grep, head, sort, tail, uniq, wc } from '../../../src/kernel/commands/text1'
import { buildFileSystem } from '../../../src/kernel/vfs'
import type { KernelState } from '../../../src/kernel/types'

const alice = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }

function stateWith(entries: Parameters<typeof buildFileSystem>[0] = []): KernelState {
  return { fs: buildFileSystem(entries), cwd: '/', users: [alice], currentUser: 1000, umask: 0o022 }
}

describe('grep', () => {
  it('パターンにマッチする行だけを残す（標準入力から）', () => {
    const { result } = grep(stateWith(), ['foo'], 'foo\nbar\nfoobar\n')
    expect(result.stdout).toBe('foo\nfoobar\n')
  })

  it('-v で反転する', () => {
    const { result } = grep(stateWith(), ['-v', 'foo'], 'foo\nbar\n')
    expect(result.stdout).toBe('bar\n')
  })

  it('ファイル引数があればファイルを対象にする', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x\ny\n' }])
    const { result } = grep(state, ['x', '/a.txt'], '')
    expect(result.stdout).toBe('x\n')
  })

  it('マッチが無ければ exitCode を 0 以外にする', () => {
    const { result } = grep(stateWith(), ['zzz'], 'foo\n')
    expect(result.exitCode).not.toBe(0)
  })

  it('破滅的バックトラッキングを起こしうるパターンは実行せずエラーを返す', () => {
    const { result } = grep(stateWith(), ['(a+)+b'], `${'a'.repeat(30)}c\n`)
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr.length).toBeGreaterThan(0)
  })

  it('ネストしていない通常のパターンは誤検知しない', () => {
    const { result } = grep(stateWith(), ['a+b+'], 'aabb\n')
    expect(result.stdout).toBe('aabb\n')
  })
})

describe('wc', () => {
  const content = 'one two\nthree\n'

  it('既定では行数・単語数・文字数を返す', () => {
    const { result } = wc(stateWith(), [], content)
    expect(result.stdout.trim()).toBe(`2 3 ${content.length}`)
  })

  it('-l は行数だけ返す', () => {
    const { result } = wc(stateWith(), ['-l'], content)
    expect(result.stdout.trim()).toBe('2')
  })
})

describe('head / tail', () => {
  const content = Array.from({ length: 5 }, (_, i) => `line${i + 1}`).join('\n') + '\n'

  it('head は既定で先頭 10 行（5 行しかなければ全部）を返す', () => {
    const { result } = head(stateWith(), [], content)
    expect(result.stdout).toBe(content)
  })

  it('head -n で行数を指定できる', () => {
    const { result } = head(stateWith(), ['-n', '2'], content)
    expect(result.stdout).toBe('line1\nline2\n')
  })

  it('tail -n は末尾から数える', () => {
    const { result } = tail(stateWith(), ['-n', '2'], content)
    expect(result.stdout).toBe('line4\nline5\n')
  })

  it('未対応のフラグの直後に来るファイル引数を値として飲み込まない', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: content }])
    const { result } = head(state, ['-x', '/a.txt'], 'STDIN_CONTENT\n')
    expect(result.stdout).toBe(content)
  })
})

describe('sort', () => {
  it('既定は辞書順', () => {
    const { result } = sort(stateWith(), [], 'banana\napple\ncherry\n')
    expect(result.stdout).toBe('apple\nbanana\ncherry\n')
  })

  it('-r で逆順にする', () => {
    const { result } = sort(stateWith(), ['-r'], 'a\nc\nb\n')
    expect(result.stdout).toBe('c\nb\na\n')
  })

  it('-n で数値順にする', () => {
    const { result } = sort(stateWith(), ['-n'], '10\n2\n1\n')
    expect(result.stdout).toBe('1\n2\n10\n')
  })
})

describe('uniq', () => {
  it('隣接する重複行だけを畳み込む', () => {
    const { result } = uniq(stateWith(), [], 'a\na\nb\na\n')
    expect(result.stdout).toBe('a\nb\na\n')
  })

  it('-c で出現回数を前に付ける', () => {
    const { result } = uniq(stateWith(), ['-c'], 'a\na\nb\n')
    expect(result.stdout).toBe('2 a\n1 b\n')
  })
})
```

- [ ] **Step 2: テストを実行して失敗を確認する**

```bash
npm test -- commands/text1
```

Expected: FAIL — `Failed to resolve import ".../commands/text1"`

- [ ] **Step 3: 実装を書く**

`src/kernel/commands/text1.ts`:

```ts
import type { CommandFn } from '../types'
import { fail, linesOutput, readInput, splitLines } from './helpers'

function numberFlag(args: string[], flag: string, fallback: number): number {
  const i = args.indexOf(flag)
  if (i === -1) return fallback
  const n = Number(args[i + 1])
  return Number.isFinite(n) ? n : fallback
}

/**
 * head/tail が値を取るフラグは -n だけである。「`-` で始まる引数は
 * 無条件に次を値として消費する」という書き方だと、対応していないフラグ
 * （例: `-x`）が来た場合にも次の引数（本来のファイルパス）を誤って
 * 値として飲み込んでしまう（Task 8 の mkdir/touch 等で見つかったのと
 * 同種の「未対応フラグの誤認識」バグ）。値を取るフラグを `-n` だけに
 * 限定して明示的に判定する。
 */
function findFileArg(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '-n') {
      i += 1 // -n の値をスキップする
      continue
    }
    if (args[i].startsWith('-')) continue // 値を取らない（または未対応の）フラグ
    return args[i]
  }
  return undefined
}

/**
 * 破滅的バックトラッキング（ReDoS）を起こしやすい典型的な形
 * （ネストした量指定子: `(x+)+` `(x*)+` `(x+)*` `(x*)*` 等）を検出する。
 * 完全な防御ではないが、このゲームはブラウザのメインスレッドで動く
 * 前提なので、プレイヤーが不用意に打ち込んだパターンでタブごと
 * フリーズする典型的なケースは防いでおく。
 */
function looksCatastrophic(pattern: string): boolean {
  return /\([^()]*[+*][^()]*\)[+*]/.test(pattern)
}

export const grep: CommandFn = (state, args, stdin) => {
  const flags = args.filter((a) => a.startsWith('-'))
  const positional = args.filter((a) => !a.startsWith('-'))
  const [pattern, path] = positional
  if (pattern === undefined) return { state, result: fail('grep: パターンを指定すること') }

  if (looksCatastrophic(pattern)) {
    return { state, result: fail(`grep: 実行に時間がかかりすぎる可能性がある正規表現: ${pattern}`) }
  }

  let regex: RegExp
  try {
    regex = new RegExp(pattern)
  } catch {
    return { state, result: fail(`grep: 不正な正規表現: ${pattern}`) }
  }

  const input = readInput(state, 'grep', path, stdin)
  if (!input.ok) return { state, result: input.result }

  const invert = flags.includes('-v')
  const lines = splitLines(input.content).filter((line) => (invert ? !regex.test(line) : regex.test(line)))
  return { state, result: { stdout: linesOutput(lines), stderr: '', exitCode: lines.length > 0 ? 0 : 1 } }
}

export const wc: CommandFn = (state, args, stdin) => {
  const path = args.find((a) => !a.startsWith('-'))
  const input = readInput(state, 'wc', path, stdin)
  if (!input.ok) return { state, result: input.result }

  const lineCount = splitLines(input.content).length
  const wordCount = input.content.split(/\s+/).filter((w) => w.length > 0).length
  const charCount = input.content.length

  let stdout: string
  if (args.includes('-l')) stdout = linesOutput([String(lineCount)])
  else if (args.includes('-w')) stdout = linesOutput([String(wordCount)])
  else if (args.includes('-c')) stdout = linesOutput([String(charCount)])
  else stdout = linesOutput([`${lineCount} ${wordCount} ${charCount}`])

  return { state, result: { stdout, stderr: '', exitCode: 0 } }
}

export const head: CommandFn = (state, args, stdin) => {
  const n = numberFlag(args, '-n', 10)
  const path = findFileArg(args)
  const input = readInput(state, 'head', path, stdin)
  if (!input.ok) return { state, result: input.result }
  return { state, result: { stdout: linesOutput(splitLines(input.content).slice(0, n)), stderr: '', exitCode: 0 } }
}

export const tail: CommandFn = (state, args, stdin) => {
  const n = numberFlag(args, '-n', 10)
  const path = findFileArg(args)
  const input = readInput(state, 'tail', path, stdin)
  if (!input.ok) return { state, result: input.result }
  const all = splitLines(input.content)
  const lines = n >= all.length ? all : all.slice(all.length - n)
  return { state, result: { stdout: linesOutput(lines), stderr: '', exitCode: 0 } }
}

export const sort: CommandFn = (state, args, stdin) => {
  const path = args.find((a) => !a.startsWith('-'))
  const input = readInput(state, 'sort', path, stdin)
  if (!input.ok) return { state, result: input.result }

  const numeric = args.includes('-n')
  const lines = [...splitLines(input.content)]
  lines.sort((a, b) => (numeric ? Number(a) - Number(b) : a.localeCompare(b)))
  if (args.includes('-r')) lines.reverse()

  return { state, result: { stdout: linesOutput(lines), stderr: '', exitCode: 0 } }
}

export const uniq: CommandFn = (state, args, stdin) => {
  const path = args.find((a) => !a.startsWith('-'))
  const input = readInput(state, 'uniq', path, stdin)
  if (!input.ok) return { state, result: input.result }

  const withCount = args.includes('-c')
  const lines = splitLines(input.content)
  const out: string[] = []
  let prev: string | null = null
  let count = 0

  for (const line of lines) {
    if (line === prev) {
      count += 1
      continue
    }
    if (prev !== null) out.push(withCount ? `${count} ${prev}` : prev)
    prev = line
    count = 1
  }
  if (prev !== null) out.push(withCount ? `${count} ${prev}` : prev)

  return { state, result: { stdout: linesOutput(out), stderr: '', exitCode: 0 } }
}
```

- [ ] **Step 4: テストを実行して通ることを確認する**

```bash
npm test
```

Expected: PASS — `text1.test.ts` の全件が緑

- [ ] **Step 5: ビルドを確認してコミット**

```bash
npm run build
git add -A
git commit -m "grep/wc/head/tail/sort/uniq を追加"
```

---

## Task 10: テキスト処理コマンド（変換系）と xargs

`cut` `tr` `sed` `awk` は入出力を変換するコマンド、`xargs` は
**他のコマンドを繰り返し呼び出すコマンド**という点で毛色が違う。

### xargs が他のコマンドと違う理由

`xargs cmd args...` は標準入力の各語を引数として `cmd` を繰り返し呼ぶ。
これを実現するには `cmd` の実装（`Record<string, CommandFn>`）そのものへの
アクセスが要る。しかし個々のコマンドは自分がどんなディスパッチテーブルの
中で使われるかを知らない設計になっている（`CommandFn` の型はテーブルを
受け取らない）。

そこで `xargs` だけは**ファクトリ関数**として実装する。
`makeXargs(commands: Record<string, CommandFn>): CommandFn` が
ディスパッチテーブルを受け取り、それを閉じ込めた `CommandFn` を返す。
呼び出し側（Task 12 の game 層）は、まず他の全コマンドでテーブルを組み立て、
最後にそのテーブルを渡して `xargs` を作り、テーブルに追加する。

**Files:**
- Create: `src/kernel/commands/text2.ts`
- Test: `tests/kernel/commands/text2.test.ts`

**Interfaces:**
- Consumes: `commands/helpers.ts` の `readInput` `linesOutput` `splitLines` `fail`
- Produces:

```ts
cut: CommandFn
tr: CommandFn
sed: CommandFn
awk: CommandFn
makeXargs(commands: Record<string, CommandFn>): CommandFn
```

`sed` は `s/pattern/replacement/` と `s/pattern/replacement/g` のみに対応する
（他の sed コマンドは対象外）。`awk` は `{print $1}` や `{print $1, $3}`
のようなフィールド抽出のみに対応する（変数・条件式は対象外）。`tr` は
標準入力のみを対象にする（実 tr と同じくファイル引数を取らない）。

- [ ] **Step 1: 失敗するテストを書く**

`tests/kernel/commands/text2.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { awk, cut, makeXargs, sed, tr } from '../../../src/kernel/commands/text2'
import { touch } from '../../../src/kernel/commands/fsops'
import { readFile } from '../../../src/kernel/syscall'
import { buildFileSystem, updateInode } from '../../../src/kernel/vfs'
import type { CommandFn, KernelState } from '../../../src/kernel/types'

const alice = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }

// xargs 経由の touch がルート直下に新規ファイルを作るテストがあるため、
// ルートを世界書き込み可能にする（root 所有の既定 0o755 では alice が書けない）。
function stateWith(): KernelState {
  const fs = updateInode(buildFileSystem([]), 1, { mode: 0o777 })
  return { fs, cwd: '/', users: [alice], currentUser: 1000, umask: 0o022 }
}

describe('cut', () => {
  it('-d と -f でフィールドを取り出す', () => {
    const { result } = cut(stateWith(), ['-d', ',', '-f', '2'], 'a,b,c\nx,y,z\n')
    expect(result.stdout).toBe('b\ny\n')
  })

  it('カンマ区切りで複数フィールドを指定できる', () => {
    const { result } = cut(stateWith(), ['-d', ',', '-f', '1,3'], 'a,b,c\n')
    expect(result.stdout).toBe('a,c\n')
  })

  it('範囲指定 (N-M) に対応する', () => {
    const { result } = cut(stateWith(), ['-d', ',', '-f', '1-2'], 'a,b,c\n')
    expect(result.stdout).toBe('a,b\n')
  })
})

describe('tr', () => {
  it('1 文字ずつ対応させて置き換える', () => {
    const { result } = tr(stateWith(), ['abc', 'xyz'], 'aabbcc')
    expect(result.stdout).toBe('xxyyzz')
  })

  it('a-z のような範囲指定に対応する', () => {
    const { result } = tr(stateWith(), ['a-z', 'A-Z'], 'hello')
    expect(result.stdout).toBe('HELLO')
  })
})

describe('sed', () => {
  it('s/pattern/replacement/ は各行の最初の一致だけを置き換える', () => {
    const { result } = sed(stateWith(), ['s/foo/bar/'], 'foo foo\n')
    expect(result.stdout).toBe('bar foo\n')
  })

  it('g フラグで全ての一致を置き換える', () => {
    const { result } = sed(stateWith(), ['s/foo/bar/g'], 'foo foo\n')
    expect(result.stdout).toBe('bar bar\n')
  })

  it('破滅的バックトラッキングを起こしうるパターンは実行せずエラーを返す', () => {
    const { result } = sed(stateWith(), ['s/(a+)+b/x/'], `${'a'.repeat(30)}c\n`)
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr.length).toBeGreaterThan(0)
  })
})

describe('awk', () => {
  it('既定の区切り（空白）でフィールドを取り出す', () => {
    const { result } = awk(stateWith(), ['{print $2}'], 'one two three\n')
    expect(result.stdout).toBe('two\n')
  })

  it('-F で区切り文字を指定できる', () => {
    const { result } = awk(stateWith(), ['-F', ':', '{print $1}'], 'root:x:0:0\n')
    expect(result.stdout).toBe('root\n')
  })

  it('複数フィールドをカンマ区切りで指定できる', () => {
    const { result } = awk(stateWith(), ['{print $1, $3}'], 'a b c\n')
    expect(result.stdout).toBe('a c\n')
  })
})

describe('makeXargs', () => {
  it('標準入力の各語で指定コマンドを繰り返す', () => {
    const record: string[] = []
    const spy: CommandFn = (state, args) => {
      record.push(args.join(' '))
      return { state, result: { stdout: '', stderr: '', exitCode: 0 } }
    }
    const xargs = makeXargs({ spy })
    xargs(stateWith(), ['spy', 'prefix'], 'a b c')
    expect(record).toEqual(['prefix a', 'prefix b', 'prefix c'])
  })

  it('実コマンドと組み合わせて動く（touch を xargs で繰り返す）', () => {
    const xargs = makeXargs({ touch })
    const { state } = xargs(stateWith(), ['touch'], '/a.txt /b.txt')
    expect(readFile(state, '/a.txt')).toBe('')
    expect(readFile(state, '/b.txt')).toBe('')
  })

  it('未知のコマンドはエラーを返す', () => {
    const xargs = makeXargs({})
    const { result } = xargs(stateWith(), ['nope'], 'a')
    expect(result.exitCode).not.toBe(0)
  })
})
```

- [ ] **Step 2: テストを実行して失敗を確認する**

```bash
npm test -- commands/text2
```

Expected: FAIL — `Failed to resolve import ".../commands/text2"`

- [ ] **Step 3: 実装を書く**

`src/kernel/commands/text2.ts`:

```ts
import type { CommandFn } from '../types'
import { fail, linesOutput, readInput, splitLines } from './helpers'

function parseFieldSpec(spec: string): number[] {
  const fields: number[] = []
  for (const part of spec.split(',')) {
    if (part.includes('-')) {
      const [a, b] = part.split('-').map(Number)
      for (let i = a; i <= b; i += 1) fields.push(i)
    } else {
      fields.push(Number(part))
    }
  }
  return fields
}

export const cut: CommandFn = (state, args, stdin) => {
  const rest = [...args]
  let delimiter = '\t'
  const dIndex = rest.indexOf('-d')
  if (dIndex !== -1) {
    delimiter = rest[dIndex + 1] ?? delimiter
    rest.splice(dIndex, 2)
  }
  const fIndex = rest.indexOf('-f')
  if (fIndex === -1 || rest[fIndex + 1] === undefined) {
    return { state, result: fail('cut: -f <フィールド番号> を指定すること') }
  }
  const fields = parseFieldSpec(rest[fIndex + 1])
  rest.splice(fIndex, 2)
  const path = rest[0]

  const input = readInput(state, 'cut', path, stdin)
  if (!input.ok) return { state, result: input.result }

  const lines = splitLines(input.content).map((line) => {
    const parts = line.split(delimiter)
    return fields.map((f) => parts[f - 1] ?? '').join(delimiter)
  })
  return { state, result: { stdout: linesOutput(lines), stderr: '', exitCode: 0 } }
}

function expandSet(set: string): string[] {
  const out: string[] = []
  let i = 0
  while (i < set.length) {
    if (set[i + 1] === '-' && set[i + 2] !== undefined) {
      for (let c = set.charCodeAt(i); c <= set.charCodeAt(i + 2); c += 1) out.push(String.fromCharCode(c))
      i += 3
    } else {
      out.push(set[i])
      i += 1
    }
  }
  return out
}

export const tr: CommandFn = (state, args, stdin) => {
  const [set1, set2] = args
  if (set1 === undefined || set2 === undefined) {
    return { state, result: fail('tr: 2 つの文字集合を指定すること') }
  }
  const from = expandSet(set1)
  const to = expandSet(set2)
  const map = new Map(from.map((ch, i) => [ch, to[Math.min(i, to.length - 1)]]))
  const out = [...stdin].map((ch) => map.get(ch) ?? ch).join('')
  return { state, result: { stdout: out, stderr: '', exitCode: 0 } }
}

function parseSedScript(script: string): { pattern: string; replacement: string; global: boolean } | null {
  if (!script.startsWith('s')) return null
  const delimiter = script[1]
  const parts = script.slice(2).split(delimiter)
  if (parts.length < 2) return null
  const [pattern, replacement, flags = ''] = parts
  return { pattern, replacement, global: flags.includes('g') }
}

/**
 * text1.ts の grep と同じ理由（ブラウザのメインスレッドで動く前提で、
 * ユーザーが入力した正規表現をそのまま new RegExp() に渡すため）で、
 * sed もネストした量指定子による破滅的バックトラッキングに晒される。
 * 完全な防御ではないが同じヒューリスティックで典型的なケースを防ぐ。
 * helpers.ts に切り出すほどの複雑さではないため、text1.ts と同じ
 * 3行の関数をそれぞれのファイルに持たせている。
 */
function looksCatastrophic(pattern: string): boolean {
  return /\([^()]*[+*][^()]*\)[+*]/.test(pattern)
}

export const sed: CommandFn = (state, args, stdin) => {
  const [script, path] = args
  if (script === undefined) return { state, result: fail('sed: スクリプトを指定すること') }
  const parsed = parseSedScript(script)
  if (parsed === null) return { state, result: fail(`sed: 認識できないスクリプト: ${script}`) }
  if (looksCatastrophic(parsed.pattern)) {
    return { state, result: fail(`sed: 実行に時間がかかりすぎる可能性がある正規表現: ${parsed.pattern}`) }
  }

  const input = readInput(state, 'sed', path, stdin)
  if (!input.ok) return { state, result: input.result }

  let regex: RegExp
  try {
    regex = new RegExp(parsed.pattern, parsed.global ? 'g' : '')
  } catch {
    return { state, result: fail(`sed: 不正な正規表現: ${parsed.pattern}`) }
  }

  const lines = splitLines(input.content).map((line) => line.replace(regex, parsed.replacement))
  return { state, result: { stdout: linesOutput(lines), stderr: '', exitCode: 0 } }
}

function parseAwkProgram(program: string): number[] | null {
  const match = program.match(/^\{\s*print\s+(.+)\s*\}$/)
  if (match === null) return null
  const indices: number[] = []
  for (const f of match[1].split(',').map((s) => s.trim())) {
    const m = f.match(/^\$(\d+)$/)
    if (m === null) return null
    indices.push(Number(m[1]))
  }
  return indices
}

export const awk: CommandFn = (state, args, stdin) => {
  const rest = [...args]
  let separator: string | RegExp = /\s+/
  const fIndex = rest.indexOf('-F')
  if (fIndex !== -1) {
    separator = rest[fIndex + 1] ?? separator
    rest.splice(fIndex, 2)
  }
  const [program, path] = rest
  if (program === undefined) return { state, result: fail('awk: プログラムを指定すること') }
  const fields = parseAwkProgram(program)
  if (fields === null) return { state, result: fail(`awk: 対応していないプログラム: ${program}`) }

  const input = readInput(state, 'awk', path, stdin)
  if (!input.ok) return { state, result: input.result }

  const lines = splitLines(input.content).map((line) => {
    const parts = line.split(separator)
    return fields.map((f) => (f === 0 ? line : parts[f - 1] ?? '')).join(' ')
  })
  return { state, result: { stdout: linesOutput(lines), stderr: '', exitCode: 0 } }
}

/**
 * xargs はディスパッチテーブルそのものを必要とするため、他のコマンドと違い
 * ファクトリ関数として提供する。呼び出し側（game 層）がテーブルを組み立てた
 * 後に、そのテーブルを渡して xargs 自身を作り、テーブルに追加する。
 */
export function makeXargs(commands: Record<string, CommandFn>): CommandFn {
  return (state, args, stdin) => {
    const [cmdName, ...fixedArgs] = args
    if (cmdName === undefined) return { state, result: fail('xargs: コマンドを指定すること') }
    const fn = commands[cmdName]
    if (fn === undefined) return { state, result: fail(`xargs: ${cmdName}: コマンドが見つからない`) }

    const tokens = stdin.split(/\s+/).filter((t) => t.length > 0)
    let currentState = state
    let combinedStdout = ''
    for (const token of tokens) {
      const { state: nextState, result } = fn(currentState, [...fixedArgs, token], '')
      currentState = nextState
      combinedStdout += result.stdout
      if (result.exitCode !== 0) {
        return { state: currentState, result: { stdout: combinedStdout, stderr: result.stderr, exitCode: result.exitCode } }
      }
    }
    return { state: currentState, result: { stdout: combinedStdout, stderr: '', exitCode: 0 } }
  }
}
```

- [ ] **Step 4: テストを実行して通ることを確認する**

```bash
npm test
```

Expected: PASS — `text2.test.ts` の全件が緑

- [ ] **Step 5: ビルドを確認してコミット**

```bash
npm run build
git add -A
git commit -m "cut/tr/sed/awk と xargs（ファクトリ形式）を追加"
```

---

## Task 11: 権限・身元系コマンド

`chmod` `chown` `chgrp` `umask` `stat` `id` `whoami` `groups` を実装する。
これで `src/kernel/` が完成する。以降 kernel には手を入れない。

**設計上の割り切り: `chgrp` と `groups` は数値の gid だけを扱う。**
`User` は `gid: Gid` と `groups: Gid[]`（いずれも数値）しか持たず、
「グループ名 → gid」の登録簿を `KernelState` は持たない。実 Unix の
`chgrp dev file` のような名前指定に対応するには新しい型と `Stage` の
フィールドが要り、それを正当化するほどの教材上の利益がこの 1 コマンドには
無いと判断した。`chgrp 2000 file` のように gid を直接指定する形にする。
一方 `chown` はユーザー名を受け付ける（`state.users` が既に
`name → uid` を持っているため、新しい登録簿を必要としない）。

**Files:**
- Create: `src/kernel/commands/perm.ts`
- Test: `tests/kernel/commands/perm.test.ts`

**Interfaces:**
- Consumes: `syscall.ts` の `changeMode` `changeOwner` `changeGroup` `statPath` `currentUserOf`、
  `commands/helpers.ts` の `describeError` `fail` `linesOutput`
- Produces: `chmod` `chown` `chgrp` `umask` `stat` `id` `whoami` `groups`（すべて `CommandFn`）

`chmod` はモード指定として 8 進数表記（`755` 等）とシンボリック表記
（`u+x` `g-w` `o=r` `a+x` `ug+rw` 等）の両方を受け付ける。
シンボリック表記は現在の mode に対する差分として解決するため、
既存の mode を先に `statPath` で読む必要がある。

- [ ] **Step 1: 失敗するテストを書く**

`tests/kernel/commands/perm.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { chgrp, chmod, chown, groups, id, stat, umask, whoami } from '../../../src/kernel/commands/perm'
import { statPath } from '../../../src/kernel/syscall'
import { buildFileSystem } from '../../../src/kernel/vfs'
import type { KernelState } from '../../../src/kernel/types'

const alice = { name: 'alice', uid: 1000, gid: 1000, groups: [1000, 2000] }
const bob = { name: 'bob', uid: 1001, gid: 1001, groups: [1001] }
const root = { name: 'root', uid: 0, gid: 0, groups: [0] }

function stateWith(entries: Parameters<typeof buildFileSystem>[0], currentUser = alice): KernelState {
  return { fs: buildFileSystem(entries), cwd: '/', users: [root, alice, bob], currentUser: currentUser.uid, umask: 0o022 }
}

describe('chmod', () => {
  it('8 進数表記でモードを設定する', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { state } = chmod(state0, ['600', '/a.txt'], '')
    expect(statPath(state, '/a.txt').mode).toBe(0o600)
  })

  it('シンボリック表記の + は既存の mode に足す', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o600 }])
    const { state } = chmod(state0, ['u+x', '/a.txt'], '')
    expect(statPath(state, '/a.txt').mode).toBe(0o700)
  })

  it('シンボリック表記の - は既存の mode から引く', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { state } = chmod(state0, ['g-r', '/a.txt'], '')
    expect(statPath(state, '/a.txt').mode).toBe(0o604)
  })

  it('シンボリック表記の = は該当クラスを置き換える', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o777 }])
    const { state } = chmod(state0, ['o=r', '/a.txt'], '')
    expect(statPath(state, '/a.txt').mode).toBe(0o774)
  })

  it('a は全クラスに適用する', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o000 }])
    const { state } = chmod(state0, ['a+r', '/a.txt'], '')
    expect(statPath(state, '/a.txt').mode).toBe(0o444)
  })
})

describe('chown / chgrp', () => {
  // chown は syscall.ts の changeOwner（Task 4）により root（uid 0）以外は
  // 常に EACCES で拒否される（design 3.2 節の「chown は root のみ」規則）。
  // ユーザー名解決そのものが機能することを確認するには root として
  // 実行する必要がある。
  it('chown はユーザー名を uid に解決する（root が実行した場合）', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }], root)
    const { state } = chown(state0, ['bob', '/a.txt'], '')
    expect(statPath(state, '/a.txt').uid).toBe(1001)
  })

  it('chown は root 以外だと拒否される', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { result } = chown(state0, ['bob', '/a.txt'], '')
    expect(result.exitCode).not.toBe(0)
  })

  it('chgrp は数値の gid をそのまま使う', () => {
    const state0 = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { state } = chgrp(state0, ['2000', '/a.txt'], '')
    expect(statPath(state, '/a.txt').gid).toBe(2000)
  })
})

describe('umask', () => {
  it('引数無しなら現在値を 4 桁の 8 進数文字列で返す', () => {
    const { result } = umask(stateWith([]), [], '')
    expect(result.stdout).toBe('0022\n')
  })

  it('引数があれば値を更新する', () => {
    const { state } = umask(stateWith([]), ['077'], '')
    expect(state.umask).toBe(0o077)
  })

  it('8進数として無効な桁を含む値は静かに解釈せずエラーにする', () => {
    const { state, result } = umask(stateWith([]), ['089'], '')
    expect(result.exitCode).not.toBe(0)
    expect(state.umask).toBe(0o022)
  })
})

describe('stat', () => {
  it('種別・mode・所有者を含む出力を返す', () => {
    const state = stateWith([{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }])
    const { result } = stat(state, ['/a.txt'], '')
    expect(result.stdout).toContain('file')
    expect(result.stdout).toContain('644')
  })
})

describe('id / whoami / groups', () => {
  it('whoami は現在のユーザー名を返す', () => {
    const { result } = whoami(stateWith([]), [], '')
    expect(result.stdout).toBe('alice\n')
  })

  it('id は uid/gid/groups を含む', () => {
    const { result } = id(stateWith([]), [], '')
    expect(result.stdout).toContain('uid=1000(alice)')
    expect(result.stdout).toContain('2000')
  })

  it('groups は所属する gid を空白区切りで返す', () => {
    const { result } = groups(stateWith([]), [], '')
    expect(result.stdout).toBe('1000 2000\n')
  })
})
```

- [ ] **Step 2: テストを実行して失敗を確認する**

```bash
npm test -- commands/perm
```

Expected: FAIL — `Failed to resolve import ".../commands/perm"`

- [ ] **Step 3: 実装を書く**

`src/kernel/commands/perm.ts`:

```ts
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
```

- [ ] **Step 4: テストを実行して通ることを確認する**

```bash
npm test
```

Expected: PASS — `perm.test.ts` の全件が緑

- [ ] **Step 5: 仕様の細則を網羅できているか確認する**

`docs/superpowers/specs/2026-08-19-linux-quest-design.md` の第 3〜4 節を読み直し、
表の各行に対応するテストが `tests/kernel/` にあるか目視で確認する。
抜けがあればテストを足して実装を直す。

- [ ] **Step 6: ビルドを確認してコミット**

```bash
npm run build
git add -A
git commit -m "chmod/chown/chgrp/umask/stat/id/whoami/groups を追加して kernel を完成させる"
```

---

## Task 12: ステージの型とローダ

`src/kernel/` は Task 11 で完成し、以降変更しない。ここから `src/stages/` の層に入る。
ロジックを持たず、JSON の検証と型付けだけを行う。**ゲームロジック（ゴール判定）を
ここに書いてはならない**（Task 13 の責務）。

不正なステージは throw せず、理由付きで `invalid` に振り分ける。
**理由には必ず該当フィールド名を含めること。** 姉妹作 VimQuest では
これを最初のバージョンで怠り、後から直す羽目になった。今回は最初から
フィールド名付きのエラーにする。同様に、**同一 `id` の重複も最初から検出する。**

**Files:**
- Create: `src/stages/types.ts`, `src/stages/loader.ts`
- Test: `tests/stages/loader.test.ts`

**Interfaces:**
- Consumes: `kernel/types.ts` の `User` `KernelState`、`kernel/vfs.ts` の `buildFileSystem`、
  `kernel/parseSolution.ts` の `parseSolution`
- Produces:

```ts
// stages/types.ts
export type AbilityCheck = {
  user: string
  path: string
  can: Permission[]
  cannot: Permission[]
}

export type Goal =
  | { type: 'fs'; expected: SnapshotEntry[]; sameInode?: string[][] }
  | { type: 'stdout'; expected: string }
  | { type: 'ability'; checks: AbilityCheck[] }

export type Stage = {
  id: string
  title: string
  lesson: string
  allowedCommands: string[]
  allowedFlags: Record<string, string[]>
  initialFs: SnapshotEntry[]
  users: User[]
  currentUser: string
  umask?: number
  goal: Goal
  solution: string
}

export type LoadedStage = Stage & { par: number; initialState: KernelState }
export type InvalidStage = { id: string | null; reason: string }

// stages/loader.ts
loadStages(raw: unknown): { stages: LoadedStage[]; invalid: InvalidStage[] }
```

`SnapshotEntry` は Task 1 の `types.ts` に既にある。ステージ JSON では
`FsSnapshot` を「パス → 属性」の辞書ではなく `SnapshotEntry[]`（`path` を
属性の一部として持つ配列）として表す。理由は 2 つある。配列なら
`buildFileSystem` にそのまま渡せること、そして JSON の中で順序
（親を子より先に書く）が視覚的に明確になることである。

- [ ] **Step 1: 失敗するテストを書く**

`tests/stages/loader.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { loadStages } from '../../src/stages/loader'

const alice = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }

function validStage(overrides: Record<string, unknown> = {}) {
  return {
    id: 's1',
    title: 'テスト',
    lesson: 'テスト用ステージ',
    allowedCommands: ['ls', 'cd'],
    allowedFlags: {},
    initialFs: [{ path: '/a.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644, content: 'x' }],
    users: [alice],
    currentUser: 'alice',
    goal: { type: 'stdout', expected: 'x\n' },
    solution: 'cat /a.txt',
    ...overrides,
  }
}

describe('loadStages: 正常系', () => {
  it('妥当なステージを 1 件読み込む', () => {
    const { stages, invalid } = loadStages([validStage()])
    expect(invalid).toEqual([])
    expect(stages).toHaveLength(1)
    expect(stages[0].id).toBe('s1')
  })

  it('par は solution から導出する（データに持たせない）', () => {
    const { stages } = loadStages([validStage({ solution: 'cat /a.txt | wc -l\nls' })])
    expect(stages[0].par).toBe(2)
  })

  it('umask を省略すると 0o022 になる', () => {
    const { stages } = loadStages([validStage()])
    expect(stages[0].initialState.umask).toBe(0o022)
  })

  it('umask を指定すればそれを使う', () => {
    const { stages } = loadStages([validStage({ umask: 0o077 })])
    expect(stages[0].initialState.umask).toBe(0o077)
  })

  it('initialState の cwd はルートになる', () => {
    const { stages } = loadStages([validStage()])
    expect(stages[0].initialState.cwd).toBe('/')
  })
})

describe('loadStages: 型の絞り込み（unknown からの安全な絞り込み）', () => {
  it('ルートが配列でなければ空扱いにする', () => {
    for (const bad of [null, 'x', {}, 42]) {
      const { stages, invalid } = loadStages(bad)
      expect(stages).toEqual([])
      expect(invalid).toEqual([])
    }
  })

  it('ステージがオブジェクトでなければ reject する', () => {
    const { invalid } = loadStages(['not an object'])
    expect(invalid).toHaveLength(1)
    expect(invalid[0].reason).toMatch(/オブジェクト/)
  })

  it('必須の文字列フィールドが欠けていれば reject する', () => {
    const stage = validStage()
    delete (stage as Record<string, unknown>).title
    const { invalid } = loadStages([stage])
    expect(invalid[0].reason).toMatch(/title/)
  })
})

describe('loadStages: フィールドごとの検証とエラーの帰属', () => {
  it('currentUser が users に無ければ reject し、reason に currentUser を含む', () => {
    const { invalid } = loadStages([validStage({ currentUser: 'nobody' })])
    expect(invalid[0].reason).toMatch(/currentUser/)
  })

  it('initialFs の親ディレクトリが無ければ reject し、reason に initialFs を含む', () => {
    const { invalid } = loadStages([
      validStage({ initialFs: [{ path: '/a/b.txt', type: 'file', uid: 1000, gid: 1000, mode: 0o644 }] }),
    ])
    expect(invalid[0].reason).toMatch(/initialFs/)
  })

  it('target の無い symlink は reject し、reason に initialFs を含む', () => {
    const { invalid } = loadStages([
      validStage({
        initialFs: [{ path: '/link', type: 'symlink', uid: 1000, gid: 1000, mode: 0o777 }],
      }),
    ])
    expect(invalid).toHaveLength(1)
    expect(invalid[0].reason).toMatch(/initialFs/)
  })

  it('goal.type が不明なら reject し、reason に goal を含む', () => {
    const { invalid } = loadStages([validStage({ goal: { type: 'nope' } })])
    expect(invalid[0].reason).toMatch(/goal/)
  })

  it('ability の checks に不明な user があれば reject する', () => {
    const { invalid } = loadStages([
      validStage({
        goal: { type: 'ability', checks: [{ user: 'nobody', path: '/a.txt', can: ['read'], cannot: [] }] },
      }),
    ])
    expect(invalid[0].reason).toMatch(/goal/)
  })

  it('solution が空文字列なら reject する', () => {
    const { invalid } = loadStages([validStage({ solution: '' })])
    expect(invalid[0].reason).toMatch(/solution/)
  })
})

describe('loadStages: id の重複', () => {
  it('同一 id の 2 件目以降を reject し、reason に id を含む', () => {
    const { stages, invalid } = loadStages([validStage({ id: 'dup' }), validStage({ id: 'dup' })])
    expect(stages).toHaveLength(1)
    expect(invalid).toHaveLength(1)
    expect(invalid[0].reason).toMatch(/dup/)
  })

  it('非隣接の重複も検出する', () => {
    const { stages, invalid } = loadStages([
      validStage({ id: 'dup' }),
      validStage({ id: 'other' }),
      validStage({ id: 'dup' }),
    ])
    expect(stages.map((s) => s.id)).toEqual(['dup', 'other'])
    expect(invalid).toHaveLength(1)
  })
})
```

- [ ] **Step 2: テストを実行して失敗を確認する**

```bash
npm test -- stages
```

Expected: FAIL — `Failed to resolve import "../../src/stages/loader"`

- [ ] **Step 3: `src/stages/types.ts` を書く**

```ts
import type { KernelState, Permission, SnapshotEntry, User } from '../kernel/types'

export type AbilityCheck = {
  user: string
  path: string
  can: Permission[]
  cannot: Permission[]
}

export type Goal =
  | { type: 'fs'; expected: SnapshotEntry[]; sameInode?: string[][] }
  | { type: 'stdout'; expected: string }
  | { type: 'ability'; checks: AbilityCheck[] }

export type Stage = {
  id: string
  title: string
  lesson: string
  allowedCommands: string[]
  allowedFlags: Record<string, string[]>
  initialFs: SnapshotEntry[]
  users: User[]
  currentUser: string
  umask?: number
  goal: Goal
  solution: string
}

export type LoadedStage = Stage & { par: number; initialState: KernelState }
export type InvalidStage = { id: string | null; reason: string }
```

- [ ] **Step 4: `src/stages/loader.ts` を書く**

```ts
import { buildFileSystem } from '../kernel/vfs'
import { parseSolution } from '../kernel/parseSolution'
import type { KernelState, Permission, SnapshotEntry, User } from '../kernel/types'
import type { AbilityCheck, Goal, InvalidStage, LoadedStage } from './types'

const PERMISSIONS: Permission[] = ['read', 'write', 'execute', 'delete']
const INODE_TYPES = ['file', 'dir', 'symlink']

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string')
}

function isPermissionArray(v: unknown): v is Permission[] {
  return Array.isArray(v) && v.every((x) => PERMISSIONS.includes(x as Permission))
}

function isUser(v: unknown): v is User {
  return (
    isRecord(v) &&
    typeof v.name === 'string' &&
    typeof v.uid === 'number' &&
    typeof v.gid === 'number' &&
    Array.isArray(v.groups) &&
    v.groups.every((g) => typeof g === 'number')
  )
}

function isSnapshotEntry(v: unknown): v is SnapshotEntry {
  if (!isRecord(v)) return false
  if (typeof v.path !== 'string') return false
  if (!INODE_TYPES.includes(v.type as string)) return false
  if (typeof v.uid !== 'number' || typeof v.gid !== 'number' || typeof v.mode !== 'number') return false
  if (v.content !== undefined && typeof v.content !== 'string') return false
  // target は symlink のみが持つ意味のあるフィールド（types.ts にコメントの
  // 形でしか強制されていない）。ここで弾いておかないと、target の無い
  // symlink が buildFileSystem を素通りし、syscall.ts の followSymlink_
  // にある `inode.target ?? '/'` というフォールバックにより「黙ってルートを
  // 指す symlink」という気づきにくい誤動作になる。ローダーの責務は
  // まさにこの種の不正なデータを名前付きの理由で弾くことなので、ここで
  // 検証する。
  if (v.type === 'symlink') {
    if (typeof v.target !== 'string') return false
  } else if (v.target !== undefined && typeof v.target !== 'string') {
    return false
  }
  return true
}

function validateGoal(raw: unknown, userNames: Set<string>): Goal | string {
  if (!isRecord(raw)) return 'goal がオブジェクトでない'
  if (raw.type === 'fs') {
    if (!Array.isArray(raw.expected) || !raw.expected.every(isSnapshotEntry)) {
      return 'goal.expected が正しい形式でない'
    }
    if (raw.sameInode !== undefined) {
      const ok = Array.isArray(raw.sameInode) && raw.sameInode.every(isStringArray)
      if (!ok) return 'goal.sameInode が正しい形式でない'
    }
    return { type: 'fs', expected: raw.expected as SnapshotEntry[], sameInode: raw.sameInode as string[][] | undefined }
  }
  if (raw.type === 'stdout') {
    if (typeof raw.expected !== 'string') return 'goal.expected が文字列でない'
    return { type: 'stdout', expected: raw.expected }
  }
  if (raw.type === 'ability') {
    if (!Array.isArray(raw.checks)) return 'goal.checks が配列でない'
    const checks: AbilityCheck[] = []
    for (const c of raw.checks) {
      if (
        !isRecord(c) ||
        typeof c.user !== 'string' ||
        typeof c.path !== 'string' ||
        !isPermissionArray(c.can) ||
        !isPermissionArray(c.cannot)
      ) {
        return 'goal.checks に不正な要素がある'
      }
      if (!userNames.has(c.user)) return `goal.checks が未知の user を参照している: ${c.user}`
      checks.push({ user: c.user, path: c.path, can: c.can, cannot: c.cannot })
    }
    return { type: 'ability', checks }
  }
  return `goal.type が fs でも stdout でも ability でもない: ${String(raw.type)}`
}

function validateStage(raw: unknown): LoadedStage | string {
  if (!isRecord(raw)) return 'ステージがオブジェクトでない'

  for (const field of ['id', 'title', 'lesson', 'currentUser', 'solution'] as const) {
    if (typeof raw[field] !== 'string') return `${field} が文字列でない`
  }
  if (!isStringArray(raw.allowedCommands)) return 'allowedCommands が文字列配列でない'
  if (!isRecord(raw.allowedFlags)) return 'allowedFlags がオブジェクトでない'
  for (const [cmd, flags] of Object.entries(raw.allowedFlags)) {
    if (!isStringArray(flags)) return `allowedFlags.${cmd} が文字列配列でない`
  }
  if (!Array.isArray(raw.initialFs) || !raw.initialFs.every(isSnapshotEntry)) {
    return 'initialFs が正しい形式でない'
  }
  if (!Array.isArray(raw.users) || !raw.users.every(isUser)) return 'users が正しい形式でない'
  const users = raw.users as User[]
  const userNames = new Set(users.map((u) => u.name))
  if (!userNames.has(raw.currentUser as string)) {
    return `currentUser が users の中に無い: ${String(raw.currentUser)}`
  }
  if (raw.umask !== undefined && typeof raw.umask !== 'number') return 'umask が数値でない'

  const goal = validateGoal(raw.goal, userNames)
  if (typeof goal === 'string') return `goal: ${goal}`

  const solutionKeys = parseSolution(raw.solution as string)
  if (solutionKeys.length === 0) return 'solution が空である'

  let fs
  try {
    fs = buildFileSystem(raw.initialFs as SnapshotEntry[])
  } catch (e) {
    return `initialFs: ${(e as Error).message}`
  }

  const currentUserRecord = users.find((u) => u.name === raw.currentUser)!
  const umask = (raw.umask as number | undefined) ?? 0o022
  const initialState: KernelState = { fs, cwd: '/', users, currentUser: currentUserRecord.uid, umask }

  return {
    id: raw.id as string,
    title: raw.title as string,
    lesson: raw.lesson as string,
    allowedCommands: raw.allowedCommands as string[],
    allowedFlags: raw.allowedFlags as Record<string, string[]>,
    initialFs: raw.initialFs as SnapshotEntry[],
    users,
    currentUser: raw.currentUser as string,
    umask: raw.umask as number | undefined,
    goal,
    solution: raw.solution as string,
    par: solutionKeys.length,
    initialState,
  }
}

export function loadStages(raw: unknown): { stages: LoadedStage[]; invalid: InvalidStage[] } {
  if (!Array.isArray(raw)) return { stages: [], invalid: [] }

  const stages: LoadedStage[] = []
  const invalid: InvalidStage[] = []
  const seenIds = new Set<string>()

  for (const item of raw) {
    const result = validateStage(item)
    if (typeof result === 'string') {
      const id = isRecord(item) && typeof item.id === 'string' ? item.id : null
      invalid.push({ id, reason: result })
      continue
    }
    if (seenIds.has(result.id)) {
      invalid.push({ id: result.id, reason: `id が重複している: ${result.id}` })
      continue
    }
    seenIds.add(result.id)
    stages.push(result)
  }

  return { stages, invalid }
}
```

- [ ] **Step 5: テストを実行して通ることを確認する**

```bash
npm test
```

Expected: PASS — `loader.test.ts` の全件が緑

- [ ] **Step 6: ビルドを確認してコミット**

```bash
npm run build
git add -A
git commit -m "ステージの型とローダを追加"
```

---

## Task 13: game 層 — セッション、スコア、進行保存

`stages` の上に、実際に遊べる状態を作る層。`kernel` の薄いラッパに徹し、
ファイルシステムや権限の意味論をここに書かない。

### allowedCommands / allowedFlags の判定タイミング

VimQuest はキーストロークごとに許可を判定したが、ここでは**行が完成した時点
（Enter を押した時点）で判定する**。1 行がパイプライン全体（複数コマンド）を
表しうるためである。パイプライン中の**全コマンド・全フラグ**が許可されて
初めて実行し、1 つでも許可されていなければ**行全体を実行しない**
（ファイルシステムへの副作用なし、コマンド数にも加算しない）。

### ability ゴールは実際に syscall を試す

`AbilityCheck` の判定は mode の値を一切比較しない。指定ユーザーとして
`state` を差し替え、実際に `readFile` / `writeFile` / `checkExecutable` /
`removeFile` 等を呼んでみて、成功したか失敗したかだけを見る。
これにより、中間ディレクトリの `x` 不足のような「対象自身の mode だけでは
説明できない失敗」も正しく検出できる。呼び出しは全て `state` のコピー
（`currentUser` だけ差し替えたもの）に対して行い、その結果は捨てる
（セッションの実 state には反映しない。あくまで検査である）。

**Files:**
- Create: `src/game/session.ts`, `src/game/scoring.ts`, `src/game/progress.ts`
- Test: `tests/game/session.test.ts`, `tests/game/scoring.test.ts`, `tests/game/progress.test.ts`

**Interfaces:**
- Consumes: `stages/types.ts` の `LoadedStage` `Goal` `AbilityCheck`、
  `kernel/parser.ts` の `parsePipeline`、`kernel/shell.ts` の `createShell` `execLine`、
  `kernel/syscall.ts` の `statPath` `readFile` `writeFile` `createFile` `removeFile`
  `removeDir` `checkExecutable`、`kernel/vfs.ts` の `walkTree`、
  `kernel/commands/*` の全コマンド実装
- Produces:

```ts
// scoring.ts
export type Stars = 1 | 2 | 3
starsFor(commandCount: number, par: number): Stars

// session.ts
export type HistoryEntry = { cwd: string; line: string; output: CommandResult }
export type Session = {
  stage: LoadedStage
  state: KernelState
  status: 'playing' | 'cleared'
  commandCount: number
  history: HistoryEntry[]
  rejected: string | null
}
startSession(stage: LoadedStage): Session
runLine(session: Session, line: string): Session
starsOfClear(session: Session): Stars
completeInput(session: Session, partial: string): string | null

// progress.ts
export type ClearRecord = { stars: Stars; bestCommandCount: number }
export type Progress = { version: 1; cleared: Record<string, ClearRecord> }
export const STORAGE_KEY: string
emptyProgress(): Progress
parseProgress(raw: string | null): Progress
recordClear(progress: Progress, stageId: string, stars: Stars, commandCount: number): Progress
isUnlocked(progress: Progress, stages: LoadedStage[], stageId: string): boolean
loadProgress(storage?: Storage): Progress
saveProgress(progress: Progress, storage?: Storage): void
```

`isLineAllowed` `matchesFsGoal` `matchesAbilityCheck` `checkPermission` は
`session.ts` 内部だけで使う非公開関数とする（外から呼ぶ必要がない）。

- [ ] **Step 1: 失敗するテストを書く（`scoring.ts` から）**

`tests/game/scoring.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { starsFor } from '../../src/game/scoring'

describe('starsFor', () => {
  it('par 以内なら 3', () => {
    expect(starsFor(5, 5)).toBe(3)
    expect(starsFor(3, 5)).toBe(3)
  })

  it('par の 1.5 倍以内なら 2（切り捨てで判定する）', () => {
    // par=7 の 1.5 倍は 10.5 → floor で 10。11 は超える。
    expect(starsFor(10, 7)).toBe(2)
    expect(starsFor(11, 7)).toBe(1)
  })

  it('それ以上なら 1', () => {
    expect(starsFor(100, 5)).toBe(1)
  })
})
```

- [ ] **Step 2: テストを実行して失敗を確認する**

```bash
npm test -- scoring
```

Expected: FAIL — `Failed to resolve import "../../src/game/scoring"`

- [ ] **Step 3: `scoring.ts` を実装する**

`src/game/scoring.ts`:

```ts
export type Stars = 1 | 2 | 3

export function starsFor(commandCount: number, par: number): Stars {
  if (commandCount <= par) return 3
  // commandCount は常に整数なので、floor を取っても不等号の意味は変わらない。
  // ceil にすると par が奇数のとき境界が 1 つ緩んでしまう。
  if (commandCount <= Math.floor(par * 1.5)) return 2
  return 1
}
```

- [ ] **Step 4: 失敗するテストを書く（`progress.ts` から）**

`tests/game/progress.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import {
  emptyProgress,
  isUnlocked,
  loadProgress,
  parseProgress,
  recordClear,
  saveProgress,
  STORAGE_KEY,
} from '../../src/game/progress'
import type { LoadedStage } from '../../src/stages/types'

function fakeStage(id: string): LoadedStage {
  return { id } as LoadedStage // isUnlocked は id しか見ない
}

describe('parseProgress', () => {
  it('null なら空の進行を返す', () => {
    expect(parseProgress(null)).toEqual(emptyProgress())
  })

  it('壊れた JSON なら空の進行を返す', () => {
    expect(parseProgress('{not json')).toEqual(emptyProgress())
  })

  it('version が違えば空の進行を返す', () => {
    expect(parseProgress(JSON.stringify({ version: 99, cleared: {} }))).toEqual(emptyProgress())
  })

  it('型の合わない記録は個別に捨てる', () => {
    const raw = JSON.stringify({
      version: 1,
      cleared: { good: { stars: 3, bestCommandCount: 5 }, bad: { stars: '3' } },
    })
    const progress = parseProgress(raw)
    expect(progress.cleared.good).toEqual({ stars: 3, bestCommandCount: 5 })
    expect(progress.cleared.bad).toBeUndefined()
  })
})

describe('recordClear', () => {
  it('初回クリアを記録する', () => {
    const progress = recordClear(emptyProgress(), 's1', 3, 5)
    expect(progress.cleared.s1).toEqual({ stars: 3, bestCommandCount: 5 })
  })

  it('より少ないコマンド数なら更新する', () => {
    const p1 = recordClear(emptyProgress(), 's1', 2, 8)
    const p2 = recordClear(p1, 's1', 3, 5)
    expect(p2.cleared.s1).toEqual({ stars: 3, bestCommandCount: 5 })
  })

  it('元の進行を破壊しない', () => {
    const p1 = emptyProgress()
    recordClear(p1, 's1', 3, 5)
    expect(p1.cleared.s1).toBeUndefined()
  })
})

describe('isUnlocked', () => {
  const stages = [fakeStage('s1'), fakeStage('s2'), fakeStage('s3')]

  it('最初のステージは常に解放されている', () => {
    expect(isUnlocked(emptyProgress(), stages, 's1')).toBe(true)
  })

  it('前のステージをクリアしていなければロックされている', () => {
    expect(isUnlocked(emptyProgress(), stages, 's2')).toBe(false)
  })

  it('前のステージをクリアしていれば解放される', () => {
    const progress = recordClear(emptyProgress(), 's1', 3, 1)
    expect(isUnlocked(progress, stages, 's2')).toBe(true)
    expect(isUnlocked(progress, stages, 's3')).toBe(false)
  })
})

describe('loadProgress / saveProgress: storage 障害', () => {
  it('getItem が例外を投げても空の進行を返す', () => {
    const storage = { getItem: () => { throw new Error('boom') } } as unknown as Storage
    expect(loadProgress(storage)).toEqual(emptyProgress())
  })

  it('setItem が例外を投げても呼び出し元は落ちない', () => {
    const storage = { setItem: () => { throw new Error('boom') } } as unknown as Storage
    expect(() => saveProgress(emptyProgress(), storage)).not.toThrow()
  })

  it('storage が無くても動く', () => {
    expect(loadProgress(undefined)).toEqual(emptyProgress())
    expect(() => saveProgress(emptyProgress(), undefined)).not.toThrow()
  })

  it('保存した内容を正しく読み戻す', () => {
    const store = new Map<string, string>()
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    } as unknown as Storage
    const progress = recordClear(emptyProgress(), 's1', 3, 5)
    saveProgress(progress, storage)
    expect(loadProgress(storage)).toEqual(progress)
    expect(store.has(STORAGE_KEY)).toBe(true)
  })
})
```

- [ ] **Step 5: テストを実行して失敗を確認する**

```bash
npm test -- progress
```

Expected: FAIL — `Failed to resolve import "../../src/game/progress"`

- [ ] **Step 6: `progress.ts` を実装する**

`src/game/progress.ts`:

```ts
import type { Stars } from './scoring'
import type { LoadedStage } from '../stages/types'

export type ClearRecord = { stars: Stars; bestCommandCount: number }
export type Progress = { version: 1; cleared: Record<string, ClearRecord> }

export const STORAGE_KEY = 'linuxquest:progress'

export function emptyProgress(): Progress {
  return { version: 1, cleared: {} }
}

function isClearRecord(v: unknown): v is ClearRecord {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  return (
    typeof r.stars === 'number' &&
    r.stars >= 1 &&
    r.stars <= 3 &&
    typeof r.bestCommandCount === 'number'
  )
}

export function parseProgress(raw: string | null): Progress {
  if (raw === null) return emptyProgress()
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return emptyProgress()
    const obj = parsed as Record<string, unknown>
    if (obj.version !== 1) return emptyProgress()
    if (typeof obj.cleared !== 'object' || obj.cleared === null) return emptyProgress()

    const cleared: Record<string, ClearRecord> = {}
    for (const [id, record] of Object.entries(obj.cleared as Record<string, unknown>)) {
      if (isClearRecord(record)) cleared[id] = record
    }
    return { version: 1, cleared }
  } catch {
    return emptyProgress()
  }
}

export function recordClear(
  progress: Progress,
  stageId: string,
  stars: Stars,
  commandCount: number,
): Progress {
  const existing = progress.cleared[stageId]
  const bestCommandCount = existing === undefined ? commandCount : Math.min(existing.bestCommandCount, commandCount)
  const bestStars = existing === undefined ? stars : (Math.max(existing.stars, stars) as Stars)
  return {
    ...progress,
    cleared: { ...progress.cleared, [stageId]: { stars: bestStars, bestCommandCount } },
  }
}

export function isUnlocked(progress: Progress, stages: LoadedStage[], stageId: string): boolean {
  const index = stages.findIndex((s) => s.id === stageId)
  if (index <= 0) return true
  return progress.cleared[stages[index - 1].id] !== undefined
}

function defaultStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

export function loadProgress(storage: Storage | undefined = defaultStorage()): Progress {
  if (storage === undefined) return emptyProgress()
  try {
    return parseProgress(storage.getItem(STORAGE_KEY))
  } catch {
    return emptyProgress()
  }
}

export function saveProgress(progress: Progress, storage: Storage | undefined = defaultStorage()): void {
  if (storage === undefined) return
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(progress))
  } catch {
    // 保存できなくてもゲームは続行する
  }
}
```

- [ ] **Step 7: テストを実行して通ることを確認する**

```bash
npm test -- scoring progress
```

Expected: PASS

- [ ] **Step 8: 失敗するテストを書く（`session.ts` から）**

`tests/game/session.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { completeInput, runLine, startSession, starsOfClear } from '../../src/game/session'
import { buildFileSystem, updateInode } from '../../src/kernel/vfs'
import type { LoadedStage } from '../../src/stages/types'

const alice = { name: 'alice', uid: 1000, gid: 1000, groups: [1000] }
const bob = { name: 'bob', uid: 1001, gid: 1001, groups: [1001] }

/**
 * initialFs を渡せば initialState は自動でそこから組み立てる
 * （initialFs と initialState が食い違う値を個別に指定できないようにするため、
 * overrides の展開より後にこの 2 つを確定させる）。
 *
 * ルート（inode 1）は buildFileSystem 経由だと root 所有・0o755 になる
 * （実 Unix と同じ既定値）。`rm /a.txt` のようにルート直下への削除・作成を
 * 試すテストが alice の権限で失敗しないよう、世界書き込み可能にしておく。
 * ability ゴールでルート自体の権限を検証したいテストは、initialFs で
 * 別のディレクトリの mode を明示的に指定すること。
 */
function stage(overrides: Partial<Omit<LoadedStage, 'initialFs' | 'initialState'>> & { initialFs?: LoadedStage['initialFs'] }): LoadedStage {
  const defaultFs = [
    { path: '/a.txt', type: 'file' as const, uid: 1000, gid: 1000, mode: 0o644, content: 'hello\n' },
  ]
  const users = overrides.users ?? [alice, bob]
  const initialFs = overrides.initialFs ?? defaultFs
  const fs = updateInode(buildFileSystem(initialFs), 1, { mode: 0o777 })

  return {
    id: 's1',
    title: 't',
    lesson: 'l',
    allowedCommands: ['cat', 'ls', 'cd', 'chmod', 'rm'],
    allowedFlags: {},
    users,
    currentUser: 'alice',
    goal: { type: 'stdout', expected: 'hello\n' },
    solution: 'cat /a.txt',
    par: 1,
    ...overrides,
    initialFs,
    initialState: { fs, cwd: '/', users, currentUser: 1000, umask: 0o022 },
  }
}

describe('runLine: 基本実行', () => {
  it('許可されたコマンドを実行しコマンド数を増やす', () => {
    const session = runLine(startSession(stage({})), 'cat /a.txt')
    expect(session.commandCount).toBe(1)
    expect(session.history.at(-1)?.output.stdout).toBe('hello\n')
  })

  it('stdout ゴールを満たすと cleared になる', () => {
    const session = runLine(startSession(stage({})), 'cat /a.txt')
    expect(session.status).toBe('cleared')
  })

  it('クリア後は追加のコマンドを実行しない', () => {
    const s1 = runLine(startSession(stage({})), 'cat /a.txt')
    const s2 = runLine(s1, 'cat /a.txt')
    expect(s2.commandCount).toBe(1)
  })

  it('各履歴エントリは実行時点の cwd を記録する（cd を挟んでも過去の行の表示が引きずられない）', () => {
    const initialFs = [
      { path: '/d', type: 'dir' as const, uid: 1000, gid: 1000, mode: 0o755 },
      { path: '/d/a.txt', type: 'file' as const, uid: 1000, gid: 1000, mode: 0o644, content: 'x\n' },
    ]
    // goal は既定のまま（'hello\n' を期待する）にして、pwd/cd では
    // 絶対にクリアしないようにし、cwd 記録の検証に集中する
    const s = stage({ allowedCommands: ['pwd', 'cd'], initialFs })
    const s1 = runLine(startSession(s), 'pwd')
    const s2 = runLine(s1, 'cd /d')
    expect(s2.history[0].cwd).toBe('/')
    expect(s2.history[1].cwd).toBe('/')
    const s3 = runLine(s2, 'pwd')
    expect(s3.history[2].cwd).toBe('/d')
    expect(s3.history[0].cwd).toBe('/') // 過去の行は書き換わらない
  })
})

describe('runLine: 許可判定', () => {
  it('許可されていないコマンドは実行せず、コマンド数も増やさない', () => {
    const s = stage({ allowedCommands: ['cat'], goal: { type: 'stdout', expected: 'nope' } })
    const session = runLine(startSession(s), 'ls')
    expect(session.commandCount).toBe(0)
    expect(session.rejected).toContain('ls')
    expect(session.state).toBe(s.initialState) // state が変わっていない（実行していない）
  })

  it('許可されていないフラグを含む行は実行しない', () => {
    const s = stage({ allowedCommands: ['ls'], allowedFlags: {} })
    const session = runLine(startSession(s), 'ls -l')
    expect(session.commandCount).toBe(0)
    expect(session.rejected).toContain('-l')
  })

  it('パイプライン中の 1 つでも許可されていなければ行全体を実行しない', () => {
    const s = stage({ allowedCommands: ['cat'], goal: { type: 'stdout', expected: 'HELLO\n' } })
    const session = runLine(startSession(s), 'cat /a.txt | tr a-z A-Z')
    expect(session.commandCount).toBe(0)
    expect(session.rejected).toContain('tr')
  })
})

describe('runLine: fs ゴール', () => {
  it('ファイルシステムの状態が一致すればクリアする', () => {
    const s = stage({
      allowedCommands: ['rm'],
      goal: { type: 'fs', expected: [] },
      solution: 'rm /a.txt',
    })
    const session = runLine(startSession(s), 'rm /a.txt')
    expect(session.status).toBe('cleared')
  })
})

describe('runLine: ability ゴール（実際に syscall を試す）', () => {
  it('中間ディレクトリの x 不足によるアクセス不可を検出する（対象自身の mode だけでは分からない失敗）', () => {
    const initialFs = [
      { path: '/secret', type: 'dir' as const, uid: 1000, gid: 1000, mode: 0o644 }, // r あり x 無し
      { path: '/secret/a.txt', type: 'file' as const, uid: 1000, gid: 1000, mode: 0o644 }, // 中身自体は誰でも読める mode
    ]
    const s = stage({
      allowedCommands: ['ls'],
      initialFs,
      goal: {
        type: 'ability',
        checks: [{ user: 'bob', path: '/secret/a.txt', can: [], cannot: ['read'] }],
      },
      solution: 'ls /',
    })
    const session = runLine(startSession(s), 'ls /')
    expect(session.status).toBe('cleared')
  })

  it('can が満たされなければクリアしない', () => {
    const initialFs = [{ path: '/a.txt', type: 'file' as const, uid: 1000, gid: 1000, mode: 0o600 }]
    const s = stage({
      allowedCommands: ['ls'],
      initialFs,
      goal: { type: 'ability', checks: [{ user: 'bob', path: '/a.txt', can: ['read'], cannot: [] }] },
      solution: 'ls /',
    })
    const session = runLine(startSession(s), 'ls /')
    expect(session.status).toBe('playing')
  })

  it('検査対象ディレクトリに固定名の同名ファイルが既にあっても write 検査を誤魔化されない', () => {
    const initialFs = [
      { path: '/locked', type: 'dir' as const, uid: 1000, gid: 1000, mode: 0o555 }, // bob には w が無い
      {
        path: '/locked/.__ability_probe__',
        type: 'file' as const,
        uid: 1000,
        gid: 1000,
        mode: 0o644,
      },
    ]
    const s = stage({
      allowedCommands: ['ls'],
      initialFs,
      goal: { type: 'ability', checks: [{ user: 'bob', path: '/locked', can: [], cannot: ['write'] }] },
      solution: 'ls /',
    })
    const session = runLine(startSession(s), 'ls /')
    expect(session.status).toBe('cleared')
  })

  it('ability の検査はセッションの実 state を変えない（chmod を検査に使っても副作用が残らない）', () => {
    const initialFs = [{ path: '/a.txt', type: 'file' as const, uid: 1000, gid: 1000, mode: 0o600 }]
    const s = stage({
      allowedCommands: ['ls'],
      initialFs,
      goal: { type: 'ability', checks: [{ user: 'bob', path: '/a.txt', can: [], cannot: ['delete'] }] },
      solution: 'ls /',
    })
    const before = s.initialState.fs
    runLine(startSession(s), 'ls /')
    expect(s.initialState.fs).toBe(before) // delete を試しても元の state は不変
  })
})

describe('starsOfClear', () => {
  it('par 通りなら 3 になる', () => {
    const session = runLine(startSession(stage({ par: 1 })), 'cat /a.txt')
    expect(starsOfClear(session)).toBe(3)
  })
})

describe('completeInput', () => {
  it('最初のトークンはステージで使えるコマンド名から補完する', () => {
    const s = stage({ allowedCommands: ['cat', 'cd'] })
    expect(completeInput(startSession(s), 'ca')).toBe('cat')
  })

  it('候補が複数あれば補完しない', () => {
    const s = stage({ allowedCommands: ['cp', 'cd', 'cat'] })
    expect(completeInput(startSession(s), 'c')).toBeNull()
  })

  it('2 語目以降はカレントディレクトリの中身から補完する', () => {
    const initialFs = [
      { path: '/report.txt', type: 'file' as const, uid: 1000, gid: 1000, mode: 0o644 },
      { path: '/readme.md', type: 'file' as const, uid: 1000, gid: 1000, mode: 0o644 },
    ]
    const s = stage({ initialFs })
    expect(completeInput(startSession(s), 'cat rep')).toBe('cat report.txt')
  })

  it('マッチが無ければ補完しない', () => {
    const s = stage({})
    expect(completeInput(startSession(s), 'cat zzz')).toBeNull()
  })
})
```

- [ ] **Step 9: テストを実行して失敗を確認する**

```bash
npm test -- game/session
```

Expected: FAIL — `Failed to resolve import "../../src/game/session"`

- [ ] **Step 10: `session.ts` を実装する**

`src/game/session.ts`:

```ts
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
```

- [ ] **Step 11: テストを実行して通ることを確認する**

```bash
npm test
```

Expected: PASS — `scoring.test.ts` `progress.test.ts` `session.test.ts` の全件が緑

- [ ] **Step 12: ビルドを確認してコミット**

```bash
npm run build
git add -A
git commit -m "game 層（セッション実行・ability 判定・スコア・進行保存）を追加"
```

---

## Task 14: UI と結線 — 1 ステージが遊べる状態にする

**このタスクで初めて実際に遊べるようになる。**

### VimQuest の教訓を最初から踏まえたキーボード設計

姉妹作 VimQuest は最終レビューで「ステージ選択画面がキーボードで操作できない」
というブロッカーを出した。原因は、window 全体に `keydown` を仕込んで
無条件に `preventDefault()` していたため、ボタンの `Enter`/`Space` による
既定の活性化まで潰していたことだった。

今回はそもそも構造でこれを起こしにくくする。**キー入力を奪うのは
ターミナルの入力欄（`<input>` 要素）1 つだけであり、ステージ選択画面には
その入力欄自体が存在しない。** 選択画面のカードは素の `<button>` であり、
`Tab` によるフォーカス移動と `Enter`/`Space` による活性化はブラウザの
既定動作に任せる。クリア画面の「次へ」「リトライ」ボタンも同様に
素のボタンなので、`Tab` + `Enter` で操作できる。**window に対する
グローバルな keydown ハンドラは作らない。**

**Files:**
- Create: `src/ui/render.ts`, `src/ui/input.ts`, `src/ui/styles.css`
- Modify: `src/main.ts`（Task 1 の暫定スタブを置き換える）
- Test: `tests/ui/render.test.ts`, `tests/ui/input.test.ts`

**Interfaces:**
- Consumes: `game/session.ts` の `Session` `runLine` `startSession` `starsOfClear` `completeInput`、
  `game/progress.ts` の `loadProgress` `saveProgress` `recordClear`、
  `stages/loader.ts` の `loadStages`
- Produces:

```ts
// render.ts
escapeHtml(s: string): string
export type PlayCallbacks = { onBack: () => void; onRetry: () => void; onNext: (() => void) | null }
renderPlay(container: HTMLElement, session: Session, callbacks: PlayCallbacks): void

// input.ts
export type TerminalInputHandlers = {
  onSubmit: (line: string) => void
  onHistoryUp: () => string | null
  onHistoryDown: () => string | null
  onTabComplete: (partial: string) => string | null
}
attachTerminalInput(inputEl: HTMLInputElement, handlers: TerminalInputHandlers): () => void
```

`renderPlay` は `session.status === 'playing'` のときだけ `.cmdline` の
`<input>` を描画する。クリア後は入れ替わりに「次へ」「リトライ」ボタンを
描画し、`callbacks.onNext` が `null`（最終ステージクリア時）なら
「次へ」ボタンを `disabled` にし、ヒント文言も「次へ」を案内しない。

バッファ内容・ステージ文言・コマンド出力（`stdout`/`stderr`）は
全て `escapeHtml` を通してから DOM 文字列に埋め込むこと。

- [ ] **Step 1: 失敗するテストを書く（`input.ts` から）**

`input.ts` は DOM の `<input>` を必要とするため、このテストファイルは
先頭に `// @vitest-environment happy-dom` を置く。

`tests/ui/input.test.ts`:

```ts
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
```

- [ ] **Step 2: テストを実行して失敗を確認する**

```bash
npm test -- ui/input
```

Expected: FAIL — `Failed to resolve import "../../src/ui/input"`

- [ ] **Step 3: `src/ui/input.ts` を実装する**

```ts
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
```

- [ ] **Step 4: `input.test.ts` が通ることを確認する**

```bash
npm test -- ui/input
```

Expected: PASS

- [ ] **Step 5: 失敗するテストを書く（`render.ts` から）**

`tests/ui/render.test.ts`:

```ts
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
```

- [ ] **Step 6: テストを実行して失敗を確認する**

```bash
npm test -- ui/render
```

Expected: FAIL — `Failed to resolve import "../../src/ui/render"`

- [ ] **Step 7: `src/ui/render.ts` を実装する**

```ts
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
        <div class="lesson">${escapeHtml(session.stage.lesson)}</div>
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
```

- [ ] **Step 8: テストを実行して通ることを確認する**

```bash
npm test
```

Expected: PASS — `input.test.ts` と `render.test.ts` の全件が緑

- [ ] **Step 9: `src/ui/styles.css` を書く**

gruvbox 系のダークテーマ。VimQuest と同じトークンを流用する。

```css
:root {
  --bg: #282828;
  --fg: #ebdbb2;
  --accent: #fabd2f;
  --error: #fb4934;
  --dim: #928374;
}

body { background: var(--bg); color: var(--fg); font-family: monospace; }

.game { display: flex; flex-direction: column; height: 100vh; padding: 1rem; box-sizing: border-box; }
.hud-top { margin-bottom: 0.5rem; }
.stage-title { font-weight: bold; color: var(--accent); }
.lesson { color: var(--dim); font-size: 0.9em; }
.allowed { color: var(--dim); font-size: 0.85em; }

.terminal { flex: 1; overflow-y: auto; display: flex; flex-direction: column; }
.log { flex: 1; overflow-y: auto; }
.entry { margin-bottom: 0.3rem; }
.prompt-line { color: var(--fg); }
.output { margin: 0; white-space: pre-wrap; word-break: break-all; }

.input-line { display: flex; gap: 0.4rem; }
.prompt { color: var(--accent); white-space: nowrap; }
.cmdline { flex: 1; background: transparent; color: var(--fg); border: none; outline: none; font-family: inherit; font-size: inherit; }

.rejected { color: var(--error); }
.cleared { text-align: center; }
.stars { font-size: 2rem; color: var(--accent); }

.hud-bottom { color: var(--dim); font-size: 0.85em; }
```

- [ ] **Step 10: `src/main.ts` を書き換える**

`src/main.ts`（Task 1 の暫定スタブを置き換える）:

```ts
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
```

`src/main.ts` が `import './ui/styles.css'` という副作用インポートを行うため、
`src/vite-env.d.ts` が無いと `tsc --noEmit` が
`Cannot find module or type declarations for side-effect import` で失敗する。
Vite プロジェクトの標準的な補助定義ファイルなので、無ければ作成すること:

`src/vite-env.d.ts`:

```ts
/// <reference types="vite/client" />
```

`renderStageSelect` は Task 16 で実装する。このタスクの時点では最小限の
プレースホルダを `src/ui/stageSelect.ts` に置き、単一のステージへ直接
入れるようにして動作確認する。

```ts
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
```

- [ ] **Step 11: ビルドを確認する**

```bash
npm run build
```

`src/stages/stages.json` がまだ存在しない場合は、動作確認のためだけの
最小 1 ステージ分の JSON を仮に置く（Task 15 で全 24 ステージに差し替える）。

`src/stages/stages.json`（仮）:

```json
[
  {
    "id": "tmp-1",
    "title": "仮ステージ",
    "lesson": "動作確認用",
    "allowedCommands": ["cat", "ls"],
    "allowedFlags": {},
    "initialFs": [
      { "path": "/a.txt", "type": "file", "uid": 1000, "gid": 1000, "mode": 420, "content": "hello\n" }
    ],
    "users": [{ "name": "alice", "uid": 1000, "gid": 1000, "groups": [1000] }],
    "currentUser": "alice",
    "goal": { "type": "stdout", "expected": "hello\n" },
    "solution": "cat /a.txt"
  }
]
```

（`420` は `0o644` の 10 進表記。JSON は 8 進リテラルを書けないため、
ステージデータは常に 10 進数で mode を表す。Task 15 でこの点を明記する。）

- [ ] **Step 12: ブラウザで実際に確認する**

```bash
npm run dev
```

`alice@quest:/$` のプロンプトが表示され、`cat /a.txt` と打って Enter を
押すと `hello` が表示されクリア画面になることを確認する。仮ステージの
`allowedCommands` には `ls` も含まれる（実行できることを確認する側）ので、
拒否メッセージの確認には許可されていないフラグ（例: `cat -n /a.txt`）を
使う。「`-n: このステージではまだ使わない`」のようなメッセージが出て
実行されず、コマンド数も増えないことを確認する。

- [ ] **Step 13: ビルドを確認してコミット**

```bash
npm run build
git add -A
git commit -m "UI と結線を追加して 1 ステージが遊べる状態にする"
```

---

## Task 15: 全 24 ステージのデータと解けることの自動検証

**このタスクの受け入れ基準は最初から 2 段にする。** 姉妹作 VimQuest は
「教えるコマンドを使わなければ ☆☆☆ が取れないこと」を全ステージで厳密に
要求しようとして 4 ラウンドの手戻りをした。理由は、`ls` `cd` のような
基本コマンドが全ステージで使える以上、間隔の付け方次第でほとんどの
操作が同じコマンド数の代替経路を持ちうるからである。今回は最初から
基準を緩める。

**必須（違反は欠陥）— レッスンに従って解いた player が損をしないこと。**
そのステージの `solution` が真の最短（コマンド数最少）であること。
これに反すると、教材どおりに解いた player が ☆☆ に落ち、無視した
player が ☆☆☆ を取るという逆転が起きる。

**望ましい（達成できなければ記録する）— 教えるコマンドが唯一の最短経路であること。**
同じコマンド数で教えるコマンドを回避できる経路が存在する場合、それは
許容する（回避しても ☆☆☆ は取れるので player は損をしない）。
テストに「最も安い回避経路とそのコマンド数」を記録すれば十分である。

**全探索はしない。** VimQuest は「教えるキーが必須か」を BFS で証明しようとして
8GB のヒープでも OOM した。今回はシェルのコマンドライン空間が更に広く
（任意の文字列 × 任意のフラグ × パイプの組み合わせ）、全探索は原理的に
不可能である。検証は**特定のコマンド列を実際に replay するリグレッションネット**
に限定する。証明ではないと明記すること。

### JSON に 8 進数リテラルは書けない

`mode` は常に 10 進数で書く。よく使う値の対応表:

| 8 進 | 10 進 | 意味 |
|---|---|---|
| `0o644` | 420 | 一般的なファイル（rw-r--r--） |
| `0o600` | 384 | 自分だけ読み書き |
| `0o755` | 493 | 一般的なディレクトリ・実行可能ファイル |
| `0o700` | 448 | 自分だけ入れる・実行できる |
| `0o777` | 511 | 全員に rwx |
| `0o444` | 292 | 全員読み取り専用 |
| `0o000` | 0 | 誰も触れない |
| `0o111` | 73 | 全員に実行ビットだけ |
| `0o1777` | 1023 | sticky bit 付きの `/tmp` 相当（rwxrwxrwt） |

### ルート（`/`）は既定で root 所有・`0o755` になる

`buildFileSystem` はルートを常に `{ uid: 0, gid: 0, mode: 0o755 }` として作る
（Task 2 で確定済み。実 Unix と同じ既定値）。**これは初期状態の宣言（`initialFs`）
そのものには影響しない** — `buildFileSystem` は権限チェックをせず、
どんな所有者・mode のファイルでも無条件に配置できる。影響するのは
**`solution` を実際に実行する場面**である。`alice` がルート直下に新規作成
（`touch /x`、`cat ... > /x` 等）や削除（`rm /x`）をしようとすると、
ルートの `0o755` では他ユーザーに書き込み権が無いため失敗する。

**ステージ作成時は、新規作成・削除・書き込みを伴う `solution` の起点として、
必ず `currentUser` が書き込める作業ディレクトリ（`/home/alice` 等）を
`initialFs` に用意すること。** ルート直下だけで完結させようとすると、
「想定解を再生したら EACCES で失敗する」という形で solvability テストに
現れる。実際に例 2（ステージ 7）はこの失敗を最初に踏んでから直した例である。

（Task 4〜13 の kernel・コマンドの単体テストがルートを世界書き込み可能に
書き換えているのは、個々の syscall やコマンドを他の権限の壁に邪魔されず
検証するための、テストに限った割り切りである。ステージデータでは
絶対に真似しないこと——ルートの権限を緩めると、このゲームの主題である
権限モデルそのものが骨抜きになる。）

### `ability` ゴールの `delete` は空でないディレクトリに対して書かない

Task 13 の `checkPermission`（`game/session.ts`）は `delete` の検査を実際の
`removeDir`/`removeFile` 呼び出しで行うが、`removeDir` は空でないディレクトリ
に対して**権限の有無に関わらず**常に `ENOTEMPTY` を投げる（emptiness チェックが
権限チェックより先に行われる実装順序のため）。したがって `cannot: ['delete']`
を空でないディレクトリに対して書くと、実際の権限とは無関係に常に「削除できない」
という判定になり、意図した権限のレッスンを検証できない。**delete の ability
検査はファイル、または空ディレクトリに対してのみ書くこと。**

### `xargs` 経由のコマンドは `allowedCommands` のカリキュラムゲートを通らない

`isLineAllowed`（`game/session.ts`）はパイプラインの各コマンドの**名前**（`cmd.name`）
だけを `allowedCommands` と照合する。`xargs cmd args...` の場合、`xargs` 自体は
チェックされるが、`xargs` の第一引数として渡された `cmd`（実際に繰り返し呼ばれる
コマンド名）は単なる文字列引数として扱われ、照合されない。`makeXargs` が束縛する
ディスパッチテーブルは `BASE_COMMANDS` 全体（全コマンド）であり、ステージごとの
`allowedCommands` による絞り込みは反映されない。

したがって、あるステージで `xargs` を解禁すると、**そのステージの `allowedCommands`
に含まれていないコマンド（まだ教えていないコマンドを含む）も `xargs` 経由なら
実行できてしまう。** これにより、fs ゴールを持つステージで xargs が使える場合、
まだ教えていない強力なコマンド（`sed`/`awk`/`chmod` 等）を xargs 経由で使うことで
想定解より短い経路が生まれうる。

s11-xargs のレビューで、この抜け穴自体は fs ゴールの削除課題に対して常に有効
（`grep` の正規表現による選択を使えば任意の対象集合を1コマンドで狙い撃ちできる）
であることを確認したが、24 ステージ中、xargs 解禁後に fs ゴールを使うステージは
s11 のみであり、s11 自体は「rm と rmdir という互換性の無い2種類の削除」を要求する
構成にして最小性を構造的に保証した（削除対象を全てファイル、あるいは全て
ディレクトリにすると、この抜け穴で必ず1コマンド化されてしまうため）。
**今後 xargs 解禁後に fs ゴールのステージを追加する場合は、対象を単一種類
（全てファイル、または全てディレクトリ）に揃えないこと。** ability/stdout
ゴールでは同種の「コマンド数を1に潰す」exploitは確認されていないが、
xargs 経由で未解禁のコマンドが呼べてしまうこと自体は変わらないため、
新しいステージを追加した際は個別に確認すること。

**Files:**
- Modify: `src/stages/stages.json`（Task 14 の仮データを置き換える）
- Test: `tests/stages/solvability.test.ts`

**Interfaces:**
- Consumes: `stages/loader.ts` の `loadStages`、`game/session.ts` の `startSession` `runLine`、
  `kernel/parseSolution.ts` の `parseSolution`
- Produces: 追加のコードは無い。`stages.json` の中身と、それを検証するテストだけを作る。

### カリキュラム（設計仕様 6 節と同一）

| # | 教えるもの | ゴール種別 |
|---|---|---|
| 1 | `pwd` `ls` `cd` | fs |
| 2 | `cat` | stdout |
| 3 | `mkdir` `touch` `rm` `rmdir` | fs |
| 4 | `cp` `mv` | fs |
| 5 | `ln` と `ln -s` の違い | fs |
| 6 | `find -name` | stdout |
| 7 | パイプ `\|`、リダイレクト `>` `>>` | fs |
| 8 | `grep` | stdout |
| 9 | `wc` `head` `tail` `sort` `uniq` | stdout |
| 10 | `cut` `tr` | stdout |
| 11 | `xargs`（par が効く山場） | fs |
| 12 | `sed` 基本（置換） | stdout |
| 13 | `awk` 基本（フィールド抽出） | stdout |
| 14 | `id` `whoami` `groups` | stdout |
| 15 | `ls -l` の 10 文字の読み方 | stdout |
| 16 | `chmod` 数値表記 | ability |
| 17 | `chmod` シンボリック表記 | ability |
| 18 | ディレクトリの `x` は通過権（山場） | ability |
| 19 | ディレクトリの `r` と `x` の違い | ability |
| 20 | 削除できるかは親ディレクトリの `w` で決まる（山場） | ability |
| 21 | `chown` `chgrp` と所有権 | ability |
| 22 | `umask` は引き算である | ability |
| 23 | sticky bit と `/tmp` | ability |
| 24 | 総合演習: 複数ユーザーで共有するディレクトリの設計 | ability |

`allowedCommands` は前のステージまでのコマンドを累積する。
`allowedFlags` はそのステージで新しく解禁するフラグだけを追加する
（前のステージで解禁済みのフラグは自動的に使い続けられる——
コマンドと違ってフラグは `Record<string, string[]>` なので、
実装時は「そのコマンドの許可フラグ配列に追記する」形で累積させること）。

### 手順

1. 各ステージを 6 節の表に沿って設計する（対象ユーザー、初期 FS、ゴール、想定解）。
2. `solution` を実際に `runLine` で再生し、ゴールが満たされることを確認する
   （手で数えた `par` が信用できるのは、実際に動かして確認した後だけである）。
3. 想定解より短い経路が無いか自分で考え、無ければ確信を持てる根拠を
   コメントに残す。見つかれば `solution` を短縮するか、ステージのデータ
   （バッファ・ターゲット・ユーザー構成）を見直す。
4. `tests/stages/solvability.test.ts` に、各ステージの `solution` を
   replay してゴール達成・`commandCount <= par`・使用コマンドとフラグが
   全て許可されていることを検証するテーブル駆動テストを書く。
5. 望ましい基準（唯一性）について、教えるコマンドを使わない代替経路を
   思いつく範囲で 1〜2 個 replay し、`par` 未満にならないことを確認する。
   `par` と同数の代替が見つかった場合は許容し、コメントで記録する。
   `par` 未満の代替が見つかった場合は 3 に戻ってやり直す。

**テストが赤くなったら、まず疑うべきは実装ではなく自分の手計算である。**
ただし kernel の挙動が実 Linux と食い違うと確信した場合は、
`solution` を無理に書き換えず、具体的な入出力と根拠を添えて
NEEDS_CONTEXT で報告すること。VimQuest では実装エージェントが
これを 3 回行い、3 回とも計画側の誤りだったことが判明している。

### 山場ステージの設計指針

**ステージ 11（`xargs`）:** par を「コマンド数」で測る意義が最も出る場所。
例えば 5 個のファイルに同じ操作をするとき、1 個ずつ操作すれば 5 コマンド、
`xargs` でまとめれば 2 コマンド（`ls | xargs cmd` 等）で済む差を作る。

**ステージ 18（ディレクトリの `x` は通過権）:** `r` はあるが `x` が無い
ディレクトリと、`x` はあるが `r` が無いディレクトリを両方用意し、
「`ls` はできないが中のファイルは名前を知っていれば開ける」体験を作る。

**ステージ 20（削除は親ディレクトリの `w` で決まる）:** 対象ファイル自身は
読み取り専用（`0o444` 等）だが親ディレクトリには書き込み権があるため
削除できてしまう、という逆説的な状況を作る。

### 例 1: ステージ 1（`pwd` `ls` `cd`、fs ゴール）

```json
{
  "id": "s01-nav",
  "title": "1. 今どこにいるか",
  "lesson": "pwd で現在地を確認し、cd でディレクトリを移動し、ls で中身を見る。",
  "allowedCommands": ["pwd", "ls", "cd"],
  "allowedFlags": {},
  "initialFs": [
    { "path": "/home", "type": "dir", "uid": 0, "gid": 0, "mode": 493 },
    { "path": "/home/alice", "type": "dir", "uid": 1000, "gid": 1000, "mode": 493 },
    { "path": "/home/alice/work", "type": "dir", "uid": 1000, "gid": 1000, "mode": 493 },
    { "path": "/home/alice/work/report.txt", "type": "file", "uid": 1000, "gid": 1000, "mode": 420, "content": "done\n" }
  ],
  "users": [{ "name": "alice", "uid": 1000, "gid": 1000, "groups": [1000] }],
  "currentUser": "alice",
  "goal": { "type": "fs", "expected": [
    { "path": "/home", "type": "dir", "uid": 0, "gid": 0, "mode": 493 },
    { "path": "/home/alice", "type": "dir", "uid": 1000, "gid": 1000, "mode": 493 },
    { "path": "/home/alice/work", "type": "dir", "uid": 1000, "gid": 1000, "mode": 493 },
    { "path": "/home/alice/work/report.txt", "type": "file", "uid": 1000, "gid": 1000, "mode": 420, "content": "done\n" }
  ] },
  "solution": "cd /home/alice/work\nls\npwd"
}
```

このステージは fs ゴールだが `initialFs` と `expected` が完全に同じ
（何も変更しない）。移動と閲覧しか教えないステージなので、これは
意図的である。par は 3。`cd` を経ずに `ls /home/alice/work` 1 発で
中身を見ることもできてしまう（2 コマンドで済む）ため、**この設計のままでは
par の最小性に違反する。** 実際にステージを書くときは、`cd` を使わない
経路が `par` 未満にならないよう、複数階層を跨がせる・`pwd` の出力を
使わせる等でコマンド数を揃えること（本行はあくまで JSON の書式を
示す例であり、この par 3 は未検証の仮の値である）。

### 例 2: ステージ 7（パイプとリダイレクト、fs ゴール）

```json
{
  "id": "s07-pipe",
  "title": "7. つなげて渡す",
  "lesson": "| で前のコマンドの出力を次のコマンドに渡す。> で結果をファイルに保存する。",
  "allowedCommands": ["pwd", "ls", "cd", "cat", "mkdir", "touch", "rm", "rmdir", "cp", "mv", "ln", "find"],
  "allowedFlags": { "ln": ["-s"] },
  "initialFs": [
    { "path": "/home", "type": "dir", "uid": 0, "gid": 0, "mode": 493 },
    { "path": "/home/alice", "type": "dir", "uid": 1000, "gid": 1000, "mode": 493 },
    { "path": "/home/alice/data.txt", "type": "file", "uid": 1000, "gid": 1000, "mode": 420, "content": "42\n" }
  ],
  "users": [{ "name": "alice", "uid": 1000, "gid": 1000, "groups": [1000] }],
  "currentUser": "alice",
  "goal": { "type": "fs", "expected": [
    { "path": "/home", "type": "dir", "uid": 0, "gid": 0, "mode": 493 },
    { "path": "/home/alice", "type": "dir", "uid": 1000, "gid": 1000, "mode": 493 },
    { "path": "/home/alice/data.txt", "type": "file", "uid": 1000, "gid": 1000, "mode": 420, "content": "42\n" },
    { "path": "/home/alice/copy.txt", "type": "file", "uid": 1000, "gid": 1000, "mode": 420, "content": "42\n" }
  ] },
  "solution": "cd /home/alice\ncat data.txt > copy.txt"
}
```

**この例は、ステージデータ作成時に注意すべき点を示すために意図的に
「一度失敗した形」から直したものである。** 最初の草案は `/data.txt` と
`/copy.txt` をルート直下に置いていたが、`buildFileSystem` は初期状態を
無条件に組み立てる（権限チェックをしない）一方、**`solution` の実行時は
本物の権限判定を通る。** ルート（`/`）は既定で `root` 所有・`0o755` になるため、
`cat ... > /copy.txt` は alice の権限では新規作成できず失敗する。
これは kernel のバグではなく、実 Unix と同じ正しい挙動である。
**ステージ作成時は、alice が書き込める作業ディレクトリ（`/home/alice` 等）を
必ず `initialFs` に含め、新規作成や削除を伴う `solution` はそこを起点にすること。**
（Task 4〜13 の単体テストがルートを世界書き込み可能にしているのは、
個々の syscall・コマンドを他の権限の壁に邪魔されず検証するための
テスト専用の割り切りであり、実際のステージデータには適用しない。
ステージのルート権限をテストと同じように緩めると、この節の主題である
権限モデルそのものが骨抜きになる。）

`cd /home/alice\ncat data.txt > copy.txt` は 2 コマンド（par 2）。
同じ結果を `cp data.txt copy.txt`（`cd` の後に 1 コマンド、計 2 コマンド）
でも達成できてしまう（`cp` は前のステージで既に解禁済みのため）。
これは 5.2 節の「望ましい」基準の範囲内（同コストの回避経路）であり
欠陥ではないが、テストに記録すること。このステージの本題であるパイプ
自体を要求するには、複数行のフィルタリングが要る `expected` にするなど、
実際の設計では単純なコピーより複雑にする必要がある
（この JSON も書式のみを示す簡略例であり、そのままでは教材として弱い）。

### 例 3: ステージ 18（ディレクトリの `x` は通過権、ability ゴール）

```json
{
  "id": "s18-traverse",
  "title": "18. 通れるけど見えない",
  "lesson": "ディレクトリの x は「中を通り抜けられるか」であって「実行できるか」ではない。r が無くても x があれば、名前を知っているファイルは開ける。",
  "allowedCommands": ["pwd", "ls", "cd", "cat", "chmod"],
  "allowedFlags": { "chmod": [] },
  "initialFs": [
    { "path": "/vault", "type": "dir", "uid": 1000, "gid": 1000, "mode": 493 },
    { "path": "/vault/secret.txt", "type": "file", "uid": 1000, "gid": 1000, "mode": 420, "content": "1234\n" }
  ],
  "users": [
    { "name": "alice", "uid": 1000, "gid": 1000, "groups": [1000] },
    { "name": "bob", "uid": 1001, "gid": 1001, "groups": [1001] }
  ],
  "currentUser": "alice",
  "goal": {
    "type": "ability",
    "checks": [
      { "user": "bob", "path": "/vault/secret.txt", "can": ["read"], "cannot": [] },
      { "user": "bob", "path": "/vault", "can": [], "cannot": ["read"] }
    ]
  },
  "solution": "chmod 101 /vault"
}
```

`0o101` = 65（10 進）。所有者に `x` のみ、その他に `x` のみを与え、
`r` は誰にも与えない。bob は `/vault` を `ls` できない（`cannot: ['read']`）が、
名前を知っている `secret.txt` は開ける（`can: ['read']`）。par は 1。
`chmod 555` や `chmod 101` など、同じ能力を満たす mode は複数あり得るが、
`ability` ゴールは能力だけを見るのでどれでも正解になる——**これが
`ability` ゴールを採用した理由そのものである。**

- [ ] **Step 1: 失敗するテストを書く**

`tests/stages/solvability.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { runLine, startSession } from '../../src/game/session'
import { parseSolution } from '../../src/kernel/parseSolution'
import { parsePipeline } from '../../src/kernel/parser'
import { loadStages } from '../../src/stages/loader'
import stagesJson from '../../src/stages/stages.json'

const { stages, invalid } = loadStages(stagesJson)

describe('全ステージが正しく読み込める', () => {
  it('invalid が空である', () => {
    expect(invalid).toEqual([])
  })

  it('24 ステージ揃っている', () => {
    expect(stages).toHaveLength(24)
  })

  it('id が重複していない', () => {
    expect(new Set(stages.map((s) => s.id)).size).toBe(stages.length)
  })
})

describe('各ステージが想定解でちょうど par でクリアできる（必須条件）', () => {
  for (const stage of stages) {
    it(`${stage.id}: solution が par(${stage.par}) でクリアする`, () => {
      const lines = parseSolution(stage.solution)
      let session = startSession(stage)
      for (const line of lines) {
        expect(session.rejected).toBeNull()
        session = runLine(session, line)
      }
      expect(session.status).toBe('cleared')
      expect(session.commandCount).toBe(stage.par)
    })
  }
})

describe('solution が allowedCommands / allowedFlags の範囲内である', () => {
  for (const stage of stages) {
    it(`${stage.id}: 使用するコマンドとフラグが全て許可されている`, () => {
      const lines = parseSolution(stage.solution)
      for (const line of lines) {
        const pipeline = parsePipeline(line)
        for (const cmd of pipeline) {
          expect(stage.allowedCommands).toContain(cmd.name)
          const allowedFlags = stage.allowedFlags[cmd.name] ?? []
          for (const arg of cmd.args) {
            if (arg.startsWith('-')) expect(allowedFlags).toContain(arg)
          }
        }
      }
    })
  }
})
```

**この時点ではまだ `par` 未満の代替経路が無いことは検証していない
（それは Step 3 で個別に追加する）。** まずは「想定解が実際に動くこと」
だけを固定する。

- [ ] **Step 2: 24 ステージ分の `stages.json` を書く**

6 節の表と 3 つの例、山場ステージの設計指針に従って全 24 ステージを作る。
1 ステージ書くごとに `npm test -- solvability` を実行し、そのステージが
緑になってから次へ進むこと（後回しにして最後にまとめて直そうとすると、
どのステージのどの想定が誤っていたか切り分けにくくなる）。

- [ ] **Step 3: 望ましい基準（唯一性）の記録を追加する**

各ステージについて、教えるコマンドを使わない代替経路を 1 つ以上考え、
それを `tests/stages/solvability.test.ts` に追記する。VimQuest の教訓により
**全探索ではなく個別の replay** にする。

```ts
describe('望ましい基準: 教えるコマンドを避けた代替経路の記録（regression net であり証明ではない）', () => {
  it('s01-nav: cd を使わず ls に絶対パスを渡す経路は par と同数（許容範囲、記録のみ）', () => {
    const stage = stages.find((s) => s.id === 's01-nav')!
    const session = ['ls /home/alice/work', 'pwd'].reduce(runLine, startSession(stage))
    expect(session.commandCount).toBeLessThanOrEqual(stage.par) // par 未満なら必須条件違反として扱う
  })

  // 他のステージについても同様に、思いつく範囲で記録する。
  // par 未満の代替が見つかった場合はステージ設計を見直すこと（必須条件違反）。
})
```

- [ ] **Step 4: テストを実行して全件が通ることを確認する**

```bash
npm test
```

Expected: PASS — `solvability.test.ts` を含む全件が緑

- [ ] **Step 5: 実行時間を確認する**

```bash
npm test
```

出力の `Duration` を確認する。全探索を避けている限り、この時点でも
2〜3 秒程度で収まるはずである。大きく超える場合は `solvability.test.ts` の
どこかで意図せず広い探索をしていないか確認すること。

- [ ] **Step 6: ビルドを確認する**

```bash
npm run build
```

- [ ] **Step 7: ブラウザで実際に確認する**

```bash
npm run dev
```

少なくとも 3 ステージ（1、7 か 11、18 か 20）を実際に最後までクリアし、
想定通りに ☆ が付くことを確認する。

- [ ] **Step 8: コミット**

```bash
git add -A
git commit -m "全 24 ステージのデータと解けることの自動検証を追加"
```

---

## Task 16: ステージ選択画面と全体の結線

これが最後のタスクである。Task 14 の暫定 `renderStageSelect`
（最初のステージへ直行するだけの仮実装）を本実装に差し替え、
24 ステージ全てを行き来できるようにする。

**カードは素の `<button>` のままにする。** Task 14 で確立した
「キーを奪うのはターミナル入力欄だけ」という原則をここでも守る。
選択画面に `keydown` の購読を追加しない。ロックされたカードは
`disabled` にし、クリックもキーボードの `Enter`/`Space` による
活性化も自然に無効化されるので、個別の判定コードを書く必要がない。

**Files:**
- Modify: `src/ui/stageSelect.ts`（Task 14 の暫定版を置き換える）
- Modify: `src/ui/styles.css`（選択画面のスタイルを追加）
- Test: `tests/ui/stageSelect.test.ts`

**Interfaces:**
- Consumes: `stages/types.ts` の `LoadedStage`、`game/progress.ts` の `Progress` `isUnlocked`、
  `ui/render.ts` の `escapeHtml`
- Produces:

```ts
renderStageSelect(
  container: HTMLElement,
  stages: LoadedStage[],
  progress: Progress,
  onSelect: (stage: LoadedStage) => void,
): void
```

- [ ] **Step 1: 失敗するテストを書く**

`tests/ui/stageSelect.test.ts`:

```ts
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
```

- [ ] **Step 2: テストを実行して失敗を確認する**

```bash
npm test -- ui/stageSelect
```

Expected: FAIL — 暫定版は `.card` を描画しないため各アサーションが落ちる

- [ ] **Step 3: `src/ui/stageSelect.ts` を実装する**

```ts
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
```

- [ ] **Step 4: テストを実行して通ることを確認する**

```bash
npm test
```

Expected: PASS — 全件が緑

- [ ] **Step 5: `src/main.ts` を確認する**

Task 14 で書いた `main.ts` は既に `renderStageSelect` を `import` して
呼んでいる。**Task 14 の暫定版 `stageSelect.ts` を Step 3 の内容で
上書きするだけで、`main.ts` 自体の変更は不要**（同じ関数シグネチャの
まま実装だけ差し替えたため）。差分が無いことを確認する。

```bash
git diff --stat src/main.ts
```

Expected: 差分なし

- [ ] **Step 6: `src/ui/styles.css` に選択画面のスタイルを追記する**

```css
.stage-select { max-width: 640px; margin: 0 auto; padding: 2rem 1rem; }
.stage-select h1 { color: var(--accent); }
.intro { color: var(--dim); }

.stage-list { display: flex; flex-direction: column; gap: 0.5rem; }
.card {
  display: flex;
  justify-content: space-between;
  align-items: center;
  background: transparent;
  border: 1px solid var(--dim);
  color: var(--fg);
  font-family: inherit;
  padding: 0.6rem 1rem;
  cursor: pointer;
  text-align: left;
}
.card.locked { opacity: 0.5; cursor: default; }
.card-stars { color: var(--accent); }
```

- [ ] **Step 7: 全ステージを通しでブラウザ確認する**

```bash
npm run dev
```

新規状態でステージ 1 のみ解放されていることを確認したうえで、
以下を実際に操作して確かめる。

1. `Tab` でカードにフォーカスが移り、`Enter` で入場できる
   （**キーボードだけで開けることを必ず確認する**。VimQuest は
   これを最終レビューまで見落とし、マウス専用の状態で放置していた）
2. ステージ 1 を解いて ☆ 評価が表示され、ステージ 2 が解放される
3. ページを再読み込みしても進行が残っている
4. `Tab` で「一覧へ」ボタンに移り `Enter` で選択画面へ戻れる
5. 権限系ステージ（18 か 20）で `ls` などの拒否メッセージが正しく出る
6. 最終ステージ（24）をクリアすると「次へ」ボタンが `disabled` になり、
   ヒント文言も「次へ」を案内しない

- [ ] **Step 8: 最終ビルドを確認してコミット**

```bash
npm test
npm run build
git add -A
git commit -m "ステージ選択画面を実装し全 24 ステージを結線する"
```

---

## 完了条件

- `npm test` が全件緑（kernel・stages・game・ui の全テスト）
- `npm run build` がクリーン
- ブラウザで新規状態から最終ステージまで実際にクリアできる
- Task 16 の Step 7 のキーボード操作確認が全て通る

