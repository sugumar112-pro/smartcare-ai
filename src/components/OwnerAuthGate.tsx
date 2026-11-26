import React, { useEffect, useState } from 'react';
import { Lock, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface AuthStatusResponse {
  businessId: string;
  ownerEmail: string;
  ownerName: string;
  requiresFirstRunSetup: boolean;
  envPasscodeOverrideActive: boolean;
}

interface OwnerAuthGateProps {
  onAuthenticated: (token: string, user: { name: string; email: string; role: string }) => void;
}

export const OwnerAuthGate: React.FC<OwnerAuthGateProps> = ({ onAuthenticated }) => {
  const [status, setStatus] = useState<AuthStatusResponse | null>(null);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    apiRequest<AuthStatusResponse>('/api/auth/status?businessId=biz_vesper')
      .then((res) => {
        if (active) setStatus(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load authentication state.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (status?.requiresFirstRunSetup) {
      if (password.length < 8) {
        setError('Please choose a password of at least 8 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const endpoint = status?.requiresFirstRunSetup ? '/api/auth/claim-owner' : '/api/auth/owner-login';
      const res = await apiRequest<{ token: string; user: { name: string; email: string; role: string } }>(endpoint, {
        method: 'POST',
        body: { businessId: 'biz_vesper', password },
      });
      onAuthenticated(res.token, res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-md py-20 px-6">
        <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-8 animate-pulse">
          <div className="h-5 w-40 bg-slate-200 dark:bg-slate-800 rounded mb-4" />
          <div className="h-10 w-full bg-slate-100 dark:bg-slate-800 rounded mb-3" />
          <div className="h-10 w-full bg-slate-100 dark:bg-slate-800 rounded" />
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md py-16 px-6">
      <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 flex items-center justify-center shrink-0">
            {status?.requiresFirstRunSetup ? <ShieldCheck className="w-5 h-5" /> : <Lock className="w-5 h-5" />}
          </div>
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {status?.requiresFirstRunSetup ? 'Claim Owner Access' : 'Owner Command Center'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {status?.ownerName} · {status?.ownerEmail}
            </p>
          </div>
        </div>

        <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed mb-6">
          {status?.requiresFirstRunSetup
            ? 'Set an owner password for Vesper Apparel Co. to secure approvals, audit logs, and business settings. This one-time setup locks automatically once claimed.'
            : status?.envPasscodeOverrideActive
            ? 'Enter your configured ADMIN_PASSCODE secret to access the owner dashboard.'
            : 'Sign in with your claimed owner password to manage approvals, agent workflows, and live operations.'}
        </p>

        {error && (
          <div
            role="alert"
            className="mb-4 p-3 rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="owner-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              {status?.requiresFirstRunSetup ? 'Create Owner Password' : 'Owner Password / Passcode'}
            </label>
            <input
              id="owner-password"
              type="password"
              required
              autoComplete={status?.requiresFirstRunSetup ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 8 characters"
              className="w-full px-3.5 py-2.5 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-slate-100"
            />
          </div>

          {status?.requiresFirstRunSetup && (
            <div>
              <label htmlFor="owner-password-confirm" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Confirm Password
              </label>
              <input
                id="owner-password-confirm"
                type="password"
                required
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
                className="w-full px-3.5 py-2.5 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-slate-100"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 px-4 text-sm font-medium rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors disabled:opacity-50"
          >
            {submitting
              ? 'Verifying...'
              : status?.requiresFirstRunSetup
              ? 'Claim Owner Console'
              : 'Sign In to Owner Console'}
          </button>
        </form>
      </div>
    </div>
  );
};
