import test,{after} from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL||'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated database');
const {pool}=await import('../../server/src/db.js');const {lockWallets}=await import('../../server/src/money.js');
after(()=>pool.end());
test('wallet operations acquire user key-share before wallet locks, avoiding closure/FK inversion',async()=>{
 const id=randomUUID();await pool.query('INSERT INTO users(id,openid) VALUES($1::uuid,$1::text)',[id]);await pool.query('INSERT INTO wallets(user_id) VALUES($1)',[id]);
 const closing=await pool.connect(),financial=await pool.connect();await closing.query('BEGIN');await financial.query('BEGIN');
 await closing.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[id]);
 let finished=false;const pending=lockWallets(financial,[id]).then(value=>({value}),error=>({error})).finally(()=>{finished=true;});
 try{await new Promise(r=>setTimeout(r,80));assert.equal(finished,false,'financial work must wait before locking wallets');}
 finally{await closing.query('ROLLBACK');closing.release();const out=await pending;await financial.query('ROLLBACK');financial.release();if(out.error)throw out.error;}
});
