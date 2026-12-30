(() => {
  'use strict';

  const root = document.documentElement;
  const body = document.body;

  // =========================================================================
  // 1. Theme Persistence (Light Botanical Bento <-> Dark Mentha Charcoal)
  // =========================================================================
  const themeBtn = document.getElementById('fb-theme-toggle');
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
    const savedTheme = localStorage.getItem('fb_mentha_theme');
    if (savedTheme === 'dark' || savedTheme === 'light') initialTheme = savedTheme;
  } catch {}
  setTheme(initialTheme);
  themeBtn?.addEventListener('click', () => {
    setTheme(root.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
  });

  // =========================================================================
  // 2. Optional Mentha Custom Cursor Toggle Persistence
  // =========================================================================
  const cursorBtn = document.getElementById('fb-cursor-toggle');
  const setCursor = (enabled) => {
    const on = Boolean(enabled);
    body.classList.toggle('mentha-cursor', on);
    try { localStorage.setItem('fb_mentha_cursor', on ? 'on' : 'off'); } catch {}
    if (cursorBtn) {
      cursorBtn.textContent = on ? 'Cursor: Mentha' : 'Cursor: System';
      cursorBtn.setAttribute('aria-pressed', String(on));
    }
  };
  let initialCursor = false;
  try {
    initialCursor = localStorage.getItem('fb_mentha_cursor') === 'on';
  } catch {}
  setCursor(initialCursor);
  cursorBtn?.addEventListener('click', () => {
    setCursor(!body.classList.contains('mentha-cursor'));
  });

  // =========================================================================
  // 3. Responsive Mobile Sidebar Drawer (ARIA sync + Escape focus return)
  // =========================================================================
  const menuBtn = document.getElementById('fb-mobile-menu');
  const backdrop = document.getElementById('fb-sidebar-backdrop');
  const closeNav = (restoreFocus = false) => {
    const wasOpen = body.classList.contains('nav-open');
    body.classList.remove('nav-open');
    menuBtn?.setAttribute('aria-expanded', 'false');
    if (restoreFocus && wasOpen && menuBtn instanceof HTMLElement) {
      menuBtn.focus();
    }
  };
  menuBtn?.addEventListener('click', () => {
    const open = body.classList.toggle('nav-open');
    menuBtn.setAttribute('aria-expanded', String(open));
  });
  backdrop?.addEventListener('click', () => closeNav(true));

  // =========================================================================
  // 4. Mentha Frameless Confirmation Modal for form[data-confirm]
  // =========================================================================
  const modal = document.getElementById('mentha-confirm-modal');
  const modalTitle = document.getElementById('mentha-modal-title');
  const modalDesc = document.getElementById('mentha-modal-desc');
  const modalYes = document.getElementById('mentha-modal-yes');
  const modalNo = document.getElementById('mentha-modal-no');
  let pendingForm = null;
  let lastFocusedEl = null;

  const openConfirmModal = (form, title, message) => {
    if (!modal) return false;
    lastFocusedEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (modalTitle) modalTitle.textContent = title || 'Confirm Action';
    if (modalDesc) modalDesc.textContent = message || 'Are you sure you want to proceed?';
    pendingForm = form;
    modal.hidden = false;
    modalNo?.focus();
    return true;
  };

  const closeConfirmModal = (restoreFocus = true) => {
    if (!modal) return;
    modal.hidden = true;
    pendingForm = null;
    if (restoreFocus && lastFocusedEl instanceof HTMLElement) {
      lastFocusedEl.focus();
    }
    lastFocusedEl = null;
  };

  modalNo?.addEventListener('click', () => closeConfirmModal(true));
  modalYes?.addEventListener('click', () => {
    const formToSubmit = pendingForm;
    closeConfirmModal(false);
    if (formToSubmit instanceof HTMLFormElement) {
      // Programmatic submit preserves hidden csrf_token and bypasses submit listener loop.
      HTMLFormElement.prototype.submit.call(formToSubmit);
    }
  });
  modal?.addEventListener('click', (e) => {
    if (e.target === modal) closeConfirmModal(true);
  });

  // Global keyboard handler: Escape closes modal/drawer; Tab traps focus in modal
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (modal && !modal.hidden) {
        closeConfirmModal(true);
        return;
      }
      closeNav(true);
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

  document.addEventListener('submit', (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    const msg = form.getAttribute('data-confirm');
    if (msg) {
      e.preventDefault();
      const title = form.getAttribute('data-confirm-title') || 'Confirm Action';
      if (!openConfirmModal(form, title, msg)) {
        if (window.confirm(msg)) {
          HTMLFormElement.prototype.submit.call(form);
        }
      }
      return;
    }
    // Loading/disabled feedback on non-confirm forms that pass validation
    if (!e.defaultPrevented && form.method.toLowerCase() === 'post') {
      const submitBtn = form.querySelector('button[type="submit"], button:not([type])');
      if (submitBtn instanceof HTMLButtonElement) {
        submitBtn.setAttribute('aria-busy', 'true');
        submitBtn.classList.add('is-submitting');
      }
    }
  });

  // =========================================================================
  // 5. Setup Wizard Architecture Selector (Communal vs Individual)
  // =========================================================================
  const archRadios = document.querySelectorAll('input[name="architecture_mode"]');
  const archDbFields = document.getElementById('arch-individual-fields');
  if (archRadios.length && archDbFields) {
    const syncArch = () => {
      const checked = document.querySelector('input[name="architecture_mode"]:checked');
      archDbFields.hidden = !(checked instanceof HTMLInputElement && checked.value === 'individual');
    };
    archRadios.forEach((r) => r.addEventListener('change', syncArch));
    syncArch();
  }

  // =========================================================================
  // 6. Password Eye Toggle
  // =========================================================================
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

  // =========================================================================
  // 7. Copy to Clipboard Buttons
  // =========================================================================
  document.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const val = btn.getAttribute('data-copy') || '';
      try {
        await navigator.clipboard.writeText(val);
        const old = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(() => { btn.textContent = old; }, 1400);
      } catch {}
    });
  });

  // =========================================================================
  // 8. Message Board Character Counter + Template Quick-Fill
  // =========================================================================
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

  // =========================================================================
  // 9. Load .json File Directly into Import Textarea
  // =========================================================================
  document.querySelectorAll('[data-json-file-target]').forEach((input) => {
    input.addEventListener('change', () => {
      const targetId = input.getAttribute('data-json-file-target');
      const target = targetId ? document.getElementById(targetId) : null;
      const file = input.files && input.files[0];
      if (!file || !(target instanceof HTMLTextAreaElement)) return;
      const reader = new FileReader();
      reader.onload = () => { target.value = String(reader.result || ''); };
      reader.readAsText(file);
    });
  });

  // =========================================================================
  // 10. 6-Step Setup Wizard Navigation (/setup)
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
    const reviewArch = document.getElementById('review-arch');
    const reviewDiff = document.getElementById('review-diff');
    const reviewUser = document.getElementById('review-user');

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
      if (reviewArch) {
        reviewArch.textContent = checked instanceof HTMLInputElement && checked.value === 'individual'
          ? 'Individual (PEN + STEN DBs)'
          : 'Communal (Shared MariaDB)';
      }
      if (reviewDiff && diffEl instanceof HTMLSelectElement) {
        reviewDiff.textContent = diffEl.value.toUpperCase();
      }
      if (reviewUser && userEl instanceof HTMLInputElement) {
        reviewUser.textContent = userEl.value.trim() || 'admin';
      }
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
      const err = validateAccountStep();
      if (err) {
        e.preventDefault();
        step = 5;
        render();
        showErr(err);
      } else {
        showErr('');
      }
    });
    render();
  }
})();
