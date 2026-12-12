#!/bin/bash
# sandbox.sh [-t SECONDS] [-m MEM] [-c CPUS] [-i HOSTPATH:NAME]... [-o FILE]... -- CMD...
# Runs CMD in a fresh container of the checker environment (DESIGN.md §3.6): no network, read-only root, all
# capabilities dropped, no new privileges, user 65534, pids, memory (swap included) and CPU limits, low CPU weight
# and nice 19, LEAN_NUM_THREADS=4. Inputs are mounted read-only at /in/NAME. The only writable places are /job and
# /tmp, both tmpfs inside the container's memory limit, gone with the container. The wall clock is the container's
# first process (`sleep`), and docker kill from outside as well. What leaves: CMD's stdout (capped at 8 MB) and
# its exit code, and each -o FILE (relative to /job, capped at LPM_OUT_CAP bytes, default 256 MB) copied to
# $LPM_OUT/FILE. CMD's stderr is merged into its stdout. Exit code: CMD's, or 124 on timeout, 125 if the sandbox could not start.
set -u -o pipefail
# LPM_LOCK=FILE: one sandbox at a time across processes (the build host and the signer on one small box)
# LPM_CGROUP=NAME.slice: the container's cgroup parent (systemd driver), so that a slice's limits (memory, CPU
# weight) cover the sandbox together with the services that start it
here=$(dirname "$(readlink -f "$0")")
node "$here/offhost.mjs" host || exit 125
remote=0
if [[ -v LPM_PROFILE || -v LPM_INSTANT_MARKET || -v LPM_INSTANT_CONFIG || -v LPM_BUILD_TOKEN_FILE || -v LPM_SIGN_TOKEN_FILE ||
      ( ${LPM_CLUSTER:-} == mainnet-beta && ${LPM_ALLOW:-} == open ) ]]; then
  [[ ${LPM_PROFILE:-} == offhost-mainnet ]] || exit 125
  remote=1
elif [[ -n ${LPM_LOCK:-} && -z ${LPM_LOCKED:-} ]]; then
  exec env LPM_LOCKED=1 flock "$LPM_LOCK" "$0" "$@"
fi
t=3600 mem=16g cpus=4
mounts=() outs=() engine=(docker) runtime=()
image=${LPM_IMAGE:-lean-proof-env:lean-4.36.0-kit-0.2.0}
while [ $# -gt 0 ]; do
  case $1 in
  -t) t=$2; shift 2 ;; -m) mem=$2; shift 2 ;; -c) cpus=$2; shift 2 ;;
  -i) src=${2%:*} name=${2##*:}
      case $name in *[!A-Za-z0-9_.-]* | '') echo "sandbox: bad input name $name" >&2; exit 125 ;; esac
      src=$(readlink -f "$src") || exit 125
      if (( remote )); then
        [[ -d $src && $src =~ ^/tmp/[a-zA-Z0-9_.-]+(/(pkg|sol|e))?$ && $name =~ ^(e|pkg|sol)$ ]] || exit 125
      fi
      mounts+=(--mount "type=bind,src=$src,dst=/in/$name,readonly"); shift 2 ;;
  -o) outs+=("$2"); shift 2 ;;
  --) shift; break ;;
  *) echo "sandbox: unknown option $1" >&2; exit 125 ;;
  esac
done
if (( remote )); then
  [[ $t =~ ^[1-9][0-9]{0,3}$ && $t -le 3600 && $mem =~ ^([1-9]|1[0-6])g$ && $cpus =~ ^[1-4]$ ]] || exit 125
  for f in "${outs[@]}"; do
    [[ $f =~ ^out/((solution|xs|sanity-satisfiable|sanity-discriminates)\.ndjson|standard\.json)$ &&
       ${LPM_OUT:-} =~ ^/tmp/tmp\.[a-zA-Z0-9]+/res$ && ${LPM_OUT_CAP:-} =~ ^[1-9][0-9]{0,8}$ &&
       $LPM_OUT_CAP -le 268435457 ]] || exit 125
  done
  # Repeat enrollment and runtime checks immediately before each job. The
  # rootless client inherits no service environment, credentials or RPC URL.
  node "$here/offhost.mjs" sandbox "$@" || exit 125
  engine=(/usr/bin/env -i PATH=/usr/bin:/bin HOME=/nonexistent /usr/bin/docker --host "$DOCKER_HOST")
  runtime=(--runtime=runsc --pull=never)
fi
name=lpm-$$-$(od -An -N4 -tx4 /dev/urandom | tr -d ' ')
"${engine[@]}" run "${runtime[@]}" -d --name "$name" --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --user 65534:65534 --pids-limit 512 --memory "$mem" --memory-swap "$mem" --cpus "$cpus" --cpu-shares 64 \
  --ulimit core=0 --ulimit nofile=4096:4096 --ipc none --hostname sandbox --log-driver none \
  ${LPM_CGROUP:+--cgroup-parent "$LPM_CGROUP"} \
  --tmpfs /tmp:rw,nosuid,nodev,size=1g,mode=1777 --tmpfs /job:rw,nosuid,nodev,exec,size=8g,mode=1777 \
  "${mounts[@]}" --mount "type=bind,src=$here/inside,dst=/checker,readonly" \
  --mount "type=bind,src=$here/Compare.lean,dst=/compare/Compare.lean,readonly" \
  -e HOME=/tmp -e LEAN_NUM_THREADS=4 -w /job "$image" sleep "$t" > /dev/null || exit 125
if (( remote )); then
  observed=$("${engine[@]}" inspect -f '{{.HostConfig.Runtime}} {{.HostConfig.NetworkMode}} {{.HostConfig.ReadonlyRootfs}} {{.Config.User}} {{.HostConfig.PidsLimit}}' "$name" 2>/dev/null)
  if [[ $observed != "runsc none true 65534:65534 512" ]]; then
    "${engine[@]}" rm -f "$name" >/dev/null 2>&1
    exit 125
  fi
fi
# Only the exact timer child and this invocation's container may be stopped.
watch_container() {
  local timer
  sleep $((t + 5)) & timer=$!
  trap 'kill "$timer" 2>/dev/null; wait "$timer" 2>/dev/null; exit 0' TERM
  wait "$timer" && "${engine[@]}" kill "$name" > /dev/null 2>&1
}
watch_container 2>/dev/null & watch=$!
start=$(date +%s)
"${engine[@]}" exec -w /job "$name" nice -n 19 sh -c 'exec "$@" 2>&1' sh "$@" | head -c 8388608
rc=${PIPESTATUS[0]}
[ "$("${engine[@]}" inspect -f '{{.State.Running}}' "$name" 2>/dev/null)" = true ] && [ $(($(date +%s) - start)) -lt "$t" ] || rc=124
for f in "${outs[@]}"; do
  mkdir -p "${LPM_OUT:?}/$(dirname "$f")"
  "${engine[@]}" exec "$name" cat "/job/$f" 2>/dev/null | head -c "${LPM_OUT_CAP:-268435456}" > "$LPM_OUT/$f"
done
kill "$watch" 2>/dev/null; wait "$watch" 2>/dev/null
"${engine[@]}" rm -f "$name" > /dev/null 2>&1
exit "$rc"
