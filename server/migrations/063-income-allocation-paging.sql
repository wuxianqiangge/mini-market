-- Run each statement separately, outside a transaction block.
CREATE INDEX CONCURRENTLY IF NOT EXISTS income_lots_allocation_page ON income_lots(user_id,unlock_at,id) WHERE NOT held AND remaining>0;
CREATE INDEX CONCURRENTLY IF NOT EXISTS wechat_income_holds_lot ON wechat_income_holds(lot_id,order_id) INCLUDE(amount,user_id);
