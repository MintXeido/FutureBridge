(() => {
  'use strict';

  const root = document.documentElement;
  const body = document.body;

  // =========================================================================
  // 1. Theme Switcher (Light Botanical Bento <-> Dark Mentha Charcoal)
  // =========================================================================
  const themeBtn = document.getElementById('proto-theme-toggle');
  const setTheme = (theme) => {
    const valid = theme === 'dark' ? 'dark' : 'light';
    root.setAttribute('data-theme', valid);
    try { localStorage.setItem('fb_mentha_theme', valid); } catch {}
    if (themeBtn) {
      themeBtn.textContent = valid === 'light' ? 'Dark Mentha' : 'Light Botanical';
      themeBtn.setAttribute('aria-pressed', String(valid === 'dark'));
    }
  };
  let initialTheme = 'light';
  try {
    const saved = localStorage.getItem('fb_mentha_theme');
    if (saved === 'dark' || saved === 'light') initialTheme = saved;
  } catch {}
  setTheme(initialTheme);
  themeBtn?.addEventListener('click', () => {
    setTheme(root.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
  });

  // Optional Mentha Custom Cursor toggle
  const cursorBtn = document.getElementById('proto-cursor-toggle');
  cursorBtn?.addEventListener('click', () => {
    const on = body.classList.toggle('mentha-cursor');
    cursorBtn.textContent = on ? 'Cursor: Mentha' : 'Cursor: System';
    cursorBtn.setAttribute('aria-pressed', String(on));
  });

  // =========================================================================
  // 2. Route Switcher (/setup, /login, /register, /dashboard)
  // =========================================================================
  const screens = document.querySelectorAll('[data-screen]');
  const routeBtns = document.querySelectorAll('[data-route-target]');

  const activateRoute = (route) => {
    screens.forEach((el) => {
      el.hidden = el.getAttribute('data-screen') !== route;
    });
    routeBtns.forEach((btn) => {
      const isMatch = btn.getAttribute('data-route-target') === route;
      if (btn.classList.contains('proto-seg__btn')) {
        btn.classList.toggle('active', isMatch);
        btn.setAttribute('aria-pressed', String(isMatch));
      }
    });
    body.classList.remove('nav-open');
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  routeBtns.forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const target = btn.getAttribute('data-route-target');
      if (target) activateRoute(target);
      const tab = btn.getAttribute('data-tab-target');
      if (tab) activateTab(tab, btn.getAttribute('data-sub-target') || undefined);
    });
  });

  // =========================================================================
  // 3. Dashboard Tabs & Subtabs
  // =========================================================================
  const tabMeta = {
    overview: { title: 'Overview', desc: 'FutureBridge API — System status and management.', search: 'Search...' },
    database: { title: 'Database', desc: 'Global policies, locks, freezes, reset operations and data tools.', search: 'Search database...' },
    spi:      { title: 'SPI', desc: 'Manage servers, providers, world sync and operator access.', search: 'Search servers, SPIs...' },
    portals:  { title: 'Portals', desc: 'Manage portal links, network flow, and inter-server transfers.', search: 'Search portals, pairs...' },
    messages: { title: 'Messages', desc: 'Send announcements and targeted messages to servers or players.', search: 'Search messages...' },
    ppi:      { title: 'PPI', desc: 'Opted-in player profiles (Operator Management).', search: 'Search PPI (alias or UUID)...' },
    pcd:      { title: 'PCD', desc: 'Player Cloud Data (persistent player state, import/export & maintenance).', search: 'Search clouds (name, owner, UUID)...' },
    account:  { title: 'API Account', desc: 'Manage your API credentials, access requests, and preferences.', search: 'Search account settings...' },
  };

  const tabPanels = document.querySelectorAll('[data-tab-panel]');
  const navItems = document.querySelectorAll('.nav-item[data-tab-target]');
  const topTitle = document.getElementById('dash-page-title');
  const topDesc = document.getElementById('dash-page-desc');
  const topSearch = document.getElementById('dash-search-input');

  const activateSubtab = (tabName, subName) => {
    const panel = document.querySelector(`[data-tab-panel="${tabName}"]`);
    if (!panel) return;
    const subButtons = panel.querySelectorAll('[data-subtab-btn]');
    const subPanels = panel.querySelectorAll('[data-subtab-panel]');
    if (!subButtons.length) return;
    const targetSub = subName || subButtons[0].getAttribute('data-subtab-btn');
    subButtons.forEach((b) => {
      const active = b.getAttribute('data-subtab-btn') === targetSub;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
    subPanels.forEach((sp) => {
      sp.hidden = sp.getAttribute('data-subtab-panel') !== targetSub;
    });
  };

  const activateTab = (tabName, subName) => {
    tabPanels.forEach((p) => {
      p.hidden = p.getAttribute('data-tab-panel') !== tabName;
    });
    navItems.forEach((n) => {
      const active = n.getAttribute('data-tab-target') === tabName;
      n.classList.toggle('active', active);
      if (active) n.setAttribute('aria-current', 'page');
      else n.removeAttribute('aria-current');
    });
    const meta = tabMeta[tabName] || tabMeta.overview;
    if (topTitle) topTitle.textContent = meta.title;
    if (topDesc) topDesc.textContent = meta.desc;
    if (topSearch instanceof HTMLInputElement) topSearch.placeholder = meta.search;
    if (subName) activateSubtab(tabName, subName);
    body.classList.remove('nav-open');
  };

  document.querySelectorAll('[data-tab-target]').forEach((el) => {
    if (el.hasAttribute('data-route-target')) return;
    el.addEventListener('click', (e) => {
      e.preventDefault();
      const t = el.getAttribute('data-tab-target');
      const s = el.getAttribute('data-sub-target') || undefined;
      if (t) activateTab(t, s);
    });
  });

  document.querySelectorAll('[data-subtab-btn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const panel = btn.closest('[data-tab-panel]');
      const tabName = panel?.getAttribute('data-tab-panel');
      const subName = btn.getAttribute('data-subtab-btn');
      if (tabName && subName) activateSubtab(tabName, subName);
    });
  });

  // =========================================================================
  // 4. UI State Simulator (Populated | Loading | Empty | Error)
  // =========================================================================
  const stateBtns = document.querySelectorAll('[data-ui-state]');
  const dashPopulated = document.getElementById('dash-state-populated');
  const dashLoading = document.getElementById('dash-state-loading');
  const dashEmpty = document.getElementById('dash-state-empty');
  const dashError = document.getElementById('dash-state-error');

  const setUiState = (state) => {
    stateBtns.forEach((b) => {
      const active = b.getAttribute('data-ui-state') === state;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    if (dashPopulated) dashPopulated.hidden = state !== 'populated';
    if (dashLoading) dashLoading.hidden = state !== 'loading';
    if (dashEmpty) dashEmpty.hidden = state !== 'empty';
    if (dashError) dashError.hidden = state !== 'error';
  };

  stateBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const st = btn.getAttribute('data-ui-state') || 'populated';
      setUiState(st);
    });
  });

  document.getElementById('dash-retry-btn')?.addEventListener('click', () => {
    setUiState('loading');
    setTimeout(() => {
      setUiState('populated');
      showFlash('ok', 'Reconnected to FutureBridge API (v0.9.18).');
    }, 650);
  });

  // =========================================================================
  // 5. Responsive Mobile Drawer with ARIA + Escape
  // =========================================================================
  const menuBtn = document.getElementById('fb-mobile-menu');
  const backdrop = document.getElementById('fb-sidebar-backdrop');
  const closeNav = () => {
    body.classList.remove('nav-open');
    menuBtn?.setAttribute('aria-expanded', 'false');
  };
  menuBtn?.addEventListener('click', () => {
    const open = body.classList.toggle('nav-open');
    menuBtn.setAttribute('aria-expanded', String(open));
  });
  backdrop?.addEventListener('click', closeNav);

  // =========================================================================
  // 6. Flash Toast Helper
  // =========================================================================
  const flashBanner = document.getElementById('dash-flash');
  const flashText = document.getElementById('dash-flash-text');
  const showFlash = (type, msg) => {
    if (!flashBanner || !flashText) return;
    flashBanner.className = `flash flash-${type === 'ok' ? 'ok' : type === 'warn' ? 'warn' : 'err'}`;
    flashText.textContent = msg;
    flashBanner.hidden = false;
  };
  document.getElementById('dash-flash-close')?.addEventListener('click', () => {
    if (flashBanner) flashBanner.hidden = true;
  });

  // =========================================================================
  // 7. Mentha Frameless Translucent Confirmation Modal
  // =========================================================================
  const modal = document.getElementById('mentha-confirm-modal');
  const modalTitle = document.getElementById('mentha-modal-title');
  const modalDesc = document.getElementById('mentha-modal-desc');
  const modalYes = document.getElementById('mentha-modal-yes');
  const modalNo = document.getElementById('mentha-modal-no');
  let pendingConfirmAction = null;
  let lastFocusedEl = null;

  const openConfirmModal = (title, message, onConfirm) => {
    if (!modal) return;
    lastFocusedEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (modalTitle) modalTitle.textContent = title || 'Confirm Action';
    if (modalDesc) modalDesc.textContent = message || 'Are you sure you want to continue?';
    pendingConfirmAction = onConfirm;
    modal.hidden = false;
    modalNo?.focus();
  };

  const closeConfirmModal = () => {
    if (!modal) return;
    modal.hidden = true;
    pendingConfirmAction = null;
    lastFocusedEl?.focus();
  };

  modalNo?.addEventListener('click', closeConfirmModal);
  modalYes?.addEventListener('click', () => {
    const fn = pendingConfirmAction;
    closeConfirmModal();
    if (typeof fn === 'function') fn();
  });
  modal?.addEventListener('click', (e) => {
    if (e.target === modal) closeConfirmModal();
  });

  // Focus trap inside modal + global Escape handler
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (modal && !modal.hidden) {
        closeConfirmModal();
        return;
      }
      closeNav();
    }
    if (e.key === 'Tab' && modal && !modal.hidden && modalYes && modalNo) {
      if (e.shiftKey && document.activeElement === modalYes) {
        e.preventDefault();
        modalNo.focus();
      } else if (!e.shiftKey && document.activeElement === modalNo) {
        e.preventDefault();
        modalYes.focus();
      }
    }
  });

  // Attach frameless confirmation modal to all [data-confirm] forms/buttons
  document.querySelectorAll('[data-confirm]').forEach((el) => {
    const eventName = el.tagName === 'FORM' ? 'submit' : 'click';
    el.addEventListener(eventName, (e) => {
      e.preventDefault();
      const title = el.getAttribute('data-confirm-title') || 'Confirm Action';
      const msg = el.getAttribute('data-confirm') || 'Proceed with this action?';
      const successMsg = el.getAttribute('data-confirm-ok') || 'Action confirmed in prototype.';
      openConfirmModal(title, msg, () => {
        showFlash('warn', successMsg);
      });
    });
  });

  // Demo modal button in dock
  document.getElementById('proto-modal-demo')?.addEventListener('click', () => {
    openConfirmModal(
      'Activate Lockdown Mode?',
      'Breach response freezes ALL scopes (PDS, PCD, PPI, SPI) and halts cross-server sync immediately.',
      () => showFlash('err', 'LOCKDOWN MODE ACTIVATED (Prototype Simulation).')
    );
  });

  // =========================================================================
  // 8. Interactive Slide Toggles, Copy, Password Eye & Demo Forms
  // =========================================================================
  document.querySelectorAll('.toggle-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = !btn.classList.contains('on');
      btn.classList.toggle('on', next);
      btn.setAttribute('aria-pressed', String(next));
      const label = btn.getAttribute('data-toggle-label') || 'Policy';
      showFlash('ok', `${label}: ${next ? 'Enabled' : 'Disabled'} (prototype state).`);
    });
  });

  document.querySelectorAll('[data-eye-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-eye-target');
      const input = id ? document.getElementById(id) : null;
      if (!(input instanceof HTMLInputElement)) return;
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      btn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
    });
  });

  document.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const val = btn.getAttribute('data-copy') || '';
      try { await navigator.clipboard.writeText(val); } catch {}
      const prev = btn.textContent;
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = prev; }, 1300);
    });
  });

  // Message Board character counter + template quick-fill
  const msgArea = document.getElementById('fb-msg-body');
  const msgCount = document.getElementById('fb-msg-count');
  const msgTitle = document.getElementById('fb-msg-title');
  if (msgArea instanceof HTMLTextAreaElement && msgCount) {
    const upd = () => { msgCount.textContent = `${msgArea.value.length} / 280`; };
    msgArea.addEventListener('input', upd);
    upd();
  }
  document.querySelectorAll('[data-template-title]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (msgTitle instanceof HTMLInputElement) msgTitle.value = btn.getAttribute('data-template-title') || '';
      if (msgArea instanceof HTMLTextAreaElement) {
        msgArea.value = btn.getAttribute('data-template-body') || '';
        msgArea.dispatchEvent(new Event('input'));
      }
    });
  });

  // Demo form submissions (Login, Register, Dashboard non-destructive forms)
  document.querySelectorAll('[data-demo-submit]').forEach((form) => {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const targetRoute = form.getAttribute('data-demo-route');
      const okMsg = form.getAttribute('data-demo-submit') || 'Saved (prototype).';
      if (targetRoute) activateRoute(targetRoute);
      showFlash('ok', okMsg);
    });
  });

  // =========================================================================
  // 9. 6-Step API Setup Wizard (/setup)
  // =========================================================================
  const wizard = document.getElementById('fb-setup-wizard');
  if (wizard) {
    let step = 1;
    const total = 6;
    const panes = wizard.querySelectorAll('.setup-pane');
    const items = wizard.querySelectorAll('.step-item');
    const label = document.getElementById('setup-step-label');
    const btnPrev = document.getElementById('setup-prev');
    const btnNext = document.getElementById('setup-next');
    const btnFinish = document.getElementById('setup-finish');
    const inlineErr = document.getElementById('setup-inline-err');
    const archRadios = wizard.querySelectorAll('input[name="architecture_mode"]');
    const archDbFields = document.getElementById('arch-individual-fields');
    const reviewArch = document.getElementById('review-arch');
    const reviewDiff = document.getElementById('review-diff');
    const reviewUser = document.getElementById('review-user');

    const syncArch = () => {
      const checked = wizard.querySelector('input[name="architecture_mode"]:checked');
      const isIndiv = checked instanceof HTMLInputElement && checked.value === 'individual';
      if (archDbFields) archDbFields.hidden = !isIndiv;
    };
    archRadios.forEach((r) => r.addEventListener('change', syncArch));
    syncArch();

    const showErr = (msg) => {
      if (!inlineErr) return;
      inlineErr.textContent = msg;
      inlineErr.hidden = !msg;
    };

    const validateAccountStep = () => {
      const userEl = wizard.querySelector('input[name="username"]');
      const pwEl = wizard.querySelector('input[name="password"]');
      const emailEl = wizard.querySelector('input[name="email"]');
      const username = userEl instanceof HTMLInputElement ? userEl.value.trim() : '';
      const pw = pwEl instanceof HTMLInputElement ? pwEl.value : '';
      const email = emailEl instanceof HTMLInputElement ? emailEl.value.trim() : '';
      if (!/^[A-Za-z0-9_.-]{3,64}$/.test(username)) {
        return 'Username must be 3–64 characters using letters, numbers, underscores, dots, or hyphens.';
      }
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return 'Please enter a valid email address (or leave Email blank).';
      }
      if (pw.length > 0 && (pw.length < 8 || pw.length > 128)) {
        return 'Password must be 8–128 characters (or leave blank to auto-generate).';
      }
      return '';
    };

    const syncReview = () => {
      const checked = wizard.querySelector('input[name="architecture_mode"]:checked');
      const diffEl = wizard.querySelector('select[name="difficulty"]');
      const userEl = wizard.querySelector('input[name="username"]');
      if (reviewArch) reviewArch.textContent = checked instanceof HTMLInputElement && checked.value === 'individual' ? 'Individual (futurebridge_pen + futurebridge_sten)' : 'Communal (Shared MariaDB)';
      if (reviewDiff && diffEl instanceof HTMLSelectElement) reviewDiff.textContent = diffEl.value.toUpperCase();
      if (reviewUser && userEl instanceof HTMLInputElement) reviewUser.textContent = userEl.value.trim() || 'admin';
    };

    const render = () => {
      panes.forEach((p) => { p.classList.toggle('active', Number(p.getAttribute('data-step')) === step); });
      items.forEach((it) => {
        const s = Number(it.getAttribute('data-step'));
        it.classList.toggle('active', s === step);
        it.classList.toggle('done', s < step);
        if (s === step) it.setAttribute('aria-current', 'step');
        else it.removeAttribute('aria-current');
      });
      if (label) label.textContent = `Step ${step} of ${total}`;
      if (btnPrev) btnPrev.classList.toggle('is-invisible', step === 1);
      if (btnNext) btnNext.hidden = step >= total;
      if (btnFinish) btnFinish.hidden = step < total;
      if (step === 6) syncReview();
    };

    btnPrev?.addEventListener('click', () => { showErr(''); if (step > 1) { step--; render(); } });
    btnNext?.addEventListener('click', () => {
      if (step === 5) {
        const err = validateAccountStep();
        if (err) { showErr(err); return; }
      }
      showErr('');
      if (step < total) { step++; render(); }
    });
    items.forEach((it) => {
      it.addEventListener('click', () => {
        const s = Number(it.getAttribute('data-step'));
        if (s >= 1 && s <= total) { showErr(''); step = s; render(); }
      });
    });
    wizard.addEventListener('submit', (e) => {
      e.preventDefault();
      const err = validateAccountStep();
      if (err) {
        step = 5;
        render();
        showErr(err);
        return;
      }
      showErr('');
      activateRoute('dashboard');
      activateTab('account', 'profile');
      showFlash('ok', 'FutureBridge API setup complete! Save your one-time API key & credentials.');
    });
    render();
  }

  // Default route on load: Dashboard Overview
  activateRoute('dashboard');
  activateTab('overview');
  setUiState('populated');
})();
