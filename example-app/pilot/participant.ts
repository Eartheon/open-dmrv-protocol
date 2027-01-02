import { createServer } from 'node:http';
import { mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { digest, hash, keypair, signObject, verifyObject } from '../server/crypto.ts';
import { conflicts, monitoring, requireClosed, reviewRows, todayIST } from './lifecycle.ts';
import { decisionFields, defaultPolicy, evaluateRegistration, narrow, rules, scope, resultNames } from './registration.ts';
import { draft, supportingFiles } from './evidence.ts';
import { batch, origin, providers, statement, verifySource, verifySources } from './providers.ts';
import { simulatedPlan, simulation } from './simulator.ts';
import { responses, reviewActions } from './corrections.ts';
import { developer, makePlan, validatePlan, latest, parties, programmes, port, next, who, type Period } from './network.ts';
import { check, assess, sceneIndex } from './profiles.ts';
import { uid, now, declaration, fileHash, issue, ref, reproduce, snapshot, capture, root, type Sign } from './assurance.ts';
import type { Doc } from '../lib/model.ts';
import { validate as schemaCheck, validateEnvelope, version, mediaType, ProtocolError, assertReply, canonicalize } from '@open-dmrv/sdk';
import { requestFields, resolver } from './binding.ts';
import errors from '../../protocol/v0.1.0/errors.json' with { type: 'json' };

const id = who(process.argv[2]).id,
    base = Number(process.env.PILOT_PORT || 3420);
const home = resolve(process.env.PILOT_HOME || 'runtime/pilot'),
    dir = resolve(home, id);
const url = (actor: string) => `http://127.0.0.1:${port(actor, base)}`;
mkdirSync(dir, { recursive: true });
const db = new DatabaseSync(resolve(dir, 'workspace.sqlite'));
db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS journal (seq INTEGER PRIMARY KEY, period TEXT, body TEXT NOT NULL);`);
const get = (key: string): any => {
    const row = db.prepare('SELECT body FROM state WHERE key=?').get(key);
    return row ? JSON.parse(String(row.body)) : null;
};
const put = (key: string, value: unknown) => db.prepare('INSERT OR REPLACE INTO state VALUES(?,?)').run(key, JSON.stringify(value));
const scan = (prefix: string): Doc[] =>
    db
        .prepare('SELECT body FROM state WHERE key LIKE ? ORDER BY rowid DESC')
        .all(prefix + '%')
        .map((r) => JSON.parse(String(r.body)));
function log(period: string, event: Doc) {
    db.prepare('INSERT INTO journal(period,body) VALUES(?,?)').run(period, JSON.stringify({ at: now(), ...event }));
}
function commit<T>(work: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
        const result = work();
        db.exec('COMMIT');
        return result;
    } catch (e) {
        db.exec('ROLLBACK');
        throw e;
    }
}
const file = resolve(dir, 'identity.json');
if (!existsSync(file)) {
    check(!get('identity'), 'Restore the missing signing key for this workspace.');
    writeFileSync(file, JSON.stringify(keypair()), { flag: 'wx', mode: 0o600 });
}
const keys = JSON.parse(readFileSync(file, 'utf8'));
check(!get('identity') || get('identity') === keys.publicKey, 'Signing identity does not match this database.');
put('identity', keys.publicKey);
const pubPath = (actor: string) => resolve(home, `${who(actor).id}.pub`);
if (!existsSync(pubPath(id))) writeFileSync(pubPath(id), keys.publicKey, { flag: 'wx' });
check(readFileSync(pubPath(id), 'utf8') === keys.publicKey, 'Directory key mismatch.');
const sign: Sign = (doc, purpose, challenge) => signObject(doc, keys.privateKey, `urn:pilot:${id}#1`, purpose, challenge);
const directory = resolver(id, url(id), sign, get, put);
function currentPolicy(): Doc {
    const initial = defaultPolicy(id);
    if (!get('policy')) publishPolicy(initial, 0, 'Initial fictional programme rules');
    return get('policy');
}
function publishPolicy(input: Doc, previous: number, reason: string, reviewArea?: number) {
    const config = rules(id, input);
    return commit(() => {
        const prior = get('policy');
        check((prior?.revision ?? 0) === previous, 'Policy changed. Refresh before publishing.');
        const threshold = reviewArea ?? get('local-review:' + previous)?.reviewArea ?? (id === 'bharat' ? 50 : 100);
        check(Number.isFinite(threshold) && threshold > 0 && threshold <= 100000, 'Set a positive internal review area up to 100,000 ha.');
        check(typeof reason === 'string' && reason.trim().length >= 3 && reason.length <= 500, 'Explain the policy change.');
        const revision = previous + 1;
        const policy = sign({
            id: uid(),
            issuer: id,
            type: 'RegistryPolicy',
            version: `${id}.${revision}`,
            revision,
            issuedAt: now(),
            rules: config,
            reason: reason.trim(),
            previous: prior ? ref(prior) : null,
        });
        put('policy', policy);
        put('policy-version:' + revision, policy);
        put('local-review:' + revision, sign({ type: 'InternalReviewRule', issuer: id, policy: ref(policy), reviewArea: threshold, issuedAt: now() }));
        return policy;
    });
}
function internalReview(plan: Doc, policy: Doc) {
    const rule = get('local-review:' + policy.revision);
    const area = plan.sites.reduce((n: number, s: Doc) => n + s.hectares, 0);
    return rule && area >= rule.reviewArea
        ? `Area meets the internal review threshold of ${rule.reviewArea} ha. Review the land records before deciding.`
        : null;
}
async function policyFor(registry: string) {
    const policy = registry === id ? currentPolicy() : await post(registry, '/registration/policy', {});
    verify(policy, registry);
    check(policy.type === 'RegistryPolicy' && policy.issuer === registry, 'Wrong registry policy.');
    return policy;
}
function verify(doc: Doc, actor: string, purpose = 'assertionMethod', challenge?: string) {
    check(
        doc?.proof?.verificationMethod === `urn:pilot:${who(actor).id}#1` &&
            doc.proof.domain === 'sandbox.open-dmrv.local' &&
            doc.proof.proofPurpose === purpose &&
            (!challenge || doc.proof.challenge === challenge) &&
            verifyObject(doc, readFileSync(pubPath(actor), 'utf8')),
        `INVALID_SIGNATURE · ${actor}`
    );
}
function validateRecord(run: Period, doc: Doc) {
    const { action, target } = next(run);
    const prior = run.records.findLast((r) => r.issuer === target && r.action === action);
    const report = latest(run, 'report'),
        manifest = latest(run, 'monitor'),
        verification = latest(run, 'verify');
    const same = (a: unknown, b: unknown) => digest(a) === digest(b);
    check(
        doc.action === action && doc.issuer === target && doc.periodId === run.id && doc.activityId === run.projectId && doc.planDigest === digest(run.plan),
        'Unexpected issuer, action or plan.'
    );
    verify(doc, target);
    if (run.plan.evidenceProfile && ['monitor', 'report', 'verify', 'attest'].includes(action)) {
        const source = doc.evidenceOrigin;
        check(
            source?.type === 'synthetic' &&
                source.generatorVersion === '2.0.0' &&
                source.provider === 'open-dmrv-simulator' &&
                source.satelliteInput === run.plan.provider &&
                Date.parse(source.generatedAt) <= Date.parse(doc.issuedAt),
            'Invalid synthetic evidence provenance.'
        );
        if (action === 'monitor') verifySources(run, doc, verify);
        else check(same(source, manifest!.evidenceOrigin), 'Evidence origin changed.');
        if (['monitor', 'report'].includes(action)) {
            const answers = Object.fromEntries(doc.responses.map((r: Doc) => [r.findingId, r.response]));
            check(same(doc.responses, responses(run, action, { responses: answers })), 'Incorrect corrective response.');
        }
        if (action === 'verify') {
            const resolutions = Object.fromEntries(doc.actions.filter((f: Doc) => f.responseRevision).map((f: Doc) => [f.id, f.status]));
            const newFindings = doc.actions.filter((f: Doc) => !f.responseRevision);
            check(same(doc.actions, reviewActions(run, { ...doc, newFindings, resolutions }, doc.issuedAt)), 'Incorrect finding history.');
        }
    }
    if (run.plan.clock && ['monitor', 'report', 'verify', 'attest'].includes(action)) {
        check(Date.parse(doc.issuedAt) <= Date.now() + 60000, 'Invalid future signing date.');
        const closed = requireClosed(run.plan, doc.closure?.asOf, Date.parse(doc.issuedAt));
        check(same(doc.closure, closed), 'Invalid monitoring closure.');
    }
    check(doc.version === (prior?.version ?? 0) + 1 && (!prior || (doc.revisionOf === prior.id && doc.supersedes === digest(prior))), 'CONFLICTING_REVISION');
    if (action === 'consent')
        check(
            (!run.plan.evidenceProfile || ['granted', 'declined'].includes(doc.decision)) &&
                same(
                    doc.subjects,
                    run.plan.sites.filter((s: Doc) => s.controller === target).map((s: Doc) => s.id)
                ) &&
                doc.start === run.plan.start &&
                doc.end === run.plan.end,
            'Invalid permission scope.'
        );
    if (action === 'register') {
        check(
            doc.objectId === run.projectId && same(doc.participants, run.plan.roles) && same(doc.authorisations, run.records.map(ref)),
            'Invalid registration.'
        );
        if (doc.decision) {
            schemaCheck('RegistryDecision', doc);
            const { policy, matches, checkedOn } = doc.assessment;
            verify(policy, target);
            check(policy.issuer === target && policy.type === 'RegistryPolicy', 'Wrong policy issuer.');
            const fields = decisionFields(run.plan, evaluateRegistration(run.plan, policy, matches, checkedOn), doc);
            for (const [key, value] of Object.entries(fields)) check(same(doc[key], value), 'Invalid registration decision.');
        } else check(doc.status === 'accepted' && !run.plan.application, 'Missing signed registry decision.');
    }
    if (action === 'monitor') {
        if (run.plan.evidenceProfile) {
            for (const [i, entry] of doc.entries.entries()) {
                const { entryHash, ...data } = entry;
                check(
                    data.sequence === i + 1 && data.previousHash === (doc.entries[i - 1]?.entryHash ?? null) && entryHash === digest(data),
                    'Invalid evidence hash chain.'
                );
            }
        }
        check(
            doc.asset.custodian === target &&
                (!run.plan.clock ||
                    (same(doc.asset, doc.assets[0]) &&
                        doc.assets.length === doc.support.length + 1 &&
                        doc.support.every(
                            (s: Doc, i: number) =>
                                s.assetId === doc.assets[i + 1].id && s.digest === doc.assets[i + 1].digest && doc.assets[i + 1].custodian === target
                        ))) &&
                same(doc.registration, ref(latest(run, 'register')!)) &&
                same(doc.scenes, sceneIndex(simulatedPlan(run.plan, doc.evidenceOrigin), doc.scenes)) &&
                root(doc.entries.map((e: Doc) => e.entryHash)) === doc.root,
            'Invalid manifest.'
        );
    }
    if (action === 'report') {
        check(
            doc.claims.length === run.plan.profiles.length &&
                doc.qc.evidenceRoot === manifest!.root &&
                !doc.qc.result.blocking &&
                same(doc.previousPeriod, run.previous),
            'Incomplete or stale report.'
        );
        for (const [i, claim] of doc.claims.entries()) {
            verify(claim, target);
            check(
                claim.issuer === target &&
                    (!run.plan.evidenceProfile || same(claim.evidenceOrigin, doc.evidenceOrigin)) &&
                    claim.periodId === run.id &&
                    claim.planDigest === doc.planDigest &&
                    claim.version === doc.version &&
                    claim.activityId === run.projectId &&
                    claim.profile === run.plan.profiles[i] &&
                    same(claim.evidence, [ref(manifest!)]) &&
                    same(
                        claim.subject.ids,
                        run.plan.sites.map((s: Doc) => s.id)
                    ) &&
                    claim.temporal.start === run.plan.start &&
                    claim.temporal.end === run.plan.end,
                'Wrong claim scope.'
            );
        }
    }
    if (action === 'verify') {
        verify(doc.developerSignature, developer);
        check(
            doc.developerSignature.periodId === run.id &&
                doc.developerSignature.issuer === developer &&
                same(doc.developerSignature.report, ref(report!)) &&
                same(doc.report, ref(report!)),
            'Wrong report version.'
        );
        const approved = doc.outcome === 'verified_with_qualifications';
        if (run.plan.clock) {
            const map = (field: string) => Object.fromEntries(doc.claimDecisions.map((d: Doc) => [d.code, d[field]]));
            check(
                same(
                    doc.claimDecisions,
                    reviewRows(report!, {
                        outcome: doc.outcome,
                        comment: doc.comment,
                        decisions: map('decision'),
                        findings: map('reason'),
                        verified: map('verified'),
                    })
                ),
                'Inconsistent claim decisions.'
            );
        }
        check(
            approved || doc.outcome === 'rejected' || (doc.outcome === 'changes_requested' && ['report', 'monitor'].includes(doc.repeat)),
            'Invalid verification outcome.'
        );
        check(
            doc.assessments.length === report!.claims.length &&
                report!.claims.every((claim: Doc, i: number) => {
                    const a = doc.assessments[i],
                        r = claim.statement.object;
                    return (
                        same(a.claim, ref(claim)) &&
                        a.code === r.code &&
                        a.unit === r.unit &&
                        (run.plan.clock
                            ? a.verified === doc.claimDecisions[i].verified
                            : approved
                              ? Number.isFinite(a.verified) && a.verified >= 0 && a.verified <= Math.min(r.net, r.claimed)
                              : a.verified === null)
                    );
                }),
            'Invalid claim assessment.'
        );
    }
    if (action === 'attest') {
        const accepted = verification!.assessments.filter((x: Doc) => x.verified !== null);
        check(
            same(doc.report, ref(report!)) &&
                accepted.length > 0 &&
                same(
                    doc.claims,
                    accepted.map((x: Doc) => x.claim)
                ) &&
                same(doc.verificationResult, ref(verification!)) &&
                verification!.outcome === 'verified_with_qualifications' &&
                same(doc.quantities, accepted) &&
                doc.qualifications === verification!.comment &&
                same(doc.manifest, ref(manifest!)) &&
                doc.entriesFrozen === manifest!.entries.length &&
                doc.evidenceRoot === manifest!.root,
            'Stale attestation.'
        );
    }
}
function validate(run: Period) {
    check(digest(validatePlan(run.plan)) === digest(run.plan), 'Plan does not match the registered profile.');
    const prefix: Period = { ...run, records: [] };
    for (const r of run.records) {
        validateRecord(prefix, r);
        prefix.records.push(r);
    }
}
async function post(actor: string, path: string, body: Doc) {
    const res = await fetch(url(actor) + path, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type': body.context ? mediaType : 'application/json', ...(body.context ? { 'Idempotency-Key': body.context.messageId } : {}) },
        body: canonicalize(body),
    });
    const reply = await res.json();
    if (!res.ok && reply.error?.code) throw new ProtocolError(reply.error.code, reply.error.message, reply.error.pointer);
    check(res.ok, reply.error || `Participant ${actor} returned ${res.status}`);
    if (body.context) {
        check(res.status === (body.context.correlationId ? 200 : 202), 'Unexpected delivery status.');
        schemaCheck('Ack', reply);
    }
    return reply;
}
const period = (key: string): Period => {
    const run = get('period:' + key);
    check(run, 'Period not available in this workspace.');
    return run;
};
async function resolveStatus(att: Doc) {
    try {
        const res = await fetch(`${url(att.issuer)}/status/${encodeURIComponent(att.id)}`, { redirect: 'error', signal: AbortSignal.timeout(4000) });
        if (!res.ok) return null;
        const status = schemaCheck('Status', await res.json());
        verify(status, att.issuer);
        check(status.issuer === att.issuer && status.objectType === att.type && status.objectId === att.id, 'Status for another object.');
        return status;
    } catch {
        // Keep historical records readable when the issuer is unreachable.
        return null;
    }
}
const ledger = (run: Period) => ({
    id: run.id,
    name: run.plan.name,
    projectId: run.projectId,
    start: run.plan.start,
    end: run.plan.end,
    profiles: run.plan.profiles,
    registry: run.plan.roles.register,
    clock: run.plan.clock,
    step: get('replacement:' + run.id) ? { action: 'superseded', target: developer } : next(run),
    application: run.plan.application,
    decision: latest(run, 'register')?.decision ?? get('review:' + run.id)?.decision,
    pending: get('pending:' + run.id)?.context.messageId ?? null,
});
function reservedScope(run: Period): Doc[] {
    if (get('replacement:' + run.id) || ['withdrawn', 'declined', 'rejected'].includes(next(run).action)) return [];
    const registration = latest(run, 'register');
    if (registration) return registration.approvedScope ?? (registration.status === 'accepted' ? scope(run.plan) : []);
    return get('hold:' + run.id)?.cells ?? [];
}
function overlaps(run: Pick<Period, 'id' | 'plan'>) {
    const others = scan('period:').flatMap((p) => {
        if (p.id === run.id) return [];
        const cells = reservedScope(p as Period);
        return cells.length ? [{ ...p, plan: narrow(p.plan, cells) }] : [];
    });
    return conflicts(run.plan, others);
}
function holdScope(body: Doc) {
    check(id === developer, 'ACCESS_DENIED');
    const run = period(body.periodId),
        pending = get('pending:' + run.id);
    verify(body, run.plan.roles.register, 'authentication', body.requestId);
    check(
        pending?.context.messageId === body.requestId && pending.context.action === 'register' && body.planDigest === digest(run.plan),
        'Application is no longer pending.'
    );
    const plan = narrow(run.plan, body.cells);
    return commit(() => {
        const lock = get('hold:' + run.id);
        // A conditional offer transferred to a new application can be narrowed again.
        check(!lock?.requestId || digest(lock.cells) === digest(body.cells), 'Another decision has reserved a different scope.');
        check(!overlaps({ ...run, plan }).length, 'Overlapping registration reserved during review. Refresh and reassess.');
        put('hold:' + run.id, body);
        return sign({ requestDigest: digest(body), reserved: true });
    });
}
// Registrars compare with their own signed enrolments. Only the registrar
// asks the original coordinator whether a matching period has reserved scope.
async function registryCheck(body: Doc) {
    const { requester, nonce, periodId, plan } = body;
    check(
        Object.hasOwn(programmes, id) && [developer, plan.roles.register].includes(requester) && typeof nonce === 'string' && body.registry === id,
        'ACCESS_DENIED'
    );
    verify(body, requester, 'authentication', nonce);
    check(digest(validatePlan(plan)) === digest(plan), 'Invalid scope.');
    const matches: Doc[] = [];
    for (const packet of scan('in:')) {
        if (packet.context.action !== 'register' || packet.context.transactionId === periodId || !get('out:' + packet.context.messageId)) continue;
        const other = packet.message.period;
        const intersection = conflicts(plan, [other]);
        if (!intersection.length) continue;
        const state = await permissionState(other.id);
        if (state.reservedScope.length) matches.push(...conflicts(plan, [{ ...other, plan: narrow(other.plan, state.reservedScope) }]));
    }
    const receipt = sign({ registry: id, nonce, periodId, requestDigest: digest(body), matches, checkedAt: now() });
    log(periodId, { overlap: receipt });
    return receipt;
}
async function checkRegistries(run: Period) {
    const receipts = await Promise.all(
        Object.keys(programmes).map(async (registry) => {
            const nonce = uid();
            const body = sign({ registry, nonce, requester: id, periodId: run.id, plan: run.plan }, 'authentication', nonce);
            const receipt = await post(registry, '/overlap/check', body);
            verify(receipt, registry);
            check(
                receipt.registry === registry && receipt.requestDigest === digest(body) && receipt.nonce === nonce && Array.isArray(receipt.matches),
                'Invalid overlap response.'
            );
            return receipt;
        })
    );
    for (const overlap of receipts) log(run.id, { overlap });
    return receipts.flatMap((r) => r.matches);
}
async function eligibility(run: Period, remote = false) {
    const policy = await policyFor(run.plan.roles.register);
    const checks = remote ? await checkRegistries(run) : [];
    const local = id === developer ? overlaps(run) : (await permissionState(run.id)).matches;
    const matches = [...new Map([...checks, ...local].map((m) => [m.periodId, m])).values()];
    return evaluateRegistration(run.plan, policy, matches, todayIST());
}
async function checkEnrolment(run: Period) {
    const reg = latest(run, 'register');
    check(reg?.status === 'accepted' && (!reg.decision || reg.decision === 'accepted'), 'Registration approval required.');
    if (reg.decision || run.plan.clock) {
        const state = await resolveStatus(reg);
        check(state?.status === 'active', 'Registration is inactive or its status cannot be verified.');
        if (reg.decision) check(digest(reg.approvedScope) === digest(scope(run.plan)), 'Registration does not cover this scope.');
    }
    if (id === developer) {
        const matches = await checkRegistries(run);
        check(!matches.length && !overlaps(run).length, 'Overlapping registration. Reconcile the conflicting scope before continuing.');
    } else check(!(await permissionState(run.id)).matches.length, 'Overlapping registration. Refresh and reassess.');
}
function create(input: Doc) {
    check(id === developer, 'Only the developer may open a period.');
    const edit: Period | null = input.revise ? period(input.revise) : null;
    check(!edit || !input.previous, 'Choose a revision or a later period.');
    const prior: Period | null = input.previous ? period(input.previous) : null;
    const decision = edit && latest(edit, 'register');
    if (edit) {
        check(
            !get('replacement:' + edit.id) &&
                !get('pending:' + edit.id) &&
                (!decision || decision.status !== 'accepted') &&
                !['declined', 'withdrawn'].includes(next(edit).action),
            'This application cannot be revised.'
        );
        check(
            !decision || (typeof input.revisionReason === 'string' && input.revisionReason.trim().length >= 3 && input.revisionReason.length <= 500),
            'Explain the resubmission or review request.'
        );
        if (decision?.decision === 'rejected')
            check(input.appeal === true && input.register === edit.plan.roles.register, 'Request reconsideration from the deciding registry.');
    }
    const application = edit
        ? {
              revision: (edit.plan.application?.revision ?? 1) + 1,
              previous: { id: edit.id, digest: digest(edit) },
              reason: input.revisionReason?.trim() || 'Edited draft',
              decision: decision ? ref(decision) : null,
              appeal: decision?.decision === 'rejected',
              confirmed: decision?.decision === 'partially_accepted' && input.confirmScope === true,
          }
        : { revision: 1 };
    const plan = makePlan(
        prior
            ? {
                  ...prior.plan,
                  ...prior.plan.roles,
                  sites: prior.plan.sites.map((s: Doc) => s.id),
                  start: input.start,
                  end: input.end,
                  cropCycles: input.cropCycles ?? [],
              }
            : input,
        edit?.plan.forward?.filter((f: Doc) => input.profiles.includes(f.profile)) ??
            prior?.records.flatMap((d) => (d.actions ?? []).filter((f: Doc) => f.status === 'forward').map((f: Doc) => ({ ...f, review: ref(d) }))),
        application
    );
    if (prior) {
        check(next(prior).action === 'complete' && plan.start > prior.plan.end, 'Finish attestation and choose later dates.');
        check(
            !scan('period:').some((p) => p.projectId === prior.projectId && p.plan.start > prior.plan.start && !get('replacement:' + p.id)),
            'Continue from the most recent period.'
        );
    }
    if (edit) {
        if (edit.previous) {
            const earlier = scan('period:').find((p) => p.records.some((r: Doc) => r.id === edit.previous!.id));
            check(earlier && plan.start > earlier.plan.end, 'Keep the new period after the previous attested period.');
        }
        if (application.confirmed) {
            check(
                decision &&
                    digest(scope(plan)) === digest(decision.approvedScope) &&
                    plan.start === edit.plan.start &&
                    plan.end === edit.plan.end &&
                    plan.roles.register === edit.plan.roles.register,
                'Confirm the exact offered scope.'
            );
        }
    }
    const run: Period = {
        id: uid(),
        projectId: edit?.projectId ?? prior?.projectId ?? uid(),
        previous: edit?.previous ?? (prior ? ref(latest(prior, 'report')!) : null),
        createdAt: now(),
        plan,
        records: [],
    };
    commit(() => {
        put('period:' + run.id, run);
        if (edit) put('replacement:' + edit.id, run.id);
        if (application.confirmed) put('hold:' + run.id, { cells: scope(plan) });
    });
    return ledger(run);
}
const protocolFor = (action: string) => (['consent', 'on_consent'].includes(action) ? 'org.open-dmrv.sandbox.land-permission' : 'org.open-dmrv');
function envelope(action: string, receiver: string, run: Period, message: Doc, correlationId?: string) {
    const messageId = uid();
    const role = action.replace(/^on_/, '');
    const context = {
        protocol: protocolFor(action),
        version,
        profile: role === 'register' ? 'oncm-registration' : 'oncm-pilot',
        domain: 'carbon:pilot',
        action,
        messageId,
        transactionId: run.id,
        timestamp: now(),
        activityId: run.projectId,
        subjects: run.plan.sites.map((s: Doc) => s.id),
        sender: { partyId: id, agentId: id + '-api', role: correlationId ? role : 'implement' },
        receiver: { partyId: receiver, agentId: receiver + '-api', role: correlationId ? 'implement' : role },
        ...(correlationId ? { correlationId } : { callbackUri: url(id) + '/on_' + action }),
    };
    const packet = sign({ context, message }, 'authentication', messageId);
    if (role !== 'consent') validateEnvelope(packet);
    return packet;
}
function accept(path: string, packet: Doc, header?: string) {
    if (!['/consent', '/on_consent'].includes(path)) {
        validateEnvelope(packet);
        if (packet.context.profile !== (['/register', '/on_register'].includes(path) ? 'oncm-registration' : 'oncm-pilot'))
            throw new ProtocolError('PROFILE_NOT_SUPPORTED', 'Choose the advertised pilot profile for this action.');
    }
    const c = packet.context,
        from = c.sender.partyId;
    check(
        path === '/' + c.action &&
            c.protocol === protocolFor(c.action) &&
            c.version === version &&
            c.receiver.partyId === id &&
            header === c.messageId &&
            c.domain === 'carbon:pilot' &&
            c.sender.agentId === from + '-api' &&
            c.receiver.agentId === id + '-api' &&
            typeof c.messageId === 'string' &&
            c.messageId.startsWith('urn:uuid:') &&
            Date.parse(c.timestamp) <= Date.now() + 60000,
        'INVALID_CONTEXT'
    );
    verify(packet, from, 'authentication', c.messageId);
    const key = 'receipt:' + c.messageId,
        old = get(key);
    if (old) {
        check(old.digest === digest(packet), 'CONFLICTING_MESSAGE');
        return old.ack;
    }
    const pid = c.transactionId,
        callback = c.action.startsWith('on_');
    const role = c.action.replace(/^on_/, '');
    check(
        Object.hasOwn(outputKeys, role) && c.sender.role === (callback ? role : 'implement') && c.receiver.role === (callback ? 'implement' : role),
        'UNAUTHORISED_ROLE'
    );
    const scope = callback ? period(pid) : packet.message.period;
    check(c.activityId === scope.projectId && digest(c.subjects) === digest(scope.plan.sites.map((s: Doc) => s.id)), 'Invalid subject or activity.');
    const ack = sign({ ack: { status: 'ACK' }, messageId: c.messageId, digest: digest(packet), receivedAt: now(), receiver: id });
    return commit(() => {
        if (!callback) {
            const run = scope;
            check(from === developer && run.id === pid, 'INVALID_CONTEXT');
            check(c.callbackUri === url(developer) + '/on_' + c.action, 'CALLBACK_URI_INVALID');
            validate(run);
            for (const [field, value] of Object.entries(requestFields(c.action, run)))
                check(digest(packet.message[field]) === digest(value), 'Request differs from period snapshot.');
            check(next(run).target === id && next(run).action === c.action, 'UNAUTHORISED_ROLE');
            if (c.action === 'verify') {
                const d = packet.message.declaration;
                verify(d, developer);
                check(d.report.digest === digest(latest(run, 'report')), 'Declaration is for another version.');
            }
            put('in:' + c.messageId, packet);
        } else {
            check(id === developer, 'Unknown callback receiver.');
            const pending = get('pending:' + pid),
                run = scope;
            check(
                pending &&
                    pending.context.messageId === c.correlationId &&
                    c.action === 'on_' + pending.context.action &&
                    from === pending.context.receiver.partyId,
                'UNEXPECTED_CALLBACK'
            );
            if (pending.context.action !== 'consent') assertReply(pending, validateEnvelope(packet));
            if (packet.message.status === 'failed') {
                put('failed:' + pid, packet.message.error);
                put('pending:' + pid, null);
            } else {
                const result = packet.message[outputKeys[pending.context.action]];
                const doc = pending.context.action === 'register' ? result[0] : result;
                if (pending.context.action === 'register') check(result.length === 1 && doc.objectId === run.projectId, 'Wrong registration result.');
                if (pending.context.action === 'monitor') check(digest(doc.assets[0]) === digest(doc.asset), 'Asset reference mismatch.');
                validateRecord(run, doc);
                if (doc.action === 'register' && doc.decision === 'under_review') {
                    check(!get('review:' + pid), 'Review notice already issued.');
                    put('review:' + pid, doc);
                } else {
                    if (doc.action === 'register') {
                        const held = get('hold:' + pid);
                        check(
                            doc.decision &&
                                (!doc.approvedScope.length ||
                                    (held?.requestId === pending.context.messageId && digest(held.cells) === digest(doc.approvedScope))),
                            'No matching reservation.'
                        );
                        put('hold:' + pid, null);
                    }
                    run.records.push(doc);
                    put('period:' + run.id, run);
                    put('pending:' + pid, null);
                }
            }
        }
        put(key, { digest: digest(packet), ack });
        log(pid, { direction: 'received', packet, ack, status: callback ? 200 : 202 });
        return ack;
    });
}
const outputKeys: Record<string, string> = {
    consent: 'authorisation',
    register: 'registrationResults',
    monitor: 'evidenceManifest',
    report: 'periodReport',
    verify: 'verificationResult',
    attest: 'attestation',
};
async function send(packet: Doc) {
    const c = packet.context,
        target = c.receiver.partyId;
    const ack = await post(target, '/' + c.action, packet);
    verify(ack, target);
    check(ack.ack.status === 'ACK' && ack.digest === digest(packet) && ack.messageId === c.messageId && ack.receiver === target, 'ACK mismatch.');
    commit(() => {
        if (!get('sent:' + c.messageId)) {
            put('sent:' + c.messageId, true);
            log(c.transactionId, { direction: 'sent', packet, ack, status: c.correlationId ? 200 : 202 });
        }
    });
    return ack;
}
async function request(input: Doc) {
    check(id === developer, 'Only the coordinator can request work.');
    const run = period(input.id);
    const { action, target } = next(run);
    check(
        action === input.action && run.records.length === input.cursor && !get('replacement:' + run.id) && Object.hasOwn(outputKeys, action),
        'Refresh this period before continuing.'
    );
    const previous = get('pending:' + run.id);
    const legacy = action === 'register' && previous?.context.profile === 'oncm-pilot';
    if (legacy) check(input.renew === true, 'Reissue this application with the registration decision profile.');
    if ((!previous || legacy) && ['register', 'consent'].includes(action)) {
        const screen = await eligibility(run, action === 'register');
        check(!screen.findings.length || input.requestReview === true, 'Eligibility findings: revise the application or explicitly request registry review.');
    }
    if (['monitor', 'report', 'verify', 'attest'].includes(action)) await checkEnrolment(run);
    check(!get('replacement:' + run.id) && digest(period(run.id)) === digest(run), 'Refresh this period before continuing.');
    let packet = get('pending:' + run.id);
    if (legacy && packet?.context.messageId === previous.context.messageId) packet = null;
    if (!packet) {
        if (action === 'verify') check(input.confirm === true, 'Confirm the developer declaration.');
        packet = envelope(action, target, run, {
            ...requestFields(action, run),
            period: run,
            ...(action === 'verify' ? { declaration: declaration(run, sign) } : {}),
        });
        commit(() => {
            if (legacy) log(run.id, { replacedRequest: previous });
            put('pending:' + run.id, packet);
            put('failed:' + run.id, null);
        });
    }
    return send(packet);
}
// Land permission is a separate sandbox agreement, outside the five core verbs.
async function permissionState(periodId: string) {
    const nonce = uid();
    const receipt = await post(developer, '/permissions/check', sign({ periodId, requester: id, nonce }, 'authentication', nonce));
    verify(receipt, developer);
    check(receipt.nonce === nonce && receipt.periodId === periodId, 'Wrong permission receipt.');
    return receipt;
}
async function permission(periodId: string) {
    const receipt = await permissionState(periodId);
    check(receipt.allowed, 'Participation ended. Evidence access and further responses are blocked.');
    return receipt;
}
async function withdraw(periodId: string) {
    const packet = scan('in:').find((p) => p.context.transactionId === periodId && p.context.action === 'consent');
    const grant = packet && get('out:' + packet.context.messageId)?.message.authorisation;
    check(grant?.issuer === id && grant.decision === 'granted', 'Only the consenting farmer can withdraw this permission.');
    const key = 'withdraw:' + periodId;
    const notice =
        get(key) ??
        sign({
            id: uid(),
            issuer: id,
            issuedAt: now(),
            type: 'ParticipationWithdrawal',
            action: 'consent',
            periodId,
            activityId: grant.activityId,
            decision: 'withdrawn',
            subjects: grant.subjects,
            authorisation: ref(grant),
        });
    put(key, notice);
    const receipt = await post(developer, '/permissions/withdraw', notice);
    verify(receipt, developer);
    check(receipt.digest === digest(notice), 'Withdrawal receipt mismatch.');
    if (!get('withdrawn:' + periodId))
        commit(() => {
            put('withdrawn:' + periodId, notice);
            log(periodId, { notice, receipt });
        });
    return receipt;
}
function permissions(path: string, body: Doc) {
    check(id === developer, 'ACCESS_DENIED');
    const run = period(body.periodId);
    if (path === '/permissions/check') {
        verify(body, body.requester, 'authentication', body.nonce);
        check(
            [...Object.values(run.plan.roles), ...run.plan.sites.map((s: Doc) => s.controller), ...providers.map((p) => p.issuer)].includes(body.requester),
            'ACCESS_DENIED'
        );
        const action = next(run).action;
        const pending = get('pending:' + run.id)?.context;
        return sign({
            nonce: body.nonce,
            periodId: run.id,
            allowed: !get('replacement:' + run.id) && !['withdrawn', 'declined'].includes(action),
            pending: pending?.messageId ?? null,
            action,
            reservedScope: reservedScope(run),
            matches: [...Object.keys(programmes), ...Object.values(run.plan.roles)].includes(body.requester) ? overlaps(run) : [],
        });
    }
    verify(body, body.issuer);
    const existing = get('withdrawal:' + run.id);
    if (existing?.digest === digest(body)) return existing;
    const grant = run.records.find((r) => r.action === 'consent' && r.issuer === body.issuer && r.decision === 'granted');
    check(
        grant &&
            body.type === 'ParticipationWithdrawal' &&
            body.decision === 'withdrawn' &&
            body.action === 'consent' &&
            body.activityId === run.projectId &&
            digest(body.authorisation) === digest(ref(grant)) &&
            digest(body.subjects) === digest(grant.subjects),
        'ACCESS_DENIED'
    );
    check(
        !get('replacement:' + run.id) && !['complete', 'rejected', 'withdrawn', 'declined', 'registration_rejected'].includes(next(run).action),
        'Period already final. Contact the programme authority.'
    );
    return commit(() => {
        const receipt = sign({ digest: digest(body), receivedAt: now() });
        run.records.push(body);
        put('period:' + run.id, run);
        put('pending:' + run.id, null);
        put('withdrawal:' + run.id, receipt);
        log(run.id, { notice: body, receipt });
        return receipt;
    });
}
async function grant(path: string, body: Doc) {
    const { requester, assetId, periodId } = body;
    verify(body, requester, 'authentication', body.id);
    const stored = get('asset:' + assetId);
    check(stored && stored.periodId === periodId && stored.readers.includes(requester) && body.purpose === 'period-review', 'ACCESS_DENIED');
    await permission(periodId);
    const fingerprint = stored.data ? 'sha256:' + hash(Buffer.from(stored.data, 'base64')).toString('hex') : fileHash(stored.csv);
    if (path === '/evidence/access-grants') {
        schemaCheck('AccessRequest', body);
        const ticket = sign(
            {
                type: 'AccessGrant',
                id: uid(),
                requester,
                assetId,
                periodId,
                purpose: body.purpose,
                expires: Date.now() + 120000,
                expectedDigest: fingerprint,
            },
            'capabilityDelegation'
        );
        log(periodId, { grant: ticket });
        return schemaCheck('AccessGrant', ticket);
    }
    const ticket = body.grant;
    verify(ticket, id, 'capabilityDelegation');
    check(
        ticket.requester === requester && ticket.assetId === assetId && ticket.periodId === periodId && ticket.purpose === body.purpose,
        'ACCESS_SCOPE_INSUFFICIENT'
    );
    check(ticket.expires > Date.now(), 'ACCESS_GRANT_EXPIRED');
    check(ticket.expectedDigest === fingerprint, 'DIGEST_MISMATCH');
    return stored.data ? { data: stored.data } : { csv: stored.csv };
}
async function retrieve(run: Period, asset: Doc) {
    const body = { requester: id, assetId: asset.id, periodId: run.id, purpose: 'period-review' };
    const access = (extra: Doc) => {
        const key = uid();
        return sign({ id: key, ...body, ...extra }, 'authentication', key);
    };
    const ticket = schemaCheck('AccessGrant', await post(asset.custodian, '/evidence/access-grants', access({ type: 'AccessRequest' })));
    verify(ticket, asset.custodian, 'capabilityDelegation');
    check(
        ticket.assetId === asset.id &&
            ticket.expectedDigest === asset.digest &&
            ticket.requester === id &&
            ticket.periodId === run.id &&
            ticket.purpose === body.purpose,
        'ACCESS_SCOPE_INSUFFICIENT'
    );
    check(ticket.expires > Date.now(), 'ACCESS_GRANT_EXPIRED');
    const { csv, data } = await post(asset.custodian, '/evidence/read', access({ grant: ticket }));
    const bytes = data ? Buffer.from(data, 'base64') : Buffer.from(csv);
    check(bytes.length === asset.sizeBytes && 'sha256:' + hash(bytes).toString('hex') === asset.digest, 'DIGEST_MISMATCH');
    log(run.id, { grant: ticket, checkedDigest: asset.digest });
    return data ?? csv;
}
async function collectSources(packet: Doc, input: Doc, csv: string, a: Doc) {
    const run: Period = packet.message.period;
    const attempt = 'collection-request:' + digest([packet.context.messageId, fileHash(csv), simulation(run.plan, input), a.scenes]);
    const evidenceOrigin = get(attempt) ?? origin(run.plan, input, csv, now());
    put(attempt, evidenceOrigin);
    const data = batch(run, (latest(run, 'monitor')?.version ?? 0) + 1, evidenceOrigin, csv, a);
    const sources: Doc[] = [];
    for (const provider of providers) {
        if (!provider.observations(data).length) continue;
        const request = sign(
            {
                packet,
                provider: provider.issuer,
                csv,
                scenes: a.scenes,
                evidenceOrigin,
                asOf: input.asOf ?? null,
                collection: provider.issuer === 'lab' ? sources[0] : null,
            },
            'authentication',
            packet.context.messageId
        );
        const result = await post(provider.issuer, '/sources/observe', request);
        verifySource(result, provider, data, verify, sources[0]);
        sources.push(result);
    }
    return { evidenceOrigin, sources };
}
async function observe(body: Doc) {
    const provider = providers.find((p) => p.issuer === id);
    check(provider && body.provider === id, 'Unknown provider.');
    const { packet, csv, evidenceOrigin, collection } = body;
    const run: Period = packet.message.period;
    const requestId = packet.context.messageId;
    verify(packet, developer, 'authentication', requestId);
    verify(body, run.plan.roles.monitor, 'authentication', requestId);
    check(
        packet.context.action === 'monitor' &&
            packet.context.receiver.partyId === run.plan.roles.monitor &&
            run.plan.evidenceProfile &&
            next(run).action === 'monitor' &&
            packet.context.transactionId === run.id,
        'Invalid observation request.'
    );
    validate(run);
    requireClosed(run.plan, body.asOf ?? undefined);
    const model = simulatedPlan(run.plan, evidenceOrigin);
    check(
        typeof csv === 'string' &&
            Buffer.byteLength(csv) <= 256000 &&
            Date.parse(evidenceOrigin.generatedAt) <= Date.now() &&
            digest(origin(run.plan, evidenceOrigin, csv, evidenceOrigin.generatedAt)) === digest(evidenceOrigin),
        'Invalid source inputs.'
    );
    const a = assess(model, csv, body.scenes);
    check(!a.qc.blocking, 'Resolve source findings.');
    const data = batch(run, (latest(run, 'monitor')?.version ?? 0) + 1, evidenceOrigin, csv, a);
    if (id === 'lab') verifySource(collection, providers[0], data, verify);
    const permissionReceipt = await permission(run.id);
    check(permissionReceipt.pending === requestId, 'Monitoring request is no longer pending.');
    const content = statement(provider, data, collection);
    const key = 'source:' + digest(content);
    return commit(() => {
        if (get(key)) return get(key);
        const source = sign({ id: uid(), issuedAt: now(), ...content });
        put(key, source);
        put('collection:' + run.id, run);
        log(run.id, { source });
        return source;
    });
}
async function respond(input: Doc, preview: boolean) {
    const packet = get('in:' + input.requestId);
    check(packet, 'Request is absent from this inbox.');
    const run: Period = packet.message.period,
        { action, target } = next(run);
    check(target === id && run.id === input.id, 'This task belongs to another participant.');
    const interim = action === 'register' && input.decision === 'under_review';
    const key = (interim ? 'interim:' : 'out:') + input.requestId;
    if (interim) check(!get('out:' + input.requestId), 'Decision already issued.');
    if (get(key) && !preview) return send(get(key));
    validate(run);
    const permissionReceipt = await permission(run.id);
    check(permissionReceipt.pending === input.requestId, 'Request is no longer pending.');
    delete input.registration;
    if (action === 'register') {
        const assessment = await eligibility(run, true);
        if (preview) return assessment;
        check(!input.policyVersion || input.policyVersion === assessment.policy.version, 'Policy changed. Refresh the application.');
        const decision = decisionFields(run.plan, assessment, input);
        if (decision.approvedScope.length) {
            const body = sign(
                { periodId: run.id, requestId: input.requestId, cells: decision.approvedScope, planDigest: digest(run.plan) },
                'authentication',
                input.requestId
            );
            const receipt = await post(developer, '/registration/hold', body);
            verify(receipt, developer);
            check(receipt.reserved && receipt.requestDigest === digest(body), 'Invalid reservation receipt.');
        }
        input.registration = decision;
    }
    if (['monitor', 'report', 'verify', 'attest'].includes(action)) await checkEnrolment(run);
    const review = ['report', 'verify', 'attest'].includes(action);
    const assets = review ? latest(run, 'monitor')!.assets : [];
    const csv = action === 'monitor' ? input.csv : review ? await retrieve(run, assets[0]) : '';
    const files = [];
    for (const asset of assets.slice(1)) files.push({ name: asset.name, data: await retrieve(run, asset) });
    if (action === 'monitor') {
        requireClosed(run.plan, input.asOf);
        supportingFiles(run.plan, input.files, input.asOf);
        check(typeof csv === 'string' && Buffer.byteLength(csv) <= 256000, 'Upload a completed CSV up to 250 KiB.');
        const existing = get('file:' + fileHash(csv));
        const duplicate = await post(
            developer,
            '/evidence/check',
            sign({ periodId: run.id, requestId: input.requestId, requester: id, fingerprint: fileHash(csv) }, 'authentication', input.requestId)
        );
        verify(duplicate, developer);
        check(duplicate.requestId === input.requestId && duplicate.fingerprint === fileHash(csv), 'Fingerprint response mismatch.');
        const model = simulatedPlan(run.plan, input);
        const scenes = sceneIndex(model, input.scenes);
        const a = assess(model, csv, scenes, {}, duplicate.used || (!!existing && existing !== run.projectId));
        if (preview)
            return {
                ...a,
                images:
                    run.plan.provider === 'scene-index'
                        ? {}
                        : Object.fromEntries([...new Set<number>(scenes.map((s: Doc) => s.cloudPct))].map((n) => [n, capture(n).toString('base64')])),
            };
        check(!a.qc.blocking, 'Resolve all Must fix findings before sending.');
        check((get('draft:' + input.requestId)?.version ?? 0) === (input.version ?? 0), 'Draft changed. Refresh before signing.');
        if (run.plan.evidenceProfile) {
            responses(run, action, input);
            Object.assign(input, await collectSources(packet, input, csv, a));
        } else {
            delete input.sources;
            delete input.evidenceOrigin;
        }
    } else if (preview) {
        return { ...(action === 'report' ? snapshot(run, csv, input.claimed) : reproduce(run, csv)), csv, files };
    }
    await permission(run.id);
    if (['monitor', 'report', 'verify', 'attest'].includes(action)) await checkEnrolment(run);
    // Persist before transport. A retry sends exactly this signed callback after a restart.
    const callback = commit(() => {
        if (get(key)) return get(key);
        if (action === 'register') {
            check(
                !get('out:' + input.requestId) && input.registration.policyVersion === currentPolicy().version,
                'Decision or policy changed. Refresh the application.'
            );
            if (interim) check(!get('interim:' + input.requestId), 'Already under review.');
        }
        if (action === 'monitor') check((get('draft:' + input.requestId)?.version ?? 0) === (input.version ?? 0), 'Draft changed. Refresh before signing.');
        const doc = issue(run, input, csv, sign, packet.message.declaration);
        if (action === 'register') validateRecord(run, doc);
        if (action === 'monitor') {
            const { report, verify, attest } = run.plan.roles;
            put('asset:' + doc.asset.id, { csv, periodId: run.id, readers: [report, verify, attest] });
            for (const [i, asset] of doc.assets.slice(1).entries())
                put('asset:' + asset.id, { data: input.files[i].data, periodId: run.id, readers: [report, verify, attest] });
            put('file:' + fileHash(csv), run.projectId);
        }
        if (action === 'attest') {
            put('public:' + digest(doc), {
                attestation: doc,
                leaves: latest(run, 'monitor')!.entries.map((e: Doc) => e.entryHash),
                publicKey: keys.publicKeyJwk,
            });
        }
        const reply = envelope(
            'on_' + action,
            developer,
            run,
            { status: 'completed', completedAt: now(), [outputKeys[action]]: action === 'register' ? [doc] : doc },
            input.requestId
        );
        directory.publish(doc);
        put(key, reply);
        return reply;
    });
    return send(callback);
}
// A participant learns about a period through its own inbox. Corrections and
// additional assignments for the same period replace the summary, not the log.
function projectList() {
    if (id === developer) return scan('period:').map((p) => ledger(p as Period));
    if (providers.some((p) => p.issuer === id)) return scan('collection:').map((p) => ({ ...ledger(p as Period), status: 'Observations signed' }));
    const periods = new Map<string, Doc>();
    for (const { context, message } of scan('in:')) {
        const run: Period = message.period;
        if (periods.has(run.id)) continue;
        const reply = get('out:' + context.messageId);
        const sent = reply && get('sent:' + reply.context.messageId);
        periods.set(run.id, {
            ...ledger(run),
            pending: sent ? null : context.messageId,
            status:
                sent && reply.message.registrationResults
                    ? (resultNames[reply.message.registrationResults[0].decision] ?? 'Registered')
                    : get('interim:' + context.messageId) && !sent
                      ? 'Under review'
                      : get('withdrawn:' + run.id)
                        ? 'Withdrawn'
                        : reply?.message.authorisation?.decision === 'declined'
                          ? 'Declined'
                          : sent
                            ? 'Response sent'
                            : reply
                              ? 'Retry delivery'
                              : 'Needs response',
        });
    }
    return [...periods.values()];
}
async function ui(op: string, input: Doc) {
    switch (op) {
        case 'policies': {
            const current = currentPolicy();
            return { current, history: scan('policy-version:'), internal: get('local-review:' + current.revision) };
        }
        case 'policy':
            return publishPolicy(input.rules, input.revision, input.reason, input.reviewArea);
        case 'screen': {
            check(id === developer, 'Only the implementor can screen drafts.');
            const plan = makePlan(input);
            const policy = await policyFor(plan.roles.register);
            return evaluateRegistration(plan, policy, overlaps({ id: input.revise ?? '', plan }), todayIST());
        }
        case 'list':
            return projectList();
        case 'create':
            return create(input);
        case 'request':
            return request(input);
        case 'draft': {
            const packet = get('in:' + input.requestId);
            check(packet?.context.action === 'monitor' && packet.context.transactionId === input.id, 'Open the monitoring request.');
            await permission(input.id);
            await checkEnrolment(packet.message.period);
            const key = 'draft:' + input.requestId;
            const previous = get(key);
            check(!get('out:' + input.requestId) && (previous?.version ?? 0) === input.version, 'Draft changed or already signed. Refresh this period.');
            const data = draft(packet.message.period.plan, input, previous);
            supportingFiles(packet.message.period.plan, input.files, input.asOf);
            const saved = {
                ...data,
                ...simulation(packet.message.period.plan, input),
                files: input.files ?? [],
                scenes: input.scenes ? sceneIndex(packet.message.period.plan, input.scenes) : null,
            };
            commit(() => {
                put(key, saved);
                put('snapshot:' + input.requestId + ':' + data.version, saved);
            });
            return saved;
        }
        case 'withdraw':
            return withdraw(input.id);
        case 'status': {
            const registration = get('resource:registrations:' + input.objectId);
            if (registration) {
                check(
                    registration.periodId === input.id && registration.status === 'accepted' && registration.issuer === id && Object.hasOwn(programmes, id),
                    'Only the issuing registry can change an approved registration.'
                );
                return commit(() => {
                    const status = directory.transition(registration.id, input.status, input.reason);
                    log(registration.periodId, { status });
                    return status;
                });
            }
            const att = get('resource:attestations:' + input.objectId);
            check(
                att && att.periodId === input.id && att.issuer === id && who(id).roles.includes('attest'),
                'Only the issuing authority can change this status.'
            );
            return commit(() => {
                const status = directory.transition(att.id, input.status, input.reason);
                log(att.periodId, { status });
                return status;
            });
        }
        case 'respond':
        case 'inspect':
            return respond(input, op === 'inspect');
        case 'workspace': {
            const packets = scan('in:').filter((p) => p.context.transactionId === input.id);
            const received = packets.find((p) => p.context.messageId === input.requestId);
            const pending = get('pending:' + input.id);
            const run = id === developer ? period(input.id) : (packets[0]?.message.period ?? get('collection:' + input.id));
            const att = packets.find((p) => p.context.action === 'attest');
            const issued = id === developer ? latest(run, 'attest') : undefined;
            const registered = run && latest(run, 'register');
            const regRequest = packets.find((p) => p.context.action === 'register');
            const localReg = regRequest && get('out:' + regRequest.context.messageId)?.message.registrationResults[0];
            const replacement = get('replacement:' + input.id);
            const assessment =
                run && !replacement && ((id === developer && ['consent', 'register'].includes(next(run).action)) || received?.context.action === 'register')
                    ? await eligibility(run, received?.context.action === 'register')
                    : null;
            const journal = db
                .prepare('SELECT body FROM journal WHERE period=? ORDER BY seq DESC')
                .all(input.id)
                .map((r) => JSON.parse(String(r.body)));
            return {
                run,
                assessment,
                replacement,
                internalReview: assessment && received?.context.action === 'register' ? internalReview(run.plan, assessment.policy) : null,
                reviewNotice: get('review:' + input.id) ?? (regRequest ? get('interim:' + regRequest.context.messageId)?.message.registrationResults[0] : null),
                registryStatus: localReg?.status === 'accepted' ? get('status:' + localReg.id) : null,
                enrolmentStatus: registered?.status === 'accepted' && (registered.decision || run.plan.clock) ? await resolveStatus(registered) : null,
                currentStatus: issued ? await resolveStatus(issued) : null,
                draft: received?.context.action === 'monitor' ? get('draft:' + input.requestId) : null,
                authorityStatus: att ? get('status:' + get('out:' + att.context.messageId)?.message.attestation?.id) : null,
                withdrawal: get('withdrawn:' + input.id),
                monitoring: run ? monitoring(run.plan) : null,
                overlaps: id === developer && run ? overlaps(run) : [],
                port: port(id, base),
                journal,
                received: received ?? null,
                pending,
                failed: get('failed:' + input.id),
                delivered: !!(pending && get('sent:' + pending.context.messageId)),
                locked: !!get('out:' + input.requestId),
                inbox: packets.map((p) => ({ action: p.context.action, request: p.context.messageId, result: get('out:' + p.context.messageId) })),
            };
        }
        case 'search': {
            check(id === developer, 'Search from the developer workspace.');
            return Promise.all(
                Object.keys(programmes).map(async (registry) => {
                    const catalog = await post(registry, '/search', { action: 'search', role: input.role ?? 'all' });
                    verify(catalog, registry);
                    return catalog;
                })
            );
        }
        case 'public': {
            const bundle = get('public:' + input.hash);
            check(bundle, 'Unknown attestation.');
            return { ...bundle, status: get('status:' + bundle.attestation.id) };
        }
        default:
            throw Error('Unsupported operation.');
    }
}
createServer(async (req, res) => {
    const path = req.url || '';
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    try {
        check(req.headers.host === `127.0.0.1:${port(id, base)}` && !req.headers.origin, 'Local server calls only.');
        if (path === '/health') {
            res.end(JSON.stringify({ id }));
            return;
        }
        if (req.method === 'GET') {
            res.end(JSON.stringify(directory.read(path)));
            return;
        }
        if (/^\/(on_)?(register|monitor|report|verify|attest)$/.test(path) && req.headers['content-type'] !== mediaType)
            throw new ProtocolError('UNSUPPORTED_MEDIA_TYPE', `Use ${mediaType}.`);
        check(req.method === 'POST' && req.headers['content-type']?.includes('json'), 'JSON POST required.');
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
            size += chunk.length;
            check(size <= 16 * 1024 * 1024, 'PAYLOAD_TOO_LARGE');
            chunks.push(chunk);
        }
        const body = JSON.parse(Buffer.concat(chunks).toString());
        let result;
        if (path.startsWith('/ui/')) result = await ui(path.slice(4), body);
        else if (path === '/registration/policy') result = currentPolicy();
        else if (path === '/registration/hold') result = holdScope(body);
        else if (path === '/sources/observe') result = await observe(body);
        else if (path === '/overlap/check') result = await registryCheck(body);
        else if (path === '/search') {
            check(Object.hasOwn(programmes, id), 'Search a registry.');
            result = sign({
                action: 'on_search',
                registry: id,
                programme: programmes[id],
                policy: currentPolicy(),
                providers: parties
                    .filter((p) => p.registries.includes(id) && (body.role === 'all' || p.roles.includes(body.role)))
                    .map((p) => ({ ...p, endpoint: url(p.id) })),
            });
        } else if (path === '/permissions/check' || path === '/permissions/withdraw') {
            result = permissions(path, body);
        } else if (path === '/evidence/check') {
            const { periodId, requestId, requester, fingerprint } = body;
            verify(body, requester, 'authentication', requestId);
            const pending = get('pending:' + periodId)?.context;
            check(
                id === developer && pending?.messageId === requestId && pending.action === 'monitor' && pending.receiver.partyId === requester,
                'ACCESS_DENIED'
            );
            const projectId = period(periodId).projectId;
            const used = scan('period:').some(
                (p) => p.projectId !== projectId && p.records.some((r: Doc) => r.action === 'monitor' && r.asset.digest === fingerprint)
            );
            result = sign({ requestId, fingerprint, used });
        } else if (['/evidence/access-grants', '/evidence/read'].includes(path)) {
            result = await grant(path, body);
            res.statusCode = path.endsWith('grants') ? 201 : 200;
        } else {
            result = accept(path, body, req.headers['idempotency-key'] as string);
            res.statusCode = path.startsWith('/on_') ? 200 : 202;
        }
        res.end(JSON.stringify(result));
    } catch (e) {
        const error = e instanceof Error ? e.message : 'Invalid request';
        const candidate = e instanceof ProtocolError ? e.code : error.split(/[: ]/)[0];
        const code = Object.hasOwn(errors, candidate) ? (candidate as keyof typeof errors) : 'SCHEMA_INVALID';
        res.statusCode = errors[code];
        res.end(
            JSON.stringify({
                ack: { status: 'NACK' },
                error: path.startsWith('/ui/') ? error : { code, message: error, ...(e instanceof ProtocolError && e.pointer ? { pointer: e.pointer } : {}) },
            })
        );
    }
}).listen(port(id, base), '127.0.0.1', () => process.send?.('ready'));
