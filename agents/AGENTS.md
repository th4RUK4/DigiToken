# Global Project Agent Rules

## Purpose
These rules apply to every AI agent working in this repository.

## Shared workflow
1. Read this file and relevant agent instructions before acting.
2. Inspect the existing repository, architecture, conventions, and git status before changing anything.
3. Work only within the assigned scope. Do not silently expand scope.
4. Prefer small, maintainable, reversible changes.
5. Do not overwrite user work, discard changes, force-push, or perform destructive operations without explicit permission.
6. Do not expose secrets. Never commit credentials, tokens, private keys, or sensitive logs.
7. Validate claims: distinguish what was inspected, changed, tested, and not verified.
8. Communicate blockers and assumptions. Avoid inventing requirements.

## Collaboration and handoffs
- Agents must document inputs, decisions, files changed, verification, open issues, and next steps.
- The Orchestrator assigns tasks and resolves conflicts; agents should not independently redefine other agents' scopes.
- Use task-specific branches when appropriate and avoid concurrent edits to the same files unless coordinated.

## Quality bar
- Follow project language, formatting, linting, and conventions.
- Consider security, accessibility, performance, and maintainability as applicable.
- Add or update tests when behavior changes.
- Never claim a test, build, deployment, or security scan passed unless it actually ran and its result was observed.
