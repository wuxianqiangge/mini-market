import { readFile } from 'node:fs/promises';
import { pool } from './db.js';
// Run with a database migration administrator, never the runtime application's role.
try {
  await pool.query(await readFile(new URL('../schema.sql', import.meta.url), 'utf8'));
  const {rows}=await pool.query("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='orders' AND column_name='payment_choice') current_schema");
  if(!rows[0].current_schema) await pool.query(await readFile(new URL('../migrations/001-orders.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/002-state-machine.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/003-risk-light.sql',import.meta.url),'utf8'));
  const feeVersion=await pool.query("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='withdrawals' AND column_name='fee_bps') current_fee");
  // This column is installed atomically with the zero-compatible refund constraint.
  // Replaying the older constraint would reject pending seller refunds with no deadline.
  const zeroVersion=await pool.query("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='wechat_payments' AND column_name='prepay_created_at') zero_settings");
  for(const migration of ["004-stock-visibility.sql","005-admin-operations.sql","006-messaging.sql","007-image-variants.sql","008-job-recovery.sql","009-withdrawal-recovery.sql","010-image-cleanup.sql","011-admin-login.sql","012-platform-accounting.sql","013-withdrawal-terms.sql","014-configurable-withdrawal-fee.sql","015-wechat-orders.sql","016-wechat-deductions.sql","017-user-phone.sql","018-order-inbox.sql","019-workspace.sql","020-admin-codes.sql","021-account-closure.sql","022-realtime.sql","023-refund-negotiation.sql","024-cooling-use-block.sql","025-media-catalog.sql","026-accounting-checks.sql","027-chat-retention.sql"]){
   // Never reintroduce the historical fixed-15% constraint over configurable fee snapshots.
   if(feeVersion.rows[0].current_fee && migration==='013-withdrawal-terms.sql')continue;
   // Later admin-support and zero-settings migrations still restore the latest guards.
   if(zeroVersion.rows[0].zero_settings && migration==='023-refund-negotiation.sql')continue;
   await pool.query(await readFile(new URL('../migrations/'+migration,import.meta.url),'utf8'));
  }
  await pool.query(await readFile(new URL('../migrations/028-buyer-reminders.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/029-admin-support.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/030-maintenance-indexes.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/031-growth-retention.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/032-zero-settings.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/033-account-restoration.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/034-cancel-guard.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/035-business-metrics.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/036-merchant-permissions.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/037-order-reviews.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/038-merchant-ranking.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/039-merchant-reconciliation.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/040-returned-stock.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/041-admin-review-browsing.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/042-admin-review-order.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/043-reminder-consent-retention.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/044-personal-visibility.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/045-income-source-lookup.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/046-admin-reason-text.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/047-allocation-reference-lookup.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/048-ledger-balance-snapshots.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/049-withdrawal-paid-period.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/050-wechat-payouts.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/051-payout-review.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/052-merchant-reminders.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/053-payout-resume.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/054-product-reminders.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/055-legal-consent.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/056-payment-dispatch.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/057-payout-channel-switch.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/058-payout-insufficient-handoff.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/059-withdrawal-paid-channel-period.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/060-withdrawal-created-period.sql',import.meta.url),'utf8'));
  // CONCURRENTLY statements must run separately outside a transaction block.
  for(const statement of (await readFile(new URL('../migrations/061-business-periods.sql',import.meta.url),'utf8')).split(';').map(s=>s.trim()).filter(Boolean))await pool.query(statement);
  await pool.query(await readFile(new URL('../migrations/062-order-worker-schedule.sql',import.meta.url),'utf8'));
  for(const statement of (await readFile(new URL('../migrations/063-income-allocation-paging.sql',import.meta.url),'utf8')).split(';').map(s=>s.trim()).filter(Boolean))await pool.query(statement);
  await pool.query(await readFile(new URL('../migrations/064-commissions.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../migrations/065-commission-notifications.sql',import.meta.url),'utf8'));
}
finally { await pool.end(); }

