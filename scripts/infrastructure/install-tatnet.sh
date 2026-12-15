#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf 'Usage: %s check|install|rollback /absolute/path/to/operator.env\n' "$0" >&2
  exit 2
}
[[ $# = 2 && $2 = /* && -f $2 ]] || usage
operation=$1
case "$operation" in check|install|rollback) ;; *) usage ;; esac
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
set -a
# The operator-owned shell file contains public runtime settings and a libpq service name.
source "$2"
set +a
: "${LIT_TATNET_STATE:?Set an absolute directory for release state}"
: "${LIT_WEB_PORT:=8890}"
[[ "$LIT_TATNET_STATE" = /* && "$LIT_WEB_PORT" =~ ^[0-9]{1,5}$ ]] || usage
state=$LIT_TATNET_STATE
compose() {
  env -u LIT_WEB_IMAGE -u LIT_TATNET_CONFIG -u LIT_WEB_PORT docker compose -p literary-tatnet --env-file "$1" -f infra/tatnet/compose.yml "${@:2}"
}
activate() {
  compose "$1" up -d --force-recreate web || return
  local port
  port=$(sed -n 's/^LIT_WEB_PORT=//p' "$1")
  curl -fsS --retry 5 --retry-connrefused --max-time 5 "http://127.0.0.1:$port/healthz" >/dev/null
}
if [[ "$operation" = rollback ]]; then
  test -s "$state/previous.env"
  activate "$state/previous.env"
  mv "$state/previous.env" "$state/active.env"
  exit
fi
: "${LIT_TATNET_DB_SERVICE:?Set the approved libpq service name}"
[[ "$LIT_TATNET_DB_SERVICE" =~ ^[a-zA-Z0-9_-]+$ ]] || usage
: "${VITE_SUPABASE_URL:?Set the public TatNet API URL}"
: "${VITE_SUPABASE_PUBLISHABLE_KEY:?Set the public browser key}"
sql() { psql "service=$LIT_TATNET_DB_SERVICE" -X -v ON_ERROR_STOP=1 "$@"; }
gate=supabase/diagnostics/tatnet_release_gate.sql
sql -v installed=false -f "$gate"
node scripts/infrastructure/probe-tatnet-api.mjs --auth-only
[[ "$operation" = install ]] || exit 0

umask 077
mkdir -p "$state"
exec 9>"$state/installation.lock"
flock -n 9
sha=$(git rev-parse HEAD)
prepared=$(mktemp -d "$state/release-$sha.XXXXXX")
node scripts/infrastructure/configure-tatnet-web.mjs --directory "$prepared/public"
if [[ -z "${LIT_WEB_IMAGE:-}" ]]; then
  LIT_WEB_IMAGE="literary-tatnet:$sha"
  build_options=()
  if [[ -n "${LIT_BUILD_CA_FILE:-}" ]]; then build_options+=(--secret "id=proxy_ca,src=$LIT_BUILD_CA_FILE"); fi
  git archive HEAD | docker build "${build_options[@]}" --target web -f infra/self-host/Dockerfile --build-arg "COMMIT_SHA=$sha" \
    --build-arg "BUILD_ID=tatnet-$sha" --tag "$LIT_WEB_IMAGE" -
else
  [[ "$LIT_WEB_IMAGE" =~ @sha256:[a-f0-9]{64}$ ]] || { printf 'Pin LIT_WEB_IMAGE by digest\n' >&2; exit 1; }
  docker pull "$LIT_WEB_IMAGE"
fi
printf 'LIT_WEB_IMAGE=%s\nLIT_WEB_PORT=%s\nLIT_TATNET_CONFIG=%s\n' "$LIT_WEB_IMAGE" "$LIT_WEB_PORT" "$prepared/public" > "$prepared/compose.env"
compose "$prepared/compose.env" config -q
docker run --rm -v "$prepared/public/site.conf:/etc/nginx/conf.d/site.conf:ro" "$LIT_WEB_IMAGE" nginx -t
docker run --rm --entrypoint cat "$LIT_WEB_IMAGE" /usr/share/nginx/html/build-info.json |
  node -e 'if(JSON.parse(require("node:fs").readFileSync(0)).commit!==process.argv[1])process.exit(1)' "$sha"

if [[ $(sql -qAt -c "select to_regprocedure('public.lit_commit_feed_post(uuid,text,jsonb)') is not null") = f ]]; then
  sql -qAt -f supabase/diagnostics/tatnet_rollback_snapshot.sql > "$prepared/database-rollback.sql"
  [[ $(head -n1 "$prepared/database-rollback.sql") = 'begin;' && $(tail -n1 "$prepared/database-rollback.sql") = 'commit;' ]]
  sql -f supabase/migrations/20261215132648_literary_tatnet_contract.sql
fi
sql -v installed=true -f "$gate"
node scripts/infrastructure/probe-tatnet-api.mjs
if ! activate "$prepared/compose.env" || ! curl -fsS --max-time 5 "http://127.0.0.1:$LIT_WEB_PORT/build-info.json" |
  node -e 'if(JSON.parse(require("node:fs").readFileSync(0)).commit!==process.argv[1])process.exit(1)' "$sha"; then
  if [[ -s "$state/active.env" ]]; then activate "$state/active.env"; else compose "$prepared/compose.env" stop web; fi
  printf 'Frontend smoke test failed. Database rollback receipt, if generated, is in %s\n' "$prepared" >&2
  exit 1
fi
if [[ -s "$state/active.env" ]]; then cp "$state/active.env" "$state/previous.env"; fi
mv "$prepared/compose.env" "$state/active.env"
printf 'TatNet candidate %s is running on 127.0.0.1:%s. Release files: %s\n' "$sha" "$LIT_WEB_PORT" "$prepared"
