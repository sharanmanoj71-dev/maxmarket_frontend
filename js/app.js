let categories = [], vendors = [], products = [], vendorRequests = [], riderRequests = [], orders = [], orderAnalyticsData = null, user = null;
let currentVendorShop = null;
let isVendorView = false;
let selectedGoogleImageUrl = '';
let googleImageStart = 0;
let googlePendingImages = [];
let currentTab = 'catalog';
let vendorRequestsError = '';
let riderRequestsError = '';
let _lastLoadAllAt = 0;

function paymentBadgeClass(status) {
  const s = String(status || '').toUpperCase();
  if (s.includes('PAID') || s.includes('CASH COLLECTED')) return 'pay-paid';
  if (s.includes('REJECTED') || s.includes('CANCELLED')) return 'pay-rejected';
  return 'pay-awaiting';
}

const $ = id => document.getElementById(id);
const msg = (id, text, ok = false) => {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  el.className = 'msg ' + (ok ? 'ok' : 'error');
};

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

const escapeAttr = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

const money = n => new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', maximumFractionDigits: 2
}).format(Number(n || 0));

// --- Auth Handling ---
function setAuthView(authenticated) {
  $('loginView').classList.toggle('hidden', authenticated);
  $('appView').classList.toggle('hidden', !authenticated);
}

async function acceptSession(userData, token = null) {
  try {
    if (token) {
      window.sessionStorage.setItem('mm_admin_token', token);
    }
    user = userData;

    // Check user role and vendor status from backend
    const myShopRes = await window.mmApiFetch('/vendor/my-shop').catch(() => ({ has_shop: false }));
    const profileRes = await window.mmApiFetch('/customer/profile').catch(() => ({}));

    if (myShopRes.has_shop) {
      currentVendorShop = myShopRes.vendor;
      isVendorView = (profileRes.role !== 'admin' && user.email !== 'vsssteam05@gmail.com');
    } else {
      currentVendorShop = null;
      isVendorView = false;
    }

    if (!isVendorView && profileRes.role !== 'admin' && user.email !== 'vsssteam05@gmail.com' && !window.sessionStorage.getItem('mm_admin_token')) {
      throw new Error('This account (' + (user.email || 'user') + ') does not have an approved shop or admin privileges yet.');
    }

    setAuthView(true);
    configurePortalRoleUI();
    await loadAll();
    const initialHashTab = resolveTabFromHash();
    if (initialHashTab) {
      window.switchTab(initialHashTab, true);
    }
    adminNotifController?.refresh();
    msg('authMsg', '');
  } catch (e) {
    user = null;
    currentVendorShop = null;
    window.sessionStorage.removeItem('mm_admin_token');
    window.sessionStorage.removeItem('mm_user_role');
    setAuthView(false);
    msg('authMsg', e.message);
  }
}

function configurePortalRoleUI() {
  const rolePill = $('rolePill');
  const portalTitle = $('portalTitle');
  const portalSub = $('portalSubheading');

  const tabVendors = $('tabVendorsBtn');
  const tabRequests = $('tabRequestsBtn');
  const tabMyShop = $('tabMyShopBtn');
  const tabCategories = $('tabCategoriesBtn');
  const adminStats = $('adminStatsSection');
  const vendorStats = $('vendorStatsSection');

  if (isVendorView && currentVendorShop) {
    // VENDOR STORE VIEW
    portalTitle.textContent = currentVendorShop.name;
    portalSub.textContent = 'Store Manager · Live on MAXMARKET';
    rolePill.textContent = '🏪 Approved Vendor';
    rolePill.style.background = '#d1fadf';
    rolePill.style.color = '#027a48';

    $('catalogHeading').textContent = 'My Store Products';
    $('catalogSub').textContent = `Manage products from ${currentVendorShop.name} available for Cash on Delivery.`;
    $('ordersHeading').textContent = 'My Customer Orders';
    $('ordersSub').textContent = `Cash on Delivery orders placed for ${currentVendorShop.name}. Confirm orders to notify Moodbidri riders.`;

    tabVendors?.classList.add('hidden');
    tabRequests?.classList.add('hidden');
    tabCategories?.classList.add('hidden');
    $('tabRiderrequestsBtn')?.classList.add('hidden');
    $('tabPaymentsBtn')?.classList.add('hidden');
    $('tabSettlementsBtn')?.classList.add('hidden');
    $('tabCouponsBtn')?.classList.add('hidden');
    $('tabGeofenceBtn')?.classList.add('hidden');
    tabMyShop?.classList.remove('hidden');

    adminStats?.classList.add('hidden');
    vendorStats?.classList.remove('hidden');

    // Pre-fill my shop details
    $('myShopNameInput').value = currentVendorShop.name || '';
    $('myShopOwnerInput').value = currentVendorShop.owner_name || '';
    $('myShopPhoneInput').value = currentVendorShop.phone || '';
    $('myShopCityInput').value = currentVendorShop.city || '';
    $('myShopAddressInput').value = currentVendorShop.address || '';
    if ($('myShopUpiInput')) $('myShopUpiInput').value = currentVendorShop.upi_id || '';
    $('myShopDescInput').value = currentVendorShop.description || '';
  } else {
    // PLATFORM ADMINISTRATOR VIEW
    portalTitle.textContent = 'Max Market';
    portalSub.textContent = 'Admin Control Center · Catalog, Vendors & Orders';
    rolePill.textContent = '⚙️ Administrator';
    rolePill.style.background = '#e0f2fe';
    rolePill.style.color = '#0369a1';

    $('catalogHeading').textContent = 'Product Catalog';
    $('catalogSub').textContent = 'Manage marketplace products available for COD & UPI.';
    $('ordersHeading').textContent = 'Marketplace Orders (COD & UPI)';
    $('ordersSub').textContent = 'Track and fulfill COD & verified UPI orders across Moodbidri & Mangaluru.';

    tabVendors?.classList.remove('hidden');
    tabRequests?.classList.remove('hidden');
    tabCategories?.classList.remove('hidden');
    $('tabRiderrequestsBtn')?.classList.remove('hidden');
    $('tabPaymentsBtn')?.classList.remove('hidden');
    $('tabSettlementsBtn')?.classList.remove('hidden');
    $('tabCouponsBtn')?.classList.remove('hidden');
    $('tabGeofenceBtn')?.classList.remove('hidden');
    tabMyShop?.classList.add('hidden');

    adminStats?.classList.remove('hidden');
    vendorStats?.classList.add('hidden');
  }
}

// Auth Handlers
$('loginBtn').onclick = async () => {
  try {
    window.sessionStorage.removeItem('mm_admin_token');
    window.sessionStorage.removeItem('mm_user_role');
    msg('authMsg', 'Signing in with Firebase…');
    const cred = await window.mmFirebaseAuth.signInWithEmailAndPassword($('email').value.trim(), $('password').value);
    await acceptSession(cred.user);
  } catch (e) {
    msg('authMsg', e.message);
  }
};

$('googleLoginBtn').onclick = async () => {
  try {
    window.sessionStorage.removeItem('mm_admin_token');
    window.sessionStorage.removeItem('mm_user_role');
    msg('authMsg', 'Connecting with Google…');
    const cred = await window.mmFirebaseAuth.signInWithPopup(window.mmGoogleProvider);
    await acceptSession(cred.user);
  } catch (e) {
    msg('authMsg', e.message);
  }
};

$('logoutBtn').onclick = async () => {
  window.sessionStorage.removeItem('mm_admin_token');
  window.sessionStorage.removeItem('mm_user_role');
  user = null;
  currentVendorShop = null;
  if (window.mmFirebaseAuth?.currentUser) {
    await window.mmFirebaseAuth.signOut().catch(() => {});
  }
  setAuthView(false);
};

function resolveTabFromHash() {
  const h = (window.location.hash || '').toLowerCase();
  if (h.includes('vendor-requests') || h === '#requests') return isVendorView ? null : 'requests';
  if (h.includes('rider-requests') || h === '#riderrequests') return isVendorView ? null : 'riderrequests';
  if (h.includes('orders')) return 'orders';
  if (h.includes('vendors')) return isVendorView ? null : 'vendors';
  if (h.includes('catalog')) return 'catalog';
  return null;
}

window.mmFirebaseAuth?.onAuthStateChanged(async firebaseUser => {
  const existingToken = window.sessionStorage.getItem('mm_admin_token');
  if (existingToken) {
    // Keep explicit Admin/Vendor portal token isolated from customer auth switches in other tabs.
    return;
  }
  if (firebaseUser) {
    await acceptSession(firebaseUser);
  } else {
    user = null;
    currentVendorShop = null;
    setAuthView(false);
  }
});

// Check existing session
async function init() {
  const token = window.sessionStorage.getItem('mm_admin_token');
  if (token) {
    try {
      const me = await window.mmApiFetch('/auth/me');
      if (me?.authenticated && me.user) {
        await acceptSession({
          uid: me.user.uid,
          email: me.user.email || '',
          displayName: me.user.full_name || '',
          getIdToken: async () => token
        }, token);
        return;
      }
    } catch {}
    window.sessionStorage.removeItem('mm_admin_token');
    window.sessionStorage.removeItem('mm_user_role');
  }
  const fbUser = window.mmFirebaseAuth?.currentUser;
  if (fbUser) {
    await acceptSession(fbUser);
  } else {
    setAuthView(false);
  }
}

// --- Data Loading ---
async function loadAll() {
  try {
    if (isVendorView && currentVendorShop) {
      const [myShopData, catsRes, analyticsRes] = await Promise.all([
        window.mmApiFetch('/vendor/my-shop'),
        window.mmApiFetch('/categories').catch(() => []),
        window.mmApiFetch('/orders/analytics').catch(() => null)
      ]);
      currentVendorShop = myShopData.vendor || currentVendorShop;
      products = myShopData.products || [];
      orders = myShopData.orders || [];
      categories = catsRes || [];
      orderAnalyticsData = analyticsRes;

      $('vendorProductCount').textContent = products.length;
      $('vendorOrderCount').textContent = orders.length;
      const totalVolume = orders.filter(o => o.order_status !== 'Cancelled').reduce((sum, o) => sum + (o.vendor_subtotal || o.total_amount || 0), 0);
      $('vendorTotalEarnings').textContent = money(totalVolume);
      $('tabOrderBadge').textContent = orders.filter(x => x.order_status === 'Pending').length;

      renderSelects();
      renderProducts();
      renderOrders();
      renderOrdersAnalytics();
      renderVendorMySettlements(myShopData.settlements || []);
    } else {
      vendorRequestsError = '';
      riderRequestsError = '';
      const [c, v, p, r, o, rr, analyticsRes, payRes] = await Promise.all([
        window.mmApiFetch('/categories').catch(() => []),
        window.mmApiFetch('/vendors').catch(() => []),
        window.mmApiFetch('/products').catch(() => []),
        window.mmApiFetch('/vendor-requests').catch(err => {
          vendorRequestsError = err?.message || 'Unable to load vendor requests.';
          return [];
        }),
        window.mmApiFetch('/orders').catch(() => []),
        window.mmApiFetch('/delivery-partner/requests').catch(err => {
          riderRequestsError = err?.message || 'Unable to load delivery partner requests.';
          return [];
        }),
        window.mmApiFetch('/orders/analytics').catch(() => null),
        window.mmApiFetch('/admin/payments').catch(() => [])
      ]);
      _lastLoadAllAt = Date.now();

      categories = c || [];
      vendors = v || [];
      products = p || [];
      vendorRequests = r || [];
      orders = o || [];
      riderRequests = rr || [];
      orderAnalyticsData = analyticsRes;

      const pendingRequests = vendorRequests.filter(x => x.status === 'pending').length;
      const pendingRiderReqs = riderRequests.filter(x => x.status === 'pending').length;
      const pendingOrders = orders.filter(x => x.order_status === 'Pending').length;
      const pendingPayments = (payRes || []).filter(x => x.status === 'pending_verification').length;

      $('productCount').textContent = products.length;
      $('vendorCount').textContent = vendors.length;
      $('categoryCount').textContent = categories.length;
      $('pendingRequestCount').textContent = pendingRequests;
      $('orderCount').textContent = orders.length;

      $('tabReqBadge').textContent = pendingRequests;
      if ($('tabRiderReqBadge')) $('tabRiderReqBadge').textContent = pendingRiderReqs;
      $('tabOrderBadge').textContent = pendingOrders;
      if ($('tabPaymentsBadge')) $('tabPaymentsBadge').textContent = pendingPayments;

      renderSelects();
      renderProducts();
      renderVendors();
      renderVendorRequests();
      renderRiderRequests();
      renderOrders();
      renderOrdersAnalytics();
      renderCategoriesList();
      if (currentTab === 'payments') loadAdminPayments();
      if (currentTab === 'settlements') loadAdminSettlements();
    }
    adminNotifController?.refresh();
  } catch (err) {
    console.error('loadAll error:', err);
    msg('productMsg', err.message);
  }
}

// --- Tab Switching ---
window.switchTab = function (tab, skipRefresh = false) {
  currentTab = tab;
  ['catalog', 'vendors', 'requests', 'riderrequests', 'orders', 'payments', 'settlements', 'myshop', 'categories', 'coupons', 'geofence'].forEach(t => {
    const btn = $(`tab${t.charAt(0).toUpperCase() + t.slice(1)}Btn`);
    const sec = $(`${t}Section`);
    if (btn) btn.classList.toggle('active', t === tab);
    if (sec) sec.classList.toggle('hidden', t !== tab);
  });

  if (tab === 'geofence') {
    loadDeliveryGeofenceSettings();
  } else if (tab === 'coupons') {
    loadCouponsAdmin();
  } else if (tab === 'payments') {
    loadAdminPayments();
  } else if (tab === 'settlements') {
    loadAdminSettlements();
  } else if (!skipRefresh && ['requests', 'riderrequests', 'orders', 'vendors', 'catalog'].includes(tab)) {
    if (Date.now() - _lastLoadAllAt > 1500) {
      loadAll();
    }
  }

  $('vendorFormPage').classList.add('hidden');
  $('productFormPage').classList.add('hidden');
};

function showPage(page) {
  ['catalogSection', 'vendorsSection', 'requestsSection', 'riderrequestsSection', 'ordersSection', 'paymentsSection', 'settlementsSection', 'myshopSection', 'categoriesSection', 'couponsSection', 'geofenceSection', 'vendorFormPage', 'productFormPage'].forEach(id => {
    const el = $(id);
    if (el) el.classList.add('hidden');
  });

  if (page === 'vendor') {
    $('vendorFormPage').classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } else if (page === 'product') {
    $('productFormPage').classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } else {
    switchTab(currentTab);
  }
}

$('addVendorTopBtn').onclick = () => showPage('vendor');
$('addProductTopBtn').onclick = () => showPage('product');
$('backFromVendorBtn').onclick = () => showPage('home');
$('backFromProductBtn').onclick = () => showPage('home');

function renderSelects() {
  $('productCategory').innerHTML = '<option value="">Select category *</option>' +
    categories.map(x => `<option value="${x.id}">${escapeHtml(x.name)}</option>`).join('');

  const vSelect = $('productVendor');
  if (isVendorView && currentVendorShop) {
    vSelect.innerHTML = `<option value="${currentVendorShop.id}" selected>${escapeHtml(currentVendorShop.name)} (My Store)</option>`;
    vSelect.disabled = true;
  } else {
    vSelect.disabled = false;
    vSelect.innerHTML = '<option value="">Select vendor shop *</option>' +
      vendors.map(x => `<option value="${x.id}">${escapeHtml(x.name)}</option>`).join('');
  }
}

// --- Vendor Requests (Admin Workflow) ---
function renderVendorRequests() {
  const container = $('requestsBody');
  if (!container) return;
  if (vendorRequestsError) {
    container.innerHTML = `<div class="empty-state" style="color:#b42318;background:#fef2f2;border:1px solid #fecaca;padding:18px;border-radius:12px;">
      <b>Could not fetch shop requests:</b> ${escapeHtml(vendorRequestsError)}<br>
      <button type="button" class="secondary" style="margin-top:10px;" onclick="loadAll()">Retry Loading Requests</button>
    </div>`;
    return;
  }
  const filter = $('requestStatusFilter')?.value;
  let list = [...vendorRequests];
  if (filter) list = list.filter(r => r.status === filter);

  if (!list.length) {
    container.innerHTML = '<div class="empty-state">No vendor requests matching filter.</div>';
    return;
  }

  container.innerHTML = list.map(req => {
    const isPending = req.status === 'pending';
    const isApproved = req.status === 'approved';
    const statusColor = isPending ? '#b54708' : (isApproved ? '#027a48' : '#b42318');
    const statusBg = isPending ? '#fef0c7' : (isApproved ? '#d1fadf' : '#fee4e2');

    return `
      <div class="request-card">
        <div class="req-header">
          <div>
            <h3 style="margin:0 0 4px 0;font-size:16px;">${escapeHtml(req.shop_name)}</h3>
            <span class="muted" style="font-size:12px;">Submitted: ${new Date(req.created_at).toLocaleString()}</span>
          </div>
          <span style="background:${statusBg};color:${statusColor};padding:4px 10px;border-radius:12px;font-size:11px;font-weight:800;text-transform:uppercase;">
            ${escapeHtml(req.status)}
          </span>
        </div>

        <div class="req-details">
          <div><b>Owner:</b> ${escapeHtml(req.owner_name)}</div>
          <div><b>Email:</b> ${escapeHtml(req.email)}</div>
          <div><b>Phone:</b> ${escapeHtml(req.phone)}</div>
          <div><b>City:</b> ${escapeHtml(req.city || 'Not provided')}</div>
          <div><b>Address:</b> ${escapeHtml(req.address || 'Not provided')}</div>
          <div><b>Shop UPI ID:</b> ${escapeHtml(req.upi_id || 'Admin UPI fallback')}</div>
          <div><b>Request ID:</b> ${escapeHtml(req.id)}</div>
        </div>

        <div class="req-desc">
          <b>Shop Description & Products Sold:</b><br>
          ${escapeHtml(req.description || 'No description provided.')}
        </div>

        ${isPending ? `
          <div class="req-actions">
            <button class="btn-reject" onclick="rejectVendorRequest('${req.id}')">✕ Reject Request</button>
            <button class="btn-approve" onclick="approveVendorRequest('${req.id}')">✓ Approve & Enable Shop</button>
          </div>
        ` : `
          <div style="font-size:12px;color:#64748b;text-align:right;">
            Request status: <b>${escapeHtml(req.status)}</b>
          </div>
        `}
      </div>
    `;
  }).join('');
}

if ($('requestStatusFilter')) $('requestStatusFilter').onchange = renderVendorRequests;
if ($('refreshVendorRequestsBtn')) $('refreshVendorRequestsBtn').onclick = () => loadAll();

window.approveVendorRequest = async function (id) {
  if (!confirm('Approve this shop? This will automatically create an active vendor in the catalog.')) return;
  try {
    const res = await window.mmApiFetch(`/vendor-requests/${id}/approve`, { method: 'POST' });
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const ch = new BroadcastChannel('maxmarket-vendors');
        ch.postMessage({ type: 'vendor-approved', vendorId: res.vendor_id });
        ch.close();
      }
      localStorage.setItem('mm-vendor-signal', String(Date.now()));
    } catch {}
    alert(res.message || 'Shop enabled successfully!');
    await loadAll();
  } catch (err) {
    alert('Approval failed: ' + err.message);
  }
};

window.rejectVendorRequest = async function (id) {
  const reason = prompt('Enter rejection reason (optional):', 'Does not meet marketplace standards');
  if (reason === null) return;
  try {
    await window.mmApiFetch(`/vendor-requests/${id}/reject`, {
      method: 'POST',
      body: { admin_notes: reason }
    });
    alert('Vendor request marked as rejected.');
    await loadAll();
  } catch (err) {
    alert('Rejection failed: ' + err.message);
  }
};

// --- Delivery Partner Access Requests (Admin Grant / Reject Workflow) ---
function renderRiderRequests() {
  const container = $('riderRequestsBody');
  if (!container) return;
  if (riderRequestsError) {
    container.innerHTML = `<div class="empty-state" style="color:#b42318;background:#fef2f2;border:1px solid #fecaca;padding:18px;border-radius:12px;">
      <b>Could not fetch delivery partner requests:</b> ${escapeHtml(riderRequestsError)}<br>
      <button type="button" class="secondary" style="margin-top:10px;" onclick="loadAll()">Retry Loading Requests</button>
    </div>`;
    return;
  }
  const filter = $('riderReqStatusFilter')?.value;
  let list = [...riderRequests];
  if (filter) list = list.filter(r => r.status === filter);

  if (!list.length) {
    container.innerHTML = '<div class="empty-state">No delivery partner requests matching filter.</div>';
    return;
  }

  container.innerHTML = list.map(req => {
    const isPending = req.status === 'pending';
    const isApproved = req.status === 'approved';
    const statusColor = isPending ? '#b54708' : (isApproved ? '#027a48' : '#b42318');
    const statusBg = isPending ? '#fef0c7' : (isApproved ? '#d1fadf' : '#fee4e2');

    return `
      <div class="request-card">
        <div class="req-header">
          <div>
            <h3 style="margin:0 0 4px 0;font-size:16px;">🛵 ${escapeHtml(req.full_name)}</h3>
            <span class="muted" style="font-size:12px;">Submitted: ${new Date(req.created_at).toLocaleString()} · Request ID: ${escapeHtml(req.id)}</span>
          </div>
          <span style="background:${statusBg};color:${statusColor};padding:4px 10px;border-radius:12px;font-size:11px;font-weight:800;text-transform:uppercase;">
            ${escapeHtml(req.status)}
          </span>
        </div>

        <div class="req-details" style="grid-template-columns:repeat(auto-fit, minmax(210px, 1fr));">
          <div><b>Email (Login ID):</b> ${escapeHtml(req.email)}</div>
          <div><b>Phone:</b> ${escapeHtml(req.phone)}</div>
          <div><b>Vehicle Type:</b> ${escapeHtml(req.vehicle_type)}</div>
          <div><b>Vehicle Reg. No.:</b> ${escapeHtml(req.vehicle_number)}</div>
          <div><b>Driving License / ID:</b> ${escapeHtml(req.license_number)}</div>
          <div><b>Emergency Contact:</b> ${escapeHtml(req.emergency_contact)}</div>
          <div><b>Service Area:</b> ${escapeHtml(req.area)}, ${escapeHtml(req.city || 'Moodbidri, Mangaluru')}</div>
          <div><b>Home Address:</b> ${escapeHtml(req.address)}</div>
          <div><b>Shift Availability:</b> ${escapeHtml(req.availability || 'Full Time')}</div>
        </div>

        ${req.notes ? `<div class="req-desc"><b>Experience / Notes:</b> ${escapeHtml(req.notes)}</div>` : ''}

        ${isPending ? `
          <div class="req-actions">
            <button class="btn-reject" onclick="rejectRiderRequest('${escapeHtml(req.id)}')">✕ Reject</button>
            <button class="btn-approve" onclick="approveRiderRequest('${escapeHtml(req.id)}')">✓ Grant Rider Access (Approve)</button>
          </div>
        ` : `
          <div style="font-size:12px;color:#64748b;text-align:right;">
            Rider application status: <b>${escapeHtml(req.status)}</b>${req.admin_notes ? ' · Note: ' + escapeHtml(req.admin_notes) : ''}
          </div>
        `}
      </div>
    `;
  }).join('');
}

if ($('riderReqStatusFilter')) $('riderReqStatusFilter').onchange = renderRiderRequests;
if ($('refreshRiderRequestsBtn')) $('refreshRiderRequestsBtn').onclick = () => loadAll();

window.approveRiderRequest = async function (id) {
  if (!confirm('Grant Delivery Partner Portal access to this applicant?')) return;
  try {
    const res = await window.mmApiFetch(`/delivery-partner/requests/${encodeURIComponent(id)}/approve`, { method: 'POST' });
    alert(res.message || 'Delivery Partner access granted!');
    await loadAll();
  } catch (err) {
    alert('Approval failed: ' + err.message);
  }
};

window.rejectRiderRequest = async function (id) {
  const reason = prompt('Enter rejection reason (optional):', 'Incomplete or unverified license/vehicle details');
  if (reason === null) return;
  try {
    await window.mmApiFetch(`/delivery-partner/requests/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      body: { admin_notes: reason }
    });
    alert('Delivery Partner application rejected.');
    await loadAll();
  } catch (err) {
    alert('Rejection failed: ' + err.message);
  }
};

// --- Orders (COD & Online UPI) ---
function renderOrders() {
  const container = $('ordersBody');
  const q = ($('orderSearch')?.value || '').toLowerCase();
  let list = orders.filter(o =>
    (o.id || '').toLowerCase().includes(q) ||
    (o.customer_name || '').toLowerCase().includes(q) ||
    (o.customer_phone || '').toLowerCase().includes(q)
  );

  if (!list.length) {
    container.innerHTML = '<div class="empty-state">No orders found.</div>';
    return;
  }

  container.innerHTML = list.map(o => {
    const items = o.items || [];
    const itemsHtml = items.map(i => `
      <div style="display:flex;justify-content:space-between;font-size:12px;padding:3px 0;">
        <span>${i.quantity}x ${escapeHtml(i.name)} <small class="muted">(${escapeHtml(i.vendor_name || '')})</small></span>
        <b>${money(i.subtotal || (i.price * i.quantity))}</b>
      </div>
    `).join('') || '<div class="muted">No items list</div>';

    return `
      <div class="admin-order-card">
        <div class="row" style="margin-bottom:8px;">
          <div>
            <h3 style="margin:0 0 2px 0;">${escapeHtml(o.id)}</h3>
            <span class="muted" style="font-size:12px;">Placed on: ${new Date(o.created_at).toLocaleString()}</span>
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            ${o.order_status === 'Pending' ? `
              <button type="button" onclick="updateOrderStatus('${o.id}', 'Confirmed')" style="background:#16a34a;color:#fff;border:0;border-radius:6px;padding:6px 12px;font-size:12px;font-weight:700;cursor:pointer;margin:0;">
                ✅ Confirm &amp; Notify Riders
              </button>
            ` : ''}
            <label style="font-size:12px;font-weight:700;">Status:</label>
            <select class="order-status-select" onchange="updateOrderStatus('${o.id}', this.value)">
              <option value="Pending" ${o.order_status === 'Pending' ? 'selected' : ''}>Pending</option>
              <option value="Confirmed" ${o.order_status === 'Confirmed' ? 'selected' : ''}>Confirmed</option>
              <option value="Packed" ${o.order_status === 'Packed' ? 'selected' : ''}>Packed</option>
              <option value="Ready for Pickup" ${o.order_status === 'Ready for Pickup' ? 'selected' : ''}>Ready for Pickup</option>
              ${o.order_status === 'Assigned' ? '<option value="Assigned" selected disabled>Assigned to Rider</option>' : ''}
              <option value="Out for Delivery" ${o.order_status === 'Out for Delivery' ? 'selected' : ''}>Out for Delivery</option>
              <option value="Delivered" ${o.order_status === 'Delivered' ? 'selected' : ''}>Delivered (Cash Collected)</option>
              <option value="Cancelled" ${o.order_status === 'Cancelled' ? 'selected' : ''}>Cancelled</option>
            </select>
          </div>
        </div>
        ${o.delivery_partner_name ? `
          <div style="background:#e0f2fe;color:#0369a1;padding:8px 10px;border-radius:6px;font-size:12px;font-weight:700;margin-bottom:8px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;">
            <span>🛵 Delivery Partner: ${escapeHtml(o.delivery_partner_name)}${o.delivery_partner_phone ? ' (' + escapeHtml(o.delivery_partner_phone) + ')' : ''}</span>
            <span style="font-weight:600;color:#0c4a6e;">
              ${o.accepted_at ? `Accepted: ${escapeHtml(o.accepted_at.slice(5, 16))}` : ''}
              ${o.picked_up_at ? ` · Picked Up: ${escapeHtml(o.picked_up_at.slice(5, 16))}` : ''}
              ${o.delivered_at ? ` · Delivered: ${escapeHtml(o.delivered_at.slice(5, 16))}` : ''}
            </span>
          </div>
        ` : ''}

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;background:#f8fafc;padding:12px;border-radius:8px;font-size:13px;margin-bottom:10px;">
          <div>
            <b>Customer & Delivery Contact:</b><br>
            Name: ${escapeHtml(o.customer_name)}<br>
            Phone: <a href="tel:${escapeHtml(o.customer_phone)}">${escapeHtml(o.customer_phone)}</a><br>
            Email: ${escapeHtml(o.customer_email || 'Not provided')}
          </div>
          <div>
            <b>Delivery Address:</b><br>
            ${escapeHtml(o.delivery_address)}<br>
            ${escapeHtml(o.delivery_area || '')}${o.delivery_city ? ', ' + escapeHtml(o.delivery_city) : ''}<br>
            ${o.notes ? `<i>Note: ${escapeHtml(o.notes)}</i>` : ''}
          </div>
        </div>

        <div style="background:#fff;border:1px solid #edf2f7;border-radius:6px;padding:8px 12px;margin-bottom:8px;">
          <b>Ordered Items:</b>
          ${itemsHtml}
        </div>

        <div class="row" style="border-top:1px dashed #cbd5e1;padding-top:8px;">
          <div>
            <span style="font-size:12px;font-weight:700;color:#0f172a;">${(o.payment_method || '').includes('UPI') ? '📱 Online Payment (UPI)' : '💵 Cash on Delivery (COD)'}</span>
            <span class="pay-badge ${paymentBadgeClass(o.payment_status)}" style="margin-left:6px;">${escapeHtml(o.payment_status || 'Pending')}</span>
            ${o.vendor_release_status === 'unreleased' ? '<span style="margin-left:6px;background:#fef2f2;color:#b91c1c;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;">🔒 Held until Payment Verified</span>' : ''}
          </div>
          <span style="font-size:16px;font-weight:800;color:#0b3d91;">${isVendorView ? 'Shop Share' : ((o.payment_method || '').includes('UPI') ? 'Order Total' : 'Total to Collect')}: ${money(o.vendor_net_payable ?? o.vendor_subtotal ?? o.total_amount)}</span>
        </div>
      </div>
    `;
  }).join('');
}

function renderOrdersAnalytics() {
  const bar = $('ordersAnalyticsBar');
  if (!bar) return;
  const a = orderAnalyticsData;
  if (!a) {
    bar.innerHTML = '';
    return;
  }
  const topProd = (a.top_products && a.top_products[0]) ? `${a.top_products[0].name} (${a.top_products[0].units_sold})` : 'No sales yet';
  bar.innerHTML = `
    <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:10px 12px;">
      <div style="font-size:11px;color:#15803d;font-weight:700;">Delivered COD Revenue</div>
      <div style="font-size:18px;font-weight:800;color:#14532d;">${money(a.total_delivered_revenue)}</div>
      <div style="font-size:11px;color:#166534;">${a.delivered_orders} order(s) delivered</div>
    </div>
    <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:10px 12px;">
      <div style="font-size:11px;color:#1d4ed8;font-weight:700;">Pending COD Collection</div>
      <div style="font-size:18px;font-weight:800;color:#1e3a8a;">${money(a.pending_cod_collection)}</div>
      <div style="font-size:11px;color:#1d4ed8;">${a.pending_cod_orders + a.active_delivery_orders} active order(s)</div>
    </div>
    <div style="background:#fff7ed;border:1px solid #fed7aa;border-radius:10px;padding:10px 12px;">
      <div style="font-size:11px;color:#c2410c;font-weight:700;">Cancelled Orders</div>
      <div style="font-size:18px;font-weight:800;color:#9a3412;">${a.cancelled_orders}</div>
      <div style="font-size:11px;color:#c2410c;">Stock auto-restored</div>
    </div>
    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px;">
      <div style="font-size:11px;color:#475569;font-weight:700;">Top Selling Product</div>
      <div style="font-size:13px;font-weight:800;color:#0f172a;margin-top:3px;">${escapeHtml(topProd)}</div>
    </div>
  `;
}

if ($('exportOrdersCsvBtn')) {
  $('exportOrdersCsvBtn').onclick = () => {
    if (!orders.length) return alert('No orders to export yet.');
    const escCsv = val => '"' + String(val ?? '').replace(/"/g, '""') + '"';
    const header = ['Order ID', 'Status', 'Payment Status', 'Customer', 'Phone', 'Email', 'Address', 'City', 'Total (INR)', 'Rider', 'Created At'];
    const rows = orders.map(o => [
      o.id, o.order_status, o.payment_status, o.customer_name, o.customer_phone, o.customer_email || '',
      `${o.delivery_address || ''} ${o.delivery_area || ''}`.trim(), o.delivery_city || '',
      Number(o.vendor_subtotal || o.total_amount || 0).toFixed(2), o.delivery_partner_name || 'Unassigned', o.created_at || ''
    ].map(escCsv).join(','));
    const blob = new Blob([[header.map(escCsv).join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `maxmarket-cod-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
  };
}

$('orderSearch').oninput = renderOrders;

window.updateOrderStatus = async function (orderId, newStatus) {
  try {
    await window.mmApiFetch(`/orders/${orderId}/status`, {
      method: 'PUT',
      body: { status: newStatus }
    });
    const order = orders.find(x => x.id === orderId);
    if (order) order.order_status = newStatus;
    renderOrders();
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const ch = new BroadcastChannel('maxmarket-orders');
        ch.postMessage({ type: 'order-status-updated', orderId, status: newStatus });
        ch.close();
      }
      localStorage.setItem('mm-orders-signal', String(Date.now()));
    } catch {}
    alert(`Order ${orderId} updated to ${newStatus}`);
  } catch (err) {
    renderOrders();
    alert('Could not update order status: ' + err.message);
  }
};

// --- Product Operations ---
$('search').oninput = renderProducts;

function renderProducts() {
  const q = $('search').value.toLowerCase();
  const list = products.filter(p => [p.name, p.subcategory, p.categories?.name, p.vendors?.name].join(' ').toLowerCase().includes(q));

  $('productsBody').innerHTML = list.map(p => `
    <article class="product-card">
      <div class="product-image-wrap">
        ${p.image_url ? `<img class="product-image clickable" src="${escapeAttr(p.image_url)}" onclick="previewProduct('${p.id}')">` : '<div class="no-image">No image</div>'}
      </div>
      <div class="product-card-body">
        <button class="link-button product-name" onclick="previewProduct('${p.id}')"><b>${escapeHtml(p.name)}</b></button>
        <p class="muted">${escapeHtml(p.categories?.name || '')} · ${escapeHtml(p.vendors?.name || currentVendorShop?.name || '')}</p>
        <strong>${money(p.price)}</strong>
        <p class="muted" style="font-size:12px;margin:4px 0;">Stock: ${p.stock_quantity} ${escapeHtml(p.unit || 'piece')}</p>
        <div class="card-actions">
          <button class="small" onclick="editProduct('${p.id}')">Edit</button>
          <button class="danger small" onclick="deleteProduct('${p.id}')">Delete</button>
        </div>
      </div>
    </article>
  `).join('') || '<div class="empty-state">No products found.</div>';
}

async function compressImageIfNeeded(file) {
  if (!file || !file.type?.startsWith('image/') || file.size <= 700 * 1024 || file.type === 'image/svg+xml') {
    return file;
  }
  return new Promise(resolve => {
    const img = new Image();
    const objUrl = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const maxDim = 1200;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
        canvas.toBlob(blob => {
          URL.revokeObjectURL(objUrl);
          if (blob && blob.size < file.size) {
            resolve(new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' }));
          } else {
            resolve(file);
          }
        }, 'image/jpeg', 0.82);
      } catch {
        URL.revokeObjectURL(objUrl);
        resolve(file);
      }
    };
    img.onerror = () => { URL.revokeObjectURL(objUrl); resolve(file); };
    img.src = objUrl;
  });
}

async function uploadImageFile(file) {
  const ready = await compressImageIfNeeded(file);
  const fd = new FormData();
  fd.append('file', ready);
  const up = await window.mmApiFetch('/upload', { method: 'POST', body: fd });
  return up.url;
}

// Add Product
$('addProductBtn').onclick = async () => {
  const name = $('productName').value.trim();
  const category_id = $('productCategory').value;
  const vendor_id = (isVendorView && currentVendorShop) ? currentVendorShop.id : $('productVendor').value;
  const priceRaw = $('price').value;

  if (!name || !category_id || !vendor_id || priceRaw === '') {
    return msg('productMsg', 'Product name, category, vendor, and price are required.');
  }

  const btn = $('addProductBtn');
  btn.disabled = true;
  btn.textContent = 'Uploading & Saving…';

  try {
    let image_url = selectedGoogleImageUrl || null;
    const file = $('productImage').files[0] || $('productCamera').files[0];
    if (file) {
      try {
        image_url = await uploadImageFile(file);
      } catch (err) {
        return msg('productMsg', 'Image upload failed: ' + err.message);
      }
    }

    const catObj = categories.find(c => String(c.id) === String(category_id));
    const venObj = (isVendorView && currentVendorShop) ? currentVendorShop : vendors.find(v => String(v.id) === String(vendor_id));
    const stockRaw = $('stock').value;
    const payload = {
      name,
      category_id,
      category_name: catObj?.name || '',
      vendor_id,
      vendor_name: venObj?.name || '',
      subcategory: $('subcategory').value.trim(),
      description: $('productDescription').value.trim(),
      price: Math.max(0, Number(priceRaw || 0)),
      stock_quantity: stockRaw === '' ? 10 : Math.max(0, Math.round(Number(stockRaw))),
      unit: $('unit').value,
      image_url: image_url || 'https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=400&q=80',
      status: 'active'
    };

    await window.mmApiFetch('/products', { method: 'POST', body: payload });
    msg('productMsg', 'Product saved to catalog.', true);
    ['productName', 'subcategory', 'price', 'stock', 'productDescription', 'productImage', 'productCamera'].forEach(id => {
      const el = $(id);
      if (el) el.value = '';
    });
    selectedGoogleImageUrl = '';
    if (typeof showSelectedProductImage === 'function') showSelectedProductImage('');
    await loadAll();
    showPage('home');
  } catch (err) {
    msg('productMsg', 'Product save failed: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Upload & Save Product to Catalog';
  }
};

window.previewProduct = id => {
  const p = products.find(x => x.id === id);
  if (!p) return;
  openModal(`
    <div class="preview">
      <h2>${escapeHtml(p.name)}</h2>
      ${p.image_url ? `<img class="preview-img" src="${escapeAttr(p.image_url)}">` : ''}
      <div class="preview-grid">
        <p><b>Category:</b><br>${escapeHtml(p.categories?.name || '')}</p>
        <p><b>Vendor Shop:</b><br>${escapeHtml(p.vendors?.name || currentVendorShop?.name || '')}</p>
        <p><b>Price:</b><br>${money(p.price)}</p>
        <p><b>Stock:</b><br>${p.stock_quantity} ${escapeHtml(p.unit || 'piece')}</p>
        <p><b>Payment:</b><br>Cash on Delivery (COD)</p>
      </div>
      <p><b>Description:</b></p>
      <p class="description">${escapeHtml(p.description || 'No description provided.')}</p>
      <div style="margin-top:14px;display:flex;gap:10px;">
        <button onclick="editProduct('${p.id}')">Edit Product</button>
        <button class="danger" onclick="deleteProduct('${p.id}')">Delete Product</button>
      </div>
    </div>
  `);
};

window.editProduct = id => {
  const p = products.find(x => x.id === id);
  if (!p) return;
  openModal(`
    <h2>Edit Product</h2>
    <div class="edit-grid">
      <input id="ep_name" value="${escapeAttr(p.name)}" placeholder="Product name">
      <select id="ep_category">${categories.map(c => `<option value="${c.id}" ${c.id === p.category_id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}</select>
      ${!isVendorView ? `<select id="ep_vendor">${vendors.map(v => `<option value="${v.id}" ${v.id === p.vendor_id ? 'selected' : ''}>${escapeHtml(v.name)}</option>`).join('')}</select>` : ''}
      <input id="ep_sub" value="${escapeAttr(p.subcategory || '')}" placeholder="Subcategory">
      <input id="ep_price" type="number" step="0.01" value="${Number(p.price || 0)}" placeholder="Price">
      <input id="ep_stock" type="number" step="1" value="${Number(p.stock_quantity || 0)}" placeholder="Stock">
      <select id="ep_unit">${['piece', 'kg', 'g', 'L', 'ml', 'pack', 'box', 'bundle'].map(u => `<option ${u === p.unit ? 'selected' : ''}>${u}</option>`).join('')}</select>
      <input id="ep_image" type="file" accept="image/*">
      <textarea id="ep_desc" placeholder="Description">${escapeHtml(p.description || '')}</textarea>
    </div>
    ${p.image_url ? `<img class="edit-preview" src="${escapeAttr(p.image_url)}">` : ''}
    <button onclick="saveProduct('${p.id}')">Save Changes</button>
  `);
};

window.saveProduct = async id => {
  const p = products.find(x => x.id === id);
  if (!p) return;

  let image_url = p.image_url;
  const file = $('ep_image').files[0];
  if (file) {
    try {
      image_url = await uploadImageFile(file);
    } catch (err) {
      return alert('Image upload failed: ' + err.message);
    }
  }

  try {
    await window.mmApiFetch(`/products/${id}`, {
      method: 'PUT',
      body: {
        name: $('ep_name').value.trim(),
        category_id: $('ep_category').value,
        vendor_id: isVendorView ? currentVendorShop.id : ($('ep_vendor')?.value || p.vendor_id),
        subcategory: $('ep_sub').value.trim(),
        price: Math.max(0, Number($('ep_price').value || 0)),
        stock_quantity: Math.max(0, Math.round(Number($('ep_stock').value || 0))),
        unit: $('ep_unit').value,
        description: $('ep_desc').value.trim(),
        image_url: image_url
      }
    });
    closeModal();
    await loadAll();
  } catch (err) {
    alert('Save failed: ' + err.message);
  }
};

window.deleteProduct = async id => {
  if (!confirm('Are you sure you want to delete this product?')) return;
  try {
    await window.mmApiFetch(`/products/${id}`, { method: 'DELETE' });
    closeModal();
    await loadAll();
  } catch (err) {
    alert('Delete failed: ' + err.message);
  }
};

// --- Shop Profile Self-Service (Vendor Only) ---
$('saveMyShopBtn').onclick = async () => {
  const name = $('myShopNameInput').value.trim();
  if (!name) return msg('myShopMsg', 'Shop name is required.');

  let logo_url = currentVendorShop?.logo_url;
  const file = $('myShopImageInput').files[0];
  if (file) {
    const fd = new FormData();
    fd.append('file', file);
    try {
      const up = await window.mmApiFetch('/upload', { method: 'POST', body: fd });
      logo_url = up.url;
    } catch (err) {
      return msg('myShopMsg', 'Logo upload failed: ' + err.message);
    }
  }

  try {
    await window.mmApiFetch('/vendor/my-shop', {
      method: 'PUT',
      body: {
        name,
        owner_name: $('myShopOwnerInput').value.trim(),
        phone: $('myShopPhoneInput').value.trim(),
        city: $('myShopCityInput').value.trim(),
        address: $('myShopAddressInput').value.trim(),
        upi_id: $('myShopUpiInput') ? $('myShopUpiInput').value.trim() : undefined,
        description: $('myShopDescInput').value.trim(),
        logo_url
      }
    });
    msg('myShopMsg', 'Shop details saved successfully!', true);
    await loadAll();
  } catch (err) {
    msg('myShopMsg', err.message);
  }
};

// --- Vendors Operations (Admin Only) ---
if ($('vendorSearch')) $('vendorSearch').oninput = renderVendors;

function renderVendors() {
  const vBody = $('vendorsBody');
  if (!vBody) return;
  const q = ($('vendorSearch')?.value || '').toLowerCase();
  const list = vendors.filter(v => [v.name, v.owner_name, v.phone, v.city, v.email].join(' ').toLowerCase().includes(q));

  vBody.innerHTML = list.map(v => {
    const count = products.filter(p => p.vendor_id === v.id).length;
    return `
      <article class="vendor-card" onclick="previewVendor('${v.id}')">
        <div class="shop-photo">
          ${v.logo_url ? `<img src="${escapeAttr(v.logo_url)}" alt="${escapeAttr(v.name)}">` : '<span>🏪</span>'}
        </div>
        <div class="vendor-card-body">
          <h3>${escapeHtml(v.name)}</h3>
          <p class="muted">${escapeHtml(v.city || '')}</p>
          <p class="muted" style="font-size:11px;margin:2px 0;">UPI: <b>${escapeHtml(v.upi_id || 'Admin UPI')}</b></p>
          <span>${count} product${count === 1 ? '' : 's'}</span>
          <div class="card-actions" onclick="event.stopPropagation()">
            <button class="small" onclick="editVendor('${v.id}')">Edit</button>
            <button class="danger small" onclick="deleteVendor('${v.id}')">Delete</button>
          </div>
        </div>
      </article>
    `;
  }).join('') || '<div class="empty-state">No vendors found.</div>';
}

if ($('addVendorBtn')) {
  $('addVendorBtn').onclick = async () => {
    const name = $('vendorName').value.trim();
    if (!name) return msg('vendorMsg', 'Enter a vendor/shop name.');

    let logo_url = null;
    const file = $('vendorImage').files[0];
    if (file) {
      const fd = new FormData();
      fd.append('file', file);
      try {
        const up = await window.mmApiFetch('/upload', { method: 'POST', body: fd });
        logo_url = up.url;
      } catch (err) {
        return msg('vendorMsg', 'Logo upload failed: ' + err.message);
      }
    }

    const payload = {
      name,
      owner_name: $('ownerName').value.trim(),
      phone: $('vendorPhone').value.trim(),
      email: $('vendorEmail').value.trim(),
      address: $('vendorAddress').value.trim(),
      city: $('vendorCity').value.trim(),
      upi_id: $('vendorUpi') ? $('vendorUpi').value.trim() : '',
      description: $('vendorDescription').value.trim(),
      logo_url: logo_url || 'https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=400&q=80',
      status: 'active'
    };

    try {
      await window.mmApiFetch('/vendors', { method: 'POST', body: payload });
      msg('vendorMsg', 'Vendor saved.', true);
      ['vendorName', 'ownerName', 'vendorPhone', 'vendorEmail', 'vendorAddress', 'vendorCity', 'vendorUpi', 'vendorDescription', 'vendorImage'].forEach(id => { if ($(id)) $(id).value = ''; });
      await loadAll();
      showPage('home');
    } catch (err) {
      msg('vendorMsg', err.message);
    }
  };
}

window.previewVendor = id => {
  const v = vendors.find(x => x.id === id);
  if (!v) return;
  const vendorProducts = products.filter(p => p.vendor_id === id);

  openModal(`
    <div class="vendor-hero">
      ${v.logo_url ? `<img class="vendor-detail-photo" src="${escapeAttr(v.logo_url)}">` : '<div class="vendor-detail-photo placeholder">🏪</div>'}
      <div>
        <h2>${escapeHtml(v.name)}</h2>
        <p><b>Owner:</b> ${escapeHtml(v.owner_name || 'Not provided')}</p>
        <p><b>Phone:</b> ${escapeHtml(v.phone || 'Not provided')} · <b>Email:</b> ${escapeHtml(v.email || 'Not provided')}</p>
        <p><b>Location:</b> ${escapeHtml(v.address || '')}${v.city ? ', ' + escapeHtml(v.city) : ''}</p>
        <p><b>Settlement UPI ID:</b> ${escapeHtml(v.upi_id || 'Admin UPI fallback')}</p>
      </div>
    </div>
    <p class="description" style="margin-top:14px;">${escapeHtml(v.description || '')}</p>
    <div class="detail-actions">
      <button onclick="editVendor('${v.id}')">Edit Shop</button>
      <button class="danger" onclick="deleteVendor('${v.id}')">Delete Shop</button>
    </div>
    <h3 style="margin-top:20px;">Products from this Shop (${vendorProducts.length})</h3>
    <div class="vendor-products">
      ${vendorProducts.map(p => `
        <div class="mini-product" onclick="previewProduct('${p.id}')">
          ${p.image_url ? `<img src="${escapeAttr(p.image_url)}">` : '<div class="mini-placeholder">📦</div>'}
          <div>
            <b>${escapeHtml(p.name)}</b>
            <p>${money(p.price)} · Stock: ${p.stock_quantity}</p>
          </div>
        </div>
      `).join('') || '<div class="muted">No products yet from this shop.</div>'}
    </div>
  `);
};

window.editVendor = id => {
  const v = vendors.find(x => x.id === id);
  if (!v) return;
  openModal(`
    <h2>Edit Vendor Shop</h2>
    <div class="edit-grid">
      <input id="ev_name" value="${escapeAttr(v.name)}" placeholder="Shop name">
      <input id="ev_owner" value="${escapeAttr(v.owner_name || '')}" placeholder="Owner name">
      <input id="ev_phone" value="${escapeAttr(v.phone || '')}" placeholder="Phone">
      <input id="ev_email" value="${escapeAttr(v.email || '')}" placeholder="Email">
      <input id="ev_city" value="${escapeAttr(v.city || '')}" placeholder="City">
      <input id="ev_address" value="${escapeAttr(v.address || '')}" placeholder="Address">
      <input id="ev_upi" value="${escapeAttr(v.upi_id || '')}" placeholder="Shop UPI ID (blank = Admin UPI)">
      <input id="ev_image" type="file" accept="image/*">
      <textarea id="ev_desc" placeholder="Description">${escapeHtml(v.description || '')}</textarea>
    </div>
    ${v.logo_url ? `<img class="edit-preview" src="${escapeAttr(v.logo_url)}">` : ''}
    <button onclick="saveVendor('${v.id}')">Save Changes</button>
  `);
};

window.saveVendor = async id => {
  const v = vendors.find(x => x.id === id);
  if (!v) return;

  let logo_url = v.logo_url;
  const file = $('ev_image').files[0];
  if (file) {
    const fd = new FormData();
    fd.append('file', file);
    try {
      const up = await window.mmApiFetch('/upload', { method: 'POST', body: fd });
      logo_url = up.url;
    } catch (err) {
      return alert('Upload failed: ' + err.message);
    }
  }

  try {
    await window.mmApiFetch(`/vendors/${id}`, {
      method: 'PUT',
      body: {
        name: $('ev_name').value.trim(),
        owner_name: $('ev_owner').value.trim(),
        phone: $('ev_phone').value.trim(),
        email: $('ev_email').value.trim(),
        address: $('ev_address').value.trim(),
        city: $('ev_city').value.trim(),
        upi_id: $('ev_upi') ? $('ev_upi').value.trim() : undefined,
        description: $('ev_desc').value.trim(),
        logo_url
      }
    });
    closeModal();
    await loadAll();
  } catch (err) {
    alert('Save failed: ' + err.message);
  }
};

window.deleteVendor = async id => {
  const count = products.filter(p => p.vendor_id === id).length;
  if (!confirm(`Delete this vendor? ${count ? `This shop has ${count} product(s) which will also be deleted.` : ''}`)) return;
  try {
    await window.mmApiFetch(`/vendors/${id}`, { method: 'DELETE' });
    closeModal();
    await loadAll();
  } catch (err) {
    alert('Delete failed: ' + err.message);
  }
};

// --- Categories Operations (Admin Only) ---
if ($('addCategoryBtn')) {
  $('addCategoryBtn').onclick = async () => {
    const name = $('categoryName').value.trim();
    if (!name) return msg('categoryMsg', 'Enter a category name.');
    try {
      await window.mmApiFetch('/categories', {
        method: 'POST',
        body: { name, description: $('categoryDescription').value.trim() }
      });
      msg('categoryMsg', 'Category saved.', true);
      $('categoryName').value = '';
      $('categoryDescription').value = '';
      await loadAll();
    } catch (err) {
      msg('categoryMsg', err.message);
    }
  };
}

function renderCategoriesList() {
  const container = $('categoriesList');
  if (!container) return;
  container.innerHTML = categories.map(c => `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid #edf2f7;">
      <div>
        <b>${escapeHtml(c.name)}</b>
        <p class="muted" style="margin:2px 0;font-size:12px;">${escapeHtml(c.description || '')}</p>
      </div>
      <span class="badge-count">${products.filter(p => p.category_id === c.id).length} items</span>
    </div>
  `).join('') || '<div class="muted">No categories loaded.</div>';
}

// --- Image Picker & Google Image Recommendations ---
function showSelectedProductImage(url, label = 'Selected Image') {
  const box = $('selectedProductImagePreview');
  if (!box) return;
  if (url) {
    box.classList.remove('hidden');
    box.innerHTML = `<img src="${escapeAttr(url)}" alt="${escapeAttr(label)}"><div><b>${escapeHtml(label)}</b><br><span class="muted">This image will be used when you save the product.</span></div>`;
  } else {
    box.classList.add('hidden');
    box.innerHTML = '';
  }
}

function renderGoogleImageResults(images, append = false) {
  const box = $('googleImageResults');
  if (!append) box.innerHTML = '';
  images.forEach(im => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'google-image-card' + (selectedGoogleImageUrl === im.url ? ' selected' : '');
    card.innerHTML = `
      <img src="${escapeAttr(im.thumbnail || im.url)}" alt="${escapeAttr(im.title || 'Product image')}" loading="lazy">
      <span>${escapeHtml(im.source || 'Product Image')}</span>
      ${selectedGoogleImageUrl === im.url ? '<span class="selected-badge">Selected ✓</span>' : ''}
    `;
    card.onclick = () => {
      selectedGoogleImageUrl = im.url;
      document.querySelectorAll('.google-image-card').forEach(x => x.classList.remove('selected'));
      document.querySelectorAll('.selected-badge').forEach(x => x.remove());
      card.classList.add('selected');
      const b = document.createElement('span');
      b.className = 'selected-badge';
      b.textContent = 'Selected ✓';
      card.appendChild(b);
      $('productImage').value = '';
      $('productCamera').value = '';
      showSelectedProductImage(im.url, 'Image selected');
      msg('productMsg', 'Image recommendation selected. It will be saved with the product.', true);
    };
    box.appendChild(card);
  });
}

$('chooseProductImageBtn').onclick = () => $('productImage').click();
$('takeProductPhotoBtn').onclick = () => $('productCamera').click();

$('productImage').onchange = () => {
  const file = $('productImage').files[0];
  if (!file) return;
  selectedGoogleImageUrl = '';
  $('productCamera').value = '';
  showSelectedProductImage(URL.createObjectURL(file), 'File selected');
};

$('productCamera').onchange = () => {
  const file = $('productCamera').files[0];
  if (!file) return;
  selectedGoogleImageUrl = '';
  $('productImage').value = '';
  showSelectedProductImage(URL.createObjectURL(file), 'Photo selected');
};

$('searchGoogleImagesBtn').onclick = async () => {
  const q = $('productName').value.trim();
  if (!q) return msg('productMsg', 'Enter the product name first.');

  const btn = $('searchGoogleImagesBtn');
  btn.disabled = true;
  btn.textContent = '🔍 Searching…';
  $('googleImageSearchStatus').textContent = 'Finding recommendations…';

  try {
    const res = await window.mmApiFetch(`/search-google-images?q=${encodeURIComponent(q)}&start=0&count=4`);
    const images = res.images || [];
    renderGoogleImageResults(images);
    $('googleImageSearchStatus').textContent = images.length ? `Found ${images.length} image recommendations.` : 'No images found.';
  } catch (err) {
    $('googleImageSearchStatus').textContent = 'Search failed: ' + err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = '🔍 Search Image Recommendations';
  }
};

// AI Description Generator (Rule-based)
$('generateDescriptionBtn').onclick = () => {
  const name = $('productName').value.trim();
  if (!name) return msg('productMsg', 'Enter the product name first.');
  const cat = $('productCategory').options[$('productCategory').selectedIndex]?.text || 'Local product';
  const sub = $('subcategory').value.trim() || 'essentials';
  const price = $('price').value ? `priced affordably at ${money($('price').value)}` : 'at neighbourhood-friendly pricing';

  const desc = `Discover fresh and authentic ${name}, a premium addition to our ${cat} collection (${sub}). Sourced directly from local verified shops, this high-quality item is available for convenient Cash on Delivery across your neighbourhood. Guaranteed quality, fast local delivery, and pay-at-your-door convenience.`;
  $('productDescription').value = desc;
  msg('productMsg', 'Product description generated!', true);
};

// --- Promo Coupons Management ---
async function loadCouponsAdmin() {
  const container = $('couponsAdminList');
  if (!container) return;
  try {
    const list = await window.mmApiFetch('/coupons?all=1');
    if (!list.length) {
      container.innerHTML = '<div class="empty-state">No coupons created yet.</div>';
      return;
    }
    container.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Code</th>
              <th>Discount</th>
              <th>Min Order</th>
              <th>Description</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${list.map(c => `
              <tr>
                <td><b style="color:#0b3d91;font-size:14px;">${escapeHtml(c.code)}</b></td>
                <td>${c.discount_type === 'percent' ? `${c.discount_value}%${c.max_discount ? ` (up to ₹${c.max_discount})` : ''}` : `Flat ₹${c.discount_value}`}</td>
                <td>₹${c.min_order || 0}</td>
                <td>${escapeHtml(c.description || '')}</td>
                <td><span style="padding:3px 9px;border-radius:12px;font-size:11px;font-weight:700;background:${c.active ? '#dcfce7' : '#fee2e2'};color:${c.active ? '#15803d' : '#b91c1c'};">${c.active ? 'ACTIVE' : 'PAUSED'}</span></td>
                <td>
                  <button type="button" class="secondary small" onclick="adminToggleCoupon('${escapeHtml(c.code)}')">${c.active ? 'Pause' : 'Activate'}</button>
                  <button type="button" class="danger small" onclick="adminDeleteCoupon('${escapeHtml(c.code)}')">Delete</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  } catch (err) {
    container.innerHTML = `<p style="color:#dc2626;">Could not load coupons: ${escapeHtml(err.message)}</p>`;
  }
}

window.adminToggleCoupon = async code => {
  try {
    await window.mmApiFetch(`/coupons/${encodeURIComponent(code)}/toggle`, { method: 'PUT' });
    loadCouponsAdmin();
  } catch (err) { alert(err.message); }
};

window.adminDeleteCoupon = async code => {
  if (!confirm(`Delete coupon ${code}?`)) return;
  try {
    await window.mmApiFetch(`/coupons/${encodeURIComponent(code)}`, { method: 'DELETE' });
    loadCouponsAdmin();
  } catch (err) { alert(err.message); }
};

if ($('saveCouponAdminBtn')) {
  $('saveCouponAdminBtn').onclick = async () => {
    const code = $('couponCodeAdminInput').value.trim().toUpperCase();
    const discount_type = $('couponTypeAdminSelect').value;
    const discount_value = parseFloat($('couponValueAdminInput').value);
    const min_order = parseFloat($('couponMinOrderAdminInput').value) || 0;
    const maxVal = $('couponMaxDiscAdminInput').value.trim();
    const max_discount = maxVal ? parseFloat(maxVal) : null;
    const description = $('couponDescAdminInput').value.trim();

    if (!code || isNaN(discount_value) || discount_value <= 0) {
      return alert('Please enter a valid coupon code and positive discount value.');
    }
    try {
      await window.mmApiFetch('/coupons', {
        method: 'POST',
        body: { code, discount_type, discount_value, min_order, max_discount, description }
      });
      $('couponCodeAdminInput').value = '';
      $('couponValueAdminInput').value = '';
      $('couponDescAdminInput').value = '';
      loadCouponsAdmin();
      alert(`Coupon ${code} saved successfully!`);
    } catch (err) {
      alert(err.message);
    }
  };
}

// --- Delivery Geofence & Range Settings ---
async function loadDeliveryGeofenceSettings() {
  try {
    const s = await window.mmApiFetch('/delivery/settings');
    if ($('settingHubName')) $('settingHubName').value = s.hub_name || 'MAXMARKET Central Hub (Moodbidri, Mangaluru)';
    if ($('settingHubLat')) $('settingHubLat').value = s.hub_lat ?? 13.0692;
    if ($('settingHubLng')) $('settingHubLng').value = s.hub_lng ?? 74.9960;
    if ($('settingMaxRadius')) $('settingMaxRadius').value = s.max_radius_km ?? 25.0;
    if ($('settingRangeEnabled')) $('settingRangeEnabled').checked = !!s.range_enabled;
    const msgEl = $('geofenceSaveMsg');
    if (msgEl) msgEl.textContent = `Current: ${s.hub_name} (${s.hub_lat}, ${s.hub_lng}) · Max Radius: ${s.max_radius_km} km`;
  } catch (err) {
    console.warn('Geofence load error:', err);
  }
}

if ($('detectAdminHubBtn')) {
  $('detectAdminHubBtn').onclick = () => {
    const msgEl = $('hubDetectMsg');
    if (!navigator.geolocation) {
      if (msgEl) msgEl.textContent = 'Geolocation is not supported by your browser.';
      return;
    }
    if (msgEl) msgEl.textContent = 'Detecting current GPS coordinates…';
    navigator.geolocation.getCurrentPosition(
      pos => {
        $('settingHubLat').value = pos.coords.latitude.toFixed(6);
        $('settingHubLng').value = pos.coords.longitude.toFixed(6);
        if (msgEl) msgEl.innerHTML = `<span style="color:#16a34a;font-weight:700;">✓ Updated to current GPS (${pos.coords.latitude.toFixed(4)}, ${pos.coords.longitude.toFixed(4)})</span>`;
      },
      err => {
        if (msgEl) msgEl.innerHTML = `<span style="color:#dc2626;">GPS error: ${err.message}</span>`;
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };
}

if ($('saveDeliverySettingsBtn')) {
  $('saveDeliverySettingsBtn').onclick = async () => {
    const hubName = $('settingHubName').value.trim() || 'MAXMARKET Central Hub (Moodbidri, Mangaluru)';
    const hubLat = parseFloat($('settingHubLat').value);
    const hubLng = parseFloat($('settingHubLng').value);
    const maxRadius = parseFloat($('settingMaxRadius').value);
    const rangeEnabled = $('settingRangeEnabled').checked;

    if (isNaN(hubLat) || isNaN(hubLng)) {
      return alert('Please enter valid numerical latitude and longitude for the hub.');
    }
    if (isNaN(maxRadius) || maxRadius <= 0) {
      return alert('Please enter a valid positive delivery radius in kilometers.');
    }

    try {
      const res = await window.mmApiFetch('/delivery/settings', {
        method: 'POST',
        body: {
          hub_name: hubName,
          hub_lat: hubLat,
          hub_lng: hubLng,
          max_radius_km: maxRadius,
          range_enabled: rangeEnabled
        }
      });
      const msgEl = $('geofenceSaveMsg');
      if (msgEl) msgEl.innerHTML = `<span style="color:#16a34a;font-weight:700;">✓ ${res.message}</span>`;
      alert('Delivery geofence settings saved! Range: ' + maxRadius + ' km from ' + hubName);
    } catch (err) {
      alert('Error saving geofence: ' + err.message);
    }
  };
}

if ($('runLocationTestBtn')) {
  $('runLocationTestBtn').onclick = async () => {
    const lat = parseFloat($('testLatInput').value);
    const lng = parseFloat($('testLngInput').value);
    const resP = $('testLocationResult');
    if (isNaN(lat) || isNaN(lng)) {
      if (resP) resP.innerHTML = `<span style="color:#dc2626;">Please enter valid latitude and longitude.</span>`;
      return;
    }
    try {
      const chk = await window.mmApiFetch('/delivery/check-location', {
        method: 'POST',
        body: { latitude: lat, longitude: lng }
      });
      if (chk.allowed) {
        resP.innerHTML = `<span style="color:#16a34a;">✅ ACCEPTED: Distance is ${chk.distance_km} km (Within ${chk.max_radius_km} km of ${chk.hub_name})</span>`;
      } else {
        resP.innerHTML = `<span style="color:#dc2626;">❌ REJECTED: Distance is ${chk.distance_km} km (Exceeds maximum ${chk.max_radius_km} km of ${chk.hub_name})</span>`;
      }
    } catch (err) {
      if (resP) resP.innerHTML = `<span style="color:#dc2626;">Check failed: ${err.message}</span>`;
    }
  };
}

// Modal helpers
function openModal(contentHtml) {
  $('modalContent').innerHTML = contentHtml;
  $('modal').classList.remove('hidden');
}
window.closeModal = function () {
  $('modal').classList.add('hidden');
  $('modalContent').innerHTML = '';
};
$('modal').onclick = e => { if (e.target.id === 'modal') closeModal(); };

// Cross-tab live sync for incoming COD orders & rider job claims
if (typeof BroadcastChannel !== 'undefined') {
  const adminOrderCh = new BroadcastChannel('maxmarket-orders');
  adminOrderCh.onmessage = () => {
    if ($('appView') && !$('appView').classList.contains('hidden')) loadAll();
  };
}
window.addEventListener('storage', e => {
  if (e.key === 'mm-orders-signal' && $('appView') && !$('appView').classList.contains('hidden')) loadAll();
});
setInterval(() => {
  if ($('appView') && !$('appView').classList.contains('hidden') && !document.hidden && ['orders', 'requests', 'riderrequests', 'vendors', 'catalog'].includes(currentTab)) {
    loadAll();
  }
}, 8000);
window.addEventListener('hashchange', () => {
  if ($('appView') && !$('appView').classList.contains('hidden')) {
    const t = resolveTabFromHash();
    if (t) window.switchTab(t);
  }
});

// --- Admin UPI Payment Verification & Vendor Settlements ---
async function loadAdminPayments() {
  const body = $('paymentsBody');
  if (!body || isVendorView) return;
  try {
    const [cfg, list] = await Promise.all([
      window.mmApiFetch('/admin/upi-settings').catch(() => null),
      window.mmApiFetch(`/admin/payments?status=${encodeURIComponent($('paymentStatusFilter')?.value || 'all')}`)
    ]);
    if (cfg) {
      if ($('adminMarketplaceUpiInput')) $('adminMarketplaceUpiInput').value = cfg.upi_id || '';
      if ($('adminMarketplaceUpiNameInput')) $('adminMarketplaceUpiNameInput').value = cfg.payee_name || '';
    }
    const items = list || [];
    if ($('tabPaymentsBadge')) {
      const pendingCnt = items.filter(p => p.status === 'pending_verification').length;
      if (($('paymentStatusFilter')?.value || 'all') === 'all' || pendingCnt > 0) {
        $('tabPaymentsBadge').textContent = pendingCnt;
      }
    }
    if (!items.length) {
      body.innerHTML = '<div class="empty-state">No UPI payments match this filter.</div>';
      return;
    }
    body.innerHTML = items.map(p => {
      const statusColor = p.status === 'verified' ? '#166534' : (p.status === 'rejected' ? '#b91c1c' : (p.status === 'pending_verification' ? '#b45309' : '#475569'));
      const statusBg = p.status === 'verified' ? '#dcfce7' : (p.status === 'rejected' ? '#fee2e2' : (p.status === 'pending_verification' ? '#fef3c7' : '#f1f5f9'));
      const vos = p.vendor_orders || [];
      const canReview = p.status !== 'verified';
      return `
        <div class="admin-order-card" style="margin-bottom:14px;">
          <div class="row" style="margin-bottom:8px;">
            <div>
              <h3 style="margin:0;">Order: ${escapeHtml(p.order_id)} <span style="font-size:12px;color:#64748b;">(${escapeHtml(p.id)})</span></h3>
              <span class="muted" style="font-size:12px;">Submitted: ${p.submitted_at ? escapeHtml(p.submitted_at) : 'Not yet submitted'}</span>
            </div>
            <span style="background:${statusBg};color:${statusColor};padding:4px 10px;border-radius:999px;font-size:12px;font-weight:800;text-transform:uppercase;">
              ${escapeHtml((p.status || '').replace(/_/g, ' '))}
            </span>
          </div>

          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;background:#f8fafc;padding:12px;border-radius:8px;font-size:13px;margin-bottom:10px;">
            <div>
              <b>Customer:</b> ${escapeHtml(p.customer_name || '—')}<br>
              <b>Email:</b> ${escapeHtml(p.customer_email || '—')}<br>
              <b>Phone:</b> ${escapeHtml(p.customer_phone || '—')}
            </div>
            <div>
              <b>Total Amount:</b> <span style="font-size:16px;font-weight:800;color:#0b3d91;">${money(p.amount)}</span><br>
              <b>UTR / Ref:</b> <b>${escapeHtml(p.utr_number || 'Not submitted yet')}</b><br>
              <b>Receiving UPI:</b> ${escapeHtml(p.upi_id || '—')}
            </div>
            <div>
              <b>Payment Screenshot:</b><br>
              ${p.screenshot_url
                ? `<a href="${escapeAttr(p.screenshot_url)}" target="_blank" rel="noopener"><img src="${escapeAttr(p.screenshot_url)}" alt="Payment screenshot" style="max-height:90px;border-radius:6px;border:1px solid #cbd5e1;margin-top:4px;"></a>`
                : '<span class="muted">No screenshot uploaded yet</span>'}
            </div>
          </div>

          <div style="background:#fff;border:1px solid #edf2f7;border-radius:8px;padding:8px 12px;margin-bottom:10px;font-size:12px;">
            <b>Vendor-wise Order Breakdown (${vos.length} vendor${vos.length === 1 ? '' : 's'}):</b>
            ${vos.map(vo => `
              <div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px dashed #f1f5f9;">
                <span>🏪 <b>${escapeHtml(vo.vendor_name || 'Vendor')}</b> (${escapeHtml(vo.id)}) · Release: <b>${escapeHtml(vo.release_status)}</b></span>
                <b>${money(vo.net_payable_amount ?? vo.subtotal_amount)}</b>
              </div>
            `).join('') || '<div class="muted">No vendor sub-orders</div>'}
          </div>

          ${p.rejection_reason ? `<div style="background:#fef2f2;color:#b91c1c;padding:8px 10px;border-radius:6px;font-size:12px;margin-bottom:8px;"><b>Rejection Reason:</b> ${escapeHtml(p.rejection_reason)}</div>` : ''}

          ${canReview ? `
            <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;">
              <button type="button" class="danger" onclick="rejectAdminPayment('${escapeAttr(p.id)}')">✕ Reject Proof</button>
              <button type="button" style="background:#16a34a;" onclick="verifyAdminPayment('${escapeAttr(p.id)}')">✓ Verify Credited &amp; Release Vendor Orders</button>
            </div>
          ` : `<div style="font-size:12px;color:#166534;text-align:right;font-weight:700;">✅ Verified by ${escapeHtml(p.verified_by || 'Admin')} at ${escapeHtml(p.verified_at || '')}</div>`}
        </div>
      `;
    }).join('');
  } catch (err) {
    body.innerHTML = `<div class="empty-state">Could not load payments: ${escapeHtml(err.message)}</div>`;
  }
}

window.verifyAdminPayment = async id => {
  if (!confirm('Have you verified the actual credited amount in your UPI/bank statement? Approving will immediately release vendor sub-orders.')) return;
  try {
    const res = await window.mmApiFetch(`/admin/payments/${encodeURIComponent(id)}/verify`, { method: 'POST' });
    alert(res.message || 'Payment verified and vendor orders released!');
    await loadAll();
  } catch (err) {
    alert('Verification failed: ' + err.message);
  }
};

window.rejectAdminPayment = async id => {
  const reason = prompt('Enter rejection reason for the customer (e.g. UTR not found in bank statement):');
  if (!reason || !reason.trim()) return;
  try {
    const res = await window.mmApiFetch(`/admin/payments/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      body: { rejection_reason: reason.trim() }
    });
    alert(res.message || 'Payment rejected. Vendor orders remain unreleased.');
    await loadAll();
  } catch (err) {
    alert('Rejection failed: ' + err.message);
  }
};

$('paymentStatusFilter')?.addEventListener('change', loadAdminPayments);
$('refreshPaymentsBtn')?.addEventListener('click', loadAdminPayments);
$('saveMarketplaceUpiBtn')?.addEventListener('click', async () => {
  const upi_id = ($('adminMarketplaceUpiInput')?.value || '').trim();
  const payee_name = ($('adminMarketplaceUpiNameInput')?.value || '').trim() || 'MAXMARKET Marketplace';
  try {
    await window.mmApiFetch('/admin/upi-settings', {
      method: 'PUT',
      body: { upi_id, payee_name }
    });
    msg('marketplaceUpiMsg', 'Receiving UPI saved!', true);
  } catch (err) {
    msg('marketplaceUpiMsg', err.message);
  }
});

async function loadAdminSettlements() {
  const sumBody = $('settlementsSummaryBody');
  const histBody = $('settlementsHistoryBody');
  if (!sumBody || !histBody || isVendorView) return;
  try {
    const data = await window.mmApiFetch('/admin/settlements');
    const summary = data.vendor_summary || [];
    const settlements = data.settlements || [];

    sumBody.innerHTML = summary.length ? `
      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;font-size:13px;">
          <thead>
            <tr style="background:#f8fafc;border-bottom:1px solid #e2e8f0;text-align:left;">
              <th style="padding:10px;">Vendor</th>
              <th style="padding:10px;">Shop UPI ID</th>
              <th style="padding:10px;">Accumulated Pending</th>
              <th style="padding:10px;">Paid Total</th>
              <th style="padding:10px;">Payout QR &amp; Action</th>
            </tr>
          </thead>
          <tbody>
            ${summary.map(v => `
              <tr style="border-bottom:1px solid #f1f5f9;">
                <td style="padding:10px;"><b>${escapeHtml(v.vendor_name)}</b></td>
                <td style="padding:10px;"><code>${escapeHtml(v.upi_id || '—')}</code></td>
                <td style="padding:10px;color:#b45309;font-weight:700;">${money(v.pending_amount)} (${v.pending_count} order${v.pending_count === 1 ? '' : 's'})</td>
                <td style="padding:10px;color:#166534;font-weight:700;">${money(v.paid_amount)} (${v.paid_count})</td>
                <td style="padding:10px;">
                  ${v.pending_amount > 0 ? `
                    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                      <button type="button" onclick="openVendorPayoutQrModal('${escapeAttr(v.vendor_id)}', '${escapeAttr(v.vendor_name)}', '${escapeAttr(v.upi_id || '')}', ${Number(v.pending_amount || 0)}, ${Number(v.pending_count || 0)}, '${escapeAttr(v.payout_qr_url || '')}', '${escapeAttr(v.payout_upi_link || '')}')" style="background:#0b3d91;margin:0;padding:6px 10px;font-size:11px;">📱 Total QR (${money(v.pending_amount)})</button>
                    </div>
                  ` : `
                    <span style="padding:3px 9px;border-radius:999px;font-size:11px;font-weight:700;background:#dcfce7;color:#166534;">Settled</span>
                  `}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    ` : '<div class="empty-state">No verified vendor settlements yet. Verify a UPI payment first.</div>';

    histBody.innerHTML = settlements.length ? settlements.map(s => `
      <div class="admin-order-card" style="margin-bottom:10px;">
        <div class="row">
          <div>
            <b>${escapeHtml(s.vendor_name)}</b> · <span class="muted">${escapeHtml(s.id)}</span>
            <div style="font-size:12px;color:#475569;margin-top:2px;">
              Main Order: <b>${escapeHtml(s.main_order_id)}</b> · Sub-order: ${escapeHtml(s.vendor_order_id)} · Shop UPI: <code>${escapeHtml(s.vendor_upi_id || '—')}</code>
            </div>
          </div>
          <div style="text-align:right;">
            <div style="font-size:16px;font-weight:800;color:#0b3d91;">${money(s.amount)}</div>
            <span style="padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;background:${s.status === 'Paid' ? '#dcfce7' : '#fef3c7'};color:${s.status === 'Paid' ? '#166534' : '#b45309'};">
              ${escapeHtml(s.status)}
            </span>
          </div>
        </div>
        ${s.status === 'Paid' ? `
          <div style="font-size:12px;color:#166534;margin-top:6px;">
            ✅ Paid via ${escapeHtml(s.payout_method || 'UPI/Bank')} · Ref: <b>${escapeHtml(s.payout_reference || '—')}</b> (${escapeHtml(s.paid_at || '')})
          </div>
        ` : `
          <div style="display:flex;gap:8px;align-items:center;justify-content:flex-end;margin-top:8px;flex-wrap:wrap;">
            <input id="payoutRef_${escapeAttr(s.id)}" placeholder="Bank / UPI Transaction Reference *" style="max-width:260px;margin:0;padding:7px 10px;font-size:12px;">
            <button type="button" onclick="markSettlementPaid('${escapeAttr(s.id)}')" style="background:#16a34a;margin:0;padding:8px 14px;font-size:12px;">✓ Mark as Paid</button>
          </div>
        `}
      </div>
    `).join('') : '<div class="empty-state">No settlement records yet.</div>';
  } catch (err) {
    sumBody.innerHTML = `<div class="empty-state">Could not load settlements: ${escapeHtml(err.message)}</div>`;
    histBody.innerHTML = '';
  }
}

window.openVendorPayoutQrModal = (vendorId, vendorName, upiId, totalAmt, count, qrUrl, upiLink) => {
  openModal(`
    <h2>Pay Vendor Total Settlement</h2>
    <p class="muted" style="margin-top:0;">Accumulated payout across <b>${count}</b> verified order(s) for <b>${escapeHtml(vendorName)}</b>.</p>
    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:16px;text-align:center;margin:12px 0;">
      <div style="font-size:24px;font-weight:800;color:#166534;">${money(totalAmt)}</div>
      <div style="font-size:13px;color:#334155;margin:4px 0 10px 0;">Shop UPI ID: <code>${escapeHtml(upiId)}</code></div>
      <img src="${escapeAttr(qrUrl)}" alt="Vendor Total Settlement QR" style="width:210px;height:210px;border-radius:10px;border:1px solid #cbd5e1;background:#fff;padding:6px;display:inline-block;">
      <div style="margin-top:10px;">
        <a href="${escapeAttr(upiLink)}" class="button" style="display:inline-block;background:#0b3d91;color:#fff;padding:8px 14px;border-radius:8px;text-decoration:none;font-size:12px;font-weight:700;">📱 Open UPI App to Pay ${money(totalAmt)}</a>
      </div>
    </div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:12px;">
      <input id="vendorTotalPayoutRef" placeholder="Enter Bank / UPI Transaction Reference *" style="flex:1;min-width:200px;margin:0;">
      <button type="button" onclick="markVendorAllPaid('${escapeAttr(vendorId)}')" style="background:#16a34a;margin:0;">✓ Mark All ${count} Order(s) Paid</button>
    </div>
  `);
};

window.markVendorAllPaid = async vendorId => {
  const payout_reference = ($('vendorTotalPayoutRef')?.value || '').trim();
  if (!payout_reference || payout_reference.length < 4) {
    return alert('Please enter the actual bank/UPI transaction reference after transferring the total payout.');
  }
  try {
    const res = await window.mmApiFetch(`/admin/settlements/vendor/${encodeURIComponent(vendorId)}/mark-paid`, {
      method: 'POST',
      body: { payout_reference }
    });
    closeModal();
    alert(res.message || 'All pending settlements marked as Paid!');
    await loadAdminSettlements();
  } catch (err) {
    alert('Failed to mark Paid: ' + err.message);
  }
};

window.markSettlementPaid = async id => {
  const refInput = $(`payoutRef_${id}`);
  const payout_reference = (refInput?.value || '').trim();
  if (!payout_reference || payout_reference.length < 4) {
    return alert('Please enter the actual bank/UPI transaction reference after transferring the payout.');
  }
  try {
    const res = await window.mmApiFetch(`/admin/settlements/${encodeURIComponent(id)}/mark-paid`, {
      method: 'POST',
      body: { payout_reference }
    });
    alert(res.message || 'Settlement marked as Paid!');
    await loadAdminSettlements();
  } catch (err) {
    alert('Failed to mark Paid: ' + err.message);
  }
};

$('refreshSettlementsBtn')?.addEventListener('click', loadAdminSettlements);

function renderVendorMySettlements(list) {
  const box = $('vendorMySettlementsBox');
  if (!box || !isVendorView) return;
  const rows = list || [];
  const pendingAmt = rows.filter(s => s.status !== 'Paid').reduce((sum, s) => sum + Number(s.amount || 0), 0);
  const paidAmt = rows.filter(s => s.status === 'Paid').reduce((sum, s) => sum + Number(s.amount || 0), 0);
  box.innerHTML = `
    <h3 style="margin:0 0 8px 0;">💰 My Shop Settlements</h3>
    <p class="muted" style="margin:0 0 10px 0;">Pending Payout: <b>${money(pendingAmt)}</b> · Paid Total: <b style="color:#166534;">${money(paidAmt)}</b></p>
    ${rows.length ? rows.map(s => `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border:1px solid var(--line);border-radius:8px;margin-bottom:6px;font-size:12px;">
        <div>
          <b>Order ${escapeHtml(s.main_order_id)}</b> · ${escapeHtml(s.vendor_order_id)}
          ${s.payout_reference ? `<div style="color:#166534;">Ref: <b>${escapeHtml(s.payout_reference)}</b></div>` : ''}
        </div>
        <div style="text-align:right;">
          <b>${money(s.amount)}</b><br>
          <span style="color:${s.status === 'Paid' ? '#166534' : '#b45309'};font-weight:700;">${escapeHtml(s.status)}</span>
        </div>
      </div>
    `).join('') : '<p class="muted">No settlements recorded yet.</p>'}
  `;
}

const adminNotifController = window.MMNotifications?.mount({
  container: '#adminNotifMount',
  portal: () => (isVendorView ? 'vendor' : 'admin'),
  label: 'Alerts',
  getToken: () => window.mmGetIdToken ? window.mmGetIdToken() : window.sessionStorage.getItem('mm_admin_token'),
  onSelect: notif => {
    const link = String(notif.link || '');
    if (link.includes('#payments') && !isVendorView) window.switchTab?.('payments');
    else if (link.includes('#settlements') && !isVendorView) window.switchTab?.('settlements');
    else if (link.includes('#vendor-requests') && !isVendorView) window.switchTab?.('requests');
    else if (link.includes('#rider-requests') && !isVendorView) window.switchTab?.('riderrequests');
    else if (link.includes('#orders') || notif.order_id) window.switchTab?.('orders');
    loadAll();
  }
});

// Run
init();
