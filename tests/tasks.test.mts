import assert from 'node:assert/strict'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { createServer as httpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { portAvailable, run, worktrunk } from '../scripts/runtime.mts'

const cli = fileURLToPath(new URL('../scripts/tasks.mts', import.meta.url))
const exec = promisify(execFile)
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const wtAvailable = (() => {
  try {
    worktrunk(process.cwd())
    return true
  } catch {
    return false
  }
})()
if (process.env.PARALLEL_WORKSPACE_REQUIRE_WT)
  assert.ok(wtAvailable, 'CI requires the real Worktrunk executable')

test('help lists lowercase commands and identifies cleanup selectors as names or IDs', () => {
  const output = execFileSync(process.execPath, [cli, '--help'], { encoding: 'utf8' })
  assert.match(output, /cleanup \[name-or-id\]/)
  assert.match(output, /^start <name>/m)

  const uppercase = spawnSync(process.execPath, [cli, 'LIST', '--json'], { encoding: 'utf8' })
  assert.equal(uppercase.status, 1)
  assert.match(uppercase.stdout, /Unknown command/)
})

type Result = {
  name: string
  state: string
  path: string
  branch: string
  data: string
  ports: Record<string, number>
  browserProfile: string
  revision?: string
  error?: string
  editor?: string
  editorProfile?: string
  editorError?: string
  composeSkipped?: boolean
  overlaps?: { task: string; files: string[] }[]
  compose?: { project: string; ports: Record<string, number> }
  cleaned?: boolean
}

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'parallel workspace test-'))
  const source = join(root, 'project')
  const home = join(root, 'registry')
  mkdirSync(source)
  const env = {
    ...process.env,
    PARALLEL_WORKSPACE_HOME: home,
    PARALLEL_WORKSPACE_PORT_HOME: join(root, 'shared-ports'),
    PARALLEL_WORKSPACE_WT: process.env.PARALLEL_WORKSPACE_WT,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.org',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.org',
  }
  git(source, 'init', '-b', 'main')
  git(source, 'config', 'user.name', 'Test')
  git(source, 'config', 'user.email', 'test@example.org')
  git(source, 'config', 'commit.gpgsign', 'false')
  git(source, 'config', 'core.autocrlf', 'false')
  writeFileSync(join(source, 'shared.txt'), 'base\n')
  writeFileSync(join(source, '.gitignore'), 'node_modules/\n')
  git(source, 'add', '.')
  git(source, 'commit', '-m', 'Initial commit')
  const configure = (value: object) =>
    writeFileSync(join(source, '.git', 'parallel-workspace.json'), JSON.stringify(value))
  const command = async <T = Result,>(
    cwd: string,
    action: string,
    ...args: string[]
  ): Promise<T> => {
    try {
      const { stdout } = await exec(
        process.execPath,
        [cli, action.toLowerCase(), '--json', ...args],
        {
          cwd,
          env,
        },
      )
      return stdout ? (JSON.parse(stdout) as T) : (undefined as T)
    } catch (error) {
      const failed = error as Error & { stdout?: string; stderr?: string }
      const message = failed.stdout?.startsWith('{')
        ? JSON.parse(failed.stdout).error
        : failed.message
      const serviceLog =
        typeof message === 'string'
          ? /^Task services failed to start\. See (.+)$/.exec(message)?.[1]
          : undefined
      const diagnostics =
        serviceLog && existsSync(serviceLog) ? readFileSync(serviceLog, 'utf8') : ''
      throw new Error(
        `${message}${failed.stderr ? `\n${failed.stderr}` : ''}${diagnostics ? `\n${diagnostics}` : ''}`,
      )
    }
  }
  t.after(async () => {
    const tasks = await command<Result[]>(source, 'LIST').catch(() => [])
    for (const task of tasks) await command(source, 'CANCEL', task.name, '--discard')
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  return { source, home, command, configure, env }
}

test('a missing Worktrunk reports the install command before registering a task', async t => {
  const { command, env, home, source } = fixture(t)
  env.PARALLEL_WORKSPACE_WT = join(home, 'missing-worktrunk')
  const doctor = await command<{
    tools: { worktrunk: string | null }
    requirements: { name: string; minimum: string; current: string | null; satisfied: boolean }[]
    worktrunkCommand: string[]
    project: { file: string }
  }>(source, 'DOCTOR')
  assert.equal(doctor.tools.worktrunk, null)
  assert.equal(
    doctor.requirements.find(requirement => requirement.name === 'Node.js')?.satisfied,
    true,
  )
  assert.equal(doctor.requirements.find(requirement => requirement.name === 'Git')?.satisfied, true)
  assert.equal(
    doctor.requirements.find(requirement => requirement.name === 'Worktrunk')?.minimum,
    '0.85.1',
  )
  assert.equal(
    doctor.requirements.find(requirement => requirement.name === 'Worktrunk')?.satisfied,
    false,
  )
  assert.equal(doctor.worktrunkCommand[1], 'install')
  assert.equal(
    doctor.project.file,
    join(realpathSync.native(join(source, '.git')), 'parallel-workspace.json'),
  )
  const update = await command<{ worktrunkCommand: string[] }>(source, 'UPDATE')
  assert.deepEqual(update.worktrunkCommand, doctor.worktrunkCommand)
  await assert.rejects(command(source, 'START', 'missing-tool'), error => {
    assert.ok(error instanceof Error)
    assert.ok(error.message.includes(doctor.worktrunkCommand.join(' ')))
    return true
  })
  assert.equal(existsSync(join(home, 'registry.json')), false)
  for (const action of ['INIT', 'SETUP']) {
    await assert.rejects(command(source, action), /Unknown command/)
  }
})

test(
  'opening a task requires a supported editor choice before creating task state',
  { skip: !wtAvailable },
  async t => {
    const { command, configure, home, source } = fixture(t)
    await assert.rejects(
      command(source, 'START', 'unknown-editor', '--open'),
      /current editor is unknown/,
    )
    await assert.rejects(
      command(source, 'START', 'unknown-editor', '--editor', 'unsupported-editor'),
      /unsupported or unconfigured/,
    )
    configure({ editorProfiles: { broken: [join(home, 'missing-editor-command'), '{path}'] } })
    await assert.rejects(
      command(source, 'START', 'unknown-editor', '--editor', 'broken'),
      /uses unavailable command/,
    )
    assert.equal(existsSync(join(home, 'registry.json')), false)
  },
)

test(
  'first start initializes the registry and later starts honor local settings',
  { skip: !wtAvailable },
  async t => {
    const { command, home, source, configure } = fixture(t)
    const registry = join(home, 'registry.json')
    const config = join(source, '.git', 'parallel-workspace.json')
    assert.equal(existsSync(registry), false)
    const first = await command(source, 'START', 'first')
    assert.equal(first.state, 'active')
    assert.ok(first.ports.PORT)
    assert.equal(existsSync(registry), true)
    assert.equal(existsSync(config), false)

    git(source, 'branch', 'dev')
    configure({ base: 'dev', compose: false, ports: ['DB_PORT'] })
    const original = readFileSync(config, 'utf8')
    const second = await command<Result & { base: string }>(source, 'START', 'second')
    assert.equal(second.base, 'dev')
    assert.deepEqual(Object.keys(second.ports), ['DB_PORT'])
    const third = await command<Result & { base: string }>(
      source,
      'START',
      'third',
      '--base',
      'main',
    )
    assert.equal(third.base, 'main')
    assert.equal(readFileSync(config, 'utf8'), original)
  },
)

test(
  'a copied skill starts a task and passes its selected editor profile the worktree',
  { skip: !wtAvailable },
  async t => {
    const { source, home, env, configure } = fixture(t)
    mkdirSync(home)
    const packageRoot = join(home, 'installed', 'parallel-workspace')
    mkdirSync(packageRoot, { recursive: true })
    cpSync(dirname(cli), join(packageRoot, 'scripts'), { recursive: true })
    cpSync(join(dirname(cli), '..', 'SKILL.md'), join(packageRoot, 'SKILL.md'))
    cpSync(join(dirname(cli), '..', 'README.md'), join(packageRoot, 'README.md'))
    cpSync(join(dirname(cli), '..', 'references'), join(packageRoot, 'references'), {
      recursive: true,
    })
    let installed = packageRoot
    if (process.env.PARALLEL_WORKSPACE_TEST_SKILLS) {
      run(
        'npm',
        [
          'exec',
          '--yes',
          '--package',
          'skills@1.7.4',
          '--',
          'skills',
          'add',
          packageRoot,
          '--agent',
          'claude-code',
          '--skill',
          'parallel-workspace',
          '--copy',
          '--yes',
        ],
        source,
        {
          ...env,
          DISABLE_TELEMETRY: '1',
        },
      )
      const discovered = [join(source, '.agents', 'skills'), join(source, '.claude', 'skills')]
        .map(root => join(root, 'parallel-workspace'))
        .find(root => existsSync(join(root, 'scripts', 'tasks.mts')))
      assert.ok(discovered, 'Skills CLI should install the skill and its scripts')
      installed = discovered
    }
    for (const companion of [
      'skills/parallel-workspace-task-lifecycle/SKILL.md',
      'upstream/worktrunk/SKILL.md',
      'upstream/worktrunk/reference/troubleshooting.md',
      'upstream/docker-compose-patterns/SKILL.md',
      'upstream/docker-compose-patterns/checks/verification.md',
      'skills/parallel-workspace-service-setup/SKILL.md',
      'skills/parallel-workspace-verification/SKILL.md',
    ]) {
      assert.ok(
        existsSync(join(installed, 'references', companion)),
        `Missing companion: ${companion}`,
      )
    }
    const windows = process.platform === 'win32'
    const bin = join(home, 'editor-bin')
    mkdirSync(bin, { recursive: true })
    const editor = join(bin, windows ? 'test-editor.cmd' : 'test-editor.sh')
    const launchLog = join(home, 'editor-args.txt')
    const editorEnv: NodeJS.ProcessEnv = { ...env, PW_TEST_EDITOR_LOG: launchLog }
    configure({ editorProfiles: { 'test-editor': [editor, '--new-window', '{path}'] } })
    const script = windows
      ? '@echo off\r\n> "%PW_TEST_EDITOR_LOG%" echo %1\r\n>> "%PW_TEST_EDITOR_LOG%" echo %2\r\n'
      : '#!/bin/sh\nprintf "%s\\n" "$@" > "$PW_TEST_EDITOR_LOG"\n'
    writeFileSync(editor, script, { mode: 0o700 })
    const { stdout } = await exec(
      process.execPath,
      [
        join(installed, 'scripts', 'tasks.mts'),
        'start',
        'editor-smoke',
        '--editor',
        'test-editor',
        '--json',
      ],
      { cwd: source, env: editorEnv },
    )
    const task: Result = JSON.parse(stdout)
    assert.equal(task.editor, 'launch-requested')
    assert.equal(task.editorProfile, 'test-editor')
    const argv = readFileSync(launchLog, 'utf8')
      .trim()
      .split(/\r?\n/)
      .map(arg => arg.replace(/^"|"$/g, ''))
    assert.deepEqual(argv, ['--new-window', task.path])
    writeFileSync(
      editor,
      windows
        ? '@echo off\r\n>&2 echo editor failed\r\nexit /b 17\r\n'
        : '#!/bin/sh\necho editor failed >&2\nexit 17\n',
    )
    const failed = await exec(
      process.execPath,
      [
        join(installed, 'scripts', 'tasks.mts'),
        'resume',
        'editor-smoke',
        '--open',
        '--editor',
        'test-editor',
        '--json',
      ],
      { cwd: source, env: editorEnv },
    )
    const failedTask: Result = JSON.parse(failed.stdout)
    assert.equal(failedTask.state, 'active')
    assert.equal(failedTask.editor, 'launch-failed')
    assert.equal(failedTask.editorError, 'editor failed')
  },
)

test(
  'concurrent starts allocate distinct ports and protect the source checkout',
  { skip: !wtAvailable },
  async t => {
    const { source, command, configure } = fixture(t)
    const portRange: [number, number] = [41000, 49000]
    let occupiedPort: number | undefined
    for (let port = portRange[0]; port <= portRange[1]; port++) {
      if (await portAvailable(port)) {
        occupiedPort = port
        break
      }
    }
    assert.ok(occupiedPort, 'expected an available port in the configured range')
    const occupied = createServer()
    await new Promise<void>((success, failure) => {
      occupied.once('error', failure)
      occupied.listen(occupiedPort, '0.0.0.0', success)
    })
    t.after(() => occupied.close())
    configure({ portRange })
    const [first, second] = await Promise.all([
      command(source, 'START', 'one'),
      command(source, 'START', 'two'),
    ])
    assert.notEqual(first.ports.PORT, occupiedPort)
    assert.notEqual(second.ports.PORT, occupiedPort)
    assert.notEqual(first.ports.PORT, second.ports.PORT)
    assert.notEqual(first.browserProfile, second.browserProfile)
    assert.equal(git(source, 'branch', '--show-current'), 'main')
    await assert.rejects(command(source, 'CHECK', 'one'), /Expected task/)
    await assert.rejects(command(second.path, 'CHECK', 'one'), /Expected task/)
    await command(first.path, 'CHECK', 'one')
    writeFileSync(join(first.path, 'shared.txt'), 'task one\n')
    writeFileSync(join(second.path, 'shared.txt'), 'task two\n')
    const status = await command(first.path, 'STATUS')
    assert.deepEqual(status.overlaps, [{ task: 'two', files: ['shared.txt'] }])
    assert.equal(readFileSync(join(source, 'shared.txt'), 'utf8').trim(), 'base')
    await assert.rejects(command(source, 'CANCEL', 'one'), /Commit or resolve/)
    await command(source, 'CANCEL', 'one', '--discard', '--dry-run')
    assert.ok(existsSync(first.path))
    await command(source, 'CANCEL', 'one', '--discard')
    assert.ok(!existsSync(first.path))
    assert.equal(git(source, 'branch', '--list', first.branch), first.branch)
  },
)

test(
  'separate task registries coordinate machine-wide port reservations',
  { skip: !wtAvailable },
  async t => {
    const { source, home, command, configure, env } = fixture(t)
    let firstPort: number | undefined
    for (let port = 41000; port < 49000; port++) {
      if ((await portAvailable(port)) && (await portAvailable(port + 1))) {
        firstPort = port
        break
      }
    }
    assert.ok(firstPort, 'expected two available ports in the configured range')
    configure({ portRange: [firstPort, firstPort + 1] })
    const otherHome = join(home, 'another-registry')
    const otherEnv = { ...env, PARALLEL_WORKSPACE_HOME: otherHome }
    const other = async (action: string, name: string) => {
      const { stdout } = await exec(process.execPath, [cli, action.toLowerCase(), name, '--json'], {
        cwd: source,
        env: otherEnv,
      })
      return JSON.parse(stdout) as Result
    }
    t.after(async () => {
      await other('CANCEL', 'two').catch(() => undefined)
      await other('CANCEL', 'three').catch(() => undefined)
    })
    const [first, second] = await Promise.all([
      command(source, 'START', 'one'),
      other('START', 'two'),
    ])
    assert.deepEqual(
      [first.ports.PORT, second.ports.PORT].sort((a, b) => a - b),
      [firstPort, firstPort + 1],
    )
    await command(source, 'CANCEL', 'one')
    const third = await other('START', 'three')
    assert.equal(third.ports.PORT, first.ports.PORT)
    await other('CANCEL', 'two')
    await other('CANCEL', 'three')
  },
)

test(
  'installs, finishes, validates, fast-forwards, and cleans the merged task',
  { skip: !wtAvailable },
  async t => {
    const { source, command, configure } = fixture(t)
    const pkg = { name: 'fixture', version: '1.0.0', scripts: { test: 'node validate.mjs' } }
    writeFileSync(join(source, 'package.json'), JSON.stringify(pkg))
    writeFileSync(
      join(source, 'package-lock.json'),
      JSON.stringify({
        name: pkg.name,
        version: pkg.version,
        lockfileVersion: 3,
        packages: { '': { name: pkg.name, version: pkg.version } },
      }),
    )
    writeFileSync(join(source, 'validate.mjs'), 'if (!process.env.PORT) process.exit(2)')
    git(source, 'add', '.')
    git(source, 'commit', '-m', 'Add npm project')
    const task = await command(source, 'START', 'feature')
    writeFileSync(join(task.path, 'shared.txt'), 'feature\n')
    const finished = await command(task.path, 'FINISH', 'feature', '--all', '--message', 'Feature')
    assert.equal(finished.state, 'finished')
    assert.equal(readFileSync(join(source, 'shared.txt'), 'utf8').trim(), 'base')
    await command(source, 'MERGE', 'feature', '--dry-run')
    configure({ check: ['node', '-e', 'process.exit(1)'] })
    await assert.rejects(command(source, 'MERGE', 'feature'), /exited with 1/)
    assert.equal(readFileSync(join(source, 'shared.txt'), 'utf8').trim(), 'base')
    configure({})
    const merged = await command(source, 'MERGE', 'feature')
    assert.equal(merged.state, 'merged')
    assert.ok(!existsSync(task.path))
    assert.equal(git(source, 'branch', '--list', task.branch), '')
    assert.equal((await command<Result[]>(source, 'LIST')).length, 0)
    assert.equal(git(source, 'rev-parse', 'HEAD'), merged.revision)
    assert.ok(existsSync(task.data))
    const preview = await command<{ cleanup: { taskData: string; composeVolumes: string } }>(
      source,
      'CLEANUP',
      task.name,
      '--dry-run',
    )
    assert.equal(preview.cleanup.taskData, 'purge')
    assert.equal(preview.cleanup.composeVolumes, 'purge')
    const cleanup = await command<{ cleanup: { taskDataPurged: boolean } }>(
      source,
      'CLEANUP',
      task.name,
    )
    assert.equal(cleanup.cleanup.taskDataPurged, true)
    assert.ok(!existsSync(task.data))
  },
)

test(
  'kept merged tasks can be previewed and removed in project cleanup',
  { skip: !wtAvailable },
  async t => {
    const { source, command, configure } = fixture(t)
    configure({ check: ['node', '-e', ''] })
    const task = await command(source, 'START', 'feature')
    writeFileSync(join(task.path, 'shared.txt'), 'feature\n')
    await command(task.path, 'FINISH', task.name, '--all', '--message', 'Feature')
    const merged = await command(source, 'MERGE', task.name, '--keep-worktree')
    assert.equal(merged.state, 'merged')
    assert.ok(existsSync(task.path))
    assert.ok(git(source, 'branch', '--list', task.branch).trim().endsWith(task.branch))
    const preview = await command<
      Array<{
        cleaned: boolean
        cleanup: { worktree: string; taskData: string; composeVolumes: string }
      }>
    >(source, 'CLEANUP', '--merged', '--dry-run')
    assert.equal(preview.length, 1)
    assert.equal(preview[0].cleaned, false)
    assert.equal(preview[0].cleanup.worktree, 'remove')
    assert.equal(preview[0].cleanup.taskData, 'purge')
    assert.equal(preview[0].cleanup.composeVolumes, 'purge')
    const cleanup = await command<
      Array<{ cleaned: boolean; cleanup: { taskDataRetained: boolean } }>
    >(source, 'CLEANUP', '--merged', '--keep-data')
    assert.equal(cleanup.length, 1)
    assert.equal(cleanup[0].cleaned, true)
    assert.equal(cleanup[0].cleanup.taskDataRetained, true)
    assert.ok(!existsSync(task.path))
    assert.equal(git(source, 'branch', '--list', task.branch), '')
    assert.ok(existsSync(task.data))
    const dataCleanup = await command<
      Array<{ cleaned: boolean; cleanup: { taskDataPurged: boolean } }>
    >(source, 'CLEANUP', '--merged')
    assert.equal(dataCleanup.length, 1)
    assert.equal(dataCleanup[0].cleaned, true)
    assert.equal(dataCleanup[0].cleanup.taskDataPurged, true)
    assert.ok(!existsSync(task.data))
  },
)

test(
  'sync reports a merge conflict with the worktree and base preserved',
  { skip: !wtAvailable },
  async t => {
    const { source, command } = fixture(t)
    const task = await command(source, 'START', 'feature')
    writeFileSync(join(task.path, 'shared.txt'), 'feature\n')
    git(task.path, 'commit', '-am', 'Feature')
    writeFileSync(join(source, 'shared.txt'), 'base update\n')
    git(source, 'commit', '-am', 'Base update')
    await assert.rejects(command(source, 'SYNC', 'feature'), /CONFLICT/)
    assert.match(git(task.path, 'status', '--porcelain'), /^UU shared.txt/)
    assert.equal(readFileSync(join(source, 'shared.txt'), 'utf8').trim(), 'base update')
  },
)

test(
  'sync fetches the configured upstream and reports when it was unset',
  { skip: !wtAvailable },
  async t => {
    const { source, home, command } = fixture(t)
    const remote = join(home, 'upstream.git')
    const publisher = join(home, 'publisher')
    mkdirSync(home)
    git(source, 'init', '--bare', '-b', 'main', remote)
    git(source, 'remote', 'add', 'fixture', remote)
    git(source, 'push', '--set-upstream', 'fixture', 'main')
    const before = git(source, 'rev-parse', 'HEAD')
    const task = await command(source, 'START', 'upstream')
    git(source, 'clone', remote, publisher)
    writeFileSync(join(publisher, 'shared.txt'), 'from upstream\n')
    git(
      publisher,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.org',
      'commit',
      '-am',
      'Upstream change',
    )
    git(publisher, 'push')
    await command(source, 'SYNC', task.name, '--fetch')
    const upstream = git(publisher, 'rev-parse', 'HEAD')
    assert.equal(git(task.path, 'rev-parse', 'HEAD'), upstream)
    git(source, 'branch', '--unset-upstream', 'main')
    await assert.rejects(
      command(source, 'SYNC', task.name, '--fetch'),
      /Base branch main has no configured upstream/,
    )
    assert.equal((await command(source, 'STATUS', task.name)).state, 'active')
    assert.equal(git(task.path, 'rev-parse', 'HEAD'), upstream)
    assert.equal(git(source, 'rev-parse', 'HEAD'), before)
  },
)

test(
  'a failed bootstrap can resume and orphan cleanup releases only missing worktrees',
  { skip: !wtAvailable },
  async t => {
    const { source, command, configure } = fixture(t)
    configure({ install: ['node', '-e', 'process.exit(3)'] })
    await assert.rejects(command(source, 'START', 'interrupted'), /exited with 3/)
    const [interrupted] = await command<Result[]>(source, 'LIST')
    assert.equal(interrupted.state, 'starting')
    assert.ok(interrupted.error)
    assert.match(interrupted.error, /exited with 3/)
    configure({ install: false })
    const restored = await command(source, 'RESUME', 'interrupted')
    assert.equal(restored.path, interrupted.path)
    assert.deepEqual(restored.ports, interrupted.ports)
    const unrelated = await command(source, 'START', 'other')
    git(source, 'worktree', 'remove', restored.path)
    assert.equal((await command<Result[]>(source, 'CLEANUP', '--dry-run'))[0].cleaned, false)
    assert.equal((await command<Result[]>(source, 'CLEANUP'))[0].cleaned, true)
    assert.deepEqual(
      (await command<Result[]>(source, 'LIST')).map(task => task.path),
      [unrelated.path],
    )
  },
)

async function waitForPort(port: number, running: boolean) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const actual = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(600) })
      .then(response => response.text())
      .then(
        () => true,
        () => false,
      )
    if (actual === running) return
    await delay(100)
  }
  assert.fail(`Port ${port} did not become ${running ? 'reachable' : 'unreachable'}`)
}

test(
  'native managed ports use OS allocation, retry collisions, and proxy traffic',
  { skip: !wtAvailable },
  async t => {
    const { source, command, configure, env } = fixture(t)
    writeFileSync(
      join(source, 'server.mjs'),
      [
        'import { createServer } from "node:http"',
        'import { writeFileSync, renameSync } from "node:fs"',
        'const file = process.env.PARALLEL_WORKSPACE_PORT_FILE',
        'const server = createServer((req, res) => res.end(process.env.PARALLEL_WORKSPACE_TASK))',
        'server.listen(Number(process.env.PORT), "127.0.0.1", () => {',
        '  writeFileSync(file + ".tmp", JSON.stringify(server.address().port))',
        '  renameSync(file + ".tmp", file)',
        '})',
      ].join('\n'),
    )
    git(source, 'add', '.')
    git(source, 'commit', '-m', 'Add managed HTTP service')
    const occupied = createServer()
    await new Promise<void>(success => occupied.listen(0, '127.0.0.1', success))
    const address = occupied.address()
    assert.ok(address && typeof address === 'object')
    configure({
      portRange: [address.port, address.port],
      services: [{ command: ['node', 'server.mjs'], port: 'PORT', mode: 'dynamic' }],
    })
    const otherHome = join(env.PARALLEL_WORKSPACE_HOME, 'another-registry')
    const otherEnv = { ...env, PARALLEL_WORKSPACE_HOME: otherHome }
    const other = async (action: string) => {
      const { stdout } = await exec(
        process.execPath,
        [cli, action.toLowerCase(), 'other', '--json'],
        {
          cwd: source,
          env: otherEnv,
        },
      )
      return JSON.parse(stdout) as Result
    }
    try {
      // Neither registry has a free configured port. Both listeners and their
      // supervisors must get their ports directly from the OS.
      const [first, second] = await Promise.allSettled([
        command(source, 'START', 'dynamic'),
        other('START'),
      ])
      if (first.status === 'rejected') throw first.reason
      if (second.status === 'rejected') throw second.reason
      const { value: dynamic } = first
      const { value: independent } = second
      assert.ok(dynamic.ports.PORT > 0)
      assert.notEqual(independent.ports.PORT, dynamic.ports.PORT)
      assert.equal(await (await fetch(`http://127.0.0.1:${dynamic.ports.PORT}`)).text(), 'dynamic')
      assert.equal(
        await (await fetch(`http://127.0.0.1:${independent.ports.PORT}`)).text(),
        'other',
      )
    } finally {
      occupied.close()
      if (existsSync(join(otherHome, 'registry.json'))) {
        const registry = JSON.parse(readFileSync(join(otherHome, 'registry.json'), 'utf8'))
        if (registry.tasks.length) await other('CANCEL')
      }
    }

    configure({ services: [{ command: ['node', 'server.mjs'], port: 'PORT', mode: 'fixed' }] })
    const fixed = await command(source, 'START', 'fixed')
    await command(source, 'PAUSE', 'fixed')
    const competitor = createServer()
    await new Promise<void>((success, failure) => {
      competitor.once('error', failure)
      competitor.listen(fixed.ports.PORT, '127.0.0.1', success)
    })
    try {
      const rebound = await command(source, 'RESUME', 'fixed')
      assert.notEqual(rebound.ports.PORT, fixed.ports.PORT)
      await waitForPort(rebound.ports.PORT, true)
    } finally {
      competitor.close()
    }
    configure({ services: [{ command: ['node', 'server.mjs'], port: 'PORT', mode: 'proxy' }] })
    const proxy = await command(source, 'START', 'proxy')
    assert.equal(await (await fetch(`http://127.0.0.1:${proxy.ports.PORT}`)).text(), 'proxy')
    await command(source, 'PAUSE', 'proxy')
    await waitForPort(proxy.ports.PORT, false)
    const resumed = await command(source, 'RESUME', 'proxy')
    assert.equal(resumed.ports.PORT, proxy.ports.PORT)
  },
)

test(
  'Chromium persists a cookie within one task profile and isolates a second profile',
  {
    skip: !wtAvailable || !process.env.PARALLEL_WORKSPACE_TEST_BROWSER,
  },
  async t => {
    const { source, env, command } = fixture(t)
    const browser = process.env.PARALLEL_WORKSPACE_TEST_BROWSER
    assert.ok(browser)
    const server = httpServer((req, res) => {
      res.setHeader('content-type', 'text/html')
      if (req.url === '/set') res.setHeader('set-cookie', 'workspace=first; Max-Age=86400; Path=/')
      const value = req.headers.cookie?.includes('workspace=first')
        ? 'stored-cookie'
        : 'no-task-cookie'
      res.end(`<!doctype html><p>${value}</p>`)
    })
    await new Promise<void>(success => server.listen(0, '127.0.0.1', success))
    t.after(() => server.close())
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const first = await command(source, 'START', 'cookie-first')
    const second = await command(source, 'START', 'cookie-second')
    const visit = async (task: Result, path: string) => {
      const { stdout } = await exec(
        process.execPath,
        [
          cli,
          'browser',
          task.name,
          '--wait',
          '--',
          browser,
          '--headless=new',
          '--dump-dom',
          '--disable-gpu',
          ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
          `http://127.0.0.1:${address.port}${path}`,
        ],
        { cwd: task.path, env, timeout: 45_000 },
      )
      return stdout
    }
    await visit(first, '/set')
    assert.match(await visit(first, '/read'), /stored-cookie/)
    assert.match(await visit(second, '/read'), /no-task-cookie/)
  },
)

test(
  'pause and resume control only the task’s native services',
  { skip: !wtAvailable },
  async t => {
    const { source, command, configure } = fixture(t)
    writeFileSync(
      join(source, 'server.mjs'),
      "import { createServer } from 'node:http';\n" +
        "createServer((req, res) => res.end(process.env.PARALLEL_WORKSPACE_TASK)).listen(Number(process.env.PORT), '127.0.0.1');\n",
    )
    writeFileSync(
      join(source, 'launcher.mjs'),
      "import { spawn } from 'node:child_process';\n" +
        "const child = spawn(process.execPath, ['server.mjs'], { stdio: 'inherit' });\n" +
        "child.on('exit', code => { process.exitCode = code ?? 1; });\n",
    )
    git(source, 'add', '.')
    git(source, 'commit', '-m', 'Add service')
    configure({ services: [['node', 'launcher.mjs']] })
    const first = await command(source, 'START', 'one')
    const second = await command(source, 'START', 'two')
    await waitForPort(first.ports.PORT, true)
    await waitForPort(second.ports.PORT, true)
    assert.equal((await command(source, 'PAUSE', 'one')).state, 'paused')
    await waitForPort(first.ports.PORT, false)
    await waitForPort(second.ports.PORT, true)
    await command(source, 'RESUME', 'one')
    await waitForPort(first.ports.PORT, true)
  },
)

test(
  'Compose remaps host ports and keeps each task’s persistent volume',
  {
    skip: !wtAvailable || !process.env.PARALLEL_WORKSPACE_TEST_COMPOSE,
  },
  async t => {
    const { source, command, configure } = fixture(t)
    const model =
      'services:\n  web:\n    image: nginx:alpine\n    ports: ["8080:80"]\n' +
      '    volumes: ["data:/usr/share/nginx/html"]\nvolumes:\n  data:\n    name: shared-name\n'
    writeFileSync(join(source, 'compose.yaml'), model)
    const override =
      'services:\n  web:\n    environment:\n      OVERRIDE: "$$fixture"\n      DOUBLE: "$$$$literal"\n'
    writeFileSync(join(source, 'compose.override.yaml'), override)
    git(source, 'add', '.')
    git(source, 'commit', '-m', 'Add Compose stack')
    const volumes = new Set<string>()
    t.after(() => {
      for (const volume of volumes)
        execFileSync('docker', ['volume', 'rm', volume], { stdio: 'pipe' })
    })
    const first = await command(source, 'START', 'one')
    assert.ok(first.compose)
    volumes.add(`${first.compose.project}_data`)
    const second = await command(source, 'START', 'two')
    assert.ok(second.compose)
    volumes.add(`${second.compose.project}_data`)
    const firstPort = first.compose.ports['web:80/tcp']
    const secondPort = second.compose.ports['web:80/tcp']
    assert.notEqual(firstPort, secondPort)
    assert.notEqual(firstPort, 8080)
    await waitForPort(firstPort, true)
    await waitForPort(secondPort, true)
    const inspectEnvironment = () => {
      const container = execFileSync(
        'docker',
        ['ps', '-q', '--filter', `label=com.docker.compose.project=${first.compose?.project}`],
        { encoding: 'utf8' },
      ).trim()
      assert.ok(container)
      assert.equal(
        execFileSync('docker', ['exec', container, 'printenv', 'OVERRIDE', 'DOUBLE'], {
          encoding: 'utf8',
        })
          .trim()
          .split(/\r?\n/)
          .join('\n'),
        '$fixture\n$$literal',
      )
    }
    inspectEnvironment()
    await command(source, 'PAUSE', 'one')
    await waitForPort(firstPort, false)
    await waitForPort(secondPort, true)
    await command(source, 'RESUME', 'one')
    inspectEnvironment()
    await command(source, 'RESUME', 'one')
    inspectEnvironment()
    const running = await command(source, 'STATUS', 'one')
    const currentPort = running.compose?.ports['web:80/tcp']
    assert.ok(currentPort)
    const skipped = await command(source, 'RESUME', 'one', '--skip-compose')
    assert.equal(skipped.composeSkipped, true)
    assert.equal(skipped.compose, undefined)
    await waitForPort(currentPort, false)
    await waitForPort(secondPort, true)
    assert.equal((await command(source, 'RESUME', 'one')).composeSkipped, true)
    const restored = await command(source, 'RESUME', 'one', '--with-compose')
    assert.ok(restored.compose)
    assert.equal(restored.composeSkipped, undefined)
    inspectEnvironment()
    await command(source, 'CANCEL', 'one')
    await command(source, 'CANCEL', 'two')
    assert.equal(readFileSync(join(source, 'compose.yaml'), 'utf8'), model)
    assert.equal(readFileSync(join(source, 'compose.override.yaml'), 'utf8'), override)
    for (const volume of volumes)
      execFileSync('docker', ['volume', 'inspect', volume], { stdio: 'pipe' })

    configure({ check: ['node', '-e', ''] })
    const cleanupTask = await command(source, 'START', 'clean')
    assert.ok(cleanupTask.compose)
    const cleanupVolume = `${cleanupTask.compose.project}_data`
    volumes.add(cleanupVolume)
    writeFileSync(join(cleanupTask.path, 'cleanup.txt'), 'cleanup test\n')
    await command(
      cleanupTask.path,
      'FINISH',
      cleanupTask.name,
      '--all',
      '--message',
      'Cleanup test',
    )
    await command(source, 'MERGE', cleanupTask.name)
    execFileSync('docker', ['volume', 'inspect', cleanupVolume], { stdio: 'pipe' })
    const cleanupPreview = await command<{
      cleanup: { taskData: string; composeVolumes: string }
    }>(source, 'CLEANUP', cleanupTask.name, '--dry-run')
    assert.equal(cleanupPreview.cleanup.taskData, 'purge')
    assert.equal(cleanupPreview.cleanup.composeVolumes, 'purge')
    const cleaned = await command<{ cleanup: { composeVolumesPurged: boolean } }>(
      source,
      'CLEANUP',
      cleanupTask.name,
    )
    assert.equal(cleaned.cleanup.composeVolumesPurged, true)
    assert.throws(() =>
      execFileSync('docker', ['volume', 'inspect', cleanupVolume], { stdio: 'pipe' }),
    )
    volumes.delete(cleanupVolume)

    writeFileSync(
      join(source, 'compose.yaml'),
      model.replace('image:', 'container_name: fixed-web\n    image:'),
    )
    git(source, 'add', 'compose.yaml')
    git(source, 'commit', '-m', 'Set a fixed Compose container name')
    const ui = await command(source, 'START', 'ui', '--skip-compose')
    assert.equal(ui.composeSkipped, true)
    assert.equal(ui.compose, undefined)
    await assert.rejects(command(source, 'START', 'backend'), /sets a fixed container name/)
    assert.equal((await command(source, 'RESUME', 'backend', '--skip-compose')).state, 'active')
  },
)
