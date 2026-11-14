#!/usr/bin/env bash
set -euo pipefail

: "${IMAGE:?}" "${IMAGE_DIGEST:?}" "${RELEASE_VERSION:?}" "${GITHUB_SHA:?}"
[[ "$IMAGE_DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]]
ref="$IMAGE@$IMAGE_DIGEST"
mkdir -p release-assets
docker pull --platform linux/amd64 "$ref"
actual=$(docker run --rm --network none "$ref" --version)
[[ "$actual" == "$RELEASE_VERSION" ]]

# Fresh, disposable SQLite only; never connect this smoke test to production.
container="newapi-smoke-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
cleanup() {
  docker logs "$container" > release-assets/smoke.log 2>&1 || true
  docker rm -f "$container" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker run -d --name "$container" --publish 127.0.0.1::3000 \
  --tmpfs /data:rw --env SQLITE_PATH=/data/smoke.db "$ref"
port=$(docker port "$container" 3000/tcp | head -n1 | awk -F: '{print $NF}')
ready=false
for _ in {1..60}; do
  if curl --fail --silent "http://127.0.0.1:$port/api/status" > release-assets/status.json; then
    ready=true
    break
  fi
  sleep 2
done
[[ "$ready" == true ]]
jq -e --arg version "$RELEASE_VERSION" '.success == true and .data.version == $version' release-assets/status.json
cleanup
trap - EXIT

# Independent, inactive plugin bundle. Database import/activation is a later deployment step.
tar -czf release-assets/video-public-plugins.tar.gz -C custom-plugins video-public
docker tag "$ref" "$IMAGE:$RELEASE_VERSION"
docker save "$IMAGE:$RELEASE_VERSION" | gzip -1 > release-assets/new-api-linux-amd64.tar.gz
export IMAGE_REFERENCE="$ref"
python3 - <<'PY'
import json, os
from pathlib import Path
manifest = {
    'version': os.environ['RELEASE_VERSION'],
    'source_commit': os.environ['GITHUB_SHA'],
    'upstream': 'https://github.com/QuantumNous/new-api',
    'upstream_base': 'v1.0.0-rc.51',
    'platform': 'linux/amd64',
    'image': os.environ['IMAGE_REFERENCE'],
    'archive_tag': os.environ['IMAGE'] + ':' + os.environ['RELEASE_VERSION'],
    'plugins': {'bundle': 'video-public-plugins.tar.gz', 'automaticActivation': False},
    'smoke': {'version': True, 'fresh_sqlite_status': True},
}
Path('release-assets/manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
PY
cp LICENSE NOTICE THIRD-PARTY-LICENSES.md release-assets/
(
  cd release-assets
  sha256sum manifest.json video-public-plugins.tar.gz new-api-linux-amd64.tar.gz \
    LICENSE NOTICE THIRD-PARTY-LICENSES.md > SHA256SUMS
)
cat > release-assets/notes.md <<EOF
Private New API build based on QuantumNous/new-api v1.0.0-rc.51.

Source commit: $GITHUB_SHA

Pinned Linux amd64 image: $ref

Verified plugin contracts, public video and user usage-log privacy regressions, administrator diagnostics, image version and fresh SQLite startup/status.

The image archive supports installation without registry credentials. Verify SHA256SUMS before loading.
Seven custom plugins are separate, inactive attachments. Check each expected active version/hash in release.json before importing; skip any mismatched plugin. N15 is excluded.
Existing database, billing, download authorization and deployment configuration are unchanged. This release does not deploy to production or update MyCanvas protocol packages.
EOF
gh release create "$RELEASE_VERSION" --repo "$GITHUB_REPOSITORY" \
  --target "$GITHUB_SHA" --title "New API $RELEASE_VERSION" --prerelease \
  --notes-file release-assets/notes.md \
  release-assets/manifest.json release-assets/SHA256SUMS \
  release-assets/video-public-plugins.tar.gz release-assets/new-api-linux-amd64.tar.gz \
  release-assets/LICENSE release-assets/NOTICE release-assets/THIRD-PARTY-LICENSES.md
{
  echo "Verified image: \`$ref\`"
  echo "Release: https://github.com/$GITHUB_REPOSITORY/releases/tag/$RELEASE_VERSION"
} >> "$GITHUB_STEP_SUMMARY"
