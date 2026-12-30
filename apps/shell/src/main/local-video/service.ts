import type { LocalVideoState } from '../../shared/local-video-api'
import { buildVideoState } from './config'
import { videoRuntimeStatus } from './runtime'

export async function getLocalVideoState(): Promise<LocalVideoState> {
  return buildVideoState(await videoRuntimeStatus())
}
