#!/usr/bin/env bash
# REVIEW ONLY: run inside a *fresh* isolated native PG wrapper per invocation.
# Usage: bash tests/studyGradeGrouped.run.sh original|grouped|legacy differential|same|distinct|mixed
# Runner deliberately creates marked dummy database; no external network.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
variant="${1:-}" workload="${2:-}"
case "$variant" in original|grouped|legacy) ;; *) echo 'invalid variant' >&2;exit 2;; esac
case "$workload" in differential|same|distinct|mixed) ;; *) echo 'invalid workload' >&2;exit 2;; esac
[[ "$variant" != legacy || "$workload" != differential ]] || { echo 'legacy is benchmark-only' >&2;exit 2; }
[[ "${PGHOST:-}" == 127.0.0.1 && "${PGDATABASE:-}" == postgres && -n "${PGPORT:-}" ]] || { echo 'requires fresh loopback lab' >&2;exit 2; }
legacy=false grouped=false
if [[ "$variant" == legacy ]]; then legacy=true;fi
if [[ "$variant" == grouped ]]; then grouped=true;fi
psql -X -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE flash_grouped_fixture"
psql -X -v ON_ERROR_STOP=1 -q -c "COMMENT ON DATABASE flash_grouped_fixture IS 'FLASH_GROUPED_REVIEW_DUMMY_ONLY'"
export PGDATABASE=flash_grouped_fixture
psql -X -v ON_ERROR_STOP=1 -q -At -v legacy="$legacy" -v grouped="$grouped" -f "$here/studyGradeGrouped.setup.sql"
echo "VARIANT|$variant|$workload"
if [[ "$workload" == differential ]];then
 psql -X -v ON_ERROR_STOP=1 -q -At -v grouped="$grouped" -f "$here/studyGradeGrouped.differential.sql"
else
 psql -X -v ON_ERROR_STOP=1 -q -At -v legacy="$legacy" -v grouped="$grouped" -v workload="$workload" -f "$here/studyGradeGrouped.benchmark.sql"
fi
