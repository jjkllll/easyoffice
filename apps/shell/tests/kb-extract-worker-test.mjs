import { parentPort } from 'node:worker_threads'

parentPort?.on('message', (req) => {
  if (req.type !== 'extract') return
  if (String(req.path).includes('hang')) return
  if (String(req.path).includes('boom')) {
    parentPort.postMessage({ id: req.id, type: 'extract', result: { kind: 'error', error: 'boom' } })
    return
  }
  parentPort.postMessage({
    id: req.id,
    type: 'extract',
    result: { kind: 'text', text: 'body of ' + req.path },
  })
})
