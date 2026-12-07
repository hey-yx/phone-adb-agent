#!/bin/sh
set -eu

if [ "${SKIP_AUTO_TAG:-0}" = "1" ]; then
  exit 0
fi

if ! git rev-parse --verify HEAD >/dev/null 2>&1; then
  exit 0
fi

existing_tags=$(git tag --points-at HEAD --list 'v*')
if [ -n "$existing_tags" ]; then
  exit 0
fi

latest_tag=$(
  git tag -l 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname \
    | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' \
    | head -n 1 || true
)

if [ -z "$latest_tag" ]; then
  major=0
  minor=0
  patch=0
else
  version=${latest_tag#v}
  major=${version%%.*}
  rest=${version#*.}
  minor=${rest%%.*}
  patch=${rest#*.}
fi

patch=$((patch + 1))
next_tag="v${major}.${minor}.${patch}"

while git rev-parse -q --verify "refs/tags/$next_tag" >/dev/null 2>&1; do
  patch=$((patch + 1))
  next_tag="v${major}.${minor}.${patch}"
done

commit_subject=$(git log -1 --pretty=%s HEAD 2>/dev/null || echo "commit")
short_sha=$(git rev-parse --short HEAD)

git tag -a "$next_tag" -m "chore: tag $next_tag ($commit_subject)"
echo "[auto-tag] 已为提交 $short_sha 创建标签 $next_tag"
