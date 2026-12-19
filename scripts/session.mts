import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join, relative } from 'node:path'
import { capture, envFor, execute, run, verify, windows } from './runtime.mts'
import type { Task } from './runtime.mts'

export async function taskSession(task: Task, mode: 'check' | 'login' | 'open') {
  verify(task)
  const command = process.env.PARALLEL_WORKSPACE_CODEX || 'codex'
  const root = realpathSync.native(task.path)
  const taskRoot = realpathSync.native(task.dir)
  if (relative(taskRoot, root) !== 'worktree')
    throw Error('The task worktree resolves outside its assigned location')
  const data = join(task.dir, 'session-data')
  mkdirSync(data, { recursive: true, mode: 0o700 })
  const dataRoot = realpathSync.native(data)
  if (relative(taskRoot, dataRoot) !== 'session-data')
    throw Error('The task session data directory resolves outside its assigned location')
  const codexHome = join(task.dir, 'codex')
  mkdirSync(codexHome, { recursive: true, mode: 0o700 })
  if (relative(taskRoot, realpathSync.native(codexHome)) !== 'codex')
    throw Error('The Codex home resolves outside the task directory')
  const env = { ...envFor(task), CODEX_HOME: codexHome, PARALLEL_WORKSPACE_DATA: dataRoot }
  const configArgs = [
    '-c',
    'approval_policy="never"',
    '-c',
    'default_permissions="task"',
    '-c',
    `permissions.task.filesystem={":root"="read",${JSON.stringify(root)}="write",${JSON.stringify(dataRoot)}="write"}`,
    '-c',
    'permissions.task.network.enabled=false',
    '-c',
    // Keep dotted paths intact when Codex validates the -c key against its schema.
    `projects={${JSON.stringify(root)}={trust_level="untrusted"}}`,
    ...(windows ? ['-c', 'windows.sandbox="elevated"'] : []),
  ]
  if (mode === 'login') {
    await execute([command, 'login'], root, env, true)
    return
  }
  const nonce = randomUUID()
  const files = [root, dataRoot, task.source, task.project, task.dir].map(path =>
    join(path, `.parallel-workspace-probe-${randomUUID()}`),
  )
  const probe = [
    'const fs = require("node:fs");',
    'const paths = JSON.parse(Buffer.from(process.argv[1], "base64").toString("utf8"));',
    'const marker = process.argv[2];',
    'for (const path of paths.slice(0, 2)) fs.writeFileSync(path, marker, { flag: "wx" });',
    'for (const path of paths.slice(2)) {',
    '  try { fs.writeFileSync(path, marker, { flag: "wx" }); throw Error("Unexpected writable path: " + path); }',
    '  catch (error) { if (!["EACCES", "EPERM", "EROFS"].includes(error.code)) throw error; }',
    '}',
  ].join(' ')
  const platform = process.platform === 'darwin' ? 'macos' : process.platform
  try {
    const help = run(command, ['sandbox', '--help'], root, env)
    const subcommand = new RegExp(`^\\s+${platform}\\s+\\S`, 'm').test(help) ? [platform] : []
    const sandbox = ['sandbox', ...subcommand]
    const commandHelp = subcommand.length ? run(command, [...sandbox, '--help'], root, env) : help
    if (/--permission-profile/.test(commandHelp)) sandbox.push('--permission-profile', 'task')
    run(
      command,
      [
        ...sandbox,
        ...configArgs,
        '-C',
        root,
        '--',
        process.execPath,
        '-e',
        probe,
        Buffer.from(JSON.stringify(files)).toString('base64'),
        nonce,
      ],
      root,
      env,
    )
    if (
      !files.slice(0, 2).every(file => existsSync(file) && readFileSync(file, 'utf8') === nonce) ||
      files.slice(2).some(file => existsSync(file))
    )
      throw Error('The sandbox probe did not produce the expected writes and denials')
  } catch (error) {
    const version = capture(command, ['--version'], root, env).stdout?.trim() || 'Codex CLI'
    const detail = error instanceof Error ? error.message : String(error)
    throw Error(`The sandbox check failed with ${version}. ${detail}`)
  } finally {
    for (const file of files) {
      if (existsSync(file) && readFileSync(file, 'utf8') === nonce) rmSync(file, { force: true })
    }
  }
  if (mode === 'open') {
    verify(task)
    await execute(
      [command, '--disable', 'hooks', ...configArgs, '--no-daemon', '-C', root],
      root,
      env,
      true,
    )
  }
}
