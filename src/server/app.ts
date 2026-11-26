import crypto from 'node:crypto';
import express, { type Express } from 'express';
import {
  authenticateCustomerSession,
  authenticateOwner,
  claimOwnerPassword,
  getAuthStatus,
  requireAuth,
  type AuthenticatedRequest,
} from './auth.ts';
import type { SmartCareDb } from './db.ts';
import { resolveApproval, runManagerWorkflow, type PlannerOverride } from './orchestrator.ts';
import { runProactiveOperationsScan } from './scheduler.ts';
import * as tools from './tools.ts';
import {
  processWhatsAppWebhookPayload,
  verifyWhatsAppSignature,
  type WhatsAppCloudWebhookPayload,
} from './whatsapp.ts';

export interface CreateAppOptions {
  plannerOverride?: PlannerOverride;
}

export function createApiApp(db: SmartCareDb, options?: CreateAppOptions): Express {
  const app = express();

  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    })
  );

  // Lightweight sliding-window rate limiter per IP on /api
  const rateBuckets = new Map<string, { count: number; resetAt: number }>();
  app.use('/api', (req, res, next) => {
    const ip = req.ip || 'unknown';
    const now = Date.now();
    const bucket = rateBuckets.get(ip);
    if (!bucket || now > bucket.resetAt) {
      rateBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
      next();
      return;
    }
    bucket.count += 1;
    if (bucket.count > 180) {
      res.status(429).json({ error: 'Rate limit exceeded. Please retry shortly.' });
      return;
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'SMARTCARE AI', timestamp: new Date().toISOString() });
  });

  // --------------------------------------------------------------------------
  // Auth & First-Run Owner Setup
  // --------------------------------------------------------------------------
  app.get('/api/auth/status', (req, res) => {
    const businessId = typeof req.query.businessId === 'string' ? req.query.businessId : 'biz_vesper';
    res.json(getAuthStatus(db, businessId));
  });

  app.post('/api/auth/claim-owner', (req, res) => {
    const businessId = typeof req.body?.businessId === 'string' ? req.body.businessId : 'biz_vesper';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const result = claimOwnerPassword(db, businessId, password);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ token: result.token, user: result.user });
  });

  app.post('/api/auth/owner-login', (req, res) => {
    const businessId = typeof req.body?.businessId === 'string' ? req.body.businessId : 'biz_vesper';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const result = authenticateOwner(db, businessId, password);
    if (!result.ok) {
      res.status(401).json({ error: result.error });
      return;
    }
    res.json({ token: result.token, user: result.user });
  });

  app.post('/api/auth/customer-session', (req, res) => {
    const businessId = typeof req.body?.businessId === 'string' ? req.body.businessId : 'biz_vesper';
    const customerId = typeof req.body?.customerId === 'string' ? req.body.customerId : '';
    const result = authenticateCustomerSession(db, businessId, customerId);
    if (!result.ok) {
      res.status(404).json({ error: result.error });
      return;
    }
    res.json({ token: result.token, customer: result.customer });
  });

  // --------------------------------------------------------------------------
  // Public Storefront Catalog & Customer Selector
  // --------------------------------------------------------------------------
  app.get('/api/storefront/catalog', (req, res) => {
    const businessId = typeof req.query.businessId === 'string' ? req.query.businessId : 'biz_vesper';
    const business = db
      .prepare('SELECT id, name, industry, operating_hours, currency FROM businesses WHERE id = ?')
      .get(businessId);
    if (!business) {
      res.status(404).json({ error: 'Business not found.' });
      return;
    }

    const products = db
      .prepare(
        `SELECT p.id, p.sku, p.name, p.category, p.description, p.color, p.gender, p.style, p.sizes_json,
                p.price_cents, p.image_url, p.returnable, p.return_window_days,
                i.reorder_threshold,
                (i.quantity_on_hand - i.reserved_quantity) as available_stock
         FROM products p
         JOIN inventory i ON i.product_id = p.id AND i.business_id = p.business_id
         WHERE p.business_id = ?
         ORDER BY p.name ASC`
      )
      .all(businessId) as Array<Record<string, unknown>>;

    const settings = db
      .prepare('SELECT return_window_days, return_policy_summary FROM business_settings WHERE business_id = ?')
      .get(businessId);

    res.json({
      business,
      settings,
      products: products.map((p) => {
        const available = Math.max(0, Number(p.available_stock || 0));
        const threshold = Number(p.reorder_threshold ?? 8);
        return {
          ...p,
          available_stock: available,
          reorder_threshold: threshold,
          stock_status: tools.computeStockStatus(available, threshold),
          sizes: JSON.parse(String(p.sizes_json || '[]')),
        };
      }),
    });
  });

  app.get('/api/storefront/products/:productId/live', (req, res) => {
    const businessId = typeof req.query.businessId === 'string' ? req.query.businessId : 'biz_vesper';
    const productId = String(req.params.productId || '').trim();
    const result = tools.get_product_details(
      db,
      { businessId, taskId: 'LIVE_STOCK_CHECK', actorAgent: 'Product Agent' },
      { product_id: productId }
    );
    if (!result.found || !result.product) {
      res.status(404).json({ error: result.error || 'Product not found.' });
      return;
    }
    res.json({ product: result.product });
  });

  app.get('/api/storefront/customers', (req, res) => {
    const businessId = typeof req.query.businessId === 'string' ? req.query.businessId : 'biz_vesper';
    const rows = db
      .prepare(
        `SELECT id, name, preferred_channel, loyalty_tier
         FROM customers
         WHERE business_id = ?
         ORDER BY name ASC`
      )
      .all(businessId);
    res.json({ customers: rows });
  });

  // --------------------------------------------------------------------------
  // Customer Authenticated Portal & Website Chat
  // --------------------------------------------------------------------------
  app.get('/api/customer/orders', requireAuth(['customer']), (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const result = tools.get_customer_orders(
      db,
      { businessId: auth.businessId, customerId: auth.sub, taskId: 'VIEW_ORDERS', actorAgent: 'Order Management Agent' },
      { customer_id: auth.sub }
    );
    const returns = db
      .prepare('SELECT id, order_id, reason, status, created_at FROM return_requests WHERE business_id = ? AND customer_id = ? ORDER BY created_at DESC')
      .all(auth.businessId, auth.sub);
    res.json({ orders: result.orders, returns });
  });

  app.get('/api/customer/conversation', requireAuth(['customer']), (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const conv = db
      .prepare(
        `SELECT id, channel, status, last_sentiment, updated_at
         FROM conversations
         WHERE business_id = ? AND customer_id = ? AND channel = 'website'
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(auth.businessId, auth.sub) as { id: string } | undefined;

    if (!conv) {
      res.json({ conversation: null, messages: [], tasks: [] });
      return;
    }

    const messages = db
      .prepare('SELECT id, sender_type, channel, body, task_id, metadata_json, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at ASC')
      .all(conv.id);

    const tasks = db
      .prepare(
        `SELECT id, objective, intent, urgency, status, execution_plan_json, assigned_agents_json,
                approval_state, verification_state, verification_result_json, final_result, created_at
         FROM agent_tasks
         WHERE business_id = ? AND customer_id = ?
         ORDER BY created_at DESC LIMIT 10`
      )
      .all(auth.businessId, auth.sub);

    res.json({ conversation: conv, messages, tasks });
  });

  app.post('/api/customer/messages', requireAuth(['customer']), async (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const messageText = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    const externalMessageId = typeof req.body?.clientMessageId === 'string' ? req.body.clientMessageId : undefined;
    const voiceInput = Boolean(req.body?.voiceInput);
    if (!messageText) {
      res.status(400).json({ error: 'Message text is required.' });
      return;
    }

    try {
      const result = await runManagerWorkflow(
        db,
        {
          eventId: `WEB-${crypto.randomUUID().slice(0, 8)}`,
          businessId: auth.businessId,
          channel: 'website',
          externalMessageId,
          customerId: auth.sub,
          messageText,
          receivedAt: new Date().toISOString(),
          metadata: { voiceInput },
        },
        { plannerOverride: options?.plannerOverride }
      );
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to process message.';
      const statusCode = msg.includes('GEMINI_API_KEY') ? 503 : 500;
      res.status(statusCode).json({ error: msg });
    }
  });

  app.post('/api/customer/cart/validate', requireAuth(['customer']), (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const productId = typeof req.body?.product_id === 'string' ? req.body.product_id.trim() : '';
    const selectedSize = typeof req.body?.selected_size === 'string' ? req.body.selected_size.trim() : '';
    const quantity = Number(req.body?.quantity);

    if (!productId || !selectedSize) {
      res.status(400).json({ error: 'product_id and selected_size are required.' });
      return;
    }

    const result = tools.validate_cart_item(
      db,
      { businessId: auth.businessId, customerId: auth.sub, taskId: 'CART_VALIDATE', actorAgent: 'Product Agent' },
      { product_id: productId, selected_size: selectedSize, quantity }
    );

    if (!result.valid) {
      res.status(400).json({ error: result.error || 'Unable to validate cart item.', product: result.product ?? null });
      return;
    }

    res.json(result);
  });

  app.post('/api/customer/checkout', requireAuth(['customer']), (req: AuthenticatedRequest, res) => {
    const auth = req.auth!;
    const confirmed = req.body?.confirmed === true;
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    const shippingAddress = typeof req.body?.shipping_address === 'string' ? req.body.shipping_address.trim() : '';
    const paymentMethod = typeof req.body?.payment_method === 'string' ? req.body.payment_method.trim() : 'Card';

    if (!confirmed) {
      res.status(400).json({ error: 'Explicit purchase confirmation is required before checkout.' });
      return;
    }
    if (rawItems.length === 0) {
      res.status(400).json({ error: 'Shopping cart is empty.' });
      return;
    }
    if (shippingAddress.length < 5) {
      res.status(400).json({ error: 'Please provide a valid shipping address.' });
      return;
    }

    const normalizedItems = rawItems.map((item: Record<string, unknown>) => ({
      product_id: String(item.product_id || '').trim(),
      selected_size: String(item.selected_size || '').trim(),
      quantity: Number(item.quantity),
    }));

    const taskId = `TSK-CHK-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    let conv = db
      .prepare(
        `SELECT id FROM conversations WHERE business_id = ? AND customer_id = ? AND channel = 'website' ORDER BY created_at DESC LIMIT 1`
      )
      .get(auth.businessId, auth.sub) as { id: string } | undefined;

    if (!conv) {
      const convId = `CONV-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      db.prepare(`INSERT INTO conversations (id, business_id, customer_id, channel, status) VALUES (?, ?, ?, 'website', 'OPEN')`).run(
        convId,
        auth.businessId,
        auth.sub
      );
      conv = { id: convId };
    }

    const planSteps = [
      {
        stepNumber: 1,
        agent: 'Product Agent',
        toolName: 'validate_cart_item',
        description: 'Validate live inventory, sizes, and pricing before order creation',
        status: 'COMPLETED',
        resultSummary: `${normalizedItems.length} line item(s) submitted`,
      },
    ];

    db.prepare(
      `INSERT INTO agent_tasks (
        id, business_id, customer_id, conversation_id, source_channel, objective, intent, urgency,
        status, execution_plan_json, assigned_agents_json
      ) VALUES (?, ?, ?, ?, 'website', ?, 'PURCHASE_CHECKOUT', 'MEDIUM', 'EXECUTING', ?, ?)`
    ).run(
      taskId,
      auth.businessId,
      auth.sub,
      conv.id,
      `Process confirmed checkout (${normalizedItems.length} item(s))`,
      JSON.stringify(planSteps),
      JSON.stringify(['Manager Agent', 'Product Agent', 'Order Management Agent', 'Verification Agent'])
    );

    try {
      const checkout = tools.checkout_order(
        db,
        { businessId: auth.businessId, customerId: auth.sub, taskId, actorAgent: 'Order Management Agent' },
        {
          customer_id: auth.sub,
          items: normalizedItems,
          shipping_address: shippingAddress,
          payment_method: paymentMethod,
          confirmed: true,
        }
      );

      if (!checkout.created || !checkout.order_id) {
        db.prepare(`UPDATE agent_tasks SET status = 'FAILED', error_details = ?, updated_at = datetime('now') WHERE id = ?`).run(
          checkout.error || 'Checkout declined.',
          taskId
        );
        res.status(400).json({ error: checkout.error || 'Unable to complete checkout.' });
        return;
      }

      const verification = tools.verify_operation(
        db,
        { businessId: auth.businessId, customerId: auth.sub, taskId, actorAgent: 'Verification Agent' },
        {
          record_type: 'order_purchase',
          record_id: checkout.order_id,
          expected_customer_id: auth.sub,
        }
      );

      const finalTaskStatus = verification.verified ? 'COMPLETED' : 'ESCALATED';
      const finalVerState = verification.verified ? 'VERIFIED' : 'FAILED';
      const completedSteps = [
        ...planSteps,
        {
          stepNumber: 2,
          agent: 'Order Management Agent',
          toolName: 'checkout_order',
          description: 'Atomically deduct live inventory and persist confirmed order',
          status: 'COMPLETED',
          resultSummary: `${checkout.order_number} · ${checkout.total_formatted}`,
        },
        {
          stepNumber: 3,
          agent: 'Verification Agent',
          toolName: 'verify_operation',
          description: 'Independently verify persisted order, line items, and total in SQLite',
          status: verification.verified ? 'COMPLETED' : 'FAILED',
          resultSummary: verification.message,
        },
      ];

      const confirmationText = verification.verified
        ? `Order ${checkout.order_number} is confirmed and independently verified (${checkout.total_formatted} via ${paymentMethod}). Shipping to: ${shippingAddress}.`
        : `Order ${checkout.order_number} was recorded, but verification flagged an issue: ${verification.message}`;

      db.prepare(
        `UPDATE agent_tasks
         SET status = ?, verification_state = ?, verification_result_json = ?,
             execution_plan_json = ?, final_result = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        finalTaskStatus,
        finalVerState,
        JSON.stringify(verification),
        JSON.stringify(completedSteps),
        confirmationText,
        taskId
      );

      db.prepare(
        `INSERT INTO messages (id, business_id, conversation_id, customer_id, sender_type, channel, body, task_id)
         VALUES (?, ?, ?, ?, 'ai', 'website', ?, ?)`
      ).run(
        `MSG-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        auth.businessId,
        conv.id,
        auth.sub,
        confirmationText,
        taskId
      );

      let operationsScan = null;
      if (checkout.low_stock_triggered) {
        operationsScan = runProactiveOperationsScan(db, auth.businessId);
      }

      res.json({
        ok: true,
        order: checkout,
        verification,
        task_id: taskId,
        operations_scan: operationsScan,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Checkout failed.';
      db.prepare(`UPDATE agent_tasks SET status = 'FAILED', error_details = ?, updated_at = datetime('now') WHERE id = ?`).run(msg, taskId);
      res.status(400).json({ error: msg });
    }
  });

  // --------------------------------------------------------------------------
  // Official WhatsApp Business Platform Cloud API Webhooks
  // --------------------------------------------------------------------------
  app.get('/api/webhooks/whatsapp', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    const configuredVerifyToken = process.env.WHATSAPP_VERIFY_TOKEN?.trim();

    if (mode === 'subscribe' && configuredVerifyToken && token === configuredVerifyToken && typeof challenge === 'string') {
      res.status(200).send(challenge);
      return;
    }
    res.status(403).json({ error: 'WhatsApp webhook verification failed.' });
  });

  app.post('/api/webhooks/whatsapp', async (req, res) => {
    const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? JSON.stringify(req.body);
    const signature = req.header('X-Hub-Signature-256');
    if (!verifyWhatsAppSignature(rawBody, signature)) {
      res.status(401).json({ error: 'Invalid or unconfigured WhatsApp webhook signature.' });
      return;
    }

    try {
      const payload = req.body as WhatsAppCloudWebhookPayload;
      const result = await processWhatsAppWebhookPayload(db, payload, {
        businessId: 'biz_vesper',
        plannerOverride: options?.plannerOverride,
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'WhatsApp webhook processing error.';
      res.status(500).json({ error: msg });
    }
  });

  // --------------------------------------------------------------------------
  // Owner Command Center (Strictly Authenticated & Tenant-Isolated)
  // --------------------------------------------------------------------------
  const ownerGuard = requireAuth(['owner', 'staff', 'admin']);

  app.get('/api/owner/overview', ownerGuard, (req: AuthenticatedRequest, res) => {
    const biz = req.auth!.businessId;
    const ctx = { businessId: biz, taskId: 'OWNER_OVERVIEW', actorAgent: 'Operations Agent' as const };
    const report = tools.generate_daily_report(db, ctx);
    const business = db.prepare('SELECT * FROM businesses WHERE id = ?').get(biz);
    const taskStats = db
      .prepare(
        `SELECT status, COUNT(*) as count FROM agent_tasks WHERE business_id = ? GROUP BY status`
      )
      .all(biz);
    const recentTasks = db
      .prepare(
        `SELECT t.*, c.name as customer_name
         FROM agent_tasks t
         LEFT JOIN customers c ON c.id = t.customer_id
         WHERE t.business_id = ?
         ORDER BY t.created_at DESC LIMIT 6`
      )
      .all(biz);
    const pendingApprovals = db
      .prepare(
        `SELECT a.*, c.name as customer_name
         FROM approvals a
         LEFT JOIN customers c ON c.id = a.customer_id
         WHERE a.business_id = ? AND a.status = 'PENDING'
         ORDER BY a.created_at DESC`
      )
      .all(biz);
    const recentAudit = db
      .prepare('SELECT * FROM audit_logs WHERE business_id = ? ORDER BY created_at DESC LIMIT 8')
      .all(biz);

    res.json({
      business,
      report,
      taskStats,
      recentTasks,
      pendingApprovals,
      recentAudit,
    });
  });

  app.get('/api/owner/customers', ownerGuard, (req: AuthenticatedRequest, res) => {
    const biz = req.auth!.businessId;
    const rows = db
      .prepare(
        `SELECT c.*,
                (SELECT COUNT(*) FROM orders o WHERE o.customer_id = c.id AND o.business_id = c.business_id) as order_count,
                (SELECT COALESCE(SUM(total_cents), 0) FROM orders o WHERE o.customer_id = c.id AND o.business_id = c.business_id) as lifetime_spend_cents,
                (SELECT COUNT(*) FROM complaints cmp WHERE cmp.customer_id = c.id AND cmp.business_id = c.business_id AND cmp.status != 'RESOLVED') as open_issues
         FROM customers c
         WHERE c.business_id = ?
         ORDER BY c.name ASC`
      )
      .all(biz);
    res.json({ customers: rows });
  });

  app.get('/api/owner/products', ownerGuard, (req: AuthenticatedRequest, res) => {
    const biz = req.auth!.businessId;
    const rows = db
      .prepare(
        `SELECT p.*, i.quantity_on_hand, i.reserved_quantity, i.reorder_threshold, i.reorder_quantity, i.unit_cost_cents
         FROM products p
         JOIN inventory i ON i.product_id = p.id AND i.business_id = p.business_id
         WHERE p.business_id = ?
         ORDER BY p.name ASC`
      )
      .all(biz);
    res.json({ products: rows });
  });

  app.post('/api/owner/inventory/:productId/adjust', ownerGuard, (req: AuthenticatedRequest, res) => {
    const biz = req.auth!.businessId;
    const productId = String(req.params.productId);
    const quantity = Number(req.body?.quantity_on_hand);
    if (!Number.isInteger(quantity) || quantity < 0) {
      res.status(400).json({ error: 'quantity_on_hand must be a non-negative integer.' });
      return;
    }

    const updated = db
      .prepare(`UPDATE inventory SET quantity_on_hand = ?, updated_at = datetime('now') WHERE business_id = ? AND product_id = ?`)
      .run(quantity, biz, productId);
    if (updated.changes === 0) {
      res.status(404).json({ error: 'Inventory item not found.' });
      return;
    }

    db.prepare(
      `INSERT INTO audit_logs (id, business_id, actor_type, actor_id, event_type, entity_type, entity_id, details_json)
       VALUES (?, ?, 'owner', ?, 'INVENTORY_ADJUSTED', 'inventory', ?, ?)`
    ).run(
      `AUD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      biz,
      req.auth!.sub,
      productId,
      JSON.stringify({ quantity_on_hand: quantity })
    );

    const scan = runProactiveOperationsScan(db, biz);
    res.json({ ok: true, quantity_on_hand: quantity, operations_scan: scan });
  });

  app.get('/api/owner/orders', ownerGuard, (req: AuthenticatedRequest, res) => {
    const biz = req.auth!.businessId;
    const orders = db
      .prepare(
        `SELECT o.*, c.name as customer_name, c.email as customer_email
         FROM orders o
         JOIN customers c ON c.id = o.customer_id
         WHERE o.business_id = ?
         ORDER BY o.created_at DESC`
      )
      .all(biz) as Array<Record<string, unknown>>;

    const withItems = orders.map((o) => ({
      ...o,
      items: db
        .prepare(
          `SELECT oi.*, p.name as product_name, p.sku
           FROM order_items oi
           JOIN products p ON p.id = oi.product_id
           WHERE oi.business_id = ? AND oi.order_id = ?`
        )
        .all(biz, String(o.id)),
    }));
    res.json({ orders: withItems });
  });

  app.get('/api/owner/complaints', ownerGuard, (req: AuthenticatedRequest, res) => {
    const biz = req.auth!.businessId;
    const complaints = db
      .prepare(
        `SELECT cmp.*, c.name as customer_name, o.order_number
         FROM complaints cmp
         JOIN customers c ON c.id = cmp.customer_id
         LEFT JOIN orders o ON o.id = cmp.order_id
         WHERE cmp.business_id = ?
         ORDER BY cmp.created_at DESC`
      )
      .all(biz);
    const returns = db
      .prepare(
        `SELECT r.*, c.name as customer_name, o.order_number, p.name as product_name
         FROM return_requests r
         JOIN customers c ON c.id = r.customer_id
         JOIN orders o ON o.id = r.order_id
         LEFT JOIN products p ON p.id = r.product_id
         WHERE r.business_id = ?
         ORDER BY r.created_at DESC`
      )
      .all(biz);
    res.json({ complaints, returns });
  });

  app.get('/api/owner/leads', ownerGuard, (req: AuthenticatedRequest, res) => {
    const biz = req.auth!.businessId;
    const leads = db
      .prepare(
        `SELECT l.*, c.name as customer_name, c.email as customer_email, c.marketing_opt_in
         FROM sales_leads l
         JOIN customers c ON c.id = l.customer_id
         WHERE l.business_id = ?
         ORDER BY l.created_at DESC`
      )
      .all(biz);
    const followups = db
      .prepare(
        `SELECT f.*, c.name as customer_name
         FROM followups f
         JOIN customers c ON c.id = f.customer_id
         WHERE f.business_id = ?
         ORDER BY f.scheduled_for ASC`
      )
      .all(biz);
    res.json({ leads, followups });
  });

  app.get('/api/owner/tasks', ownerGuard, (req: AuthenticatedRequest, res) => {
    const biz = req.auth!.businessId;
    const tasks = db
      .prepare(
        `SELECT t.*, c.name as customer_name
         FROM agent_tasks t
         LEFT JOIN customers c ON c.id = t.customer_id
         WHERE t.business_id = ?
         ORDER BY t.created_at DESC LIMIT 40`
      )
      .all(biz) as Array<Record<string, unknown>>;

    const enriched = tasks.map((t) => ({
      ...t,
      actions: db
        .prepare('SELECT * FROM agent_actions WHERE task_id = ? AND business_id = ? ORDER BY created_at ASC')
        .all(String(t.id), biz),
    }));
    res.json({ tasks: enriched });
  });

  app.get('/api/owner/approvals', ownerGuard, (req: AuthenticatedRequest, res) => {
    const biz = req.auth!.businessId;
    const approvals = db
      .prepare(
        `SELECT a.*, c.name as customer_name
         FROM approvals a
         LEFT JOIN customers c ON c.id = a.customer_id
         WHERE a.business_id = ?
         ORDER BY CASE WHEN a.status = 'PENDING' THEN 0 ELSE 1 END, a.created_at DESC`
      )
      .all(biz);
    res.json({ approvals });
  });

  app.post('/api/owner/approvals/:approvalId/decide', ownerGuard, (req: AuthenticatedRequest, res) => {
    const biz = req.auth!.businessId;
    const approvalId = String(req.params.approvalId);
    const decision = req.body?.decision;
    const notes = typeof req.body?.notes === 'string' ? req.body.notes : undefined;

    if (decision !== 'APPROVED' && decision !== 'REJECTED') {
      res.status(400).json({ error: 'decision must be APPROVED or REJECTED.' });
      return;
    }

    const result = resolveApproval(db, {
      businessId: biz,
      approvalId,
      userId: req.auth!.sub,
      decision,
      notes,
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json(result);
  });

  app.get('/api/owner/audit-logs', ownerGuard, (req: AuthenticatedRequest, res) => {
    const biz = req.auth!.businessId;
    const logs = db
      .prepare('SELECT * FROM audit_logs WHERE business_id = ? ORDER BY created_at DESC LIMIT 100')
      .all(biz);
    res.json({ logs });
  });

  app.get('/api/owner/settings', ownerGuard, (req: AuthenticatedRequest, res) => {
    const biz = req.auth!.businessId;
    const business = db.prepare('SELECT * FROM businesses WHERE id = ?').get(biz);
    const settings = db.prepare('SELECT * FROM business_settings WHERE business_id = ?').get(biz);
    const whatsappStatus = {
      cloudApiConfigured: Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID),
      webhookSecretConfigured: Boolean(process.env.WHATSAPP_APP_SECRET),
      verifyTokenConfigured: Boolean(process.env.WHATSAPP_VERIFY_TOKEN),
    };
    res.json({ business, settings, whatsappStatus });
  });

  app.patch('/api/owner/settings', ownerGuard, (req: AuthenticatedRequest, res) => {
    const biz = req.auth!.businessId;
    const returnWindowDays = Number(req.body?.return_window_days);
    const autoApproveStandard = req.body?.auto_approve_standard_returns ? 1 : 0;
    const lowStockAlertEnabled = req.body?.low_stock_alert_enabled ? 1 : 0;
    const returnPolicySummary = typeof req.body?.return_policy_summary === 'string' ? req.body.return_policy_summary.trim() : '';

    if (!Number.isInteger(returnWindowDays) || returnWindowDays < 1 || returnWindowDays > 365) {
      res.status(400).json({ error: 'return_window_days must be between 1 and 365.' });
      return;
    }

    db.prepare(
      `UPDATE business_settings
       SET return_window_days = ?, auto_approve_standard_returns = ?, low_stock_alert_enabled = ?,
           return_policy_summary = COALESCE(NULLIF(?, ''), return_policy_summary),
           updated_at = datetime('now')
       WHERE business_id = ?`
    ).run(returnWindowDays, autoApproveStandard, lowStockAlertEnabled, returnPolicySummary, biz);

    const updated = db.prepare('SELECT * FROM business_settings WHERE business_id = ?').get(biz);
    res.json({ ok: true, settings: updated });
  });

  app.post('/api/owner/operations/scan', ownerGuard, (req: AuthenticatedRequest, res) => {
    const result = runProactiveOperationsScan(db, req.auth!.businessId);
    res.json(result);
  });

  app.post('/api/owner/whatsapp/simulate', ownerGuard, async (req: AuthenticatedRequest, res) => {
    const fromPhone = typeof req.body?.fromPhone === 'string' ? req.body.fromPhone : '+15550192834';
    const messageId = typeof req.body?.externalMessageId === 'string' ? req.body.externalMessageId : `wamid.${crypto.randomBytes(6).toString('hex')}`;
    const bodyText = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!bodyText) {
      res.status(400).json({ error: 'Message body is required.' });
      return;
    }

    const payload: WhatsAppCloudWebhookPayload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba_vesper_demo',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { display_phone_number: '15550001111', phone_number_id: 'demo_phone_id' },
                contacts: [{ profile: { name: 'WhatsApp Customer' }, wa_id: fromPhone.replace(/^\+/, '') }],
                messages: [{ from: fromPhone, id: messageId, type: 'text', text: { body: bodyText } }],
              },
            },
          ],
        },
      ],
    };

    try {
      const result = await processWhatsAppWebhookPayload(db, payload, {
        businessId: req.auth!.businessId,
        plannerOverride: options?.plannerOverride,
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to process WhatsApp event.';
      const statusCode = msg.includes('GEMINI_API_KEY') ? 503 : 500;
      res.status(statusCode).json({ error: msg });
    }
  });

  return app;
}
