#!/bin/sh
# Smoke-checks the toolchains image by running every required tool. The image
# runs this with a read-only root, only /tmp writable, no network and no host
# home, so it writes nothing and relies only on PATH and the image contents.
set -u

# Prints the failing tool and its output, then stops.
fail_check() {
  check_tool=$1
  check_status=$2
  check_output=$3
  printf 'smoke: %s failed (exit %s)\n' "$check_tool" "$check_status" >&2
  if [ -n "$check_output" ]; then
    printf '%s\n' "$check_output" >&2
  fi
  exit 1
}

# Runs a tool and fails naming it when it is missing or exits non-zero.
run_check() {
  check_tool=$1
  shift
  check_output=$("$@" 2>&1)
  check_status=$?
  if [ "$check_status" -ne 0 ]; then
    fail_check "$check_tool" "$check_status" "$check_output"
  fi
}

run_check node node --version
run_check npm npm --version
run_check bun bun --version
run_check pnpm pnpm --version
run_check yarn yarn --version
run_check python3 python3 --version
run_check uv uv --version
run_check ruff ruff --version
run_check pyright pyright --version
run_check biome biome --version
run_check prettier prettier --version
run_check eslint eslint --version
run_check tsc tsc --version
run_check vitest vitest --version
run_check jest jest --version
run_check mypy mypy --version
run_check pytest pytest --version
run_check go go version

gofmt_output=$(printf 'package main\n' | gofmt 2>&1)
gofmt_status=$?
if [ "$gofmt_status" -ne 0 ]; then
  fail_check gofmt "$gofmt_status" "$gofmt_output"
fi

run_check golangci-lint golangci-lint --version
run_check rustup rustup --version
run_check cargo cargo --version
run_check rustc rustc --version
run_check rustfmt rustfmt --version
run_check clippy cargo clippy --version
run_check helm helm version --short

helm_output=$(helm plugin list 2>&1)
helm_status=$?
if [ "$helm_status" -ne 0 ]; then
  fail_check helm-unittest "$helm_status" "$helm_output"
fi
case "$helm_output" in
  *unittest*) ;;
  *) fail_check helm-unittest 1 "helm plugin list did not list unittest:
$helm_output" ;;
esac

run_check yamllint yamllint --version
run_check kubeconform kubeconform -v
run_check git git --version
run_check pkg-config pkg-config --version
run_check webkit2gtk pkg-config --exists webkit2gtk-4.1

# Go and Rust test gates build binaries under TMPDIR, so the tmpfs must be exec;
# Docker's default tmpfs is noexec, which the version checks above cannot catch.
exec_script="${TMPDIR:-/tmp}/smoke-exec.sh"
printf '#!/bin/sh\nexit 0\n' > "$exec_script"
chmod +x "$exec_script"
exec_output=$("$exec_script" 2>&1)
exec_status=$?
if [ "$exec_status" -ne 0 ]; then
  fail_check "tmpfs exec (mount /tmp with --tmpfs /tmp:rw,exec)" "$exec_status" "$exec_output"
fi
