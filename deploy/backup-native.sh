#!/usr/bin/env bash
set -euo pipefail
# One canonical backup policy for manual and scheduled invocations.
exec /usr/bin/bash "$(dirname -- "$0")/backup-db-native.sh" "$@"
