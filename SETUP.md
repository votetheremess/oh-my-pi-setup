# Setting up oh-my-pi on a computer

This guide is for an AI coding agent. The user gave it to you to set up oh-my-pi (`omp`) on the computer you run on, or to bring an older setup up to date. Read it whole before the first step, then follow the parts in order. You need nothing from anywhere else.

When you are done:

- `omp` comes from Homebrew, whatever version or kind of install was there before, and no other copy of it is left;
- `~/.omp/agent` is a clone of this repository, with the logins, chats and project notes that were there still in it;
- what belongs to this computer alone stands in files that never leave it.

## Rules for this job

- Do the steps yourself, without asking for each one. The user is needed for three things: Homebrew's installer if it is missing (part 2), the restart (part 5) and sign-ins (part 7). Whatever you want to ask them besides goes on a list, and they get all of it at once at the end (part 8). Until they answer, what the question is about stays as it is.
- Write to them in short, plain, complete sentences, and say what a name means that they may not know. A command they have to type gets a block of its own, written for their shell. In fish, for example, `set -x NAME value` stands in place of `export NAME=value`. The commands in this guide are for bash, and you run them.
- Nothing of theirs gets lost. Part 3 makes a backup folder first, and whatever you take out later is moved into its `taken-out` folder, not deleted. A program is removed by the package manager that installed it.
- Never read, print or copy a key, token or password. The logins are in `~/.omp/agent/agent.db`: leave that file alone.
- This repository is public. Nothing of this computer goes into it: no name of a person, company, customer, project or computer, no address, nothing the user said.
- Leave alone what belongs to a project (a repository's own `AGENTS.md`, `.omp/`, `.claude/`), other agent programs with their folders, and any checkout of oh-my-pi's source.
- If you are an oh-my-pi chat yourself, the new `RULES.md` may reach you in the middle of the job. Until the restart in part 5 this guide goes before it, also about the model.
- When a step fails, stop, say what failed and why, and wait. Do not work around it in silence.

## 1. Look, and change nothing

```bash
uname -sm; . /etc/os-release 2>/dev/null && echo "$PRETTY_NAME"; echo "$SHELL"

# Homebrew, on the path or at its usual places
command -v brew; ls -d /opt/homebrew /usr/local/Homebrew /home/linuxbrew/.linuxbrew 2>/dev/null

# every omp that each shell finds, in the order it finds them; a function or an alias shows here too
for s in bash zsh fish; do command -v $s >/dev/null && echo "== $s" && $s -lic 'type -a omp' 2>/dev/null; done

# who installed it
brew list --versions omp 2>/dev/null
PATH="$PATH:$HOME/.bun/bin" bun pm ls -g 2>/dev/null | grep oh-my-pi
npm ls -g --depth=0 2>/dev/null | grep oh-my-pi
mise ls 2>/dev/null | grep -i oh-my-pi
nix profile list 2>/dev/null | grep -i oh-my-pi
ls -l ~/.local/bin/omp ~/.bun/bin/omp /usr/local/bin/omp 2>/dev/null

# what runs right now
ps -axo pid=,command= | grep -E '[/ ]omp( |$)|pi-coding-agent|__omp_worker|browser-relay' | grep -v grep

# what is there already
ls -A ~/.omp/agent 2>/dev/null
git -C ~/.omp/agent remote get-url origin 2>/dev/null; git -C ~/.omp/agent status -sb 2>/dev/null | head
```

When `origin` is already this repository (`votetheremess/oh-my-pi-setup`), the files are in place. Do part 4 when `AGENTS.local.md`, `private-words.txt` or `git -C ~/.omp/agent config core.hooksPath` is missing, and parts 2, 5 and 6 when omp does not come from Homebrew alone. Otherwise go to "Keeping a computer up to date".

Tell the user in a few sentences what you found and what will happen: they will have to quit their oh-my-pi chats once on the way, and must open no new one until you say so. Then go on.

## 2. Install oh-my-pi from Homebrew

1. Without Homebrew, the user has to install it, because its installer asks for their password. Give them this command, then do what it prints under "Next steps", so that their shells find `brew`:

   ```bash
   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
   ```

2. Install omp, or bring Homebrew's copy to the newest version. The variable keeps the folder of the old version, which an open chat may still run from:

   ```bash
   eval "$( { command -v brew || ls /opt/homebrew/bin/brew /usr/local/bin/brew /home/linuxbrew/.linuxbrew/bin/brew; } 2>/dev/null | head -1 | sed 's/$/ shellenv/' | sh )"
   brew update --quiet
   if brew list --versions omp >/dev/null 2>&1; then
     HOMEBREW_NO_INSTALL_CLEANUP=1 brew upgrade can1357/tap/omp
   else
     brew install can1357/tap/omp
   fi
   brew list --versions omp
   OMP="$(brew --prefix)/opt/omp/bin/omp"; echo "$OMP"
   ```

   The last line prints the full path of Homebrew's program. It works even where Homebrew says that it could not link `omp` because a file is in the way; part 6 settles that.

3. Do not start the new program yet, and do not remove the old one. You may be running from it, and all open chats share one background program with it.

## 3. Back up, then bring this repository in

Where there is no `~/.omp/agent`, clone it and go on with part 4:

```bash
git clone https://github.com/votetheremess/oh-my-pi-setup.git ~/.omp/agent
```

Everywhere else, back up first. A former repository in that folder goes into the backup under another name: its history can hold private things, so it is never pushed anywhere again.

```bash
cd ~/.omp/agent && B=~/.omp/agent-backup-$(date +%Y-%m-%d-%H%M) && mkdir "$B" && chmod 700 "$B"
for p in .gitignore .mcp.json *.md *.yml *.json extensions reference skills managed-skills agents commands prompts rules hooks tools tests scripts; do
  if [ -e "$p" ]; then cp -a "$p" "$B/"; fi
done
[ -e .git ] && mv .git "$B/git-old"
mkdir "$B/taken-out"; ls -A "$B"; echo "B=$B"
```

The commands below use `$B`. Set it again in a new shell.

Then turn the folder into a clone. This writes the repository's files over the old ones and leaves everything it does not know where it is: logins, chats, project notes (`highways/`), skills of this computer.

```bash
git init -q -b main && git remote add origin https://github.com/votetheremess/oh-my-pi-setup.git && git fetch -q origin && git checkout -q -f -B main origin/main && git status -sb
```

Now go through what the old setup had and the new one does not:

```bash
git status --short --ignored | sed -n 's/^!! //p'     # everything here that the repository does not know
diff "$B/config.yml" config.yml; diff -rq "$B/extensions" extensions
for d in skills managed-skills reference; do diff -ru "$B/$d" $d | grep -v '^Only in'; done     # what your own versions of shared files said
git --git-dir="$B/git-old" log --oneline main..origin/main 2>/dev/null | head     # newer versions that were fetched and never put in place
```

- **Skills and pages** (`skills/`, `managed-skills/`, `reference/`): keep what is about this computer or the work done on it. Take out what is only about another computer, or about a company or project that is not worked on here. Of a page that covers several computers, keep this one's lines. When you cannot tell, keep it and ask. Where the last command above shows commits, take the newest version of a file you keep: `git --git-dir="$B/git-old" show origin/main:<path>`.
- **Shared files that said something about this computer** (skills, pages, `AGENTS.md`, `RULES.md`): the new versions leave it out. What still holds goes into `AGENTS.local.md` (part 4), such as which browser profile is for what.
- **Add-ons** (`extensions/`): oh-my-pi loads every file in that folder. `cairn.ts` is a former version of the highway: take it out. Any other one stays, and goes on the list of questions.
- **Tool servers**: a server that only the old `mcp.json` has goes into `~/.omp/agent/.mcp.json`, which omp reads beside the shared `mcp.json`. An entry can hold a key, so move it with a small program that prints nothing but its name, then `chmod 600 .mcp.json`. Leave out a server whose program is not on this computer, and put it on the list of questions.
- **Settings**: `config.yml` holds the user's choice for every computer, so the new value stands, the model included. Put an old value back only where it belongs to this computer, such as a path or a device. Such a line stays uncommitted.
- **Helper agents** (`agents/`) and anything else you cannot place stay, and go on the list of questions.

## 4. This computer's own files

These three stay here. `.gitignore` keeps them out of the repository.

1. **`~/.omp/agent/AGENTS.local.md`**: what is true only on this computer, or about the user. It loads into every chat beside `AGENTS.md`. Take it from the old files in the backup: every line of the old `AGENTS.md`, `RULES.md` and pages that is personal, or about this computer or the work done here, and that the new files no longer say. Leave out what belongs to another computer, or to a company that is not worked on here. Where an old note and the computer disagree, write what you found on the computer, and put the note on the list of questions. Without old files, find out the first two points yourself; the third is a question. Keep it short, in this form:

   ```markdown
   # This computer

   What is true only here, or about the user. This file is not in the shared repository and never goes into it.

   - The computer: <what it is, its system, its shell, where projects are>.
   - The user's time zone: <such as America/New_York>.
   - Work done here: <projects and companies, and whose rules hold where>.
   - <Which page in `~/.omp/agent/reference/` to read, and when.>
   - <The browser and the accounts here, and which sign-ins an agent may do itself.>
   ```

2. **`~/.omp/agent/private-words.txt`**: the names that must never be published, one a line: the user and everyone they work with, their companies, customers, projects, computers, servers and mail domains. Take them from `AGENTS.local.md`, the old files in the backup, the project folders, `hostname` and `git config --global user.name`. Leave out words that are also ordinary ones, and `votetheremess`, whose repository this is. Tell the user how many there are; do not print them.

3. **The repository's own git settings**, so that every commit and every push is checked:

   ```bash
   cd ~/.omp/agent
   git config user.name votetheremess
   git config user.email 73218947+votetheremess@users.noreply.github.com
   git config commit.gpgsign false              # a signature would show a key of this computer
   git config core.hooksPath scripts/git-hooks
   bash scripts/check-public.sh && echo "the check runs"
   ```

Then write `notes.md` into the backup folder (on a new computer: `~/.omp/setup-notes.md`), for whoever goes on after the restart: the other installs of omp from part 1 and how each was made, what you kept, took out or put back and why, and the list of questions for the user.

## 5. The user restarts oh-my-pi

Another agent program than oh-my-pi asks the user to quit every oh-my-pi chat, and then goes on with part 6 itself.

An oh-my-pi chat runs from the old program, so a new chat has to finish the job. Tell the user this, with the real paths in place of the ones in angle brackets, and stop there:

1. Quit every oh-my-pi chat on this computer, in every window, this one too. A chat of an old version can fail to save itself once the new version has started.
2. Open a new terminal window and start Homebrew's program by its full path: `<the path from part 2>`
3. Where oh-my-pi was never signed in: type `/login` and choose Anthropic.
4. Send this message: `Go on with part 6 of ~/.omp/agent/SETUP.md. The notes are in <the notes file from part 4>.`

Keep your questions out of this message. They are in the notes, and the new chat asks them at the end.

## 6. Remove every other oh-my-pi

In a new shell, run the `eval` line of part 2 again, and set `B` to the backup folder that the notes name.

Make sure first that nothing still runs from an old install, your own chat above all: the `ps` line of part 1 shows the program of each process. End an old background program that was left behind (`__omp_worker_daemon`, `browser-relay`) with `kill`.

Then remove each install that part 1 found:

| How it was installed | How it goes |
|---|---|
| with bun, npm or oh-my-pi's install script | `curl -fsSL https://omp.sh/install \| sh -s -- --uninstall`. It has bun or npm remove their copy, takes out the program in `~/.local/bin` and what an update left behind, and keeps `~/.omp`. Never add `--purge`, which deletes `~/.omp`. |
| mise | `mise unuse -g <the name that "mise ls" shows>` |
| Nix | `nix profile remove <the name that "nix profile list" shows>`, or its line in the user's Nix configuration |
| a function, an alias, a link or a script named `omp` | read it; take it out when it leads to an old install |

Three things stay: a copy that a page of this computer names as still needed, a wrapper that starts Homebrew's program, and what bun or npm keep in their caches.

Then let Homebrew link its own and drop its old versions:

```bash
brew link omp; brew cleanup omp          # "Already linked" is fine
ls -l "$(brew --prefix)/bin/omp"         # must be a link into Cellar
for s in bash zsh fish; do command -v $s >/dev/null && echo "== $s" && $s -lic 'type -a omp' 2>/dev/null; done
```

Every shell must now find Homebrew's program and no other. The same path twice is fine. If a shell finds none, it lacks Homebrew's `shellenv` line (`brew help shellenv` has it for each shell).

## 7. Sign-ins

These are the user's to do. Never ask for a password or a key in the chat. Look first at what is signed in already: `omp usage` lists the model accounts, and `/mcp` in a chat the tool servers. Then name only what is missing:

- Claude: `/login`, then Anthropic.
- Web search: `/login exa`.
- Tool servers: `/mcp reauth exa-agent` and `/mcp reauth context7`, then approve the page that opens. The same for each server in `.mcp.json` that wants a sign-in.
- The browser, only when they want agents to work in it. `omp browser-relay install` writes oh-my-pi's add-on into the browser and restarts a browser that is open, so this goes on the list of questions. It takes the profile that was used last; for another one add `--profile=<its folder>`, once for each profile. A computer that comes from oh-my-pi 18 or older needs this step again: the user removes the old add-on in the browser first, and an old `browser.relayUrl` in a settings file goes, because it names a port that no longer exists. More: `skill://omp-browser-relay-debugging`.

## 8. Check, then report

```bash
omp --version; brew list --versions omp                       # the same version
git -C ~/.omp/agent status -sb                                # level with origin/main, at most config.yml changed
omp config get retry.modelFallback; grep '^enabledProviders' ~/.omp/agent/config.yml    # false, and an empty list
cd ~ && omp render-system > /tmp/omp-system.txt
for t in '# Hard rules' '# How I work' '# This computer' 'the way a good colleague talks' 'terse engineer'; do echo "$(grep -c "$t" /tmp/omp-system.txt)  $t"; done   # 1, 1, 1, 1 and 0
rm /tmp/omp-system.txt
```

In an oh-my-pi chat, three more:

- `git stash`, typed in a throwaway repository, is refused with "Blocked by bash pattern".
- `/highway` answers, and oh-my-pi showed no error of an add-on when it started.
- In a project that has a highway (`ls ~/.omp/agent/highways`), a new chat opens with the note "This is the project highway", and the status line shows "Highway".

Then tell the user in a few sentences: the version, what was removed, what stayed on this computer only, where the backup is (it can go once they are content), and which sign-ins are left for them. Say what you could not check. End with your list of questions, each with your own suggestion.

## Keeping a computer up to date

1. Bring the files up to date. A plain `git pull` would silently write over a file of this computer that the repository has since begun to share; this refuses instead:

   ```bash
   cd ~/.omp/agent && git fetch -q origin && git merge --ff-only --no-overwrite-ignore origin/main
   ```

   When it refuses because `config.yml` was changed here: copy that file aside, `git checkout -- config.yml`, merge again, and put this computer's own lines back.
2. omp itself: `~/.omp/agent/reference/highway-addon-repair.md`, "Updating omp". It says in which order, because open chats are in the way.
3. Changed rules reach an open chat with `/reload`, a changed add-on only when the chat is started again.

## Changing the shared setup

A change here reaches every computer, and everyone can read it.

1. Bring the files up to date first (above), so that you change the newest version.
2. Write the change without anything private: no names, no quotes, no dates. To say what something was tested on, name the program's version. What only this computer needs goes into `AGENTS.local.md` or a page in `reference/` that `.gitignore` does not name.
3. A new file is shared only when `.gitignore` names it. A skill made by others also gets its line in `skills/LICENSES.md`, with its license.
4. Stage it, and read the whole `git diff --cached` as a stranger would: the check knows only patterns and the listed words, and sees nothing in a picture. Then run `bash scripts/check-public.sh`.
5. Commit with `TZ=UTC git commit`, so that it does not show the user's time zone, and with a message that says nothing private either. Then push. git runs the check again before both.

Pushing needs a sign-in of the repository's owner on GitHub: `gh auth login`, or an SSH key with `git remote set-url --push origin git@github.com:votetheremess/oh-my-pi-setup.git`. Where there is none, say so.
