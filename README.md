# parallel-workspace

A skill for running agent tasks concurrently in separate Git worktrees. Each task has its own branch, ports, data directory, and Chromium profile. Worktrunk creates and removes the worktrees; the runner manages task setup and cleanup.

## Quick start

Requires Node.js 24+, Git 2.43+, and [Worktrunk 0.85.1](https://github.com/max-sixty/worktrunk/releases/tag/v0.85.1) or a compatible release. Use a Node version accepted by the project too; npm enforces stricter `devEngines` requirements. On Windows, `git-wt.exe` avoids the Windows Terminal `wt` alias. Compose auto-detects only `compose.yaml` and `compose.yml`.

```text
npx skills add arshaan-abh/parallel-workspace --skill parallel-workspace
```

Ask your agent in plain language:

```text
Start a task called redesign-dashboard and implement the dashboard redesign.
```

The agent derives a short name if needed, reuses a matching task, and uses the project's base and service settings. It starts isolated Compose when the task needs it and the setup is safe. Ask for a different base, skip Compose, or open VS Code to override those defaults. If a required service cannot start safely, the agent should find a project-supported alternative or stop before editing.

After startup, the agent continues from the returned worktree path and runs `check <name>` before editing. If handing off to another chat, say the task is already active and provide that path. To start or check a task directly, run the skill script from the source project:

```text
node "<skill directory>/scripts/tasks.mts" start redesign-dashboard --editor vscode
node "<skill directory>/scripts/tasks.mts" check redesign-dashboard
```

`--editor <profile>` opens the task in the selected editor. Built-in profiles are `vscode`, `vscode-insiders`, `vscodium`, `cursor`, and `zed`. If the current editor is unknown or its launcher is unavailable, the agent asks before choosing another option.

## Work and cleanup

Worktrees separate task files and branches. `check` verifies the active worktree and branch; it does not enforce filesystem permissions. Lifecycle commands and `run` use the caller's permissions, so review unfamiliar project installers, checks, and Compose files before running them.

- `pause <name>` stops services while keeping the worktree and task data.
- Before merging, review `merge <name> --dry-run` from the source worktree. If the task's VS Code window is open, finish there and close it; then have the master agent run `merge <name>` from the source worktree. A successful merge removes the worktree and safely integrated branch, then releases ports. Use `--keep-worktree` to retain the worktree and branch. Task data and Compose volumes stay unless you pass `--purge-data`.
- `cleanup <name-or-id> [--dry-run]` removes one merged task and purges its task data and isolated Compose volumes by default. `cleanup --merged [--dry-run]` handles all merged tasks in the project; `--keep-data` preserves task data. With no selector, cleanup only releases records for missing worktrees.
- In chat, you can simply ask the agent to “purge” or “fully clean” a task. It uses `merge --purge-data` when merging was requested, or `cleanup <name>` for an already merged task, and verifies the resources were removed. For an unmerged task, it asks whether to merge or discard the task's work first.
- `cancel <name>` removes an abandoned task worktree but keeps its branch and task data. Review ignored files before using `--discard` to remove uncommitted changes.

For the complete terminal command list, run:

```text
node "<skill directory>/scripts/tasks.mts" --help
```

## Configuration

The task registry defaults to `~/.parallel-workspace`; `PARALLEL_WORKSPACE_HOME` selects another registry. Port leases coordinate across local registries through a machine-wide store at the same default path. Set `PARALLEL_WORKSPACE_PORT_HOME` to move it, and keep that path consistent for sessions that share port reservations. `PARALLEL_WORKSPACE_WT` selects a Worktrunk executable. `PARALLEL_WORKSPACE_EDITOR` selects an editor profile for `--open`.

Put shared defaults in `config.json` inside the registry. Override them for one repository with `parallel-workspace.json` in its common Git directory. `doctor` reports tool versions, core requirement status, and the project config path.

Configure a custom editor CLI in `editorProfiles`; each command array must contain `{path}` once:

```json
{
  "editorProfiles": {
    "idea": ["idea", "{path}"]
  }
}
```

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

The runner detects common package installers and validation commands. `install` and `check` override those defaults; `false` disables them. Merge requires a validation command. Services run in the task with its allocated ports and `PARALLEL_WORKSPACE_ROOT`, `PARALLEL_WORKSPACE_DATA`, and `PARALLEL_WORKSPACE_BROWSER_PROFILE`. Keep services in the foreground and task data under `PARALLEL_WORKSPACE_DATA`.

To copy local ignored files such as `.env.local` into task worktrees, add a `.worktreeinclude` allowlist on the task's base branch, or set `step.copy-ignored.include` in Worktrunk config. Entries must be gitignored. The runner invokes Worktrunk `step copy-ignored --require-include` before dependency installation and service startup; no allowlist means nothing is copied, and existing task files are left untouched.

Compose uses a task-specific snapshot, network, and volumes. Docker selects host ports when containers start. Fixed container names, external networks or volumes, and shared host namespaces cannot be isolated safely. Use `--skip-compose` for one task or set `"compose": false` to disable detection for a project. The runner accepts snapshots created in its current format; start a new task if an older snapshot cannot resume.

Task worktrees live at `<registry>/tasks/<task-id>/<task-name>` and use branch `task/<task-name>`. An existing branch causes a clear collision error; the runner does not add a suffix. Native managed services can use `dynamic`, `fixed`, or `proxy` port modes, for example `{"command":["node","server.mjs"],"port":"PORT","mode":"dynamic"}`. See [service setup](references/skills/parallel-workspace-service-setup/SKILL.md) for details.

## Companion skills

Optional helpers for Worktrunk, Compose design, service setup, and project verification ship with the skill. See the [companion skill index](references/README.md).

## Development

```text
npm ci
npm run format:check
npm run lint
npm run typecheck
npm test
```

Set `PARALLEL_WORKSPACE_REQUIRE_WT=1` to require Worktrunk locally, `PARALLEL_WORKSPACE_TEST_COMPOSE=1` to test Docker, and `PARALLEL_WORKSPACE_TEST_BROWSER` to a Chromium executable to test browser profile isolation. `PARALLEL_WORKSPACE_TEST_SKILLS=1` also tests Skills CLI installation and editor handoff.
