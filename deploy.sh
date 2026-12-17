#!/usr/bin/env bash
set -Eeuo pipefail

readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
readonly PROJECT_NAME="${COMPOSE_PROJECT_NAME:-crs-production}"
readonly BUNDLE_DIR="${CRS_ARTIFACT_BUNDLE_DIR:?Set CRS_ARTIFACT_BUNDLE_DIR to the verified semester bundle}"
readonly MODE="${1:---build-only}"
readonly TESTED_IMAGE="${2:-}"
readonly LIVE_URL="${CRS_LIVE_URL:-http://127.0.0.1:8080/health/live}"
readonly READY_URL="${CRS_READY_URL:-http://127.0.0.1:8080/health/ready}"
readonly PUBLIC_READY_URL="${CRS_PUBLIC_READY_URL:-https://crs.sixhuang.com/health/ready}"
readonly HEALTH_TIMEOUT_SECONDS="${CRS_HEALTH_TIMEOUT_SECONDS:-240}"

source "$SCRIPT_DIR/scripts/deployment_network.sh"

deployment_project_name=""
cutover_started=0
previous_container_id=""
previous_container_was_running=0

cd -- "$SCRIPT_DIR"

die() {
  printf 'deploy.sh: %s\n' "$*" >&2
  exit 1
}

rollback_on_error() {
  local exit_code=$?
  local failed_id
  local failed_name
  local failed_ids

  if [ "$exit_code" -eq 0 ] || [ "$cutover_started" -eq 0 ]; then
    return "$exit_code"
  fi

  printf 'deploy.sh: deployment failed; preserving failed container and restoring previous container\n' >&2

  failed_ids="$(docker ps -aq \
    --filter "label=com.docker.compose.project=$deployment_project_name" \
    --filter "label=com.docker.compose.service=crs-app" || true)"
  for failed_id in $failed_ids; do
    docker stop "$failed_id" >/dev/null 2>&1 || true
    failed_name="${deployment_project_name}-failed-$(date +%Y%m%d%H%M%S)-${failed_id:0:12}"
    while docker inspect "$failed_name" >/dev/null 2>&1; do
      failed_name="${failed_name}-1"
    done
    docker rename "$failed_id" "$failed_name" >/dev/null 2>&1 || true
  done

  if [ -n "$previous_container_id" ] && \
     docker inspect "$previous_container_id" >/dev/null 2>&1; then
    if [ "$previous_container_was_running" -eq 1 ]; then
      docker start "$previous_container_id" >/dev/null 2>&1 || true
    fi
  fi

  return "$exit_code"
}
require_command() {
  command -v "$1" >/dev/null 2>&1 || die "missing command: $1"
}

require_command git
require_command docker
require_command curl
require_command python3

trap rollback_on_error EXIT

case "$MODE" in
  --build-only) ;;
  --activate) [[ "$TESTED_IMAGE" =~ ^sha256:[0-9a-f]{64}$ ]] || die 'provide the tested image ID' ;;
  *) die 'usage: deploy.sh [--build-only | --activate sha256:...]' ;;
esac

[ -f .env ] || die '.env is missing'
[ "$(stat -c '%a' -L .env)" = 600 ] || die '.env must have mode 600'
[ -f compose.yaml ] || die 'compose.yaml is missing'
[ -f compose.build.yaml ] || die 'compose.build.yaml is missing'
[ -x scripts/verify_artifact_bundle.py ] || die 'artifact verifier is missing or not executable'
[ -d "$BUNDLE_DIR" ] || die "artifact bundle is missing: $BUNDLE_DIR"

# This must remain before cutover_started and before stopping the current
# application container. The deploy script never creates or removes this
# operator-managed external network.
verify_fixed_network || die 'fixed production network preflight failed'
verify_trusted_proxy_setting .env || \
  die 'fixed production trusted proxy setting preflight failed'

if [ -n "$(git status --porcelain=v1)" ]; then
  die 'deployment worktree is dirty; refusing to deploy'
fi

printf 'deploy: pulling main with fast-forward only\n'
git pull --ff-only origin main
[ "$(git rev-parse HEAD)" = "$(git rev-parse FETCH_HEAD)" ] || die 'checkout is not at origin/main'

if [ -n "$(git status --porcelain=v1)" ]; then
  die 'git pull produced a dirty worktree; refusing to deploy'
fi

deployment_project_name="${PROJECT_NAME}-$(git rev-parse --short=12 HEAD)"
printf 'deploy: verifying immutable artifact bundle\n'
PYTHONPATH="$SCRIPT_DIR/src" python3 -B scripts/verify_artifact_bundle.py --bundle "$BUNDLE_DIR"
[ -d "$BUNDLE_DIR/model-cache" ] || die 'model-cache is missing'

bundle_id="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["bundle_id"])' "$BUNDLE_DIR/bundle-lock.json")"
client_build_sha="$(git rev-parse HEAD)"
image_tag="crs-course-recommender:${bundle_id}-g$(git rev-parse --short=12 HEAD)"
export CRS_IMAGE_TAG="$image_tag"
export CLIENT_BUILD_SHA="$client_build_sha"

if [ "$MODE" = --build-only ]; then
  printf 'deploy: building image with verified named context\n'
  CRS_ARTIFACT_BUNDLE_DIR="$BUNDLE_DIR" \
    docker compose --project-name "$deployment_project_name" \
      -f compose.yaml -f compose.build.yaml build
  docker image inspect --format 'deploy: built {{.Id}}' "$image_tag"
  exit 0
fi

[ "$(docker image inspect --format '{{.Id}}' "$image_tag")" = "$TESTED_IMAGE" ] || die 'tested image does not match this revision and bundle'
docker compose --project-name "$deployment_project_name" -f compose.yaml config --quiet

printf 'deploy: preserving previous application container before cutover\n'
running_ids="$(docker ps -q --filter "label=com.docker.compose.service=crs-app")"
mapfile -t running_app_containers < <(printf '%s' "$running_ids")
if [ "${#running_app_containers[@]}" -gt 1 ]; then
  die 'multiple running crs-app containers found; refusing to guess the production target'
fi
if [ "${#running_app_containers[@]}" -eq 1 ]; then
  previous_container_id="${running_app_containers[0]}"
  previous_project="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$previous_container_id")"
  [ "$previous_project" != "$deployment_project_name" ] || die 'release already running'
  previous_container_was_running=1
  cutover_started=1
  docker stop "$previous_container_id"
fi

cutover_started=1
printf 'deploy: starting immutable image\n'
docker compose --project-name "$deployment_project_name" \
  -f compose.yaml up -d --no-build

deadline=$(( $(date +%s) + HEALTH_TIMEOUT_SECONDS ))
container_id=""
while :; do
  container_id="$(docker compose --project-name "$deployment_project_name" \
    -f compose.yaml ps -q crs-app)"
  health=""
  if [ -n "$container_id" ]; then
    health="$(docker inspect --format '{{.State.Health.Status}}' "$container_id" 2>/dev/null || true)"
  fi
  if [ "$health" = healthy ] && \
     curl --fail --silent --show-error --max-time 5 "$READY_URL" >/dev/null 2>&1; then
    break
  fi
  [ "$(date +%s)" -lt "$deadline" ] || die "readiness timeout: $READY_URL"
  sleep 2
done

verify_container_on_fixed_network "$container_id" || \
  die 'new application container is not attached to the fixed production network'
[ "$(docker inspect --format '{{.Image}}' "$container_id")" = "$TESTED_IMAGE" ] || die 'running image mismatch'

verify_release() {
  curl --fail --silent --show-error --max-time 15 "$1" | python3 -c '
import json, sys
with open(sys.argv[1], encoding="utf-8") as source:
    expected = json.load(source)
actual = json.load(sys.stdin)
for key in ("academic_year", "semester", "course_count"):
    if key not in expected or actual.get(key) != expected[key]:
        sys.exit(f"release mismatch: {key}")
if actual.get("status") != "ready" or actual.get("weekly_scores_enabled") is not True:
    sys.exit("weekly recommendations are not ready")
' "$BUNDLE_DIR/vector/artifact-manifest.json"
}

curl --fail --silent --show-error --max-time 5 "$LIVE_URL" >/dev/null
verify_release "$READY_URL"

[ -n "$container_id" ] || die 'Compose did not report the application container'
health=$(docker inspect --format '{{.State.Health.Status}}' "$container_id")
[ "$health" = healthy ] || die "container health is $health"

if [ "${CRS_SKIP_PUBLIC_HEALTH:-0}" != 1 ]; then
  printf 'deploy: checking public readiness endpoint\n'
  verify_release "$PUBLIC_READY_URL" \
    || die "public readiness failed: $PUBLIC_READY_URL"
fi

cutover_started=0
printf 'deploy: success project=%s container=%s health=%s image=%s\n' \
  "$deployment_project_name" "$container_id" "$health" \
  "$(docker inspect --format '{{.Config.Image}}' "$container_id")"
