#!/usr/bin/env bash
set -euo pipefail
umask 077
if [[ "${1:-}" == --help ]]; then
  echo 'Usage: sudo restore-drill-native.sh DATABASE_DUMP IMAGE_ARCHIVE [PRIVATE_CONFIG]'
  echo 'Or: sudo restore-drill-native.sh DATABASE_DUMP --without-images [PRIVATE_CONFIG]'
  echo 'PRIVATE_CONFIG defaults to the matching timestamp under /var/backups/mini-market/config.'
  echo 'Inputs must resolve under /var/backups/mini-market/database and /var/backups/mini-market/images.'
  echo 'Creates a new isolated restore database and directory; retains both for inspection.'
  exit 0
fi
[[ "$(id -u)" == 0 ]] || { echo 'Run as root'; exit 1; }
[[ "$#" == 2 || "$#" == 3 ]] || { echo 'Expected database dump, image archive and optional private config'; exit 1; }
for task_command in realpath sudo pg_restore python3 od stat; do
  command -v "$task_command" >/dev/null || { echo 'A required restore tool is unavailable'; exit 1; }
done
task_dump="$(realpath -e -- "$1")"
task_without_images=false
task_archive=''
if [[ "$2" == --without-images ]];then task_without_images=true;else task_archive="$(realpath -e -- "$2")";fi
case "$task_dump" in /var/backups/mini-market/database/*.dump) ;; *) echo 'Database backup path rejected'; exit 1 ;; esac
if ! "$task_without_images";then
 case "$task_archive" in /var/backups/mini-market/images/*.tar.gz) ;; *) echo 'Image backup path rejected'; exit 1 ;; esac
 [[ -f "$task_archive" && -s "$task_archive" ]] || { echo 'Image archive must be nonempty'; exit 1; }
fi
[[ -f "$task_dump" && -s "$task_dump" ]] || { echo 'Database backup must be nonempty'; exit 1; }
task_stamp="$(basename "$task_dump" .dump)"
[[ "$task_stamp" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || { echo 'Invalid database timestamp'; exit 1; }
if ! "$task_without_images";then [[ "$(basename "$task_archive")" == "$task_stamp.tar.gz" ]] || { echo 'Database and image timestamps must match'; exit 1; };fi
task_config="$(realpath -e -- "${3:-/var/backups/mini-market/config/$task_stamp.env}")"
case "$task_config" in /var/backups/mini-market/config/*.env) ;; *) echo 'Private configuration path rejected'; exit 1 ;; esac
[[ "$(basename "$task_config")" == "$task_stamp.env" ]] || { echo 'Database and configuration timestamps must match'; exit 1; }
[[ -s "$task_config" && "$(stat -c '%u:%a' "$task_config")" == 0:600 ]] || { echo 'Private configuration must be nonempty and root-owned mode 600'; exit 1; }
[[ -x /opt/node24/bin/node ]] || { echo 'Offline phone key verification needs the deployed Node runtime'; exit 1; }

# Validate all members before writing any files. Extraction uses exclusive opens,
# ignores archive ownership/modes, and never calls tar's unrestricted extraction.
images_archive() {
  python3 - "$1" "$2" "$3" <<'PY_IMAGES'
import os,re,shutil,sys,tarfile
from pathlib import Path

archive_path,output,action=sys.argv[1:4]
if action not in ('validate','extract'):
    raise SystemExit('Invalid archive action')
name_pattern=re.compile(r'images/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?:-(?:list|avatar))?\.jpg\Z')
try:
    with tarfile.open(archive_path,'r:gz') as archive:
        members=archive.getmembers()
        seen=set()
        files=[]
        total=0
        for member in members:
            if member.name in seen:
                raise ValueError('duplicate archive member')
            seen.add(member.name)
            if member.isdir() and member.name in ('images','images/'):
                continue
            if not member.isreg() or member.issparse() or not name_pattern.fullmatch(member.name):
                raise ValueError('invalid image archive member path or type')
            if member.size<0:
                raise ValueError('invalid image size')
            total+=member.size
            files.append(member)
        if action=='extract':
            destination=Path(output)
            if destination.is_symlink() or not destination.is_dir() or any(destination.iterdir()):
                raise ValueError('restore directory must be an empty real directory')
            if shutil.disk_usage(destination).free<total+5368709120:
                raise ValueError('restore disk space too low')
            image_directory=destination/'images'
            image_directory.mkdir(mode=0o700)
            for member in files:
                target=image_directory/Path(member.name).name
                flags=os.O_WRONLY|os.O_CREAT|os.O_EXCL|getattr(os,'O_NOFOLLOW',0)
                descriptor=os.open(target,flags,0o600)
                with os.fdopen(descriptor,'wb') as writer, archive.extractfile(member) as reader:
                    shutil.copyfileobj(reader,writer)
        print('Image archive validated: '+str(len(files))+' files, '+str(total)+' bytes')
except (OSError,ValueError,tarfile.TarError):
    raise SystemExit('Image archive validation or exclusive extraction failed')
PY_IMAGES
}

pg_restore --list "$task_dump" >/dev/null
if ! "$task_without_images";then images_archive "$task_archive" '' validate;fi
task_unique="$(date -u +%Y%m%d%H%M%S)_$$_$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
task_database="mini_market_restore_drill_$task_unique"
[[ "$task_database" =~ ^mini_market_restore_drill_[0-9]{14}_[0-9]+_[a-f0-9]{8}$ && ${#task_database} -le 63 ]] || { echo 'Invalid generated restore database name'; exit 1; }
task_root=/var/lib/mini-market/restore-drills
[[ ! -L "$task_root" ]] || { echo 'Restore root must not be a symlink'; exit 1; }
install -d -m 0700 "$task_root"
[[ "$(realpath -e -- "$task_root")" == "$task_root" ]] || { echo 'Restore root path rejected'; exit 1; }
task_directory="$task_root/$task_unique"
mkdir -m 0700 -- "$task_directory"
task_created_database=''
retain_targets() {
  [[ -z "$task_created_database" ]] || echo "Retained restore database: $task_created_database"
  echo "Retained restore directory: $task_directory"
}
trap retain_targets EXIT
# createdb fails if the generated target exists. No existing database is dropped.
sudo -u postgres createdb --template=template0 --owner=postgres -- "$task_database"
task_created_database="$task_database"
sudo -u postgres pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname "$task_database" < "$task_dump"
if ! "$task_without_images";then images_archive "$task_archive" "$task_directory" extract;fi

# Export only ciphertext and image references into the root-private drill
# directory. Never source credentials as shell code or print phone plaintext.
if ! "$task_without_images";then
sudo -u postgres psql -X -qAt -v ON_ERROR_STOP=1 -d "$task_database" > "$task_directory/image-references.ndjson" <<'SQL_IMAGES'
BEGIN READ ONLY;
SELECT json_build_object('files',json_build_array(json_build_array(filename,bytes),json_build_array(list_filename,list_bytes),json_build_array(avatar_filename,avatar_bytes))) FROM images;
SELECT json_build_object('reference',avatar) FROM users WHERE avatar<>'';
SELECT json_build_object('reference',images) FROM goods;
SELECT json_build_object('reference',snapshot) FROM orders;
SELECT json_build_object('reference',row_to_json(d)) FROM delivery_evidence d;
COMMIT;
SQL_IMAGES
python3 - "$task_directory/image-references.ndjson" "$task_directory/images" <<'PY_REFERENCES'
import json,re,sys
from pathlib import Path
source,directory=map(Path,sys.argv[1:3])
pattern=re.compile(r'[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?:-(?:list|avatar))?\.jpg\Z')
url_pattern=re.compile(r'/images/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?:-(?:list|avatar))?\.jpg)(?=[?\s"\\]|$)')
checked=set()
def check(name,expected=None):
    if not isinstance(name,str) or not pattern.fullmatch(name):
        raise ValueError('invalid image metadata filename')
    target=directory/name
    if target.is_symlink() or not target.is_file() or target.stat().st_size<1:
        raise ValueError('missing or empty referenced image')
    if expected is not None and target.stat().st_size!=expected:
        raise ValueError('image byte count mismatch')
    checked.add(name)
def references(value):
    if isinstance(value,str):
        for name in url_pattern.findall(value):
            if name not in checked:
                check(name)
    elif isinstance(value,list):
        for item in value: references(item)
    elif isinstance(value,dict):
        for item in value.values(): references(item)
try:
    with source.open() as reader:
        for line in reader:
            if not line.strip(): continue
            row=json.loads(line)
            for name,size in row.get('files',[]):
                if name is not None: check(name,size)
            references(row.get('reference'))
except (OSError,ValueError,TypeError):
    raise SystemExit('Restored image references or byte counts failed validation')
print('Restored image reference checks completed: '+str(len(checked))+' files')
PY_REFERENCES
else
 echo 'Image restoration deliberately skipped by policy; image references are not recoverable from this backup'
fi
sudo -u postgres psql -X -qAt -v ON_ERROR_STOP=1 -d "$task_database" > "$task_directory/phone-ciphertexts.ndjson" <<'SQL_PHONES'
SELECT json_build_object('id',id,'ciphertext',phone_ciphertext) FROM users WHERE phone_verified_at IS NOT NULL;
SQL_PHONES
/opt/node24/bin/node --input-type=module - "$task_config" "$task_directory/phone-ciphertexts.ndjson" <<'JS_PHONE_KEY'
import {readFileSync} from 'node:fs';
import {createDecipheriv} from 'node:crypto';
try {
  const config=readFileSync(process.argv[2],'utf8');
  const match=config.match(/^PHONE_ENCRYPTION_KEY=([a-f0-9]{64})\s*$/im);
  const rows=readFileSync(process.argv[3],'utf8').trim().split('\n').filter(Boolean);
  if(rows.length && !match)throw new Error();
  for(const line of rows){
    const row=JSON.parse(line);
    const [version,iv,tag,ciphertext,extra]=String(row.ciphertext).split('.');
    if(version!=='v1'||extra!==undefined||!iv||!tag||!ciphertext)throw new Error();
    const decipher=createDecipheriv('aes-256-gcm',Buffer.from(match[1],'hex'),Buffer.from(iv,'base64url'));
    decipher.setAAD(Buffer.from(`user-phone:v1:${row.id}`));
    decipher.setAuthTag(Buffer.from(tag,'base64url'));
    const phone=Buffer.concat([decipher.update(Buffer.from(ciphertext,'base64url')),decipher.final()]).toString('utf8');
    if(!/^\+[0-9]{6,19}$/.test(phone))throw new Error();
  }
  console.log('Offline phone key verification completed');
} catch {console.error('Private configuration or phone decryption verification failed');process.exitCode=1;}
JS_PHONE_KEY

task_mismatches="$(sudo -u postgres psql -X -qAt -v ON_ERROR_STOP=1 -d "$task_database" <<'SQL_CHECK'
BEGIN READ ONLY;
WITH ledger_totals AS (
  SELECT user_id,sum(spendable_delta) spendable,sum(sale_frozen_delta) sale_frozen,
    sum(withdrawal_frozen_delta) withdrawal_frozen,sum(withdrawable_delta) withdrawable
  FROM ledger GROUP BY user_id
)
SELECT count(*) FROM users u LEFT JOIN wallets w ON w.user_id=u.id LEFT JOIN ledger_totals l ON l.user_id=u.id
WHERE w.user_id IS NULL OR w.spendable IS DISTINCT FROM coalesce(l.spendable,0)
  OR w.sale_frozen IS DISTINCT FROM coalesce(l.sale_frozen,0)
  OR w.withdrawal_frozen IS DISTINCT FROM coalesce(l.withdrawal_frozen,0)
  OR w.withdrawable IS DISTINCT FROM coalesce(l.withdrawable,0);
COMMIT;
SQL_CHECK
)"
[[ "$task_mismatches" =~ ^[0-9]+$ ]] || { echo 'Wallet comparison did not return a valid count'; exit 1; }
sudo -u postgres psql -X -qAt -v ON_ERROR_STOP=1 -d "$task_database" <<'SQL_COUNTS'
BEGIN READ ONLY;
SELECT json_build_object('users',(SELECT count(*) FROM users),'goods',(SELECT count(*) FROM goods),
  'orders',(SELECT count(*) FROM orders),'messages',(SELECT count(*) FROM messages),
  'images',(SELECT count(*) FROM images),'ledger',(SELECT count(*) FROM ledger));
SELECT json_build_object('wallet_spendable',coalesce(sum(spendable),0)::text,
  'wallet_sale_frozen',coalesce(sum(sale_frozen),0)::text,
  'wallet_withdrawal_frozen',coalesce(sum(withdrawal_frozen),0)::text,
  'wallet_withdrawable',coalesce(sum(withdrawable),0)::text) FROM wallets;
SELECT json_build_object('ledger_spendable',coalesce(sum(spendable_delta),0)::text,
  'ledger_sale_frozen',coalesce(sum(sale_frozen_delta),0)::text,
  'ledger_withdrawal_frozen',coalesce(sum(withdrawal_frozen_delta),0)::text,
  'ledger_withdrawable',coalesce(sum(withdrawable_delta),0)::text) FROM ledger;
COMMIT;
SQL_COUNTS
echo "Wallet/ledger mismatches: $task_mismatches"
[[ "$task_mismatches" == 0 ]] || { echo 'Restore drill requires wallet/ledger review'; exit 1; }
echo 'Restore drill checks completed; retained targets require operator inspection.'
