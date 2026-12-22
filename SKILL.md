---
name: parallel-workspace
description: Manage parallel agent tasks in separate Git worktrees. Use when a user asks to start or resume a task, inspect its status, sync, pause, finish, merge, clean up, or diagnose the workspace.
---

# Parallel workspace

Accept ordinary task requests in chat. Users do not need to name this skill or type a `TASK-*` command. Translate the requested action and options into the runner command, then carry it out. Use `node "<skill directory>/scripts/tasks.mts" TASK-<ACTION> ... --json` with the target project's working directory. Keep the actual skill directory path available when changing working directories. See [the README](README.md) for runner flags, prerequisites, and project configuration.

## Execution boundary

`TASK-CHECK` verifies the current worktree and branch. Filesystem access is controlled by the agent's own permissions or sandbox. `TASK-RUN` and lifecycle commands that install dependencies, start services, or run validation inherit the caller's permissions. Review unfamiliar project commands and Compose configuration before running them on the host. Use host execution only for trusted projects and within the user's authorized scope.

## Resource and system scope

`TASK-START` may run a detected or configured project dependency installer and start project services inside the task worktree. Managed native services run under the task supervisor; Compose uses a task-specific project. These actions do not install or update global tools, change operating-system services, or edit global editor or agent settings. Review project setup commands before starting an untrusted repository. Get explicit authorization before `TASK-UPDATE --apply`, `TASK-CANCEL --discard`, or `TASK-MERGE --purge-data`. An explicitly requested `TASK-CLEANUP` purges task data and Compose volumes by default; pass `--keep-data` to preserve them. Automatic merge cleanup retains this data unless `--purge-data` is supplied.

## Starting work

1. Before starting, inspect the task goal and the project's instructions, `parallel-workspace.json`, stack scripts, and Compose setup. Use those facts to choose options when the user leaves them open. Explicit user choices take precedence.
   - If the user does not name the task, derive a short slug from its goal and check `TASK-STATUS` for an existing task. Reuse a matching active task by setting the agent's working directory to its path and running `TASK-CHECK`. Resume a matching paused or interrupted task. Choose another slug if the existing name belongs to different work.
   - Use the configured base or runner default unless the user or project selects another base.
   - The runner starts isolated Compose when enabled and Docker is available. Use `--skip-compose` when the task does not need those services or the Compose setup cannot be isolated safely. If the task needs a service that cannot start safely, look for a project-supported isolated alternative or report the task blocked before editing. Check `TASK-DOCTOR` when the task relies on Compose; if Docker is unavailable, don't assume those services started or add `--skip-compose` just for that.
   - Add `--open` when the user asks for an editor window or the project workflow calls for one. Otherwise, continue in the returned worktree.
2. For a request like “Start a task called `improve-ui` from `dev`, skip Compose, and open it,” run `TASK-START improve-ui --base dev --skip-compose --open` once from the source worktree. The branch is `task/improve-ui` and the worktree folder uses the task name. If that branch already exists, report the collision and ask the user to resolve the existing branch or choose a different task name; do not generate a suffix. On first use, `TASK-START` initializes the registry and detects project defaults. To restore Compose after a skipped start, use `TASK-RESUME <name> --with-compose`.
3. Set the agent's working directory to the returned `path` and run `TASK-CHECK <name>` there before editing. Treat the user's implementation request as the work to do in that existing task. If handing it to another agent or session, say that the task is already active, give the worktree path, and ask it to check and continue there. Do not hand off the original start instruction as though it still needs provisioning. If the agent cannot work in the assigned path, hand the user the path and task request so they can continue with an agent of their choice.
4. Map requests to show task details to `TASK-STATUS`, verify the current task to `TASK-CHECK`, bring in base changes to `TASK-SYNC`, stop services while keeping the worktree to `TASK-PAUSE`, validate and record a finished revision to `TASK-FINISH`, integrate it only when asked to merge to `TASK-MERGE`, and abandon it to `TASK-CANCEL`. A successful merge removes the worktree and merged branch by default. Use `--keep-worktree` to preserve them or `--purge-data` to delete task data and isolated Compose volumes. Keep finish and merge as separate actions. Use `--discard` only when the user explicitly authorizes discarding uncommitted work. Run `TASK-RUN <name> -- <program> [args...]` for authorized host-side commands that need the task's environment. Use the returned Compose host ports for service connections. Configure long-running native services through [project setup](README.md#configuration) so the task can stop them.

## Task lifecycle

- `TASK-LIST` shows tasks across projects. `TASK-STATUS [name]` shows the current task or repository's tasks and can report overlapping files.
- `TASK-SYNC <name>` brings in changes from the base. Inspect and resolve any Git conflicts in the verified task worktree. Use `TASK-PAUSE <name>` to stop services while retaining the workspace.
- `TASK-FINISH <name>` validates and records the task revision. Review and stage changes first, and supply `--message` when committing. Invoke `TASK-MERGE <name>` only when the user requests integration. Preview `TASK-MERGE <name> --dry-run` and review ignored files, then run the actual merge from the source worktree for default cleanup. Pass `--keep-worktree` when the merged workspace should stay available.
- Use `TASK-CLEANUP <name>` for one previously merged task and `TASK-CLEANUP --merged` to clean all merged tasks and retained task data in the current project. Run removal from the source worktree. Preview either form with `--dry-run`; explicit cleanup purges task data and Compose volumes by default. Pass `--keep-data` to preserve them (`--purge-data` remains a compatibility alias). Use `TASK-CLEANUP --dry-run` without a name to inspect orphan records. Preview `TASK-CANCEL <name> --dry-run` before abandoning a task, review ignored files, and use `--discard` only with authorization to discard uncommitted changes. Run cancellation from the source worktree.
- Run `TASK-DOCTOR` for tooling and project diagnostics. If Worktrunk is missing, report the installation command. Get approval before running `TASK-UPDATE --apply` or any system package manager command.

## Companion skills

- Open [Worktrunk](references/upstream/worktrunk/SKILL.md) when `TASK-DOCTOR` points to a Worktrunk configuration, worktree targeting, or shell integration issue.
- Open [service setup](references/skills/parallel-workspace-service-setup/SKILL.md) to configure supervised services and ports. Consult [Docker Compose Patterns](references/upstream/docker-compose-patterns/SKILL.md) only for configuration design, including service definitions, health checks, and dependency ordering. Start or resume managed services with `TASK-START` or `TASK-RESUME`. Use `TASK-PAUSE`, `TASK-CANCEL`, or `TASK-CLEANUP` as appropriate for stopping or removing resources. Reserve `TASK-RUN` for application commands.
- Open [project verification](references/skills/parallel-workspace-verification/SKILL.md) when a change needs a specific verification plan, a browser check, or this repository's integration tests.

Use the companions as references within the authorized task scope. Manage registered worktrees and services through `TASK-*` so the registry and resource ownership stay consistent.
