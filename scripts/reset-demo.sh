#!/usr/bin/env bash
# Puts the repo back to the start of the demo (Acts 1-4).
# Works from any branch, including ones that do not contain this file:
#   git show main:scripts/reset-demo.sh | bash
#
# It stops the demo's own processes, undoes the Act 2 live changes, returns to
# main and checks that the next run can start. It never discards other
# uncommitted work, never kills other programs and never changes the Postman
# workspace or GitHub.

main() {
  set -uo pipefail
  local act2=act2/ehr-accepts-both-patient-shapes
  local act3=act3/contact-change-confirmation
  local act4=act4/invoice-review
  local demo_files="services/hc-ehr-service/src/consumer.js services/hc-ehr-service/test/events.test.js"
  local problems=0

  ok()      { echo "  ok    $*"; }
  note()    { echo "  note  $*"; }
  problem() { echo "  FIX   $*"; problems=$((problems + 1)); }

  local root
  root="$(git rev-parse --show-toplevel 2>/dev/null)" && cd "$root" && root="$(pwd -P)"
  if [ -z "${root:-}" ] || [ ! -d services/hc-billing-service ]; then
    echo "reset-demo: run this inside your clone of healthcare-context-graph-demo" >&2
    return 2
  fi

  echo "Processes"
  [ -f scripts/stop-all.sh ] && bash scripts/stop-all.sh >/dev/null 2>&1
  local port pid cmd cwd
  for port in 3001 3002 3003 3004 3005 3006 3007 3008 4010; do
    for pid in $(lsof -t -nP -iTCP:"$port" -sTCP:LISTEN 2>/dev/null); do
      cmd="$(ps -p "$pid" -o command= 2>/dev/null)"
      cwd="$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')"
      if [ "$cwd" = "$root" ] && echo "$cmd" | grep -qE 'services/hc-[a-z-]+/src/server\.js|simulation run '; then
        kill "$pid" 2>/dev/null && note "stopped leftover demo process $pid on port $port"
      else
        problem "port $port is used by another program (PID $pid: ${cmd:0:60}). Close it yourself."
      fi
    done
  done
  sleep 1

  echo "Repository"
  # Act 2 copies two files from its branch. Only those exact copies are undone.
  local file blockers="" current
  for file in $demo_files; do
    [ -e "$file" ] || continue
    current="$(git hash-object "$file")"
    if [ "$current" != "$(git rev-parse -q --verify "HEAD:$file")" ] &&
       [ "$current" != "$(git rev-parse -q --verify "$act2:$file" || git rev-parse -q --verify "origin/$act2:$file")" ]; then
      blockers="$blockers $file"
    fi
  done
  local others
  others="$(git status --porcelain --untracked-files=no | cut -c4- |
    grep -vxF -e "${demo_files% *}" -e "${demo_files#* }")"
  if [ -n "$blockers$others" ]; then
    problem "uncommitted work that the demo did not create; nothing in git was changed:"
    printf '          %s\n' $blockers $others
    echo
    echo "NOT READY: commit or stash those files, then run this again."
    return 1
  fi
  for file in $demo_files; do
    if git ls-files --error-unmatch "$file" >/dev/null 2>&1 || git cat-file -e "HEAD:$file" 2>/dev/null; then
      git restore --source=HEAD --staged --worktree -- "$file"
    else
      rm -f -- "$file"
    fi
  done
  if git switch -q main; then ok "on main, Act 2 changes undone"; else problem "could not switch to main"; fi

  local branch
  for branch in "$act2" "$act3" "$act4"; do
    if git show-ref --verify -q "refs/heads/$branch"; then
      ok "branch $branch"
    elif git branch -q --track "$branch" "origin/$branch" 2>/dev/null; then
      ok "branch $branch (created from origin)"
    else
      problem "branch $branch is missing; run: git fetch origin"
    fi
  done
  if [ "$(git rev-parse main)" != "$(git rev-parse -q --verify origin/main)" ]; then
    note "local main differs from origin/main (as of the last fetch)"
  fi
  local untracked
  untracked="$(git ls-files --others --exclude-standard)"
  [ -n "$untracked" ] && note "untracked files left in place: $(echo $untracked)"

  echo "Ready to run"
  if [ -d node_modules ]; then ok "node_modules"; else problem "run: npm ci"; fi
  if command -v postman >/dev/null; then ok "Postman CLI"; else problem "Postman CLI not found"; fi
  local pr=""
  command -v gh >/dev/null && pr="$(gh pr view 1 --json state -q .state 2>/dev/null)"
  case "$pr" in
    OPEN) ok "PR #1 is open (Act 1)" ;;
    "")   note "could not check PR #1; open it before the meeting" ;;
    *)    problem "PR #1 is $pr; Act 1 needs it open" ;;
  esac

  echo
  if [ "$problems" -ne 0 ]; then
    echo "NOT READY: fix the FIX lines above."
    return 1
  fi
  echo "READY."
  echo "By hand: start a new Claude Code session in Tab 1, and do not re-ingest the Context Graph."
}

# One line, so bash has read everything before main switches branches.
main "$@" </dev/null; exit
