-- Fresh installation only. Run as the migration role after server/src/migrate.js.
-- Migrations already grant permissions on the newer tables.
GRANT USAGE ON SCHEMA public TO shop_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON users, sessions, goods, orders, order_hidden, request_keys, messages, searches TO shop_runtime;
GRANT SELECT, INSERT, UPDATE ON wallets, withdrawals TO shop_runtime;
GRANT SELECT, INSERT ON images, ledger, admin_audit TO shop_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO shop_runtime;

