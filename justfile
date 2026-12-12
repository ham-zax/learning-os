# Learning OS quiet verification recipes (run via `just <recipe>`).
# Verbose logs go to /tmp so agent context receives only exit status, counts, and failures.

set shell := ["bash", "--norc", "-euo", "pipefail", "-c"]
set positional-arguments

default:
    @just --list

# Quiet TypeScript typecheck (full log saved only on failure).
typecheck:
    @tmp="/tmp/learning-os-typecheck.log"; \
      set +e; \
      npm run -s typecheck >"$tmp" 2>&1; \
      rc=$?; set -e; \
      if [ "$rc" -eq 0 ]; then \
        echo "typecheck: ok"; \
      else \
        echo "typecheck: FAIL (exit $rc, full log: $tmp)"; \
        head -n 40 "$tmp"; \
      fi; \
      exit "$rc"

# Quiet full Vitest run (summary counts + first failing lines only).
test:
    @tmp="/tmp/learning-os-test.log"; \
      set +e; \
      NO_COLOR=1 npx vitest run --reporter=dot >"$tmp" 2>&1; \
      rc=$?; set -e; \
      if [ "$rc" -eq 0 ]; then \
        grep -E '^( Test Files|      Tests|   Duration)' "$tmp" || echo "test: ok"; \
      else \
        echo "test: FAIL (exit $rc, full log: $tmp)"; \
        grep -E '^( FAIL |AssertionError|Error:|× | Test Files|      Tests)' "$tmp" | head -n 40 || tail -n 30 "$tmp"; \
      fi; \
      exit "$rc"

# Quiet targeted Vitest run for one or more test files.
test-file +FILES:
    @tmp="/tmp/learning-os-test-file.log"; \
      set +e; \
      NO_COLOR=1 npx vitest run --reporter=dot "$@" >"$tmp" 2>&1; \
      rc=$?; set -e; \
      if [ "$rc" -eq 0 ]; then \
        grep -E '^( Test Files|      Tests|   Duration)' "$tmp" || echo "test-file: ok"; \
      else \
        echo "test-file: FAIL (exit $rc, full log: $tmp)"; \
        grep -E '^( FAIL |AssertionError|Error:|× | Test Files|      Tests)' "$tmp" | head -n 40 || tail -n 30 "$tmp"; \
      fi; \
      exit "$rc"

# Fast code-change gate: typecheck + full Vitest suite.
check: typecheck test

# Quiet build (`clean-dist` + `tsc`).
build:
    @tmp="/tmp/learning-os-build.log"; \
      set +e; \
      npm run -s build >"$tmp" 2>&1; \
      rc=$?; set -e; \
      if [ "$rc" -eq 0 ]; then \
        echo "build: ok"; \
      else \
        echo "build: FAIL (exit $rc, full log: $tmp)"; \
        head -n 40 "$tmp"; \
      fi; \
      exit "$rc"

# Full release gate matching package.json prepublishOnly.
check-full:
    @tmp="/tmp/learning-os-check-full.log"; \
      set +e; \
      npm run -s prepublishOnly >"$tmp" 2>&1; \
      rc=$?; set -e; \
      if [ "$rc" -eq 0 ]; then \
        echo "check-full: ok"; \
        grep -E '^( Test Files|      Tests|ℹ (tests|pass|fail))' "$tmp" | tail -n 10 || true; \
      else \
        echo "check-full: FAIL (exit $rc, full log: $tmp)"; \
        tail -n 40 "$tmp"; \
      fi; \
      exit "$rc"

# Start work on this machine from the published main branch.
sync-main:
    @bash scripts/main-checkpoint.sh sync

# Confirm all work has been committed and published before switching machines.
handoff:
    @bash scripts/main-checkpoint.sh verify

# Verify a published release candidate without installing it or restarting services.
release-check:
    @bash scripts/main-checkpoint.sh release
