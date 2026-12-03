#!/usr/bin/env bash
# Deploys the backend API, and the mock voice pipeline unless a real one is configured, to Google
# Cloud Run. Run it from anywhere in the repository after filling in deploy/.env:
#
#   bash deploy/deploy-cloud-run.sh
#
# Run it again to deploy a newer version or a changed setting. Guide: deploy/README.md.
#
# Needs: gcloud (signed in), and Docker running. The images are built on this computer for
# linux/amd64, which Cloud Run runs, and pushed to Artifact Registry in the same project.
#
# AI-assisted code (written with Claude Code), cited per the CSC398 AI policy.

set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
ENV_FILE="$ROOT/deploy/.env"

API_SERVICE=tiwwsah-api
MOCK_SERVICE=tiwwsah-pipeline-mock
REPOSITORY=tiwwsah

fail() { echo "error: $*" >&2; exit 1; }
step() { printf '\n==> %s\n' "$*"; }

[ -f "$ENV_FILE" ] || fail "deploy/.env not found. Copy deploy/.env.example to deploy/.env and fill it in."
# Read KEY=value lines literally (not as shell code), so keys may contain any character. Blank
# lines and # comments are skipped, and one pair of surrounding quotes is removed.
while IFS= read -r line || [ -n "$line" ]; do
  line=${line%$'\r'}
  case "$line" in '' | '#'*) continue ;; esac
  [[ "$line" == *=* ]] || fail "deploy/.env: not KEY=value: $line"
  key=${line%%=*}
  value=${line#*=}
  [[ "$key" =~ ^[A-Z_][A-Z0-9_]*$ ]] || fail "deploy/.env: bad name: $key"
  if [[ "$value" =~ ^\"(.*)\"$ || "$value" =~ ^\'(.*)\'$ ]]; then value=${BASH_REMATCH[1]}; fi
  printf -v "$key" '%s' "$value"
done < "$ENV_FILE"

for name in GCP_PROJECT GCP_REGION APP_URL SUPABASE_URL SUPABASE_PUBLISHABLE_KEY \
            SUPABASE_SECRET_KEY PIPELINE_BACKEND_SECRET DIDIT_API_KEY DIDIT_WORKFLOW_ID; do
  [ -n "${!name:-}" ] || fail "$name is empty in deploy/.env"
done
APP_URL=${APP_URL%/}
case "$APP_URL" in https://*) ;; *) fail "APP_URL must start with https://" ;; esac

# The backend won't start unless this is a JSON list, so check it before deploying anything.
ADMIN_USER_IDS=${ADMIN_USER_IDS:-[]}
UUID='"[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"'
ID_LIST="^\\[ *($UUID( *, *$UUID)*)? *\\]\$"
[[ "$ADMIN_USER_IDS" =~ $ID_LIST ]] ||
  fail 'ADMIN_USER_IDS must be a JSON list of user IDs, e.g. ["<uuid>","<uuid>"]'

command -v gcloud >/dev/null || fail "gcloud is not installed (https://cloud.google.com/sdk/docs/install)"
docker info >/dev/null 2>&1 || fail "Docker is not running"

gc() { gcloud --project "$GCP_PROJECT" --quiet "$@"; }

REGISTRY="$GCP_REGION-docker.pkg.dev/$GCP_PROJECT/$REPOSITORY"
# The images are built from the working tree, so uncommitted changes add -dirty to the tag.
TAG="$(git -C "$ROOT" describe --always --dirty 2>/dev/null || echo build)-$(date -u +%Y%m%d%H%M%S)"

step "Enabling Cloud Run and Artifact Registry (once per project)"
gc services enable run.googleapis.com artifactregistry.googleapis.com
if ! gc artifacts repositories describe "$REPOSITORY" --location "$GCP_REGION" >/dev/null 2>&1; then
  gc artifacts repositories create "$REPOSITORY" --repository-format docker \
    --location "$GCP_REGION" --description "Trust In What We See And Hear images"
fi
gcloud auth configure-docker "$GCP_REGION-docker.pkg.dev" --quiet >/dev/null

# Each value is written as a single-quoted YAML string, so commas, quotes and brackets in it are
# kept as they are. The file holds secrets, so it lives in a private temporary folder and is
# deleted on exit.
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
yaml() { local q="'"; printf "%s: '%s'\n" "$1" "${2//$q/$q$q}"; }  # also right on macOS's Bash 3.2

deploy() {  # deploy <service> <image> <port> [gcloud run deploy options...]
  local service=$1 image=$2 port=$3
  shift 3
  gc run deploy "$service" --image "$image" --region "$GCP_REGION" --port "$port" \
    --allow-unauthenticated "$@"
}

service_url() {
  gc run services describe "$1" --region "$GCP_REGION" --format 'value(status.url)'
}

if [ -z "${PIPELINE_WS_URL:-}" ]; then
  step "Building and deploying the mock voice pipeline"
  MOCK_IMAGE="$REGISTRY/pipeline-mock:$TAG"
  docker build --platform linux/amd64 --target pipeline-mock-prod \
    --build-context voice-pipeline="$ROOT/voice-pipeline" -t "$MOCK_IMAGE" "$ROOT/backend"
  docker push "$MOCK_IMAGE"
  # One instance: the mock is for trying the app, not for load. A call's WebSocket can stay open
  # up to the 3600 s request timeout (calls end by 600 s).
  deploy "$MOCK_SERVICE" "$MOCK_IMAGE" 8001 --timeout 3600 --memory 512Mi --max-instances 1
  MOCK_URL=$(service_url "$MOCK_SERVICE")
  # The mock has no health route, so any answer but "forbidden" shows it is public. gcloud only
  # warns ("Setting IAM policy failed") when it can't make a service public.
  case "$(curl --silent --output /dev/null --write-out '%{http_code}' "$MOCK_URL/")" in
    401 | 403) fail "the mock pipeline isn't public: $MOCK_URL (deploy/README.md, Troubleshooting)" ;;
  esac
  PIPELINE_WS_URL="wss://${MOCK_URL#https://}"
fi

step "Building and deploying the backend"
API_IMAGE="$REGISTRY/backend:$TAG"
docker build --platform linux/amd64 --target api-prod -t "$API_IMAGE" "$ROOT/backend"
docker push "$API_IMAGE"

{
  yaml ENVIRONMENT production
  yaml CORS_ALLOW_ORIGINS "[\"$APP_URL\"]"
  yaml SUPABASE_URL "$SUPABASE_URL"
  yaml SUPABASE_PUBLISHABLE_KEY "$SUPABASE_PUBLISHABLE_KEY"
  yaml SUPABASE_SECRET_KEY "$SUPABASE_SECRET_KEY"
  yaml ADMIN_USER_IDS "$ADMIN_USER_IDS"
  yaml PIPELINE_WS_URL "$PIPELINE_WS_URL"
  yaml PIPELINE_BACKEND_SECRET "$PIPELINE_BACKEND_SECRET"
  yaml IDENTITY_VERIFICATION_RETURN_URL "$APP_URL/verify-identity"
  yaml DIDIT_API_KEY "${DIDIT_API_KEY:-}"
  yaml DIDIT_WORKFLOW_ID "${DIDIT_WORKFLOW_ID:-}"
} > "$WORK/backend-env.yaml"

# 1 GiB leaves room for ffmpeg decoding voice uploads. --env-vars-file replaces every variable, so
# one removed from deploy/.env is removed from the service too.
deploy "$API_SERVICE" "$API_IMAGE" 8000 --memory 1Gi --max-instances 3 \
  --env-vars-file "$WORK/backend-env.yaml"
API_URL=$(service_url "$API_SERVICE")

step "Checking the backend"
curl --fail --silent --show-error "$API_URL/health" ||
  fail "the backend's health check failed: $API_URL/health (deploy/README.md, Troubleshooting)"
echo

cat <<EOF

Deployed.
  Backend:        $API_URL   (API reference: $API_URL/docs)
  Call WebSocket: $PIPELINE_WS_URL
  Frontend:       $APP_URL

In Vercel, NEXT_PUBLIC_API_URL must be $API_URL (deploy/README.md, step 5).
EOF
