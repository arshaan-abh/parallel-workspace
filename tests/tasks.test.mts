import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { worktrunk } from '../scripts/runtime.mts'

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

type Result = {
  name: string
  state: string
  path: string
  branch: string
  data: string
  ports: Record<string, number>
  browserProfile: string
  error?: string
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
      const { stdout } = await exec(process.execPath, [cli, `TASK-${action}`, '--json', ...args], {
        cwd,
        env,
      })
      return stdout ? (JSON.parse(stdout) as T) : (undefined as T)
    } catch (error) {
      const failed = error as Error & { stdout?: string; stderr?: string }
      const message = failed.stdout?.startsWith('{')
        ? JSON.parse(failed.stdout).error
        : failed.message
      throw new Error(message + (failed.stderr ? `\n${failed.stderr}` : ''))
    }
  }
  t.after(async () => {
    const tasks = await command<Result[]>(source, 'LIST').catch(() => [])
    for (const task of tasks) await command(source, 'CANCEL', task.name, '--discard')
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  return { source, home, command, configure }
}

test('initialization and setup are idempotent and preserve local overrides', async t => {
  const { command, home, source, configure } = fixture(t)
  await command(source, 'INIT')
  await command(source, 'INIT')
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'registry.json'), 'utf8')), {
    version: 1,
    tasks: [],
  })
  configure({ compose: false, ports: ['DB_PORT'] })
  await command(source, 'SETUP', '--base', 'main')
  await command(source, 'SETUP')
  assert.deepEqual(
    JSON.parse(readFileSync(join(source, '.git', 'parallel-workspace.json'), 'utf8')),
    { compose: false, ports: ['DB_PORT'], base: 'main' },
  )
})

test(
  'concurrent starts allocate distinct ports and protect the source checkout',
  { skip: !wtAvailable },
  async t => {
    const { source, command, configure } = fixture(t)
    const occupied = createServer()
    await new Promise<void>(done => occupied.listen(0, '0.0.0.0', done))
    t.after(() => occupied.close())
    const address = occupied.address()
    assert.ok(address && typeof address === 'object')
    configure({ portRange: [address.port, Math.min(65535, address.port + 20)] })
    const [first, second] = await Promise.all([
      command(source, 'START', 'one'),
      command(source, 'START', 'two'),
    ])
    assert.notEqual(first.ports.PORT, address.port)
    assert.notEqual(second.ports.PORT, address.port)
    assert.notEqual(first.ports.PORT, second.ports.PORT)
    assert.notEqual(first.browserProfile, second.browserProfile)
    assert.equal(git(source, 'branch', '--show-current'), 'main')
    await assert.rejects(command(source, 'CHECK', 'one'), /Expected task/)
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
  'installs, finishes, validates again and fast-forwards only the tested revision',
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
    assert.equal((await command(source, 'MERGE', 'feature')).state, 'merged')
    assert.equal(git(source, 'rev-parse', 'HEAD'), git(task.path, 'rev-parse', 'HEAD'))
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
    const { source, command } = fixture(t)
    const model =
      'services:\n  web:\n    image: nginx:alpine\n    ports: ["8080:80"]\n' +
      '    volumes: ["data:/usr/share/nginx/html"]\nvolumes:\n  data:\n    name: shared-name\n'
    writeFileSync(join(source, 'compose.yaml'), model)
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
    await command(source, 'PAUSE', 'one')
    await waitForPort(firstPort, false)
    await waitForPort(secondPort, true)
    await command(source, 'CANCEL', 'one')
    await command(source, 'CANCEL', 'two')
    assert.equal(readFileSync(join(source, 'compose.yaml'), 'utf8'), model)
    for (const volume of volumes)
      execFileSync('docker', ['volume', 'inspect', volume], { stdio: 'pipe' })
  },
)
