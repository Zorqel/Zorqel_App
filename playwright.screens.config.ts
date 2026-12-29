import { defineConfig } from '@playwright/test'
// Takes the pictures for the documentation. It uses its own data folder and scripted replies.
export default defineConfig({ testDir: 'tests/screens', testMatch: '*.shots.ts', timeout: 120_000, expect: { timeout: 20_000 }, workers: 1, reporter: 'list' })
