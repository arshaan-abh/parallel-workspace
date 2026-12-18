# parallel-workspace

A Codex skill for running tasks concurrently in separate Git worktrees. Each task gets a branch, reserved ports, a data directory, and a Chromium profile. Worktrunk creates and removes the worktrees. The skill's lifecycle commands provision dependencies and services and keep their ownership in a shared local registry.

## Quick start

Use Node.js 24 or later, Git 2.43 or later, and [Worktrunk 0.85.1](https://github.com/max-sixty/worktrunk/releases/tag/v0.85.1) or a compatible release. Windows installations can use `git-wt.exe` to avoid the Windows Terminal alias. VS Code is used by `--open`. Docker Compose is detected when a project has a Compose file and a local Docker engine is available.

Install the skill through Skills CLI using the path to this checkout.

```text
npx skills add <path-to-parallel-workspace> -a codex -g
```

In a Codex session for the project, invoke the skill. Start another Codex session from the worktree window when the original session cannot target the new workspace.

```text
$parallel-workspace TASK-START redesign-dashboard

Redesign the dashboard.
```

You can invoke the same commands directly from your project.

```text
node "<skill directory>/scripts/tasks.mts" TASK-INIT
node "<skill directory>/scripts/tasks.mts" TASK-SETUP --base main
node "<skill directory>/scripts/tasks.mts" TASK-START redesign-dashboard --open
```

## Commands

| Command                                                  | Behavior                                                                                                                                                                         |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TASK-INIT [--install]`                                  | Initialize the task registry, check tools, and display the Worktrunk install command. The flag authorizes installing Worktrunk through a package manager.                        |
| `TASK-SETUP [--base <branch>]`                           | Detect common project stacks and initialize repository-local settings.                                                                                                           |
| `TASK-START <name> [--base <branch>] [--open]`           | Reserve ports, create a worktree and branch, install dependencies, and start configured services. The primary worktree's branch is the default base.                             |
| `TASK-RESUME <name> [--open]`                            | Continue an interrupted setup or reactivate an existing workspace.                                                                                                               |
| `TASK-LIST`                                              | List tasks across all repositories in this registry.                                                                                                                             |
| `TASK-STATUS [name]`                                     | Show task resources and file overlap. In the source worktree, omitting the name lists the repository's tasks.                                                                    |
| `TASK-CHECK <name>`                                      | Verify the actual worktree and checked-out branch before editing.                                                                                                                |
| `TASK-RUN <name> -- <program> [args...]`                 | Run a foreground command with the task environment from the verified worktree.                                                                                                   |
| `TASK-BROWSER <name> -- <chromium-executable> [args...]` | Open Chromium, Chrome, or Edge with the task's profile.                                                                                                                          |
| `TASK-SYNC <name> [--fetch]`                             | Merge the current local base into the task. With `--fetch`, fetch and merge the base branch's configured upstream. Conflicts remain in the task worktree for resolution.         |
| `TASK-PAUSE <name>`                                      | Stop services and keep the worktree, ports, and data.                                                                                                                            |
| `TASK-FINISH <name> [--message <subject>] [--all]`       | Validate the staged tree, commit it when needed, and stop services. Review and stage changes first or use `--all` after reviewing the entire worktree.                           |
| `TASK-MERGE <name> [--dry-run]`                          | Rerun validation with the task's services, stop those services, and fast-forward a clean local base worktree to the finished revision.                                           |
| `TASK-CANCEL <name> [--dry-run] [--discard]`             | From the source worktree, remove the task worktree and stop its services. The branch and persistent data are retained. The discard flag authorizes removing uncommitted changes. |
| `TASK-CLEANUP [--dry-run]`                               | Release service and port reservations for missing worktrees when their repository is still accessible.                                                                           |
| `TASK-DOCTOR`                                            | Report tool availability, verify registered worktrees, and detect conflicting port reservations.                                                                                 |
| `TASK-UPDATE [--apply]`                                  | Report the configured Worktrunk update command. The flag authorizes running it.                                                                                                  |

Add `--json` before any `--` separator for machine-readable results. Child process output goes to stderr in JSON mode. Use `--help` for the command list.

## Configuration

The registry defaults to `~/.parallel-workspace`. `PARALLEL_WORKSPACE_HOME` selects a different local registry, which should be shared by all sessions that need to coordinate ports. `PARALLEL_WORKSPACE_WT` and `PARALLEL_WORKSPACE_CODE` can point at specific executables.

Place optional defaults in `config.json` in the registry directory. Override any setting in `parallel-workspace.json` in the repository's common Git directory. `TASK-SETUP` prints the path and preserves existing settings. Example settings for a project that supplies its own development server follow.

```json
{
  "base": "main",
  "portRange": [41000, 49000],
  "ports": ["PORT", "DB_PORT"],
  "install": ["npm", "ci"],
  "check": ["npm", "test"],
  "services": [["node", "server.mjs"]],
  "compose": false
}
```

- The default native reservation is `PORT`. Configure additional port variables for services that read them, or set `ports` to an empty array. Port reservations coordinate tasks using this registry. Unrelated applications can still claim a port before a service binds it.
- Command arrays run in the task with its allocated ports and `PARALLEL_WORKSPACE_ROOT`, `PARALLEL_WORKSPACE_DATA`, and `PARALLEL_WORKSPACE_BROWSER_PROFILE`. Services should run in the foreground and stay in the supervised process tree. Their output is written to `services.log` in the task data directory. Use that directory for task-local development databases or other persistent state.
- The default installer detects npm, pnpm, Yarn, Bun, and uv projects. Default validation detects package test scripts, Cargo, Go, and uv. Set `install` or `check` to override detection, or use `false` to disable it. Merge requires a validation command.
- The CLI runs its managed lifecycle steps around Worktrunk worktree creation and removal. Existing Worktrunk hooks are skipped for these calls to keep process ownership with the task runner.
- Compose uses a private snapshot with task-scoped networks and volumes. The original Compose files are preserved. Published ports are exposed in `TASK-STATUS` and as the JSON environment variable `PARALLEL_WORKSPACE_COMPOSE_PORTS`. Bind mounts must stay within the task worktree. External networks and volumes, fixed container names, and shared host namespaces require project-specific changes or opting out via `"compose": false`.
- Pausing and finishing stop Compose containers. Cancellation removes task containers and networks while preserving volumes. Task data directories and browser profiles are retained. Files inside the removed worktree, including Git-ignored files, leave with the worktree.

## Development

```text
npm ci
npm run format:check
npm run lint
npm run typecheck
npm test
```

Run `npm run format` to apply formatting.

Tests use temporary repositories and a temporary registry. Set `PARALLEL_WORKSPACE_REQUIRE_WT=1` to require Worktrunk for the suite and `PARALLEL_WORKSPACE_TEST_COMPOSE=1` to run the Docker isolation test against a local engine.
