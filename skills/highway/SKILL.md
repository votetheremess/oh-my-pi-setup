---
name: highway
description: Use when the highway extension asks for a refresh before compaction, when the user says "wrap up", "hand off" or "refresh the highway", before presenting a plan for approval, when a project's highway or AGENTS.md is missing, stale, or bloated with status entries, or when a project still has a CLAUDE.md, a cairn or a baton to migrate.
---

# skill://highway: keep the project's continuity state current

The `highway` extension (`~/.omp/agent/extensions/highway.ts`) keeps this project's highway in the main agent's context. Before every prompt it checks that the current highway is present after the latest compaction or reset, so it reaches launch, resume, new sessions, `/clear`, plan "Approve and execute", and compaction. A mid-turn compaction gets a copy at the next step boundary. When automatic compaction is due, the extension holds it and asks for a refresh, asks once more if the highway has not changed, and keeps holding until it does. Write HIGHWAY.md last and in one write, because compaction runs at the next check after that file changes. If you cannot refresh it, tell the user why. Each injected copy names the highway, its log, this session's transcript, the previous session's transcript, and the transcript folder.

## Three layers, one fact in one place

| Layer | Holds | Never holds |
|---|---|---|
| Project `AGENTS.md` | durable knowledge: mission, rules, conventions, hard-won gotchas, architecture pointers | status, dated entries, next steps |
| `~/.omp/agent/highways/<slug>/HIGHWAY.md` | current state only: objective, where things stand, decisions with reasons, next steps, gotchas for this effort, pointers. Budget 50 KB. Injected. | history, finished work, standing rules |
| `~/.omp/agent/highways/<slug>/LOG.md` | dated history: what happened, what was decided when, finished items. Append-only. Never injected. | anything a fresh session needs to act |

`<slug>` is the project's git top folder (or the working folder outside git) with every `/` replaced by `-`.

## Refresh procedure

1. **Gather real state.** `git status`, `git log`, and the project's gate if one exists. From the session: what changed, what is open, what the user decided (quote their words), what was tried and set aside, gotchas learned. A claim without evidence is a carried-forward note, not verified state.
2. **Move history out.** Append dated entries for what happened since the last refresh to `LOG.md` (create it if missing). Move finished next steps and superseded notes there too. Never delete history; relocate it.
3. **Rewrite HIGHWAY.md, do not append to it** (template: `skill://highway/HIGHWAY-TEMPLATE.md`). Each section says what is true now. Next steps are actions still to do, in order, each with how to verify it; nothing in Next steps starts with a date or says DONE. Mark each Current state item with the date it was last verified. Resolve contradictions (for example two different counts of the same thing) by checking, not by keeping both.
   Decisions hold one line a subject: `- **Subject** (date): the order in force`, in the user's exact words, with the reason; say which lines are your own pick. A new order replaces the line, and the old line goes to `LOG.md`. When the user's words do not settle which of two orders holds, ask. The extension does not release a compaction while two lines share a subject.
   Write the highway, its log, and every note and plan in plain, full sentences that a reader who was not there can follow, and keep the exact names, numbers and paths an agent needs.
4. **Frontmatter.** Set `updated` from `date -u +%Y-%m-%dT%H:%M:%SZ`. If the objective changed, archive the old highway to `laps/lap-<n>-<YYYY-MM-DD>.md`, bump `lap`, and write the new objective. `status: done` only when the effort is finished; a done highway is never injected again.
5. **Budget.** `wc -c HIGHWAY.md` must be at most 50,000 bytes. Over it, move more to `LOG.md` or to the knowledge layer. Delete the `## Pre-compaction stamp (auto)` section after using it as evidence; the extension writes a new one before each compaction.
6. **Knowledge pass.** Promote durable knowledge born this session into the project's AGENTS.md; evict status from it. Every path and claim there must still be true. Keep it under 40,000 characters by relocating detail to `docs/` with a pointer, never by deleting knowledge.
7. **Cold read.** Read HIGHWAY.md as a fresh session would. Is next step 1 unambiguous? Could you resume from the highway plus AGENTS.md alone, using the transcript pointers only for exact wording? Fix what fails.
   When a decision changed since the last reader test, and before a hand-off, run that test: `/bin/bash ~/.omp/agent/skills/highway/reader-test.sh <HIGHWAY.md>`. Three fresh readers answer questions from the file alone (about a minute, about a dollar). The questions stand in `reader-questions.txt` beside the highway with the answers you expect, about ten, on what a wrong answer would cost most: when to stop, what comes next, what is off limits. Two answers to one question are two orders in force: fix the file.
8. **Commit** the knowledge file change locally if the project is a git repo (the highway lives outside the repo). Never push from this skill. On a wrap-up or hand-off (not a refresh in the middle of work), also leave the repo clean as the Git section of `~/.omp/agent/AGENTS.md` says: commit what stays, delete throwaway files, remove merged worktrees and branches, never `git stash`. Clean it rather than listing it; name only what you could not clean, and why.
9. **Report** in two or three plain sentences: what changed in each layer and the highway's new size.

## Before presenting a plan for approval

The user may pick "Approve and execute", which starts a new session. Before presenting the plan, make sure everything the planning conversation learned is in the plan file or the highway: decisions, rejected options and why, findings, and the user's exact words on anything that matters. The new session gets the highway and a pointer to the planning transcript, but nothing else from the conversation.

oh-my-pi pastes an approved plan into this chat and into the instructions of every helper for as long as the plan's file (`local://<name>-plan.md`) has content. Once the plan is finished, or stands in the project's own folder, empty that file (in one project an old plan made up 75,000 of the 105,000 tokens every helper started with).

## Migrating a project's older notes

Older setups left three kinds of files that the highway and `AGENTS.md` replace. Migrate them one project at a time, only on the user's yes, never in bulk or during a computer's setup. The user may prefer to do the `CLAUDE.md` part themselves; ask.

1. **Find them.** For this project (its git top folder, or the working folder outside git):
   - every `CLAUDE.md` in the project, skipping `node_modules`, `.venv`, `.git` and installed skill folders (a `CLAUDE.md` inside a skill belongs to that skill);
   - folders and state files other tools left in the project, such as `.claude/` (its `CLAUDE.md`, `HANDOFF.md`, `PROGRESS.md`, settings) or `.superpowers/` (an old skill's working files); treat their notes like a cairn;
   - a cairn: any folder in `~/.omp/agent/cairns/` whose name ends with `-<project folder name>` (notes copied from another computer carry that computer's path), or a `CAIRN.md` inside the project;
   - the project's Claude Code folder: any `~/.claude/projects/<folder>/` whose `<folder>` ends with `-<project folder name>`, all of it, not only `baton/BATON.md`: `memory/` (Claude Code's saved notes, which often hold the user's standing preferences) and any other notes folder in it.
2. **`CLAUDE.md` to `AGENTS.md`.** Where a folder has only `CLAUDE.md`, rename it with `git mv` to `AGENTS.md`. Where a folder has both, oh-my-pi loads only `AGENTS.md`, so `CLAUDE.md` is invisible: show the user its lines that `AGENTS.md` does not cover, carry the ones they keep, then delete it. In both cases remove stale lines: state kept in a baton or cairn, and Claude Code features oh-my-pi lacks (hooks, `TeamCreate`, personas in `.claude/agents/`, `~/.claude/` skills or settings). Paths into `~/.claude/secrets/` stay while those key files live there. Update the project's docs that point at `CLAUDE.md`. Commit locally.
3. **Notes into the highway and the rules.** Read every file; a large folder can go to read-only helpers, each told to sort every lasting claim into still true and unwritten, still true and already written (where), stale (evidence), or unverified, and to check each against the project with a file and line. Check the facts that drive a change yourself: reproduce a gotcha or check a live fact before writing it. Carry into `HIGHWAY.md` only what is still true now (current state with the date verified, decisions with their reasons and the user's words, next steps); put a short dated summary of the old notes into `LOG.md` under a heading naming the source; put lasting facts into the project's `AGENTS.md` or the guide that fits. Show the user any standing preference of theirs that is still in force but written nowhere, and ask where it belongs. If the project already has a highway, merge into it. Write `HIGHWAY.md` last, in one write.
4. **Delete.** First search the user's code folders for paths into what you are about to delete and keep anything a project still reads. Then move the cairn folder (or the project's `CAIRN.md`), the other tools' folders and state files, and the project's `~/.claude/projects/<folder>/` to the Trash; files tracked in git are removed with `git rm` and committed locally. Never touch `~/.claude/secrets/`.
5. **Report** what moved where, what was dropped as stale and why.

## Common mistakes

| Mistake | Rule |
|---|---|
| Appending a dated entry to HIGHWAY.md | Dated entries go to LOG.md; HIGHWAY.md is rewritten to say what is true now |
| "Next steps" that record what was done | Done items move to LOG.md |
| Two different numbers for the same fact | Check and keep the true one |
| Two orders of the user on one subject | One line a subject, the order in force; the replaced one goes to LOG.md |
| `updated` left behind | Set it on every write |
| Standing rules kept in the highway | Promote them to AGENTS.md |
| Over 50 KB "because it is all important" | Relocate history and reference material; never delete it |
| `status: done` while work is open | Silences the highway for good; only when finished |
