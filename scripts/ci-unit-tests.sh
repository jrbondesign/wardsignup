#!/usr/bin/env bash
# Run Jest tests the PR diff can reach; fall back to the full unit suite.
# Suites that read source with readFileSync are invisible to Jest's
# changedSince graph, so they are always included on the partial path.
set -euo pipefail

BASE_REF="${BASE_REF:-origin/main}"

if ! git rev-parse --verify "$BASE_REF" >/dev/null 2>&1; then
  git fetch --no-tags origin main
fi

if ! git rev-parse --verify "$BASE_REF" >/dev/null 2>&1; then
  echo "Could not resolve $BASE_REF; running the full unit suite."
  exec npm test -- --ci --color
fi

changed="$(git diff --name-only "$BASE_REF"...HEAD || true)"
if [ -z "$changed" ] || echo "$changed" | grep -Eq '(^|/)(package-lock\.json|package\.json|jest\.config\.[a-z]+|tsconfig.*\.json|eslint\.config\.[a-z]+)$|^\.github/workflows/'; then
  echo "Config, workflow, or empty diff; running the full unit suite."
  exec npm test -- --ci --color
fi

related_tests="$(npx jest --changedSince="$BASE_REF" --listTests || true)"
if [ -z "$related_tests" ]; then
  echo "No tests related to this diff; running the full unit suite."
  exec npm test -- --ci --color
fi

repo_root="$(git rev-parse --show-toplevel)"
source_text_tests="$(
  grep -rlF --include='*.ts' --include='*.tsx' 'readFileSync' "$repo_root/__tests__" | sort || true
)"

tests="$(
  printf '%s\n%s\n' "$related_tests" "$source_text_tests" | sed '/^$/d' | sort -u
)"

echo "Running tests related to this diff, plus source text suites:"
echo "$tests"
mapfile -t test_files < <(printf '%s\n' "$tests")
exec npx jest --ci --color "${test_files[@]}"
