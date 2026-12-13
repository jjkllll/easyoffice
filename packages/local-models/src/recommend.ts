import type {
  FitVerdict,
  MachineProfile,
  ModelAssessment,
  ModelSpec,
  Recommendation,
  RecommendationReason,
  SpeedClass,
} from './types'

/** Runtime overhead beyond weights + KV cache, GB. */
const RUNTIME_OVERHEAD_GB = 0.8
/** Decode speed below this is "not recommended" (see the plan's speed table). */
export const MIN_USABLE_TOK_PER_SEC = 4
export const FAST_TOK_PER_SEC = 20
export const USABLE_TOK_PER_SEC = 8

/** KV cache estimate for a 16k context at q8, GB, by parameter count. */
export function estimateKvGB(paramsB: number, contextTokens = 16_384): number {
  const scale = contextTokens / 16_384
  if (paramsB <= 4.5) return 0.75 * scale
  if (paramsB <= 9) return 1.5 * scale
  if (paramsB <= 16) return 3 * scale
  if (paramsB <= 35) return 4.5 * scale
  return 6 * scale
}

export interface Budget {
  /** GB the runtime can use for weights + KV + overhead */
  availableGB: number
  /** how the memory is reached; drives the speed estimate */
  mode: 'vram' | 'hybrid' | 'cpu' | 'unified'
  /** dedicated VRAM of the best card, GB (0 when none) */
  vramGB: number
}

/**
 * Memory budget for one machine. A discrete card may occupy most of its VRAM;
 * a CPU-only box gets a bit over half of RAM (the rest is the OS and the app);
 * Apple Silicon shares RAM with the GPU, so one coefficient covers both.
 */
export function budgetFor(machine: MachineProfile): Budget {
  const unified = machine.gpus.find((gpu) => gpu.unified)
  if (unified) {
    return {
      availableGB: round(machine.memoryGB * 0.65),
      mode: 'unified',
      vramGB: unified.memoryGB,
    }
  }
  const best = [...machine.gpus]
    .filter((gpu) => !gpu.unified && gpu.memoryGB > 0)
    .sort((a, b) => b.memoryGB - a.memoryGB)[0]
  if (best) {
    return {
      availableGB: round(best.memoryGB * 0.85 + machine.memoryGB * 0.35),
      mode: 'vram',
      vramGB: best.memoryGB,
    }
  }
  // a card with an unknown size still accelerates, but only RAM is certain
  const hasAccelerator = machine.gpus.length > 0
  return {
    availableGB: round(machine.memoryGB * 0.55),
    mode: hasAccelerator ? 'hybrid' : 'cpu',
    vramGB: 0,
  }
}

/**
 * Estimated decode speed. These are order-of-magnitude figures for a desktop
 * CPU/GPU pair, not a benchmark: a real measurement (benchmark or first run)
 * replaces them once it exists. The plan's speed table is encoded here.
 */
export function estimateTokPerSec(spec: ModelSpec, budget: Budget): number {
  const weights = Math.max(0.1, spec.weightGB)
  const fitsVram = budget.vramGB > 0 && weights <= budget.vramGB * 0.9
  const moe = /a3b|moe/i.test(spec.id)
  if (budget.mode === 'unified') {
    // Apple Silicon: bandwidth-bound, roughly 1/3 of a comparable discrete card
    const base = moe ? 90 : 140
    return round(Math.max(3, (base / Math.pow(spec.paramsB, 0.85)) * 1.0))
  }
  if (fitsVram) {
    const base = moe ? 110 : 150
    return round(Math.max(5, base / Math.pow(spec.paramsB, 0.8)))
  }
  if (budget.vramGB > 0) {
    // partial offload: a fraction of the GPU rate plus CPU-bound remainder
    const gpuShare = Math.min(0.8, (budget.vramGB * 0.9) / weights)
    const gpuRate = (moe ? 110 : 150) / Math.pow(spec.paramsB, 0.8)
    const cpuRate = 60 / Math.pow(spec.paramsB, 1.25)
    return round(Math.max(2, gpuRate * gpuShare + cpuRate * (1 - gpuShare)))
  }
  // CPU only
  return round(Math.max(1, 60 / Math.pow(spec.paramsB, 1.25)))
}

export function speedClassOf(tokPerSec: number): SpeedClass {
  if (tokPerSec >= FAST_TOK_PER_SEC) return 'fast'
  if (tokPerSec >= USABLE_TOK_PER_SEC) return 'usable'
  if (tokPerSec >= MIN_USABLE_TOK_PER_SEC) return 'slow'
  return 'unusable'
}

/** Assess one model against one machine: verdict, speed and the reasons. */
export function assessModel(
  spec: ModelSpec,
  machine: MachineProfile,
  budget: Budget = budgetFor(machine),
): ModelAssessment {
  const kvGB = estimateKvGB(spec.paramsB)
  const neededGB = round(spec.weightGB + kvGB + RUNTIME_OVERHEAD_GB)
  const estimatedTokPerSec = estimateTokPerSec(spec, budget)
  const speedClass = speedClassOf(estimatedTokPerSec)
  const reasons: RecommendationReason[] = []

  let verdict: FitVerdict
  if (neededGB <= budget.availableGB) {
    verdict = 'fits'
    if (budget.mode === 'vram') reasons.push('fits-vram')
    else if (budget.mode === 'unified') reasons.push('fits-partial-offload')
    else reasons.push('fits-cpu-only')
  } else if (budget.vramGB > 0 && neededGB <= budget.availableGB + budget.vramGB) {
    verdict = 'partial'
    reasons.push('fits-partial-offload')
  } else {
    verdict = 'too-big'
    reasons.push('too-big-for-memory')
  }

  if (verdict !== 'too-big') {
    if (budget.mode === 'cpu' || budget.mode === 'hybrid') {
      if (speedClass === 'slow' || speedClass === 'unusable') reasons.push('no-gpu-slow')
    }
    if (spec.contextTokens < 8_192) reasons.push('context-too-small')
    if (!spec.toolCalling) reasons.push('no-tool-calling')
  }

  return {
    spec,
    verdict,
    estimatedTokPerSec,
    speedClass,
    budgetGB: neededGB,
    availableGB: budget.availableGB,
    reasons,
  }
}

/**
 * Rank a catalogue for one machine: the primary pick is the highest-parameter
 * model that fits AND runs at least "usable" speed; everything slower-but-fitting
 * becomes an alternative; the rest is rejected with reasons.
 */
export function recommend(
  machine: MachineProfile,
  catalog: readonly ModelSpec[],
  measured?: Readonly<Record<string, number>>,
): Recommendation {
  const budget = budgetFor(machine)
  const assessments = catalog.map((spec) => {
    const base = assessModel(spec, machine, budget)
    const measuredRate = measured?.[spec.id]
    if (measuredRate === undefined) return base
    // a real measurement outranks the estimate from then on
    return {
      ...base,
      estimatedTokPerSec: measuredRate,
      speedClass: speedClassOf(measuredRate),
    }
  })

  const runnable = assessments
    .filter((a) => a.verdict !== 'too-big')
    .sort((a, b) => a.spec.paramsB - b.spec.paramsB)
  const acceptable = runnable.filter((a) => a.speedClass !== 'unusable')
  const primary = [...acceptable].sort((a, b) => b.spec.paramsB - a.spec.paramsB)[0] ?? null
  const alternatives = acceptable.filter((a) => a !== primary)
  const rejected = assessments.filter((a) => !acceptable.includes(a))

  return { machine, primary, alternatives, rejected }
}

function round(n: number): number {
  return Math.round(n * 10) / 10
}
