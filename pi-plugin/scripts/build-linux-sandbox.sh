#!/bin/sh
set -eu
cd "$(dirname "$0")/../src/native"
for arch in amd64 arm64; do
  name=$arch
  if [ "$arch" = amd64 ]; then name=x64; fi
  CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -trimpath -buildvcs=false \
    -ldflags='-s -w -buildid=' -o "qask-sandbox-linux-$name" sandbox_linux.go
done
