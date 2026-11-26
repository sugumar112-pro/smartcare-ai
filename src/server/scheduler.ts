import crypto from 'node:crypto';
import type { SmartCareDb } from './db.ts';
import * as tools from './tools.ts';
import type { ExecutionPlanStep, ToolExecutionContext } from './types.ts';

export function runProactiveOperationsScan(db: SmartCareDb, businessId = 'biz_vesper') {
  const taskId = `TSK-OPS-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const ctx: ToolExecutionContext = {
    businessId,
    taskId,
    actorAgent: 'Operations Agent',
  };

  const lowStock = tools.check_low_stock(db, ctx);
  const delayedOrders = tools.get_delayed_orders(db, ctx);
  const unresolvedTickets = tools.get_unresolved_tickets(db, ctx);
  const dueFollowups = tools.get_due_followups(db, ctx);
  const repeatedComplaints = tools.analyze_repeated_complaints(db, ctx);
  const dailyReport = tools.generate_daily_report(db, ctx);

  const planSteps: ExecutionPlanStep[] = [
    {
      stepNumber: 1,
      agent: 'Operations Agent',
      toolName: 'check_low_stock',
      description: 'Scan inventory levels against configured reorder thresholds',
      status: 'COMPLETED',
      resultSummary: `${lowStock.count} item(s) at or below reorder threshold`,
    },
    {
      stepNumber: 2,
      agent: 'Operations Agent',
      toolName: 'get_delayed_orders',
      description: 'Identify active shipments past estimated delivery SLA',
      status: 'COMPLETED',
      resultSummary: `${delayedOrders.count} delayed order(s) detected`,
    },
    {
      stepNumber: 3,
      agent: 'Operations Agent',
      toolName: 'get_due_followups',
      description: 'Check overdue customer sales follow-ups',
      status: 'COMPLETED',
      resultSummary: `${dueFollowups.count} overdue follow-up(s)`,
    },
  ];

  const createdApprovals: Array<Record<string, unknown>> = [];
  let stepNum = 4;

  // Persist task first so foreign keys on approvals / actions succeed cleanly
  db.prepare(
    `INSERT INTO agent_tasks (
      id, business_id, source_channel, objective, intent, urgency, status,
      execution_plan_json, assigned_agents_json, approval_state, verification_state
    ) VALUES (?, ?, 'scheduler', ?, 'PROACTIVE_OPERATIONS_SCAN', ?, 'EXECUTING', ?, ?, 'NONE', 'SKIPPED')`
  ).run(
    taskId,
    businessId,
    'Proactive operational health monitoring (inventory, delivery SLA, tickets, follow-ups)',
    lowStock.count > 0 || delayedOrders.count > 0 ? 'HIGH' : 'LOW',
    JSON.stringify(planSteps),
    JSON.stringify(['Operations Agent', 'Manager Agent'])
  );

  // Propose replenishment purchase order for low-stock items (requires owner approval!)
  for (const item of lowStock.low_stock_items as Array<Record<string, unknown>>) {
    const productId = String(item.product_id);
    const alreadyPending = db
      .prepare(
        `SELECT id FROM approvals
         WHERE business_id = ? AND action_type = 'INVENTORY_REPLENISHMENT' AND status = 'PENDING'
           AND proposed_payload_json LIKE ?`
      )
      .get(businessId, `%${productId}%`) as { id: string } | undefined;

    if (!alreadyPending) {
      const proposal = tools.propose_replenishment(db, ctx, { product_id: productId });
      createdApprovals.push(proposal);
      planSteps.push({
        stepNumber: stepNum++,
        agent: 'Operations Agent',
        toolName: 'propose_replenishment',
        description: `Propose replenishment PO for ${String(item.name)} (available: ${String(item.available)})`,
        status: 'AWAITING_APPROVAL',
        resultSummary: `Approval ${String(proposal.approval_id)} pending owner sign-off`,
      });
    }
  }

  if (lowStock.count > 0 || delayedOrders.count > 0) {
    tools.send_owner_notification(db, ctx, {
      title: `Operations Brief: ${lowStock.count} low-stock, ${delayedOrders.count} delayed shipments`,
      message: `Detected ${lowStock.count} SKU(s) below reorder threshold and ${delayedOrders.count} delayed shipment(s). Review Approval Center for replenishment actions.`,
      severity: lowStock.count > 0 ? 'WARNING' : 'INFO',
    });
  }

  const finalStatus = createdApprovals.length > 0 ? 'AWAITING_APPROVAL' : 'COMPLETED';
  const summary = `Operations scan finished: ${lowStock.count} low-stock SKU(s), ${delayedOrders.count} delayed order(s), ${unresolvedTickets.count} open ticket(s), ${dueFollowups.count} overdue follow-up(s).`;

  db.prepare(
    `UPDATE agent_tasks
     SET status = ?, approval_state = ?, execution_plan_json = ?, final_result = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    finalStatus,
    createdApprovals.length > 0 ? 'PENDING' : 'NONE',
    JSON.stringify(planSteps),
    summary,
    taskId
  );

  return {
    task_id: taskId,
    status: finalStatus,
    low_stock: lowStock,
    delayed_orders: delayedOrders,
    unresolved_tickets: unresolvedTickets,
    due_followups: dueFollowups,
    repeated_complaints: repeatedComplaints,
    daily_report: dailyReport,
    created_approvals: createdApprovals,
  };
}

let schedulerHandle: NodeJS.Timeout | null = null;

export function startOperationsScheduler(db: SmartCareDb, intervalMs = 5 * 60 * 1000): void {
  if (schedulerHandle) return;
  // Run initial baseline scan if no proactive task exists yet
  const existing = db
    .prepare(`SELECT COUNT(*) as cnt FROM agent_tasks WHERE business_id = 'biz_vesper' AND source_channel = 'scheduler'`)
    .get() as { cnt: number };
  if (existing.cnt === 0) {
    runProactiveOperationsScan(db, 'biz_vesper');
  }
  schedulerHandle = setInterval(() => {
    try {
      runProactiveOperationsScan(db, 'biz_vesper');
    } catch (err) {
      console.error('Operations scheduler scan error:', err);
    }
  }, intervalMs);
}

export function stopOperationsScheduler(): void {
  if (schedulerHandle) {
    clearInterval(schedulerHandle);
    schedulerHandle = null;
  }
}
