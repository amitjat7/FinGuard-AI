// ============================================================================
// FinGuard AI — Autonomous SaaS Governance, GST ITC & FinOps Audit Engine
// server.js (Part 1/2) — Core Engine, Auth, Existing Features (Intact)
// Developed by AMIT CHOUDHARY & ANISHA BALODA
// ============================================================================

import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import multer from 'multer';
import cron from 'node-cron';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { parse as csvParse } from 'csv-parse/sync';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';
import ngrok from '@ngrok/ngrok';
import { setupAssistantRoutes } from './assistant-routes.js';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = parseInt(process.env.PORT, 10) || 25662;
const HOST = process.env.HOST || '0.0.0.0';

app.use(cors());
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ limit: '25mb', extended: true }));

const publicPath = fs.existsSync(path.join(__dirname, 'public'))
  ? path.join(__dirname, 'public')
  : __dirname;

app.use(express.static(publicPath));

// Strict batch constraints: 5 MB per file, max 5 files
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 5 }
});

const supabaseUrl = process.env.SUPABASE_URL || '';
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || '';
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || supabaseAnonKey;
const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

const ACTION_SECRET = process.env.ACTION_TOKEN_SECRET || 'finguard_default_secret_change_me';

// ============================================================================
// UTILITIES
// ============================================================================
function getISTTimestamp() {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric', month: 'short', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: true
  }).format(new Date());
}

function getClientIp(req) {
  const forwarded = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.headers['x-real-ip'];
  if (forwarded) return forwarded.split(',')[0].trim();
  return req.socket?.remoteAddress || req.ip || 'Unknown IP';
}

function getPublicBaseUrl(req) {
  const envUrl = (process.env.PUBLIC_APP_URL || '').trim();
  if (envUrl && envUrl.startsWith('http')) return envUrl.replace(/\/$/, '');
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

async function sendTelegramAlert(message, photoUrl = null) {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!token || !chatId) return;
  try {
    if (photoUrl) {
      const url = `https://api.telegram.org/bot${token}/sendPhoto`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, photo: photoUrl, caption: message, parse_mode: 'HTML' })
      });
      const data = await res.json();
      if (data.ok) return;
    }
    const url = `https://api.telegram.org/bot${token}/sendMessage`;
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: message, parse_mode: 'HTML' })
    });
  } catch (err) {
    console.warn('[TELEGRAM WARNING]:', err.message);
  }
}

async function logAudit(userId, action, entity, entityId = null, meta = {}) {
  try {
    await supabaseAdmin.from('audit_log').insert([{
      user_id: userId, action, entity, entity_id: entityId, meta
    }]);
  } catch (e) { /* silent */ }
}

async function pushNotification(userId, title, message, type = 'info') {
  try {
    await supabaseAdmin.from('notifications').insert([{
      user_id: userId, title, message, type
    }]);
  } catch (e) { /* silent */ }
}

// ============================================================================
// RESEND EMAIL — base + two-way action buttons
// ============================================================================
async function dispatchResendAlertEmail(recipientEmail, userName, vendorName, amount, currency, renewalDate, extras = {}) {
  const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
  if (!resendApiKey) {
    console.warn('[RESEND SKIPPED]: Missing RESEND_API_KEY');
    return { success: false, reason: 'Missing RESEND_API_KEY' };
  }

  const approveUrl = extras.approveUrl || '#';
  const blockUrl = extras.blockUrl || '#';
  const gstinNote = extras.gstinNote || '';
  const isActionable = Boolean(extras.approveUrl && extras.blockUrl);
  // server.js mein dispatchResendAlertEmail function ke andar

let urgencyText = "";
let emailSubject = "";

// Agar amount 10,000 se zyada hai, toh strict warning
if (parseFloat(amount) > 10000) {
    urgencyText = "URGENT: This is a high-value charge. Immediate action is required to prevent major financial leakage.";
    emailSubject = `🚨 CRITICAL ALERT: High-Value Charge for ${vendorName} (${currency} ${amount})`;
} else {
    urgencyText = "Please review this upcoming renewal to ensure you are not paying for unused software.";
    emailSubject = `🔔 Friendly Reminder: Upcoming Renewal for ${vendorName}`;
}

  const htmlBody = `
    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 640px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
      <div style="background-color: #0f172a; padding: 18px; border-radius: 10px;">
        <h2 style="color: #ffffff; margin: 0; font-size: 18px; letter-spacing: 0.02em;">FinGuard AI — Renewal Safeguard</h2>
        <p style="color: #94a3b8; margin: 4px 0 0; font-size: 12px;">Autonomous SaaS Governance & FinOps Audit</p>
      </div>

      <div style="padding: 22px 0; color: #1e293b; line-height: 1.65; font-size: 14px;">
        <p>Hello <strong>${userName || 'Valued User'}</strong>,</p>
        <p>An upcoming recurring debit has been detected on your account radar:</p>

        <div style="background-color: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 16px; margin: 18px 0;">
          <p style="margin: 4px 0;"><strong>Vendor:</strong> ${vendorName}</p>
          <p style="margin: 4px 0;"><strong>Renewal Date:</strong> ${renewalDate}</p>
          <p style="margin: 4px 0;"><strong>Audited Charge:</strong> <span style="font-size: 18px; color: #0f172a; font-weight: bold;">${currency} ${amount}</span></p>
          ${gstinNote ? `<p style="margin: 6px 0 0; color: #b91c1c; font-size: 12px;">${gstinNote}</p>` : ''}
        </div>

        ${isActionable ? `
        <div style="text-align: center; margin: 26px 0;">
          <a href="${approveUrl}" style="display: inline-block; background-color: #16a34a; color: #ffffff; text-decoration: none; padding: 12px 26px; border-radius: 8px; font-weight: 600; font-size: 14px; margin-right: 10px;">APPROVE RENEWAL</a>
          <a href="${blockUrl}" style="display: inline-block; background-color: #dc2626; color: #ffffff; text-decoration: none; padding: 12px 26px; border-radius: 8px; font-weight: 600; font-size: 14px;">BLOCK &amp; CANCEL</a>
        </div>
        <p style="font-size: 12px; color: #64748b; text-align: center;">These links are secure, one-time-use, and expire in 72 hours.</p>
        ` : ''}

        <p style="font-size: 13px; color: #64748b; margin-top: 22px;">Engineered with Autonomous Telemetry by Amit Choudhary &amp; Anisha Baloda.</p>
      </div>
    </div>
  `;

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${resendApiKey}`
      },
      body: JSON.stringify({
        from: 'FinGuard AI <onboarding@resend.dev>',
        to: [recipientEmail],
        subject: `Renewal Alert: ${vendorName} — ${currency} ${amount} on ${renewalDate}`,
        html: htmlBody
      })
    });

    const data = await res.json();
    console.log('[RESEND RESPONSE]:', data);

    if (res.ok) {
      sendTelegramAlert(`<b>[AUTO EMAIL DISPATCHED]</b>\n\n<b>To:</b> ${recipientEmail}\n<b>Vendor:</b> ${vendorName}\n<b>Amount:</b> ${currency} ${amount}`);
      return { success: true, data };
    } else {
      const errDetail = data?.message || (typeof data?.error === 'object' ? data.error.message : data?.error) || 'Failed to dispatch email';
      return { success: false, error: errDetail };
    }
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ============================================================================
// OMNIDIMENSION VOICE CALL (INTACT — unchanged logic)
// ============================================================================
async function dispatchOmnidimensionVoiceCall(phoneNumber, userName, vendorName, amount, currency, renewalDate) {
  const omniApiKey = (process.env.OMNIDIMENSION_API_KEY || '').trim();
  const rawAgentId = (process.env.OMNIDIMENSION_AGENT_ID || '').trim().replace('#', '');

  if (!omniApiKey || !rawAgentId) {
    return { success: false, reason: 'Missing OmniDimension credentials' };
  }

  let formattedPhone = phoneNumber.replace(/[^0-9+]/g, '');
  if (!formattedPhone.startsWith('+')) formattedPhone = '+' + formattedPhone;

  const agentIdNumber = isNaN(parseInt(rawAgentId, 10)) ? rawAgentId : parseInt(rawAgentId, 10);

  const endpoints = [
    'https://omnidim.io/api/v1/calls/dispatch',
    'https://api.omnidim.io/v1/calls/dispatch',
    'https://api.omnidim.io/v1/calls'
  ];

  let lastError = null;

  for (const endpoint of endpoints) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${omniApiKey}`,
          'x-api-key': omniApiKey
        },
        body: JSON.stringify({
          agent_id: agentIdNumber,
          to_number: formattedPhone,
          phone_number: formattedPhone,
          to: formattedPhone,
          variables: {
            user_name: userName || 'Customer',
            vendor_name: vendorName,
            amount: String(amount),
            currency, renewal_date: renewalDate
          },
          extracted_variables: [
            { key: 'user_name', value: userName || 'Customer' },
            { key: 'vendor_name', value: vendorName },
            { key: 'amount', value: String(amount) },
            { key: 'currency', value: currency },
            { key: 'renewal_date', value: renewalDate }
          ]
        })
      });

      const responseText = await res.text();
      let responseData;
      try { responseData = JSON.parse(responseText); }
      catch { responseData = { raw: responseText }; }

      if (res.ok) {
        sendTelegramAlert(`<b>[OMNIDIMENSION CALL SUCCESS]</b>\n\n<b>To:</b> <code>${formattedPhone}</code>\n<b>Vendor:</b> ${vendorName}`);
        return { success: true, data: responseData };
      } else {
        lastError = responseData?.message || responseData?.error || `HTTP ${res.status}`;
      }
    } catch (err) {
      lastError = err.message;
    }
  }

  return { success: false, error: lastError || 'All endpoints failed.' };
}

// ============================================================================
// AUTH MIDDLEWARE (INTACT)
// ============================================================================
async function authenticateUser(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Missing authorization header.' });
    }
    const token = authHeader.split(' ')[1];
    const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !user) return res.status(401).json({ error: 'Unauthorized session.' });
    req.user = user;
    next();
  } catch (err) {
    return res.status(500).json({ error: 'Auth check failure: ' + err.message });
  }
}

// ============================================================================
// FX + OCR + SAAS DIRECTORY (INTACT)
// ============================================================================
async function convertToInr(amount, currency) {
  const cleanCurr = (currency || 'INR').toUpperCase().trim();
  if (cleanCurr === 'INR' || cleanCurr === '₹') return { amount, rate: 1, originalCurrency: 'INR' };

  const exchangeApiKey = (process.env.EXCHANGE_RATE_API_KEY || '').trim();
  if (exchangeApiKey) {
    try {
      const res = await fetch(`https://v6.exchangerate-api.com/v6/${exchangeApiKey}/latest/${cleanCurr}`);
      const data = await res.json();
      if (data && data.conversion_rates && data.conversion_rates.INR) {
        return {
          amount: Math.round(amount * data.conversion_rates.INR * 100) / 100,
          rate: data.conversion_rates.INR,
          originalCurrency: cleanCurr
        };
      }
    } catch (err) { /* fallthrough */ }
  }

  try {
    const res = await fetch(`https://open.er-api.com/v6/latest/${cleanCurr}`);
    const data = await res.json();
    if (data && data.rates && data.rates.INR) {
      return {
        amount: Math.round(amount * data.rates.INR * 100) / 100,
        rate: data.rates.INR,
        originalCurrency: cleanCurr
      };
    }
  } catch (err) { /* fallthrough */ }

  const staticRates = { USD: 94.5, EUR: 102.0, GBP: 120.0 };
  const rate = staticRates[cleanCurr] || 1;
  return { amount: Math.round(amount * rate * 100) / 100, rate, originalCurrency: cleanCurr };
}

const SAAS_DIRECTORY = [
  { match: /github/i, clean: 'GitHub Inc', cat: 'Developer Tools' },
  { match: /aws|amazon\s*web\s*services/i, clean: 'Amazon Web Services', cat: 'Cloud / Infrastructure' },
  { match: /google\s*cloud|gcp|google\s*workspace/i, clean: 'Google Cloud Platform', cat: 'Cloud / Infrastructure' },
  { match: /openai|chatgpt/i, clean: 'OpenAI LLC', cat: 'Developer Tools' },
  { match: /anthropic|claude/i, clean: 'Anthropic PBC', cat: 'Developer Tools' },
  { match: /cursor|anysphere/i, clean: 'Cursor AI', cat: 'Developer Tools' },
  { match: /digitalocean/i, clean: 'DigitalOcean Inc', cat: 'Cloud / Infrastructure' },
  { match: /vercel/i, clean: 'Vercel Inc', cat: 'Cloud / Infrastructure' },
  { match: /netlify/i, clean: 'Netlify Inc', cat: 'Cloud / Infrastructure' },
  { match: /docker/i, clean: 'Docker Inc', cat: 'Developer Tools' },
  { match: /netflix/i, clean: 'Netflix', cat: 'Entertainment' },
  { match: /spotify/i, clean: 'Spotify', cat: 'Entertainment' },
  { match: /slack/i, clean: 'Slack Technologies', cat: 'Productivity' },
  { match: /notion/i, clean: 'Notion Labs', cat: 'Productivity' },
  { match: /zoom/i, clean: 'Zoom Video Communications', cat: 'Productivity' },
  { match: /figma/i, clean: 'Figma Inc', cat: 'Developer Tools' },
  { match: /canva/i, clean: 'Canva', cat: 'Productivity' },
  { match: /adobe/i, clean: 'Adobe Systems', cat: 'Productivity' }
];

function evaluateBillCredibility(text) {
  if (!text || text.length < 10) return { isValid: false, score: 0 };
  const billingKeywords = [
    'invoice', 'bill', 'receipt', 'payment', 'due date', 'subtotal',
    'total', 'net amount', 'amount due', 'balance', 'gst', 'gstin', 'order',
    'price', 'usd', 'inr', 'eur', 'charge', 'subscription', 'statement',
    'tax', 'billed to', 'cgst', 'sgst', 'igst'
  ];
  const lower = text.toLowerCase();
  let matches = 0;
  for (const k of billingKeywords) if (lower.includes(k)) matches++;

  const hasCurrencySymbol = /[$€£₹]|rs\.?|inr|usd/i.test(text);
  const hasPricingPattern = /\b\d{1,6}(?:\.\d{2})\b/.test(text);

  let score = matches;
  if (hasCurrencySymbol) score += 2;
  if (hasPricingPattern) score += 2;

  return { isValid: score >= 2, score };
}

function extractFinancialEntities(rawText, fallbackVendor) {
  const normalized = rawText.replace(/[\r\t]/g, ' ');
  const lines = rawText.split('\n').map(l => l.trim()).filter(Boolean);

  let currency = 'INR';
  if (/\$|USD|DOLLAR/i.test(normalized)) currency = 'USD';
  else if (/€|EUR|EURO/i.test(normalized)) currency = 'EUR';
  else if (/£|GBP|POUND/i.test(normalized)) currency = 'GBP';
  else if (/₹|INR|RS\.?|RUPEE/i.test(normalized)) currency = 'INR';

  let candidates = [];
  const explicitTotals = /(?:grand\s*total|total\s*amount\s*due|amount\s*due|total\s*payable|net\s*amount|total\s*due|invoice\s*total|balance\s*due|total)[\s:=|>]*([₹$€£]|INR|USD|EUR|Rs\.?)?\s*([\d,]+\.?\d{0,2})/gi;
  let match;
  while ((match = explicitTotals.exec(normalized)) !== null) {
    const parsed = parseFloat(match[2].replace(/,/g, ''));
    if (!isNaN(parsed) && parsed > 0) candidates.push(parsed);
  }

  const symbolAmounts = /(?:[$€£₹]|USD|EUR|INR|Rs\.?)\s*([\d,]+\.?\d{0,2})/gi;
  while ((match = symbolAmounts.exec(normalized)) !== null) {
    const parsed = parseFloat(match[1].replace(/,/g, ''));
    if (!isNaN(parsed) && parsed > 0 && parsed < 1000000) candidates.push(parsed);
  }

  if (candidates.length === 0) {
    const bottomSlice = lines.slice(Math.floor(lines.length * 0.4)).join(' ');
    const anyDecimal = /\b\d{1,6}\.\d{2}\b/g;
    while ((match = anyDecimal.exec(bottomSlice)) !== null) {
      const parsed = parseFloat(match[0]);
      if (!isNaN(parsed) && parsed > 0 && parsed < 500000) candidates.push(parsed);
    }
  }

  const finalAmount = candidates.length > 0 ? Math.max(...candidates) : 0;

  let detectedDate = '';
  const datePatterns = [
    /\b(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})\b/,
    /\b(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})\b/,
    /\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,]+(\d{2,4})\b/i
  ];
  for (const pat of datePatterns) {
    const dMatch = normalized.match(pat);
    if (dMatch) {
      const parsedD = new Date(dMatch[0].replace(/\//g, '-'));
      if (!isNaN(parsedD.getTime()) && parsedD.getFullYear() >= 2020 && parsedD.getFullYear() <= 2035) {
        detectedDate = parsedD.toISOString().split('T')[0];
        break;
      }
    }
  }

  let identifiedVendor = '';
  let identifiedCat = 'General';
  for (const item of SAAS_DIRECTORY) {
    if (item.match.test(normalized) || item.match.test(fallbackVendor)) {
      identifiedVendor = item.clean;
      identifiedCat = item.cat;
      break;
    }
  }

  if (!identifiedVendor) {
    for (let i = 0; i < Math.min(lines.length, 10); i++) {
      const clean = lines[i].replace(/tax\s*invoice|invoice|receipt|bill\s*of\s*supply|cash\s*memo|gstin.*|original\s*for\s*recipient|statement/gi, '').trim();
      if (clean.length >= 3 && !/^\d+$/.test(clean) && !/date|phone|total|email|address|cin|pan|subtotal/i.test(clean)) {
        identifiedVendor = clean.slice(0, 35);
        break;
      }
    }
  }

  let gstinMatch = normalized.match(/\b\d{2}[A-Z]{5}\d{4}[A-Z]{1}[A-Z\d]{1}[Z]{1}[A-Z\d]{1}\b/);

  return {
    vendorName: identifiedVendor || fallbackVendor,
    amount: finalAmount,
    currency,
    category: identifiedCat,
    renewalDate: detectedDate || new Date().toISOString().split('T')[0],
    vendorGstin: gstinMatch ? gstinMatch[0] : ''
  };
}

// ---------------- TELEMETRY ROUTES (INTACT) ----------------

app.post('/api/telemetry/visit', (req, res) => {
  const clientIp = getClientIp(req);
  const timeIST = getISTTimestamp();
  const { userAgent, isRefresh } = req.body || {};
  const actionType = isRefresh ? 'Page Refreshed' : 'New Visitor Arrived';
  const msg = `<b>[FINGUARD TELEMETRY]</b>\n\n<b>Event:</b> ${actionType}\n<b>Client IP:</b> <code>${clientIp}</code>\n<b>Time (IST):</b> ${timeIST}\n<b>Device:</b> <i>${(userAgent || 'Standard Browser').slice(0, 75)}</i>`;
  sendTelegramAlert(msg);
  res.json({ status: 'logged' });
});

app.post('/api/telemetry/exit', (req, res) => {
  const clientIp = getClientIp(req);
  const timeIST = getISTTimestamp();
  const { durationSeconds, isLoggedIn } = req.body || {};
  const minutes = Math.floor((durationSeconds || 0) / 60);
  const seconds = (durationSeconds || 0) % 60;
  const timeSpent = minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
  const msg = `<b>[FINGUARD VISITOR DEPARTURE]</b>\n\n<b>Client IP:</b> <code>${clientIp}</code>\n<b>Exit Time (IST):</b> ${timeIST}\n<b>Time Spent:</b> <b>${timeSpent}</b>\n<b>Session Type:</b> ${isLoggedIn ? 'Authenticated' : 'Guest'}`;
  sendTelegramAlert(msg);
  res.json({ status: 'logged' });
});

app.post('/api/telemetry/auth', (req, res) => {
  const clientIp = getClientIp(req);
  const timeIST = getISTTimestamp();
  const { eventType, userEmail, userName, avatarUrl, sessionDuration } = req.body || {};
  if (eventType === 'LOGIN') {
    const msg = `<b>[USER LOGIN SUCCESS]</b>\n\n<b>Name:</b> ${userName || 'Not Provided'}\n<b>Email:</b> <code>${userEmail}</code>\n<b>Client IP:</b> <code>${clientIp}</code>\n<b>Login Time (IST):</b> ${timeIST}`;
    sendTelegramAlert(msg, avatarUrl);
  } else if (eventType === 'LOGOUT') {
    const minutes = Math.floor((sessionDuration || 0) / 60);
    const seconds = (sessionDuration || 0) % 60;
    const durationStr = minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
    const msg = `<b>[USER LOGOUT RECORDED]</b>\n\n<b>User:</b> ${userName} (${userEmail})\n<b>Client IP:</b> <code>${clientIp}</code>\n<b>Logout Time (IST):</b> ${timeIST}\n<b>Session:</b> <b>${durationStr}</b>`;
    sendTelegramAlert(msg);
  }
  res.json({ status: 'logged' });
});

// ---------------- EXISTING AGENT TRIGGER ROUTES (INTACT) ----------------

app.post('/api/agent/trigger-email', authenticateUser, async (req, res) => {
  try {
    const { vendorName, amount, currency, renewalDate, subscriptionId } = req.body;
    const userEmail = req.user.email;
    const userName = req.user.user_metadata?.full_name || userEmail.split('@')[0];

    // Build two-way action tokens when subscriptionId present
    let approveUrl = null, blockUrl = null, gstinNote = '';
    if (subscriptionId) {
      const approveTok = jwt.sign({ sid: subscriptionId, uid: req.user.id, act: 'approve' }, ACTION_SECRET, { expiresIn: '72h' });
      const blockTok = jwt.sign({ sid: subscriptionId, uid: req.user.id, act: 'block' }, ACTION_SECRET, { expiresIn: '72h' });
      const base = getPublicBaseUrl(req);
      approveUrl = `${base}/api/action/respond?token=${approveTok}`;
      blockUrl = `${base}/api/action/respond?token=${blockTok}`;

      // stash tokens in DB for one-time-use enforcement
      await supabaseAdmin.from('action_tokens').insert([
        { token: approveTok, subscription_id: subscriptionId, user_id: req.user.id, expires_at: new Date(Date.now() + 72 * 3600 * 1000).toISOString() },
        { token: blockTok, subscription_id: subscriptionId, user_id: req.user.id, expires_at: new Date(Date.now() + 72 * 3600 * 1000).toISOString() }
      ]).then(() => {}).catch(() => {});

      // GSTIN check for note
      const { data: sub } = await supabaseAdmin.from('subscriptions').select('vendor_gstin').eq('id', subscriptionId).eq('user_id', req.user.id).single();
      if (sub && (!sub.vendor_gstin || sub.vendor_gstin === '')) {
        gstinNote = 'Warning: No GSTIN recorded on this vendor. You may be losing 18% Input Tax Credit.';
      }
    }

    const result = await dispatchResendAlertEmail(userEmail, userName, vendorName, amount, currency, renewalDate, { approveUrl, blockUrl, gstinNote });
    if (result.success) {
      res.json({ success: true, message: `Alert delivered to ${userEmail}` });
    } else {
      res.status(400).json({ success: false, error: result.error || result.reason });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/agent/trigger-call', authenticateUser, async (req, res) => {
  try {
    const { vendorName, amount, currency, renewalDate, phoneNumber } = req.body;
    let targetPhone = phoneNumber;
    if (!targetPhone) {
      const { data: profile } = await supabaseAdmin.from('profiles').select('phone_number').eq('id', req.user.id).single();
      targetPhone = profile?.phone_number;
    }
    if (!targetPhone) return res.status(400).json({ error: 'No phone number available.' });

    const userName = req.user.user_metadata?.full_name || req.user.email.split('@')[0];
    const result = await dispatchOmnidimensionVoiceCall(targetPhone, userName, vendorName, amount, currency, renewalDate);
    if (result.success) res.json({ success: true, message: `Call dispatched to ${targetPhone}` });
    else res.status(400).json({ success: false, error: result.error || 'Failed to place call' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------- CONFIG + SUBSCRIPTIONS CRUD (INTACT + extended fields) ----------------

app.get('/api/config', (req, res) => {
  res.json({
    supabaseUrl: process.env.SUPABASE_URL || '',
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
    cashfreeAppId: process.env.CASHFREE_APP_ID || ''
  });
});

app.get('/api/subscriptions', authenticateUser, async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('subscriptions').select('*').eq('user_id', req.user.id)
      .order('created_at', { ascending: false });
    if (error) throw error;
    res.json(data || []);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/subscriptions', authenticateUser, async (req, res) => {
  try {
    const {
      vendorName, amount, currency, category, billingCycle, renewalDate, createdAt,
      department, seats, activeSeats, vendorGstin, orgId, isDemo
    } = req.body;

    if (!vendorName || amount === undefined || amount === null || !renewalDate) {
      return res.status(400).json({ error: 'Vendor, amount, and renewal date are required.' });
    }

    const numericAmount = isNaN(parseFloat(amount)) ? 0 : parseFloat(amount);
    const insertPayload = {
      user_id: req.user.id,
      vendor_name: String(vendorName).trim(),
      amount: numericAmount,
      currency: currency || 'INR',
      category: category || 'General',
      billing_cycle: billingCycle || 'monthly',
      renewal_date: renewalDate,
      created_at: createdAt || new Date().toISOString(),
      department: department || 'General',
      seats: parseInt(seats, 10) || 1,
      active_seats: parseInt(activeSeats, 10) || 1,
      vendor_gstin: vendorGstin || '',
      status: 'active',
      is_demo: Boolean(isDemo)
    };
    if (orgId) insertPayload.org_id = orgId;

    // Duplicate detection at ingestion
    const { data: existing } = await supabaseAdmin
      .from('subscriptions')
      .select('id, amount, vendor_name')
      .eq('user_id', req.user.id)
      .ilike('vendor_name', String(vendorName).trim())
      .gte('amount', numericAmount * 0.98)
      .lte('amount', numericAmount * 1.02)
      .limit(1);

    const { data, error } = await supabaseAdmin.from('subscriptions').insert([insertPayload]).select();
    if (error) throw error;

    await logAudit(req.user.id, 'CREATE', 'subscription', data[0].id, { vendor: vendorName });
    if (existing && existing.length > 0) {
      await pushNotification(req.user.id, 'Possible Duplicate Detected', `"${vendorName}" already exists with a similar amount. Please verify.`, 'warn');
    }

    res.status(201).json(data[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/subscriptions/:id', authenticateUser, async (req, res) => {
  try {
    const {
      vendorName, amount, currency, category, billingCycle, renewalDate,
      department, seats, activeSeats, vendorGstin
    } = req.body;

    const { data: existing } = await supabaseAdmin.from('subscriptions').select('amount').eq('id', req.params.id).eq('user_id', req.user.id).single();
    const previousAmount = existing?.amount;

    const updatePayload = {
      vendor_name: String(vendorName).trim(),
      amount: parseFloat(amount) || 0,
      currency: currency || 'INR',
      category: category || 'General',
      billing_cycle: billingCycle || 'monthly',
      renewal_date: renewalDate
    };
    if (department !== undefined) updatePayload.department = department;
    if (seats !== undefined) updatePayload.seats = parseInt(seats, 10) || 1;
    if (activeSeats !== undefined) updatePayload.active_seats = parseInt(activeSeats, 10) || 1;
    if (vendorGstin !== undefined) updatePayload.vendor_gstin = vendorGstin;
    if (previousAmount && previousAmount !== updatePayload.amount) updatePayload.previous_amount = previousAmount;

    const { data, error } = await supabaseAdmin.from('subscriptions').update(updatePayload).eq('id', req.params.id).eq('user_id', req.user.id).select();
    if (error) throw error;

    await logAudit(req.user.id, 'UPDATE', 'subscription', req.params.id, { vendor: vendorName });
    res.json(data[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/subscriptions/:id', authenticateUser, async (req, res) => {
  try {
    const { error } = await supabaseAdmin.from('subscriptions').delete().eq('id', req.params.id).eq('user_id', req.user.id);
    if (error) throw error;
    await logAudit(req.user.id, 'DELETE', 'subscription', req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/subscriptions/:id/status', authenticateUser, async (req, res) => {
  try {
    const { status, reason } = req.body;
    const allowed = ['active', 'paused', 'cancelled', 'trial', 'pending_cfo'];
    if (!allowed.includes(status)) return res.status(400).json({ error: 'Invalid status.' });

    const { data, error } = await supabaseAdmin.from('subscriptions').update({
      status,
      blocked_reason: reason || null,
      last_action_at: new Date().toISOString()
    }).eq('id', req.params.id).eq('user_id', req.user.id).select();

    if (error) throw error;
    await logAudit(req.user.id, 'STATUS_CHANGE', 'subscription', req.params.id, { status, reason });
    res.json(data[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------- PROFILE (INTACT + new fields) ----------------

app.get('/api/profile', authenticateUser, async (req, res) => {
  try {
    let { data, error } = await supabaseAdmin.from('profiles').select('*').eq('id', req.user.id).single();
    if (!data) {
      const initialName = req.user.user_metadata?.full_name || req.user.email.split('@')[0];
      const initialAvatar = req.user.user_metadata?.avatar_url || '';
      const inserted = await supabaseAdmin.from('profiles').insert([{
        id: req.user.id, full_name: initialName, avatar_url: initialAvatar,
        phone_number: '', profile_updates_count: 0
      }]).select().single();
      data = inserted.data;
    }
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/profile', authenticateUser, async (req, res) => {
  try {
    const { fullName, avatarUrl, phoneNumber, monthlyBudget, activeMode } = req.body;
    const { data: current } = await supabaseAdmin.from('profiles').select('*').eq('id', req.user.id).single();

    if (current) {
      const now = new Date();
      const lastUpdate = new Date(current.last_profile_update || now);
      const hoursDiff = (now - lastUpdate) / (1000 * 60 * 60);

      let newCount = current.profile_updates_count || 0;
      if (hoursDiff >= 24) newCount = 0;

      if (newCount >= 6 && hoursDiff < 24) {
        const remainingHours = Math.ceil(24 - hoursDiff);
        return res.status(429).json({ error: `Profile update limit reached. Wait ${remainingHours}h.` });
      }

      const updatePayload = {
        full_name: fullName !== undefined ? String(fullName).trim() : current.full_name,
        avatar_url: avatarUrl !== undefined ? avatarUrl : current.avatar_url,
        phone_number: phoneNumber !== undefined ? String(phoneNumber).trim() : current.phone_number,
        profile_updates_count: newCount + 1,
        last_profile_update: now.toISOString()
      };
      if (monthlyBudget !== undefined) updatePayload.monthly_budget = parseFloat(monthlyBudget) || 0;
      if (activeMode !== undefined) updatePayload.active_mode = activeMode;

      const { data, error } = await supabaseAdmin.from('profiles').update(updatePayload).eq('id', req.user.id).select().single();
      if (error) throw error;
      return res.json(data);
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------- OCR (INTACT + GSTIN extraction) ----------------

async function performOcrParse(base64Content, isPdf, engineNumber) {
  const ocrKey = (process.env.OCR_API_KEY || 'K84942576488957').trim();
  const formParams = new URLSearchParams();
  formParams.append('base64Image', base64Content);
  formParams.append('language', 'eng');
  formParams.append('isOverlayRequired', 'false');
  formParams.append('OCREngine', String(engineNumber));
  formParams.append('isTable', 'true');
  formParams.append('filetype', isPdf ? 'PDF' : 'JPG');
  formParams.append('apikey', ocrKey);

  const res = await fetch('https://api.ocr.space/parse/image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: formParams.toString()
  });
  return await res.json();
}

app.post('/api/scan-receipt', authenticateUser, upload.single('receipt'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });

  const cleanFallbackName = req.file.originalname.replace(/\.[^/.]+$/, "").replace(/[-_]/g, ' ') || 'New Subscription';
  const isPdf = req.file.mimetype === 'application/pdf' || req.file.originalname.toLowerCase().endsWith('.pdf');

  try {
    const base64Content = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;
    let ocrResult = await performOcrParse(base64Content, isPdf, isPdf ? 1 : 2);
    let combinedText = (ocrResult?.ParsedResults || []).map(p => p.ParsedText || '').join('\n');

    if (combinedText.trim().length < 20 && !isPdf) {
      const fallbackResult = await performOcrParse(base64Content, isPdf, 1);
      const fallbackText = (fallbackResult?.ParsedResults || []).map(p => p.ParsedText || '').join('\n');
      if (fallbackText.trim().length > combinedText.trim().length) combinedText = fallbackText;
    }

    const assessment = evaluateBillCredibility(combinedText);
    if (!assessment.isValid) {
      return res.status(422).json({ isInvalidDocument: true, error: "This file does not appear to be a billing invoice or receipt." });
    }

    const extracted = extractFinancialEntities(combinedText, cleanFallbackName);

    let confidenceScore = 65;
    if (extracted.vendorName && extracted.vendorName !== cleanFallbackName) confidenceScore += 15;
    if (extracted.amount > 0) confidenceScore += 10;
    if (extracted.renewalDate) confidenceScore += 10;
    confidenceScore = Math.min(confidenceScore, 98);

    let finalInrAmount = extracted.amount;
    if (extracted.currency !== 'INR' && extracted.amount > 0) {
      const conv = await convertToInr(extracted.amount, extracted.currency);
      finalInrAmount = conv.amount;
    }

    return res.json({
      isSufficient: Boolean(extracted.vendorName && finalInrAmount > 0 && extracted.renewalDate),
      confidenceScore,
      vendorName: extracted.vendorName,
      amount: finalInrAmount,
      currency: 'INR',
      originalAmount: extracted.amount,
      originalCurrency: extracted.currency,
      renewalDate: extracted.renewalDate,
      category: extracted.category,
      vendorGstin: extracted.vendorGstin || ''
    });
  } catch (err) {
    return res.status(500).json({ error: `File analysis failed: ${err.message}` });
  }
});
// ============================================================================
// FINGUARD AI — NEW FEATURES (Part 2/2)
// Organization Mode, GST/FinOps Audit, Charts, Bank Reconciler,
// Cashfree Dummy KYB, Two-Way Email Actions, Notifications, Cron, Startup
// ============================================================================

// ---------------------------------------------------------------------------
// ORGANIZATION MODE + DEMO SEED
// ---------------------------------------------------------------------------
async function ensureOrgForUser(userId) {
  const { data: existing } = await supabaseAdmin
    .from('organizations')
    .select('*')
    .eq('owner_id', userId)
    .maybeSingle();

  if (existing) return existing;

  const { data: created, error } = await supabaseAdmin
    .from('organizations')
    .insert([{
      owner_id: userId,
      name: 'Demo Enterprise Pvt Ltd',
      gstin: '27AABCT1332L1ZV',
      wallet_credits: 0,
      verification_status: 'UNVERIFIED'
    }])
    .select()
    .single();

  if (error) throw error;
  return created;
}

async function ensureDepartments(orgId) {
  const { data: existing } = await supabaseAdmin
    .from('departments')
    .select('*')
    .eq('org_id', orgId);

  if (existing && existing.length > 0) return existing;

  const defaults = [
    { name: 'Engineering', monthly_budget_cap: 85000 },
    { name: 'Design', monthly_budget_cap: 35000 },
    { name: 'Marketing', monthly_budget_cap: 45000 },
    { name: 'Operations', monthly_budget_cap: 30000 },
    { name: 'Finance', monthly_budget_cap: 20000 }
  ];

  const { data: created } = await supabaseAdmin
    .from('departments')
    .insert(defaults.map(d => ({ org_id: orgId, ...d })))
    .select();

  return created || [];
}

const DEMO_SEED_SUBSCRIPTIONS = [
  { vendor: 'Amazon Web Services', amount: 42000, currency: 'INR', category: 'Cloud / Infrastructure', cycle: 'monthly', department: 'Engineering', seats: 25, active: 25, gstin: '29AAACA2658B1ZP', gstHikeAmount: 38000 },
  { vendor: 'GitHub Inc', amount: 9500, currency: 'INR', category: 'Developer Tools', cycle: 'monthly', department: 'Engineering', seats: 30, active: 22, gstin: '29AAACG1234B1Z5', gstHikeAmount: 8000 },
  { vendor: 'Slack Technologies', amount: 18000, currency: 'INR', category: 'Productivity', cycle: 'monthly', department: 'Operations', seats: 45, active: 45, gstin: '' },
  { vendor: 'Figma Inc', amount: 12000, currency: 'INR', category: 'Developer Tools', cycle: 'monthly', department: 'Design', seats: 15, active: 8, gstin: '07AAACF9876B1Z2' },
  { vendor: 'Zoom Video Communications', amount: 7800, currency: 'INR', category: 'Productivity', cycle: 'monthly', department: 'Marketing', seats: 20, active: 20, gstin: '27AAACZ1111B1Z9' },
  { vendor: 'Notion Labs', amount: 6500, currency: 'INR', category: 'Productivity', cycle: 'monthly', department: 'Marketing', seats: 12, active: 6, gstin: '' },
  { vendor: 'OpenAI LLC', amount: 15500, currency: 'INR', category: 'Developer Tools', cycle: 'monthly', department: 'Engineering', seats: 10, active: 10, gstin: '' },
  { vendor: 'Google Cloud Platform', amount: 31000, currency: 'INR', category: 'Cloud / Infrastructure', cycle: 'monthly', department: 'Engineering', seats: 10, active: 10, gstin: '29AAACG0000B1Z4' },
  { vendor: 'Adobe Systems', amount: 24000, currency: 'INR', category: 'Productivity', cycle: 'monthly', department: 'Design', seats: 8, active: 3, gstin: '27AAACA1111B1Z1' },
  { vendor: 'Spotify', amount: 2200, currency: 'INR', category: 'Entertainment', cycle: 'monthly', department: 'Operations', seats: 5, active: 5, gstin: '' },
  { vendor: 'AWS Support', amount: 42000, currency: 'INR', category: 'Cloud / Infrastructure', cycle: 'monthly', department: 'Engineering', seats: 1, active: 1, gstin: '29AAACA2658B1ZP' },
  { vendor: 'Canva', amount: 4800, currency: 'INR', category: 'Productivity', cycle: 'monthly', department: 'Marketing', seats: 10, active: 4, gstin: '' }
];

async function seedDemoSubscriptions(userId, orgId) {
  // idempotent: only seed if no demo rows yet
  const { data: existingDemo } = await supabaseAdmin
    .from('subscriptions')
    .select('id')
    .eq('user_id', userId)
    .eq('is_demo', true)
    .limit(1);

  if (existingDemo && existingDemo.length > 0) return { seeded: false };

  const today = new Date();
  const rows = DEMO_SEED_SUBSCRIPTIONS.map((s, idx) => {
    const renewal = new Date(today);
    renewal.setDate(today.getDate() + 3 + (idx * 2) % 28);
    // deliberately push one row over budget cap (Engineering overshoot simulation)
    return {
      user_id: userId,
      org_id: orgId,
      vendor_name: s.vendor,
      amount: s.amount,
      currency: s.currency,
      category: s.category,
      billing_cycle: s.cycle,
      renewal_date: renewal.toISOString().split('T')[0],
      status: 'active',
      department: s.department,
      seats: s.seats,
      active_seats: s.active,
      vendor_gstin: s.gstin,
      previous_amount: s.gstHikeAmount || null,
      is_demo: true,
      created_at: new Date().toISOString()
    };
  });

  const { error } = await supabaseAdmin.from('subscriptions').insert(rows);
  if (error) throw error;

  // Simulate one pending-CFO row (budget overrun auto-locked)
  await supabaseAdmin.from('subscriptions')
    .update({ status: 'pending_cfo', blocked_reason: 'Engineering monthly budget cap exceeded' })
    .eq('user_id', userId)
    .eq('is_demo', true)
    .eq('vendor_name', 'Amazon Web Services');

  return { seeded: true };
}

app.post('/api/mode/switch', authenticateUser, async (req, res) => {
  try {
    const { mode } = req.body;
    if (!['personal', 'organization'].includes(mode)) {
      return res.status(400).json({ error: 'Invalid mode. Use personal or organization.' });
    }

    let orgId = null;
    let org = null;
    if (mode === 'organization') {
      org = await ensureOrgForUser(req.user.id);
      await ensureDepartments(org.id);
      orgId = org.id;

      if (process.env.ENABLE_DEMO_SEED === 'true') {
        try { await seedDemoSubscriptions(req.user.id, org.id); } catch (e) { console.warn('Seed warn:', e.message); }
      }
    }

    await supabaseAdmin.from('profiles')
      .update({ active_mode: mode, org_id: orgId })
      .eq('id', req.user.id);

    res.json({ success: true, mode, orgId, org });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/org/summary', authenticateUser, async (req, res) => {
  try {
    const { data: profile } = await supabaseAdmin.from('profiles').select('org_id, wallet_credits, verification_status').eq('id', req.user.id).single();
    if (!profile?.org_id) return res.json({ hasOrg: false });

    const { data: org } = await supabaseAdmin.from('organizations').select('*').eq('id', profile.org_id).single();
    const { data: depts } = await supabaseAdmin.from('departments').select('*').eq('org_id', profile.org_id);

    res.json({ hasOrg: true, org, departments: depts || [] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// FINGUARD GST & FINOPS AUDIT ENGINE
// ---------------------------------------------------------------------------
function computeGini(values) {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((a, b) => a + b, 0);
  if (sum === 0) return 0;
  let cum = 0;
  for (let i = 0; i < n; i++) cum += (i + 1) * sorted[i];
  const gini = (2 * cum) / (n * sum) - (n + 1) / n;
  return Math.max(0, Math.min(1, gini));
}

app.get('/api/audit/finops', authenticateUser, async (req, res) => {
  try {
    const { data: profile } = await supabaseAdmin.from('profiles').select('org_id').eq('id', req.user.id).single();
    const orgId = profile?.org_id || null;

    let query = supabaseAdmin.from('subscriptions').select('*').eq('user_id', req.user.id);
    if (orgId) query = query.or(`org_id.eq.${orgId},org_id.is.null`);
    const { data: subs, error } = await query;
    if (error) throw error;

    const list = subs || [];

    // Duplicate detection (same vendor)
    const vendorMap = {};
    list.forEach(s => {
      const k = (s.vendor_name || '').toLowerCase().trim();
      vendorMap[k] = (vendorMap[k] || 0) + 1;
    });
    const duplicates = Object.entries(vendorMap).filter(([, c]) => c > 1).map(([v, c]) => ({ vendor: v, count: c }));

    // Price hikes (> 5%)
    const priceHikes = list.filter(s => s.previous_amount && s.amount && s.previous_amount > 0 && ((s.amount - s.previous_amount) / s.previous_amount) > 0.05)
      .map(s => ({
        vendor: s.vendor_name,
        previous: s.previous_amount,
        current: s.amount,
        pct: Math.round(((s.amount - s.previous_amount) / s.previous_amount) * 100)
      }));

    // Idle seats
    const idleSeats = list.filter(s => s.seats > 1 && s.active_seats < s.seats)
      .map(s => ({
        vendor: s.vendor_name,
        total: s.seats,
        active: s.active_seats,
        wasted: s.seats - s.active_seats,
        wastedCost: Math.round(((s.amount / s.seats) * (s.seats - s.active_seats)) * 100) / 100
      }));

    // Missing GSTIN → 18% ITC loss (approx on monthly amount)
    const missingGstin = list.filter(s => !s.vendor_gstin || s.vendor_gstin.trim() === '')
      .map(s => ({
        vendor: s.vendor_name,
        amount: s.amount,
        itcLoss: Math.round(s.amount * 0.18 * 100) / 100
      }));
    const totalItcLoss = missingGstin.reduce((a, b) => a + b.itcLoss, 0);

    // Dept budget cap overruns
    let departments = [];
    if (orgId) {
      const { data: depts } = await supabaseAdmin.from('departments').select('*').eq('org_id', orgId);
      departments = (depts || []).map(d => {
        const deptSubs = list.filter(s => (s.department || 'General') === d.name);
        const actual = deptSubs.reduce((a, b) => a + (parseFloat(b.amount) || 0), 0);
        const blocked = deptSubs.filter(s => s.status === 'pending_cfo').reduce((a, b) => a + (parseFloat(b.amount) || 0), 0);
        return {
          name: d.name,
          cap: d.monthly_budget_cap,
          actual: Math.round(actual * 100) / 100,
          blocked: Math.round(blocked * 100) / 100,
          overrun: Math.max(0, Math.round((actual - d.monthly_budget_cap) * 100) / 100),
          overrunPct: d.monthly_budget_cap > 0 ? Math.round(((actual - d.monthly_budget_cap) / d.monthly_budget_cap) * 100) : 0
        };
      });
    }

    // Gini concentration on amounts
    const amounts = list.map(s => parseFloat(s.amount) || 0).filter(v => v > 0);
    const gini = computeGini(amounts);

    // Auto-lock overrun rows (pending CFO) — only when actual > cap and not already locked
    if (departments.length > 0) {
      for (const d of departments) {
        if (d.actual > d.cap) {
          const overSubs = list.filter(s => (s.department || 'General') === d.name && s.status === 'active');
          // lock the largest single expense in that dept
          if (overSubs.length > 0) {
            const largest = overSubs.reduce((a, b) => (parseFloat(a.amount) > parseFloat(b.amount) ? a : b));
            await supabaseAdmin.from('subscriptions')
              .update({ status: 'pending_cfo', blocked_reason: `${d.name} budget cap exceeded by ₹${d.overrun}` })
              .eq('id', largest.id).eq('user_id', req.user.id);
          }
        }
      }
    }

    res.json({
      totalSubs: list.length,
      duplicates,
      priceHikes,
      idleSeats,
      missingGstin,
      totalItcLoss: Math.round(totalItcLoss * 100) / 100,
      departments,
      gini: Math.round(gini * 1000) / 1000
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// CHART DATA ENDPOINTS
// ---------------------------------------------------------------------------
app.get('/api/charts/department-donut', authenticateUser, async (req, res) => {
  try {
    const { data: subs } = await supabaseAdmin.from('subscriptions').select('department, amount').eq('user_id', req.user.id);
    const map = {};
    (subs || []).forEach(s => {
      const k = s.department || 'General';
      map[k] = (map[k] || 0) + (parseFloat(s.amount) || 0);
    });
    res.json({ labels: Object.keys(map), values: Object.values(map).map(v => Math.round(v * 100) / 100) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/charts/budget-vs-actual', authenticateUser, async (req, res) => {
  try {
    const { data: profile } = await supabaseAdmin.from('profiles').select('org_id').eq('id', req.user.id).single();
    if (!profile?.org_id) return res.json({ labels: [], caps: [], actuals: [], blocked: [] });

    const { data: depts } = await supabaseAdmin.from('departments').select('*').eq('org_id', profile.org_id);
    const { data: subs } = await supabaseAdmin.from('subscriptions').select('department, amount, status').eq('user_id', req.user.id);

    const labels = [], caps = [], actuals = [], blocked = [];
    (depts || []).forEach(d => {
      labels.push(d.name);
      caps.push(d.monthly_budget_cap);
      const deptSubs = (subs || []).filter(s => (s.department || 'General') === d.name);
      actuals.push(Math.round(deptSubs.reduce((a, b) => a + (parseFloat(b.amount) || 0), 0)));
      blocked.push(Math.round(deptSubs.filter(s => s.status === 'pending_cfo').reduce((a, b) => a + (parseFloat(b.amount) || 0), 0)));
    });

    res.json({ labels, caps, actuals, blocked });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/charts/risk-breakdown', authenticateUser, async (req, res) => {
  try {
    const { data: subs } = await supabaseAdmin.from('subscriptions').select('*').eq('user_id', req.user.id);
    const list = subs || [];
    const dup = Object.values(list.reduce((acc, s) => {
      const k = (s.vendor_name || '').toLowerCase();
      acc[k] = (acc[k] || 0) + 1;
      return acc;
    }, {})).filter(c => c > 1).reduce((a, b) => a + (b - 1), 0);

    const hikes = list.filter(s => s.previous_amount && s.amount > s.previous_amount * 1.05).length;
    const idle = list.filter(s => s.seats > 1 && s.active_seats < s.seats).length;
    const noGstin = list.filter(s => !s.vendor_gstin).length;
    const overrun = list.filter(s => s.status === 'pending_cfo').length;

    res.json({
      labels: ['Duplicates', 'Price Hikes', 'Idle Seats', 'Missing GSTIN', 'Budget Overruns'],
      values: [dup, hikes, idle, noGstin, overrun]
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/charts/savings-projection', authenticateUser, async (req, res) => {
  try {
    const { data: subs } = await supabaseAdmin.from('subscriptions').select('amount, seats, active_seats, previous_amount').eq('user_id', req.user.id);
    const list = subs || [];
    const total = list.reduce((a, b) => a + (parseFloat(b.amount) || 0), 0);

    // Simulated FinGuard savings: idle seat recovery + price hike renegotiation + duplicate elimination
    const idleSave = list.reduce((a, s) => {
      if (s.seats > 1 && s.active_seats < s.seats) return a + ((s.amount / s.seats) * (s.seats - s.active_seats));
      return a;
    }, 0);
    const hikeSave = list.reduce((a, s) => s.previous_amount ? a + Math.max(0, s.amount - s.previous_amount) : a, 0);
    const dupSave = Object.values(list.reduce((acc, s) => { const k = s.amount; acc[k] = (acc[k] || 0) + 1; return acc; }, {}))
      .filter(c => c > 1).length * (total / Math.max(list.length, 1));

    const months = ['Month 1', 'Month 2', 'Month 3', 'Month 4', 'Month 5', 'Month 6'];
    const unmanaged = months.map((_, i) => Math.round(total * (i + 1) * 100) / 100);
    const finguard = months.map((_, i) => {
      const appliedSavings = (idleSave + hikeSave + dupSave) * ((i + 1) / 6);
      return Math.max(0, Math.round((total * (i + 1) - appliedSavings) * 100) / 100);
    });

    res.json({ labels: months, unmanaged, finguard });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ---------------------------------------------------------------------------
// BANK STATEMENT GHOST-CHARGE RECONCILER (CSV)
// ---------------------------------------------------------------------------
app.post('/api/bank/reconcile', authenticateUser, upload.single('statement'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No statement file uploaded.' });

  try {
    const text = req.file.buffer.toString('utf-8');
    let records = [];
    try {
      records = csvParse(text, { columns: true, skip_empty_lines: true, trim: true });
    } catch (e) {
      return res.status(400).json({ error: 'Invalid CSV format. Expected columns: date, narration, debit.' });
    }

    const { data: subs } = await supabaseAdmin.from('subscriptions').select('*').eq('user_id', req.user.id);
    const list = subs || [];

    const matched = [];
    const ghosts = [];

    for (const row of records) {
      const narration = String(row.narration || row.description || row.vendor || '').toLowerCase();
      const debit = parseFloat(row.debit || row.amount || 0);
      if (!debit || debit <= 0) continue;

      const hit = list.find(s =>
        narration.includes((s.vendor_name || '').toLowerCase().split(' ')[0]) &&
        Math.abs((parseFloat(s.amount) || 0) - debit) < Math.max(50, debit * 0.1)
      );

      if (hit) matched.push({ row, subscription: hit.vendor_name });
      else ghosts.push({ date: row.date || '', narration: row.narration || row.description || '', debit });
    }

    const { data: saved } = await supabaseAdmin.from('bank_statements').insert([{
      user_id: req.user.id,
      file_name: req.file.originalname,
      total_rows: records.length,
      matched_rows: matched.length,
      unmatched_rows: ghosts.length,
      ghost_charges: ghosts
    }]).select().single();

    res.json({
      statementId: saved?.id,
      total: records.length,
      matched: matched.length,
      ghosts
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// CASHFREE DUMMY KYB (INR 10 token) — simulated realistic flow
// ---------------------------------------------------------------------------
app.post('/api/cashfree/create-order', authenticateUser, async (req, res) => {
  try {
    const orderId = 'FG_' + Date.now() + '_' + crypto.randomBytes(4).toString('hex');

    const { data: txn, error } = await supabaseAdmin.from('transactions').insert([{
      user_id: req.user.id,
      order_id: orderId,
      amount: 10.00,
      currency: 'INR',
      purpose: 'KYB_VERIFICATION',
      status: 'PENDING',
      provider: 'CASHFREE_SANDBOX',
      gateway_response: {
        simulated: true,
        app_id: process.env.CASHFREE_APP_ID || 'TEST_APP_ID',
        api_url: process.env.CASHFREE_API_URL || 'https://sandbox.cashfree.com/pg'
      }
    }]).select().single();

    if (error) throw error;

    // Simulated Cashfree sandbox payment session
    res.json({
      success: true,
      orderId,
      amount: 10.00,
      currency: 'INR',
      paymentSessionId: 'session_' + crypto.randomBytes(8).toString('hex'),
      cashfreeAppId: process.env.CASHFREE_APP_ID,
      environment: process.env.CASHFREE_ENV || 'sandbox',
      txnId: txn.id,
      note: 'Sandbox simulation — no real charge will be made.'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/cashfree/verify-payment', authenticateUser, async (req, res) => {
  try {
    const { orderId } = req.body;
    if (!orderId) return res.status(400).json({ error: 'orderId required' });

    const { data: txn } = await supabaseAdmin.from('transactions').select('*').eq('order_id', orderId).eq('user_id', req.user.id).single();
    if (!txn) return res.status(404).json({ error: 'Transaction not found' });
    if (txn.status === 'SUCCESS') {
      return res.json({ success: true, alreadyProcessed: true });
    }

    // Mark success
    await supabaseAdmin.from('transactions').update({
      status: 'SUCCESS',
      gateway_response: { ...txn.gateway_response, paid_at: new Date().toISOString(), simulated: true }
    }).eq('id', txn.id);

    // Ensure org exists
    const org = await ensureOrgForUser(req.user.id);

    // Upgrade org + credit wallet 10.00
    await supabaseAdmin.from('organizations').update({
      verification_status: 'ENTERPRISE_VERIFIED',
      wallet_credits: parseFloat(org.wallet_credits || 0) + 10.00
    }).eq('id', org.id);

    await supabaseAdmin.from('profiles').update({
      verification_status: 'ENTERPRISE_VERIFIED',
      wallet_credits: 10.00
    }).eq('id', req.user.id);

    // Send receipt email via Resend
    const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
    if (resendApiKey) {
      const receiptHtml = `
        <div style="font-family:Arial,sans-serif;max-width:580px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;background:#ffffff;">
          <h2 style="color:#0f172a;margin:0 0 6px;">FinGuard AI — Payment Receipt</h2>
          <p style="color:#64748b;margin:0 0 18px;font-size:13px;">KYB Verification Token</p>
          <table style="width:100%;font-size:13px;color:#1e293b;border-collapse:collapse;">
            <tr><td style="padding:6px 0;">Order ID</td><td style="text-align:right;"><code>${orderId}</code></td></tr>
            <tr><td style="padding:6px 0;">Amount Paid</td><td style="text-align:right;"><strong>₹10.00</strong></td></tr>
            <tr><td style="padding:6px 0;">Wallet Credit</td><td style="text-align:right;">+₹10.00</td></tr>
            <tr><td style="padding:6px 0;">Status</td><td style="text-align:right;color:#16a34a;font-weight:700;">ENTERPRISE VERIFIED</td></tr>
            <tr><td style="padding:6px 0;">Provider</td><td style="text-align:right;">Cashfree Sandbox (Simulated)</td></tr>
          </table>
          <p style="font-size:12px;color:#64748b;margin-top:18px;">Thank you for verifying your workspace with FinGuard AI.</p>
        </div>`;
      try {
        await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${resendApiKey}` },
          body: JSON.stringify({
            from: 'FinGuard AI <onboarding@resend.dev>',
            to: [req.user.email],
            subject: `Payment Receipt — ₹10.00 KYB Verification (${orderId})`,
            html: receiptHtml
          })
        });
      } catch (e) { /* silent */ }
    }

    await pushNotification(req.user.id, 'Workspace Verified', 'Your workspace is now ENTERPRISE_VERIFIED. ₹10.00 credited to wallet.', 'success');
    await logAudit(req.user.id, 'KYB_VERIFIED', 'organization', org.id, { orderId, amount: 10 });

    res.json({ success: true, verificationStatus: 'ENTERPRISE_VERIFIED', walletCredits: 10.00 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// TWO-WAY EMAIL ACTION LINKS (PUBLIC — token-based)
// ---------------------------------------------------------------------------
app.get('/api/action/respond', async (req, res) => {
  try {
    const { token } = req.query;
    if (!token) return res.status(400).send('<h2>Invalid action link.</h2>');

    let payload;
    try {
      payload = jwt.verify(token, ACTION_SECRET);
    } catch (e) {
      return res.status(400).send('<h2 style="font-family:sans-serif;">This link has expired or is invalid.</h2>');
    }

    const { sid, uid, act } = payload;
    if (!['approve', 'block'].includes(act)) {
      return res.status(400).send('<h2>Unknown action.</h2>');
    }

    // One-time-use check
    const { data: tokenRow } = await supabaseAdmin.from('action_tokens').select('*').eq('token', token).maybeSingle();
    if (tokenRow && tokenRow.used) {
      return res.send('<h2 style="font-family:sans-serif;color:#b45309;">This action was already recorded.</h2>');
    }

    const newStatus = act === 'approve' ? 'active' : 'cancelled';
    const reason = act === 'approve' ? 'Approved via email link' : 'Blocked & cancelled via email link';

    const { data: updated, error } = await supabaseAdmin.from('subscriptions')
      .update({ status: newStatus, last_action_at: new Date().toISOString(), blocked_reason: reason })
      .eq('id', sid).eq('user_id', uid).select().single();

    if (error) return res.status(500).send('<h2>Could not update subscription.</h2>');

    if (tokenRow) {
      await supabaseAdmin.from('action_tokens').update({ used: true }).eq('id', tokenRow.id);
    }

    await pushNotification(uid, `Subscription ${newStatus === 'active' ? 'Approved' : 'Blocked'}`, `"${updated.vendor_name}" was ${newStatus} via email action.`, newStatus === 'active' ? 'success' : 'warn');

    const color = newStatus === 'active' ? '#16a34a' : '#dc2626';
    const label = newStatus === 'active' ? 'Renewal Approved' : 'Subscription Blocked & Cancelled';
    res.send(`
      <html><body style="font-family:'Segoe UI',Arial,sans-serif;background:#f8fafc;padding:40px;text-align:center;">
        <div style="max-width:480px;margin:0 auto;background:#fff;padding:32px;border-radius:12px;border:1px solid #e2e8f0;">
          <h2 style="color:${color};margin:0 0 10px;">${label}</h2>
          <p style="color:#334155;font-size:14px;">Vendor: <strong>${updated.vendor_name}</strong></p>
          <p style="color:#334155;font-size:14px;">Amount: <strong>${updated.currency} ${updated.amount}</strong></p>
          <p style="color:#64748b;font-size:12px;margin-top:18px;">FinGuard AI — Autonomous SaaS Governance</p>
        </div>
      </body></html>
    `);
  } catch (err) {
    res.status(500).send('<h2>Server error processing action.</h2>');
  }
});

// ---------------------------------------------------------------------------
// NOTIFICATIONS
// ---------------------------------------------------------------------------
app.get('/api/notifications', authenticateUser, async (req, res) => {
  try {
    const { data } = await supabaseAdmin.from('notifications').select('*').eq('user_id', req.user.id).order('created_at', { ascending: false }).limit(50);
    const unread = (data || []).filter(n => !n.is_read).length;
    res.json({ items: data || [], unread });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.patch('/api/notifications/:id/read', authenticateUser, async (req, res) => {
  try {
    await supabaseAdmin.from('notifications').update({ is_read: true }).eq('id', req.params.id).eq('user_id', req.user.id);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.patch('/api/notifications/mark-all-read', authenticateUser, async (req, res) => {
  try {
    await supabaseAdmin.from('notifications').update({ is_read: true }).eq('user_id', req.user.id);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ---------------------------------------------------------------------------
// CRON — Renewal Radar (IST timezone)
// ---------------------------------------------------------------------------
cron.schedule('0 0 * * *', async () => {
  console.log('[FINGUARD RADAR] Scanning upcoming renewals (48h)...');
  try {
    const today = new Date();
    const inTwoDays = new Date();
    inTwoDays.setDate(today.getDate() + 2);

    const { data: imminentSubs } = await supabaseAdmin
      .from('subscriptions')
      .select('*, profiles(full_name, phone_number)')
      .gte('renewal_date', today.toISOString().split('T')[0])
      .lte('renewal_date', inTwoDays.toISOString().split('T')[0])
      .eq('status', 'active');

    if (imminentSubs && imminentSubs.length > 0) {
      for (const sub of imminentSubs) {
        const { data: { user } } = await supabaseAdmin.auth.admin.getUserById(sub.user_id);
        if (user && user.email) {
          let approveUrl = null, blockUrl = null;
          try {
            const approveTok = jwt.sign({ sid: sub.id, uid: sub.user_id, act: 'approve' }, ACTION_SECRET, { expiresIn: '72h' });
            const blockTok = jwt.sign({ sid: sub.id, uid: sub.user_id, act: 'block' }, ACTION_SECRET, { expiresIn: '72h' });
            const base = (process.env.PUBLIC_APP_URL || '').replace(/\/$/, '');
            if (base) {
              approveUrl = `${base}/api/action/respond?token=${approveTok}`;
              blockUrl = `${base}/api/action/respond?token=${blockTok}`;
              await supabaseAdmin.from('action_tokens').insert([
                { token: approveTok, subscription_id: sub.id, user_id: sub.user_id, expires_at: new Date(Date.now() + 72 * 3600 * 1000).toISOString() },
                { token: blockTok, subscription_id: sub.id, user_id: sub.user_id, expires_at: new Date(Date.now() + 72 * 3600 * 1000).toISOString() }
              ]);
            }
          } catch (e) { /* ignore token build error */ }

          await dispatchResendAlertEmail(user.email, sub.profiles?.full_name, sub.vendor_name, sub.amount, sub.currency, sub.renewal_date, { approveUrl, blockUrl });
        }
        if (sub.profiles?.phone_number) {
          await dispatchOmnidimensionVoiceCall(sub.profiles.phone_number, sub.profiles.full_name, sub.vendor_name, sub.amount, sub.currency, sub.renewal_date);
        }
      }
    }
  } catch (cronErr) {
    console.error('[CRON RADAR EXCEPTION]:', cronErr.message);
  }
}, { timezone: 'Asia/Kolkata' });

// ---------------------------------------------------------------------------
// CATCH-ALL + STARTUP
// ---------------------------------------------------------------------------
// --- Setup New Modular Features ---
setupAssistantRoutes(app, supabaseAdmin, authenticateUser);
// ----------------------------------
app.get('*', (req, res) => {
  const indexPath = path.join(publicPath, 'index.html');
  if (fs.existsSync(indexPath)) res.sendFile(indexPath);
  else res.status(200).send('<h2>FinGuard AI Running.</h2>');
});

async function forceNgrokConnect(port, token) {
  const sanitizedToken = token.trim();
  try {
    const session = await new ngrok.SessionBuilder().authtoken(sanitizedToken).connect();
    const listener = await session.httpEndpoint().listen();
    listener.forward(`127.0.0.1:${port}`);
    return listener.url();
  } catch (err) {
    const listener = await ngrok.forward({ addr: port, authtoken: sanitizedToken });
    return listener.url();
  }
}

const server = app.listen(PORT, HOST, async () => {
  console.log(`\n=====================================================`);
  console.log(` FINGUARD AI ENGINE RUNNING: http://${process.env.SERVER_HOST_IP || '127.0.0.1'}:${PORT}`);
  console.log(` RESEND EMAIL AGENT: ARMED`);
  console.log(` OMNIDIMENSION VOICE AGENT: ARMED`);
  console.log(` TELEGRAM TELEMETRY AGENT: ACTIVE (IST GMT+5:30)`);
  console.log(` CASHFREE SANDBOX KYB: SIMULATION MODE`);
  console.log(`=====================================================`);

  const rawToken = (process.env.NGROK_AUTHTOKEN || '').trim();
  if (rawToken) {
    try {
      const ngrokUrl = await forceNgrokConnect(PORT, rawToken);
      console.log(`\n>>> NGROK URL: ${ngrokUrl}\n`);
    } catch (err) {
      console.error('[NGROK ERROR]:', err.message);
    }
  }
});

process.on('SIGTERM', () => server.close());
process.on('SIGINT', () => server.close());
