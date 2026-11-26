import { useEffect, useState } from 'react';
import { CustomerPortal } from './components/CustomerPortal';
import { OwnerAuthGate } from './components/OwnerAuthGate';
import { OwnerDashboard } from './components/OwnerDashboard';
import type { OwnerSection, WorkspaceMode } from './types/smartcare';

export default function App() {
  const [workspace, setWorkspace] = useState<WorkspaceMode>('customer');
  const [ownerSection, setOwnerSection] = useState<OwnerSection>('overview');
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [ownerSession, setOwnerSession] = useState<{
    token: string;
    user: { name: string; email: string; role: string };
  } | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  const navigateOwnerSection = (section: OwnerSection) => {
    setOwnerSection(section);
    setWorkspace('owner');
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="mx-auto max-w-[1440px] flex items-center justify-between gap-8 px-6 py-3.5">
          {/* Zone 1: Single text wordmark */}
          <button
            type="button"
            onClick={() => setWorkspace('customer')}
            className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
          >
            SMARTCARE AI
          </button>

          {/* Zone 2: 4 concise single-line navigation links */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300">
            <button
              type="button"
              onClick={() => setWorkspace('customer')}
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-white ${
                workspace === 'customer' ? 'text-slate-900 dark:text-white underline underline-offset-8' : ''
              }`}
            >
              Customer Store
            </button>
            <button
              type="button"
              onClick={() => navigateOwnerSection('overview')}
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-white ${
                workspace === 'owner' && ownerSection === 'overview'
                  ? 'text-slate-900 dark:text-white underline underline-offset-8'
                  : ''
              }`}
            >
              Owner Console
            </button>
            <button
              type="button"
              onClick={() => navigateOwnerSection('tasks')}
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-white ${
                workspace === 'owner' && ownerSection === 'tasks'
                  ? 'text-slate-900 dark:text-white underline underline-offset-8'
                  : ''
              }`}
            >
              Agent Tasks
            </button>
            <button
              type="button"
              onClick={() => navigateOwnerSection('approvals')}
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-white ${
                workspace === 'owner' && ownerSection === 'approvals'
                  ? 'text-slate-900 dark:text-white underline underline-offset-8'
                  : ''
              }`}
            >
              Approval Center
            </button>
          </nav>

          {/* Zone 3: Single primary action */}
          <div className="shrink-0">
            <button
              type="button"
              onClick={() => setWorkspace(workspace === 'customer' ? 'owner' : 'customer')}
              className="px-4 py-2 text-xs font-medium rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0"
            >
              {workspace === 'customer' ? 'Owner Console' : 'Customer Store'}
            </button>
          </div>
        </div>
      </header>

      {workspace === 'customer' ? (
        <CustomerPortal />
      ) : !ownerSession ? (
        <OwnerAuthGate
          onAuthenticated={(token, user) => {
            setOwnerSession({ token, user });
          }}
        />
      ) : (
        <OwnerDashboard
          token={ownerSession.token}
          user={ownerSession.user}
          activeSection={ownerSection}
          onSelectSection={setOwnerSection}
          theme={theme}
          onToggleTheme={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
          onSignOut={() => setOwnerSession(null)}
        />
      )}
    </div>
  );
}
