const crypto = require('crypto');

const DEFAULT_DEMO_UUID = '00000000-0000-4000-8000-000000000001';
const FX_RATES_TO_INR = { INR: 1, USD: 84.50, EUR: 91.20, GBP: 107.40, AED: 23.00 };

function normalizeUuid(id) {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return (id && uuidRegex.test(id)) ? id : DEFAULT_DEMO_UUID;
}

function normalizeToINR(amount, currency = 'INR', billingCycle = 'Monthly') {
  const num = parseFloat(amount) || 0;
  const rate = FX_RATES_TO_INR[(currency || 'INR').toUpperCase()] || 1;
  let inr = num * rate;
  if (['yearly', 'annual'].includes((billingCycle || '').toLowerCase())) inr = inr / 12;
  return Math.round(inr * 100) / 100;
}

function generateToken() {
  return crypto.randomBytes(16).toString('hex');
}

function computeGiniIndex(values) {
  const clean = values.filter(v => v > 0).sort((a, b) => a - b);
  const n = clean.length;
  if (n <= 1) return 0;
  const sum = clean.reduce((acc, v) => acc + v, 0);
  if (sum === 0) return 0;
  let weightedSum = 0;
  for (let i = 0; i < n; i++) weightedSum += (i + 1) * clean[i];
  const gini = (2 * weightedSum) / (n * sum) - (n + 1) / n;
  return Math.max(0, Math.min(1, Math.round(gini * 1000) / 1000));
}

async function ensureWorkspaceAndSeed(supabase, rawUserId, mode = 'organization', email) {
  if (!supabase) return null;
  const userId = normalizeUuid(rawUserId);

  let { data: ws } = await supabase.from('workspaces').select('*').eq('owner_id', userId).eq('mode', mode).maybeSingle();

  if (!ws) {
    const newWs = {
      owner_id: userId,
      owner_email: email,
      name: mode === 'organization' ? 'Apex TechSolutions Pvt Ltd' : 'Personal FinGuard Vault',
      mode,
      company_gstin: mode === 'organization' ? '08AABCA4512R1Z5' : null,
      is_org_verified: false,
      plan_tier: mode === 'organization' ? 'TRIAL' : 'FREE',
      wallet_credits_inr: 0,
      dept_budgets: mode === 'organization'
        ? { Engineering: 60000, Marketing: 25000, Operations: 20000, General: 15000 }
        : { Entertainment: 3000, Productivity: 5000, Cloud: 8000, General: 4000 }
    };
    const { data: created } = await supabase.from('workspaces').insert(newWs).select().single();
    ws = created;
  }

  const { count } = await supabase.from('subscriptions').select('*', { count: 'exact', head: true }).eq('user_id', userId).eq('workspace_mode', mode);
  if (count === 0) {
    const plusDays = (d) => new Date(Date.now() + d * 86400000).toISOString().split('T')[0];
    const seedRows = mode === 'organization' ? [
      { user_id: userId, workspace_mode: 'organization', vendor_name: 'GitHub Enterprise Cloud', category: 'Developer Tools', department: 'Engineering', amount: 280, currency: 'USD', inr_monthly: 23660, previous_inr_monthly: 23660, billing_cycle: 'Monthly', renewal_date: plusDays(3), status: 'Active', is_duplicate: false, price_hike_pct: 0, has_company_gstin: true, vendor_gstin: '27AAACG8912K1Z2', gst_itc_loss_inr: 0, seats_purchased: 25, seats_active: 22, ocr_confidence: 98, action_token: generateToken() },
      { user_id: userId, workspace_mode: 'organization', vendor_name: 'AWS Production Infrastructure', category: 'Cloud & Hosting', department: 'Engineering', amount: 340, currency: 'USD', inr_monthly: 28730, previous_inr_monthly: 22500, billing_cycle: 'Monthly', renewal_date: plusDays(2), status: 'Flagged', is_duplicate: false, price_hike_pct: 27.69, has_company_gstin: true, vendor_gstin: '27AABCA8234D1Z9', gst_itc_loss_inr: 0, seats_purchased: 10, seats_active: 10, ocr_confidence: 96, action_token: generateToken() },
      { user_id: userId, workspace_mode: 'organization', vendor_name: 'Canva Teams (Marketing)', category: 'Design & Media', department: 'Marketing', amount: 14500, currency: 'INR', inr_monthly: 14500, previous_inr_monthly: 14500, billing_cycle: 'Monthly', renewal_date: plusDays(4), status: 'Active', is_duplicate: false, price_hike_pct: 0, has_company_gstin: false, vendor_gstin: '07AAACC9102M1Z1', gst_itc_loss_inr: 2610, seats_purchased: 15, seats_active: 8, ocr_confidence: 94, action_token: generateToken() },
      { user_id: userId, workspace_mode: 'organization', vendor_name: 'Canva Pro Duplicate Seat', category: 'Design & Media', department: 'Marketing', amount: 8900, currency: 'INR', inr_monthly: 8900, previous_inr_monthly: 8900, billing_cycle: 'Monthly', renewal_date: plusDays(1), status: 'Pending CFO Approval', is_duplicate: true, price_hike_pct: 0, has_company_gstin: false, vendor_gstin: '07AAACC9102M1Z1', gst_itc_loss_inr: 1602, seats_purchased: 10, seats_active: 3, ocr_confidence: 92, action_token: generateToken() },
      { user_id: userId, workspace_mode: 'organization', vendor_name: 'Zoho Books & Payroll Suite', category: 'Finance & Ops', department: 'Operations', amount: 11800, currency: 'INR', inr_monthly: 11800, previous_inr_monthly: 11800, billing_cycle: 'Monthly', renewal_date: plusDays(12), status: 'Active', is_duplicate: false, price_hike_pct: 0, has_company_gstin: true, vendor_gstin: '33AAACZ1234F1Z8', gst_itc_loss_inr: 0, seats_purchased: 8, seats_active: 8, ocr_confidence: 99, action_token: generateToken() },
      { user_id: userId, workspace_mode: 'organization', vendor_name: 'Slack Business+ Workspace', category: 'Communication', department: 'General', amount: 13200, currency: 'INR', inr_monthly: 13200, previous_inr_monthly: 11000, billing_cycle: 'Monthly', renewal_date: plusDays(6), status: 'Active', is_duplicate: false, price_hike_pct: 20.0, has_company_gstin: true, vendor_gstin: '27AAICS4567P1Z3', gst_itc_loss_inr: 0, seats_purchased: 30, seats_active: 19, ocr_confidence: 95, action_token: generateToken() }
    ] : [
      { user_id: userId, workspace_mode: 'personal', vendor_name: 'ChatGPT Plus Subscription', category: 'Productivity', department: 'Productivity', amount: 20, currency: 'USD', inr_monthly: 1690, previous_inr_monthly: 1690, billing_cycle: 'Monthly', renewal_date: plusDays(2), status: 'Active', is_duplicate: false, price_hike_pct: 0, has_company_gstin: true, gst_itc_loss_inr: 0, seats_purchased: 1, seats_active: 1, ocr_confidence: 97, action_token: generateToken() },
      { user_id: userId, workspace_mode: 'personal', vendor_name: 'Netflix Ultra HD 4K', category: 'Entertainment', department: 'Entertainment', amount: 649, currency: 'INR', inr_monthly: 649, previous_inr_monthly: 499, billing_cycle: 'Monthly', renewal_date: plusDays(3), status: 'Flagged', is_duplicate: false, price_hike_pct: 30.06, has_company_gstin: true, gst_itc_loss_inr: 0, seats_purchased: 1, seats_active: 1, ocr_confidence: 96, action_token: generateToken() },
      { user_id: userId, workspace_mode: 'personal', vendor_name: 'Amazon Prime & Video', category: 'Entertainment', department: 'Entertainment', amount: 1499, currency: 'INR', inr_monthly: 1499, previous_inr_monthly: 1499, billing_cycle: 'Monthly', renewal_date: plusDays(1), status: 'Flagged', is_duplicate: true, price_hike_pct: 0, has_company_gstin: true, gst_itc_loss_inr: 0, seats_purchased: 1, seats_active: 1, ocr_confidence: 94, action_token: generateToken() },
      { user_id: userId, workspace_mode: 'personal', vendor_name: 'DigitalOcean Droplet Node', category: 'Cloud', department: 'Cloud', amount: 24, currency: 'USD', inr_monthly: 2028, previous_inr_monthly: 2028, billing_cycle: 'Monthly', renewal_date: plusDays(9), status: 'Active', is_duplicate: false, price_hike_pct: 0, has_company_gstin: true, gst_itc_loss_inr: 0, seats_purchased: 1, seats_active: 1, ocr_confidence: 98, action_token: generateToken() }
    ];
    await supabase.from('subscriptions').insert(seedRows);
    await supabase.from('audit_logs').insert({ user_id: userId, workspace_mode: mode, channel: 'BUDGET_LOCK', vendor_name: 'FinGuard Audit Engine', summary: `Initialized ${mode.toUpperCase()} governance workspace.`, status: 'VERIFIED' });
  }
  return ws;
}

module.exports = { DEFAULT_DEMO_UUID, normalizeUuid, normalizeToINR, generateToken, computeGiniIndex, ensureWorkspaceAndSeed };
