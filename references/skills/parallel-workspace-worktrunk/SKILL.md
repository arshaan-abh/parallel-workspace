---
name: parallel-workspace-worktrunk
description: Diagnose Worktrunk behavior used by the parallel-workspace runner.
---

# Worktrunk integration

Worktrunk creates and removes the runner's Git worktrees. Use runner commands for registered task lifecycle operations; direct `wt switch`, `wt merge`, or `wt remove` calls can leave task state out of sync.

The runner uses `wt step copy-ignored --require-include` before dependency installation and service startup. Only gitignored files selected by `.worktreeinclude` or Worktrunk's `step.copy-ignored.include` setting are copied. With no allowlist, no files are copied.

Run `doctor` to check the required Worktrunk version and get an install or upgrade command. Review the command and let the user run it. For current Worktrunk syntax and configuration details, use `wt --help` or the [Worktrunk documentation](https://worktrunk.dev/).
