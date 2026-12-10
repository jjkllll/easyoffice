import react from '@vitejs/plugin-react'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

// @easyoffice/i18n and @easyoffice/electron-utils ship as TS source — they must
// be bundled into main/preload, the same way the other apps do it.
//
// This module carries no engine: the editor is browser Canvas + ImageData, so
// there is nothing to copy into the renderer output.
export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['@easyoffice/i18n', '@easyoffice/electron-utils'] })],
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@easyoffice/i18n', '@easyoffice/electron-utils'] })],
  },
  renderer: {
    plugins: [react()],
    server: {
      port: Number(process.env.IMAGE_DEV_PORT) || 5180,
      strictPort: Boolean(process.env.IMAGE_DEV_PORT),
    },
  },
})
