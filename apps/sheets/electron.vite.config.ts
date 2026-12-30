import react from '@vitejs/plugin-react'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

export default defineConfig({
  main: {
    // @easyoffice/* workspace packages ship TS source (no build step, no
    // compiled entry point) — externalizing them makes Node's ESM loader try
    // to resolve their relative imports at runtime and fail. Bundle those;
    // externalize everything else (Electron, zod, node builtins).
    plugins: [
      externalizeDepsPlugin({
        exclude: [
          '@easyoffice/ai-provider',
          '@easyoffice/agent-core',
          '@easyoffice/ai-search',
          '@easyoffice/docx-engine',
          '@easyoffice/file-parse',
          '@easyoffice/electron-utils',
          '@easyoffice/i18n',
          '@easyoffice/pptx-render',
          '@easyoffice/xlsx-gateway',
        ],
      }),
    ],
  },
  preload: {
    // Sandboxed preload scripts cannot require arbitrary npm packages at
    // runtime, so the drop-open bridge and the measurement-unit channels
    // must be bundled, not externalized.
    plugins: [externalizeDepsPlugin({ exclude: ['@easyoffice/electron-utils', '@easyoffice/ui'] })],
  },
  renderer: {
    plugins: [react()],
    worker: { format: 'es' },
  },
})
