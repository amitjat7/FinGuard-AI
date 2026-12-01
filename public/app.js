// ============================================================================
// FinGuard AI — public/app.js (Part 1/3)
// Core: theme, session, profile, subscriptions (existing intact + extensions)
// ============================================================================

let supabaseClient = null;
let activeSubscriptions = [];
let userProfile = null;
let sessionStartTime = Date.now();
let selectedNewAvatarFile = null;
let originalProfileName = '';
let originalProfilePhone = '';
let originalProfileBudget = '';

// Multi-file carousel
let batchPendingReviewQueue = [];
let currentCarouselIndex = 0;
let pendingDeleteId = null;
let activeAgentTargetSub = null;

// NEW: Mode + notifications + charts
let currentMode = 'personal';
let currentOrgId = null;
let notificationsUnread = 0;
let charts = {
  deptDonut: null,
  budgetBar: null,
  riskBar: null,
  savingsLine: null
};

const LIVE_EXCHANGE_RATES = {
  INR: 1, USD: 94.5, EUR: 102.0, GBP: 120.0
};

// ============================================================================
// THEME
// ============================================================================
function initThemeEngine() {
  const savedTheme = localStorage.getItem('tf_theme') || 'light';
  document.documentElement.setAttribute('data-theme', savedTheme);

  const themeBtn = document.getElementById('theme-toggle-btn');
  themeBtn?.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    const target = current === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', target);
    localStorage.setItem('tf_theme', target);
    // Re-render charts on theme change (colors depend on theme)
    if (currentMode === 'organization' || activeSubscriptions.length > 0) {
      setTimeout(() => renderAllCharts(), 100);
    }
  });
}

function setBackgroundScroll(isLocked) {
  if (isLocked) {
    document.body.classList.add('scroll-lock');
  } else {
    const overlays = [
      'analysis-drawer', 'profile-modal', 'avatar-lightbox-modal', 'legal-modal',
      'manual-modal', 'carousel-modal', 'delete-confirm-modal', 'agent-modal',
      'logout-modal', 'cashfree-modal', 'cashfree-success-modal', 'bank-recon-modal'
    ];
    let hasActive = false;
    overlays.forEach(id => {
      const el = document.getElementById(id);
      if (el && el.style.display === 'flex') hasActive = true;
    });
    if (!hasActive) document.body.classList.remove('scroll-lock');
  }
}

function showToast(message, type) {
  const toast = document.getElementById('toast');
  const indicator = document.getElementById('toast-indicator');
  const msgEl = document.getElementById('toast-message');
  if (!toast) return;

  msgEl.textContent = message;
  const color = type === 'error' ? 'var(--danger)'
    : type === 'warn' ? 'var(--warn)'
    : type === 'success' ? 'var(--success)'
    : 'var(--primary)';
  indicator.style.backgroundColor = color;
  toast.classList.add('show');

  setTimeout(() => toast.classList.remove('show'), 4200);
}

function toggleButtonLoading(btn, isLoading, customText = '') {
  if (!btn) return;
  const spinner = btn.querySelector('.inline-btn-spinner');
  const textEl = btn.querySelector('.btn-text-content');

  if (isLoading) {
    btn.disabled = true;
    if (spinner) spinner.style.display = 'inline-block';
    if (textEl && customText) textEl.textContent = customText;
  } else {
    btn.disabled = false;
    if (spinner) spinner.style.display = 'none';
    if (textEl && customText) textEl.textContent = customText;
  }
}

// Exit telemetry
window.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    const timeSpentSec = Math.round((Date.now() - sessionStartTime) / 1000);
    const isLoggedIn = Boolean(userProfile);
    navigator.sendBeacon('/api/telemetry/exit', JSON.stringify({
      durationSeconds: timeSpentSec, isLoggedIn
    }));
  }
});

// Canvas contrast preprocessor (intact)
function preprocessImageWithCanvas(file) {
  return new Promise((resolve) => {
    if (file.type === 'application/pdf') return resolve(file);

    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        canvas.width = img.width;
        canvas.height = img.height;
        ctx.drawImage(img, 0, 0);

        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const d = imgData.data;
        for (let i = 0; i < d.length; i += 4) {
          const v = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
          const contrasted = v > 128 ? 255 : Math.max(0, v - 20);
          d[i] = contrasted;
          d[i + 1] = contrasted;
          d[i + 2] = contrasted;
        }
        ctx.putImageData(imgData, 0, 0);
        canvas.toBlob((blob) => resolve(blob || file), 'image/jpeg', 0.9);
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

// ============================================================================
// APP INIT
// ============================================================================
async function startApp() {
  initThemeEngine();

  const isRefreshed = performance.getEntriesByType('navigation')[0]?.type === 'reload';
  fetch('/api/telemetry/visit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userAgent: navigator.userAgent, isRefresh: isRefreshed })
  }).catch(() => {});

  try {
    const configRes = await fetch('/api/config');
    const config = await configRes.json();

    if (!config.supabaseUrl || !config.supabaseAnonKey) {
      throw new Error("Supabase credentials missing on server.");
    }

    supabaseClient = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
    const { data: { session } } = await supabaseClient.auth.getSession();
    await handleSession(session);

    supabaseClient.auth.onAuthStateChange(async (_, session) => {
      await handleSession(session);
    });
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    const loader = document.getElementById('initial-page-loader');
    if (loader) loader.style.display = 'none';
  }
}

// ============================================================================
// SESSION HANDLING
// ============================================================================
async function handleSession(session) {
  const authSec = document.getElementById('auth-section');
  const appSec = document.getElementById('app-section');
  const userProfileNav = document.getElementById('user-profile-container');
  const drawerAuthView = document.getElementById('drawer-auth-view');
  const drawerGuestView = document.getElementById('drawer-guest-view');
  const modeSwitcher = document.getElementById('mode-switcher');
  const notifBell = document.getElementById('notif-bell-wrap');

  if (session) {
    authSec.style.display = 'none';
    appSec.style.display = 'block';
    userProfileNav.style.display = 'flex';
    drawerAuthView.style.display = 'block';
    drawerGuestView.style.display = 'none';
    if (modeSwitcher) modeSwitcher.style.display = 'flex';
    if (notifBell) notifBell.style.display = 'block';

    await fetchProfile();
    await loadModePreference();
    await fetchSubscriptions();
    await loadNotifications();
    await loadOrgBanner();
    await renderAllCharts();
    await refreshFinOpsAudit();
    await refreshBudgetTracker();

    if (!sessionStorage.getItem('tf_auth_notified')) {
      fetch('/api/telemetry/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventType: 'LOGIN',
          userEmail: session.user.email,
          userName: userProfile?.full_name || session.user.user_metadata?.full_name || 'User',
          avatarUrl: userProfile?.avatar_url || session.user.user_metadata?.avatar_url || ''
        })
      }).catch(() => {});
      sessionStorage.setItem('tf_auth_notified', 'true');
    }
  } else {
    sessionStorage.removeItem('tf_auth_notified');
    authSec.style.display = 'flex';
    appSec.style.display = 'none';
    userProfileNav.style.display = 'none';
    drawerAuthView.style.display = 'none';
    drawerGuestView.style.display = 'block';
    if (modeSwitcher) modeSwitcher.style.display = 'none';
    if (notifBell) notifBell.style.display = 'none';
  }
}

// OAuth (intact)
document.getElementById('google-login-btn')?.addEventListener('click', (e) => initiateOAuth(e.currentTarget, 'google'));
document.getElementById('github-login-btn')?.addEventListener('click', (e) => initiateOAuth(e.currentTarget, 'github'));

async function initiateOAuth(buttonEl, provider) {
  if (!supabaseClient) return;
  const isGoogle = provider === 'google';
  toggleButtonLoading(buttonEl, true, `Connecting ${isGoogle ? 'Google' : 'GitHub'}...`);

  const { error } = await supabaseClient.auth.signInWithOAuth({
    provider,
    options: { redirectTo: window.location.origin }
  });

  if (error) {
    toggleButtonLoading(buttonEl, false, `Continue with ${isGoogle ? 'Google' : 'GitHub'}`);
    showToast(error.message, 'error');
  }
}

// ============================================================================
// PROFILE
// ============================================================================
async function fetchProfile() {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;

  try {
    const res = await fetch('/api/profile', {
      headers: { 'Authorization': `Bearer ${session.access_token}` }
    });
    userProfile = await res.json();

    const avatarUrl = userProfile.avatar_url || `https://ui-avatars.com/api/?name=${encodeURIComponent(userProfile.full_name || 'User')}&background=0284c7&color=fff`;
    document.getElementById('header-avatar').src = avatarUrl;
    document.getElementById('modal-avatar-preview').src = avatarUrl;
    document.getElementById('profile-email-input').value = session.user.email;

    originalProfileName = userProfile.full_name || '';
    originalProfilePhone = userProfile.phone_number || '';
    originalProfileBudget = userProfile.monthly_budget ? String(userProfile.monthly_budget) : '';

    document.getElementById('profile-name-input').value = originalProfileName;
    document.getElementById('profile-phone-input').value = originalProfilePhone;
    document.getElementById('profile-budget-input').value = originalProfileBudget;

    currentMode = userProfile.active_mode || 'personal';
    currentOrgId = userProfile.org_id || null;
    applyModeUI(currentMode);

    checkProfileChanges();
  } catch (err) {
    console.error('Profile fetch failure:', err);
  }
}

function checkProfileChanges() {
  const saveBtn = document.getElementById('save-profile-btn');
  if (!saveBtn) return;
  const currentName = document.getElementById('profile-name-input').value.trim();
  const currentPhone = document.getElementById('profile-phone-input').value.trim();
  const currentBudget = document.getElementById('profile-budget-input').value.trim();

  const changed =
    (currentName !== originalProfileName.trim() && currentName.length > 0) ||
    (currentPhone !== originalProfilePhone.trim()) ||
    (currentBudget !== originalProfileBudget) ||
    Boolean(selectedNewAvatarFile);

  saveBtn.disabled = !changed;
  saveBtn.classList.toggle('btn-disabled', !changed);
}

document.getElementById('profile-name-input')?.addEventListener('input', checkProfileChanges);
document.getElementById('profile-phone-input')?.addEventListener('input', checkProfileChanges);
document.getElementById('profile-budget-input')?.addEventListener('input', checkProfileChanges);

document.getElementById('profile-trigger')?.addEventListener('click', () => {
  const modal = document.getElementById('profile-modal');
  modal.style.display = 'flex';
  setBackgroundScroll(true);
  checkProfileChanges();
  fetchAuditLogs();
});

window.closeProfileModal = function() {
  document.getElementById('profile-modal').style.display = 'none';
  selectedNewAvatarFile = null;
  document.getElementById('profile-name-input').value = originalProfileName;
  document.getElementById('profile-phone-input').value = originalProfilePhone;
  document.getElementById('profile-budget-input').value = originalProfileBudget;
  setBackgroundScroll(false);
};

document.getElementById('view-avatar-full-btn')?.addEventListener('click', () => {
  const currentImgSrc = document.getElementById('modal-avatar-preview').src;
  document.getElementById('lightbox-img').src = currentImgSrc;
  document.getElementById('avatar-lightbox-modal').style.display = 'flex';
  setBackgroundScroll(true);
});

window.closeAvatarLightbox = function() {
  document.getElementById('avatar-lightbox-modal').style.display = 'none';
  setBackgroundScroll(false);
};

document.getElementById('avatar-file-input')?.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const validTypes = ['image/jpeg', 'image/jpg', 'image/png'];
  if (!validTypes.includes(file.type)) return showToast('Only JPG, JPEG, PNG allowed.', 'error');
  if (file.size > 500 * 1024) return showToast('Max size 500KB.', 'error');

  selectedNewAvatarFile = file;
  const reader = new FileReader();
  reader.onload = (ev) => { document.getElementById('modal-avatar-preview').src = ev.target.result; };
  reader.readAsDataURL(file);
  checkProfileChanges();
  showToast('Photo selected. Click "Save Profile Changes".', 'warn');
});

document.getElementById('save-profile-btn')?.addEventListener('click', async (e) => {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;
  const saveBtn = e.currentTarget;
  toggleButtonLoading(saveBtn, true, 'Saving...');

  try {
    let uploadedPublicUrl = userProfile?.avatar_url || null;
    if (selectedNewAvatarFile) {
      const fileExt = selectedNewAvatarFile.name.split('.').pop();
      const filePath = `${session.user.id}/avatar_${Date.now()}.${fileExt}`;
      const { error: uploadError } = await supabaseClient.storage
        .from('avatars').upload(filePath, selectedNewAvatarFile, { upsert: true });
      if (uploadError) throw uploadError;
      const { data: { publicUrl } } = supabaseClient.storage.from('avatars').getPublicUrl(filePath);
      uploadedPublicUrl = publicUrl;
    }

    const newName = document.getElementById('profile-name-input').value.trim();
    const newPhone = document.getElementById('profile-phone-input').value.trim();
    const newBudget = document.getElementById('profile-budget-input').value.trim();

    const updateRes = await fetch('/api/profile', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session.access_token}`
      },
      body: JSON.stringify({
        fullName: newName,
        avatarUrl: uploadedPublicUrl,
        phoneNumber: newPhone,
        monthlyBudget: newBudget ? parseFloat(newBudget) : 0
      })
    });

    const updateData = await updateRes.json();
    if (!updateRes.ok) throw new Error(updateData.error);

    originalProfileName = newName;
    originalProfilePhone = newPhone;
    originalProfileBudget = newBudget;
    selectedNewAvatarFile = null;
    if (uploadedPublicUrl) document.getElementById('header-avatar').src = uploadedPublicUrl;

    showToast('Profile saved!', 'success');
    closeProfileModal();
    await fetchProfile();
    await refreshBudgetTracker();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    toggleButtonLoading(saveBtn, false, 'Save Profile Changes');
    checkProfileChanges();
  }
});

// Logout
document.getElementById('initiate-logout-btn')?.addEventListener('click', () => {
  closeProfileModal();
  document.getElementById('logout-modal').style.display = 'flex';
  document.getElementById('logout-confirm-view').style.display = 'block';
  document.getElementById('logout-countdown-view').style.display = 'none';
  setBackgroundScroll(true);
});

document.getElementById('confirm-logout-btn')?.addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  toggleButtonLoading(btn, true, 'Signing Out...');
  document.getElementById('logout-confirm-view').style.display = 'none';
  document.getElementById('logout-countdown-view').style.display = 'block';

  const durationSeconds = Math.round((Date.now() - sessionStartTime) / 1000);
  fetch('/api/telemetry/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      eventType: 'LOGOUT',
      userEmail: document.getElementById('profile-email-input').value,
      userName: userProfile?.full_name || 'User',
      sessionDuration: durationSeconds
    })
  }).catch(() => {});

  setTimeout(async () => {
    if (supabaseClient) await supabaseClient.auth.signOut();
    localStorage.clear();
    window.location.replace('/');
  }, 900);
});

// ============================================================================
// SUBSCRIPTIONS
// ============================================================================
async function fetchSubscriptions() {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;

  const res = await fetch('/api/subscriptions', {
    headers: { 'Authorization': `Bearer ${session.access_token}` }
  });

  activeSubscriptions = await res.json();
  renderAuditTable(activeSubscriptions);
  refreshAnalytics(activeSubscriptions);
  renderDrawerAnalysis(activeSubscriptions);
}

function refreshAnalytics(list) {
  let totalBurnInr = 0;
  let alertsCount = 0;
  const today = new Date();
  const nextWeek = new Date();
  nextWeek.setDate(today.getDate() + 7);

  const catSumsInr = {
    'Cloud / Infrastructure': 0, 'Developer Tools': 0,
    'Productivity': 0, 'Entertainment': 0, 'General': 0
  };

  list.forEach(item => {
    const raw = parseFloat(item.amount) || 0;
    const curr = (item.currency || 'INR').toUpperCase();
    const rate = LIVE_EXCHANGE_RATES[curr] || 1;
    let monthly = raw * rate;
    if (item.billing_cycle === 'yearly') monthly /= 12;
    if (item.billing_cycle === 'quarterly') monthly /= 3;
    totalBurnInr += monthly;
    const cat = catSumsInr[item.category] !== undefined ? item.category : 'General';
    catSumsInr[cat] += monthly;
    const renewal = new Date(item.renewal_date);
    if (renewal >= today && renewal <= nextWeek) alertsCount++;
  });

  const approxUsd = Math.round(totalBurnInr / LIVE_EXCHANGE_RATES.USD);
  document.getElementById('kpi-burn').textContent = `₹${Math.round(totalBurnInr).toLocaleString()}`;
  document.getElementById('kpi-burn-sub').textContent = `~$${approxUsd.toLocaleString()} USD Total / Month`;
  document.getElementById('kpi-count').textContent = String(list.length);
  document.getElementById('kpi-alerts').textContent = String(alertsCount);

  const sum = totalBurnInr > 0 ? totalBurnInr : 1;
  const getPct = (v) => totalBurnInr > 0 ? Math.round((v / sum) * 100) : 0;
  const pCloud = getPct(catSumsInr['Cloud / Infrastructure']);
  const pDev = getPct(catSumsInr['Developer Tools']);
  const pProd = getPct(catSumsInr['Productivity']);
  const pEnt = getPct(catSumsInr['Entertainment']);
  const pGen = Math.max(0, 100 - (pCloud + pDev + pProd + pEnt));

  document.getElementById('bar-cloud').style.width = pCloud + '%';
  document.getElementById('bar-dev').style.width = pDev + '%';
  document.getElementById('bar-prod').style.width = pProd + '%';
  document.getElementById('bar-ent').style.width = pEnt + '%';
  document.getElementById('bar-gen').style.width = pGen + '%';
  document.getElementById('pct-cloud').textContent = pCloud + '%';
  document.getElementById('pct-dev').textContent = pDev + '%';
  document.getElementById('pct-prod').textContent = pProd + '%';
  document.getElementById('pct-ent').textContent = pEnt + '%';
  document.getElementById('pct-gen').textContent = pGen + '%';
}

function formatLoggedTimestamp(iso) {
  if (!iso) return 'Realtime';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short',
      year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true
    }).format(new Date(iso));
  } catch { return iso; }
}

function renderAuditTable(list) {
  const tbody = document.getElementById('subscriptions-body');
  if (!tbody) return;

  if (list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="9" class="empty-state-cell">No active invoices found. Upload a receipt above to begin auditing.</td></tr>';
    return;
  }

  const vendorMap = {};
  list.forEach(s => {
    const k = (s.vendor_name || '').toLowerCase().trim();
    vendorMap[k] = (vendorMap[k] || 0) + 1;
  });

  const today = new Date();
  const nextWeek = new Date();
  nextWeek.setDate(today.getDate() + 7);

  tbody.innerHTML = list.map(item => {
    const renewal = new Date(item.renewal_date);
    const isDue = (renewal >= today && renewal <= nextWeek);
    const isDup = vendorMap[(item.vendor_name || '').toLowerCase().trim()] > 1;
    const hasGstin = item.vendor_gstin && item.vendor_gstin.trim() !== '';
    const hasHike = item.previous_amount && item.amount > item.previous_amount * 1.05;
    const hikePct = hasHike ? Math.round(((item.amount - item.previous_amount) / item.previous_amount) * 100) : 0;

    const currSymbol = item.currency === 'USD' ? '$' : item.currency === 'EUR' ? '€' : item.currency === 'GBP' ? '£' : '₹';
    const status = item.status || 'active';
    const statusLabel = {
      active: 'Active', paused: 'Paused', cancelled: 'Cancelled',
      trial: 'Trial', pending_cfo: 'Pending CFO'
    }[status] || 'Active';

    const rowStyle = status === 'cancelled' ? 'style="opacity:0.55;"' : status === 'paused' ? 'style="opacity:0.75;"' : '';

    return `
      <tr ${rowStyle}>
        <td>
          <strong>${item.vendor_name}</strong>
          ${isDup ? ' <span class="badge-price-hike" style="background:rgba(148,163,184,0.2);color:var(--text-muted);">DUP</span>' : ''}
          ${hasHike ? ` <span class="badge-price-hike">+${hikePct}%</span>` : ''}
        </td>
        <td>${currSymbol} ${parseFloat(item.amount).toLocaleString()}</td>
        <td><span class="badge-tag">${item.category || 'General'}</span></td>
        <td><span class="badge-tag">${item.department || 'General'}</span></td>
        <td style="text-transform: capitalize;">${item.billing_cycle || 'monthly'}</td>
        <td>${item.renewal_date} ${isDue ? '<span class="badge-due" style="font-size:9px;">Due</span>' : ''}</td>
        <td>${hasGstin ? `<span class="badge-gstin-ok">${item.vendor_gstin.slice(0, 8)}…</span>` : '<span class="badge-no-gstin">No GSTIN</span>'}</td>
        <td>
          <select class="status-select-inline" onchange="changeSubscriptionStatus('${item.id}', this.value)">
            <option value="active" ${status === 'active' ? 'selected' : ''}>Active</option>
            <option value="paused" ${status === 'paused' ? 'selected' : ''}>Paused</option>
            <option value="cancelled" ${status === 'cancelled' ? 'selected' : ''}>Cancelled</option>
            <option value="trial" ${status === 'trial' ? 'selected' : ''}>Trial</option>
            <option value="pending_cfo" ${status === 'pending_cfo' ? 'selected' : ''}>Pending CFO</option>
          </select>
        </td>
        <td class="table-actions-cell">
          <button onclick="openAgentModal('${item.id}')" class="btn-agent-trigger">AI Agent</button>
          <button onclick="editSubscription('${item.id}')" class="btn-edit-thick">Edit</button>
          <button onclick="openDeleteModal('${item.id}', '${item.vendor_name.replace(/'/g, "\\'")}')" class="btn-del-thick">Delete</button>
        </td>
      </tr>
    `;
  }).join('');
}

// ============================================================================
// DRAWER ANALYSIS (Gini + GST ITC)
// ============================================================================
function renderDrawerAnalysis(list) {
  let totalInr = 0;
  const catSums = {};
  let maxSingle = 0;

  list.forEach(item => {
    const raw = parseFloat(item.amount) || 0;
    const rate = LIVE_EXCHANGE_RATES[(item.currency || 'INR').toUpperCase()] || 1;
    const costInr = raw * rate;
    totalInr += costInr;
    if (costInr > maxSingle) maxSingle = costInr;
    const cat = item.category || 'General';
    catSums[cat] = (catSums[cat] || 0) + costInr;
  });

  const approxUsd = Math.round(totalInr / LIVE_EXCHANGE_RATES.USD);
  document.getElementById('drawer-total-burn').textContent = `₹${Math.round(totalInr).toLocaleString()}`;
  document.getElementById('drawer-total-burn-usd').textContent = `~$${approxUsd.toLocaleString()} USD`;

  const concentration = totalInr > 0 ? (maxSingle / totalInr) : 0;
  const riskEl = document.getElementById('drawer-risk-metric');
  if (concentration > 0.65) { riskEl.textContent = 'High Dependency'; riskEl.style.color = 'var(--danger)'; }
  else if (concentration > 0.4) { riskEl.textContent = 'Moderate Spread'; riskEl.style.color = 'var(--warn)'; }
  else { riskEl.textContent = 'Well Balanced'; riskEl.style.color = 'var(--success)'; }

  const container = document.getElementById('drawer-category-rows');
  if (container) {
    container.innerHTML = Object.keys(catSums).map(cat => {
      const pct = totalInr > 0 ? Math.round((catSums[cat] / totalInr) * 100) : 0;
      return `<div class="drawer-cat-row"><span>${cat}</span><strong>₹${Math.round(catSums[cat]).toLocaleString()} (${pct}%)</strong></div>`;
    }).join('');
  }

  drawCategoryPie(catSums, totalInr);

  // GST ITC loss
  const missingGstin = list.filter(s => !s.vendor_gstin || s.vendor_gstin.trim() === '');
  const itcLoss = missingGstin.reduce((a, s) => a + (parseFloat(s.amount) || 0) * 0.18, 0);
  const itcBox = document.getElementById('gst-itc-box');
  const itcMsg = document.getElementById('gst-itc-message');
  if (itcBox && itcMsg) {
    if (missingGstin.length > 0) {
      itcBox.style.display = 'block';
      itcMsg.innerHTML = `<strong>${missingGstin.length} vendor(s)</strong> missing GSTIN. Estimated ITC loss: <strong style="color:var(--danger);">₹${Math.round(itcLoss).toLocaleString()}/month</strong>. Add GSTIN in Edit to recover 18% Input Tax Credit.`;
    } else {
      itcBox.style.display = 'none';
    }
  }

  // KPI ITC
  const kpiItc = document.getElementById('kpi-itc');
  if (kpiItc) kpiItc.textContent = `₹${Math.round(itcLoss).toLocaleString()}`;

  // Gini
  const gini = computeGiniClient(list.map(s => parseFloat(s.amount) || 0));
  const giniFill = document.getElementById('gini-fill');
  if (giniFill) giniFill.style.width = `${Math.round(gini * 100)}%`;
}

function computeGiniClient(values) {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((a, b) => a + b, 0);
  if (sum === 0) return 0;
  let cum = 0;
  for (let i = 0; i < n; i++) cum += (i + 1) * sorted[i];
  return Math.max(0, Math.min(1, (2 * cum) / (n * sum) - (n + 1) / n));
}

function drawCategoryPie(catSums, total) {
  const canvas = document.getElementById('categoryChart');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const colors = ['#2563eb', '#059669', '#7c3aed', '#d97706', '#94a3b8'];
  const keys = Object.keys(catSums);
  if (keys.length === 0 || total === 0) {
    ctx.fillStyle = '#64748b';
    ctx.font = '12px Plus Jakarta Sans';
    ctx.fillText('No subscription expense data found.', 40, 110);
    return;
  }

  let y = 20;
  keys.forEach((key, idx) => {
    const barWidth = Math.max(12, Math.round((catSums[key] / total) * 180));
    ctx.fillStyle = colors[idx % colors.length];
    ctx.fillRect(10, y, barWidth, 18);
    ctx.fillStyle = '#64748b';
    ctx.font = '11px Plus Jakarta Sans';
    ctx.fillText(`${key} (₹${Math.round(catSums[key])})`, barWidth + 18, y + 13);
    y += 30;
  });
}
// ============================================================================
// FinGuard AI — public/app.js (Part 2/3)
// Mode switch, org banner, notifications, 4 charts, budget, FinOps audit,
// bank reconciler
// ============================================================================

// ============================================================================
// MODE SWITCHER
// ============================================================================
async function loadModePreference() {
  if (!userProfile) return;
  currentMode = userProfile.active_mode || 'personal';
  currentOrgId = userProfile.org_id || null;
  applyModeUI(currentMode);
}

function applyModeUI(mode) {
  const personalBtn = document.getElementById('mode-personal-btn');
  const orgBtn = document.getElementById('mode-org-btn');
  if (!personalBtn || !orgBtn) return;

  if (mode === 'organization') {
    orgBtn.classList.add('active');
    personalBtn.classList.remove('active');
  } else {
    personalBtn.classList.add('active');
    orgBtn.classList.remove('active');
  }
}

document.getElementById('mode-personal-btn')?.addEventListener('click', () => switchMode('personal'));
document.getElementById('mode-org-btn')?.addEventListener('click', () => switchMode('organization'));

async function switchMode(mode) {
  if (!supabaseClient) return;
  if (mode === currentMode) return;

  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;

  try {
    const res = await fetch('/api/mode/switch', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session.access_token}`
      },
      body: JSON.stringify({ mode })
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Mode switch failed');

    currentMode = mode;
    currentOrgId = data.orgId || null;
    applyModeUI(mode);

    showToast(`Switched to ${mode === 'organization' ? 'Organization' : 'Personal'} Mode`, 'success');

    await fetchProfile();
    await fetchSubscriptions();
    await loadOrgBanner();
    await renderAllCharts();
    await refreshFinOpsAudit();
    await refreshBudgetTracker();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// ============================================================================
// ORG BANNER + WALLET + KYB BUTTON
// ============================================================================
async function loadOrgBanner() {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;

  try {
    const res = await fetch('/api/org/summary', {
      headers: { 'Authorization': `Bearer ${session.access_token}` }
    });
    const data = await res.json();
    const banner = document.getElementById('org-verified-banner');
    if (!banner) return;

    if (!data.hasOrg) {
      banner.style.display = 'none';
      return;
    }

    banner.style.display = 'flex';
    const status = data.org?.verification_status || 'UNVERIFIED';
    const wallet = parseFloat(data.org?.wallet_credits || 0);

    const textEl = document.getElementById('org-verified-text');
    const walletEl = document.getElementById('org-wallet-text');
    const kybBtn = document.getElementById('kyb-start-btn');

    textEl.textContent = `Workspace: ${status}`;
    walletEl.textContent = `Wallet: ₹${wallet.toFixed(2)}`;

    if (status === 'ENTERPRISE_VERIFIED') {
      kybBtn.style.display = 'none';
      textEl.style.color = 'var(--success)';
    } else {
      kybBtn.style.display = 'inline-block';
      textEl.style.color = 'var(--warn)';
    }
  } catch (err) {
    console.error('Org banner error:', err);
  }
}

// ============================================================================
// NOTIFICATIONS
// ============================================================================
async function loadNotifications() {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;

  try {
    const res = await fetch('/api/notifications', {
      headers: { 'Authorization': `Bearer ${session.access_token}` }
    });
    const data = await res.json();
    notificationsUnread = data.unread || 0;
    renderNotificationBell();
    renderNotificationList(data.items || []);
  } catch (err) {
    console.error('Notifications error:', err);
  }
}

function renderNotificationBell() {
  const badge = document.getElementById('notif-badge');
  if (!badge) return;
  if (notificationsUnread > 0) {
    badge.textContent = notificationsUnread > 9 ? '9+' : String(notificationsUnread);
    badge.style.display = 'flex';
  } else {
    badge.style.display = 'none';
  }
}

function renderNotificationList(items) {
  const list = document.getElementById('notif-list');
  if (!list) return;

  if (items.length === 0) {
    list.innerHTML = '<div class="notif-empty">No notifications yet.</div>';
    return;
  }

  list.innerHTML = items.map(n => `
    <div class="notif-item ${n.is_read ? '' : 'unread'}" onclick="markNotificationRead('${n.id}')">
      <span class="notif-item-title">${escapeHtml(n.title)}</span>
      <span class="notif-item-msg">${escapeHtml(n.message)}</span>
      <span class="notif-item-time">${formatRelativeTime(n.created_at)}</span>
    </div>
  `).join('');
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str || '';
  return div.innerHTML;
}

function formatRelativeTime(iso) {
  if (!iso) return '';
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

window.markNotificationRead = async function(id) {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;
  try {
    await fetch(`/api/notifications/${id}/read`, {
      method: 'PATCH',
      headers: { 'Authorization': `Bearer ${session.access_token}` }
    });
    await loadNotifications();
  } catch {}
};

document.getElementById('notif-bell-btn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const dd = document.getElementById('notif-dropdown');
  if (!dd) return;
  dd.style.display = dd.style.display === 'none' ? 'block' : 'none';
});

document.getElementById('notif-mark-all')?.addEventListener('click', async (e) => {
  e.stopPropagation();
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;
  try {
    await fetch('/api/notifications/mark-all-read', {
      method: 'PATCH',
      headers: { 'Authorization': `Bearer ${session.access_token}` }
    });
    await loadNotifications();
  } catch {}
});

document.addEventListener('click', (e) => {
  const dd = document.getElementById('notif-dropdown');
  if (!dd) return;
  const wrap = document.getElementById('notif-bell-wrap');
  if (wrap && !wrap.contains(e.target)) dd.style.display = 'none';
});

// ============================================================================
// CHARTS (4 interactive Chart.js)
// ============================================================================
const CHART_COLORS = ['#2563eb', '#059669', '#7c3aed', '#d97706', '#dc2626', '#0891b2', '#9333ea', '#ca8a04'];

function getChartTextColor() {
  return getComputedStyle(document.documentElement).getPropertyValue('--text-main').trim() || '#0f172a';
}
function getChartMutedColor() {
  return getComputedStyle(document.documentElement).getPropertyValue('--text-muted').trim() || '#64748b';
}
function getChartGridColor() {
  const theme = document.documentElement.getAttribute('data-theme');
  return theme === 'dark' ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)';
}

async function renderAllCharts() {
  await renderDeptDonutChart();
  await renderBudgetBarChart();
  await renderRiskBarChart();
  await renderSavingsLineChart();
}

async function renderDeptDonutChart() {
  const canvas = document.getElementById('deptDonutChart');
  if (!canvas) return;
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;

  try {
    const res = await fetch('/api/charts/department-donut', {
      headers: { 'Authorization': `Bearer ${session.access_token}` }
    });
    const data = await res.json();

    if (charts.deptDonut) charts.deptDonut.destroy();
    charts.deptDonut = new Chart(canvas, {
      type: 'doughnut',
      data: {
        labels: data.labels.length ? data.labels : ['No Data'],
        datasets: [{
          data: data.values.length ? data.values : [1],
          backgroundColor: data.values.length ? CHART_COLORS : ['#e2e8f0'],
          borderColor: 'transparent',
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { color: getChartMutedColor(), font: { size: 11 }, boxWidth: 10, padding: 8 } },
          tooltip: { callbacks: { label: (ctx) => ` ₹${Number(ctx.parsed).toLocaleString()}` } }
        },
        cutout: '62%'
      }
    });
  } catch (err) { console.error('deptDonut:', err); }
}

async function renderBudgetBarChart() {
  const canvas = document.getElementById('budgetBarChart');
  if (!canvas) return;
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;

  try {
    const res = await fetch('/api/charts/budget-vs-actual', {
      headers: { 'Authorization': `Bearer ${session.access_token}` }
    });
    const data = await res.json();

    if (charts.budgetBar) charts.budgetBar.destroy();
    charts.budgetBar = new Chart(canvas, {
      type: 'bar',
      data: {
        labels: data.labels,
        datasets: [
          { label: 'Cap', data: data.caps, backgroundColor: 'rgba(37,99,235,0.6)', borderRadius: 4 },
          { label: 'Actual', data: data.actuals, backgroundColor: 'rgba(5,150,105,0.7)', borderRadius: 4 },
          { label: 'Blocked', data: data.blocked, backgroundColor: 'rgba(220,38,38,0.7)', borderRadius: 4 }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: getChartMutedColor(), font: { size: 10 }, boxWidth: 10 } },
          tooltip: { callbacks: { label: (ctx) => ` ${ctx.dataset.label}: ₹${Number(ctx.parsed.y).toLocaleString()}` } }
        },
        scales: {
          x: { ticks: { color: getChartMutedColor(), font: { size: 10 } }, grid: { display: false } },
          y: { ticks: { color: getChartMutedColor(), font: { size: 10 }, callback: (v) => '₹' + v }, grid: { color: getChartGridColor() } }
        }
      }
    });
  } catch (err) { console.error('budgetBar:', err); }
}

async function renderRiskBarChart() {
  const canvas = document.getElementById('riskBarChart');
  if (!canvas) return;
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;

  try {
    const res = await fetch('/api/charts/risk-breakdown', {
      headers: { 'Authorization': `Bearer ${session.access_token}` }
    });
    const data = await res.json();

    if (charts.riskBar) charts.riskBar.destroy();
    charts.riskBar = new Chart(canvas, {
      type: 'bar',
      data: {
        labels: data.labels,
        datasets: [{
          label: 'Count',
          data: data.values,
          backgroundColor: ['#dc2626', '#d97706', '#0891b2', '#7c3aed', '#b91c1c'],
          borderRadius: 6
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: getChartMutedColor(), font: { size: 10 } }, grid: { color: getChartGridColor() }, beginAtZero: true },
          y: { ticks: { color: getChartMutedColor(), font: { size: 10 } }, grid: { display: false } }
        }
      }
    });
  } catch (err) { console.error('riskBar:', err); }
}

async function renderSavingsLineChart() {
  const canvas = document.getElementById('savingsLineChart');
  if (!canvas) return;
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;

  try {
    const res = await fetch('/api/charts/savings-projection', {
      headers: { 'Authorization': `Bearer ${session.access_token}` }
    });
    const data = await res.json();

    if (charts.savingsLine) charts.savingsLine.destroy();
    charts.savingsLine = new Chart(canvas, {
      type: 'line',
      data: {
        labels: data.labels,
        datasets: [
          {
            label: 'Unmanaged Spend',
            data: data.unmanaged,
            borderColor: '#dc2626',
            backgroundColor: 'rgba(220,38,38,0.08)',
            tension: 0.35,
            fill: true,
            pointRadius: 3
          },
          {
            label: 'With FinGuard AI',
            data: data.finguard,
            borderColor: '#059669',
            backgroundColor: 'rgba(5,150,105,0.1)',
            tension: 0.35,
            fill: true,
            pointRadius: 3
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: getChartMutedColor(), font: { size: 10 }, boxWidth: 10 } },
          tooltip: { callbacks: { label: (ctx) => ` ${ctx.dataset.label}: ₹${Number(ctx.parsed.y).toLocaleString()}` } }
        },
        scales: {
          x: { ticks: { color: getChartMutedColor(), font: { size: 10 } }, grid: { display: false } },
          y: { ticks: { color: getChartMutedColor(), font: { size: 10 }, callback: (v) => '₹' + v }, grid: { color: getChartGridColor() } }
        }
      }
    });
  } catch (err) { console.error('savingsLine:', err); }
}

// Chart PNG export
document.querySelectorAll('.chart-export-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const key = btn.getAttribute('data-chart');
    const chart = charts[key];
    if (!chart) return showToast('Chart not ready yet.', 'warn');
    const url = chart.toBase64Image();
    const a = document.createElement('a');
    a.href = url;
    a.download = `${key}_${Date.now()}.png`;
    a.click();
    showToast('Chart exported as PNG.', 'success');
  });
});

document.getElementById('export-all-charts-btn')?.addEventListener('click', async () => {
  const keys = ['deptDonut', 'budgetBar', 'riskBar', 'savingsLine'];
  for (const key of keys) {
    const chart = charts[key];
    if (chart) {
      const url = chart.toBase64Image();
      const a = document.createElement('a');
      a.href = url;
      a.download = `${key}_${Date.now()}.png`;
      a.click();
      await new Promise(r => setTimeout(r, 200));
    }
  }
  showToast('All charts exported.', 'success');
});

// ============================================================================
// BUDGET TRACKER
// ============================================================================
async function refreshBudgetTracker() {
  if (!userProfile) return;
  const budget = parseFloat(userProfile.monthly_budget || 0);
  const totalSpend = activeSubscriptions.reduce((a, s) => {
    const amt = parseFloat(s.amount) || 0;
    const rate = LIVE_EXCHANGE_RATES[(s.currency || 'INR').toUpperCase()] || 1;
    let m = amt * rate;
    if (s.billing_cycle === 'yearly') m /= 12;
    if (s.billing_cycle === 'quarterly') m /= 3;
    return a + m;
  }, 0);

  const spentEl = document.getElementById('budget-spent');
  const limitEl = document.getElementById('budget-limit');
  const fill = document.getElementById('budget-fill');
  const summary = document.getElementById('budget-summary');

  if (spentEl) spentEl.textContent = `₹${Math.round(totalSpend).toLocaleString()}`;
  if (limitEl) limitEl.textContent = `₹${Math.round(budget).toLocaleString()}`;
  if (summary) summary.textContent = `₹${Math.round(totalSpend).toLocaleString()} / ₹${Math.round(budget).toLocaleString()}`;

  if (fill) {
    const pct = budget > 0 ? Math.min(100, (totalSpend / budget) * 100) : 0;
    fill.style.width = pct + '%';
    fill.classList.remove('warn', 'danger');
    if (budget > 0 && totalSpend > budget) fill.classList.add('danger');
    else if (budget > 0 && totalSpend > budget * 0.8) fill.classList.add('warn');
  }
}

// ============================================================================
// FINOPS AUDIT INSIGHTS
// ============================================================================
async function refreshFinOpsAudit() {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;

  const container = document.getElementById('audit-insights-list');
  if (!container) return;

  try {
    const res = await fetch('/api/audit/finops', {
      headers: { 'Authorization': `Bearer ${session.access_token}` }
    });
    const data = await res.json();

    const insights = [];

    if (data.duplicates && data.duplicates.length > 0) {
      insights.push({ risk: 'high', title: `${data.duplicates.length} Duplicate Vendor(s)`, body: data.duplicates.map(d => d.vendor).join(', ') + ' — consolidate to save cost.' });
    }
    if (data.priceHikes && data.priceHikes.length > 0) {
      insights.push({ risk: 'high', title: `${data.priceHikes.length} Price Hike(s) > 5%`, body: data.priceHikes.map(p => `${p.vendor} (+${p.pct}%)`).join(', ') });
    }
    if (data.idleSeats && data.idleSeats.length > 0) {
      const totalWaste = data.idleSeats.reduce((a, s) => a + s.wastedCost, 0);
      insights.push({ risk: 'med', title: `${data.idleSeats.length} Idle Seat Waste`, body: `Approx ₹${Math.round(totalWaste).toLocaleString()}/mo wasted across ${data.idleSeats.length} vendor(s).` });
    }
    if (data.missingGstin && data.missingGstin.length > 0) {
      insights.push({ risk: 'high', title: `${data.missingGstin.length} Vendor(s) Missing GSTIN`, body: `Estimated ITC loss ₹${Math.round(data.totalItcLoss).toLocaleString()}/mo.` });
    }
    if (data.departments && data.departments.length > 0) {
      const overruns = data.departments.filter(d => d.actual > d.cap);
      if (overruns.length > 0) {
        insights.push({ risk: 'high', title: `${overruns.length} Dept Budget Overrun(s)`, body: overruns.map(d => `${d.name} (+₹${d.overrun})`).join(', ') });
      }
    }
    if (data.gini && data.gini > 0.6) {
      insights.push({ risk: 'med', title: 'High Gini Concentration', body: `Gini ${data.gini} — spend concentrated in few vendors. Diversify to reduce dependency.` });
    }

    if (insights.length === 0) {
      container.innerHTML = '<div class="insight-item risk-low"><div class="insight-icon" style="color:var(--success);">✓</div><div class="insight-body"><strong>All Clear</strong><span>No significant FinOps or GST risks detected.</span></div></div>';
      return;
    }

    container.innerHTML = insights.map(i => `
      <div class="insight-item risk-${i.risk}">
        <div class="insight-icon" style="color:${i.risk === 'high' ? 'var(--danger)' : i.risk === 'med' ? 'var(--warn)' : 'var(--success)'};">${i.risk === 'high' ? '!' : i.risk === 'med' ? '△' : '✓'}</div>
        <div class="insight-body">
          <strong>${i.title}</strong>
          <span>${i.body}</span>
        </div>
      </div>
    `).join('');

    // Update KPI ITC if data has totalItcLoss
    const kpiItc = document.getElementById('kpi-itc');
    if (kpiItc && typeof data.totalItcLoss === 'number') {
      kpiItc.textContent = `₹${Math.round(data.totalItcLoss).toLocaleString()}`;
    }
  } catch (err) {
    container.innerHTML = `<p class="text-subdued">Audit failed: ${err.message}</p>`;
  }
}

document.getElementById('refresh-audit-btn')?.addEventListener('click', () => {
  refreshFinOpsAudit();
  showToast('Audit refreshed.', 'info');
});

// ============================================================================
// BANK RECONCILER
// ============================================================================
let bankCsvFile = null;

document.getElementById('open-bank-recon-btn')?.addEventListener('click', () => {
  document.getElementById('bank-recon-modal').style.display = 'flex';
  setBackgroundScroll(true);
});

window.closeBankReconModal = function() {
  document.getElementById('bank-recon-modal').style.display = 'none';
  bankCsvFile = null;
  document.getElementById('bank-file-label').textContent = 'No file selected';
  setBackgroundScroll(false);
};

document.getElementById('bank-csv-input')?.addEventListener('change', (e) => {
  const f = e.target.files[0];
  if (!f) return;
  bankCsvFile = f;
  document.getElementById('bank-file-label').textContent = f.name;
});

window.executeBankReconcile = async function() {
  if (!bankCsvFile) return showToast('Please select a CSV first.', 'warn');

  const btn = document.getElementById('bank-upload-btn');
  toggleButtonLoading(btn, true, 'Reconciling...');

  const { data: { session } } = await supabaseClient.auth.getSession();
  try {
    const formData = new FormData();
    formData.append('statement', bankCsvFile);

    const res = await fetch('/api/bank/reconcile', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${session.access_token}` },
      body: formData
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error);

    closeBankReconModal();
    renderBankReconResult(data);
    showToast(`Reconciled: ${data.ghosts.length} ghost charge(s) found.`, data.ghosts.length > 0 ? 'warn' : 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    toggleButtonLoading(btn, false, 'Run Reconciler');
  }
};

function renderBankReconResult(data) {
  const resultBox = document.getElementById('bank-recon-result');
  const emptyBox = document.getElementById('bank-recon-empty');
  if (!resultBox) return;

  resultBox.style.display = 'block';
  if (emptyBox) emptyBox.style.display = 'none';

  document.getElementById('recon-total').textContent = data.total;
  document.getElementById('recon-matched').textContent = data.matched;
  document.getElementById('recon-ghost').textContent = data.ghosts.length;

  const ghostList = document.getElementById('recon-ghost-list');
  if (data.ghosts.length === 0) {
    ghostList.innerHTML = '<p class="text-subdued" style="text-align:center;padding:10px;">No ghost charges found. All debits matched subscriptions.</p>';
    return;
  }

  ghostList.innerHTML = data.ghosts.map(g => `
    <div class="ghost-item">
      <div style="flex:1;min-width:0;">
        <div class="ghost-item-narration">${escapeHtml(g.narration || 'Unknown')}</div>
        <small style="color:var(--text-muted);font-size:10px;">${g.date || ''}</small>
      </div>
      <span class="ghost-item-debit">₹${Number(g.debit).toLocaleString()}</span>
    </div>
  `).join('');
}
// ============================================================================
// FinGuard AI — public/app.js (Part 3/3 — FINAL)
// Agent, delete, edit/manual, Cashfree, status change, carousel,
// batch upload, drawer, legal, startup
// ============================================================================

// ============================================================================
// AGENT MODAL (intact + two-way email note)
// ============================================================================
window.openAgentModal = function(id) {
  const sub = activeSubscriptions.find(s => s.id === id);
  if (!sub) return;

  activeAgentTargetSub = sub;
  document.getElementById('agent-vendor-title').textContent = `Target: ${sub.vendor_name}`;
  document.getElementById('agent-amount-pill').textContent = `${sub.currency} ${sub.amount}`;
  document.getElementById('agent-date-pill').textContent = sub.renewal_date;

  const userEmail = document.getElementById('profile-email-input').value;
  document.getElementById('agent-email-recipient').textContent = userEmail;
  document.getElementById('agent-email-subject').textContent = `Renewal Alert — ${sub.vendor_name}`;
  document.getElementById('agent-email-body-text').innerHTML = `
    Dear Billing Operations,<br><br>
    Please review the recurring contract with <strong>${sub.vendor_name}</strong> for <strong>${sub.currency} ${sub.amount}</strong> due on <strong>${sub.renewal_date}</strong>.<br><br>
    This email includes <strong>APPROVE RENEWAL</strong> and <strong>BLOCK &amp; CANCEL</strong> action buttons for one-click governance.<br><br>
    Regards,<br>
    ${userProfile?.full_name || 'Account Holder'}
  `;

  document.getElementById('agent-call-number-input').value = userProfile?.phone_number || '';
  switchAgentTab('email');

  document.getElementById('agent-modal').style.display = 'flex';
  setBackgroundScroll(true);
};

window.closeAgentModal = function() {
  document.getElementById('agent-modal').style.display = 'none';
  activeAgentTargetSub = null;
  setBackgroundScroll(false);
};

window.switchAgentTab = function(mode) {
  const emailTab = document.getElementById('tab-email-btn');
  const callTab = document.getElementById('tab-call-btn');
  const emailView = document.getElementById('agent-email-view');
  const callView = document.getElementById('agent-call-view');

  if (mode === 'email') {
    emailTab.classList.add('active');
    callTab.classList.remove('active');
    emailView.style.display = 'block';
    callView.style.display = 'none';
  } else {
    callTab.classList.add('active');
    emailTab.classList.remove('active');
    callView.style.display = 'block';
    emailView.style.display = 'none';
  }
};

window.executeAgentEmailTrigger = async function() {
  if (!activeAgentTargetSub) return;
  const btn = document.getElementById('trigger-agent-email-btn');
  toggleButtonLoading(btn, true, 'Dispatching...');

  const { data: { session } } = await supabaseClient.auth.getSession();
  try {
    const res = await fetch('/api/agent/trigger-email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session.access_token}`
      },
      body: JSON.stringify({
        vendorName: activeAgentTargetSub.vendor_name,
        amount: activeAgentTargetSub.amount,
        currency: activeAgentTargetSub.currency,
        renewalDate: activeAgentTargetSub.renewal_date,
        subscriptionId: activeAgentTargetSub.id
      })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message || 'Alert email delivered.', 'success');
      closeAgentModal();
    } else {
      showToast(data.error || 'Failed to dispatch.', 'error');
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    toggleButtonLoading(btn, false, 'Dispatch Resend Alert Email');
  }
};

window.executeAgentCallTrigger = async function() {
  if (!activeAgentTargetSub) return;
  const phone = document.getElementById('agent-call-number-input').value.trim();
  if (!phone) return showToast('Enter a valid number.', 'error');

  const btn = document.getElementById('trigger-agent-call-btn');
  const state = document.getElementById('voice-agent-state');
  toggleButtonLoading(btn, true, 'Placing Call...');
  state.textContent = 'Calling...';

  const { data: { session } } = await supabaseClient.auth.getSession();
  try {
    const res = await fetch('/api/agent/trigger-call', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session.access_token}`
      },
      body: JSON.stringify({
        vendorName: activeAgentTargetSub.vendor_name,
        amount: activeAgentTargetSub.amount,
        currency: activeAgentTargetSub.currency,
        renewalDate: activeAgentTargetSub.renewal_date,
        phoneNumber: phone
      })
    });
    const data = await res.json();
    if (res.ok) {
      state.textContent = 'Call Connected';
      showToast(data.message || 'Call dispatched.', 'success');
      setTimeout(() => { closeAgentModal(); state.textContent = 'AI Voice Agent Ready'; }, 1500);
    } else {
      state.textContent = 'Call Failed';
      showToast(data.error || 'Failed.', 'error');
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    toggleButtonLoading(btn, false, 'Place Omnidimension AI Call');
  }
};

// ============================================================================
// DELETE MODAL (intact)
// ============================================================================
window.openDeleteModal = function(id, vendorName) {
  pendingDeleteId = id;
  document.getElementById('delete-vendor-title').textContent = `Delete "${vendorName}"?`;
  document.getElementById('delete-confirm-modal').style.display = 'flex';
  setBackgroundScroll(true);
};

window.closeDeleteModal = function() {
  pendingDeleteId = null;
  document.getElementById('delete-confirm-modal').style.display = 'none';
  setBackgroundScroll(false);
};

document.getElementById('execute-delete-btn')?.addEventListener('click', async (e) => {
  if (!pendingDeleteId) return;
  const btn = e.currentTarget;
  toggleButtonLoading(btn, true, 'Deleting...');

  const { data: { session } } = await supabaseClient.auth.getSession();
  await fetch(`/api/subscriptions/${pendingDeleteId}`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${session.access_token}` }
  });

  toggleButtonLoading(btn, false, 'Yes, Delete');
  closeDeleteModal();
  showToast('Subscription removed.', 'success');
  await fetchSubscriptions();
  await renderAllCharts();
  await refreshFinOpsAudit();
  await refreshBudgetTracker();
  await loadNotifications();
});

// ============================================================================
// EDIT / MANUAL FORM
// ============================================================================
window.editSubscription = function(id) {
  const sub = activeSubscriptions.find(s => s.id === id);
  if (!sub) return;

  document.getElementById('edit-subscription-id').value = sub.id;
  document.getElementById('modal-form-title').textContent = 'Edit Subscription Details';

  document.getElementById('vendor-name').value = sub.vendor_name;
  document.getElementById('amount').value = sub.amount;
  document.getElementById('currency').value = sub.currency;
  document.getElementById('category').value = sub.category || 'General';
  document.getElementById('billing-cycle').value = sub.billing_cycle || 'monthly';
  document.getElementById('department').value = sub.department || 'General';
  document.getElementById('vendor-gstin').value = sub.vendor_gstin || '';
  document.getElementById('seats').value = sub.seats || 1;
  document.getElementById('active-seats').value = sub.active_seats || 1;
  document.getElementById('renewal-date').value = sub.renewal_date;

  document.getElementById('manual-modal').style.display = 'flex';
  setBackgroundScroll(true);
};

document.getElementById('open-manual-btn')?.addEventListener('click', (e) => {
  const btn = e.currentTarget;
  toggleButtonLoading(btn, true);

  setTimeout(() => {
    toggleButtonLoading(btn, false, '+ Add Manually');
    document.getElementById('edit-subscription-id').value = '';
    document.getElementById('modal-form-title').textContent = 'Add Subscription';
    document.getElementById('subscription-form').reset();
    document.getElementById('renewal-date').value = new Date().toISOString().split('T')[0];
    document.getElementById('seats').value = 1;
    document.getElementById('active-seats').value = 1;
    document.getElementById('manual-modal').style.display = 'flex';
    setBackgroundScroll(true);
  }, 200);
});

document.getElementById('subscription-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;

  const saveBtn = document.getElementById('save-subscription-btn');
  toggleButtonLoading(saveBtn, true, 'Saving...');

  const editId = document.getElementById('edit-subscription-id').value;
  const payload = {
    vendorName: document.getElementById('vendor-name').value,
    amount: document.getElementById('amount').value,
    currency: document.getElementById('currency').value,
    category: document.getElementById('category').value,
    billingCycle: document.getElementById('billing-cycle').value,
    department: document.getElementById('department').value,
    vendorGstin: document.getElementById('vendor-gstin').value,
    seats: document.getElementById('seats').value,
    activeSeats: document.getElementById('active-seats').value,
    renewalDate: document.getElementById('renewal-date').value,
    createdAt: new Date().toISOString()
  };
  if (currentMode === 'organization' && currentOrgId) payload.orgId = currentOrgId;

  const endpoint = editId ? `/api/subscriptions/${editId}` : '/api/subscriptions';
  const method = editId ? 'PUT' : 'POST';

  const res = await fetch(endpoint, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${session.access_token}`
    },
    body: JSON.stringify(payload)
  });

  toggleButtonLoading(saveBtn, false, 'Save Subscription');

  if (res.ok) {
    document.getElementById('manual-modal').style.display = 'none';
    setBackgroundScroll(false);
    showToast(editId ? 'Subscription updated.' : 'Subscription added.', 'success');
    await fetchSubscriptions();
    await renderAllCharts();
    await refreshFinOpsAudit();
    await refreshBudgetTracker();
    await loadNotifications();
  } else {
    showToast('Failed to save entry.', 'error');
  }
});

// ============================================================================
// STATUS CHANGE
// ============================================================================
window.changeSubscriptionStatus = async function(id, status) {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;
  try {
    const res = await fetch(`/api/subscriptions/${id}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session.access_token}`
      },
      body: JSON.stringify({ status })
    });
    if (!res.ok) throw new Error('Status update failed');
    showToast(`Status updated to ${status}.`, 'success');
    await fetchSubscriptions();
    await refreshFinOpsAudit();
    await renderAllCharts();
  } catch (err) {
    showToast(err.message, 'error');
  }
};

// ============================================================================
// CASHFREE MOCK CHECKOUT
// ============================================================================
let cashfreeCurrentOrder = null;

document.getElementById('kyb-start-btn')?.addEventListener('click', async () => {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;

  try {
    const res = await fetch('/api/cashfree/create-order', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session.access_token}`
      }
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);

    cashfreeCurrentOrder = data;
    document.getElementById('cf-amount').textContent = `₹${data.amount.toFixed(2)}`;
    document.getElementById('cf-order-id').textContent = data.orderId;
    document.getElementById('cashfree-modal').style.display = 'flex';
    setBackgroundScroll(true);
  } catch (err) {
    showToast(err.message, 'error');
  }
});

window.closeCashfreeModal = function() {
  document.getElementById('cashfree-modal').style.display = 'none';
  cashfreeCurrentOrder = null;
  setBackgroundScroll(false);
};

// Method option visual selection
document.querySelectorAll('.cf-method-option').forEach(el => {
  el.addEventListener('click', () => {
    document.querySelectorAll('.cf-method-option').forEach(o => o.classList.remove('active'));
    el.classList.add('active');
  });
});

window.executeCashfreePayment = async function() {
  if (!cashfreeCurrentOrder) return;
  const btn = document.getElementById('cf-pay-btn');
  toggleButtonLoading(btn, true, 'Processing...');

  const { data: { session } } = await supabaseClient.auth.getSession();
  try {
    // Simulate gateway latency
    await new Promise(r => setTimeout(r, 1400));

    const res = await fetch('/api/cashfree/verify-payment', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session.access_token}`
      },
      body: JSON.stringify({ orderId: cashfreeCurrentOrder.orderId })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);

    closeCashfreeModal();
    document.getElementById('cf-success-order').textContent = cashfreeCurrentOrder.orderId;
    document.getElementById('cashfree-success-modal').style.display = 'flex';
    setBackgroundScroll(true);

    await loadOrgBanner();
    await loadNotifications();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    toggleButtonLoading(btn, false, 'Pay ₹10.00');
  }
};

window.closeCashfreeSuccess = function() {
  document.getElementById('cashfree-success-modal').style.display = 'none';
  setBackgroundScroll(false);
};

// ============================================================================
// CAROUSEL (batch review)
// ============================================================================
function showCarouselItem(index) {
  if (index >= batchPendingReviewQueue.length) {
    closeCarousel();
    fetchSubscriptions();
    return;
  }

  const item = batchPendingReviewQueue[index];
  const parsed = item.parsedData;

  document.getElementById('carousel-step-indicator').textContent = `Reviewing (${index + 1} of ${batchPendingReviewQueue.length})`;
  document.getElementById('carousel-file-name').textContent = item.fileName;

  const vendorInput = document.getElementById('carousel-vendor');
  const amountInput = document.getElementById('carousel-amount');
  const currencyInput = document.getElementById('carousel-currency');
  const categoryInput = document.getElementById('carousel-category');
  const renewalInput = document.getElementById('carousel-renewal');
  const gstinInput = document.getElementById('carousel-gstin');

  const tagVendor = document.getElementById('tag-vendor');
  const tagAmount = document.getElementById('tag-amount');
  const tagDate = document.getElementById('tag-date');
  const tagGstin = document.getElementById('tag-gstin');

  vendorInput.value = parsed.vendorName || '';
  tagVendor.textContent = parsed.vendorName ? 'Auto-Detected' : 'Needs Verification';
  tagVendor.className = 'field-ocr-tag ' + (parsed.vendorName ? 'tag-success' : 'tag-warn');

  amountInput.value = parsed.amount || '';
  tagAmount.textContent = parsed.amount > 0 ? 'Auto-Detected' : 'Needs Verification';
  tagAmount.className = 'field-ocr-tag ' + (parsed.amount > 0 ? 'tag-success' : 'tag-warn');

  currencyInput.value = parsed.originalCurrency || 'INR';
  categoryInput.value = parsed.category || 'General';

  renewalInput.value = parsed.renewalDate || new Date().toISOString().split('T')[0];
  tagDate.textContent = parsed.renewalDate ? 'Auto-Detected' : 'Needs Verification';
  tagDate.className = 'field-ocr-tag ' + (parsed.renewalDate ? 'tag-success' : 'tag-warn');

  gstinInput.value = parsed.vendorGstin || '';
  if (tagGstin) {
    tagGstin.textContent = parsed.vendorGstin ? 'Auto-Detected' : 'Missing';
    tagGstin.className = 'field-ocr-tag ' + (parsed.vendorGstin ? 'tag-success' : 'tag-warn');
  }

  document.getElementById('carousel-modal').style.display = 'flex';
  setBackgroundScroll(true);
}

window.closeCarousel = function() {
  document.getElementById('carousel-modal').style.display = 'none';
  batchPendingReviewQueue = [];
  setBackgroundScroll(false);
};

window.skipCurrentCarouselItem = function() {
  currentCarouselIndex++;
  showCarouselItem(currentCarouselIndex);
};

document.getElementById('carousel-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;

  const saveBtn = document.getElementById('carousel-save-btn');
  toggleButtonLoading(saveBtn, true, 'Saving...');

  const payload = {
    vendorName: document.getElementById('carousel-vendor').value,
    amount: document.getElementById('carousel-amount').value,
    currency: document.getElementById('carousel-currency').value,
    category: document.getElementById('carousel-category').value,
    billingCycle: document.getElementById('carousel-cycle').value,
    renewalDate: document.getElementById('carousel-renewal').value,
    vendorGstin: document.getElementById('carousel-gstin').value,
    department: 'General',
    seats: 1,
    activeSeats: 1,
    createdAt: new Date().toISOString()
  };
  if (currentMode === 'organization' && currentOrgId) payload.orgId = currentOrgId;

  await fetch('/api/subscriptions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${session.access_token}`
    },
    body: JSON.stringify(payload)
  });

  toggleButtonLoading(saveBtn, false, 'Save & Next Bill →');
  showToast(`Saved: ${payload.vendorName}`, 'success');

  currentCarouselIndex++;
  showCarouselItem(currentCarouselIndex);
});

// ============================================================================
// BATCH UPLOAD
// ============================================================================
const dropZone = document.getElementById('drop-zone');
const fileInput = document.getElementById('receipt-input');
const cameraInput = document.getElementById('camera-input');
const staticView = document.getElementById('drop-static-view');
const progressView = document.getElementById('ingest-progress-view');
const percentEl = document.getElementById('realtime-percent');
const fillEl = document.getElementById('meter-bar-fill');
const filenameLabel = document.getElementById('ingest-filename-label');
const statusText = document.getElementById('ingest-status-text');
const liveThumb = document.getElementById('ingest-live-thumb');
const fallbackIcon = document.getElementById('preview-fallback-icon');

['dragenter', 'dragover'].forEach(n => {
  dropZone?.addEventListener(n, (e) => { e.preventDefault(); dropZone.classList.add('drag-active'); });
});
['dragleave', 'drop'].forEach(n => {
  dropZone?.addEventListener(n, (e) => { e.preventDefault(); dropZone.classList.remove('drag-active'); });
});

dropZone?.addEventListener('drop', (e) => {
  if (e.dataTransfer.files.length > 0) handleFilesBatch(Array.from(e.dataTransfer.files));
});
fileInput?.addEventListener('change', (e) => {
  if (e.target.files.length > 0) handleFilesBatch(Array.from(e.target.files));
});
cameraInput?.addEventListener('change', (e) => {
  if (e.target.files.length > 0) handleFilesBatch(Array.from(e.target.files));
});

async function handleFilesBatch(files) {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return showToast('Please authenticate first.', 'error');

  if (files.length > 5) return showToast('Max 5 files at once.', 'error');
  for (const f of files) {
    if (f.size > 5 * 1024 * 1024) return showToast(`"${f.name}" exceeds 5MB.`, 'error');
  }

  staticView.style.display = 'none';
  progressView.style.display = 'flex';

  let successCount = 0;
  batchPendingReviewQueue = [];

  for (let i = 0; i < files.length; i++) {
    const rawFile = files[i];
    const pct = Math.round((i / files.length) * 100);
    percentEl.textContent = `${pct}%`;
    fillEl.style.width = `${pct}%`;
    filenameLabel.textContent = `(${i + 1}/${files.length}): ${rawFile.name}`;
    statusText.textContent = 'Auditing financial tokens...';

    if (rawFile.type.startsWith('image/')) {
      const thumbUrl = URL.createObjectURL(rawFile);
      liveThumb.src = thumbUrl;
      liveThumb.style.display = 'block';
      fallbackIcon.style.display = 'none';
    } else {
      liveThumb.style.display = 'none';
      fallbackIcon.style.display = 'block';
    }

    try {
      const processedBlob = await preprocessImageWithCanvas(rawFile);
      const formData = new FormData();
      formData.append('receipt', processedBlob, rawFile.name);

      const res = await fetch('/api/scan-receipt', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${session.access_token}` },
        body: formData
      });
      const parsed = await res.json();
      if (!res.ok) throw new Error(parsed.error || 'Rejected.');

      if (parsed.isSufficient && parsed.amount > 0) {
        const payload = {
          vendorName: parsed.vendorName,
          amount: parsed.amount,
          currency: parsed.originalCurrency || 'INR',
          category: parsed.category || 'General',
          billingCycle: 'monthly',
          renewalDate: parsed.renewalDate,
          vendorGstin: parsed.vendorGstin || '',
          department: 'General',
          seats: 1,
          activeSeats: 1,
          createdAt: new Date().toISOString()
        };
        if (currentMode === 'organization' && currentOrgId) payload.orgId = currentOrgId;

        await fetch('/api/subscriptions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session.access_token}`
          },
          body: JSON.stringify(payload)
        });
        successCount++;
      } else {
        batchPendingReviewQueue.push({ fileName: rawFile.name, parsedData: parsed });
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  percentEl.textContent = '100%';
  fillEl.style.width = '100%';

  setTimeout(async () => {
    progressView.style.display = 'none';
    staticView.style.display = 'block';
    fileInput.value = '';
    cameraInput.value = '';

    if (successCount > 0) {
      showToast(`${successCount} subscription(s) added.`, 'success');
      await fetchSubscriptions();
      await renderAllCharts();
      await refreshFinOpsAudit();
      await refreshBudgetTracker();
    }

    if (batchPendingReviewQueue.length > 0) {
      currentCarouselIndex = 0;
      showCarouselItem(currentCarouselIndex);
    }
  }, 600);
}

// ============================================================================
// DRAWER (hamburger)
// ============================================================================
const hamburgerBtn = document.getElementById('menu-drawer-toggle');
hamburgerBtn?.addEventListener('click', () => {
  const drawer = document.getElementById('analysis-drawer');
  if (drawer.style.display === 'flex') {
    closeDrawer();
  } else {
    drawer.style.display = 'flex';
    hamburgerBtn.classList.add('is-active');
    setBackgroundScroll(true);
  }
});

window.closeDrawer = function() {
  document.getElementById('analysis-drawer').style.display = 'none';
  hamburgerBtn.classList.remove('is-active');
  setBackgroundScroll(false);
};

// ============================================================================
// LEGAL MODAL
// ============================================================================
window.openLegalModal = function(type) {
  const modal = document.getElementById('legal-modal');
  const title = document.getElementById('legal-modal-title');
  const content = document.getElementById('legal-modal-content');

  if (type === 'privacy') {
    title.textContent = 'Institutional Privacy Policy';
    content.innerHTML = `
      <p>This Privacy Policy outlines the operational and data stewardship protocols of <strong>FinGuard AI</strong>, engineered by <strong>AMIT CHOUDHARY</strong> and <strong>ANISHA BALODA</strong>.</p>
      <h4>1. Ingestion &amp; Document Scrutiny</h4>
      <p>Invoices, receipts, and SaaS statements are parsed in-memory exclusively for extracting renewal dates, currency, GSTIN, and line-item amounts.</p>
      <h4>2. Zero Telemetry Monetization</h4>
      <p>Your subscription and billing data is bound to your authenticated Supabase profile with Row Level Security (RLS).</p>
      <h4>3. Storage Retention &amp; Erasure</h4>
      <p>Users maintain complete autonomy. Deleting a subscription permanently erases the record.</p>
      <h4>4. Third-Party Integrations</h4>
      <p>We use Resend (email), OmniDimension (voice), Cashfree (payments, sandbox simulation), and OCR.space (document parsing) purely to power FinGuard's audits.</p>
    `;
  } else {
    title.textContent = 'Terms of Service & Operational Standards';
    content.innerHTML = `
      <p>By using FinGuard AI, you agree to these operational terms.</p>
      <h4>1. Acceptable Utilization</h4>
      <p>Only authentic billing invoices and SaaS receipts may be uploaded. Non-invoice files are rejected by document sanity filters.</p>
      <h4>2. Rate Limiting</h4>
      <p>Profile updates are limited to six times every 24 hours. Avatars must be under 500KB in JPG or PNG format.</p>
      <h4>3. Cashfree Sandbox</h4>
      <p>The KYB verification flow uses Cashfree Sandbox simulation. No real charges are made. INR 10.00 wallet credit is granted for demonstration purposes only.</p>
      <h4>4. Disclaimer of Financial Liability</h4>
      <p>FinGuard AI acts as an analytical evaluation tool. Official payment settlements and subscription cancellations remain the user's responsibility.</p>
    `;
  }

  modal.style.display = 'flex';
  setBackgroundScroll(true);
};

window.closeLegalModal = function() {
  document.getElementById('legal-modal').style.display = 'none';
  setBackgroundScroll(false);
};

// ============================================================================
// BOOT
// ============================================================================
// ============================================================================
// AI CFO CHATBOT LOGIC
// ============================================================================

const chatToggleBtn = document.getElementById('ai-chat-toggle');
const chatWindow = document.getElementById('ai-chat-window');
const chatCloseBtn = document.getElementById('ai-chat-close');
const chatInput = document.getElementById('ai-chat-input');
const chatSendBtn = document.getElementById('ai-chat-send');
const chatMessages = document.getElementById('ai-chat-messages');

// Open Chat
chatToggleBtn?.addEventListener('click', () => {
  chatWindow.style.display = 'flex';
    chatToggleBtn.style.display = 'none'; // Hide button when window is open
      chatInput.focus();
      });

      // Close Chat
      chatCloseBtn?.addEventListener('click', () => {
        chatWindow.style.display = 'none';
          chatToggleBtn.style.display = 'flex'; // Show button again
          });

          // Send Message on Enter key
          chatInput?.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                    sendChatMessage();
                      }
                      });

                      // Send Message on Button click
                      chatSendBtn?.addEventListener('click', sendChatMessage);

                      async function sendChatMessage() {
                        const query = chatInput.value.trim();
                          if (!query) return;

                            // 1. Show User Message
                              appendChatMessage(query, 'user');
                                chatInput.value = '';

                                  // 2. Show Loading Indicator
                                    const loadingId = 'loading-' + Date.now();
                                      const loadingEl = document.createElement('div');
                                        loadingEl.className = 'chat-msg bot loading';
                                          loadingEl.id = loadingId;
                                            loadingEl.textContent = 'Analyzing your data...';
                                              chatMessages.appendChild(loadingEl);
                                                chatMessages.scrollTop = chatMessages.scrollHeight;

                                                  // 3. Send to Backend API
                                                    try {
                                                        const { data: { session } } = await supabaseClient.auth.getSession();
                                                            if (!session) throw new Error('Not logged in');

                                                                const res = await fetch('/api/assistant/query', {
                                                                      method: 'POST',
                                                                            headers: {
                                                                                    'Content-Type': 'application/json',
                                                                                            'Authorization': `Bearer ${session.access_token}`
                                                                                                  },
                                                                                                        body: JSON.stringify({ query })
                                                                                                            });

                                                                                                                const data = await res.json();
                                                                                                                    
                                                                                                                        // Remove loading
                                                                                                                            const loader = document.getElementById(loadingId);
                                                                                                                                if (loader) loader.remove();

                                                                                                                                    if (res.ok) {
                                                                                                                                          appendChatMessage(data.reply, 'bot');
                                                                                                                                              } else {
                                                                                                                                                    appendChatMessage('Sorry, I am facing an issue connecting to the server.', 'bot');
                                                                                                                                                        }

                                                                                                                                                          } catch (err) {
                                                                                                                                                              const loader = document.getElementById(loadingId);
                                                                                                                                                                  if (loader) loader.remove();
                                                                                                                                                                      appendChatMessage('Error: Could not reach AI CFO. Please try again.', 'bot');
                                                                                                                                                                        }
                                                                                                                                                                      // Function to handle Quick Chips
window.sendQuickQuery = function(queryText) {
  // 1. Input mein text daalo
  document.getElementById('ai-chat-input').value = queryText;

  // 2. Direct send function call karo
  sendChatMessage();
}; 
                                                                                                                                                                       
                                                                                                                                                                        }

                                                                                                                                                                        function appendChatMessage(text, sender) {
                                                                                                                                                                          const msgDiv = document.createElement('div');
                                                                                                                                                                            msgDiv.className = `chat-msg ${sender}`;
                                                                                                                                                                              msgDiv.textContent = text;
                                                                                                                                                                                chatMessages.appendChild(msgDiv);
                                                                                                                                                                                  chatMessages.scrollTop = chatMessages.scrollHeight; // Auto-scroll to bottom
                                                                                                                                                                                  }

                                                                                                                                                                                  // ============================================================================
                                                                                                                                                                                  // BOOT
                                                                                                                                                                                  // ============================================================================
                                                                                                                                                                                  // (Aapke purane code mein 'startApp();' yahan hoga, usko mat chhedna, bas iske upar ye code add karna hai)
                                                                                                                                                                            
                                                                                                                                   
                                                                                       // NAYA FUNCTION: Jo database se security logs layega
async function fetchAuditLogs() {
  const container = document.getElementById('audit-logs-container');
  if (!container) return;

  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return;

  try {
    const res = await fetch('/api/audit/logs', {
      headers: { 'Authorization': `Bearer ${session.access_token}` }
    });
    const logs = await res.json();

    if (logs.length === 0) {
      container.innerHTML = '<p style="text-align:center;">No recent activity found.</p>';
      return;
    }

    container.innerHTML = logs.map(log => {
      const time = new Date(log.created_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
      const date = new Date(log.created_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
      const actionText = log.action.replace(/_/g, ' ');
      
      return `
        <div style="padding: 6px 0; border-bottom: 1px dashed var(--border-subtle); display: flex; justify-content: space-between;">
          <span><strong>${actionText}</strong> - ${log.entity}</span>
          <span style="color: var(--text-muted);">${date}, ${time}</span>
        </div>
      `;
    }).join('');
  } catch (err) {
    container.innerHTML = '<p style="text-align:center;">Failed to load logs.</p>';
  }
}  
// Function to handle Quick Chips
window.sendQuickQuery = function(queryText) {
  // 1. Input mein text daalo
    document.getElementById('ai-chat-input').value = queryText;

      // 2. Direct send function call karo
        sendChatMessage();
        };                                          
startApp();
