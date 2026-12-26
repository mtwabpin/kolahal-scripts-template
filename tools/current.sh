#!/usr/bin/env bash
# Says, as a warning, when tools/check.mjs or a file it reads isn't kolahal-scripts' own: the same rules
# check every plugin there, on Kolahal's website and here. It compares them with kolahal-scripts' branch of
# the same name, a Kolahal version such as 0.5.17, and with its main for any other branch. A warning
# doesn't stop the publish: take the newer files from kolahal-scripts' tools/ when it says so.
#
#   bash tools/current.sh
#
# Needs curl. When GitHub can't be reached, it says so and compares nothing.
set -uo pipefail
cd "$(dirname "$0")"

branch=${GITHUB_BASE_REF:-${GITHUB_REF_NAME:-$(git branch --show-current 2>/dev/null)}}
[[ "$branch" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || branch=main
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

for f in check.mjs rules.mjs picture-rules.mjs api-names.json; do
  if ! curl -fsSL --max-time 15 "https://raw.githubusercontent.com/mtwabpin/kolahal-scripts/$branch/tools/$f" -o "$tmp/$f"; then
    echo "kolahal-scripts' tools/$f ($branch) couldn't be read, so it wasn't compared"
    continue
  fi
  if cmp -s "$f" "$tmp/$f"; then
    echo "tools/$f is kolahal-scripts' ($branch)"
  else
    echo "::warning file=tools/$f::tools/$f isn't kolahal-scripts' ($branch)%0ATake the newer one from its tools/"
  fi
done
