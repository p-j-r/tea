/* Tea: Everything, Break it down and Settings. */
(function () {
  'use strict';

  const T = window.Tea;
  const { st, $, esc, get, post, patch, put, del, fmtMin, fmtDur, dayName, activeTracks, taskOf, trackOf, dot, batch, restoreOp, did, toast, openDialog, closeDialog, refresh, render, go } = T;

  // ---- Everything -------------------------------------------------------------

  const openTasks = (trackId) => st.tasks
    .filter((t) => t.track_id === trackId && t.status === 'open' && t.triage_state !== 'parked')
    .sort((a, b) => whenKey(a).localeCompare(whenKey(b)) || a.order_index - b.order_index);
  function whenKey(task) {
    const b = T.firstBlock(task.id);
    return b ? `${b.date} ${fmtMin(b.start)}` : '9999';
  }

  function taskRow(task) {
    const id = `data-id="${esc(task.id)}"`;
    const isDone = task.status === 'done';
    const left = Math.max(task.estimated_minutes - task.logged_minutes, 0) || task.estimated_minutes;
    return `<li class="row">
      <button class="tick${isDone ? ' is-done' : ''}" type="button" data-act="${isDone ? 'reopen' : 'done'}" ${id} aria-label="${isDone ? 'Mark as not done' : 'Mark as done'}: ${esc(task.title)}"></button>
      <button class="row-title${isDone ? ' is-finished' : ''}" type="button" data-act="edit" ${id}>${esc(task.title)}</button>
      <span class="mins meta">${isDone ? esc(task.completed_on ? dayName(task.completed_on) : 'Done') : `${esc(T.whenText(task.id))}, ${fmtDur(left)}`}</span></li>`;
  }

  function projectSection(track) {
    const open = openTasks(track.id);
    const done = st.tasks.filter((t) => t.track_id === track.id && t.status === 'done')
      .sort((a, b) => (b.completed_on || '').localeCompare(a.completed_on || ''));
    if (!open.length && !done.length && track.title === 'Everyday') return '';
    return `<section class="section">
      <div class="section-head"><h2 class="project">${dot(track.id)}<span>${esc(track.title)}</span></h2>
        <button class="text-btn" type="button" data-act="project" data-id="${esc(track.id)}">Change</button></div>
      ${open.length ? `<ul>${open.map(taskRow).join('')}</ul>` : `<p class="meta">${done.length ? 'All done.' : `Nothing here. Add “#${esc(track.title.split(/\s+/)[0])}” to a task to put it here.`}</p>`}
      ${done.length ? `<details><summary>${done.length} done</summary><ul>${done.slice(0, 50).map(taskRow).join('')}</ul></details>` : ''}
    </section>`;
  }

  function parkedRow({ kind, id, text }) {
    const data = `data-kind="${kind}" data-id="${esc(id)}"`;
    const main = kind === 'draft'
      ? `<button class="text-btn" type="button" data-act="draft-open" ${data}>Continue the plan</button>`
      : `${kind === 'thought' ? `<button class="text-btn" type="button" data-act="break-thought" ${data}>Break it down</button>` : ''}
         <button class="text-btn" type="button" data-act="plan-parked" ${data}>Plan it</button>`;
    return `<li class="row"><span class="grow">${esc(text)}</span><span class="actions">${main}
      <button class="text-btn" type="button" data-act="let-go" ${data}>Let go</button></span></li>`;
  }

  T.views.everything = () => {
    const tracks = activeTracks().slice().sort((a, b) => (a.title === 'Everyday') - (b.title === 'Everyday') || a.title.localeCompare(b.title));
    const away = st.tracks.filter((t) => t.archived && st.tasks.some((x) => x.track_id === t.id));
    const parked = [
      ...st.inbox.plan_threads.filter((t) => t.status === 'drafting').map((t) => ({ kind: 'draft', id: t.id, text: t.goal_text })),
      ...st.inbox.untriaged_captures.map((c) => ({ kind: 'thought', id: c.id, text: c.raw_text })),
      ...st.tasks.filter((t) => t.status === 'open' && t.triage_state === 'parked' && !trackOf(t.track_id)?.archived).map((t) => ({ kind: 'task', id: t.id, text: t.title }))
    ];
    const sections = tracks.map(projectSection).join('');
    return `<div class="column stack">
      <div class="head"><h1>Everything</h1><button class="btn" type="button" data-act="break-new">Break something down</button></div>
      ${sections || '<p>No tasks yet. Write one thing above.</p>'}
      <section class="section"><h2>Parked thoughts</h2>
        <p class="meta">Not planned. They can wait here as long as you like.</p>
        ${parked.length ? `<ul>${parked.map(parkedRow).join('')}</ul>` : ''}</section>
      ${away.length ? `<details><summary>${away.length} project${away.length === 1 ? '' : 's'} put away</summary><ul>${away.map((t) => `<li class="row"><span class="grow">${esc(t.title)}</span>
        <button class="text-btn" type="button" data-act="bring-back" data-id="${esc(t.id)}">Bring back</button></li>`).join('')}</ul></details>` : ''}
    </div>`;
  };

  const archive = (id, archived) => patch(`/api/tracks/${id}`, { archived });

  Object.assign(T.actions, {
    project: (el) => {
      const track = trackOf(el.dataset.id);
      const id = `data-id="${esc(track.id)}"`;
      openDialog(`<form data-submit="project" ${id}><h2>Change this project</h2>
        <label class="lab">Name<input class="field" name="title" maxlength="80" required value="${esc(track.title)}" /></label>
        <p class="problem" data-problem hidden></p>
        <div class="actions"><button class="btn primary" type="submit">Save</button><button class="btn" type="button" data-act="close">Cancel</button>
          <button class="text-btn push" type="button" data-act="put-away" ${id}>Put it away</button></div>
        <p class="meta">Putting a project away takes its tasks out of your plan. You can bring it back any time.</p></form>`);
    },
    'put-away': async (el) => {
      const { id } = el.dataset;
      closeDialog();
      await archive(id, true);
      await refresh();
      did('Project put away.', { undo: () => archive(id, false), redo: () => archive(id, true) });
    },
    'bring-back': async (el) => {
      const { id } = el.dataset;
      await archive(id, false);
      await refresh();
      did('Project is back.', { undo: () => archive(id, true), redo: () => archive(id, false) });
    },
    'plan-parked': async (el) => {
      const { id, kind } = el.dataset;
      let taskId = id;
      let undo;
      if (kind === 'task') {
        const before = taskOf(id);
        await patch(`/api/tasks/${id}`, { triage_state: 'accepted' });
        undo = () => batch([restoreOp(before)]);
      } else {
        const text = st.inbox.untriaged_captures.find((c) => c.id === id).raw_text;
        const task = await post(`/api/captures/${id}/to-task`);
        taskId = task.id;
        undo = async () => {
          await batch([{ op: 'delete_task', task_id: task.id }]);
          await post('/api/captures', { raw_text: text });
        };
      }
      await refresh();
      did(T.whenSentence(taskId), { undo });
    },
    'let-go': async (el) => {
      const { id, kind } = el.dataset;
      let undo;
      if (kind === 'task') {
        await del(`/api/tasks/${id}`);
        undo = () => batch([{ op: 'restore_task', task_id: id }]);
      } else if (kind === 'draft') {
        const { goal_text, capture_id } = st.inbox.plan_threads.find((t) => t.id === id);
        await del(`/api/plan-threads/${id}`);
        if (capture_id) await post(`/api/captures/${capture_id}/dismiss`);
        undo = () => post('/api/captures', { raw_text: goal_text });
      } else {
        const { raw_text } = st.inbox.untriaged_captures.find((c) => c.id === id);
        await post(`/api/captures/${id}/dismiss`);
        undo = () => post('/api/captures', { raw_text });
      }
      await refresh();
      did('Let go.', { undo });
    },
    'break-new': () => openPlan({ goal: '' }),
    'break-typed': () => openPlan({ goal: $('add-input').value.trim() }),
    'break-task': async (el) => {
      const task = taskOf(el.dataset.id);
      if ($('dialog').open) closeDialog();
      await openPlan({ goal: [task.title, task.notes].filter(Boolean).join('\n'), replaces: task.id });
    },
    'break-thought': (el) => openPlan({ goal: st.inbox.untriaged_captures.find((c) => c.id === el.dataset.id).raw_text, captureId: el.dataset.id }),
    'draft-open': async (el) => {
      const thread = st.inbox.plan_threads.find((t) => t.id === el.dataset.id);
      await openPlan({ goal: thread.goal_text, captureId: thread.capture_id, replaces: thread.replaces_task_id, thread });
    }
  });

  T.submits.project = async (f, id) => {
    const before = trackOf(id).title;
    const title = f.get('title').trim();
    await patch(`/api/tracks/${id}`, { title });
    closeDialog();
    await refresh();
    did('Saved.', { undo: () => patch(`/api/tracks/${id}`, { title: before }), redo: () => patch(`/api/tracks/${id}`, { title }) });
  };

  // ---- Break it down ----------------------------------------------------------

  /** goal, captureId, replaces (the task being broken down), pasted text, thread (once there are steps), removed slugs, when by slug. */
  let plan = null;

  const CHATS = {
    claude: { name: 'Claude', url: 'https://claude.ai/new' },
    chatgpt: { name: 'ChatGPT', url: 'https://chatgpt.com/' },
    perplexity: { name: 'Perplexity', url: 'https://www.perplexity.ai/' },
    gemini: { name: 'Gemini', url: 'https://gemini.google.com/app' },
    other: { name: 'Another chat', url: '' }
  };
  const chat = () => CHATS[localStorage.getItem('tea.chat')] || CHATS.claude;

  // A pasted answer becomes steps without another click.
  document.addEventListener('paste', (ev) => {
    if (ev.target.id !== 'plan-paste' || ev.target.value.trim()) return;
    setTimeout(() => { if (/^[[{]|\n/.test(ev.target.value.trim())) ev.target.form.requestSubmit(); });
  });

  async function openPlan(start) {
    plan = { captureId: null, replaces: null, from: ['today', 'everything'].includes(st.view) ? st.view : 'everything', pasted: '', thread: null, removed: new Set(), when: {}, ...start };
    st.settings = await get('/api/settings');
    if (plan.thread) await loadTimes();
    await go('plan');
    if (!plan.goal) $('plan-goal')?.focus();
  }

  const version = () => plan.thread.versions.find((v) => v.version_num === plan.thread.active_version);
  const steps = () => version().steps.filter((s) => !plan.removed.has(s.temp_slug));
  const usd = (micros) => (micros && micros < 10000 ? `$${(micros / 1e6).toFixed(3)}` : `$${(micros / 1e6).toFixed(2)}`);

  const PROVIDER_KEYS = { open_router: 'openrouter', claude_direct: 'claude_direct', gemini_direct: 'gemini_direct', local_ollama: 'local_ollama' };
  function directModel() {
    const s = st.settings;
    const p = s.provider_statuses[PROVIDER_KEYS[s.llm.default_provider]];
    if (!s.ask_ai_directly || !p?.configured) return null;
    const name = ['Haiku', 'Sonnet', 'Opus', 'Gemini', 'Llama'].find((n) => p.model_name.toLowerCase().includes(n.toLowerCase()));
    return { name: name || 'the model', local: p.is_local };
  }
  function costLine(model) {
    const s = st.settings;
    return model.local
      ? 'Runs on this computer. Free.'
      : `About ${usd(s.ai_plan_estimate_usd_micros)}. You have used ${usd(s.ai_spent_this_month_usd_micros)} of $${(s.monthly_ai_cap_cents / 100).toFixed(2)} this month.`;
  }

  async function loadTimes() {
    const slugs = steps().map((s) => s.temp_slug);
    plan.when = {};
    if (!slugs.length) return;
    const res = await post(`/api/plan-threads/${plan.thread.id}/preview-calendar`, { selected_slugs: slugs });
    for (const b of res.ghost_blocks) plan.when[b.step_slug] ??= `${dayName(b.date)} ${fmtMin(b.start_minute_of_day)}`;
  }

  // In the Android app the question goes straight into an AI app, and the copied answer is picked up from there.

  /** What was asked and where: { goal, captureId, replaces, app, name, taken, at }. Kept, as Android may close Tea meanwhile. */
  const askedBefore = () => JSON.parse(localStorage.getItem('tea.asked') || 'null');
  function setAsked(asked) {
    if (plan) plan.asked = asked;
    if (asked) localStorage.setItem('tea.asked', JSON.stringify(asked));
    else localStorage.removeItem('tea.asked');
  }
  let reading = false;
  /** Turns an answer copied since the question into steps. Anything else that was copied is left alone. */
  T.answerFromChat = async (starting) => {
    const asked = askedBefore();
    if (!asked || reading) return;
    const text = T.phone.copiedAfter(asked.at);
    const isAnswer = text && text.includes('"steps"') && !text.includes('I will paste your answer into my planner');
    const { goal, captureId, replaces } = asked;
    const start = { goal, captureId, replaces, asked };
    if (text) localStorage.setItem('tea.asked', JSON.stringify({ ...asked, at: Date.now() })); // Look at each copied text once.
    if (!isAnswer) {
      if (starting && Date.now() - asked.at < 3600000) await openPlan(start);
      return;
    }
    reading = true;
    try {
      if (st.view !== 'plan' || !plan?.asked) await openPlan(start);
      await showThread({ ...goalBody(), pasted_reply: text });
    } finally {
      reading = false;
    }
  };

  const ownSteps = (label) => `<details data-part="own-steps"><summary>${label}</summary>
      <form class="section" data-submit="paste"><label class="sr-only" for="plan-paste">Answer or your own steps</label>
        <textarea class="field" id="plan-paste" name="reply" required placeholder="Paste the whole answer, or type one step per line.">${esc(plan.pasted)}</textarea>
        <p class="problem" data-problem hidden></p><div class="actions"><button class="btn" type="submit">Turn into steps</button></div></form></details>`;

  function chatApps(direct) {
    const last = localStorage.getItem('tea.chat');
    const apps = [...T.phone.chats()].sort((a, b) => (b.id === last) - (a.id === last));
    const main = direct ? '' : ' primary';
    const button = (app, label, kind) => `<button class="btn${kind}" type="button" data-act="ask-app" data-id="${esc(app.id)}" data-name="${esc(app.name)}">${esc(label)}</button>`;
    const [first, ...others] = apps;
    return `<section class="section apps"><h2>${direct ? 'Or ask your AI app, free' : 'Ask your AI app'}</h2>
        ${first ? button(first, `Open in ${first.name}`, main) : button({ id: '', name: '' }, 'Choose an app', main)}
        ${others.length ? `<div class="others">${others.map((app) => button(app, app.name, '')).join('')}</div>` : ''}
        <p class="meta">The question is already written. You only press send.</p>
        ${first ? '<div><button class="text-btn" type="button" data-act="ask-app" data-id="" data-name="">Another app</button></div>' : ''}</section>
      ${ownSteps('Type the steps yourself')}`;
  }

  function waitingView(back) {
    const { app, name, taken } = plan.asked;
    return `<div class="column stack"><div class="head"><h1>Break it down</h1>${back}</div>
      <p>${esc(plan.goal)}</p>
      <section class="honey section"><h2>Waiting for the answer${name ? ` from ${esc(name)}` : ''}</h2>
        <p>${taken ? 'Press send there.' : 'Your question is copied. Paste it there and press send.'}</p>
        <p>When it has answered, tap Copy under the answer and come back. Your steps appear here by themselves.</p></section>
      ${app ? `<button class="btn" type="button" data-act="open-app">Open ${esc(name)} again</button>` : ''}
      ${ownSteps('Paste the answer yourself')}
      <div class="actions"><button class="text-btn" type="button" data-act="ask-again">Change the question</button>
        <button class="text-btn" type="button" data-act="copy-again">Copy the question</button></div></div>`;
  }

  T.views.plan = () => {
    const back = `<button class="text-btn" type="button" data-act="go" data-view="${plan.from}">Back</button>`;
    if (plan.thread && steps().length) return stepsView(back);
    return plan.asked ? waitingView(back) : askView(back);
  };

  function askView(back) {
    const direct = directModel();
    const question = plan.thread && version().clarifying_question;
    return `<div class="column stack"><div class="head"><h1>Break it down</h1>${back}</div>
      <label class="lab">What do you want to get done?
        <textarea class="field" id="plan-goal" data-change="plan-goal" maxlength="2000" placeholder="For example: get the flat ready for guests on Saturday">${esc(plan.goal)}</textarea></label>
      ${question ? `<section class="honey"><span class="lead">The AI asked</span>${esc(question)}<p class="meta">Add your answer to the text above, then ask again.</p></section>` : ''}
      ${direct ? `<div class="actions"><button class="btn primary" type="button" data-act="ask-ai">Ask ${esc(direct.name)}</button><span class="meta grow">${costLine(direct)}</span></div>
      ${T.phone?.app ? '' : '<p class="meta">Or use your own AI chat for free:</p>'}` : ''}
      ${T.phone?.app ? chatApps(direct) : `<div class="panel">
        <section><h3>1. Ask your AI chat</h3>
          <div class="actions"><button class="btn${direct ? '' : ' primary'}" type="button" data-act="copy-question">${chat().url ? `Copy question and open ${chat().name}` : 'Copy question'}</button>
            ${plan.pickChat ? '' : '<button class="text-btn" type="button" data-act="pick-chat">Use another chat</button>'}</div>
          ${plan.pickChat ? `<div class="choices">${Object.entries(CHATS).map(([k, c]) => `<button class="choice" type="button" data-act="set-chat" data-id="${k}" aria-pressed="${c === chat()}">${c.name}</button>`).join('')}</div>` : ''}
          ${plan.blocked ? `<p><a href="${chat().url}" target="_blank" rel="noopener">Open ${chat().name}</a></p>` : ''}
          <p class="meta">Paste it there and send. Free with the chat you already have.</p></section>
        <section><h3>2. Bring the answer back</h3>
          <form class="section" data-submit="paste">
            <label class="sr-only" for="plan-paste">Answer or your own steps</label>
            <textarea class="field" id="plan-paste" name="reply" required placeholder="Paste the whole answer here. Tea turns it into steps right away.">${esc(plan.pasted)}</textarea>
            <p class="problem" data-problem hidden></p>
            <div class="actions"><button class="btn" type="submit">Turn into steps</button><span class="meta grow">No AI? Type your own steps, one per line.</span></div></form></section>
      </div>`}
      <div><button class="text-btn" type="button" data-act="show-sent">See exactly what is sent</button></div></div>`;
  }

  function stepsView(back) {
    const list = steps();
    const total = list.reduce((sum, s) => sum + s.estimated_minutes, 0);
    const into = trackOf(plan.thread.track_hint);
    const name = plan.project ?? version().proposed_track?.title ?? plan.goal.slice(0, 60);
    return `<div class="column stack"><div class="head"><h1>Break it down</h1>${back}</div>
      <p>${esc(plan.goal)}</p>
      <section class="section"><h2>Here is a first plan</h2><p class="meta">Nothing is saved to your plan until you add it. ${fmtDur(total)} in total.</p>
        <ul>${list.map((s) => `<li class="row"><span class="grow">${esc(s.title)}${T.firstStep(s) ? `<span class="meta"><br />Start with: ${esc(T.firstStep(s))}</span>` : ''}</span>
          <span class="mins meta">${esc(plan.when[s.temp_slug] || 'Later')}, ${fmtDur(s.estimated_minutes)}</span>
          <button class="text-btn" type="button" data-act="drop-step" data-id="${esc(s.temp_slug)}" aria-label="Remove ${esc(s.title)}">Remove</button></li>`).join('')}</ul></section>
      ${taskOf(plan.replaces) ? `<p>These steps take the place of “${esc(taskOf(plan.replaces).title)}”.</p>` : ''}
      ${into ? `<p>Goes into the project ${esc(into.title)}.</p>` : `<label class="lab">Project name<input class="field" data-change="plan-project" maxlength="80" value="${esc(name)}" /></label>`}
      <div class="actions"><button class="btn primary" type="button" data-act="approve">Add ${list.length} step${list.length === 1 ? '' : 's'} to my plan</button>
        <button class="btn" type="button" data-act="start-over">Start over</button></div></div>`;
  }

  /** Copies a text that is still on its way, then opens a page. Returns true if the browser kept the page shut. */
  async function copyAndOpen(text, url, title) {
    try {
      // Safari only allows copying during the click, so hand it the promise right away.
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then((t) => new Blob([t], { type: 'text/plain' })) })]);
    } catch (_) {
      showSent(await text, title, 'Select the text and copy it.');
      return Boolean(url);
    }
    return Boolean(url) && !window.open(url, '_blank');
  }

  /** What the user has typed so far, read before any redraw. */
  function keepTyped() {
    if ($('plan-goal')) plan.goal = $('plan-goal').value.trim();
    if ($('plan-paste')) plan.pasted = $('plan-paste').value;
  }
  function goalBody() {
    keepTyped();
    if (!plan.goal) {
      $('plan-goal').focus();
      throw new Error('First say what you want to get done.');
    }
    return { goal_text: plan.goal, capture_id: plan.captureId, replaces_task_id: plan.replaces };
  }
  async function question() {
    const { own_chat_question } = await post('/api/plan-threads', { ...goalBody(), preview_only: true });
    return own_chat_question;
  }

  async function showThread(body) {
    const old = plan.thread;
    const { thread } = await post('/api/plan-threads', body);
    if (old) await del(`/api/plan-threads/${old.id}`);
    setAsked(null);
    Object.assign(plan, { thread, removed: new Set(), project: null });
    await loadTimes();
    st.settings = await get('/api/settings');
    render();
    window.scrollTo(0, 0);
  }

  T.changes['plan-goal'] = (el) => { plan.goal = el.value.trim(); };
  T.changes['plan-project'] = (el) => { plan.project = el.value.trim(); };
  T.submits.paste = async (f) => showThread({ ...goalBody(), pasted_reply: f.get('reply') });

  Object.assign(T.actions, {
    'copy-question': async () => {
      const { name, url } = chat();
      plan.blocked = await copyAndOpen(question(), url, 'Copy this question');
      if (plan.blocked) render();
      if (!$('dialog').open) toast(`Copied. Paste it in ${url ? name : 'your AI chat'}, then bring the answer back here.`);
    },
    'ask-app': async (el) => {
      const { id, name } = el.dataset;
      const text = await question();
      const { goal, captureId, replaces } = plan;
      if (id) localStorage.setItem('tea.chat', id);
      const taken = T.phone.askChat(id, text);
      setAsked({ goal, captureId, replaces, app: id, name, taken, at: Date.now() });
      render();
    },
    'open-app': () => T.phone.openChat(plan.asked.app),
    'copy-again': async () => {
      T.phone.copy(await question());
      setAsked({ ...plan.asked, at: Date.now() });
      toast('Copied. Paste it in the chat.');
    },
    'ask-again': () => { keepTyped(); setAsked(null); render(); },
    'pick-chat': () => { keepTyped(); plan.pickChat = true; render(); },
    'set-chat': (el) => { keepTyped(); localStorage.setItem('tea.chat', el.dataset.id); Object.assign(plan, { pickChat: false, blocked: false }); render(); },
    'show-sent': async () => showSent(await question(), 'Exactly what is sent', 'Nothing else is sent. Tasks from other projects are never included.'),
    'ask-ai': async (el) => {
      const body = goalBody();
      const label = el.textContent;
      el.textContent = 'Thinking…';
      try {
        await showThread(body);
      } finally {
        el.textContent = label;
      }
    },
    'drop-step': async (el) => {
      plan.removed.add(el.dataset.id);
      if (steps().length) await loadTimes();
      render();
    },
    'start-over': async () => {
      await del(`/api/plan-threads/${plan.thread.id}`);
      plan.thread = null;
      render();
    },
    approve: async () => {
      const typed = (plan.project ?? '').trim();
      const title = typed || version().proposed_track?.title || plan.goal.slice(0, 60);
      const same = activeTracks().find((t) => t.title.toLowerCase() === title.toLowerCase());
      const known = new Set(st.tracks.map((t) => t.id));
      const res = await post(`/api/plan-threads/${plan.thread.id}/approve`, {
        selected_slugs: steps().map((s) => s.temp_slug),
        target_track_id: plan.thread.track_hint || same?.id || null,
        track_title: title
      });
      const thought = plan.captureId && plan.goal;
      if ($('add-input').value.trim() === plan.goal) T.clearAdd();
      plan = null;
      await go('everything');
      const ops = (op) => res.approved_task_ids.map((task_id) => ({ op, task_id }));
      const original = (op) => (res.replaced_task_id ? [{ op, task_id: res.replaced_task_id }] : []);
      const isNew = !known.has(res.track_id);
      did(`Added ${res.approved_task_ids.length} step${res.approved_task_ids.length === 1 ? '' : 's'} to your plan.`, {
        undo: async () => {
          await batch([...ops('delete_task'), ...original('restore_task')]);
          if (isNew) await archive(res.track_id, true);
          if (thought) await post('/api/captures', { raw_text: thought });
        },
        redo: thought ? null : async () => { if (isNew) await archive(res.track_id, false); await batch([...ops('restore_task'), ...original('delete_task')]); }
      });
    }
  });

  function showSent(text, title, note) {
    openDialog(`<div class="section"><h2>${esc(title)}</h2><p class="meta">${esc(note)}</p><pre class="sent" tabindex="0">${esc(text)}</pre>
      <div class="actions"><button class="btn" type="button" data-act="close">Close</button></div></div>`);
  }

  // ---- Settings ---------------------------------------------------------------

  const AI = {
    own: { label: 'My own chat, free', note: 'Tea gives you a question to paste into Claude, ChatGPT or any other chat, and reads the answer you bring back. Nothing is sent by Tea.' },
    claude_direct: { label: 'Claude key', field: 'claude_api_key', has: 'has_claude_api_key', masked: 'claude_api_key_masked', model: 'claude_model', where: 'console.anthropic.com', note: 'Tea asks Claude Haiku, the cheapest current Claude. A plan costs a small fraction of a cent.' },
    open_router: { label: 'OpenRouter key', field: 'openrouter_api_key', has: 'has_openrouter_api_key', masked: 'openrouter_api_key_masked', model: 'openrouter_model', where: 'openrouter.ai/keys', note: 'Tea only uses providers that promise not to keep what you send, unless you allow others under Advanced.' },
    gemini_direct: { label: 'Gemini key', field: 'gemini_api_key', has: 'has_gemini_api_key', masked: 'gemini_api_key_masked', model: 'gemini_model', where: 'aistudio.google.com', note: 'Google has a free tier, but it may use what you send there to improve its products.' },
    local_ollama: { label: 'On this computer', model: 'ollama_model', note: 'Uses Ollama, if you have it installed. Free and private, but slower.' }
  };
  const aiChoice = () => (st.settings.ask_ai_directly ? st.settings.llm.default_provider : 'own');

  let extra = { feeds: [], capacity: null, devices: null };
  const baseGo = T.actions.go;
  T.actions.go = async (el) => {
    if (el.dataset.view === 'settings') await loadSettings();
    await baseGo(el);
  };
  async function loadSettings() {
    const [settings, feeds, horizon, devices] = await Promise.all([
      get('/api/settings'), get('/api/calendars'), get('/api/horizon?days=1'), get('/api/devices')
    ]);
    st.settings = settings;
    extra = { feeds, capacity: horizon.capacity, devices };
  }
  /** Saves, reloads and redraws Settings, keeping the same parts open. */
  async function saved(work, message = 'Saved.') {
    await work();
    const open = [...document.querySelectorAll('#view details[open]')].map((d) => d.dataset.part);
    await loadSettings();
    await refresh();
    document.querySelectorAll('#view details').forEach((d) => { d.open = open.includes(d.dataset.part); });
    toast(message);
  }

  const DAY_SETS = { 127: 'Every day', 31: 'Monday to Friday', 96: 'Weekends' };
  function daysText(r) {
    if (r.kind !== 'recurring') return dayName(r.date);
    return DAY_SETS[r.weekday_mask] || ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].filter((_, i) => r.weekday_mask & (1 << i)).join(', ');
  }

  const fold = (part, title, html) => `<details data-part="${part}"><summary>${title}</summary><div class="section">${html}</div></details>`;

  // ---- Phone and calendar -------------------------------------------------------

  const linkedUp = (g) => { st.google = g; };
  let scriptBlocked = false;
  const NEW_SCRIPT = 'https://script.new';

  function agoText(ms) {
    const m = Math.round((Date.now() - ms) / 60000);
    if (m < 1) return 'just now';
    return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)} days ago`;
  }

  let phoneCode = null; // { link, svg } while the code is on screen
  let codeFailed = false;
  let throughGoogle = false; // which of the two ways to connect is on screen

  T.views.connect = () => (throughGoogle ? googleView() : codeView());

  const googleView = () => `<div class="column stack"><div><div class="head"><h1>In step when you are out, too</h1>
      <button class="text-btn" type="button" data-act="go" data-view="today">Not now</button></div>
      <p>Your own Google Calendar carries your plan between your devices, for free. Do this once, about three minutes, with the Google account that is on your phone.</p></div>
    <div class="panel">
      <section><h3>1. Copy your connector and open Google</h3>
        <div class="actions"><button class="btn primary" type="button" data-act="copy-script">Copy and open Google</button></div>
        ${scriptBlocked ? `<p><a href="${NEW_SCRIPT}" target="_blank" rel="noopener">Open Google</a></p>` : ''}
        <p>Replace everything in the editor there with what you copied, and save.</p></section>
      <section><h3>2. Switch it on in Google</h3>
        <ol class="steps"><li>Click <strong>Deploy</strong>, then <strong>New deployment</strong>.</li>
          <li>Next to “Select type”, choose <strong>Web app</strong>.</li>
          <li>Who has access: <strong>Anyone</strong>.</li>
          <li>Click <strong>Deploy</strong> and allow it to use your calendar.</li></ol>
        <p class="meta">Google says it has not verified this app, because the app is your own copy. Choose Advanced, then go on.</p></section>
      <section><h3>3. Paste the web app link</h3>
        <form class="section" data-submit="connect"><div class="actions">
          <label class="sr-only" for="google-url">Web app link</label>
          <input class="field grow" id="google-url" name="url" autocomplete="off" required placeholder="https://script.google.com/macros/s/…/exec" />
          <button class="btn" type="submit">Connect</button></div>
          <p class="problem" data-problem hidden></p></form></section>
    </div>
    ${fold('what', 'What can it see and change?', `<p>The connector runs in your own Google account. It reads events from the calendars you pick, and never changes them. It keeps two calendars of its own: “Tea” with your planned tasks, and “Tea data” with everything else Tea knows, so your devices share one plan and nothing is lost.</p>
      <p>Your tasks, notes and thoughts are stored in your Google account like any calendar entry, so Google could read them. Your AI keys are not.</p>
      <p>“Anyone” is needed so Tea can reach it without your password. The connector only answers when it gets the secret code inside it, so keep its text to yourself. Your events are never part of what the AI is asked.</p>`)}</div>`;

  function codeView() {
    const code = phoneCode ? `<div class="panel code"><div class="qr">${phoneCode.svg}</div><div class="section">
        <strong>Scan this with Tea on your phone</strong>
        <p>In Tea on the phone, press “Scan its code”. Both need to be on the same Wi-Fi.</p>
        <p>No Tea on the phone yet? Scan this with its camera and get the app there first.</p>
        <p class="meta">Only for your own devices: whoever has the code can see and change your plan.</p>
        <div><button class="text-btn" type="button" data-act="phone-link">Copy the link for another computer</button></div></div></div>`
      : codeFailed ? '<div class="actions"><button class="btn primary" type="button" data-act="phone-code">Try again</button></div>'
        : '<p role="status">Getting your code…</p>';
    const alone = !extra.devices?.connected;
    return `<div class="column stack"><div><div class="head"><h1>Connect your phone</h1>
        <button class="text-btn" type="button" data-act="go" data-view="today">${alone ? 'Not now' : 'Done'}</button></div>
        <p>Your plan is then on both, and the calendars on your phone show up here.</p></div>
      ${code}
      ${alone ? fold('join', 'Your plan is on another computer', `<p>On that computer, open this same page, copy the link and paste it here.</p>
      <form class="section" data-submit="join"><div class="actions"><label class="sr-only" for="join-code">Connection link</label>
        <input class="field grow" id="join-code" name="code" autocomplete="off" required placeholder="Connection link" />
        <button class="btn" type="submit">Connect</button></div><p class="problem" data-problem hidden></p></form>`) : ''}</div>`;
  }

  T.deviceList = (d) => (d.devices.length ? `<ul>${d.devices.map((x) => `<li class="row"><span class="grow">${esc(x.name)}</span>
    ${x.here ? '<span class="here">On your Wi-Fi now</span>' : `<span class="meta">Last seen ${agoText(x.last_seen_ms)}</span>`}</li>`).join('')}</ul>` : '');

  const SAMSUNG = `<p>Samsung Calendar shows your Google account too. Tick the Tea calendar in its list of calendars and your plan appears there. You can leave “Tea data” unticked.</p>
    <p>Events that are only on the phone or in your Samsung account show up here while the Tea app on your phone is connected over Wi-Fi.</p>`;

  function calendarPicks(g) {
    const row = (c) => `<li><label class="check"><input type="checkbox" data-change="google-pick" data-id="${esc(c.id)}" ${c.on ? 'checked' : ''} />${esc(c.name)}</label></li>`;
    const calendars = [...g.calendars].sort((a, b) => (b.on - a.on) || (b.main - a.main) || a.name.localeCompare(b.name));
    return `<p>Tea plans around events from:</p><ul>${calendars.map(row).join('')}</ul>
      ${T.phone && !T.phone.app ? '' : `<label class="check"><input type="checkbox" data-change="google-plan" ${g.show_plan ? 'checked' : ''} />Show my Tea plan in ${T.phone ? 'my calendar app' : 'Google'}, in a calendar called Tea</label>`}`;
  }

  /** Everything about the phone and the calendar in one place. */
  function connectionSection() {
    const g = st.google;
    if (T.phone) {
      return T.phone.section() + (g.connected || g.on_phone ? fold('calendars', 'Calendars', `${g.last_error ? `<p class="problem">${esc(g.last_error)}</p>` : ''}${calendarPicks(g)}`) : '');
    }
    const d = extra.devices;
    const part = (html) => `<section class="section" id="devices"><h2>Phone and calendar</h2>${html}</section>`;
    const setUpGoogle = `<p>Wi-Fi works while both are at home. Your own Google Calendar can carry changes everywhere, for free. Setting it up takes about three minutes.</p>
        <div class="actions"><button class="btn" type="button" data-act="google-setup">Set up Google</button></div>`;
    if (!d.connected) {
      return part(`<p>Your plan on your phone too, and your phone’s calendars in Tea. Scan one code, and they talk directly over your Wi-Fi. No account, no sign-in.</p>
        <div class="actions"><button class="btn primary" type="button" data-act="phone-code">Connect your phone</button></div>
        ${fold('google', 'In step when you are out, too', setUpGoogle)}`);
    }
    const another = g.borrowed && !g.connected ? '' : `<div class="actions"><button class="btn${d.devices.length ? '' : ' primary'}" type="button" data-act="phone-code">Connect ${d.devices.length ? 'another device' : 'your phone'}</button></div>`;
    const phoneCalendars = g.from_phone.length ? `<p>From your phone: ${esc(g.from_phone.join(', '))}. Choose there which ones count.</p>` : '';
    const lost = !d.devices.length || g.borrowed ? '' : g.connected
      ? '<p class="meta">Lost a device? Delete the deployment in Google Apps Script, and it gets nothing new. Then disconnect here and connect again with a new connector.</p>'
      : '<p class="meta">Lost a device? Disconnect, then connect the others again with a new code. The old code stops working.</p>';
    if (!g.connected) {
      return part(`<p>Your devices have the same plan. On the same Wi-Fi they talk directly and encrypted, not through the internet.</p>
        ${T.deviceList(d)}${another}
        <div>${g.borrowed ? '' : fold('google', 'In step when you are out, too', setUpGoogle)}
        ${phoneCalendars ? fold('calendars', 'Calendars', phoneCalendars) : ''}
        ${fold('connection', 'Disconnect', `<div class="actions"><button class="btn" type="button" data-act="google-off">Disconnect everything</button></div>
          <p class="meta">The plan stays on each device.</p>${lost}`)}</div>`);
    }
    const oldScript = d.needs_new_script
      ? `<p>Your connector in Google is from an older Tea. Update it once:</p>${UPDATE_STEPS}` : '';
    return part(`${[g.last_error, d.last_error].filter(Boolean).map((e) => `<p class="problem">${esc(e)}</p>`).join('')}
      <p>Your devices have the same plan. On the same Wi-Fi they talk directly and encrypted. Your Google Calendar keeps them in step everywhere else.${g.last_checked_ms ? ` Google was last checked ${agoText(g.last_checked_ms)}.` : ''}</p>
      ${T.deviceList(d)}${another}${oldScript}
      <div>${fold('calendars', 'Calendars', `${calendarPicks(g)}${phoneCalendars}`)}
      ${fold('samsung', 'Samsung Calendar', SAMSUNG)}
      ${fold('connection', 'Check or disconnect', `<div class="actions"><button class="btn" type="button" data-act="google-check">Check now</button>
        <button class="text-btn" type="button" data-act="google-off">Disconnect everything</button></div>${lost}`)}</div>`);
  }

  const UPDATE_STEPS = `<ol class="steps"><li>Press the button below, open your Tea connector there, and paste over everything in the editor. Save.</li>
          <li>Click <strong>Deploy</strong>, then <strong>Manage deployments</strong>, then the pencil.</li>
          <li>Under Version choose <strong>New version</strong>, and click <strong>Deploy</strong>. The link stays the same.</li></ol>
        <div class="actions"><button class="btn primary" type="button" data-act="update-script">Copy and open Google</button>
          <button class="btn" type="button" data-act="google-check">I have done this</button></div>`;

  /** Puts a code on screen and waits for the phone. */
  async function showCode() {
    phoneCode = null;
    codeFailed = false;
    throughGoogle = false;
    extra.devices = await get('/api/devices');
    await go('connect');
    try {
      const code = await post('/api/devices/pair');
      if (st.view !== 'connect') return;
      phoneCode = code;
    } catch (err) {
      codeFailed = true;
      throw err;
    } finally {
      if (st.view === 'connect') render();
    }
    waitForPhone(phoneCode);
  }

  /** Settings shows who is here right now, without touching anything else on the page. */
  const whoIsHere = () => JSON.stringify([extra.devices.connected, extra.devices.devices.map((d) => [d.name, d.here]), st.google.from_phone, st.google.connected]);
  setInterval(async () => {
    if (st.view !== 'settings' || document.hidden || T.phone || !extra.devices) return;
    const before = whoIsHere();
    const [devices, google] = await Promise.all([get('/api/devices'), get('/api/google-calendar')]).catch(() => []);
    const box = $('devices');
    if (!devices || !box || st.view !== 'settings') return;
    extra.devices = devices;
    st.google = google;
    if (whoIsHere() === before) return;
    const open = [...box.querySelectorAll('details[open]')].map((d) => d.dataset.part);
    box.outerHTML = connectionSection();
    $('devices').querySelectorAll('details').forEach((d) => { d.open = open.includes(d.dataset.part); });
  }, 4000);

  /** While the code is on screen, look whether a phone has used it. */
  async function waitForPhone(shown) {
    const known = extra.devices.devices.filter((d) => d.here).length;
    while (phoneCode === shown) {
      await new Promise((done) => setTimeout(done, 2000));
      if (st.view !== 'connect') phoneCode = null;
      const devices = await get('/api/devices').catch(() => null);
      if (phoneCode !== shown || !devices || (devices.devices.length <= extra.devices.devices.length && devices.devices.filter((d) => d.here).length <= known)) continue;
      phoneCode = null;
      extra.devices = devices;
      await go('today');
      toast('Connected. Both have the same plan now.');
    }
  }

  T.submits.connect = async (f) => {
    const button = document.querySelector('[data-submit="connect"] [type="submit"]');
    button.textContent = 'Connecting… up to 30 seconds'; // With many calendars, Google is slow.
    try {
      linkedUp(await post('/api/google-calendar/connect', { url: f.get('url') }));
    } finally {
      button.textContent = 'Connect';
    }
    await loadSettings();
    const wasEmpty = !st.tasks.length;
    await refresh();
    if (wasEmpty && st.tasks.length) toast('Your plan is back.');
    if (!extra.devices.devices.length) return showCode();
    await go('settings');
    toast('Connected. Your other devices follow by themselves.');
  };
  T.submits.join = async (f) => {
    extra.devices = await post('/api/devices/join', { code: f.get('code') });
    st.settings = null;
    await go('today');
    toast('Connected. Your plan is here.');
  };
  Object.assign(T.actions, {
    'phone-code': showCode,
    'google-setup': () => { throughGoogle = true; return go('connect'); },
    'phone-link': () => copyAndOpen(Promise.resolve(phoneCode.link), null, 'Your connection link').then(() => { if (!$('dialog').open) toast('Copied. Open it on your phone.'); }),
    'update-script': async () => {
      const blocked = await copyAndOpen(post('/api/google-calendar/script').then((r) => r.script), 'https://script.google.com/home', 'Copy this connector');
      if (!$('dialog').open) toast(blocked ? 'Copied. Now open script.google.com.' : 'Copied. Paste it over the old connector.');
    },
    'copy-script': async () => {
      const script = post('/api/google-calendar/script').then((r) => r.script);
      const blocked = await copyAndOpen(script, NEW_SCRIPT, 'Copy this connector');
      if (blocked && !scriptBlocked) {
        scriptBlocked = true;
        render();
      }
      if (!$('dialog').open) toast('Copied. Paste it into the Google editor.');
    },
    'google-check': async (el) => {
      el.textContent = 'Checking…';
      await saved(async () => linkedUp(await post('/api/google-calendar/check')), 'Checked.');
    },
    'google-off': () => saved(() => del('/api/google-calendar'), st.google.connected ? 'Disconnected. Your plan stays here, and in the calendar “Tea data” in Google.' : 'Disconnected. Your plan stays here.')
  });
  T.changes['google-pick'] = () => {
    const calendars = [...document.querySelectorAll('[data-change="google-pick"]:checked')].map((c) => c.dataset.id);
    return saved(() => patch('/api/google-calendar', { calendars }));
  };
  T.changes['google-plan'] = (el) => saved(() => patch('/api/google-calendar', { show_plan: el.checked }));

  function aiSection() {
    const choice = aiChoice();
    const a = AI[choice];
    const { llm } = st.settings;
    const paid = !['own', 'local_ollama'].includes(choice);
    return fold('ai', 'AI', `<p>“Break it down” turns something big into small steps. Who should Tea ask?</p>
      <div class="choices">${Object.entries(AI).map(([k, v]) => `<button class="choice" type="button" data-act="ai-choice" data-id="${k}" aria-pressed="${k === choice}">${v.label}</button>`).join('')}</div>
      <p>${esc(a.note)}</p>
      ${a.field ? `<form class="section" data-submit="key">
        <label class="lab">${llm[a.has] ? `Key saved (${esc(llm[a.masked])}). Paste a new one to replace it.` : `Paste your key from ${a.where}`}
          <input class="field" name="key" type="password" autocomplete="off" required /></label>
        <p class="problem" data-problem hidden></p>
        <div class="actions"><button class="btn" type="submit">Save key</button>
          ${llm[a.has] ? `<button class="btn" type="button" data-act="key-test">Check the key</button><button class="text-btn" type="button" data-act="key-clear">Remove the key</button>` : ''}</div></form>` : ''}
      ${choice === 'local_ollama' ? '<div class="actions"><button class="btn" type="button" data-act="key-test">Check the connection</button></div>' : ''}
      ${paid ? `<label class="lab">Most to spend per month, in dollars<input class="field" type="number" min="0" max="50" step="0.5" data-change="cap" value="${st.settings.monthly_ai_cap_cents / 100}" /></label>
        <p class="meta">Used this month: ${usd(st.settings.ai_spent_this_month_usd_micros)}. Tea stops asking before it would go over.</p>` : ''}`);
  }

  function protectedSection() {
    return fold('protected', 'Protected times', `<p>Lunch, sleep, a walk. Tea never plans over these.</p>
      <ul>${st.anchors.map((a) => `<li class="row"><span class="time">${esc(a.resolved_display_time)}</span>
        <span class="grow">${esc(a.label)}<span class="meta"><br />${fmtDur(a.duration_minutes)}, ${esc(daysText(a.recurrence))}${a.is_floating ? '' : `. Set as ${esc(a.local_start_time.slice(0, 5))} in ${esc(a.iana_tz)} time.`}</span></span>
        ${a.is_floating ? '' : `<button class="text-btn" type="button" data-act="anchor-local" data-id="${esc(a.id)}">Use ${esc(a.local_start_time.slice(0, 5))} here</button>`}
        <button class="text-btn" type="button" data-act="anchor-remove" data-id="${esc(a.id)}">Remove</button></li>`).join('')}</ul>
      <form class="section" data-submit="anchor">
        <label class="lab">Name<input class="field" name="label" maxlength="80" required placeholder="Lunch" /></label>
        <div class="pair"><label class="lab">Starts<input class="field" name="time" type="time" required value="12:30" /></label>
          <label class="lab">Minutes<input class="field" name="minutes" type="number" min="5" max="720" required value="45" /></label></div>
        <label class="lab">Days<select class="field" name="mask">${Object.entries(DAY_SETS).map(([v, l]) => `<option value="${v}"${v === '127' ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        <p class="problem" data-problem hidden></p>
        <div class="actions"><button class="btn" type="submit">Add</button></div></form>`);
  }

  function dataSection() {
    const backup = `<div class="actions"><a class="btn" href="/api/export/tea-data.ics" download="tea-data-${st.today}.ics">Save as a calendar file</a>
        <button class="btn" type="button" data-act="restore">Bring back from a file</button>
        <input id="restore-file" type="file" accept=".ics,.json,text/calendar,application/json" data-change="restore" hidden /></div>
      <p class="meta">The file holds everything except AI keys. Import it into any calendar to keep it there. Bringing it back adds what is missing and never removes anything.</p>`;
    if (T.phone) {
      return fold('data', 'Your data', `<p>Your plan is kept on this phone. ${T.phone.app ? 'Android can also back it up with your phone.' : st.google.connected ? 'If the browser’s data is cleared, scan the code again and everything is back.' : 'Clearing the browser’s data removes it, until you connect Tea on your computer.'}</p>${backup}`);
    }
    return fold('data', 'Your data', `<p>Everything stays on your own disk, in <span class="meta">${esc(st.settings.data_dir)}</span></p>
      ${backup}
      <div class="actions"><button class="btn" type="button" data-act="quit">Quit Tea</button>
        <span class="meta grow">Tea keeps running quietly after you close this window. Quit it before you unplug a drive that holds your data.</span></div>`);
  }

  function advancedSection() {
    const s = st.settings;
    const c = extra.capacity;
    const a = AI[aiChoice()];
    const zones = [...new Set([s.display_tz, Intl.DateTimeFormat().resolvedOptions().timeZone, ...(Intl.supportedValuesOf?.('timeZone') || [])])];
    return `<details data-part="advanced"><summary>Advanced</summary><div class="stack">
      <section class="section"><h2>Your day</h2>
        <label class="lab">Work planned on a normal day, in hours<input class="field" type="number" min="0.5" max="14" step="0.5" data-change="day-size" value="${c.daily_target_minutes / 60}" /></label>
        <label class="lab">Minutes to get ready before the next task<input class="field" type="number" min="0" max="120" step="5" data-change="buffer" value="${s.now_buffer_minutes}" /></label>
        <label class="lab">Time zone<select class="field" data-change="tz">${zones.map((z) => `<option${z === s.display_tz ? ' selected' : ''}>${esc(z)}</option>`).join('')}</select></label></section>
      <section class="section"><h2>AI details</h2>
        ${a.model ? `<label class="lab">Model<input class="field" data-change="model" value="${esc(s.llm[a.model])}" /></label>` : ''}
        ${aiChoice() === 'open_router' ? `<label class="check"><input type="checkbox" data-change="non-zdr" ${s.llm.allow_non_zdr ? 'checked' : ''} />Also allow providers that may keep what is sent</label>` : ''}
        <form class="section" data-submit="aliases"><label class="lab">Names to hide from the AI, one per line, like “Anna = a friend”
          <textarea class="field" name="aliases">${esc(Object.entries(s.llm.aliases).map(([k, v]) => `${k} = ${v}`).join('\n'))}</textarea></label>
          <p class="problem" data-problem hidden></p><div class="actions"><button class="btn" type="submit">Save names</button></div></form></section>
      ${T.phone ? '' : `<section class="section"><h2>Calendars from elsewhere</h2><p class="meta">For calendars that are not in your Google account. Tea plans around their events.</p>
        <ul>${extra.feeds.map((f) => `<li class="row"><span class="grow">${esc(f.name)}<span class="meta"><br />${f.last_error ? esc(f.last_error) : `${f.events_count} events`}</span></span>
          <label class="check"><input type="checkbox" data-change="feed-on" data-id="${esc(f.id)}" ${f.enabled ? 'checked' : ''} />On</label>
          ${f.source_kind === 'url' ? `<button class="text-btn" type="button" data-act="feed-refresh" data-id="${esc(f.id)}">Refresh</button>` : ''}
          <button class="text-btn" type="button" data-act="feed-remove" data-id="${esc(f.id)}">Remove</button></li>`).join('')}</ul>
        <form class="section" data-submit="feed"><label class="lab">Name<input class="field" name="name" required maxlength="80" placeholder="Work" /></label>
          <label class="lab">Calendar link (iCal)<input class="field" name="url" type="text" placeholder="https://" /></label>
          <label class="lab">Or a calendar file<input class="field" name="file" type="file" accept=".ics,text/calendar" /></label>
          <p class="problem" data-problem hidden></p><div class="actions"><button class="btn" type="submit">Add calendar</button></div></form></section>
      <section class="section"><h2>Show Tea in a calendar app on this computer</h2>
        <div class="actions"><a href="/api/export/calendar.ics" download>Download the next 30 days</a>
          <button class="btn" type="button" data-act="ics-on">${s.ics_export_enabled ? 'Make a new private link' : 'Make a private link'}</button>
          ${s.ics_export_enabled ? '<button class="text-btn" type="button" data-act="ics-off">Switch the link off</button>' : ''}</div>
        <label class="check"><input type="checkbox" data-change="ics-titles" ${s.ics_export_include_titles ? 'checked' : ''} />Show task names, not just “Busy”</label></section>
      <section class="section"><h2>Sync through WebDAV storage</h2><p class="meta">For a second computer that runs Tea. Encrypted with your passphrase. Your phone does not need this.</p>
        <form class="section" data-submit="sync">
          <label class="lab">WebDAV address<input class="field" name="base_url" value="${esc(s.webdav.base_url)}" placeholder="https://" /></label>
          <label class="lab">User name<input class="field" name="username" autocomplete="off" value="${esc(s.webdav.username)}" /></label>
          <label class="lab">Password${s.webdav.has_password ? ' (saved)' : ''}<input class="field" name="password" type="password" autocomplete="new-password" /></label>
          <label class="lab">Passphrase${s.webdav.has_sync_passphrase ? ' (saved)' : ''}<input class="field" name="sync_passphrase" type="password" autocomplete="new-password" /></label>
          <p class="problem" data-problem hidden></p>
          <div class="actions"><button class="btn" type="submit">Save</button>
            ${s.webdav.base_url ? '<button class="btn" type="button" data-act="sync-now">Sync now</button>' : ''}</div></form></section>`}
    </div></details>`;
  }

  T.views.settings = () => `<div class="column stack"><h1>Settings</h1>${connectionSection()}
    <div>${T.phone ? '' : aiSection()}${protectedSection()}${dataSection()}${advancedSection()}</div></div>`;

  const save = (body, message) => saved(() => put('/api/settings', body), message);
  const newAnchor = (label, time, minutes, recurrence) => post('/api/anchors', {
    label, iana_tz: 'LOCAL', local_start_time: time, duration_minutes: minutes, recurrence
  });

  Object.assign(T.actions, {
    'ai-choice': (el) => save(el.dataset.id === 'own'
      ? { ask_ai_directly: false }
      : { ask_ai_directly: true, llm: { default_provider: el.dataset.id } }),
    'key-test': async (el) => {
      const label = el.textContent;
      el.textContent = 'Checking…';
      try {
        const r = await post('/api/settings/test-provider', { provider: aiChoice() });
        toast(r.ok ? 'It works.' : [r.message, r.next_step].filter(Boolean).join(' '));
      } finally {
        el.textContent = label;
      }
    },
    'key-clear': () => save({ [`clear_${AI[aiChoice()].field}`]: true }, 'Key removed.'),
    'anchor-remove': async (el) => {
      const a = st.anchors.find((x) => x.id === el.dataset.id);
      await del(`/api/anchors/${a.id}`);
      await refresh();
      did('Removed.', { undo: () => post('/api/anchors', { label: a.label, iana_tz: a.iana_tz, local_start_time: a.local_start_time.slice(0, 5), duration_minutes: a.duration_minutes, recurrence: a.recurrence }) });
    },
    'anchor-local': async (el) => {
      const a = st.anchors.find((x) => x.id === el.dataset.id);
      await saved(async () => {
        await newAnchor(a.label, a.local_start_time.slice(0, 5), a.duration_minutes, a.recurrence);
        await del(`/api/anchors/${a.id}`);
      });
    },
    restore: () => $('restore-file').click(),
    quit: async () => {
      await post('/api/quit');
      document.body.innerHTML = '<main class="column"><h1>Tea is closed</h1><p>Everything is saved. You can close this window. Double-click Tea to open it again.</p></main>';
    },
    'feed-refresh': (el) => saved(() => post(`/api/calendars/${el.dataset.id}/refresh`), 'Refreshed.'),
    'feed-remove': (el) => saved(() => del(`/api/calendars/${el.dataset.id}`), 'Removed.'),
    'ics-on': async () => {
      const { feed_path } = await post('/api/settings/ics-feed-token', { action: st.settings.ics_export_enabled ? 'rotate' : 'enable' });
      await saved(() => {});
      showSent(`${window.location.origin}${feed_path}`, 'Your private calendar link', 'Add this address to a calendar app on this computer. Anyone who has it can read it while Tea is running.');
    },
    'ics-off': () => saved(() => post('/api/settings/ics-feed-token', { action: 'revoke' }), 'The link no longer works.'),
    'sync-now': async (el) => {
      el.textContent = 'Syncing…';
      try {
        await saved(async () => { await post('/api/sync/inbox-pull'); await post('/api/sync/cas'); }, 'Synced.');
      } finally {
        el.textContent = 'Sync now';
      }
    }
  });

  Object.assign(T.changes, {
    cap: (el) => save({ monthly_ai_cap_cents: Math.round(Math.max(0, Number(el.value)) * 100) }),
    buffer: (el) => save({ now_buffer_minutes: Math.round(Math.min(120, Math.max(0, Number(el.value)))) }),
    tz: (el) => save({ display_tz: el.value }),
    model: (el) => save({ llm: { [AI[aiChoice()].model]: el.value } }),
    'day-size': (el) => saved(() => post('/api/horizon/apply', {
      daily_target_minutes: Math.round(Math.min(14, Math.max(0.5, Number(el.value))) * 60),
      protected_slack_ratio_bps: extra.capacity.protected_slack_ratio_bps,
      integration_window_minutes: extra.capacity.integration_window_minutes
    })),
    'non-zdr': (el) => save({ llm: { allow_non_zdr: el.checked } }),
    'ics-titles': (el) => save({ ics_export_include_titles: el.checked }),
    'feed-on': (el) => saved(() => patch(`/api/calendars/${el.dataset.id}`, { enabled: el.checked })),
    restore: async (el) => {
      const vault_json = await el.files[0].text();
      el.value = '';
      if (!/"tea\.vault\.v1"|TEA1/.test(vault_json)) throw new Error('There is no Tea plan in that file. Nothing was changed.');
      await saved(async () => {
        await post("/api/import/json", { vault_json });
      }, 'Your plan is back.');
    }
  });

  Object.assign(T.submits, {
    key: (f) => save({ llm: { [AI[aiChoice()].field]: f.get('key').trim() } }, 'Key saved.'),
    anchor: (f) => saved(() => newAnchor(f.get('label').trim(), f.get('time'), Number(f.get('minutes')), { kind: 'recurring', weekday_mask: Number(f.get('mask')), exception_dates: [] }), 'Added.'),
    aliases: (f) => {
      const aliases = {};
      for (const line of f.get('aliases').split('\n').map((l) => l.trim()).filter(Boolean)) {
        const [real, stand] = line.split('=').map((x) => x.trim());
        if (!real || !stand) throw new Error(`“${line}” needs the form “Anna = a friend”.`);
        aliases[real] = stand;
      }
      return save({ llm: { aliases } });
    },
    feed: async (f) => {
      const file = f.get('file');
      const url = f.get('url').trim();
      if (!url && !file?.size) throw new Error('Add a link or choose a file.');
      const source = url ? { source_kind: 'url', url } : { source_kind: 'file', ics_content: await file.text() };
      return saved(() => post('/api/calendars', { name: f.get('name').trim(), category: 'personal', ...source }), 'Calendar added.');
    },
    sync: (f) => save({ webdav: Object.fromEntries(['base_url', 'username', 'password', 'sync_passphrase'].map((k) => [k, f.get(k)]).filter(([k, v]) => v || !k.includes('pass'))) })
  });
})();
