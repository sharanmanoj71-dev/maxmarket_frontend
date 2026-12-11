(() => {
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];

  const toast = message => {
    const t = $('#toast');
    if (!t) return;
    t.textContent = message;
    t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('show'), 3500);
  };

  const openModal = id => { const el = $(id); if (el && typeof el.showModal === 'function') el.showModal(); };
  const closeModal = id => { const el = $(id); if (el && typeof el.close === 'function') el.close(); };

  let firebaseUser = null;
  let currentUserProfile = null;
  let vendorStatusData = null;
  let riderStatusData = null;
  let area = localStorage.getItem('mm-area') || 'Moodbidri, Mangaluru';
  let liked = JSON.parse(localStorage.getItem('mm-wishlist') || '[]').map(String);
  let cart = JSON.parse(localStorage.getItem('mm-cart') || '[]');
  let comparedIds = JSON.parse(localStorage.getItem('mm-compared') || '[]').map(String);
  let appliedCoupon = null; // { code, discount_amount, message }
  let savedLocation = { latitude: null, longitude: null, source: null };
  let products = [], categories = [], activeCategory = 'All', query = '';

  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
  const escapeAttr = escapeHtml;

  const money = n => new Intl.NumberFormat('en-IN', {
    style: 'currency', currency: 'INR', maximumFractionDigits: 2
  }).format(Number(n || 0));

  // --- Cart Management ---
  function updateCartUI() {
    const totalCount = cart.reduce((sum, item) => sum + (item.quantity || 1), 0);
    const badge = $('#cartBadge');
    if (badge) badge.textContent = totalCount;
    localStorage.setItem('mm-cart', JSON.stringify(cart));
  }

  function addToCart(product, quantity = 1, showToast = true) {
    const avail = Number(product.stock_quantity ?? 99);
    if (product.status === 'out_of_stock' || avail <= 0) {
      toast(`Sorry, "${product.name}" is currently out of stock.`);
      return false;
    }
    const existing = cart.find(item => String(item.id) === String(product.id));
    if (existing) {
      const nextQty = (existing.quantity || 1) + quantity;
      if (nextQty > avail) {
        existing.quantity = avail;
        updateCartUI();
        toast(`Only ${avail} unit(s) of "${product.name}" available in stock.`);
        return true;
      }
      existing.quantity = nextQty;
    } else {
      cart.push({
        id: product.id,
        name: product.name,
        price: Number(product.price || 0),
        unit: product.unit || 'piece',
        image_url: product.image_url || '',
        vendor_name: product.vendors?.name || product.vendor_name || 'Local Shop',
        quantity: Math.min(quantity, avail)
      });
    }
    updateCartUI();
    if (showToast) toast(`Added "${product.name}" to cart (Cash on Delivery)`);
    return true;
  }

  function showCheckoutError(msg) {
    const box = $('#checkoutErrorBox');
    if (!box) return;
    if (!msg) {
      box.textContent = '';
      box.classList.add('hidden');
      return;
    }
    box.textContent = '⚠️ ' + msg;
    box.classList.remove('hidden');
  }

  async function verifyCheckoutGpsUi(lat, lng) {
    const st = $('#checkoutGpsStatus');
    const clearBtn = $('#checkoutClearGpsBtn');
    if (isNaN(lat) || isNaN(lng)) {
      if (st) st.textContent = '';
      if (clearBtn) clearBtn.classList.add('hidden');
      return;
    }
    if (clearBtn) clearBtn.classList.remove('hidden');
    if (st) st.textContent = 'Checking Moodbidri / Mangaluru delivery zone…';
    try {
      const chk = await window.mmApiFetch('/delivery/check-location', {
        method: 'POST',
        body: { latitude: lat, longitude: lng }
      });
      if (chk.allowed) {
        if (st) st.innerHTML = `<span style="color:#16a34a;font-weight:700;">✅ In Delivery Range (${chk.distance_km} km from ${escapeHtml(chk.hub_name)})</span>`;
      } else {
        if (st) st.innerHTML = `<span style="color:#dc2626;font-weight:700;">❌ Out of Range (${chk.distance_km} km away, Max: ${chk.max_radius_km} km). Orders outside range are rejected unless cleared or updated.</span>`;
      }
    } catch {}
  }

  function renderCartModal() {
    const container = $('#cartItemsContainer');
    if (!container) return;
    showCheckoutError('');

    // Drop stale cart entries if catalog is already loaded
    if (products.length && cart.length) {
      const validIds = new Set(products.map(p => String(p.id)));
      const cleaned = cart.filter(item => validIds.has(String(item.id)));
      if (cleaned.length !== cart.length) {
        cart = cleaned;
        updateCartUI();
      }
    }

    if (!cart.length) {
      container.innerHTML = `
        <div style="padding:28px 16px;text-align:center;color:var(--muted);">
          <div style="font-size:32px;margin-bottom:6px;">🛒</div>
          <p style="margin:0;font-size:13px;">Your cart is empty.</p>
          <small>Explore products and order with Cash on Delivery.</small>
        </div>
      `;
      $('#cartSubtotalText').textContent = money(0);
      $('#cartDiscountRow')?.classList.add('hidden');
      $('#cartGrandTotalText').textContent = money(0);
      $('#placeOrderBtn').disabled = true;
      $('#upiCheckoutPreview')?.classList.add('hidden');
      if (typeof refreshCheckoutPaymentMethodUI === 'function') {
        refreshCheckoutPaymentMethodUI();
      }
      return;
    }

    $('#placeOrderBtn').disabled = false;
    let subtotal = 0;

    container.innerHTML = cart.map((item, idx) => {
      const lineTotal = item.price * (item.quantity || 1);
      subtotal += lineTotal;
      return `
        <div class="cart-item">
          <img class="cart-item-img" src="${escapeHtml(item.image_url || 'assets/hero-poster.svg')}" alt="${escapeHtml(item.name)}">
          <div class="cart-item-info">
            <div class="cart-item-title">${escapeHtml(item.name)}</div>
            <div class="cart-item-sub">${escapeHtml(item.vendor_name)} · ${money(item.price)}/${escapeHtml(item.unit)}</div>
          </div>
          <div class="cart-item-qty">
            <button type="button" class="qty-btn" data-qty-dec="${idx}">−</button>
            <span class="qty-num">${item.quantity || 1}</span>
            <button type="button" class="qty-btn" data-qty-inc="${idx}">+</button>
          </div>
          <button type="button" class="cart-item-remove" data-cart-remove="${idx}" title="Remove item">×</button>
        </div>
      `;
    }).join('');

    $('#cartSubtotalText').textContent = money(subtotal);
    const disc = appliedCoupon ? Math.min(Number(appliedCoupon.discount_amount || 0), subtotal) : 0;
    if (appliedCoupon && disc > 0) {
      $('#cartDiscountRow')?.classList.remove('hidden');
      if ($('#appliedCouponBadge')) $('#appliedCouponBadge').textContent = appliedCoupon.code;
      if ($('#cartDiscountText')) $('#cartDiscountText').textContent = '-' + money(disc);
    } else {
      $('#cartDiscountRow')?.classList.add('hidden');
    }
    $('#cartGrandTotalText').textContent = money(Math.max(0, subtotal - disc));

    container.querySelectorAll('[data-qty-dec]').forEach(btn => {
      btn.onclick = () => {
        const i = Number(btn.dataset.qtyDec);
        if (cart[i].quantity > 1) {
          cart[i].quantity--;
        } else {
          cart.splice(i, 1);
        }
        updateCartUI();
        revalidateCartCoupon();
        renderCartModal();
      };
    });

    container.querySelectorAll('[data-qty-inc]').forEach(btn => {
      btn.onclick = () => {
        const i = Number(btn.dataset.qtyInc);
        cart[i].quantity = (cart[i].quantity || 1) + 1;
        updateCartUI();
        revalidateCartCoupon();
        renderCartModal();
      };
    });

    container.querySelectorAll('[data-cart-remove]').forEach(btn => {
      btn.onclick = () => {
        const i = Number(btn.dataset.cartRemove);
        cart.splice(i, 1);
        updateCartUI();
        revalidateCartCoupon();
        renderCartModal();
      };
    });

    const profileEmail = currentUserProfile?.email || firebaseUser?.email || '';
    if (profileEmail && $('#codCustomerEmail') && !$('#codCustomerEmail').value) {
      $('#codCustomerEmail').value = profileEmail;
    }
    if (currentUserProfile) {
      if (!$('#codCustomerName').value) $('#codCustomerName').value = currentUserProfile.full_name || '';
      if (!$('#codCustomerPhone').value) $('#codCustomerPhone').value = currentUserProfile.phone || '';
      if (!$('#codCustomerAddress').value && currentUserProfile.address) $('#codCustomerAddress').value = currentUserProfile.address;
      if (!$('#codCustomerArea').value) $('#codCustomerArea').value = currentUserProfile.area || area;
      if (!$('#codCustomerCity').value && currentUserProfile.city) $('#codCustomerCity').value = currentUserProfile.city;
      if ($('#checkoutLatInput') && !$('#checkoutLatInput').value && currentUserProfile.latitude != null) {
        $('#checkoutLatInput').value = currentUserProfile.latitude;
        $('#checkoutLngInput').value = currentUserProfile.longitude;
      }
    } else {
      const lastPhone = localStorage.getItem('mm-last-phone');
      if (lastPhone && $('#codCustomerPhone') && !$('#codCustomerPhone').value) {
        $('#codCustomerPhone').value = lastPhone;
      }
    }

    const activeLat = parseFloat($('#checkoutLatInput')?.value || savedLocation.latitude);
    const activeLng = parseFloat($('#checkoutLngInput')?.value || savedLocation.longitude);
    if (!isNaN(activeLat) && !isNaN(activeLng)) {
      if ($('#checkoutLatInput') && !$('#checkoutLatInput').value) $('#checkoutLatInput').value = activeLat;
      if ($('#checkoutLngInput') && !$('#checkoutLngInput').value) $('#checkoutLngInput').value = activeLng;
      verifyCheckoutGpsUi(activeLat, activeLng);
    } else {
      if ($('#checkoutGpsStatus')) $('#checkoutGpsStatus').textContent = 'Delivering in Moodbidri & Mangaluru (25 km COD zone). Optional: verify exact GPS.';
      $('#checkoutClearGpsBtn')?.classList.add('hidden');
    }

    const placeBtn = $('#placeOrderBtn');
    if (!firebaseUser) {
      showCheckoutError('Please sign in to your account to place a Cash on Delivery order.');
      if (placeBtn) placeBtn.innerHTML = 'Sign In to Place COD Order <span>→</span>';
    } else if (placeBtn) {
      placeBtn.innerHTML = 'Confirm Order — Pay Cash on Delivery <span>→</span>';
    }
    if (typeof refreshCheckoutPaymentMethodUI === 'function') {
      refreshCheckoutPaymentMethodUI();
    }
  }

  async function loadAvailableCouponChips() {
    const wrap = $('#availableCouponChips');
    if (!wrap) return;
    try {
      const list = await window.mmApiFetch('/coupons');
      wrap.innerHTML = (list || []).map(c => `
        <button type="button" class="coupon-chip" data-chip-code="${escapeHtml(c.code)}" title="${escapeHtml(c.description || '')}">
          🏷️ ${escapeHtml(c.code)} (${c.discount_type === 'percent' ? c.discount_value + '% OFF' : '₹' + c.discount_value + ' OFF'})
        </button>
      `).join('');
      wrap.querySelectorAll('[data-chip-code]').forEach(btn => {
        btn.onclick = () => {
          if ($('#couponCodeInput')) $('#couponCodeInput').value = btn.dataset.chipCode;
          applyPromoCoupon(btn.dataset.chipCode);
        };
      });
    } catch {}
  }

  async function revalidateCartCoupon() {
    if (!appliedCoupon || !cart.length) {
      appliedCoupon = null;
      return;
    }
    const subtotal = cart.reduce((sum, item) => sum + item.price * (item.quantity || 1), 0);
    try {
      const res = await window.mmApiFetch('/coupons/validate', {
        method: 'POST',
        body: { code: appliedCoupon.code, subtotal }
      });
      appliedCoupon = res;
      if ($('#couponStatusMsg')) {
        $('#couponStatusMsg').style.color = '#16a34a';
        $('#couponStatusMsg').textContent = '✅ ' + res.message;
      }
    } catch (err) {
      appliedCoupon = null;
      if ($('#couponStatusMsg')) {
        $('#couponStatusMsg').style.color = '#dc2626';
        $('#couponStatusMsg').textContent = '⚠️ ' + err.message;
      }
    }
  }

  async function applyPromoCoupon(codeInput) {
    const code = (codeInput || $('#couponCodeInput')?.value || '').trim().toUpperCase();
    const statusEl = $('#couponStatusMsg');
    if (!code) {
      appliedCoupon = null;
      if (statusEl) statusEl.textContent = '';
      renderCartModal();
      return;
    }
    const subtotal = cart.reduce((sum, item) => sum + item.price * (item.quantity || 1), 0);
    if (!subtotal) {
      if (statusEl) { statusEl.style.color = '#dc2626'; statusEl.textContent = 'Add items to cart first.'; }
      return;
    }
    try {
      const res = await window.mmApiFetch('/coupons/validate', {
        method: 'POST',
        body: { code, subtotal }
      });
      appliedCoupon = res;
      if (statusEl) {
        statusEl.style.color = '#16a34a';
        statusEl.textContent = '✅ ' + res.message;
      }
      toast(res.message);
      renderCartModal();
    } catch (err) {
      appliedCoupon = null;
      if (statusEl) {
        statusEl.style.color = '#dc2626';
        statusEl.textContent = '❌ ' + err.message;
      }
      renderCartModal();
    }
  }

  // --- Rider Status & Delivery Portal Integration (Mirrors Vendor Flow) ---
  async function checkRiderStatus() {
    const email = currentUserProfile?.email || firebaseUser?.email || localStorage.getItem('mm-rider-email') || '';
    if (!email) return;
    try {
      const res = await window.mmApiFetch(`/delivery-partner/request/status?email=${encodeURIComponent(email)}`);
      riderStatusData = res;
      updateRiderUI();
    } catch (err) {
      console.warn('Rider status check:', err.message);
    }
  }

  function updateRiderUI() {
    const isApproved = (currentUserProfile?.role === 'delivery_partner' || riderStatusData?.status === 'approved');
    const isPending = (!isApproved && riderStatusData?.status === 'pending');
    const isRejected = (!isApproved && riderStatusData?.status === 'rejected');

    const reqBtn = $('#riderRequestBtn');
    const openBtn = $('#openRiderPortalBtn');
    const eyebrow = $('#riderCtaEyebrow');
    const heading = $('#riderCtaHeading');
    const sub = $('#riderCtaSub');

    if (isApproved) {
      const riderName = riderStatusData?.partner?.full_name || currentUserProfile?.full_name || 'Delivery Partner';
      if (eyebrow) eyebrow.textContent = 'RIDER ACCESS GRANTED!';
      if (heading) heading.innerHTML = `Welcome, <em>${escapeHtml(riderName)}</em>`;
      if (sub) sub.innerHTML = `Your Delivery Partner account is approved for Moodbidri &amp; Mangaluru. Open the Rider Portal to claim <b>Cash on Delivery</b> jobs.`;
      if (reqBtn) reqBtn.classList.add('hidden');
      if (openBtn) {
        openBtn.classList.remove('hidden');
        openBtn.onclick = () => { location.href = '/delivery.html'; };
      }
    } else if (isPending) {
      if (eyebrow) eyebrow.textContent = 'RIDER APPLICATION UNDER REVIEW';
      if (heading) heading.textContent = 'Your Delivery Partner request is pending.';
      if (sub) sub.textContent = 'Admin is reviewing your vehicle and license details. Once approved, you can sign in to the Rider Portal.';
      if (reqBtn) {
        reqBtn.textContent = '⏳ Pending Admin Approval';
        reqBtn.disabled = true;
      }
      if (openBtn) openBtn.classList.add('hidden');
    } else if (isRejected) {
      if (eyebrow) eyebrow.textContent = 'RIDER APPLICATION STATUS';
      if (heading) heading.textContent = 'Your previous rider request was declined.';
      if (sub) sub.textContent = 'You can update your details and submit a new Delivery Partner access request.';
      if (reqBtn) {
        reqBtn.disabled = false;
        reqBtn.innerHTML = 'Re-submit Rider Request <span>→</span>';
        reqBtn.classList.remove('hidden');
      }
      if (openBtn) openBtn.classList.add('hidden');
    }
  }

  // --- Vendor Status & Store Dashboard Integration ---
  async function checkVendorStatus() {
    let email = currentUserProfile?.email || firebaseUser?.email || localStorage.getItem('mm-vendor-email') || '';
    if (!email && !firebaseUser) return;

    try {
      const qs = email ? `?email=${encodeURIComponent(email)}` : '';
      const res = await window.mmApiFetch(`/vendor-requests/status${qs}`);
      if ((!res?.has_shop || res.status !== 'approved') && firebaseUser) {
        const myShop = await window.mmApiFetch('/vendor/my-shop').catch(() => null);
        if (myShop?.has_shop && myShop.vendor) {
          vendorStatusData = {
            has_request: true,
            has_shop: true,
            status: 'approved',
            shop_name: myShop.vendor.name,
            vendor: myShop.vendor
          };
          if (currentUserProfile && currentUserProfile.role !== 'admin') {
            currentUserProfile.role = 'vendor';
            currentUserProfile.has_approved_shop = true;
            currentUserProfile.vendor = myShop.vendor;
          }
          updateProfileHeader();
          return;
        }
      }
      vendorStatusData = res;
      if (res?.has_shop && res.vendor && currentUserProfile && currentUserProfile.role !== 'admin') {
        currentUserProfile.role = 'vendor';
        currentUserProfile.has_approved_shop = true;
        currentUserProfile.vendor = res.vendor;
      }
      updateVendorUI();
      if ($('#roleLabel') && firebaseUser) {
        const isVen = (currentUserProfile?.role === 'vendor' || currentUserProfile?.has_approved_shop || res?.status === 'approved');
        const isAdm = (currentUserProfile?.role === 'admin' || firebaseUser.email === 'vsssteam05@gmail.com');
        $('#roleLabel').textContent = isAdm ? 'Admin' : (isVen ? 'Vendor' : 'Customer');
      }
      if ($('#profileRoleBadge') && firebaseUser && (res?.status === 'approved' || currentUserProfile?.role === 'vendor')) {
        if (currentUserProfile?.role !== 'admin') $('#profileRoleBadge').textContent = 'VENDOR';
      }
    } catch (err) {
      console.warn('Vendor status check:', err.message);
    }
  }

  function updateVendorUI() {
    const isVendor = (currentUserProfile?.role === 'vendor' || currentUserProfile?.has_approved_shop || vendorStatusData?.status === 'approved');
    const isPending = (!isVendor && vendorStatusData?.status === 'pending');
    const isAdmin = (currentUserProfile?.role === 'admin' || firebaseUser?.email === 'vsssteam05@gmail.com');

    const shopName = currentUserProfile?.vendor?.name || vendorStatusData?.shop_name || 'My Local Shop';

    // Top Storefront Banner when approved as Vendor
    const liveBanner = $('#vendorLiveBanner');
    if (liveBanner) {
      if (isVendor) {
        liveBanner.classList.remove('hidden');
        liveBanner.style.display = 'flex';
        if ($('#vendorLiveBannerName')) $('#vendorLiveBannerName').textContent = shopName;
        if ($('#vendorLiveBannerBtn')) $('#vendorLiveBannerBtn').onclick = () => location.href = 'admin.html';
      } else {
        liveBanner.classList.add('hidden');
        liveBanner.style.display = 'none';
      }
    }

    // Top navigation My Store pill
    const myStoreNav = $('#myStoreNav');
    if (myStoreNav) {
      if (isVendor) {
        myStoreNav.classList.remove('hidden');
        myStoreNav.querySelector('span').textContent = 'My Store (' + shopName + ')';
        myStoreNav.onclick = () => location.href = 'admin.html';
      } else if (isAdmin) {
        myStoreNav.classList.remove('hidden');
        myStoreNav.querySelector('span').textContent = 'Admin Portal';
        myStoreNav.onclick = () => location.href = 'admin.html';
      } else {
        myStoreNav.classList.add('hidden');
      }
    }

    // Bottom CTA section
    const reqBtn = $('#vendorRequestBtn');
    const openBtn = $('#openStoreBtn');
    const eyebrow = $('#vendorCtaEyebrow');
    const heading = $('#vendorCtaHeading');
    const sub = $('#vendorCtaSub');

    if (isVendor) {
      if (eyebrow) eyebrow.textContent = 'YOUR STORE IS LIVE!';
      if (heading) heading.innerHTML = `Welcome back, <em>${escapeHtml(shopName)}</em>`;
      if (sub) sub.innerHTML = `Your shop is enabled on MAXMARKET. Access your Store Dashboard to manage products, adjust stock, and fulfill <b>Cash on Delivery</b> orders.`;
      if (reqBtn) reqBtn.classList.add('hidden');
      if (openBtn) {
        openBtn.classList.remove('hidden');
        openBtn.onclick = () => location.href = 'admin.html';
      }
    } else if (isPending) {
      if (eyebrow) eyebrow.textContent = 'SHOP REQUEST UNDER REVIEW';
      if (heading) heading.innerHTML = `Your shop application is being reviewed`;
      if (sub) sub.innerHTML = `Your request for <b>${escapeHtml(shopName)}</b> has been received. Once the administrator approves it, your <b>Open Store</b> dashboard will unlock here immediately.`;
      if (reqBtn) {
        reqBtn.classList.remove('hidden');
        reqBtn.textContent = '⏳ Shop Request Pending Approval';
        reqBtn.disabled = true;
      }
      if (openBtn) openBtn.classList.add('hidden');
    } else if (isAdmin) {
      if (eyebrow) eyebrow.textContent = 'MARKETPLACE ADMINISTRATOR';
      if (heading) heading.innerHTML = `Administrator Control Center`;
      if (sub) sub.innerHTML = `Review incoming vendor shop requests, manage product catalog, and monitor customer Cash on Delivery orders.`;
      if (reqBtn) reqBtn.classList.add('hidden');
      if (openBtn) {
        openBtn.classList.remove('hidden');
        openBtn.innerHTML = '⚙️ Open Admin Control Center <span>→</span>';
        openBtn.onclick = () => location.href = 'admin.html';
      }
    } else {
      if (eyebrow) eyebrow.textContent = 'HAVE A SHOP OF YOUR OWN?';
      if (heading) heading.innerHTML = 'Enable your shop on MAXMARKET.';
      if (sub) sub.innerHTML = 'Bring your products to neighbourhood customers. Submit a vendor request and start receiving <b>Cash on Delivery</b> orders once approved by admin.';
      if (reqBtn) {
        reqBtn.classList.remove('hidden');
        reqBtn.innerHTML = 'Request to enable shop <span>→</span>';
        reqBtn.disabled = false;
      }
      if (openBtn) openBtn.classList.add('hidden');
    }

    // Profile Dialog Badges
    const profileShopBadge = $('#vendorShopProfileBadge');
    const profilePendingBadge = $('#vendorPendingProfileBadge');
    const profileOpenBtn = $('#profileOpenStoreBtn');
    if (profileShopBadge) profileShopBadge.classList.toggle('hidden', !isVendor);
    if (profilePendingBadge) profilePendingBadge.classList.toggle('hidden', !isPending);
    if (profileOpenBtn) {
      profileOpenBtn.classList.toggle('hidden', !isVendor);
      profileOpenBtn.onclick = () => location.href = 'admin.html';
    }
  }

  // --- Auth & Profile ---
  const updateProfileHeader = () => {
    let roleText = 'Sign in';
    if (firebaseUser) {
      if (currentUserProfile?.role === 'admin' || firebaseUser.email === 'vsssteam05@gmail.com') roleText = 'Admin';
      else if (currentUserProfile?.role === 'vendor' || currentUserProfile?.has_approved_shop) roleText = 'Vendor';
      else roleText = 'Customer';
    }
    $('#roleLabel').textContent = roleText;
    $('#pickupText').textContent = area;
    updateVendorUI();
  };

  function authMessage(message, isError = false) {
    const el = $('#customerAuthMsg');
    if (!el) return;
    el.textContent = message;
    el.style.color = isError ? '#b42318' : '';
  }

  async function checkProfileGeofence(lat, lng) {
    const banner = $('#customerDeliveryZoneBanner');
    if (!banner) return;
    if (lat == null || lng == null || isNaN(lat) || isNaN(lng)) {
      banner.innerHTML = 'Enter or detect GPS coordinates to verify delivery range.';
      banner.className = '';
      return;
    }
    try {
      const chk = await window.mmApiFetch('/delivery/check-location', {
        method: 'POST',
        body: { latitude: lat, longitude: lng }
      });
      if (chk.allowed) {
        banner.innerHTML = `✅ In Delivery Zone: ${chk.distance_km} km from ${escapeHtml(chk.hub_name)} (Limit: ${chk.max_radius_km} km)`;
        banner.className = 'geofence-status-banner geofence-in-range';
      } else {
        banner.innerHTML = `❌ Out of Delivery Zone: ${chk.distance_km} km away (Max: ${chk.max_radius_km} km from ${escapeHtml(chk.hub_name)}). Out-of-range saves are rejected.`;
        banner.className = 'geofence-status-banner geofence-out-range';
      }
    } catch {}
  }

  let verifiedOtpState = null;

  function normalizePhoneClient(raw) {
    if (!raw) return null;
    const cleaned = String(raw).trim().replace(/[^\d+]/g, '');
    if (!cleaned) return null;
    if (cleaned.startsWith('+')) {
      const digits = cleaned.slice(1);
      return /^\d{10,15}$/.test(digits) ? ('+' + digits) : null;
    }
    if (/^\d{10}$/.test(cleaned)) return '+91' + cleaned;
    if (/^\d{11,15}$/.test(cleaned)) return '+' + cleaned;
    return null;
  }

  function createOtpController(cfg) {
    let cooldownTimer = null;
    let pendingAction = null;

    const el = key => $(cfg[key]);

    function reset() {
      if (verifiedOtpState && verifiedOtpState.mode === cfg.mode) {
        verifiedOtpState = null;
      }
      pendingAction = null;
      clearInterval(cooldownTimer);
      cooldownTimer = null;
      const sendBtn = el('sendBtn');
      if (sendBtn) {
        sendBtn.disabled = false;
        sendBtn.textContent = 'Send OTP';
      }
      const verifyBtn = el('verifyBtn');
      if (verifyBtn) verifyBtn.textContent = 'Verify OTP';
      el('otpBox')?.classList.add('hidden');
      el('verifiedBadge')?.classList.add('hidden');
      if (el('codeInput')) el('codeInput').value = '';
    }

    function startCooldown(seconds = 15) {
      const sendBtn = el('sendBtn');
      if (!sendBtn) return;
      clearInterval(cooldownTimer);
      let remaining = Math.max(1, Number(seconds) || 15);
      sendBtn.disabled = true;
      sendBtn.textContent = `Resend (${remaining}s)`;
      cooldownTimer = setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          clearInterval(cooldownTimer);
          cooldownTimer = null;
          sendBtn.disabled = false;
          sendBtn.textContent = 'Resend OTP';
        } else {
          sendBtn.textContent = `Resend (${remaining}s)`;
        }
      }, 1000);
    }

    async function requestOtp(autoAction = null) {
      const email = (el('emailInput')?.value || '').trim().toLowerCase();
      const normPhone = normalizePhoneClient(el('phoneInput')?.value || '');
      const password = el('passwordInput')?.value || '';

      if (!email || !email.includes('@')) {
        authMessage('Please enter a valid email address.', true);
        return false;
      }
      if (autoAction && (!password || password.length < 6)) {
        authMessage('Password must be at least 6 characters.', true);
        return false;
      }
      if (!normPhone) {
        authMessage('Please enter a valid 10-digit or E.164 phone number (e.g. +91 98765 43210).', true);
        return false;
      }

      try {
        authMessage('Sending 6-digit OTP to ' + email + '…');
        const res = await window.mmApiFetch('/auth/request-otp', {
          method: 'POST',
          body: { email, phone: normPhone, purpose: cfg.mode }
        });
        verifiedOtpState = null;
        pendingAction = autoAction;
        el('verifiedBadge')?.classList.add('hidden');
        el('otpBox')?.classList.remove('hidden');
        if (el('phoneLabel')) el('phoneLabel').textContent = res.phone || normPhone;
        if (el('verifyBtn')) {
          el('verifyBtn').textContent = cfg.mode === 'signup' ? 'Verify & Create account' : 'Verify & Sign in';
        }
        startCooldown(res.cooldown || 15);
        authMessage(res.msg || ('OTP sent to ' + email + '. Enter the 6-digit code below.'));
        el('codeInput')?.focus();
        return true;
      } catch (e) {
        authMessage(e.message || String(e), true);
        return false;
      }
    }

    async function verifyOtp() {
      const email = (el('emailInput')?.value || '').trim().toLowerCase();
      const normPhone = normalizePhoneClient(el('phoneInput')?.value || '');
      const code = (el('codeInput')?.value || '').trim();

      if (!email || !normPhone) throw new Error('Please enter your email and phone number.');
      if (!/^\d{6}$/.test(code)) throw new Error('Please enter the 6-digit OTP code.');

      authMessage('Verifying OTP…');
      const res = await window.mmApiFetch('/auth/verify-otp', {
        method: 'POST',
        body: { email, phone: normPhone, code }
      });

      verifiedOtpState = {
        mode: cfg.mode,
        email,
        phone: res.phone || normPhone,
        otpToken: res.otp_token
      };

      el('otpBox')?.classList.add('hidden');
      const badge = el('verifiedBadge');
      if (badge) {
        badge.textContent = `✓ OTP verified for ${verifiedOtpState.phone}`;
        badge.classList.remove('hidden');
      }
      return verifiedOtpState;
    }

    async function ensureVerified(onComplete) {
      const email = (el('emailInput')?.value || '').trim().toLowerCase();
      const normPhone = normalizePhoneClient(el('phoneInput')?.value || '');
      if (!email || !email.includes('@')) {
        authMessage('Please enter a valid email address.', true);
        return false;
      }
      if (!normPhone) {
        authMessage('Please enter a valid phone number.', true);
        return false;
      }

      const alreadyVerified = Boolean(
        verifiedOtpState &&
        verifiedOtpState.email === email &&
        verifiedOtpState.phone === normPhone &&
        verifiedOtpState.otpToken
      );

      if (!alreadyVerified) {
        const otpVisible = !el('otpBox')?.classList.contains('hidden');
        const typedCode = (el('codeInput')?.value || '').trim();
        if (otpVisible && /^\d{6}$/.test(typedCode)) {
          try {
            await verifyOtp();
          } catch (e) {
            authMessage(e.message || String(e), true);
            return false;
          }
        } else {
          await requestOtp(onComplete);
          return false;
        }
      }
      return true;
    }

    if (el('sendBtn')) el('sendBtn').onclick = () => requestOtp(pendingAction);
    if (el('verifyBtn')) {
      el('verifyBtn').onclick = async () => {
        try {
          await verifyOtp();
          if (typeof pendingAction === 'function') {
            await pendingAction();
          } else {
            authMessage('OTP verified! Click the submit button below to complete.');
          }
        } catch (e) {
          authMessage(e.message || String(e), true);
        }
      };
    }
    el('emailInput')?.addEventListener('input', () => {
      const email = (el('emailInput')?.value || '').trim().toLowerCase();
      if (verifiedOtpState && verifiedOtpState.mode === cfg.mode && verifiedOtpState.email !== email) {
        reset();
      }
    });
    el('phoneInput')?.addEventListener('input', () => {
      const norm = normalizePhoneClient(el('phoneInput')?.value || '');
      if (verifiedOtpState && verifiedOtpState.mode === cfg.mode && verifiedOtpState.phone !== norm) {
        reset();
      }
    });
    el('codeInput')?.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        el('verifyBtn')?.click();
      }
    });

    return { reset, ensureVerified };
  }

  let loginOtpCtrl = null;
  let signupOtpCtrl = null;

  function resetAllOtpStates() {
    verifiedOtpState = null;
    loginOtpCtrl?.reset();
    signupOtpCtrl?.reset();
  }

  async function syncBackendSession(user) {
    if (!user) {
      currentUserProfile = null;
      updateProfileHeader();
      return;
    }
    try {
      const idToken = await user.getIdToken();
      const payload = { id_token: idToken };
      const userEmail = (user.email || '').trim().toLowerCase();
      if (verifiedOtpState && verifiedOtpState.email === userEmail && verifiedOtpState.otpToken) {
        payload.phone = verifiedOtpState.phone;
        payload.otp_token = verifiedOtpState.otpToken;
      }
      const res = await window.mmApiFetch('/auth/verify-token', {
        method: 'POST',
        body: payload
      });
      currentUserProfile = res.user || {};
      if (payload.otp_token && currentUserProfile.phone_verified) {
        verifiedOtpState = null;
      }
      if ($('#customerWelcome')) $('#customerWelcome').textContent = 'Signed in as ' + (currentUserProfile.email || user.email || 'User');
      if ($('#customerNameInput')) $('#customerNameInput').value = currentUserProfile.full_name || user.displayName || '';
      if ($('#customerPhoneInput')) $('#customerPhoneInput').value = currentUserProfile.phone || '';
      $('#profilePhoneVerifiedBadge')?.classList.toggle('hidden', !currentUserProfile.phone_verified);
      if (currentUserProfile.area) {
        area = currentUserProfile.area;
        localStorage.setItem('mm-area', area);
      }
      try {
        const fullProf = await window.mmApiFetch('/customer/profile');
        if (fullProf) {
          currentUserProfile = { ...currentUserProfile, ...fullProf };
          if ($('#customerAddressInput')) $('#customerAddressInput').value = fullProf.address || '';
          if ($('#customerAreaInput')) $('#customerAreaInput').value = fullProf.area || '';
          if ($('#customerCityInput')) $('#customerCityInput').value = fullProf.city || 'Moodbidri, Mangaluru';
          if ($('#customerLatInput')) $('#customerLatInput').value = fullProf.latitude ?? '';
          if ($('#customerLngInput')) $('#customerLngInput').value = fullProf.longitude ?? '';
          if ($('#profileDisplayName')) $('#profileDisplayName').textContent = fullProf.full_name || user.displayName || 'Customer';
          if ($('#profileDisplayEmail')) $('#profileDisplayEmail').textContent = fullProf.email || user.email || '';
          if ($('#profileRoleBadge')) $('#profileRoleBadge').textContent = (currentUserProfile.role || 'customer').toUpperCase();
          if (fullProf.latitude != null && fullProf.longitude != null) {
            checkProfileGeofence(fullProf.latitude, fullProf.longitude);
          }
        }
      } catch {}
      updateProfileHeader();
      await checkVendorStatus();
    } catch (err) {
      console.warn('Backend session sync note:', err.message);
    }
  }

  async function loadSavedProducts() {
    if (!firebaseUser) {
      liked = JSON.parse(localStorage.getItem('mm-wishlist') || '[]').map(String);
      updateWishlistBadge();
      renderProducts();
      return;
    }
    try {
      const data = await window.mmApiFetch('/customer/saved');
      const serverIds = (data.product_ids || []).map(String);
      const localIds = JSON.parse(localStorage.getItem('mm-wishlist') || '[]').map(String);
      liked = [...new Set([...serverIds, ...localIds])];
      localStorage.setItem('mm-wishlist', JSON.stringify(liked));
      updateWishlistBadge();
      renderProducts();
    } catch (err) {
      console.warn('Could not load saved products:', err.message);
    }
  }

  async function handleCustomerLogin(promise) {
    try {
      authMessage('Completing sign in with Firebase…');
      const credential = await promise;
      firebaseUser = credential.user;
      await syncBackendSession(firebaseUser);
      await loadSavedProducts();
      resetAllOtpStates();
      $('#signedOutPanel')?.classList.add('hidden');
      $('#signedInPanel')?.classList.remove('hidden');
      if ($('#profileHeading')) $('#profileHeading').textContent = 'My Profile';
      authMessage('');
      toast('Signed in successfully.');
    } catch (e) {
      authMessage(e.message || String(e), true);
    }
  }

  // Auth Button & GPS Geofence Handlers
  $('#profileBtn')?.addEventListener('click', () => {
    updateVendorUI();
    openModal('#profileDialog');
  });
  if ($('#tabAuthLoginBtn')) {
    $('#tabAuthLoginBtn').onclick = () => {
      $('#tabAuthLoginBtn').style.background = '#0b3d91';
      $('#tabAuthLoginBtn').style.color = '#fff';
      $('#tabAuthSignupBtn').style.background = '#f1f5f9';
      $('#tabAuthSignupBtn').style.color = '#334155';
      $('#authLoginSubpanel')?.classList.remove('hidden');
      $('#authSignupSubpanel')?.classList.add('hidden');
    };
  }
  if ($('#tabAuthSignupBtn')) {
    $('#tabAuthSignupBtn').onclick = () => {
      $('#tabAuthSignupBtn').style.background = '#0b3d91';
      $('#tabAuthSignupBtn').style.color = '#fff';
      $('#tabAuthLoginBtn').style.background = '#f1f5f9';
      $('#tabAuthLoginBtn').style.color = '#334155';
      $('#authSignupSubpanel')?.classList.remove('hidden');
      $('#authLoginSubpanel')?.classList.add('hidden');
    };
  }

  loginOtpCtrl = createOtpController({
    mode: 'login',
    emailInput: '#customerEmail',
    passwordInput: '#customerPassword',
    phoneInput: '#customerPhone',
    sendBtn: '#sendOtpBtn',
    otpBox: '#otpSection',
    phoneLabel: '#otpPhoneLabel',
    codeInput: '#otpCode',
    verifyBtn: '#verifyOtpBtn',
    verifiedBadge: '#otpVerifiedBadge'
  });

  signupOtpCtrl = createOtpController({
    mode: 'signup',
    emailInput: '#regEmailInput',
    passwordInput: '#regPasswordInput',
    phoneInput: '#regPhoneInput',
    sendBtn: '#sendRegOtpBtn',
    otpBox: '#regOtpSection',
    phoneLabel: '#regOtpPhoneLabel',
    codeInput: '#regOtpCode',
    verifyBtn: '#verifyRegOtpBtn',
    verifiedBadge: '#regOtpVerifiedBadge'
  });

  if ($('#regDetectGpsBtn')) {
    $('#regDetectGpsBtn').onclick = () => {
      const statusDiv = $('#regGeofenceStatus');
      if (!navigator.geolocation) {
        statusDiv.innerHTML = '<span style="color:#dc2626;">Geolocation is not supported by your browser.</span>';
        return;
      }
      statusDiv.innerHTML = '<span style="color:#0284c7;">Detecting exact GPS coordinates…</span>';
      navigator.geolocation.getCurrentPosition(
        async pos => {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          $('#regLatInput').value = lat.toFixed(6);
          $('#regLngInput').value = lng.toFixed(6);
          try {
            const chk = await window.mmApiFetch('/delivery/check-location', {
              method: 'POST',
              body: { latitude: lat, longitude: lng }
            });
            if (chk.allowed) {
              statusDiv.innerHTML = `<span style="color:#16a34a;">✅ In Delivery Zone: ${chk.distance_km} km from ${escapeHtml(chk.hub_name)} (Within ${chk.max_radius_km} km).</span>`;
            } else {
              statusDiv.innerHTML = `<span style="color:#dc2626;">❌ Out of Delivery Zone: ${chk.distance_km} km away (Max: ${chk.max_radius_km} km from ${escapeHtml(chk.hub_name)}). Registration rejected for out-of-range areas.</span>`;
            }
          } catch {
            statusDiv.innerHTML = `<span style="color:#16a34a;">GPS: (${lat.toFixed(4)}, ${lng.toFixed(4)})</span>`;
          }
        },
        err => { statusDiv.innerHTML = `<span style="color:#dc2626;">GPS Error: ${escapeHtml(err.message)}</span>`; },
        { enableHighAccuracy: true, timeout: 10000 }
      );
    };
  }

  if ($('#customerDetectGpsBtn')) {
    $('#customerDetectGpsBtn').onclick = () => {
      const banner = $('#customerDeliveryZoneBanner');
      if (!navigator.geolocation) {
        if (banner) banner.innerHTML = '<span style="color:#dc2626;">Geolocation not supported.</span>';
        return;
      }
      if (banner) banner.textContent = 'Detecting exact GPS coordinates…';
      navigator.geolocation.getCurrentPosition(
        pos => {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          $('#customerLatInput').value = lat.toFixed(6);
          $('#customerLngInput').value = lng.toFixed(6);
          checkProfileGeofence(lat, lng);
        },
        err => { if (banner) banner.innerHTML = `<span style="color:#dc2626;">GPS Error: ${escapeHtml(err.message)}</span>`; },
        { enableHighAccuracy: true, timeout: 10000 }
      );
    };
  }
  if ($('#customerLatInput')) $('#customerLatInput').oninput = () => checkProfileGeofence(parseFloat($('#customerLatInput').value), parseFloat($('#customerLngInput').value));
  if ($('#customerLngInput')) $('#customerLngInput').oninput = () => checkProfileGeofence(parseFloat($('#customerLatInput').value), parseFloat($('#customerLngInput').value));

  if ($('#customerGoogleBtn')) $('#customerGoogleBtn').onclick = () => handleCustomerLogin(window.mmFirebaseAuth.signInWithPopup(window.mmGoogleProvider));
  const runEmailLogin = async () => {
    const email = ($('#customerEmail')?.value || '').trim();
    const pass = $('#customerPassword')?.value || '';
    if (!email || pass.length < 6) {
      authMessage('Please enter a valid email and password (at least 6 characters).', true);
      return;
    }
    await handleCustomerLogin(window.mmFirebaseAuth.signInWithEmailAndPassword(email, pass));
  };
  if ($('#customerLoginBtn')) $('#customerLoginBtn').onclick = runEmailLogin;

  // Registration with Exact Location & Out-of-Range Rejection (no Gmail OTP required)
  const runEmailSignup = async () => {
    const name = ($('#regNameInput')?.value || '').trim();
    const email = ($('#regEmailInput')?.value || '').trim();
    const pass = $('#regPasswordInput')?.value || '';
    const phone = ($('#regPhoneInput')?.value || '').trim();
    const addr = ($('#regAddressInput')?.value || '').trim();
    const regArea = ($('#regAreaInput')?.value || '').trim() || 'Vidyagiri, Moodbidri';
    const city = ($('#regCityInput')?.value || '').trim() || 'Moodbidri, Mangaluru';
    const lat = parseFloat($('#regLatInput')?.value);
    const lng = parseFloat($('#regLngInput')?.value);

    if (!email || !pass) return authMessage('Please provide an email and password.', true);
    if (pass.length < 6) return authMessage('Password must be at least 6 characters.', true);
    if (!normalizePhoneClient(phone)) return authMessage('Please enter a valid phone number.', true);

    if (!isNaN(lat) && !isNaN(lng)) {
      try {
        const chk = await window.mmApiFetch('/delivery/check-location', {
          method: 'POST',
          body: { latitude: lat, longitude: lng }
        });
        if (!chk.allowed && chk.range_enabled) {
          authMessage(`❌ Registration Rejected: Your location is ${chk.distance_km} km away, exceeding our ${chk.max_radius_km} km delivery limit (${chk.hub_name}).`, true);
          return;
        }
      } catch {}
    }

    try {
      authMessage('Creating account…');
      const cred = await window.mmFirebaseAuth.createUserWithEmailAndPassword(email, pass);
      firebaseUser = cred.user;
      await syncBackendSession(firebaseUser);
      await window.mmApiFetch('/customer/profile', {
        method: 'PUT',
        body: {
          full_name: name,
          phone: normalizePhoneClient(phone) || phone,
          address: addr,
          area: regArea,
          city,
          latitude: !isNaN(lat) ? lat : null,
          longitude: !isNaN(lng) ? lng : null,
          location_source: 'registration_gps'
        }
      });
      resetAllOtpStates();
      toast('Account created! Redirecting to home page…');
      setTimeout(() => {
        closeModal('#profileDialog');
        window.location.href = '/';
      }, 700);
    } catch (e) {
      authMessage(e.message || String(e), true);
    }
  };
  if ($('#customerSignupBtn')) $('#customerSignupBtn').onclick = runEmailSignup;

  if ($('#customerLogoutBtn')) {
    $('#customerLogoutBtn').onclick = async () => {
      await window.mmFirebaseAuth.signOut();
      firebaseUser = null;
      currentUserProfile = null;
      vendorStatusData = null;
      liked = JSON.parse(localStorage.getItem('mm-wishlist') || '[]').map(String);
      updateWishlistBadge();
      resetAllOtpStates();
      $('#profilePhoneVerifiedBadge')?.classList.add('hidden');
      $('#signedInPanel')?.classList.add('hidden');
      $('#signedOutPanel')?.classList.remove('hidden');
      if ($('#profileHeading')) $('#profileHeading').textContent = 'Welcome to MAXMARKET';
      updateProfileHeader();
      renderProducts();
      closeModal('#profileDialog');
      toast('Signed out.');
    };
  }

  // Save Profile & Auto-Redirect to Home Page
  if ($('#saveCustomerProfileBtn')) {
    $('#saveCustomerProfileBtn').onclick = async () => {
      if (!firebaseUser) return;
      const msg = $('#customerProfileMsg');
      try {
        const name = $('#customerNameInput').value.trim();
        const phone = $('#customerPhoneInput').value.trim();
        const address = $('#customerAddressInput')?.value.trim() || '';
        const areaVal = $('#customerAreaInput')?.value.trim() || '';
        const cityVal = $('#customerCityInput')?.value.trim() || '';
        const lat = parseFloat($('#customerLatInput')?.value);
        const lng = parseFloat($('#customerLngInput')?.value);

        if (msg) msg.textContent = 'Validating location and saving profile…';

        await window.mmApiFetch('/customer/profile', {
          method: 'PUT',
          body: {
            full_name: name,
            phone,
            address,
            area: areaVal,
            city: cityVal,
            latitude: !isNaN(lat) ? lat : null,
            longitude: !isNaN(lng) ? lng : null,
            location_source: 'profile_edit'
          }
        });

        if (currentUserProfile) {
          currentUserProfile.full_name = name;
          currentUserProfile.phone = phone;
          currentUserProfile.address = address;
          currentUserProfile.area = areaVal;
          currentUserProfile.city = cityVal;
        }
        if (msg) msg.textContent = 'Profile saved! Redirecting to home page…';
        toast('Profile updated! Redirecting to home page…');
        setTimeout(() => {
          closeModal('#profileDialog');
          window.location.href = '/';
        }, 700);
      } catch (err) {
        if (msg) msg.innerHTML = `<span style="color:#dc2626;font-weight:700;">⚠️ ${escapeHtml(err.message)}</span>`;
        toast('Error saving profile: ' + err.message);
      }
    };
  }

  window.mmFirebaseAuth?.onAuthStateChanged(async user => {
    firebaseUser = user || null;
    updateProfileHeader();
    if (!user) {
      liked = JSON.parse(localStorage.getItem('mm-wishlist') || '[]').map(String);
      updateWishlistBadge();
      renderProducts();
      $('#signedOutPanel')?.classList.remove('hidden');
      $('#signedInPanel')?.classList.add('hidden');
      await checkVendorStatus();
      customerNotifController?.refresh();
      return;
    }
    try {
      await syncBackendSession(user);
      await loadSavedProducts();
      $('#signedOutPanel')?.classList.add('hidden');
      $('#signedInPanel')?.classList.remove('hidden');
      if ($('#profileHeading')) $('#profileHeading').textContent = 'My Profile';
      customerNotifController?.refresh();
    } catch (e) {
      authMessage(e.message, true);
    }
  });

  // --- Location / Area Handling ---
  $('#changeArea').addEventListener('click', () => {
    $('#areaInput').value = area === 'Moodbidri, Mangaluru' ? '' : area;
    openModal('#areaDialog');
  });
  $('#closeArea').addEventListener('click', () => closeModal('#areaDialog'));

  $('#areaForm').addEventListener('submit', async e => {
    e.preventDefault();
    area = $('#areaInput').value.trim() || 'Moodbidri, Mangaluru';
    localStorage.setItem('mm-area', area);
    updateProfileHeader();
    if (firebaseUser) {
      try {
        await window.mmApiFetch('/customer/profile', {
          method: 'PUT',
          body: { area, latitude: savedLocation.latitude, longitude: savedLocation.longitude, location_source: savedLocation.source || 'manual' }
        });
      } catch (err) {}
    }
    closeModal('#areaDialog');
    toast('Delivery area updated to ' + area);
  });

  $('#detectLocationBtn').onclick = () => {
    const m = $('#locationMsg');
    if (!navigator.geolocation) {
      m.textContent = 'Geolocation is not supported by this browser.';
      return;
    }
    m.textContent = 'Detecting current location…';
    navigator.geolocation.getCurrentPosition(
      async pos => {
        savedLocation = { latitude: pos.coords.latitude, longitude: pos.coords.longitude, source: 'gps' };
        area = 'Current Location';
        $('#areaInput').value = area;
        localStorage.setItem('mm-area', area);
        updateProfileHeader();
        m.textContent = `Location detected (${pos.coords.latitude.toFixed(4)}, ${pos.coords.longitude.toFixed(4)}).`;
        if (firebaseUser) {
          try {
            await window.mmApiFetch('/customer/profile', {
              method: 'PUT',
              body: { area, latitude: savedLocation.latitude, longitude: savedLocation.longitude, location_source: 'gps' }
            });
          } catch (err) {}
        }
      },
      err => { m.textContent = 'Could not detect location: ' + err.message; },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  };

  // --- Vendor Shop Enablement Request ---
  $('#vendorRequestBtn').addEventListener('click', () => {
    if (firebaseUser?.email && $('#reqEmailInput')) {
      $('#reqEmailInput').value = firebaseUser.email;
    }
    openModal('#requestDialog');
  });
  $('#closeRequest').addEventListener('click', () => closeModal('#requestDialog'));

  const reqFormEl = $('#requestForm');
  reqFormEl.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('#submitRequestBtn');
    btn.disabled = true;
    btn.textContent = 'Submitting request…';

    const formData = new FormData(reqFormEl);
    const payload = Object.fromEntries(formData.entries());

    try {
      const res = await window.mmApiFetch('/vendor-requests', {
        method: 'POST',
        body: payload
      });

      if (payload.email) {
        localStorage.setItem('mm-vendor-email', payload.email);
      }

      reqFormEl.reset();
      closeModal('#requestDialog');
      toast(res.message || 'Shop request submitted for admin approval!');
      await checkVendorStatus();
    } catch (err) {
      alert('Could not submit request: ' + err.message);
    } finally {
      btn.disabled = false;
      btn.innerHTML = 'Submit Shop Request <span>→</span>';
    }
  });

  // --- Delivery Partner (Rider) Access Request Dialog ---
  $('#riderRequestBtn')?.addEventListener('click', () => {
    if (firebaseUser?.email && $('#homeRiderEmail') && !$('#homeRiderEmail').value) {
      $('#homeRiderEmail').value = firebaseUser.email;
    }
    if (currentUserProfile?.full_name && $('#homeRiderName') && !$('#homeRiderName').value) {
      $('#homeRiderName').value = currentUserProfile.full_name;
    }
    if (currentUserProfile?.phone && $('#homeRiderPhone') && !$('#homeRiderPhone').value) {
      $('#homeRiderPhone').value = currentUserProfile.phone;
    }
    openModal('#riderRequestDialog');
  });
  $('#closeRiderRequest')?.addEventListener('click', () => closeModal('#riderRequestDialog'));
  $('#openRiderPortalBtn')?.addEventListener('click', () => { location.href = '/delivery.html'; });

  $('#riderRequestForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('#submitHomeRiderBtn');
    btn.disabled = true;
    btn.textContent = 'Submitting Rider Request…';

    const payload = {
      full_name: $('#homeRiderName').value.trim(),
      phone: $('#homeRiderPhone').value.trim(),
      email: $('#homeRiderEmail').value.trim(),
      vehicle_type: $('#homeRiderVehicleType').value,
      vehicle_number: $('#homeRiderVehicleNum').value.trim(),
      license_number: $('#homeRiderLicense').value.trim(),
      emergency_contact: $('#homeRiderEmergency').value.trim(),
      address: $('#homeRiderAddress').value.trim(),
      area: $('#homeRiderArea').value.trim(),
      city: $('#homeRiderCity').value.trim() || 'Moodbidri, Mangaluru',
      availability: $('#homeRiderShift').value,
      notes: $('#homeRiderNotes').value.trim()
    };

    try {
      const res = await window.mmApiFetch('/delivery-partner/request', {
        method: 'POST',
        body: payload
      });
      if (payload.email) localStorage.setItem('mm-rider-email', payload.email);
      $('#riderRequestForm').reset();
      if ($('#homeRiderCity')) $('#homeRiderCity').value = 'Moodbidri, Mangaluru';
      closeModal('#riderRequestDialog');
      toast(res.message || 'Rider access request submitted for admin approval!');
      await checkRiderStatus();
    } catch (err) {
      alert('Could not submit rider request: ' + err.message);
    } finally {
      btn.disabled = false;
      btn.innerHTML = 'Submit Rider Request <span>→</span>';
    }
  });

  // --- Cart & Checkout (Cash on Delivery) Dialog Wiring ---
  $('#cartNav')?.addEventListener('click', () => {
    loadAvailableCouponChips();
    renderCartModal();
    openModal('#cartDialog');
  });
  $('#closeCart')?.addEventListener('click', () => closeModal('#cartDialog'));

  if ($('#applyCouponBtn')) {
    $('#applyCouponBtn').onclick = () => applyPromoCoupon();
  }
  if ($('#couponCodeInput')) {
    $('#couponCodeInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); applyPromoCoupon(); }
    });
  }

  if ($('#checkoutGpsBtn')) {
    $('#checkoutGpsBtn').onclick = () => {
      const st = $('#checkoutGpsStatus');
      if (!navigator.geolocation) {
        if (st) st.innerHTML = '<span style="color:#dc2626;">Geolocation not supported.</span>';
        return;
      }
      if (st) st.textContent = 'Checking GPS range…';
      navigator.geolocation.getCurrentPosition(
        async pos => {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          if ($('#checkoutLatInput')) $('#checkoutLatInput').value = lat.toFixed(6);
          if ($('#checkoutLngInput')) $('#checkoutLngInput').value = lng.toFixed(6);
          savedLocation = { latitude: lat, longitude: lng, source: 'checkout_gps' };
          await verifyCheckoutGpsUi(lat, lng);
        },
        err => { if (st) st.innerHTML = `<span style="color:#dc2626;">GPS Error: ${escapeHtml(err.message)}</span>`; },
        { enableHighAccuracy: true, timeout: 10000 }
      );
    };
  }

  function getSelectedPaymentMethod() {
    const checked = document.querySelector('input[name="paymentMethod"]:checked');
    return checked ? checked.value : 'Cash on Delivery (COD)';
  }

  async function refreshCheckoutPaymentMethodUI() {
    const method = getSelectedPaymentMethod();
    const isUpi = method === 'Online Payment (UPI)';
    const preview = $('#upiCheckoutPreview');
    const placeBtn = $('#placeOrderBtn');
    const footerNote = $('#checkoutFooterNote');
    const payMethodText = $('#cartPaymentMethodText');
    const grandTotalLabel = $('#cartGrandTotalLabel');

    if (payMethodText) payMethodText.textContent = isUpi ? 'Online Payment (UPI)' : 'Cash on Delivery';
    if (grandTotalLabel) grandTotalLabel.textContent = isUpi ? 'Total Amount to Pay' : 'Total Cash to Pay';

    if (!isUpi) {
      preview?.classList.add('hidden');
      if (placeBtn) {
        placeBtn.disabled = !cart.length;
        placeBtn.innerHTML = 'Confirm Order — Pay Cash on Delivery <span>→</span>';
      }
      if (footerNote) footerNote.textContent = 'You will receive your Order Confirmation immediately.';
      return;
    }

    if (placeBtn) {
      placeBtn.innerHTML = 'Continue to UPI QR Payment <span>→</span>';
    }
    if (footerNote) footerNote.textContent = 'Next step: scan the vendor\'s approved UPI QR code and submit your UTR/screenshot.';
    if (!preview) return;
    if (!cart.length) {
      preview.classList.add('hidden');
      return;
    }

    preview.classList.remove('hidden');
    preview.style.background = '#f1f5f9';
    preview.style.color = '#334155';
    preview.textContent = 'Checking shop UPI QR availability…';

    try {
      const res = await window.mmApiFetch('/checkout/upi-preview', {
        method: 'POST',
        body: { items: cart }
      });
      if (res.eligible) {
        const baseOrigin = (window.MAXMARKET_API_URL || (window.location.origin + '/api')).replace(/\/api\/?$/, '');
        const qrUrl = (res.upi_qr_url || '').startsWith('http')
          ? res.upi_qr_url
          : (baseOrigin + (res.upi_qr_url || ''));
        preview.style.background = '#ecfdf3';
        preview.style.color = '#067647';
        preview.style.border = '1px solid #abefc6';
        preview.innerHTML = `
          <div style="display:flex;gap:10px;align-items:center;">
            ${res.upi_qr_url ? `<img src="${escapeHtml(qrUrl)}" alt="Approved UPI QR" style="width:64px;height:64px;object-fit:contain;background:#fff;border:1px solid #abefc6;border-radius:6px;padding:3px;flex-shrink:0;">` : ''}
            <div>
              <div>✅ <b>${escapeHtml(res.vendor_name)}</b> has an admin-approved UPI QR ready${res.upi_id ? ` (${escapeHtml(res.upi_id)})` : ''}.</div>
              <div style="font-size:11px;margin-top:3px;color:#047857;">Click <b>Continue to UPI QR Payment</b> below to place the order, scan via GPay/PhonePe/Paytm, and upload your UTR &amp; screenshot.</div>
            </div>
          </div>
        `;
        if (placeBtn) placeBtn.disabled = false;
      } else {
        preview.style.background = '#fef2f2';
        preview.style.color = '#b91c1c';
        preview.style.border = '1px solid #fecaca';
        preview.textContent = '⚠️ ' + (res.error || 'Online Payment (UPI) is unavailable for this cart. Please select Cash on Delivery (COD).');
        if (placeBtn) placeBtn.disabled = true;
      }
    } catch (err) {
      preview.style.background = '#fef2f2';
      preview.style.color = '#b91c1c';
      preview.textContent = 'Could not verify UPI QR: ' + err.message;
    }
  }

  $$('input[name="paymentMethod"]').forEach(r => {
    r.addEventListener('change', refreshCheckoutPaymentMethodUI);
  });

  function openUpiPaymentModal(orderData) {
    if (!orderData) return;
    const baseOrigin = (window.MAXMARKET_API_URL || (window.location.origin + '/api')).replace(/\/api\/?$/, '');
    const qrUrl = (orderData.upi_qr_url || '').startsWith('http')
      ? orderData.upi_qr_url
      : (baseOrigin + (orderData.upi_qr_url || ''));

    if ($('#upiOrderIdLabel')) $('#upiOrderIdLabel').textContent = orderData.order_id || orderData.id || '';
    if ($('#upiOrderAmountLabel')) $('#upiOrderAmountLabel').textContent = money(orderData.total_amount);
    if ($('#upiVendorNameLabel')) $('#upiVendorNameLabel').textContent = orderData.vendor_name || 'Local Shop';
    if ($('#upiIdDisplay')) $('#upiIdDisplay').textContent = orderData.upi_id ? `(${orderData.upi_id})` : '';
    if ($('#upiQrCodeImg')) $('#upiQrCodeImg').src = qrUrl;
    if ($('#upiOrderNoteCode')) $('#upiOrderNoteCode').textContent = orderData.order_id || orderData.id || '';
    if ($('#upiProofOrderId')) $('#upiProofOrderId').value = orderData.order_id || orderData.id || '';
    if ($('#upiTransactionId')) $('#upiTransactionId').value = '';
    if ($('#upiScreenshotInput')) $('#upiScreenshotInput').value = '';
    if ($('#upiScreenshotPreviewWrap')) $('#upiScreenshotPreviewWrap').classList.add('hidden');
    if ($('#upiScreenshotPreviewImg')) $('#upiScreenshotPreviewImg').removeAttribute('src');
    if ($('#upiProofMsg')) {
      $('#upiProofMsg').textContent = 'Your payment will enter Pending Verification for Admin confirmation.';
      $('#upiProofMsg').style.color = '';
    }

    const deepLinkBtn = $('#upiDeepLinkBtn');
    if (deepLinkBtn) {
      if (orderData.upi_uri) {
        deepLinkBtn.href = orderData.upi_uri;
        deepLinkBtn.classList.remove('hidden');
      } else {
        deepLinkBtn.classList.add('hidden');
        deepLinkBtn.href = '#';
      }
    }
    openModal('#upiPaymentDialog');
  }

  $('#upiScreenshotInput')?.addEventListener('change', () => {
    const file = $('#upiScreenshotInput')?.files[0];
    const wrap = $('#upiScreenshotPreviewWrap');
    const img = $('#upiScreenshotPreviewImg');
    if (!wrap || !img) return;
    if (!file) {
      wrap.classList.add('hidden');
      img.removeAttribute('src');
      return;
    }
    const ext = file.name.split('.').pop().toLowerCase();
    if (!['png', 'jpg', 'jpeg'].includes(ext)) {
      wrap.classList.add('hidden');
      img.removeAttribute('src');
      return;
    }
    img.src = URL.createObjectURL(file);
    wrap.classList.remove('hidden');
  });

  $('#upiProofForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const orderId = ($('#upiProofOrderId')?.value || '').trim();
    const txId = ($('#upiTransactionId')?.value || '').trim();
    const file = $('#upiScreenshotInput')?.files[0];
    const msgEl = $('#upiProofMsg');
    const submitBtn = $('#submitUpiProofBtn');

    if (!orderId || !txId || !file) {
      if (msgEl) { msgEl.textContent = 'Order ID, Transaction ID / UTR, and screenshot are required.'; msgEl.style.color = '#b42318'; }
      return;
    }
    const ext = file.name.split('.').pop().toLowerCase();
    if (!['png', 'jpg', 'jpeg'].includes(ext)) {
      if (msgEl) { msgEl.textContent = 'Only PNG, JPG, or JPEG screenshots are allowed.'; msgEl.style.color = '#b42318'; }
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      if (msgEl) { msgEl.textContent = 'Screenshot size must be 5 MB or smaller.'; msgEl.style.color = '#b42318'; }
      return;
    }

    const fd = new FormData();
    fd.append('order_id', orderId);
    fd.append('transaction_id', txId);
    fd.append('screenshot', file);

    submitBtn.disabled = true;
    submitBtn.textContent = 'Submitting Payment Proof…';
    try {
      const token = await window.mmGetIdToken();
      const base = window.MAXMARKET_API_URL || (window.location.origin + '/api');
      const res = await fetch(base + '/payments/submit', {
        method: 'POST',
        headers: token ? { Authorization: 'Bearer ' + token } : {},
        body: fd
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Payment proof submission failed.');

      closeModal('#upiPaymentDialog');
      toast('Payment proof submitted! Status: Pending Verification.');
      openMyOrdersModal();
    } catch (err) {
      if (msgEl) {
        msgEl.textContent = err.message;
        msgEl.style.color = '#b42318';
      }
    } finally {
      submitBtn.disabled = false;
      submitBtn.innerHTML = 'Submit Payment <span>→</span>';
    }
  });

  if ($('#checkoutClearGpsBtn')) {
    $('#checkoutClearGpsBtn').onclick = () => {
      if ($('#checkoutLatInput')) $('#checkoutLatInput').value = '';
      if ($('#checkoutLngInput')) $('#checkoutLngInput').value = '';
      savedLocation = { latitude: null, longitude: null, source: null };
      if ($('#checkoutGpsStatus')) $('#checkoutGpsStatus').textContent = 'GPS coordinates cleared. Using delivery address for Moodbidri / Mangaluru COD.';
      $('#checkoutClearGpsBtn').classList.add('hidden');
      showCheckoutError('');
    };
  }
  $('#checkoutForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    showCheckoutError('');
    if (!firebaseUser) {
      showCheckoutError('Please sign in to place a Cash on Delivery order.');
      toast('Please sign in first to place an order.');
      closeModal('#cartDialog');
      openModal('#profileDialog');
      return;
    }
    if (!cart.length) {
      showCheckoutError('Your cart is empty. Add items first.');
      toast('Your cart is empty. Add items first.');
      return;
    }

    const paymentMethod = getSelectedPaymentMethod();
    const isUpi = paymentMethod === 'Online Payment (UPI)';
    const name = ($('#codCustomerName')?.value || '').trim();
    const phone = ($('#codCustomerPhone')?.value || '').trim();
    const addr = ($('#codCustomerAddress')?.value || '').trim();
    if (!name || !phone || !addr) {
      showCheckoutError('Please enter Recipient Name, Contact Phone, and Delivery Address.');
      return;
    }

    const placeBtn = $('#placeOrderBtn');
    placeBtn.disabled = true;
    placeBtn.textContent = isUpi ? 'Creating UPI Order…' : 'Placing Cash on Delivery Order…';

    const latVal = parseFloat($('#checkoutLatInput')?.value);
    const lngVal = parseFloat($('#checkoutLngInput')?.value);

    const orderPayload = {
      customer_name: name,
      customer_email: ($('#codCustomerEmail')?.value || '').trim(),
      customer_phone: phone,
      delivery_address: addr,
      delivery_area: ($('#codCustomerArea')?.value || '').trim(),
      delivery_city: ($('#codCustomerCity')?.value || '').trim() || 'Moodbidri, Mangaluru',
      notes: ($('#codNotes')?.value || '').trim(),
      payment_method: paymentMethod,
      coupon_code: appliedCoupon ? appliedCoupon.code : '',
      delivery_latitude: !isNaN(latVal) ? latVal : (savedLocation.latitude ?? null),
      delivery_longitude: !isNaN(lngVal) ? lngVal : (savedLocation.longitude ?? null),
      items: cart
    };

    try {
      const res = await window.mmApiFetch('/orders', {
        method: 'POST',
        body: orderPayload
      });

      // Remember phone & order locally so View My Orders works immediately even for guest COD checkouts
      try {
        localStorage.setItem('mm-last-phone', phone);
        if ($('#orderLookupPhone')) $('#orderLookupPhone').value = phone;
        const existingLocal = JSON.parse(localStorage.getItem('mm-local-orders') || '[]');
        const savedRecord = res.order || {
          id: res.order_id,
          customer_name: orderPayload.customer_name,
          customer_phone: orderPayload.customer_phone,
          delivery_address: orderPayload.delivery_address,
          delivery_area: orderPayload.delivery_area,
          delivery_city: orderPayload.delivery_city,
          payment_method: res.payment_method || 'Cash on Delivery (COD)',
          payment_status: 'Pending (COD on arrival)',
          order_status: res.order_status || 'Pending',
          subtotal_amount: res.subtotal_amount,
          discount_amount: res.discount_amount || 0,
          coupon_code: res.coupon_code || null,
          total_amount: res.total_amount,
          items: res.items || cart,
          created_at: new Date().toISOString().slice(0, 19).replace('T', ' ')
        };
        const deduped = [savedRecord, ...existingLocal.filter(o => o.id !== savedRecord.id)].slice(0, 25);
        localStorage.setItem('mm-local-orders', JSON.stringify(deduped));
        if (typeof BroadcastChannel !== 'undefined') {
          const ch = new BroadcastChannel('maxmarket-orders');
          ch.postMessage({ type: 'order-placed', orderId: savedRecord.id });
          ch.close();
        }
        localStorage.setItem('mm-orders-signal', String(Date.now()));
      } catch {}

      cart = [];
      appliedCoupon = null;
      if ($('#couponCodeInput')) $('#couponCodeInput').value = '';
      if ($('#couponStatusMsg')) $('#couponStatusMsg').textContent = '';
      updateCartUI();
      closeModal('#cartDialog');
      customerNotifController?.refresh();

      if (isUpi) {
        openUpiPaymentModal(res);
        toast('Order created! Scan the QR code and submit payment proof.');
      } else {
        $('#successOrderId').textContent = res.order_id || 'COD-ORDER';
        $('#successOrderAmount').textContent = money(res.total_amount);
        const emailNotice = $('#successEmailNotice');
        if (emailNotice) {
          emailNotice.textContent = '';
          emailNotice.classList.add('hidden');
        }
        openModal('#orderSuccessDialog');
        toast(
          res.whatsapp_notified
            ? 'Order confirmed! WhatsApp notification queued.'
            : 'Order confirmed! Please keep cash ready upon arrival.'
        );
      }

      await loadCatalog();
    } catch (err) {
      showCheckoutError(err.message || 'Could not place COD order. Please check your details.');
      toast('Order failed: ' + err.message);
    } finally {
      placeBtn.disabled = false;
      refreshCheckoutPaymentMethodUI();
    }
  });

  if ($('#successContinueBtn')) $('#successContinueBtn').onclick = () => closeModal('#orderSuccessDialog');
  if ($('#successViewOrdersBtn')) {
    $('#successViewOrdersBtn').onclick = () => {
      closeModal('#orderSuccessDialog');
      openMyOrdersModal();
    };
  }

  // --- Live Order Status Timeline Helper ---
  function buildOrderTimeline(o) {
    const raw = (o.order_status || 'Pending').toLowerCase();
    if (raw === 'cancelled') {
      return `<div style="background:#fee2e2;color:#b91c1c;padding:8px 12px;border-radius:8px;font-size:11px;font-weight:700;margin:8px 0;">❌ This order was cancelled.</div>`;
    }
    let stage = 0;
    if (raw === 'confirmed' || raw === 'packed' || raw === 'ready for pickup') stage = 1;
    else if (raw === 'assigned') stage = 2;
    else if (raw === 'out for delivery' || raw === 'in transit') stage = 3;
    else if (raw === 'delivered') stage = 4;

    const steps = [
      { label: 'Placed', time: o.created_at ? o.created_at.slice(5, 16) : '' },
      { label: 'Packed', time: stage >= 1 ? 'Ready' : '' },
      { label: 'Rider', time: o.accepted_at ? o.accepted_at.slice(5, 16) : (o.delivery_partner_name ? 'Assigned' : '') },
      { label: 'On Way', time: o.picked_up_at ? o.picked_up_at.slice(5, 16) : '' },
      { label: 'Delivered', time: o.delivered_at ? o.delivered_at.slice(5, 16) : '' }
    ];

    return `
      <div class="order-timeline">
        ${steps.map((s, idx) => {
          const cls = idx < stage ? 'done' : (idx === stage ? (stage === 4 ? 'done' : 'current') : '');
          return `
            <div class="timeline-step ${cls}">
              <div class="timeline-dot">${idx <= stage ? '✓' : (idx + 1)}</div>
              <span>${s.label}</span>
              ${s.time ? `<small>${escapeHtml(s.time)}</small>` : ''}
            </div>
          `;
        }).join('')}
      </div>
      ${o.delivery_partner_name ? `
        <div style="font-size:11px;background:#e0f2fe;color:#0369a1;padding:6px 10px;border-radius:6px;margin-bottom:6px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
          <span>🛵 <b>Delivery Partner:</b> ${escapeHtml(o.delivery_partner_name)}</span>
          ${o.delivery_partner_phone ? `<a href="tel:${escapeHtml(o.delivery_partner_phone)}" style="color:#0369a1;font-weight:800;text-decoration:none;">📞 ${escapeHtml(o.delivery_partner_phone)}</a>` : ''}
        </div>
      ` : ''}
    `;
  }

  function paymentStatusBadgeHtml(status) {
    const raw = String(status || 'Pending');
    const up = raw.toUpperCase();
    let cls = 'pay-awaiting';
    if (up === 'PAID' || up.includes('CASH COLLECTED')) cls = 'pay-paid';
    else if (up.includes('PENDING VERIFICATION')) cls = 'pay-pending';
    else if (up.includes('REJECTED') || up.includes('CANCELLED')) cls = 'pay-rejected';
    return `<span class="pay-badge ${cls}">${escapeHtml(raw)}</span>`;
  }

  let loadedCustomerOrders = [];

  // --- Customer Orders History & Live Tracking ---
  async function loadCustomerOrders(phoneOrId = '') {
    const list = $('#ordersListContainer');
    if (!list) return;
    list.innerHTML = '<p class="muted">Loading live orders…</p>';

    let localOrders = [];
    try {
      localOrders = JSON.parse(localStorage.getItem('mm-local-orders') || '[]');
    } catch {}

    try {
      let endpoint = '/orders/my';
      const q = (phoneOrId || '').trim();
      if (q) {
        endpoint += `?phone=${encodeURIComponent(q)}`;
      } else if (!firebaseUser && localOrders.length) {
        endpoint += `?order_ids=${encodeURIComponent(localOrders.map(o => o.id).join(','))}`;
      }
      const serverOrders = await window.mmApiFetch(endpoint);

      // Merge live server orders with browser-saved orders (matching filter if provided)
      const byId = new Map();
      (serverOrders || []).forEach(o => byId.set(o.id, o));
      const normQ = q.replace(/\D/g, '').slice(-10);
      localOrders.forEach(o => {
        if (!byId.has(o.id)) {
          if (!q) {
            byId.set(o.id, o);
          } else {
            const normPhone = String(o.customer_phone || '').replace(/\D/g, '').slice(-10);
            if (String(o.id || '').toUpperCase() === q.toUpperCase() || (normQ && normPhone.includes(normQ))) {
              byId.set(o.id, o);
            }
          }
        }
      });

      loadedCustomerOrders = [...byId.values()].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));

      if (!loadedCustomerOrders.length) {
        list.innerHTML = `
          <div style="padding:24px;text-align:center;color:var(--muted);">
            <div style="font-size:28px;margin-bottom:6px;">📦</div>
            <p style="margin:0;">No orders found yet.</p>
            <small>Search by your phone number or Order ID (e.g. COD-20261201-5510 or UPI-...) to track live status.</small>
          </div>
        `;
        return;
      }

      list.innerHTML = loadedCustomerOrders.map(o => {
        const statusClass = 'order-status-' + (o.order_status || 'pending').toLowerCase().replace(/\s+/g, '_');
        const itemsList = (o.items || []).map(i => `${i.quantity}x ${escapeHtml(i.name)} (${money(i.price)})`).join(', ') || 'Marketplace items';
        const isUpi = o.payment_method === 'Online Payment (UPI)';
        const needsProof = isUpi && (o.payment_status === 'Awaiting Payment' || o.payment_status === 'Rejected') && o.upi_qr_url;
        const rejReason = o.latest_payment?.rejection_reason;

        return `
          <div class="order-card">
            <div class="order-head">
              <b>${escapeHtml(o.id)}</b>
              <span class="order-status-badge ${statusClass}">${escapeHtml(o.order_status || 'Pending')}</span>
            </div>
            ${buildOrderTimeline(o)}
            <div class="order-items-snippet">
              <b>Items:</b> ${itemsList}
            </div>
            <div style="font-size:12px;margin:4px 0;">
              <b>Delivery to:</b> ${escapeHtml(o.customer_name)} · ${escapeHtml(o.delivery_address)}, ${escapeHtml(o.delivery_area || '')}
            </div>
            <div class="order-foot" style="flex-wrap:wrap;gap:6px;align-items:center;">
              <span>
                <b>Payment:</b> ${escapeHtml(o.payment_method || 'Cash on Delivery (COD)')}
                ${paymentStatusBadgeHtml(o.payment_status)}
                ${o.latest_payment?.transaction_id ? `<small style="margin-left:6px;">UTR: <b>${escapeHtml(o.latest_payment.transaction_id)}</b></small>` : ''}
                ${o.coupon_code ? ` · <span style="color:#16a34a;font-weight:700;">🏷️ ${escapeHtml(o.coupon_code)} (-${money(o.discount_amount)})</span>` : ''}
              </span>
              <span style="font-weight:800;color:var(--dark);font-size:13px;">${money(o.total_amount)}</span>
            </div>
            ${o.payment_status === 'Rejected' && rejReason ? `<div style="margin-top:6px;padding:6px 9px;background:#fee2e2;color:#991b1b;border-radius:6px;font-size:11px;"><b>Payment Rejected:</b> ${escapeHtml(rejReason)}</div>` : ''}
            ${needsProof ? `<button type="button" class="primary full" data-submit-upi="${escapeAttr(o.id)}" style="margin-top:8px;padding:9px;font-size:12px;">${o.payment_status === 'Rejected' ? 'Resubmit UPI Payment Proof →' : 'Scan QR & Submit Payment Proof →'}</button>` : (isUpi && (o.payment_status === 'Awaiting Payment' || o.payment_status === 'Rejected') ? `<div style="margin-top:6px;padding:6px 9px;background:#fef3c7;color:#92400e;border-radius:6px;font-size:11px;">Vendor UPI QR is currently pending Admin approval.</div>` : '')}
          </div>
        `;
      }).join('');

      list.querySelectorAll('[data-submit-upi]').forEach(btn => {
        btn.onclick = () => {
          const ord = loadedCustomerOrders.find(x => x.id === btn.dataset.submitUpi);
          if (ord) {
            closeModal('#myOrdersDialog');
            openUpiPaymentModal({ ...ord, order_id: ord.id });
          }
        };
      });
    } catch (err) {
      list.innerHTML = `<p style="color:#b42318;padding:12px;">Could not load orders: ${escapeHtml(err.message)}</p>`;
    }
  }

  function openMyOrdersModal() {
    const preferredPhone = currentUserProfile?.phone || localStorage.getItem('mm-last-phone') || '';
    if ($('#orderLookupPhone') && !$('#orderLookupPhone').value.trim() && preferredPhone) {
      $('#orderLookupPhone').value = preferredPhone;
    }
    openModal('#myOrdersDialog');
    loadCustomerOrders($('#orderLookupPhone')?.value.trim() || '');
  }

  $('#myOrdersNav')?.addEventListener('click', openMyOrdersModal);
  $('#viewMyOrdersBtn')?.addEventListener('click', openMyOrdersModal);
  $('#lookupOrdersBtn')?.addEventListener('click', () => loadCustomerOrders($('#orderLookupPhone').value.trim()));
  $('#refreshOrdersBtn')?.addEventListener('click', () => {
    toast('Refreshing live order status…');
    loadCustomerOrders($('#orderLookupPhone')?.value.trim() || '');
  });

  // Live sync Customer Orders modal when Rider or Admin/Vendor updates delivery status
  if (typeof BroadcastChannel !== 'undefined') {
    const custOrderCh = new BroadcastChannel('maxmarket-orders');
    custOrderCh.onmessage = () => {
      if ($('#myOrdersDialog')?.open) {
        loadCustomerOrders($('#orderLookupPhone')?.value.trim() || '');
      }
    };
  }
  window.addEventListener('storage', e => {
    if (e.key === 'mm-orders-signal' && $('#myOrdersDialog')?.open) {
      loadCustomerOrders($('#orderLookupPhone')?.value.trim() || '');
    }
  });
  setInterval(() => {
    if ($('#myOrdersDialog')?.open && !document.hidden) {
      loadCustomerOrders($('#orderLookupPhone')?.value.trim() || '');
    }
  }, 6000);

  // --- Product Preview Modal ---
  function previewProduct(id) {
    const p = products.find(x => String(x.id) === String(id));
    if (!p) return;

    // Record in Recently Viewed
    recordProductView(p);

    const dlg = document.createElement('dialog');
    dlg.className = 'modal product-detail-modal';
    const isOut = p.status === 'out_of_stock' || Number(p.stock_quantity || 0) <= 0;

    const similarItems = products.filter(x => String(x.id) !== String(p.id) && (x.category_id === p.category_id || x.subcategory === p.subcategory)).slice(0, 3);

    const ratingAvg = Number(p.avg_rating || 0);
    const revCount = Number(p.review_count || 0);

    dlg.innerHTML = `
      <button class="close" aria-label="Close">×</button>
      ${p.image_url ? `<img class="detail-product-image" src="${escapeHtml(p.image_url)}" alt="${escapeHtml(p.name)}">` : ''}
      <span class="eyebrow dark">${escapeHtml(p.categories?.name || 'LOCAL FIND')}</span>
      <h2>${escapeHtml(p.name)}</h2>
      <p class="detail-vendor">
        Sold by <b>${escapeHtml(p.vendors?.name || 'Local Shop')}</b>${p.vendors?.city ? ' · ' + escapeHtml(p.vendors.city) : ''}
        <span class="rating-pill" id="modalRatingBadge" style="margin-left:8px;">★ ${revCount ? `${ratingAvg} (${revCount})` : 'New'}</span>
      </p>
      <div class="detail-price">${money(p.price)} <small style="font-size:13px;font-weight:normal;color:var(--muted);">/ ${escapeHtml(p.unit || 'piece')}</small></div>
      <p>${escapeHtml(p.description || 'Quality product sourced directly from local neighbourhood sellers.')}</p>
      
      <div class="cod-banner" style="margin:10px 0;">
        <span class="cod-icon">💵</span>
        <div>
          <b>Cash on Delivery Eligible</b>
          <p>Pay cash when this item is delivered to your doorstep.</p>
        </div>
      </div>

      <p class="detail-stock">
        ${!isOut ? `In stock · ${Number(p.stock_quantity)} ${escapeHtml(p.unit || 'piece')}s available` : '<span style="color:#b42318;font-weight:bold;">Currently out of stock</span>'}
      </p>

      <div style="display:flex;align-items:center;gap:12px;margin:14px 0;">
        <label style="font-size:13px;font-weight:700;">Quantity:</label>
        <div class="cart-item-qty">
          <button type="button" class="qty-btn" id="modalQtyDec">−</button>
          <span class="qty-num" id="modalQtyNum" style="font-size:14px;min-width:24px;">1</span>
          <button type="button" class="qty-btn" id="modalQtyInc">+</button>
        </div>
      </div>

      <div class="product-action-row" style="margin-top:14px;">
        <button type="button" class="add-cart-btn" id="modalAddCart" ${isOut ? 'disabled' : ''}>
          🛒 Add to Cart
        </button>
        <button type="button" class="order-cod-btn" id="modalBuyCod" ${isOut ? 'disabled' : ''}>
          ⚡ Order Now (COD)
        </button>
      </div>

      <button class="secondary full detail-like" style="margin-top:10px;">
        ${liked.includes(String(p.id)) ? '♥ Saved in Wishlist' : '♡ Save to Wishlist'}
      </button>

      <!-- Customer Reviews & Ratings -->
      <div class="reviews-box">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span class="eyebrow dark">⭐ CUSTOMER REVIEWS & RATINGS</span>
          <small id="modalReviewSummary" style="font-weight:700;color:var(--ink);">${revCount ? `${ratingAvg}/5 ★ (${revCount} reviews)` : 'No reviews yet'}</small>
        </div>
        <div id="modalReviewsList" style="max-height:170px;overflow-y:auto;margin-bottom:10px;">
          <p class="muted" style="font-size:11px;">Loading reviews…</p>
        </div>
        <div style="background:#f8fafc;border:1px solid var(--line);border-radius:10px;padding:10px;">
          <b style="font-size:12px;display:block;">Write a Review</b>
          <div class="star-picker" id="modalStarPicker">
            ${[1, 2, 3, 4, 5].map(n => `<button type="button" class="star-pick-btn active" data-star="${n}">★</button>`).join('')}
          </div>
          <input id="modalReviewName" placeholder="Your name (optional)" value="${escapeHtml(currentUserProfile?.full_name || '')}" style="width:100%;padding:6px 8px;font-size:11px;margin:4px 0;border:1px solid var(--line);border-radius:6px;">
          <textarea id="modalReviewComment" rows="2" placeholder="Share your experience with quality & delivery…" style="width:100%;padding:6px 8px;font-size:11px;margin:4px 0;border:1px solid var(--line);border-radius:6px;"></textarea>
          <button type="button" id="submitReviewBtn" class="primary" style="padding:7px 14px;font-size:11px;margin-top:4px;">Post Review</button>
        </div>
      </div>

      ${similarItems.length ? `
        <div style="margin-top:20px;border-top:1px solid var(--line);padding-top:14px;">
          <span class="eyebrow dark" style="margin-bottom:8px;display:block;">✨ SIMILAR & RECOMMENDED</span>
          <div style="display:flex;gap:10px;overflow-x:auto;padding-bottom:6px;">
            ${similarItems.map(sim => `
              <div style="flex:0 0 135px;border:1px solid var(--line);border-radius:8px;padding:8px;background:#f8fafc;text-align:left;">
                <img src="${escapeHtml(sim.image_url || 'assets/hero-poster.svg')}" style="width:100%;height:70px;object-fit:cover;border-radius:4px;margin-bottom:4px;">
                <b style="font-size:11px;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(sim.name)}</b>
                <span style="font-size:11px;color:#087c3c;font-weight:700;">${money(sim.price)}</span>
                <button type="button" class="add-cart-btn" data-similar-add="${escapeHtml(sim.id)}" style="padding:4px 6px;font-size:10px;margin-top:6px;width:100%;">+ Cart</button>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}
    `;

    document.body.appendChild(dlg);

    // Reviews logic inside modal
    let chosenRating = 5;
    const starBtns = dlg.querySelectorAll('#modalStarPicker .star-pick-btn');
    starBtns.forEach(btn => {
      btn.onclick = () => {
        chosenRating = Number(btn.dataset.star);
        starBtns.forEach(b => b.classList.toggle('active', Number(b.dataset.star) <= chosenRating));
      };
    });

    async function refreshModalReviews() {
      const listEl = dlg.querySelector('#modalReviewsList');
      try {
        const data = await window.mmApiFetch(`/products/${encodeURIComponent(p.id)}/reviews`);
        const revs = data.reviews || [];
        p.avg_rating = data.avg_rating || 0;
        p.review_count = data.review_count || 0;
        const badge = dlg.querySelector('#modalRatingBadge');
        const summary = dlg.querySelector('#modalReviewSummary');
        if (badge) badge.textContent = p.review_count ? `★ ${p.avg_rating} (${p.review_count})` : '★ New';
        if (summary) summary.textContent = p.review_count ? `${p.avg_rating}/5 ★ (${p.review_count} reviews)` : 'No reviews yet';

        if (!revs.length) {
          listEl.innerHTML = '<p class="muted" style="font-size:11px;margin:4px 0;">Be the first to review this product!</p>';
          return;
        }
        listEl.innerHTML = revs.map(r => `
          <div class="review-item">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:3px;">
              <b>${escapeHtml(r.user_name)}</b>
              <span style="color:#f59e0b;font-weight:800;">${'★'.repeat(Number(r.rating || 5))}${'☆'.repeat(5 - Number(r.rating || 5))}</span>
            </div>
            <div style="color:var(--ink);line-height:1.4;">${escapeHtml(r.comment || 'Verified purchase')}</div>
          </div>
        `).join('');
      } catch {
        listEl.innerHTML = '<p class="muted" style="font-size:11px;">Could not load reviews right now.</p>';
      }
    }
    refreshModalReviews();

    dlg.querySelector('#submitReviewBtn').onclick = async () => {
      const submitBtn = dlg.querySelector('#submitReviewBtn');
      const comment = dlg.querySelector('#modalReviewComment').value.trim();
      const userName = dlg.querySelector('#modalReviewName').value.trim();
      submitBtn.disabled = true;
      submitBtn.textContent = 'Posting…';
      try {
        const res = await window.mmApiFetch(`/products/${encodeURIComponent(p.id)}/reviews`, {
          method: 'POST',
          body: { rating: chosenRating, comment, user_name: userName }
        });
        dlg.querySelector('#modalReviewComment').value = '';
        p.avg_rating = res.avg_rating;
        p.review_count = res.review_count;
        toast('Thank you! Your review has been posted.');
        await refreshModalReviews();
        renderProducts();
      } catch (err) {
        toast('Could not post review: ' + err.message);
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Post Review';
      }
    };

    dlg.querySelectorAll('[data-similar-add]').forEach(btn => {
      btn.onclick = () => {
        const sim = products.find(x => String(x.id) === String(btn.dataset.similarAdd));
        if (sim) addToCart(sim, 1);
      };
    });

    let modalQty = 1;
    dlg.querySelector('#modalQtyDec').onclick = () => {
      if (modalQty > 1) { modalQty--; dlg.querySelector('#modalQtyNum').textContent = modalQty; }
    };
    dlg.querySelector('#modalQtyInc').onclick = () => {
      if (modalQty < Number(p.stock_quantity || 99)) {
        modalQty++;
        dlg.querySelector('#modalQtyNum').textContent = modalQty;
      }
    };

    dlg.querySelector('#modalAddCart').onclick = () => {
      addToCart(p, modalQty);
      dlg.close();
      dlg.remove();
    };

    dlg.querySelector('#modalBuyCod').onclick = () => {
      addToCart(p, modalQty, false);
      dlg.close();
      dlg.remove();
      loadAvailableCouponChips();
      renderCartModal();
      openModal('#cartDialog');
    };

    dlg.querySelector('.close').onclick = () => { dlg.close(); dlg.remove(); };

    dlg.querySelector('.detail-like').onclick = async () => {
      await toggleWishlistItem(p.id);
      dlg.querySelector('.detail-like').textContent = liked.includes(String(p.id)) ? '♥ Saved in Wishlist' : '♡ Save to Wishlist';
    };

    dlg.addEventListener('click', e => { if (e.target === dlg) { dlg.close(); dlg.remove(); } });
    dlg.showModal();
  }

  // --- Wishlist Management (Local + Firebase Sync) ---
  function updateWishlistBadge() {
    const badge = $('#wishlistBadge');
    if (badge) badge.textContent = liked.length;
    const modalCount = $('#wishlistModalCount');
    if (modalCount) modalCount.textContent = liked.length;
    localStorage.setItem('mm-wishlist', JSON.stringify(liked));
  }

  async function toggleWishlistItem(productId) {
    const id = String(productId);
    const exists = liked.includes(id);
    if (exists) {
      if (firebaseUser) {
        try { await window.mmApiFetch(`/customer/saved/${encodeURIComponent(id)}`, { method: 'DELETE' }); } catch {}
      }
      liked = liked.filter(x => x !== id);
      toast('Removed from wishlist.');
    } else {
      if (firebaseUser) {
        try { await window.mmApiFetch('/customer/saved', { method: 'POST', body: { product_id: id } }); } catch {}
      }
      liked.push(id);
      toast('Saved to your wishlist!');
    }
    updateWishlistBadge();
    renderProducts();
  }

  function renderWishlistModal() {
    const container = $('#wishlistItemsContainer');
    if (!container) return;
    updateWishlistBadge();

    const wishlistProducts = products.filter(p => liked.includes(String(p.id)));

    if (!wishlistProducts.length) {
      container.innerHTML = `
        <div style="padding:32px 16px;text-align:center;color:var(--muted);">
          <div style="font-size:36px;margin-bottom:8px;">❤️</div>
          <p style="margin:0;font-size:14px;font-weight:700;color:var(--ink);">Your wishlist is empty</p>
          <p style="margin:6px 0 0;font-size:12px;">Click the heart icon ♡ on any product card to save items for later Cash on Delivery checkout.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = wishlistProducts.map(p => {
      const vendor = p.vendors?.name || p.vendor_name || 'Local shop';
      const unavailable = p.status === 'out_of_stock' || Number(p.stock_quantity || 0) <= 0;
      return `
        <div class="wishlist-item-card">
          <img class="wishlist-item-thumb" src="${escapeHtml(p.image_url || 'assets/hero-poster.svg')}" alt="${escapeHtml(p.name)}">
          <div class="wishlist-item-info">
            <b>${escapeHtml(p.name)}</b>
            <span>⌂ ${escapeHtml(vendor)}</span>
            <div style="margin-top:4px;display:flex;align-items:center;gap:8px;">
              <span class="wishlist-item-price">${money(p.price)}</span>
              <span class="stock-tag ${unavailable ? 'out' : ''}" style="font-size:10px;padding:2px 6px;">${unavailable ? 'Out of stock' : 'COD'}</span>
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;align-items:flex-end;">
            <button type="button" class="add-cart-btn" data-wishlist-add="${escapeHtml(p.id)}" ${unavailable ? 'disabled' : ''} style="padding:6px 12px;font-size:11px;margin:0;">
              🛒 Add to Cart
            </button>
            <button type="button" data-wishlist-remove="${escapeHtml(p.id)}" style="background:transparent;border:0;color:#dc2626;font-size:11px;cursor:pointer;padding:2px 4px;text-decoration:underline;">
              Remove
            </button>
          </div>
        </div>
      `;
    }).join('');

    container.querySelectorAll('[data-wishlist-add]').forEach(btn => {
      btn.onclick = () => {
        const p = products.find(x => String(x.id) === String(btn.dataset.wishlistAdd));
        if (p) addToCart(p, 1);
      };
    });

    container.querySelectorAll('[data-wishlist-remove]').forEach(btn => {
      btn.onclick = async () => {
        await toggleWishlistItem(btn.dataset.wishlistRemove);
        renderWishlistModal();
      };
    });
  }

  // --- Product Comparison Management ---
  function updateCompareUI() {
    const badge = $('#compareBadge');
    if (badge) badge.textContent = comparedIds.length;
    const modalCount = $('#compareModalCount');
    if (modalCount) modalCount.textContent = comparedIds.length;
    const bar = $('#floatingCompareBar');
    const floatCount = $('#floatingCompareCount');
    if (floatCount) floatCount.textContent = comparedIds.length;
    if (bar) {
      bar.classList.toggle('hidden', comparedIds.length === 0);
    }
    localStorage.setItem('mm-compared', JSON.stringify(comparedIds));

    $$('.product-compare-btn').forEach(btn => {
      const pid = String(btn.dataset.compare);
      const isComp = comparedIds.includes(pid);
      btn.classList.toggle('active', isComp);
      btn.innerHTML = isComp ? '⚖️ Comparing' : '⚖️ Compare';
    });
  }

  function toggleCompareProduct(productId) {
    const id = String(productId);
    const idx = comparedIds.indexOf(id);
    if (idx > -1) {
      comparedIds.splice(idx, 1);
      toast('Removed from comparison.');
    } else {
      if (comparedIds.length >= 4) {
        toast('You can compare up to 4 products at a time.');
        return;
      }
      comparedIds.push(id);
      const p = products.find(x => String(x.id) === id);
      toast(`Added "${p ? p.name : 'Product'}" to comparison.`);
    }
    updateCompareUI();
  }

  function renderCompareModal() {
    const container = $('#compareTableContainer');
    if (!container) return;
    updateCompareUI();

    const compProducts = products.filter(p => comparedIds.includes(String(p.id)));
    if (!compProducts.length) {
      container.innerHTML = `
        <div style="padding:40px 16px;text-align:center;color:var(--muted);">
          <div style="font-size:36px;margin-bottom:8px;">⚖️</div>
          <p style="margin:0;font-size:14px;font-weight:700;color:var(--ink);">No products selected for comparison</p>
          <p style="margin:6px 0 0;font-size:12px;">Click "⚖️ Compare" on product cards to compare up to 4 items side by side.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = `
      <table class="compare-table" style="min-width:${compProducts.length * 195 + 120}px;">
        <thead>
          <tr>
            <th>Feature</th>
            ${compProducts.map(p => `
              <th>
                <div style="position:relative;text-align:center;">
                  <button type="button" data-compare-remove="${escapeHtml(p.id)}" style="position:absolute;top:-4px;right:-4px;background:#ef4444;color:#fff;border:0;border-radius:50%;width:20px;height:20px;font-size:11px;line-height:20px;padding:0;cursor:pointer;" title="Remove">✕</button>
                  <img src="${escapeHtml(p.image_url || 'assets/hero-poster.svg')}" alt="${escapeHtml(p.name)}" style="width:90px;height:90px;object-fit:cover;border-radius:8px;border:1px solid var(--line);margin:0 auto 8px;display:block;">
                  <strong style="display:block;font-size:13px;line-height:1.3;color:var(--ink);">${escapeHtml(p.name)}</strong>
                </div>
              </th>
            `).join('')}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th>Price (COD)</th>
            ${compProducts.map(p => `<td style="font-size:15px;font-weight:800;color:#0b3d91;text-align:center;">${money(p.price)}</td>`).join('')}
          </tr>
          <tr>
            <th>Customer Rating</th>
            ${compProducts.map(p => `<td style="text-align:center;"><span class="rating-pill">★ ${p.review_count ? `${p.avg_rating} (${p.review_count})` : 'New'}</span></td>`).join('')}
          </tr>
          <tr>
            <th>Category</th>
            ${compProducts.map(p => `<td style="text-align:center;">${escapeHtml(p.categories?.name || 'Local find')}</td>`).join('')}
          </tr>
          <tr>
            <th>Vendor / Shop</th>
            ${compProducts.map(p => `<td style="text-align:center;font-weight:600;">⌂ ${escapeHtml(p.vendors?.name || p.vendor_name || 'Local Shop')}</td>`).join('')}
          </tr>
          <tr>
            <th>Location</th>
            ${compProducts.map(p => `<td style="text-align:center;color:var(--muted);">📍 ${escapeHtml(p.vendors?.city || 'Moodbidri, Mangaluru')}</td>`).join('')}
          </tr>
          <tr>
            <th>Availability</th>
            ${compProducts.map(p => {
              const out = p.status === 'out_of_stock' || Number(p.stock_quantity || 0) <= 0;
              return `<td style="text-align:center;"><span class="stock-tag ${out ? 'out' : ''}">${out ? 'Out of stock' : 'In Stock (COD)'}</span></td>`;
            }).join('')}
          </tr>
          <tr>
            <th>Description</th>
            ${compProducts.map(p => `<td style="color:var(--muted);font-size:11px;line-height:1.4;">${escapeHtml(p.description || '')}</td>`).join('')}
          </tr>
          <tr>
            <th>Action</th>
            ${compProducts.map(p => {
              const out = p.status === 'out_of_stock' || Number(p.stock_quantity || 0) <= 0;
              return `<td style="text-align:center;"><button type="button" class="add-cart-btn" data-compare-add="${escapeHtml(p.id)}" ${out ? 'disabled' : ''} style="width:100%;padding:8px 10px;font-size:12px;margin:0;">🛒 Add to Cart</button></td>`;
            }).join('')}
          </tr>
        </tbody>
      </table>
    `;

    container.querySelectorAll('[data-compare-add]').forEach(btn => {
      btn.onclick = () => {
        const p = products.find(x => String(x.id) === String(btn.dataset.compareAdd));
        if (p) addToCart(p, 1);
      };
    });
    container.querySelectorAll('[data-compare-remove]').forEach(btn => {
      btn.onclick = () => {
        toggleCompareProduct(btn.dataset.compareRemove);
        renderCompareModal();
      };
    });
  }

  // --- Catalog Rendering & Filtering ---
  function renderCategoryOptions() {
    const filter = $('#filterCategory');
    if (!filter) return;
    const current = filter.value;
    filter.innerHTML = '<option value="All">All Categories</option>' +
      categories.map(c => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`).join('');
    filter.value = current || 'All';
  }

  function renderProducts() {
    const grid = $('#productGrid');
    if (!grid) return;

    let list = [...products];

    if (activeCategory && activeCategory !== 'All') {
      list = list.filter(p => (p.categories?.name || '').toLowerCase() === activeCategory.toLowerCase());
    }

    if (query) {
      const q = query.toLowerCase();
      list = list.filter(p =>
        (p.name || '').toLowerCase().includes(q) ||
        (p.description || '').toLowerCase().includes(q) ||
        (p.vendors?.name || '').toLowerCase().includes(q) ||
        (p.subcategory || '').toLowerCase().includes(q)
      );
    }

    const sort = $('#sortProducts')?.value || 'newest';
    if (sort === 'price-low') list.sort((a, b) => Number(a.price) - Number(b.price));
    else if (sort === 'price-high') list.sort((a, b) => Number(b.price) - Number(a.price));
    else list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    const limit = $('#showCount')?.value || 'all';
    if (limit !== 'all') {
      list = list.slice(0, Number(limit));
    }

    if (!list.length) {
      grid.innerHTML = `
        <div class="catalog-empty" style="grid-column:1/-1;">
          <div style="font-size:36px;margin-bottom:8px;">⌕</div>
          <h3>No products found</h3>
          <p>Try another search or category. Cash on Delivery is available for all catalog items.</p>
          <button class="primary" id="clearFilters">Clear filters</button>
        </div>
      `;
      $('#clearFilters').onclick = () => {
        query = '';
        $('#searchInput').value = '';
        if ($('#catalogSearchInput')) $('#catalogSearchInput').value = '';
        setCategory('All');
      };
      return;
    }

    grid.innerHTML = list.map(p => {
      const cat = p.categories?.name || 'Local find';
      const vendor = p.vendors?.name || 'Local shop';
      const isLiked = liked.includes(String(p.id));
      const isCompared = comparedIds.includes(String(p.id));
      const unavailable = p.status === 'out_of_stock' || Number(p.stock_quantity || 0) <= 0;
      const revCount = Number(p.review_count || 0);
      const avgRating = Number(p.avg_rating || 0);

      return `
        <article class="live-product-card">
          <button class="live-product-image" data-preview="${escapeHtml(p.id)}" aria-label="Preview ${escapeHtml(p.name)}">
            ${p.image_url ? `<img loading="lazy" src="${escapeHtml(p.image_url)}" alt="${escapeHtml(p.name)}">` : '<span class="no-product-image">📦</span>'}
            <span class="product-category-badge">${escapeHtml(cat)}</span>
          </button>
          <button class="product-like ${isLiked ? 'liked' : ''}" data-like="${escapeHtml(p.id)}" aria-label="${isLiked ? 'Unlike' : 'Like'} ${escapeHtml(p.name)}">
            ${isLiked ? '♥' : '♡'}
          </button>
          <div class="live-product-body">
            <button class="live-product-name" data-preview="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button>
            <p class="live-product-vendor">
              ⌂ ${escapeHtml(vendor)}${p.vendors?.city ? ' · ' + escapeHtml(p.vendors.city) : ''}
              ${revCount ? `<span class="rating-pill" style="margin-left:4px;">★ ${avgRating} (${revCount})</span>` : ''}
            </p>
            <div class="live-product-bottom">
              <strong>${money(p.price)}</strong>
              <span class="stock-tag ${unavailable ? 'out' : ''}">${unavailable ? 'Out of stock' : 'In stock (COD)'}</span>
            </div>
            <p class="live-product-description">${escapeHtml(p.description || 'Fresh local product.')}</p>
            
            <div class="product-action-row">
              <button class="add-cart-btn" data-add-cart="${escapeHtml(p.id)}" ${unavailable ? 'disabled' : ''}>
                🛒 Cart
              </button>
              <button class="order-cod-btn" data-buy-cod="${escapeHtml(p.id)}" ${unavailable ? 'disabled' : ''}>
                ⚡ Order (COD)
              </button>
            </div>
            <button type="button" class="product-compare-btn ${isCompared ? 'active' : ''}" data-compare="${escapeHtml(p.id)}" style="margin-top:6px;width:100%;">
              ⚖️ ${isCompared ? 'Comparing' : 'Compare'}
            </button>
          </div>
        </article>
      `;
    }).join('');

    grid.querySelectorAll('[data-preview]').forEach(btn => {
      btn.onclick = () => previewProduct(btn.dataset.preview);
    });

    grid.querySelectorAll('[data-add-cart]').forEach(btn => {
      btn.onclick = e => {
        e.stopPropagation();
        const p = products.find(x => String(x.id) === String(btn.dataset.addCart));
        if (p) addToCart(p, 1);
      };
    });

    grid.querySelectorAll('[data-buy-cod]').forEach(btn => {
      btn.onclick = e => {
        e.stopPropagation();
        const p = products.find(x => String(x.id) === String(btn.dataset.buyCod));
        if (p) {
          addToCart(p, 1, false);
          loadAvailableCouponChips();
          renderCartModal();
          openModal('#cartDialog');
        }
      };
    });

    grid.querySelectorAll('[data-compare]').forEach(btn => {
      btn.onclick = e => {
        e.stopPropagation();
        toggleCompareProduct(btn.dataset.compare);
      };
    });

    grid.querySelectorAll('[data-like]').forEach(btn => {
      btn.onclick = async e => {
        e.stopPropagation();
        await toggleWishlistItem(btn.dataset.like);
      };
    });
  }

  async function loadCatalog() {
    const grid = $('#productGrid');
    try {
      $('#resultsMessage').textContent = 'Loading live product catalog…';
      const [prodsRes, catsRes] = await Promise.all([
        window.mmApiFetch('/products'),
        window.mmApiFetch('/categories')
      ]);

      products = prodsRes || [];
      categories = catsRes || [];

      renderCategoryOptions();
      renderProducts();
      renderRecentlyViewedShelf();
      loadRecommendations();
      $('#resultsMessage').textContent = `Showing ${products.length} live products available for Cash on Delivery.`;
    } catch (err) {
      console.error('Catalog load failed:', err);
      grid.innerHTML = `
        <div class="catalog-empty" style="grid-column:1/-1;">
          <div>!</div>
          <h3>Catalog couldn't connect</h3>
          <p>${escapeHtml(err.message || 'Could not connect to backend.')}</p>
          <button class="primary" id="retryCatalog">Try again</button>
        </div>
      `;
      $('#retryCatalog').onclick = loadCatalog;
      $('#resultsMessage').textContent = 'Unable to connect to product catalog.';
    }
  }

  function setCategory(cat) {
    activeCategory = cat || 'All';
    $$('.category-card').forEach(b => {
      const match = (b.dataset.category || 'All').toLowerCase() === activeCategory.toLowerCase();
      b.classList.toggle('active', match);
    });
    const filter = $('#filterCategory');
    if (filter) filter.value = activeCategory;
    renderProducts();
  }

  // --- Category Track & Event Listeners ---
  $$('.category-card').forEach(b => {
    b.addEventListener('click', () => {
      setCategory(b.dataset.category);
      $('#discover').scrollIntoView({ behavior: 'smooth' });
    });
  });

  const search = () => {
    query = $('#searchInput').value.trim();
    if ($('#catalogSearchInput')) $('#catalogSearchInput').value = query;
    renderProducts();
    $('#discover').scrollIntoView({ behavior: 'smooth' });
  };
  $('#searchBtn').addEventListener('click', search);
  $('#searchInput').addEventListener('keydown', e => { if (e.key === 'Enter') search(); });

  const catalogSearch = () => {
    query = $('#catalogSearchInput')?.value.trim() || '';
    $('#searchInput').value = query;
    renderProducts();
  };
  if ($('#catalogSearchBtn')) $('#catalogSearchBtn').addEventListener('click', catalogSearch);
  if ($('#catalogSearchInput')) $('#catalogSearchInput').addEventListener('keydown', e => { if (e.key === 'Enter') catalogSearch(); });

  if ($('#filterCategory')) $('#filterCategory').addEventListener('change', e => setCategory(e.target.value));
  if ($('#sortProducts')) $('#sortProducts').addEventListener('change', renderProducts);
  if ($('#showCount')) $('#showCount').addEventListener('change', renderProducts);

  if ($('#exploreBtn')) $('#exploreBtn').addEventListener('click', () => $('#discover')?.scrollIntoView({ behavior: 'smooth' }));
  if ($('#allShopsBtn')) $('#allShopsBtn').addEventListener('click', () => {
    $('#searchInput')?.focus();
    $('#discover')?.scrollIntoView({ behavior: 'smooth' });
  });
  if ($('#adminLink')) $('#adminLink').addEventListener('click', () => location.href = 'admin.html');

  if ($('#howBtn')) $('#howBtn').addEventListener('click', () => openModal('#howDialog'));
  if ($('#howDone')) $('#howDone').addEventListener('click', () => {
    closeModal('#howDialog');
    $('#discover')?.scrollIntoView({ behavior: 'smooth' });
  });

  if ($('#catPrev')) $('#catPrev').addEventListener('click', () => $('#categoryTrack')?.scrollBy({ left: -360, behavior: 'smooth' }));
  if ($('#catNext')) $('#catNext').addEventListener('click', () => $('#categoryTrack')?.scrollBy({ left: 360, behavior: 'smooth' }));

  const video = $('#heroVideo');
  if (video && $('#pauseBtn')) {
    $('#pauseBtn').addEventListener('click', () => {
      if (video.paused) { video.play().catch(() => {}); $('#pauseBtn').textContent = 'Ⅱ Pause video'; }
      else { video.pause(); $('#pauseBtn').textContent = '▶ Play video'; }
    });
  }
  if (video && $('#muteBtn')) {
    $('#muteBtn').addEventListener('click', () => {
      video.muted = !video.muted;
      $('#muteBtn').textContent = video.muted ? '♫ Sound off' : '♫ Sound on';
      if (!video.muted) video.play().catch(() => toast('Click video to enable sound.'));
    });
  }

  // =========================================================================
  // 1. RECENTLY VIEWED PRODUCTS
  // =========================================================================
  function getRecentlyViewed() {
    try {
      return JSON.parse(localStorage.getItem('mm_recently_viewed') || '[]');
    } catch {
      return [];
    }
  }

  function recordProductView(product) {
    if (!product || !product.id) return;
    let list = getRecentlyViewed();
    list = list.filter(item => String(item.id) !== String(product.id));
    list.unshift({
      id: product.id,
      name: product.name,
      price: product.price,
      unit: product.unit || 'piece',
      image_url: product.image_url || '',
      category_name: product.categories?.name || product.category_name || 'General',
      vendor_name: product.vendors?.name || product.vendor_name || 'Local Shop',
      viewed_at: Date.now()
    });
    if (list.length > 20) list = list.slice(0, 20);
    localStorage.setItem('mm_recently_viewed', JSON.stringify(list));
    renderRecentlyViewedShelf();
    loadRecommendations();
  }

  function renderRecentlyViewedShelf() {
    const section = $('#recentlyViewedSection');
    const track = $('#recentlyViewedTrack');
    if (!section || !track) return;

    const list = getRecentlyViewed();
    if (!list.length) {
      section.classList.add('hidden');
      return;
    }

    section.classList.remove('hidden');
    track.innerHTML = list.map(item => `
      <div class="shelf-card">
        <img class="shelf-card-img" src="${escapeHtml(item.image_url || 'assets/hero-poster.svg')}" alt="${escapeHtml(item.name)}" data-preview="${escapeHtml(item.id)}" loading="lazy">
        <div class="shelf-card-body">
          <span class="product-category-badge" style="position:static;display:inline-block;margin-bottom:6px;width:fit-content;">${escapeHtml(item.category_name)}</span>
          <button type="button" class="shelf-card-title" data-preview="${escapeHtml(item.id)}">${escapeHtml(item.name)}</button>
          <div class="shelf-card-vendor">⌂ ${escapeHtml(item.vendor_name)}</div>
          <div class="shelf-card-price">${money(item.price)}</div>
          <div class="shelf-card-actions">
            <button type="button" class="add-cart-btn" data-recent-cart="${escapeHtml(item.id)}">🛒 Cart</button>
            <button type="button" class="order-cod-btn" data-recent-cod="${escapeHtml(item.id)}">⚡ COD</button>
          </div>
        </div>
      </div>
    `).join('');

    track.querySelectorAll('[data-preview]').forEach(el => {
      el.onclick = () => previewProduct(el.dataset.preview);
    });
    track.querySelectorAll('[data-recent-cart]').forEach(el => {
      el.onclick = () => {
        const pid = el.dataset.recentCart;
        const p = products.find(x => String(x.id) === String(pid)) || list.find(x => String(x.id) === String(pid));
        if (p) addToCart(p, 1);
      };
    });
    track.querySelectorAll('[data-recent-cod]').forEach(el => {
      el.onclick = () => {
        const pid = el.dataset.recentCod;
        const p = products.find(x => String(x.id) === String(pid)) || list.find(x => String(x.id) === String(pid));
        if (p) {
          addToCart(p, 1, false);
          renderCartModal();
          openModal('#cartDialog');
        }
      };
    });
  }

  $('#clearRecentBtn')?.addEventListener('click', () => {
    localStorage.removeItem('mm_recently_viewed');
    renderRecentlyViewedShelf();
    loadRecommendations();
    toast('Browsing history cleared.');
  });
  $('#recentPrev')?.addEventListener('click', () => $('#recentlyViewedTrack')?.scrollBy({ left: -320, behavior: 'smooth' }));
  $('#recentNext')?.addEventListener('click', () => $('#recentlyViewedTrack')?.scrollBy({ left: 320, behavior: 'smooth' }));

  // =========================================================================
  // 2. AUTO RECOMMENDATIONS (RECENTLY VIEWED AFFINITY)
  // =========================================================================
  async function loadRecommendations() {
    const track = $('#recommendationsTrack');
    if (!track) return;

    const recent = getRecentlyViewed();
    const viewedIds = recent.map(x => x.id);

    try {
      const res = await window.mmApiFetch('/ai/recommendations', {
        method: 'POST',
        body: { viewed_ids: viewedIds, limit: 8 }
      });
      const recs = res.recommendations || [];
      if (!recs.length) {
        track.innerHTML = '<p class="results-message" style="margin:12px 6px;">Browse products to see personalized AI recommendations here.</p>';
        return;
      }

      track.innerHTML = recs.map(item => {
        const cat = item.categories?.name || item.category_name || 'Local find';
        const vendor = item.vendors?.name || item.vendor_name || 'Local shop';
        const reason = item.recommendation_reason || 'Recommended based on your interest';

        return `
          <div class="shelf-card">
            <img class="shelf-card-img" src="${escapeHtml(item.image_url || 'assets/hero-poster.svg')}" alt="${escapeHtml(item.name)}" data-preview="${escapeHtml(item.id)}" loading="lazy">
            <div class="shelf-card-body">
              <span class="ai-reason-pill" title="${escapeHtml(reason)}">✨ ${escapeHtml(reason)}</span>
              <button type="button" class="shelf-card-title" data-preview="${escapeHtml(item.id)}">${escapeHtml(item.name)}</button>
              <div class="shelf-card-vendor">⌂ ${escapeHtml(vendor)}</div>
              <div class="shelf-card-price">${money(item.price)}</div>
              <div class="shelf-card-actions">
                <button type="button" class="add-cart-btn" data-rec-cart="${escapeHtml(item.id)}">🛒 Cart</button>
                <button type="button" class="order-cod-btn" data-rec-cod="${escapeHtml(item.id)}">⚡ COD</button>
              </div>
            </div>
          </div>
        `;
      }).join('');

      track.querySelectorAll('[data-preview]').forEach(el => {
        el.onclick = () => previewProduct(el.dataset.preview);
      });
      track.querySelectorAll('[data-rec-cart]').forEach(el => {
        el.onclick = () => {
          const p = products.find(x => String(x.id) === String(el.dataset.recCart));
          if (p) addToCart(p, 1);
        };
      });
      track.querySelectorAll('[data-rec-cod]').forEach(el => {
        el.onclick = () => {
          const p = products.find(x => String(x.id) === String(el.dataset.recCod));
          if (p) {
            addToCart(p, 1, false);
            renderCartModal();
            openModal('#cartDialog');
          }
        };
      });
    } catch (err) {
      console.warn('AI Recommendations load note:', err);
    }
  }

  $('#recsPrev')?.addEventListener('click', () => $('#recommendationsTrack')?.scrollBy({ left: -320, behavior: 'smooth' }));
  $('#recsNext')?.addEventListener('click', () => $('#recommendationsTrack')?.scrollBy({ left: 320, behavior: 'smooth' }));

  // =========================================================================
  // 3. AI IMAGE SEARCH (VISUAL RECOGNITION)
  // =========================================================================
  function initImageSearch() {
    const openBtn1 = $('#imageSearchBtn');
    const openBtn2 = $('#catalogImageSearchBtn');
    const dropzone = $('#imageDropzone');
    const fileInput = $('#imageFileInput');
    const statusBox = $('#imageSearchStatus');
    const previewThumb = $('#imageSearchPreviewThumb');
    const statusTitle = $('#imageSearchStatusTitle');
    const statusSub = $('#imageSearchStatusSub');
    const applyBtn = $('#applyImageSearchBtn');

    const openDialog = () => {
      statusBox.classList.add('hidden');
      applyBtn.classList.add('hidden');
      openModal('#imageSearchDialog');
    };

    if (openBtn1) openBtn1.onclick = openDialog;
    if (openBtn2) openBtn2.onclick = openDialog;

    if (dropzone && fileInput) {
      dropzone.onclick = () => fileInput.click();
      dropzone.ondragover = e => { e.preventDefault(); dropzone.classList.add('dragover'); };
      dropzone.ondragleave = () => dropzone.classList.remove('dragover');
      dropzone.ondrop = e => {
        e.preventDefault();
        dropzone.classList.remove('dragover');
        if (e.dataTransfer.files && e.dataTransfer.files[0]) {
          processImageFile(e.dataTransfer.files[0]);
        }
      };
      fileInput.onchange = () => {
        if (fileInput.files && fileInput.files[0]) {
          processImageFile(fileInput.files[0]);
        }
      };
    }

    async function processImageFile(file) {
      statusBox.classList.remove('hidden');
      applyBtn.classList.add('hidden');
      statusTitle.textContent = 'Analyzing image with AI…';
      statusSub.textContent = 'Detecting category, visual features & matching catalog items';

      const reader = new FileReader();
      reader.onload = async e => {
        const dataUrl = e.target.result;
        previewThumb.src = dataUrl;
        previewThumb.style.display = 'block';

        try {
          const res = await window.mmApiFetch('/ai/image-search', {
            method: 'POST',
            body: { image: dataUrl, filename: file.name }
          });
          handleVisualSearchResults(res, dataUrl);
        } catch (err) {
          statusTitle.textContent = 'Image search failed';
          statusSub.textContent = err.message || 'Please try another photo';
        }
      };
      reader.readAsDataURL(file);
    }

    $$('.image-sample-chip').forEach(btn => {
      btn.onclick = async () => {
        const q = btn.dataset.sampleQuery;
        const imgUrl = btn.dataset.sampleImg;
        statusBox.classList.remove('hidden');
        previewThumb.src = imgUrl;
        previewThumb.style.display = 'block';
        statusTitle.textContent = `Analyzing ${btn.textContent.trim()}…`;
        statusSub.textContent = 'Matching with visual catalogue…';

        try {
          const res = await window.mmApiFetch('/ai/image-search', {
            method: 'POST',
            body: { image: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP...', filename: `${q}.jpg` }
          });
          handleVisualSearchResults(res, imgUrl);
        } catch (err) {
          statusTitle.textContent = 'Match complete';
          statusSub.textContent = `Found catalog items for ${q}`;
          applyBtn.classList.remove('hidden');
          applyBtn.textContent = 'View Matches →';
          applyBtn.onclick = () => {
            closeModal('#imageSearchDialog');
            query = q;
            $('#searchInput').value = q;
            renderProducts();
            $('#discover').scrollIntoView({ behavior: 'smooth' });
          };
        }
      };
    });

    function handleVisualSearchResults(res, thumbUrl) {
      const detected = res.detected || {};
      const matches = res.matches || [];

      statusTitle.textContent = `✨ Identified: ${detected.detected_item || 'Product'} (${detected.category || 'General'})`;
      statusSub.textContent = `Found ${matches.length} matching products with visual similarity!`;
      applyBtn.classList.remove('hidden');
      applyBtn.textContent = `View ${matches.length} Visual Matches in Catalog →`;

      applyBtn.onclick = () => {
        closeModal('#imageSearchDialog');
        applyVisualSearchMatches(matches, detected);
      };
    }

    function applyVisualSearchMatches(matches, detected) {
      if (!matches.length) {
        toast('No direct matches found. Try another photo or keyword.');
        return;
      }
      query = '';
      $('#searchInput').value = detected.detected_item || '';
      if ($('#catalogSearchInput')) $('#catalogSearchInput').value = detected.detected_item || '';
      
      const grid = $('#productGrid');
      if (grid) {
        grid.innerHTML = matches.map(p => {
          const cat = p.categories?.name || 'Local find';
          const vendor = p.vendors?.name || 'Local shop';
          const matchPercent = p.match_percentage || 85;
          const matchReason = p.visual_reason || 'Visual similarity match';
          const unavailable = p.status === 'out_of_stock' || Number(p.stock_quantity || 0) <= 0;

          return `
            <article class="live-product-card">
              <button class="live-product-image" data-preview="${escapeHtml(p.id)}" aria-label="Preview ${escapeHtml(p.name)}">
                ${p.image_url ? `<img loading="lazy" src="${escapeHtml(p.image_url)}" alt="${escapeHtml(p.name)}">` : '<span class="no-product-image">📦</span>'}
                <span class="product-category-badge">${escapeHtml(cat)}</span>
                <span class="visual-match-pill">📷 ${matchPercent}% Visual Match</span>
              </button>
              <div class="live-product-body">
                <span class="ai-reason-pill" style="margin-bottom:6px;">✨ ${escapeHtml(matchReason)}</span>
                <button class="live-product-name" data-preview="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button>
                <p class="live-product-vendor">⌂ ${escapeHtml(vendor)}</p>
                <div class="live-product-bottom">
                  <strong>${money(p.price)}</strong>
                  <span class="stock-tag ${unavailable ? 'out' : ''}">${unavailable ? 'Out of stock' : 'In stock (COD)'}</span>
                </div>
                <div class="product-action-row">
                  <button class="add-cart-btn" data-add-cart="${escapeHtml(p.id)}" ${unavailable ? 'disabled' : ''}>
                    🛒 Cart
                  </button>
                  <button class="order-cod-btn" data-buy-cod="${escapeHtml(p.id)}" ${unavailable ? 'disabled' : ''}>
                    ⚡ Order (COD)
                  </button>
                </div>
              </div>
            </article>
          `;
        }).join('');

        grid.querySelectorAll('[data-preview]').forEach(btn => btn.onclick = () => previewProduct(btn.dataset.preview));
        grid.querySelectorAll('[data-add-cart]').forEach(btn => {
          btn.onclick = e => {
            e.stopPropagation();
            const p = matches.find(x => String(x.id) === String(btn.dataset.addCart));
            if (p) addToCart(p, 1);
          };
        });
        grid.querySelectorAll('[data-buy-cod]').forEach(btn => {
          btn.onclick = e => {
            e.stopPropagation();
            const p = matches.find(x => String(x.id) === String(btn.dataset.buyCod));
            if (p) {
              addToCart(p, 1, false);
              renderCartModal();
              openModal('#cartDialog');
            }
          };
        });
      }

      $('#resultsMessage').textContent = `Showing ${matches.length} visual matches for "${detected.detected_item || 'uploaded image'}".`;
      $('#discover').scrollIntoView({ behavior: 'smooth' });
      toast(`📷 AI Image Search: found ${matches.length} matches!`);
    }
  }

  // =========================================================================
  // 4. AI VOICE SEARCH (SPEECH RECOGNITION + INTENT PARSER)
  // =========================================================================
  let voiceRecognition = null;

  function initVoiceSearch() {
    const openBtn1 = $('#voiceSearchBtn');
    const openBtn2 = $('#catalogVoiceSearchBtn');
    const transcriptBox = $('#voiceTranscriptBox');
    const stopBtn = $('#stopVoiceSearchBtn');

    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

    const startListening = () => {
      openModal('#voiceSearchDialog');
      transcriptBox.textContent = 'Listening… speak now';

      if (!SpeechRec) {
        transcriptBox.textContent = 'Speech Recognition is not supported by your browser. Please type your search.';
        return;
      }

      try {
        if (voiceRecognition) voiceRecognition.abort();
        voiceRecognition = new SpeechRec();
        voiceRecognition.continuous = false;
        voiceRecognition.interimResults = true;
        voiceRecognition.lang = 'en-IN';

        voiceRecognition.onresult = e => {
          const transcript = Array.from(e.results)
            .map(r => r[0].transcript)
            .join('');
          transcriptBox.textContent = `"${transcript}"`;
        };

        voiceRecognition.onerror = e => {
          console.warn('Speech recognition error:', e.error);
          transcriptBox.textContent = `Voice status: ${e.error}. Click Done to search.`;
        };

        voiceRecognition.onend = async () => {
          const finalTranscript = transcriptBox.textContent.replace(/^"|"$/g, '').trim();
          if (finalTranscript && !finalTranscript.startsWith('Listening') && !finalTranscript.startsWith('Say:')) {
            await handleVoiceTranscript(finalTranscript);
          }
        };

        voiceRecognition.start();
      } catch (err) {
        console.warn('Voice start note:', err);
      }
    };

    if (openBtn1) openBtn1.onclick = startListening;
    if (openBtn2) openBtn2.onclick = startListening;

    if (stopBtn) {
      stopBtn.onclick = () => {
        if (voiceRecognition) voiceRecognition.stop();
        closeModal('#voiceSearchDialog');
      };
    }

    async function handleVoiceTranscript(transcript) {
      closeModal('#voiceSearchDialog');
      toast(`🎙️ Heard: "${transcript}"`);

      try {
        const res = await window.mmApiFetch('/ai/voice-parse', {
          method: 'POST',
          body: { transcript }
        });

        const intent = res || {};
        query = intent.clean_query || transcript;
        $('#searchInput').value = query;
        if ($('#catalogSearchInput')) $('#catalogSearchInput').value = query;

        if (intent.detected_category && intent.detected_category !== 'All') {
          activeCategory = intent.detected_category;
          setCategory(activeCategory);
        }

        if (intent.sort_by && $('#sortProducts')) {
          $('#sortProducts').value = intent.sort_by;
        }

        renderProducts();

        if (intent.max_price) {
          const grid = $('#productGrid');
          grid.querySelectorAll('.live-product-card').forEach(card => {
            const pid = card.querySelector('[data-add-cart]')?.dataset.addCart;
            const p = products.find(x => String(x.id) === String(pid));
            if (p && Number(p.price) > intent.max_price) {
              card.remove();
            }
          });
          toast(`🎙️ Filtered items under ₹${intent.max_price}`);
        }

        $('#discover').scrollIntoView({ behavior: 'smooth' });
      } catch (err) {
        query = transcript;
        $('#searchInput').value = query;
        renderProducts();
        $('#discover').scrollIntoView({ behavior: 'smooth' });
      }
    }
  }

  // =========================================================================
  // 5. AI CHATBOT (SHOPPING COPILOT)
  // =========================================================================
  function initAiChatbot() {
    const launcher = $('#aiChatLauncher');
    const drawer = $('#aiChatDrawer');
    const closeBtn = $('#closeChatBtn');
    const minBtn = $('#minimizeChatBtn');
    const form = $('#aiChatForm');
    const input = $('#aiChatInput');
    const messagesContainer = $('#aiChatMessages');
    const chatVoiceBtn = $('#chatVoiceBtn');

    if (!launcher || !drawer) return;

    let chatHistory = [];

    const closeDrawer = (e) => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      drawer.classList.add('hidden');
      drawer.style.display = 'none';
    };

    const openDrawer = () => {
      drawer.classList.remove('hidden');
      drawer.style.display = 'flex';
      input.focus();
      updateAiEngineStatus();
    };

    launcher.onclick = (e) => {
      e.stopPropagation();
      if (drawer.classList.contains('hidden') || drawer.style.display === 'none') {
        openDrawer();
      } else {
        closeDrawer();
      }
    };

    if (closeBtn) closeBtn.onclick = closeDrawer;
    if (minBtn) minBtn.onclick = closeDrawer;

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && (!drawer.classList.contains('hidden') || drawer.style.display === 'flex')) {
        closeDrawer();
      }
    });

    document.addEventListener('click', (e) => {
      if (!drawer.classList.contains('hidden') && drawer.style.display !== 'none') {
        if (!drawer.contains(e.target) && !launcher.contains(e.target)) {
          closeDrawer();
        }
      }
    });

    async function updateAiEngineStatus() {
      try {
        const st = await window.mmApiFetch('/ai/status');
        const badge = $('#aiEngineStatusBadge');
        if (badge) {
          badge.textContent = st.gemini_configured ? '● Online · Powered by Gemini Flash' : '● Online · Hyperlocal AI Copilot';
        }
      } catch {}
    }

    const appendMessage = (sender, htmlContent) => {
      const div = document.createElement('div');
      div.className = `ai-bubble ${sender === 'user' ? 'ai-bubble-user' : 'ai-bubble-bot'}`;
      div.innerHTML = htmlContent;
      messagesContainer.appendChild(div);
      messagesContainer.scrollTop = messagesContainer.scrollHeight;
      return div;
    };

    const showTypingIndicator = () => {
      const ind = document.createElement('div');
      ind.className = 'ai-bubble ai-bubble-bot typing-indicator';
      ind.id = 'aiTypingDots';
      ind.innerHTML = 'Thinking<span style="animation: pulse 1s infinite">…</span>';
      messagesContainer.appendChild(ind);
      messagesContainer.scrollTop = messagesContainer.scrollHeight;
    };

    const hideTypingIndicator = () => {
      const ind = $('#aiTypingDots');
      if (ind) ind.remove();
    };

    const sendChatMessage = async text => {
      const msg = (text || input.value || '').trim();
      if (!msg) return;

      appendMessage('user', escapeHtml(msg));
      input.value = '';
      showTypingIndicator();

      chatHistory.push({ role: 'user', text: msg });

      try {
        const res = await window.mmApiFetch('/ai/chat', {
          method: 'POST',
          body: { message: msg, history: chatHistory }
        });

        hideTypingIndicator();

        let botReply = res.reply || 'Here is what I found for you.';
        botReply = escapeHtml(botReply)
          .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
          .replace(/\n/g, '<br>');

        const botMsgDiv = appendMessage('bot', botReply);

        chatHistory.push({ role: 'model', text: res.reply || '' });

        if (res.suggested_products && res.suggested_products.length) {
          const cardsHtml = res.suggested_products.map(p => `
            <div class="ai-chat-product-card">
              <img class="ai-chat-product-img" src="${escapeHtml(p.image_url || 'assets/hero-poster.svg')}" alt="${escapeHtml(p.name)}">
              <div class="ai-chat-product-info">
                <b>${escapeHtml(p.name)}</b>
                <span>${money(p.price)}</span> · <small style="color:var(--muted);">${escapeHtml(p.vendors?.name || p.vendor_name || 'Local Shop')}</small>
              </div>
              <button type="button" class="add-cart-btn" data-chat-add="${escapeHtml(p.id)}" style="padding:6px 10px;font-size:11px;">
                🛒 Add
              </button>
            </div>
          `).join('');

          const prodWrap = document.createElement('div');
          prodWrap.innerHTML = cardsHtml;
          prodWrap.querySelectorAll('[data-chat-add]').forEach(btn => {
            btn.onclick = () => {
              const pid = btn.dataset.chatAdd;
              const p = res.suggested_products.find(x => String(x.id) === String(pid)) || products.find(x => String(x.id) === String(pid));
              if (p) addToCart(p, 1);
            };
          });
          botMsgDiv.appendChild(prodWrap);
          messagesContainer.scrollTop = messagesContainer.scrollHeight;
        }

        if (res.suggested_actions && res.suggested_actions.length) {
          const chipsWrap = document.createElement('div');
          chipsWrap.className = 'ai-chat-chip-row';
          chipsWrap.innerHTML = res.suggested_actions.map(act => `
            <button type="button" class="ai-chip" data-chat-prompt="${escapeHtml(act)}">${escapeHtml(act)}</button>
          `).join('');
          chipsWrap.querySelectorAll('[data-chat-prompt]').forEach(btn => {
            btn.onclick = () => sendChatMessage(btn.dataset.chatPrompt);
          });
          messagesContainer.appendChild(chipsWrap);
          messagesContainer.scrollTop = messagesContainer.scrollHeight;
        }
      } catch (err) {
        hideTypingIndicator();
        appendMessage('bot', `Sorry, I encountered an issue: ${escapeHtml(err.message)}`);
      }
    };

    if (form) {
      form.onsubmit = e => {
        e.preventDefault();
        sendChatMessage();
      };
    }

    $$('.ai-chip').forEach(btn => {
      btn.onclick = () => sendChatMessage(btn.dataset.chatPrompt);
    });

    if (chatVoiceBtn) {
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      chatVoiceBtn.onclick = () => {
        if (!SpeechRec) {
          toast('Speech Recognition not supported in this browser.');
          return;
        }
        chatVoiceBtn.classList.add('recording');
        toast('🎙️ Listening for chatbot query…');
        const rec = new SpeechRec();
        rec.lang = 'en-IN';
        rec.onresult = e => {
          const t = e.results[0][0].transcript;
          input.value = t;
          chatVoiceBtn.classList.remove('recording');
          sendChatMessage(t);
        };
        rec.onerror = () => chatVoiceBtn.classList.remove('recording');
        rec.onend = () => chatVoiceBtn.classList.remove('recording');
        rec.start();
      };
    }
  }

  // --- Wishlist & Comparison UI Wireup ---
  function initWishlistAndCompare() {
    updateWishlistBadge();
    updateCompareUI();

    if ($('#wishlistNav')) {
      $('#wishlistNav').onclick = () => {
        renderWishlistModal();
        openModal('#wishlistDialog');
      };
    }
    if ($('#profileWishlistNavBtn')) {
      $('#profileWishlistNavBtn').onclick = () => {
        closeModal('#profileDialog');
        renderWishlistModal();
        openModal('#wishlistDialog');
      };
    }
    if ($('#clearWishlistBtn')) {
      $('#clearWishlistBtn').onclick = async () => {
        if (!liked.length) return;
        if (confirm('Clear your entire wishlist?')) {
          if (firebaseUser) {
            for (const id of liked) {
              try { await window.mmApiFetch(`/customer/saved/${encodeURIComponent(id)}`, { method: 'DELETE' }); } catch {}
            }
          }
          liked = [];
          updateWishlistBadge();
          renderWishlistModal();
          renderProducts();
          toast('Wishlist cleared.');
        }
      };
    }
    if ($('#wishlistCloseBtn')) {
      $('#wishlistCloseBtn').onclick = () => closeModal('#wishlistDialog');
    }

    if ($('#compareNav')) {
      $('#compareNav').onclick = () => {
        renderCompareModal();
        openModal('#compareDialog');
      };
    }
    if ($('#openCompareModalBtn')) {
      $('#openCompareModalBtn').onclick = () => {
        renderCompareModal();
        openModal('#compareDialog');
      };
    }
    if ($('#clearCompareBtn')) {
      $('#clearCompareBtn').onclick = () => {
        comparedIds = [];
        updateCompareUI();
        renderCompareModal();
        renderProducts();
        toast('Comparison list cleared.');
      };
    }
    if ($('#clearFloatingCompareBtn')) {
      $('#clearFloatingCompareBtn').onclick = () => {
        comparedIds = [];
        updateCompareUI();
        renderProducts();
        toast('Comparison list cleared.');
      };
    }
    if ($('#compareCloseBtn')) {
      $('#compareCloseBtn').onclick = () => closeModal('#compareDialog');
    }
  }

  const customerNotifController = window.MMNotifications?.mount({
    container: '#customerNotifMount',
    portal: 'customer',
    topbar: true,
    getToken: () => window.mmGetIdToken ? window.mmGetIdToken() : null,
    onSignInHint: () => {
      if ($('#profileDialog')) openModal('#profileDialog');
    },
    onSelect: notif => {
      if (notif.link === '/admin.html') {
        window.open('/admin.html', '_blank');
        return;
      }
      if (notif.order_id || notif.link === '/#orders') {
        $('#myOrdersNav')?.click();
      }
    }
  });

  // Live refresh of vendor approval status across tabs & window focus
  if (typeof BroadcastChannel !== 'undefined') {
    const vendorCh = new BroadcastChannel('maxmarket-vendors');
    vendorCh.onmessage = () => { checkVendorStatus(); };
  }
  window.addEventListener('storage', e => {
    if (e.key === 'mm-vendor-signal') checkVendorStatus();
  });
  window.addEventListener('focus', () => { checkVendorStatus(); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkVendorStatus();
  });

  // Initialize
  updateCartUI();
  updateProfileHeader();
  initWishlistAndCompare();
  loadCatalog();
  checkVendorStatus();
  checkRiderStatus();

  // Initialize AI Integrations
  renderRecentlyViewedShelf();
  loadRecommendations();
  initImageSearch();
  initVoiceSearch();
  initAiChatbot();
})();
