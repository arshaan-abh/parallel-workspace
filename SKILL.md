---
name: parallel-workspace
description: Manage parallel agent tasks in separate Git worktrees. Use when a user asks to start or resume a task, assign an owner, inspect its status, sync, pause, finish, merge, clean up, or diagnose the workspace.
---

# Parallel workspace

Accept ordinary task requests in chat. Users do not need to name this skill or type a command. Translate the requested action into a lowercase runner subcommand, such as `start`, `resume`, or `check`. Use `node "<skill directory>/scripts/tasks.mts" <command> ... --json` from the target project's working directory, and keep the skill directory path available when changing working directories.

## Core workflow

- For a start, resume, runner command, or lifecycle request, read [task lifecycle](references/skills/parallel-workspace-task-lifecycle/SKILL.md) and follow only the relevant section.
- If the requested work is already in a registered task, do not start a nested task. Run `check <name>` in that task and continue the user's work there.
- After starting or resuming, set the agent's working directory to the returned `path` and run `check <name>` before editing. For a handoff, say the task is already active and provide its path.
- When opening an editor, use the editor the user is currently using if the prompt context identifies it. Pass `--editor <profile>`. Generic terminal markers may not distinguish editor forks. If the editor cannot be identified, supported, or launched, report that and ask the developer what to do; do not silently choose another editor.
- On start and resume, the runner uses Worktrunk `step copy-ignored --require-include` before installing dependencies or starting services. Only files selected by `.worktreeinclude` or Worktrunk's `step.copy-ignored.include` setting are copied; without an allowlist, nothing is copied.
- For code or behavior changes, run the smallest relevant project checks and report what ran. If no suitable check exists or you skip it, say why.
- Manage registered worktrees and services through the runner so registry and resource ownership stay consistent.
- Treat a request to purge or fully clean a task as a request to remove every task-owned resource. For a merged task, run `cleanup <name>`; for a task the user also asked to merge, use `merge <name> --purge-data`. Verify the worktree, branch, registry record, port leases, task data, and isolated Compose volumes are gone. If cleanup is blocked or incomplete, report what remains and why; retry after the blocker is cleared, and don't claim success until removal is verified. Never purge unmerged work without first getting the user's choice to merge it or discard it.

## Execution boundary

`check` verifies the current worktree and branch. `run` and lifecycle commands inherit the caller's permissions. `start` may run project dependency installers and start project-local services; review unfamiliar project commands and Compose configuration before using them on a trusted repository and within the user's authorized scope.

## Related references

- Open [Worktrunk](references/upstream/worktrunk/SKILL.md) when `doctor` points to a Worktrunk configuration, worktree targeting, or shell integration issue.
- Open [service setup](references/skills/parallel-workspace-service-setup/SKILL.md) only to configure or diagnose task-owned services and ports. Consult [Docker Compose Patterns](references/upstream/docker-compose-patterns/SKILL.md) for configuration design.
- Open [project verification](references/skills/parallel-workspace-verification/SKILL.md) when a change needs a specific verification plan, browser check, or this repository's integration tests.
