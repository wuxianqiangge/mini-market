import { stat } from 'node:fs/promises';
import path from 'node:path';

const originalName = /^[a-f0-9-]{36}\.jpg$/;
const variantName = /^[a-f0-9-]{36}-(?:list|avatar)\.jpg$/;
export function imageFilename(url, publicBaseUrl = process.env.PUBLIC_BASE_URL) {
  const prefix = `${publicBaseUrl}/images/`;
  if (typeof url !== 'string' || !url.startsWith(prefix)) return null;
  const filename = url.slice(prefix.length);
  return originalName.test(filename) ? filename : null;
}

const fileCache=new Map();
export function clearImageFileCache(){fileCache.clear();}
function variantExists(directory,filename){
 const key=path.resolve(directory)+'\0'+filename,now=Date.now(),known=fileCache.get(key);
 if(known && known.expires>now){fileCache.delete(key);fileCache.set(key,known);return known.promise;}
 const entry={expires:now+15000,promise:null};
 entry.promise=stat(path.join(directory,filename)).then(s=>s.isFile() && s.size>0 && s.size<=204800).catch(()=>false).then(ok=>{entry.expires=Date.now()+(ok?15000:250);return ok;});
 fileCache.delete(key);fileCache.set(key,entry);while(fileCache.size>2048)fileCache.delete(fileCache.keys().next().value);
 return entry.promise;
}
// One metadata query per batch; bounded immutable-file cache avoids repeat stat calls.
export async function loadImageViews(db, urls, { directory = process.env.IMAGE_DIR || '/data/images', publicBaseUrl = process.env.PUBLIC_BASE_URL } = {}) {
  const unique = [...new Set(urls.filter(url => typeof url === 'string'))];
  const result = new Map(unique.map(url => [url, { detailUrl: url, listUrl: url, avatarUrl: url }]));
  const names = [...new Set(unique.map(url => imageFilename(url, publicBaseUrl)).filter(Boolean))];
  if (!names.length) return result;
  const { rows } = await db.query('SELECT filename,list_filename,avatar_filename FROM images WHERE filename=ANY($1::text[])', [names]);
  const known = new Map(rows.map(row => [row.filename, row]));
  const existence = new Map();
  const exists = filename => {
    if (!variantName.test(filename || '')) return Promise.resolve(false);
    if (!existence.has(filename)) existence.set(filename, variantExists(directory,filename));
    return existence.get(filename);
  };
  for (let offset = 0; offset < unique.length; offset += 4) {
    await Promise.all(unique.slice(offset, offset + 4).map(async url => {
      const row = known.get(imageFilename(url, publicBaseUrl));
      if (!row) return;
      const view = result.get(url);
      for (const kind of ['list', 'avatar']) {
        const filename = row[`${kind}_filename`];
        if (await exists(filename)) view[`${kind}Url`] = `${publicBaseUrl}/images/${filename}`;
      }
    }));
  }
  return result;
}
