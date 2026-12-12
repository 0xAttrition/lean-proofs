#!/bin/bash
# build.sh statement PACKAGE OUT       (preflight, §3.4 step 3; the signer's X_S)
# build.sh solution PACKAGE ARCHIVE OUT (the build host's B2-B3, §3.5)
# PACKAGE and ARCHIVE are .tar.gz files (or, for local-check, directories). Their files are checked against the
# rules of §3.2 by common.mjs (read in memory, never extracted by tar) and only the checked files are given,
# read-only, to a fresh sandbox (sandbox.sh), which builds and exports. Leaves in OUT: build.log (8 MB at most),
# rc, and the export (solution.ndjson, or xs.ndjson, sanity-*.ndjson and standard.json: what Bounty.Target applies, §9.4), each capped at LPM_EXPORT_CAP bytes
# (default 256 MB; a larger export is cut and reported in build.log). Untrusted code runs only in the sandbox.
set -u
here=$(cd "$(dirname "$0")" && pwd)
node "$here/offhost.mjs" host || exit 125
mode=${1:-}
case $mode in
statement) [ $# = 3 ] || { echo "usage: build.sh statement PACKAGE OUT" >&2; exit 2; }; pkg=$2 out=$3 ;;
solution) [ $# = 4 ] || { echo "usage: build.sh solution PACKAGE ARCHIVE OUT" >&2; exit 2; }; pkg=$2 arc=$3 out=$4 ;;
*) echo "usage: build.sh statement PACKAGE OUT | solution PACKAGE ARCHIVE OUT" >&2; exit 2 ;;
esac
mkdir -p "$out" && out=$(cd "$out" && pwd) && rm -f "$out"/*.ndjson "$out/standard.json" "$out/rc"
in=$(mktemp -d); trap 'rm -rf "$in"' EXIT
cap=${LPM_EXPORT_CAP:-268435456}
fin() { echo "$1" > "$out/rc"; exit "$1"; }
if ! node "$here/common.mjs" unpack-package "$pkg" "$in/pkg" > "$out/statement_hash" 2> "$out/build.log"; then fin 1; fi
args=(-i "$in/pkg:pkg")
if [ "$mode" = solution ]; then
  node "$here/common.mjs" unpack-archive "$arc" "$in/sol" 2> "$out/build.log" || fin 1
  args+=(-i "$in/sol:sol" -o out/solution.ndjson); files=solution.ndjson
else
  args+=(-o out/xs.ndjson -o out/sanity-satisfiable.ndjson -o out/sanity-discriminates.ndjson -o out/standard.json)
  files="xs.ndjson sanity-satisfiable.ndjson sanity-discriminates.ndjson standard.json"
fi
LPM_OUT=$in/res LPM_OUT_CAP=$((cap + 1)) "$here/sandbox.sh" -t "${LPM_BUILD_TIMEOUT:-3600}" -m "${LPM_MEM:-16g}" \
  "${args[@]}" -- sh /checker/build.sh "$mode" > "$out/build.log"
rc=$?
[ $rc = 124 ] && echo "sandbox: wall clock exceeded" >> "$out/build.log"
for f in $files; do
  [ -s "$in/res/out/$f" ] || continue
  if [ "$(stat -c %s "$in/res/out/$f")" -gt "$cap" ]; then echo "export: larger than $cap bytes" >> "$out/build.log"; rc=1; continue; fi
  cp "$in/res/out/$f" "$out/$f"
done
fin $rc
