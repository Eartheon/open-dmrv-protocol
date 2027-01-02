const $ = (s) => document.querySelector(s);
const token = location.hash.slice(1) || sessionStorage.getItem('workspace');
if (location.hash) {
  sessionStorage.setItem('workspace', token);
  history.replaceState(null, '', '/');
}
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const json = (v) => `<pre>${esc(JSON.stringify(v, null, 2))}</pre>`;
const details = (name, v) => `<details><summary>${esc(name)}</summary>${json(v)}</details>`;
const stamp = (v) => new Date(v).toLocaleString();
const tag = (text, state = '') => `<span class="pill ${state}">${esc(text)}</span>`;
const button = (text, op, id = '', style = '') =>
  `<button type="button" class="${style}" data-op="${op}" data-id="${esc(id)}">${esc(text)}</button>`;
const title = (name, desc, control = '') =>
  `<div class="title"><div><h1>${esc(name)}</h1><p>${esc(desc)}</p></div>${control}</div>`;
const roles = {
  implement: 'Project implementor',
  register: 'Registry',
  monitor: 'Monitoring',
  report: 'Reporting',
  verify: 'Verifier',
  attest: 'Attester',
  controller: 'Farmer',
  custodian: 'Evidence custodian',
  coordinator: 'Land coordinator',
};
const peers = new Map();
let state,
  page = '',
  me,
  busy = false;
function notify(message, error = false) {
  const n = $('#notice');
  n.hidden = !message;
  n.className = error ? 'error' : 'good';
  n.textContent = message;
}
function modal(html) {
  $('#detail').innerHTML = html;
  $('dialog').showModal();
}
async function api(op, params = {}) {
  const response = await fetch('/operator', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Workspace': token || '' },
    body: JSON.stringify({ ...params, op }),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}
function setup() {
  const r = state.request;
  return (
    title('Connect a participant', 'Each organisation keeps its signing keys and database on this device.') +
    (!r
      ? `<form class="card" id="init"><div class="eyebrow">01 / Local identity</div><h2>Request membership</h2>
 <div class="fields"><label>Party ID<input name="party" pattern="[a-z][a-z0-9-]{0,48}" placeholder="implementer" required></label>
 <label>Advertised HTTPS origin<input name="origin" placeholder="https://192.168.50.11:8443" type="url" required></label></div>
 <h3>Roles requested</h3><div class="fields">${Object.entries(roles)
   .map(([id, name]) => `<label><input type="checkbox" name="roles" value="${id}"> ${name}</label>`)
   .join('')}</div>
 <button>Generate local keys</button></form>`
      : `<section class="card"><div class="eyebrow">02 / Public enrollment</div><h2>${esc(r.partyId)}</h2><p>Give the administrator this public request and confirm its fingerprint separately.</p><code>${esc(state.fingerprint)}</code><div class="actions">${button('Download enrollment', 'export')}</div>${details('Public request', r)}</section>
 <form id="import" class="card"><div class="eyebrow">03 / Verify and connect</div><h2>Install the signed directory</h2>
 <p>Get workspace.json from the administrator. Confirm the SHA-256 fingerprint over a separate trusted channel.</p>
 <label>Public bundle<input type="file" name="bundle" accept=".json" required></label>
 <label>SHA-256 fingerprint<input name="fingerprint" pattern="[0-9a-fA-F]{64}" required></label><button>Verify and start participant</button></form>`)
  );
}
function network() {
  return (
    title(
      'Network',
      'Discover signed capabilities directly from each participant.',
      button('Check all participants', 'all'),
    ) +
    `<div class="grid">${state.config.participants
      .map((p) => {
        const c = peers.get(p.partyId);
        const local = p.partyId === state.party;
        const keys = state.keys.filter((k) => k.partyId === p.partyId);
        return `<section class="card"><div class="row"><div class="eyebrow">${esc(p.organizationId)}</div>${local ? tag('This device', 'good') : c?.protocol ? tag('Verified · ' + new Date(c.issuedAt).toLocaleTimeString(), 'good') : c ? tag('Unavailable', 'warn') : tag('Unchecked')}</div>
 <h2>${esc(p.partyId)}</h2><p>${esc(p.baseUrl)}</p>${p.roles.map((r) => tag(roles[r])).join(' ')}
 <div class="actions">${local ? '' : button('Discover', 'discover', p.partyId, 'secondary')}${button('Inspect', 'peer', p.partyId, 'secondary')}</div>
 <small>Credential expiry · ${keys.length ? stamp(Math.min(...keys.map((k) => k.validUntil))) : 'Missing'}</small></section>`;
      })
      .join('')}</div>`
  );
}
function render() {
  const nodes = state.setup ? ['Setup'] : navigation();
  if (!nodes.includes(page)) page = nodes[0];
  $('nav').innerHTML = nodes.map((n) => button(n, 'page', n, n === page ? 'selected' : '')).join('');
  if (!state.setup) {
    $('#identity').innerHTML =
      `<strong>${esc(state.party)}</strong><small>${me.roles.map((r) => roles[r]).join(' · ')}</small>`;
    $('#breadcrumb').textContent =
      `${state.config.domain}   /   ${page}   ·   ${state.engine === 'node' ? 'Node.js' : 'Python'} · ${state.health}`;
  }
  $('article').innerHTML = state.setup ? setup() : page === 'Network' ? network() : screen();
}
async function refresh() {
  state = await api('state');
  me = state.config?.participants.find((p) => p.partyId === state.party);
  render();
}
async function discover(id) {
  try {
    peers.set(id, await api('discover', { party: id }));
  } catch (e) {
    peers.set(id, { error: e.message });
  }
}
async function run(task) {
  if (busy) return;
  busy = true;
  notify('');
  const active = document.activeElement;
  if (active?.tagName === 'BUTTON') active.disabled = true;
  try {
    await task();
  } catch (e) {
    notify(e.message, true);
    if ($('dialog').open) $('dialog').close();
  } finally {
    busy = false;
    if (active?.tagName === 'BUTTON') active.disabled = false;
  }
}
$('#refresh').onclick = () => run(refresh);
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-op]');
  if (!b) return;
  const { op, id } = b.dataset;
  run(async () => {
    if (op === 'page') {
      page = id;
      await refresh();
      return;
    }
    if (op === 'export') {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(state.request)], { type: 'application/json' }));
      a.download = state.request.partyId + '.json';
      a.click();
      URL.revokeObjectURL(a.href);
      return;
    }
    if (op === 'discover' || op === 'all') {
      notify('Checking TLS and signed capabilities…');
      await Promise.all(
        (op === 'all'
          ? state.config.participants.filter((p) => p.partyId !== state.party).map((p) => p.partyId)
          : [id]
        ).map(discover),
      );
      render();
      notify('Discovery finished. Inspect each participant for details.');
      return;
    }
    if (op === 'peer') {
      const p = state.config.participants.find((p) => p.partyId === id);
      modal(
        `<h2>${esc(id)}</h2><p>${esc(p.baseUrl)}</p><h3>Directory entry</h3>${json(p)}${details(
          'Mandates and credentials',
          state.keys.filter((k) => k.partyId === id),
        )}${details('Signed discovery', peers.get(id) ?? 'Not checked')}`,
      );
      return;
    }
    await action(op, id);
  });
});
document.addEventListener('submit', (e) => {
  const form = e.target;
  if (form.method === 'dialog') return;
  e.preventDefault();
  run(async () => {
    const data = new FormData(form),
      params = Object.fromEntries(data),
      operation = form.getAttribute('id');
    if (operation === 'init') params.roles = data.getAll('roles');
    if (operation === 'create') params.controllers = data.getAll('controller');
    if (operation === 'import') params.bundle = await params.bundle.text();
    await api(operation, params);
    if ($('dialog').open) $('dialog').close();
    await refresh();
    notify('Saved. The workspace is up to date.');
  });
});
const steps = ['register', 'monitor', 'report', 'verify', 'attest'];
const labels = ['Registration', 'Monitoring', 'Reporting', 'Verification', 'Attestation'];
const role = (r) => me.roles.includes(r);
const hidden = (name, value) => `<input type="hidden" name="${name}" value="${esc(value)}">`;
const empty = (msg) =>
  `<section class="card empty"><h2>${esc(msg)}</h2><p>Refresh after the other participant sends their message.</p></section>`;
const pill = (s) =>
  tag(s, ['active', 'attested', 'complete', 'ready', 'grant', 'completed', 'accepted'].includes(s) ? 'good' : 'warn');
const filtered = (r) =>
  state.config.participants.filter(
    (p) =>
      p.partyId !== me.partyId &&
      p.roles.includes(r) &&
      p.profiles.includes('assurance-v1') &&
      p.bundleModes.includes('hybrid') &&
      (!steps.includes(r) || p.actions.includes(r)),
  );
const select = (name, text, list) =>
  `<label>${esc(text)}<select name="${name}" required>${list.length ? list.map((p) => `<option value="${esc(p.partyId)}">${esc(p.partyId)} · ${esc(p.organizationId)}</option>`).join('') : '<option value="">No eligible participant</option>'}</select></label>`;
function navigation() {
  return [
    ...(role('implement') ? ['Projects'] : []),
    ...(role('controller') ? ['Permissions'] : []),
    ...(role('coordinator') ? ['Reservations'] : []),
    'Inbox',
    'Network',
    'Protocol inspector',
    'Health & recovery',
  ];
}
function chain(docs, digests = []) {
  return docs
    .map((r, i) => {
      const name = Array.isArray(r.type) ? 'Claim' : r.type;
      return `<section class="line"><div class="row"><b>${i + 1}. ${esc(name)}</b>${tag(r.issuer)}</div>
  <small>${esc(r.subject?.ids?.join(', ') ?? (typeof r.subject === 'string' ? r.subject : ''))} · ${esc(r.issuedAt)}</small>
  ${r.statement ? `<p>${esc(typeof r.statement === 'string' ? r.statement : JSON.stringify(r.statement.object))}</p>` : ''}
  ${r.status || r.outcome || r.decision ? pill(r.status || r.outcome || r.decision) : ''}
  ${r.assets ? `<p>${r.assets.length} protected files · permission required</p>` : ''}
  ${r.revisionOf ? `<small>Revision of ${esc(r.revisionOf)}</small>` : ''}
  ${digests[i] ? `<small>${esc(digests[i])}</small>` : ''}
  ${details('Signed record', r)}</section>`;
    })
    .join('');
}
function projects() {
  return (
    title('Projects', 'Signed monitoring periods managed by this implementor.', button('+ New project', 'new')) +
    (!state.projects.length
      ? `<section class="hero"><div class="eyebrow">Guided exercise</div><h2>Follow an observation from parcel to attestation</h2><p>Start with a synthetic project. Ask the farmer to sign before sending it to a registry.</p><div class="steps">${labels.map((v) => `<span>${v}</span>`).join('')}</div>${button('Explore participants', 'page', 'Network', 'secondary')}</section>`
      : '') +
    state.projects
      .map((p) => {
        const a = p.activity,
          s = a.scope;
        const hint = {
          permission: 'Waiting for signed participation from ' + [...new Set(a.controllers)].join(', '),
          waiting: 'Awaiting the provider’s signed callback. Review delivery and ACKs in Protocol inspector.',
          dead: 'Delivery stopped. Check Health & recovery.',
          attested: 'Attested with qualifications · synthetic observations only.',
          rejected: 'The provider returned a negative decision. Review the signed record.',
          refused: 'Service refused. Review the response and choose another provider.',
          ready: `Ready for ${p.next}`,
        };
        return `<section class="card"><div class="row"><h2>${esc(a.name)}</h2>${pill(p.state)}</div><p>${esc(s.subjects.join(', '))} · ${esc(s.start)} → ${esc(s.end)}</p>
 <div class="steps">${labels.map((v, i) => `<span class="${i < p.stage ? 'done' : i === p.stage ? 'now' : ''}">${i < p.stage ? '✓ ' : ''}${v}</span>`).join('')}</div>
 <p>${esc(hint[p.state])}</p><div class="actions">
 ${['ready', 'refused'].includes(p.state) ? button('Prepare ' + labels[p.stage].toLowerCase(), 'prepare', a.id) : ''}
 ${p.state === 'permission' ? button('Resend invitation', 'invite', a.id) : ''}
 ${button(`Assurance chain · ${p.records.length}`, 'chain', a.id, 'secondary')}${button('View exchanges', 'trace', a.periodId, 'secondary')}</div></section>`;
      })
      .join('')
  );
}
function permissions() {
  return (
    title('Permissions', 'Participation and access to individual evidence files are separate decisions.') +
    state.invitations
      .map(
        ({
          activity: a,
          signed,
          withdrawn,
        }) => `<section class="card"><div class="row"><h2>${esc(a.name)}</h2>${pill(withdrawn ? 'withdrawn' : signed ? 'signed' : 'requested')}</div>
 <p>${esc(a.issuer)} · ${esc(a.scope.subjects.join(', '))} · ${esc(a.scope.start)} → ${esc(a.scope.end)}</p>
 <p>Sign for 12 hours. Withdrawal blocks new approvals. Revoke file grants separately.</p>
 ${details('Signed activity', a)}${signed ? details('Participation records', signed) : ''}
 <div class="actions">${withdrawn ? '' : button(signed ? 'Resend signatures' : 'Sign participation', 'sign', a.id, signed ? 'secondary' : '')}${signed && !withdrawn ? button('Withdraw', 'withdraw', a.id, 'danger') : ''}</div></section>`,
      )
      .join('') +
    state.disclosures
      .map(
        ({
          id,
          request: r,
          consent: c,
        }) => `<section class="card"><div class="row"><h2>${esc(r.requester)} · ${esc(r.role)}</h2>${pill(c?.decision || 'requested')}</div>
 <p>${esc(r.subject)} · ${esc(r.purpose)} · held by ${esc(r.custodian)}</p>
 ${c ? `<small>Revision ${c.revision} · ${stamp(c.expiresAt)}</small>` : ''}${details('Request and file digest', r)}${c ? details('Signed decision', c) : ''}
 <div class="actions">${button('Grant for 1 hour', 'grant', id)}${c?.decision === 'grant' ? button('Revoke access', 'revoke', id, 'danger') : ''}</div></section>`,
      )
      .join('') +
    (!state.invitations.length && !state.disclosures.length ? empty('No requests yet') : '')
  );
}
function inbox() {
  const items = state.mail.filter((m) => m.state === 'received');
  return (
    title('Inbox', 'An ACK confirms receipt. Review each request before dispatching a decision.') +
    (items.length ? '' : empty('No pending work')) +
    items
      .map((item) => {
        const { context: c, message: m } = item.packet;
        const a = m.assurance?.entries[0].record;
        const verb = c.action;
        const callback = !!c.correlationId;
        return `<section class="card"><div class="row"><div class="eyebrow">From ${esc(c.sender.partyId)}</div>${tag('/' + verb)}</div>
 <h2>${esc(a?.name || c.activityId)}</h2><p>${esc(c.subjects.join(', '))} · ${stamp(item.created)}</p>
 ${callback ? pill(m.error?.message ?? m.registrationResults?.[0].status ?? m.verificationResult?.outcome ?? m.attestation?.decision ?? m.status) : ''}
 ${
   m.assurance
     ? `<details><summary>Review ${m.assurance.entries.length} linked records</summary>${chain(
         m.assurance.entries.map((e) => e.record).filter(Boolean),
         m.assurance.entries.map((e) => e.reference.digest),
       )}</details>`
     : ''
 }
 <div class="actions">${button('Inspect', 'inspect', item.id, 'secondary')}
 ${
   callback
     ? button('Mark reviewed', 'consume', item.id)
     : `${['verify', 'report'].includes(verb) ? button('Request evidence access', 'ask', item.id, 'secondary') : ''}
 ${m.assurance ? button('Review decision', 'review', item.id) : ''}${button('Decline service', 'refuse', item.id, 'danger')}`
 }</div></section>`;
      })
      .join('')
  );
}
function callbackUrl(c) {
  return c.callbackUri ?? state.mail.find((m) => m.id === c.correlationId)?.packet.context.callbackUri;
}
function requestPath(c) {
  if (!c.correlationId) return `/${c.action}`;
  const url = callbackUrl(c);
  return url ? new URL(url).pathname : '(original request unavailable)';
}
function exchanges(period) {
  const rows = state.mail.filter((m) => !period || m.packet.context.transactionId === period);
  return (
    rows
      .map((item) => {
        const c = item.packet.context;
        return `<div class="line row"><div><b>${esc(c.sender.partyId)} → ${esc(c.receiver.partyId)}</b><small>POST ${esc(requestPath(c))} · ${stamp(item.created)} · ${item.attempts} local attempts</small>
 <small>${item.receipt ? `${c.correlationId ? 200 : 202} ACK ← ${esc(c.receiver.partyId)}` : 'No receipt yet'}</small></div>
 ${pill(item.state)}${button('Inspect', 'inspect', item.id, 'secondary')}</div>`;
      })
      .join('') || '<p>No exchanges recorded.</p>'
  );
}
function health() {
  return (
    title('Health & recovery', 'Inspect local delivery and credential state.', button('Verify audit log', 'audit')) +
    `<section class="card"><h2>${esc(me.partyId)} · ${esc(state.health)}</h2><p>${esc(me.baseUrl)}</p>
 <p>Directory #${state.serial} expires ${stamp(state.expires)}</p>${details(
   'Signing credentials',
   state.keys.filter((k) => k.partyId === state.party),
 )}</section>
 <section class="card"><h2>Delivery issues</h2>${state.problems.map((r) => `<div class="line"><code>${esc(r.id)}</code><p>${esc(r.error || 'Overdue callback · reconcile with provider')}</p>${r.state === 'dead' ? button('Retry original', 'retry', r.id) : ''}</div>`).join('') || 'No dead or overdue messages.'}</section>
 <section class="card"><h2>Latest audit events</h2>${state.logs.map((r) => `<div class="line row"><b>#${r.seq} · ${esc(r.event)}</b><small>${stamp(r.at)}</small></div>`).join('')}</section>`
  );
}
function screen() {
  switch (page) {
    case 'Projects':
      return projects();
    case 'Permissions':
      return permissions();
    case 'Inbox':
      return inbox();
    case 'Protocol inspector':
      return (
        title(page, 'Signed messages and receipts in the order observed locally.') +
        `<section class="card">${exchanges()}</section>`
      );
    case 'Reservations':
      return (
        title(page, 'Active holds in this land namespace.') +
        `<section class="card">${state.holds.map((h) => `<div class="line"><b>${esc(h.namespace)} / ${esc(h.subject)}</b> · ${esc(h.profile)}<p>${esc(h.start)} → ${esc(h.end)}</p><small>${esc(h.reservation)}</small></div>`).join('') || 'No active holds.'}</section>`
      );
    default:
      return health();
  }
}
async function inspect(item) {
  const { context: c, message: m } = item.packet;
  let proof;
  try {
    proof = await api('inspect', { id: item.id });
  } catch (e) {
    proof = { error: e.message };
  }
  const verb = c.action.replace(/^on_/, '');
  const provider = c.receiver.partyId;
  const req = `${c.sender.partyId} → ${provider}`;
  const method = ['Registration', 'Monitoring', 'Report', 'Verification', 'Attestation'][steps.indexOf(verb)];
  const destination = callbackUrl(c);
  const example = c.correlationId
    ? `provider.respondTo${method}(request, result)\nprovider.respond_to_${method.toLowerCase()}(request, result)`
    : `client.${verb}({ provider: ${JSON.stringify(provider)}, activityId, transactionId, subjects, callbackUri: ${JSON.stringify(c.callbackUri)}, ...input })\nclient.${verb}(target, callback_uri=${JSON.stringify(c.callbackUri)}, **inputs)`;
  modal(`<h2>POST ${esc(requestPath(c))}</h2><p>${esc(req)} · ${esc(c.action)}</p>
 <p>Signed callback URL <code>${esc(destination)}</code></p>
 ${proof.error ? pill(proof.error) : tag(`Proof verified · ${proof.records} prior records`, 'good')}
 <small>${esc(proof.digest)}</small><p>Attempts: ${item.attempts} · ${esc(item.state)} ${esc(item.error)}</p>
 ${item.state === 'queued' ? `<small>Next delivery: ${stamp(item.due)}</small>` : ''}
 <p>Transaction <code>${esc(c.transactionId)}</code></p><p>Message <code>${esc(item.id)}</code></p>${c.correlationId ? `<p>In reply to <code>${esc(c.correlationId)}</code></p>` : ''}
 ${details('Protocol headers (derived)', { 'Content-Type': state.config.mediaType, 'Idempotency-Key': item.id })}
 ${details('Signed envelope', item.packet)}${item.receipt ? details(`${c.correlationId ? 200 : 202} ACK · ${proof.receipt ? 'verified' : 'stored'}`, item.receipt) : '<p>Awaiting receipt</p>'}
 ${
   m.assurance
     ? `<details><summary>Assurance chain · ${esc(m.assurance.mode)}</summary>${chain(
         m.assurance.entries.map((e) => e.record).filter(Boolean),
         m.assurance.entries.map((e) => e.reference.digest),
       )}</details>`
     : ''
 }
 <h3>SDK equivalents · TypeScript / Python</h3><pre>${esc(example)}</pre>`);
}
async function action(op, id) {
  const p = state.projects.find((p) => p.activity.id === id),
    item = state.mail.find((m) => m.id === id);
  if (op === 'new')
    return modal(`<h2>New project</h2><p>Synthetic temperature exercise · one observation per month and parcel.</p>
 <form id="create"><label>Project name<input name="name" maxlength="160" required placeholder="Cauvery field study"></label>
 <label>Parcel aliases · comma separated<input name="subjects" value="parcel-42" required></label>
 <div id="farmers">${select('controller', 'Farmer · parcel-42', filtered('controller'))}</div><div class="fields"><label>Start<input type="date" name="start" required value="2026-01-01"></label><label>End<input type="date" name="end" required value="2026-03-31"></label></div>
 <button>Sign activity & invite farmer</button></form>`);
  if (op === 'chain')
    return modal(
      `<h2>${esc(p.activity.name)}</h2><p>Assurance chain · signed objects</p>${chain(p.records, p.digests)}`,
    );
  if (op === 'trace') return modal(`<h2>Protocol inspector</h2>${exchanges(id)}`);
  if (op === 'inspect') return inspect(item);
  if (op === 'audit')
    return modal(
      `<h2>Local chain verified</h2><p>Retain this checkpoint independently.</p>${json(await api('audit'))}`,
    );
  if (op === 'prepare') {
    const verb = p.next;
    const claim = p.records.find((r) => Array.isArray(r.type));
    const declaration = verb === 'verify' && p.records.at(-1) === claim;
    const previous = state.mail
      .filter((m) => m.packet.context.transactionId === p.activity.periodId && m.packet.context.action === verb)
      .at(-1);
    const providers = filtered(verb).filter((q) => q.partyId !== previous?.packet.context.receiver.partyId);
    const routes = previous
      ? [previous.packet.context.callbackUri]
      : (me.callbackEndpoints?.[`on_${verb}`] ?? [`${me.baseUrl}/on_${verb}`]);
    return modal(`<h2>${labels[p.stage]}</h2><p>${esc(p.activity.name)} · ${p.records.length} upstream records</p>
 <form id="dispatch">${hidden('id', id)}${hidden('action', verb)}${select('provider', roles[verb], providers)}
 <label>Callback URL${previous ? ' · retained for replacement' : ''}<select name="callbackUri" required>${routes.map((url, i) => `<option value="${esc(url)}">${esc(url)}${!i && !previous ? ' · default' : ''}</option>`).join('')}</select></label>
 ${declaration ? `${hidden('claimDigest', p.digests.at(-1))}${json(claim.statement)}<small>${esc(p.digests.at(-1))}</small><label><input type="checkbox" name="declare" value="yes" required> I approve and sign this exact claim for independent verification.</label>` : ''}
 ${details('Review disclosure before sending', p.records)}<div class="actions"><button>Send /${verb}</button></div></form>`);
  }
  if (op === 'refuse')
    return modal(
      `<h2>Decline service</h2><form id="decline">${hidden('id', id)}<label>Reason for the implementor<textarea name="reason" required minlength="3" maxlength="500"></textarea></label><button>Send signed refusal</button></form>`,
    );
  if (op === 'review') {
    const c = item.packet.context,
      v = c.action;
    const explanation = {
      register: 'Check eligibility and controller rights. Approval requires a coordinator reservation.',
      monitor: 'Generate monthly synthetic readings and sign a manifest. Files stay on this device.',
      report: 'Use authorised files to calculate the mean temperature and sign a claim.',
      verify:
        'Retrieve the authorised files and recalculate the claim independently. Approval includes a synthetic-data qualification.',
      attest: 'Endorse only the verified claim and preserve the synthetic-data qualification.',
    };
    return modal(`<h2>${labels[steps.indexOf(v)]}</h2><p>${explanation[v]}</p>
 <form id="approve">${hidden('id', id)}
 ${v === 'monitor' ? '<label>Initial temperature (°C)<input type="number" step=".1" min="-50" max="60" value="24.5" required name="temperature"></label>' : ''}
 ${['register', 'verify', 'attest'].includes(v) ? `<label>Decision<select name="reject"><option value="">${v === 'register' ? 'Accept if eligible' : 'Approve with qualifications'}</option><option value="yes">${v === 'attest' ? 'Decline endorsement' : 'Reject'}</option></select></label>` : ''}
 ${details('Review signed request', item.packet)}<div class="actions"><button>Sign & dispatch /on_${v}</button></div></form>`);
  }
  if (['withdraw', 'revoke'].includes(op))
    return modal(
      `<h2>${op === 'withdraw' ? 'Withdraw participation' : 'Revoke file access'}?</h2><p>This cannot recall previously disclosed data.</p><form id="${op}">${hidden('id', id)}<button class="danger">Confirm</button></form>`,
    );
  if (!['retry', 'invite', 'grant', 'sign', 'consume', 'ask'].includes(op)) return;
  await api(op, { id });
  await refresh();
  notify(
    op === 'ask' ? 'Access requested. Ask the farmer to review each file.' : 'Saved. Refresh to see incoming messages.',
  );
}
document.addEventListener('input', (e) => {
  if (e.target.name !== 'subjects') return;
  const form = e.target.form,
    values = new FormData(form).getAll('controller');
  const aliases = e.target.value.split(',').map((v) => v.trim());
  e.target.setCustomValidity(
    aliases.length > 12 ||
      new Set(aliases).size !== aliases.length ||
      aliases.some((v) => !/^[a-zA-Z0-9_-]{1,48}$/.test(v))
      ? 'Enter 1–12 distinct aliases using letters, numbers, underscores and hyphens.'
      : '',
  );
  $('#farmers').innerHTML = aliases
    .slice(0, 12)
    .map((s) => select('controller', 'Farmer · ' + s, filtered('controller')))
    .join('');
  form.querySelectorAll('select[name=controller]').forEach((el, i) => {
    if (values[i]) el.value = values[i];
  });
});
run(refresh);
