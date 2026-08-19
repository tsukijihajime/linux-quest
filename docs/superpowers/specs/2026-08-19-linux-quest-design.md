# LinuxQuest 設計仕様

作成日: 2026-08-19

## 1. 概要

ブラウザで動く、Linux コマンドとファイル権限を学ぶゲームである。
VimQuest（本物のテキストバッファを盤面にした Vim 学習ゲーム）の姉妹作として、
同じ思想——「見た目の演出ではなく意味論を本物にする」——を Linux の
ファイルシステムと権限モデルに適用する。

プロジェクト名は仮に `LinuxQuest` とする。

### 設計の中心にある判断

権限（パーミッション）は Linux 教材の中で最も誤解されやすい領域であり、
かつ「実際に操作させて失敗させる」ことが最も効く領域でもある。
`chmod 755` を暗記させる教材は多いが、なぜそれが動くのかを体感させる教材は少ない。

これを実現するには、権限判定を後付けの機能として作ってはならない。
権限はあらゆるファイル操作の入口で効く横断的な仕組みなので、
最初から核（カーネル）に組み込む。コマンドはその上の薄い層とする。

VimQuest との関係: ステージローダ・par 導出・進行保存・層構造・
検証テストの設計パターンは踏襲するが、コードは別リポジトリとして複製する。
共有できる量が小さい一方、モノレポ化は公開済みリポジトリを壊すリスクと
ビルド構成の複雑化を招くため、パターンの流用に留める。

## 2. スコープ

### 含むもの

- ファイル操作: `pwd ls cd cat mkdir touch rm rmdir cp mv ln find`
- テキスト処理とパイプ: `| > >> grep wc sort uniq head tail cut tr sed awk xargs`
- 権限: `chmod chown chgrp umask stat id whoami groups`
- 複数ユーザー・複数グループのモデル（`su` によるログイン切り替えは含まない）
- sticky bit の意味と体験。setuid はビットの存在のみ扱う（3.2 節参照。
  効果の検証はプロセスを生成しない今回のスコープの外）
- 全 24 ステージのカリキュラム
- ステージ選択画面、進行の永続化、コマンド実行回数による ☆ 評価
- `↑` `↓` によるコマンド履歴、`Tab` によるパス・コマンド補完

### 含まないもの（非目標）

- プロセス・ジョブ制御（`ps` `kill` `jobs` `bg` `fg` `nice`、シグナル）。
  権限・ファイル操作とは別の心理モデルであり、同じ作品に詰めると
  学習の焦点がぼやける。将来の別作品の題材とする。
- `su` `sudo` によるユーザー切り替え。ステージが「あなたは誰か」を
  宣言する形で複数ユーザーの権限を扱う。
- ネットワーク系コマンド（`curl` `ssh` `scp` 等）
- シェルスクリプトの制御構造（`for` `if` `function` 等）。
  ループの代替は `xargs` と `find -exec` で扱う。
- 環境変数、シェル設定ファイル（`.bashrc` 等）
- 本物のシェル文法の完全な再現（波括弧展開、コマンド置換のネスト等）。
  最低限の glob・パイプ・リダイレクト・クォートに絞る。
- ステージエディタ、サーバー連携、アカウント、ランキング

## 3. アーキテクチャ

依存は一方向にのみ流れる。

```
ui  →  game  →  stages
                  ↓
                kernel   （どこにも依存しない）
```

VimQuest の `core` に相当する位置に `kernel` を置く。
DOM に一切依存しない純粋 TypeScript とする。

### 3.1 kernel — ファイルシステムと権限のカーネル

```ts
type Uid = number
type Gid = number

type User = { name: string; uid: Uid; gid: Gid; groups: Gid[] }

type Mode = number  // 12 bit: setuid/setgid/sticky + rwx rwx rwx

type Inode = {
  type: 'file' | 'dir' | 'symlink'
  uid: Uid
  gid: Gid
  mode: Mode
  content?: string        // file
  target?: string         // symlink
  children?: Map<string, number>  // dir: 名前 → inode 番号
}

type FileSystem = {
  inodes: Map<number, Inode>
  nextInodeNumber: number
}

type KernelState = {
  fs: FileSystem
  cwd: string
  users: User[]
  currentUser: Uid
}
```

ファイル分割:

| ファイル | 責務 |
|---|---|
| `types.ts` | 上記の型定義 |
| `vfs.ts` | inode の生成・パス解決・ツリー操作。**権限を判定しない** |
| `perm.ts` | アクセス判定。`canRead` `canWrite` `canExecute` `canDelete` |
| `syscall.ts` | `open` `read` `write` `create` `unlink` `mkdir` `stat` `chmod` `chown` `chgrp` 等。**すべて `perm` を通る** |
| `parser.ts` | コマンドラインの字句解析（引数分割、クォート、パイプ/リダイレクトの検出）。FS 状態に触れない純粋な文字列処理 |
| `shell.ts` | パース結果を受け取り、glob パターンをファイルシステムに対して展開してからパイプラインを構成して実行する |
| `commands/*.ts` | 各コマンドの実装。`syscall` の関数だけを呼ぶ |

**コマンドは `vfs` を直接触ってはならない。必ず `syscall` 経由にする。**
これにより権限チェックの漏れが構造的に起きない。VimQuest で
「オペレータは `buffer.ts` のプリミティブだけを使う」と決めたのと同じ発想である。

### 3.2 パス解決と権限判定の細則

- パス解決は先頭から 1 階層ずつ行う。**パスの各要素を探すたびに、
  今いるディレクトリの `x`（実行 = 通過権）を要求する。** これは
  最終要素の 1 つ前までのディレクトリだけでなく、**最終要素そのものを
  格納しているディレクトリにも同様にかかる**（`/a/b/c.txt` を開くには
  `/`・`/a`・`/a/b` の 3 つ全てで `x` が要る）。持っていなければ
  `ENOENT` 相当のエラーにする。ディレクトリに `r` があるかどうかは
  通過に関係しない。
- ディレクトリの中身を列挙する（`ls`）には、そのディレクトリ自身の `r` が要る。
- ディレクトリの中の名前を**知っていて**開く（`cat dir/file`）には、
  そのディレクトリ自身の `r` は不要で `x` だけで足りる。
  `ls` はできないが存在を知っていれば開ける、という体験を作る。
- ファイルを削除・リネームできるかは、**そのファイル自身の権限ではなく
  親ディレクトリの `w` と `x`** で決まる。読み取り専用のファイルでも、
  親ディレクトリに書き込み権があれば削除できる。
- `chmod`（mode の変更）は root 相当かファイルの所有者本人のみ行える。
  所有者は自分のファイルを読めなくても書けなくても mode を変更できる
  （自分の権限を自分で戻せる）。
- `chgrp`（グループの変更）は、root 相当なら任意のグループへ、
  所有者本人なら**自分が所属しているグループへのみ**変更できる。
  所有していないグループへは所有者であっても変更できない。
- `chown`（所有者の変更）は **root 相当のみ**行える。実 Unix と同じく、
  一般ユーザーは自分のファイルの所有者を他人に譲渡できない
  （ディスク使用量の付け替えを防ぐ仕組みである）。この区別を失うと、
  「`chown` は所有権の移転であり `chmod` とは別物」というステージ 21 の
  教材が成立しなくなる。
- symlink 自体の権限は常に `777` として扱い、実際のアクセス可否は
  解決先（target）の権限で決まる。
- setuid ビットは `mode` の一部として保持し、`chmod` で立てたり消したりできる。
  ただし本来の効果（実行時に実効ユーザーがファイル所有者に切り替わる）は
  プロセスを生成しない今回のスコープでは検証しようがないため、
  どのステージも setuid の**効果**を確認する対象にしない。ビットの
  存在だけを扱う（`ls -l` の 11 文字目に出る、`chmod` で操作できる、
  という表面的な事実のみ）。効果まで教材にするなら、実効ユーザーを
  切り替える機構を kernel に新設する判断が要るが、それは今回の
  スコープを超えるため見送る。
- sticky bit が立ったディレクトリでは、そのディレクトリの `w` があっても、
  ファイルの所有者か root でなければ削除・リネームできない。
- `umask` は新規作成物の mode から**引き算する**値であり、
  それ自体が mode ではない。ファイルの既定は `666`、ディレクトリは `777` から
  umask を引いた値になる。

これらはユニットテストで固定する。

### 3.3 stages — ステージ定義

ロジックを持たず、JSON データとローダのみを置く。VimQuest と同じ構成。

### 3.4 game — ゲーム進行

ステージのロード、ゴール判定、コマンド実行回数の計数、☆ 評価、進行の永続化。
`kernel` の薄いラッパに徹し、ファイルシステムや権限の意味論をここに書かない。

### 3.5 ui — 描画と入力

プロンプト表示、出力ログ、入力行、コマンド履歴、Tab 補完、
ステージ選択画面、キーボードイベントの受け取り。
ゲームのルールを一切持たない。

## 4. コマンドラインの文法

対応する構文は次に絞る。

- 単純なコマンドと引数: `ls -la /home`
- クォート: `"..."` と `'...'`（変数展開はしない。`'...'` と `"..."` を同一視してよい）
- パイプ: `cmd1 | cmd2 | cmd3`
- リダイレクト: `> file`（上書き）、`>> file`（追記）。入力リダイレクト `<` は含めない
- glob: `*` と `?` のみ。`[...]` は含めない
- 複数行・セミコロン区切り・`&&` `||` は含めない

パース結果:

```ts
type Redirect = { type: 'overwrite' | 'append'; path: string }

type SimpleCommand = { name: string; args: string[]; redirect: Redirect | null }

type Pipeline = SimpleCommand[]
```

`shell.ts` はパイプラインを順に実行し、前段の標準出力を次段の標準入力に渡す。
リダイレクトはパイプラインの最後のコマンドにのみ許可する。

## 5. ステージ定義

```ts
type Stage = {
  id: string
  title: string
  lesson: string
  allowedCommands: string[]       // このステージで使えるコマンド名
  allowedFlags: Record<string, string[]>  // コマンドごとに使えるフラグ
  initialFs: FsSnapshot           // 初期のファイルシステム
  users: User[]
  currentUser: string             // users の name を指す
  umask?: number                  // 省略時は 0o022
  goal: Goal
  solution: string                // 想定解。改行区切りで複数コマンドを表す
}

type FsSnapshot = {
  // パス → { type, mode, uid, gid, content? }  の平坦な辞書
  [path: string]: {
    type: 'file' | 'dir' | 'symlink'
    mode: number
    owner: string   // users の name を指す
    group: string
    content?: string
    target?: string
  }
}

type Goal =
  | { type: 'fs'; expected: FsSnapshot; sameInode?: string[][] }
  | { type: 'stdout'; expected: string }
  | { type: 'ability'; checks: AbilityCheck[] }

type AbilityCheck = {
  user: string                    // users の name を指す
  path: string
  // 'execute' はパスの種類で意味が変わる。ディレクトリなら通過権
  // （3.2 節）、ファイルなら実行ビットそのものを指す。
  can: ('read' | 'write' | 'execute' | 'delete')[]
  cannot: ('read' | 'write' | 'execute' | 'delete')[]
}
```

ゴールは 3 種類とする。

- **fs**: 最終的なファイルシステムのスナップショットが `expected` と一致する。
  ファイル操作・権限変更レッスン用。
  `sameInode` は、指定した各パスグループが同一 inode を指すことを追加で検証する。
  **`FsSnapshot` はパスごとの type / mode / content の辞書であり、
  これだけでは `ln a b`（ハードリンク）と `cp a b`（コピー）を区別できない**
  ——どちらも 2 つのパスに同一内容のファイルが存在する状態として見えるためである。
  ステージ 5（`ln` と `ln -s` の違い）はこの `sameInode` で
  「ハードリンクは同一 inode、コピーは別 inode」を検証する。
- **stdout**: 最後に実行したコマンド（パイプラインなら全体）の標準出力が
  `expected` と一致する。テキスト処理レッスン用。
- **ability**: 採点時に `checks` の各項目について、指定ユーザーとして
  実際に `syscall` を呼び出し、`can` が全て成功し `cannot` が全て失敗することを
  確認する。**期待する mode の値を直接比較してはならない。**
  同じ能力を満たす mode は複数あり得るため（例: `750` と `755` は
  グループ外の読み取り可否だけが違う）、mode の一致で判定すると
  正解を不当に 1 つに固定してしまう。これは VimQuest で par の
  想定解を 1 つに固定して 4 ラウンドの手戻りを生んだ教訓を踏まえた判断である。

### 5.1 solution のフォーマットと par の導出

`solution` は改行区切りの文字列とする。各行が 1 つのパイプライン
（`cmd1 | cmd2 | cmd3` のように `|` でつながれた一連のコマンド）を表す。
空行と、各行の前後の空白は無視する。`parseSolution(solution): string[]` が
この文字列を行の配列へ展開する（VimQuest の `parseKeys` に相当する）。

`par` はデータとして持たず、`parseSolution(solution).length` から導出する。
二重管理を避けるためである。ここでの 1 行 = 1 コマンド（パイプラインなら
その全体で 1）である。
パイプでつないだ 1 行（`cmd1 | cmd2 | cmd3`）は 1 コマンドとして数える。
リダイレクトを伴う行も 1 コマンドである。

この定義により、`for` 相当のループを手で複数行に展開するより、
`xargs` や `find -exec` でまとめる方が有利になる。
これが `xargs` の存在理由を player 側に作る。

### 5.2 ステージ設計の受け入れ基準

VimQuest の設計で得た教訓をここでは最初から適用する。基準は 2 段に分ける。

**必須（違反は欠陥）— レッスンに従って解いた player が損をしないこと。**
そのステージの `solution` が真の最短（コマンド数最少）であること。
これに反すると、教材どおりに解いた player が ☆☆ に落ち、
教材を無視した player が ☆☆☆ を取るという逆転が起きる。

**望ましい（達成できなければ記録する）— 教えるコマンドが唯一の最短経路であること。**
同じコマンド数で教えるコマンドを回避できる経路が存在する場合、
教えたコマンドを使っても ☆☆☆ は取れるので player が損をすることはない。
この状態は許容し、テストに「最も安い回避経路とそのコマンド数」を記録する。
回避経路が想定解より**少ない**場合は上の必須条件の違反であり、データを直す。

検証は「par が最短であること」と「最も安い回避経路のコマンド数を記録すること」の
2 点に落ちる。全探索ではなく、特定のコマンド列を実行して確認する
リグレッションネットとして実装する（証明ではないと明記する）。

### 5.3 「教えるコマンドを要求できない」ケースについて

`ls` `cd` `cat` のような基本コマンドは全ステージで使える前提になるため、
後半のステージほど「新しいコマンドを使わなくても前段のコマンドの組み合わせで
同じコマンド数に到達できる」ケースが増える。VimQuest で `hjkl` と
数字プレフィックスが持った役割と同型の問題である。

原則としてこれは 5.2 節の 2 段基準で吸収する。個別のコマンドを
「原理的に要求できない」と仕様であらかじめ宣言することはしない
（VimQuest の `u`/`ge`/`^` に相当する原理的な例外は、今のところ
このドメインには見当たらない）。ステージ実装時に発見された場合は、
そのステージの設計を見直すか、5.2 節の「望ましい」側に記録する。

## 6. カリキュラム

全 24 ステージ。

| # | 教えるもの | ゴール種別 |
|---|---|---|
| 1 | `pwd` `ls` `cd` | fs |
| 2 | `cat` | stdout |
| 3 | `mkdir` `touch` `rm` `rmdir` | fs |
| 4 | `cp` `mv` | fs |
| 5 | `ln` と `ln -s` の違い | fs |
| 6 | `find -name` | stdout |
| 7 | パイプ `|`、リダイレクト `>` `>>` | fs |
| 8 | `grep` | stdout |
| 9 | `wc` `head` `tail` `sort` `uniq` | stdout |
| 10 | `cut` `tr` | stdout |
| 11 | `xargs`（par が効く山場） | fs |
| 12 | `sed` 基本（置換） | stdout |
| 13 | `awk` 基本（フィールド抽出） | stdout |
| 14 | `id` `whoami` `groups` | stdout |
| 15 | `ls -l` の 10 文字の読み方 | stdout |
| 16 | `chmod` 数値表記 | ability |
| 17 | `chmod` シンボリック表記（`u+x` `g-w` 等） | ability |
| 18 | ディレクトリの `x` は通過権（山場） | ability |
| 19 | ディレクトリの `r` と `x` の違い | ability |
| 20 | 削除できるかは親ディレクトリの `w` で決まる（山場） | ability |
| 21 | `chown` `chgrp` と所有権 | ability |
| 22 | `umask` は引き算である | ability |
| 23 | sticky bit と `/tmp` | ability |
| 24 | 総合演習: 複数ユーザーで共有するディレクトリの設計 | ability |

18 と 20 が権限側の山場であり、いずれも「失敗の仕方が具体的」という
このドメインの強みが最も活きる。11 は par（コマンド数）の意義が
最も明確に体感できる山場である。

## 7. game 層の仕様

### 7.1 スコア

VimQuest と同一の基準を、打鍵数の代わりにコマンド実行回数に適用する。

| 条件 | 評価 |
|---|---|
| コマンド数 ≤ par | ☆☆☆ |
| コマンド数 ≤ par × 1.5 | ☆☆ |
| クリアのみ | ☆ |

`par × 1.5` は端数を切り捨てる（VimQuest の `starsFor` と同じ理由: コマンド数は
常に整数なので、`k <= par*1.5` と `k <= floor(par*1.5)` は同値であり、
切り上げにすると境界が緩んで本来 ☆1 になるべき手が ☆2 になる場合がある）。

### 7.2 進行の永続化

`localStorage` のキー `linuxquest:progress` に、VimQuest と同型のデータを保存する。

```ts
type Progress = {
  version: 1
  cleared: Record<string, { stars: number; bestCommandCount: number }>
}
```

ステージ N をクリアするとステージ N+1 が解放される。
`localStorage` が使えない場合は保存を諦めて続行する。

## 8. ui 層の仕様

- プロンプトは `<user>@quest:<cwd>$` の形式で表示する。
- 出力ログ（過去の入力と結果）と、現在の入力行を分けて表示する。
- `↑` `↓` でコマンド履歴を辿る。
- `Tab` で補完する。補完候補はコマンド名（入力の最初のトークンのとき）と
  パス（それ以降のとき）。パスの補完は `kernel` の VFS を読むだけで実現でき、
  本物のシェルより実装が容易である（プロセスや `$PATH` の探索が不要なため）。
- HUD にステージ名・レッスン文・使えるコマンド一覧・コマンド数 / par を表示する。
- クリア時に ☆ 評価を表示し、次のステージへ進むか `R` でリトライする。
- 許可されていないコマンドやフラグを含む行は、**実際には実行しない**
  （ファイルシステムへの副作用を起こさず、コマンド数にも加算しない）。
  出力欄には「このステージでは `-X` はまだ扱わない」という趣旨の
  エラーメッセージだけを表示する。VimQuest がキー入力の時点で弾くのに対し、
  こちらは行が完成した時点（Enter を押した時点）で弾く。1 行が
  複数のコマンド性質を宣言する単位だからである。判定はパイプライン中の
  全コマンド・全フラグに対して行い、1 つでも許可されていなければ
  行全体を実行しない。
- 配色は VimQuest と同じ gruvbox 系のダークテーマを流用する。

## 9. テスト戦略

### 9.1 kernel のユニットテスト

「初期 FS + ユーザー + コマンド列 → 期待される FS / 標準出力 / 権限判定結果」の
表をテーブル駆動で並べる。3.2 節の細則を全て網羅する。TDD で進める。

### 9.2 ステージの解けることの自動検証

各ステージの `solution` を `shell.ts` 経由で実行し、以下を検証する。

- ゴールが達成される
- 消費コマンド数（`parseSolution(solution).length`）が `par` 以下である
- `solution` の全コマンドとフラグが `allowedCommands` / `allowedFlags` に含まれる

5.2 節の 2 段基準に従い、想定解より少ないコマンド数で達成できる経路が
存在しないことを、記録された候補列で確認する（全探索はしない。
VimQuest で全探索が OOM した教訓を踏まえ、最初から特定列の replay に限定する）。

### 9.3 UI

手動確認とする。

## 10. エラー処理

| 事象 | 扱い |
|---|---|
| 存在しないコマンド | `command not found` 相当のエラーを標準エラーに出す |
| 許可されていないコマンド・フラグ | 実行結果としてエラーメッセージを返す（8 節参照） |
| 権限不足でのファイル操作 | `Permission denied` 相当のエラーを返す。ゲームを止めない |
| `localStorage` の読み書き失敗 | 保存を諦めて続行する |
| ステージ JSON の不正 | ロード時に検証し、該当ステージを一覧から除外する
  （VimQuest 最終レビューの指摘を踏まえ、「ロック表示にする」と
  「一覧から除外する」を仕様と実装で一致させる。今回は除外を採用する） |

## 11. ディレクトリ構成

```
linux-quest/
  index.html
  package.json
  tsconfig.json
  vite.config.ts
  src/
    kernel/
      types.ts
      parseSolution.ts
      vfs.ts
      perm.ts
      syscall.ts
      parser.ts
      glob.ts
      shell.ts
      commands/
        helpers.ts
        nav.ts       // pwd ls cd cat
        fsops.ts     // mkdir touch rm rmdir cp mv ln find
        text1.ts     // grep wc head tail sort uniq
        text2.ts     // cut tr sed awk xargs
        perm.ts      // chmod chown chgrp umask stat id whoami groups
    stages/
      stages.json
      types.ts
      loader.ts
    game/
      session.ts
      progress.ts
      scoring.ts
    ui/
      render.ts
      input.ts
      stageSelect.ts
      styles.css
    main.ts
  tests/
    kernel/
      parseSolution.test.ts
      vfs.test.ts
      perm.test.ts
      syscall.test.ts
      parser.test.ts
      glob.test.ts
      shell.test.ts
      commands/
        nav.test.ts
        fsops.test.ts
        text1.test.ts
        text2.test.ts
        perm.test.ts
    stages/
      loader.test.ts
      solvability.test.ts
    game/
      session.test.ts
      scoring.test.ts
      progress.test.ts
    ui/
      input.test.ts
      render.test.ts
      stageSelect.test.ts
  docs/
```

## 12. 技術スタック

VimQuest と同一とする。

- Vite（開発サーバとビルド）
- TypeScript（strict モード）
- Vitest（ユニットテスト）
- UI フレームワークは使わない。素の DOM 操作で描画する

最終成果物は静的ファイルへビルドでき、任意の静的ホスティングに置ける。
