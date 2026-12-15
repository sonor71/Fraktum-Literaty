#!/usr/bin/env bash
set -euo pipefail

project="literary-tatnet-test-$$"
postgres="$project-postgres"
rest="$project-rest"
cleanup() {
  docker rm -f "$rest" "$postgres" > /dev/null 2>&1 || true
  docker network rm "$project" > /dev/null 2>&1 || true
}
trap cleanup EXIT
docker network create "$project" > /dev/null
docker run --name "$postgres" --network "$project" --network-alias postgres -d -p 127.0.0.1::5432 \
  -e POSTGRES_PASSWORD=tatnet_fixture_pg -e POSTGRES_DB=literary_communities_test postgres:17-alpine > /dev/null

for attempt in {1..30}; do
  if docker exec "$postgres" pg_isready -q -h 127.0.0.1 -U postgres -d literary_communities_test; then break; fi
  sleep 1
done
docker exec "$postgres" psql -U postgres -d literary_communities_test -v ON_ERROR_STOP=1 \
  -c "create role tatnet_authenticator login noinherit password 'tatnet_fixture_rest';" > /dev/null

docker run --name "$rest" --network "$project" -d -p 127.0.0.1::3000 -p 127.0.0.1::3001 \
  -e PGRST_DB_URI=postgresql://tatnet_authenticator:tatnet_fixture_rest@postgres/literary_communities_test \
  -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=tatnet_authenticator -e PGRST_ADMIN_SERVER_PORT=3001 \
  -e PGRST_JWT_SECRET=literal-test-jwt-secret-for-tatnet-contract-fixture postgrest/postgrest:v14.18 > /dev/null
http=$(docker port "$rest" 3000/tcp)
admin=$(docker port "$rest" 3001/tcp)
db=$(docker port "$postgres" 5432/tcp)
for attempt in {1..30}; do
  if curl --silent --fail "http://$admin/ready" > /dev/null; then break; fi
  sleep 1
done
curl --silent --show-error --fail "http://$admin/ready" > /dev/null

LIT_TATNET_TEST_REST_URL="http://$http" \
LIT_COMMUNITY_TEST_DATABASE_URL="postgresql://postgres:tatnet_fixture_pg@$db/literary_communities_test" \
  node --test tests/integration/tatnet-compatibility.test.js
