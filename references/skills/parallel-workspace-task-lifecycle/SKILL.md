---
name: parallel-workspace-task-lifecycle
description: Start, resume, assign, inspect, synchronize, finish, merge, cancel, or clean up a registered parallel-workspace task.
---

# Task lifecycle

Read this guide only when the user asks to start or operate a task. Keep the actual skill directory path available when changing working directories. Start and resume from the source worktree. Run `check`, `run`, and `browser` from the assigned task worktree. Follow the source-worktree requirement called out below for merge, cancel, and cleanup.

## Start or resume a task

1. Check whether the current directory is already the registered task for the requested work. If it is, run `check <name>` there and continue; do not create a nested task. If handing it to another agent, provide its path and say it is already active.
2. Before starting a new task, inspect the task goal, project instructions, `parallel-workspace.json`, stack scripts, and Compose setup. Use these to choose options where the user left them open. Explicit user choices take precedence.
   - If the user omitted a task name, derive a short slug from the goal and check `status` for a matching task. Also check whether an explicitly named task already exists. Reuse a matching active task by switching to its path and running `check`; resume a matching paused or interrupted task. Choose a different name if the existing task with that name is unrelated.
   - Owner labels are optional. Pass `--owner <label>` only when the user gives one; don't infer an owner. The label is descriptive metadata and doesn't start or contact an agent.
   - Use the configured base or runner default unless the user or project selects another base.
   - Compose starts automatically when enabled and Docker is available. Use `--skip-compose` when the task does not need Compose or the setup cannot be isolated safely. If a required service cannot start safely, look for a project-supported isolated alternative or report the task blocked before editing. When the task relies on Compose, use `doctor` to check Docker availability; don't assume services started or skip them only because Docker is unavailable.
   - Before dependency installation and service startup, the runner invokes Worktrunk `step copy-ignored --require-include`. It copies only gitignored files selected by `.worktreeinclude` or Worktrunk's `step.copy-ignored.include` setting. With no allowlist it copies nothing, and it skips files already present in the task worktree.
   - If opening an editor, choose the current editor from reliable prompt context and pass `--editor <profile>`. Built-in profiles are `vscode`, `vscode-insiders`, `vscodium`, `cursor`, and `zed`. A custom launcher can be set in `editorProfiles` in registry or project config. If the editor is unknown, unsupported, or unavailable, stop and ask the developer; never guess or silently fall back.
   - Use `--open` when requested. A profile supplied with `--editor` also opens the editor.
3. Run `start <name> [options]` once from the source worktree. For example, when the prompt context identifies VS Code, “Start `improve-ui` from `dev`, skip Compose, and open it” maps to `start improve-ui --base dev --skip-compose --editor vscode`.
   - The branch is `task/<name>` and the final worktree folder uses the task name. If the branch exists, report the collision and ask the user to resolve it or choose another name; don't reuse it or add a suffix.
   - Before changing task state, `start` and `resume` check the Node.js, Git, and Worktrunk minimum versions. If a check fails, run `doctor` and report how to resolve it. On first use, `start` initializes the registry and detects project defaults. It may install dependencies and start project-local services.
   - If editor launch fails after startup, report the error and ask the developer how to proceed. Keep the task path available; do not switch to a different editor without their choice.
4. Set the agent's working directory to the returned `path` and run `check <name>` there before editing. If Compose was skipped and the user later wants it, run `resume <name> --with-compose`.

Review unfamiliar installer, check, and service commands before running them on the host. Use lifecycle operations only in trusted projects and within the user's authorized scope. These commands inherit the caller's permissions. `start` does not install or update global tools, change operating-system services, or edit global editor or agent settings.

## Inspect and work in a task

- `list` shows tasks across projects. `status [name]` shows task resources and file overlap; without a name, run it from the source worktree to list that repository's tasks.
- Owner labels appear in `list` and `status`. Use `assign <name> --owner <label>` to set or change one, or `assign <name> --clear` to remove it. Run the command from any worktree in the task's repository.
- Run `check <name>` from the assigned worktree before editing. Run `run <name> -- <program> [args...]` or `browser <name> [--wait] -- <chromium-executable> [args...]` there for authorized commands with the task's environment and browser profile. Use the reported Compose host ports for service connections.
- `sync <name>` brings base changes into the task. With `--fetch`, it fetches and merges the base branch's configured upstream. Inspect and resolve conflicts in the task worktree.
- `pause <name>` stops services while retaining the worktree, ports, and data.

## Finish, merge, cancel, and clean up

- `finish <name>` validates and records the task revision. Review and stage changes first; pass `--message` when committing. Finish and merge are separate actions.
- Run `merge <name>` only when the user requests integration. Preview with `--dry-run`, review ignored files, and run the actual merge from the source worktree for default cleanup. A successful merge removes the worktree and safely integrated branch, then releases ports. Use `--keep-worktree` to preserve the merged worktree and branch. Task data and Compose volumes are retained unless the user explicitly authorizes `--purge-data`.
- When the user asks to purge or fully clean a task, use `merge <name> --purge-data` if they also requested merging, or `cleanup <name>` if it is already merged. Both remove task data and isolated Compose volumes as well as the worktree, safely integrated branch, port leases, and registry record. Verify cleanup completed. If the task is not merged and the user has not authorized merging or discarding its work, ask which they want before removing it.
- If the merge request comes from the task's VS Code window, finish the current revision there if needed, then report the task name, revision, and checks to the user. Ask them to close that window and have the master agent run the preview and merge from the source worktree. Stop before merging from the task window; its open workspace can block cleanup.
- `cancel <name>` abandons an unmerged task. Preview with `--dry-run` and review ignored files. Use `--discard` only with explicit authorization to discard uncommitted changes. Cancellation retains the branch and persistent task data.
- `cleanup <name>` removes one previously merged task; `cleanup --merged` removes all merged tasks in the current project. Run removal from the source worktree and preview with `--dry-run`. An explicit cleanup request purges task data and isolated Compose volumes by default; use `--keep-data` to preserve them. `cleanup --dry-run` without a selector inspects orphan records.
- Run `doctor` for tool and project diagnostics. If Worktrunk is missing, report its installation command. Get approval before running `update --apply` or a system package manager command.

For native service configuration, read [service setup](../parallel-workspace-service-setup/SKILL.md). For Compose configuration design, read [Docker Compose Patterns](../../upstream/docker-compose-patterns/SKILL.md).
