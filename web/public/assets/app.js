(() => {
  'use strict';

  // Mobile sidebar drawer toggle
  const menuBtn = document.getElementById('fb-mobile-menu');
  const backdrop = document.getElementById('fb-sidebar-backdrop');
  const closeNav = () => document.body.classList.remove('nav-open');
  menuBtn?.addEventListener('click', () => document.body.classList.toggle('nav-open'));
  backdrop?.addEventListener('click', closeNav);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeNav(); });

  // Setup wizard architecture selector (Communal vs Individual)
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

  // Confirm destructive actions
  document.addEventListener('submit', (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    const msg = form.getAttribute('data-confirm');
    if (msg && !window.confirm(msg)) {
      e.preventDefault();
    }
  });

  // Password eye toggle
  document.querySelectorAll('[data-eye-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-eye-target');
      const input = id ? document.getElementById(id) : null;
      if (!(input instanceof HTMLInputElement)) return;
      input.type = input.type === 'password' ? 'text' : 'password';
    });
  });

  // Copy to clipboard buttons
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

  // Message Board character counter + template quick-fill
  const msgArea = document.getElementById('fb-msg-body');
  const msgCount = document.getElementById('fb-msg-count');
  const msgTitle = document.getElementById('fb-msg-title');
  if (msgArea && msgCount) {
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

  // Load .json file directly into import textarea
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

  // 6-step Setup Wizard navigation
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

    const render = () => {
      panes.forEach((p) => { p.classList.toggle('active', Number(p.getAttribute('data-step')) === step); });
      items.forEach((it) => {
        const s = Number(it.getAttribute('data-step'));
        it.classList.toggle('active', s === step);
        it.classList.toggle('done', s < step);
      });
      if (label) label.textContent = `Step ${step} of ${total}`;
      if (btnPrev) btnPrev.classList.toggle('is-invisible', step === 1);
      if (btnNext) btnNext.hidden = step >= total;
      if (btnFinish) btnFinish.hidden = step < total;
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
