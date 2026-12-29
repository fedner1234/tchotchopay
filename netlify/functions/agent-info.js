// netlify/functions/agent-info.js
// TchotchoPay — Return the logged-in agent's profile + float balance.
// Called on page load by agent-dashboard.html to populate live data.
//
// POST /.netlify/functions/agent-info
// Body: { agentToken }
// Returns: { agentName, floatBalance, status, agentId }

const https  = require('https');
const { verifySessionToken } = require('./lib/auth');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY;

const CORS = {
  'Access-Control-Allow-Origin':  'https://tchotchopay.com',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json',
};

function respond(code, body) {
  return { statusCode: code, headers: CORS, body: JSON.stringify(body) };
}

// Returns the matching rows. Rejects on any failure, so an error is never mistaken for "no agent found".
function sbGet(path) {
  return new Promise((resolve, reject) => {
    const url = new URL(SUPABASE_URL);
    const req = https.request(
      { hostname: url.hostname, path: `/rest/v1/${path}`, method: 'GET',
        headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json' } },
      res => {
        let raw = '';
        res.on('data', c => raw += c);
        res.on('error', reject);
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error(`database status ${res.statusCode}`));
          let rows;
          try { rows = JSON.parse(raw); } catch { /* handled below */ }
          if (!Array.isArray(rows)) return reject(new Error('unexpected database reply'));
          resolve(rows);
        });
      }
    );
    req.setTimeout(4000, () => req.destroy(new Error('database timeout')));
    req.on('error', reject);
    req.end();
  });
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return respond(200, {});
  if (event.httpMethod !== 'POST')    return respond(405, { error: 'Method not allowed' });

  let body;
  try { body = JSON.parse(event.body || '{}'); }
  catch { return respond(400, { error: 'Invalid JSON' }); }

  const { agentToken } = body;
  if (!agentToken) return respond(401, { error: 'Agent authentication required.' });

  const agentId = verifySessionToken(agentToken);
  if (!agentId) return respond(401, { error: 'Session expired — please sign in again.' });

  let agent, agentName;
  try {
    // Get agent float record
    [agent] = await sbGet(
      `agent_floats?agent_id=eq.${agentId}&select=status,float_balance,agent_id&limit=1`
    );
    if (!agent) {
      return respond(403, { error: 'Agent account not found. Contact support.' });
    }
    if (agent.status !== 'active') {
      return respond(403, { error: 'Agent account pending approval. Contact support.' });
    }

    // Get agent name from users table
    const [user] = await sbGet(
      `users?id=eq.${agentId}&select=full_name&limit=1`
    );
    agentName = user?.full_name || 'Agent';
  } catch (err) {
    console.error('[agent-info] Database error:', err.message);
    return respond(503, { error: 'Agent information is temporarily unavailable. Please try again.' });
  }

  return respond(200, {
    agentId,
    agentName,
    floatBalance: parseFloat(agent.float_balance) || 0,
    status:       agent.status,
  });
};
