/* Tea on the phone: talks to the Rust app in worker.js, and keeps the phone and the computer in step. */
(function () {
  'use strict';
  const T = window.Tea;
  const { st, esc, get, post, refresh, toast, openDialog, closeDialog } = T;
  const MINUTE = 60000;

  // ---- The app in the background --------------------------------------------------
  // Only one window can have the plan file open. A hidden one lets go of it, so the installed
  // app and a browser tab that was left open do not get in each other's way.

  let worker = null;
  let starting = null;
  let letGo = null; // releases the lock that says "this window has the plan"
  let elsewhere = false; // another window took over, and keeps the plan until the user says so
  let count = 0;
  const waiting = new Map(); // what the page asked and has no answer to yet

  function stop() {
    worker?.terminate();
    letGo?.();
    worker = starting = letGo = null;
    for (const { reject } of waiting.values()) reject(new Error('Tea was interrupted. Please try that again.'));
    waiting.clear();
  }

  const PROBLEMS = {
    NoModificationAllowedError: 'Tea is open in another window. Close it there and try again.',
    NotSupportedError: 'This browser cannot keep your plan. Open Tea in Chrome or Samsung Internet, and not in a private window.',
    SecurityError: 'This browser does not let Tea keep your plan. Open Tea in a normal window, not a private one.'
  };
  const blocked = (text) => openDialog(`<div class="section"><h2>Tea cannot open here</h2><p>${esc(text)}</p>
    <div class="actions"><button class="btn primary" type="button" data-act="phone-retry">Try again</button></div></div>`);

  /** Resolves once this window has the plan, taking it from another visible window if needed. */
  const takePlan = () => new Promise((have) => {
    let mine = null;
    navigator.locks.request('tea-plan', { steal: true }, () => new Promise((done) => {
      mine = letGo = done;
      have();
    })).catch(() => {
      if (letGo !== mine) return;
      elsewhere = true;
      stop();
      openDialog(`<div class="section"><h2>Tea is open in another window</h2><p>Everything is saved. Only one window at a time can change your plan.</p>
        <div class="actions"><button class="btn primary" type="button" data-act="phone-retry">Use Tea here</button></div></div>`);
    });
  });

  function start() {
    starting ??= (async () => {
      await takePlan();
      const mine = worker = new Worker('worker.js', { type: 'module' });
      const open = new Promise((resolve, reject) => waiting.set('open', { resolve, reject }));
      mine.onmessage = ({ data }) => {
        const asked = waiting.get(data.id);
        waiting.delete(data.id);
        if (data.problem) asked?.reject(Object.assign(new Error(PROBLEMS[data.problem.name] || `Your plan on this phone could not be opened (${data.problem.message}).`), { blocks: true }));
        else if (data.failed) asked?.reject(new Error('Something went wrong inside Tea. Please try again.'));
        else asked?.resolve(data);
      };
      mine.onerror = () => {
        if (worker !== mine) return;
        waiting.get('open')?.reject(Object.assign(new Error('Tea could not start. Check your internet connection once, then try again.'), { blocks: true }));
        waiting.delete('open');
        stop(); // The next request starts it anew.
      };
      await open;
    })().catch((err) => {
      if (err.blocks) {
        stop();
        if (!document.hidden) blocked(err.message);
      }
      throw err;
    });
    return starting;
  }

  async function ask(method, path, body) {
    if (elsewhere) throw new Error('Tea is open in another window.');
    await start();
    const id = count += 1;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      worker.postMessage({ id, method, path, body });
    });
  }

  let unsent = false; // a change that has not travelled yet
  let timer = 0;
  async function request(method, path, body) {
    const { status, body: bytes } = await ask(method, path, body === undefined ? undefined : JSON.stringify(body));
    if (method !== 'GET' && status < 300 && !/^\/api\/(devices|google-calendar)/.test(path)) {
      unsent = true;
      clearTimeout(timer);
      timer = setTimeout(inStep, 3000);
    }
    let data = null;
    try { data = JSON.parse(new TextDecoder().decode(bytes)); } catch (_) { /* Not every answer has a text. */ }
    return { status, data };
  }

  // ---- In step with the computer --------------------------------------------------

  let devices = { connected: false, devices: [] };
  let swapping = null;
  const calendarsAreOld = () => devices.connected && Date.now() - (st.google?.last_checked_ms || 0) > 5 * MINUTE;

  function inStep() {
    clearTimeout(timer);
    swapping ??= (async () => {
      if (navigator.onLine === false) return;
      unsent = false;
      const answer = await post('/api/devices/swap');
      devices = answer.devices;
      if (devices.waiting) timer = setTimeout(inStep, 5000);
      if (devices.last_error) unsent = true;
      let news = answer.changed;
      if (!document.hidden && calendarsAreOld()) {
        await post('/api/google-calendar/check');
        news = true;
      }
      if (news && !document.hidden && !T.isBusy()) await refresh();
    })().catch(() => { unsent = true; }).finally(() => { swapping = null; });
    return swapping;
  }

  const atMost = (ms, work) => Promise.race([work, new Promise((done) => setTimeout(done, ms))]);
  let newVersion = false;
  document.addEventListener('visibilitychange', async () => {
    if (!document.hidden) {
      if (newVersion && !T.isBusy()) return window.location.reload();
      return inStep();
    }
    if (devices.connected && (unsent || swapping)) await atMost(5000, Promise.resolve(swapping).then(() => unsent && inStep()));
    for (let i = 0; i < 20 && document.hidden && waiting.size; i += 1) await atMost(100, new Promise(() => {}));
    if (document.hidden) stop();
  });
  window.addEventListener('online', () => { if (!document.hidden) inStep(); });
  setInterval(() => { if (!document.hidden && devices.connected) inStep(); }, MINUTE);

  // ---- Connecting -----------------------------------------------------------------

  /** Opened from the code on the computer. The address bar must not keep the key. */
  let code = null;
  function readCode() {
    if (!window.location.hash.startsWith('#connect=')) return;
    code = window.location.href;
    window.history.replaceState(null, '', window.location.pathname);
    if (android) return openDialog(`<div class="section"><h2>Get the Tea app first</h2>
      <p>Then open it, press “Scan its code”, and scan the same code again. Your plan is there at once.</p>
      <div class="actions"><a class="btn primary" href="Tea.apk" download>Get the app</a>
        <button class="btn" type="button" data-act="close">Not now</button></div></div>`);
    if (/#connect=2\.[^.]+\.\?near=/.test(code)) return openDialog(`<div class="section"><h2>One more step on your computer</h2>
      <p>A browser cannot use your Wi-Fi directly. In Tea on your computer, open Settings and choose “Set up Google”. Then scan a new code.</p>
      <div class="actions"><button class="btn" type="button" data-act="close">Close</button></div></div>`);
    openDialog(`<div class="section"><h2>Connect this phone to your plan?</h2>
      <p>Your plan appears here, and what you change on one side shows up on the other. Only go on if you just scanned the code from your own Tea.</p>
      <p class="problem" data-problem hidden></p>
      <div class="actions"><button class="btn primary" type="button" data-act="phone-connect">Connect</button>
        <button class="btn" type="button" data-act="close">Not now</button></div></div>`);
  }
  async function connect(link) {
    devices = await post('/api/devices/join', { code: link });
    code = null;
    navigator.storage.persist?.();
    st.settings = null;
    await T.go('today');
    toast(devices.waiting ? 'Connected. Your plan arrives as soon as your computer has sent it.' : 'Connected. Your plan is here.');
    inStep();
  }

  // ---- Installing and updating ----------------------------------------------------

  let install = null;
  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
    install = ev;
    if (st.today && !T.isBusy()) T.render();
  });
  window.addEventListener('appinstalled', () => {
    install = null;
    navigator.storage.persist?.();
    if (!T.isBusy()) T.render();
  });
  const installed = () => window.matchMedia('(display-mode: standalone)').matches;

  /** The Android app lies next to this page. It has the widget, and needs no script for the calendars. */
  const android = /Android/.test(navigator.userAgent);
  const GET_APP = '<a class="btn" href="Tea.apk" download>Get the app</a>';

  async function keepOffline() {
    const reg = await navigator.serviceWorker.register('sw.js');
    const first = !navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (first) return;
      newVersion = true;
      if (justOpened) window.location.reload();
    });
    // A new version is put to use when Tea is opened, never while someone is typing.
    let justOpened = Boolean(reg.waiting);
    if (justOpened) {
      reg.waiting.postMessage('use-now');
      setTimeout(() => { justOpened = false; }, 3000);
    }
  }

  // ---- What the shared screens ask for ----------------------------------------------

  T.phone = {
    request,
    /** One quiet strip on Today. */
    note() {
      if (devices.connected && devices.last_error && Date.now() - (devices.last_ms || 0) > 60 * MINUTE) {
        return '<p class="meta">Changes have not reached your other devices for a while. <button class="text-btn" type="button" data-act="go" data-view="settings">See why</button></p>';
      }
      if (android && !localStorage.getItem('tea.no-app')) {
        return `<div class="strip"><p class="grow">Tea is now an Android app too, with a widget and your phone’s calendars.</p>${GET_APP}
          <button class="text-btn" type="button" data-act="phone-no-app">Not now</button></div>`;
      }
      if (!install || installed() || localStorage.getItem('tea.no-install')) return '';
      return `<div class="strip"><p class="grow">Put Tea on your home screen. It also works offline.</p>
        <button class="btn" type="button" data-act="phone-install">Install</button>
        <button class="text-btn" type="button" data-act="phone-no-install">Not now</button></div>`;
    },
    section() {
      const put = android ? `<p>Tea is an Android app too, with a widget.</p><div class="actions">${GET_APP}</div>` : installed() ? '' : install
        ? '<div class="actions"><button class="btn" type="button" data-act="phone-install">Put Tea on the home screen</button></div>'
        : '<p class="meta">To get Tea its own icon, open your browser’s menu and choose “Install app” or “Add to home screen”.</p>';
      if (!devices.connected) {
        return `<section class="section"><h2>Phone and computer</h2>
          <p>To have the same plan on both, press “Connect” in Tea on your computer and scan the code with this phone’s camera.</p>
          <details data-part="paste"><summary>Use a link instead</summary><form class="section" data-submit="phone-code"><div class="actions"><label class="sr-only" for="phone-code">Connection link</label>
            <input class="field grow" id="phone-code" name="code" autocomplete="off" required placeholder="Connection link" />
            <button class="btn" type="submit">Connect</button></div><p class="problem" data-problem hidden></p></form></details>${put}</section>`;
      }
      return `<section class="section"><h2>Connected</h2>
        ${devices.last_error ? `<p class="problem">${esc(devices.last_error)}</p>` : ''}
        <p>All your devices have the same plan. It is kept in your Google Calendar, so nothing is lost if this browser is cleared.</p>
        ${T.deviceList(devices)}
        <div class="actions"><button class="btn" type="button" data-act="phone-check">Check now</button>
          <button class="text-btn" type="button" data-act="phone-off">Disconnect</button></div>${put}</section>`;
    }
  };

  Object.assign(T.actions, {
    'phone-no-app': () => { localStorage.setItem('tea.no-app', '1'); T.render(); },
    'phone-retry': async () => {
      elsewhere = false;
      closeDialog();
      await refresh();
      readCode();
      inStep();
    },
    'phone-connect': async (el) => {
      el.textContent = 'Connecting…';
      el.disabled = true;
      try {
        await connect(code);
        closeDialog();
      } catch (err) {
        const box = document.querySelector('#dialog [data-problem]');
        if (!box) throw err; // A different message has taken its place.
        box.textContent = err.message;
        box.hidden = false;
        el.textContent = 'Try again';
        el.disabled = false;
      }
    },
    'phone-check': async (el) => {
      el.textContent = 'Checking…';
      await inStep();
      await refresh();
      toast(devices.last_error ? 'That did not work.' : 'Checked.');
    },
    'phone-off': async () => {
      await T.req('DELETE', '/api/google-calendar');
      devices = await get('/api/devices');
      await refresh();
      toast('Disconnected. Your plan stays on both.');
    },
    'phone-install': async () => {
      const ask_ = install;
      install = null;
      await ask_?.prompt();
      T.render();
    },
    'phone-no-install': () => {
      localStorage.setItem('tea.no-install', '1');
      T.render();
    }
  });
  T.submits['phone-code'] = (f) => connect(f.get('code'));

  // Files are made here, as there is no server to download them from.
  document.addEventListener('click', async (ev) => {
    const link = ev.target.closest('a[href^="/api/"]');
    if (!link) return;
    ev.preventDefault();
    try {
      const { body, kind } = await ask('GET', link.getAttribute('href'));
      const file = document.createElement('a');
      file.href = URL.createObjectURL(new Blob([body], { type: kind }));
      file.download = link.download || 'tea';
      file.click();
      setTimeout(() => URL.revokeObjectURL(file.href), MINUTE);
    } catch (err) {
      toast(err.message);
    }
  });

  window.addEventListener('hashchange', readCode);
  document.addEventListener('DOMContentLoaded', async () => {
    keepOffline().catch(() => {}); // Without it Tea still works, only not offline.
    readCode();
    devices = await get('/api/devices').catch(() => devices);
    if (devices.connected) inStep();
  });
})();
