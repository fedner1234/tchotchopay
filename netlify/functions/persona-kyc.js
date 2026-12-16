// netlify/functions/persona-kyc.js  — PROPOSED REPLACEMENT (Phase 1, finding F-9). NOT APPLIED.
//
// What changed versus GitHub main:
//   1. Every non-webhook action requires a verified session (lib/auth.verifySessionToken). userId ALWAYS comes
//      from the session. A client-supplied userId/inquiryId is never used for an ownership decision.
//   2. Ownership: an inquiry may only be created/checked for the session user. The inquiry id is read from the
//      user's own row (users.kyc_inquiry_id), and Persona's reference-id (+ template id) must equal that user.
//   3. Webhook: signature uses Persona's real format (t=<ts>,v1=<hmac of "<ts>.<raw body>">, any v1 may match,
//      5-minute tolerance). The verified event only identifies the inquiry; its status is IGNORED. The inquiry is
//      re-fetched from Persona and must equal the id WE stored for that user, carry that user's reference-id and
//      OUR template id; the CURRENT Persona status is what gets applied. Persona errors/timeouts => 500, no change.
//   4. Rate limiting uses lib/rate-limit (Upstash Redis when configured) by IP and by user. No in-memory store here.
//   5. Wallet creation (ensureWalletForUser) is reachable only after an approval that passed 1–3.
//   6. Generic error messages (no upstream/internal text sent to the browser). Never downgrades an approved user.
// Frontend must send "Authorization: Bearer <session token>" (see frontend-kyc-auth-change.md).

const nodeCrypto = require('crypto');
const { verifySessionToken } = require('./lib/auth');
const { isRateLimited } = require('./lib/rate-limit');
const { ensureWalletForUser } = require('./lib/circle-wallet-create');

const PERSONA_BASE = 'https://withpersona.com/api/v1';
const WEBHOOK_TOLERANCE_SEC = 300;
// Fail closed: only Persona's 'approved' (the decision made after the template's checks/review) grants KYC.
// 'completed' only means the person finished the flow; it does NOT mean the checks passed. It is accepted only if
// PERSONA_ACCEPT_COMPLETED=true is set deliberately (for a template that has no decisioning step).
const approvingStatuses = () => (process.env.PERSONA_ACCEPT_COMPLETED === 'true' ? ['approved', 'completed'] : ['approved']);
const FAILING_STATUSES = ['failed', 'declined'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INQ_RE = /^inq_[A-Za-z0-9]{10,64}$/;

const ALLOWED_ORIGINS = [
  'https://tchotchopay.com',
  'https://www.tchotchopay.com',
];

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : 'https://tchotchopay.com',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  };
}
const respond = (headers, code, obj) => ({ statusCode: code, headers, body: JSON.stringify(obj) });

// ── env is read at call time (testable, no module-level secret copies) ──────────────────────
const env = (k) => process.env[k];

// ── Supabase (service role, server side only) ────────────────────────────────────────────────
async function sb(method, path, body) {
  const res = await fetch(`${env('SUPABASE_URL')}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: env('SUPABASE_SERVICE_KEY'), Authorization: `Bearer ${env('SUPABASE_SERVICE_KEY')}`,
      'Content-Type': 'application/json', Prefer: method === 'GET' ? 'return=representation' : 'return=minimal',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`db ${method} ${res.status}`);
  return method === 'GET' ? res.json() : null;
}
async function getUser(userId) {
  if (!UUID_RE.test(userId)) return null;
  const rows = await sb('GET', `users?id=eq.${encodeURIComponent(userId)}&select=id,email,full_name,kyc_status,kyc_inquiry_id&limit=1`);
  return rows && rows[0] ? rows[0] : null;
}
const updateUser = (userId, fields) => sb('PATCH', `users?id=eq.${encodeURIComponent(userId)}`, fields);

// ── Persona (only called with ids we stored, never with attacker-chosen ids) ─────────────────
const PERSONA_TIMEOUT_MS = 6000;   // Netlify functions have a ~10s budget; a slow Persona must fail closed, not hang
async function persona(method, path, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PERSONA_TIMEOUT_MS);
  try {
    const res = await fetch(`${PERSONA_BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${env('PERSONA_API_KEY')}`, 'Persona-Version': '2023-01-05', 'Content-Type': 'application/json', Accept: 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: ctrl.signal,
    });
    let data = {}; try { data = await res.json(); } catch { /* non-JSON */ }
    if (!res.ok) throw new Error(`persona ${res.status}`);
    return data;
  } finally { clearTimeout(timer); }
}
// An inquiry belongs to a user only if Persona's reference-id and template id both match what we issued.
function inquiryBelongsTo(inq, userId) {
  const attrs = inq?.attributes || {};
  const tmpl = inq?.relationships?.['inquiry-template']?.data?.id || inq?.relationships?.['inquiry_template']?.data?.id || null;
  return attrs['reference-id'] === userId && !!tmpl && tmpl === env('PERSONA_TEMPLATE_ID');
}

// ── webhook signature: Persona-Signature: t=<unix>,v1=<hex>[ t=<unix>,v1=<hex> …] ────────────
function verifyWebhookSignature(rawBody, header, nowMs) {
  const secret = env('PERSONA_WEBHOOK_SECRET');
  if (!secret || !header || typeof header !== 'string') return false;
  for (const part of header.trim().split(/\s+/)) {
    const kv = Object.fromEntries(part.split(',').map(p => p.split('=')).filter(a => a.length === 2));
    const t = Number(kv.t), v1 = kv.v1;
    if (!Number.isFinite(t) || !v1 || !/^[0-9a-f]{64}$/i.test(v1)) continue;
    if (Math.abs((nowMs / 1000) - t) > WEBHOOK_TOLERANCE_SEC) continue;
    const expected = nodeCrypto.createHmac('sha256', secret).update(`${kv.t}.${rawBody}`).digest();
    const got = Buffer.from(v1, 'hex');
    if (got.length === expected.length && nodeCrypto.timingSafeEqual(got, expected)) return true;
  }
  return false;
}

// ── applying a verified Persona result to OUR user row ────────────────────────────────────────
async function applyStatus(user, inquiryId, status) {
  if (approvingStatuses().includes(status)) {
    if (user.kyc_status !== 'approved') {
      await updateUser(user.id, { kyc_status: 'approved', kyc_inquiry_id: inquiryId, kyc_completed_at: new Date().toISOString() });
    }
    try { await ensureWalletForUser(user.id); }            // idempotent; itself requires approved KYC and no existing wallet
    catch (e) { console.error('[persona-kyc] wallet creation after KYC failed'); }
    return 'approved';
  }
  if (FAILING_STATUSES.includes(status)) {
    if (user.kyc_status !== 'approved') await updateUser(user.id, { kyc_status: 'failed' });   // never downgrade an approved user
    return 'failed';
  }
  return status || 'pending';
}

exports.handler = async (event) => {
  const h = event.headers || {};
  const origin = h.origin || h.Origin || '';
  const headers = corsHeaders(origin);
  const ip = h['x-nf-client-connection-ip'] || (h['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';

  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' };
  if (event.httpMethod !== 'POST') return respond(headers, 405, { error: 'Method not allowed' });

  // ── Webhook path (signature required; no session) ───────────────────────────────────────────
  const sigHeader = h['persona-signature'] || h['Persona-Signature'];
  if (sigHeader) {
    if (await isRateLimited(`rl:persona_wh:${ip}`, 120, 60)) return { statusCode: 429, body: 'Too many requests' };
    const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
    if (!verifyWebhookSignature(raw, sigHeader, Date.now())) return { statusCode: 401, body: 'Invalid signature' };
    let payload; try { payload = JSON.parse(raw); } catch { return { statusCode: 400, body: 'Bad request' }; }
    // The signed event is only a *hint* about which inquiry/user changed. Nothing in it decides approval:
    // its status (which may be stale or replayed) is ignored; we re-fetch the inquiry from Persona and apply THAT.
    const name = payload?.data?.attributes?.name;
    const evInq = payload?.data?.attributes?.payload?.data;
    const inquiryId = evInq?.id;
    const referenceId = evInq?.attributes?.['reference-id'];
    if (!['inquiry.completed', 'inquiry.approved', 'inquiry.failed', 'inquiry.declined'].includes(name)
        || typeof inquiryId !== 'string' || !INQ_RE.test(inquiryId) || typeof referenceId !== 'string' || !UUID_RE.test(referenceId)) {
      return { statusCode: 200, body: 'ignored' };
    }
    if (!env('PERSONA_API_KEY') || !env('PERSONA_TEMPLATE_ID')) { console.error('[persona-kyc] webhook: Persona not configured'); return { statusCode: 503, body: 'unavailable' }; }
    try {
      const user = await getUser(referenceId);
      // must be the inquiry WE issued to THIS user
      if (!user || user.kyc_inquiry_id !== inquiryId) {
        console.warn('[persona-kyc] webhook ignored: inquiry/user mismatch');
        return { statusCode: 200, body: 'ignored' };
      }
      // authoritative state straight from Persona (server-side credential, our stored id only)
      const authoritative = (await persona('GET', `/inquiries/${user.kyc_inquiry_id}`)).data;
      if (!authoritative || typeof authoritative !== 'object') throw new Error('no inquiry data from Persona');   // unusable response => 500 => retry, no change
      if (authoritative.id !== user.kyc_inquiry_id || !inquiryBelongsTo(authoritative, user.id)) {
        console.warn('[persona-kyc] webhook ignored: Persona inquiry does not match user/template');
        return { statusCode: 200, body: 'ignored' };
      }
      await applyStatus(user, user.kyc_inquiry_id, authoritative.attributes?.status);   // CURRENT status, never the event's
    } catch (e) {
      // Persona unreachable / timeout / DB error: change nothing and return 5xx so Persona retries later (fail closed)
      console.error('[persona-kyc] webhook processing error');
      return { statusCode: 500, body: 'error' };
    }
    return { statusCode: 200, body: 'ok' };
  }

  // ── Authenticated API path ──────────────────────────────────────────────────────────────────
  if (await isRateLimited(`rl:persona_ip:${ip}`, 20, 60)) return respond(headers, 429, { error: 'Too many requests' });

  const authHeader = (h.authorization || h.Authorization || '').trim();
  const token = /^bearer\s+/i.test(authHeader) ? authHeader.replace(/^bearer\s+/i, '').trim() : '';
  const userId = verifySessionToken(token);                    // the ONLY source of identity
  if (!userId) return respond(headers, 401, { error: 'Authentication required' });
  if (await isRateLimited(`rl:persona_user:${userId}`, 10, 60)) return respond(headers, 429, { error: 'Too many requests' });

  if (!env('PERSONA_API_KEY') || !env('PERSONA_TEMPLATE_ID')) return respond(headers, 503, { error: 'Identity verification is temporarily unavailable.' });

  let body;
  try { body = JSON.parse(event.body || '{}'); if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('x'); }
  catch { return respond(headers, 400, { error: 'Invalid request' }); }
  const action = body.action;

  // Client-supplied identifiers may only ever be compared, never trusted.
  if (body.userId !== undefined && body.userId !== userId) return respond(headers, 403, { error: 'Access denied' });

  try {
    const user = await getUser(userId);
    if (!user) return respond(headers, 404, { error: 'Account not found' });

    if (action === 'createInquiry') {
      if (user.kyc_status === 'approved') return respond(headers, 200, { status: 'approved', alreadyVerified: true });

      // resume only OUR stored inquiry, only if Persona says it belongs to this user and is still active
      if (body.existingInquiryId !== undefined && body.existingInquiryId !== user.kyc_inquiry_id) return respond(headers, 403, { error: 'Access denied' });
      if (user.kyc_inquiry_id && INQ_RE.test(user.kyc_inquiry_id)) {
        try {
          const existing = (await persona('GET', `/inquiries/${user.kyc_inquiry_id}`)).data;
          const st = existing?.attributes?.status;
          if (inquiryBelongsTo(existing, userId) && st && !['expired', 'failed', 'declined', 'completed', 'approved', 'needs_review'].includes(st)) {
            const r = await persona('POST', `/inquiries/${user.kyc_inquiry_id}/generate-one-time-link`);
            return respond(headers, 200, { inquiryId: user.kyc_inquiry_id, sessionToken: r?.data?.attributes?.['session-token'] || null, templateId: env('PERSONA_TEMPLATE_ID'), resumed: true });
          }
        } catch { /* fall through to a fresh inquiry */ }
      }

      // profile fields come from OUR database, not from the request
      const parts = String(user.full_name || '').trim().split(/\s+/);
      const data = await persona('POST', '/inquiries', { data: { attributes: {
        'inquiry-template-id': env('PERSONA_TEMPLATE_ID'), 'reference-id': userId,
        fields: { ...(user.email ? { 'email-address': user.email } : {}), ...(parts[0] ? { 'name-first': parts[0] } : {}), ...(parts.length > 1 ? { 'name-last': parts.slice(1).join(' ') } : {}) },
      } } });
      const newId = data?.data?.id;
      if (!newId || !INQ_RE.test(newId)) throw new Error('bad inquiry');
      await updateUser(userId, { kyc_inquiry_id: newId, kyc_status: 'pending' });          // approved users returned above
      return respond(headers, 200, { inquiryId: newId, sessionToken: data?.data?.attributes?.['session-token'] || null, templateId: env('PERSONA_TEMPLATE_ID') });
    }

    if (action === 'checkInquiry') {
      // the inquiry id is OUR stored one; a client-sent id is only compared
      if (!user.kyc_inquiry_id || !INQ_RE.test(user.kyc_inquiry_id)) return respond(headers, 404, { error: 'No verification in progress' });
      if (body.inquiryId !== undefined && body.inquiryId !== user.kyc_inquiry_id) return respond(headers, 403, { error: 'Access denied' });
      const inq = (await persona('GET', `/inquiries/${user.kyc_inquiry_id}`)).data;
      if (!inq || typeof inq !== 'object') throw new Error('no inquiry data from Persona');
      if (inq.id !== user.kyc_inquiry_id || !inquiryBelongsTo(inq, userId)) { console.warn('[persona-kyc] checkInquiry: reference mismatch'); return respond(headers, 403, { error: 'Access denied' }); }
      const result = await applyStatus(user, user.kyc_inquiry_id, inq?.attributes?.status);
      return respond(headers, 200, { inquiryId: user.kyc_inquiry_id, status: result, createdAt: inq?.attributes?.['created-at'] || null });
    }

    return respond(headers, 400, { error: 'Unknown action' });
  } catch (e) {
    console.error('[persona-kyc] error:', action);
    return respond(headers, 500, { error: 'Request failed. Please try again.' });
  }
};

exports._internals = { verifyWebhookSignature, inquiryBelongsTo };
