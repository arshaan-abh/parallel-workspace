---
name: parallel-workspace
description: Manage agent tasks in separate Git worktrees. Use when a user asks to start, resume, inspect, sync, pause, finish, merge, purge, or diagnose a parallel task.
---

# Parallel workspace

Accept ordinary task requests in chat. Run `node "<skill directory>/scripts/tasks.mts" <command> ... --json` from the target project and keep the skill path available when changing working directories.

## Core workflow

- Read the [task lifecycle](references/skills/parallel-workspace-task-lifecycle/SKILL.md) for task operations. Keep registered worktrees and services under the runner.
- Run the smallest relevant project checks for code changes and report what ran.

Runner commands inherit the caller's permissions. Review unfamiliar project installer, check, and service commands before running them.

## Related references

- Read [Worktrunk integration](references/skills/parallel-workspace-worktrunk/SKILL.md) for runner and Worktrunk behavior.
- Read [service setup](references/skills/parallel-workspace-service-setup/SKILL.md) to configure or diagnose task-owned services and ports.
- Read [project verification](references/skills/parallel-workspace-verification/SKILL.md) for a specific verification plan, browser check, or this repository's integration tests.
