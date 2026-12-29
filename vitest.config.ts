import { defineConfig } from 'vitest/config'
// Many tests start the real engine and run commands in PowerShell, as the app does. Too many at once only make each other slow.
export default defineConfig({ test: { include: ['tests/*.test.ts'], testTimeout: 45_000, maxWorkers: 9 } })
