#!/usr/bin/env python3
import datetime, getpass, hashlib, os, pathlib, re, shutil, subprocess, sys, tempfile
if os.geteuid()!=0 or not sys.stdin.isatty():
    raise SystemExit('Use sudo in an interactive server terminal.')
os.umask(0o077)
username=input('Admin username (3-32 letters, digits, _ or -): ').strip()
if not re.fullmatch(r'[A-Za-z0-9_-]{3,32}',username):
    raise SystemExit('Invalid username. No changes made.')
password=getpass.getpass('Admin password (15-128 characters, hidden): ')
if not 15<=len(password)<=128 or len(password.encode())>512 or any(c in password for c in '\r\n\0'):
    raise SystemExit('Use 15-128 characters. No changes made.')
if password!=getpass.getpass('Repeat password (hidden): '):
    raise SystemExit('Passwords differ. No changes made.')
salt=os.urandom(16)
key=hashlib.scrypt(password.encode(),salt=salt,n=32768,r=8,p=3,dklen=32,maxmem=64*1024*1024)
target=pathlib.Path('/etc/mini-market/server.env')
text=target.read_text()
backup=target.parent/('server.env.before-admin-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ'))
shutil.copyfile(target,backup);backup.chmod(0o600)
for name,value in [('ADMIN_USERNAME',username),('ADMIN_PASSWORD_HASH','scrypt:'+salt.hex()+':'+key.hex())]:
    text=re.sub(r'^'+name+r'=.*\n?', '',text,flags=re.M).rstrip()+'\n'+name+'='+value+'\n'
fd,temporary=tempfile.mkstemp(prefix='.admin-',dir=target.parent)
try:
    with os.fdopen(fd,'w') as stream: stream.write(text)
    os.chmod(temporary,0o600);os.replace(temporary,target)
finally:
    if os.path.exists(temporary): os.unlink(temporary)
subprocess.run(['systemctl','restart','mini-market'],check=True)
print('Administrator configured. Previous browser sessions are invalidated.')
print('Open /manage/ on your configured HTTPS domain. Do not share your password.')
