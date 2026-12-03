#!/bin/sh
# A Linux rehearsal of CI's Engineer tests (tests/engineer, the bubblewrap sandbox included), in a
# throwaway Docker container on this computer, so a Linux-only failure shows up before a push.
#   sh scripts/ci-linux.sh
#
# It is a rehearsal, NOT GitHub's runner:
# - A container in Docker's VM (Colima here, arm64), not a full ubuntu-24.04 VM, and only one
#   architecture: CI runs ubuntu-latest (x64) and ubuntu-24.04-arm.
# - Debian bookworm (image node:22-bookworm-slim, or MARKOS_CI_LINUX_IMAGE) with its bubblewrap
#   0.8 and Node 22, not Ubuntu's packages and CI's Node.
# - bwrap needs user namespaces, a fresh /proc and mount calls, which a container doesn't allow by
#   default. The container gets the least that works, all container options, no host setting:
#   seccomp=unconfined (mount and unshare), systempaths=unconfined (bwrap mounts its own /proc),
#   and an AppArmor profile that allows user namespaces: Ubuntu 24.04's own `crun` (flags=unconfined
#   plus `userns,`), because Colima's Ubuntu VM restricts unprivileged user namespaces exactly like
#   GitHub's 24.04 runner. CI lifts that on the runner with a sysctl instead; this never changes
#   the VM. Where no `crun` profile exists it tries apparmor=unconfined.
# - Only tests/engineer, with the suite's own setup and canary and its Docker-free test database
#   (scripts/test-db.mjs, inside the container), CI=1 so the Linux sandbox tests run, as the
#   image's non-root user `node` (bwrap and MarkOS refuse root).
# - The code is this checkout's tracked files as they are now (committed or not; untracked files
#   are left out), copied in with git archive. Nothing on this computer is mounted: not your home,
#   not the repo. The container installs bubblewrap, git and xz (apt), runs npm ci and downloads the
#   test database's Postgres and PostgREST, so it needs the network inside Docker's VM. The
#   container is removed at the end, pass or fail.
# Prints "skipped:" and exits 0 when it can't rehearse here (no Docker, no local image, bwrap can't
# start); exits non-zero when the tests fail or a setup step inside does (apt, npm ci).
set -eu
cd "$(dirname "$0")/.."
IMAGE="${MARKOS_CI_LINUX_IMAGE:-node:22-bookworm-slim}"
NAME="markos-ci-linux-$$"
note() { printf 'ci-linux: %s\n' "$1"; }

docker info >/dev/null 2>&1 || { note "skipped: Docker isn't running (start Colima)."; exit 0; }
docker image inspect "$IMAGE" >/dev/null 2>&1 || { note "skipped: no local image $IMAGE (docker pull $IMAGE once)."; exit 0; }

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'exit 130' INT TERM

start() {
  docker run -d --name "$NAME" --security-opt seccomp=unconfined --security-opt systempaths=unconfined \
    --security-opt "apparmor=$1" "$IMAGE" sleep infinity >/dev/null 2>&1
}
if start crun; then profile=crun
else cleanup; start unconfined || { note "skipped: the container didn't start."; exit 0; }; profile=unconfined
fi
note "container $NAME from $IMAGE (AppArmor profile $profile)"

docker exec "$NAME" sh -c 'mkdir -p /work && chown node:node /work'
# A commit object for the working tree, with nothing changed (no stash entry, no index change).
tree="$(git -c user.name=ci-linux -c user.email=ci-linux@localhost stash create)"
git archive "${tree:-HEAD}" | docker exec -i -u node "$NAME" tar -x -C /work

note "installing bubblewrap, git and xz (the test database's PostgREST download), then npm ci"
docker exec "$NAME" sh -c 'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq bubblewrap git ca-certificates xz-utils >/dev/null'
if ! out="$(docker exec -u node "$NAME" bwrap --ro-bind / / --unshare-all --proc /proc --dev /dev true 2>&1)"; then
  note "skipped: bubblewrap can't start in this container ($out)."
  exit 0
fi
docker exec -u node -w /work "$NAME" npm ci --no-audit --no-fund --loglevel=error

# The suite's own setup (tests/setup-env.ts: the Docker-free test database from scripts/test-db.mjs,
# then the guard) and its canary, exactly as CI runs them; only the files differ.
note "tests/engineer on Linux (CI=1)"
docker exec -u node -w /work -e CI=1 "$NAME" npx vitest run tests/engineer
note "passed"
