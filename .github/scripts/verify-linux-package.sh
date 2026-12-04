#!/usr/bin/env bash
set -euo pipefail

# Keep the real /proc occupancy check: a GitHub runner can share our UID with
# protected processes outside the test, whose descriptors cannot be inspected.
test_home=$(mktemp -d "$RUNNER_TEMP/qask-git-home.XXXXXX")
verify_profile=
cleanup() {
  if [[ -n "$verify_profile" ]]; then sudo apparmor_parser -R "$test_home/sandbox.apparmor"; fi
  rm -rf "$test_home"
}
trap cleanup EXIT
git config --file "$test_home/.gitconfig" user.name 'Qask CI'
git config --file "$test_home/.gitconfig" user.email 'qask-ci@example.invalid'

# Git operations that honor checkout settings deliberately read both system and
# user config. Hide the runner's system-wide LFS filters in this mount namespace.
system_config=$(git var GIT_CONFIG_SYSTEM)
# Use the runner's Docker init (tini) to reap orphaned npm/esbuild descendants.
init=$(command -v docker-init || command -v tini || true)
if [[ -z "$init" && -x /usr/libexec/docker/docker-init ]]; then init=/usr/libexec/docker/docker-init; fi
if [[ -z "$init" ]]; then
  sudo apt-get install -y tini
  init=$(command -v tini)
fi
# Linux release validation must exercise the Pi write sandbox on a capable runner.
require_sandbox=0
if [[ "$1" == pi-plugin ]]; then
  require_sandbox=1
  # Ubuntu can gate unprivileged user namespaces with AppArmor. Grant that
  # capability only to this test invocation, without changing the system policy.
  if [[ -r /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]] &&
      [[ $(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns) == 1 ]]; then
    profile_name="qask-package-ci-$$"
    echo "profile $profile_name flags=(unconfined) { userns, }" > "$test_home/sandbox.apparmor"
    sudo apparmor_parser -a "$test_home/sandbox.apparmor"
    verify_profile=$profile_name
  fi
fi
sudo unshare --mount --pid --fork --mount-proc bash -eu -c '
  if [[ -f "$1" ]]; then mount --bind /dev/null "$1"; fi
  profile_command=()
  if [[ -n ${10} ]]; then profile_command=(aa-exec -p "${10}" --); fi
  exec "$8" -- /usr/bin/setpriv --reuid "$2" --regid "$3" --init-groups "${profile_command[@]}" \
    env HOME="$4" XDG_CONFIG_HOME="$4/.config" PATH="$5" CI=true QASK_REQUIRE_WORKSPACE_SANDBOX="$9" \
    node scripts/verify-plugin-package.mjs "$6" "$7"
' -- "$system_config" "$(id -u)" "$(id -g)" "$test_home" "$PATH" "$1" "$2" "$init" "$require_sandbox" "$verify_profile"
