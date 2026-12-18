import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, openSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { envFor, invocation, read, verify, windows, write } from './runtime.mts'
import type { Command, Task } from './runtime.mts'
import type { ChildProcess } from 'node:child_process'

type Settings = { task: Task; commands: Command[] }
const manifest = (task: Task) => join(task.dir, 'services.json')

async function request(
  task: Task,
  method: 'GET' | 'POST',
  retry = true,
): Promise<string | undefined> {
  if (!task.supervisor) return
  const { port, token } = task.supervisor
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
  commands: Command[],
  allocate: () => Promise<number>,
  save: () => void,
) {
  if (!commands.length) return
  if (!task.supervisor) {
    task.supervisor = { port: await allocate(), token: randomUUID() }
    save()
  }
  let state = await request(task, 'GET')
  if (state === 'foreign') {
    task.supervisor = { port: await allocate(), token: randomUUID() }
    save()
    state = undefined
  }
  if (state === 'ready') return
  if (!state) {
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
  for (let attempt = 0; attempt < 50; attempt++) {
    await delay(100)
    const status = await request(task, 'GET')
    if (status === 'ready') return
    if (status === 'foreign')
      throw Error(`Another process claimed port ${task.supervisor.port}. Retry TASK-RESUME.`)
  }
  throw Error(`Task services failed to start. See ${join(task.dir, 'services.log')}`)
}

export async function stopServices(task: Task) {
  if (!task.supervisor) return
  // Revoke an interrupted startup before looking for the worker. A worker that
  // has yet to bind its listener checks the manifest again before starting children.
  rmSync(manifest(task), { force: true })
  const state = await request(task, 'GET')
  if (!state || state === 'foreign') return
  const response = await request(task, 'POST')
  if (response !== undefined && !['stopped', 'foreign'].includes(response)) {
    throw Error('Could not confirm task service shutdown')
  }
  for (let attempt = 0; attempt < 20; attempt++) {
    const status = await request(task, 'GET')
    if (!status || status === 'foreign') return
    await delay(50)
  }
  throw Error('Task service supervisor is still running')
}

async function supervise(path: string) {
  const settings = read<Settings | null>(path, null)
  const supervisor = settings?.task.supervisor
  if (!settings || !supervisor) return
  const { task, commands } = settings
  const { port, token } = supervisor
  verify(task)
  const children: ChildProcess[] = []
  let state = 'starting'
  let stop: Promise<void> | undefined
  const shutdown = () =>
    (stop ??= (async () => {
      state = 'stopping'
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
  await new Promise<void>((success, failure) => {
    server.once('error', failure)
    server.listen(port, '127.0.0.1', success)
  })
  if (read<Settings | null>(path, null)?.task.supervisor?.token !== token) {
    server.close()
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
    for (const [command, ...args] of commands) {
      if (stop) break
      const [file, argv, options] = invocation(command, args, task.path)
      const child = spawn(file, argv, {
        ...options,
        cwd: task.path,
        env: envFor(task),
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
        close()
      })
    }
    await delay(200)
    if (!stop) state = 'ready'
  } catch (error) {
    console.error(error)
    await shutdown()
    server.close()
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await supervise(process.argv[2])
}
