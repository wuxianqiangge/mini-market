#!/usr/bin/env bash
set -euo pipefail
[[ "$(id -u)" == 0 ]] || { echo 'Run as root'; exit 1; }
umask 077
exec 9>/run/mini-market-backup.lock
flock -n 9 || { echo 'Backup already running'; exit 1; }
task_root=/var/backups/mini-market
for task_subdir in database config sets;do install -d -m0700 -o root -g root "$task_root/$task_subdir";done
# Only new database/config sets are rotated. Existing image-bearing archives
# remain untouched; never delete the last verified database/config set.
prune_sets(){ python3 - "$task_root" <<'PY_RETENTION'
import re,sys,time
from pathlib import Path
root=Path(sys.argv[1]);sets=[]
for marker in (root/'sets').glob('*.verified'):
    stamp=marker.stem
    if not re.fullmatch(r'\d{8}T\d{6}Z',stamp) or marker.is_symlink() or not marker.is_file():
        continue
    if marker.read_text().strip()!='database config verified':
        continue
    files=[root/'database'/(stamp+'.dump'),root/'config'/(stamp+'.env')]
    if all(p.is_file() and not p.is_symlink() and p.stat().st_size>0 for p in files):
        sets.append((stamp,marker,files))
sets.sort(key=lambda entry:entry[0],reverse=True)
for index,(stamp,marker,files) in enumerate(sets[1:],start=1):
    if index>=14 or marker.stat().st_mtime<time.time()-7*86400:
        marker.unlink()
        for file in files: file.unlink()
PY_RETENTION
}
prune_sets
task_stamp="$(date -u +%Y%m%dT%H%M%SZ)"
task_dump="$task_root/database/$task_stamp.dump"
task_config="$task_root/config/$task_stamp.env"
[[ ! -e "$task_dump" && ! -e "$task_config" ]] || { echo 'Backup timestamp already exists'; exit 1; }
task_available=$(df --output=avail -B1 "$task_root" | tail -1 | tr -d ' ')
task_database_bytes=$(sudo -u postgres psql -X -qAt -v ON_ERROR_STOP=1 -d mini_market -c "SELECT pg_database_size(current_database())")
[[ "$task_database_bytes" =~ ^[0-9]+$ ]] || { echo 'Database size unavailable'; exit 1; }
[[ "$task_available" -gt $((5368709120 + task_database_bytes)) ]] || { echo 'Backup disk space too low'; exit 1; }
trap 'rm -f -- "$task_dump.part" "$task_config.part" "$task_root/sets/$task_stamp.verified.part"' EXIT
sudo -u postgres pg_dump -d mini_market -Fc > "$task_dump.part"
install -m0600 /etc/mini-market/server.env "$task_config.part"
pg_restore --list "$task_dump.part" >/dev/null
[[ -s "$task_config.part" ]] || { echo 'Configuration backup is empty'; exit 1; }
mv "$task_dump.part" "$task_dump"
mv "$task_config.part" "$task_config"
printf 'database config verified\n' > "$task_root/sets/$task_stamp.verified.part"
mv "$task_root/sets/$task_stamp.verified.part" "$task_root/sets/$task_stamp.verified"
prune_sets
echo "Database and private configuration backup completed; images omitted by policy: $task_stamp"
