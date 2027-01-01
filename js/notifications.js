/* MAXMARKET Shared In-App Notification Bell & Live Drawer (Customer, Vendor, Rider & Admin) */
(function () {
  if (window.MMNotifications) return;

  function getApiBase() {
    if (window.MAXMARKET_API_URL) return window.MAXMARKET_API_URL;
    if ((location.hostname === 'localhost' || location.hostname === '127.0.0.1') && location.port !== '5000') {
      return 'http://localhost:5000/api';
    }
    return '/api';
  }

  function escapeHtml(val) {
    return String(val ?? '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function formatRelTime(isoStr) {
    if (!isoStr) return 'Just now';
    const d = new Date(isoStr.includes('T') ? isoStr : isoStr.replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return String(isoStr);
    const diff = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
    if (diff < 60) return 'Just now';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  }

  function categoryIcon(cat) {
    switch ((cat || '').toLowerCase()) {
      case 'payment': return '💳';
      case 'delivery': return '🛵';
      case 'rider': return '🛵';
      case 'vendor': return '🏪';
      case 'order': return '📦';
      default: return '🔔';
    }
  }

  function injectStyles() {
    if (document.getElementById('mmNotifStyles')) return;
    const style = document.createElement('style');
    style.id = 'mmNotifStyles';
    style.textContent = `
      .mm-notif-wrap { position: relative; display: inline-flex; align-items: center; margin-right: 4px; }
      .mm-notif-btn {
        position: relative; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
        background: #f1f5f9; color: #0f172a; border: 1px solid #cbd5e1; border-radius: 9px;
        padding: 7px 11px; margin: 0; font-size: 13.5px; font-weight: 700; cursor: pointer; line-height: 1.1;
        white-space: nowrap; flex-shrink: 0;
        transition: background 0.15s ease, border-color 0.15s ease, transform 0.15s ease;
      }
      .mm-notif-btn:hover { background: #e0f2fe; border-color: #93c5fd; transform: translateY(-1px); }
      .mm-notif-btn.is-topbar {
        background: transparent; border: 1px solid transparent; padding: 6px 8px; border-radius: 8px;
      }
      .mm-notif-btn.is-topbar:hover { background: #f1f5f9; border-color: #e2e8f0; transform: none; }
      .mm-notif-badge {
        position: absolute; top: -5px; right: -5px; min-width: 17px; height: 17px; padding: 0 4px;
        border-radius: 999px; background: #dc2626; color: #ffffff; font-size: 10px; font-weight: 800;
        display: inline-flex; align-items: center; justify-content: center; border: 1.5px solid #ffffff;
        box-shadow: 0 2px 6px rgba(220,38,38,0.35); pointer-events: none;
      }
      .mm-notif-badge.hidden { display: none !important; }
      .mm-notif-panel {
        position: fixed; top: 72px; left: 12px; width: min(355px, calc(100vw - 24px));
        background: #ffffff; color: #0f172a; border: 1px solid #cbd5e1; border-radius: 14px;
        box-shadow: 0 20px 44px rgba(15,23,42,0.22); z-index: 9999; overflow: hidden;
        display: flex; flex-direction: column;
      }
      .mm-notif-panel.hidden { display: none !important; }
      .mm-notif-head {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        padding: 12px 14px; border-bottom: 1px solid #e2e8f0; background: #f8fafc;
      }
      .mm-notif-head-title { display: flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 800; color: #0f172a; }
      .mm-notif-role-pill {
        font-size: 10px; font-weight: 800; text-transform: uppercase; padding: 2px 7px;
        border-radius: 999px; background: #e0f2fe; color: #0369a1;
      }
      .mm-notif-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
      .mm-notif-link-btn {
        background: transparent; border: none; color: #1769e0; font-size: 11px; font-weight: 700;
        cursor: pointer; padding: 4px 7px; border-radius: 6px; height: auto; margin: 0; line-height: 1.2;
      }
      .mm-notif-link-btn:hover { background: #eff6ff; }
      .mm-notif-list { flex: 1; min-height: 0; max-height: 360px; overflow-y: auto; }
      .mm-notif-item {
        display: flex; gap: 10px; align-items: flex-start; justify-content: flex-start;
        padding: 11px 14px; height: auto; min-height: 0; margin: 0; white-space: normal;
        border-bottom: 1px solid #f1f5f9; cursor: pointer; text-align: left; width: 100%;
        background: #ffffff; border-left: 3px solid transparent; border-right: none; border-top: none;
        transition: background 0.14s ease;
      }
      .mm-notif-item:hover { background: #f8fafc; }
      .mm-notif-item.unread { background: #eff6ff; border-left-color: #1769e0; }
      .mm-notif-item-ico { font-size: 18px; line-height: 1.2; flex-shrink: 0; margin-top: 1px; }
      .mm-notif-item-body { flex: 1; min-width: 0; }
      .mm-notif-item-title {
        font-size: 12.5px; font-weight: 800; color: #0f172a; margin-bottom: 2px;
        display: flex; align-items: center; justify-content: space-between; gap: 6px;
      }
      .mm-notif-item-msg { font-size: 12px; color: #475569; line-height: 1.4; word-break: break-word; }
      .mm-notif-item-time { font-size: 10.5px; color: #64748b; margin-top: 4px; font-weight: 600; }
      .mm-notif-dot {
        width: 7px; height: 7px; border-radius: 999px; background: #1769e0; flex-shrink: 0;
      }
      .mm-notif-empty {
        padding: 26px 18px; text-align: center; font-size: 12.5px; color: #64748b; line-height: 1.5;
      }
    `;
    document.head.appendChild(style);
  }

  function mount(options) {
    injectStyles();
    const container = typeof options.container === 'string'
      ? document.querySelector(options.container)
      : options.container;
    if (!container) return null;

    const getPortal = typeof options.portal === 'function' ? options.portal : () => (options.portal || 'customer');
    const getToken = options.getToken || (() => null);
    const onSelect = options.onSelect || null;
    const onSignInHint = options.onSignInHint || null;
    const buttonVariantClass = options.topbar ? 'is-topbar' : '';
    const showLabel = Boolean(options.label);

    container.innerHTML = `
      <div class="mm-notif-wrap">
        <button type="button" class="mm-notif-btn ${buttonVariantClass}" aria-label="Notifications" title="Live Notifications">
          <span>🔔</span>${showLabel ? `<span class="mm-notif-btn-txt">${escapeHtml(options.label)}</span>` : ''}
          <span class="mm-notif-badge hidden">0</span>
        </button>
        <div class="mm-notif-panel hidden" role="dialog" aria-label="Notifications Feed">
          <div class="mm-notif-head">
            <div class="mm-notif-head-title">
              <span>Notifications</span>
              <span class="mm-notif-role-pill"></span>
            </div>
            <div class="mm-notif-actions">
              <button type="button" class="mm-notif-link-btn mm-notif-refresh">Refresh</button>
              <button type="button" class="mm-notif-link-btn mm-notif-readall">Mark all read</button>
            </div>
          </div>
          <div class="mm-notif-list"></div>
        </div>
      </div>
    `;

    const wrap = container.querySelector('.mm-notif-wrap');
    const btn = container.querySelector('.mm-notif-btn');
    const badge = container.querySelector('.mm-notif-badge');
    const panel = container.querySelector('.mm-notif-panel');
    const listEl = container.querySelector('.mm-notif-list');
    const rolePill = container.querySelector('.mm-notif-role-pill');
    const readAllBtn = container.querySelector('.mm-notif-readall');
    const refreshBtn = container.querySelector('.mm-notif-refresh');

    let items = [];
    let isOpen = false;
    let isLoading = false;

    function updateBadge(count) {
      const n = Number(count || 0);
      badge.textContent = n > 99 ? '99+' : String(n);
      badge.classList.toggle('hidden', n <= 0);
    }

    function render(signedIn) {
      const portalName = String(getPortal() || 'customer').replace('delivery_partner', 'rider');
      rolePill.textContent = portalName;
      if (!signedIn) {
        updateBadge(0);
        readAllBtn.style.display = 'none';
        listEl.innerHTML = `
          <div class="mm-notif-empty">
            Sign in to see live alerts for orders, email confirmations, shop approvals, and delivery updates.
            ${onSignInHint ? '<div style="margin-top:10px;"><button type="button" class="mm-notif-link-btn mm-notif-signin" style="background:#1769e0;color:#fff;padding:6px 12px;">Sign In / Open Account →</button></div>' : ''}
          </div>
        `;
        const signInBtn = listEl.querySelector('.mm-notif-signin');
        if (signInBtn) {
          signInBtn.onclick = function () {
            setOpen(false);
            onSignInHint();
          };
        }
        return;
      }

      readAllBtn.style.display = 'inline-block';
      if (!items.length) {
        listEl.innerHTML = '<div class="mm-notif-empty">No notifications yet. Order, payment &amp; delivery updates will appear here in real time.</div>';
        return;
      }

      listEl.innerHTML = items.map(function (n) {
        const unreadCls = Number(n.is_read) === 0 ? 'unread' : '';
        return `
          <button type="button" class="mm-notif-item ${unreadCls}" data-notif-id="${escapeHtml(n.id)}">
            <span class="mm-notif-item-ico">${categoryIcon(n.category)}</span>
            <div class="mm-notif-item-body">
              <div class="mm-notif-item-title">
                <span>${escapeHtml(n.title)}</span>
                ${Number(n.is_read) === 0 ? '<span class="mm-notif-dot" title="Unread"></span>' : ''}
              </div>
              <div class="mm-notif-item-msg">${escapeHtml(n.message)}</div>
              <div class="mm-notif-item-time">${escapeHtml(formatRelTime(n.created_at))}${n.order_id ? ' · ' + escapeHtml(n.order_id) : ''}</div>
            </div>
          </button>
        `;
      }).join('');

      listEl.querySelectorAll('.mm-notif-item').forEach(function (el) {
        el.onclick = async function () {
          const nid = el.getAttribute('data-notif-id');
          const notif = items.find(function (x) { return x.id === nid; });
          if (notif && Number(notif.is_read) === 0) {
            try {
              const token = await getToken();
              if (token) {
                const portal = encodeURIComponent(getPortal() || 'customer');
                const res = await fetch(`${getApiBase()}/notifications/${encodeURIComponent(nid)}/read?portal=${portal}`, {
                  method: 'POST',
                  headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
                  body: JSON.stringify({ portal: getPortal() || 'customer' })
                });
                const payload = await res.json().catch(() => ({}));
                if (res.ok) {
                  notif.is_read = 1;
                  updateBadge(payload.unread_count ?? items.filter(x => Number(x.is_read) === 0).length);
                  render(true);
                }
              }
            } catch {}
          }
          if (onSelect && notif) {
            setOpen(false);
            onSelect(notif);
          }
        };
      });
    }

    async function refresh() {
      if (isLoading) return;
      isLoading = true;
      try {
        const token = await getToken();
        if (!token) {
          items = [];
          render(false);
          return;
        }
        const portal = encodeURIComponent(getPortal() || 'customer');
        const res = await fetch(`${getApiBase()}/notifications?portal=${portal}`, {
          headers: { Authorization: 'Bearer ' + token }
        });
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) {
            items = [];
            render(false);
          }
          return;
        }
        const data = await res.json().catch(() => ({}));
        items = Array.isArray(data.notifications) ? data.notifications : [];
        updateBadge(data.unread_count ?? items.filter(x => Number(x.is_read) === 0).length);
        render(true);
      } catch {
        // Silent retry on next cycle
      } finally {
        isLoading = false;
      }
    }

    async function markAllRead() {
      const token = await getToken();
      if (!token) return;
      try {
        const portal = getPortal() || 'customer';
        const res = await fetch(`${getApiBase()}/notifications/read-all?portal=${encodeURIComponent(portal)}`, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ portal })
        });
        if (res.ok) {
          items = items.map(function (n) { return { ...n, is_read: 1 }; });
          updateBadge(0);
          render(true);
        }
      } catch {}
    }

    function positionPanel() {
      if (!isOpen) return;
      const vw = window.innerWidth || document.documentElement.clientWidth || 360;
      const vh = window.innerHeight || document.documentElement.clientHeight || 640;
      const rect = btn.getBoundingClientRect();
      const panelWidth = Math.min(355, vw - 24);
      const top = Math.max(12, Math.min(rect.bottom + 8, vh - 180));
      const left = Math.max(12, Math.min(rect.right - panelWidth, vw - panelWidth - 12));
      panel.style.width = panelWidth + 'px';
      panel.style.top = Math.round(top) + 'px';
      panel.style.left = Math.round(left) + 'px';
      panel.style.maxHeight = Math.max(200, Math.round(vh - top - 16)) + 'px';
    }

    function setOpen(next) {
      isOpen = Boolean(next);
      panel.classList.toggle('hidden', !isOpen);
      if (isOpen) {
        positionPanel();
        refresh();
      }
    }

    window.addEventListener('resize', positionPanel);
    window.addEventListener('scroll', positionPanel, { passive: true });

    btn.onclick = function (e) {
      e.stopPropagation();
      setOpen(!isOpen);
    };
    refreshBtn.onclick = function (e) {
      e.stopPropagation();
      refresh();
    };
    readAllBtn.onclick = function (e) {
      e.stopPropagation();
      markAllRead();
    };
    document.addEventListener('click', function (e) {
      if (isOpen && !wrap.contains(e.target)) setOpen(false);
    });

    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel('maxmarket-orders');
      ch.onmessage = function () { refresh(); };
    }
    window.addEventListener('storage', function (e) {
      if (e.key === 'mm-orders-signal') refresh();
    });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) refresh();
    });
    const timer = setInterval(function () {
      if (!document.hidden) refresh();
    }, 10000);

    refresh();

    return {
      refresh,
      markAllRead,
      destroy: function () { clearInterval(timer); }
    };
  }

  window.MMNotifications = { mount };
})();
