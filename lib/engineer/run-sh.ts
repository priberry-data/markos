// Slice 7b-4 (D100): the wrapper every long command runs in inside WSL2, as text. It is exactly
// scripts/engineer/run.sh (tests/engineer/wrapper.test.ts pins the two equal, and runs the file
// with real bash on Linux). Code passes it to `bash -c`; it is never copied into the distro.
export const RUN_SH = `# MarkOS: the AI Engineer's wrapper inside WSL2 (Slice 7b-4, D100). Code passes this text to
# \`bash -c\`, never copies it into the distro, with: <seconds> <input file, or -> <argv...>.
# - The command starts in a session of its own (setsid), so it and everything it starts share one
#   process group. Its id is printed once on stderr: "markos-group <id>".
# - timeout --kill-after=10s ends it after <seconds>: TERM, then KILL 10 s later.
# - When this wrapper's stdin closes (MarkOS stopped it, ended, or wsl.exe was killed), the whole
#   group gets KILL: killing wsl.exe alone may leave Linux processes running (A56). Its stdin can
#   close before setsid has made the group (review 7b-4, S6), so the watch kills the group, or the
#   process itself while there is no group yet, and keeps at it (up to 10 s) until both are gone.
# - The command reads its stdin from the input file (the round's prompt), or from nothing.
set -u
limit=$1
input=$2
shift 2
if [ "$input" = - ]; then input=/dev/null; fi
exec 3<&0
setsid timeout --kill-after=10s "$limit" "$@" <"$input" 3<&- &
group=$!
printf 'markos-group %s\\n' "$group" >&2
( while IFS= read -r _; do :; done <&3
  i=0
  while [ "$i" -lt 100 ]; do
    kill -KILL -- "-$group" 2>/dev/null || kill -KILL "$group" 2>/dev/null || break
    sleep 0.1
    i=$((i + 1))
  done ) &
watch=$!
exec 3<&-
wait "$group"
code=$?
kill -KILL -- "-$group" 2>/dev/null
kill "$watch" 2>/dev/null
exit "$code"
`
