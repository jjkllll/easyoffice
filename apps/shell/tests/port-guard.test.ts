import { createServer, type Server } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ephemeralFreePort,
  isOwnedLlamaServerCommand,
  parseNetstatListeningPid,
  portFree,
} from '../src/main/local-models/port-guard'

const servers: Server[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve())
        }),
    ),
  )
})

function listen(port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      servers.push(server)
      resolve(server)
    })
  })
}

describe('local runtime port guard', () => {
  it('sees a bound port as busy and a released port as free', async () => {
    const server = await listen(0)
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    expect(port).toBeGreaterThan(0)
    expect(await portFree(port)).toBe(false)
    await new Promise<void>((resolve) => server.close(() => resolve()))
    servers.splice(servers.indexOf(server), 1)
    expect(await portFree(port)).toBe(true)
  })

  it('falls back to an OS-assigned free port', async () => {
    const port = await ephemeralFreePort()
    expect(port).not.toBeNull()
    expect(port!).toBeGreaterThan(0)
    expect(await portFree(port!)).toBe(true)
  })

  it('matches only our own llama-server process on the collided port', () => {
    const key = '9842000b2d133ac3cb69e184d08ad657e848142cb5f3ca71'
    const line =
      'D:/EasyOffice/resources/llama/win32-x64/llama-server.exe -m C:/m.gguf --host 127.0.0.1 --port 18325 --api-key ' +
      key +
      ' -a kev-4b-q4km'
    expect(isOwnedLlamaServerCommand(line, 18325, key)).toBe(true)
    expect(isOwnedLlamaServerCommand(line, 18326, key)).toBe(false)
    expect(isOwnedLlamaServerCommand(line, 18325, 'another-key')).toBe(false)
    expect(
      isOwnedLlamaServerCommand('python server.py --port 18325 --api-key ' + key, 18325, key),
    ).toBe(false)
  })

  it('parses the owning PID from Windows netstat output', () => {
    const output = [
      'Active Connections',
      '',
      '  Proto  Local Address          Foreign Address        State           PID',
      '  TCP    127.0.0.1:18325        0.0.0.0:0              LISTENING       2684',
      '  TCP    127.0.0.1:18321        0.0.0.0:0              LISTENING       9999',
      '  TCP    127.0.0.1:50000        127.0.0.1:18325        ESTABLISHED     1234',
    ].join('\r\n')
    expect(parseNetstatListeningPid(output, 18325)).toBe(2684)
    expect(parseNetstatListeningPid(output, 18321)).toBe(9999)
    expect(parseNetstatListeningPid(output, 18322)).toBeNull()
  })
})
