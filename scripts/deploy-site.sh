#!/usr/bin/env bash
# Deploy the site (web/) to production from a clean export of HEAD: no key files, no working-tree changes.
# Hosted functions and browsers have different RPC access rules. Create
# both configs only in the disposable export. Never echo deployment output.
set -euo pipefail
repo=$(git -C "$(dirname "$0")/.." rev-parse --show-toplevel)
# Supply both values privately via the deployment environment.
: "${HELIUS_RPC_URL:?Missing server RPC}" "${LEAN_BROWSER_RPC_URL:?Missing browser RPC}"
umask 077
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
git -C "$repo" archive HEAD | tar -x -C "$out"
python3 -I -B - "$out/web" <<'PY_RPC'
import os, pathlib, re, sys, urllib.parse
web = pathlib.Path(sys.argv[1])
server = os.environ["HELIUS_RPC_URL"]
browser = os.environ["LEAN_BROWSER_RPC_URL"]
template = (web / "config.js").read_text()
def valid(url):
    return re.fullmatch(r"https://[a-zA-Z0-9.-]+/[a-zA-Z0-9._~%/?=&+-]*", url)
if "__MAINNET_RPC__" not in template or not valid(server) or not valid(browser) or server == browser:
    raise SystemExit("Two different HTTPS RPC settings and a clean template are required")
def render(url):
    return template.replace("__MAINNET_RPC__", url)
public = render(browser)
if server in public or any(v in public for v in urllib.parse.parse_qs(urllib.parse.urlparse(server).query).get("api-key", [])):
    raise SystemExit("Server credential found in browser config")
(web / "browser-config.js").write_text(public)
(web / "config.js").write_text(render(server))
PY_RPC
unset HELIUS_RPC_URL LEAN_BROWSER_RPC_URL
mkdir -p "$out/web/.vercel" && cp /home/ubuntu/lean-proof-market/web/.vercel/project.json "$out/web/.vercel/"
cd "$out"
if ! vercel deploy --cwd web --prod --yes >/dev/null 2>&1; then
  echo "Production deployment failed. Check Vercel project and login status."
  exit 1
fi
echo "Production deployment ready"
