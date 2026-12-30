/** Errors that point at a GPU/backend compute failure rather than a bad model or prompt. */
export function isImageComputeFailure(text: string): boolean {
  return /diffusion compute failed|compute failed|ggml|vulkan|out of memory|failed to allocate|compute buffer|cuda|rocm|metal/i.test(
    text,
  )
}
