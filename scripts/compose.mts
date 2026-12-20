import { existsSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  capture,
  composeProjectName,
  envFor,
  execute,
  inside,
  read,
  run,
  write,
} from './runtime.mts'
import type { Task } from './runtime.mts'

type Port = {
  target: number
  published?: string
  protocol?: string
  host_ip?: string
  mode?: string
}
type Resource = { name?: string; external?: boolean; driver?: string; driver_opts?: object }
type Service = {
  ports?: Port[]
  volumes?: { type: string; source?: string }[]
  container_name?: string
  network_mode?: string
  ipc?: string
  pid?: string
  volumes_from?: string[]
  privileged?: boolean
  devices?: unknown[]
  external_links?: string[]
  provider?: object
}
type Model = {
  'x-parallel-workspace-snapshot'?: 2
  name: string
  services: Record<string, Service>
  volumes?: Record<string, Resource>
  networks?: Record<string, Resource>
}

export function composeFiles(path: string) {
  const pairs = [
    ['compose.yaml', 'compose.override.yaml', 'compose.override.yml'],
    ['compose.yml', 'compose.override.yml', 'compose.override.yaml'],
    ['docker-compose.yml', 'docker-compose.override.yml', 'docker-compose.override.yaml'],
    ['docker-compose.yaml', 'docker-compose.override.yaml', 'docker-compose.override.yml'],
  ]
  const files = pairs.find(([base]) => existsSync(join(path, base)))
  if (!files) return []
  return [files[0], files.slice(1).find(file => existsSync(join(path, file)))]
    .filter((file): file is string => Boolean(file))
    .map(file => join(path, file))
}

function localSource(path: string, root: string) {
  if (!isAbsolute(path) || !inside(root, resolve(path))) return false
  let existing = path
  while (!existsSync(existing)) existing = dirname(existing)
  return inside(root, resolve(realpathSync.native(existing), relative(existing, path)))
}

function isolate(model: Model, name: string) {
  for (const [key, resource] of Object.entries({ ...model.volumes })) {
    if (
      resource.external ||
      (resource.driver && resource.driver !== 'local') ||
      resource.driver_opts
    ) {
      throw Error(`Compose volume ${key} uses external storage or custom driver settings`)
    }
    resource.name = `${name}_${key}`
  }
  for (const [key, resource] of Object.entries({ ...model.networks })) {
    if (
      resource.external ||
      resource.driver_opts ||
      (resource.driver && resource.driver !== 'bridge')
    ) {
      throw Error(`Compose network ${key} uses external networking or custom driver settings`)
    }
    resource.name = `${name}_${key}`
  }
}

export function prepareCompose(task: Task, save: () => void) {
  const files = composeFiles(task.path)
  if (!files.length) return
  const env = envFor(task)
  const name = composeProjectName(task)
  const contextProbe = capture('docker', ['context', 'show'], task.path, env)
  if (
    contextProbe.status !== 0 ||
    capture('docker', ['compose', 'version'], task.path, env).status !== 0
  )
    return
  const context = contextProbe.stdout.trim()
  const address = run(
    'docker',
    ['context', 'inspect', context, '--format', '{{.Endpoints.docker.Host}}'],
    task.path,
    env,
  )
  if (!/^(npipe|unix):/.test(address) || (env.DOCKER_HOST && env.DOCKER_HOST !== address)) {
    throw Error('A local Docker context is required for Compose port isolation')
  }
  const engine = capture(
    'docker',
    ['--context', context, 'info', '--format', '{{.ID}}'],
    task.path,
    env,
  )
  if (engine.status !== 0) return
  if (
    task.compose &&
    (task.compose.context !== context || task.compose.storage !== engine.stdout.trim())
  ) {
    throw Error('The active Docker context differs from the task’s original Docker engine')
  }
  const args = [
    '--context',
    context,
    'compose',
    '--project-name',
    name,
    ...files.flatMap(file => ['--file', file]),
    '--profile',
    '*',
    'config',
    '--format',
    'json',
  ]
  const model: Model = JSON.parse(run('docker', args, task.path, env))
  isolate(model, name)
  for (const [label, service] of Object.entries(model.services)) {
    if (service.container_name) {
      throw Error(
        `Compose service ${label} sets a fixed container name. Remove container_name from the development Compose file or retry with TASK-RESUME ${task.name} --skip-compose.`,
      )
    }
    if (
      service.volumes_from?.length ||
      service.privileged ||
      service.devices?.length ||
      service.external_links?.length ||
      service.provider ||
      [service.network_mode, service.pid, service.ipc].some(
        mode => mode === 'host' || mode?.startsWith('container:'),
      )
    ) {
      throw Error(`Compose service ${label} requests shared host resources`)
    }
    for (const mount of service.volumes ?? []) {
      if (mount.type === 'bind' && (!mount.source || !localSource(mount.source, task.path))) {
        throw Error(`Compose service ${label} binds a path outside the task worktree`)
      }
    }
    for (const binding of service.ports ?? []) {
      if (
        !Number.isInteger(binding.target) ||
        (binding.published && !/^\d+$/.test(binding.published)) ||
        (binding.protocol && !['tcp', 'udp'].includes(binding.protocol))
      ) {
        throw Error(`Unsupported port mapping in Compose service ${label}`)
      }
      delete binding.published
      binding.host_ip ??= '127.0.0.1'
    }
  }
  // Compose config already escapes literal dollars for a second parse.
  model['x-parallel-workspace-snapshot'] = 2
  write(join(task.dir, 'compose.json'), model)
  task.compose = { context, ports: {}, storage: engine.stdout.trim() }
  save()
}

type Container = {
  Service: string
  Name: string
  Publishers?: { TargetPort: number; PublishedPort: number; Protocol: string }[]
}

function publishedPorts(output: string) {
  const containers: Container[] = output.startsWith('[')
    ? JSON.parse(output)
    : output
        .split(/\r?\n/)
        .filter(Boolean)
        .map(line => JSON.parse(line))
  const ports: Record<string, number> = {}
  const counts = new Map<string, number>()
  for (const container of containers.sort((a, b) =>
    a.Name.localeCompare(b.Name, undefined, { numeric: true }),
  )) {
    for (const binding of container.Publishers ?? []) {
      if (!binding.PublishedPort) continue
      const key = `${container.Service}:${binding.TargetPort}/${binding.Protocol}`
      const count = (counts.get(key) ?? 0) + 1
      counts.set(key, count)
      ports[count === 1 ? key : `${key}#${count}`] = binding.PublishedPort
    }
  }
  return ports
}

export async function compose(task: Task, action: 'up' | 'stop' | 'down', purgeVolumes = false) {
  if (!task.compose) return
  const file = join(task.dir, 'compose.json')
  if (!existsSync(file)) return
  const cwd = existsSync(task.path) ? task.path : task.dir
  const env = envFor(task)
  const prefix = ['--context', task.compose.context]
  if (
    run('docker', [...prefix, 'info', '--format', '{{.ID}}'], cwd, env) !== task.compose.storage
  ) {
    throw Error(
      'Docker engine changed. Restore the task’s original Docker engine before managing its containers.',
    )
  }
  if (action === 'up') {
    let snapshot = read<Model | null>(file, null)
    if (snapshot) {
      const legacy = snapshot['x-parallel-workspace-snapshot'] !== 2
      if (legacy) {
        // Undo the extra escaping applied by older task runners.
        snapshot = JSON.parse(
          JSON.stringify(snapshot, (_key, value) =>
            typeof value === 'string' ? value.replaceAll('$$', () => '$') : value,
          ),
        ) as Model
        snapshot['x-parallel-workspace-snapshot'] = 2
      }
      const bindings = Object.values(snapshot.services).flatMap(service => service.ports ?? [])
      if (legacy || bindings.some(binding => binding.published !== undefined)) {
        for (const binding of bindings) delete binding.published
        write(file, snapshot)
      }
    }
  }
  const args = [
    ...prefix,
    'compose',
    '--project-name',
    composeProjectName(task),
    '--project-directory',
    cwd,
    '--file',
    file,
  ]
  await execute(
    [
      'docker',
      ...args,
      action,
      ...(action === 'up'
        ? ['--detach']
        : action === 'down'
          ? ['--remove-orphans', ...(purgeVolumes ? ['--volumes'] : [])]
          : []),
    ],
    cwd,
    env,
  )
  if (action === 'up')
    task.compose.ports = publishedPorts(
      run('docker', [...args, 'ps', '--format', 'json'], cwd, env),
    )
}
