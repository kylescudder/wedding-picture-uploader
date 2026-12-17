// Loopback TCP proxies in front of PostgreSQL and Garage, so end-to-end tests
// can take a real dependency down and bring it back. The app, its API and its
// database client run unchanged; only the network path to them is cut.
import { createServer as createHttpServer } from 'node:http'
import { connect, createServer, type Server, type Socket } from 'node:net'

export type FaultProxy = {
  port: number
  setUp: (up: boolean) => void
  close: () => Promise<void>
}

export async function faultProxy(
  targetHost: string,
  targetPort: number
): Promise<FaultProxy> {
  let up = true
  const sockets = new Set<Socket>()
  const server = createServer((client) => {
    // Down: refuse new connections by closing them straight away.
    if (!up) return void client.destroy()
    const upstream = connect(targetPort, targetHost)
    sockets.add(client).add(upstream)
    const close = () => {
      client.destroy()
      upstream.destroy()
      sockets.delete(client)
      sockets.delete(upstream)
    }
    client.on('error', close).on('close', close)
    upstream.on('error', close).on('close', close)
    client.pipe(upstream).pipe(client)
  })
  const port = await listen(server)
  return {
    port,
    setUp(next) {
      up = next
      // Down also drops open connections, like a dependency that crashed.
      if (!next) for (const socket of sockets) socket.destroy()
    },
    close: () => {
      for (const socket of sockets) socket.destroy()
      return new Promise((resolve) => server.close(() => resolve()))
    }
  }
}

/**
 * POST /<name>/up or /<name>/down switches a proxy; tests reach it through
 * E2E_FAULTS_URL.
 */
export async function faultControl(proxies: Record<string, FaultProxy>) {
  const server = createHttpServer((request, response) => {
    const [, name, state] = request.url?.split('/') ?? []
    const proxy = proxies[name ?? '']
    if (
      request.method !== 'POST' ||
      !proxy ||
      !['up', 'down'].includes(state ?? '')
    ) {
      response.writeHead(404).end()
      return
    }
    proxy.setUp(state === 'up')
    response.writeHead(204).end()
  })
  const port = await listen(server)
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

function listen(server: Server | ReturnType<typeof createHttpServer>) {
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () =>
      resolve((server.address() as { port: number }).port)
    )
  })
}
