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
