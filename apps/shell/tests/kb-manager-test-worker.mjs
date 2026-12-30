import { readFileSync } from 'node:fs'
import { parentPort } from 'node:worker_threads'

parentPort?.on('message', (req) => {
  if (req.type !== 'extract') return
  try {
    parentPort.postMessage({
      id: req.id,
      type: 'extract',
      result: { kind: 'text', text: readFileSync(req.path, 'utf8') },
    })
  } catch (error) {
    parentPort.postMessage({
      id: req.id,
      type: 'extract',
      result: { kind: 'error', error: String(error?.message ?? error) },
    })
  }
})
