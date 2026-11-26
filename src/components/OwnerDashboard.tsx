import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  History,
  LayoutDashboard,
  MessageSquare,
  Moon,
  Package,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShoppingBag,
  Sun,
  TrendingUp,
  Users,
  Warehouse,
  X,
} from 'lucide-react';
import { apiRequest, formatMoney, formatTimestamp } from '../lib/api';
import type {
  AgentTaskRecord,
  ApprovalRecord,
  CustomerSummary,
  ExecutionStep,
  OrderRecord,
  OwnerSection,
  ProductItem,
} from '../types/smartcare';

interface OwnerDashboardProps {
  token: string;
  user: { name: string; email: string; role: string };
  activeSection: OwnerSection;
  onSelectSection: (section: OwnerSection) => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onSignOut: () => void;
}

const NAV_ITEMS: Array<{ id: OwnerSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'tasks', label: 'Active Tasks', icon: Activity },
  { id: 'approvals', label: 'Approval Center', icon: ClipboardCheck },
  { id: 'customers', label: 'Customers', icon: Users },
  { id: 'products', label: 'Products', icon: ShoppingBag },
  { id: 'inventory', label: 'Inventory', icon: Warehouse },
  { id: 'orders', label: 'Orders', icon: Package },
  { id: 'complaints', label: 'Complaints & Returns', icon: ShieldAlert },
  { id: 'leads', label: 'Sales & Leads', icon: TrendingUp },
  { id: 'employees', label: 'AI Employees', icon: Bot },
  { id: 'audit', label: 'Audit History', icon: History },
  { id: 'settings', label: 'Business Settings', icon: Settings },
];

const AI_ROSTER = [
  {
    name: 'Central Manager Agent',
    role: 'Orchestrator & Task Planner',
    tools: ['Plan decomposition', 'Agent delegation', 'Bounded retry & recovery', 'Approval gating'],
    boundary: 'Must obtain independent Verification Agent confirmation before confirming mutations.',
  },
  {
    name: 'Product Agent',
    role: 'Catalog & Inventory Discovery',
    tools: ['search_products', 'get_product_details', 'check_stock', 'compare_products', 'find_alternatives'],
    boundary: 'Read-only access to live catalog prices and available stock.',
  },
  {
    name: 'Order Management Agent',
    role: 'Fulfillment & Tracking Specialist',
    tools: ['get_customer_orders', 'get_order_details', 'get_tracking_information', 'check_delivery_delay', 'create_order_escalation'],
    boundary: 'Strictly enforces customer order ownership and tenant isolation.',
  },
  {
    name: 'Complaint & Returns Agent',
    role: 'Resolution & Policy Specialist',
    tools: ['get_return_policy', 'check_return_eligibility', 'create_return_request', 'create_complaint', 'request_refund'],
    boundary: 'Auto-creates standard eligible returns; refunds & exceptions require owner approval.',
  },
  {
    name: 'Sales Agent',
    role: 'Lead & Conversion Specialist',
    tools: ['create_lead', 'get_customer_interests', 'recommend_products', 'update_lead_status', 'schedule_followup'],
    boundary: 'Respects customer marketing consent before scheduling promotional follow-ups.',
  },
  {
    name: 'Customer Intelligence Agent',
    role: 'Context & Sentiment Analyst',
    tools: ['get_customer_profile', 'get_customer_interaction_history', 'analyze_customer_sentiment', 'identify_unresolved_issues'],
    boundary: 'Treats sentiment as an estimate and restricts PII to authorized sessions.',
  },
  {
    name: 'Operations Agent',
    role: 'Proactive Business Monitor',
    tools: ['check_low_stock', 'get_delayed_orders', 'get_unresolved_tickets', 'get_due_followups', 'propose_replenishment', 'generate_daily_report'],
    boundary: 'Cannot place inventory purchase orders without owner approval.',
  },
  {
    name: 'Verification Agent',
    role: 'Independent Database Auditor',
    tools: ['verify_operation'],
    boundary: 'Re-queries database records independently to validate ownership, status, and zero duplicates.',
  },
];

export const OwnerDashboard: React.FC<OwnerDashboardProps> = ({
  token,
  user,
  activeSection,
  onSelectSection,
  theme,
  onToggleTheme,
  onSignOut,
}) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [overview, setOverview] = useState<{
    business: { name: string; industry: string; operating_hours: string };
    report: {
      total_orders: number;
      gross_order_value_formatted: string;
      low_stock_count: number;
      delayed_orders_count: number;
      unresolved_tickets_count: number;
      due_followups_count: number;
      pending_approvals_count: number;
      low_stock_items: Array<Record<string, unknown>>;
      delayed_orders: Array<Record<string, unknown>>;
    };
    recentTasks: AgentTaskRecord[];
    pendingApprovals: ApprovalRecord[];
    recentAudit: Array<Record<string, unknown>>;
  } | null>(null);

  const [customers, setCustomers] = useState<CustomerSummary[]>([]);
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [complaints, setComplaints] = useState<Array<Record<string, unknown>>>([]);
  const [returns, setReturns] = useState<Array<Record<string, unknown>>>([]);
  const [leads, setLeads] = useState<Array<Record<string, unknown>>>([]);
  const [followups, setFollowups] = useState<Array<Record<string, unknown>>>([]);
  const [tasks, setTasks] = useState<AgentTaskRecord[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, unknown>>>([]);
  const [settingsData, setSettingsData] = useState<{
    settings: {
      return_window_days: number;
      auto_approve_standard_returns: number;
      low_stock_alert_enabled: number;
      return_policy_summary: string;
    };
    whatsappStatus: {
      cloudApiConfigured: boolean;
      webhookSecretConfigured: boolean;
      verifyTokenConfigured: boolean;
    };
  } | null>(null);

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [stockDrafts, setStockDrafts] = useState<Record<string, string>>({});
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // WhatsApp Webhook Simulator state
  const [waPhone, setWaPhone] = useState('+15550192834');
  const [waMessage, setWaMessage] = useState('Hi, I want to check the status of my order ORD-8841.');
  const [waMsgId, setWaMsgId] = useState('wamid.demo_1001');
  const [waResponse, setWaResponse] = useState<string | null>(null);

  // Settings edit state
  const [policyWindow, setPolicyWindow] = useState(30);
  const [autoStandardReturns, setAutoStandardReturns] = useState(true);
  const [lowStockEnabled, setLowStockEnabled] = useState(true);
  const [policySummary, setPolicySummary] = useState('');

  const refreshData = useCallback(async () => {
    setError(null);
    try {
      const [ov, cust, prod, ord, cmp, ld, tsk, apr, aud, setRes] = await Promise.all([
        apiRequest<NonNullable<typeof overview>>('/api/owner/overview', { token }),
        apiRequest<{ customers: CustomerSummary[] }>('/api/owner/customers', { token }),
        apiRequest<{ products: ProductItem[] }>('/api/owner/products', { token }),
        apiRequest<{ orders: OrderRecord[] }>('/api/owner/orders', { token }),
        apiRequest<{ complaints: Array<Record<string, unknown>>; returns: Array<Record<string, unknown>> }>('/api/owner/complaints', { token }),
        apiRequest<{ leads: Array<Record<string, unknown>>; followups: Array<Record<string, unknown>> }>('/api/owner/leads', { token }),
        apiRequest<{ tasks: AgentTaskRecord[] }>('/api/owner/tasks', { token }),
        apiRequest<{ approvals: ApprovalRecord[] }>('/api/owner/approvals', { token }),
        apiRequest<{ logs: Array<Record<string, unknown>> }>('/api/owner/audit-logs', { token }),
        apiRequest<NonNullable<typeof settingsData>>('/api/owner/settings', { token }),
      ]);

      setOverview(ov);
      setCustomers(cust.customers);
      setProducts(prod.products);
      setOrders(ord.orders);
      setComplaints(cmp.complaints);
      setReturns(cmp.returns);
      setLeads(ld.leads);
      setFollowups(ld.followups);
      setTasks(tsk.tasks);
      setApprovals(apr.approvals);
      setAuditLogs(aud.logs);
      setSettingsData(setRes);
      setPolicyWindow(setRes.settings.return_window_days);
      setAutoStandardReturns(Boolean(setRes.settings.auto_approve_standard_returns));
      setLowStockEnabled(Boolean(setRes.settings.low_stock_alert_enabled));
      setPolicySummary(setRes.settings.return_policy_summary);

      if (!selectedTaskId && tsk.tasks.length > 0) {
        setSelectedTaskId(tsk.tasks[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard data.');
    } finally {
      setLoading(false);
    }
  }, [token, selectedTaskId]);

  useEffect(() => {
    refreshData();
  }, [refreshData]);

  const handleDecision = async (approvalId: string, decision: 'APPROVED' | 'REJECTED') => {
    setBusyAction(approvalId);
    setNotice(null);
    setError(null);
    try {
      await apiRequest(`/api/owner/approvals/${approvalId}/decide`, {
        method: 'POST',
        token,
        body: { decision, notes: decisionNotes[approvalId] || undefined },
      });
      setNotice(`Approval ${approvalId} ${decision.toLowerCase()} and persisted workflow updated.`);
      await refreshData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process approval.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunOpsScan = async () => {
    setBusyAction('ops-scan');
    setNotice(null);
    setError(null);
    try {
      const res = await apiRequest<{ task_id: string; low_stock: { count: number }; delayed_orders: { count: number } }>(
        '/api/owner/operations/scan',
        { method: 'POST', token }
      );
      setNotice(
        `Operations scan ${res.task_id} completed: ${res.low_stock.count} low-stock SKU(s), ${res.delayed_orders.count} delayed shipment(s).`
      );
      await refreshData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operations scan failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleAdjustInventory = async (productId: string) => {
    const raw = stockDrafts[productId];
    const quantity = Number(raw);
    if (!Number.isInteger(quantity) || quantity < 0) {
      setError('Enter a valid non-negative integer stock count.');
      return;
    }
    setBusyAction(`inv-${productId}`);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/owner/inventory/${productId}/adjust`, {
        method: 'POST',
        token,
        body: { quantity_on_hand: quantity },
      });
      setNotice(`Updated inventory for ${productId} to ${quantity} and triggered Operations Agent check.`);
      await refreshData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Inventory adjustment failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction('save-settings');
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/owner/settings', {
        method: 'PATCH',
        token,
        body: {
          return_window_days: policyWindow,
          auto_approve_standard_returns: autoStandardReturns,
          low_stock_alert_enabled: lowStockEnabled,
          return_policy_summary: policySummary,
        },
      });
      setNotice('Business settings updated.');
      await refreshData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save settings.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSimulateWhatsApp = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction('wa-sim');
    setWaResponse(null);
    setError(null);
    try {
      const res = await apiRequest<{ results: Array<Record<string, unknown>> }>('/api/owner/whatsapp/simulate', {
        method: 'POST',
        token,
        body: {
          fromPhone: waPhone,
          externalMessageId: waMsgId,
          message: waMessage,
        },
      });
      setWaResponse(JSON.stringify(res.results[0] || res, null, 2));
      await refreshData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'WhatsApp event test failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const pendingCount = approvals.filter((a) => a.status === 'PENDING').length;
  const activeTask = tasks.find((t) => t.id === selectedTaskId) || tasks[0];

  const renderStatusText = (status: string) => {
    const upper = status.toUpperCase();
    const isGood = ['COMPLETED', 'VERIFIED', 'DELIVERED', 'APPROVED', 'RESOLVED', 'SUCCESS'].includes(upper);
    const isWarn = ['AWAITING_APPROVAL', 'PENDING', 'IN_TRANSIT', 'RETURN_REQUESTED', 'PENDING_APPROVAL'].includes(upper);
    const isBad = ['FAILED', 'REJECTED', 'ESCALATED', 'DELAYED', 'HIGH', 'CRITICAL', 'BLOCKED_FOR_APPROVAL'].includes(upper);

    return (
      <span
        className={`inline-flex items-center gap-1 font-mono text-xs font-medium ${
          isGood
            ? 'text-emerald-700 dark:text-emerald-400'
            : isBad
            ? 'text-red-600 dark:text-red-400'
            : isWarn
            ? 'text-amber-700 dark:text-amber-400'
            : 'text-slate-600 dark:text-slate-400'
        }`}
      >
        {isGood && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
        {isBad && <AlertTriangle className="w-3.5 h-3.5 shrink-0" />}
        <span>{upper.replace(/_/g, ' ')}</span>
      </span>
    );
  };

  return (
    <div className="min-h-[calc(100vh-57px)] flex flex-col lg:flex-row bg-slate-50 dark:bg-slate-950">
      {/* 260px Left Sidebar */}
      <aside className="w-full lg:w-[260px] shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col justify-between">
        <div>
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {overview?.business?.name || 'Vesper Apparel Co.'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {overview?.business?.industry || 'Online Clothing & Menswear'}
            </p>
          </div>

          <nav className="p-3 space-y-0.5" aria-label="Owner Command Center Sections">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectSection(item.id)}
                  className={`w-full flex items-center justify-between px-3 py-2 text-sm rounded-md transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-medium'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.id === 'approvals' && pendingCount > 0 && (
                    <span className="font-mono tabular-nums text-xs">
                      {pendingCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Footer: Owner Profile + Theme Switch + Sign Out */}
        <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex items-center gap-3">
            <img
              src="/src/assets/images/avatar_owner_vesper_1795709492553.jpg"
              alt={user.name}
              referrerPolicy="no-referrer"
              className="w-9 h-9 rounded-md object-cover bg-slate-200 dark:bg-slate-800 shrink-0"
            />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">{user.name}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{user.email}</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleTheme}
              className="flex-1 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>
            <button
              type="button"
              onClick={onSignOut}
              className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              Sign Out
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 min-w-0 px-6 lg:px-10 py-8">
        {/* Contextual Workspace Toolbar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-slate-200 dark:border-slate-800 mb-8">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Owner Command Center / {NAV_ITEMS.find((i) => i.id === activeSection)?.label}
            </p>
            <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100 mt-1">
              {NAV_ITEMS.find((i) => i.id === activeSection)?.label}
            </h1>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter records..."
              className="px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 w-44 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-slate-100"
            />
            <button
              type="button"
              disabled={busyAction === 'ops-scan'}
              onClick={handleRunOpsScan}
              className="px-4 py-2 text-xs font-medium rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'ops-scan' ? 'animate-spin' : ''}`} />
              <span>Run Operations Scan</span>
            </button>
          </div>
        </div>

        {error && (
          <div role="alert" className="mb-6 p-3.5 rounded-md border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300">
            {error}
          </div>
        )}
        {notice && (
          <div className="mb-6 p-3.5 rounded-md border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-xs text-emerald-800 dark:text-emerald-300">
            {notice}
          </div>
        )}

        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-4 gap-5">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-28 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
            ))}
          </div>
        ) : (
          <>
            {/* 1. OVERVIEW */}
            {activeSection === 'overview' && overview && (
              <div className="space-y-8">
                {/* 4 KPI Strip */}
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5">
                  <div className="p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                    <p className="text-xs text-slate-500 dark:text-slate-400">Gross Order Value</p>
                    <p className="text-2xl font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 mt-2">
                      {overview.report.gross_order_value_formatted}
                    </p>
                    <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-1">
                      {overview.report.total_orders} active order(s)
                    </p>
                  </div>

                  <div className="p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                    <p className="text-xs text-slate-500 dark:text-slate-400">Pending Approvals</p>
                    <p className="text-2xl font-mono tabular-nums font-semibold text-amber-700 dark:text-amber-400 mt-2">
                      {overview.report.pending_approvals_count}
                    </p>
                    <button
                      type="button"
                      onClick={() => onSelectSection('approvals')}
                      className="text-xs underline underline-offset-4 text-slate-600 dark:text-slate-300 mt-1"
                    >
                      Review queue
                    </button>
                  </div>

                  <div className="p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                    <p className="text-xs text-slate-500 dark:text-slate-400">Low-Stock Alerts</p>
                    <p className="text-2xl font-mono tabular-nums font-semibold text-red-600 dark:text-red-400 mt-2">
                      {overview.report.low_stock_count}
                    </p>
                    <button
                      type="button"
                      onClick={() => onSelectSection('inventory')}
                      className="text-xs underline underline-offset-4 text-slate-600 dark:text-slate-300 mt-1"
                    >
                      Inspect inventory
                    </button>
                  </div>

                  <div className="p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                    <p className="text-xs text-slate-500 dark:text-slate-400">Delayed Shipments</p>
                    <p className="text-2xl font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 mt-2">
                      {overview.report.delayed_orders_count}
                    </p>
                    <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-1">
                      {overview.report.unresolved_tickets_count} open ticket(s)
                    </p>
                  </div>
                </div>

                {/* Daily AI Business Briefing */}
                <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
                  <div className="flex items-center justify-between gap-4 mb-4">
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                      <FileText className="w-4 h-4 text-slate-400" />
                      <span>Daily AI Business Briefing</span>
                    </h2>
                    <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                      Operations Agent · Live DB Report
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-sm">
                    <div>
                      <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-2">
                        Inventory Warnings
                      </p>
                      {overview.report.low_stock_items.length === 0 ? (
                        <p className="text-slate-600 dark:text-slate-300">All SKUs are above reorder thresholds.</p>
                      ) : (
                        <ul className="space-y-2 divide-y divide-slate-100 dark:divide-slate-800">
                          {overview.report.low_stock_items.map((item) => (
                            <li key={String(item.product_id)} className="pt-2 first:pt-0 flex items-center justify-between gap-2">
                              <span className="text-slate-800 dark:text-slate-200">
                                {String(item.name)} ({String(item.sku)})
                              </span>
                              <span className="font-mono tabular-nums text-xs text-red-600 dark:text-red-400">
                                {String(item.available)} / {String(item.reorder_threshold)} min
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    <div>
                      <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-2">
                        Delayed Shipments & Overdue Follow-ups
                      </p>
                      {overview.report.delayed_orders.length === 0 ? (
                        <p className="text-slate-600 dark:text-slate-300">No delayed shipments detected.</p>
                      ) : (
                        <ul className="space-y-2 divide-y divide-slate-100 dark:divide-slate-800">
                          {overview.report.delayed_orders.map((ord) => (
                            <li key={String(ord.id)} className="pt-2 first:pt-0 flex items-center justify-between gap-2">
                              <span className="text-slate-800 dark:text-slate-200">
                                {String(ord.order_number)} · {String(ord.customer_name)}
                              </span>
                              <span className="font-mono text-xs text-amber-700 dark:text-amber-400">
                                {String(ord.carrier)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-3 font-mono tabular-nums">
                        Overdue sales follow-ups: {overview.report.due_followups_count}
                      </p>
                    </div>
                  </div>
                </section>

                {/* Pending Approvals & Recent Tasks */}
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                  <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                    <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Pending Approvals</h2>
                      <button
                        type="button"
                        onClick={() => onSelectSection('approvals')}
                        className="text-xs underline underline-offset-4 text-slate-600 dark:text-slate-300"
                      >
                        View all
                      </button>
                    </div>
                    {overview.pendingApprovals.length === 0 ? (
                      <p className="p-5 text-sm text-slate-500 dark:text-slate-400">No actions awaiting owner authorization.</p>
                    ) : (
                      <div className="divide-y divide-slate-200 dark:divide-slate-800">
                        {overview.pendingApprovals.map((apr) => (
                          <div key={apr.id} className="p-4 flex items-center justify-between gap-4">
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                                {apr.title}
                              </p>
                              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                {apr.id} · {apr.risk_level} risk · {apr.action_type}
                              </p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                disabled={busyAction === apr.id}
                                onClick={() => handleDecision(apr.id, 'APPROVED')}
                                className="px-3 py-1.5 text-xs font-medium rounded bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-50"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                disabled={busyAction === apr.id}
                                onClick={() => handleDecision(apr.id, 'REJECTED')}
                                className="px-3 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                              >
                                Reject
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                    <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Recent Agent Tasks</h2>
                      <button
                        type="button"
                        onClick={() => onSelectSection('tasks')}
                        className="text-xs underline underline-offset-4 text-slate-600 dark:text-slate-300"
                      >
                        Inspect timelines
                      </button>
                    </div>
                    <div className="divide-y divide-slate-200 dark:divide-slate-800">
                      {overview.recentTasks.map((t) => (
                        <div
                          key={t.id}
                          className="p-4 flex items-center justify-between gap-4 hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
                          onClick={() => {
                            setSelectedTaskId(t.id);
                            onSelectSection('tasks');
                          }}
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                              {t.objective}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono">
                              {t.id} · {t.source_channel} · Verification: {t.verification_state}
                            </p>
                          </div>
                          {renderStatusText(t.status)}
                        </div>
                      ))}
                    </div>
                  </section>
                </div>
              </div>
            )}

            {/* 2. ACTIVE TASKS & EXECUTION TIMELINE */}
            {activeSection === 'tasks' && (
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
                <div className="xl:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
                  {tasks
                    .filter((t) => !searchQuery || t.objective.toLowerCase().includes(searchQuery.toLowerCase()) || t.id.toLowerCase().includes(searchQuery.toLowerCase()))
                    .map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setSelectedTaskId(t.id)}
                        className={`w-full text-left p-4 transition-colors ${
                          activeTask?.id === t.id
                            ? 'bg-slate-100 dark:bg-slate-800/80'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs text-slate-500 dark:text-slate-400">{t.id}</span>
                          {renderStatusText(t.status)}
                        </div>
                        <p className="text-sm font-medium text-slate-900 dark:text-slate-100 mt-1 line-clamp-2">
                          {t.objective}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                          {t.customer_name || 'System Operations'} · {t.source_channel} · {formatTimestamp(t.created_at)}
                        </p>
                      </button>
                    ))}
                </div>

                <div className="xl:col-span-7 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
                  {!activeTask ? (
                    <p className="text-sm text-slate-500">Select a task to inspect its execution timeline.</p>
                  ) : (
                    <div className="space-y-6">
                      <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                            {activeTask.id} · {activeTask.intent} · Urgency: {activeTask.urgency}
                          </span>
                          {renderStatusText(activeTask.status)}
                        </div>
                        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 mt-2">
                          {activeTask.objective}
                        </h2>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                          Agents involved: {(JSON.parse(activeTask.assigned_agents_json || '[]') as string[]).join(', ')}
                        </p>
                      </div>

                      <div>
                        <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-3">
                          Execution Timeline
                        </h3>
                        <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
                          {(JSON.parse(activeTask.execution_plan_json || '[]') as ExecutionStep[]).map((step) => (
                            <div key={step.stepNumber} className="p-3.5 text-sm">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-medium text-slate-900 dark:text-slate-100">
                                  {step.stepNumber}. {step.agent} — <span className="font-mono text-xs">{step.toolName}</span>
                                </span>
                                {renderStatusText(step.status)}
                              </div>
                              {step.resultSummary && (
                                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 font-mono break-all">
                                  {step.resultSummary}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>

                      {activeTask.actions && activeTask.actions.length > 0 && (
                        <div>
                          <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-3">
                            Recorded Tool Calls ({activeTask.actions.length})
                          </h3>
                          <div className="space-y-2">
                            {activeTask.actions.map((act) => (
                              <div key={act.id} className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs">
                                <div className="flex items-center justify-between font-mono">
                                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                                    {act.agent_name} · {act.tool_name}
                                  </span>
                                  <span className="text-slate-500 tabular-nums">{act.duration_ms}ms · {act.status}</span>
                                </div>
                                <p className="mt-1 text-slate-600 dark:text-slate-400 font-mono break-all">
                                  Input: {act.input_json}
                                </p>
                                <p className="mt-1 text-slate-600 dark:text-slate-400 font-mono break-all">
                                  Output: {act.output_json}
                                </p>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {activeTask.verification_result_json && (
                        <div className="p-4 rounded-md border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30">
                          <h3 className="text-xs font-semibold text-emerald-800 dark:text-emerald-300 mb-2">
                            Independent Verification Result
                          </h3>
                          <pre className="text-xs font-mono text-emerald-900 dark:text-emerald-200 overflow-x-auto">
                            {JSON.stringify(JSON.parse(activeTask.verification_result_json), null, 2)}
                          </pre>
                        </div>
                      )}

                      {activeTask.final_result && (
                        <div>
                          <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5">
                            Final Response / Outcome
                          </h3>
                          <p className="text-sm text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                            {activeTask.final_result}
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* 3. APPROVAL CENTER */}
            {activeSection === 'approvals' && (
              <div className="space-y-4">
                {approvals.length === 0 ? (
                  <div className="p-8 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm text-slate-500">
                    No approval requests recorded yet.
                  </div>
                ) : (
                  approvals.map((apr) => (
                    <div
                      key={apr.id}
                      className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5"
                    >
                      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-slate-500 dark:text-slate-400">
                            <span>{apr.id}</span>
                            <span>·</span>
                            <span>{apr.action_type}</span>
                            <span>·</span>
                            <span>Risk: {apr.risk_level}</span>
                            <span>·</span>
                            {renderStatusText(apr.status)}
                          </div>
                          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">{apr.title}</h3>
                          <p className="text-sm text-slate-600 dark:text-slate-300">{apr.reason}</p>
                          <p className="text-xs font-mono text-slate-500 dark:text-slate-400 break-all">
                            Payload: {apr.proposed_payload_json}
                          </p>
                          {apr.decision_notes && (
                            <p className="text-xs text-slate-600 dark:text-slate-300 pt-1">
                              Owner notes: {apr.decision_notes}
                            </p>
                          )}
                        </div>

                        {apr.status === 'PENDING' && (
                          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                            <input
                              type="text"
                              value={decisionNotes[apr.id] || ''}
                              onChange={(e) => setDecisionNotes((prev) => ({ ...prev, [apr.id]: e.target.value }))}
                              placeholder="Optional decision note"
                              className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                            />
                            <button
                              type="button"
                              disabled={busyAction === apr.id}
                              onClick={() => handleDecision(apr.id, 'APPROVED')}
                              className="px-3.5 py-2 text-xs font-medium rounded-md bg-emerald-700 text-white hover:bg-emerald-800 inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Approve & Resume</span>
                            </button>
                            <button
                              type="button"
                              disabled={busyAction === apr.id}
                              onClick={() => handleDecision(apr.id, 'REJECTED')}
                              className="px-3.5 py-2 text-xs font-medium rounded-md border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>Reject</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {/* 4. CUSTOMERS */}
            {activeSection === 'customers' && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-3 px-4 font-medium">Customer</th>
                      <th className="py-3 px-4 font-medium">Channel</th>
                      <th className="py-3 px-4 font-medium">Tier</th>
                      <th className="py-3 px-4 font-medium text-right">Orders</th>
                      <th className="py-3 px-4 font-medium text-right">Lifetime Spend</th>
                      <th className="py-3 px-4 font-medium text-right">Open Issues</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {customers
                      .filter((c) => !searchQuery || c.name.toLowerCase().includes(searchQuery.toLowerCase()))
                      .map((c) => (
                        <tr key={c.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-3 px-4">
                            <p className="font-medium text-slate-900 dark:text-slate-100">{c.name}</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">{c.email} · {c.phone}</p>
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">{c.preferred_channel}</td>
                          <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">{c.loyalty_tier}</td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums">{c.order_count ?? 0}</td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums">{formatMoney(c.lifetime_spend_cents)}</td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums">{c.open_issues ?? 0}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* 5. PRODUCTS */}
            {activeSection === 'products' && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-3 px-4 font-medium">Product</th>
                      <th className="py-3 px-4 font-medium">SKU</th>
                      <th className="py-3 px-4 font-medium">Category</th>
                      <th className="py-3 px-4 font-medium text-right">Price</th>
                      <th className="py-3 px-4 font-medium text-right">Return Window</th>
                      <th className="py-3 px-4 font-medium text-right">On Hand</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {products.map((p) => (
                      <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100">{p.name}</td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-500">{p.sku}</td>
                        <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">{p.category}</td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">{formatMoney(p.price_cents)}</td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">{p.return_window_days}d</td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">{p.quantity_on_hand ?? 0}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* 6. INVENTORY */}
            {activeSection === 'inventory' && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-3 px-4 font-medium">SKU / Product</th>
                      <th className="py-3 px-4 font-medium text-right">Available</th>
                      <th className="py-3 px-4 font-medium text-right">Threshold</th>
                      <th className="py-3 px-4 font-medium">Status</th>
                      <th className="py-3 px-4 font-medium text-right">Adjust Stock</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {products.map((p) => {
                      const avail = (p.quantity_on_hand ?? 0) - (p.reserved_quantity ?? 0);
                      const isLow = avail <= (p.reorder_threshold ?? 8);
                      return (
                        <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-3 px-4">
                            <p className="font-medium text-slate-900 dark:text-slate-100">{p.name}</p>
                            <p className="text-xs font-mono text-slate-500">{p.sku}</p>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums">{avail}</td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums">{p.reorder_threshold}</td>
                          <td className="py-3 px-4">
                            {renderStatusText(avail === 0 ? 'OUT_OF_STOCK' : isLow ? 'LOW_STOCK' : 'HEALTHY')}
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="inline-flex items-center gap-2">
                              <input
                                type="number"
                                min={0}
                                value={stockDrafts[p.id] ?? String(p.quantity_on_hand ?? 0)}
                                onChange={(e) => setStockDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))}
                                className="w-20 px-2 py-1 text-xs font-mono tabular-nums rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-right"
                              />
                              <button
                                type="button"
                                disabled={busyAction === `inv-${p.id}`}
                                onClick={() => handleAdjustInventory(p.id)}
                                className="px-2.5 py-1 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                              >
                                Update & Scan
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* 7. ORDERS */}
            {activeSection === 'orders' && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-3 px-4 font-medium">Order</th>
                      <th className="py-3 px-4 font-medium">Customer</th>
                      <th className="py-3 px-4 font-medium">Status</th>
                      <th className="py-3 px-4 font-medium">Tracking</th>
                      <th className="py-3 px-4 font-medium text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {orders.map((o) => (
                      <tr key={o.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-3 px-4 font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                          {o.order_number}
                        </td>
                        <td className="py-3 px-4">
                          <p className="text-slate-900 dark:text-slate-100">{o.customer_name}</p>
                          <p className="text-xs text-slate-500">{o.customer_email}</p>
                        </td>
                        <td className="py-3 px-4">{renderStatusText(o.status)}</td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-600 dark:text-slate-400">
                          {o.carrier ? `${o.carrier} · ${o.tracking_number}` : 'Pending'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">{formatMoney(o.total_cents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* 8. COMPLAINTS & RETURNS */}
            {activeSection === 'complaints' && (
              <div className="space-y-8">
                <section>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-3">
                    Return Requests ({returns.length})
                  </h2>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                        <tr>
                          <th className="py-3 px-4 font-medium">Return ID</th>
                          <th className="py-3 px-4 font-medium">Order / Customer</th>
                          <th className="py-3 px-4 font-medium">Reason</th>
                          <th className="py-3 px-4 font-medium">Status</th>
                          <th className="py-3 px-4 font-medium">Verified At</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {returns.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="py-6 px-4 text-slate-500 text-center">
                              No return requests logged yet. Try the Customer Storefront return scenario.
                            </td>
                          </tr>
                        ) : (
                          returns.map((r) => (
                            <tr key={String(r.id)}>
                              <td className="py-3 px-4 font-mono text-xs">{String(r.id)}</td>
                              <td className="py-3 px-4">
                                <span className="font-mono text-xs">{String(r.order_number)}</span> · {String(r.customer_name)}
                              </td>
                              <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">{String(r.reason)}</td>
                              <td className="py-3 px-4">{renderStatusText(String(r.status))}</td>
                              <td className="py-3 px-4 font-mono text-xs text-slate-500">
                                {r.verified_at ? formatTimestamp(String(r.verified_at)) : 'Unverified'}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-3">
                    Complaints & Escalation Tickets ({complaints.length})
                  </h2>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
                    {complaints.length === 0 ? (
                      <p className="p-6 text-sm text-slate-500">No active complaints.</p>
                    ) : (
                      complaints.map((cmp) => (
                        <div key={String(cmp.id)} className="p-4 flex items-center justify-between gap-4">
                          <div>
                            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                              {String(cmp.id)} · {String(cmp.customer_name)} ({String(cmp.category)})
                            </p>
                            <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">{String(cmp.description)}</p>
                          </div>
                          {renderStatusText(String(cmp.status))}
                        </div>
                      ))
                    )}
                  </div>
                </section>
              </div>
            )}

            {/* 9. SALES & LEADS */}
            {activeSection === 'leads' && (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Sales Leads ({leads.length})</h2>
                  </div>
                  <div className="divide-y divide-slate-200 dark:divide-slate-800">
                    {leads.map((l) => (
                      <div key={String(l.id)} className="p-4 flex items-start justify-between gap-4">
                        <div>
                          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                            {String(l.customer_name)} · {String(l.id)}
                          </p>
                          <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">{String(l.interest)}</p>
                          <p className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
                            Budget: {l.budget_cents ? formatMoney(Number(l.budget_cents)) : 'Not specified'} · Consent:{' '}
                            {l.marketing_opt_in ? 'Opted in' : 'Opted out'}
                          </p>
                        </div>
                        {renderStatusText(String(l.status))}
                      </div>
                    ))}
                  </div>
                </section>

                <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Scheduled Follow-ups ({followups.length})
                    </h2>
                  </div>
                  <div className="divide-y divide-slate-200 dark:divide-slate-800">
                    {followups.map((f) => (
                      <div key={String(f.id)} className="p-4">
                        <div className="flex items-center justify-between">
                          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                            {String(f.customer_name)} · {String(f.channel)}
                          </p>
                          {renderStatusText(String(f.status))}
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">{String(f.message_preview)}</p>
                        <p className="text-xs font-mono text-slate-500 mt-1">
                          Scheduled: {formatTimestamp(String(f.scheduled_for))}
                        </p>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            )}

            {/* 10. AI EMPLOYEES */}
            {activeSection === 'employees' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {AI_ROSTER.map((emp) => (
                  <div
                    key={emp.name}
                    className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3"
                  >
                    <div>
                      <p className="text-xs text-slate-500 dark:text-slate-400">{emp.role}</p>
                      <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 mt-0.5">{emp.name}</h3>
                    </div>
                    <p className="text-xs font-mono text-slate-600 dark:text-slate-300">
                      Tools: {emp.tools.join(' · ')}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800">
                      Guardrail: {emp.boundary}
                    </p>
                  </div>
                ))}
              </div>
            )}

            {/* 11. AUDIT HISTORY */}
            {activeSection === 'audit' && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-3 px-4 font-medium">Timestamp</th>
                      <th className="py-3 px-4 font-medium">Actor</th>
                      <th className="py-3 px-4 font-medium">Event</th>
                      <th className="py-3 px-4 font-medium">Entity</th>
                      <th className="py-3 px-4 font-medium">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-mono">
                    {auditLogs.map((log) => (
                      <tr key={String(log.id)}>
                        <td className="py-2.5 px-4 whitespace-nowrap text-slate-500">{formatTimestamp(String(log.created_at))}</td>
                        <td className="py-2.5 px-4 whitespace-nowrap">{String(log.actor_id)}</td>
                        <td className="py-2.5 px-4 whitespace-nowrap font-semibold text-slate-900 dark:text-slate-100">
                          {String(log.event_type)}
                        </td>
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          {String(log.entity_type)}:{String(log.entity_id)}
                        </td>
                        <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400 break-all max-w-md">
                          {String(log.details_json)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* 12. BUSINESS SETTINGS + WHATSAPP CLOUD API */}
            {activeSection === 'settings' && settingsData && (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-8 items-start">
                <form
                  onSubmit={handleSaveSettings}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5"
                >
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Business Policy & Automation Rules
                  </h2>

                  <div>
                    <label htmlFor="return-window" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Return Eligibility Window (Days)
                    </label>
                    <input
                      id="return-window"
                      type="number"
                      min={1}
                      max={365}
                      value={policyWindow}
                      onChange={(e) => setPolicyWindow(Number(e.target.value))}
                      className="w-32 px-3 py-2 text-sm font-mono tabular-nums rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>

                  <label className="flex items-center gap-2.5 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoStandardReturns}
                      onChange={(e) => setAutoStandardReturns(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    <span>Auto-approve standard policy returns (refunds always require owner approval)</span>
                  </label>

                  <label className="flex items-center gap-2.5 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={lowStockEnabled}
                      onChange={(e) => setLowStockEnabled(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    <span>Enable proactive Operations Agent low-stock monitoring</span>
                  </label>

                  <div>
                    <label htmlFor="policy-summary" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Return Policy Summary
                    </label>
                    <textarea
                      id="policy-summary"
                      rows={3}
                      value={policySummary}
                      onChange={(e) => setPolicySummary(e.target.value)}
                      className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={busyAction === 'save-settings'}
                    className="px-4 py-2 text-sm font-medium rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50"
                  >
                    Save Policy Settings
                  </button>
                </form>

                {/* Official WhatsApp Business Platform Cloud API Panel */}
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
                  <div className="flex items-center justify-between">
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                      <MessageSquare className="w-4 h-4 text-slate-400" />
                      <span>WhatsApp Business Cloud API</span>
                    </h2>
                    <span className="text-xs font-mono text-slate-500">
                      {settingsData.whatsappStatus.cloudApiConfigured ? 'Live Credentials Active' : 'Webhook Ready · Secrets Pending'}
                    </span>
                  </div>

                  <div className="text-xs space-y-1.5 text-slate-600 dark:text-slate-300 font-mono bg-slate-50 dark:bg-slate-950 p-3.5 rounded-md border border-slate-200 dark:border-slate-800">
                    <p>Webhook Endpoint: /api/webhooks/whatsapp</p>
                    <p>HMAC Signature Check (X-Hub-Signature-256): {settingsData.whatsappStatus.webhookSecretConfigured ? 'Configured' : 'Set WHATSAPP_APP_SECRET'}</p>
                    <p>Outbound Graph API Token: {settingsData.whatsappStatus.cloudApiConfigured ? 'Configured' : 'Set WHATSAPP_ACCESS_TOKEN & WHATSAPP_PHONE_NUMBER_ID'}</p>
                  </div>

                  <form onSubmit={handleSimulateWhatsApp} className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Test Normalized WhatsApp Webhook & Deduplication
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <input
                        type="text"
                        value={waPhone}
                        onChange={(e) => setWaPhone(e.target.value)}
                        placeholder="+15550192834"
                        className="px-3 py-2 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                      <input
                        type="text"
                        value={waMsgId}
                        onChange={(e) => setWaMsgId(e.target.value)}
                        placeholder="wamid.demo_1001"
                        className="px-3 py-2 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>
                    <input
                      type="text"
                      value={waMessage}
                      onChange={(e) => setWaMessage(e.target.value)}
                      placeholder="Inbound WhatsApp customer message"
                      className="w-full px-3 py-2 text-sm rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                    <button
                      type="submit"
                      disabled={busyAction === 'wa-sim'}
                      className="px-4 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      {busyAction === 'wa-sim' ? 'Processing...' : 'Ingest WhatsApp Event'}
                    </button>
                  </form>

                  {waResponse && (
                    <pre className="text-xs font-mono p-3 rounded-md bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 overflow-x-auto text-slate-800 dark:text-slate-200">
                      {waResponse}
                    </pre>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
};
