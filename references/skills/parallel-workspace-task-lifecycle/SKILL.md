---
name: parallel-workspace-task-lifecycle
description: Start, resume, inspect, synchronize, finish, merge, or purge a registered task.
---

# Task lifecycle

Use the CLI from the project worktree. Keep its absolute skill path when switching directories. Start and resume from the source worktree; run task work and checks from the task worktree. Run `purge` from outside the task.

## Start or resume

- If the current directory is already a registered task for this work, continue there. Don’t create a nested task.
- Inspect the task goal and project instructions before choosing a name or options. Reuse a matching task; resume it if paused or interrupted. Derive a short slug if the user did not name it.
- Use project defaults for base and services. Start Compose when needed and safely isolated; otherwise use `--skip-compose`. If a required service cannot start safely, resolve the project setup or report the block before editing.
- If opening an editor, use the reliably identified current editor. Ask if it is unknown or unavailable.
- Start once from the source worktree. A branch collision requires a different name or user resolution.
- Switch to the returned path and run `check <name>` before editing. If handing off, say the task already exists and provide the path.

## Inspect and work

- `list` shows registered tasks across projects. `status <name>` shows one task's resources and file overlap.
- Use `run <name> -- <program> [args...]` for commands with task environment variables and `browser <name> -- <chromium-executable> <url>` for an isolated browser profile.
- `sync <name>` merges the local base into the task; `sync <name> --fetch` fetches and merges its configured upstream. Resolve conflicts in the task worktree.
- `pause <name>` stops services while retaining the worktree, ports, and data.

## Finish, merge, and purge

- `finish <name>` validates and records the task revision. Review and stage changes first; pass `--message` when committing.
- `merge <name>` integrates a finished revision and keeps the task resources. Preview with `--dry-run` and review the diff before merging.
- `purge <name-or-id>` removes the worktree, branch, services, volumes, task data, ports, and registry record. It discards unmerged or uncommitted work, so run it only on an explicit user request. Preview with `--dry-run`; ask the user to close the task editor first. `purge --merged` removes merged tasks in the current project.
- Use `doctor` for tool, project, and registry diagnostics. If a global tool needs installation or an upgrade, show the recommended command and let the user run it.

Commands inherit the caller's permissions. Review unfamiliar project installer, check, and service commands before running them. For service details, read [service setup](../parallel-workspace-service-setup/SKILL.md).
