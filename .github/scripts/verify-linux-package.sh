#!/usr/bin/env bash
set -euo pipefail

# Keep the real /proc occupancy check: a GitHub runner can share our UID with
# protected processes outside the test, whose descriptors cannot be inspected.
test_home=$(mktemp -d "$RUNNER_TEMP/qask-git-home.XXXXXX")
trap 'rm -rf "$test_home"' EXIT
git config --file "$test_home/.gitconfig" user.name 'Qask CI'
git config --file "$test_home/.gitconfig" user.email 'qask-ci@example.invalid'

# Git operations that honor checkout settings deliberately read both system and
# user config. Hide the runner's system-wide LFS filters in this mount namespace.
system_config=$(git var GIT_CONFIG_SYSTEM)
sudo unshare --mount --pid --fork --mount-proc bash -eu -c '
  if [[ -f "$1" ]]; then mount --bind /dev/null "$1"; fi
  exec /usr/bin/setpriv --reuid "$2" --regid "$3" --init-groups \
    env HOME="$4" XDG_CONFIG_HOME="$4/.config" PATH="$5" CI=true \
    node scripts/verify-plugin-package.mjs "$6" "$7"
' -- "$system_config" "$(id -u)" "$(id -g)" "$test_home" "$PATH" "$1" "$2"
