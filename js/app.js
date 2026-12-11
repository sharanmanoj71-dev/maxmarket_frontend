let categories = [], vendors = [], products = [], vendorRequests = [], riderRequests = [], orders = [], qrSubmissions = [], paymentSubmissions = [], user = null;
let currentVendorShop = null;
let isVendorView = false;
let selectedGoogleImageUrl = '';
let googleImageStart = 0;
let googlePendingImages = [];
let currentTab = 'catalog';

function paymentBadgeClass(status) {
  const s = String(status || '').toUpperCase();
  if (s.includes('PAID')) return 'pay-paid';
  if (s.includes('PENDING VERIFICATION')) return 'pay-pending';
  if (s.includes('REJECTED') || s.includes('CANCELLED')) return 'pay-rejected';
  return 'pay-awaiting';
}

async function fetchProtectedImageUrl(url) {
  if (!url) return '';
  const token = await window.mmGetIdToken();
  const baseOrigin = (window.MAXMARKET_API_URL || 'http://localhost:5000/api').replace(/\/api\/?$/, '');
  const fullUrl = url.startsWith('http') ? url : (baseOrigin + url);
  const res = await fetch(fullUrl, {
    headers: token ? { Authorization: 'Bearer ' + token } : {}
  });
  if (!res.ok) throw new Error('Unable to load protected image (' + res.status + ')');
  const blob = await res.blob();
  return URL.createObjectURL(blob);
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
    $('catalogSub').textContent = `Manage products from ${currentVendorShop.name} available for COD & Online UPI.`;
    $('ordersHeading').textContent = 'My Customer Orders';
    $('ordersSub').textContent = `COD and Online UPI orders placed for ${currentVendorShop.name}. Accept incoming UPI payment requests before processing.`;

    tabVendors?.classList.add('hidden');
    tabRequests?.classList.add('hidden');
    tabCategories?.classList.add('hidden');
    $('tabRiderrequestsBtn')?.classList.add('hidden');
    $('tabQrapprovalBtn')?.classList.add('hidden');
    $('tabPaymentsBtn')?.classList.remove('hidden');
    if ($('tabPaymentsLabel')) $('tabPaymentsLabel').textContent = '💳 Payment Requests';
    if ($('paymentsHeading')) $('paymentsHeading').textContent = 'Customer UPI Payment Requests';
    if ($('paymentsSub')) $('paymentsSub').textContent = `Verify incoming UPI UTR numbers and screenshots for ${currentVendorShop.name}, then accept or reject each payment request.`;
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
    $('myShopDescInput').value = currentVendorShop.description || '';
    renderVendorUpiSettings();
  } else {
    // PLATFORM ADMINISTRATOR VIEW
    portalTitle.textContent = 'Max Market';
    portalSub.textContent = 'Admin Control Center · Catalog, Vendors, Payments & Orders';
    rolePill.textContent = '⚙️ Administrator';
    rolePill.style.background = '#e0f2fe';
    rolePill.style.color = '#0369a1';

    $('catalogHeading').textContent = 'Product Catalog';
    $('catalogSub').textContent = 'Manage marketplace products available for Cash on Delivery & UPI.';
    $('ordersHeading').textContent = 'Marketplace Orders (COD & UPI)';
    $('ordersSub').textContent = 'Track Cash on Delivery and verified Online UPI orders.';

    tabVendors?.classList.remove('hidden');
    tabRequests?.classList.remove('hidden');
    tabCategories?.classList.remove('hidden');
    $('tabRiderrequestsBtn')?.classList.remove('hidden');
    $('tabQrapprovalBtn')?.classList.remove('hidden');
    $('tabPaymentsBtn')?.classList.remove('hidden');
    if ($('tabPaymentsLabel')) $('tabPaymentsLabel').textContent = '💳 Online Payment Verification';
    if ($('paymentsHeading')) $('paymentsHeading').textContent = 'Online Payment Verification';
    if ($('paymentsSub')) $('paymentsSub').textContent = 'Independently verify UTR / Transaction IDs against your bank or UPI records before confirming payment.';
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

$('demoAdminBtn').onclick = async () => {
  try {
    msg('authMsg', 'Signing in as Administrator…');
    const res = await window.mmApiFetch('/auth/login-admin', {
      method: 'POST',
      body: { demo_mode: true }
    });
    window.sessionStorage.setItem('mm_admin_token', res.token);
    window.sessionStorage.setItem('mm_user_role', 'admin');
    await acceptSession({
      uid: res.user.uid,
      email: res.user.email,
      displayName: res.user.full_name,
      getIdToken: async () => res.token
    }, res.token);
  } catch (e) {
    msg('authMsg', e.message);
  }
};

$('demoVendorBtn').onclick = async () => {
  try {
    msg('authMsg', 'Signing in as Approved Vendor…');
    const res = await window.mmApiFetch('/auth/login-vendor', {
      method: 'POST',
      body: {}
    });
    window.sessionStorage.setItem('mm_admin_token', res.token);
    window.sessionStorage.setItem('mm_user_role', 'vendor');
    await acceptSession({
      uid: res.user.uid,
      email: res.user.email,
      displayName: res.user.full_name,
      getIdToken: async () => res.token
    }, res.token);
  } catch (e) {
    msg('authMsg', e.message);
  }
};

$('logoutBtn').onclick = async () => {
  window.sessionStorage.removeItem('mm_admin_token');
  window.sessionStorage.removeItem('mm_user_role');
  user = null;
  currentVendorShop = null;
  if ($('myShopUpiIdInput')) $('myShopUpiIdInput').value = '';
  if ($('myShopQrInput')) $('myShopQrInput').value = '';
  if ($('myShopQrMsg')) $('myShopQrMsg').textContent = '';
  if ($('myShopQrPreviewWrap')) $('myShopQrPreviewWrap').classList.add('hidden');
  if (window.mmFirebaseAuth?.currentUser) {
    await window.mmFirebaseAuth.signOut().catch(() => {});
  }
  setAuthView(false);
};

window.mmFirebaseAuth?.onAuthStateChanged(async firebaseUser => {
  if (firebaseUser) {
    await acceptSession(firebaseUser);
  } else if (!window.sessionStorage.getItem('mm_admin_token')) {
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
      const [myShopData, catsRes, vendorPays] = await Promise.all([
        window.mmApiFetch('/vendor/my-shop'),
        window.mmApiFetch('/categories').catch(() => []),
        window.mmApiFetch('/vendor/payments').catch(() => [])
      ]);
      currentVendorShop = myShopData.vendor || currentVendorShop;
      products = myShopData.products || [];
      orders = myShopData.orders || [];
      categories = catsRes || [];
      paymentSubmissions = vendorPays || [];

      const pendingPays = paymentSubmissions.filter(x => x.payment_status === 'PENDING VERIFICATION').length;
      $('vendorProductCount').textContent = products.length;
      $('vendorOrderCount').textContent = orders.length;
      const totalVolume = orders.reduce((sum, o) => sum + (o.vendor_subtotal || o.total_amount || 0), 0);
      $('vendorTotalEarnings').textContent = money(totalVolume);
      $('tabOrderBadge').textContent = orders.filter(x => x.order_status === 'Pending').length;
      if ($('tabPaymentBadge')) $('tabPaymentBadge').textContent = pendingPays;

      renderSelects();
      renderProducts();
      renderOrders();
      renderPaymentVerifications();
      renderVendorUpiSettings();
    } else {
      const [c, v, p, r, o, rr, qrs, pays] = await Promise.all([
        window.mmApiFetch('/categories').catch(() => []),
        window.mmApiFetch('/vendors').catch(() => []),
        window.mmApiFetch('/products').catch(() => []),
        window.mmApiFetch('/vendor-requests').catch(() => []),
        window.mmApiFetch('/orders').catch(() => []),
        window.mmApiFetch('/delivery-partner/requests').catch(() => []),
        window.mmApiFetch('/admin/upi-qrs').catch(() => []),
        window.mmApiFetch('/admin/payments').catch(() => [])
      ]);

      categories = c || [];
      vendors = v || [];
      products = p || [];
      vendorRequests = r || [];
      orders = o || [];
      riderRequests = rr || [];
      qrSubmissions = qrs || [];
      paymentSubmissions = pays || [];

      const pendingRequests = vendorRequests.filter(x => x.status === 'pending').length;
      const pendingRiderReqs = riderRequests.filter(x => x.status === 'pending').length;
      const pendingOrders = orders.filter(x => x.order_status === 'Pending').length;
      const pendingQrs = qrSubmissions.filter(x => x.qr_approval_status === 'pending').length;
      const pendingPayments = paymentSubmissions.filter(x => x.payment_status === 'PENDING VERIFICATION').length;

      $('productCount').textContent = products.length;
      $('vendorCount').textContent = vendors.length;
      $('categoryCount').textContent = categories.length;
      $('pendingRequestCount').textContent = pendingRequests;
      $('orderCount').textContent = orders.length;

      $('tabReqBadge').textContent = pendingRequests;
      if ($('tabRiderReqBadge')) $('tabRiderReqBadge').textContent = pendingRiderReqs;
      $('tabOrderBadge').textContent = pendingOrders;
      if ($('tabQrBadge')) $('tabQrBadge').textContent = pendingQrs;
      if ($('tabPaymentBadge')) $('tabPaymentBadge').textContent = pendingPayments;

      renderSelects();
      renderProducts();
      renderVendors();
      renderVendorRequests();
      renderRiderRequests();
      renderOrders();
      renderQrApprovals();
      renderPaymentVerifications();
      renderCategoriesList();
    }
    adminNotifController?.refresh();
  } catch (err) {
    console.error('loadAll error:', err);
    msg('productMsg', err.message);
  }
}

// --- Tab Switching ---
window.switchTab = function (tab) {
  currentTab = tab;
  ['catalog', 'vendors', 'requests', 'riderrequests', 'orders', 'qrapproval', 'payments', 'myshop', 'categories', 'coupons', 'geofence', 'ai'].forEach(t => {
    const btn = $(`tab${t.charAt(0).toUpperCase() + t.slice(1)}Btn`);
    const sec = $(`${t}Section`);
    if (btn) btn.classList.toggle('active', t === tab);
    if (sec) sec.classList.toggle('hidden', t !== tab);
  });

  if (tab === 'ai') {
    loadAiSettings();
  } else if (tab === 'geofence') {
    loadDeliveryGeofenceSettings();
  } else if (tab === 'coupons') {
    loadCouponsAdmin();
  } else if (tab === 'qrapproval') {
    renderQrApprovals();
  } else if (tab === 'payments') {
    renderPaymentVerifications();
  }

  $('vendorFormPage').classList.add('hidden');
  $('productFormPage').classList.add('hidden');
};

function showPage(page) {
  ['catalogSection', 'vendorsSection', 'requestsSection', 'riderrequestsSection', 'ordersSection', 'qrapprovalSection', 'paymentsSection', 'myshopSection', 'categoriesSection', 'couponsSection', 'geofenceSection', 'aiSection', 'vendorFormPage', 'productFormPage'].forEach(id => {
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

    const isUpi = o.payment_method === 'Online Payment (UPI)';
    const upiPaid = !isUpi || (o.payment_status === 'Paid' && Boolean(o.payment_verified));
    const txLine = o.latest_payment?.transaction_id
      ? `<span class="muted" style="font-size:12px;margin-left:8px;">UTR: <b>${escapeHtml(o.latest_payment.transaction_id)}</b></span>`
      : '';

    return `
      <div class="admin-order-card">
        <div class="row" style="margin-bottom:8px;">
          <div>
            <h3 style="margin:0 0 2px 0;">${escapeHtml(o.id)}</h3>
            <span class="muted" style="font-size:12px;">Placed on: ${new Date(o.created_at).toLocaleString()}</span>
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            ${o.order_status === 'Pending' && upiPaid ? `
              <button type="button" onclick="updateOrderStatus('${o.id}', 'Confirmed')" style="background:#16a34a;color:#fff;border:0;border-radius:6px;padding:6px 12px;font-size:12px;font-weight:700;cursor:pointer;margin:0;">
                ✅ Confirm &amp; Notify Riders
              </button>
            ` : ''}
            <label style="font-size:12px;font-weight:700;">Status:</label>
            <select class="order-status-select" onchange="updateOrderStatus('${o.id}', this.value)">
              <option value="Pending" ${o.order_status === 'Pending' ? 'selected' : ''}>Pending</option>
              <option value="Confirmed" ${o.order_status === 'Confirmed' ? 'selected' : ''} ${!upiPaid ? 'disabled' : ''}>Confirmed</option>
              <option value="Packed" ${o.order_status === 'Packed' ? 'selected' : ''} ${!upiPaid ? 'disabled' : ''}>Packed</option>
              <option value="Ready for Pickup" ${o.order_status === 'Ready for Pickup' ? 'selected' : ''} ${!upiPaid ? 'disabled' : ''}>Ready for Pickup</option>
              ${o.order_status === 'Assigned' ? '<option value="Assigned" selected disabled>Assigned to Rider</option>' : ''}
              <option value="Out for Delivery" ${o.order_status === 'Out for Delivery' ? 'selected' : ''} ${!upiPaid ? 'disabled' : ''}>Out for Delivery</option>
              <option value="Delivered" ${o.order_status === 'Delivered' ? 'selected' : ''} ${!upiPaid ? 'disabled' : ''}>${isUpi ? 'Delivered' : 'Delivered (Cash Collected)'}</option>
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
            <span style="font-size:12px;font-weight:700;color:#0f172a;">${isUpi ? '📲 Online Payment (UPI)' : '💵 Cash on Delivery (COD)'}</span>
            <span class="pay-badge ${paymentBadgeClass(o.payment_status)}" style="margin-left:6px;">${escapeHtml(o.payment_status || 'Pending')}</span>
            ${txLine}
            ${isUpi && !upiPaid ? `
              <div class="muted" style="font-size:11px;margin-top:4px;">
                ${o.latest_payment?.payment_status === 'PENDING VERIFICATION'
                  ? 'Customer submitted UPI proof — verify and accept payment before processing this order.'
                  : 'Awaiting valid UPI payment proof & verification before processing this order.'}
              </div>
              ${o.latest_payment?.payment_status === 'PENDING VERIFICATION' ? `
                <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
                  ${o.latest_payment.screenshot_url ? `<button type="button" class="secondary small" style="margin:0;" onclick="viewPaymentScreenshot('${escapeAttr(o.latest_payment.screenshot_url)}', '${escapeAttr(o.id)}', '${escapeAttr(o.latest_payment.transaction_id)}', '${escapeAttr(o.latest_payment.id)}', '${escapeAttr(o.latest_payment.payment_status)}')">🖼️ View Screenshot</button>` : ''}
                  <button type="button" class="btn-approve" style="padding:5px 10px;font-size:12px;margin:0;" onclick="confirmUpiPayment('${escapeAttr(o.latest_payment.id)}')">✓ Accept Payment</button>
                  <button type="button" class="btn-reject" style="padding:5px 10px;font-size:12px;margin:0;" onclick="rejectUpiPayment('${escapeAttr(o.latest_payment.id)}')">✕ Reject</button>
                </div>
              ` : ''}
            ` : ''}
          </div>
          <span style="font-size:16px;font-weight:800;color:#0b3d91;">${isUpi ? 'Order Total' : 'Total to Collect'}: ${money(o.vendor_subtotal || o.total_amount)}</span>
        </div>
      </div>
    `;
  }).join('');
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
      description: $('vendorDescription').value.trim(),
      logo_url: logo_url || 'https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=400&q=80',
      status: 'active'
    };

    try {
      await window.mmApiFetch('/vendors', { method: 'POST', body: payload });
      msg('vendorMsg', 'Vendor saved.', true);
      ['vendorName', 'ownerName', 'vendorPhone', 'vendorEmail', 'vendorAddress', 'vendorCity', 'vendorDescription', 'vendorImage'].forEach(id => $(id).value = '');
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

// AI Settings Management
async function loadAiSettings() {
  try {
    const res = await window.mmApiFetch('/ai/settings');
    const statusMsg = $('geminiKeyStatusMsg');
    const input = $('geminiApiKeyInput');
    const visionBadge = $('aiVisionStatusBadge');
    if (res.gemini_configured) {
      if (statusMsg) statusMsg.innerHTML = `<span style="color:#166534;font-weight:700;">✓ Active: Gemini 3.8 Flash configured (${escapeHtml(res.masked_key)})</span>`;
      if (visionBadge) visionBadge.textContent = '● Active (Gemini Multimodal)';
    } else {
      if (statusMsg) statusMsg.innerHTML = `<span style="color:#0369a1;font-weight:600;">ℹ Built-in Smart Local AI active. Optional: enter Gemini API Key to enable cloud LLM.</span>`;
      if (visionBadge) visionBadge.textContent = '● Active (Local Vision)';
    }
  } catch (err) {
    console.warn('AI Settings load note:', err);
  }
}

$('saveGeminiKeyBtn').onclick = async () => {
  const key = $('geminiApiKeyInput').value.trim();
  if (!key) return alert('Please enter a Gemini API Key to save.');
  try {
    await window.mmApiFetch('/ai/settings', {
      method: 'POST',
      body: { gemini_api_key: key }
    });
    $('geminiApiKeyInput').value = '';
    loadAiSettings();
    alert('Gemini API key saved! Multimodal Gemini Flash features activated.');
  } catch (err) {
    alert(err.message);
  }
};

$('clearGeminiKeyBtn').onclick = async () => {
  if (!confirm('Clear Gemini API key and revert to built-in local AI engine?')) return;
  try {
    await window.mmApiFetch('/ai/settings', {
      method: 'POST',
      body: { gemini_api_key: '' }
    });
    loadAiSettings();
    alert('Gemini key removed. Reverted to built-in local AI engine.');
  } catch (err) {
    alert(err.message);
  }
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

// --- Vendor UPI Payment Settings ---
function renderVendorUpiSettings() {
  if (!currentVendorShop) return;
  const upiInput = $('myShopUpiIdInput');
  if (upiInput) upiInput.value = currentVendorShop.upi_id || '';

  const status = (currentVendorShop.qr_approval_status || 'none').toLowerCase();
  const badge = $('myShopQrStatusBadge');
  if (badge) {
    const labelMap = {
      none: 'Not Uploaded',
      pending: 'Pending Admin Approval',
      approved: 'Approved (Live)',
      rejected: 'Rejected'
    };
    const clsMap = {
      none: 'pay-awaiting',
      pending: 'pay-pending',
      approved: 'pay-paid',
      rejected: 'pay-rejected'
    };
    badge.textContent = labelMap[status] || status;
    badge.className = 'pay-badge ' + (clsMap[status] || 'pay-awaiting');
  }

  const rejBox = $('myShopQrRejectionReason');
  if (rejBox) {
    if (status === 'rejected' && currentVendorShop.qr_rejection_reason) {
      rejBox.textContent = 'Rejection reason: ' + currentVendorShop.qr_rejection_reason + ' — Please upload a new QR code.';
      rejBox.classList.remove('hidden');
    } else {
      rejBox.classList.add('hidden');
      rejBox.textContent = '';
    }
  }

  const wrap = $('myShopQrPreviewWrap');
  const img = $('myShopQrPreviewImg');
  if (wrap && img) {
    if (currentVendorShop.upi_qr_url) {
      wrap.classList.remove('hidden');
      fetchProtectedImageUrl(currentVendorShop.upi_qr_url)
        .then(blobUrl => { img.src = blobUrl; })
        .catch(() => { img.removeAttribute('src'); });
    } else {
      wrap.classList.add('hidden');
    }
  }
}

if ($('uploadUpiQrBtn')) {
  $('uploadUpiQrBtn').onclick = async () => {
    const file = $('myShopQrInput')?.files[0];
    const upiId = ($('myShopUpiIdInput')?.value || '').trim();
    if (!file) return msg('myShopQrMsg', 'Please select a PNG, JPG, or JPEG QR image.');
    const ext = file.name.split('.').pop().toLowerCase();
    if (!['png', 'jpg', 'jpeg'].includes(ext)) {
      return msg('myShopQrMsg', 'Unsupported format. Please upload PNG, JPG, or JPEG.');
    }
    if (file.size > 5 * 1024 * 1024) {
      return msg('myShopQrMsg', 'QR image must be under 5 MB.');
    }

    const fd = new FormData();
    fd.append('qr_image', file);
    if (upiId) fd.append('upi_id', upiId);

    try {
      msg('myShopQrMsg', 'Uploading QR code and sending to Admin for approval…', true);
      const res = await window.mmApiFetch('/vendor/upi-qr', { method: 'POST', body: fd });
      currentVendorShop = res.vendor || currentVendorShop;
      $('myShopQrInput').value = '';
      renderVendorUpiSettings();
      msg('myShopQrMsg', res.message || 'UPI QR submitted for Admin approval!', true);
    } catch (err) {
      msg('myShopQrMsg', err.message);
    }
  };
}

// --- Admin: Vendor QR Approval ---
function hydrateProtectedImages(container) {
  if (!container) return;
  container.querySelectorAll('img[data-protected-src]').forEach(img => {
    const url = img.dataset.protectedSrc;
    if (!url) return;
    fetchProtectedImageUrl(url)
      .then(blobUrl => { img.src = blobUrl; })
      .catch(() => { img.alt = 'Preview unavailable'; });
  });
}

window.renderQrApprovals = function () {
  const container = $('qrApprovalBody');
  if (!container) return;
  const filter = $('qrApprovalFilter')?.value || '';
  const list = qrSubmissions.filter(q => !filter || q.qr_approval_status === filter);
  if (!list.length) {
    container.innerHTML = '<div class="empty-state">No vendor QR submissions match this filter.</div>';
    return;
  }

  container.innerHTML = list.map(v => {
    const status = (v.qr_approval_status || 'pending').toLowerCase();
    const cls = status === 'approved' ? 'pay-paid' : status === 'rejected' ? 'pay-rejected' : 'pay-pending';
    return `
      <div class="request-card">
        <div class="req-header">
          <div>
            <h3 style="margin:0;">${escapeHtml(v.name)}</h3>
            <span class="muted" style="font-size:12px;">Owner: ${escapeHtml(v.owner_name || 'N/A')} · Submitted: ${v.qr_submitted_at ? new Date(v.qr_submitted_at).toLocaleString() : 'N/A'}</span>
          </div>
          <span class="pay-badge ${cls}">${escapeHtml(status)}</span>
        </div>
        <div class="row" style="align-items:flex-start;margin:10px 0;">
          <div>
            ${v.upi_qr_url ? `<img class="qr-thumb" data-protected-src="${escapeAttr(v.upi_qr_url)}" alt="QR for ${escapeAttr(v.name)}">` : '<div class="muted">No QR image</div>'}
          </div>
          <div style="flex:1;font-size:13px;">
            <p style="margin:4px 0;"><b>Shop Name:</b> ${escapeHtml(v.name)}</p>
            <p style="margin:4px 0;"><b>Vendor Name:</b> ${escapeHtml(v.owner_name || 'N/A')}</p>
            <p style="margin:4px 0;"><b>UPI ID:</b> ${escapeHtml(v.upi_id || 'Not provided (static QR)')}</p>
            <p style="margin:4px 0;"><b>Email / Phone:</b> ${escapeHtml(v.email || '')} · ${escapeHtml(v.phone || '')}</p>
            ${v.qr_rejection_reason ? `<p style="margin:6px 0;color:#b91c1c;"><b>Rejection Reason:</b> ${escapeHtml(v.qr_rejection_reason)}</p>` : ''}
          </div>
        </div>
        ${status === 'pending' ? `
          <div class="req-actions">
            <button class="btn-reject" onclick="rejectVendorQr('${v.id}')">Reject</button>
            <button class="btn-approve" onclick="approveVendorQr('${v.id}')">Approve QR</button>
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
  hydrateProtectedImages(container);
};

window.approveVendorQr = async function (vendorId) {
  if (!confirm('Approve this vendor UPI QR code and make it available at customer checkout?')) return;
  try {
    const res = await window.mmApiFetch(`/admin/upi-qrs/${vendorId}/approve`, { method: 'POST', body: {} });
    alert(res.message);
    await loadAll();
  } catch (err) {
    alert('Approval failed: ' + err.message);
  }
};

window.rejectVendorQr = async function (vendorId) {
  const reason = prompt('Enter reason for rejecting this UPI QR code:');
  if (!reason || !reason.trim()) return;
  try {
    const res = await window.mmApiFetch(`/admin/upi-qrs/${vendorId}/reject`, {
      method: 'POST',
      body: { rejection_reason: reason.trim() }
    });
    alert(res.message);
    await loadAll();
  } catch (err) {
    alert('Rejection failed: ' + err.message);
  }
};

// --- Admin: Online Payment Verification ---
window.renderPaymentVerifications = function () {
  const container = $('paymentsVerifyBody');
  if (!container) return;
  const filter = $('paymentStatusFilter')?.value || '';
  const list = paymentSubmissions.filter(p => !filter || p.payment_status === filter);
  if (!list.length) {
    container.innerHTML = '<div class="empty-state">No UPI payment submissions match this filter.</div>';
    return;
  }

  container.innerHTML = list.map(p => `
    <div class="request-card">
      <div class="req-header">
        <div>
          <h3 style="margin:0;">Order ${escapeHtml(p.order_id)} · ${money(p.amount)}</h3>
          <span class="muted" style="font-size:12px;">Submitted: ${p.submitted_at ? new Date(p.submitted_at).toLocaleString() : 'N/A'}</span>
        </div>
        <span class="pay-badge ${paymentBadgeClass(p.payment_status)}">${escapeHtml(p.payment_status)}</span>
      </div>
      <div class="req-details">
        <div><b>Customer:</b> ${escapeHtml(p.customer_name)}<br><small class="muted">${escapeHtml(p.customer_phone || '')} · ${escapeHtml(p.customer_email || '')}</small></div>
        <div><b>Shop:</b> ${escapeHtml(p.vendor_name || 'Local Shop')}<br><small class="muted">Order Status: ${escapeHtml(p.order_status)}</small></div>
        <div><b>Transaction ID / UTR:</b><br><code style="font-size:13px;font-weight:800;color:#0b3d91;">${escapeHtml(p.transaction_id)}</code></div>
        ${p.delivery_address ? `<div><b>Delivery Address:</b><br><small class="muted">${escapeHtml(p.delivery_address)}</small></div>` : ''}
      </div>
      ${p.rejection_reason ? `<p style="color:#b91c1c;font-size:12px;margin:6px 0;"><b>Rejection Reason:</b> ${escapeHtml(p.rejection_reason)}</p>` : ''}
      ${p.verified_at ? `<p class="muted" style="font-size:11px;margin:4px 0;">Verified by ${escapeHtml(p.verified_by || 'admin')} on ${new Date(p.verified_at).toLocaleString()}</p>` : ''}
      <div class="req-actions" style="flex-wrap:wrap;">
        <button class="secondary" style="margin:0;" onclick="viewPaymentScreenshot('${escapeAttr(p.screenshot_url)}', '${escapeAttr(p.order_id)}', '${escapeAttr(p.transaction_id)}', '${escapeAttr(p.id)}', '${escapeAttr(p.payment_status)}')">🖼️ View Screenshot</button>
        ${p.payment_status === 'PENDING VERIFICATION' ? `
          <button class="btn-reject" onclick="rejectUpiPayment('${p.id}')">Reject Payment</button>
          <button class="btn-approve" onclick="confirmUpiPayment('${p.id}')">${isVendorView ? 'Accept Payment (PAID)' : 'Confirm Payment (PAID)'}</button>
        ` : ''}
      </div>
    </div>
  `).join('');
};

window.viewPaymentScreenshot = async function (url, orderId, txId, paymentId = '', paymentStatus = '') {
  try {
    const canVerify = paymentId && paymentStatus === 'PENDING VERIFICATION';
    openModal(`
      <h2>Payment Proof — ${escapeHtml(orderId)}</h2>
      <p class="muted">Transaction ID / UTR: <b>${escapeHtml(txId)}</b></p>
      <div id="screenshotPreviewBody" style="text-align:center;padding:16px;">Loading protected screenshot…</div>
      ${canVerify ? `
        <div class="req-actions" style="margin-top:12px;justify-content:flex-end;">
          <button class="btn-reject" onclick="rejectUpiPayment('${escapeAttr(paymentId)}', true)">Reject Payment</button>
          <button class="btn-approve" onclick="confirmUpiPayment('${escapeAttr(paymentId)}', true)">${isVendorView ? 'Accept Payment (PAID)' : 'Confirm Payment (PAID)'}</button>
        </div>
      ` : ''}
    `);
    const blobUrl = await fetchProtectedImageUrl(url);
    const holder = $('screenshotPreviewBody');
    if (holder) {
      holder.innerHTML = `<img src="${blobUrl}" class="preview-img" alt="Payment Screenshot">`;
    }
  } catch (err) {
    const holder = $('screenshotPreviewBody');
    if (holder) holder.innerHTML = `<p class="error">${escapeHtml(err.message)}</p>`;
  }
};

window.confirmUpiPayment = async function (paymentId, fromModal = false) {
  const promptText = isVendorView
    ? 'Confirm that you have received this UPI payment in your shop bank/UPI app?'
    : 'Confirm that you have independently verified this UPI transaction in your bank/UPI statement?';
  if (!confirm(promptText)) return;
  try {
    const endpoint = isVendorView ? `/vendor/payments/${paymentId}/confirm` : `/admin/payments/${paymentId}/confirm`;
    const res = await window.mmApiFetch(endpoint, { method: 'POST', body: {} });
    if (fromModal) closeModal();
    alert(res.message);
    await loadAll();
  } catch (err) {
    alert('Confirmation failed: ' + err.message);
  }
};

window.rejectUpiPayment = async function (paymentId, fromModal = false) {
  const reason = prompt('Enter reason for rejecting this payment proof:');
  if (!reason || !reason.trim()) return;
  try {
    const endpoint = isVendorView ? `/vendor/payments/${paymentId}/reject` : `/admin/payments/${paymentId}/reject`;
    const res = await window.mmApiFetch(endpoint, {
      method: 'POST',
      body: { rejection_reason: reason.trim() }
    });
    if (fromModal) closeModal();
    alert(res.message);
    await loadAll();
  } catch (err) {
    alert('Rejection failed: ' + err.message);
  }
};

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
  if ($('appView') && !$('appView').classList.contains('hidden') && currentTab === 'orders' && !document.hidden) {
    loadAll();
  }
}, 8000);

const adminNotifController = window.MMNotifications?.mount({
  container: '#adminNotifMount',
  portal: () => (isVendorView ? 'vendor' : 'admin'),
  label: 'Alerts',
  getToken: () => window.mmGetIdToken ? window.mmGetIdToken() : window.sessionStorage.getItem('mm_admin_token'),
  onSelect: notif => {
    const link = String(notif.link || '');
    if (link.includes('#vendor-requests') && !isVendorView) window.switchTab?.('requests');
    else if (link.includes('#rider-requests') && !isVendorView) window.switchTab?.('riderrequests');
    else if (link.includes('#upi-qrs')) window.switchTab?.(isVendorView ? 'myshop' : 'qrapproval');
    else if (link.includes('#upi-payments')) window.switchTab?.('payments');
    else if (link.includes('#orders') || notif.order_id) window.switchTab?.('orders');
    loadAll();
  }
});

// Run
init();
