# parallel-workspace

A Codex skill for running tasks concurrently in separate Git worktrees. Each task gets a branch, reserved ports, a data directory, and a Chromium profile. Worktrunk creates and removes the worktrees. The skill's lifecycle commands provision dependencies and services and keep their ownership in a shared local registry.

## Quick start

Use Node.js 24 or later, Git 2.43 or later, and [Worktrunk 0.85.1](https://github.com/max-sixty/worktrunk/releases/tag/v0.85.1) or a compatible release. Windows installations can use `git-wt.exe` to avoid the Windows Terminal alias. VS Code is used by `--open`. Docker Compose is detected when a project has a Compose file and a local Docker engine is available.

Install the skill through Skills CLI using the path to this checkout.

```text
npx skills add <path-to-parallel-workspace> -a codex --skill parallel-workspace -g
```

In a Codex session for the project, invoke the skill to provision the workspace. Start the sandboxed session with `TASK-SESSION <name>` from an interactive terminal in the new window. A terminal user can also pass `--session` to `TASK-START` or `TASK-RESUME`.

```text
$parallel-workspace TASK-START redesign-dashboard

Redesign the dashboard.
```

You can invoke the same commands directly from your project.

```text
node "<skill directory>/scripts/tasks.mts" TASK-INIT
node "<skill directory>/scripts/tasks.mts" TASK-SETUP --base main
node "<skill directory>/scripts/tasks.mts" TASK-START redesign-dashboard --open
node "<skill directory>/scripts/tasks.mts" TASK-SESSION redesign-dashboard
```

### Sandboxed sessions

`TASK-SESSION` requires a Codex CLI with named permissions profiles and a working OS sandbox. On Windows it uses the elevated backend. Set `PARALLEL_WORKSPACE_CODEX` to an absolute executable path when the default command is unavailable.

The launcher verifies the branch and checks that Codex can write to the worktree and its separate `session-data` directory. It also checks that writes to the source checkout, shared Git directory, and task control directory are denied. A failed check blocks launch. Use `TASK-SESSION <name> --check` to test the boundary without launching an interactive session.

Each task has a dedicated Codex home. Run `TASK-SESSION <name> --login` if authentication is needed. Keep `TASK-FINISH`, `TASK-MERGE`, and other operations that update shared Git metadata in the source terminal. Opening a VS Code window with `--open` gives you a place to run this terminal workflow.

With `--open`, `editor: launch-requested` means the VS Code CLI accepted the request. If it fails, `editorError` shows the CLI error and the returned worktree path is available for opening manually.

### Host execution and cleanup

Use the verified session launched by `TASK-SESSION` or `--session` for agent edits. In a host terminal, `TASK-RUN` and lifecycle operations that install dependencies, start services, or run validation use the caller's permissions. The worktree check verifies the command's location. Review unfamiliar project scripts and Compose configuration before invoking host-side actions that use them. Use these actions only with trusted repositories.

Use `TASK-PAUSE` to stop a task's services. Preview removal with `TASK-CANCEL --dry-run` or `TASK-CLEANUP --dry-run`, then use the corresponding task command for authorized removal. These commands scope cleanup to the managed task and preserve named Compose volumes. Review ignored worktree files in the cancel preview because they are removed with the worktree.

## Commands

| Command                                                                     | Behavior                                                                                                                                                                         |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TASK-INIT [--install]`                                                     | Initialize the task registry, check tools, and display the Worktrunk install command. The flag authorizes installing Worktrunk through a package manager.                        |
| `TASK-SETUP [--base <branch>]`                                              | Detect common project stacks and initialize repository-local settings.                                                                                                           |
| `TASK-START <name> [--base <branch>] [--open] [--session] [--skip-compose]` | Create a worktree and branch, install dependencies, and start services. The primary worktree's branch is the default base.                                                       |
| `TASK-RESUME <name> [--open] [--session] [--skip-compose\|--with-compose]`  | Continue an interrupted setup or reactivate an existing workspace.                                                                                                               |
| `TASK-LIST`                                                                 | List tasks across all repositories in this registry.                                                                                                                             |
| `TASK-STATUS [name]`                                                        | Show task resources and file overlap. In the source worktree, omitting the name lists the repository's tasks.                                                                    |
| `TASK-CHECK <name>`                                                         | Verify the worktree and checked-out branch.                                                                                                                                      |
| `TASK-SESSION <name> [--check\|--login]`                                    | Launch an isolated Codex session, verify the sandbox, or authenticate in the task's Codex home.                                                                                  |
| `TASK-RUN <name> -- <program> [args...]`                                    | Run a foreground command with the task environment from the verified worktree.                                                                                                   |
| `TASK-BROWSER <name> [--wait] -- <chromium-executable> [args...]`           | Open Chromium, Chrome, or Edge with the task's profile.                                                                                                                          |
| `TASK-SYNC <name> [--fetch]`                                                | Merge the current local base into the task. With `--fetch`, fetch and merge the base branch's configured upstream. Conflicts remain in the task worktree for resolution.         |
| `TASK-PAUSE <name>`                                                         | Stop services and keep the worktree, ports, and data.                                                                                                                            |
| `TASK-FINISH <name> [--message <subject>] [--all]`                          | Validate the staged tree, commit it when needed, and stop services. Review and stage changes first or use `--all` after reviewing the entire worktree.                           |
| `TASK-MERGE <name> [--dry-run]`                                             | Rerun validation with the task's services, stop those services, and fast-forward a clean local base worktree to the finished revision.                                           |
| `TASK-CANCEL <name> [--dry-run] [--discard]`                                | From the source worktree, remove the task worktree and stop its services. The branch and persistent data are retained. The discard flag authorizes removing uncommitted changes. |
| `TASK-CLEANUP [--dry-run]`                                                  | Release service and port reservations for missing worktrees when their repository is still accessible.                                                                           |
| `TASK-DOCTOR`                                                               | Report tool availability, verify registered worktrees, and detect conflicting port reservations.                                                                                 |
| `TASK-UPDATE [--apply]`                                                     | Report the configured Worktrunk update command. The flag authorizes running it.                                                                                                  |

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

- The default native reservation is `PORT`. Configure additional port variables for services that read them, or set `ports` to an empty array. The registry coordinates reservations. For manually launched commands, another application can claim a reserved port before the command binds it.
- Command arrays run in the task with its allocated ports and `PARALLEL_WORKSPACE_ROOT`, `PARALLEL_WORKSPACE_DATA`, and `PARALLEL_WORKSPACE_BROWSER_PROFILE`. Services should run in the foreground and stay in the supervised process tree. Their output is written to `services.log` in the task data directory. Use that directory for task-local development databases or other persistent state.
- The default installer detects npm, pnpm, Yarn, Bun, and uv projects. Default validation detects package test scripts, Cargo, Go, and uv. Set `install` or `check` to override detection, or use `false` to disable it. Merge requires a validation command.
- The CLI runs its managed lifecycle steps around Worktrunk worktree creation and removal. Existing Worktrunk hooks are skipped for these calls to keep process ownership with the task runner.
- Compose uses a private snapshot with task-scoped networks and volumes. Docker chooses host ports when containers start, across registries. `TASK-STATUS` and the JSON environment variable `PARALLEL_WORKSPACE_COMPOSE_PORTS` report the actual bindings. Check them again after resuming. Bind mounts must stay within the task worktree. External networks and volumes, fixed container names, and shared host namespaces require project-specific changes or opting out of Compose.
- `--skip-compose` opts out for a single task. On resume it stops the task's existing Compose containers and preserves their data. `TASK-STATUS` reports `composeSkipped: true`. Use `TASK-RESUME <name> --with-compose` to restore the project's normal Compose behavior. Set `"compose": false` in project configuration to disable automatic detection project-wide.
- Pausing and finishing stop Compose containers. Cancellation removes task containers and networks while preserving volumes. Task data directories and browser profiles are retained. Files inside the removed worktree, including Git-ignored files, leave with the worktree.

### Managed native ports

Use a service object such as `{ "command": ["node", "server.mjs"], "port": "PORT", "mode": "dynamic" }` to tie a TCP listener to a port variable. Bind the service on `127.0.0.1` and, once it is listening, write the resulting port as a JSON integer to `PARALLEL_WORKSPACE_PORT_FILE`. Write a temporary file beside it and rename it into place so the supervisor reads the whole report.

- `dynamic` passes `0` to the service so the operating system chooses the listening port. The supervisor reports the bound port as the task's port.
- `fixed` passes the reserved port. The supervisor replaces occupied reservations before launch and retries if a startup failure leaves the port occupied.
- `proxy` binds a loopback TCP listener before launching the service, then forwards it to the service's OS-assigned port. The proxy holds the advertised port while the task is running. On resume it reuses that port if it is available.

## Companion skills

The main skill loads optional helpers for Worktrunk diagnostics, Compose authoring, managed service setup, and project verification. They ship with `parallel-workspace` and require no separate plugin installation. Use the upstream Compose guide for configuration advice and the task commands for managed service operations. Browser checks are part of project verification. [Companion skills and upstream versions](references/README.md)

## Development

```text
npm ci
npm run format:check
npm run lint
npm run typecheck
npm test
```

Run `npm run format` to apply formatting.

Tests use temporary repositories and registries. Set `PARALLEL_WORKSPACE_REQUIRE_WT=1` to require Worktrunk, `PARALLEL_WORKSPACE_TEST_COMPOSE=1` to test a local Docker engine, `PARALLEL_WORKSPACE_TEST_CODEX=1` to test the installed Codex sandbox, and `PARALLEL_WORKSPACE_TEST_BROWSER` to a Chromium executable to test cookie persistence and isolation. Set `PARALLEL_WORKSPACE_TEST_SKILLS=1` to install the test copy through Skills CLI before testing the editor handoff.
