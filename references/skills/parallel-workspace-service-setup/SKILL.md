---
name: parallel-workspace-service-setup
description: Configure or diagnose a parallel-workspace task's native services, managed ports, local databases, or Docker Compose integration.
---

# Service setup

Use the [configuration reference](../../../README.md#configuration) for the settings this skill supports. `TASK-DOCTOR` reports the configuration path and detected defaults when run from the target repository. Preserve existing settings and review the project's install, check, and service commands before using them on the host. Make changes to the common Git configuration from the authorized source terminal.

## Native services

- Keep supervised commands in the foreground. Give each service a task-local data path under `PARALLEL_WORKSPACE_DATA` and use the task's port variable for its listener.
- Use a command array for an existing service that already reads a reserved port. Use a managed service object when the application can report its actual listening port. Pick `dynamic` for operating-system allocation, `fixed` when the service needs an explicit port, or `proxy` for a stable advertised TCP endpoint while the task is active.
- For a managed service, wait for the loopback listener to become ready. Write its actual port as a JSON integer to a temporary sibling of `PARALLEL_WORKSPACE_PORT_FILE`, then rename it into place.

## Compose services

Use [Docker's Compose skill](../../upstream/docker-compose-patterns/SKILL.md) for configuration design, including Compose schema, health checks, and dependency ordering. Treat its runtime examples as background material. For registered tasks, `TASK-START` and `TASK-RESUME` start services with the task snapshot and assigned host ports. `TASK-PAUSE` stops services while retaining the workspace. `TASK-MERGE` removes the task containers and networks after integration, preserving volumes by default. Explicit `TASK-CLEANUP <name>` purges task data and isolated Compose volumes by default; pass `--keep-data` to preserve them.

Use task-local bind mounts, Compose-managed volumes, and project-scoped networking. The runner rejects fixed container names, external volumes and networks, and shared host namespaces. Validate changes with `docker compose config --quiet` from the Compose project directory to avoid dumping the rendered configuration. Keep existing projects on native services when that is how they run.

## Verify the setup

Use a disposable task for setup checks. Start it through `TASK-START`, read the actual endpoints from `TASK-STATUS --json <name>`, and check the service's known health endpoint or a representative request. Pause the task and verify its endpoints stop responding. Resume and read the reported ports again. Use `TASK-CANCEL --dry-run` before removing the verification worktree.
