#!/bin/bash
# Refuses what must not be published. This repository is public, and agents on several computers push to it.
#
#   bash scripts/check-public.sh             looks at what is staged (every file of the next commit)
#   bash scripts/check-public.sh <commits>   looks at what a push would publish, for example origin/main..HEAD
#
# git runs it by itself before every commit and every push (scripts/git-hooks, switched on as SETUP.md says).
# It looks for keys and tokens, mail and IP addresses, home folders that carry a user's name, dates (a dated note
# retells what somebody did or said; name a program's version instead), the time zone of a commit, and every line
# of private-words.txt: names of people, companies, customers, projects, computers and hosts. That list belongs
# to one computer and is never shared itself, like the highways, the chats and the logins beside it. A hit is
# named by file and line, never by its text. Not looked at: what a picture shows, and quotes without a date.
set -u
export LC_ALL=C # every byte counts: one that is no valid text must not hide a line
cd "$(git rev-parse --show-toplevel)" || exit 2

secret='(AKIA|ASIA)[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|sk-ant-[A-Za-z0-9_-]{20,}'
secret="$secret"'|sk-(proj-)?[A-Za-z0-9_]{32,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}'
secret="$secret"'|eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.|-----BEGIN [A-Z ]*PRIVATE KEY'
secret="$secret"'|[?&][A-Za-z_-]*([Aa][Pp][Ii][_-]?[Kk][Ee][Yy]|[Tt][Oo][Kk][Ee][Nn])=[A-Za-z0-9_-]{16,}'
secret="$secret"'|"([A-Za-z0-9_-]*([Kk][Ee][Yy]|[Tt][Oo][Kk][Ee][Nn]|[Ss][Ee][Cc][Rr][Ee][Tt])|[Aa]uthorization)"[[:space:]]*:[[:space:]]*"[^"$]{16,}"'
mail='[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}'
mail_ok='@([A-Za-z0-9.-]+\.)?example\.(com|org|net)|@users\.noreply\.github\.com|git@github\.com'
home='[/-](home|Users)[/-][A-Za-z0-9._]+'
home_ok='[/-]home[/-]linuxbrew|[/-](home|Users)[/-](user|username|you|me)$'
date='20[2-9][0-9]-[01][0-9]-[0-3][0-9]'
ip='(^|[^0-9.])([0-9]{1,3}\.){3}[0-9]{1,3}([^0-9.]|$)'
ip_ok='127\.0\.0\.1|0\.0\.0\.0'
# what lies in this folder and belongs to one computer; .gitignore leaves it out, unless somebody adds it by force
own='^(highways|sessions|blobs|cache|plans|predict|terminal-sessions|custom-session-files)/|^(AGENTS\.local\.md|private-words\.txt|\.mcp\.json)$|\.db([-.]|$)'
# the skills in skills/ are public already, or instructions with invented examples
skills='^([0-9a-f]{40}:)?skills/'

list=$(mktemp) && found=$(mktemp) || exit 2
trap 'rm -f "$list" "$found"' EXIT
grep -v -E '^[[:space:]]*(#|$)' private-words.txt > "$list" 2>/dev/null
if [ ! -s "$list" ]; then
	echo "check-public: ~/.omp/agent/private-words.txt is missing or empty. Write into it, one a line, the names that must never be published (SETUP.md, part 4)."
	exit 1
fi

# look <kind> <what to take out again> <git grep options and pattern ...>: notes file and line of each hit in $where.
look() {
	kind=$1 ok=$2
	shift 2
	git grep -a -n "$@" $where -- . | grep -a -v -i -E "${ok:-^$}" | sed -E 's/^([0-9a-f]{40}:)?([^:]*:[0-9]+):.*/\2/' | sort -u | sed "s/^/$kind  /" >> "$found"
}
# names: the same for the names of the files, which come in one a line
names() {
	all=$(cat)
	printf '%s\n' "$all" | grep -i -F -f "$list" | sed 's/^/private word  (file name) /' >> "$found"
	printf '%s\n' "$all" | grep -E "$own" | sed 's/^/stays here    /' >> "$found"
}
everything() {
	look 'key or token ' '' -E -e "$secret"
	look 'mail address ' "$mail_ok" -o -E -e "$mail"
	look 'home folder  ' "$home_ok" -o -E -e "$home"
	look 'date         ' "$skills" -E -e "$date"
	look 'IP address   ' "$skills|$ip_ok" -o -E -e "$ip"
	look 'private word ' '' -i -F -f "$list"
}

if [ $# -eq 0 ]; then
	where=--cached
	everything
	git ls-files | names
	# git hands the date of the commit to come to its hook
	case ${GIT_AUTHOR_DATE:-+0000} in *+0000) ;; *) echo "time zone     of this commit: write TZ=UTC before git commit" >> "$found" ;; esac
else
	commits=$(git rev-list "$@") || exit 2
	for where in $commits; do
		everything
		git ls-tree -r --name-only "$where" | names
		text=$(git show -s --format='%an%n%ae%n%cn%n%ce%n%B' "$where")
		if printf '%s\n' "$text" | grep -q -i -F -f "$list" || printf '%s\n' "$text" | grep -E "$mail" | grep -q -v -i -E "$mail_ok" || printf '%s\n' "$text" | grep -q -E -e "$secret"; then
			echo "author or message of commit $(git rev-parse --short "$where")" >> "$found"
		fi
		if git show -s --format='%ad %cd' --date=format:%z "$where" | grep -q -v -F '+0000 +0000'; then
			echo "time zone     of commit $(git rev-parse --short "$where"): make it again with TZ=UTC before git commit" >> "$found"
		fi
	done
fi

[ -s "$found" ] || exit 0
echo "check-public: this must not be published:"
sort -u "$found" | sed 's/^/  /'
echo "Take it out, or move it to AGENTS.local.md. Where a hit is harmless (a public example), narrow the word in private-words.txt or the pattern in scripts/check-public.sh."
exit 1
