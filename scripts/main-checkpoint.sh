#!/usr/bin/env bash
set -euo pipefail

fail() { echo "$*" >&2; exit 1; }

check_checkout() {
  [[ $(git branch --show-current) == main ]] || fail "Switch to main first."
  local state
  state=$(git status --porcelain --untracked-files=all)
  [[ -z $state ]] || fail "Uncommitted work remains. Review git status and commit intended changes first."
  for marker in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply sequencer; do
    [[ ! -e $(git rev-parse --git-path "$marker") ]] || fail "Finish the current Git operation first."
  done
}

verify_main() {
  check_checkout
  git fetch origin refs/heads/main:refs/remotes/origin/main
  if [[ $1 == sync ]]; then
    git merge --ff-only origin/main
    check_checkout
  fi
  [[ $(git rev-parse HEAD) == "$(git rev-parse origin/main)" ]] ||
    fail "Local main differs from origin/main. Inspect git log --left-right --oneline HEAD...origin/main before publishing or syncing."
}

case ${1:-} in
  sync|verify) verify_main "$1" ;;
  release)
    verify_main verify
    candidate=$(git rev-parse HEAD)
    just check-full
    verify_main verify
    [[ $(git rev-parse HEAD) == "$candidate" ]] || fail "The candidate changed during verification."
    ;;
  *) fail "Expected sync, verify or release." ;;
esac
echo "Verified clean main at $(git rev-parse HEAD) on origin."
