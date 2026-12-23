#!/usr/bin/env node
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { compose, composeFiles, prepareCompose } from './compose.mts'
import { startServices, stopServices } from './services.mts'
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
  projectConfigPath,
  releasePorts,
  repo,
  run,
  samePath,
  stack,
  verify,
  windows,
  worktrees,
  worktrunk,
  worktrunkInstallCommand,
  wt,
} from './runtime.mts'
import type { Command, Registry, Task } from './runtime.mts'

const actions = {
  START: {
    flags: ['base', 'open', 'skip-compose', 'owner', 'editor'],
    name: true,
    usage: 'Create an isolated task worktree and optionally set its owner',
  },
  RESUME: {
    flags: ['open', 'skip-compose', 'with-compose', 'editor'],
    name: true,
    usage: 'Restore an existing task',
  },
  LIST: { flags: [], usage: 'List tasks across projects' },
  STATUS: {
    flags: [],
    name: 'optional',
    usage: 'Show task status, resources, and overlapping files',
  },
  ASSIGN: {
    flags: ['owner', 'clear'],
    name: true,
    usage: 'Set or clear a task owner label',
  },
  SYNC: {
    flags: ['fetch'],
    name: true,
    usage: 'Merge the local base or its fetched upstream into a task',
  },
  PAUSE: { flags: [], name: true, usage: 'Stop task services and keep its worktree' },
  FINISH: { flags: ['message', 'all'], name: true, usage: 'Validate and commit task changes' },
  MERGE: {
    flags: ['dry-run', 'keep-worktree', 'purge-data'],
    name: true,
    usage: 'Validate, fast-forward the base branch, and clean up the merged task',
  },
  CANCEL: {
    flags: ['dry-run', 'discard'],
    name: true,
    usage: 'Remove a task worktree and keep its branch',
  },
  CLEANUP: {
    flags: ['dry-run', 'merged', 'keep-data'],
    name: 'optional',
    usage: 'Clean up merged task resources or missing worktree records',
  },
  DOCTOR: { flags: [], usage: 'Diagnose the environment and task registry' },
  UPDATE: {
    flags: ['apply'],
    usage: 'Report or apply an approved Worktrunk installation or update',
  },
  CHECK: {
    flags: [],
    name: true,
    usage: 'Verify the current Git worktree and branch before editing',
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
  owner: { type: 'string' },
  open: { type: 'boolean' },
  'skip-compose': { type: 'boolean' },
  'with-compose': { type: 'boolean' },
  wait: { type: 'boolean' },
  fetch: { type: 'boolean' },
  message: { type: 'string' },
  all: { type: 'boolean' },
  discard: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  'keep-worktree': { type: 'boolean' },
  'purge-data': { type: 'boolean' },
  'keep-data': { type: 'boolean' },
  editor: { type: 'string' },
  merged: { type: 'boolean' },
  apply: { type: 'boolean' },
  clear: { type: 'boolean' },
} as const
const cwd = process.cwd()
const args = process.argv.slice(2)
const json = args
  .slice(0, args.includes('--') ? args.indexOf('--') : args.length)
  .includes('--json')
const valueLabels: Record<string, string> = {
  base: 'branch',
  editor: 'profile',
  message: 'text',
  owner: 'label',
}

function help() {
  return Object.entries(actions)
    .map(([name, action]) => {
      const selector = name === 'CLEANUP' ? 'name-or-id' : 'name'
      const args =
        'name' in action ? (action.name === true ? ` <${selector}>` : ` [${selector}]`) : ''
      const flags = action.flags
        .map(flag => ` [--${flag}${valueLabels[flag] ? ` <${valueLabels[flag]}>` : ''}]`)
        .join('')
      const command = 'command' in action ? ' -- <command> [args...]' : ''
      return `${name.toLowerCase()}${args}${flags}${command}\n  ${action.usage}`
    })
    .join('\n')
}

function requireName(name: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(name)) {
    throw Error('Use a task name with 1–48 lowercase letters, digits, or hyphens')
  }
}

function ownerLabel(value: string) {
  const label = value.trim()
  const hasControl = [...label].some(
    character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
  )
  if (!label || label.length > 80 || hasControl)
    throw Error('Owner labels must contain 1–80 printable characters')
  return label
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
  assertCurrentTaskPath(task)
  return task
}

function taskState(task: Task) {
  return {
    id: task.id,
    name: task.name,
    project: task.project,
    branch: task.branch,
    base: task.base,
    ...(task.owner ? { owner: task.owner } : {}),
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
    throw Error('Retry cancel to complete the interrupted cancellation')
  verify(task)
}

async function stop(task: Task, action: 'stop' | 'down' = 'stop', purgeVolumes = false) {
  await stopServices(task)
  if (!task.skipCompose || action === 'down') await compose(task, action, purgeVolumes)
}

function ignoredFiles(task: Task) {
  if (!existsSync(task.path)) return []
  return git(
    task.path,
    'ls-files',
    '--others',
    '--ignored',
    '--exclude-standard',
    '--directory',
    '-z',
  )
    .split('\0')
    .filter(Boolean)
}

function cleanupTarget(task: Task, trees = worktrees(cwd)) {
  const target = trees.find(tree => tree.branch === task.base && !samePath(tree.path, task.path))
  if (!target) throw Error(`Check out ${task.base} in another worktree first`)
  return target.path
}

function cleanupTargetFor(task: Task) {
  for (const source of [task.source, cwd]) {
    if (!existsSync(source)) continue
    try {
      if (samePath(repo(source).project, task.project))
        return cleanupTarget(task, worktrees(source))
    } catch {
      // Try the next accessible worktree.
    }
  }
  throw Error(`No accessible worktree for the base branch ${task.base}`)
}

function assertMergedCleanup(task: Task, target: string) {
  if (task.state !== 'merged' || !task.finished)
    throw Error(`Task ${task.name} is not a recorded merged task`)
  if (existsSync(task.path)) {
    verify(task)
    requireClean(task.path)
    if (ref(task.path) !== task.finished)
      throw Error(`Task ${task.name} changed after merging. Preserve it with cancel.`)
  }
  const base = baseRef(target, task.base)
  if (probeGit(target, 'merge-base', '--is-ancestor', task.finished, base).status !== 0)
    throw Error(`Task ${task.name} is not fully integrated into ${task.base}`)
  const branch = probeGit(target, 'show-ref', '--verify', '--quiet', `refs/heads/${task.branch}`)
  if (branch.status !== 0 && branch.status !== 1) throw Error(branch.stderr.trim())
  if (branch.status === 0 && ref(target, `refs/heads/${task.branch}`) !== task.finished)
    throw Error(`Task branch ${task.branch} advanced after merging. Preserve it with cancel.`)
}

function cleanupPreview(task: Task, purgeData = false, target?: string) {
  const present = existsSync(task.path)
  let blockedReason: string | undefined
  if (target && task.state === 'merged') {
    try {
      assertMergedCleanup(task, target)
    } catch (error) {
      blockedReason = String(error)
    }
  }
  if (purgeData) {
    try {
      taskDataPath(task)
    } catch (error) {
      blockedReason ??= String(error)
    }
  }
  return {
    ...taskState(task),
    dryRun: true,
    cleaned: false,
    dirty: present ? dirty(task.path) : false,
    cleanup: {
      worktree: present ? 'remove' : 'already-removed',
      branch: 'delete-if-integrated',
      ignoredFiles: ignoredFiles(task),
      taskData: purgeData ? 'purge' : 'retain',
      composeVolumes: purgeData ? 'purge' : 'retain',
      blockedReason,
    },
  }
}

function taskDataPath(task: Task) {
  const tasksRoot = resolve(home, 'tasks')
  const dir = resolve(task.dir)
  if (!samePath(dirname(dir), tasksRoot) || basename(dir) !== task.id)
    throw Error(`Refusing to remove unexpected task data path ${task.dir}`)
  assertCurrentTaskPath(task)
  if (existsSync(dir)) {
    const root = realpathSync.native(tasksRoot)
    const actual = realpathSync.native(dir)
    if (!inside(root, actual) || !samePath(dirname(actual), root) || basename(actual) !== task.id)
      throw Error(`Refusing to remove task data outside ${tasksRoot}`)
  }
  return dir
}

function assertCurrentTaskPath(task: Task) {
  requireName(task.name)
  const expected = join(resolve(task.dir), task.name)
  if (!samePath(task.path, expected))
    throw Error(
      `Task ${task.name} uses an unsupported worktree path ${task.path}. Current task paths end in ${task.name}.`,
    )
}

function removeTaskData(task: Task) {
  rmSync(taskDataPath(task), { recursive: true, force: true })
}

async function cleanupMergedTask(
  task: Task,
  target: string,
  registry: Registry,
  save: () => void,
  purgeData = false,
) {
  if (inside(task.path, cwd))
    throw Error(`Run task cleanup from the source worktree, outside ${task.path}`)
  assertMergedCleanup(task, target)
  if (purgeData) taskDataPath(task)
  const ignored = ignoredFiles(task)
  await stop(task, 'down', purgeData)
  if (existsSync(task.path)) {
    if (inside(task.path, process.cwd())) process.chdir(target)
    wt(
      target,
      'remove',
      '--foreground',
      '--no-hooks',
      '--no-delete-branch',
      ...(ignored.length ? ['--force'] : []),
      task.path,
    )
  }
  const branch = probeGit(target, 'show-ref', '--verify', '--quiet', `refs/heads/${task.branch}`)
  if (branch.status === 0) git(target, 'branch', '-d', task.branch)
  else if (branch.status !== 1) throw Error(branch.stderr.trim())
  if (purgeData) removeTaskData(task)
  else {
    registry.retained ??= []
    registry.retained.push(task)
  }
  delete task.error
  registry.tasks.splice(registry.tasks.indexOf(task), 1)
  save()
  releasePorts(task.id)
  return {
    worktreeRemoved: true,
    branchDeleted: true,
    ignoredFilesRemoved: ignored,
    taskDataPurged: purgeData,
    taskDataRetained: !purgeData,
    composeVolumesPurged: purgeData,
  }
}

async function cleanupRetainedTask(
  task: Task,
  registry: Registry,
  save: () => void,
  purgeData: boolean,
) {
  if (!purgeData)
    return {
      worktreeRemoved: true,
      branchDeleted: true,
      taskDataPurged: false,
      taskDataRetained: true,
      composeVolumesPurged: false,
    }
  taskDataPath(task)
  await stop(task, 'down', true)
  removeTaskData(task)
  registry.retained = (registry.retained ?? []).filter(retained => retained.id !== task.id)
  save()
  releasePorts(task.id)
  return {
    worktreeRemoved: true,
    branchDeleted: true,
    taskDataPurged: true,
    taskDataRetained: false,
    composeVolumesPurged: true,
  }
}

function cleanupSelection(registry: Registry, key: string) {
  const { project } = repo(cwd)
  const candidates = [...registry.tasks, ...(registry.retained ?? [])].filter(
    task => samePath(task.project, project) && (task.name === key || task.id === key),
  )
  if (candidates.length > 1)
    throw Error(
      `Task selector ${key} is ambiguous. Retry with one of these task IDs: ${candidates.map(task => task.id).join(', ')}`,
    )
  if (!candidates.length) throw Error(`Task ${key} was not found in this repository`)
  const task = candidates[0]
  assertCurrentTaskPath(task)
  return task
}

async function start(task: Task, registry: Registry, save: () => void) {
  const cfg = config(task.project)
  const allocate = portAllocator(registry, task.id, cfg.portRange)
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
    const branchWorktree = worktrees(source).find(tree => tree.branch === task.branch)
    if (branchWorktree && !samePath(branchWorktree.path, task.path))
      throw Error(
        `Task branch ${task.branch} is already checked out at ${branchWorktree.path}. Choose a different task name or resume its registered task.`,
      )
    const base = baseRef(source, task.base)
    const branch = probeGit(source, 'show-ref', '--verify', '--quiet', `refs/heads/${task.branch}`)
    if (branch.status === 0)
      throw Error(
        `Task branch ${task.branch} already exists. Choose a different task name or resume its registered task.`,
      )
    if (branch.status !== 1) throw Error(branch.stderr.trim())
    try {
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
    } catch (error) {
      const competingWorktree = worktrees(source).find(tree => tree.branch === task.branch)
      if (competingWorktree)
        throw Error(
          `Task branch ${task.branch} is already checked out at ${competingWorktree.path}. Choose a different task name or resume its registered task.`,
        )
      const competingBranch = probeGit(
        source,
        'show-ref',
        '--verify',
        '--quiet',
        `refs/heads/${task.branch}`,
      )
      if (competingBranch.status === 0)
        throw Error(
          `Task branch ${task.branch} already exists. Choose a different task name or resume its registered task.`,
        )
      throw error
    }
  }
  verify(task)
  wt(task.path, 'step', 'copy-ignored', '--to', task.branch, '--require-include')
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

const builtinEditors: Record<string, Command> = {
  vscode: [windows ? 'code.cmd' : 'code', '--new-window', '{path}'],
  'vscode-insiders': [windows ? 'code-insiders.cmd' : 'code-insiders', '--new-window', '{path}'],
  vscodium: [windows ? 'codium.cmd' : 'codium', '--new-window', '{path}'],
  cursor: [windows ? 'cursor.cmd' : 'cursor', '-n', '--classic', '{path}'],
  zed: [windows ? 'zed.exe' : 'zed', '--new', '{path}'],
}

function resolveEditor(profile: string | undefined, custom?: Record<string, Command>) {
  if (!profile)
    throw Error(
      'The current editor is unknown. Ask the developer which editor to open, then pass --editor <profile> or set PARALLEL_WORKSPACE_EDITOR.',
    )
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(profile))
    throw Error('Editor profile names must use lowercase letters, digits, or hyphens')
  const command = custom?.[profile] ?? builtinEditors[profile]
  if (!command) {
    const available = [...new Set([...Object.keys(builtinEditors), ...Object.keys(custom ?? {})])]
    throw Error(
      `Editor profile ${profile} is unsupported or unconfigured. Ask the developer which launcher to use. Available profiles: ${available.join(', ')}.`,
    )
  }
  const executable = command[0]
  const found = /[\\/]/.test(executable)
    ? existsSync(resolve(cwd, executable))
    : capture(windows ? 'where.exe' : 'which', [executable], cwd).status === 0
  if (!found)
    throw Error(
      `Editor profile ${profile} uses unavailable command ${executable}. Ask the developer how to open the task.`,
    )
  return command
}

function launchEditor(task: Task, profile: Command) {
  const [command, ...args] = profile.map(argument =>
    argument === '{path}' ? task.path : argument,
  ) as Command
  run(command, args, task.path, envFor(task))
}

type CoreTools = { node: string; git: string | null; worktrunk: string | null }

function coreToolReport(): CoreTools {
  let worktrunkVersion: string | null = null
  try {
    worktrunkVersion = run(worktrunk(cwd), ['--version'], cwd)
  } catch {
    /* The requirement report records missing Worktrunk. */
  }
  const version = (file: string, ...args: string[]) => {
    const result = capture(file, args, cwd)
    return result.status === 0 ? result.stdout.trim() : null
  }
  return {
    node: process.version,
    git: version('git', '--version'),
    worktrunk: worktrunkVersion,
  }
}

function versionParts(value: string) {
  const match = /(?:^|[^\d])v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(value)
  if (!match) return undefined
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] !== undefined,
  }
}

function meetsMinimum(current: string | null, minimum: string) {
  if (!current) return false
  const actual = versionParts(current)
  const required = versionParts(minimum)
  if (!actual || !required) return false
  for (let index = 0; index < required.numbers.length; index++) {
    if (actual.numbers[index] !== required.numbers[index])
      return actual.numbers[index] > required.numbers[index]
  }
  return !actual.prerelease
}

function coreRequirementChecks(tools: CoreTools) {
  const minimums = [
    { name: 'Node.js', key: 'node', minimum: '24.0.0' },
    { name: 'Git', key: 'git', minimum: '2.43.0' },
    { name: 'Worktrunk', key: 'worktrunk', minimum: '0.85.1' },
  ] as const
  return minimums.map(({ name, key, minimum }) => ({
    name,
    minimum,
    current: tools[key],
    satisfied: meetsMinimum(tools[key], minimum),
  }))
}

function assertCoreRequirements() {
  const tools = coreToolReport()
  const failed = coreRequirementChecks(tools).filter(requirement => !requirement.satisfied)
  if (!failed.length) return
  const details = failed
    .map(
      ({ name, minimum, current }) =>
        `${name} requires ${minimum}+ (found ${current ?? 'not found'})`,
    )
    .join('; ')
  const missingWorktrunk = failed.some(requirement => requirement.name === 'Worktrunk')
  const installHint = missingWorktrunk
    ? ` Install or update Worktrunk with \`${worktrunkInstallCommand(cwd, Boolean(tools.worktrunk)).join(' ')}\` or set PARALLEL_WORKSPACE_WT.`
    : ''
  throw Error(
    `Core requirements are not met: ${details}.${installHint} Run doctor for full details.`,
  )
}

function toolReport() {
  const core = coreToolReport()
  const version = (file: string, ...args: string[]) => {
    const result = capture(file, args, cwd)
    return result.status === 0 ? result.stdout.trim() : null
  }
  return {
    platform: process.platform,
    ...core,
    editorProfile: process.env.PARALLEL_WORKSPACE_EDITOR ?? null,
    supportedEditorProfiles: Object.keys(builtinEditors),
    compose: version('docker', 'compose', 'version'),
    dockerEngine: version('docker', 'info', '--format', '{{.ServerVersion}}'),
  }
}

function diagnoseProject() {
  if (probeGit(cwd, 'rev-parse', '--is-inside-work-tree').stdout?.trim() !== 'true') return
  const current = repo(cwd)
  const file = projectConfigPath(current.project)
  try {
    return {
      file,
      detected: stack(current.path),
      compose: composeFiles(current.path),
      config: config(current.project),
    }
  } catch (error) {
    return { file, error: error instanceof Error ? error.message : String(error) }
  }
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
    const ports =
      task.state === 'merged'
        ? []
        : [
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
  const action = (Object.keys(actions) as Action[]).find(
    candidate => candidate.toLowerCase() === raw,
  )
  if (!action) throw Error('Unknown command. Run with --help for the command list.')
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
  const owner = values.owner === undefined ? undefined : ownerLabel(values.owner)
  if (action === 'ASSIGN' && Boolean(values.clear) === (owner !== undefined))
    throw Error('Use assign <name> --owner <label> or assign <name> --clear')
  if (values['skip-compose'] && values['with-compose'])
    throw Error('Choose either --skip-compose or --with-compose')
  if (action === 'MERGE' && values['keep-worktree'] && values['purge-data'])
    throw Error('Choose either --keep-worktree or --purge-data')
  if (
    action === 'CLEANUP' &&
    ((values.merged && name) || (values['keep-data'] && !name && !values.merged))
  ) {
    throw Error('Use cleanup <name-or-id> or cleanup --merged; --keep-data needs a selector')
  }

  const openEditor = Boolean(values.open || values.editor !== undefined)
  let editorProfile: string | undefined
  let editorCommand: Command | undefined
  if (action === 'START' || action === 'RESUME') assertCoreRequirements()
  if (openEditor) {
    editorProfile =
      typeof values.editor === 'string' ? values.editor : process.env.PARALLEL_WORKSPACE_EDITOR
    editorCommand = resolveEditor(editorProfile, config(repo(cwd).project).editorProfiles)
  }

  if (action === 'RUN' || action === 'BROWSER') {
    const task = await locked(async registry => {
      const task = select(registry, name)
      verify(task, cwd)
      if (task.state !== 'active') throw Error('Resume the task before running commands')
      return task
    })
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
    if (action === 'UPDATE' || action === 'DOCTOR') {
      let tools = toolReport()
      let requirements = coreRequirementChecks(tools)
      const missingOrOldWorktrunk = requirements.some(
        requirement => requirement.name === 'Worktrunk' && !requirement.satisfied,
      )
      const worktrunkCommand =
        missingOrOldWorktrunk || action === 'UPDATE'
          ? worktrunkInstallCommand(cwd, Boolean(tools.worktrunk))
          : undefined
      if (worktrunkCommand && action === 'UPDATE' && values.apply) {
        await execute(worktrunkCommand, cwd)
        tools = toolReport()
        requirements = coreRequirementChecks(tools)
      }
      const report = { home, tools, requirements, worktrunkCommand }
      if (action !== 'DOCTOR') return report
      return { ...report, project: diagnoseProject(), tasks: await diagnose(registry) }
    }
    if (action === 'CLEANUP') {
      const purgeData = !values['keep-data']
      if (name) {
        const task = cleanupSelection(registry, name)
        const active = registry.tasks.includes(task)
        if (!active) {
          if (values['dry-run']) return cleanupPreview(task, purgeData)
          const cleanup = await cleanupRetainedTask(task, registry, save, purgeData)
          return { ...taskState(task), cleaned: true, cleanup }
        }
        if (task.state !== 'merged')
          throw Error(`cleanup only removes merged tasks. Use cancel for ${task.state} tasks.`)
        const target = cleanupTarget(task)
        if (values['dry-run']) return cleanupPreview(task, purgeData, target)
        const cleanup = await cleanupMergedTask(task, target, registry, save, purgeData)
        return { ...taskState(task), cleaned: true, cleanup }
      }
      if (values.merged) {
        const current = repo(cwd)
        const activeTasks = registry.tasks.filter(
          task => samePath(task.project, current.project) && task.state === 'merged',
        )
        const retainedTasks = (registry.retained ?? []).filter(
          task => samePath(task.project, current.project) && task.state === 'merged',
        )
        if (activeTasks.some(task => inside(task.path, cwd)))
          throw Error('Run cleanup --merged from the source worktree')
        const results = []
        for (const task of [...activeTasks, ...retainedTasks]) {
          try {
            assertCurrentTaskPath(task)
            if (values['dry-run'])
              results.push(
                cleanupPreview(
                  task,
                  purgeData,
                  registry.tasks.includes(task) ? cleanupTarget(task) : undefined,
                ),
              )
            else {
              const cleanup = registry.tasks.includes(task)
                ? await cleanupMergedTask(task, cleanupTarget(task), registry, save, purgeData)
                : await cleanupRetainedTask(task, registry, save, purgeData)
              results.push({ ...taskState(task), cleaned: true, cleanup })
            }
          } catch (error) {
            results.push({ ...taskState(task), error: String(error), cleaned: false })
          }
        }
        return results
      }
      const candidates = registry.tasks.filter(
        task => !existsSync(task.path) && existsSync(task.project),
      )
      const results = []
      for (const task of candidates) {
        try {
          if (values['dry-run']) {
            results.push(
              task.state === 'merged'
                ? cleanupPreview(task, false, cleanupTargetFor(task))
                : { ...taskState(task), dryRun: true, cleaned: false },
            )
            continue
          }
          if (task.state === 'merged') {
            const target = cleanupTargetFor(task)
            const cleanup = await cleanupMergedTask(task, target, registry, save)
            results.push({ ...taskState(task), cleaned: true, cleanup })
            continue
          }
          await stop(task, 'down')
          registry.tasks.splice(registry.tasks.indexOf(task), 1)
          save()
          releasePorts(task.id)
          results.push({ ...taskState(task), cleaned: true })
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
    if (action === 'START') {
      const current = repo(cwd)
      const existing = registry.tasks.find(
        task => samePath(task.project, current.project) && task.name === name,
      )
      if (existing) {
        assertCurrentTaskPath(existing)
        throw Error(`Task ${name} already exists. Use resume.`)
      }
      const source = worktrees(current.path)[0]?.path ?? current.path
      const cfg = config(current.project)
      const base = values.base ?? cfg.base ?? git(source, 'symbolic-ref', '--short', 'HEAD')
      baseRef(source, base)
      const branch = `task/${name}`
      const existingBranch = probeGit(
        source,
        'show-ref',
        '--verify',
        '--quiet',
        `refs/heads/${branch}`,
      )
      if (existingBranch.status === 0)
        throw Error(
          `Task branch ${branch} already exists. Choose a different task name or resolve the existing branch before starting.`,
        )
      if (existingBranch.status !== 1) throw Error(existingBranch.stderr.trim())
      worktrunk(source)
      const id = randomUUID().replaceAll('-', '')
      const dir = join(home, 'tasks', id)
      const path = join(dir, name)
      if (inside(source, path))
        throw Error('The registry directory must be outside the project worktree')
      const task: Task = {
        id,
        name,
        project: current.project,
        source,
        path,
        branch,
        base,
        dir,
        owner,
        ports: {},
        state: 'starting',
        skipCompose: values['skip-compose'],
      }
      registry.tasks.push(task)
      save()
      const dynamic = new Set(
        (cfg.services ?? []).flatMap(service =>
          !Array.isArray(service) && service.mode === 'dynamic' ? [service.port] : [],
        ),
      )
      try {
        const allocate = portAllocator(registry, task.id, cfg.portRange)
        for (const port of new Set(cfg.ports ?? ['PORT'])) {
          if (dynamic.has(port)) continue
          task.ports[port] = await allocate()
          save()
        }
        await activate(task, registry, save)
      } catch (error) {
        if (!existsSync(task.path)) registry.tasks.splice(registry.tasks.indexOf(task), 1)
        else task.error = String(error)
        save()
        if (!existsSync(task.path)) releasePorts(task.id)
        throw error
      }
      return task
    }

    if (action === 'ASSIGN') {
      const task = select(registry, name)
      if (values.clear) delete task.owner
      else if (owner) task.owner = owner
      else throw Error('Use assign <name> --owner <label> or assign <name> --clear')
      save()
      return taskState(task)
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
          if (inside(task.path, cwd)) throw Error('Run cancel from the source worktree')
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
        releasePorts(task.id)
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
              `Base branch ${task.base} has no configured upstream. Configure its upstream or retry sync without --fetch.`,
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
            'The worktree changed during validation. Review changes and run finish again.',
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
          throw Error('Run finish for this revision first')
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
          throw Error('The base branch advanced. Run sync and finish.')
        }
        if (values['dry-run']) {
          let cleanupBlockedReason: string | undefined
          if (values['purge-data']) {
            try {
              taskDataPath(task)
            } catch (error) {
              cleanupBlockedReason = String(error)
            }
          }
          return {
            ...taskState(task),
            target,
            dryRun: true,
            cleanup: {
              worktree: values['keep-worktree'] ? 'keep' : 'remove',
              branch: values['keep-worktree'] ? 'keep' : 'delete-after-merge',
              ignoredFiles: values['keep-worktree'] ? [] : ignoredFiles(task),
              taskData: values['purge-data'] ? 'purge' : 'retain',
              composeVolumes: values['purge-data'] ? 'purge' : 'retain',
              ports: 'release-after-merge',
              blockedReason: cleanupBlockedReason,
            },
          }
        }
        if (!values['keep-worktree'] && inside(task.path, cwd))
          throw Error(
            'Run merge from the source worktree for automatic cleanup, or pass --keep-worktree',
          )
        if (values['purge-data']) taskDataPath(task)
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
        const alreadyIntegrated =
          probeGit(target, 'merge-base', '--is-ancestor', task.finished, before).status === 0
        if (!alreadyIntegrated) {
          // Keep the validated commit and leave lifecycle cleanup to this runner.
          wt(
            task.path,
            'merge',
            task.base,
            '--branch',
            task.branch,
            '--no-commit',
            '--no-rebase',
            '--no-remove',
            '--no-hooks',
          )
        }
        validateTarget()
        const mergedHead = ref(target)
        if (
          ref(task.path) !== task.finished ||
          probeGit(target, 'merge-base', '--is-ancestor', task.finished, mergedHead).status !== 0
        ) {
          throw Error('Worktrunk did not fast-forward the target to the validated task revision')
        }
        task.state = 'merged'
        delete task.error
        save()
        releasePorts(task.id)
        if (values['keep-worktree'])
          return {
            ...taskState(task),
            cleanup: { worktreeRetained: true, branchRetained: true, portsReleased: true },
          }
        try {
          const cleanup = await cleanupMergedTask(
            task,
            target,
            registry,
            save,
            Boolean(values['purge-data']),
          )
          return { ...taskState(task), cleanup }
        } catch (error) {
          throw Error(
            `Merge completed, but task cleanup failed: ${String(error)}. Retry with cleanup ${task.name}.`,
          )
        }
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
    if (openEditor && editorCommand) {
      try {
        launchEditor(task, editorCommand)
        editor = 'launch-requested'
      } catch (error) {
        editor = 'launch-failed'
        editorError = error instanceof Error ? error.message : String(error)
      }
    }
    return { ...taskState(task), editor, editorProfile, editorError }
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
