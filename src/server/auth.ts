import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { SmartCareDb } from './db.ts';
import { hashPassword, verifyPassword } from './seed.ts';

const EPHEMERAL_SIGNING_KEY = crypto.randomBytes(32).toString('hex');

function getSigningKey(): string {
  return process.env.SESSION_SECRET || EPHEMERAL_SIGNING_KEY;
}

export interface SessionClaims {
  sub: string;
  businessId: string;
  role: 'owner' | 'staff' | 'admin' | 'customer';
  name: string;
  email: string;
  exp: number;
}

export interface AuthenticatedRequest extends Request {
  auth?: SessionClaims;
}

export function signSessionToken(claims: Omit<SessionClaims, 'exp'>, ttlSeconds = 43200): string {
  const payload: SessionClaims = {
    ...claims,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningKey())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): SessionClaims | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSigningKey())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionClaims;
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getAuthStatus(db: SmartCareDb, businessId = 'biz_vesper') {
  const owner = db
    .prepare('SELECT id, email, name, password_hash FROM users WHERE business_id = ? AND role = ? LIMIT 1')
    .get(businessId, 'owner') as
    | { id: string; email: string; name: string; password_hash: string | null }
    | undefined;

  const envPasscodeConfigured = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
  const passwordClaimed = Boolean(owner?.password_hash);

  return {
    businessId,
    ownerEmail: owner?.email ?? 'claire@vesperapparel.co',
    ownerName: owner?.name ?? 'Claire Vance',
    requiresFirstRunSetup: !envPasscodeConfigured && !passwordClaimed,
    envPasscodeOverrideActive: envPasscodeConfigured,
  };
}

export function claimOwnerPassword(
  db: SmartCareDb,
  businessId: string,
  password: string
): { ok: true; token: string; user: SessionClaims } | { ok: false; error: string } {
  if (!password || password.length < 8) {
    return { ok: false, error: 'Owner password must be at least 8 characters.' };
  }
  const envPasscode = process.env.ADMIN_PASSCODE?.trim();
  if (envPasscode) {
    return { ok: false, error: 'ADMIN_PASSCODE environment secret is active; sign in with it directly.' };
  }

  const owner = db
    .prepare('SELECT id, email, name, role, password_hash FROM users WHERE business_id = ? AND role = ? LIMIT 1')
    .get(businessId, 'owner') as
    | { id: string; email: string; name: string; role: 'owner'; password_hash: string | null }
    | undefined;

  if (!owner) {
    return { ok: false, error: 'Owner account not found for this business.' };
  }
  if (owner.password_hash) {
    return { ok: false, error: 'Owner credentials have already been claimed. Please sign in.' };
  }

  const hashed = hashPassword(password);
  const result = db
    .prepare(
      `UPDATE users SET password_hash = ?, updated_at = datetime('now')
       WHERE id = ? AND password_hash IS NULL`
    )
    .run(hashed, owner.id);

  if (result.changes === 0) {
    return { ok: false, error: 'Owner credentials were already claimed.' };
  }

  const claims: Omit<SessionClaims, 'exp'> = {
    sub: owner.id,
    businessId,
    role: 'owner',
    name: owner.name,
    email: owner.email,
  };
  const token = signSessionToken(claims);
  return { ok: true, token, user: { ...claims, exp: Math.floor(Date.now() / 1000) + 43200 } };
}

export function authenticateOwner(
  db: SmartCareDb,
  businessId: string,
  password: string
): { ok: true; token: string; user: SessionClaims } | { ok: false; error: string } {
  const owner = db
    .prepare('SELECT id, email, name, role, password_hash FROM users WHERE business_id = ? AND role = ? LIMIT 1')
    .get(businessId, 'owner') as
    | { id: string; email: string; name: string; role: 'owner'; password_hash: string | null }
    | undefined;

  if (!owner) {
    return { ok: false, error: 'Owner account not found.' };
  }

  const envPasscode = process.env.ADMIN_PASSCODE?.trim();
  if (envPasscode) {
    const a = Buffer.from(password, 'utf8');
    const b = Buffer.from(envPasscode, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, error: 'Invalid owner passcode.' };
    }
  } else {
    if (!owner.password_hash) {
      return { ok: false, error: 'Owner credentials are not configured yet. Complete first-run setup first.' };
    }
    if (!verifyPassword(password, owner.password_hash)) {
      return { ok: false, error: 'Invalid owner password.' };
    }
  }

  const claims: Omit<SessionClaims, 'exp'> = {
    sub: owner.id,
    businessId,
    role: 'owner',
    name: owner.name,
    email: owner.email,
  };
  const token = signSessionToken(claims);
  return { ok: true, token, user: { ...claims, exp: Math.floor(Date.now() / 1000) + 43200 } };
}

export function authenticateCustomerSession(
  db: SmartCareDb,
  businessId: string,
  customerId: string
): { ok: true; token: string; customer: { id: string; name: string; email: string } } | { ok: false; error: string } {
  const customer = db
    .prepare('SELECT id, name, email FROM customers WHERE id = ? AND business_id = ?')
    .get(customerId, businessId) as { id: string; name: string; email: string } | undefined;

  if (!customer) {
    return { ok: false, error: 'Customer not found for this business.' };
  }

  const token = signSessionToken({
    sub: customer.id,
    businessId,
    role: 'customer',
    name: customer.name,
    email: customer.email,
  });

  return { ok: true, token, customer };
}

export function requireAuth(roles?: Array<SessionClaims['role']>) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required. Missing Bearer token.' });
      return;
    }
    const token = header.slice('Bearer '.length).trim();
    const claims = verifySessionToken(token);
    if (!claims) {
      res.status(401).json({ error: 'Invalid or expired session token.' });
      return;
    }
    if (roles && !roles.includes(claims.role)) {
      res.status(403).json({ error: 'Insufficient permissions for this resource.' });
      return;
    }
    req.auth = claims;
    next();
  };
}
