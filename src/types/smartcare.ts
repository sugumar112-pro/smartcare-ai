export type WorkspaceMode = 'customer' | 'owner';

export type OwnerSection =
  | 'overview'
  | 'customers'
  | 'products'
  | 'inventory'
  | 'orders'
  | 'complaints'
  | 'leads'
  | 'employees'
  | 'tasks'
  | 'approvals'
  | 'audit'
  | 'settings';

export type StockStatus = 'In Stock' | 'Low Stock' | 'Out of Stock';

export interface ProductItem {
  id: string;
  sku: string;
  name: string;
  category: string;
  description: string;
  color: string;
  gender?: string;
  style?: string;
  sizes: string[];
  price_cents: number;
  price_formatted?: string;
  image_url: string | null;
  returnable: number | boolean;
  return_window_days: number;
  available_stock: number;
  stock_status?: StockStatus;
  in_stock?: boolean;
  quantity_on_hand?: number;
  reserved_quantity?: number;
  reorder_threshold?: number;
  reorder_quantity?: number;
  unit_cost_cents?: number;
}

export interface CustomerSummary {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  preferred_channel: string;
  loyalty_tier: string;
  marketing_opt_in?: number;
  order_count?: number;
  lifetime_spend_cents?: number;
  open_issues?: number;
}

export interface OrderItemDetail {
  id: string;
  product_id: string;
  product_name: string;
  sku: string;
  selected_size: string;
  selected_color: string;
  quantity: number;
  unit_price_cents: number;
}

export interface OrderRecord {
  id: string;
  order_number: string;
  customer_id: string;
  customer_name?: string;
  customer_email?: string;
  status: string;
  total_cents: number;
  tracking_number: string | null;
  carrier: string | null;
  estimated_delivery_at: string | null;
  delivered_at: string | null;
  shipping_address: string;
  created_at: string;
  items?: OrderItemDetail[];
}

export interface ExecutionStep {
  stepNumber: number;
  agent: string;
  toolName: string;
  description: string;
  status: string;
  resultSummary?: string;
}

export interface AgentActionRecord {
  id: string;
  task_id: string;
  agent_name: string;
  tool_name: string;
  input_json: string;
  output_json: string;
  status: string;
  duration_ms: number;
  created_at: string;
}

export interface AgentTaskRecord {
  id: string;
  customer_id: string | null;
  customer_name?: string | null;
  source_channel: string;
  objective: string;
  intent: string;
  urgency: string;
  status: string;
  execution_plan_json: string;
  assigned_agents_json: string;
  approval_state: string;
  verification_state: string;
  verification_result_json: string | null;
  final_result: string | null;
  error_details: string | null;
  created_at: string;
  actions?: AgentActionRecord[];
}

export interface ApprovalRecord {
  id: string;
  task_id: string | null;
  customer_id: string | null;
  customer_name?: string | null;
  action_type: string;
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH';
  title: string;
  reason: string;
  proposed_payload_json: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  decision_notes: string | null;
  decided_at: string | null;
  created_at: string;
}

export interface ChatMessageMetadata {
  products?: ProductItem[];
  alternatives?: ProductItem[];
  search_filters?: Record<string, unknown> | null;
  voice_input?: boolean;
}

export interface ChatMessageRecord {
  id: string;
  sender_type: 'customer' | 'ai' | 'owner' | 'system';
  channel: string;
  body: string;
  task_id: string | null;
  metadata_json?: string | null;
  created_at: string;
}

export interface CartItem {
  product: ProductItem;
  selected_size: string;
  quantity: number;
  unit_price_cents: number;
  line_total_cents: number;
}

export interface VerifiedCheckoutResponse {
  ok: boolean;
  task_id: string;
  order: {
    created: boolean;
    order_id: string;
    order_number: string;
    status: string;
    total_cents: number;
    total_formatted: string;
    items: Array<{
      product_id: string;
      name: string;
      sku: string;
      color: string;
      selected_size: string;
      quantity: number;
      unit_price_cents: number;
    }>;
  };
  verification: {
    verified: boolean;
    message: string;
    checks: Record<string, boolean>;
  };
}
