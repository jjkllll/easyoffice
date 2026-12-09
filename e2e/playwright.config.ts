import { defineConfig } from '@playwright/test'
import { join } from 'node:path'

// Windows has no zip/unzip. The specs shell out to them with POSIX flags, so
// put the in-repo shims first on PATH instead of teaching 27 call sites to
// become async. The config is loaded from the repo root, so e2e/bin resolves
// against the working directory. Other platforms keep the system tools.
if (process.platform === 'win32') {
  process.env.PATH = `${join(process.cwd(), 'e2e', 'bin')};${process.env.PATH ?? ''}`
}

/**
 * E2E config for the EasyOffice Electron shell.
 *
 * Tests launch the real built app (electron.launch), so they run serially —
 * parallel Electron instances fight over the GPU cache and dock on macOS.
 * Run with: `npm run test:e2e` (after `npm run build:all`).
 */
export default defineConfig({
  testDir: '.',
  outputDir: './test-results',
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // flat, platform-suffix-free names: baselines are Linux-CI-only (the visual
  // suite skips elsewhere), and {arg} already carries the corpus doc name
  snapshotPathTemplate: '{testDir}/visual-baselines/{arg}{ext}',
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { outputFolder: './playwright-report', open: 'never' }]],
})
