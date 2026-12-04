#!/bin/sh
# Rebuild the universal helper on macOS with Apple's Command Line Tools.
set -eu
cd "$(dirname "$0")"
xcrun clang -Os -Wall -Wextra -Werror -arch arm64 -arch x86_64 \
  -mmacosx-version-min=11.0 darwin.c -o qask-darwin
