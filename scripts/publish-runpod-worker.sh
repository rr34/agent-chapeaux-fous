#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 ]]; then
    printf 'Usage: %s REGISTRY_HOST [IMAGE_TAG]\n' "$0" >&2
    exit 2
fi

registry_host=$1
if [[ ! $registry_host =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z0-9]([a-z0-9-]*[a-z0-9])?(:[0-9]{1,5})?$ ]]; then
    printf 'Use the registry hostname, such as registry.example.com, without https:// or a path.\n' >&2
    exit 2
fi

repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
image_tag=${2:-"$(date -u +%Y%m%dT%H%M%SZ)-$(git -C "$repo_root" rev-parse --short=12 HEAD)"}
if [[ ! $image_tag =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ || $image_tag == latest ]]; then
    printf 'Use a versioned Docker tag, such as v1 or 20261204T143000Z.\n' >&2
    exit 2
fi

image="$registry_host/agent-director-extraction:$image_tag"
docker build --platform linux/amd64 --file "$repo_root/video/RunpodExtraction.Dockerfile" --tag "$image" "$repo_root" >&2
docker push "$image" >&2
printf '%s\n' "$image"
