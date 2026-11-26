import crypto from 'node:crypto';
import { GoogleGenAI, Type, type Content, type FunctionDeclaration } from '@google/genai';
import { withTransaction, type SmartCareDb } from './db.ts';
import * as tools from './tools.ts';
import type { AgentName, ExecutionPlanStep, NormalizedEvent, ToolExecutionContext, VerificationResult } from './types.ts';

let cachedAiClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY' || apiKey.trim() === '') {
    throw new Error('GEMINI_API_KEY is not configured. Please add your Gemini API key in Settings > Secrets.');
  }
  if (!cachedAiClient) {
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAiClient;
}

const TOOL_AGENT_MAP: Record<string, AgentName> = {
  search_products: 'Product Agent',
  get_product_details: 'Product Agent',
  check_stock: 'Product Agent',
  compare_products: 'Product Agent',
  find_alternatives: 'Product Agent',
  get_customer_orders: 'Order Management Agent',
  get_order_details: 'Order Management Agent',
  get_order_status: 'Order Management Agent',
  get_tracking_information: 'Order Management Agent',
  check_delivery_delay: 'Order Management Agent',
  create_order_escalation: 'Order Management Agent',
  create_complaint: 'Complaint and Returns Agent',
  get_return_policy: 'Complaint and Returns Agent',
  check_return_eligibility: 'Complaint and Returns Agent',
  create_return_request: 'Complaint and Returns Agent',
  create_support_ticket: 'Complaint and Returns Agent',
  escalate_complaint: 'Complaint and Returns Agent',
  request_refund: 'Complaint and Returns Agent',
  create_lead: 'Sales Agent',
  get_customer_interests: 'Sales Agent',
  recommend_products: 'Sales Agent',
  update_lead_status: 'Sales Agent',
  schedule_followup: 'Sales Agent',
  get_customer_profile: 'Customer Intelligence Agent',
  get_customer_interaction_history: 'Customer Intelligence Agent',
  analyze_customer_sentiment: 'Customer Intelligence Agent',
  identify_unresolved_issues: 'Customer Intelligence Agent',
  verify_operation: 'Verification Agent',
};

const GEMINI_TOOLS: FunctionDeclaration[] = [
  {
    name: 'search_products',
    description:
      'Search the business product catalog using structured attributes extracted from natural language or voice shopping queries. Always returns live database prices, sizes, images, and stock status.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Optional free-text search keywords.' },
        category: { type: Type.STRING, description: 'Normalized clothing category such as shirt, pants, trousers, jeans, jacket, sweater.' },
        color: { type: Type.STRING, description: 'Color filter such as black, blue, white, charcoal, indigo, oat.' },
        size: { type: Type.STRING, description: 'Size filter such as S, M, L, XL, 30, 32, 34.' },
        gender: { type: Type.STRING, description: 'Target audience if specified, such as Men, Women, or Unisex.' },
        max_price: { type: Type.NUMBER, description: 'Maximum price in major currency units (e.g. 100 or 800).' },
        min_price: { type: Type.NUMBER, description: 'Minimum price in major currency units.' },
        style: { type: Type.STRING, description: 'Style filter such as casual, formal, smart casual.' },
        in_stock_only: { type: Type.BOOLEAN, description: 'Set true if customer specifically asks for available or in-stock items.' },
      },
    },
  },
  {
    name: 'get_product_details',
    description: 'Get full product details, price, sizes, and return window for a product ID or SKU.',
    parameters: {
      type: Type.OBJECT,
      properties: { product_id: { type: Type.STRING } },
      required: ['product_id'],
    },
  },
  {
    name: 'check_stock',
    description: 'Check live inventory availability for a product by ID, name, or SKU.',
    parameters: {
      type: Type.OBJECT,
      properties: { product_id: { type: Type.STRING } },
      required: ['product_id'],
    },
  },
  {
    name: 'find_alternatives',
    description: 'Find in-stock alternative products when a requested item is out of stock or no exact match exists.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        product_id: { type: Type.STRING },
        category: { type: Type.STRING },
      },
    },
  },
  {
    name: 'get_customer_orders',
    description: 'Retrieve all orders belonging to the authenticated customer.',
    parameters: {
      type: Type.OBJECT,
      properties: { customer_id: { type: Type.STRING } },
      required: ['customer_id'],
    },
  },
  {
    name: 'get_order_details',
    description: 'Retrieve full order details and line items for a specific order ID or order number (e.g. ORD-8841).',
    parameters: {
      type: Type.OBJECT,
      properties: { order_id: { type: Type.STRING } },
      required: ['order_id'],
    },
  },
  {
    name: 'get_tracking_information',
    description: 'Retrieve carrier and tracking number for an authorized order.',
    parameters: {
      type: Type.OBJECT,
      properties: { order_id: { type: Type.STRING } },
      required: ['order_id'],
    },
  },
  {
    name: 'check_delivery_delay',
    description: 'Check whether an order shipment is past its estimated delivery timestamp.',
    parameters: {
      type: Type.OBJECT,
      properties: { order_id: { type: Type.STRING } },
      required: ['order_id'],
    },
  },
  {
    name: 'create_order_escalation',
    description: 'Create an escalation ticket for a delayed or problematic delivery.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        order_id: { type: Type.STRING },
        reason: { type: Type.STRING },
      },
      required: ['order_id', 'reason'],
    },
  },
  {
    name: 'get_return_policy',
    description: 'Retrieve business return policy and product return window rules.',
    parameters: {
      type: Type.OBJECT,
      properties: { product_id: { type: Type.STRING } },
    },
  },
  {
    name: 'check_return_eligibility',
    description: 'Check whether a specific order is eligible for return based on delivery date, item rules, and existing returns.',
    parameters: {
      type: Type.OBJECT,
      properties: { order_id: { type: Type.STRING } },
      required: ['order_id'],
    },
  },
  {
    name: 'create_return_request',
    description: 'Create a return request for an eligible order (or trigger owner approval if outside standard window).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        order_id: { type: Type.STRING },
        reason: { type: Type.STRING },
        product_id: { type: Type.STRING },
        force_exceptional: { type: Type.BOOLEAN, description: 'Set true if customer explicitly requests an exception outside the return window.' },
      },
      required: ['order_id', 'reason'],
    },
  },
  {
    name: 'create_complaint',
    description: 'Register a customer complaint or product issue ticket.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        customer_id: { type: Type.STRING },
        order_id: { type: Type.STRING },
        description: { type: Type.STRING },
        category: { type: Type.STRING },
        priority: { type: Type.STRING },
      },
      required: ['customer_id', 'description'],
    },
  },
  {
    name: 'request_refund',
    description: 'Initiate a direct monetary refund request for an order. Always evaluated by the Permission Engine (requires owner approval).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        order_id: { type: Type.STRING },
        reason: { type: Type.STRING },
        amount_cents: { type: Type.INTEGER },
      },
      required: ['order_id', 'reason'],
    },
  },
  {
    name: 'create_lead',
    description: 'Record a legitimate sales lead when a customer expresses buying intent.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        customer_id: { type: Type.STRING },
        interest: { type: Type.STRING },
        budget_cents: { type: Type.INTEGER },
      },
      required: ['customer_id', 'interest'],
    },
  },
  {
    name: 'recommend_products',
    description: 'Recommend in-stock products for a customer.',
    parameters: {
      type: Type.OBJECT,
      properties: { customer_id: { type: Type.STRING } },
      required: ['customer_id'],
    },
  },
  {
    name: 'verify_operation',
    description: 'Independently verify a newly created database record (return_request, complaint, sales_lead, order_refund) before confirming to the customer.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        record_type: { type: Type.STRING },
        record_id: { type: Type.STRING },
        expected_customer_id: { type: Type.STRING },
        expected_order_id: { type: Type.STRING },
      },
      required: ['record_type', 'record_id'],
    },
  },
];

export type DeterministicToolCall = { name: string; args: Record<string, unknown> };
export type PlannerOverride = (params: {
  event: NormalizedEvent;
  customerId: string;
  history: Array<{ role: string; text: string }>;
}) => Promise<{
  intent: string;
  objective: string;
  urgency: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  toolCalls: DeterministicToolCall[];
  composeReply: (executed: Array<{ name: string; args: Record<string, unknown>; output: Record<string, unknown> }>) => string;
}>;

function dispatchTool(
  db: SmartCareDb,
  ctx: ToolExecutionContext,
  toolName: string,
  args: Record<string, unknown>
): Record<string, unknown> {
  switch (toolName) {
    case 'search_products':
      return tools.search_products(
        db,
        ctx,
        args as {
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
      );
    case 'get_product_details':
      return tools.get_product_details(db, ctx, args as { product_id: string });
    case 'check_stock':
      return tools.check_stock(db, ctx, args as { product_id: string });
    case 'compare_products':
      return tools.compare_products(db, ctx, args as { product_ids: string[] });
    case 'find_alternatives':
      return tools.find_alternatives(db, ctx, args as { product_id?: string; category?: string });
    case 'get_customer_orders':
      return tools.get_customer_orders(db, ctx, args as { customer_id: string });
    case 'get_order_details':
      return tools.get_order_details(db, ctx, args as { order_id: string });
    case 'get_order_status':
      return tools.get_order_status(db, ctx, args as { order_id: string });
    case 'get_tracking_information':
      return tools.get_tracking_information(db, ctx, args as { order_id: string });
    case 'check_delivery_delay':
      return tools.check_delivery_delay(db, ctx, args as { order_id: string });
    case 'create_order_escalation':
      return tools.create_order_escalation(db, ctx, args as { order_id: string; reason: string });
    case 'get_return_policy':
      return tools.get_return_policy(db, ctx, args as { product_id?: string });
    case 'check_return_eligibility':
      return tools.check_return_eligibility(db, ctx, args as { order_id: string });
    case 'create_return_request':
      return tools.create_return_request(db, ctx, args as { order_id: string; reason: string; product_id?: string; force_exceptional?: boolean });
    case 'create_complaint':
      return tools.create_complaint(db, ctx, args as { customer_id: string; order_id?: string; description: string; category?: string; priority?: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT' });
    case 'create_support_ticket':
      return tools.create_support_ticket(db, ctx, args as { customer_id: string; priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT'; description?: string });
    case 'escalate_complaint':
      return tools.escalate_complaint(db, ctx, args as { ticket_id: string });
    case 'request_refund':
      return tools.request_refund(db, ctx, args as { order_id: string; amount_cents?: number; reason: string });
    case 'create_lead':
      return tools.create_lead(db, ctx, args as { customer_id: string; interest: string; budget_cents?: number });
    case 'get_customer_interests':
      return tools.get_customer_interests(db, ctx, args as { customer_id: string });
    case 'recommend_products':
      return tools.recommend_products(db, ctx, args as { customer_id: string });
    case 'update_lead_status':
      return tools.update_lead_status(db, ctx, args as { lead_id: string; status: 'NEW' | 'QUALIFIED' | 'FOLLOW_UP' | 'CONVERTED' | 'CLOSED' });
    case 'schedule_followup':
      return tools.schedule_followup(db, ctx, args as { lead_id: string; scheduled_for: string; message_preview?: string });
    case 'get_customer_profile':
      return tools.get_customer_profile(db, ctx, args as { customer_id: string });
    case 'get_customer_interaction_history':
      return tools.get_customer_interaction_history(db, ctx, args as { customer_id: string });
    case 'analyze_customer_sentiment':
      return tools.analyze_customer_sentiment(db, ctx, args as { message: string });
    case 'identify_unresolved_issues':
      return tools.identify_unresolved_issues(db, ctx, args as { customer_id: string });
    case 'verify_operation':
      return tools.verify_operation(
        db,
        ctx,
        args as {
          record_type: 'return_request' | 'complaint' | 'sales_lead' | 'order_refund' | 'inventory_replenishment' | 'order_purchase';
          record_id: string;
          expected_customer_id?: string;
          expected_order_id?: string;
        }
      ) as unknown as Record<string, unknown>;
    default:
      return { error: `Unknown tool: ${toolName}` };
  }
}

export function resolveCustomerFromEvent(db: SmartCareDb, event: NormalizedEvent): { id: string; name: string; email: string } | null {
  if (event.customerId) {
    const byId = db
      .prepare('SELECT id, name, email FROM customers WHERE business_id = ? AND id = ?')
      .get(event.businessId, event.customerId) as { id: string; name: string; email: string } | undefined;
    if (byId) return byId;
  }

  if (event.channelIdentifier && (event.channel === 'website' || event.channel === 'whatsapp')) {
    const identity = db
      .prepare(
        `SELECT c.id, c.name, c.email
         FROM customer_channel_identities ci
         JOIN customers c ON c.id = ci.customer_id
         WHERE ci.business_id = ? AND ci.channel = ? AND ci.channel_identifier = ? AND ci.verified = 1
         LIMIT 1`
      )
      .get(event.businessId, event.channel, event.channelIdentifier) as
      | { id: string; name: string; email: string }
      | undefined;
    if (identity) return identity;
  }

  return null;
}

export async function runManagerWorkflow(
  db: SmartCareDb,
  event: NormalizedEvent,
  options?: { plannerOverride?: PlannerOverride }
) {
  // 1. Deduplicate incoming external message IDs (idempotent ingestion)
  if (event.externalMessageId) {
    const duplicateMsg = db
      .prepare('SELECT id, task_id, body FROM messages WHERE business_id = ? AND external_message_id = ?')
      .get(event.businessId, event.externalMessageId) as { id: string; task_id: string | null; body: string } | undefined;
    if (duplicateMsg) {
      const existingTask = duplicateMsg.task_id
        ? db.prepare('SELECT * FROM agent_tasks WHERE id = ?').get(duplicateMsg.task_id)
        : null;
      return {
        duplicate: true,
        message_id: duplicateMsg.id,
        task: existingTask,
        reply: 'Duplicate event ignored cleanly.',
      };
    }
  }

  const customer = resolveCustomerFromEvent(db, event);
  if (!customer) {
    throw new Error('Customer identity could not be verified for this channel.');
  }

  // Ensure conversation exists
  let conversation = db
    .prepare(
      `SELECT id FROM conversations WHERE business_id = ? AND customer_id = ? AND channel = ? ORDER BY created_at DESC LIMIT 1`
    )
    .get(event.businessId, customer.id, event.channel === 'scheduler' ? 'owner_dashboard' : event.channel) as
    | { id: string }
    | undefined;

  if (!conversation) {
    const convId = `CONV-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    db.prepare(
      `INSERT INTO conversations (id, business_id, customer_id, channel, status) VALUES (?, ?, ?, ?, 'OPEN')`
    ).run(convId, event.businessId, customer.id, event.channel === 'scheduler' ? 'owner_dashboard' : event.channel);
    conversation = { id: convId };
  }

  const taskId = `TSK-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const inboundMsgId = `MSG-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  // Persist inbound message + initial task
  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO messages (id, business_id, conversation_id, customer_id, sender_type, channel, external_message_id, body, task_id)
       VALUES (?, ?, ?, ?, 'customer', ?, ?, ?, ?)`
    ).run(
      inboundMsgId,
      event.businessId,
      conversation!.id,
      customer.id,
      event.channel,
      event.externalMessageId || null,
      event.messageText,
      taskId
    );

    db.prepare(
      `INSERT INTO agent_tasks (
        id, business_id, customer_id, conversation_id, source_channel, objective, intent, urgency, status
      ) VALUES (?, ?, ?, ?, ?, ?, 'ANALYZING', 'MEDIUM', 'OBSERVING')`
    ).run(taskId, event.businessId, customer.id, conversation!.id, event.channel, event.messageText);
  });

  // Step 2: Customer Intelligence pre-check
  const baseCtx: ToolExecutionContext = {
    businessId: event.businessId,
    customerId: customer.id,
    taskId,
    actorAgent: 'Customer Intelligence Agent',
  };
  const sentiment = tools.analyze_customer_sentiment(db, baseCtx, { message: event.messageText });
  const profile = tools.get_customer_profile(db, baseCtx, { customer_id: customer.id });
  const unresolved = tools.identify_unresolved_issues(db, baseCtx, { customer_id: customer.id });
  const businessSettings = tools.get_return_policy(db, baseCtx, {});

  db.prepare(`UPDATE conversations SET last_sentiment = ?, updated_at = datetime('now') WHERE id = ?`).run(
    sentiment.estimated_sentiment,
    conversation.id
  );

  const planSteps: ExecutionPlanStep[] = [
    {
      stepNumber: 1,
      agent: 'Customer Intelligence Agent',
      toolName: 'analyze_customer_sentiment',
      description: 'Assess customer profile, sentiment, and open issues',
      status: 'COMPLETED',
      resultSummary: `Sentiment: ${sentiment.estimated_sentiment}, Urgency: ${sentiment.estimated_urgency}`,
    },
  ];
  const assignedAgents = new Set<AgentName>(['Manager Agent', 'Customer Intelligence Agent']);
  const actionHistory: Array<Record<string, unknown>> = [];
  let approvalState: 'NONE' | 'PENDING' = 'NONE';
  let verificationState: 'PENDING' | 'VERIFIED' | 'FAILED' | 'SKIPPED' = 'SKIPPED';
  let verificationResult: VerificationResult | null = null;
  let pendingApprovalPayload: Record<string, unknown> | null = null;
  let finalReply = '';
  let detectedIntent = 'CUSTOMER_SUPPORT';
  let finalStatus: 'COMPLETED' | 'AWAITING_APPROVAL' | 'ESCALATED' | 'FAILED' = 'COMPLETED';
  const displayedProductsMap = new Map<string, Record<string, unknown>>();
  const alternativeProductsMap = new Map<string, Record<string, unknown>>();
  let searchFiltersApplied: Record<string, unknown> | null = null;

  const collectProductsFromTool = (toolName: string, output: Record<string, unknown>) => {
    if (toolName === 'search_products') {
      if (output.filters_applied && typeof output.filters_applied === 'object') {
        searchFiltersApplied = output.filters_applied as Record<string, unknown>;
      }
      if (Array.isArray(output.products)) {
        for (const p of output.products as Array<Record<string, unknown>>) {
          if (p.id) displayedProductsMap.set(String(p.id), p);
        }
      }
    } else if (toolName === 'get_product_details' && output.found && output.product) {
      const p = output.product as Record<string, unknown>;
      if (p.id) displayedProductsMap.set(String(p.id), p);
    } else if (toolName === 'find_alternatives' && Array.isArray(output.alternatives)) {
      for (const p of output.alternatives as Array<Record<string, unknown>>) {
        if (p.id) alternativeProductsMap.set(String(p.id), p);
      }
    } else if (toolName === 'recommend_products' && Array.isArray(output.recommendations)) {
      for (const p of output.recommendations as Array<Record<string, unknown>>) {
        if (p.id) displayedProductsMap.set(String(p.id), p);
      }
    }
  };

  const recordToolExecution = (
    toolName: string,
    args: Record<string, unknown>,
    stepNum: number
  ): { output: Record<string, unknown>; blockedForApproval: boolean } => {
    const agentName = TOOL_AGENT_MAP[toolName] || 'Manager Agent';
    assignedAgents.add(agentName);
    const startMs = Date.now();
    const idempotencyKey = `${taskId}:${toolName}:${stepNum}`;
    const ctx: ToolExecutionContext = {
      businessId: event.businessId,
      customerId: customer.id,
      taskId,
      actorAgent: agentName,
      idempotencyKey,
    };

    const output = dispatchTool(db, ctx, toolName, args);
    collectProductsFromTool(toolName, output);
    const duration = Date.now() - startMs;
    const blocked = Boolean(output.requires_approval);
    const actionStatus = blocked
      ? 'BLOCKED_FOR_APPROVAL'
      : output.error || output.authorized === false || output.created === false
      ? 'FAILED'
      : 'SUCCESS';

    const actionId = `ACT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    db.prepare(
      `INSERT INTO agent_actions (id, business_id, task_id, agent_name, tool_name, input_json, output_json, status, idempotency_key, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      actionId,
      event.businessId,
      taskId,
      agentName,
      toolName,
      JSON.stringify(args),
      JSON.stringify(output),
      actionStatus,
      idempotencyKey,
      duration
    );

    planSteps.push({
      stepNumber: stepNum,
      agent: agentName,
      toolName,
      description: `Executed ${toolName}`,
      status: blocked ? 'AWAITING_APPROVAL' : actionStatus === 'FAILED' ? 'FAILED' : 'COMPLETED',
      resultSummary: JSON.stringify(output).slice(0, 180),
    });

    actionHistory.push({ actionId, agentName, toolName, args, output, status: actionStatus });
    return { output, blockedForApproval: blocked };
  };

  try {
    if (options?.plannerOverride) {
      const historyRows = db
        .prepare('SELECT sender_type, body FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 8')
        .all(conversation.id) as Array<{ sender_type: string; body: string }>;

      const plan = await options.plannerOverride({
        event,
        customerId: customer.id,
        history: historyRows.reverse().map((r) => ({ role: r.sender_type, text: r.body })),
      });
      detectedIntent = plan.intent;
      db.prepare(`UPDATE agent_tasks SET intent = ?, urgency = ?, status = 'EXECUTING' WHERE id = ?`).run(
        plan.intent,
        plan.urgency,
        taskId
      );

      const executed: Array<{ name: string; args: Record<string, unknown>; output: Record<string, unknown> }> = [];
      let stepCounter = 2;
      for (const tc of plan.toolCalls) {
        const { output, blockedForApproval } = recordToolExecution(tc.name, tc.args, stepCounter++);
        executed.push({ name: tc.name, args: tc.args, output });

        if (blockedForApproval) {
          approvalState = 'PENDING';
          finalStatus = 'AWAITING_APPROVAL';
          pendingApprovalPayload = { toolName: tc.name, args: tc.args, approvalId: output.approval_id };
          break;
        }

        // Auto-verify mutations via Verification Agent
        if (tc.name === 'create_return_request' && output.created && output.return_id) {
          const ver = recordToolExecution(
            'verify_operation',
            {
              record_type: 'return_request',
              record_id: String(output.return_id),
              expected_customer_id: customer.id,
              expected_order_id: String(output.order_id),
            },
            stepCounter++
          );
          verificationResult = ver.output as unknown as VerificationResult;
          verificationState = verificationResult.verified ? 'VERIFIED' : 'FAILED';
          if (!verificationResult.verified) {
            finalStatus = 'ESCALATED';
          }
        } else if (tc.name === 'create_complaint' && output.created && output.complaint_id) {
          const ver = recordToolExecution(
            'verify_operation',
            {
              record_type: 'complaint',
              record_id: String(output.complaint_id),
              expected_customer_id: customer.id,
            },
            stepCounter++
          );
          verificationResult = ver.output as unknown as VerificationResult;
          verificationState = verificationResult.verified ? 'VERIFIED' : 'FAILED';
        } else if (tc.name === 'create_lead' && output.created && output.lead_id) {
          const ver = recordToolExecution(
            'verify_operation',
            {
              record_type: 'sales_lead',
              record_id: String(output.lead_id),
              expected_customer_id: customer.id,
            },
            stepCounter++
          );
          verificationResult = ver.output as unknown as VerificationResult;
          verificationState = verificationResult.verified ? 'VERIFIED' : 'FAILED';
        }
      }

      finalReply = plan.composeReply(executed);
    } else {
      // Live Gemini Orchestration Loop (gemini-4-hydrogen)
      const ai = getGeminiClient();
      const recentMsgs = db
        .prepare('SELECT sender_type, body FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 8')
        .all(conversation.id) as Array<{ sender_type: string; body: string }>;

      const systemInstruction = [
        'You are the Central Manager Agent of SMARTCARE AI, an autonomous AI business employee for Vesper Apparel Co.',
        'Core loop: THINK -> PLAN -> DELEGATE -> EXECUTE -> VERIFY -> RESPOND.',
        `Authenticated Customer ID: ${customer.id} (${customer.name}, ${customer.email})`,
        `Customer Intelligence: ${JSON.stringify({ profile: profile.profile, sentiment, unresolved })}`,
        `Business Return Policy: ${JSON.stringify(businessSettings)}`,
        'Strict Rules:',
        '1. Never invent product prices, stock levels, order statuses, tracking numbers, or return IDs. Always call tools first.',
        '2. For product discovery or voice shopping requests (e.g., "Show me black shirts", "I want a blue formal shirt", "I need black pants in size L", "Show me shirts under 800"): extract structured parameters (category, color, size, gender, max_price, style, in_stock_only) and call search_products. If search_products returns 0 items, call find_alternatives and explain clearly.',
        '3. Product cards returned by search_products and find_alternatives are displayed automatically in the chat UI with a BUY NOW button. Keep your text concise and helpful.',
        '4. Never complete a purchase or payment from an ambiguous voice or chat command alone. Always instruct the customer to click BUY NOW on the product card to choose size, quantity, and confirm their order summary.',
        '5. Never access orders belonging to another customer. If a customer asks about another customer’s order, refuse politely.',
        '6. For return requests: ALWAYS call get_customer_orders -> check_return_eligibility -> create_return_request (if eligible) -> verify_operation.',
        '7. If a return is outside the 30-day window and the customer asks for an exception, call create_return_request with force_exceptional=true so the Permission Engine creates an owner approval request.',
        '8. For refunds: call request_refund so the Permission Engine enforces owner approval.',
        '9. Never claim a return, complaint, or lead succeeded unless verify_operation returned verified: true.',
        '10. If a tool returns requires_approval: true, stop executing mutations and inform the customer that the request is pending owner approval with the exact approval_id.',
      ].join('\n');

      const contents: Content[] = [
        {
          role: 'user',
          parts: [
            {
              text: `Recent context:\n${recentMsgs
                .reverse()
                .map((m) => `${m.sender_type}: ${m.body}`)
                .join('\n')}\n\nLatest customer message: "${event.messageText}"`,
            },
          ],
        },
      ];

      db.prepare(`UPDATE agent_tasks SET status = 'EXECUTING', intent = 'MULTI_AGENT_ORCHESTRATION', urgency = ? WHERE id = ?`).run(
        sentiment.estimated_urgency,
        taskId
      );

      let stepCounter = 2;
      const MAX_ITERATIONS = 7;

      for (let iter = 0; iter < MAX_ITERATIONS; iter++) {
        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents,
          config: {
            systemInstruction,
            tools: [{ functionDeclarations: GEMINI_TOOLS }],
          },
        });

        const modelContent = response.candidates?.[0]?.content;
        const calls = response.functionCalls;

        if (!calls || calls.length === 0) {
          finalReply = (response.text || '').trim();
          break;
        }

        if (modelContent) {
          contents.push(modelContent);
        }

        const functionResponseParts: Array<{ functionResponse: { id?: string; name: string; response: Record<string, unknown> } }> = [];
        let haltedForApproval = false;

        for (const call of calls) {
          const toolName = call.name || '';
          const args = (call.args || {}) as Record<string, unknown>;
          const { output, blockedForApproval } = recordToolExecution(toolName, args, stepCounter++);

          if (toolName === 'create_return_request') detectedIntent = 'RETURN_REQUEST';
          else if (toolName === 'request_refund') detectedIntent = 'REFUND_REQUEST';
          else if (toolName === 'get_order_details' || toolName === 'get_tracking_information' || toolName === 'get_customer_orders') detectedIntent = 'ORDER_INQUIRY';
          else if (toolName === 'search_products' || toolName === 'check_stock') detectedIntent = 'PRODUCT_INQUIRY';
          else if (toolName === 'create_lead') detectedIntent = 'SALES_OPPORTUNITY';

          // Automatic independent Verification Agent safeguard if Gemini created a mutation
          if (toolName === 'create_return_request' && output.created && output.return_id) {
            const ver = recordToolExecution(
              'verify_operation',
              {
                record_type: 'return_request',
                record_id: String(output.return_id),
                expected_customer_id: customer.id,
                expected_order_id: String(output.order_id),
              },
              stepCounter++
            );
            verificationResult = ver.output as unknown as VerificationResult;
            verificationState = verificationResult.verified ? 'VERIFIED' : 'FAILED';
            output._independent_verification = verificationResult;
            if (!verificationResult.verified) finalStatus = 'ESCALATED';
          } else if (toolName === 'create_complaint' && output.created && output.complaint_id) {
            const ver = recordToolExecution(
              'verify_operation',
              {
                record_type: 'complaint',
                record_id: String(output.complaint_id),
                expected_customer_id: customer.id,
              },
              stepCounter++
            );
            verificationResult = ver.output as unknown as VerificationResult;
            verificationState = verificationResult.verified ? 'VERIFIED' : 'FAILED';
            output._independent_verification = verificationResult;
          } else if (toolName === 'verify_operation') {
            verificationResult = output as unknown as VerificationResult;
            verificationState = verificationResult.verified ? 'VERIFIED' : 'FAILED';
          }

          if (blockedForApproval) {
            approvalState = 'PENDING';
            finalStatus = 'AWAITING_APPROVAL';
            haltedForApproval = true;
            pendingApprovalPayload = { toolName, args, approvalId: output.approval_id };
          }

          functionResponseParts.push({
            functionResponse: {
              id: call.id,
              name: toolName,
              response: output,
            },
          });
        }

        contents.push({ role: 'user', parts: functionResponseParts });

        if (haltedForApproval) {
          const finalTurn = await ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents,
            config: { systemInstruction },
          });
          finalReply = (finalTurn.text || '').trim();
          break;
        }
      }

      if (!finalReply) {
        finalReply = 'Your request has been processed. Please review the verified details in your order panel.';
      }
    }
  } catch (err) {
    finalStatus = 'FAILED';
    const message = err instanceof Error ? err.message : 'Unexpected orchestration failure';
    db.prepare(
      `UPDATE agent_tasks SET status = 'FAILED', error_details = ?, execution_plan_json = ?, assigned_agents_json = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(message, JSON.stringify(planSteps), JSON.stringify(Array.from(assignedAgents)), taskId);
    throw err;
  }

  const displayedProducts = Array.from(displayedProductsMap.values());
  const alternativeProducts = Array.from(alternativeProductsMap.values());
  const messageMetadata =
    displayedProducts.length > 0 || alternativeProducts.length > 0 || searchFiltersApplied || event.metadata?.voiceInput
      ? JSON.stringify({
          products: displayedProducts,
          alternatives: alternativeProducts,
          search_filters: searchFiltersApplied,
          voice_input: Boolean(event.metadata?.voiceInput),
        })
      : null;

  // Persist final task state & outbound AI message
  const outboundMsgId = `MSG-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  withTransaction(db, () => {
    db.prepare(
      `UPDATE agent_tasks
       SET intent = ?, urgency = ?, status = ?, execution_plan_json = ?, assigned_agents_json = ?,
           action_history_json = ?, approval_state = ?, verification_state = ?, verification_result_json = ?,
           pending_action_payload_json = ?, final_result = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      detectedIntent,
      sentiment.estimated_urgency,
      finalStatus,
      JSON.stringify(planSteps),
      JSON.stringify(Array.from(assignedAgents)),
      JSON.stringify(actionHistory),
      approvalState,
      verificationState,
      verificationResult ? JSON.stringify(verificationResult) : null,
      pendingApprovalPayload ? JSON.stringify(pendingApprovalPayload) : null,
      finalReply,
      taskId
    );

    db.prepare(
      `INSERT INTO messages (id, business_id, conversation_id, customer_id, sender_type, channel, body, task_id, metadata_json)
       VALUES (?, ?, ?, ?, 'ai', ?, ?, ?, ?)`
    ).run(outboundMsgId, event.businessId, conversation!.id, customer.id, event.channel, finalReply, taskId, messageMetadata);
  });

  const taskRow = db.prepare('SELECT * FROM agent_tasks WHERE id = ?').get(taskId);
  const actions = db.prepare('SELECT * FROM agent_actions WHERE task_id = ? ORDER BY created_at ASC').all(taskId);

  return {
    duplicate: false,
    task: taskRow,
    actions,
    verification: verificationResult,
    products: displayedProducts,
    alternatives: alternativeProducts,
    search_filters: searchFiltersApplied,
    reply: finalReply,
    conversation_id: conversation.id,
  };
}

export function resolveApproval(
  db: SmartCareDb,
  params: {
    businessId: string;
    approvalId: string;
    userId: string;
    decision: 'APPROVED' | 'REJECTED';
    notes?: string;
  }
) {
  const approval = db
    .prepare('SELECT * FROM approvals WHERE id = ? AND business_id = ?')
    .get(params.approvalId, params.businessId) as Record<string, unknown> | undefined;

  if (!approval) {
    return { ok: false, error: 'Approval request not found for this business.' };
  }
  if (approval.status !== 'PENDING') {
    return { ok: false, error: `Approval ${params.approvalId} has already been ${String(approval.status).toLowerCase()}.` };
  }

  const payload = JSON.parse(String(approval.proposed_payload_json || '{}')) as Record<string, unknown>;
  const taskId = approval.task_id ? String(approval.task_id) : `TSK-APR-${params.approvalId}`;
  const ctx: ToolExecutionContext = {
    businessId: params.businessId,
    customerId: approval.customer_id ? String(approval.customer_id) : null,
    taskId,
    actorAgent: 'Manager Agent',
    bypassApproval: true,
    idempotencyKey: `resume:${params.approvalId}`,
  };

  if (params.decision === 'REJECTED') {
    withTransaction(db, () => {
      db.prepare(
        `UPDATE approvals SET status = 'REJECTED', decided_by_user_id = ?, decision_notes = ?, decided_at = datetime('now'), updated_at = datetime('now')
         WHERE id = ? AND business_id = ?`
      ).run(params.userId, params.notes || 'Rejected by business owner.', params.approvalId, params.businessId);

      if (approval.task_id) {
        const rejectionNote = `Owner rejected ${String(approval.action_type)}: ${params.notes || 'Request declined by business policy review.'}`;
        db.prepare(
          `UPDATE agent_tasks SET status = 'REJECTED', approval_state = 'REJECTED', final_result = ?, updated_at = datetime('now')
           WHERE id = ? AND business_id = ?`
        ).run(rejectionNote, String(approval.task_id), params.businessId);

        const task = db.prepare('SELECT conversation_id, customer_id, source_channel FROM agent_tasks WHERE id = ?').get(String(approval.task_id)) as
          | { conversation_id: string | null; customer_id: string | null; source_channel: string }
          | undefined;
        if (task?.conversation_id) {
          db.prepare(
            `INSERT INTO messages (id, business_id, conversation_id, customer_id, sender_type, channel, body, task_id)
             VALUES (?, ?, ?, ?, 'ai', ?, ?, ?)`
          ).run(
            `MSG-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
            params.businessId,
            task.conversation_id,
            task.customer_id,
            task.source_channel,
            `Update on your request (${params.approvalId}): After owner review, this request was declined. ${params.notes || ''}`.trim(),
            String(approval.task_id)
          );
        }
      }

      db.prepare(
        `INSERT INTO audit_logs (id, business_id, task_id, actor_type, actor_id, event_type, entity_type, entity_id, details_json)
         VALUES (?, ?, ?, 'owner', ?, 'APPROVAL_REJECTED', 'approval', ?, ?)`
      ).run(
        `AUD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        params.businessId,
        approval.task_id ? String(approval.task_id) : null,
        params.userId,
        params.approvalId,
        JSON.stringify({ notes: params.notes || '' })
      );
    });

    return { ok: true, status: 'REJECTED', approval_id: params.approvalId };
  }

  // APPROVED -> resume persisted operation, execute, and independently verify
  let executionOutput: Record<string, unknown> = {};
  let verification: VerificationResult | null = null;
  const actionType = String(approval.action_type);

  if (actionType === 'REQUEST_REFUND') {
    executionOutput = tools.request_refund(db, { ...ctx, actorAgent: 'Complaint and Returns Agent' }, {
      order_id: String(payload.order_id),
      amount_cents: Number(payload.amount_cents),
      reason: String(payload.reason || 'Owner-approved refund'),
    });
    if (executionOutput.refunded) {
      verification = tools.verify_operation(db, ctx, {
        record_type: 'order_refund',
        record_id: String(payload.order_id),
        expected_customer_id: approval.customer_id ? String(approval.customer_id) : undefined,
      });
    }
  } else if (actionType === 'CREATE_EXCEPTIONAL_RETURN') {
    executionOutput = tools.create_return_request(db, { ...ctx, actorAgent: 'Complaint and Returns Agent' }, {
      order_id: String(payload.order_id),
      reason: String(payload.reason || 'Owner-approved exceptional return'),
      product_id: payload.product_id ? String(payload.product_id) : undefined,
      force_exceptional: true,
    });
    if (executionOutput.created && executionOutput.return_id) {
      verification = tools.verify_operation(db, ctx, {
        record_type: 'return_request',
        record_id: String(executionOutput.return_id),
        expected_customer_id: approval.customer_id ? String(approval.customer_id) : undefined,
        expected_order_id: String(payload.order_id),
      });
    }
  } else if (actionType === 'INVENTORY_REPLENISHMENT') {
    executionOutput = tools.propose_replenishment(db, { ...ctx, actorAgent: 'Operations Agent' }, {
      product_id: String(payload.product_id),
      quantity: Number(payload.quantity),
    });
    if (executionOutput.executed) {
      verification = tools.verify_operation(db, ctx, {
        record_type: 'inventory_replenishment',
        record_id: String(payload.product_id),
      });
    }
  }

  withTransaction(db, () => {
    db.prepare(
      `UPDATE approvals SET status = 'APPROVED', decided_by_user_id = ?, decision_notes = ?, decided_at = datetime('now'), updated_at = datetime('now')
       WHERE id = ? AND business_id = ?`
    ).run(params.userId, params.notes || 'Approved by business owner.', params.approvalId, params.businessId);

    if (approval.task_id) {
      const completedSummary = `Owner approved ${actionType}. Verified outcome: ${verification?.message || JSON.stringify(executionOutput)}`;
      db.prepare(
        `UPDATE agent_tasks
         SET status = 'COMPLETED', approval_state = 'APPROVED', verification_state = ?,
             verification_result_json = ?, final_result = ?, updated_at = datetime('now')
         WHERE id = ? AND business_id = ?`
      ).run(
        verification?.verified ? 'VERIFIED' : 'SKIPPED',
        verification ? JSON.stringify(verification) : null,
        completedSummary,
        String(approval.task_id),
        params.businessId
      );

      const task = db.prepare('SELECT conversation_id, customer_id, source_channel FROM agent_tasks WHERE id = ?').get(String(approval.task_id)) as
        | { conversation_id: string | null; customer_id: string | null; source_channel: string }
        | undefined;

      if (task?.conversation_id) {
        db.prepare(
          `INSERT INTO messages (id, business_id, conversation_id, customer_id, sender_type, channel, body, task_id)
           VALUES (?, ?, ?, ?, 'ai', ?, ?, ?)`
        ).run(
          `MSG-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
          params.businessId,
          task.conversation_id,
          task.customer_id,
          task.source_channel,
          `Good news — your request (${params.approvalId}) was approved by the business owner and verified: ${verification?.message || 'Completed.'}`,
          String(approval.task_id)
        );
      }
    }

    db.prepare(
      `INSERT INTO audit_logs (id, business_id, task_id, actor_type, actor_id, event_type, entity_type, entity_id, details_json)
       VALUES (?, ?, ?, 'owner', ?, 'APPROVAL_APPROVED_AND_RESUMED', 'approval', ?, ?)`
    ).run(
      `AUD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      params.businessId,
      approval.task_id ? String(approval.task_id) : null,
      params.userId,
      params.approvalId,
      JSON.stringify({ executionOutput, verification })
    );
  });

  return {
    ok: true,
    status: 'APPROVED',
    approval_id: params.approvalId,
    execution: executionOutput,
    verification,
  };
}
