# parallel-workspace

A skill for running agents concurrently in separate Git worktrees. Each task gets a branch, reserved ports, a data directory, and a Chromium profile. Worktrunk creates and removes the worktrees. The skill's lifecycle commands provision dependencies and services and keep their ownership in a shared local registry.

## Quick start

Use Node.js 24 or later, Git 2.43 or later, and [Worktrunk 0.85.1](https://github.com/max-sixty/worktrunk/releases/tag/v0.85.1) or a compatible release. Windows installations can use `git-wt.exe` to avoid the Windows Terminal alias. VS Code is used by `--open`. Docker Compose is detected from `compose.yaml` or `compose.yml` when a local Docker engine is available. Legacy `docker-compose.yml` and `docker-compose.yaml` filenames are not detected.

From your project's root, install the skill through Skills CLI and select the agent you use.

```text
npx skills add arshaan-abh/parallel-workspace --skill parallel-workspace
```

Ask your agent to provision the workspace in ordinary language.

```text
Start a task called redesign-dashboard and implement the dashboard redesign.
```

For a plain start request, the agent inspects the task goal and project setup, then chooses options from that evidence:

- It derives a short task name if needed and checks for a matching existing task.
- It uses the configured base or runner default unless you choose another base.
- The runner starts isolated Compose by default when enabled and Docker is available. The agent skips Compose when the task does not need those services or the project setup cannot be isolated safely.
- If the task depends on Compose, the agent checks Docker availability and does not assume services started when Docker is unavailable. When required services cannot start safely, it finds a project-supported isolated alternative or reports the task blocked before editing.
- It opens an editor window when you ask or the project workflow calls for one. Otherwise, it continues in the returned worktree.

Your explicit choices take precedence over these defaults.

`TASK-START` initializes the local registry as needed and uses the project's settings and detected defaults. If Worktrunk is missing, the error shows an install command. `TASK-DOCTOR` can report prerequisites and project settings at any time.

The agent maps your request to the runner options, starts the task once, then continues the requested work from the returned worktree after running `TASK-CHECK` there. If you continue in another agent chat, tell it the task is already active and give it the worktree path. It should check and continue that task, not start it again.

You can also run the same operation from your project's terminal.

```text
node "<skill directory>/scripts/tasks.mts" TASK-START redesign-dashboard
```

Point your agent at the returned `path`. From that directory, have the agent run `TASK-CHECK redesign-dashboard` before editing. When running commands directly, keep using the full path to the skill's script from the source project.

```text
node "<skill directory>/scripts/tasks.mts" TASK-CHECK redesign-dashboard
```

With `--open`, `editor: launch-requested` means the VS Code CLI accepted the request. If it fails, `editorError` shows the CLI error and the returned worktree path is available for opening manually.

### Host execution and cleanup

Worktrees separate task checkouts and branches. `TASK-CHECK` verifies the active worktree and branch at the time of the check. Filesystem write restrictions depend on the agent's own sandbox or host permissions. `TASK-RUN` and lifecycle operations that install dependencies, start services, or run validation use the caller's permissions. Review unfamiliar project scripts and Compose configuration before invoking host-side actions that use them. Use these actions only with trusted repositories.

Use `TASK-PAUSE` to stop a task's services. Before merging, use `TASK-MERGE <name> --dry-run` to review the planned worktree removal and ignored files. Run the actual merge from the source worktree so the runner can remove the task worktree cleanly. A successful merge removes the task worktree and merged branch by default. Use `--keep-worktree` to retain both. The task data directory and Compose volumes are retained unless you pass `--purge-data`.

Use `TASK-CLEANUP <name>` to remove a previously merged task, or `TASK-CLEANUP --merged` to clean every merged task in the current project, including retained task data from earlier merges. Run removal from the source worktree. Both forms support `--dry-run` and purge task data and isolated Compose volumes by default. Use `--keep-data` to preserve them. `TASK-CLEANUP` without a name stays conservative and only releases records for missing worktrees. Use `TASK-CANCEL` for abandoned, unmerged tasks and review its ignored-file list before using `--discard`.

## Commands

The table lists the runner interface for terminal use and automation. In agent chat, describe the task and requested options in your own words.

| Runner command                                                                    | Behavior                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TASK-START <name> [--base <branch>] [--owner <label>] [--open] [--skip-compose]` | Create a worktree at a task-named folder on branch `task/<name>`, install dependencies, and start services. Refuse to start if that branch already exists. The primary worktree's branch is the default base.                                                       |
| `TASK-RESUME <name> [--open] [--skip-compose\|--with-compose]`                    | Continue an interrupted setup or reactivate an existing workspace.                                                                                                                                                                                                  |
| `TASK-LIST`                                                                       | List tasks across all repositories in this registry, including owner labels when set.                                                                                                                                                                               |
| `TASK-STATUS [name]`                                                              | Show task resources, owner label, and file overlap. In the source worktree, omitting the name lists the repository's tasks.                                                                                                                                         |
| `TASK-ASSIGN <name> --owner <label>` or `TASK-ASSIGN <name> --clear`              | Set or clear a task's owner label. Labels are descriptive metadata and do not launch or notify an agent.                                                                                                                                                            |
| `TASK-CHECK <name>`                                                               | Verify the worktree and checked-out branch.                                                                                                                                                                                                                         |
| `TASK-RUN <name> -- <program> [args...]`                                          | Run a foreground command with the task environment from the verified worktree.                                                                                                                                                                                      |
| `TASK-BROWSER <name> [--wait] -- <chromium-executable> [args...]`                 | Open Chromium, Chrome, or Edge with the task's profile.                                                                                                                                                                                                             |
| `TASK-SYNC <name> [--fetch]`                                                      | Merge the current local base into the task. With `--fetch`, fetch and merge the base branch's configured upstream. Conflicts remain in the task worktree for resolution.                                                                                            |
| `TASK-PAUSE <name>`                                                               | Stop services and keep the worktree, ports, and data.                                                                                                                                                                                                               |
| `TASK-FINISH <name> [--message <subject>] [--all]`                                | Validate the staged tree, commit it when needed, and stop services. Review and stage changes first or use `--all` after reviewing the entire worktree.                                                                                                              |
| `TASK-MERGE <name> [--dry-run] [--keep-worktree] [--purge-data]`                  | Rerun validation with the task's services and fast-forward a clean local base worktree. Run from the source worktree for default cleanup. Preserve the task worktree and branch with `--keep-worktree`, or purge task data and Compose volumes with `--purge-data`. |
| `TASK-CANCEL <name> [--dry-run] [--discard]`                                      | From the source worktree, remove the task worktree and stop its services. The branch and persistent data are retained. The discard flag authorizes removing uncommitted changes.                                                                                    |
| `TASK-CLEANUP [name-or-id] [--merged] [--dry-run] [--keep-data]`                  | Clean one merged task by name or ID, clean all merged tasks in this project with `--merged`, or release records for missing worktrees with no selector. Named and bulk cleanup purge task data and Compose volumes by default; `--keep-data` preserves them.        |
| `TASK-DOCTOR`                                                                     | Report tool availability, detected project defaults, and registered worktree and port issues.                                                                                                                                                                       |
| `TASK-UPDATE [--apply]`                                                           | Report the Worktrunk install or update command. The flag authorizes running it.                                                                                                                                                                                     |

Add `--json` before any `--` separator for machine-readable results. Child process output goes to stderr in JSON mode. Use `--help` for the command list.

Owner labels are optional. Set one when starting with `--owner`, change it with `TASK-ASSIGN <name> --owner <label>`, or clear it with `TASK-ASSIGN <name> --clear`. The label appears in `TASK-LIST` and `TASK-STATUS`; the runner does not infer owners or dispatch work to agents.

## Configuration

The registry defaults to `~/.parallel-workspace`. `PARALLEL_WORKSPACE_HOME` selects a different local task registry. Port leases coordinate across local registries through a machine-wide store at `~/.parallel-workspace`; set `PARALLEL_WORKSPACE_PORT_HOME` to move that store, and keep the same path for sessions that need to coordinate ports. `PARALLEL_WORKSPACE_WT` and `PARALLEL_WORKSPACE_CODE` can point at specific executables.

Place optional defaults in `config.json` in the registry directory. Override any setting in `parallel-workspace.json` in the repository's common Git directory. `TASK-DOCTOR` reports the repository configuration path and current settings. Use `--base <branch>` on `TASK-START` to override the base for a single task. Example settings for a project that supplies its own development server follow.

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

- The default native reservation is `PORT`. Configure additional port variables for services that read them, or set `ports` to an empty array. The shared port store allocates leases atomically across task registries and releases them on merge or cancellation. For manually launched commands, another application can still claim a reserved port before the command binds it.
- Command arrays run in the task with its allocated ports and `PARALLEL_WORKSPACE_ROOT`, `PARALLEL_WORKSPACE_DATA`, and `PARALLEL_WORKSPACE_BROWSER_PROFILE`. Services should run in the foreground and stay in the supervised process tree. Their output is written to `services.log` in the task data directory. Use that directory for task-local development databases or other persistent state.
- The default installer detects npm, pnpm, Yarn, Bun, and uv projects. Default validation detects package test scripts, Cargo, Go, and uv. Set `install` or `check` to override detection, or use `false` to disable it. Merge requires a validation command.
- The CLI runs its managed lifecycle steps around Worktrunk worktree creation and removal. Existing Worktrunk hooks are skipped for these calls to keep process ownership with the task runner.
- Task worktrees are placed in `<registry>/tasks/<task-id>/<task-name>`. The UUID parent keeps each task's data unique, while the folder name gives editor windows a useful title. Task branches use `task/<task-name>` and are not given a generated suffix; an existing branch produces a collision error.
- Compose uses a private snapshot with task-scoped networks and volumes. Docker chooses host ports when containers start, across registries. `TASK-STATUS` and the JSON environment variable `PARALLEL_WORKSPACE_COMPOSE_PORTS` report the actual bindings. Check them again after resuming. Bind mounts must stay within the task worktree. External networks and volumes, fixed container names, and shared host namespaces require project-specific changes or opting out of Compose.
- The runner accepts only Compose snapshots created with its current format. An older task snapshot cannot be resumed; start a new task to generate a current snapshot.
- `--skip-compose` opts out for a single task. On resume it stops the task's existing Compose containers and preserves their data. `TASK-STATUS` reports `composeSkipped: true`. Use `TASK-RESUME <name> --with-compose` to restore the project's normal Compose behavior. Set `"compose": false` in project configuration to disable automatic detection project-wide.
- Pausing and finishing stop Compose containers. Cancellation removes task containers and networks while preserving volumes. Task data directories and browser profiles are retained. Files inside the removed worktree, including Git-ignored files, leave with the worktree.
- Successful merge removes the task worktree and safely integrated branch by default, then releases its port reservations. `--keep-worktree` leaves the merged workspace and branch available for inspection, but merged tasks do not reserve ports. Task data and Compose volumes are retained by default. `--purge-data` removes the task data directory and task-scoped Compose volumes during merge. Otherwise a retained-data record lets a later `TASK-CLEANUP` remove this data; explicit cleanup purges it by default and accepts `--keep-data` to retain it.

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

Tests use temporary repositories and registries. Set `PARALLEL_WORKSPACE_REQUIRE_WT=1` to require Worktrunk, `PARALLEL_WORKSPACE_TEST_COMPOSE=1` to test a local Docker engine, and `PARALLEL_WORKSPACE_TEST_BROWSER` to a Chromium executable to test cookie persistence and isolation. Set `PARALLEL_WORKSPACE_TEST_SKILLS=1` to install the test copy through Skills CLI before testing the editor handoff.
