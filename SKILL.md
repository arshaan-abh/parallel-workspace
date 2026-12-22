---
name: parallel-workspace
description: Manage parallel agent tasks in separate Git worktrees. Use when a user asks to start or resume a task, assign an owner, inspect its status, sync, pause, finish, merge, clean up, or diagnose the workspace.
---

# Parallel workspace

Accept ordinary task requests in chat. Users do not need to name this skill or type a `TASK-*` command. Translate the requested action into the runner command. Use `node "<skill directory>/scripts/tasks.mts" TASK-<ACTION> ... --json` from the target project's working directory, and keep the skill directory path available when changing working directories.

## Core workflow

- For a start, resume, runner command, or lifecycle request, read [task lifecycle](references/skills/parallel-workspace-task-lifecycle/SKILL.md) and follow only the relevant section.
- If the requested work is already in a registered task, do not start a nested task. Run `TASK-CHECK <name>` in that task and continue the user's work there.
- After starting or resuming, set the agent's working directory to the returned `path` and run `TASK-CHECK <name>` before editing. For a handoff, say the task is already active and provide its path.
- For code or behavior changes, run the smallest relevant project checks and report what ran. If no suitable check exists or you skip it, say why.
- Manage registered worktrees and services through `TASK-*` so registry and resource ownership stay consistent.

## Execution boundary

`TASK-CHECK` verifies the current worktree and branch. `TASK-RUN` and lifecycle commands inherit the caller's permissions. `TASK-START` may run project dependency installers and start project-local services; review unfamiliar project commands and Compose configuration before using them on a trusted repository and within the user's authorized scope.

## Related references

- Open [Worktrunk](references/upstream/worktrunk/SKILL.md) when `TASK-DOCTOR` points to a Worktrunk configuration, worktree targeting, or shell integration issue.
- Open [service setup](references/skills/parallel-workspace-service-setup/SKILL.md) only to configure or diagnose task-owned services and ports. Consult [Docker Compose Patterns](references/upstream/docker-compose-patterns/SKILL.md) for configuration design.
- Open [project verification](references/skills/parallel-workspace-verification/SKILL.md) when a change needs a specific verification plan, browser check, or this repository's integration tests.
