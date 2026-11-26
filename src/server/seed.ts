import crypto from 'node:crypto';
import type { SmartCareDb } from './db.ts';

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86400 * 1000).toISOString();
}

function isoHoursFromNow(hours: number): string {
  return new Date(Date.now() + hours * 3600 * 1000).toISOString();
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, expectedHex] = storedHash.split(':');
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function seedDatabase(db: SmartCareDb): void {
  const existing = db.prepare('SELECT COUNT(*) as cnt FROM businesses').get() as { cnt: number };
  if (existing.cnt > 0) return;

  // Primary Tenant: Vesper Apparel Co. (Online Clothing Store)
  db.prepare(
    `INSERT INTO businesses (id, name, industry, operating_hours, currency)
     VALUES (?, ?, ?, ?, ?)`
  ).run('biz_vesper', 'Vesper Apparel Co.', 'Online Clothing & Menswear', 'Mon-Sat 09:00-19:00 UTC', 'USD');

  // Secondary Tenant for strict tenant-isolation testing
  db.prepare(
    `INSERT INTO businesses (id, name, industry, operating_hours, currency)
     VALUES (?, ?, ?, ?, ?)`
  ).run('biz_nordic', 'Nordic Craft Supply', 'Home & Workshop Goods', 'Mon-Fri 08:00-17:00 UTC', 'USD');

  db.prepare(
    `INSERT INTO business_settings (
      id, business_id, return_window_days, auto_approve_standard_returns,
      auto_approve_refund_limit_cents, low_stock_alert_enabled, delivery_delay_sla_hours,
      whatsapp_enabled, return_policy_summary
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'set_vesper',
    'biz_vesper',
    30,
    1,
    0,
    1,
    48,
    1,
    'Unworn garments with original tags are eligible for free size exchange or store return within 30 days of delivery. Wrong-item or wrong-size dispatches are automatically eligible for priority return within 30 days. Direct cash refunds require owner authorization.'
  );

  db.prepare(
    `INSERT INTO business_settings (
      id, business_id, return_window_days, auto_approve_standard_returns,
      auto_approve_refund_limit_cents, low_stock_alert_enabled, delivery_delay_sla_hours,
      whatsapp_enabled, return_policy_summary
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'set_nordic',
    'biz_nordic',
    14,
    1,
    0,
    1,
    72,
    0,
    'Standard 14-day return window for unopened craft tools.'
  );

  // Owner user (password_hash intentionally NULL until claimed via first-run form or ADMIN_PASSCODE env var)
  db.prepare(
    `INSERT INTO users (id, business_id, email, name, role, password_hash)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run('usr_owner_vesper', 'biz_vesper', 'claire@vesperapparel.co', 'Claire Vance', 'owner', null);

  db.prepare(
    `INSERT INTO users (id, business_id, email, name, role, password_hash)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run('usr_owner_nordic', 'biz_nordic', 'erik@nordiccraft.co', 'Erik Lindqvist', 'owner', null);

  // Customers for Vesper Apparel Co.
  const insertCustomer = db.prepare(
    `INSERT INTO customers (id, business_id, name, email, phone, marketing_opt_in, preferred_channel, loyalty_tier)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insertCustomer.run('cust_maya', 'biz_vesper', 'Maya Chen', 'maya.chen@example.com', '+15550192834', 1, 'website', 'Gold');
  insertCustomer.run('cust_liam', 'biz_vesper', 'Liam Patel', 'liam.patel@example.com', '+15550147721', 1, 'whatsapp', 'Standard');
  insertCustomer.run('cust_sofia', 'biz_vesper', 'Sofia Alvarez', 'sofia.alvarez@example.com', '+15550189902', 0, 'website', 'Platinum');
  // Customer for Nordic Craft Supply (tenant isolation verification)
  insertCustomer.run('cust_nordic_1', 'biz_nordic', 'Henrik Solberg', 'henrik@example.com', '+15550998877', 0, 'website', 'Standard');

  // Verified Channel Identities (Website + WhatsApp)
  const insertIdentity = db.prepare(
    `INSERT INTO customer_channel_identities (id, business_id, customer_id, channel, channel_identifier, verified)
     VALUES (?, ?, ?, ?, ?, 1)`
  );
  insertIdentity.run('id_maya_web', 'biz_vesper', 'cust_maya', 'website', 'maya.chen@example.com');
  insertIdentity.run('id_maya_wa', 'biz_vesper', 'cust_maya', 'whatsapp', '+15550192834');
  insertIdentity.run('id_liam_web', 'biz_vesper', 'cust_liam', 'website', 'liam.patel@example.com');
  insertIdentity.run('id_liam_wa', 'biz_vesper', 'cust_liam', 'whatsapp', '+15550147721');
  insertIdentity.run('id_sofia_web', 'biz_vesper', 'cust_sofia', 'website', 'sofia.alvarez@example.com');
  insertIdentity.run('id_nordic_web', 'biz_nordic', 'cust_nordic_1', 'website', 'henrik@example.com');

  // Products
  const insertProduct = db.prepare(
    `INSERT INTO products (id, business_id, sku, name, category, description, color, sizes_json, price_cents, image_url, returnable, return_window_days)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insertProduct.run(
    'prod_black_shirt',
    'biz_vesper',
    'VSP-OXF-BLK',
    'Black Meridian Oxford Shirt',
    'Shirts',
    'Tailored matte-black organic cotton Oxford button-down with single-needle stitching and mother-of-pearl buttons.',
    'Black',
    JSON.stringify(['S', 'M', 'L', 'XL']),
    9800,
    '/src/assets/images/product_black_shirt_1795709491577.jpg',
    1,
    30
  );
  insertProduct.run(
    'prod_linen_overshirt',
    'biz_vesper',
    'VSP-OVR-CHR',
    'Charcoal Linen Overshirt',
    'Outerwear',
    'Heavyweight Belgian linen overshirt jacket with horn buttons and twin bellows chest pockets.',
    'Charcoal',
    JSON.stringify(['S', 'M', 'L', 'XL']),
    14500,
    '/src/assets/images/product_linen_overshirt_1795709491122.jpg',
    1,
    30
  );
  insertProduct.run(
    'prod_denim_jacket',
    'biz_vesper',
    'VSP-DNM-IND',
    'Selvedge Denim Jacket',
    'Outerwear',
    '13.5oz Japanese raw selvedge denim trucker jacket with copper rivets and tonal bar-tack reinforcement.',
    'Indigo',
    JSON.stringify(['S', 'M', 'L']),
    22000,
    '/src/assets/images/product_denim_jacket_1795709491716.jpg',
    1,
    30
  );
  insertProduct.run(
    'prod_merino_crew',
    'biz_vesper',
    'VSP-KNT-OAT',
    'Heavyweight Merino Crewneck',
    'Knitwear',
    '100% extrafine Australian merino wool 7-gauge rib crewneck sweater in natural oat.',
    'Oat',
    JSON.stringify(['S', 'M', 'L', 'XL']),
    16500,
    '/src/assets/images/product_merino_crewneck_1795709492303.jpg',
    1,
    30
  );
  insertProduct.run(
    'prod_tailored_chino',
    'biz_vesper',
    'VSP-TRN-OBS',
    'Obsidian Pleated Chino',
    'Trousers',
    'Relaxed tapered cotton-twill trousers with corozo nut closure. Currently out of stock pending mill restock.',
    'Obsidian',
    JSON.stringify(['30', '32', '34', '36']),
    12500,
    '/src/assets/images/product_linen_overshirt_1795709491122.jpg',
    1,
    30
  );
  insertProduct.run(
    'prod_nordic_apron',
    'biz_nordic',
    'NRD-APR-01',
    'Waxed Canvas Workshop Apron',
    'Workshop',
    'Heavy-duty waxed canvas apron.',
    'Slate',
    JSON.stringify(['One Size']),
    8500,
    null,
    1,
    14
  );

  // Inventory (note: Linen Overshirt is below threshold=8 -> quantity 4 for proactive Operations Agent monitoring; Chino is 0 out-of-stock)
  const insertInventory = db.prepare(
    `INSERT INTO inventory (id, business_id, product_id, quantity_on_hand, reserved_quantity, reorder_threshold, reorder_quantity, unit_cost_cents)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insertInventory.run('inv_black_shirt', 'biz_vesper', 'prod_black_shirt', 24, 2, 8, 30, 3800);
  insertInventory.run('inv_linen_overshirt', 'biz_vesper', 'prod_linen_overshirt', 4, 0, 10, 25, 5600);
  insertInventory.run('inv_denim_jacket', 'biz_vesper', 'prod_denim_jacket', 14, 1, 6, 20, 8900);
  insertInventory.run('inv_merino_crew', 'biz_vesper', 'prod_merino_crew', 19, 0, 8, 25, 6400);
  insertInventory.run('inv_tailored_chino', 'biz_vesper', 'prod_tailored_chino', 0, 0, 10, 40, 4800);
  insertInventory.run('inv_nordic_apron', 'biz_nordic', 'prod_nordic_apron', 18, 0, 5, 15, 3200);

  // Orders
  const insertOrder = db.prepare(
    `INSERT INTO orders (id, business_id, customer_id, order_number, status, total_cents, tracking_number, carrier, estimated_delivery_at, delivered_at, shipping_address, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  // Maya's recent delivered order with Black Meridian Oxford Shirt (eligible for return)
  insertOrder.run(
    'ord_8841',
    'biz_vesper',
    'cust_maya',
    'ORD-8841',
    'DELIVERED',
    9800,
    'UPS-1Z999AA10123456784',
    'UPS Ground',
    isoDaysAgo(5),
    isoDaysAgo(4),
    '742 Valencia St, San Francisco, CA 94110',
    isoDaysAgo(8)
  );
  // Maya's older delivered order (45 days ago -> outside 30-day return window for ineligible return testing)
  insertOrder.run(
    'ord_8790',
    'biz_vesper',
    'cust_maya',
    'ORD-8790',
    'DELIVERED',
    16500,
    'UPS-1Z999AA10123451102',
    'UPS Ground',
    isoDaysAgo(46),
    isoDaysAgo(45),
    '742 Valencia St, San Francisco, CA 94110',
    isoDaysAgo(50)
  );
  // Liam's delayed order (estimated delivery was 3 days ago, still IN_TRANSIT)
  insertOrder.run(
    'ord_8852',
    'biz_vesper',
    'cust_liam',
    'ORD-8852',
    'IN_TRANSIT',
    22000,
    'FDX-774829103847',
    'FedEx Express',
    isoDaysAgo(3),
    null,
    '19 Crosby St, New York, NY 10013',
    isoDaysAgo(6)
  );
  // Sofia's shipped order
  insertOrder.run(
    'ord_8860',
    'biz_vesper',
    'cust_sofia',
    'ORD-8860',
    'SHIPPED',
    14500,
    'DHL-8829104431',
    'DHL Parcel',
    isoHoursFromNow(36),
    null,
    '410 Pine Ave, Seattle, WA 98101',
    isoDaysAgo(2)
  );
  // Nordic tenant order
  insertOrder.run(
    'ord_9001',
    'biz_nordic',
    'cust_nordic_1',
    'ORD-9001',
    'DELIVERED',
    8500,
    'USPS-940011120621',
    'USPS Priority',
    isoDaysAgo(3),
    isoDaysAgo(2),
    '120 Harbor Rd, Portland, ME 04101',
    isoDaysAgo(5)
  );

  const insertOrderItem = db.prepare(
    `INSERT INTO order_items (id, business_id, order_id, product_id, selected_size, selected_color, quantity, unit_price_cents)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insertOrderItem.run('oi_1', 'biz_vesper', 'ord_8841', 'prod_black_shirt', 'M', 'Black', 1, 9800);
  insertOrderItem.run('oi_2', 'biz_vesper', 'ord_8790', 'prod_merino_crew', 'M', 'Oat', 1, 16500);
  insertOrderItem.run('oi_3', 'biz_vesper', 'ord_8852', 'prod_denim_jacket', 'L', 'Indigo', 1, 22000);
  insertOrderItem.run('oi_4', 'biz_vesper', 'ord_8860', 'prod_linen_overshirt', 'S', 'Charcoal', 1, 14500);
  insertOrderItem.run('oi_5', 'biz_nordic', 'ord_9001', 'prod_nordic_apron', 'One Size', 'Slate', 1, 8500);

  // Seed one sales lead and overdue followup for proactive Operations Agent monitoring
  db.prepare(
    `INSERT INTO sales_leads (id, business_id, customer_id, interest, budget_cents, status, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'lead_sofia_1',
    'biz_vesper',
    'cust_sofia',
    'Spring capsule bundle (Charcoal Linen Overshirt + Black Meridian Oxford)',
    30000,
    'QUALIFIED',
    'Asked about restock timeline for Obsidian Pleated Chino pairing.'
  );

  db.prepare(
    `INSERT INTO followups (id, business_id, lead_id, customer_id, scheduled_for, channel, status, message_preview)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'fup_sofia_1',
    'biz_vesper',
    'lead_sofia_1',
    'cust_sofia',
    isoDaysAgo(1),
    'website',
    'PENDING',
    'Follow up on Charcoal Linen Overshirt fit feedback and styling pairings.'
  );

  // Seed initial conversation for Maya Chen
  db.prepare(
    `INSERT INTO conversations (id, business_id, customer_id, channel, status, last_sentiment)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run('conv_maya_web', 'biz_vesper', 'cust_maya', 'website', 'OPEN', 'neutral');

  db.prepare(
    `INSERT INTO messages (id, business_id, conversation_id, customer_id, sender_type, channel, external_message_id, body)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'msg_seed_1',
    'biz_vesper',
    'conv_maya_web',
    'cust_maya',
    'system',
    'website',
    'seed-welcome-maya',
    'Welcome back, Maya. SMARTCARE AI is connected to your Vesper Apparel Co. account and order history.'
  );

  ensureVoiceShoppingCatalog(db);
}

export function ensureVoiceShoppingCatalog(db: SmartCareDb): void {
  const biz = db.prepare(`SELECT id FROM businesses WHERE id = 'biz_vesper'`).get();
  if (!biz) return;

  // Backfill gender & style on existing seeded items
  const tagProduct = db.prepare(`UPDATE products SET gender = ?, style = ? WHERE id = ? AND business_id = 'biz_vesper'`);
  tagProduct.run('Men', 'Smart Casual', 'prod_black_shirt');
  tagProduct.run('Unisex', 'Casual', 'prod_linen_overshirt');
  tagProduct.run('Men', 'Casual', 'prod_denim_jacket');
  tagProduct.run('Unisex', 'Casual', 'prod_merino_crew');
  tagProduct.run('Men', 'Formal', 'prod_tailored_chino');

  const insertProd = db.prepare(
    `INSERT OR IGNORE INTO products (
      id, business_id, sku, name, category, description, color, gender, style, sizes_json, price_cents, image_url, returnable, return_window_days
    ) VALUES (?, 'biz_vesper', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 30)`
  );
  const insertInv = db.prepare(
    `INSERT OR IGNORE INTO inventory (
      id, business_id, product_id, quantity_on_hand, reserved_quantity, reorder_threshold, reorder_quantity, unit_cost_cents
    ) VALUES (?, 'biz_vesper', ?, ?, ?, ?, ?, ?)`
  );

  insertProd.run(
    'prod_black_casual_shirt',
    'VSP-CAS-BLK',
    'Black Casual Shirt',
    'Shirts',
    'Soft-washed matte black cotton poplin casual shirt with relaxed collar and chest pocket.',
    'Black',
    'Men',
    'Casual',
    JSON.stringify(['S', 'M', 'L', 'XL']),
    5900,
    '/src/assets/images/product_black_shirt_1795709491577.jpg'
  );
  insertInv.run('inv_black_casual_shirt', 'prod_black_casual_shirt', 14, 2, 5, 25, 2200);

  insertProd.run(
    'prod_blue_formal_shirt',
    'VSP-FRM-BLU',
    'Blue Formal Poplin Shirt',
    'Shirts',
    'Crisp sky-blue Egyptian cotton formal dress shirt with structured spread collar and French placket.',
    'Blue',
    'Men',
    'Formal',
    JSON.stringify(['S', 'M', 'L', 'XL']),
    8500,
    '/src/assets/images/product_blue_shirt_1795711561886.jpg'
  );
  insertInv.run('inv_blue_formal_shirt', 'prod_blue_formal_shirt', 18, 2, 6, 25, 3400);

  insertProd.run(
    'prod_white_shirt',
    'VSP-LIN-WHT',
    'White Linen Dress Shirt',
    'Shirts',
    'Breathable crisp white organic linen button-down shirt tailored for warm-weather formal and smart casual wear.',
    'White',
    'Unisex',
    'Formal',
    JSON.stringify(['S', 'M', 'L', 'XL']),
    7800,
    '/src/assets/images/product_white_shirt_1795711562482.jpg'
  );
  insertInv.run('inv_white_shirt', 'prod_white_shirt', 10, 1, 5, 20, 3100);

  insertProd.run(
    'prod_mens_jeans',
    'VSP-JNS-IND',
    "Slim Indigo Men's Jeans",
    'Jeans',
    '12.5oz dark indigo Japanese selvedge denim men’s jeans with straight-tapered fit.',
    'Blue',
    'Men',
    'Casual',
    JSON.stringify(['S', 'M', 'L', 'XL', '30', '32', '34']),
    11000,
    '/src/assets/images/product_mens_jeans_1795711562235.jpg'
  );
  insertInv.run('inv_mens_jeans', 'prod_mens_jeans', 15, 0, 6, 20, 4400);

  insertProd.run(
    'prod_black_pants',
    'VSP-PNT-BLK',
    'Black Tailored Dress Pants',
    'Trousers',
    'Matte black wool-blend pleated trousers with clean taper and breathable viscose lining.',
    'Black',
    'Men',
    'Formal',
    JSON.stringify(['S', 'M', 'L', 'XL', '30', '32', '34']),
    9500,
    '/src/assets/images/product_black_pants_1795711562602.jpg'
  );
  insertInv.run('inv_black_pants', 'prod_black_pants', 11, 0, 5, 20, 3900);
}

