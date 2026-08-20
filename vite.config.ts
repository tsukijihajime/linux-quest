import { defineConfig } from 'vitest/config'

export default defineConfig({
  // GitHub Pages は https://<user>.github.io/<repo>/ で配信するため、
  // base をリポジトリ名にしないと JS / CSS が 404 になる。
  base: process.env.GITHUB_ACTIONS === 'true' ? '/linux-quest/' : '/',
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
})
