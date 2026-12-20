import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, openSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createConnection, createServer as tcpServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import {
  envFor,
  invocation,
  portAvailable,
  read,
  releasePort,
  verify,
  windows,
  write,
} from './runtime.mts'
import type { Service, Task } from './runtime.mts'
import type { ChildProcess } from 'node:child_process'
import type { Socket } from 'node:net'

type Settings = { task: Task; commands: Service[] }
const manifest = (task: Task) => join(task.dir, 'services.json')
const endpoint = (task: Task, token: string) => join(task.dir, `services-${token}.port`)

async function request(
  task: Task,
  method: 'GET' | 'POST',
  retry = true,
): Promise<string | undefined> {
  if (!task.supervisor) return
  const { token } = task.supervisor
  // Older tasks recorded the supervisor's fixed port directly in the registry.
  const port = task.supervisor.port ?? read<number | null>(endpoint(task, token), null)
  if (!port) return
  try {
    const response = await fetch(`http://127.0.0.1:${port}/_parallel_workspace`, {
      method,
      redirect: 'manual',
      headers: { authorization: `Bearer ${token}`, connection: 'close' },
      signal: AbortSignal.timeout(10_000),
    })
    if (response.headers.get('x-parallel-workspace-id') !== task.id) {
      await response.body?.cancel()
      return 'foreign'
    }
    if (!response.ok) throw Error(`The task service supervisor on port ${port} rejected ${method}`)
    return await response.text()
  } catch (error) {
    const code = error instanceof TypeError && (error.cause as NodeJS.ErrnoException)?.code
    if (code === 'ECONNREFUSED') return
    if (retry && (code === 'UND_ERR_SOCKET' || code === 'ECONNRESET')) {
      await delay(50)
      return await request(task, method, false)
    }
    throw error
  }
}

export async function startServices(
  task: Task,
  commands: Service[],
  allocate: () => Promise<number>,
  save: () => void,
) {
  for (let attempt = 0; ; attempt++) {
    try {
      await startOnce(task, commands, allocate, save)
      return
    } catch (error) {
      await stopServices(task)
      const fixed = fixedPorts(task, commands)
      if (attempt === 2 || !(await refreshPorts(task, fixed, allocate, save))) throw error
    }
  }
}

function fixedPorts(task: Task, commands: Service[]) {
  const dynamic = new Set(
    commands.flatMap(service =>
      !Array.isArray(service) && service.mode === 'dynamic' ? [service.port] : [],
    ),
  )
  return new Set(
    [
      ...Object.keys(task.ports),
      ...commands.flatMap(service => (Array.isArray(service) ? [] : [service.port])),
    ].filter(name => !dynamic.has(name)),
  )
}

async function refreshPorts(
  task: Task,
  names: Set<string>,
  allocate: () => Promise<number>,
  save: () => void,
) {
  let changed = false
  for (const name of names) {
    if (task.ports[name] && (await portAvailable(task.ports[name]))) continue
    const previous = task.ports[name]
    task.ports[name] = await allocate()
    if (previous && !Object.values(task.ports).includes(previous)) releasePort(task.id, previous)
    changed = true
    save()
  }
  return changed
}

async function startOnce(
  task: Task,
  commands: Service[],
  allocate: () => Promise<number>,
  save: () => void,
) {
  if (!commands.length) return
  let state = await request(task, 'GET')
  if (!state || state === 'failed' || state === 'foreign') {
    await stopServices(task)
    state = undefined
    await refreshPorts(task, fixedPorts(task, commands), allocate, save)
    task.supervisor = { token: randomUUID() }
    save()
    write(manifest(task), { task, commands })
    const log = openSync(join(task.dir, 'services.log'), 'a', 0o600)
    try {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), manifest(task)], {
        cwd: task.dir,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', log, log],
      })
      child.once('error', error => console.error(error.message))
      child.unref()
    } finally {
      closeSync(log)
    }
  }
  const attempts = 100 + 80 * commands.filter(service => !Array.isArray(service)).length
  for (let attempt = 0; attempt < attempts; attempt++) {
    const status = state ?? (await request(task, 'GET'))
    state = undefined
    if (status === 'ready') return
    if (status?.startsWith('ready ')) {
      task.ports = JSON.parse(status.slice(6))
      save()
      return
    }
    if (status === 'failed' || status === 'foreign') break
    await delay(100)
  }
  throw Error(`Task services failed to start. See ${join(task.dir, 'services.log')}`)
}

export async function stopServices(task: Task) {
  if (!task.supervisor) return
  const file = endpoint(task, task.supervisor.token)
  // Revoke an interrupted startup before looking for the worker. A worker that
  // has yet to bind its listener checks the manifest again before starting children.
  rmSync(manifest(task), { force: true })
  const state = await request(task, 'GET')
  if (!state || state === 'foreign') {
    rmSync(file, { force: true })
    return
  }
  const response = await request(task, 'POST')
  if (response !== undefined && !['stopped', 'foreign'].includes(response)) {
    throw Error('Could not confirm task service shutdown')
  }
  for (let attempt = 0; attempt < 20; attempt++) {
    const status = await request(task, 'GET')
    if (!status || status === 'foreign') {
      rmSync(file, { force: true })
      return
    }
    await delay(50)
  }
  throw Error('Task service supervisor is still running')
}

async function proxyPort(port: number) {
  let target: number | undefined
  const sockets = new Set<Socket>()
  const server = tcpServer(client => {
    if (!target) {
      client.destroy()
      return
    }
    const upstream = createConnection(target, '127.0.0.1')
    sockets.add(client)
    sockets.add(upstream)
    client.on('close', () => {
      sockets.delete(client)
      upstream.destroy()
    })
    upstream.on('close', () => {
      sockets.delete(upstream)
      client.destroy()
    })
    client.on('error', () => upstream.destroy())
    upstream.on('error', () => client.destroy())
    client.pipe(upstream).pipe(client)
  })
  await new Promise<void>((success, failure) => {
    server.once('error', failure)
    server.listen({ port, host: '127.0.0.1', exclusive: true }, success)
  })
  return {
    forward: (destination: number) => {
      target = destination
    },
    close: () => {
      for (const socket of sockets) socket.destroy()
      server.close()
    },
  }
}

async function reportedPort(file: string, child: ChildProcess) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (child.exitCode !== null || child.signalCode !== null) break
    const port = read<number | null>(file, null)
    if (port !== null) {
      if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw Error('Invalid service port report')
      return port
    }
    await delay(100)
  }
  throw Error('The task service did not report its listening port')
}

async function supervise(path: string) {
  const settings = read<Settings | null>(path, null)
  const supervisor = settings?.task.supervisor
  if (!settings || !supervisor) return
  const { task, commands } = settings
  const { token } = supervisor
  verify(task)
  const children: ChildProcess[] = []
  const resources: (() => void)[] = []
  let state = 'starting'
  let stop: Promise<void> | undefined
  const shutdown = () =>
    (stop ??= (async () => {
      state = 'stopping'
      for (const release of resources.splice(0)) release()
      const active = children.filter(
        child => child.pid && child.exitCode === null && child.signalCode === null,
      )
      if (windows) {
        for (const child of active) {
          const result = spawnSync('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], {
            windowsHide: true,
          })
          if (result.status !== 0) console.error(result.stderr?.toString() || result.error?.message)
        }
      } else {
        const signal = (child: ChildProcess, value: NodeJS.Signals) => {
          if (!child.pid) return
          try {
            process.kill(-child.pid, value)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
          }
        }
        for (const child of active) signal(child, 'SIGTERM')
        if (active.length) await delay(500)
        for (const child of active) signal(child, 'SIGKILL')
      }
      for (let attempt = 0; attempt < 20; attempt++) {
        if (active.every(child => child.exitCode !== null || child.signalCode !== null)) return
        await delay(50)
      }
      throw Error('A managed service process is still running')
    })().catch(error => {
      stop = undefined
      throw error
    }))
  const server = createServer(async (req, res) => {
    if (req.url !== '/_parallel_workspace' || req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(403).end()
      return
    }
    res.setHeader('x-parallel-workspace-id', task.id)
    if (req.method === 'POST') {
      try {
        await shutdown()
        res.writeHead(200, { connection: 'close' }).end('stopped')
        server.close()
      } catch (error) {
        console.error(error)
        res.writeHead(500).end()
      }
    } else {
      res.end(state)
    }
  })
  const port = await new Promise<number>((success, failure) => {
    server.once('error', failure)
    server.listen({ port: 0, host: '127.0.0.1', exclusive: true }, () => {
      const address = server.address()
      if (address && typeof address === 'object') success(address.port)
      else failure(Error('The service supervisor did not bind a TCP port'))
    })
  })
  write(endpoint(task, token), port)
  if (read<Settings | null>(path, null)?.task.supervisor?.token !== token) {
    server.close()
    rmSync(endpoint(task, token), { force: true })
    return
  }
  const close = () =>
    void shutdown().then(
      () => server.close(),
      error => console.error(error),
    )
  process.once('SIGTERM', close)
  const timer = setInterval(() => {
    try {
      verify(task)
    } catch (error) {
      console.error(String(error))
      close()
    }
  }, 3000)
  server.once('close', () => clearInterval(timer))
  try {
    for (const service of commands) {
      if (stop) break
      const [command, ...args] = Array.isArray(service) ? service : service.command
      const env = envFor(task)
      const managed = Array.isArray(service) ? undefined : service
      const portFile = managed ? join(task.dir, `port-${randomUUID()}.json`) : undefined
      const proxy =
        managed?.mode === 'proxy' ? await proxyPort(task.ports[managed.port]) : undefined
      if (stop) {
        proxy?.close()
        break
      }
      if (proxy) resources.push(proxy.close)
      if (managed && portFile) {
        env.PARALLEL_WORKSPACE_PORT_FILE = portFile
        if (managed.mode !== 'fixed') env[managed.port] = '0'
      }
      const [file, argv, options] = invocation(command, args, task.path)
      const child = spawn(file, argv, {
        ...options,
        cwd: task.path,
        env,
        windowsHide: true,
        detached: !windows,
        stdio: ['ignore', 1, 2],
      })
      children.push(child)
      await new Promise<void>((success, failure) => {
        child.once('spawn', success)
        child.once('error', failure)
      })
      child.once('exit', (code, signal) => {
        if (stop) return
        console.error(`${command} exited with ${signal || code}`)
        if (state.startsWith('ready')) close()
      })
      if (managed && portFile) {
        try {
          const actual = await reportedPort(portFile, child)
          if (managed.mode === 'fixed' && actual !== task.ports[managed.port])
            throw Error(`Service reported a different port for ${managed.port}`)
          if (managed.mode === 'dynamic') task.ports[managed.port] = actual
          proxy?.forward(actual)
        } finally {
          rmSync(portFile, { force: true })
        }
      }
    }
    await delay(200)
    if (!stop) {
      if (children.some(child => child.exitCode !== null || child.signalCode !== null))
        throw Error('A service exited during startup')
      state = `ready ${JSON.stringify(task.ports)}`
    }
  } catch (error) {
    console.error(error)
    await shutdown()
    state = 'failed'
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await supervise(process.argv[2])
}
