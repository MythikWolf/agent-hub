import { api, copyToClipboard } from './api.js';
import { escHtml as esc } from './markdown.js';
import { iconSvg as icon } from './icons.js';

const views = { board: 'Cards', memory: 'Memory', reports: 'Reports', project: 'Project & access' };
const categories = ['Decision', 'Architecture', 'Art direction', 'Naming', 'Lesson'];
const states = {
  ready: 'Ready', checkpoint: 'Saving checkpoint', working: 'In progress',
  testing: 'Checking', reviewing: 'In review', blocked: 'Needs attention', done: 'Done',
};
const stamp = value => new Date(value).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const $ = id => document.getElementById(id);

function button(action, title, glyph = '', primary = false, extra = '') {
  return `<button type="button" class="${primary ? 'btn-primary' : 'btn-secondary'}" data-studio="${action}" ${extra}>${glyph ? icon(glyph) : ''}${esc(title)}</button>`;
}

function options(pairs, selected) {
  return pairs.map(([key, title]) => `<option value="${esc(key)}" ${selected === key ? 'selected' : ''}>${esc(title)}</option>`).join('');
}

function select(name, label, pairs, selected) {
  return `<label>${esc(label)}<select class="field-select" name="${name}">${options(pairs, selected)}</select></label>`;
}

function footer(label, cancel = 'board') {
  return `<div class="studio-actions">${button(cancel, 'Cancel')}<button type="submit" class="btn-primary">${esc(label)}</button></div>`;
}

function projectView(data, first) {
  const { board, suggested, active, agents, grant } = data;
  const locked = active || board.cards.length;
  const description = first ? 'Choose the Git repository for this channel. Studio saves a local checkpoint before each assignment.' :
    'Project notes follow this folder. Cards, reports and permissions belong to this channel.';
  return `<div class="studio-panes">
    <section class="studio-box">
      <h3>${first ? 'Connect a project' : 'Project folder'}</h3>
      <p>${description}</p>
      <form data-form="project">
        <label>Git repository<input class="field-input" name="root" list="studioFolders" value="${esc(board.root || suggested)}" placeholder="Absolute project path" required ${locked ? 'readonly' : ''}></label>
        <datalist id="studioFolders">${data.folders.map(folder => `<option value="${esc(folder)}"></option>`).join('')}</datalist>
        ${locked ? '<p>Use a separate channel for another project.</p>' : '<button type="submit" class="btn-primary">Save project</button>'}
      </form>
      <div class="studio-rule"></div>
      <div class="studio-line"><h3>Managed agents</h3>${button('agents','Configure','settings')}</div>
      ${agents.length ? agents.map(a => `<div class="studio-agent"><strong>@${esc(a.id)}</strong>
        <span>${esc(a.model || a.provider)} · ${esc(a.paused ? 'Paused' : a.busy ? 'Busy' : a.mode)}</span></div>`).join('') :
        '<p>Enable a worker and a separate reviewer in this channel to run cards.</p>'}
    </section>
    <section class="studio-box">
      <h3>${icon('shield')} Session permissions</h3>
      <p>When you start a session, choose the approved cards, time limit, check command and file access. Stop the session to revoke access immediately.</p>
      <p>Studio can approve named file requests from Claude and Gemini ACP, and single-file updates from Codex. New files, shell commands and broader requests need your review when a client asks the Hub.</p>
      ${active ? button('stop','Stop session','stop') : ''}
      <div class="studio-rule"></div>
      <h3>Direct Codex delegation</h3>
      <p>${grant ? `Grant for #${esc(grant.channel)} · ${esc(grant.mode)} until ${stamp(grant.expires)}<br>${esc(grant.root)}` :
        'No active Codex grant. A scoped Codex connection can request file access for direct assignments outside Studio.'}</p>
      <div class="studio-line">${button('connect', 'Connect apps','shield')}${grant ? button('revoke','Revoke grant') : ''}</div>
    </section></div>`;
}

function dependencyText(card, cards) {
  const waiting = card.depends.filter(id => !cards.some(item => item.id === id && item.state === 'done'));
  return waiting.length ? 'Waiting for ' + waiting.join(', ') : '';
}

function scopeLabel(card, file) {
  return (card.writeFiles ?? card.files).includes(file) ? 'Edit ' + file : 'Read ' + file;
}

function cardRow(card, data) {
  const waiting = card.state === 'ready' ? dependencyText(card, data.board.cards) : '';
  const state = waiting ? 'waiting' : card.state;
  const meta = `@${esc(card.worker)} <span aria-hidden="true">→</span> @${esc(card.reviewer)}${card.fallback ? ' · backup @' + esc(card.fallback) : ''}`;
  return `<details class="studio-card" data-item="${card.id}">
    <summary>
      <span class="studio-priority priority-${card.priority}" title="${card.priority} priority" aria-label="${card.priority} priority"></span>
      <span class="studio-card-id">${card.id}</span>
      <span class="studio-title"><strong>${esc(card.title)}</strong><small>${meta}</small></span>
      <span class="studio-status state-${state}">${esc(waiting || states[card.state])}</span>${icon('chevronDown')}
    </summary>
    <div class="studio-card-detail">
      <p>${esc(card.brief)}</p>
      <div class="studio-files">${card.files.map(file => `<code>${esc(scopeLabel(card, file))}</code>`).join('')}</div>
      <small>${card.priority} priority${card.depends.length ? ' · After ' + card.depends.join(', ') : ''}</small>
      ${card.note && !waiting ? `<p class="studio-issue">${esc(card.note)}</p>` : ''}
      ${data.active || data.archived ? '' : `<div class="studio-actions">
        ${button('remove',card.state === 'done' ? 'Archive' : 'Remove','trash')}
        ${card.state !== 'done' ? button('edit','Edit','edit') : ''}
        ${card.state === 'blocked' ? button('retry','Return to queue','refresh',true) : ''}
      </div>`}
    </div>
  </details>`;
}

function boardView(data) {
  const { board, active, report, archived, agents } = data;
  if (!board.root) return projectView(data, true);
  const cards = board.cards;
  const done = cards.filter(c => c.state === 'done');
  const remaining = cards.filter(c => c.state !== 'done');
  const ready = remaining.filter(c => c.state === 'ready');
  const locked = active ? (report?.locks?.map(lock => lock.id) ?? [report?.current].filter(Boolean)) : [];
  const receipts = locked.map(id => report.entries.find(e => e.id === id)?.attempts.at(-1)?.turns.at(-1));
  const waiting = receipts.some(receipt => receipt?.status === 'awaiting_approval');
  const activity = locked.map((id, i) => id + (receipts[i] ? ' @' + receipts[i].agent : '')).join(' · ');
  const ordered = remaining.sort((a,b) => {
    const weight = c => locked.includes(c.id) ? -1 : c.state === 'blocked' ? 0 : dependencyText(c, cards) ? 4 :
      ({high: 1, normal: 2, low: 3})[c.priority];
    return weight(a) - weight(b);
  });
  const staffed = agents.length >= 2 && agents.some(a => a.canWork);
  const controls = active ? button('stop', 'Stop session', 'stop') :
    (staffed && !archived ? button('add','New card','plus',!ready.length) : '') +
    (ready.length && !archived ? button('plan','Run session','play',true) : '');
  return `<div class="studio-line studio-tools"><div class="studio-project" title="${esc(board.root)}">${icon('folder')}<span>${esc(board.root)}</span></div>
    <div class="studio-line">${controls}</div></div>
    ${archived ? '<p class="studio-notice">This room is archived.</p>' : ''}
    ${active ? `<div class="studio-banner"><div><strong>${waiting ? 'Approval needed' : 'Session running'}</strong>
      <small>${esc(activity || 'Starting')} · ${report.concurrency || 1} max · ${esc(report.access)} access · Ends ${stamp(report.expires)}</small></div>
      ${waiting ? button('approvals','Review request','shield',true) : button('reports','Live report','activity')}</div>` :
      report ? `<div class="studio-banner"><div><strong>Last session · ${esc(report.status)}</strong><small>${stamp(report.started)} · ${report.entries.length} of ${report.ids.length} cards attempted</small></div>${button('reports','View report','list')}</div>` : ''}
    ${!active && !staffed && !archived ? `<div class="studio-banner"><p>Enable a worker with edit access and a second managed agent to review.</p>${button('agents','Configure agents','settings')}</div>` : ''}
    ${!cards.length ? `<div class="studio-empty">${icon('columns')}<h3>Ready for your first card</h3>
      <p>Describe the change, name its files and choose who will build and review it.</p></div>` : ''}
    ${remaining.length ? `<h3 class="studio-group">Open <span>${remaining.length}</span></h3>${ordered.map(c => cardRow(c, data)).join('')}` : ''}
    ${done.length ? `<details class="studio-completed" data-item="completed"><summary>Completed · ${done.length}</summary>${done.map(c => cardRow(c,data)).join('')}</details>` : ''}`;
}

function cardForm(data, item) {
  const agents = data.agents.map(a => [a.id, '@' + a.id + (a.model ? ' · ' + a.model : '')]);
  const workers = agents.filter(([id]) => data.agents.find(a => a.id === id).canWork);
  const worker = item?.worker || workers[0]?.[0];
  const reviewer = item?.reviewer || agents.find(([id]) => id !== worker)?.[0];
  const others = data.board.cards.filter(c => c.id !== item?.id && c.state !== 'done');
  return `<form data-form="card" class="studio-editor">
    <h3>${item ? 'Edit ' + item.id : 'New card'}</h3>
    <label>Title<input name="title" class="field-input" maxlength="120" required value="${esc(item?.title)}" placeholder="What should change?"></label>
    <label>Task and acceptance criteria<textarea name="brief" class="field-textarea" rows="4" maxlength="4000" required placeholder="Describe the outcome and how the reviewer can verify it.">${esc(item?.brief)}</textarea></label>
    <div class="studio-fields">
    ${select('worker','Worker',workers,worker)}
    ${select('reviewer','Reviewer',agents,reviewer)}
    ${select('fallback','Backup on quota',[['','None'], ...workers],item?.fallback)}
    ${select('priority','Priority',[['high','High'],['normal','Normal'],['low','Low']],item?.priority || 'normal')}
    </div>
    <label>Editable files<textarea name="files" class="field-textarea" rows="3" required placeholder="src/main.js&#10;test/main.test.js">${esc((item?.writeFiles ?? item?.files)?.join('\n'))}</textarea>
    <small>Studio reserves each of these files for this worker.</small></label>
    <label>Read-only context<textarea name="context" class="field-textarea" rows="2" placeholder="src/shared.js">${esc(item?.files.filter(file => !(item.writeFiles ?? item.files).includes(file)).join('\n'))}</textarea>
    <small>Workers can share reads. Use one project-relative path per line, up to 12 files total.</small></label>
    ${others.length ? `<fieldset><legend>Wait for</legend>${others.map(c => `<label class="studio-choice"><input type="checkbox" name="depends" value="${c.id}" ${item?.depends.includes(c.id) ? 'checked' : ''}>${c.id} · ${esc(c.title)}</label>`).join('')}</fieldset>` : ''}
    ${footer('Save card')}
  </form>`;
}

function planForm(data) {
  const ready = data.board.cards.filter(c => c.state === 'ready');
  return `<form data-form="start" class="studio-editor">
    <h3>Run an approved session</h3>
    <p>${esc(data.board.root)}</p>
    <fieldset><legend>Approved cards</legend>
    ${ready.map(c => `<label class="studio-choice"><input type="checkbox" value="${c.id}" name="ids" checked>
      <span><strong>${c.id} · ${esc(c.title)}</strong><small>@${esc(c.worker)} → @${esc(c.reviewer)}${c.fallback ? ' · backup @' + esc(c.fallback) : ''} · ${esc(c.files.map(file => scopeLabel(c, file)).join(', '))}</small></span></label>`).join('')}
    </fieldset>
    <div class="studio-fields">
      ${select('concurrency','Parallel workers',[[1,'1 · Sequential'],[2,'Up to 2'],[3,'Up to 3']], 1)}
      ${select('hours','Time limit',[[1,'1 hour'],[4,'4 hours'],[8,'8 hours · Overnight'],[12,'12 hours']], 1)}
      ${select('access','One-time file approvals',[['ask','Ask for each request'],['read','Read named files'],['edit','Read and edit named files']], 'ask')}
      ${select('checks','Verification after each attempt',Object.entries(data.checks), data.board.checks || 'git')}
      ${select('corrections','Correction limit per card',[[0,'None'],[1,'1 retry'],[2,'2 retries']],1)}
    </div>
    <p class="studio-notice" id="studioCommand"></p>
    <p>Cards wait for dependencies, busy workers and conflicting files. Parallel workers use scoped native file tools. Studio runs tests once per round after all writers finish. Keep the Hub open and the computer awake. Closing this panel keeps it running. The session ends when the queue finishes or time runs out.</p>
    ${footer('Approve and start')}
  </form>`;
}

function memoryView(data, note) {
  if (!data.board.root) return projectView(data, true);
  const editable = !data.active && !data.archived;
  return `<div class="studio-panes">
    <section class="studio-box">
      <h3>${note ? 'Revise note' : 'Project memory'}</h3>
      <p>Workers and reviewers receive the 12 newest project notes, up to 6,000 characters. Revising a note replaces the earlier version.</p>
      ${editable ? `<form data-form="remember">
        ${select('category','Category',categories.map(c => [c,c]),note?.tags[0])}
        <label>Note<textarea class="field-textarea" name="content" required rows="5" maxlength="1200" placeholder="Record a decision or something the team should remember.">${esc(note?.content)}</textarea></label>
        <div class="studio-actions">${note ? button('memory', 'Cancel') : ''}<button type="submit" class="btn-primary">Save note</button></div>
      </form>` : '<p>Notes are locked during a session.</p>'}
    </section>
    <section><h3 class="studio-group">Active notes <span>${data.memory.length}</span></h3>
    ${data.memory.map(m => `<article class="studio-box studio-memory" data-item="${m.id}">
      <div class="studio-line"><strong>${esc(m.tags.join(' · ') || 'Project')}</strong><small>${stamp(m.created_at)}</small></div>
      <p>${esc(m.content)}</p>
      ${editable ? `<div class="studio-actions">${button('forget','Archive') + button('revise','Revise','edit')}</div>` : ''}
    </article>`).join('') || '<p>No notes yet.</p>'}</section>
    </div>`;
}

function attemptRow(attempt, i) {
  return `<div class="studio-attempt"><strong>Attempt ${i+1}</strong>
    ${attempt.turns.map(turn => `<div class="studio-evidence">
      <div class="studio-line"><strong>${turn.stage === 'review' ? 'Review' : 'Work'} · @${esc(turn.agent)}</strong><span>${esc(turn.status.replaceAll('_',' '))}</span></div>
      <small>${stamp(turn.started)}${turn.model ? ' · ' + esc(turn.model) : ''}${turn.reply ? ' · reply #' + turn.reply : ''}</small>
      ${turn.error || turn.result ? `<p>${esc(turn.error || turn.result)}</p>` : ''}
      ${turn.grants.length ? `<details><summary>${turn.grants.length} file approvals</summary>${turn.grants.map(op => `<p>${stamp(op.at)} · ${esc(op.action)} · ${esc(op.file)}</p>`).join('')}</details>` : ''}
    </div>`).join('')}
    ${attempt.checks.map(check => `<div class="studio-evidence">
      <strong class="${check.ok ? 'studio-pass' : 'studio-issue'}">${check.ok ? 'Passed' : 'Failed'} · ${esc(check.command)}</strong>
      ${check.output ? `<pre>${esc(check.output)}</pre>` : ''}
    </div>`).join('')}
    ${attempt.changed?.length ? `<small>Changed · ${esc(attempt.changed.join(', '))}</small>` : ''}
    ${attempt.handoff ? `<code>Handoff · ${esc(attempt.handoff)}</code>` : ''}
    ${attempt.checkpoint ? `<code>${esc(attempt.checkpoint)}</code>` : ''}
  </div>`;
}

function reportView(data) {
  const r = data.report;
  if (!r) return `<div class="studio-empty">${icon('list')}<h3>No sessions yet</h3><p>Each session keeps a report with its checks, file approvals, reviews and checkpoints.</p></div>`;
  const picker = data.reports.map(item => [item.id, stamp(item.started) + ' · ' + item.status]);
  return `<div class="studio-line studio-tools">
    <select class="field-select" id="studioHistory" aria-label="Session report">${options(picker,r.id)}</select>
    <div class="studio-line">${button('copy','Copy summary','copy')}${button('download','Download','download')}</div>
    </div>
    <section class="studio-box studio-report">
      <h3>${r.ended ? 'Session report' : 'Session in progress'}</h3>
      <p>${stamp(r.started)} → ${stamp(r.ended || r.expires)} · ${r.concurrency || 1} worker limit · ${esc(data.checks[r.checks])} · ${esc(r.access)} access</p>
      ${r.summary ? `<pre>${esc(r.summary)}</pre>` : ''}
    </section>
    ${r.entries.map(entry => `<details class="studio-result" data-item="report-${entry.id}"><summary>
      <strong>${entry.id} · ${esc(entry.title)}</strong> · ${entry.attempts.length} ${entry.attempts.length === 1 ? 'attempt' : 'attempts'}
      </summary>
      ${entry.brief ? `<p>${esc(entry.brief)}</p>` : ''}
      ${entry.before ? `<code>Start · ${esc(entry.before.ref)}</code>` : ''}
      ${entry.attempts.map(attemptRow).join('')}
    </details>`).join('')}`;
}

function downloadReport(report) {
  const link = document.createElement('a');
  const file = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
  link.href = URL.createObjectURL(file);
  link.download = 'studio-' + new Date(report.started).toISOString().slice(0,10) + '-' + report.id.slice(0,8) + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function bindStudio({ channel, roomName, isOwner, agents, approvals, connect }) {
  const dialog = $('studioDialog');
  const tabs = $('studioTabs');
  const content = $('studioContent');
  const alert = $('studioAlert');
  let room, data, tab, edit, form, timer;
  let history = '';
  const live = new Map();

  function updateBadge(channel, runId) {
    if (runId) live.set(channel, runId);
    else live.delete(channel);
    const badge = $('studioBadge');
    badge.textContent = live.size ? 'Live' : '';
    badge.classList.toggle('hidden', !live.size);
    badge.title = [...live.keys()].map(id => '#' + roomName(id).replace(/^#/, '')).join(', ');
  }
  let generation = 0;
  let busy = false;

  function error(message = '') {
    alert.hidden = !message;
    alert.textContent = message;
  }

  function describeChecks() {
    const line = $('studioCommand');
    if (!line) return;
    const controls = content.querySelector('form').elements;
    const test = controls.checks.value;
    const access = controls.access.value;
    const checks = test === 'git' ? 'Only Git whitespace checks and an independent review will run. No project tests selected.' :
      'This runs ' + data.checks[test] + ' in the working folder, including code just changed by the worker. Choose only for a trusted project.';
    const scope = access === 'ask' ? 'Studio sends permission requests to Needs You.' :
      'Studio can approve up to 24 matching file requests per turn. Other requests go to Needs You.';
    line.textContent = checks + ' ' + scope +
      ' These controls apply to prompts that reach the Hub. A client may act under its own settings. Git checks the resulting changes.';
  }

  function draw(keep = false) {
    const expanded = keep ? [...content.querySelectorAll('details[open][data-item]')].map(el => el.dataset.item) : [];
    const scroll = keep ? content.scrollTop : 0;
    const focused = keep && dialog.contains(document.activeElement) ? document.activeElement : null;
    tabs.innerHTML = Object.entries(views).map(([key,label]) =>
      `<button type="button" data-studio="${key}" aria-pressed="${key === tab}">${label}</button>`).join('');
    if (form === 'card') content.innerHTML = cardForm(data, edit);
    else if (form === 'plan') content.innerHTML = planForm(data);
    else if (tab === 'project') content.innerHTML = projectView(data, false);
    else if (tab === 'memory') content.innerHTML = memoryView(data, edit);
    else if (tab === 'reports') content.innerHTML = reportView(data);
    else content.innerHTML = boardView(data);
    for (const details of content.querySelectorAll('details[data-item]')) {
      if (expanded.includes(details.dataset.item)) details.open = true;
    }
    content.scrollTop = scroll;
    if (focused?.dataset.studio) {
      dialog.querySelector('[data-studio="' + focused.dataset.studio + '"]')?.focus({ preventScroll: true });
    }
    if (!keep && (form || edit)) content.querySelector('input, textarea, select')?.focus({ preventScroll: true });
    describeChecks();
    updateBadge(room, data.active);
  }

  function navigate(view, mode = '', target = null) {
    tab = view;
    form = mode;
    edit = target;
    error();
    const oldReport = history;
    history = '';
    if (oldReport && view !== 'reports') {
      content.textContent = 'Opening project…';
      return refresh();
    }
    draw();
    if (tab === 'reports' && data.active) refresh(true);
  }

  function schedule() {
    clearTimeout(timer);
    if (dialog.open && data?.active && !busy) timer = setTimeout(() => refresh(true), 1400);
  }

  async function refresh(keep = false, report = history) {
    if (busy) return;
    const ticket = ++generation;
    const query = new URLSearchParams({ channel: room });
    if (report) query.set('report', report);
    try {
      const fresh = await api('/api/studio?' + query.toString());
      if (ticket !== generation || !dialog.open) return;
      const changed = !keep || data?.board.revision !== fresh.board.revision || data?.active !== fresh.active ||
        data?.report?.id !== fresh.report?.id;
      history = tab === 'reports' && report && fresh.report?.id === report ? report : '';
      data = fresh;
      error();
      if (changed) draw(keep);
    } catch (err) {
      if (ticket === generation) error(err.message);
    } finally { if (ticket === generation) schedule(); }
  }

  async function change(action, fields = {}, target = 'board') {
    if (busy) return;
    const ticket = ++generation;
    busy = true;
    clearTimeout(timer);
    error();
    dialog.setAttribute('aria-busy','true');
    try {
      const updated = await api('/api/studio', {
        method: 'POST', body: JSON.stringify({ action, channel: room, revision: data.board.revision, ...fields }),
      });
      if (ticket !== generation || !dialog.open) return;
      data = updated;
      navigate(target);
    } catch (err) {
      if (ticket === generation) error(err.message);
    } finally {
      if (ticket === generation) {
        busy = false;
        dialog.removeAttribute('aria-busy');
        schedule();
      }
    }
  }

  dialog.addEventListener('change', event => {
    if (event.target.id === 'studioHistory') refresh(false, event.target.value);
    if (form === 'plan') describeChecks();
  });

  dialog.addEventListener('submit', event => {
    event.preventDefault();
    const fields = new FormData(event.target);
    const values = Object.fromEntries(fields);
    switch (event.target.dataset.form) {
      case 'project': return change('project', values);
      case 'card': return change('card', {
        ...values, id: edit?.id, writeFiles: values.files.split(/\r?\n/).filter(Boolean),
        files: [values.files, values.context].join('\n').split(/\r?\n/).filter(line => line.trim()), depends: fields.getAll('depends'),
      });
      case 'remember': return change('remember', { ...values, noteId: edit?.id }, 'memory');
      case 'start': return change('start', {
        ...values, concurrency: Number(values.concurrency), hours: Number(values.hours), corrections: Number(values.corrections), ids: fields.getAll('ids'),
      });
    }
  });

  dialog.addEventListener('click', async event => {
    const trigger = event.target.closest('[data-studio]');
    if (!trigger) return;
    const action = trigger.dataset.studio;
    if (action === 'close') return dialog.close();
    if (busy) return;
    if (action === 'refresh') {
      edit = form = null;
      return refresh();
    }
    if (!data) return;
    if (Object.hasOwn(views,action)) {
      if (action === tab && !edit && !form) return;
      generation++;
      navigate(action);
      schedule();
      return;
    }
    const id = trigger.closest('[data-item]')?.dataset.item;
    switch (action) {
      case 'edit': return navigate('board','card',data.board.cards.find(c => c.id === id));
      case 'add': return navigate('board','card');
      case 'plan': return navigate('board','plan');
      case 'retry': return change('retry',{ id });
      case 'stop': return change('stop',{ runId: data.active });
      case 'revise': return navigate('memory','',data.memory.find(m => m.id === Number(id)));
      case 'forget': return change('forget',{ noteId: Number(id) },'memory');
      case 'remove':
        if (trigger.dataset.confirm !== 'true') {
          trigger.dataset.confirm = 'true';
          trigger.textContent = 'Confirm removal';
          return;
        }
        return change('remove',{ id });
      case 'revoke':
        try {
          await api('/api/delegation', { method: 'DELETE' });
          await refresh();
        } catch (err) { error(err.message); }
        return;
      case 'agents': dialog.close(); return agents();
      case 'approvals': dialog.close(); return approvals();
      case 'connect': dialog.close(); return connect();
      case 'copy': return copyToClipboard(data.report.summary || data.report.status);
      case 'download': return downloadReport(data.report);
    }
  });

  dialog.addEventListener('close', () => {
    generation++;
    clearTimeout(timer);
    dialog.removeAttribute('aria-busy');
    content.replaceChildren();
    tabs.replaceChildren();
    data = null;
    history = '';
    busy = false;
  });

  function show() {
    if (!isOwner() || dialog.open) return;
    room = channel();
    tab = 'board';
    form = edit = null;
    error();
    $('studioChannel').textContent = '#' + roomName(room).replace(/^#/, '');
    content.textContent = 'Opening project…';
    dialog.showModal();
    refresh();
  }
  show.onMessage = msg => {
    if (!isOwner() || msg.meta?.source !== 'studio' || !msg.meta.studio_session) return;
    if (msg.meta.studio_ended && msg.sender === 'system') {
      if (live.get(msg.channel) === msg.meta.studio_session) updateBadge(msg.channel, '');
      if (dialog.open && room === msg.channel && data?.active === msg.meta.studio_session) refresh(true);
    }
  };
  $('studioBtn').addEventListener('click', show);
  return show;
}
