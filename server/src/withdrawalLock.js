import {fail,requireId} from './security.js';
import {lockWallets} from './money.js';
export async function lockWithdrawalContext(db,id){
 requireId(id);const seed=(await db.query('SELECT user_id FROM withdrawals WHERE id=$1',[id])).rows[0];if(!seed)fail('提现申请不存在',404);
 await db.query('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE',[seed.user_id]);await lockWallets(db,[seed.user_id]);
 const withdrawal=(await db.query('SELECT * FROM withdrawals WHERE id=$1 FOR UPDATE',[id])).rows[0];if(!withdrawal||withdrawal.user_id!==seed.user_id)fail('提现状态已变化',409);
 return {withdrawal};
}
