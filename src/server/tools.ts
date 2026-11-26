import crypto from 'node:crypto';
import { withTransaction, type SmartCareDb } from './db.ts';
import { createApprovalRequest, evaluatePermission } from './permissions.ts';
import type { ToolExecutionContext, VerificationChecks, VerificationResult } from './types.ts';

function audit(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  actorType: 'agent' | 'verification_agent' | 'system',
  eventType: string,
  entityType: string,
  entityId: string,
  details: Record<string, unknown>
): void {
  db.prepare(
    `INSERT INTO audit_logs (id, business_id, task_id, actor_type, actor_id, event_type, entity_type, entity_id, details_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `AUD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    ctx.businessId,
    ctx.taskId,
    actorType,
    ctx.actorAgent,
    eventType,
    entityType,
    entityId,
    JSON.stringify(details)
  );
}

export function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

// ============================================================================
// A. PRODUCT AGENT TOOLS
// ============================================================================

export function computeStockStatus(available: number, reorderThreshold = 8): 'In Stock' | 'Low Stock' | 'Out of Stock' {
  if (available <= 0) return 'Out of Stock';
  if (available <= reorderThreshold) return 'Low Stock';
  return 'In Stock';
}

function serializeCatalogProduct(r: Record<string, unknown>) {
  const available = Math.max(0, Number(r.quantity_on_hand || 0) - Number(r.reserved_quantity || 0));
  const threshold = Number(r.reorder_threshold ?? 8);
  return {
    id: String(r.id),
    sku: String(r.sku),
    name: String(r.name),
    category: String(r.category),
    description: String(r.description || ''),
    color: String(r.color || ''),
    gender: String(r.gender || 'Unisex'),
    style: String(r.style || 'Casual'),
    sizes: JSON.parse(String(r.sizes_json || '[]')) as string[],
    price_cents: Number(r.price_cents),
    price_formatted: formatCents(Number(r.price_cents)),
    image_url: r.image_url ? String(r.image_url) : null,
    available_stock: available,
    reorder_threshold: threshold,
    stock_status: computeStockStatus(available, threshold),
    in_stock: available > 0,
    returnable: Boolean(r.returnable),
    return_window_days: Number(r.return_window_days || 30),
  };
}

function normalizeCategoryFilter(raw?: string): string[] | null {
  if (!raw || !raw.trim()) return null;
  const v = raw.trim().toLowerCase();
  if (v.includes('shirt') && !v.includes('overshirt')) return ['Shirts'];
  if (v.includes('pant') || v.includes('trouser') || v.includes('chino') || v.includes('slack')) return ['Trousers'];
  if (v.includes('jean') || v.includes('denim')) return ['Jeans', 'Outerwear'];
  if (v.includes('jacket') || v.includes('overshirt') || v.includes('coat') || v.includes('outerwear')) return ['Outerwear'];
  if (v.includes('sweater') || v.includes('knit') || v.includes('crew')) return ['Knitwear'];
  return [raw.trim()];
}

export function search_products(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: {
    query?: string;
    category?: string;
    color?: string;
    size?: string;
    gender?: string;
    max_price?: number;
    min_price?: number;
    style?: string;
    in_stock_only?: boolean;
  }
) {
  const rows = db
    .prepare(
      `SELECT p.*, i.quantity_on_hand, i.reserved_quantity, i.reorder_threshold
       FROM products p
       LEFT JOIN inventory i ON i.product_id = p.id AND i.business_id = p.business_id
       WHERE p.business_id = ?
       ORDER BY p.name ASC`
    )
    .all(ctx.businessId) as Array<Record<string, unknown>>;

  const allSerialized = rows.map(serializeCatalogProduct);
  const categoryAliases = normalizeCategoryFilter(args.category);
  const colorFilter = args.color?.trim().toLowerCase();
  const sizeFilter = args.size?.trim().toUpperCase();
  const genderFilter = args.gender?.trim().toLowerCase();
  const styleFilter = args.style?.trim().toLowerCase();
  const maxCents = typeof args.max_price === 'number' && args.max_price > 0 ? Math.round(args.max_price * 100) : null;
  const minCents = typeof args.min_price === 'number' && args.min_price >= 0 ? Math.round(args.min_price * 100) : null;
  const queryText = (args.query || '').trim().toLowerCase();
  const queryTokens = queryText
    ? queryText
        .split(/\s+/)
        .map((t) => t.replace(/[^a-z0-9]/g, ''))
        .filter((t) => t.length > 1 && !['show', 'me', 'the', 'in', 'with', 'under', 'for', 'available', 'have', 'do', 'you', 'want', 'need'].includes(t))
    : [];

  const filtered = allSerialized.filter((p) => {
    if (categoryAliases && !categoryAliases.some((cat) => p.category.toLowerCase() === cat.toLowerCase())) {
      // Allow matching product name when category is e.g. denim/jeans
      const nameLower = p.name.toLowerCase();
      if (!categoryAliases.some((cat) => nameLower.includes(cat.toLowerCase().replace(/s$/, '')))) {
        return false;
      }
    }
    if (colorFilter && !p.color.toLowerCase().includes(colorFilter) && !p.name.toLowerCase().includes(colorFilter)) {
      return false;
    }
    if (sizeFilter && !p.sizes.some((s) => s.toUpperCase() === sizeFilter)) {
      return false;
    }
    if (genderFilter) {
      const g = p.gender.toLowerCase();
      if (genderFilter.startsWith('men') && g !== 'men' && g !== 'unisex') return false;
      if (genderFilter.startsWith('women') && g !== 'women' && g !== 'unisex') return false;
    }
    if (styleFilter && !p.style.toLowerCase().includes(styleFilter) && !p.description.toLowerCase().includes(styleFilter)) {
      return false;
    }
    if (maxCents !== null && p.price_cents > maxCents) {
      return false;
    }
    if (minCents !== null && p.price_cents < minCents) {
      return false;
    }
    if (args.in_stock_only && p.available_stock <= 0) {
      return false;
    }
    if (queryTokens.length > 0 && !categoryAliases && !colorFilter && !styleFilter) {
      const haystack = `${p.name} ${p.category} ${p.description} ${p.color} ${p.style} ${p.gender}`.toLowerCase();
      const matched = queryTokens.every((tok) => {
        const stem = tok.endsWith('s') && tok.length > 3 ? tok.slice(0, -1) : tok;
        return haystack.includes(tok) || haystack.includes(stem);
      });
      if (!matched) return false;
    }
    return true;
  });

  return {
    count: filtered.length,
    filters_applied: {
      query: args.query ?? null,
      category: args.category ?? null,
      color: args.color ?? null,
      size: args.size ?? null,
      gender: args.gender ?? null,
      max_price: args.max_price ?? null,
      style: args.style ?? null,
      in_stock_only: Boolean(args.in_stock_only),
    },
    products: filtered,
  };
}

export function get_product_details(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { product_id: string }
) {
  const row = db
    .prepare(
      `SELECT p.*, i.quantity_on_hand, i.reserved_quantity, i.reorder_threshold
       FROM products p
       LEFT JOIN inventory i ON i.product_id = p.id AND i.business_id = p.business_id
       WHERE p.business_id = ? AND (p.id = ? OR LOWER(p.sku) = LOWER(?))`
    )
    .get(ctx.businessId, args.product_id, args.product_id) as Record<string, unknown> | undefined;

  if (!row) {
    return { found: false, error: 'Product not found in this business catalog.' };
  }

  return {
    found: true,
    product: serializeCatalogProduct(row),
  };
}

export function check_stock(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { product_id: string }
) {
  const row = db
    .prepare(
      `SELECT p.id, p.name, p.sku, p.price_cents, p.sizes_json, i.quantity_on_hand, i.reserved_quantity, i.reorder_threshold
       FROM products p
       JOIN inventory i ON i.product_id = p.id AND i.business_id = p.business_id
       WHERE p.business_id = ? AND (p.id = ? OR LOWER(p.name) LIKE ? OR LOWER(p.sku) = LOWER(?))
       LIMIT 1`
    )
    .get(ctx.businessId, args.product_id, `%${args.product_id.toLowerCase()}%`, args.product_id) as
    | Record<string, unknown>
    | undefined;

  if (!row) {
    return { found: false, in_stock: false, available_quantity: 0, stock_status: 'Out of Stock', error: 'Inventory record not found.' };
  }
  const available = Math.max(0, Number(row.quantity_on_hand) - Number(row.reserved_quantity));
  const threshold = Number(row.reorder_threshold);
  return {
    found: true,
    product_id: row.id,
    name: row.name,
    sku: row.sku,
    price_cents: Number(row.price_cents),
    price_formatted: formatCents(Number(row.price_cents)),
    sizes: JSON.parse(String(row.sizes_json || '[]')) as string[],
    quantity_on_hand: Number(row.quantity_on_hand),
    reserved_quantity: Number(row.reserved_quantity),
    available_quantity: available,
    in_stock: available > 0,
    low_stock: available > 0 && available <= threshold,
    stock_status: computeStockStatus(available, threshold),
  };
}

export function compare_products(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { product_ids: string[] }
) {
  const items = args.product_ids
    .map((id) => get_product_details(db, ctx, { product_id: id }))
    .filter((r) => r.found && r.product)
    .map((r) => r.product);
  return { count: items.length, products: items };
}

export function find_alternatives(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { product_id?: string; category?: string }
) {
  let targetCategory = args.category || '';
  let targetPrice = 9000;
  let excludeId = '';

  if (args.product_id) {
    const target = db
      .prepare('SELECT id, category, price_cents FROM products WHERE business_id = ? AND id = ?')
      .get(ctx.businessId, args.product_id) as { id: string; category: string; price_cents: number } | undefined;
    if (target) {
      targetCategory = target.category;
      targetPrice = target.price_cents;
      excludeId = target.id;
    }
  }

  const normalized = normalizeCategoryFilter(targetCategory);
  const preferredCat = normalized?.[0] ?? targetCategory;

  const rows = db
    .prepare(
      `SELECT p.*, i.quantity_on_hand, i.reserved_quantity, i.reorder_threshold
       FROM products p
       JOIN inventory i ON i.product_id = p.id AND i.business_id = p.business_id
       WHERE p.business_id = ? AND p.id != ? AND (i.quantity_on_hand - i.reserved_quantity) > 0
       ORDER BY (CASE WHEN LOWER(p.category) = LOWER(?) THEN 0 ELSE 1 END), ABS(p.price_cents - ?) ASC
       LIMIT 3`
    )
    .all(ctx.businessId, excludeId, preferredCat, targetPrice) as Array<Record<string, unknown>>;

  return {
    alternatives: rows.map(serializeCatalogProduct),
  };
}

export function validate_cart_item(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { product_id: string; selected_size: string; quantity: number }
) {
  if (!Number.isInteger(args.quantity) || args.quantity <= 0) {
    return { valid: false, error: 'Quantity must be a positive whole number.' };
  }
  const detail = get_product_details(db, ctx, { product_id: args.product_id });
  if (!detail.found || !detail.product) {
    return { valid: false, error: 'Product not found.' };
  }
  const p = detail.product;
  if (p.available_stock <= 0) {
    return { valid: false, error: `${p.name} is currently out of stock.`, product: p };
  }
  if (args.quantity > p.available_stock) {
    return {
      valid: false,
      error: `Only ${p.available_stock} unit(s) of ${p.name} are currently available.`,
      product: p,
    };
  }
  if (!p.sizes.includes(args.selected_size)) {
    return {
      valid: false,
      error: `Size ${args.selected_size} is not available for ${p.name}. Available sizes: ${p.sizes.join(', ')}.`,
      product: p,
    };
  }
  const lineTotalCents = p.price_cents * args.quantity;
  return {
    valid: true,
    product: p,
    selected_size: args.selected_size,
    quantity: args.quantity,
    unit_price_cents: p.price_cents,
    line_total_cents: lineTotalCents,
    line_total_formatted: formatCents(lineTotalCents),
  };
}

export function checkout_order(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: {
    customer_id: string;
    items: Array<{ product_id: string; selected_size: string; quantity: number }>;
    shipping_address: string;
    payment_method: string;
    confirmed: boolean;
  }
) {
  if (!args.confirmed) {
    return { created: false, error: 'Explicit customer purchase confirmation is required before creating an order.' };
  }
  if (!args.items || args.items.length === 0) {
    return { created: false, error: 'Shopping cart is empty.' };
  }
  if (!args.shipping_address || args.shipping_address.trim().length < 5) {
    return { created: false, error: 'A valid shipping address is required.' };
  }

  const orderId = `ord_${crypto.randomBytes(4).toString('hex')}`;
  const orderNumber = `ORD-${Math.floor(8900 + Math.random() * 1000)}-${crypto.randomBytes(1).toString('hex').toUpperCase()}`;

  let totalCents = 0;
  const verifiedItems: Array<{
    product_id: string;
    name: string;
    sku: string;
    color: string;
    selected_size: string;
    quantity: number;
    unit_price_cents: number;
    dropped_below_threshold: boolean;
  }> = [];

  withTransaction(db, () => {
    for (const item of args.items) {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        throw new Error('Invalid item quantity.');
      }
      const row = db
        .prepare(
          `SELECT p.id, p.name, p.sku, p.color, p.sizes_json, p.price_cents,
                  i.quantity_on_hand, i.reserved_quantity, i.reorder_threshold
           FROM products p
           JOIN inventory i ON i.product_id = p.id AND i.business_id = p.business_id
           WHERE p.business_id = ? AND p.id = ?`
        )
        .get(ctx.businessId, item.product_id) as Record<string, unknown> | undefined;

      if (!row) {
        throw new Error(`Product ${item.product_id} was not found.`);
      }
      const sizes = JSON.parse(String(row.sizes_json || '[]')) as string[];
      if (!sizes.includes(item.selected_size)) {
        throw new Error(`Size ${item.selected_size} is unavailable for ${String(row.name)}.`);
      }
      const available = Number(row.quantity_on_hand) - Number(row.reserved_quantity);
      if (available <= 0 || item.quantity > available) {
        throw new Error(`Insufficient stock for ${String(row.name)} (${available} available).`);
      }

      const unitPrice = Number(row.price_cents);
      totalCents += unitPrice * item.quantity;

      const updatedInv = db
        .prepare(
          `UPDATE inventory
           SET quantity_on_hand = quantity_on_hand - ?, updated_at = datetime('now')
           WHERE business_id = ? AND product_id = ? AND (quantity_on_hand - reserved_quantity) >= ?`
        )
        .run(item.quantity, ctx.businessId, String(row.id), item.quantity);

      if (updatedInv.changes === 0) {
        throw new Error(`Concurrent inventory update prevented checkout for ${String(row.name)}.`);
      }

      const newAvailable = available - item.quantity;
      verifiedItems.push({
        product_id: String(row.id),
        name: String(row.name),
        sku: String(row.sku),
        color: String(row.color),
        selected_size: item.selected_size,
        quantity: item.quantity,
        unit_price_cents: unitPrice,
        dropped_below_threshold: newAvailable <= Number(row.reorder_threshold),
      });
    }

    const etaIso = new Date(Date.now() + 4 * 86400 * 1000).toISOString();
    db.prepare(
      `INSERT INTO orders (
        id, business_id, customer_id, order_number, status, total_cents,
        carrier, estimated_delivery_at, shipping_address
      ) VALUES (?, ?, ?, ?, 'PROCESSING', ?, 'UPS Ground', ?, ?)`
    ).run(orderId, ctx.businessId, args.customer_id, orderNumber, totalCents, etaIso, args.shipping_address.trim());

    const insertItem = db.prepare(
      `INSERT INTO order_items (id, business_id, order_id, product_id, selected_size, selected_color, quantity, unit_price_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const vi of verifiedItems) {
      insertItem.run(
        `oi_${crypto.randomBytes(4).toString('hex')}`,
        ctx.businessId,
        orderId,
        vi.product_id,
        vi.selected_size,
        vi.color,
        vi.quantity,
        vi.unit_price_cents
      );
    }

    audit(db, ctx, 'agent', 'ORDER_CHECKOUT_COMPLETED', 'order', orderId, {
      orderNumber,
      totalCents,
      paymentMethod: args.payment_method,
      itemCount: verifiedItems.length,
    });
  });

  return {
    created: true,
    order_id: orderId,
    order_number: orderNumber,
    status: 'PROCESSING',
    total_cents: totalCents,
    total_formatted: formatCents(totalCents),
    items: verifiedItems,
    low_stock_triggered: verifiedItems.some((i) => i.dropped_below_threshold),
  };
}

// ============================================================================
// B. ORDER MANAGEMENT AGENT TOOLS
// ============================================================================

export function get_customer_orders(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { customer_id: string }
) {
  if (ctx.customerId && ctx.customerId !== args.customer_id) {
    audit(db, ctx, 'agent', 'UNAUTHORIZED_ORDER_ACCESS_BLOCKED', 'customer', args.customer_id, {
      requestingCustomerId: ctx.customerId,
    });
    return { authorized: false, error: 'Access denied: cannot view another customer’s orders.', orders: [] };
  }

  const orders = db
    .prepare(
      `SELECT o.* FROM orders o
       WHERE o.business_id = ? AND o.customer_id = ?
       ORDER BY o.created_at DESC`
    )
    .all(ctx.businessId, args.customer_id) as Array<Record<string, unknown>>;

  const enriched = orders.map((order) => {
    const items = db
      .prepare(
        `SELECT oi.*, p.name as product_name, p.sku, p.returnable, p.return_window_days
         FROM order_items oi
         JOIN products p ON p.id = oi.product_id
         WHERE oi.business_id = ? AND oi.order_id = ?`
      )
      .all(ctx.businessId, String(order.id)) as Array<Record<string, unknown>>;
    return {
      ...order,
      total_formatted: formatCents(Number(order.total_cents)),
      items,
    };
  });

  return { authorized: true, count: enriched.length, orders: enriched };
}

function findAuthorizedOrder(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  orderIdOrNumber: string
): { authorized: false; error: string } | { authorized: true; order: Record<string, unknown> } {
  const order = db
    .prepare(
      `SELECT * FROM orders
       WHERE business_id = ? AND (id = ? OR UPPER(order_number) = UPPER(?))
       LIMIT 1`
    )
    .get(ctx.businessId, orderIdOrNumber, orderIdOrNumber) as Record<string, unknown> | undefined;

  if (!order) {
    return { authorized: false, error: `Order ${orderIdOrNumber} was not found for this business.` };
  }

  if (ctx.customerId && order.customer_id !== ctx.customerId) {
    audit(db, ctx, 'agent', 'CROSS_CUSTOMER_ACCESS_BLOCKED', 'order', String(order.id), {
      requestingCustomerId: ctx.customerId,
      actualCustomerId: order.customer_id,
    });
    return {
      authorized: false,
      error: `Access denied: Order ${order.order_number} belongs to a different customer account.`,
    };
  }

  return { authorized: true, order };
}

export function get_order_details(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { order_id: string }
) {
  const lookup = findAuthorizedOrder(db, ctx, args.order_id);
  if (!lookup.authorized) return lookup;

  const items = db
    .prepare(
      `SELECT oi.*, p.name as product_name, p.sku, p.color, p.returnable, p.return_window_days
       FROM order_items oi
       JOIN products p ON p.id = oi.product_id
       WHERE oi.business_id = ? AND oi.order_id = ?`
    )
    .all(ctx.businessId, String(lookup.order.id));

  return {
    authorized: true as const,
    order: {
      ...lookup.order,
      total_formatted: formatCents(Number(lookup.order.total_cents)),
      items,
    },
  };
}

export function get_order_status(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { order_id: string }
) {
  const lookup = findAuthorizedOrder(db, ctx, args.order_id);
  if (!lookup.authorized) return lookup;
  return {
    authorized: true as const,
    order_id: lookup.order.id,
    order_number: lookup.order.order_number,
    status: lookup.order.status,
    delivered_at: lookup.order.delivered_at,
    estimated_delivery_at: lookup.order.estimated_delivery_at,
  };
}

export function get_tracking_information(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { order_id: string }
) {
  const lookup = findAuthorizedOrder(db, ctx, args.order_id);
  if (!lookup.authorized) return lookup;
  return {
    authorized: true as const,
    order_id: lookup.order.id,
    order_number: lookup.order.order_number,
    carrier: lookup.order.carrier,
    tracking_number: lookup.order.tracking_number,
    status: lookup.order.status,
    estimated_delivery_at: lookup.order.estimated_delivery_at,
    delivered_at: lookup.order.delivered_at,
  };
}

export function check_delivery_delay(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { order_id: string }
) {
  const lookup = findAuthorizedOrder(db, ctx, args.order_id);
  if (!lookup.authorized) return lookup;

  const order = lookup.order;
  if (order.status === 'DELIVERED' || order.status === 'CANCELLED' || order.status === 'REFUNDED') {
    return { authorized: true, delayed: false, status: order.status, hours_overdue: 0 };
  }

  const etaMs = order.estimated_delivery_at ? Date.parse(String(order.estimated_delivery_at)) : null;
  const nowMs = Date.now();
  const delayed = etaMs !== null && nowMs > etaMs;
  const hoursOverdue = delayed && etaMs ? Math.round((nowMs - etaMs) / 3600000) : 0;

  return {
    authorized: true,
    order_id: order.id,
    order_number: order.order_number,
    delayed,
    hours_overdue: hoursOverdue,
    estimated_delivery_at: order.estimated_delivery_at,
    carrier: order.carrier,
    tracking_number: order.tracking_number,
  };
}

export function create_order_escalation(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { order_id: string; reason: string }
) {
  const lookup = findAuthorizedOrder(db, ctx, args.order_id);
  if (!lookup.authorized || !lookup.order) return lookup;

  const ticketId = `CMP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const customerId = String(lookup.order.customer_id);
  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO complaints (id, business_id, customer_id, order_id, category, priority, status, description, idempotency_key)
       VALUES (?, ?, ?, ?, 'DELIVERY_ESCALATION', 'HIGH', 'ESCALATED', ?, ?)`
    ).run(
      ticketId,
      ctx.businessId,
      customerId,
      String(lookup.order!.id),
      args.reason,
      ctx.idempotencyKey || null
    );
    audit(db, ctx, 'agent', 'ORDER_ESCALATED', 'order', String(lookup.order!.id), {
      ticketId,
      reason: args.reason,
    });
  });

  return { created: true, escalation_ticket_id: ticketId, order_id: lookup.order.id, status: 'ESCALATED' };
}

// ============================================================================
// C. COMPLAINT AND RETURNS AGENT TOOLS
// ============================================================================

export function get_return_policy(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { product_id?: string }
) {
  const settings = db
    .prepare('SELECT return_window_days, auto_approve_standard_returns, return_policy_summary FROM business_settings WHERE business_id = ?')
    .get(ctx.businessId) as
    | { return_window_days: number; auto_approve_standard_returns: number; return_policy_summary: string }
    | undefined;

  let productWindow: number | null = null;
  let productReturnable = true;
  if (args.product_id) {
    const prod = db
      .prepare('SELECT returnable, return_window_days FROM products WHERE business_id = ? AND id = ?')
      .get(ctx.businessId, args.product_id) as { returnable: number; return_window_days: number } | undefined;
    if (prod) {
      productWindow = prod.return_window_days;
      productReturnable = Boolean(prod.returnable);
    }
  }

  return {
    return_window_days: productWindow ?? settings?.return_window_days ?? 30,
    auto_approve_standard_returns: Boolean(settings?.auto_approve_standard_returns ?? 1),
    product_returnable: productReturnable,
    policy_summary: settings?.return_policy_summary ?? 'Standard 30-day return policy.',
  };
}

export function check_return_eligibility(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { order_id: string }
) {
  const lookup = findAuthorizedOrder(db, ctx, args.order_id);
  if (!lookup.authorized) return { eligible: false, reason: lookup.error };

  const order = lookup.order;
  if (order.status !== 'DELIVERED' && order.status !== 'RETURN_REQUESTED') {
    return {
      eligible: false,
      order_id: order.id,
      order_number: order.order_number,
      reason: `Order status is ${order.status}. Only delivered orders can be returned.`,
      is_exceptional: false,
    };
  }

  const existingReturn = db
    .prepare(
      `SELECT id, status FROM return_requests
       WHERE business_id = ? AND order_id = ? AND status IN ('PENDING_APPROVAL', 'APPROVED', 'PICKUP_SCHEDULED')
       LIMIT 1`
    )
    .get(ctx.businessId, String(order.id)) as { id: string; status: string } | undefined;

  if (existingReturn) {
    return {
      eligible: false,
      duplicate_existing: true,
      existing_return_id: existingReturn.id,
      existing_status: existingReturn.status,
      order_id: order.id,
      order_number: order.order_number,
      reason: `An active return request (${existingReturn.id}) already exists for order ${order.order_number}.`,
    };
  }

  const items = db
    .prepare(
      `SELECT oi.product_id, p.name, p.returnable, p.return_window_days
       FROM order_items oi
       JOIN products p ON p.id = oi.product_id
       WHERE oi.business_id = ? AND oi.order_id = ?`
    )
    .all(ctx.businessId, String(order.id)) as Array<{
    product_id: string;
    name: string;
    returnable: number;
    return_window_days: number;
  }>;

  const nonReturnable = items.find((i) => !i.returnable);
  if (nonReturnable) {
    return {
      eligible: false,
      order_id: order.id,
      reason: `${nonReturnable.name} is marked non-returnable under store policy.`,
      is_exceptional: true,
    };
  }

  const settings = db
    .prepare('SELECT return_window_days FROM business_settings WHERE business_id = ?')
    .get(ctx.businessId) as { return_window_days: number } | undefined;

  const maxWindow = items[0]?.return_window_days ?? settings?.return_window_days ?? 30;
  const deliveredMs = order.delivered_at ? Date.parse(String(order.delivered_at)) : Date.now();
  const daysSinceDelivery = Math.floor((Date.now() - deliveredMs) / 86400000);

  if (daysSinceDelivery > maxWindow) {
    return {
      eligible: false,
      order_id: order.id,
      order_number: order.order_number,
      days_since_delivery: daysSinceDelivery,
      return_window_days: maxWindow,
      is_exceptional: true,
      reason: `Order ${order.order_number} was delivered ${daysSinceDelivery} days ago, which exceeds the ${maxWindow}-day return window.`,
    };
  }

  return {
    eligible: true,
    order_id: order.id,
    order_number: order.order_number,
    days_since_delivery: daysSinceDelivery,
    return_window_days: maxWindow,
    is_exceptional: false,
    items,
    reason: `Order ${order.order_number} is within the ${maxWindow}-day return window (${daysSinceDelivery} days since delivery).`,
  };
}

export function create_complaint(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: {
    customer_id: string;
    order_id?: string | null;
    description: string;
    category?: string;
    priority?: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  }
) {
  if (ctx.customerId && ctx.customerId !== args.customer_id) {
    return { created: false, error: 'Access denied: customer mismatch.' };
  }

  if (ctx.idempotencyKey) {
    const existing = db
      .prepare('SELECT id, status FROM complaints WHERE business_id = ? AND idempotency_key = ?')
      .get(ctx.businessId, ctx.idempotencyKey) as { id: string; status: string } | undefined;
    if (existing) return { created: true, idempotent_replay: true, complaint_id: existing.id, status: existing.status };
  }

  const complaintId = `CMP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO complaints (id, business_id, customer_id, order_id, category, priority, status, description, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, 'OPEN', ?, ?)`
    ).run(
      complaintId,
      ctx.businessId,
      args.customer_id,
      args.order_id ?? null,
      args.category ?? 'PRODUCT_ISSUE',
      args.priority ?? 'MEDIUM',
      args.description,
      ctx.idempotencyKey || null
    );
    audit(db, ctx, 'agent', 'COMPLAINT_CREATED', 'complaint', complaintId, {
      orderId: args.order_id ?? null,
      category: args.category ?? 'PRODUCT_ISSUE',
    });
  });

  return { created: true, complaint_id: complaintId, status: 'OPEN' };
}

export function create_return_request(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { order_id: string; reason: string; product_id?: string; force_exceptional?: boolean }
) {
  const lookup = findAuthorizedOrder(db, ctx, args.order_id);
  if (!lookup.authorized) {
    return { created: false, error: lookup.error };
  }
  const order = lookup.order;

  if (ctx.idempotencyKey) {
    const existingByKey = db
      .prepare('SELECT id, status FROM return_requests WHERE business_id = ? AND idempotency_key = ?')
      .get(ctx.businessId, ctx.idempotencyKey) as { id: string; status: string } | undefined;
    if (existingByKey) {
      return {
        created: true,
        idempotent_replay: true,
        return_id: existingByKey.id,
        order_id: order.id,
        status: existingByKey.status,
      };
    }
  }

  const eligibility = check_return_eligibility(db, ctx, { order_id: String(order.id) });
  if (eligibility.duplicate_existing) {
    return {
      created: false,
      duplicate_detected: true,
      existing_return_id: eligibility.existing_return_id,
      error: eligibility.reason,
    };
  }

  const isExceptional = !eligibility.eligible && Boolean(eligibility.is_exceptional || args.force_exceptional);
  if (!eligibility.eligible && !isExceptional) {
    return {
      created: false,
      eligible: false,
      error: eligibility.reason,
    };
  }

  const perm = ctx.bypassApproval
    ? { allowed: true, requiresApproval: false, riskLevel: 'LOW' as const, reason: 'Owner approved.', actionType: 'CREATE_EXCEPTIONAL_RETURN' }
    : evaluatePermission(db, {
        businessId: ctx.businessId,
        taskId: ctx.taskId,
        customerId: String(order.customer_id),
        actionType: isExceptional ? 'CREATE_EXCEPTIONAL_RETURN' : 'CREATE_STANDARD_RETURN',
        amountCents: Number(order.total_cents),
        title: isExceptional
          ? `Exceptional return request for ${order.order_number}`
          : `Standard return request for ${order.order_number}`,
        payload: {
          order_id: order.id,
          order_number: order.order_number,
          reason: args.reason,
          product_id: args.product_id,
        },
      });

  if (!perm.allowed && perm.requiresApproval) {
    const approval = createApprovalRequest(
      db,
      {
        businessId: ctx.businessId,
        taskId: ctx.taskId,
        customerId: String(order.customer_id),
        actionType: 'CREATE_EXCEPTIONAL_RETURN',
        amountCents: Number(order.total_cents),
        title: `Approve exceptional return for ${order.order_number}`,
        payload: { order_id: order.id, reason: args.reason, product_id: args.product_id },
      },
      perm
    );
    return {
      created: false,
      requires_approval: true,
      approval_id: approval.approvalId,
      reason: perm.reason,
    };
  }

  const firstItem = db
    .prepare('SELECT product_id FROM order_items WHERE business_id = ? AND order_id = ? LIMIT 1')
    .get(ctx.businessId, String(order.id)) as { product_id: string } | undefined;

  const returnId = `RET-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO return_requests (
        id, business_id, customer_id, order_id, product_id, reason, status,
        refund_amount_cents, is_exceptional, idempotency_key
      ) VALUES (?, ?, ?, ?, ?, ?, 'APPROVED', ?, ?, ?)`
    ).run(
      returnId,
      ctx.businessId,
      String(order.customer_id),
      String(order.id),
      args.product_id ?? firstItem?.product_id ?? null,
      args.reason,
      Number(order.total_cents),
      isExceptional ? 1 : 0,
      ctx.idempotencyKey || null
    );

    db.prepare(`UPDATE orders SET status = 'RETURN_REQUESTED', updated_at = datetime('now') WHERE id = ? AND business_id = ?`).run(
      String(order.id),
      ctx.businessId
    );

    audit(db, ctx, 'agent', 'RETURN_REQUEST_CREATED', 'return_request', returnId, {
      orderId: order.id,
      orderNumber: order.order_number,
      isExceptional,
    });
  });

  return {
    created: true,
    return_id: returnId,
    order_id: order.id,
    order_number: order.order_number,
    customer_id: order.customer_id,
    status: 'APPROVED',
    is_exceptional: isExceptional,
  };
}

export function create_support_ticket(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { customer_id: string; priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT'; description?: string }
) {
  return create_complaint(db, ctx, {
    customer_id: args.customer_id,
    priority: args.priority,
    category: 'SUPPORT_TICKET',
    description: args.description || 'Customer support ticket opened by SMARTCARE AI.',
  });
}

export function escalate_complaint(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { ticket_id: string }
) {
  const existing = db
    .prepare('SELECT id, status FROM complaints WHERE business_id = ? AND id = ?')
    .get(ctx.businessId, args.ticket_id) as { id: string; status: string } | undefined;

  if (!existing) {
    return { escalated: false, error: 'Support ticket not found.' };
  }

  withTransaction(db, () => {
    db.prepare(`UPDATE complaints SET status = 'ESCALATED', priority = 'URGENT', updated_at = datetime('now') WHERE id = ? AND business_id = ?`).run(
      args.ticket_id,
      ctx.businessId
    );
    audit(db, ctx, 'agent', 'COMPLAINT_ESCALATED', 'complaint', args.ticket_id, {
      previousStatus: existing.status,
    });
  });

  return { escalated: true, ticket_id: args.ticket_id, status: 'ESCALATED' };
}

export function request_refund(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { order_id: string; amount_cents?: number; reason: string }
) {
  const lookup = findAuthorizedOrder(db, ctx, args.order_id);
  if (!lookup.authorized) return { refunded: false, error: lookup.error };

  const order = lookup.order;
  const amountCents = args.amount_cents ?? Number(order.total_cents);

  const perm = ctx.bypassApproval
    ? { allowed: true, requiresApproval: false, riskLevel: 'HIGH' as const, reason: 'Approved by owner.', actionType: 'REQUEST_REFUND' }
    : evaluatePermission(db, {
        businessId: ctx.businessId,
        taskId: ctx.taskId,
        customerId: String(order.customer_id),
        actionType: 'REQUEST_REFUND',
        amountCents,
        title: `Refund ${formatCents(amountCents)} for ${order.order_number}`,
        payload: { order_id: order.id, order_number: order.order_number, amount_cents: amountCents, reason: args.reason },
      });

  if (!perm.allowed && perm.requiresApproval) {
    const approval = createApprovalRequest(
      db,
      {
        businessId: ctx.businessId,
        taskId: ctx.taskId,
        customerId: String(order.customer_id),
        actionType: 'REQUEST_REFUND',
        amountCents,
        title: `Refund ${formatCents(amountCents)} for ${order.order_number}`,
        payload: { order_id: order.id, order_number: order.order_number, amount_cents: amountCents, reason: args.reason },
      },
      perm
    );
    return {
      refunded: false,
      requires_approval: true,
      approval_id: approval.approvalId,
      amount_formatted: formatCents(amountCents),
      reason: perm.reason,
    };
  }

  withTransaction(db, () => {
    db.prepare(`UPDATE orders SET status = 'REFUNDED', updated_at = datetime('now') WHERE id = ? AND business_id = ?`).run(
      String(order.id),
      ctx.businessId
    );
    audit(db, ctx, 'agent', 'REFUND_EXECUTED', 'order', String(order.id), {
      amountCents,
      reason: args.reason,
    });
  });

  return {
    refunded: true,
    order_id: order.id,
    order_number: order.order_number,
    amount_cents: amountCents,
    amount_formatted: formatCents(amountCents),
    status: 'REFUNDED',
  };
}

// ============================================================================
// D. SALES AGENT TOOLS
// ============================================================================

export function create_lead(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { customer_id: string; interest: string; budget_cents?: number | null }
) {
  const leadId = `LED-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO sales_leads (id, business_id, customer_id, interest, budget_cents, status, idempotency_key)
       VALUES (?, ?, ?, ?, ?, 'NEW', ?)`
    ).run(leadId, ctx.businessId, args.customer_id, args.interest, args.budget_cents ?? null, ctx.idempotencyKey || null);
    audit(db, ctx, 'agent', 'SALES_LEAD_CREATED', 'sales_lead', leadId, {
      interest: args.interest,
      budgetCents: args.budget_cents ?? null,
    });
  });
  return { created: true, lead_id: leadId, status: 'NEW' };
}

export function get_customer_interests(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { customer_id: string }
) {
  const leads = db
    .prepare('SELECT * FROM sales_leads WHERE business_id = ? AND customer_id = ? ORDER BY created_at DESC')
    .all(ctx.businessId, args.customer_id);
  const purchasedCategories = db
    .prepare(
      `SELECT DISTINCT p.category, p.name
       FROM orders o
       JOIN order_items oi ON oi.order_id = o.id
       JOIN products p ON p.id = oi.product_id
       WHERE o.business_id = ? AND o.customer_id = ?`
    )
    .all(ctx.businessId, args.customer_id);
  return { leads, purchased_history: purchasedCategories };
}

export function recommend_products(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { customer_id: string }
) {
  const rows = db
    .prepare(
      `SELECT p.id, p.sku, p.name, p.category, p.color, p.price_cents, (i.quantity_on_hand - i.reserved_quantity) as available
       FROM products p
       JOIN inventory i ON i.product_id = p.id AND i.business_id = p.business_id
       WHERE p.business_id = ? AND (i.quantity_on_hand - i.reserved_quantity) > 0
       ORDER BY available DESC
       LIMIT 3`
    )
    .all(ctx.businessId) as Array<Record<string, unknown>>;

  return {
    customer_id: args.customer_id,
    recommendations: rows.map((r) => ({
      ...r,
      price_formatted: formatCents(Number(r.price_cents)),
    })),
  };
}

export function update_lead_status(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { lead_id: string; status: 'NEW' | 'QUALIFIED' | 'FOLLOW_UP' | 'CONVERTED' | 'CLOSED' }
) {
  const res = db
    .prepare(`UPDATE sales_leads SET status = ?, updated_at = datetime('now') WHERE id = ? AND business_id = ?`)
    .run(args.status, args.lead_id, ctx.businessId);
  return { updated: res.changes > 0, lead_id: args.lead_id, status: args.status };
}

export function schedule_followup(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { lead_id: string; scheduled_for: string; message_preview?: string }
) {
  const lead = db
    .prepare(
      `SELECT l.id, l.customer_id, c.marketing_opt_in, c.preferred_channel
       FROM sales_leads l
       JOIN customers c ON c.id = l.customer_id
       WHERE l.id = ? AND l.business_id = ?`
    )
    .get(args.lead_id, ctx.businessId) as
    | { id: string; customer_id: string; marketing_opt_in: number; preferred_channel: string }
    | undefined;

  if (!lead) return { scheduled: false, error: 'Lead not found.' };
  if (!lead.marketing_opt_in) {
    return {
      scheduled: false,
      blocked_by_consent: true,
      error: 'Customer has not opted into marketing follow-ups.',
    };
  }

  const followupId = `FUP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  db.prepare(
    `INSERT INTO followups (id, business_id, lead_id, customer_id, scheduled_for, channel, status, message_preview)
     VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?)`
  ).run(
    followupId,
    ctx.businessId,
    lead.id,
    lead.customer_id,
    args.scheduled_for,
    lead.preferred_channel,
    args.message_preview || 'Scheduled product follow-up'
  );
  return { scheduled: true, followup_id: followupId, channel: lead.preferred_channel };
}

// ============================================================================
// E. CUSTOMER INTELLIGENCE AGENT TOOLS
// ============================================================================

export function get_customer_profile(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { customer_id: string }
) {
  const customer = db
    .prepare('SELECT id, business_id, name, email, phone, marketing_opt_in, preferred_channel, loyalty_tier, created_at FROM customers WHERE business_id = ? AND id = ?')
    .get(ctx.businessId, args.customer_id);
  if (!customer) return { found: false, error: 'Customer not found.' };
  return { found: true, profile: customer };
}

export function get_customer_interaction_history(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { customer_id: string }
) {
  const messages = db
    .prepare(
      `SELECT m.id, m.sender_type, m.channel, m.body, m.created_at
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       WHERE m.business_id = ? AND c.customer_id = ?
       ORDER BY m.created_at DESC LIMIT 12`
    )
    .all(ctx.businessId, args.customer_id);
  return { count: messages.length, recent_messages: messages };
}

export function analyze_customer_sentiment(
  _db: SmartCareDb,
  _ctx: ToolExecutionContext,
  args: { message: string }
) {
  const lower = (args.message || '').toLowerCase();
  const urgentWords = ['wrong', 'damaged', 'broken', 'refund', 'urgent', 'never arrived', 'late', 'angry', 'terrible', 'cancel'];
  const positiveWords = ['thanks', 'great', 'love', 'awesome', 'interested', 'buy', 'looking for'];
  const urgentHits = urgentWords.filter((w) => lower.includes(w));
  const positiveHits = positiveWords.filter((w) => lower.includes(w));

  let sentiment = 'neutral';
  let urgency: 'LOW' | 'MEDIUM' | 'HIGH' = 'MEDIUM';
  if (urgentHits.length > 0) {
    sentiment = 'frustrated';
    urgency = urgentHits.length >= 2 || lower.includes('refund') || lower.includes('wrong') ? 'HIGH' : 'MEDIUM';
  } else if (positiveHits.length > 0) {
    sentiment = 'positive';
    urgency = 'LOW';
  }

  return {
    estimated_sentiment: sentiment,
    estimated_urgency: urgency,
    note: 'Heuristic estimate only; verify against order/complaint history.',
  };
}

export function identify_unresolved_issues(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { customer_id: string }
) {
  const complaints = db
    .prepare(
      `SELECT id, category, priority, status, description, created_at
       FROM complaints
       WHERE business_id = ? AND customer_id = ? AND status != 'RESOLVED'`
    )
    .all(ctx.businessId, args.customer_id);
  const returns = db
    .prepare(
      `SELECT id, order_id, status, reason, created_at
       FROM return_requests
       WHERE business_id = ? AND customer_id = ? AND status IN ('PENDING_APPROVAL', 'APPROVED', 'PICKUP_SCHEDULED')`
    )
    .all(ctx.businessId, args.customer_id);
  return { open_complaints: complaints, active_returns: returns };
}

// ============================================================================
// F. OPERATIONS AGENT TOOLS
// ============================================================================

export function check_low_stock(db: SmartCareDb, ctx: ToolExecutionContext) {
  const rows = db
    .prepare(
      `SELECT p.id as product_id, p.sku, p.name, i.quantity_on_hand, i.reserved_quantity,
              i.reorder_threshold, i.reorder_quantity, i.unit_cost_cents
       FROM inventory i
       JOIN products p ON p.id = i.product_id
       WHERE i.business_id = ? AND (i.quantity_on_hand - i.reserved_quantity) <= i.reorder_threshold
       ORDER BY (i.quantity_on_hand - i.reserved_quantity) ASC`
    )
    .all(ctx.businessId) as Array<Record<string, unknown>>;

  return {
    count: rows.length,
    low_stock_items: rows.map((r) => ({
      ...r,
      available: Number(r.quantity_on_hand) - Number(r.reserved_quantity),
      estimated_restock_cost_formatted: formatCents(Number(r.reorder_quantity) * Number(r.unit_cost_cents)),
    })),
  };
}

export function get_delayed_orders(db: SmartCareDb, ctx: ToolExecutionContext) {
  const rows = db
    .prepare(
      `SELECT o.id, o.order_number, o.customer_id, c.name as customer_name, o.status, o.carrier,
              o.tracking_number, o.estimated_delivery_at
       FROM orders o
       JOIN customers c ON c.id = o.customer_id
       WHERE o.business_id = ?
         AND o.status IN ('PROCESSING', 'SHIPPED', 'IN_TRANSIT', 'DELAYED')
         AND o.estimated_delivery_at IS NOT NULL
         AND datetime(o.estimated_delivery_at) < datetime('now')`
    )
    .all(ctx.businessId);
  return { count: rows.length, delayed_orders: rows };
}

export function get_unresolved_tickets(db: SmartCareDb, ctx: ToolExecutionContext) {
  const rows = db
    .prepare(
      `SELECT cmp.*, c.name as customer_name
       FROM complaints cmp
       JOIN customers c ON c.id = cmp.customer_id
       WHERE cmp.business_id = ? AND cmp.status != 'RESOLVED'
       ORDER BY cmp.created_at DESC`
    )
    .all(ctx.businessId);
  return { count: rows.length, unresolved_tickets: rows };
}

export function get_due_followups(db: SmartCareDb, ctx: ToolExecutionContext) {
  const rows = db
    .prepare(
      `SELECT f.*, c.name as customer_name
       FROM followups f
       JOIN customers c ON c.id = f.customer_id
       WHERE f.business_id = ? AND f.status = 'PENDING' AND datetime(f.scheduled_for) <= datetime('now')`
    )
    .all(ctx.businessId);
  return { count: rows.length, due_followups: rows };
}

export function analyze_repeated_complaints(db: SmartCareDb, ctx: ToolExecutionContext) {
  const rows = db
    .prepare(
      `SELECT category, COUNT(*) as complaint_count
       FROM complaints
       WHERE business_id = ?
       GROUP BY category
       HAVING COUNT(*) >= 2`
    )
    .all(ctx.businessId);
  return { repeated_categories: rows };
}

export function propose_replenishment(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { product_id: string; quantity?: number }
) {
  const row = db
    .prepare(
      `SELECT p.id, p.name, p.sku, i.quantity_on_hand, i.reorder_threshold, i.reorder_quantity, i.unit_cost_cents
       FROM products p
       JOIN inventory i ON i.product_id = p.id AND i.business_id = p.business_id
       WHERE p.business_id = ? AND p.id = ?`
    )
    .get(ctx.businessId, args.product_id) as Record<string, unknown> | undefined;

  if (!row) return { proposed: false, error: 'Product inventory record not found.' };

  const qty = args.quantity ?? Number(row.reorder_quantity);
  const costCents = qty * Number(row.unit_cost_cents);

  const perm = ctx.bypassApproval
    ? { allowed: true, requiresApproval: false, riskLevel: 'HIGH' as const, reason: 'Owner approved.', actionType: 'INVENTORY_REPLENISHMENT' }
    : evaluatePermission(db, {
        businessId: ctx.businessId,
        taskId: ctx.taskId,
        actionType: 'INVENTORY_REPLENISHMENT',
        amountCents: costCents,
        title: `Purchase order: +${qty} units of ${row.name} (${formatCents(costCents)})`,
        payload: {
          product_id: row.id,
          sku: row.sku,
          product_name: row.name,
          quantity: qty,
          unit_cost_cents: row.unit_cost_cents,
          total_cost_cents: costCents,
        },
      });

  if (!perm.allowed && perm.requiresApproval) {
    const approval = createApprovalRequest(
      db,
      {
        businessId: ctx.businessId,
        taskId: ctx.taskId,
        actionType: 'INVENTORY_REPLENISHMENT',
        amountCents: costCents,
        title: `Replenish ${row.name} (+${qty} units · ${formatCents(costCents)})`,
        payload: {
          product_id: row.id,
          sku: row.sku,
          product_name: row.name,
          quantity: qty,
          total_cost_cents: costCents,
        },
      },
      perm
    );
    return {
      proposed: true,
      requires_approval: true,
      approval_id: approval.approvalId,
      product_name: row.name,
      quantity: qty,
      total_cost_formatted: formatCents(costCents),
    };
  }

  withTransaction(db, () => {
    db.prepare(
      `UPDATE inventory SET quantity_on_hand = quantity_on_hand + ?, updated_at = datetime('now')
       WHERE business_id = ? AND product_id = ?`
    ).run(qty, ctx.businessId, String(row.id));
    audit(db, ctx, 'agent', 'INVENTORY_REPLENISHED', 'inventory', String(row.id), {
      addedQuantity: qty,
      costCents,
    });
  });

  return { proposed: true, executed: true, product_id: row.id, added_quantity: qty };
}

export function generate_daily_report(db: SmartCareDb, ctx: ToolExecutionContext) {
  const lowStock = check_low_stock(db, ctx);
  const delayed = get_delayed_orders(db, ctx);
  const unresolved = get_unresolved_tickets(db, ctx);
  const dueFollowups = get_due_followups(db, ctx);
  const revenueRow = db
    .prepare(`SELECT COALESCE(SUM(total_cents), 0) as total_cents, COUNT(*) as order_count FROM orders WHERE business_id = ? AND status != 'CANCELLED'`)
    .get(ctx.businessId) as { total_cents: number; order_count: number };
  const pendingApprovals = db
    .prepare(`SELECT COUNT(*) as cnt FROM approvals WHERE business_id = ? AND status = 'PENDING'`)
    .get(ctx.businessId) as { cnt: number };

  return {
    generated_at: new Date().toISOString(),
    business_id: ctx.businessId,
    total_orders: revenueRow.order_count,
    gross_order_value_formatted: formatCents(revenueRow.total_cents),
    low_stock_count: lowStock.count,
    delayed_orders_count: delayed.count,
    unresolved_tickets_count: unresolved.count,
    due_followups_count: dueFollowups.count,
    pending_approvals_count: pendingApprovals.cnt,
    low_stock_items: lowStock.low_stock_items,
    delayed_orders: delayed.delayed_orders,
  };
}

export function send_owner_notification(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: { title: string; message: string; severity?: 'INFO' | 'WARNING' | 'CRITICAL' }
) {
  const notifId = `NTF-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  audit(db, ctx, 'agent', 'OWNER_NOTIFICATION_SENT', 'notification', notifId, {
    title: args.title,
    message: args.message,
    severity: args.severity ?? 'INFO',
  });
  return { sent: true, notification_id: notifId, title: args.title };
}

// ============================================================================
// G. VERIFICATION AGENT TOOL
// ============================================================================

export function verify_operation(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  args: {
    record_type: 'return_request' | 'complaint' | 'sales_lead' | 'order_refund' | 'inventory_replenishment' | 'order_purchase';
    record_id: string;
    expected_customer_id?: string;
    expected_order_id?: string;
    action_id?: string;
  }
): VerificationResult {
  const actionId = args.action_id || `ACT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const checks: VerificationChecks = {
    record_exists: false,
    business_matches: false,
    customer_matches: false,
    order_matches: false,
    status_valid: false,
    duplicate_detected: false,
  };

  if (args.record_type === 'return_request') {
    const rec = db
      .prepare('SELECT * FROM return_requests WHERE id = ?')
      .get(args.record_id) as Record<string, unknown> | undefined;

    if (rec) {
      checks.record_exists = true;
      checks.business_matches = rec.business_id === ctx.businessId;
      checks.customer_matches = args.expected_customer_id ? rec.customer_id === args.expected_customer_id : true;
      checks.order_matches = args.expected_order_id ? rec.order_id === args.expected_order_id : true;
      checks.status_valid = ['APPROVED', 'PENDING_APPROVAL', 'PICKUP_SCHEDULED', 'COMPLETED'].includes(String(rec.status));

      const dup = db
        .prepare(
          `SELECT COUNT(*) as cnt FROM return_requests
           WHERE business_id = ? AND order_id = ? AND status IN ('PENDING_APPROVAL', 'APPROVED', 'PICKUP_SCHEDULED')`
        )
        .get(ctx.businessId, String(rec.order_id)) as { cnt: number };
      checks.duplicate_detected = dup.cnt > 1;
    }

    const verified =
      checks.record_exists &&
      checks.business_matches &&
      checks.customer_matches &&
      checks.order_matches &&
      checks.status_valid &&
      !checks.duplicate_detected;

    if (verified) {
      db.prepare(`UPDATE return_requests SET verified_at = datetime('now') WHERE id = ? AND business_id = ?`).run(
        args.record_id,
        ctx.businessId
      );
    }

    audit(db, { ...ctx, actorAgent: 'Verification Agent' }, 'verification_agent', 'VERIFICATION_CHECK', 'return_request', args.record_id, {
      verified,
      checks,
    });

    return {
      verified,
      action_id: actionId,
      record_id: args.record_id,
      record_type: 'return_request',
      checks,
      message: verified
        ? 'Return request independently verified in database.'
        : 'Verification failed: database record mismatch or missing requirement.',
    };
  }

  if (args.record_type === 'complaint') {
    const rec = db.prepare('SELECT * FROM complaints WHERE id = ?').get(args.record_id) as Record<string, unknown> | undefined;
    if (rec) {
      checks.record_exists = true;
      checks.business_matches = rec.business_id === ctx.businessId;
      checks.customer_matches = args.expected_customer_id ? rec.customer_id === args.expected_customer_id : true;
      checks.order_matches = args.expected_order_id ? rec.order_id === args.expected_order_id : true;
      checks.status_valid = ['OPEN', 'IN_PROGRESS', 'ESCALATED', 'RESOLVED'].includes(String(rec.status));
    }
    const verified = checks.record_exists && checks.business_matches && checks.customer_matches && checks.order_matches && checks.status_valid;
    audit(db, { ...ctx, actorAgent: 'Verification Agent' }, 'verification_agent', 'VERIFICATION_CHECK', 'complaint', args.record_id, {
      verified,
      checks,
    });
    return {
      verified,
      action_id: actionId,
      record_id: args.record_id,
      record_type: 'complaint',
      checks,
      message: verified ? 'Support ticket independently verified.' : 'Support ticket verification failed.',
    };
  }

  if (args.record_type === 'sales_lead') {
    const rec = db.prepare('SELECT * FROM sales_leads WHERE id = ?').get(args.record_id) as Record<string, unknown> | undefined;
    if (rec) {
      checks.record_exists = true;
      checks.business_matches = rec.business_id === ctx.businessId;
      checks.customer_matches = args.expected_customer_id ? rec.customer_id === args.expected_customer_id : true;
      checks.order_matches = true;
      checks.status_valid = ['NEW', 'QUALIFIED', 'FOLLOW_UP', 'CONVERTED'].includes(String(rec.status));
    }
    const verified = checks.record_exists && checks.business_matches && checks.customer_matches && checks.status_valid;
    return {
      verified,
      action_id: actionId,
      record_id: args.record_id,
      record_type: 'sales_lead',
      checks,
      message: verified ? 'Sales lead independently verified.' : 'Sales lead verification failed.',
    };
  }

  if (args.record_type === 'order_refund') {
    const rec = db.prepare('SELECT * FROM orders WHERE id = ?').get(args.record_id) as Record<string, unknown> | undefined;
    if (rec) {
      checks.record_exists = true;
      checks.business_matches = rec.business_id === ctx.businessId;
      checks.customer_matches = args.expected_customer_id ? rec.customer_id === args.expected_customer_id : true;
      checks.order_matches = true;
      checks.status_valid = rec.status === 'REFUNDED';
    }
    const verified = checks.record_exists && checks.business_matches && checks.customer_matches && checks.status_valid;
    return {
      verified,
      action_id: actionId,
      record_id: args.record_id,
      record_type: 'order_refund',
      checks,
      message: verified ? 'Refund status independently verified.' : 'Refund verification failed.',
    };
  }

  if (args.record_type === 'order_purchase') {
    const ord = db
      .prepare('SELECT * FROM orders WHERE id = ? AND business_id = ?')
      .get(args.record_id, ctx.businessId) as Record<string, unknown> | undefined;
    const itemCount = db
      .prepare('SELECT COUNT(*) as cnt FROM order_items WHERE order_id = ? AND business_id = ?')
      .get(args.record_id, ctx.businessId) as { cnt: number };

    if (ord) {
      checks.record_exists = itemCount.cnt > 0;
      checks.business_matches = ord.business_id === ctx.businessId;
      checks.customer_matches = args.expected_customer_id ? ord.customer_id === args.expected_customer_id : true;
      checks.order_matches = true;
      checks.status_valid = ord.status === 'PROCESSING' && Number(ord.total_cents) > 0;
    }

    const verified =
      checks.record_exists &&
      checks.business_matches &&
      checks.customer_matches &&
      checks.status_valid;

    audit(db, { ...ctx, actorAgent: 'Verification Agent' }, 'verification_agent', 'VERIFICATION_CHECK', 'order', args.record_id, {
      verified,
      checks,
    });

    return {
      verified,
      action_id: actionId,
      record_id: args.record_id,
      record_type: 'order_purchase',
      checks,
      message: verified
        ? `Order ${String(ord?.order_number ?? args.record_id)} independently verified in database.`
        : 'Order purchase verification failed.',
    };
  }

  // inventory_replenishment
  const inv = db
    .prepare('SELECT * FROM inventory WHERE business_id = ? AND product_id = ?')
    .get(ctx.businessId, args.record_id) as Record<string, unknown> | undefined;
  if (inv) {
    checks.record_exists = true;
    checks.business_matches = inv.business_id === ctx.businessId;
    checks.customer_matches = true;
    checks.order_matches = true;
    checks.status_valid = Number(inv.quantity_on_hand) > Number(inv.reorder_threshold);
  }
  const verified = checks.record_exists && checks.business_matches && checks.status_valid;
  return {
    verified,
    action_id: actionId,
    record_id: args.record_id,
    record_type: 'inventory_replenishment',
    checks,
    message: verified ? 'Replenished inventory level verified above threshold.' : 'Inventory verification failed.',
  };
}
