import mockIdentity from '../offline-identity.cjs';
import test from 'node:test';import assert from 'node:assert/strict';
import {catalogPaging,catalogCursor} from '../../server/src/catalogPaging.js';
test('legacy catalog stays 50 items, compact opts in to bounded limit and exact timestamp cursor',()=>{
 const initial=catalogPaging(new URLSearchParams());assert.equal(initial.limit,50);assert.equal(initial.page,0);assert.equal(initial.compact,false);assert.equal(initial.sort,'performance');
 const row={id:mockIdentity.sampleId(1),cursor_at:'2026-10-18 00:00:00.123456+00'};
 const q=new URLSearchParams({limit:'20',compact:'1',sort:'latest',cursor:catalogCursor(row)});assert.equal(catalogPaging(q).at,row.cursor_at);assert.equal(catalogPaging(q).limit,20);
 for(const values of [{limit:'0'},{limit:'51'},{limit:'2.5'},{compact:'yes'},{cursor:''},{cursor:'garbage'},{cursor:catalogCursor({...row,cursor_at:'2026-02-30 00:00:00+00'})},{cursor:catalogCursor(row),page:'1'}])assert.throws(()=>catalogPaging(new URLSearchParams(values)));
});

test('compact directory returns card fields and preserves the default full response',async()=>{
 const {pool}=await import('../../server/src/db.js');const original=pool.query;const row={id:mockIdentity.sampleId(1),seller_id:'seller',public_no:1,name:'test',category:'其他',price:'100',images:[],stock:1,status:'on-sale',revision:'0',description:'long detail',created_at:new Date('2026-10-18T00:00:00Z'),cursor_at:'2026-10-18 00:00:00.123456+00'};
 try{pool.query=async(sql,args)=>{if(sql.includes('FROM merchant_rules'))return {rows:[{revision:'0',ranking_enabled:false}]};if(sql.includes('merchant_review_totals')||sql.includes('business_user_totals'))return {rows:[]};assert.ok(sql.includes('LIMIT $6'));return {rows:[row]}};const {catalog}=await import('../../server/src/catalog.js');const full=await catalog({id:'self'},new URLSearchParams());assert.equal(full[0].desc,'long detail');const compact=await catalog({id:'self'},new URLSearchParams({compact:'1',limit:'20'}));assert.equal(compact[0].desc,undefined);assert.equal(compact[0].images,undefined);assert.ok(compact[0].catalogCursor);assert.equal(compact[0].priceMinor,100);}finally{pool.query=original;}
});
