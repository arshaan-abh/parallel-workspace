import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'node:net'
import { createSocket } from 'node:dgram'

export type Command = [string, ...string[]]
export type Service =
  Command | { command: Command; port: string; mode: 'fixed' | 'dynamic' | 'proxy' }
export type Config = {
  base?: string
  portRange?: [number, number]
  ports?: string[]
  install?: Command | false
  check?: Command | false
  services?: Service[]
  compose?: boolean
  editorProfiles?: Record<string, Command>
}
export type Task = {
  id: string
  name: string
  project: string
  source: string
  path: string
  branch: string
  base: string
  dir: string
  createdAt?: string
  owner?: string
  ports: Record<string, number>
  state: 'starting' | 'active' | 'paused' | 'finished' | 'merged' | 'canceling'
  installed?: boolean
  finished?: string
  error?: string
  skipCompose?: boolean
  compose?: { ports: Record<string, number>; context: string; storage?: string }
  supervisor?: { port?: number; token: string }
}
export type Registry = { version: 1; tasks: Task[]; retained?: Task[] }

export const home = resolve(
  process.env.PARALLEL_WORKSPACE_HOME || join(homedir(), '.parallel-workspace'),
)
const portHome = resolve(
  process.env.PARALLEL_WORKSPACE_PORT_HOME || join(homedir(), '.parallel-workspace'),
)
export const windows = process.platform === 'win32'
const own = (value: object, key: string) => Object.hasOwn(value, key)

export function read<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback
    throw error
  }
}

export function write(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temp = `${path}.${randomUUID()}.tmp`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flush: true })
  renameSync(temp, path)
}

export async function locked<T>(action: (registry: Registry, save: () => void) => Promise<T>) {
  mkdirSync(home, { recursive: true, mode: 0o700 })
  // Use a separate database as a process-owned mutex. Registry checkpoints remain durable
  // while a command holds the mutex across changes made by Git, Docker, and service workers.
  const lock = new DatabaseSync(join(home, 'lock.sqlite'), { timeout: 60_000 })
  try {
    lock.exec('BEGIN IMMEDIATE')
    const path = join(home, 'registry.json')
    const registry = read<Registry>(path, { version: 1, tasks: [] })
    if (
      registry.version !== 1 ||
      !Array.isArray(registry.tasks) ||
      (registry.retained !== undefined && !Array.isArray(registry.retained))
    )
      throw Error('Unsupported task registry')
    return await action(registry, () => write(path, registry))
  } finally {
    lock.close()
  }
}

export function invocation(
  command: string,
  args: string[],
  cwd: string,
): [string, string[], Record<string, unknown>] {
  // npm and other package managers are commonly installed as Windows command shims.
  if (!windows) return [command, args, {}]
  const explicit = /\.(cmd|bat)$/i.test(command)
  const known = ['npm', 'npx', 'pnpm', 'yarn', 'corepack'].includes(command)
  if (!explicit && !known) return [command, args, {}]
  const name = explicit ? command : `${command}.cmd`
  const shim = /[\\/]/.test(name)
    ? resolve(cwd, name)
    : spawnSync('where.exe', [name], {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
      })
        .stdout?.trim()
        .split(/\r?\n/)[0]
  if (!shim) return [command, args, {}]
  if ([shim, ...args].some(arg => /["%\r\n\0]/.test(arg))) {
    throw Error(
      'Windows command shims require arguments without quotes, percent signs, or newlines',
    )
  }
  const line = [shim, ...args].map(arg => `"${arg}"`).join(' ')
  return ['cmd.exe', ['/d', '/v:off', '/s', '/c', `"${line}"`], { windowsVerbatimArguments: true }]
}

export function capture(command: string, args: string[], cwd: string, env = process.env) {
  const [file, argv, options] = invocation(command, args, cwd)
  return spawnSync(file, argv, {
    ...options,
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  })
}

export function run(command: string, args: string[], cwd: string, env = process.env) {
  const result = capture(command, args, cwd, env)
  if (result.status !== 0) {
    throw Error(
      result.error?.message ||
        result.stderr.trim() ||
        result.stdout.trim() ||
        `${command} exited with ${result.signal || result.status}`,
    )
  }
  return result.stdout.trimEnd()
}

export async function execute(
  [command, ...args]: Command,
  cwd: string,
  env = process.env,
  output = false,
) {
  const [file, argv, options] = invocation(command, args, cwd)
  return await new Promise<void>((success, failure) => {
    const child = spawn(file, argv, {
      ...options,
      cwd,
      env,
      windowsHide: true,
      stdio: output ? 'inherit' : ['ignore', 2, 2],
    })
    child.once('error', failure)
    child.once('close', (code, signal) =>
      code === 0 ? success() : failure(Error(`${command} exited with ${signal || code}`)),
    )
  })
}

export async function launch([command, ...args]: Command, cwd: string, env: NodeJS.ProcessEnv) {
  const [file, argv, options] = invocation(command, args, cwd)
  await new Promise<void>((success, failure) => {
    const child = spawn(file, argv, { ...options, cwd, env, detached: true, stdio: 'ignore' })
    child.once('error', failure)
    child.once('spawn', () => {
      child.unref()
      success()
    })
  })
}

// Git can export repository-specific variables when the CLI is invoked from a hook.
const gitEnv = { ...process.env }
for (const key of Object.keys(gitEnv)) {
  if (
    /^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|PREFIX|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|SHALLOW_FILE|NAMESPACE|GRAFT_FILE|IMPLICIT_WORK_TREE|CONFIG_PARAMETERS|CONFIG_COUNT|CONFIG_KEY_\d+|CONFIG_VALUE_\d+)$/i.test(
      key,
    )
  )
    delete gitEnv[key]
}
export const git = (cwd: string, ...args: string[]) => run('git', args, cwd, gitEnv)
export const probeGit = (cwd: string, ...args: string[]) => capture('git', args, cwd, gitEnv)
export const wt = (cwd: string, ...args: string[]) => run(worktrunk(cwd), args, cwd, gitEnv)

export function worktrunkInstallCommand(cwd: string, update: boolean): Command {
  if (windows)
    return ['winget', update ? 'upgrade' : 'install', '--id', 'max-sixty.worktrunk', '--exact']
  if (capture('brew', ['--version'], cwd).status === 0)
    return ['brew', update ? 'upgrade' : 'install', 'worktrunk']
  return ['cargo', 'install', 'worktrunk', '--locked']
}

export function worktrunk(cwd: string) {
  const tools = process.env.PARALLEL_WORKSPACE_WT
    ? [process.env.PARALLEL_WORKSPACE_WT]
    : windows
      ? [
          'git-wt.exe',
          ...(capture('where.exe', ['wt.exe'], cwd).stdout ?? '')
            .split(/\r?\n/)
            .filter(path => path && !/\\WindowsApps\\wt\.exe$/i.test(path)),
        ]
      : ['wt']
  for (const command of tools) {
    const version = capture(command, ['--version'], cwd)
    if (version.status === 0 && /^(wt|worktrunk)\s+v?\d/i.test(version.stdout)) return command
  }
  const install = worktrunkInstallCommand(cwd, false).join(' ')
  const problem = process.env.PARALLEL_WORKSPACE_WT
    ? 'PARALLEL_WORKSPACE_WT does not point to a working Worktrunk executable.'
    : 'Worktrunk is required and was not found on PATH.'
  throw Error(
    `${problem} Install it with \`${install}\` or set PARALLEL_WORKSPACE_WT to its executable.`,
  )
}

export function samePath(a: string, b: string) {
  const normal = (path: string) => {
    const resolved = existsSync(path) ? realpathSync.native(path) : resolve(path)
    return windows ? resolved.toLowerCase() : resolved
  }
  return normal(a) === normal(b)
}

export function inside(root: string, target: string) {
  const rest = relative(root, target)
  return rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest)
}

export function repo(cwd: string) {
  const path = realpathSync.native(git(cwd, 'rev-parse', '--show-toplevel'))
  const project = realpathSync.native(
    git(path, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
  )
  return { path, project }
}

export function worktrees(cwd: string) {
  return git(cwd, 'worktree', 'list', '--porcelain', '-z')
    .split('\0\0')
    .filter(Boolean)
    .map(block => {
      const [path, ...fields] = block.split('\0')
      return {
        path: path.slice(9),
        branch: fields.find(field => field.startsWith('branch refs/heads/'))?.slice(18),
      }
    })
}

export function verify(task: Task, cwd = task.path) {
  const current = repo(cwd)
  if (
    !samePath(current.path, task.path) ||
    !samePath(current.project, task.project) ||
    git(current.path, 'symbolic-ref', '--quiet', '--short', 'HEAD') !== task.branch
  ) {
    throw Error(`Expected task ${task.name} on ${task.branch} at ${task.path}`)
  }
}

export const projectConfigPath = (project: string) => join(project, 'parallel-workspace.json')

export function config(project: string): Config {
  const global = read<Config>(join(home, 'config.json'), {})
  const local = read<Config>(projectConfigPath(project), {})
  const result: Config = { ...global, ...local }
  if (global.editorProfiles || local.editorProfiles)
    result.editorProfiles = { ...global.editorProfiles, ...local.editorProfiles }
  const isCommand = (value: unknown): value is Command =>
    Array.isArray(value) &&
    value.length > 0 &&
    typeof value[0] === 'string' &&
    value[0].length > 0 &&
    value.every(item => typeof item === 'string' && !item.includes('\0'))
  const isEditorProfiles = (value: unknown): value is Record<string, Command> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    return Object.entries(value).every(
      ([name, command]) =>
        /^[a-z0-9][a-z0-9-]{0,47}$/.test(name) &&
        isCommand(command) &&
        command.filter(argument => argument === '{path}').length === 1,
    )
  }
  const validPort = (port: unknown) =>
    Number.isInteger(port) && Number(port) >= 1024 && Number(port) <= 65535
  const isPortName = (name: unknown) =>
    typeof name === 'string' && /^(?:[A-Z][A-Z0-9_]*PORT|PORT)$/.test(name)
  const servicePorts = new Set<string>()
  const isService = (value: Service) => {
    if (Array.isArray(value)) return isCommand(value)
    if (
      !value ||
      !isCommand(value.command) ||
      !isPortName(value.port) ||
      !['fixed', 'dynamic', 'proxy'].includes(value.mode) ||
      servicePorts.has(value.port)
    )
      return false
    servicePorts.add(value.port)
    return true
  }
  const range = result.portRange
  if (
    (range !== undefined &&
      (!Array.isArray(range) ||
        range.length !== 2 ||
        !range.every(validPort) ||
        range[0] > range[1])) ||
    (result.ports !== undefined &&
      (!Array.isArray(result.ports) || result.ports.some(name => !isPortName(name)))) ||
    (result.base !== undefined &&
      (typeof result.base !== 'string' || !result.base || result.base.startsWith('-'))) ||
    (result.services !== undefined &&
      (!Array.isArray(result.services) || !result.services.every(isService))) ||
    (result.editorProfiles !== undefined && !isEditorProfiles(result.editorProfiles)) ||
    (result.compose !== undefined && typeof result.compose !== 'boolean') ||
    (own(result, 'install') && result.install !== false && !isCommand(result.install)) ||
    (own(result, 'check') && result.check !== false && !isCommand(result.check))
  ) {
    throw Error(
      'Invalid parallel-workspace configuration. See the project configuration reference.',
    )
  }
  return result
}

export function envFor(task: Task): NodeJS.ProcessEnv {
  const env = { ...gitEnv }
  for (const key of Object.keys(env)) {
    if (
      /^COMPOSE_(FILE|PATH_SEPARATOR|PROJECT_NAME|ENV_FILES|PROFILES|REMOVE_ORPHANS|IGNORE_ORPHANS)$/i.test(
        key,
      )
    ) {
      delete env[key]
    }
  }
  return Object.assign(
    env,
    Object.fromEntries(Object.entries(task.ports).map(([key, port]) => [key, String(port)])),
    {
      PARALLEL_WORKSPACE_TASK: task.name,
      PARALLEL_WORKSPACE_ROOT: task.path,
      PARALLEL_WORKSPACE_DATA: task.dir,
      PARALLEL_WORKSPACE_BROWSER_PROFILE: join(task.dir, 'browser'),
      PARALLEL_WORKSPACE_COMPOSE_PORTS: JSON.stringify(
        task.skipCompose ? {} : (task.compose?.ports ?? {}),
      ),
      COMPOSE_PROJECT_NAME: composeProjectName(task),
    },
  )
}

export function composeProjectName(task: Task) {
  return `pw-${task.id}`
}

export async function portAvailable(port: number) {
  // Windows can permit a wildcard bind alongside a loopback-only listener.
  // Probe wildcard and loopback in separate rounds so our own sockets don't collide.
  const checkHosts = (hosts: string[]) =>
    Promise.all(
      hosts.map(async host => {
        const ipv6Only = host.includes(':')
        const server = createServer()
        const socket = createSocket({
          type: ipv6Only ? 'udp6' : 'udp4',
          ipv6Only,
        })
        const unsupported = (error: NodeJS.ErrnoException) =>
          ipv6Only &&
          ['EAFNOSUPPORT', 'EADDRNOTAVAIL', 'EPROTONOSUPPORT'].includes(error.code ?? '')
        const tcp = await new Promise<boolean>(done => {
          server.once('error', error => done(unsupported(error)))
          server.listen({ port, host, ipv6Only, exclusive: true }, () =>
            server.close(() => done(true)),
          )
        })
        const udp = await new Promise<boolean>(done => {
          socket.once('error', error => {
            socket.close()
            done(unsupported(error))
          })
          socket.bind({ port, address: host, exclusive: true }, () =>
            socket.close(() => done(true)),
          )
        })
        return tcp && udp
      }),
    )
  return (
    (await checkHosts(['0.0.0.0', '::'])).every(Boolean) &&
    (await checkHosts(['127.0.0.1', '::1'])).every(Boolean)
  )
}

function portDatabase() {
  // Keep this database independent from configurable task registries so they can share leases.
  mkdirSync(portHome, { recursive: true, mode: 0o700 })
  const database = new DatabaseSync(join(portHome, 'ports.sqlite'), { timeout: 60_000 })
  database.exec(
    'CREATE TABLE IF NOT EXISTS port_leases (port INTEGER NOT NULL, owner TEXT NOT NULL, registry_home TEXT NOT NULL, PRIMARY KEY (port, owner, registry_home))',
  )
  return database
}

function registryKey(path: string) {
  const actual = existsSync(path) ? realpathSync.native(path) : resolve(path)
  return windows ? actual.toLowerCase() : actual
}

function registryHasTask(registryHome: string, id: string) {
  try {
    const registry = read<Registry>(join(registryHome, 'registry.json'), { version: 1, tasks: [] })
    if (registry.version !== 1 || !Array.isArray(registry.tasks)) return true
    return registry.tasks.some(task => task.id === id && task.state !== 'merged')
  } catch {
    // Keep leases when a registry cannot be read; releasing them could cause a collision.
    return true
  }
}

function syncPortLeases(registry: Registry, registryHome: string) {
  const database = portDatabase()
  let transaction = false
  try {
    database.exec('BEGIN IMMEDIATE')
    transaction = true
    const owners = database
      .prepare('SELECT DISTINCT owner, registry_home FROM port_leases')
      .all() as { owner: string; registry_home: string }[]
    const removeOwner = database.prepare(
      'DELETE FROM port_leases WHERE owner = ? AND registry_home = ?',
    )
    for (const owner of owners) {
      if (!registryHasTask(owner.registry_home, owner.owner))
        removeOwner.run(owner.owner, owner.registry_home)
    }
    const insert = database.prepare(
      'INSERT OR IGNORE INTO port_leases (port, owner, registry_home) VALUES (?, ?, ?)',
    )
    const findPorts = database.prepare(
      'SELECT port FROM port_leases WHERE owner = ? AND registry_home = ?',
    )
    const removePort = database.prepare(
      'DELETE FROM port_leases WHERE port = ? AND owner = ? AND registry_home = ?',
    )
    for (const task of registry.tasks) {
      const owner = { owner: task.id, registry_home: registryHome }
      if (task.state === 'merged') {
        removeOwner.run(owner.owner, owner.registry_home)
        continue
      }
      const ports = new Set(
        [...Object.values(task.ports), task.supervisor?.port].filter(
          (port): port is number => port !== undefined && port > 0,
        ),
      )
      for (const row of findPorts.all(owner.owner, owner.registry_home) as { port: number }[]) {
        if (!ports.has(row.port)) removePort.run(row.port, owner.owner, owner.registry_home)
      }
      for (const port of ports) insert.run(port, owner.owner, owner.registry_home)
    }
    database.exec('COMMIT')
    transaction = false
  } catch (error) {
    if (transaction) database.exec('ROLLBACK')
    throw error
  } finally {
    database.close()
  }
}

async function reservePort(port: number, owner: string, registryHome: string) {
  const database = portDatabase()
  let transaction = false
  try {
    // Serialize the lease check and socket probe across registry roots.
    database.exec('BEGIN IMMEDIATE')
    transaction = true
    const leases = database
      .prepare('SELECT owner, registry_home FROM port_leases WHERE port = ?')
      .all(port) as { owner: string; registry_home: string }[]
    if (
      leases.some(lease => lease.owner !== owner || lease.registry_home !== registryHome) ||
      !(await portAvailable(port))
    ) {
      database.exec('ROLLBACK')
      transaction = false
      return false
    }
    database
      .prepare('INSERT OR IGNORE INTO port_leases (port, owner, registry_home) VALUES (?, ?, ?)')
      .run(port, owner, registryHome)
    database.exec('COMMIT')
    transaction = false
    return true
  } catch (error) {
    if (transaction) database.exec('ROLLBACK')
    throw error
  } finally {
    database.close()
  }
}

export function releasePort(owner: string, port: number, registryHome = home) {
  const key = registryKey(registryHome)
  const database = portDatabase()
  let transaction = false
  try {
    database.exec('BEGIN IMMEDIATE')
    transaction = true
    database
      .prepare('DELETE FROM port_leases WHERE owner = ? AND port = ? AND registry_home = ?')
      .run(owner, port, key)
    database.exec('COMMIT')
    transaction = false
  } catch (error) {
    if (transaction) database.exec('ROLLBACK')
    throw error
  } finally {
    database.close()
  }
}

export function releasePorts(owner: string, registryHome = home) {
  const key = registryKey(registryHome)
  const database = portDatabase()
  let transaction = false
  try {
    database.exec('BEGIN IMMEDIATE')
    transaction = true
    database
      .prepare('DELETE FROM port_leases WHERE owner = ? AND registry_home = ?')
      .run(owner, key)
    database.exec('COMMIT')
    transaction = false
  } catch (error) {
    if (transaction) database.exec('ROLLBACK')
    throw error
  } finally {
    database.close()
  }
}

export function portAllocator(
  registry: Registry,
  owner: string,
  range: [number, number] = [41000, 49000],
) {
  const registryHome = registryKey(home)
  const owned = new Set(
    registry.tasks.flatMap(task =>
      task.state === 'merged'
        ? []
        : [
            ...Object.values(task.ports),
            ...Object.values(task.compose?.ports ?? {}),
            task.supervisor?.port,
          ],
    ),
  )
  syncPortLeases(registry, registryHome)
  let next = range[0]
  return async () => {
    while (next <= range[1]) {
      const port = next++
      if (!owned.has(port) && (await reservePort(port, owner, registryHome))) {
        owned.add(port)
        return port
      }
    }
    throw Error(`No available port in ${range[0]}–${range[1]}`)
  }
}

export function stack(path: string): Pick<Config, 'install' | 'check'> {
  const has = (file: string) => existsSync(join(path, file))
  if (has('package.json')) {
    const pkg = read<{ packageManager?: string; scripts?: Record<string, string> }>(
      join(path, 'package.json'),
      {},
    )
    const declared = pkg.packageManager?.split('@')[0]
    const manager =
      declared ||
      (has('pnpm-lock.yaml')
        ? 'pnpm'
        : has('yarn.lock')
          ? 'yarn'
          : has('bun.lock') || has('bun.lockb')
            ? 'bun'
            : 'npm')
    const installs: Record<string, Command> = {
      npm:
        has('package-lock.json') || has('npm-shrinkwrap.json')
          ? ['npm', 'ci']
          : ['npm', 'install', '--no-package-lock'],
      pnpm: ['pnpm', 'install', '--frozen-lockfile'],
      yarn: [
        'yarn',
        'install',
        /^yarn@1\./.test(pkg.packageManager ?? '') || (!declared && !has('.yarnrc.yml'))
          ? '--frozen-lockfile'
          : '--immutable',
      ],
      bun: ['bun', 'install', '--frozen-lockfile'],
    }
    const test = pkg.scripts?.test
    return {
      install: own(installs, manager) ? installs[manager] : undefined,
      check:
        test && !test.includes('Error: no test specified') ? [manager, 'run', 'test'] : undefined,
    }
  }
  if (has('Cargo.toml')) return { check: ['cargo', 'test'] }
  if (has('uv.lock')) return { install: ['uv', 'sync', '--locked'], check: ['uv', 'run', 'pytest'] }
  if (has('go.mod')) return { check: ['go', 'test', './...'] }
  return {}
}
