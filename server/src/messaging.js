import {loadImageViews} from './imageViews.js';
// Inject infrastructure so cursor and acknowledgement behavior can be exercised
// without loading credentials or connecting to a production database.
export function createMessaging({ pool, transaction, idempotent, fail, requireId, requireProfile }) {
  function cursor(value) {
    if (typeof value !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value) || BigInt(value) > 9223372036854775807n) fail('无效消息游标');
    return value;
  }
  function view(row, user) {
    return { id: String(row.id), from: row.sender_id === user.id ? 0 : 1, content: row.content, read: !!row.read_at, time: new Date(row.created_at).getTime(),...(row.message_kind==='commission_system'?{kind:'commission_system',commissionId:row.commission_id,systemText:row.content.replace(/^【系统提醒·委托悬赏】/,'')}:{}) };
  }
  async function conversations(user, params = new URLSearchParams()) {

    let bound=null;
    if(params.has('cursor')){try{bound=JSON.parse(Buffer.from(params.get('cursor'),'base64url').toString());if(![0,1].includes(bound.p))throw Error();cursor(bound.id);}catch{fail('会话游标已变化，请刷新');}}
    const {rows}=await pool.query(`WITH entries AS (
      SELECT recipient_id peer,id,0::bigint unread FROM messages WHERE sender_id=$1 AND message_kind='user'
      UNION ALL SELECT sender_id peer,id,CASE WHEN read_at IS NULL THEN 1 ELSE 0 END::bigint unread FROM messages WHERE recipient_id=$1
    ), summaries AS (SELECT e.peer,max(e.id) latest_id,sum(e.unread) unread,coalesce(p.pinned,false)::int pinned
      FROM entries e JOIN users u ON u.id=e.peer AND u.closed_at IS NULL LEFT JOIN conversation_preferences p ON p.user_id=$1 AND p.peer_id=e.peer
      WHERE e.id>coalesce(p.hidden_before,0) GROUP BY e.peer,p.pinned),
    totals AS (SELECT coalesce(sum(unread),0) total_unread FROM summaries),
    page AS (SELECT s.*,CASE WHEN u.public_profile_at IS NOT NULL THEN u.nickname ELSE '藏家'||u.public_no::text END nickname,CASE WHEN u.public_profile_at IS NOT NULL THEN u.avatar ELSE '' END avatar,m.content,m.created_at FROM summaries s JOIN users u ON u.id=s.peer JOIN messages m ON m.id=s.latest_id
      WHERE ($2::int IS NULL OR (s.pinned,s.latest_id)<($2,$3::bigint)) ORDER BY s.pinned DESC,s.latest_id DESC LIMIT 21)
    SELECT page.*,totals.total_unread FROM totals LEFT JOIN page ON true ORDER BY page.pinned DESC,page.latest_id DESC`,[user.id,bound?.p??null,bound?.id??null]);
    const actual=rows.filter(r=>r.peer),views=await loadImageViews(pool,actual.slice(0,20).map(r=>r.avatar));
    const items=actual.slice(0,20).map(r=>({userId:r.peer,name:r.nickname||'藏家',avatar:r.avatar||'/static/chat/avatar-demo.png',avatarThumb:views.get(r.avatar)?.avatarUrl||r.avatar,pinned:!!r.pinned,unread:Number(r.unread),latest:{id:String(r.latest_id),content:r.content,time:new Date(r.created_at).getTime()}}));
    const last=items.at(-1);return {items,unread:Number(rows[0]?.total_unread||0),nextCursor:actual.length>20?Buffer.from(JSON.stringify({p:last.pinned?1:0,id:last.latest.id})).toString('base64url'):null};
  }
  async function preference(user,peer,body){
    requireId(peer);if(peer===user.id || !['hide','pin','unpin'].includes(body.action))fail('会话操作无效');
    return transaction(async db=>{
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[[user.id,peer].sort().join(':')]);
      const latest=(await db.query('SELECT max(id)::text id FROM messages WHERE (sender_id=$1 AND recipient_id=$2) OR (sender_id=$2 AND recipient_id=$1)',[user.id,peer])).rows[0].id;
      if(!latest)fail('会话已过期，请刷新',404);
      await db.query(`INSERT INTO conversation_preferences(user_id,peer_id,hidden_before,pinned) VALUES($1,$2,$3,$4)
        ON CONFLICT(user_id,peer_id) DO UPDATE SET hidden_before=CASE WHEN $5 THEN greatest(conversation_preferences.hidden_before,$3) ELSE conversation_preferences.hidden_before END,pinned=$4,updated_at=now()`,[user.id,peer,body.action==='hide'?latest:'0',body.action==='pin',body.action==='hide']);
      if(body.action==='hide')await db.query('UPDATE messages SET read_at=now() WHERE recipient_id=$1 AND sender_id=$2 AND id<=$3 AND read_at IS NULL',[user.id,peer,latest]);
      return true;
    });
  }

  async function conversationMessages(user, peer, params = new URLSearchParams()) {
    requireId(peer);
    if (params.has('before') && params.has('after')) fail('消息游标不能同时指定');
    const after = params.has('after');
    const bound = params.has('after') ? cursor(params.get('after')) : params.has('before') ? cursor(params.get('before')) : null;
    const pageSql=`SELECT * FROM messages WHERE
      ((sender_id=$1 AND recipient_id=$2) OR (sender_id=$2 AND recipient_id=$1))
      AND (message_kind='user' OR recipient_id=$1)
      AND id>coalesce((SELECT hidden_before FROM conversation_preferences WHERE user_id=$1 AND peer_id=$2),0)
      ${bound ? `AND id ${after ? '>' : '<'} $3` : ''}
      ORDER BY id ${after ? 'ASC' : 'DESC'} LIMIT 21`;
    // The floor and latest page use one snapshot. Directional first-row reads
    // use existing pair indexes without fetching the entire chat history.
    const sql=bound?pageSql:`WITH retained_floor AS (SELECT least(
      (SELECT id FROM messages WHERE sender_id=$1 AND recipient_id=$2 AND message_kind='user' AND id>coalesce((SELECT hidden_before FROM conversation_preferences WHERE user_id=$1 AND peer_id=$2),0) ORDER BY id LIMIT 1),
      (SELECT id FROM messages WHERE sender_id=$2 AND recipient_id=$1 AND id>coalesce((SELECT hidden_before FROM conversation_preferences WHERE user_id=$1 AND peer_id=$2),0) ORDER BY id LIMIT 1)
    )::text oldest_retained_id), page AS (${pageSql})
    SELECT page.*,retained_floor.oldest_retained_id FROM retained_floor LEFT JOIN page ON true ORDER BY page.id DESC`;
    const { rows } = await pool.query(sql, bound ? [user.id, peer, bound] : [user.id, peer]);
    const actual=rows.filter(row=>row.id!=null);
    const hasMore = actual.length > 20;
    const page = actual.slice(0, 20);
    if (!after) page.reverse();
    const items = page.map(row => view(row, user));
    return { items, nextCursor: hasMore ? (after ? items.at(-1).id : items[0].id) : null,...(!bound?{oldestRetainedId:rows[0]?.oldest_retained_id==null?null:String(rows[0].oldest_retained_id)}:{}) };
  }
  async function sendMessage(user, body, key) {
    requireProfile(user);
    const peer = requireId(body.userId);
    if (peer === user.id) fail('不能向自己发送消息');
    if (typeof body.content !== 'string' || !body.content.trim() || body.content.length > 500) fail('留言限 1–500 字');
    const content = body.content.trim();
    const result=await transaction(db => idempotent(db, user, 'message', key, { recipient: peer, content }, async () => {
      const {rows:participants}=await db.query('SELECT id,closed_at FROM users WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE',[[user.id,peer]]);if(participants.some(p=>p.closed_at))fail('账号已注销，无法发送消息',403);
      const { rows } = await db.query('SELECT id FROM users WHERE id=$1 AND nickname IS NOT NULL AND closed_at IS NULL', [peer]);
      if (!rows.length) fail('收件人不存在', 404);
      // Allocate IDs only after serializing this pair's writers. PostgreSQL
      // sequences alone do not guarantee commit order, so a poll could miss a
      // slower transaction whose lower ID commits after a higher one.
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [[user.id, peer].sort().join(':')]);
      const inserted = await db.query('INSERT INTO messages(sender_id,recipient_id,content) VALUES($1,$2,$3) RETURNING *', [user.id, peer, content]);
      return view(inserted.rows[0], user);
    }));
    if(result?.expired)fail('该消息已超过保留期限，不能重试原消息',410);
    return result;
  }
  async function readMessages(user, peer, seenId) {
    requireId(peer); cursor(seenId);
    return transaction(async db => {
      const { rows } = await db.query('SELECT id FROM messages WHERE id=$3 AND ((sender_id=$1 AND recipient_id=$2) OR (sender_id=$2 AND recipient_id=$1))', [peer, user.id, seenId]);
      if (!rows.length) fail('已读消息不属于该对话');
      await db.query('UPDATE messages SET read_at=now() WHERE sender_id=$1 AND recipient_id=$2 AND id<=$3 AND read_at IS NULL', [peer, user.id, seenId]);
      return true;
    });
  }
  return { conversations, conversationMessages, sendMessage, readMessages,preference };
}
