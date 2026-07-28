---
name: gh-flow
description: Work on every new feature or issue in a dedicated git flow feature branch off develop. Never commit on develop or master unless the user explicitly says so. Use whenever starting a new feature, fixing a GitHub issue, or when the user asks to begin new work. Supports `/gh-flow start` (open a new feature branch) and `/gh-flow finish` (checks → commit → git flow finish).
allowed-tools: Bash(git:*), Bash(gh:*), Bash(pnpm:*), Read, Glob
---

# gh-flow

Every new feature or issue gets its own git flow feature branch off `develop`. **Never** work directly on `develop` or `master` — only on an explicit user order.

## Subcommands

The skill is invoked as `/gh-flow <subcommand>`. Route on the argument:

| Argument | Meaning |
|---|---|
| `start` (or `start {ID}` / `start {slug}`) | Begin a new task → create & switch to a feature branch. Run [**Start**](#start). |
| `finish` | The task is complete → run checks, commit, and `git flow feature finish`. Run [**Finish**](#finish). |
| _(none / other)_ | Infer from context: no feature branch yet → **Start**; on a feature branch with work done → **Finish**. If ambiguous, ask the user. |

---

## Start

Open a dedicated feature branch for the new task.

### Before touching any code

1. `git branch --show-current`
2. Already on a feature branch that matches the task → continue on it (no new branch).
3. On `develop` or `master` → do **not** commit. Create the branch first.

### Branch naming

This repo has git flow configured (`gitflow.prefix.feature = feature/`), so **every** branch carries the `feature/` prefix:

| Case | Branch |
|---|---|
| GitHub issue | `feature/{ID}-{short-kebab-slug}` (title via `gh issue view {ID}`) |
| Generic feature | `feature/{short-kebab-slug}` |

> A bare `issue-3-foo` branch (no prefix) is **not** a git flow branch — `git flow feature finish` won't find it. One such branch already exists in the history; don't add more.

### Create the branch

```bash
git checkout develop && git pull
git flow feature start {ID}-{slug}      # → feature/{ID}-{slug}
```

Without the `git flow` extension, `git checkout -b feature/{ID}-{slug}` is the equivalent — note the prefix goes in the name here, but **not** in the `git flow` command.

Parallel issues → one worktree per branch, so they don't fight over the checkout:

```bash
git worktree add ../{repo}-{slug} feature/{ID}-{slug}     # {repo} = current repo dir name
```

---

## Finish

Wrap up a completed task on the current feature branch.

### 1. Checks green

The repo's checks must be green before committing — read `package.json` scripts for the exact commands. In a worktree with a non-standard `node_modules`, call the binaries directly (`./node_modules/.bin/…`). Paste the output; never claim "done" without it.

### 2. Commit

Commit the work with a message that references `#{ID}` for issue work.

### 3. Merge into `develop`

Only when complete and green:

```bash
git flow feature finish {ID}-{slug}      # or: git merge --no-ff
```

Ask the user first whether they want a **PR** instead of a direct merge — never auto-merge.

### 4. Clean up

```bash
git worktree remove ../{repo}-{slug}     # if a worktree was used
```

Delete the merged branch.

---

## Rules

- Never commit, push, or merge into `develop` or `master` without an explicit user instruction.
- One branch per feature/issue.
- Never auto-merge — hand back for review/PR.
