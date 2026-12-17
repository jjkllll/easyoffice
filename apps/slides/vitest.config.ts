import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const here = dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  // Pin resolution to this repo's workspace sources (matches tsconfig paths)
  resolve: {
    alias: {
      // Subpath before the bare name: string aliases are prefix replacements
      '@easyoffice/pptx-engine/table-grid': resolve(
        here,
        '../../packages/pptx-engine/src/table-grid.ts',
      ),
      '@easyoffice/pptx-engine/identity': resolve(
        here,
        '../../packages/pptx-engine/src/identity.ts',
      ),
      '@easyoffice/pptx-engine/named-action': resolve(
        here,
        '../../packages/pptx-engine/src/named-action.ts',
      ),
      '@easyoffice/pptx-engine/transition-kinds': resolve(
        here,
        '../../packages/pptx-engine/src/transition-kinds.ts',
      ),
      '@easyoffice/pptx-engine/background-promote': resolve(
        here,
        '../../packages/pptx-engine/src/background-promote.ts',
      ),
      '@easyoffice/pptx-engine/chart-subkind': resolve(
        here,
        '../../packages/pptx-engine/src/chart-subkind.ts',
      ),
      '@easyoffice/pptx-engine/custgeom': resolve(
        here,
        '../../packages/pptx-engine/src/custgeom.ts',
      ),
      '@easyoffice/pptx-engine/model3d': resolve(here, '../../packages/pptx-engine/src/model3d.ts'),
      '@easyoffice/pptx-engine/anim-presets': resolve(
        here,
        '../../packages/pptx-engine/src/anim-presets.ts',
      ),
      '@easyoffice/pptx-engine/anim-behaviors': resolve(
        here,
        '../../packages/pptx-engine/src/anim-behaviors.ts',
      ),
      '@easyoffice/pptx-engine/chart-workbook': resolve(
        here,
        '../../packages/pptx-engine/src/chart-workbook.ts',
      ),
      '@easyoffice/pptx-engine/chartex-build': resolve(
        here,
        '../../packages/pptx-engine/src/chartex-build.ts',
      ),
      '@easyoffice/pptx-engine': resolve(here, '../../packages/pptx-engine/src/index.ts'),
      '@easyoffice/pptx-ops/op-docs': resolve(here, '../../packages/pptx-ops/src/op-docs.ts'),
      '@easyoffice/pptx-ops/font-size': resolve(here, '../../packages/pptx-ops/src/font-size.ts'),
      '@easyoffice/pptx-ops': resolve(here, '../../packages/pptx-ops/src/index.ts'),
      '@easyoffice/pptx-render/preset-geometry': resolve(
        here,
        '../../packages/pptx-render/src/preset-geometry.ts',
      ),
      '@easyoffice/pptx-render': resolve(here, '../../packages/pptx-render/src/index.ts'),
      '@easyoffice/pipelines/slides/layout-audit': resolve(
        here,
        '../../packages/pipelines/src/slides/layout-audit.ts',
      ),
      '@easyoffice/pipelines/slides/design-parts': resolve(
        here,
        '../../packages/pipelines/src/slides/design-parts.ts',
      ),
      '@easyoffice/pipelines/slides/prompts': resolve(
        here,
        '../../packages/pipelines/src/slides/prompts.ts',
      ),
      '@easyoffice/pipelines/slides/page-patch': resolve(
        here,
        '../../packages/pipelines/src/slides/page-patch.ts',
      ),
      '@easyoffice/pipelines/slides/deck-style': resolve(
        here,
        '../../packages/pipelines/src/slides/deck-style.ts',
      ),
      '@easyoffice/pipelines/slides/outline': resolve(
        here,
        '../../packages/pipelines/src/slides/outline.ts',
      ),
      '@easyoffice/pipelines/slides/style-presets': resolve(
        here,
        '../../packages/pipelines/src/slides/style-presets.ts',
      ),
      '@easyoffice/pipelines/slides': resolve(here, '../../packages/pipelines/src/slides/index.ts'),
      '@easyoffice/docx-engine/metafile': resolve(
        here,
        '../../packages/docx-engine/src/metafile.ts',
      ),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'jsdom',
    testTimeout: 20000,
  },
})
