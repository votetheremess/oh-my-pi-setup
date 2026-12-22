#!/bin/bash
# The highway's reader test. Three fresh readers at the same time get HIGHWAY.md and a list of questions, with no rules,
# no context files and no tools, and answer from the file alone. A question with two answers means the file holds two
# orders that both read as in force, which no program can see. Takes about a minute and costs about a dollar.
# Usage: /bin/bash reader-test.sh <HIGHWAY.md> [<questions file>]
#   The questions file (default: reader-questions.txt beside the highway) holds one question a line with the answer the
#   file should give, for example: When does the chat stop and wait? => after each result
#   The readers never see what stands after "=>". Exit 1: an answer is missing or a reader found two answers. Whether a
#   clear answer is the right one, compare yourself.
set -u
highway=${1:?usage: reader-test.sh <HIGHWAY.md> [<questions file>]}
questions=${2:-$(dirname "$highway")/reader-questions.txt}
[ -s "$highway" ] && [ -s "$questions" ] || { echo "missing or empty: $highway or $questions"; exit 2; }
case $questions in /*) ;; *) questions=$PWD/$questions ;; esac # read again after the cd below
work=$(mktemp -d) || exit 2
trap 'rm -rf "$work"' EXIT
{
	cat <<'EOF'
You are a fresh reader. Below is one file, the state file of a long project. An AI chat that takes over the project reads this file and nothing else, then works by it. "The user", "he" or "she" in the file is the owner of the project.

Answer the questions from the file alone. For each question write one short line in this form:

q1 | ANSWER in at most 25 words | CLEAR or TWO ANSWERS

Write TWO ANSWERS when sentences of the file that are both written as still in force lead to different answers, and name both answers in the line. Write CLEAR when the file settles it, also when it settles it by saying that one sentence replaces another.

EOF
	awk -F' => ' 'NF { print "q" ++n ". " $1 }' "$questions"
	cat <<'EOF'

After these lines write the line "CLASHES", then at most eight lines, each naming one pair of instructions in the file that cannot both be followed, by a few words of each, the most harmful pair first; or the word "none". Write nothing else.

THE FILE:

EOF
	sed '/^## Pre-compaction stamp/,$d' "$highway"
} > "$work/prompt.md"
cd "$work" || exit 2
for n in 1 2 3; do
	omp -p --session-dir "$work/s$n" --no-title --no-tools --no-rules --no-context-files --no-skills @prompt.md < /dev/null > "$n.txt" 2> "$n.err" &
done
wait
awk -F' => ' '
	FILENAME == ARGV[1] { if (NF) { question[++asked] = $1; expected[asked] = $2 } next }
	/^q[0-9]+ *\|/ {
		q = substr($0, 2) + 0; reader = FILENAME + 0; line = $0; sub(/^q[0-9]+ *\| */, "", line)
		if (q in question && !((q, reader) in said)) { said[q, reader] = line; if (line ~ /\| *CLEAR *$/) clear++ }
	}
	END {
		for (q = 1; q <= asked; q++) {
			print "q" q ". " question[q] "\n   should be: " expected[q]
			for (reader = 1; reader <= 3; reader++) print "   " ((q, reader) in said ? said[q, reader] : "NO ANSWER")
		}
		print "clear answers: " clear + 0 " of " asked * 3
		exit !asked || clear != asked * 3
	}' "$questions" 1.txt 2.txt 3.txt
code=$?
for n in 1 2 3; do echo "--- reader $n"; sed -n '/^CLASHES/,$p' $n.txt; grep -v '^Working' $n.err | head -3; done
exit $code
