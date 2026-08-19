export type Stars = 1 | 2 | 3

export function starsFor(commandCount: number, par: number): Stars {
  if (commandCount <= par) return 3
  // commandCount は常に整数なので、floor を取っても不等号の意味は変わらない。
  // ceil にすると par が奇数のとき境界が 1 つ緩んでしまう。
  if (commandCount <= Math.floor(par * 1.5)) return 2
  return 1
}
