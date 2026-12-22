Use **Worktrunk with the user's choice of editor and AI agent**.

1. Install Worktrunk.
2. Create a separate Git worktree for each agent.
3. Configure Worktrunk hooks for automatic port assignment, dependency installation, and process cleanup.
4. Optionally open each worktree in a separate VS Code window.
5. Point the chosen agent at the assigned worktree and run `TASK-CHECK <name>` there before editing.

For database and service isolation, optionally add Docker Compose.

**No WSL migration is necessary.** You can also access Windows projects from WSL through `/mnt/c/`, although native Windows tooling is preferable when keeping your projects on Windows drives.

---

Ok, how about a skill that helps the agents to flawlessly use this technique? With special commands (in the prompt) like "START-TASK task-name" and "END-task task-name". Or something similar to that?

---

Call the skill `parallel-workspace`. It manages separate task worktrees for any agent that can work in a given directory.

| Runner command       | Automated behavior                                                 |
| -------------------- | ------------------------------------------------------------------ |
| `TASK-START <name>`  | Create worktree, branch, environment and allocate available ports. |
| `TASK-RESUME <name>` | Restore an existing task's workspace.                              |
| `TASK-LIST`          | Show active tasks, branches, ports and status.                     |
| `TASK-SYNC <name>`   | Synchronize with the base branch and identify conflicts.           |
| `TASK-FINISH <name>` | Test, commit and prepare changes for integration.                  |
| `TASK-CANCEL <name>` | Safely clean up an abandoned task.                                 |

### **Recommended implementation**

- `SKILL.md`**:** workflow instructions and agent coordination rules.
- **PowerShell scripts:** deterministic resource allocation, validation and cleanup.
- **Worktrunk:** underlying worktree management.
- **Shared task registry:** track resource ownership across agents and projects.

Example prompt:

```
Start a task named redesign-login from main, then redesign the login page.
```

The runner must enforce resource ownership and verify the assigned worktree and branch through `TASK-CHECK`. The user's agent manages its own sessions and permissions. A worktree separates checkouts and branches. Enforcing a filesystem write boundary requires the agent's own sandbox or equivalent host controls.

---

### **1. Recommended project structure**

```
parallel-workspace/
├── SKILL.md
├── scripts/
├── references/
├── tests/
├── README.md
└── LICENSE
```

Use PowerShell for Windows-native automation and GitHub Actions for automated testing.

### **2. Publish**

Publish the repository publicly on GitHub. Users can install the skill into a project and select their agent through Skills CLI.

```
npx skills add arshaan-abh/parallel-workspace --skill parallel-workspace
```

This ecosystem also supports discovery through [skills.sh](https://skills.sh/?utm_source=chatgpt.com) and compatibility with other coding agents.&#x20;

[image](https://www.google.com/s2/favicons?domain=https://github.com&sz=32)

GitHub

Use Skills CLI for distribution and Worktrunk for worktree management.

---

**Make Docker Compose an optional integration that the skill detects automatically.**

During `START-TASK`, the skill should:

1. Detect whether Docker is available and the project contains a Compose configuration.
2. Assign a unique `COMPOSE_PROJECT_NAME` per worktree.
3. Configure non-conflicting host ports.
4. Ensure containers, networks, volumes, and databases are isolated appropriately.
5. Register resources for ownership-aware cleanup.

During `END-TASK`, stop only the task's containers and preserve persistent data by default.

For projects without Docker, use native resource management instead.

Implement this through a reusable `scripts/docker.ps1` module. **Don't require users to Dockerize their projects or automatically modify their existing Compose configurations.**

---

I'd use a consistent `TASK-<ACTION>` convention.

| Command              | Purpose                                      |
| -------------------- | -------------------------------------------- |
| `TASK-START <name>`  | Create an isolated task environment.         |
| `TASK-RESUME <name>` | Resume an existing task.                     |
| `TASK-LIST`          | List all tasks across projects.              |
| `TASK-STATUS [name]` | Inspect progress and resources.              |
| `TASK-SYNC <name>`   | Synchronize with the base branch.            |
| `TASK-PAUSE <name>`  | Stop services while preserving changes.      |
| `TASK-FINISH <name>` | Validate and commit changes.                 |
| `TASK-MERGE <name>`  | Integrate changes into the target branch.    |
| `TASK-CANCEL <name>` | Abandon a task safely.                       |
| `TASK-CLEANUP`       | Release orphaned resources.                  |
| `TASK-DOCTOR`        | Diagnose environment and resource conflicts. |

Example:

```
TASK-START redesign-dashboard
```

I'd deliberately separate **FINISH** from **MERGE** to prevent uncontrolled integration conflicts.

---

Does this skill only work in Windows?

---

**Not necessarily.** The skill itself is platform-independent, but its supporting scripts determine compatibility.

| Implementation         | Windows | Linux | macOS |
| ---------------------- | ------- | ----- | ----- |
| Windows PowerShell 5.1 | ✅      | ❌    | ❌    |
| PowerShell 7           | ✅      | ✅    | ✅    |
| Python                 | ✅      | ✅    | ✅    |
| TypeScript + Node.js   | ✅      | ✅    | ✅    |

I'd recommend **TypeScript + Node.js + Worktrunk** for a globally published skill.

Node.js is already required by the Skills CLI. Use cross-platform libraries and platform-specific adapters where necessary, particularly for process management and port detection.

Prioritize Windows support initially, but design and test for all three platforms.

---

## First use and prerequisites

`TASK-START` is the first command after installation. It initializes the local registry as needed, checks for Worktrunk, and provisions the worktree using project overrides and detected defaults. It detects dependency and validation commands from the worktree and starts detected Compose services or configured native services. Existing configuration takes precedence over detection. Setup requires no project configuration file and preserves existing settings.

`TASK-DOCTOR` reports tooling health, the repository configuration location, and detected defaults. A missing Worktrunk executable produces an actionable install message. Installing or updating system tools requires explicit approval. Docker remains optional.

Port reservations use an atomic machine-wide lease store independent of the task registry. `PARALLEL_WORKSPACE_PORT_HOME` selects its location and must be shared by sessions that need to coordinate ports. Active, paused, and finished tasks keep their leases; merged, canceled, and removed tasks release them.

---

I'd prioritize these improvements before publishing:

| Improvement                                                               | Importance |
| ------------------------------------------------------------------------- | ---------- |
| Verify the agent is operating inside its assigned worktree before editing | 10/10      |
| Collision-aware, machine-wide port allocation                             | 10/10      |
| Concurrency-safe task registry with atomic locking                        | 10/10      |
| Safe recovery from interrupted tasks and failed initialization            | 10/10      |
| Resource ownership tracking and safe cleanup                              | 10/10      |
| Detect overlapping tasks and potentially conflicting changes              | 9/10       |
| Automatic dependency and environment detection                            | 9/10       |
| Automated cross-platform integration tests                                | 9/10       |
| Global configuration with per-project overrides                           | 9/10       |
| Automated testing before merging                                          | 9/10       |
| Dry-run mode for potentially destructive operations                       | 9/10       |
| Human-readable and JSON command output                                    | 8/10       |
| Browser session and cookie isolation                                      | 8/10       |

**Most importantly:** keep critical operations in deterministic, tested scripts—not AI-generated shell commands. The agent should coordinate the workflow; the scripts should enforce its correctness.

---

## Specification Precedence and Conflict Resolution

This specification contains requirements and design decisions accumulated
chronologically. When earlier and later sections conflict, the later
decision takes precedence.

- Treat newer decisions as revisions of earlier ones, not additional
  requirements.
- Preserve earlier requirements that remain compatible with newer decisions.
- Use TypeScript and Node.js as the primary implementation stack instead
  of PowerShell, allowing platform-specific adapters where necessary.
- Use `TASK-<ACTION>` as the canonical command naming convention
  (e.g., `TASK-START` instead of `START-TASK`).
- In agent chat, accept plain-language task requests and translate them
  into the `TASK-*` runner interface. Keep the runner commands available
  for terminal use and automation.
- Start a requested task once from the source worktree. When the current
  worktree is already the active task named by the request, verify it and
  continue there. Handoffs to another agent must identify that the task
  is already active and provide the assigned path.
- Resolve ambiguous or overlapping requirements consistently with the
  project's latest architecture and objectives.
- Request clarification when a material conflict cannot be resolved
  using these rules.

## Merged task cleanup (latest revision)

- `TASK-MERGE <name>` validates and fast-forwards the target base branch, then
  removes the merged task's worktree and branch by default.
- `TASK-MERGE <name> --keep-worktree` preserves the worktree and branch for
  inspection. Merged tasks release their registered host ports either way.
- Run a merge that will remove its worktree from the source worktree. A merge
  can still be previewed from the task worktree; use `--keep-worktree` to merge
  there without deleting the current directory.
- `TASK-MERGE <name> --dry-run` previews integration and cleanup, including
  ignored files that will leave with the worktree.
- `TASK-MERGE` preserves task data and task-scoped Compose volumes by default;
  `--purge-data` explicitly removes both during the merge.
- `TASK-CLEANUP <name-or-id>` removes one previously merged task.
  `TASK-CLEANUP --merged` removes all merged tasks and retained task-data records
  in the current project. Run removal from the source worktree. Both support
  `--dry-run` and purge task data and task-scoped Compose volumes by default.
  `--keep-data` preserves them.
- `TASK-CLEANUP` without a name continues to release records for missing
  worktrees and does not purge task data or Compose volumes. `TASK-CANCEL`
  remains the operation for abandoned, unmerged tasks.
- When worktree and branch cleanup succeeds but task data is retained, store a
  retained-data record outside the active task list. Explicit cleanup removes
  retained data and its task-scoped Compose volumes by default; `--keep-data`
  leaves the retained record available for later cleanup.
- Delete a merged branch only when its recorded revision is integrated into the
  base branch. If the task changed after merging, keep its branch and require
  the user to choose another cleanup path.

## Task-aware starts (latest revision)

- `TASK-START <name>` creates the local branch `task/<name>` without a generated
  suffix. If that branch already exists, refuse to start and report the collision;
  do not silently reuse the branch or generate an alternate name.
- Place each task worktree at `<registry>/tasks/<task-id>/<name>`. Keep the UUID
  parent as the unique task-data directory and use the task name as the final
  folder component so editor windows are distinguishable.
- Accept only Compose snapshots created with the current snapshot format. Do not
  migrate or resume snapshots created by older task runners; require a new task.
- Detect Compose from `compose.yaml` or `compose.yml`. Do not detect legacy
  `docker-compose.yml` or `docker-compose.yaml` filenames.
- A plain request to start a task gives the agent room to choose suitable
  runner options. Inspect the task goal and the project's instructions,
  configuration, stack scripts, and Compose setup before starting.
- When the user omits a task name, derive a short slug from the task goal and
  check the repository's existing tasks for a collision.
- Explicit user choices take precedence. Otherwise use the configured base or
  the runner's default, and add options only when the project and task support
  the choice.
- Let the runner start isolated Compose when the project enables it and Docker
  is available. Use `--skip-compose` when the task does not need those services
  or the Compose setup cannot be isolated safely. If required services cannot
  start safely, find a supported isolated alternative or report the task
  blocked before editing.
- Check Docker availability with `TASK-DOCTOR` when the task relies on Compose.
  A missing Docker engine is handled by the runner, but the agent must not
  assume required Compose services started. Do not pass `--skip-compose` only
  because Docker is unavailable.
- Open an editor window only when the user asks or the project workflow calls
  for it. Otherwise continue in the returned task worktree.

Do not reintroduce superseded decisions during implementation.
