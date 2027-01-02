import { digest } from './index.js';
import { check, requireThat as require } from './network.js';
import { verifyReservation } from './reservations.js';

const roles = {
  Activity: 'implement',
  Participation: 'controller',
  RegistrationResult: 'register',
  EvidenceManifest: 'monitor',
  Claim: 'report',
  DeveloperDeclaration: 'implement',
  VerificationResult: 'verify',
  Attestation: 'attest',
};
const kinds = Object.keys(roles);
const kind = (r) => (Array.isArray(r.type) ? 'Claim' : r.type);
export const reference = (r) => ({ id: r.id, digest: digest(r) });
export function assuranceBundle(records, mode = 'hybrid', omit = []) {
  const entries = records.map((record) => ({
    issuer: record.issuer,
    kind: kind(record),
    reference: reference(record),
    ...(mode === 'referenced' || omit.includes(record.id) ? {} : { record }),
  }));
  return check('AssuranceBundle', { type: 'AssuranceBundle', mode, entries });
}
export function basis(bundle) {
  return digest(bundle.entries.map(({ issuer, kind, reference }) => ({ issuer, kind, reference })));
}
const same = (a, b) => require(a !== undefined && b !== undefined && digest(a) === digest(b), 'DIGEST_MISMATCH');
const valid = (v) => require(v, 'INVALID_CONTEXT');
export function revisionHistory(directory, record, resolve) {
  const history = [],
    ids = new Set();
  let r = record;
  while (r) {
    require(history.length < 32 && !ids.has(r.id), 'CONFLICTING_REVISION');
    ids.add(r.id);
    check('AssuranceRecord', r);
    directory.record(r, record.issuer, roles[kind(record)]);
    valid(
      kind(r) === kind(record) &&
        r.activityId === record.activityId &&
        r.periodId === record.periodId &&
        Math.abs(Date.parse(r.issuedAt) - Date.parse(r.proof.created)) <= 60000,
    );
    const next = history.at(-1);
    if (next) valid(Date.parse(r.issuedAt) <= Date.parse(next.issuedAt));
    history.push(r);
    if (!r.revisionOf) break;
    const ref = { id: r.revisionOf, digest: r.supersedes };
    r = resolve?.({ issuer: r.issuer, kind: kind(r), reference: ref });
    require(r, 'OBJECT_NOT_FOUND');
    same(reference(r), ref);
  }
  return history;
}
// Caller authenticates the outer envelopes first. No network I/O here: adapters
// supply previously fetched, access-controlled records and current statuses.
export function validateChain(directory, request, options = {}, reply) {
  const { context: c, message: m } = check('Envelope', request);
  valid(c.profile === 'assurance-v1' && !c.correlationId);
  const { mode, entries } = m.assurance;
  const stage = ['register', 'monitor', 'report', 'verify', 'attest'].indexOf(c.action);
  const docs = [],
    ids = new Set();
  let prior = 0;
  for (const e of entries) {
    valid(mode === 'hybrid' || (mode === 'embedded') === Boolean(e.record));
    const r = e.record ?? options.resolve?.(e);
    require(r, 'OBJECT_NOT_FOUND');
    same(reference(r), e.reference);
    valid(!ids.has(r.id) && e.kind === kind(r) && r.issuer === e.issuer && r.periodId === c.transactionId);
    ids.add(r.id);
    revisionHistory(directory, r, options.resolve);
    const issued = Date.parse(r.issuedAt);
    // Controllers sign the activity independently, in any order.
    const prerequisite = e.kind === 'Participation' && docs.length ? Date.parse(docs[0].issuedAt) : prior;
    valid(
      Math.abs(issued - Date.parse(r.proof.created)) <= 60000 &&
        issued >= prerequisite - 60000 &&
        issued <= Date.parse(c.timestamp) + 60000,
    );
    prior = Math.max(prior, issued);
    if (e.kind !== 'DeveloperDeclaration') same(r.activityId, c.activityId);
    if (!['Activity', 'Participation', 'DeveloperDeclaration'].includes(e.kind))
      same(r.basis, basis({ entries: entries.slice(0, docs.length) }));
    docs.push(r);
  }
  const a = docs[0];
  valid(
    kind(a) === 'Activity' && a.id === c.activityId && a.issuer === c.sender.partyId && a.scope.start <= a.scope.end,
  );
  same(a.scope.subjects, c.subjects);
  const n = c.subjects.length;
  valid(a.controllers.length === n && docs.length === 1 + n + [0, 1, 2, 4, 5][stage]);
  for (const [i, subject] of c.subjects.entries()) {
    const p = docs[i + 1];
    valid(
      kind(p) === 'Participation' &&
        p.subject === subject &&
        p.issuer === a.controllers[i] &&
        Date.parse(p.expiresAt) > Date.now(),
    );
    same(p.activity, reference(a));
  }
  const tail = docs.slice(n + 1);
  valid(tail.every((r, i) => kind(r) === kinds[i + 2]));
  const [registration, manifest, claim, declaration, verification] = tail;
  const period = { start: a.scope.start, end: a.scope.end };
  if (!stage) same(m.registrations, [{ kind: 'Activity', object: { id: a.id, scope: a.scope } }]);
  if (registration) {
    valid(registration.status === 'accepted' && registration.objectId === a.id);
    if (directory.network.requiresReservation || registration.reservation) {
      const q = registration.reservationRequest;
      valid(
        q?.operation === 'reserve' &&
          q.issuer === registration.issuer &&
          registration.reservation?.decision === 'reserved',
      );
      same(q.scope, a.scope);
      verifyReservation(directory, q, registration.reservation);
    }
    if (stage === 1) {
      same(m.registration, reference(registration));
      same(m.observationRequest.temporal, period);
    }
  }
  if (manifest) {
    same(manifest.registration, reference(registration));
    same(manifest.subjects, c.subjects);
    same(manifest.temporal, period);
    if (stage === 2) same(m.evidence, [reference(manifest)]);
  }
  const producers = manifest && claim ? [a.issuer, manifest.issuer, claim.issuer] : [];
  if (claim) {
    same(claim.evidence, [reference(manifest)]);
    same(claim.subject.ids, c.subjects);
    same(claim.temporal, period);
    valid(declaration.issuer === a.issuer);
    same(declaration.report, reference(claim));
    same(m.claim, reference(claim));
    directory.independent(verification?.issuer ?? c.receiver.partyId, producers);
  }
  if (verification) {
    same(verification.claim, reference(claim));
    same(m.verificationResult, reference(verification));
    valid(
      ['verified', 'verified_with_qualifications'].includes(verification.outcome) &&
        producers.every((p) => verification.independentOf.includes(p)),
    );
    directory.independent(verification.issuer, verification.independentOf);
  }
  if (reply?.message.status === 'completed') {
    const r = reply.message;
    const output = r.registrationResults?.[0] ?? r.evidenceManifest ?? r.claim ?? r.verificationResult ?? r.attestation;
    const issued = Date.parse(output.issuedAt);
    valid(
      output.periodId === c.transactionId &&
        !ids.has(output.id) &&
        issued >= Math.max(prior, Date.parse(c.timestamp)) - 60000 &&
        issued <= Date.parse(reply.context.timestamp) + 60000,
    );
    same(output.basis, basis(m.assurance));
    revisionHistory(directory, output, options.resolve);
    if (stage === 2) same(output.temporal, period);
    if (stage === 3) valid(producers.every((p) => output.independentOf.includes(p)));
    if (stage === 4 && verification.outcome === 'verified_with_qualifications') valid(output.decision !== 'endorsed');
  }
  if (options.requireActive)
    for (const r of docs) {
      const status = options.status?.(r);
      require(status, 'OBJECT_NOT_FOUND');
      directory.record(check('Status', status), r.issuer, roles[kind(r)]);
      const now = Date.now();
      require(!status.supersededBy && (!status.revokedAt || Date.parse(status.revokedAt) > now), 'RESOURCE_WITHDRAWN');
      require(status.status === 'active' &&
        status.objectId === r.id &&
        status.objectType === kind(r) &&
        Date.parse(status.effectiveFrom) <= now &&
        (!status.effectiveUntil || Date.parse(status.effectiveUntil) > now) &&
        Math.abs(now - Date.parse(status.proof.created)) <= 60000, 'RESOURCE_WITHDRAWN');
    }
  return docs;
}
