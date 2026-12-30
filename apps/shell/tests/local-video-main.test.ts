import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const hoisted = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: () => hoisted.userData,
    getVersion: () => '0.3.16',
    isPackaged: false,
  },
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  dialog: { showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })) },
}))

vi.mock('../src/main/local-models/download', () => ({
  videoModelsRoot: () => join(hoisted.userData, 'models', 'video'),
}))

const sdServer = fileURLToPath(new URL('../build/sd/win32-x64/sd-server.exe', import.meta.url))

vi.mock('../src/main/local-image/runtime', () => ({
  probeImageRuntime: vi.fn(async () => ({
    available: existsSync(sdServer),
    path: sdServer,
    source: 'bundled',
    version: 'test',
    backend: 'cpu',
    devices: [{ kind: 'cpu', description: 'CPU' }],
    gpuDevice: null,
    running: false,
    port: 0,
    logTail: [],
    modelsDir: join(hoisted.userData, 'models', 'image'),
    modelId: null,
    canDownload: false,
  })),
  stopImageRuntime: vi.fn(),
}))

describe('local MiniMax H3 video model management', () => {
  beforeEach(() => {
    hoisted.userData = mkdtempSync(join(tmpdir(), 'eo-local-video-'))
    mkdirSync(join(hoisted.userData, 'models', 'video'), { recursive: true })
  })

  afterEach(() => {
    rmSync(hoisted.userData, { recursive: true, force: true })
  })

  it('starts with the recommended quantized FL2VA selection and catalog variants', async () => {
    const { buildVideoState } = await import('../src/main/local-video/config')
    const state = buildVideoState()
    expect(state.config.recipe).toBe('minimax-h3-fl2va')
    expect(state.config.slots.diffusion_model).toContain('fl2va_pruned-Q4_K')
    expect(state.config.slots.llm).toContain('qwen3vl_32b_minimax_h3-Q2_K_M')
    expect(state.recommended.slots.diffusion_model).toBe(state.config.slots.diffusion_model)
    expect(state.ready).toBe(false)
    const diffusion = state.slots.find((slot) => slot.id === 'diffusion_model')
    expect(diffusion?.files.some((file) => file.source === 'catalog' && file.componentId)).toBe(
      true,
    )
    expect(diffusion?.files.some((file) => file.recommended === true)).toBe(true)
  })

  it('lets each component be imported from local and supports LoRA import/remove', async () => {
    const {
      buildVideoState,
      importVideoComponent,
      importVideoLora,
      removeVideoFile,
      removeVideoLora,
    } = await import('../src/main/local-video/config')
    const sourceDir = join(hoisted.userData, 'sources')
    mkdirSync(sourceDir, { recursive: true })
    const diffusion = join(sourceDir, 'local-diffusion.gguf')
    const llm = join(sourceDir, 'local-llm.gguf')
    const vae = join(sourceDir, 'local-vae.safetensors')
    const lora = join(sourceDir, 'motion.safetensors')
    for (const file of [diffusion, llm, vae, lora]) writeFileSync(file, 'test-model-bytes')

    importVideoComponent('diffusion_model', diffusion)
    importVideoComponent('llm', llm)
    importVideoComponent('vae', vae)
    let state = buildVideoState()
    expect(state.ready).toBe(true)
    expect(state.missing).toEqual([])
    expect(state.slots.find((slot) => slot.id === 'vae')?.selectedInstalled).toBe(true)

    importVideoLora(lora)
    state = buildVideoState()
    expect(state.loras).toHaveLength(1)
    expect(state.loras[0]?.id).toBe('loras/motion.safetensors')
    removeVideoLora(state.loras[0]!.id)
    expect(buildVideoState().loras).toHaveLength(0)

    // Remove the selected main model: config clears the slot and readiness drops.
    const selectedDiffusion = buildVideoState().slots.find(
      (slot) => slot.id === 'diffusion_model',
    )?.selectedFileId
    removeVideoFile(selectedDiffusion)
    state = buildVideoState()
    expect(state.slots.find((slot) => slot.id === 'diffusion_model')?.selectedFileId).toBeNull()
    expect(state.ready).toBe(false)
  })

  it.skipIf(!existsSync(sdServer))(
    'starts the bundled sd-server bare and detects MiniMax H3 recipes',
    async () => {
      const { stopVideoRuntime, videoRuntimeStatus, selfCheckVideoRuntime } =
        await import('../src/main/local-video/runtime')
      try {
        const status = await videoRuntimeStatus()
        expect(status.available).toBe(true)
        const check = await selfCheckVideoRuntime()
        expect(check.runtime.running).toBe(true)
        const recipeCheck = check.checks.find((item) => item.id === 'h3-recipes')
        expect(recipeCheck?.ok).toBe(true)
        expect(check.runtime.recipes).toContain('minimax-h3-fl2va')
        expect(check.runtime.recipes).toContain('minimax-h3-ref2va')
      } finally {
        stopVideoRuntime()
      }
    },
    30_000,
  )

  it.skipIf(!existsSync(sdServer))(
    'submits selected components, frame settings and structured LoRAs to sd-server',
    async () => {
      const { importVideoComponent, importVideoLora } =
        await import('../src/main/local-video/config')
      const { generateLocalVideo, startVideoRuntime, stopVideoRuntime } =
        await import('../src/main/local-video/runtime')
      const sourceDir = join(hoisted.userData, 'sources')
      mkdirSync(sourceDir, { recursive: true })
      const files = {
        diffusion_model: join(sourceDir, 'local-diffusion.gguf'),
        llm: join(sourceDir, 'local-llm.gguf'),
        vae: join(sourceDir, 'local-vae.safetensors'),
        lora: join(sourceDir, 'motion.safetensors'),
      }
      for (const file of Object.values(files)) writeFileSync(file, 'test-model-bytes')
      importVideoComponent('diffusion_model', files.diffusion_model)
      importVideoComponent('llm', files.llm)
      importVideoComponent('vae', files.vae)
      importVideoLora(files.lora)

      await startVideoRuntime()
      const bodies: Record<string, unknown>[] = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input)
          if (url.endsWith('/sdcpp/v1/vid_gen')) {
            bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
            return new Response(JSON.stringify({ id: 'job_test', status: 'queued' }), {
              status: 202,
              headers: { 'content-type': 'application/json' },
            })
          }
          if (url.includes('/sdcpp/v1/jobs/job_test')) {
            return new Response(
              JSON.stringify({
                id: 'job_test',
                status: 'completed',
                result: {
                  b64_json: Buffer.from('video').toString('base64'),
                  mime_type: 'video/webm',
                  output_format: 'webm',
                  fps: 24,
                  frame_count: 56,
                },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            )
          }
          throw new Error('unexpected fetch: ' + url)
        }),
      )
      try {
        const result = await generateLocalVideo({
          prompt: 'a cat walking in rain',
          width: 1344,
          height: 768,
          videoFrames: 56,
          fps: 24,
          steps: 12,
          seed: 7,
          initImage: 'data:image/png;base64,AAAA',
          loras: [{ id: 'loras/motion.safetensors', multiplier: 0.8 }],
        })
        expect(result.dataUrl).toBe(
          `data:video/webm;base64,${Buffer.from('video').toString('base64')}`,
        )
        expect(result.fps).toBe(24)
        expect(bodies[0]).toMatchObject({
          prompt: 'a cat walking in rain',
          width: 1344,
          height: 768,
          video_frames: 56,
          fps: 24,
          seed: 7,
          init_image: 'data:image/png;base64,AAAA',
          sample_params: { sample_steps: 12 },
          model: {
            recipe: 'minimax-h3-fl2va',
            models: {
              diffusion_model: 'diffusion_models/local-diffusion.gguf',
              llm: 'text_encoders/local-llm.gguf',
              vae: 'vae/local-vae.safetensors',
            },
          },
          lora: [{ path: 'motion.safetensors', multiplier: 0.8 }],
        })
      } finally {
        vi.unstubAllGlobals()
        stopVideoRuntime()
      }
    },
    30_000,
  )
})
