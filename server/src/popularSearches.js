import {pool} from './db.js';
export function createPopularSearchCache({query,now=Date.now,ttlMs=30000}){
 let entry=null,version=0;
 return {
  invalidate(){version++;entry=null;},
  read(){
   if(entry&&entry.expires>now())return entry.promise;
   const generation=version,current={expires:now()+ttlMs,promise:null};
   current.promise=query(`SELECT term,count(DISTINCT user_id) count FROM searches WHERE day>=CURRENT_DATE-30
    AND NOT EXISTS(SELECT 1 FROM users WHERE id=searches.user_id AND closed_at IS NOT NULL)
    GROUP BY term ORDER BY count DESC,term LIMIT 6`).then(r=>r.rows.map(row=>row.term)).catch(e=>{if(entry===current)entry=null;throw e;});
   // Invalidated in-flight reads never become the next caller's cached value.
   if(generation===version)entry=current;return current.promise;
  },
 };
}
const cache=createPopularSearchCache({query:(...args)=>pool.query(...args)});
export const cachedPopularSearches=()=>cache.read();
export const invalidatePopularSearches=()=>cache.invalidate();
