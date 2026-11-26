import crypto from 'node:crypto';
import type { SmartCareDb } from './db.ts';
import type { PermissionEvaluation } from './types.ts';

export interface ProposedActionInput {
  businessId: string;
  taskId: string;
  customerId?: string | null;
  actionType:
    | 'SEARCH_PRODUCTS'
    | 'CHECK_STOCK'
    | 'READ_ORDERS'
    | 'CREATE_COMPLAINT'
    | 'CREATE_SUPPORT_TICKET'
    | 'CREATE_LEAD'
    | 'SCHEDULE_FOLLOWUP'
    | 'CREATE_STANDARD_RETURN'
    | 'CREATE_EXCEPTIONAL_RETURN'
    | 'REQUEST_REFUND'
    | 'CANCEL_ORDER'
    | 'PRICE_MODIFICATION'
    | 'INVENTORY_REPLENISHMENT'
    | 'ESCALATE_ORDER'
    | 'ESCALATE_COMPLAINT';
  amountCents?: number;
  title: string;
  payload: Record<string, unknown>;
}

const AUTOMATIC_LOW_RISK_ACTIONS = new Set([
  'SEARCH_PRODUCTS',
  'CHECK_STOCK',
  'READ_ORDERS',
  'CREATE_COMPLAINT',
  'CREATE_SUPPORT_TICKET',
  'CREATE_LEAD',
  'SCHEDULE_FOLLOWUP',
  'ESCALATE_ORDER',
  'ESCALATE_COMPLAINT',
]);

export function evaluatePermission(
  db: SmartCareDb,
  input: ProposedActionInput
): PermissionEvaluation {
  const settings = db
    .prepare(
      `SELECT return_window_days, auto_approve_standard_returns, auto_approve_refund_limit_cents
       FROM business_settings WHERE business_id = ?`
    )
    .get(input.businessId) as
    | {
        return_window_days: number;
        auto_approve_standard_returns: number;
        auto_approve_refund_limit_cents: number;
      }
    | undefined;

  if (AUTOMATIC_LOW_RISK_ACTIONS.has(input.actionType)) {
    return {
      allowed: true,
      requiresApproval: false,
      riskLevel: 'LOW',
      reason: `Action ${input.actionType} is pre-authorized under routine operations policy.`,
      actionType: input.actionType,
    };
  }

  if (input.actionType === 'CREATE_STANDARD_RETURN') {
    if (settings?.auto_approve_standard_returns === 1) {
      return {
        allowed: true,
        requiresApproval: false,
        riskLevel: 'LOW',
        reason: 'Standard return satisfies configured 30-day return policy and auto-approval rules.',
        actionType: input.actionType,
      };
    }
    return {
      allowed: false,
      requiresApproval: true,
      riskLevel: 'MEDIUM',
      reason: 'Business settings require owner approval for all return requests.',
      actionType: input.actionType,
    };
  }

  if (input.actionType === 'CREATE_EXCEPTIONAL_RETURN') {
    return {
      allowed: false,
      requiresApproval: true,
      riskLevel: 'HIGH',
      reason: 'Exceptional return outside standard policy window requires owner authorization.',
      actionType: input.actionType,
    };
  }

  if (input.actionType === 'REQUEST_REFUND') {
    const limit = settings?.auto_approve_refund_limit_cents ?? 0;
    const amount = input.amountCents ?? 0;
    if (limit > 0 && amount <= limit) {
      return {
        allowed: true,
        requiresApproval: false,
        riskLevel: 'MEDIUM',
        reason: `Refund ($${(amount / 100).toFixed(2)}) is within configured auto-approval threshold.`,
        actionType: input.actionType,
      };
    }
    return {
      allowed: false,
      requiresApproval: true,
      riskLevel: 'HIGH',
      reason: 'Direct monetary refunds require explicit business owner approval.',
      actionType: input.actionType,
    };
  }

  if (
    input.actionType === 'INVENTORY_REPLENISHMENT' ||
    input.actionType === 'CANCEL_ORDER' ||
    input.actionType === 'PRICE_MODIFICATION'
  ) {
    return {
      allowed: false,
      requiresApproval: true,
      riskLevel: 'HIGH',
      reason: `${input.actionType} carries financial or operational commitment and requires owner approval.`,
      actionType: input.actionType,
    };
  }

  return {
    allowed: false,
    requiresApproval: true,
    riskLevel: 'HIGH',
    reason: 'Unrecognized high-impact action blocked by default-deny permission policy.',
    actionType: input.actionType,
  };
}

export function createApprovalRequest(
  db: SmartCareDb,
  input: ProposedActionInput,
  evaluation: PermissionEvaluation
): { approvalId: string; status: 'PENDING' } {
  const existing = db
    .prepare(
      `SELECT id FROM approvals
       WHERE business_id = ? AND task_id = ? AND action_type = ? AND status = 'PENDING'
       LIMIT 1`
    )
    .get(input.businessId, input.taskId, input.actionType) as { id: string } | undefined;

  if (existing) {
    return { approvalId: existing.id, status: 'PENDING' };
  }

  const approvalId = `APR-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  db.prepare(
    `INSERT INTO approvals (
      id, business_id, task_id, customer_id, action_type, risk_level,
      title, reason, proposed_payload_json, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`
  ).run(
    approvalId,
    input.businessId,
    input.taskId,
    input.customerId ?? null,
    input.actionType,
    evaluation.riskLevel,
    input.title,
    evaluation.reason,
    JSON.stringify(input.payload)
  );

  db.prepare(
    `INSERT INTO audit_logs (id, business_id, task_id, actor_type, actor_id, event_type, entity_type, entity_id, details_json)
     VALUES (?, ?, ?, 'permission_engine', 'permission_engine', 'APPROVAL_REQUESTED', 'approval', ?, ?)`
  ).run(
    `AUD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    input.businessId,
    input.taskId,
    approvalId,
    JSON.stringify({
      actionType: input.actionType,
      riskLevel: evaluation.riskLevel,
      reason: evaluation.reason,
    })
  );

  return { approvalId, status: 'PENDING' };
}
