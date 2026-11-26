export type ChannelType = 'website' | 'whatsapp' | 'owner_dashboard' | 'scheduler';

export type TaskStatus =
  | 'OBSERVING'
  | 'PLANNING'
  | 'EXECUTING'
  | 'VERIFYING'
  | 'AWAITING_APPROVAL'
  | 'COMPLETED'
  | 'ESCALATED'
  | 'FAILED'
  | 'REJECTED';

export type AgentName =
  | 'Manager Agent'
  | 'Product Agent'
  | 'Order Management Agent'
  | 'Complaint and Returns Agent'
  | 'Sales Agent'
  | 'Customer Intelligence Agent'
  | 'Operations Agent'
  | 'Verification Agent';

export interface NormalizedEvent {
  eventId: string;
  businessId: string;
  channel: ChannelType;
  externalMessageId?: string;
  customerId?: string;
  channelIdentifier?: string;
  customerName?: string;
  messageText: string;
  receivedAt: string;
  metadata?: Record<string, unknown>;
}

export interface ExecutionPlanStep {
  stepNumber: number;
  agent: AgentName;
  toolName: string;
  description: string;
  dependsOn?: number[];
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'AWAITING_APPROVAL' | 'FAILED' | 'SKIPPED';
  resultSummary?: string;
}

export interface VerificationChecks {
  record_exists: boolean;
  business_matches: boolean;
  customer_matches: boolean;
  order_matches: boolean;
  status_valid: boolean;
  duplicate_detected: boolean;
}

export interface VerificationResult {
  verified: boolean;
  action_id: string;
  record_id: string;
  record_type: string;
  checks: VerificationChecks;
  message: string;
}

export interface PermissionEvaluation {
  allowed: boolean;
  requiresApproval: boolean;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  reason: string;
  actionType: string;
}

export interface ToolExecutionContext {
  businessId: string;
  customerId?: string | null;
  taskId: string;
  actorAgent: AgentName;
  idempotencyKey?: string;
  bypassApproval?: boolean;
}
