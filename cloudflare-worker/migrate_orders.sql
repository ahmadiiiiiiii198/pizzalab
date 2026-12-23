-- Add missing columns expected by admin panel & order checkout flows
ALTER TABLE orders ADD COLUMN delivery_type TEXT DEFAULT 'delivery';
ALTER TABLE orders ADD COLUMN order_status TEXT DEFAULT 'pending';
ALTER TABLE orders ADD COLUMN pickup_time TEXT;
ALTER TABLE orders ADD COLUMN stripe_session_id TEXT;
ALTER TABLE orders ADD COLUMN stripe_payment_intent_id TEXT;
ALTER TABLE orders ADD COLUMN paid_amount REAL;
ALTER TABLE orders ADD COLUMN paid_at TEXT;

ALTER TABLE order_items ADD COLUMN product_price REAL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN price REAL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN subtotal REAL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN special_requests TEXT DEFAULT '';
ALTER TABLE order_items ADD COLUMN toppings TEXT DEFAULT '[]';
ALTER TABLE order_items ADD COLUMN size TEXT DEFAULT '';

ALTER TABLE order_notifications ADD COLUMN notification_type TEXT DEFAULT 'new_order';
