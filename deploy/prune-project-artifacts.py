"""Bounded pruning of aged project code/stage copies, never live code or data."""
import json,re,shutil,time
from pathlib import Path

def prune(root,keep,pattern,now=None,max_remove=20):
    root=Path(root)
    if not root.exists(): return 0
    if root.is_symlink(): raise RuntimeError('Project archive root may not be a symlink')
    absolute=root.resolve(strict=True)
    entries=[p for p in root.iterdir() if not p.is_symlink() and p.is_dir() and re.fullmatch(pattern,p.name)]
    entries.sort(key=lambda p:p.stat().st_mtime,reverse=True)
    cutoff=(time.time() if now is None else now)-7*86400
    removed=0
    for target in entries[keep:]:
        if removed>=max_remove: break
        if target.stat().st_mtime>=cutoff: continue
        resolved=target.resolve(strict=True)
        if resolved.parent!=absolute or resolved==absolute: raise RuntimeError('Archive path outside project root')
        shutil.rmtree(target)
        removed+=1
    return removed
