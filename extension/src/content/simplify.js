/* Coordinate with Simplify's visible application UI. Keep the form snapshot inside this page. */
(function (root) {
  const JC = (root.JC = root.JC || {});
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();

  function fillButton() {
    // The installed Simplify Copilot renders its public panel in this open shadow root.
    const roots = [...document.querySelectorAll('.simplify-jobs-shadow-root')].map((host) => host.shadowRoot).filter(Boolean);
    for (const shadow of roots) {
      for (const host of shadow.querySelectorAll('.simplify-jobs-shadow-root')) if (host.shadowRoot && !roots.includes(host.shadowRoot)) roots.push(host.shadowRoot);
      const button = shadow.querySelector('button#fill-button');
      if (!button || !JC.dom.isVisible(button)) continue;
      const rect = button.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) continue;
      const label = clean(button.innerText || button.textContent || button.getAttribute('aria-label'));
      const start = /^(autofill this page|autofill with simplify|continue filling this page)$/.test(label);
      const finished = /^run autofill again$/.test(label);
      const busy = /^(autofilling|filling|autofilling this page)(?:\s.*)?$/.test(label);
      if (start || finished || busy) return { button, start, finished, busy, disabled: button.disabled || button.getAttribute('aria-disabled') === 'true' };
    }
    return null;
  }

  function formSnapshot() {
    return JSON.stringify(JC.fields.scan().map((field) => [field.ref, field.el.value || '', field.el.checked || false, field.listboxText || '', field.picked || false, field.el.files?.length || 0, (field.els || []).map((el) => el.checked)]));
  }

  async function run() {
    const url = location.href;
    let state = null;
    for (let i = 0; i < 20; i++) {
      state = fillButton();
      if (state && (state.finished || state.busy || (state.start && !state.disabled))) break;
      await sleep(500);
    }
    if (!state || (!state.finished && !state.busy && (!state.start || state.disabled))) {
      return { ok: false, error: 'Simplify’s autofill button is unavailable. Open its panel on the application and try again, or choose Fill missing after Simplify.' };
    }
    let snapshot = formSnapshot();
    let changed = false;
    let observedBusy = state.busy;
    const alreadyFilled = state.finished;
    let stableSince = Date.now();
    const startedAt = stableSince;
    if (state.start && !state.disabled) state.button.click();
    for (;;) {
      await sleep(500);
      if (location.href !== url) return { ok: false, error: 'The application page changed during Simplify autofill. Review the new page.' };
      const now = Date.now();
      const next = formSnapshot();
      if (next !== snapshot) { snapshot = next; changed = true; stableSince = now; }
      state = fillButton();
      if (state?.busy) { observedBusy = true; stableSince = now; }
      // Wait for an explicit idle state and a quiet form so delayed resume parsing can finish.
      const idle = state && !state.busy && (state.finished || (state.start && !state.disabled));
      if (idle && (alreadyFilled || state.finished || observedBusy || changed) && now - stableSince >= 3000) {
        return { ok: true, alreadyFilled, changed };
      }
      if (!alreadyFilled && !observedBusy && !changed && !state?.finished && now - startedAt > 15000) return { ok: false, error: 'Simplify did not start filling. Click its autofill button manually, then use Fill missing after Simplify.' };
      if (now - startedAt > 120000) return { ok: false, error: 'Simplify is taking longer than expected. Wait for it to finish, then fill the remaining fields.' };
    }
  }

  JC.simplify = { run };
})(globalThis);
