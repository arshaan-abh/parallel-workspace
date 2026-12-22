---
name: parallel-workspace-task-lifecycle
description: Start, resume, assign, inspect, synchronize, finish, merge, cancel, or clean up a registered parallel-workspace task.
---

# Task lifecycle

Read this guide only when the user asks to start or operate a task. Keep the actual skill directory path available when changing working directories. Start and resume from the source worktree. Run `TASK-CHECK`, `TASK-RUN`, and `TASK-BROWSER` from the assigned task worktree. Follow the source-worktree requirement called out below for merge, cancel, and cleanup.

## Start or resume a task

1. Check whether the current directory is already the registered task for the requested work. If it is, run `TASK-CHECK <name>` there and continue; do not create a nested task. If handing it to another agent, provide its path and say it is already active.
2. Before starting a new task, inspect the task goal, project instructions, `parallel-workspace.json`, stack scripts, and Compose setup. Use these to choose options where the user left them open. Explicit user choices take precedence.
   - If the user omitted a task name, derive a short slug from the goal and check `TASK-STATUS` for a matching task. Also check whether an explicitly named task already exists. Reuse a matching active task by switching to its path and running `TASK-CHECK`; resume a matching paused or interrupted task. Choose a different name if the existing task with that name is unrelated.
   - Owner labels are optional. Pass `--owner <label>` only when the user gives one; don't infer an owner. The label is descriptive metadata and doesn't start or contact an agent.
   - Use the configured base or runner default unless the user or project selects another base.
   - Compose starts automatically when enabled and Docker is available. Use `--skip-compose` when the task does not need Compose or the setup cannot be isolated safely. If a required service cannot start safely, look for a project-supported isolated alternative or report the task blocked before editing. When the task relies on Compose, use `TASK-DOCTOR` to check Docker availability; don't assume services started or skip them only because Docker is unavailable.
   - Add `--open` when the user asks for an editor window or the project workflow calls for one.
3. Run `TASK-START <name> [options]` once from the source worktree. For example, “Start `improve-ui` from `dev`, skip Compose, and open it” maps to `TASK-START improve-ui --base dev --skip-compose --open`.
   - The branch is `task/<name>` and the final worktree folder uses the task name. If the branch exists, report the collision and ask the user to resolve it or choose another name; don't reuse it or add a suffix.
   - On first use, `TASK-START` initializes the registry and detects project defaults. It may install dependencies and start project-local services.
4. Set the agent's working directory to the returned `path` and run `TASK-CHECK <name>` there before editing. If Compose was skipped and the user later wants it, run `TASK-RESUME <name> --with-compose`.

Review unfamiliar installer, check, and service commands before running them on the host. Use lifecycle operations only in trusted projects and within the user's authorized scope. These commands inherit the caller's permissions. `TASK-START` does not install or update global tools, change operating-system services, or edit global editor or agent settings.

## Inspect and work in a task

- `TASK-LIST` shows tasks across projects. `TASK-STATUS [name]` shows task resources and file overlap; without a name, run it from the source worktree to list that repository's tasks.
- Owner labels appear in `TASK-LIST` and `TASK-STATUS`. Use `TASK-ASSIGN <name> --owner <label>` to set or change one, or `TASK-ASSIGN <name> --clear` to remove it. Run the command from any worktree in the task's repository.
- Run `TASK-CHECK <name>` from the assigned worktree before editing. Run `TASK-RUN <name> -- <program> [args...]` or `TASK-BROWSER <name> [--wait] -- <chromium-executable> [args...]` there for authorized commands with the task's environment and browser profile. Use the reported Compose host ports for service connections.
- `TASK-SYNC <name>` brings base changes into the task. With `--fetch`, it fetches and merges the base branch's configured upstream. Inspect and resolve conflicts in the task worktree.
- `TASK-PAUSE <name>` stops services while retaining the worktree, ports, and data.

## Finish, merge, cancel, and clean up

- `TASK-FINISH <name>` validates and records the task revision. Review and stage changes first; pass `--message` when committing. Finish and merge are separate actions.
- Run `TASK-MERGE <name>` only when the user requests integration. Preview with `--dry-run`, review ignored files, and run the actual merge from the source worktree for default cleanup. A successful merge removes the worktree and safely integrated branch, then releases ports. Use `--keep-worktree` to preserve the merged worktree and branch. Task data and Compose volumes are retained unless the user explicitly authorizes `--purge-data`.
- `TASK-CANCEL <name>` abandons an unmerged task. Preview with `--dry-run` and review ignored files. Use `--discard` only with explicit authorization to discard uncommitted changes. Cancellation retains the branch and persistent task data.
- `TASK-CLEANUP <name>` removes one previously merged task; `TASK-CLEANUP --merged` removes all merged tasks in the current project. Run removal from the source worktree and preview with `--dry-run`. An explicit cleanup request purges task data and isolated Compose volumes by default; use `--keep-data` to preserve them. `TASK-CLEANUP --dry-run` without a selector inspects orphan records.
- Run `TASK-DOCTOR` for tool and project diagnostics. If Worktrunk is missing, report its installation command. Get approval before running `TASK-UPDATE --apply` or a system package manager command.

For native service configuration, read [service setup](../parallel-workspace-service-setup/SKILL.md). For Compose configuration design, read [Docker Compose Patterns](../../upstream/docker-compose-patterns/SKILL.md).
