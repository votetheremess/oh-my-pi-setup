# My oh-my-pi setup

This is how I run [oh-my-pi](https://github.com/can1357/oh-my-pi) (`omp`), a coding agent for the terminal, on every computer I use. The repository is the folder `~/.omp/agent` itself, so a computer is set up by putting it there, and git keeps it in step with the others.

## Set up a computer

Give this line to a coding agent on that computer, oh-my-pi or any other:

```text
Set up oh-my-pi on this computer. Read https://raw.githubusercontent.com/votetheremess/oh-my-pi-setup/main/SETUP.md whole and follow it.
```

The agent installs oh-my-pi from Homebrew, removes any other copy of it, brings these files in and checks the result. Logins, chats and project notes that are already there stay. It works on macOS and Linux.

## What is in it

- `RULES.md`: the hard rules, sent with every request: which model runs, how the agent writes, how it keeps project notes, how it works in a browser.
- `AGENTS.md`: how I like to work: when to stop and when to go on, checks, git, research, helper agents, design.
- `PERSONALITY.md`: the writing style, in place of oh-my-pi's own terse one.
- `config.yml` and `mcp.json`: the settings and the tool servers.
- `extensions/`: four add-ons.
  - `highway.ts` keeps a short state file for each project, the highway. It puts the file into every new, resumed or shortened chat, and has the agent bring it up to date before a chat is shortened. How it works: `reference/highway-addon-repair.md`.
  - `model-guard.ts` asks before a chat runs on another model than the chosen one.
  - `auto-continue.ts` goes on when the provider's safety check interrupts a reply, up to three times in a row.
  - `refusal-diagnostics.ts` records what surrounds such interruptions, only when switched on.
- `skills/` and `managed-skills/`: instructions that a chat opens when it needs them. Most of those in `skills/` were made by others: `skills/LICENSES.md`.
- `tests/`: tests of the add-ons that need no model.
- `scripts/check-public.sh`: runs before every commit and push, and refuses keys, mail addresses and names that must stay private.

## What is not in it

Everything that belongs to one computer or one person stays on that computer: logins, chats, project notes, and the file `AGENTS.local.md`, which holds what an agent should know about the computer, its owner and their projects. `.gitignore` lets in only the files it names.
