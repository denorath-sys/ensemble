import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Starting git and other programs is much slower on Windows. Elsewhere a test's own waits may take 8 seconds each.
  test: { include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'], testTimeout: process.platform === 'win32' ? 30_000 : 20_000, hookTimeout: process.platform === 'win32' ? 60_000 : 10_000 }
})
