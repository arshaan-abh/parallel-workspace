#!/usr/bin/env node
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { compose, composeFiles, prepareCompose } from './compose.mts'
import { startServices, stopServices } from './services.mts'
import { taskSession } from './session.mts'
import {
  capture,
  composeProjectName,
  config,
  envFor,
  execute,
  git,
  home,
  inside,
  launch,
  locked,
  portAllocator,
  portAvailable,
  probeGit,
  read,
  repo,
  run,
  samePath,
  stack,
  verify,
  windows,
  worktrees,
  worktrunk,
  write,
  wt,
} from './runtime.mts'
import type { Command, Registry, Task } from './runtime.mts'

const actions = {
  INIT: { flags: ['install'], usage: 'Initialize the registry and check tools' },
  SETUP: { flags: ['base'], usage: 'Detect the project stack and initialize local configuration' },
  START: {
    flags: ['base', 'open', 'session', 'skip-compose'],
    name: true,
    usage: 'Create an isolated task worktree',
  },
  RESUME: {
    flags: ['open', 'session', 'skip-compose', 'with-compose'],
    name: true,
    usage: 'Restore an existing task',
  },
  LIST: { flags: [], usage: 'List tasks across projects' },
  STATUS: {
    flags: [],
    name: 'optional',
    usage: 'Show task status, resources, and overlapping files',
  },
  SYNC: {
    flags: ['fetch'],
    name: true,
    usage: 'Merge the local base or its fetched upstream into a task',
  },
  PAUSE: { flags: [], name: true, usage: 'Stop task services and keep its worktree' },
  FINISH: { flags: ['message', 'all'], name: true, usage: 'Validate and commit task changes' },
  MERGE: {
    flags: ['dry-run'],
    name: true,
    usage: 'Validate and fast-forward the local base branch',
  },
  CANCEL: {
    flags: ['dry-run', 'discard'],
    name: true,
    usage: 'Remove a task worktree and keep its branch',
  },
  CLEANUP: { flags: ['dry-run'], usage: 'Release services and ports for missing task worktrees' },
  DOCTOR: { flags: [], usage: 'Diagnose the environment and task registry' },
  UPDATE: {
    flags: ['apply'],
    usage: 'Report tooling updates or apply an approved Worktrunk update',
  },
  CHECK: {
    flags: [],
    name: true,
    usage: 'Verify the current Git worktree and branch before editing',
  },
  SESSION: {
    flags: ['check', 'login'],
    name: true,
    usage: 'Start a Codex session with a verified sandbox',
  },
  RUN: {
    flags: [],
    name: true,
    command: true,
    usage: 'Run a command in the verified task with its environment',
  },
  BROWSER: {
    flags: ['wait'],
    name: true,
    command: true,
    usage: 'Launch a Chromium browser with a task-specific profile',
  },
}
type Action = keyof typeof actions
const options = {
  json: { type: 'boolean' },
  base: { type: 'string' },
  open: { type: 'boolean' },
  session: { type: 'boolean' },
  'skip-compose': { type: 'boolean' },
  'with-compose': { type: 'boolean' },
  check: { type: 'boolean' },
  login: { type: 'boolean' },
  wait: { type: 'boolean' },
  fetch: { type: 'boolean' },
  message: { type: 'string' },
  all: { type: 'boolean' },
  discard: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  install: { type: 'boolean' },
  apply: { type: 'boolean' },
} as const
const cwd = process.cwd()
const args = process.argv.slice(2)
const json = args
  .slice(0, args.includes('--') ? args.indexOf('--') : args.length)
  .includes('--json')

function help() {
  return Object.entries(actions)
    .map(
      ([name, action]) =>
        `TASK-${name}${'name' in action ? (action.name === true ? ' <name>' : ' [name]') : ''}${
          'command' in action ? ' -- <command> [args...]' : ''
        }\n  ${action.usage}`,
    )
    .join('\n')
}

function requireName(name: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(name)) {
    throw Error('Use a task name with 1–48 lowercase letters, digits, or hyphens')
  }
}

function baseRef(path: string, branch: string) {
  if (branch.startsWith('-'))
    throw Error('A base branch must start with a letter, digit, or other Git ref character')
  git(path, 'check-ref-format', `refs/heads/${branch}`)
  const ref = `refs/heads/${branch}`
  git(path, 'rev-parse', '--verify', `${ref}^{commit}`)
  return ref
}

function select(registry: Registry, name: string) {
  const { project } = repo(cwd)
  const task = registry.tasks.find(task => samePath(task.project, project) && task.name === name)
  if (!task) throw Error(`Task ${name} was not found in this repository`)
  return task
}

function taskState(task: Task) {
  return {
    name: task.name,
    project: task.project,
    branch: task.branch,
    base: task.base,
    path: task.path,
    data: task.dir,
    state: task.state,
    present: existsSync(task.path),
    revision: task.finished,
    ports: task.ports,
    browserProfile: join(task.dir, 'browser'),
    composeSkipped: task.skipCompose,
    compose:
      !task.skipCompose && task.compose
        ? { project: composeProjectName(task), ports: task.compose.ports }
        : undefined,
    error: task.error,
  }
}

const dirty = (path: string) =>
  git(path, 'status', '--porcelain=v1', '-z', '--untracked-files=all') !== ''
const ref = (path: string, name = 'HEAD') => git(path, 'rev-parse', '--verify', name)
const mergeInProgress = (path: string) =>
  [
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'rebase-merge',
    'rebase-apply',
    'sequencer',
  ].some(name => existsSync(git(path, 'rev-parse', '--path-format=absolute', '--git-path', name)))

function requireClean(path: string) {
  if (dirty(path) || mergeInProgress(path))
    throw Error(`Commit or resolve changes at ${path} first`)
}

function changed(task: Task) {
  const path = task.path
  verify(task)
  const base = baseRef(path, task.base)
  return new Set(
    [
      ...git(path, 'diff', '--name-only', '--no-renames', '-z', `${base}...HEAD`).split('\0'),
      ...git(path, 'diff', '--name-only', '--no-renames', '-z', 'HEAD').split('\0'),
      ...git(path, 'ls-files', '--others', '--exclude-standard', '-z').split('\0'),
    ].filter(Boolean),
  )
}

function overlaps(task: Task, registry: Registry) {
  if (!existsSync(task.path)) return []
  let files: Set<string>
  try {
    files = changed(task)
  } catch (error) {
    return [{ task: task.name, error: String(error) }]
  }
  return registry.tasks
    .filter(
      other =>
        other !== task &&
        other.state !== 'merged' &&
        samePath(task.project, other.project) &&
        existsSync(other.path),
    )
    .flatMap<{ task: string; files?: string[]; error?: string }>(other => {
      try {
        const common = [...changed(other)].filter(file => files.has(file)).sort()
        return common.length ? [{ task: other.name, files: common }] : []
      } catch (error) {
        return [{ task: other.name, error: String(error) }]
      }
    })
}

function ensureManaged(task: Task) {
  if (task.state === 'canceling')
    throw Error('Retry TASK-CANCEL to complete the interrupted cancellation')
  verify(task)
}

async function stop(task: Task, action: 'stop' | 'down' = 'stop') {
  await stopServices(task)
  if (!task.skipCompose || action === 'down') await compose(task, action)
}

async function start(task: Task, registry: Registry, save: () => void) {
  const cfg = config(task.project)
  const allocate = portAllocator(registry, cfg.portRange)
  if (!task.skipCompose) {
    if (!task.compose && cfg.compose !== false) prepareCompose(task, save)
    await compose(task, 'up')
    if (task.compose) save()
  }
  await startServices(task, cfg.services ?? [], allocate, save)
}

async function activate(task: Task, registry: Registry, save: () => void, skipCompose?: boolean) {
  if (task.state === 'merged' || task.state === 'canceling') {
    throw Error(`Task ${task.name} is ${task.state}`)
  }
  const cfg = config(task.project)
  if (!existsSync(task.path)) {
    if (task.state !== 'starting') throw Error(`Task worktree is missing at ${task.path}`)
    const source = worktrees(cwd).find(tree => samePath(tree.path, task.source))?.path ?? cwd
    const base = baseRef(source, task.base)
    if (
      probeGit(source, 'show-ref', '--verify', '--quiet', `refs/heads/${task.branch}`).status === 0
    ) {
      wt(source, 'switch', '--path', task.path, '--no-cd', '--no-hooks', task.branch)
    } else {
      wt(
        source,
        'switch',
        '--create',
        '--base',
        base.slice(11),
        '--path',
        task.path,
        '--no-cd',
        '--no-hooks',
        task.branch,
      )
    }
  }
  verify(task)
  if (skipCompose !== undefined && skipCompose !== Boolean(task.skipCompose)) {
    await stopServices(task)
    if (skipCompose) {
      await compose(task, 'stop')
      task.skipCompose = true
    } else {
      delete task.skipCompose
    }
    save()
  }
  mkdirSync(join(task.dir, 'browser'), { recursive: true })
  if (!task.installed) {
    const install = cfg.install ?? stack(task.path).install
    if (install) await execute(install, task.path, envFor(task))
    task.installed = true
    save()
  }
  await start(task, registry, save)
  task.state = 'active'
  delete task.error
  delete task.finished
  save()
}

function launchEditor(task: Task) {
  const command = process.env.PARALLEL_WORKSPACE_CODE || 'code'
  run(
    windows && command === 'code' ? 'code.cmd' : command,
    ['--new-window', task.path],
    task.path,
    envFor(task),
  )
}

function toolReport() {
  let worktrunkVersion: string | null = null
  try {
    worktrunkVersion = run(worktrunk(cwd), ['--version'], cwd)
  } catch {
    /* Optional until start. */
  }
  const version = (file: string, ...args: string[]) => {
    const result = capture(file, args, cwd)
    return result.status === 0 ? result.stdout.trim() : null
  }
  const editor = windows ? version('where.exe', 'code.cmd') : version('which', 'code')
  return {
    platform: process.platform,
    node: process.version,
    git: version('git', '--version'),
    worktrunk: worktrunkVersion,
    vscode: process.env.PARALLEL_WORKSPACE_CODE ?? editor,
    codex: version(process.env.PARALLEL_WORKSPACE_CODEX || 'codex', '--version'),
    compose: version('docker', 'compose', 'version'),
    dockerEngine: version('docker', 'info', '--format', '{{.ServerVersion}}'),
  }
}

function installPlan(update: boolean): Command {
  if (windows)
    return ['winget', update ? 'upgrade' : 'install', '--id', 'max-sixty.worktrunk', '--exact']
  if (capture('brew', ['--version'], cwd).status === 0)
    return ['brew', update ? 'upgrade' : 'install', 'worktrunk']
  return ['cargo', 'install', 'worktrunk', '--locked']
}

async function diagnose(registry: Registry) {
  const owners = new Map<number, string>()
  const tasks = []
  for (const task of registry.tasks) {
    const diagnostics = []
    try {
      verify(task)
    } catch (error) {
      diagnostics.push(String(error))
    }
    try {
      config(task.project)
    } catch (error) {
      diagnostics.push(String(error))
    }
    const ports = [
      ...Object.values(task.ports),
      ...Object.values(task.compose?.ports ?? {}),
      ...(task.supervisor?.port ? [task.supervisor.port] : []),
    ]
    for (const port of ports) {
      const owner = owners.get(port)
      if (owner) diagnostics.push(`Port ${port} is also reserved by ${owner}`)
      else owners.set(port, task.name)
      if (['paused', 'finished', 'merged'].includes(task.state) && !(await portAvailable(port))) {
        diagnostics.push(`Port ${port} is in use while the task is ${task.state}`)
      }
    }
    tasks.push({ ...taskState(task), diagnostics })
  }
  return tasks
}

async function main() {
  const [raw, ...rest] = args
  if (!raw || raw === '--help' || raw === '-h') return help()
  const key = raw.startsWith('TASK-') ? raw.slice(5) : ''
  if (!Object.hasOwn(actions, key))
    throw Error('Unknown command. Run with --help for the command list.')
  const action = key as Action
  const spec = actions[action]
  const separator = rest.indexOf('--')
  const command = separator === -1 ? [] : rest.slice(separator + 1)
  const { values, positionals } = parseArgs({
    args: separator === -1 ? rest : rest.slice(0, separator),
    options,
    allowPositionals: true,
  })
  for (const flag of Object.keys(values)) {
    if (flag !== 'json' && !(spec.flags as string[]).includes(flag))
      throw Error(`Unsupported option --${flag} for ${raw}`)
  }
  const [name] = positionals
  if (
    positionals.length > 1 ||
    (name && !('name' in spec)) ||
    (!name && 'name' in spec && spec.name === true) ||
    ('command' in spec ? command.length === 0 : separator !== -1)
  )
    throw Error(`Invalid arguments for ${raw}`)
  if (name) requireName(name)
  if (values.check && values.login) throw Error('Choose either --check or --login')
  if (values['skip-compose'] && values['with-compose'])
    throw Error('Choose either --skip-compose or --with-compose')
  if (json && (values.session || (action === 'SESSION' && !values.check)))
    throw Error('Interactive Codex sessions require terminal output')

  if (action === 'RUN' || action === 'BROWSER' || action === 'SESSION') {
    const task = await locked(async registry => {
      const task = select(registry, name)
      verify(task, action === 'SESSION' ? task.path : cwd)
      if (task.state !== 'active') throw Error('Resume the task before running commands')
      return task
    })
    if (action === 'SESSION') {
      await taskSession(task, values.check ? 'check' : values.login ? 'login' : 'open')
      return values.check ? { path: task.path, sandboxVerified: true } : undefined
    }
    if (action === 'RUN') {
      await execute(command as Command, cwd, envFor(task), !json)
      return json ? { exitCode: 0 } : undefined
    }
    if (command.slice(1).some(arg => /^--?(user-data-dir|profile-directory)(=|$)/i.test(arg))) {
      throw Error('The task supplies its own browser profile')
    }
    const browser: Command = [
      command[0],
      `--user-data-dir=${envFor(task).PARALLEL_WORKSPACE_BROWSER_PROFILE}`,
      ...command.slice(1),
    ]
    if (values.wait) await execute(browser, cwd, envFor(task), !json)
    else await launch(browser, cwd, envFor(task))
    return json ? { exitCode: 0 } : undefined
  }

  const result = await locked(async (registry, save) => {
    if (action === 'LIST') return registry.tasks.map(taskState)
    if (action === 'INIT' || action === 'UPDATE' || action === 'DOCTOR') {
      if (action === 'INIT' && !existsSync(join(home, 'registry.json'))) save()
      let tools = toolReport()
      if (
        (action === 'INIT' && values.install && !tools.worktrunk) ||
        (action === 'UPDATE' && values.apply)
      ) {
        await execute(installPlan(action === 'UPDATE'), cwd)
        tools = toolReport()
      }
      const report = {
        home,
        tools,
        worktrunkCommand:
          !tools.worktrunk || action === 'UPDATE' ? installPlan(action === 'UPDATE') : undefined,
      }
      if (action !== 'DOCTOR') return report
      return { ...report, tasks: await diagnose(registry) }
    }
    if (action === 'CLEANUP') {
      const candidates = registry.tasks.filter(
        task => !existsSync(task.path) && existsSync(task.project),
      )
      const results = []
      for (const task of candidates) {
        try {
          if (!values['dry-run']) {
            await stop(task, 'down')
            registry.tasks.splice(registry.tasks.indexOf(task), 1)
            save()
          }
          results.push({ ...taskState(task), cleaned: !values['dry-run'] })
        } catch (error) {
          results.push({ ...taskState(task), error: String(error), cleaned: false })
        }
      }
      return results
    }
    if (action === 'STATUS' && !name) {
      const current = repo(cwd)
      const tasks = registry.tasks.filter(task => samePath(task.project, current.project))
      const selected = tasks.find(task => samePath(task.path, current.path))
      return selected
        ? { ...taskState(selected), overlaps: overlaps(selected, registry) }
        : tasks.map(taskState)
    }
    if (action === 'SETUP') {
      const current = repo(cwd)
      const file = join(current.project, 'parallel-workspace.json')
      if (values.base !== undefined) baseRef(current.path, values.base)
      if (!existsSync(file) || values.base !== undefined) {
        write(file, {
          ...read(file, {}),
          ...(values.base === undefined ? {} : { base: values.base }),
        })
      }
      return {
        file,
        detected: stack(current.path),
        compose: composeFiles(current.path),
        config: config(current.project),
      }
    }
    if (action === 'START') {
      const current = repo(cwd)
      if (
        registry.tasks.some(task => samePath(task.project, current.project) && task.name === name)
      ) {
        throw Error(`Task ${name} already exists. Use TASK-RESUME.`)
      }
      const source = worktrees(current.path)[0]?.path ?? current.path
      const cfg = config(current.project)
      const base = values.base ?? cfg.base ?? git(source, 'symbolic-ref', '--short', 'HEAD')
      baseRef(source, base)
      worktrunk(source)
      const id = randomUUID().replaceAll('-', '')
      const dir = join(home, 'tasks', id)
      const path = join(dir, 'worktree')
      if (inside(source, path))
        throw Error('The registry directory must be outside the project worktree')
      const allocate = portAllocator(registry, cfg.portRange)
      const ports: Task['ports'] = {}
      const dynamic = new Set(
        (cfg.services ?? []).flatMap(service =>
          !Array.isArray(service) && service.mode === 'dynamic' ? [service.port] : [],
        ),
      )
      for (const port of new Set(cfg.ports ?? ['PORT'])) {
        if (!dynamic.has(port)) ports[port] = await allocate()
      }
      const task: Task = {
        id,
        name,
        project: current.project,
        source,
        path,
        branch: `task/${name}-${id.slice(0, 12)}`,
        base,
        dir,
        ports,
        state: 'starting',
        skipCompose: values['skip-compose'],
      }
      registry.tasks.push(task)
      save()
      try {
        await activate(task, registry, save)
      } catch (error) {
        task.error = String(error)
        save()
        throw error
      }
      return task
    }

    const task = select(registry, name)
    if (action === 'STATUS') return { ...taskState(task), overlaps: overlaps(task, registry) }
    if (action === 'CHECK') {
      verify(task, cwd)
      if (task.state !== 'active') throw Error('Resume the task before editing')
      return taskState(task)
    }
    try {
      if (action === 'RESUME') {
        const skipCompose = values['with-compose'] ? false : values['skip-compose']
        await activate(task, registry, save, skipCompose)
        return task
      }
      if (action === 'CANCEL') {
        if (values['dry-run']) {
          if (!existsSync(task.path)) return { ...taskState(task), dryRun: true }
          verify(task)
          return {
            ...taskState(task),
            dryRun: true,
            dirty: dirty(task.path),
            discard: Boolean(values.discard),
            ignored: git(
              task.path,
              'ls-files',
              '--others',
              '--ignored',
              '--exclude-standard',
              '--directory',
              '-z',
            )
              .split('\0')
              .filter(Boolean),
          }
        }
        if (existsSync(task.path)) {
          verify(task)
          if (inside(task.path, cwd)) throw Error('Run TASK-CANCEL from the source worktree')
          if (!values.discard) requireClean(task.path)
          worktrunk(cwd)
        }
        task.state = 'canceling'
        save()
        await stop(task, 'down')
        if (existsSync(task.path))
          wt(
            cwd,
            'remove',
            '--foreground',
            '--no-hooks',
            '--no-delete-branch',
            ...(values.discard ? ['--force'] : []),
            task.path,
          )
        registry.tasks.splice(registry.tasks.indexOf(task), 1)
        save()
        return { ...taskState(task), state: 'canceled' }
      }
      ensureManaged(task)
      if (action === 'PAUSE') {
        await stop(task)
        if (task.state === 'active') task.state = 'paused'
      } else if (action === 'SYNC') {
        if (task.state === 'merged') throw Error('The task has already been merged')
        requireClean(task.path)
        let revision = baseRef(task.path, task.base)
        if (values.fetch) {
          const remote = probeGit(
            task.path,
            'config',
            '--get',
            `branch.${task.base}.remote`,
          ).stdout?.trim()
          const merge = probeGit(
            task.path,
            'config',
            '--get',
            `branch.${task.base}.merge`,
          ).stdout?.trim()
          if (!remote || !merge)
            throw Error(
              `Base branch ${task.base} has no configured upstream. Configure its upstream or retry TASK-SYNC without --fetch.`,
            )
          git(task.path, 'fetch', '--', remote)
          const upstream = probeGit(
            task.path,
            'rev-parse',
            '--symbolic-full-name',
            `${task.base}@{upstream}`,
          )
          if (upstream.status !== 0 || !upstream.stdout.trim())
            throw Error(
              `Could not resolve the configured upstream for base branch ${task.base} after fetching ${remote}.`,
            )
          revision = upstream.stdout.trim()
        }
        if (task.state === 'finished') task.state = 'paused'
        delete task.finished
        save()
        git(task.path, 'merge', '--no-edit', revision)
      } else if (action === 'FINISH') {
        if (task.state === 'merged') throw Error('The task has already been merged')
        if (mergeInProgress(task.path))
          throw Error('Resolve the in-progress Git operation before finishing')
        const head = ref(task.path)
        if (dirty(task.path) && !values.message?.trim())
          throw Error('Supply --message to commit task changes')
        if (values.all) git(task.path, 'add', '--all')
        if (
          git(task.path, 'diff', '--name-only', '-z') ||
          git(task.path, 'ls-files', '--others', '--exclude-standard', '-z')
        ) {
          throw Error('Review and stage task changes or use --all')
        }
        const tree = git(task.path, 'write-tree')
        const check = config(task.project).check ?? stack(task.path).check
        if (check) await execute(check, task.path, envFor(task))
        verify(task)
        if (
          ref(task.path) !== head ||
          git(task.path, 'write-tree') !== tree ||
          git(task.path, 'diff', '--name-only', '-z') ||
          git(task.path, 'ls-files', '--others', '--exclude-standard', '-z')
        ) {
          throw Error(
            'The worktree changed during validation. Review changes and run TASK-FINISH again.',
          )
        }
        if (tree !== ref(task.path, 'HEAD^{tree}')) {
          if (!values.message?.trim()) throw Error('Supply --message to commit task changes')
          git(task.path, 'commit', '-m', values.message)
        }
        requireClean(task.path)
        if (ref(task.path, 'HEAD^{tree}') !== tree)
          throw Error('A Git hook changed the validated tree')
        await stop(task)
        task.finished = ref(task.path)
        task.state = 'finished'
      } else if (action === 'MERGE') {
        if (task.state !== 'finished' || task.finished !== ref(task.path))
          throw Error('Run TASK-FINISH for this revision first')
        requireClean(task.path)
        const base = baseRef(task.path, task.base)
        const target = worktrees(task.path).find(tree => tree.branch === task.base)?.path
        if (!target || samePath(target, task.path))
          throw Error(`Check out ${task.base} in another worktree first`)
        const validateTarget = () => {
          requireClean(target)
          if (git(target, 'symbolic-ref', 'HEAD') !== base)
            throw Error('The target worktree changed branches')
        }
        validateTarget()
        const before = ref(target)
        if (
          probeGit(task.path, 'merge-base', '--is-ancestor', before, task.finished).status !== 0 &&
          probeGit(task.path, 'merge-base', '--is-ancestor', task.finished, before).status !== 0
        ) {
          throw Error('The base branch advanced. Run TASK-SYNC and TASK-FINISH.')
        }
        if (values['dry-run']) return { ...taskState(task), target, dryRun: true }
        const check = config(task.project).check ?? stack(task.path).check
        if (!check) throw Error('Configure a validation command before merging')
        try {
          await start(task, registry, save)
          await execute(check, task.path, envFor(task))
        } finally {
          await stop(task)
        }
        verify(task)
        requireClean(task.path)
        validateTarget()
        if (ref(task.path) !== task.finished || ref(target) !== before)
          throw Error('A task or target revision changed during validation')
        git(target, 'merge', '--ff-only', task.finished)
        task.state = 'merged'
      }
      delete task.error
      save()
      return {
        ...taskState(task),
        ...(action === 'SYNC' ? { overlaps: overlaps(task, registry) } : {}),
      }
    } catch (error) {
      if (!values['dry-run']) {
        task.error = String(error)
        save()
      }
      throw error
    }
  })
  if (action === 'START' || action === 'RESUME') {
    const task = result as Task
    let editor: 'launch-requested' | 'launch-failed' | undefined
    let editorError: string | undefined
    if (values.open) {
      try {
        launchEditor(task)
        editor = 'launch-requested'
      } catch (error) {
        editor = 'launch-failed'
        editorError = error instanceof Error ? error.message : String(error)
        if (values.session) console.error(`VS Code launch failed. ${editorError}`)
      }
    }
    if (values.session) await taskSession(task, 'open')
    return { ...taskState(task), editor, editorError }
  }
  return result
}

try {
  const result = await main()
  if (result !== undefined) {
    if (json || typeof result === 'string') console.log(json ? JSON.stringify(result) : result)
    else console.dir(result, { depth: null, colors: process.stdout.isTTY, maxArrayLength: null })
  }
} catch (error) {
  if (json)
    console.log(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
  else console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
