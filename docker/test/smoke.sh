#!/bin/bash
# Check an image: docker/test/smoke.sh <image> [slim|browser]
# Uses Docker's default security settings, so it fails when the image would need extra privileges.
set -euo pipefail
image=$1
variant=${2:-slim}
here=$(cd "$(dirname "$0")" && pwd)
name="dsh-smoke-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
fail() { echo "FAIL: $*" >&2; docker logs "$name" 2>&1 | sed -E 's/token=[^ ]+/token=[redacted]/' >&2 || true; exit 1; }

# The probe is copied into the profile because dsh loads plugins from there.
docker run -d --name "$name" -p 127.0.0.1::3080 -e DSH_TELEMETRY_DISABLED=1 -v "$here:/test:ro" --entrypoint tini "$image" -- sh -c '
  mkdir -p ~/.dsh/profiles/web/node_modules/@fixture
  cp -r /test/probe ~/.dsh/profiles/web/node_modules/@fixture/docker-probe
  exec dsh-entrypoint --patch /test/probe.patch.yml' >/dev/null

for _ in $(seq 120); do
  logs=$(docker logs "$name" 2>&1)
  if [[ $logs == *'PROBE finished'* && $logs == *token=* ]]; then break; fi
  [[ $(docker inspect -f '{{.State.Running}}' "$name") == true ]] || fail 'the container stopped'
  sleep 0.5
done
[[ $logs == *'PROBE finished'* ]] || fail 'dsh did not start'
grep -E '^PROBE .* (ok|FAIL)' <<<"$logs" || true
[[ $logs != *' FAIL '* ]] || fail 'a capability is missing'
[[ $variant != browser || $logs == *'PROBE browserTools ok'* ]] || fail 'the browser tools were not checked'

# The printed address must work from the host.
url=$(grep -oE 'http://localhost:3080/\?token=[^ ]+' <<<"$logs" | head -n 1)
[[ -n $url ]] || fail 'no login address was printed'
origin="http://$(docker port "$name" 3080/tcp | head -n 1)"
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
[[ $(status "$origin/") == 401 ]] || fail 'the page is readable without a login'
jar=$(mktemp)
[[ $(status -c "$jar" "$origin/?${url#*\?}") == 303 ]] || fail 'the login address was rejected'
[[ $(status -b "$jar" "$origin/") == 200 ]] || fail 'the page did not load after the login'
[[ $(status -H 'Host: untrusted.example' "$origin/api/x") == 403 ]] || fail 'an untrusted host name was accepted'
echo 'login ok'

# The page asks for this when a new user opens it.
workspace=$(curl -s -b "$jar" -H 'Content-Type: application/json' "$origin/api/workspace/initializeDefault" \
  -d '{"type":"client-request","rpcId":"smoke","method":"workspace/initializeDefault","payload":{"args":{}}}')
rm -f "$jar"
[[ $workspace == *'"path":"/workspace"'* ]] || fail "the project is not the first workspace: $workspace"
echo 'workspace ok'

for _ in $(seq 40); do
  health=$(docker inspect -f '{{.State.Health.Status}}' "$name")
  [[ $health == healthy ]] && break
  sleep 0.5
done
[[ $health == healthy ]] || fail "the health check reports $health"
echo 'health ok'

docker exec "$name" bash -ec '
  [ "$(id -u)" = 1000 ]
  bwrap --version; git --version; rg --version | head -n 1; ssh -V; echo "bun $(bun --version)"; curl --version | head -n 1; ps -o pid= -p 1 >/dev/null'
if [[ $variant == browser ]]; then docker exec "$name" bun /test/browse.js || fail 'the browser cannot open a page'; fi

SECONDS=0
docker stop -t 10 "$name" >/dev/null
[[ $SECONDS -lt 8 ]] || fail 'dsh did not stop on SIGTERM'
echo 'stop ok'
