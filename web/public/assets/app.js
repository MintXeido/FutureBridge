(() => {
  'use strict';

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

    const render = () => {
      panes.forEach((p) => { p.classList.toggle('active', Number(p.getAttribute('data-step')) === step); });
      items.forEach((it) => {
        const s = Number(it.getAttribute('data-step'));
        it.classList.toggle('active', s === step);
        it.classList.toggle('done', s < step);
      });
      if (label) label.textContent = `Step ${step} of ${total}`;
      if (btnPrev) btnPrev.style.visibility = step === 1 ? 'hidden' : 'visible';
      if (btnNext) btnNext.style.display = step < total ? 'inline-flex' : 'none';
      if (btnFinish) btnFinish.style.display = step === total ? 'inline-flex' : 'none';
    };

    btnPrev?.addEventListener('click', () => { if (step > 1) { step--; render(); } });
    btnNext?.addEventListener('click', () => { if (step < total) { step++; render(); } });
    items.forEach((it) => {
      it.addEventListener('click', () => {
        const s = Number(it.getAttribute('data-step'));
        if (s >= 1 && s <= total) { step = s; render(); }
      });
    });
    render();
  }
})();
