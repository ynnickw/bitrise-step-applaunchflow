#!/usr/bin/env bash
set -euo pipefail
: "${BITRISE_SOURCE_DIR:?Missing Bitrise source directory}"
exec node "$(dirname "$0")/export.mjs"
