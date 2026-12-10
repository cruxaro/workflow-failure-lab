#!/usr/bin/env bash
set -euo pipefail

tag=${1:?provide a release tag}
platform=${2:?provide darwin_arm64 or linux_amd64}
case "$tag" in
  v0.1.0) ;;
  *) echo "Unsupported release tag: $tag" >&2; exit 2 ;;
esac
case "${platform}:$(uname -s):$(uname -m)" in
  darwin_arm64:Darwin:arm64) ;;
  linux_amd64:Linux:x86_64) ;;
  *) echo "Packaging requires a native $platform host." >&2; exit 2 ;;
esac

if [[ -n "$(git status --porcelain)" ]]; then
  echo "Package from a clean checkout." >&2
  exit 2
fi
commit=$(git rev-parse HEAD)
if [[ "$(go env GOVERSION)" != go1.27.5 ]]; then
  echo "Packaging requires Go 1.27.5." >&2
  exit 2
fi

export CGO_ENABLED=0 GOTELEMETRY=off
base="wflab_${tag}_${platform}"
stage="dist/stage/$base"
mkdir -p "$stage/docs"
go build -trimpath -buildvcs=true -ldflags "-s -w -X main.commit=$commit" -o "$stage/wflab" ./cmd/wflab
cp LICENSE README.md "$stage/"
cp docs/run-detail.png docs/compare.png "$stage/docs/"
cp internal/lab/reservation.json "$stage/reservation.json"

notices="$stage/THIRD_PARTY_NOTICES.txt"
{
  printf 'Go standard library\n\n'
  cat "$(go env GOROOT)/LICENSE"
  go list -deps -f '{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}} {{.Dir}}{{end}}{{end}}' ./cmd/wflab |
      LC_ALL=C sort -u | while read -r module version dir; do
    [[ -n "$dir" ]] || continue
    for file in "$dir"/LICENSE* "$dir"/NOTICE* "$dir"/COPYING*; do
      if [[ -f "$file" ]]; then
        printf '\n\n%s %s — %s\n\n' "$module" "$version" "${file##*/}"
        cat "$file"
      fi
    done
  done
} > "$notices"
COPYFILE_DISABLE=1 tar -czf "dist/$base.tar.gz" -C dist/stage "$base"
(cd dist && shasum -a 256 "$base.tar.gz" > "$base.tar.gz.sha256")
