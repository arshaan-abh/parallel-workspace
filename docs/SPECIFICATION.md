Use **Worktrunk + VS Code + Codex**.

1. Install Worktrunk.
2. Create a separate Git worktree for each agent.
3. Configure Worktrunk hooks for automatic port assignment, dependency installation, and process cleanup.
4. Open each worktree in a separate VS Code window.
5. Start a Codex session in each window.

For database and service isolation, optionally add Docker Compose.

**No WSL migration is necessary.** You can also access Windows projects from WSL through `/mnt/c/`, although native Windows tooling is preferable when keeping your projects on Windows drives.

---

Ok, how about a skill that helps the agents to flawlessly use this technique? With special commands (in the prompt) like "START-TASK task-name" and "END-task task-name". Or something similar to that?

---

**Yes. This is an excellent use case for a custom Codex skill.** I'd call it `parallel-workspace` and give it these commands:

| Prompt command       | Automated behavior                                                 |
| -------------------- | ------------------------------------------------------------------ |
| `START-TASK <name>`  | Create worktree, branch, environment and allocate available ports. |
| `RESUME-TASK <name>` | Restore an existing task's workspace.                              |
| `LIST-TASKS`         | Show active tasks, branches, ports and status.                     |
| `SYNC-TASK <name>`   | Synchronize with the base branch and identify conflicts.           |
| `END-TASK <name>`    | Test, commit and prepare changes for integration.                  |
| `CANCEL-TASK <name>` | Safely clean up an abandoned task.                                 |

### **Recommended implementation**

- `SKILL.md`**:** workflow instructions and agent coordination rules.
- **PowerShell scripts:** deterministic resource allocation, validation and cleanup.
- **Worktrunk:** underlying worktree management.
- **Shared task registry:** track resource ownership across agents and projects.

Example prompt:

```
$parallel-workspace START-TASK redesign-login

Redesign the login page.
```

**Important:** Scripts should enforce isolation, rather than relying solely on agent instructions. Creating a worktree also requires ensuring the agent actually operates within that worktree—not its original VS Code workspace.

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

Publish the repository publicly on GitHub. Users can then install your skill globally with:

```
npx skills add username/parallel-workspace -a codex -g
```

This ecosystem also supports discovery through [skills.sh](https://skills.sh/?utm_source=chatgpt.com) and compatibility with other coding agents.&#x20;

[image](https://www.google.com/s2/favicons?domain=https://github.com\&sz=32)

GitHub

**My recommendation:** use Skills CLI for scaffolding and distribution, Codex's built-in `$skill-creator` for authoring, and Worktrunk as the underlying worktree manager. You don't need a full application framework.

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

It should have a init command as well right? For installing the needed stuff.

---

**Yes. I'd add two initialization commands**, separating machine-wide setup from project-specific setup.

| Command       | Purpose                                                                                                     |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| `TASK-INIT`   | Detect OS, check dependencies, offer to install missing tools, and initialize the global resource registry. |
| `TASK-SETUP`  | Detect project stack, configure environment isolation, ports, services and lifecycle hooks.                 |
| `TASK-DOCTOR` | Diagnose dependencies and configuration problems.                                                           |
| `TASK-UPDATE` | Update managed dependencies and tooling.                                                                    |

`TASK-START` should automatically detect whether initialization is needed.

Both initialization commands should be **idempotent**, preserve existing configurations, and request approval before installing system-level dependencies. Docker should remain optional.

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
- Resolve ambiguous or overlapping requirements consistently with the
  project's latest architecture and objectives.
- Request clarification when a material conflict cannot be resolved
  using these rules.

Do not reintroduce superseded decisions during implementation.
