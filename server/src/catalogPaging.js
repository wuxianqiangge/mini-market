import {createHash} from 'node:crypto';
import {fail,uuid} from './security.js';
export function catalogScope(query,sort){return createHash('sha256').update(JSON.stringify({q:String(query.get('q')||'').trim().slice(0,60).toLowerCase().split(/\s+/).filter(Boolean).join(' '),category:query.get('category')||'',sort})).digest('hex');}
export function catalogCursor(row,scope){return Buffer.from(JSON.stringify(row.rank_generation?{v:2,generation:String(row.rank_generation),score:row.rank_score,at:row.cursor_at,id:row.id,scope}:{at:row.cursor_at,id:row.id})).toString('base64url');}
export function catalogPaging(query,{effectiveSort}={}){
 const limit=Number(query.get('limit') ?? 50),page=Number(query.get('page') ?? 0),mode=query.get('compact');
 if(!Number.isInteger(limit) || limit<1 || limit>50 || !Number.isInteger(page) || page<0 || page>10000 || mode!==null && !['0','1'].includes(mode))fail('目录分页参数无效');
 const sort=effectiveSort||query.get('sort')||'performance';if(!['latest','performance'].includes(sort))fail('目录排序参数无效');
 const scope=catalogScope(query,sort);let at=null,id=null,generation=null,score=null;const encoded=query.get('cursor');
 if(encoded!==null){if(page!==0 || !encoded || encoded.length>512 || !/^[A-Za-z0-9_-]+$/.test(encoded))fail('目录游标无效');
  try{const decoded=JSON.parse(Buffer.from(encoded,'base64url').toString());if(typeof decoded.at!=='string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?\+00$/.test(decoded.at) || !Number.isFinite(Date.parse(decoded.at)) || new Date(decoded.at).toISOString().slice(0,19)!==decoded.at.slice(0,19).replace(' ','T') || !uuid(decoded.id))fail('目录游标无效');
   if(decoded.v===2){if(sort!=='performance'||!/^\d{1,19}$/.test(decoded.generation)||BigInt(decoded.generation)<1n||BigInt(decoded.generation)>9223372036854775807n||typeof decoded.generation!=='string'||!Number.isInteger(decoded.score)||decoded.score<0||decoded.score>10000||decoded.scope!==scope)fail('目录游标与查询条件不一致');generation=decoded.generation;score=decoded.score;}
   else if(sort!=='latest'||decoded.v!==undefined)fail('请刷新推荐列表');
   at=decoded.at;id=decoded.id;}catch{fail('目录游标无效');}
 }
 return {limit,page,compact:mode==='1',at,id,sort,scope,generation,score};
}
