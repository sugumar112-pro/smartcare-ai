# SMARTCARE AI — Autonomous AI Business Employee

> **Don't Just Respond. Resolve.**

SMARTCARE AI is a full-stack multi-agent business automation platform for small and medium-sized businesses, uniting a customer storefront & support portal, official WhatsApp Business Platform Cloud API webhook ingestion, and an authenticated Business Owner Command Center around one shared SQLite database, permission engine, and stateful orchestration engine.

## Architecture

- **Frontend**: React 19 + TypeScript + Tailwind CSS v4 (Light & Dark themes)
- **Backend**: Express + TypeScript (`server.ts`) serving `/api/*` and Vite middleware on port `3000`
- **Database**: SQLite (`node:sqlite`) with 19 normalized, tenant-isolated tables (`businesses`, `users`, `customers`, `customer_channel_identities`, `conversations`, `messages`, `products`, `inventory`, `orders`, `order_items`, `complaints`, `return_requests`, `sales_leads`, `followups`, `agent_tasks`, `agent_actions`, `approvals`, `audit_logs`, `business_settings`)
- **AI Orchestration**: Server-side `@google/genai` (`gemini-4-hydrogen`) structured tool calling across the Central Manager Agent and 7 specialized agents:
  1. Product Agent
  2. Order Management Agent
  3. Complaint and Returns Agent
  4. Sales Agent
  5. Customer Intelligence Agent
  6. Operations Agent (proactive monitoring & replenishment proposals)
  7. Verification Agent (independent post-write database verification)

## Setup & Configuration

1. Copy `.env.example` to `.env` (or configure secrets in **Settings > Secrets**):
   - `GEMINI_API_KEY`: Required for live Gemini AI orchestration.
   - `ADMIN_PASSCODE` (optional): Server-side owner passcode override. If unset, claim your owner password directly in the **Owner Console** first-run setup screen.
   - `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` (optional): Required only when connecting a live Meta WhatsApp Business Cloud API webhook.

2. Install dependencies and run:
   ```bash
   npm install
   npm run dev
   ```

3. Run automated tests (14+ end-to-end scenarios):
   ```bash
   npm test
   ```

4. Build and start for production:
   ```bash
   npm run build
   npm start
   ```
