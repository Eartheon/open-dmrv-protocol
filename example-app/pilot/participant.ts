import { createServer } from 'node:http';
import { mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { digest, keypair, signObject, verifyObject } from '../server/crypto.ts';
import { developer, makePlan, validatePlan, latest, parties, programmes, port, next, who, type Period } from './network.ts';
import { check, assess, replay } from './profiles.ts';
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
    check(doc.version === (prior?.version ?? 0) + 1 && (!prior || (doc.revisionOf === prior.id && doc.supersedes === digest(prior))), 'CONFLICTING_REVISION');
    if (action === 'consent')
        check(
            same(
                doc.subjects,
                run.plan.sites.filter((s: Doc) => s.controller === target).map((s: Doc) => s.id)
            ) &&
                doc.start === run.plan.start &&
                doc.end === run.plan.end,
            'Invalid permission scope.'
        );
    if (action === 'register')
        check(doc.status === 'accepted' && same(doc.participants, run.plan.roles) && same(doc.authorisations, run.records.map(ref)), 'Invalid registration.');
    if (action === 'monitor')
        check(
            doc.asset.custodian === target &&
                same(doc.registration, ref(latest(run, 'register')!)) &&
                same(doc.scenes, replay(run.plan)) &&
                root(doc.entries.map((e: Doc) => e.entryHash)) === doc.root,
            'Invalid manifest.'
        );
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
                        (approved ? Number.isFinite(a.verified) && a.verified >= 0 && a.verified <= Math.min(r.net, r.claimed) : a.verified === null)
                    );
                }),
            'Invalid claim assessment.'
        );
    }
    if (action === 'attest')
        check(
            same(doc.report, ref(report!)) &&
                same(doc.claims, report!.claims.map(ref)) &&
                same(doc.verificationResult, ref(verification!)) &&
                verification!.outcome === 'verified_with_qualifications' &&
                same(doc.quantities, verification!.assessments) &&
                doc.qualifications === verification!.comment &&
                same(doc.manifest, ref(manifest!)) &&
                doc.entriesFrozen === manifest!.entries.length &&
                doc.evidenceRoot === manifest!.root,
            'Stale attestation.'
        );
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
const ledger = (run: Period) => ({
    id: run.id,
    name: run.plan.name,
    projectId: run.projectId,
    start: run.plan.start,
    end: run.plan.end,
    profiles: run.plan.profiles,
    registry: run.plan.roles.register,
    step: next(run),
    pending: get('pending:' + run.id)?.context.messageId ?? null,
});
function create(input: Doc) {
    check(id === developer, 'Only the developer may open a period.');
    const prior: Period | null = input.previous ? period(input.previous) : null;
    const plan = makePlan(
        prior ? { ...prior.plan, ...prior.plan.roles, sites: prior.plan.sites.map((s: Doc) => s.id), start: input.start, end: input.end } : input
    );
    if (prior) {
        check(next(prior).action === 'complete' && plan.start > prior.plan.end, 'Finish attestation and choose later dates.');
        check(!scan('period:').some((p) => p.projectId === prior.projectId && p.plan.start > prior.plan.start), 'Continue from the most recent period.');
    }
    const run: Period = {
        id: uid(),
        projectId: prior?.projectId ?? uid(),
        previous: prior ? ref(latest(prior, 'report')!) : null,
        createdAt: now(),
        plan,
        records: [],
    };
    put('period:' + run.id, run);
    return ledger(run);
}
const protocolFor = (action: string) => (['consent', 'on_consent'].includes(action) ? 'org.open-dmrv.sandbox.land-permission' : 'org.open-dmrv');
function envelope(action: string, receiver: string, run: Period, message: Doc, correlationId?: string) {
    const messageId = uid();
    const role = action.replace(/^on_/, '');
    const context = {
        protocol: protocolFor(action),
        version,
        profile: 'oncm-pilot',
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
        if (packet.context.profile !== 'oncm-pilot') throw new ProtocolError('PROFILE_NOT_SUPPORTED', 'This sandbox implements oncm-pilot.');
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
                if (pending.context.action === 'monitor') check(digest(doc.assets) === digest([doc.asset]), 'Asset reference mismatch.');
                validateRecord(run, doc);
                run.records.push(doc);
                put('period:' + run.id, run);
                put('pending:' + pid, null);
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
        action === input.action && run.records.length === input.cursor && !['complete', 'rejected'].includes(action),
        'Refresh this period before continuing.'
    );
    let packet = get('pending:' + run.id);
    if (!packet) {
        if (action === 'verify') check(input.confirm === true, 'Confirm the developer declaration.');
        packet = envelope(action, target, run, {
            ...requestFields(action, run),
            period: run,
            ...(action === 'verify' ? { declaration: declaration(run, sign) } : {}),
        });
        commit(() => {
            put('pending:' + run.id, packet);
            put('failed:' + run.id, null);
        });
    }
    return send(packet);
}
function grant(path: string, body: Doc) {
    const { requester, assetId, periodId } = body;
    verify(body, requester, 'authentication', body.id);
    const stored = get('asset:' + assetId);
    check(stored && stored.periodId === periodId && stored.readers.includes(requester) && body.purpose === 'period-review', 'ACCESS_DENIED');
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
                expectedDigest: fileHash(stored.csv),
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
    check(ticket.expectedDigest === fileHash(stored.csv), 'DIGEST_MISMATCH');
    return { csv: stored.csv };
}
async function retrieve(run: Period) {
    const { asset } = latest(run, 'monitor')!;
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
    const { csv } = await post(asset.custodian, '/evidence/read', access({ grant: ticket }));
    check(fileHash(csv) === asset.digest, 'DIGEST_MISMATCH');
    log(run.id, { grant: ticket, checkedDigest: asset.digest });
    return csv;
}
async function respond(input: Doc, preview: boolean) {
    const packet = get('in:' + input.requestId);
    check(packet, 'Request is absent from this inbox.');
    const run: Period = packet.message.period,
        { action, target } = next(run);
    check(target === id && run.id === input.id, 'This task belongs to another participant.');
    const key = 'out:' + input.requestId;
    if (get(key) && !preview) return send(get(key));
    validate(run);
    const csv = action === 'monitor' ? input.csv : ['report', 'verify', 'attest'].includes(action) ? await retrieve(run) : '';
    if (action === 'monitor') {
        check(typeof csv === 'string' && Buffer.byteLength(csv) <= 256000, 'Upload a completed CSV up to 250 KiB.');
        const existing = get('file:' + fileHash(csv));
        const duplicate = await post(
            developer,
            '/evidence/check',
            sign({ periodId: run.id, requestId: input.requestId, requester: id, fingerprint: fileHash(csv) }, 'authentication', input.requestId)
        );
        verify(duplicate, developer);
        check(duplicate.requestId === input.requestId && duplicate.fingerprint === fileHash(csv), 'Fingerprint response mismatch.');
        const scenes = replay(run.plan);
        const a = assess(run.plan, csv, scenes, {}, duplicate.used || (!!existing && existing !== run.projectId));
        if (preview)
            return {
                ...a,
                images: Object.fromEntries([...new Set<number>(scenes.map((s: Doc) => s.cloudPct))].map((n) => [n, capture(n).toString('base64')])),
            };
        check(!a.qc.blocking, 'Resolve all Must fix findings before sending.');
    } else if (preview) {
        return { ...(action === 'report' ? snapshot(run, csv, input.claimed) : reproduce(run, csv)), csv };
    }
    // Persist before transport. A retry sends exactly this signed callback after a restart.
    const callback = commit(() => {
        if (get(key)) return get(key);
        const doc = issue(run, input, csv, sign, packet.message.declaration);
        if (action === 'monitor') {
            const { report, verify, attest } = run.plan.roles;
            put('asset:' + doc.asset.id, { csv, periodId: run.id, readers: [report, verify, attest] });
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
    const periods = new Map<string, Doc>();
    for (const { context, message } of scan('in:')) {
        const run: Period = message.period;
        if (periods.has(run.id)) continue;
        const reply = get('out:' + context.messageId);
        const sent = reply && get('sent:' + reply.context.messageId);
        periods.set(run.id, {
            ...ledger(run),
            pending: sent ? null : context.messageId,
            status: sent ? 'Response sent' : reply ? 'Retry delivery' : 'Needs response',
        });
    }
    return [...periods.values()];
}
async function ui(op: string, input: Doc) {
    switch (op) {
        case 'list':
            return projectList();
        case 'create':
            return create(input);
        case 'request':
            return request(input);
        case 'respond':
        case 'inspect':
            return respond(input, op === 'inspect');
        case 'workspace': {
            const packets = scan('in:').filter((p) => p.context.transactionId === input.id);
            const received = packets.find((p) => p.context.messageId === input.requestId);
            const pending = get('pending:' + input.id);
            const run = id === developer ? period(input.id) : (packets[0]?.message.period ?? null);
            const journal = db
                .prepare('SELECT body FROM journal WHERE period=? ORDER BY seq DESC')
                .all(input.id)
                .map((r) => JSON.parse(String(r.body)));
            return {
                run,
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
            return bundle;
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
        else if (path === '/search') {
            check(Object.hasOwn(programmes, id), 'Search a registry.');
            result = sign({
                action: 'on_search',
                registry: id,
                programme: programmes[id],
                providers: parties
                    .filter((p) => p.registries.includes(id) && (body.role === 'all' || p.roles.includes(body.role)))
                    .map((p) => ({ ...p, endpoint: url(p.id) })),
            });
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
            result = grant(path, body);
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
