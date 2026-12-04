#!/bin/sh
# Rebuild the bundled macOS WebKit window with Apple's Command Line Tools.
set -eu
cd "$(dirname "$0")/../src/native"
xcrun clang -Os -fobjc-arc -arch arm64 -arch x86_64 -mmacosx-version-min=14.0 \
  -framework Cocoa -framework WebKit web-workbench.m -o qask-web-darwin
xcrun clang -Os -fobjc-arc -arch arm64 -arch x86_64 -mmacosx-version-min=14.0 \
  -framework Cocoa -framework WebKit project-workbench.m -o qask-project-darwin
