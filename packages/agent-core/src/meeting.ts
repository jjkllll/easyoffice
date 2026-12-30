/** Shared meeting-recording pipeline for the editors: pause-aware local
 * transcription, chunked LLM minute extraction, and deterministic rendering.
 * DOM-free (decoding uses the platform AudioContext through a structural type).
 */

export interface MeetingActionItem {
  task: string
  owner: string
  due: string
  priority: string
  speaker: string
  source: string
}

export interface MeetingMinutes {
  title: string
  date: string
  attendees: string[]
  speakers: string[]
  topics: string[]
  decisions: string[]
  actionItems: MeetingActionItem[]
  uncertainties: string[]
}

interface ChunkNote {
  title: string
  date: string
  attendees: string[]
  speakers: string[]
  topics: string[]
  decisions: string[]
  actionItems: MeetingActionItem[]
  uncertainties: string[]
}

export interface MeetingChatRequest<S = unknown> {
  settings: S
  system: string
  user: string
}

export type MeetingChatCall<S = unknown> = (
  request: MeetingChatRequest<S>,
) => Promise<{ ok: boolean; content?: string; error?: string }>

export const SPEECH_SAMPLE_RATE = 16_000
export const TRANSCRIBE_CHUNK_SECONDS = 240
export const MEETING_CHUNK_CHARS = 6000
/** Two chunks in flight at once keeps latency low without hammering one provider. */
export const MEETING_LLM_CONCURRENCY = 2

export function resampleMono(
  samples: Float32Array,
  fromRate: number,
  toRate: number,
): Float32Array {
  if (fromRate === toRate || samples.length === 0) return samples
  const ratio = fromRate / toRate
  const length = Math.max(1, Math.round(samples.length / ratio))
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const pos = i * ratio
    const i0 = Math.floor(pos)
    const i1 = Math.min(samples.length - 1, i0 + 1)
    const frac = pos - i0
    out[i] = samples[i0]! * (1 - frac) + samples[i1]! * frac
  }
  return out
}

export function chunkPcm(
  pcm: Float32Array,
  sampleRate: number,
  seconds: number = TRANSCRIBE_CHUNK_SECONDS,
): Float32Array[] {
  const step = Math.max(1, Math.round(sampleRate * seconds))
  const chunks: Float32Array[] = []
  for (let start = 0; start < pcm.length; start += step) {
    chunks.push(pcm.subarray(start, Math.min(pcm.length, start + step)))
  }
  return chunks
}

export interface SpeechChunk {
  readonly pcm: Float32Array
  readonly startSeconds: number
  readonly endSeconds: number
}

/**
 * Split PCM into chunks at the lowest-energy point within the tail of each
 * window. This keeps chunks under the per-call cap without slicing through a
 * sentence when the speaker paused near the boundary. Pure arithmetic, no model.
 */
export function splitPcmAtPauses(
  pcm: Float32Array,
  sampleRate: number,
  maxSeconds: number = TRANSCRIBE_CHUNK_SECONDS,
  searchSeconds = 30,
): SpeechChunk[] {
  const maxSamples = Math.max(1, Math.round(sampleRate * maxSeconds))
  const minSamples = Math.round(sampleRate * 5)
  const searchSamples = Math.round(sampleRate * searchSeconds)
  const windowSamples = Math.max(1, Math.round(sampleRate * 0.25))
  const stepSamples = Math.max(1, Math.round(sampleRate * 0.1))
  const chunks: SpeechChunk[] = []
  let start = 0
  while (start < pcm.length) {
    const target = Math.min(pcm.length, start + maxSamples)
    let end = target
    if (target < pcm.length && target - start > minSamples) {
      const searchStart = Math.max(start + minSamples, target - searchSamples)
      let bestEnergy = Number.POSITIVE_INFINITY
      let best = target
      for (let pos = searchStart; pos + windowSamples <= target; pos += stepSamples) {
        let energy = 0
        for (let i = pos; i < pos + windowSamples; i++) {
          const v = pcm[i]!
          energy += v * v
        }
        if (energy < bestEnergy) {
          bestEnergy = energy
          best = pos + Math.floor(windowSamples / 2)
        }
      }
      end = Math.min(target, Math.max(start + minSamples, best))
    }
    chunks.push({
      pcm: pcm.subarray(start, end),
      startSeconds: start / sampleRate,
      endSeconds: end / sampleRate,
    })
    start = end
  }
  return chunks
}

export function formatTimestamp(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  return hours > 0
    ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export interface TranscribeProgress {
  index: number
  total: number
  startSeconds: number
  endSeconds: number
}

export interface TranscribeSegment {
  startSeconds: number
  endSeconds: number
  text: string
}

export interface TranscribeStepResult {
  ok: true
  text: string
  segments: TranscribeSegment[]
}

export type TranscribeFn = (audio: {
  pcm: Float32Array
  sampleRate: number
}) => Promise<{ ok: true; text: string; ms?: number; via?: string } | { ok: false; error: string }>

/** Transcribe one decoded recording through the app's existing speech engine (local model or configured endpoint). */
export async function transcribePcm(
  pcm: Float32Array,
  transcribe: TranscribeFn,
  options: { onProgress?: (progress: TranscribeProgress) => void } = {},
): Promise<TranscribeStepResult | { ok: false; error: string }> {
  const chunks = splitPcmAtPauses(pcm, SPEECH_SAMPLE_RATE)
  const segments: TranscribeSegment[] = []
  for (const [index, chunk] of chunks.entries()) {
    options.onProgress?.({
      index: index + 1,
      total: chunks.length,
      startSeconds: chunk.startSeconds,
      endSeconds: chunk.endSeconds,
    })
    const result = await transcribe({ pcm: chunk.pcm, sampleRate: SPEECH_SAMPLE_RATE })
    if (!result.ok) return { ok: false, error: result.error }
    const text = result.text.trim()
    if (text) segments.push({ startSeconds: chunk.startSeconds, endSeconds: chunk.endSeconds, text })
  }
  const text = segments
    .map((segment) => `[${formatTimestamp(segment.startSeconds)}–${formatTimestamp(segment.endSeconds)}] ${segment.text}`)
    .join('\n')
  return { ok: true, text, segments }
}

interface AudioContextLike {
  decodeAudioData(data: ArrayBuffer): Promise<{
    numberOfChannels: number
    length: number
    sampleRate: number
    getChannelData(channel: number): Float32Array
  }>
  close(): Promise<void> | void
}

/** Decode an audio file with the platform AudioContext and return mono 16 kHz samples. */
export async function decodeAudioToSpeech(data: ArrayBuffer): Promise<Float32Array> {
  const ctor = (
    globalThis as unknown as {
      AudioContext?: new () => AudioContextLike
      webkitAudioContext?: new () => AudioContextLike
    }
  )
  const Ctor = ctor.AudioContext ?? ctor.webkitAudioContext
  if (!Ctor) throw new Error('audio decoding is not available')
  const context = new Ctor()
  try {
    const decoded = await context.decodeAudioData(data.slice(0))
    const channels = decoded.numberOfChannels
    const mixed = new Float32Array(decoded.length)
    for (let c = 0; c < channels; c++) {
      const channel = decoded.getChannelData(c)
      for (let i = 0; i < mixed.length; i++) mixed[i]! += channel[i]! / channels
    }
    return resampleMono(mixed, decoded.sampleRate, SPEECH_SAMPLE_RATE)
  } finally {
    await context.close()
  }
}

/** 16-bit mono PCM WAV bytes for a slice of decoded speech. */
export function encodeSpeechWav(pcm: Float32Array, sampleRate = SPEECH_SAMPLE_RATE): Uint8Array {
  const dataBytes = pcm.length * 2
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  const writeAscii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(36, 'data')
  view.setUint32(40, dataBytes, true)
  let offset = 44
  for (let i = 0; i < pcm.length; i++) {
    const clamped = Math.max(-1, Math.min(1, pcm[i]!))
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true)
    offset += 2
  }
  return new Uint8Array(buffer)
}

export function slicePcmBySeconds(
  pcm: Float32Array,
  sampleRate: number,
  startSeconds: number,
  endSeconds: number,
): Float32Array {
  const start = Math.max(0, Math.min(pcm.length, Math.floor(startSeconds * sampleRate)))
  const end = Math.max(start, Math.min(pcm.length, Math.ceil(endSeconds * sampleRate)))
  return pcm.subarray(start, end)
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64')
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

const NOTE_SYSTEM = [
  'You extract structured meeting notes from one chunk of a meeting transcript.',
  'Return ONLY a JSON object, no markdown fences and no commentary:',
  '{"title":"","date":"","attendees":[],"speakers":[],"topics":[],"decisions":[],"actionItems":[{"task":"","owner":"","due":"","priority":"","speaker":"","source":""}],"uncertainties":[]}',
  'Use the transcript language. Never invent facts, people, dates, amounts or decisions.',
  'Leave a field as "" when the transcript does not state it. Each source is a short quote from the transcript supporting that action item.',
  'Speaker labels: use a person\'s name ONLY when the transcript explicitly gives it (e.g. an introduction or a direct address); otherwise label the speaker 讲话人1, 讲话人2, 讲话人3 consistently within this chunk. List used names in speakers; do not put 讲话人 labels there.',
  'Only include attendees/date/title when explicitly stated in this chunk. Keep lists concise and non-duplicated.',
].join('\n')

function cleanString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map(cleanString).filter((entry) => entry.length > 0)
    : []
}

function actionItems(value: unknown): MeetingActionItem[] {
  if (!Array.isArray(value)) return []
  const out: MeetingActionItem[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const task = cleanString(item.task ?? item.action ?? item['行动项'])
    if (!task) continue
    out.push({
      task,
      owner: cleanString(item.owner ?? item['负责人']),
      due: cleanString(item.due ?? item['截止时间']),
      priority: cleanString(item.priority ?? item['优先级']),
      speaker: cleanString(item.speaker ?? item['讲话人']),
      source: cleanString(item.source ?? item['来源']),
    })
  }
  return out
}

function parseNote(content: string): ChunkNote | null {
  const text = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/i, '')
    .trim()
  const candidates = [text]
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) candidates.push(text.slice(start, end + 1))
  for (const candidate of candidates) {
    try {
      const raw = JSON.parse(candidate) as Record<string, unknown>
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
      return {
        title: cleanString(raw.title ?? raw['标题']),
        date: cleanString(raw.date ?? raw['时间'] ?? raw['日期']),
        attendees: stringArray(raw.attendees ?? raw['参会人'] ?? raw['参会人员']),
        speakers: stringArray(raw.speakers ?? raw['讲话人']),
        topics: stringArray(raw.topics ?? raw['议题']),
        decisions: stringArray(raw.decisions ?? raw['决议']),
        actionItems: actionItems(raw.actionItems ?? raw['行动项']),
        uncertainties: stringArray(raw.uncertainties ?? raw['不确定项']),
      }
    } catch {
      // try the next candidate
    }
  }
  return null
}

/** Split a transcript into LLM-sized chunks on line boundaries. */
export function splitTranscriptForLlm(
  transcript: string,
  maxChars: number = MEETING_CHUNK_CHARS,
): string[] {
  const lines = transcript.split('\n')
  const chunks: string[] = []
  let current = ''
  const push = (): void => {
    if (current.trim()) chunks.push(current.trim())
    current = ''
  }
  for (const line of lines) {
    if (line.length > maxChars) {
      push()
      const pieces = line.match(new RegExp(`[\\s\\S]{1,${maxChars}}`, 'g')) ?? [line]
      for (const piece of pieces) chunks.push(piece)
      continue
    }
    if (current.length + line.length + 1 > maxChars) push()
    current += (current ? '\n' : '') + line
  }
  push()
  return chunks
}

function normalizeKey(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase()
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    const key = normalizeKey(value)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(value.trim())
  }
  return out
}

function mergeNotes(notes: readonly (ChunkNote | null)[], defaultTitle: string, failedChunks: number): MeetingMinutes {
  const valid = notes.filter((note): note is ChunkNote => note !== null)
  const actionMap = new Map<string, MeetingActionItem>()
  for (const note of valid) {
    for (const item of note.actionItems) {
      const key = `${normalizeKey(item.task)}|${normalizeKey(item.owner)}|${normalizeKey(item.due)}`
      if (!actionMap.has(key)) actionMap.set(key, item)
    }
  }
  const uncertainties = uniqueStrings(valid.flatMap((note) => note.uncertainties))
  if (failedChunks > 0) uncertainties.push(`有 ${failedChunks} 个片段未能结构化，请核对转写稿`)
  return {
    title: valid.find((note) => note.title)?.title || defaultTitle,
    date: valid.find((note) => note.date)?.date || '',
    attendees: uniqueStrings(valid.flatMap((note) => note.attendees)),
    speakers: uniqueStrings(valid.flatMap((note) => note.speakers)),
    topics: uniqueStrings(valid.flatMap((note) => note.topics)),
    decisions: uniqueStrings(valid.flatMap((note) => note.decisions)),
    actionItems: [...actionMap.values()],
    uncertainties: uniqueStrings(uncertainties),
  }
}

export interface MeetingExtractionOptions<S = unknown> {
  settings: S
  callChat: MeetingChatCall<S>
  title?: string
  maxChars?: number
  concurrency?: number
  onProgress?: (progress: { completed: number; total: number; index: number }) => void
  shouldStop?: () => boolean
}

export interface MeetingExtractionResult {
  ok: true
  minutes: MeetingMinutes
  failedChunks: number
  chunks: number
}

async function extractChunk<S>(
  chunk: string,
  options: MeetingExtractionOptions<S>,
): Promise<ChunkNote | null> {
  const system = NOTE_SYSTEM
  const user = `Transcript chunk (timestamps are approximate):\n${chunk}`
  for (let attempt = 0; attempt < 2; attempt++) {
    if (options.shouldStop?.()) return null
    const response = await options.callChat({ settings: options.settings, system, user })
    if (!response.ok || !response.content) return null
    const parsed = parseNote(response.content)
    if (parsed) return parsed
    // one repair attempt when the model did not return valid JSON
  }
  return null
}

export async function runMeetingExtraction<S>(
  transcript: string,
  options: MeetingExtractionOptions<S>,
): Promise<MeetingExtractionResult | { ok: false; error: string }> {
  const chunks = splitTranscriptForLlm(transcript, options.maxChars ?? MEETING_CHUNK_CHARS)
  if (chunks.length === 0) return { ok: false, error: 'transcript is empty' }
  const results: (ChunkNote | null)[] = new Array(chunks.length).fill(null)
  let next = 0
  let completed = 0
  let firstError = ''
  const limit = Math.max(1, Math.min(options.concurrency ?? MEETING_LLM_CONCURRENCY, chunks.length))
  const worker = async (): Promise<void> => {
    for (;;) {
      if (options.shouldStop?.()) return
      const index = next
      next++
      if (index >= chunks.length) return
      try {
        results[index] = await extractChunk(chunks[index]!, options)
      } catch (err) {
        firstError = err instanceof Error ? err.message : String(err)
        results[index] = null
      }
      completed++
      options.onProgress?.({ completed, total: chunks.length, index: index + 1 })
    }
  }
  await Promise.all(Array.from({ length: limit }, () => worker()))
  const failedChunks = results.filter((note) => note === null).length
  if (failedChunks === chunks.length) {
    return { ok: false, error: firstError || 'meeting note extraction failed' }
  }
  const minutes = mergeNotes(results, options.title ?? '会议纪要', failedChunks)
  return { ok: true, minutes, failedChunks, chunks: chunks.length }
}

export const ACTION_HEADERS = ['序号', '行动项', '负责人', '截止时间', '优先级', '讲话人', '状态', '来源片段/时间'] as const

export function buildActionRows(minutes: MeetingMinutes): string[][] {
  const rows: string[][] = [[...ACTION_HEADERS]]
  minutes.actionItems.forEach((item, index) => {
    rows.push([
      String(index + 1),
      item.task,
      item.owner || 'TBD',
      item.due || 'TBD',
      item.priority || 'TBD',
      item.speaker || 'TBD',
      '未开始',
      item.source || 'TBD',
    ])
  })
  return rows
}

export function htmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function htmlList(items: readonly string[], empty: string): string {
  if (items.length === 0) return `<p>${htmlEscape(empty)}</p>`
  return `<ul>${items.map((item) => `<li>${htmlEscape(item)}</li>`).join('')}</ul>`
}

export interface MinutesLabels {
  missing?: string
  dateLabel?: string
  attendeesLabel?: string
  speakersLabel?: string
  sections?: { topics?: string; decisions?: string; actions?: string; uncertainties?: string }
}

/** Build the minutes document content as simple HTML (create_document docx / Docs insert). */
export function renderMinutesHtml(minutes: MeetingMinutes, labels: MinutesLabels = {}): string {
  const missing = labels.missing ?? 'TBD'
  const dateLabel = labels.dateLabel ?? '时间'
  const attendeesLabel = labels.attendeesLabel ?? '参会人'
  const speakersLabel = labels.speakersLabel ?? '讲话人'
  const sections = labels.sections ?? {}
  const topics = sections.topics ?? '议题与讨论'
  const decisions = sections.decisions ?? '决议'
  const actions = sections.actions ?? '行动项'
  const uncertainties = sections.uncertainties ?? '待确认事项'
  const actionRows = buildActionRows(minutes)
  const table = [
    '<table><thead><tr>',
    ...ACTION_HEADERS.map((header) => `<th>${htmlEscape(header)}</th>`),
    '</tr></thead><tbody>',
    ...actionRows.slice(1).map((row) => `<tr>${row.map((cell) => `<td>${htmlEscape(cell)}</td>`).join('')}</tr>`),
    '</tbody></table>',
  ].join('')
  return [
    `<h1>${htmlEscape(minutes.title || '会议纪要')}</h1>`,
    `<p>${htmlEscape(dateLabel)}：${htmlEscape(minutes.date || missing)}　${htmlEscape(attendeesLabel)}：${htmlEscape(minutes.attendees.join('、') || missing)}　${htmlEscape(speakersLabel)}：${htmlEscape(minutes.speakers.join('、') || missing)}</p>`,
    `<h2>${htmlEscape(topics)}</h2>`,
    htmlList(minutes.topics, missing),
    `<h2>${htmlEscape(decisions)}</h2>`,
    htmlList(minutes.decisions, missing),
    `<h2>${htmlEscape(actions)}</h2>`,
    minutes.actionItems.length > 0 ? table : `<p>${htmlEscape(missing)}</p>`,
    `<h2>${htmlEscape(uncertainties)}</h2>`,
    htmlList(minutes.uncertainties, missing),
  ].join('')
}