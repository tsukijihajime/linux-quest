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

/** 1 行 1 コマンドの経路をそのまま再生する。クリア後の行は runLine が無視する */
function route(stageId: string, lines: string[]) {
  const stage = stages.find((s) => s.id === stageId)
  if (stage === undefined) throw new Error(`ステージが無い: ${stageId}`)
  return lines.reduce(runLine, startSession(stage))
}

function parOf(stageId: string): number {
  const stage = stages.find((s) => s.id === stageId)
  if (stage === undefined) throw new Error(`ステージが無い: ${stageId}`)
  return stage.par
}

describe('想定解の途中ではクリアしない（無駄手が無いこと = par 最小性の必要条件）', () => {
  for (const stage of stages) {
    it(`${stage.id}: 先頭 1..${stage.par - 1} 行だけではクリアしない`, () => {
      const lines = parseSolution(stage.solution)
      for (let n = 1; n < lines.length; n += 1) {
        const session = lines.slice(0, n).reduce(runLine, startSession(stage))
        expect(session.status, `先頭 ${n} 行でクリアしている`).toBe('playing')
      }
    })
  }
})

describe('初期状態ではゴールが満たされていない', () => {
  for (const stage of stages) {
    // pwd は全ステージで使え、状態を変えない。これでクリアするなら
    // 「初期状態がすでにゴール」であり、par の最小性が壊れている。
    it(`${stage.id}: 状態を変えない pwd 1 発ではクリアしない`, () => {
      expect(route(stage.id, ['pwd']).status).toBe('playing')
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

/**
 * 望ましい基準（計画書 5.2 節）の記録。ここに書くのは「教えるコマンドを避けた経路」と
 * 「一括処理で par を下回ろうとする経路」を実際に replay した結果であり、
 * **証明ではなくリグレッションネットである**（シェルのコマンドライン空間は
 * 全探索できないため、VimQuest の BFS/OOM の教訓に従って個別 replay に限定した）。
 *
 * 判定は 2 段:
 *   - par 未満のコマンド数でクリアする経路が見つかったら必須条件違反（欠陥）。
 *     ここではそれを「安く済ませようとした経路が playing のままである」形で固定する。
 *   - par と同数でクリアできる回避経路は許容し、記録するだけにする。
 */
describe('望ましい基準: 代替経路の記録（regression net であり証明ではない）', () => {
  it('s01-nav: pwd/ls だけの 1 コマンドでは移動先のパスを出力できない（cd が必須）', () => {
    expect(parOf('s01-nav')).toBe(2)
    expect(route('s01-nav', ['ls /home/alice/work/reports']).status).toBe('playing')
    expect(route('s01-nav', ['pwd']).status).toBe('playing')
  })

  it('s02-cat: ls では中身を出せない（par 1 なので最短性は自明）', () => {
    expect(parOf('s02-cat')).toBe(1)
    expect(route('s02-cat', ['ls /home/alice/notes']).status).toBe('playing')
  })

  it('s03-make: 4 つの変更には 4 コマンド必要。touch を空出力のリダイレクトで代用しても同数（許容）', () => {
    expect(parOf('s03-make')).toBe(4)
    expect(
      route('s03-make', [
        'mkdir /home/alice/project',
        'touch /home/alice/project/main.c',
        'rm /home/alice/junk.txt',
      ]).status,
    ).toBe('playing')
    const alt = route('s03-make', [
      'mkdir /home/alice/project',
      'ls /home/alice/nope > /home/alice/project/main.c',
      'rm /home/alice/junk.txt',
      'rmdir /home/alice/trash',
    ])
    expect(alt.status).toBe('cleared')
    expect(alt.commandCount).toBe(4)
  })

  it('s04-copy: cp を cat + リダイレクトで代用しても同数（許容）。mv だけでは足りない', () => {
    expect(parOf('s04-copy')).toBe(2)
    expect(route('s04-copy', ['mv /home/alice/draft.txt /home/alice/final.txt']).status).toBe('playing')
    const alt = route('s04-copy', [
      'cat /home/alice/draft.txt > /home/alice/backup/draft.txt',
      'mv /home/alice/draft.txt /home/alice/final.txt',
    ])
    expect(alt.status).toBe('cleared')
    expect(alt.commandCount).toBe(2)
  })

  it('s05-link: cp では同じ実体にならない（sameInode により ln が必須）', () => {
    expect(parOf('s05-link')).toBe(2)
    expect(
      route('s05-link', [
        'cp /home/alice/data.csv /home/alice/hard.csv',
        'ln -s /home/alice/data.csv /home/alice/soft.csv',
      ]).status,
    ).toBe('playing')
  })

  it('s06-find: ls は絶対パスを列挙できない（par 1 なので最短性は自明）', () => {
    expect(parOf('s06-find')).toBe(1)
    expect(route('s06-find', ['ls /var/log']).status).toBe('playing')
  })

  it('s07-redirect: 1 行目を cp で代用しても同数（許容）。1 コマンドでは追記分が作れない', () => {
    expect(parOf('s07-redirect')).toBe(2)
    expect(route('s07-redirect', ['cat /home/alice/header.txt > /home/alice/list.txt']).status).toBe('playing')
    const alt = route('s07-redirect', [
      'cp /home/alice/header.txt /home/alice/list.txt',
      "find /home/alice/logs -name '*.log' >> /home/alice/list.txt",
    ])
    expect(alt.status).toBe('cleared')
    expect(alt.commandCount).toBe(2)
  })

  it('s08-grep: cat だけでは INFO 行が混ざる（grep が必須）', () => {
    expect(parOf('s08-grep')).toBe(1)
    expect(route('s08-grep', ['cat /var/log/web1.log /var/log/web2.log']).status).toBe('playing')
  })

  it('s09-count: head を省くと 3 件出てしまう（par 1 なので最短性は自明）', () => {
    expect(parOf('s09-count')).toBe(1)
    expect(route('s09-count', ['sort /home/alice/visits.txt | uniq -c | sort -r']).status).toBe('playing')
  })

  it('s10-cut: cut だけでは小文字のまま（tr が必須）', () => {
    expect(parOf('s10-cut')).toBe(1)
    expect(route('s10-cut', ['cut -d : -f 1 /home/alice/users.csv']).status).toBe('playing')
  })

  it('s11-xargs: 1 つずつ処理すると 6 コマンドかかる（par 2 の 3 倍で ★ 1 つ）', () => {
    expect(parOf('s11-xargs')).toBe(2)
    const oneByOne = route('s11-xargs', [
      'rm /home/alice/build/a.o',
      'rm /home/alice/build/b.o',
      'rm /home/alice/build/c.o',
      'rmdir /home/alice/tmp/t1',
      'rmdir /home/alice/tmp/t2',
      'rmdir /home/alice/tmp/t3',
    ])
    expect(oneByOne.status).toBe('cleared')
    expect(oneByOne.commandCount).toBe(6)
    expect(oneByOne.commandCount).toBeGreaterThan(parOf('s11-xargs'))
  })

  /**
   * s11 の par 2 最小性は「削除対象にファイルとディレクトリが混在する」ことに依っている。
   * rm はディレクトリを消せず（EISDIR）、rmdir はファイルを消せない（ENOTDIR）。
   * 1 行のパイプラインで走らせられる xargs は 1 つのコマンド名しか取らず、
   * このシェルに `;` や `&&` は無いため、1 コマンドで両方を片付ける経路は存在しない。
   *
   * この構造が必要な理由: 削除対象が全てファイルだと、grep が完全な正規表現
   * （選択 `|` を含む）を使えるため「find で広く拾い、grep で削除対象だけに絞って
   * xargs rm へ渡す」という 1 コマンド解が必ず作れてしまう。拡張子や文字数など
   * ファイル名の付け方をどう変えても、任意の有限集合は正規表現で選べるためである。
   */
  it('s11-xargs: グロブの ? を使った 1 コマンド解は残すべきファイルまで巻き込む（回帰）', () => {
    // '?.*' は a.o b.o c.o だけでなく m.c n.txt にも一致するため、
    // 残すべきファイルが消えてゴールの木と一致しない。
    expect(route('s11-xargs', ["find /home/alice -name '?.*' | xargs rm"]).status).toBe('playing')
    expect(route('s11-xargs', ["find /home/alice -name '?.?' | xargs rm"]).status).toBe('playing')
  })

  it('s11-xargs: grep の正規表現で削除対象だけを選んでも、ディレクトリが残るので 1 コマンドでは終わらない', () => {
    expect(route('s11-xargs', ["find /home/alice -name '*.*' | grep '\\.o$' | xargs rm"]).status).toBe('playing')
    expect(route('s11-xargs', ["find /home/alice -name '*.*' | grep -v '\\.(c|txt)$' | xargs rm"]).status).toBe(
      'playing',
    )
    expect(route('s11-xargs', ["find / -name '*.*' | grep '\\.(o|txt)$' | xargs rm"]).status).toBe('playing')
  })

  it('s11-xargs: rmdir 側だけを一括で片付けても .o ファイルが残る', () => {
    expect(route('s11-xargs', ["find /home/alice -name 't?' | xargs rmdir"]).status).toBe('playing')
    expect(route('s11-xargs', ["find /home/alice -name '??' | xargs rmdir"]).status).toBe('playing')
  })

  it('s11-xargs: 1 つの xargs でファイルとディレクトリの両方は消せない（rm は EISDIR、rmdir は ENOTDIR）', () => {
    expect(route('s11-xargs', ["find /home/alice -name '*.o' | xargs rmdir"]).status).toBe('playing')
    expect(route('s11-xargs', ['cd /home/alice', 'find . -name ?* | xargs rm']).status).toBe('playing')
    expect(route('s11-xargs', ['cd /home/alice/tmp', 'ls | xargs rmdir']).status).toBe('playing')
  })

  it('s12-sed: 1 つ目の置換だけでは warn が残る（par 1 なので最短性は自明）', () => {
    expect(parOf('s12-sed')).toBe(1)
    expect(route('s12-sed', ['sed s/8080/9090/ /home/alice/app.conf']).status).toBe('playing')
  })

  it('s13-awk: cut では列の並べ替えも空白区切りもできない（awk が必須）', () => {
    expect(parOf('s13-awk')).toBe(1)
    expect(route('s13-awk', ['cut -d : -f 3,1 /home/alice/team.csv']).status).toBe('playing')
  })

  it('s14-whoami: whoami / groups では uid と gid をまとめて出せない（par 1 なので最短性は自明）', () => {
    expect(parOf('s14-whoami')).toBe(1)
    expect(route('s14-whoami', ['whoami']).status).toBe('playing')
    expect(route('s14-whoami', ['groups']).status).toBe('playing')
  })

  it('s15-lsl: -l 無しの ls や stat では期待する行が出ない（par 1 なので最短性は自明）', () => {
    expect(parOf('s15-lsl')).toBe(1)
    expect(route('s15-lsl', ['ls /home/alice/share | grep ^-rw-rw-']).status).toBe('playing')
    expect(route('s15-lsl', ['stat /home/alice/share/notes.txt']).status).toBe('playing')
  })

  it('s16-chmod-num: 2 ファイルへ同じ mode を一括適用する経路は成立しない（要求が違う）', () => {
    expect(parOf('s16-chmod-num')).toBe(2)
    expect(route('s16-chmod-num', ["find /home/alice/pub -name '*.txt' | xargs chmod 644"]).status).toBe('playing')
    expect(route('s16-chmod-num', ["find /home/alice/pub -name '*.txt' | xargs chmod 666"]).status).toBe('playing')
  })

  it('s16-chmod-num: 記号表記で書いても同数（許容、ability ゴールは mode の値を見ない）', () => {
    const alt = route('s16-chmod-num', [
      'chmod a+r /home/alice/pub/readme.txt',
      'chmod a+rw /home/alice/pub/inbox.txt',
    ])
    expect(alt.status).toBe('cleared')
    expect(alt.commandCount).toBe(2)
  })

  it('s17-chmod-sym: plan は g+w が必要で secret は g+w が邪魔なので、一括適用は原理的に成立しない', () => {
    expect(parOf('s17-chmod-sym')).toBe(2)
    expect(route('s17-chmod-sym', ["find /home/alice/team -name '*.txt' | xargs chmod 660"]).status).toBe('playing')
    expect(route('s17-chmod-sym', ["find /home/alice/team -name '*.txt' | xargs chmod 640"]).status).toBe('playing')
  })

  it('s17-chmod-sym: 数値表記で書いても同数（許容）', () => {
    const alt = route('s17-chmod-sym', [
      'chmod 660 /home/alice/team/plan.txt',
      'chmod 640 /home/alice/team/secret.txt',
    ])
    expect(alt.status).toBe('cleared')
    expect(alt.commandCount).toBe(2)
  })

  it('s18-traverse: openlist は r かつ x 無し、hidden は x かつ r 無しなので、単一の mode では両立しない', () => {
    expect(parOf('s18-traverse')).toBe(2)
    // '*n*' は hidden と openlist の両方に当たり、list.txt / secret.txt には当たらない。
    // （'*e*' や '*' はカレントディレクトリの home に当たってシェルに先に展開されて
    //  しまうため、find へリテラルのパターンとして渡せない。実際に 2 つの
    //  ディレクトリへ同じ mode を一括適用できる形はこれである。）
    expect(route('s18-traverse', ["find /home/alice -name '*n*' | xargs chmod 744"]).status).toBe('playing')
    expect(route('s18-traverse', ["find /home/alice -name '*n*' | xargs chmod 711"]).status).toBe('playing')
  })

  it('s18-traverse: 記号表記（o-x / o-r）でも同数（許容）', () => {
    const alt = route('s18-traverse', ['chmod o-x /home/alice/openlist', 'chmod o-r /home/alice/hidden'])
    expect(alt.status).toBe('cleared')
    expect(alt.commandCount).toBe(2)
  })

  it('s19-chain: mail と boxes は文字が重ならないため、両方に当たる glob は note.txt まで巻き込む', () => {
    expect(parOf('s19-chain')).toBe(2)
    // 5 文字のパターンは boxes にしか当たらない
    expect(route('s19-chain', ['find /home/alice -name ????? | xargs chmod 711']).status).toBe('playing')
    // ワイルドカードだけのパターンは note.txt も 711 にしてしまい、bob が読めなくなる
    expect(route('s19-chain', ['cd /home/alice/mail', 'find . -name ???* | xargs chmod 711']).status).toBe('playing')
  })

  it('s20-parent-w: 一括で 777 にすると locked も書けてしまい「消せない」条件が壊れる', () => {
    expect(parOf('s20-parent-w')).toBe(2)
    expect(route('s20-parent-w', ['find /home/alice -name ??????* | xargs chmod 777']).status).toBe('playing')
  })

  it('s20-parent-w: 数値表記と記号表記を入れ替えても同数（許容）', () => {
    const alt = route('s20-parent-w', [
      'chmod 770 /home/alice/inbox',
      'chmod o+w /home/alice/locked/keep.txt',
    ])
    expect(alt.status).toBe('cleared')
    expect(alt.commandCount).toBe(2)
  })

  it('s21-chown: 一括 chown も一括 chgrp も条件を壊す（所有権とグループの両方が必要）', () => {
    expect(parOf('s21-chown')).toBe(2)
    // 全部 alice のものにすると alice が report.txt を削除できてしまう
    expect(route('s21-chown', ['find /srv -name ??????* | xargs chown alice']).status).toBe('playing')
    // 全部 dev グループにすると alice が report.txt を読めなくなる
    expect(route('s21-chown', ['find /srv -name ??????* | xargs chgrp 2000']).status).toBe('playing')
  })

  it('s21-chown: 順序を入れ替えても同数（許容）', () => {
    const alt = route('s21-chown', ['chgrp 2000 /srv/incoming', 'chown alice /srv/incoming/report.txt'])
    expect(alt.status).toBe('cleared')
    expect(alt.commandCount).toBe(2)
  })

  it('s22-umask: umask を変えずに作った 644 のファイルでは bob が書けない', () => {
    expect(parOf('s22-umask')).toBe(2)
    expect(route('s22-umask', ['touch /home/alice/share/team.txt']).status).toBe('playing')
    // cp は mode を引き継ぐが、引き継げる元が 644 しか無い
    expect(route('s22-umask', ['cp /home/alice/share/readme.txt /home/alice/share/team.txt']).status).toBe('playing')
  })

  it('s22-umask: touch の後に chmod 660 でも同数（許容、umask は唯一の手段ではない）', () => {
    const alt = route('s22-umask', ['touch /home/alice/share/team.txt', 'chmod 660 /home/alice/share/team.txt'])
    expect(alt.status).toBe('cleared')
    expect(alt.commandCount).toBe(2)
  })

  it('s23-sticky: sticky bit 無しでは他人のファイルまで消せる（chmod 1777 が必須）', () => {
    expect(parOf('s23-sticky')).toBe(1)
    expect(route('s23-sticky', ['chmod 777 /tmp']).status).toBe('playing')
    expect(route('s23-sticky', ['chmod 1770 /tmp']).status).toBe('playing')
  })

  it('s24-shared: グループだけ・mode だけ・sticky 無しはいずれも条件を満たさない', () => {
    expect(parOf('s24-shared')).toBe(2)
    // mode だけ緩めると carol まで入れてしまう
    expect(route('s24-shared', ['chmod 1777 /srv/team']).status).toBe('playing')
    // グループだけ変えても mode 700 では alice が読めない
    expect(route('s24-shared', ['chgrp 2000 /srv/team']).status).toBe('playing')
    // sticky を忘れると bob が alice のファイルを消せてしまう
    expect(route('s24-shared', ['chgrp 2000 /srv/team', 'chmod g+rwx /srv/team']).status).toBe('playing')
  })

  it('s24-shared: 順序を入れ替えても同数（許容）', () => {
    const alt = route('s24-shared', ['chmod 1770 /srv/team', 'chgrp 2000 /srv/team'])
    expect(alt.status).toBe('cleared')
    expect(alt.commandCount).toBe(2)
  })
})
