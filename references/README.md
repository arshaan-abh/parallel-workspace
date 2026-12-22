# Optional companion skills

The main [parallel-workspace skill](../SKILL.md) loads these instructions on demand. The companion files ship with the skill and the task runner has no extra runtime dependencies.

| Companion                                                               | When to use it                                                                                                 |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [Task lifecycle](skills/parallel-workspace-task-lifecycle/SKILL.md)     | Start, resume, assign, inspect, synchronize, finish, merge, cancel, or clean up a registered task.             |
| [Worktrunk](upstream/worktrunk/SKILL.md)                                | Diagnose Worktrunk targeting, configuration, or shell integration. Start with `TASK-DOCTOR` for managed tasks. |
| [Docker Compose Patterns](upstream/docker-compose-patterns/SKILL.md)    | Author or review a target project's Compose configuration when that project uses Docker.                       |
| [Service setup](skills/parallel-workspace-service-setup/SKILL.md)       | Configure task-owned services, ports, and development data using repository settings.                          |
| [Project verification](skills/parallel-workspace-verification/SKILL.md) | Verify task changes or browser behavior and run this repository's integration tests.                           |

Read only the lifecycle or companion reference relevant to the user's request. Use upstream skills for tool-specific material and Docker Compose Patterns for configuration design. Route startup, shutdown, and removal of managed Compose stacks through `TASK-*`, including when an upstream guide offers lifecycle examples. Use task commands to create, merge, and remove registered worktrees so the registry and resource ownership stay synchronized.

## Upstream versions

- Worktrunk is copied from `skills/worktrunk` at release `v0.85.1`, the version pinned in this project's CI. Both upstream license notices are included with the copy. [Pinned source](https://github.com/max-sixty/worktrunk/tree/d275e5624e9d987f75f9f070cbc7e4ecda4bf561/skills/worktrunk)
- Docker Compose Patterns is copied from `skills/docker-compose-patterns` at `v0.3.1`. Its upstream license is included with the copy. [Pinned source](https://github.com/docker/skills/tree/8afc2c6ef4e0ec2ea8e4ba024d0b884ea930b926/skills/docker-compose-patterns)
