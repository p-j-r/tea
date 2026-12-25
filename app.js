/* Tea: shared helpers, the add box, Today and Week. Plain browser JavaScript, no build step. */
(function () {
  'use strict';

  const st = {
    view: 'today',
    week: 0, // weeks from the current one
    today: null,
    days: {}, // ISO date -> calendar day
    tracks: [],
    tasks: [],
    anchors: [],
    missed: [],
    spoons: 'normal',
    inbox: { untriaged_captures: [], plan_threads: [] },
    google: null, // the Google Calendar link
    settings: null,
    smaller: null, // id of the task whose "make it smaller" form is open
    undo: [],
    redo: []
  };
  const T = window.Tea = { st, views: {}, actions: {}, submits: {}, changes: {} };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  // ---- Server ---------------------------------------------------------------

  async function req(method, url, body) {
    if (T.phone) return checked(await T.phone.request(method, url, body)); // There is no server on the phone.
    const headers = { Accept: 'application/json' };
    if (method !== 'GET') headers['X-Tea-Request'] = '1';
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (_) {
      throw new Error('Tea is not running any more. Open Tea again and nothing is lost.');
    }
    if (res.status === 401) {
      window.location.reload();
      throw new Error('Tea is locked. Open it again from the Tea app.');
    }
    return checked({ status: res.status, data: await res.json().catch(() => null) });
  }
  function checked({ status, data }) {
    if (status >= 200 && status < 300) return data;
    const err = new Error(data?.error || `Something went wrong (${status}).`);
    err.status = status;
    throw err;
  }
  const get = (u) => req('GET', u);
  const post = (u, b = {}) => req('POST', u, b);
  const patch = (u, b) => req('PATCH', u, b);
  const put = (u, b) => req('PUT', u, b);
  const del = (u) => req('DELETE', u);

  // ---- Dates and times ------------------------------------------------------

  const pad = (n) => String(n).padStart(2, '0');
  const fmtMin = (m) => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
  function fmtDur(m) {
    const n = Math.max(0, Math.round(m));
    if (n < 60) return `${n} min`;
    return n % 60 ? `${Math.floor(n / 60)}h ${n % 60}m` : `${n / 60}h`;
  }
  const asUtc = (iso) => new Date(`${iso}T00:00:00Z`);
  function addDays(iso, delta) {
    const d = asUtc(iso);
    d.setUTCDate(d.getUTCDate() + delta);
    return d.toISOString().slice(0, 10);
  }
  const weekday = (iso) => (asUtc(iso).getUTCDay() + 6) % 7; // Monday = 0
  const mondayOf = (iso) => addDays(iso, -weekday(iso));
  const fmtDate = (iso, opts) => asUtc(iso).toLocaleDateString('en-US', { timeZone: 'UTC', ...opts });

  /** Date and minute of the day in the time zone Tea plans in. */
  function localNow() {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: st.settings?.display_tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
    }).formatToParts(new Date()).map((p) => [p.type, p.value]));
    return { date: `${parts.year}-${parts.month}-${parts.day}`, minute: Number(parts.hour) * 60 + Number(parts.minute) };
  }

  /** A day inside a sentence: “today”, “tomorrow”, “Friday”. */
  const dayInText = (iso) => (iso <= addDays(st.today, 1) ? dayName(iso).toLowerCase() : dayName(iso));

  function dayName(iso) {
    if (iso === st.today) return 'Today';
    if (iso === addDays(st.today, 1)) return 'Tomorrow';
    const near = iso > st.today && iso < addDays(st.today, 7);
    return fmtDate(iso, near ? { weekday: 'long' } : { weekday: 'short', month: 'short', day: 'numeric' });
  }

  // ---- The add box: plain words to a task ------------------------------------------

  const readAddBox = (text) => get(`/api/quick-add?text=${encodeURIComponent(text)}`);

  async function renderAddPreview() {
    const box = $('add-preview');
    const raw = $('add-input').value.trim();
    if (!raw) {
      box.hidden = true;
      return;
    }
    const e = await readAddBox(raw);
    if ($('add-input').value.trim() !== raw) return; // More was typed in the meantime.
    box.hidden = false;
    box.innerHTML = `<span class="grow">${esc(`“${e.title}”, ${e.summary}`)}</span>
      <button class="text-btn" type="button" data-act="park-new">Keep as a thought instead</button>`;
  }

  async function submitAdd() {
    const text = $('add-input').value.trim();
    if (text) await addTask('/api/quick-add', { text });
  }

  async function addTask(url, body) {
    const known = new Set(st.tracks.map((t) => t.id));
    const task = await post(url, body);
    clearAdd();
    closeDialog();
    await refresh();
    did(`Added. ${whenSentence(task.id)}`, {
      undo: async () => {
        await batch([{ op: 'delete_task', task_id: task.id }]);
        const left = st.tasks.some((t) => t.track_id === task.track_id && t.id !== task.id);
        if (!known.has(task.track_id) && !left) await patch(`/api/tracks/${task.track_id}`, { archived: true });
      },
      redo: async () => {
        await patch(`/api/tracks/${task.track_id}`, { archived: false });
        await batch([{ op: 'restore_task', task_id: task.id }]);
      }
    });
  }

  function clearAdd() {
    $('add-input').value = '';
    renderAddPreview();
  }

  // ---- Reading the plan -------------------------------------------------------

  const taskOf = (id) => st.tasks.find((t) => t.id === id);
  const trackOf = (id) => st.tracks.find((t) => t.id === id);
  const activeTracks = () => st.tracks.filter((t) => !t.archived);
  const blocksOn = (iso) => st.days[iso]?.blocks || [];
  const doneOn = (iso) => st.tasks.filter((t) => t.completed_on === iso);

  function dot(trackId) {
    const i = Math.max(0, activeTracks().findIndex((t) => t.id === trackId));
    return `<span class="dot tone-${i % 4}" aria-hidden="true"></span>`;
  }

  /** First planned block of a task, as { date, start, minutes }. */
  function firstBlock(taskId) {
    for (const iso of Object.keys(st.days).sort()) {
      const b = blocksOn(iso).find((x) => x.task_id === taskId);
      if (b) return { date: iso, start: b.start_minute_of_day, minutes: b.duration_minutes };
    }
    return null;
  }

  function whenText(taskId) {
    const missed = st.missed.find((m) => m.task_id === taskId);
    if (missed) return `Slipped, was ${dayName(missed.missed_date)}`;
    const b = firstBlock(taskId);
    return b ? `${dayName(b.date)} ${fmtMin(b.start)}` : 'Later';
  }
  function whenSentence(taskId) {
    const b = firstBlock(taskId);
    return b ? `Planned for ${dayInText(b.date)} at ${fmtMin(b.start)}.` : 'Tea will plan it once there is room.';
  }

  /** The first small step, unless it is the filler Tea stores when none was given. */
  const firstStep = (task) => (/^Open and start: /.test(task?.micro_ignition_step || '') ? '' : task?.micro_ignition_step || '');

  /** Blocks sit on a 15-minute grid; a shorter task still shows its own length. */
  function blockMinutes(b) {
    const t = taskOf(b.task_id);
    const left = t ? t.estimated_minutes - t.logged_minutes : 0;
    return left > 0 ? Math.min(b.duration_minutes, left) : b.duration_minutes;
  }

  // ---- Undo -------------------------------------------------------------------

  const batch = (ops) => post('/api/actions/undo-batch', { ops });
  const restoreOp = (t) => ({
    op: 'restore_patch', task_id: t.id, pinned_slot: t.pinned_slot || null, pin_next: t.pin_next,
    estimated_minutes: t.estimated_minutes, triage_state: t.triage_state
  });

  /** Tells the user what happened and remembers how to reverse it. */
  function did(message, step) {
    if (step) {
      st.undo.push({ ...step, label: message });
      st.undo = st.undo.slice(-30);
      st.redo = [];
    }
    renderUndo();
    toast(message, Boolean(step));
  }
  function renderUndo() {
    $('undo-btn').disabled = !st.undo.length;
    $('undo-btn').title = st.undo.length ? `Undo: ${st.undo[st.undo.length - 1].label}` : 'Nothing to undo';
  }
  async function stepBack() {
    const step = st.undo.pop();
    if (!step) return;
    try {
      await step.undo();
    } catch (e) {
      st.undo.push(step);
      throw e;
    }
    if (step.redo) st.redo.push(step);
    await refresh();
    renderUndo();
    toast('Undone.');
  }
  async function stepForward() {
    const step = st.redo.pop();
    if (!step) return;
    await step.redo();
    st.undo.push(step);
    await refresh();
    renderUndo();
    toast('Done again.');
  }

  let toastTimer = 0;
  function toast(message, undoable = false) {
    const el = $('toast');
    el.innerHTML = `<span>${esc(message)}</span>${undoable ? '<button type="button" data-act="undo">Undo</button>' : ''}`;
    el.hidden = false;
    const hide = () => {
      if (el.matches(':hover, :focus-within')) toastTimer = setTimeout(hide, 2000);
      else el.hidden = true;
    };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hide, undoable ? 9000 : 5000);
  }

  // ---- Timer: kept in this browser, saved to the plan on Stop or Done ------------

  const TIMER_KEY = 'tea.timer';
  function timer() {
    try {
      const t = JSON.parse(localStorage.getItem(TIMER_KEY));
      return t && taskOf(t.taskId)?.status === 'open' ? t : null;
    } catch (_) {
      return null;
    }
  }
  const elapsed = (t) => Math.max(0, Math.floor((Date.now() - t.startedAt) / 60000));

  /** Saves the running timer. Returns the undo steps and a sentence if the time was adjusted. */
  async function saveTimer(taskId) {
    const t = timer();
    if (!t || t.taskId !== taskId) return { ops: [], note: '' };
    const task = taskOf(taskId);
    let minutes = Math.max(1, elapsed(t));
    let note = '';
    if (minutes > Math.max(180, task.estimated_minutes * 3)) {
      note = ` The timer ran for ${fmtDur(minutes)}, so Tea counted ${fmtDur(task.estimated_minutes)}.`;
      minutes = task.estimated_minutes;
    }
    const res = await post(`/api/tasks/${taskId}/progress`, { minutes });
    localStorage.removeItem(TIMER_KEY);
    return { ops: [{ op: 'void_time_entry', entry_id: res.entry.id }], note, minutes };
  }

  async function finish(taskId) {
    const saved = await saveTimer(taskId);
    await post(`/api/tasks/${taskId}/done`);
    await refresh();
    did(`Done.${saved.note}`, {
      undo: () => batch([{ op: 'reopen_task', task_id: taskId }, ...saved.ops]),
      redo: () => batch([{ op: 'complete_task', task_id: taskId }])
    });
  }

  async function moveTask(task, slot, message) {
    await patch(`/api/tasks/${task.id}`, { pinned_slot: slot });
    await refresh();
    did(message, {
      undo: () => batch([restoreOp(task)]),
      redo: () => patch(`/api/tasks/${task.id}`, { pinned_slot: slot })
    });
  }

  // ---- Today ------------------------------------------------------------------

  function nowCard(task, block) {
    const running = timer();
    const isRunning = running?.taskId === task.id;
    const step = firstStep(task);
    const time = isRunning
      ? `${fmtDur(elapsed(running))} so far`
      : `${fmtMin(block.start_minute_of_day)}, ${fmtDur(blockMinutes(block))}`;
    const id = `data-id="${esc(task.id)}"`;
    const buttons = st.smaller === task.id ? smallerForm(task) : `<div class="actions">
        ${isRunning
    ? `<button class="btn primary" type="button" data-act="done" ${id}>Done</button>
           <button class="btn" type="button" data-act="stop" ${id}>Stop for now</button>`
    : `<button class="btn primary" type="button" data-act="start" ${id}>Start</button>
           <button class="btn" type="button" data-act="done" ${id}>Done</button>`}
        <button class="text-btn push" type="button" data-act="smaller" ${id}>Make it smaller</button>
        ${isRunning ? '' : `<button class="text-btn" type="button" data-act="not-today" ${id}>Not today</button>`}
      </div>`;
    return `<section class="now" aria-label="${isRunning ? 'In progress' : 'Now'}">
      <div class="now-top">
        <span class="project">${dot(task.track_id)}<span class="clip">${esc(trackOf(task.track_id)?.title)}</span></span>
        <span class="meta" ${isRunning ? 'id="elapsed"' : ''}>${esc(time)}</span>
      </div>
      <button class="row-title now-title" type="button" data-act="edit" ${id}>${esc(task.title)}</button>
      ${step ? `<p class="honey"><span class="lead">Just start with</span>${esc(step)}</p>` : ''}
      ${buttons}
    </section>`;
  }

  function smallerForm(task) {
    return `<form class="section" data-submit="smaller" data-id="${esc(task.id)}">
      <label class="lab">What is the first small bit?
        <input class="field" name="title" maxlength="140" required value="${esc(firstStep(task))}" placeholder="Something you could do right now" />
      </label>
      <label class="lab">How long?
        <select class="field" name="minutes"><option>5</option><option selected>10</option><option>15</option><option>20</option></select>
      </label>
      <div class="actions">
        <button class="btn primary" type="submit">Do this first</button>
        <button class="text-btn" type="button" data-act="smaller-cancel">Never mind</button>
        <button class="text-btn push" type="button" data-act="break-task" data-id="${esc(task.id)}">Break all of it into steps</button>
      </div>
    </form>`;
  }

  function planRow(item) {
    if (item.fixed) {
      return `<li class="row quiet"><span class="time">${item.time}</span><button class="row-title" type="button" ${item.open}>${esc(item.title)}</button><span class="mins meta">${esc(item.kind)}</span></li>`;
    }
    const b = item.block;
    return `<li class="row"><span class="time">${fmtMin(b.start_minute_of_day)}</span>${dot(b.track_id)}
      <button class="row-title" type="button" data-act="edit" data-id="${esc(b.task_id)}">${esc(b.task_title)}</button>
      <span class="mins meta">${fmtDur(blockMinutes(b))}</span></li>`;
  }

  /** Birthdays, holidays and other all-day entries. They label a day and never fill it. */
  const allDay = (iso) => [...new Map((st.days[iso]?.external_busy || []).filter((e) => e.all_day).map((e) => [e.title, e])).values()]
    .map((e) => `<button class="plain" type="button" ${openEvent(iso, e)}>${esc(e.title)}</button>`);
  const openEvent = (iso, e) => `data-act="event" data-date="${iso}" data-id="${esc(e.uid)}"`;

  /** Tasks, protected times and calendar events of a day in time order. */
  function dayItems(iso, blocks, fromMinute) {
    const day = st.days[iso];
    if (!day) return [];
    const fixed = [
      ...day.anchors.map((a) => ({ start: a.start_minute_of_day, end: a.end_minute_of_day, title: a.label, kind: 'Protected', open: 'data-act="protected"' })),
      ...(day.external_busy || []).filter((e) => !e.all_day).map((e) => ({ start: e.start_minute_of_day, end: e.end_minute_of_day, title: e.title, kind: 'Calendar', open: openEvent(iso, e) }))
    ].filter((f) => f.end > fromMinute).map((f) => ({ ...f, fixed: true, time: fmtMin(f.start) }));
    return [...blocks.map((b) => ({ start: b.start_minute_of_day, block: b })), ...fixed].sort((a, b) => a.start - b.start);
  }

  /** One quiet line about the calendar link: an invitation, or a warning when Tea may be out of date. */
  function calendarNote() {
    if (T.phone) return T.phone.note();
    const g = st.google;
    if (g.connected) {
      if (!g.last_error || Date.now() - (g.last_checked_ms || 0) < 3600000) return '';
      return '<p class="meta">Google Calendar has not answered for a while, so events here may be old. <button class="text-btn" type="button" data-act="go" data-view="settings">See why</button></p>';
    }
    if (g.borrowed || g.from_phone.length || localStorage.getItem('tea.no-calendar')) return '';
    return `<p class="meta">See your calendar here, and have Tea on your phone.
      <button class="text-btn" type="button" data-act="phone-code">Connect</button><button class="text-btn" type="button" data-act="no-calendar">Not now</button></p>`;
  }

  T.views.today = () => {
    const now = localNow();
    const running = timer();
    const blocks = blocksOn(st.today);
    const current = running ? taskOf(running.taskId) : taskOf(blocks[0]?.task_id);
    const block = blocks.find((b) => b.task_id === current?.id);
    const planned = blocks.reduce((sum, b) => sum + blockMinutes(b), 0);
    const doneCount = doneOn(st.today).length;
    const summary = [
      ...allDay(st.today),
      doneCount ? `${doneCount} done today.` : '',
      planned ? `${fmtDur(planned)} planned. That is enough.` : ''
    ].filter(Boolean).join(' ');

    const slipped = st.missed.filter((m) => m.task_id !== current?.id);
    const catchUp = slipped.length ? `<section class="honey catch-up">
      <div><strong>${slipped.length === 1 ? '1 thing slipped.' : `${slipped.length} things slipped.`} That happens.</strong>
      <p>Tea can find ${slipped.length === 1 ? 'it a new time' : 'them new times'} over the next days.</p></div>
      <button class="btn" type="button" data-act="catch-up">Find ${slipped.length === 1 ? 'a new time' : 'new times'}</button></section>` : '';

    const rest = dayItems(st.today, blocks.filter((b) => b !== block), now.minute);
    const nextDay = Object.keys(st.days).sort().find((iso) => iso > st.today && blocksOn(iso).length);
    let body;
    if (current) {
      body = nowCard(current, block)
        + (rest.length ? `<section class="section"><h2>Then</h2><ul>${rest.map(planRow).join('')}</ul></section>` : '');
    } else {
      const next = nextDay && blocksOn(nextDay)[0];
      const words = next
        ? ['Nothing left today.', `You can stop here. Next up is ${dayInText(nextDay)} at ${fmtMin(next.start_minute_of_day)}.`]
        : st.tasks.some((t) => t.status === 'done')
          ? ['Nothing planned.', 'Enjoy the space, or add something above.']
          : ['Nothing planned yet.', 'Write one thing above. Tea finds a time for it.'];
      const more = next ? '<div class="actions"><button class="text-btn" type="button" data-act="more">I have room for more</button></div>' : '';
      body = `<section><h2>${words[0]}</h2><p>${esc(words[1])}</p>${more}</section>`
        + (rest.length ? `<ul>${rest.map(planRow).join('')}</ul>` : '')
        + (next ? `<section class="section"><h2>${esc(dayName(nextDay))}</h2><ul>${dayItems(nextDay, blocksOn(nextDay), 0).map(planRow).join('')}</ul></section>` : '');
    }

    return `<div class="column stack">
      <div class="head"><div><h1>${fmtDate(st.today, { weekday: 'long', month: 'long', day: 'numeric' })}</h1>${summary ? `<p class="meta">${summary}</p>` : ''}</div>
        <div class="actions"><span id="energy-label">Energy</span><div class="seg" role="group" aria-labelledby="energy-label">
          ${['low', 'normal', 'high'].map((l) => `<button type="button" data-act="energy" data-level="${l}" aria-pressed="${st.spoons === l}">${l[0].toUpperCase()}${l.slice(1)}</button>`).join('')}
        </div></div></div>
      ${catchUp}${body}${calendarNote()}</div>`;
  };

  // ---- Week -------------------------------------------------------------------

  T.views.week = () => {
    const monday = addDays(mondayOf(st.today), st.week * 7);
    const sunday = addDays(monday, 6);
    const sameMonth = monday.slice(0, 7) === sunday.slice(0, 7);
    const title = `${fmtDate(monday, { month: 'long', day: 'numeric' })} to ${fmtDate(sunday, sameMonth ? { day: 'numeric' } : { month: 'long', day: 'numeric' })}`;
    const columns = Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((iso) => {
      const done = doneOn(iso).map((t) => `<li><button class="card" type="button" data-act="edit" data-id="${esc(t.id)}">
        <span class="meta">${dot(t.track_id)}Done</span><span class="is-finished">${esc(t.title)}</span></button></li>`).join('');
      const items = dayItems(iso, blocksOn(iso), 0).filter((i) => !i.fixed || i.kind === 'Calendar').map((i) => (i.fixed
        ? `<li><button class="card fixed" type="button" ${i.open}><span class="meta">${i.time}, calendar</span><span>${esc(i.title)}</span></button></li>`
        : `<li><div class="card" role="button" tabindex="0" draggable="true" data-act="edit" data-id="${esc(i.block.task_id)}">
            <span class="meta">${dot(i.block.track_id)}${fmtMin(i.start)}, ${fmtDur(blockMinutes(i.block))}</span><span>${esc(i.block.task_title)}</span></div></li>`)).join('');
      const isToday = iso === st.today;
      const isEmpty = !st.week && iso < st.today && !done && !items && !allDay(iso).length;
      return `<section class="day${isToday ? ' is-today' : ''}${isEmpty ? ' is-empty' : ''}" data-date="${iso}" aria-label="${fmtDate(iso, { weekday: 'long', month: 'long', day: 'numeric' })}">
        <h2 class="day-name"><span>${isToday ? 'Today' : fmtDate(iso, { weekday: 'long' })}</span><small>${fmtDate(iso, { month: 'short', day: 'numeric' })}</small>${allDay(iso).map((t) => `<small>${t}</small>`).join('')}</h2>
        <ul class="section">${done}${items}</ul>
        ${iso < st.today ? '' : `<button class="add-here" type="button" data-act="add-form" data-date="${iso}" aria-label="Add something on ${fmtDate(iso, { weekday: 'long' })}">+</button>`}</section>`;
    }).join('');
    return `<div class="week stack">
      <div class="head"><h1>${title}</h1><div class="actions">
        <button class="btn" type="button" data-act="week" data-step="-1" ${st.week <= -12 ? 'disabled' : ''}>Earlier</button>
        <button class="btn" type="button" data-act="week" data-step="0" ${st.week ? '' : 'disabled'}>This week</button>
        <button class="btn" type="button" data-act="week" data-step="1" ${st.week >= 12 ? 'disabled' : ''}>Later</button></div></div>
      <div class="days">${columns}</div>
      <p class="meta">${T.phone ? 'Tap anything to open it, or + to add to a day.' : 'Click anything to open it, or drag a task to another day.'}</p></div>`;
  };

  // ---- Task editor ------------------------------------------------------------

  function openDialog(html) {
    const d = $('dialog');
    d.innerHTML = html;
    if (!d.open) d.showModal();
    if (T.phone) d.focus(); // Or the keyboard would cover half of it at once.
    d.scrollTop = 0;
    showChips();
  }
  const closeDialog = () => $('dialog').close();

  /** Buttons for the usual answers, next to a field for any other. The field is what counts. */
  const chips = (label, name, answers, field) => `<div class="lab" role="group" aria-label="${label}">${label}<div class="chips">
      ${answers.map(([value, text]) => `<button class="chip" type="button" data-act="chip" data-for="${name}" data-value="${value}">${text}</button>`).join('')}${field}</div></div>`;
  /** Looks like the other buttons and opens the calendar or the clock of the device. An empty field would be a blank box on a phone. */
  const picker = (type, label, value) => `<span class="chip pick" data-act="pick"><span data-label="${label}"></span><input name="${type}" type="${type}" aria-label="${label}" value="${esc(value)}" /></span>`;
  const whenFields = (date, start, minutes) => chips('Day', 'date', [['', 'Any day'], [st.today, 'Today'], [addDays(st.today, 1), 'Tomorrow']],
    picker('date', 'Pick a day', date))
    + chips('Time', 'time', [['', 'Any time']], picker('time', 'Pick a time', start == null ? '' : fmtMin(start)))
    + chips('How long', 'minutes', [[15, '15 min'], [30, '30 min'], [60, '1h'], [120, '2h']],
      `<span class="unit"><input class="chip" name="minutes" type="number" inputmode="numeric" min="5" max="480" required aria-label="Minutes" value="${minutes}" /> min</span>`);
  function showChips() {
    $('dialog').querySelectorAll('.chips').forEach((group) => {
      const buttons = [...group.querySelectorAll('button')];
      const field = group.querySelector('input');
      buttons.forEach((b) => b.setAttribute('aria-pressed', b.dataset.value === field.value));
      const other = !buttons.some((b) => b.dataset.value === field.value);
      const pick = field.closest('.pick');
      (pick || field).classList.toggle('is-picked', other);
      if (!pick) return;
      const label = pick.querySelector('[data-label]');
      label.textContent = !other ? label.dataset.label
        : field.type === 'date' ? fmtDate(field.value, { weekday: 'short', month: 'short', day: 'numeric' }) : field.value;
    });
  }
  /** A time needs a day, so the two change together, where the user can see it. */
  function picked(field) {
    const { date, time } = field.form.elements;
    if (field === time && time.value && !date.value) date.value = time.value > fmtMin(localNow().minute) ? st.today : addDays(st.today, 1);
    if (field === date && !date.value) time.value = '';
    showChips();
  }
  $('dialog').addEventListener('input', (ev) => { if (ev.target.closest('.chips')) picked(ev.target); });

  function slotFrom(f) {
    const time = f.get('time');
    const date = f.get('date');
    return date ? { date, start_minute_of_day: time ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) : null } : null;
  }

  /** Everything about a new task on one form. `text` is read like the add box. */
  async function openAdd({ text = '', day = '', start = null, date = null, notes = '' } = {}) {
    const picked = `&day=${day || ''}${start == null ? '' : `&start=${start}`}`;
    const e = text.trim() || day || start != null ? await get(`/api/quick-add?text=${encodeURIComponent(text.trim())}${picked}`) : {};
    const project = e.project || '';
    const names = activeTracks().map((t) => t.title);
    if (project && !names.includes(project)) names.push(project);
    openDialog(`<form data-submit="add-full"><h2>Add something</h2>
      <label class="lab">What<input class="field" name="title" maxlength="200" required value="${esc(e.title)}" placeholder="Call mum" /></label>
      ${whenFields(date || e.date, e.start, e.minutes || 30)}
      <label class="lab">Notes<textarea class="field" name="notes" placeholder="Notes, links, an address">${esc(notes)}</textarea></label>
      ${names.length ? `<label class="lab">Project<select class="field" name="project"><option value="">Everyday</option>
        ${names.filter((n) => n !== 'Everyday').map((n) => `<option ${n === project ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>` : ''}
      <p class="problem" data-problem hidden></p>
      <div class="actions"><button class="btn primary" type="submit">Add</button><button class="btn" type="button" data-act="close">Cancel</button>
        ${T.phone?.newEvent || st.google.connected ? '<button class="text-btn" type="button" data-act="as-event">Make it a calendar event</button>' : ''}</div></form>`);
    if (!e.title) $('dialog').querySelector('[name="title"]').focus();
  }
  T.submits['add-full'] = (f) => addTask('/api/tasks', {
    title: f.get('title').trim(), notes: f.get('notes').trim(), estimated_minutes: Number(f.get('minutes')),
    pinned_slot: slotFrom(f), track_title: f.get('project') || null
  });

  // ---- Calendar events ----------------------------------------------------------

  /** Notes of an event as plain text. Google keeps some as HTML. */
  function plainText(notes) {
    if (!/<[a-z][^>]*>/i.test(notes)) return notes.trim();
    const page = new DOMParser().parseFromString(notes.replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n'), 'text/html');
    page.querySelectorAll('script, style').forEach((el) => el.remove());
    page.querySelectorAll('a[href]').forEach((a) => {
      const href = a.getAttribute('href').replace(/^(mailto|tel):/, '');
      if (!a.textContent.includes(href)) a.append(` ${href}`);
    });
    return page.body.textContent.replace(/\n{3,}/g, '\n\n').trim();
  }
  const LINKS = /(https?:\/\/[^\s<>"]+|www\.[^\s<>"]+)|([\w.+-]+@[\w-]+\.[\w.-]*\w)|(\+?\(?\d[\d ().-]{7,}\d)/gi;
  const linkTo = (href, text, cls = '') => `<a ${cls ? `class="${cls}" ` : ''}href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;
  /** Web addresses, mail addresses and phone numbers in a text, as links. */
  function linkTokens(text) {
    return [...text.matchAll(LINKS)].map((m) => {
      const shown = m[1] ? m[1].replace(/[.,;:!?)\]]+$/, '') : m[0];
      const digits = shown.replace(/\D/g, '').length;
      if (m[3] && (digits < 9 || digits > 15 || /^\d{4}-\d\d/.test(shown))) return null;
      const href = m[1] ? (/^www/i.test(shown) ? `https://${shown}` : shown) : m[2] ? `mailto:${shown}` : `tel:${shown.replace(/[^\d+]/g, '')}`;
      return { at: m.index, shown, href };
    }).filter(Boolean);
  }
  function linkify(text) {
    let from = 0;
    const parts = linkTokens(text).map(({ at, shown, href }) => {
      const before = esc(text.slice(from, at));
      from = at + shown.length;
      return before + linkTo(href, shown);
    });
    return parts.join('') + esc(text.slice(from));
  }
  const linksIn = (text) => {
    const links = linkTokens(text || '');
    return links.length ? `<p class="meta said">${links.map((l) => linkTo(l.href, l.shown)).join('<br />')}</p>` : '';
  };
  const CALL = /https:\/\/(?:meet\.google\.com|[\w.-]*zoom\.us|teams\.microsoft\.com|teams\.live\.com|[\w.-]*webex\.com|meet\.jit\.si)\/[^\s<>"]+/i;

  async function showEvent(iso, uid) {
    const e = (st.days[iso]?.external_busy || []).find((x) => x.uid === uid);
    if (!e) return;
    const more = T.phone?.eventDetails?.(e) || await get(`/api/calendar-event?calendar=${encodeURIComponent(e.feed_id)}&id=${encodeURIComponent(uid)}`);
    const place = plainText(more.location || '');
    const notes = plainText(more.notes || '');
    const call = `${place} ${notes}`.match(CALL)?.[0];
    const isPlace = place && !/^(https?:|www\.)/i.test(place);
    const q = encodeURIComponent(place);
    const day = fmtDate(iso, { weekday: 'long', month: 'long', day: 'numeric' });
    const open = more.here
      ? '<button class="btn" type="button" data-act="open-event">Open in my calendar</button>'
      : more.google ? linkTo(`https://calendar.google.com/calendar/r/day/${iso.replaceAll('-', '/')}`, 'Open in Google Calendar', 'btn') : '';
    openDialog(`<div class="event" data-date="${iso}" data-id="${esc(uid)}">
      <div><h2>${esc(e.title)}</h2><p>${esc(day)}${e.all_day ? ', all day' : `, ${fmtMin(e.start_minute_of_day)} to ${fmtMin(e.end_minute_of_day)}`}</p><p class="meta">${esc(e.feed_name)}</p></div>
      ${call ? `<div>${linkTo(call, 'Join the call', 'btn primary')}</div>` : ''}
      ${place ? `<section class="section"><p class="said">${linkify(place)}</p>${isPlace ? `<div class="actions">
        ${linkTo(T.phone?.app ? `geo:0,0?q=${q}` : `https://www.google.com/maps/search/?api=1&query=${q}`, 'Show on map', 'btn')}
        ${linkTo(`https://www.google.com/maps/dir/?api=1&destination=${q}`, 'Directions', 'btn')}</div>` : ''}</section>` : ''}
      ${notes ? `<section class="section"><p class="said">${linkify(notes)}</p></section>` : ''}
      ${more.google && !more.known ? '<p class="meta">Its place and notes are in Google Calendar.</p>' : ''}
      <div class="actions">${open}<button class="text-btn" type="button" data-act="task-for-event">Add a task for this</button>
        <button class="text-btn push" type="button" data-act="close">Close</button></div></div>`);
  }

  /** What was tapped on the home screen: a task, an event, or a line to add with more details. */
  async function openThing(what) {
    const [, kind, rest] = what.match(/^(\w+):([^]*)$/) || [];
    if (kind === 'add') return openAdd(JSON.parse(rest));
    if (kind === 'task' && taskOf(rest)) return openEditor(taskOf(rest));
    if (kind === 'event') return showEvent(rest.slice(0, 10), rest.slice(11));
  }

  function openEditor(task) {
    const slot = task.pinned_slot;
    const isDone = task.status === 'done';
    const id = `data-id="${esc(task.id)}"`;
    openDialog(`<form data-submit="edit" ${id}>
      <div><h2>Change this task</h2><p class="meta">${esc(trackOf(task.track_id)?.title)}${isDone ? ', done' : `, ${esc(whenText(task.id))}`}</p></div>
      <label class="lab">Task<input class="field" name="title" maxlength="200" required value="${esc(task.title)}" /></label>
      ${whenFields(slot?.date, slot?.start_minute_of_day, task.estimated_minutes)}
      <label class="lab">First small step<input class="field" name="step" maxlength="200" value="${esc(firstStep(task))}" placeholder="Optional. What would you do first?" /></label>
      ${isDone ? '' : `<p class="meta">Too big? <button class="text-btn" type="button" data-act="break-task" ${id}>Break it down into steps</button></p>`}
      <label class="lab">Notes<textarea class="field" name="notes" placeholder="Notes, links, an address">${esc(task.notes)}</textarea></label>
      ${linksIn(task.notes)}
      <p class="problem" data-problem hidden></p>
      <div class="actions"><button class="btn primary" type="submit">Save</button><button class="btn" type="button" data-act="close">Cancel</button>
        <span class="push"></span>
        ${isDone ? `<button class="text-btn" type="button" data-act="reopen" ${id}>Not done after all</button>`
    : `<button class="text-btn" type="button" data-act="done" ${id}>Done</button><button class="text-btn" type="button" data-act="park" ${id}>Keep for later</button>`}
        <button class="text-btn" type="button" data-act="delete" ${id}>Delete</button></div>
    </form>`);
  }

  T.submits.edit = async (f, id) => {
    const task = taskOf(id);
    const slot = slotFrom(f);
    const { date, start_minute_of_day: start } = slot || { date: null, start_minute_of_day: null };
    const old = task.pinned_slot || null;
    const step = f.get('step').trim();
    const texts = { title: f.get('title').trim(), notes: f.get('notes').trim(), micro_ignition_step: step || (firstStep(task) ? '' : task.micro_ignition_step) };
    const change = { ...texts, estimated_minutes: Number(f.get('minutes')) };
    if ((old?.date ?? null) !== date || (old?.start_minute_of_day ?? null) !== start) change.pinned_slot = slot;
    await patch(`/api/tasks/${id}`, change);
    closeDialog();
    await refresh();
    did('Saved.', {
      undo: async () => {
        await patch(`/api/tasks/${id}`, { title: task.title, notes: task.notes, micro_ignition_step: task.micro_ignition_step });
        await batch([restoreOp(task)]);
      },
      redo: () => patch(`/api/tasks/${id}`, change)
    });
  };

  T.submits.smaller = async (f, id) => {
    const res = await post(`/api/tasks/${id}/first-bit`, { title: f.get('title'), minutes: Number(f.get('minutes')) });
    // Time already spent belongs to the big task; the clock starts again with the small step.
    const saved = await saveTimer(id);
    st.smaller = null;
    await refresh();
    did('Just this one first. The rest can wait.', { undo: () => batch([...res.undo_ops, ...saved.ops]) });
  };

  // ---- Buttons ----------------------------------------------------------------

  Object.assign(T.actions, {
    undo: stepBack,
    close: closeDialog,
    go: (el) => go(el.dataset.view),
    week: (el) => { const s = Number(el.dataset.step); st.week = s ? st.week + s : 0; return refresh(); },
    edit: (el) => openEditor(taskOf(el.dataset.id)),
    event: (el) => showEvent(el.dataset.date, el.dataset.id),
    chip: (el) => {
      const field = el.closest('.chips').querySelector('input');
      field.value = el.dataset.value;
      picked(field);
    },
    pick: (el) => {
      const field = el.querySelector('input');
      field.focus();
      try { field.showPicker(); } catch (_) { /* It is open already, or this browser has none and takes typing. */ }
    },
    'add-form': (el) => openAdd(el.dataset.date ? { date: el.dataset.date } : { text: $('add-input').value }),
    'as-event': (el) => {
      const form = el.closest('form');
      if (!form.reportValidity()) return;
      const f = new FormData(form);
      const slot = slotFrom(f) || { date: st.today, start_minute_of_day: null };
      const event = { title: f.get('title').trim(), notes: f.get('notes').trim(), date: slot.date, start: slot.start_minute_of_day, minutes: Number(f.get('minutes')) };
      closeDialog();
      clearAdd();
      if (T.phone?.newEvent) return T.phone.newEvent(event);
      const compact = (iso) => iso.replaceAll('-', '');
      const at = (m) => `${compact(addDays(event.date, Math.floor(m / 1440)))}T${fmtMin(m).replace(':', '')}00`;
      const dates = event.start == null ? `${compact(event.date)}/${compact(addDays(event.date, 1))}` : `${at(event.start)}/${at(event.start + event.minutes)}`;
      const ask = new URLSearchParams({ action: 'TEMPLATE', text: event.title, details: event.notes, dates, ctz: st.settings.display_tz });
      window.open(`https://calendar.google.com/calendar/render?${ask}`, '_blank', 'noopener');
      toast('Save it in Google Calendar. Tea shows it within a few minutes.');
    },
    'open-event': (el) => {
      const { date, id } = el.closest('.event').dataset;
      closeDialog();
      T.phone.openEvent(st.days[date].external_busy.find((x) => x.uid === id));
    },
    'task-for-event': (el) => {
      const { date, id } = el.closest('.event').dataset;
      const e = st.days[date].external_busy.find((x) => x.uid === id);
      return openAdd({ date: date < st.today ? null : date, notes: `For ${e.title}, ${fmtDate(date, { weekday: 'long', month: 'long', day: 'numeric' })}` });
    },
    protected: async () => {
      await T.actions.go({ dataset: { view: 'settings' } });
      const part = document.querySelector('[data-part="protected"]');
      part.open = true;
      part.scrollIntoView();
    },
    done: async (el) => { closeDialog(); await finish(el.dataset.id); },
    start: async (el) => {
      const other = timer();
      if (other) await saveTimer(other.taskId);
      localStorage.setItem(TIMER_KEY, JSON.stringify({ taskId: el.dataset.id, startedAt: Date.now() }));
      render();
    },
    stop: async (el) => {
      const saved = await saveTimer(el.dataset.id);
      await refresh();
      did(`${fmtDur(saved.minutes || 0)} saved. The rest stays in your plan.${saved.note}`, { undo: () => batch(saved.ops) });
    },
    smaller: (el) => { st.smaller = el.dataset.id; render(); document.querySelector('[data-submit="smaller"] input')?.focus(); },
    'no-calendar': () => { localStorage.setItem('tea.no-calendar', '1'); render(); toast('Fine. It stays in Settings if you want it later.'); },
    'smaller-cancel': () => { st.smaller = null; render(); },
    'not-today': (el) => moveTask(taskOf(el.dataset.id), { date: addDays(st.today, 1), start_minute_of_day: null }, 'Moved to tomorrow.'),
    energy: async (el) => {
      const before = st.spoons;
      const { level } = el.dataset;
      if (level === before) return;
      const set = (l) => post('/api/spoons', { level: l });
      const tasksToday = blocksOn(st.today).length;
      await set(level);
      await refresh();
      const lighter = blocksOn(st.today).length < tasksToday ? 'Lighter day. The rest moved on.' : 'Energy set to low.';
      did({ low: lighter, normal: 'Back to a normal day.', high: 'A bit more room today.' }[level], { undo: () => set(before), redo: () => set(level) });
    },
    more: async () => {
      // Setting the energy level again lets Tea fill today afresh.
      await post('/api/spoons', { level: st.spoons });
      await refresh();
      toast(blocksOn(st.today).length ? 'Here is a bit more.' : 'Today is already full. You can still drag a task to today in Week.');
    },
    'catch-up': async () => {
      const res = await post('/api/catch-up/reschedule');
      await refresh();
      did('New times found.', { undo: () => batch(res.undo_ops) });
    },
    'park-new': async () => {
      const raw_text = $('add-input').value.trim();
      if (!raw_text) return;
      const thought = await post('/api/captures', { raw_text });
      clearAdd();
      await refresh();
      did('Kept with your parked thoughts in Everything.', { undo: () => post(`/api/captures/${thought.id}/dismiss`) });
    },
    park: async (el) => {
      const task = taskOf(el.dataset.id);
      closeDialog();
      await patch(`/api/tasks/${task.id}`, { triage_state: 'parked' });
      await refresh();
      did('Parked. It will not be planned until you say so.', { undo: () => batch([restoreOp(task)]) });
    },
    delete: async (el) => {
      const task_id = el.dataset.id;
      closeDialog();
      await del(`/api/tasks/${task_id}`);
      await refresh();
      did('Deleted.', { undo: () => batch([{ op: 'restore_task', task_id }]), redo: () => batch([{ op: 'delete_task', task_id }]) });
    },
    reopen: async (el) => {
      const task_id = el.dataset.id;
      closeDialog();
      await post(`/api/tasks/${task_id}/reopen`);
      await refresh();
      did('Back in your plan.', { undo: () => batch([{ op: 'complete_task', task_id }]), redo: () => batch([{ op: 'reopen_task', task_id }]) });
    }
  });

  // ---- Loading and drawing ----------------------------------------------------

  async function load() {
    st.settings ??= await get('/api/settings');
    const today = localNow().date;
    const monday = addDays(mondayOf(today), st.week * 7);
    const from = monday < today ? monday : today;
    const month = addDays(today, 27);
    const to = addDays(monday, 6) > month ? addDays(monday, 6) : month;
    const [calendar, focus, all, inbox, google] = await Promise.all([
      get(`/api/calendar?from=${from}&to=${to}`), get('/api/focus'), get('/api/tracks'), get('/api/inbox'), get('/api/google-calendar')
    ]);
    st.today = calendar.today;
    st.days = Object.fromEntries(calendar.days.map((d) => [d.date, d]));
    st.missed = focus.missed_blocks || [];
    st.spoons = focus.spoons;
    st.tracks = all.tracks;
    st.tasks = all.tasks;
    st.anchors = all.anchors;
    st.inbox = inbox;
    st.google = google;
  }

  async function refresh() {
    await load();
    render();
  }

  function render() {
    const view = $('view');
    // Redrawing replaces the buttons, so put keyboard focus back on the same one.
    const { act, id, level, step } = document.activeElement?.dataset || {};
    view.innerHTML = T.views[st.view]();
    $('add-form').hidden = !['today', 'everything'].includes(st.view);
    document.querySelectorAll('.top [data-view]').forEach((b) => {
      if (b.dataset.view === st.view) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    if (act && document.activeElement === document.body) {
      [...view.querySelectorAll(`[data-act="${act}"]`)]
        .find((b) => b.dataset.id === id && b.dataset.level === level && b.dataset.step === step)?.focus({ preventScroll: true });
    }
  }

  async function go(view) {
    st.view = view;
    st.smaller = null;
    if (view === 'week') st.week = 0;
    await refresh();
    window.scrollTo(0, 0);
    $('view').focus({ preventScroll: true });
  }

  /** Runs a handler and shows any failure in plain words, next to the form if there is one. */
  async function run(fn, form) {
    try {
      await fn();
    } catch (e) {
      const box = form?.querySelector('[data-problem]');
      if (box) {
        box.textContent = e.message;
        box.hidden = false;
        box.scrollIntoView({ block: 'nearest' });
      } else {
        toast(e.message);
      }
    }
  }

  const working = new Set(); // one click, one action
  document.addEventListener('click', async (ev) => {
    const el = ev.target.closest('[data-act]');
    if (!el || working.has(el) || !T.actions[el.dataset.act]) return;
    working.add(el);
    await run(() => T.actions[el.dataset.act](el), el.closest('form'));
    working.delete(el);
  });
  document.addEventListener('change', (ev) => {
    const handler = T.changes[ev.target.dataset?.change];
    if (handler) run(() => handler(ev.target));
  });
  document.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const form = ev.target;
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    await run(() => (form.id === 'add-form' ? submitAdd() : T.submits[form.dataset.submit](new FormData(form), form.dataset.id)), form);
    button.disabled = false;
  });
  $('add-input').addEventListener('input', () => run(renderAddPreview));

  document.addEventListener('keydown', (ev) => {
    const typing = ev.target.closest?.('input, textarea, select');
    if (['Enter', ' '].includes(ev.key) && ev.target.matches?.('.card[role="button"]')) {
      // Week cards are not real buttons, because some browsers cannot drag those.
      ev.preventDefault();
      ev.target.click();
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'z' && !typing) {
      ev.preventDefault();
      run(ev.shiftKey ? stepForward : stepBack);
    } else if (ev.key === '/' && !typing && !$('add-form').hidden && !$('dialog').open) {
      ev.preventDefault();
      $('add-input').focus();
    }
  });

  // Moving a task to another day in Week
  let dragged = null;
  const dayUnder = (ev) => {
    const day = dragged && ev.target.closest?.('.day');
    return day && day.dataset.date >= st.today ? day : null;
  };
  document.addEventListener('dragstart', (ev) => {
    const card = ev.target.closest?.('.card[draggable]');
    if (!card) return;
    dragged = { id: card.dataset.id, from: card.closest('.day').dataset.date };
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', card.textContent.trim());
  });
  document.addEventListener('dragover', (ev) => {
    const day = dayUnder(ev);
    document.querySelectorAll('.day.is-over').forEach((d) => d !== day && d.classList.remove('is-over'));
    if (day) {
      ev.preventDefault();
      day.classList.add('is-over');
    }
  });
  document.addEventListener('drop', (ev) => {
    const day = dayUnder(ev);
    if (!day) return;
    ev.preventDefault();
    const { id, from } = dragged;
    const { date } = day.dataset;
    if (date === from) return;
    const task = taskOf(id);
    // A time the user chose moves along with the task.
    const slot = { date, start_minute_of_day: task.pinned_slot?.start_minute_of_day ?? null };
    run(() => moveTask(task, slot, `Moved to ${dayInText(date)}.`));
  });
  document.addEventListener('dragend', () => {
    dragged = null;
    document.querySelectorAll('.day.is-over').forEach((d) => d.classList.remove('is-over'));
  });

  // Keep the plan in step with the clock without disturbing anyone who is typing.
  const isBusy = () => $('dialog').open || dragged || document.querySelector('#view :is(input, textarea, select):focus, #view form')
    || !['today', 'week', 'everything'].includes(st.view);
  let ticks = 0;
  setInterval(() => {
    const t = timer();
    if (t && $('elapsed')) $('elapsed').textContent = `${fmtDur(elapsed(t))} so far`;
    ticks += 1;
    if (!document.hidden && !isBusy()) {
      // Changes from the phone show within a minute; the rest is only about the clock.
      const before = JSON.stringify(st);
      load().then(() => { if (ticks % 5 === 0 || JSON.stringify(st) !== before) render(); }).catch(() => {});
    }
  }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !isBusy()) refresh().catch(() => {});
  });
  // What the phone changes over Wi-Fi shows at once.
  let lastChange = 0;
  setInterval(async () => {
    if (T.phone || document.hidden || isBusy()) return; // The phone app does this itself.
    const { at } = await get('/api/changes').catch(() => ({ at: lastChange }));
    if (at === lastChange) return;
    lastChange = at;
    const before = JSON.stringify(st);
    await load().catch(() => {});
    if (JSON.stringify(st) !== before && !isBusy()) render();
  }, 4000);

  Object.assign(T, {
    $, esc, req, get, post, patch, put, del, fmtMin, fmtDur, fmtDate, dayName, addDays, activeTracks, taskOf, trackOf, dot,
    firstStep, whenText, whenSentence, firstBlock, batch, restoreOp, did, toast, openDialog, closeDialog, refresh, render, go, isBusy, clearAdd, openThing
  });
  document.addEventListener('DOMContentLoaded', async () => {
    await run(refresh);
    // On a phone this would push the keyboard up over the plan.
    if (!T.phone && document.activeElement === document.body && !$('add-form').hidden) $('add-input').focus();
  });
})();
