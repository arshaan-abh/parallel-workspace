---
name: parallel-workspace-verification
description: Verify changes in an isolated parallel-workspace task, exercise a browser with its task profile, or run the integration checks for parallel-workspace itself.
---

# Project verification

Use the assigned worktree and the target project's test instructions. Select checks that exercise the changed behavior and the workflows it touches. Run checks in the sandboxed task session when possible. For an authorized check that needs host access, use `TASK-RUN <name> -- <program> [args...]` from the assigned worktree in the host terminal. Review unfamiliar checks before running them with host permissions. Keep task lifecycle operations in `TASK-*`. `TASK-FINISH` and `TASK-MERGE` use the configured validation independently of this checklist.

## Browser checks

1. Use `TASK-STATUS <name> --json` to resolve the current local service URL. Use disposable fixtures or the project's dedicated test account.
2. From the assigned worktree, launch Chromium with `TASK-BROWSER <name> -- <chromium-executable> <url>`. Use the task profile for that session and leave personal profiles and unrelated browser sessions alone.
3. Check the user flow that changed. When verifying profile isolation itself, write a persistent test cookie in one task, reopen that profile to confirm persistence, and open the same origin in a second task to confirm the cookie is absent.

## When changing parallel-workspace itself

Run `npm run format:check`, `npm run lint`, `npm run typecheck`, and the repository's `npm test`. For behavior that depends on a real tool, enable the matching opt-in integration check in the [development guide](../../../README.md#development). Report any environments skipped by the runner. The browser test uses a real Chromium executable and a local test endpoint.
