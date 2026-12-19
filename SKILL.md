---
name: parallel-workspace
description: Run the TASK-* commands for isolated Codex work in Git worktrees. Use when asked to start, resume, inspect, sync, pause, finish, merge, or clean up a parallel task workspace, or diagnose its tooling.
---

# Parallel workspace

Run `node "<skill directory>/scripts/tasks.mts" TASK-<ACTION> ... --json` with the target project's working directory. Use the actual path of this skill's directory and keep it available when changing working directories. See [the README](README.md) for flags, prerequisites, and project configuration.

## Execution boundary

Edit inside the verified Codex session launched by `TASK-SESSION` or `--session`. When invoked from a host terminal, `TASK-RUN` and the lifecycle commands that install dependencies, start services, or run validation inherit that terminal's permissions. A worktree check establishes where a command runs. Review unfamiliar project commands and Compose configuration before running them on the host. Use host execution only for trusted projects and within the user's authorized scope.

## Starting work

1. Run `TASK-START <name> --open` even on first use. It initializes the registry and picks up project settings and detected defaults. Use `TASK-RESUME <name> --open` for an existing task. Report the VS Code launch as a request unless the window is confirmed. If the result includes `editorError`, report it and use the returned path to open the worktree. When the task can proceed without Compose services, add `--skip-compose`. This choice applies to the task and persists across resumes. `TASK-RESUME <name> --with-compose` restores the project's Compose behavior.
2. Start the task's isolated Codex session with `TASK-SESSION <name>` in an interactive terminal. If the current session is outside that sandbox, hand the returned worktree path and launch command to the user before editing. The launcher checks the sandbox by attempting writes to the assigned worktree, task data, source checkout, and shared Git directory. If login is needed, use `TASK-SESSION <name> --login` for that task. Run lifecycle commands that update shared Git metadata from the source worktree.
3. Use `TASK-RUN <name> -- <program> [args...]` for authorized host-side commands that need the task's environment. Use the returned Compose host ports for service connections. Configure long-running native services through [project setup](README.md#configuration) so the task can stop them.

## Task lifecycle

- `TASK-LIST` shows tasks across projects. `TASK-STATUS [name]` shows the current task or repository's tasks and can report overlapping files.
- `TASK-SYNC <name>` brings in changes from the base. Inspect and resolve any Git conflicts in the verified task worktree. Use `TASK-PAUSE <name>` to stop services while retaining the workspace.
- `TASK-FINISH <name>` validates and records the task revision. Review and stage changes first, and supply `--message` when committing. Invoke `TASK-MERGE <name>` only when the user requests integration.
- Preview `TASK-CANCEL <name> --dry-run` and `TASK-CLEANUP --dry-run` before removing resources. Verify the task and review any ignored files reported by the cancel preview. Run cancellation from the source worktree. Use `--discard` only with authorization to discard uncommitted changes.
- Run `TASK-DOCTOR` for tooling and project diagnostics. If Worktrunk is missing, report the installation command. Get approval before running `TASK-UPDATE --apply` or any system package manager command.

## Companion skills

- Open [Worktrunk](references/upstream/worktrunk/SKILL.md) when `TASK-DOCTOR` points to a Worktrunk configuration, worktree targeting, or shell integration issue.
- Open [service setup](references/skills/parallel-workspace-service-setup/SKILL.md) to configure supervised services and ports. Consult [Docker Compose Patterns](references/upstream/docker-compose-patterns/SKILL.md) only for configuration design, including service definitions, health checks, and dependency ordering. Start or resume managed services with `TASK-START` or `TASK-RESUME`. Use `TASK-PAUSE`, `TASK-CANCEL`, or `TASK-CLEANUP` as appropriate for stopping or removing resources. Reserve `TASK-RUN` for application commands.
- Open [project verification](references/skills/parallel-workspace-verification/SKILL.md) when a change needs a specific verification plan, a browser check, or this repository's integration tests.

Use the companions as references within the authorized task scope. Manage registered worktrees and services through `TASK-*` so the registry and resource ownership stay consistent.
