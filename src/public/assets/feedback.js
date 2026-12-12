import { redactSecrets } from './redact.js';

const ISSUE_URL = 'https://github.com/ichikuruma22-star/agent-hub/issues/new';

// Best effort for user-pasted text. Review is mandatory even when nothing matches.
function scrub(text) {
  return redactSecrets(text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[private key removed]')
    .replace(/\bBearer\s+[^\s,]+/gi, 'Bearer [removed]')
    .replace(/\b(?:github_pat_|ahub_)[\w-]{12,}/gi, '[token removed]')
    .replace(/\b(?:password|api[_-]?key|token|secret)\s*[:=]\s*("[^"\n]*"|'[^'\n]*'|[^\s,&]+)/gi, '[credential removed]')
    .replace(/(?:[A-Z]:[\\/]Users[\\/]|\/(?:home|Users)\/)[^\\/\s]+/gi, '~')
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[email removed]'));
}

// Explicitly allow only version numbers and platform identifiers. Never serialize /api/about.
export function feedbackEnvironment({ version, node, platform, arch } = {}) {
  const release = (s) => /^v?\d+\.\d+\.\d+$/.test(s) ? 'v' + s.replace(/^v/, '') : '';
  return [
    release(version) && 'Agent Hub ' + release(version),
    release(node) && 'Node ' + release(node),
    ['darwin', 'linux', 'win32', 'freebsd'].includes(platform) && platform,
    ['x64', 'arm64', 'arm', 'ia32', 'riscv64'].includes(arch) && arch,
  ].filter(Boolean).join(' · ');
}

export function buildFeedbackDraft({ kind, summary, details, outcome = '', environment }, info) {
  const bug = kind === 'bug';
  const originalTitle = (bug ? '[Bug] ' : '[Feature] ') + summary.trim().replace(/\s+/g, ' ');
  const originalBody = [
    (bug ? '## Steps and observed behavior' : '## Workflow problem') + '\n\n' + details.trim(),
    outcome.trim() && (bug ? '## Expected behavior' : '## Proposed change') + '\n\n' + outcome.trim(),
    environment && feedbackEnvironment(info) && '## Environment\n\n' + feedbackEnvironment(info),
  ].filter(Boolean).join('\n\n');
  const title = scrub(originalTitle);
  const body = scrub(originalBody);
  const link = new URL(ISSUE_URL);
  link.searchParams.set('title', title);
  link.searchParams.set('body', body);
  // A long draft stays intact on the clipboard, even in clients with short URL limits.
  const copyOnly = link.href.length > 2000;
  return {
    markdown: '# ' + title + '\n\n' + body,
    url: copyOnly ? ISSUE_URL : link.href,
    redacted: title !== originalTitle || body !== originalBody,
    copyOnly,
  };
}

export function openFeedback(info) {
  const dialog = document.getElementById('feedbackDialog');
  if (dialog.open) return;
  const form = dialog.querySelector('form');
  const fields = form.elements;
  const review = dialog.querySelector('#feedbackReview');
  const preview = review.querySelector('pre');
  const status = review.querySelector('[role="status"]');
  const link = review.querySelector('[data-open-issue]');
  const environment = feedbackEnvironment(info);
  fields.environment.parentElement.classList.toggle('hidden', !environment);
  form.querySelector('[data-environment]').textContent = 'Include ' + environment;
  let kind = 'bug';
  const setKind = (next) => {
    kind = next;
    const bug = kind === 'bug';
    for (const btn of form.querySelectorAll('[data-kind-choice]')) {
      const active = btn.dataset.kindChoice === kind;
      btn.setAttribute('aria-pressed', String(active));
      btn.classList.toggle('active', active);
    }
    fields.summary.placeholder = bug ? 'What went wrong?' : 'What would help?';
    form.querySelector('[data-detail-label]').textContent = bug ? 'What happened?' : 'What slows you down?';
    fields.details.placeholder = bug ? 'Which steps led to the problem? What did you see?' : 'Describe a task that is hard to complete today.';
    form.querySelector('[data-outcome-label]').textContent = bug ? 'What did you expect? (optional)' : 'How could it work? (optional)';
  };
  const edit = () => {
    review.classList.add('hidden');
    form.classList.remove('hidden');
    preview.textContent = '';
    link.removeAttribute('href');
    fields.summary.focus();
  };
  for (const btn of form.querySelectorAll('[data-kind-choice]')) {
    btn.onclick = () => setKind(btn.dataset.kindChoice);
  }
  dialog.querySelector('[data-close-feedback]').onclick = () => dialog.close();
  review.querySelector('[data-edit]').onclick = edit;
  form.onsubmit = (event) => {
    event.preventDefault();
    for (const field of [fields.summary, fields.details]) {
      if (!field.value.trim()) {
        field.value = '';
        field.reportValidity();
        return;
      }
    }
    const draft = buildFeedbackDraft({ kind, ...Object.fromEntries(new FormData(form)) }, info);
    preview.textContent = draft.markdown;
    link.href = draft.url;
    link.firstChild.textContent = draft.copyOnly ? 'Open blank upstream issue ' : 'Open upstream issue ';
    status.textContent = draft.redacted ? 'Some private details were removed. Check the text for anything else you want to omit.' : '';
    review.querySelector('[data-destination]').textContent = draft.copyOnly
      ? 'This draft is too long for a link. Copy the Markdown, open a blank issue and paste it into GitHub for review.'
      : 'For upstream feedback only. Opening the original project sends this draft to GitHub in the URL and may put it in browser history. Only you can submit the public issue.';
    form.classList.add('hidden');
    review.classList.remove('hidden');
    preview.focus();
    preview.scrollTop = 0;
  };
  review.querySelector('[data-copy]').onclick = async () => {
    try {
      await navigator.clipboard.writeText(preview.textContent);
      status.textContent = 'Markdown copied.';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(preview);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      status.textContent = 'Clipboard unavailable. Copy the selected text manually.';
    }
  };
  dialog.onclose = () => {
    form.reset();
    preview.textContent = '';
    link.removeAttribute('href');
  };
  setKind('bug');
  dialog.showModal();
  edit();
}
