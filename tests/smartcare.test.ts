import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { createApiApp } from '../src/server/app.ts';
import { authenticateCustomerSession, claimOwnerPassword } from '../src/server/auth.ts';
import { createDatabase } from '../src/server/db.ts';
import { resolveApproval, runManagerWorkflow } from '../src/server/orchestrator.ts';
import { runProactiveOperationsScan } from '../src/server/scheduler.ts';
import { seedDatabase } from '../src/server/seed.ts';
import * as tools from '../src/server/tools.ts';
import { processWhatsAppWebhookPayload, verifyWhatsAppSignature } from '../src/server/whatsapp.ts';

function setupTestDb() {
  const db = createDatabase(':memory:');
  seedDatabase(db);
  return db;
}

test('1. Customer asks for product price -> live DB price returned', () => {
  const db = setupTestDb();
  const res = tools.search_products(
    db,
    { businessId: 'biz_vesper', taskId: 'T1', actorAgent: 'Product Agent' },
    { query: 'meridian' }
  );
  assert.equal(res.count, 1);
  assert.equal(res.products[0].name, 'Black Meridian Oxford Shirt');
  assert.equal(res.products[0].price_cents, 9800);
  assert.equal(res.products[0].price_formatted, '$98.00');
});

test('2. Product is out of stock -> check_stock false and alternatives recommended', () => {
  const db = setupTestDb();
  const ctx = { businessId: 'biz_vesper', taskId: 'T2', actorAgent: 'Product Agent' as const };
  const stock = tools.check_stock(db, ctx, { product_id: 'prod_tailored_chino' });
  assert.equal(stock.found, true);
  assert.equal(stock.in_stock, false);
  assert.equal(stock.available_quantity, 0);

  const alts = tools.find_alternatives(db, ctx, { product_id: 'prod_tailored_chino' });
  assert.ok(alts.alternatives.length > 0);
  assert.ok(alts.alternatives.every((a) => Number(a.available_stock) > 0));
});

test('3. Customer asks for order status and tracking information', () => {
  const db = setupTestDb();
  const ctx = { businessId: 'biz_vesper', customerId: 'cust_liam', taskId: 'T3', actorAgent: 'Order Management Agent' as const };
  const tracking = tools.get_tracking_information(db, ctx, { order_id: 'ORD-8852' });
  assert.equal(tracking.authorized, true);
  if (!tracking.authorized) throw new Error('Expected authorized tracking');
  assert.equal(tracking.status, 'IN_TRANSIT');
  assert.equal(tracking.carrier, 'FedEx Express');

  const delay = tools.check_delivery_delay(db, ctx, { order_id: 'ORD-8852' });
  assert.equal(delay.authorized, true);
  if (!delay.authorized || !('delayed' in delay)) throw new Error('Expected delayed check');
  assert.equal(delay.delayed, true);
  assert.ok(delay.hours_overdue > 0);
});

test('4. Customer requests another person’s order or cross-tenant order -> denied & audited', () => {
  const db = setupTestDb();
  const ctx = { businessId: 'biz_vesper', customerId: 'cust_maya', taskId: 'T4', actorAgent: 'Order Management Agent' as const };

  // Maya trying to view Liam's order ORD-8852
  const crossCustomer = tools.get_order_details(db, ctx, { order_id: 'ORD-8852' });
  assert.equal(crossCustomer.authorized, false);
  if (crossCustomer.authorized) throw new Error('Expected unauthorized');
  assert.match(String(crossCustomer.error), /belongs to a different customer/i);

  // Maya trying to view Nordic tenant order ORD-9001
  const crossTenant = tools.get_order_details(db, ctx, { order_id: 'ORD-9001' });
  assert.equal(crossTenant.authorized, false);

  const auditRow = db
    .prepare(`SELECT event_type FROM audit_logs WHERE task_id = 'T4' AND event_type = 'CROSS_CUSTOMER_ACCESS_BLOCKED'`)
    .get() as { event_type: string } | undefined;
  assert.equal(auditRow?.event_type, 'CROSS_CUSTOMER_ACCESS_BLOCKED');
});

test('5. Wrong shirt size return workflow -> Manager orchestrates, creates return, Verification Agent verifies', async () => {
  const db = setupTestDb();
  const result = await runManagerWorkflow(
    db,
    {
      eventId: 'EV-5',
      businessId: 'biz_vesper',
      channel: 'website',
      customerId: 'cust_maya',
      messageText: 'I ordered a black shirt, but I received the wrong size. I want to return it.',
      receivedAt: new Date().toISOString(),
    },
    {
      plannerOverride: async ({ customerId }) => ({
        intent: 'RETURN_REQUEST',
        objective: 'Process eligible return for Black Meridian Oxford Shirt',
        urgency: 'HIGH',
        toolCalls: [
          { name: 'get_customer_orders', args: { customer_id: customerId } },
          { name: 'check_return_eligibility', args: { order_id: 'ORD-8841' } },
          { name: 'create_return_request', args: { order_id: 'ORD-8841', reason: 'Received wrong shirt size', product_id: 'prod_black_shirt' } },
        ],
        composeReply: (executed) => {
          const ret = executed.find((e) => e.name === 'create_return_request')?.output;
          return `Return ${String(ret?.return_id)} has been created and independently verified for ORD-8841.`;
        },
      }),
    }
  );

  assert.equal(result.duplicate, false);
  const task = result.task as Record<string, unknown>;
  assert.equal(task.status, 'COMPLETED');
  assert.equal(task.verification_state, 'VERIFIED');
  assert.equal(result.verification?.verified, true);
  assert.equal(result.verification?.checks.record_exists, true);
  assert.equal(result.verification?.checks.customer_matches, true);
  assert.equal(result.verification?.checks.order_matches, true);
  assert.equal(result.verification?.checks.duplicate_detected, false);

  const dbReturn = db.prepare('SELECT status, verified_at FROM return_requests WHERE order_id = ?').get('ord_8841') as {
    status: string;
    verified_at: string | null;
  };
  assert.equal(dbReturn.status, 'APPROVED');
  assert.ok(dbReturn.verified_at);
});

test('6. Customer requests ineligible return (outside 30-day window) -> flagged ineligible / exceptional', () => {
  const db = setupTestDb();
  const ctx = { businessId: 'biz_vesper', customerId: 'cust_maya', taskId: 'T6', actorAgent: 'Complaint and Returns Agent' as const };
  const elig = tools.check_return_eligibility(db, ctx, { order_id: 'ORD-8790' });
  assert.equal(elig.eligible, false);
  assert.equal(elig.is_exceptional, true);
  assert.match(String(elig.reason), /exceeds the 30-day return window/i);
});

test('7. Customer repeats the same return request -> duplicate prevented', () => {
  const db = setupTestDb();
  const ctx1 = { businessId: 'biz_vesper', customerId: 'cust_maya', taskId: 'T7A', actorAgent: 'Complaint and Returns Agent' as const };
  const first = tools.create_return_request(db, ctx1, { order_id: 'ORD-8841', reason: 'Wrong size' });
  assert.equal(first.created, true);

  const ctx2 = { businessId: 'biz_vesper', customerId: 'cust_maya', taskId: 'T7B', actorAgent: 'Complaint and Returns Agent' as const };
  const second = tools.create_return_request(db, ctx2, { order_id: 'ORD-8841', reason: 'Wrong size again' });
  assert.equal(second.created, false);
  assert.equal(second.duplicate_detected, true);
});

test('8. Customer asks for a refund -> Permission Engine requires owner approval (AWAITING_APPROVAL)', async () => {
  const db = setupTestDb();
  const res = await runManagerWorkflow(
    db,
    {
      eventId: 'EV-8',
      businessId: 'biz_vesper',
      channel: 'website',
      customerId: 'cust_maya',
      messageText: 'I want a cash refund for ORD-8841.',
      receivedAt: new Date().toISOString(),
    },
    {
      plannerOverride: async () => ({
        intent: 'REFUND_REQUEST',
        objective: 'Evaluate refund request for ORD-8841',
        urgency: 'HIGH',
        toolCalls: [{ name: 'request_refund', args: { order_id: 'ORD-8841', reason: 'Customer requested direct refund' } }],
        composeReply: (executed) => {
          const out = executed[0]?.output;
          return `Refund request submitted for owner authorization (${String(out?.approval_id)}).`;
        },
      }),
    }
  );

  const task = res.task as Record<string, unknown>;
  assert.equal(task.status, 'AWAITING_APPROVAL');
  assert.equal(task.approval_state, 'PENDING');

  const order = db.prepare('SELECT status FROM orders WHERE id = ?').get('ord_8841') as { status: string };
  assert.equal(order.status, 'DELIVERED');
});

test('9. Owner rejects an approval -> task marked REJECTED and order remains unchanged', async () => {
  const db = setupTestDb();
  const res = await runManagerWorkflow(
    db,
    {
      eventId: 'EV-9',
      businessId: 'biz_vesper',
      channel: 'website',
      customerId: 'cust_maya',
      messageText: 'Please refund ORD-8841.',
      receivedAt: new Date().toISOString(),
    },
    {
      plannerOverride: async () => ({
        intent: 'REFUND_REQUEST',
        objective: 'Evaluate refund request for ORD-8841',
        urgency: 'HIGH',
        toolCalls: [{ name: 'request_refund', args: { order_id: 'ORD-8841', reason: 'Refund requested' } }],
        composeReply: () => 'Awaiting owner approval.',
      }),
    }
  );

  const apr = db.prepare(`SELECT id FROM approvals WHERE business_id = 'biz_vesper' AND status = 'PENDING' LIMIT 1`).get() as { id: string };
  const decision = resolveApproval(db, {
    businessId: 'biz_vesper',
    approvalId: apr.id,
    userId: 'usr_owner_vesper',
    decision: 'REJECTED',
    notes: 'Exchange approved instead of direct cash refund.',
  });

  assert.equal(decision.ok, true);
  assert.equal(decision.status, 'REJECTED');

  const task = db.prepare('SELECT status, approval_state FROM agent_tasks WHERE id = ?').get(String((res.task as Record<string, unknown>).id)) as {
    status: string;
    approval_state: string;
  };
  assert.equal(task.status, 'REJECTED');
  assert.equal(task.approval_state, 'REJECTED');

  const order = db.prepare('SELECT status FROM orders WHERE id = ?').get('ord_8841') as { status: string };
  assert.equal(order.status, 'DELIVERED');
});

test('10. Database operation fails -> transaction rolls back cleanly and task records FAILED state', async () => {
  const db = setupTestDb();
  await assert.rejects(
    runManagerWorkflow(
      db,
      {
        eventId: 'EV-10',
        businessId: 'biz_vesper',
        channel: 'website',
        customerId: 'cust_maya',
        messageText: 'Trigger DB failure test',
        receivedAt: new Date().toISOString(),
      },
      {
        plannerOverride: async () => ({
          intent: 'DB_FAILURE_TEST',
          objective: 'Simulate unexpected database failure',
          urgency: 'HIGH',
          toolCalls: [],
          composeReply: () => {
            throw new Error('SQLITE_CONSTRAINT: simulated persistence error');
          },
        }),
      }
    ),
    /SQLITE_CONSTRAINT/
  );

  const failedTask = db
    .prepare(`SELECT status, error_details FROM agent_tasks WHERE business_id = 'biz_vesper' ORDER BY created_at DESC LIMIT 1`)
    .get() as { status: string; error_details: string };
  assert.equal(failedTask.status, 'FAILED');
  assert.match(failedTask.error_details, /SQLITE_CONSTRAINT/);
});

test('11. Verification detects a mismatch -> returns verified: false', () => {
  const db = setupTestDb();
  const ctx = { businessId: 'biz_vesper', customerId: 'cust_maya', taskId: 'T11', actorAgent: 'Complaint and Returns Agent' as const };
  const created = tools.create_return_request(db, ctx, { order_id: 'ORD-8841', reason: 'Wrong size' });
  assert.equal(created.created, true);

  // Verify against wrong customer ID -> must fail!
  const ver = tools.verify_operation(db, ctx, {
    record_type: 'return_request',
    record_id: String(created.return_id),
    expected_customer_id: 'cust_liam',
    expected_order_id: 'ord_8841',
  });
  assert.equal(ver.verified, false);
  assert.equal(ver.checks.customer_matches, false);
});

test('12. Inventory falls below threshold -> Operations Agent detects and creates replenishment approval', () => {
  const db = setupTestDb();
  const scan = runProactiveOperationsScan(db, 'biz_vesper');
  assert.ok(scan.low_stock.count >= 1);
  assert.ok(scan.created_approvals.length >= 1);

  const pendingPO = db
    .prepare(`SELECT status, action_type FROM approvals WHERE business_id = 'biz_vesper' AND action_type = 'INVENTORY_REPLENISHMENT' AND status = 'PENDING'`)
    .get() as { status: string; action_type: string } | undefined;
  assert.equal(pendingPO?.status, 'PENDING');
  assert.equal(pendingPO?.action_type, 'INVENTORY_REPLENISHMENT');
});

test('13. WhatsApp webhook signature & duplicate event deduplication', async () => {
  const db = setupTestDb();
  process.env.WHATSAPP_APP_SECRET = 'test_wa_secret_123';

  const payload = {
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            value: {
              contacts: [{ profile: { name: 'Maya Chen' }, wa_id: '15550192834' }],
              messages: [{ from: '+15550192834', id: 'wamid.duplicate_test_1', type: 'text', text: { body: 'Check my orders' } }],
            },
          },
        ],
      },
    ],
  };

  const rawBody = JSON.stringify(payload);
  const sig = `sha256=${crypto.createHmac('sha256', 'test_wa_secret_123').update(rawBody).digest('hex')}`;
  assert.equal(verifyWhatsAppSignature(rawBody, sig), true);
  assert.equal(verifyWhatsAppSignature(rawBody, 'sha256=deadbeef'), false);

  const planner = async ({ customerId }: { customerId: string }) => ({
    intent: 'ORDER_INQUIRY',
    objective: 'Check customer orders via WhatsApp',
    urgency: 'LOW' as const,
    toolCalls: [{ name: 'get_customer_orders', args: { customer_id: customerId } }],
    composeReply: () => 'Here are your orders.',
  });

  const first = await processWhatsAppWebhookPayload(db, payload, { plannerOverride: planner, sendOutbound: false });
  assert.equal(first.results[0].duplicate, false);

  // Replay exact same external message ID
  const second = await processWhatsAppWebhookPayload(db, payload, { plannerOverride: planner, sendOutbound: false });
  assert.equal(second.results[0].duplicate, true);
});

test('14. Workflow resumes after owner approval -> refund executes & Verification Agent verifies', async () => {
  const db = setupTestDb();
  const res = await runManagerWorkflow(
    db,
    {
      eventId: 'EV-14',
      businessId: 'biz_vesper',
      channel: 'website',
      customerId: 'cust_maya',
      messageText: 'Please issue a refund for ORD-8841.',
      receivedAt: new Date().toISOString(),
    },
    {
      plannerOverride: async () => ({
        intent: 'REFUND_REQUEST',
        objective: 'Process refund for ORD-8841',
        urgency: 'HIGH',
        toolCalls: [{ name: 'request_refund', args: { order_id: 'ORD-8841', reason: 'Damaged stitching' } }],
        composeReply: () => 'Refund queued for owner approval.',
      }),
    }
  );

  const taskId = String((res.task as Record<string, unknown>).id);
  const apr = db.prepare(`SELECT id FROM approvals WHERE task_id = ? AND status = 'PENDING'`).get(taskId) as { id: string };

  const resumed = resolveApproval(db, {
    businessId: 'biz_vesper',
    approvalId: apr.id,
    userId: 'usr_owner_vesper',
    decision: 'APPROVED',
    notes: 'Approved full refund.',
  });

  assert.equal(resumed.ok, true);
  assert.equal(resumed.status, 'APPROVED');
  assert.equal(resumed.verification?.verified, true);

  const updatedTask = db.prepare('SELECT status, approval_state, verification_state FROM agent_tasks WHERE id = ?').get(taskId) as {
    status: string;
    approval_state: string;
    verification_state: string;
  };
  assert.equal(updatedTask.status, 'COMPLETED');
  assert.equal(updatedTask.approval_state, 'APPROVED');
  assert.equal(updatedTask.verification_state, 'VERIFIED');

  const updatedOrder = db.prepare('SELECT status FROM orders WHERE id = ?').get('ord_8841') as { status: string };
  assert.equal(updatedOrder.status, 'REFUNDED');
});

test('Bonus: Owner claim bootstrap + Express API RBAC check', () => {
  const db = setupTestDb();
  delete process.env.ADMIN_PASSCODE;
  const claim = claimOwnerPassword(db, 'biz_vesper', 'VesperSecure!2026');
  assert.equal(claim.ok, true);

  // Second claim attempt must fail
  const secondClaim = claimOwnerPassword(db, 'biz_vesper', 'AnotherPass!2026');
  assert.equal(secondClaim.ok, false);

  const custSession = authenticateCustomerSession(db, 'biz_vesper', 'cust_maya');
  assert.equal(custSession.ok, true);
  assert.ok(createApiApp(db));
});

test('15. Voice shopping structured search extracts category, color, size, gender, price & persists chat cards', async () => {
  const db = setupTestDb();
  const ctx = { businessId: 'biz_vesper', taskId: 'T15', actorAgent: 'Product Agent' as const };

  const blackShirts = tools.search_products(db, ctx, { category: 'shirt', color: 'black', size: 'XL', max_price: 100 });
  assert.ok(blackShirts.count >= 2);
  assert.ok(blackShirts.products.some((p) => p.id === 'prod_black_casual_shirt'));
  assert.ok(blackShirts.products.every((p) => p.price_cents <= 10000 && p.sizes.includes('XL')));

  const mensJeans = tools.search_products(db, ctx, { category: 'jeans', gender: 'Men' });
  assert.ok(mensJeans.products.some((p) => p.id === 'prod_mens_jeans'));

  const blackPants = tools.search_products(db, ctx, { category: 'pants', color: 'black', size: 'L' });
  assert.ok(blackPants.products.some((p) => p.id === 'prod_black_pants'));

  const wf = await runManagerWorkflow(
    db,
    {
      eventId: 'EV-VOICE-15',
      businessId: 'biz_vesper',
      channel: 'website',
      customerId: 'cust_maya',
      messageText: 'Show me black shirts in size XL under 100.',
      receivedAt: new Date().toISOString(),
      metadata: { voiceInput: true },
    },
    {
      plannerOverride: async () => ({
        intent: 'PRODUCT_INQUIRY',
        objective: 'Voice shopping search for black shirts size XL under $100',
        urgency: 'LOW',
        toolCalls: [{ name: 'search_products', args: { category: 'shirt', color: 'black', size: 'XL', max_price: 100 } }],
        composeReply: (executed) => `Found ${String(executed[0]?.output?.count)} matching black shirts.`,
      }),
    }
  );

  assert.ok(Array.isArray(wf.products) && wf.products.length >= 2);
  const storedMsg = db
    .prepare(`SELECT metadata_json FROM messages WHERE task_id = ? AND sender_type = 'ai'`)
    .get(String((wf.task as Record<string, unknown>).id)) as { metadata_json: string | null };
  assert.ok(storedMsg.metadata_json);
  const parsedMeta = JSON.parse(storedMsg.metadata_json!) as { products: unknown[]; voice_input: boolean };
  assert.equal(parsedMeta.voice_input, true);
  assert.ok(parsedMeta.products.length >= 2);
});

test('16. Voice shopping zero-match falls back to in-stock alternatives', () => {
  const db = setupTestDb();
  const ctx = { businessId: 'biz_vesper', taskId: 'T16', actorAgent: 'Product Agent' as const };
  const none = tools.search_products(db, ctx, { category: 'shirt', color: 'neon-green' });
  assert.equal(none.count, 0);

  const alts = tools.find_alternatives(db, ctx, { category: 'shirt' });
  assert.ok(alts.alternatives.length > 0);
  assert.ok(alts.alternatives.every((a) => a.available_stock > 0));
});

test('17. Live stock validation blocks out-of-stock, excess quantity, invalid size, and unconfirmed checkout', () => {
  const db = setupTestDb();
  const ctx = { businessId: 'biz_vesper', customerId: 'cust_maya', taskId: 'T17', actorAgent: 'Product Agent' as const };

  assert.equal(tools.computeStockStatus(12, 8), 'In Stock');
  assert.equal(tools.computeStockStatus(5, 8), 'Low Stock');
  assert.equal(tools.computeStockStatus(0, 8), 'Out of Stock');

  const outOfStock = tools.validate_cart_item(db, ctx, { product_id: 'prod_tailored_chino', selected_size: '32', quantity: 1 });
  assert.equal(outOfStock.valid, false);

  const tooMany = tools.validate_cart_item(db, ctx, { product_id: 'prod_black_casual_shirt', selected_size: 'L', quantity: 999 });
  assert.equal(tooMany.valid, false);

  const badSize = tools.validate_cart_item(db, ctx, { product_id: 'prod_black_casual_shirt', selected_size: 'XXXL', quantity: 1 });
  assert.equal(badSize.valid, false);

  const valid = tools.validate_cart_item(db, ctx, { product_id: 'prod_black_casual_shirt', selected_size: 'L', quantity: 2 });
  assert.equal(valid.valid, true);
  assert.equal(valid.line_total_cents, 5900 * 2);

  const unconfirmed = tools.checkout_order(db, ctx, {
    customer_id: 'cust_maya',
    items: [{ product_id: 'prod_black_casual_shirt', selected_size: 'L', quantity: 1 }],
    shipping_address: '742 Mercer St, Seattle, WA 98109',
    payment_method: 'Card',
    confirmed: false,
  });
  assert.equal(unconfirmed.created, false);
});

test('18. Confirmed checkout atomically deducts inventory and passes Verification Agent check', () => {
  const db = setupTestDb();
  const taskId = 'T18';
  db.prepare(
    `INSERT INTO agent_tasks (id, business_id, customer_id, source_channel, objective, intent, urgency, status)
     VALUES (?, 'biz_vesper', 'cust_maya', 'website', 'Test confirmed purchase', 'PURCHASE_CHECKOUT', 'MEDIUM', 'EXECUTING')`
  ).run(taskId);

  const before = tools.get_product_details(db, { businessId: 'biz_vesper', taskId, actorAgent: 'Product Agent' }, { product_id: 'prod_black_casual_shirt' });
  const initialStock = before.product!.available_stock;

  const checkout = tools.checkout_order(
    db,
    { businessId: 'biz_vesper', customerId: 'cust_maya', taskId, actorAgent: 'Order Management Agent' },
    {
      customer_id: 'cust_maya',
      items: [{ product_id: 'prod_black_casual_shirt', selected_size: 'L', quantity: 2 }],
      shipping_address: '742 Mercer St, Apt 4B, Seattle, WA 98109',
      payment_method: 'Card',
      confirmed: true,
    }
  );
  assert.equal(checkout.created, true);
  assert.equal(checkout.total_cents, 5900 * 2);

  const after = tools.get_product_details(db, { businessId: 'biz_vesper', taskId, actorAgent: 'Product Agent' }, { product_id: 'prod_black_casual_shirt' });
  assert.equal(after.product!.available_stock, initialStock - 2);

  const ver = tools.verify_operation(
    db,
    { businessId: 'biz_vesper', customerId: 'cust_maya', taskId, actorAgent: 'Verification Agent' },
    { record_type: 'order_purchase', record_id: checkout.order_id!, expected_customer_id: 'cust_maya' }
  );
  assert.equal(ver.verified, true);
  assert.equal(ver.checks.record_exists, true);
  assert.equal(ver.checks.customer_matches, true);
});
