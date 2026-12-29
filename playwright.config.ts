import { defineConfig } from '@playwright/test'
export default defineConfig({ testDir: 'tests/e2e', testMatch: '*.e2e.ts', timeout: 45_000, expect: { timeout: 8_000 }, workers: 2, reporter: 'list' })
