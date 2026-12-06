#!/usr/bin/env bash
# Bench-path update with the same hard rule as install.sh update:
#   no backup → no update.
# Usage: ./deploy/update-bench.sh <site> [pms_master-git-ref]
#   site   e.g. jaref.pms-master.example.com
#   ref    optional branch/tag for apps/pms_master (default: current branch pull)
set -euo pipefail

SITE="${1:-}"
REF="${2:-}"
[ -n "$SITE" ] || { echo "usage: $0 <site> [git-ref]" >&2; exit 2; }

die() { echo "error: $*" >&2; exit 1; }

command -v bench >/dev/null || die "bench not on PATH (run from the frappe-bench root)"
[ -d apps/pms_master ] || die "run from the frappe-bench root (apps/pms_master missing)"

# Frappe before 16.50.0 is open to CVE-2026-137550; PMS Master requires 16.50.0+.
MIN_FRAPPE="16.50.0"
FRAPPE_PY="env/bin/python"
[ -x "$FRAPPE_PY" ] || FRAPPE_PY="python3"
FRAPPE_VER="$("$FRAPPE_PY" -c 'import frappe; print(frappe.__version__)' 2>/dev/null || true)"
if [ -z "$FRAPPE_VER" ]; then
  echo "warning: could not read the installed Frappe version; make sure it is ${MIN_FRAPPE} or later" >&2
elif ! "$FRAPPE_PY" - "$FRAPPE_VER" "$MIN_FRAPPE" <<'PY'
import re, sys
def v(s):
    return tuple(int(x) for x in re.findall(r"\d+", s)[:3])
sys.exit(0 if v(sys.argv[1]) >= v(sys.argv[2]) else 1)
PY
then
  die "Frappe ${FRAPPE_VER} is older than ${MIN_FRAPPE} (security fix, CVE-2026-137550). Update Frappe to v${MIN_FRAPPE} or later first, then rerun. Nothing was changed."
fi

echo "Backing up ${SITE} (bench backup --with-files)…"
bench --site "$SITE" backup --with-files \
  || die "backup failed — update aborted, site untouched"
echo "  backups: sites/${SITE}/private/backups"

echo "Updating pms_master…"
if [ -n "$REF" ]; then
  git -C apps/pms_master fetch --tags origin
  git -C apps/pms_master checkout "$REF"
  git -C apps/pms_master pull --ff-only origin "$REF" 2>/dev/null \
    || git -C apps/pms_master pull --ff-only
else
  git -C apps/pms_master pull --ff-only
fi

echo "Migrating ${SITE}…"
bench --site "$SITE" migrate
bench build --app pms_master
bench --site "$SITE" clear-cache
bench restart

echo "Done. PMS Master on ${SITE} updated after a successful backup."
