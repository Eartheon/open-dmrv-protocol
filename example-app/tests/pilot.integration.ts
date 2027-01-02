import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { launch } from '../pilot/launch.ts';
import { developer, next, port, latest, parties, type Period } from '../pilot/network.ts';
import { template, profiles, replay } from '../pilot/profiles.ts';
import { generateCSV } from '../pilot/simulator.ts';
import { verifySources } from '../pilot/providers.ts';
import { root, reproduce } from '../pilot/assurance.ts';
import { digest, signObject } from '../server/crypto.ts';
import { verifyBundle } from '../pilot/public-check.ts';
import type { Doc } from '../lib/model.ts';
import { mediaType, validate, verify } from '@open-dmrv/sdk';

test('independent workspaces, consent, all profiles, corrections, self-service, restart and a second period', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dmrv-'));
    const env = { ...process.env, PILOT_HOME: home, PILOT_PORT: '14320' };
    let services = launch(env);
    async function stop() {
        await Promise.all(
            services.children.map(async (child) => {
                if (child.exitCode !== null || child.signalCode) return;
                const exit = once(child, 'exit');
                child.kill();
                await exit;
            })
        );
    }
    async function call(actor: string, op: string, body: Doc = {}) {
        const response = await fetch(`http://127.0.0.1:${port(actor, 14320)}/ui/${op}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        const data = await response.json();
        if (!response.ok) throw Error(data.error);
        return data;
    }
    try {
        await services.ready;
        async function resolveObject(actor: string, path: string, schema: string) {
            const response = await fetch(`http://127.0.0.1:${port(actor, 14320)}/${path}`);
            const record = validate(schema, await response.json());
            assert.equal(response.status, 200);
            assert.ok(
                verify(record, {
                    publicKey: readFileSync(join(home, actor + '.pub'), 'utf8'),
                    domain: 'sandbox.open-dmrv.local',
                    verificationMethod: `urn:pilot:${actor}#1`,
                })
            );
            return record;
        }
        const capabilities = await resolveObject('orbit', '.well-known/open-dmrv', 'Capabilities');
        assert.deepEqual(capabilities.actions, ['monitor']);
        assert.equal(capabilities.mediaType, mediaType);
        const absent = await fetch(`http://127.0.0.1:${port('orbit', 14320)}/status/absent`);
        assert.equal(absent.status, 404);
        assert.equal(validate('Nack', await absent.json()).error.code, 'OBJECT_NOT_FOUND');
        const core = readFileSync(new URL('../../protocol/v0.1.0/examples/register.json', import.meta.url), 'utf8');
        for (const [contentType, status, code] of [
            ['application/json', 415, 'UNSUPPORTED_MEDIA_TYPE'],
            [mediaType, 422, 'PROFILE_NOT_SUPPORTED'],
        ] as const) {
            const response = await fetch(`http://127.0.0.1:${port('bharat', 14320)}/register`, {
                method: 'POST',
                headers: { 'Content-Type': contentType, 'Idempotency-Key': JSON.parse(core).context.messageId },
                body: core,
            });
            assert.equal(response.status, status);
            assert.equal(validate('Nack', await response.json()).error.code, code);
        }
        assert.equal(new Set(parties.map((p) => readFileSync(join(home, p.id + '.pub'), 'utf8'))).size, parties.length);
        const search = await call(developer, 'search', { role: 'monitor' });
        assert.equal(search.length, 2);
        const input = {
            name: 'Delta trial',
            register: 'bharat',
            monitor: 'orbit',
            report: 'terra',
            verify: 'audit',
            profiles: Object.keys(profiles),
            sites: ['field-042', 'field-043'],
            buffer: 10,
            creditStart: '2024-01-01',
            creditEnd: '2030-01-01',
            start: '2025-01-01',
            end: '2025-06-30',
        };
        await assert.rejects(call(developer, 'create', { ...input, verify: developer }), /independent/);
        const firstPolicy = (await call('bharat', 'policies')).current;
        assert.equal((await call(developer, 'screen', input)).findings[0].code, 'MINIMUM_DURATION');
        assert.equal((await call(developer, 'screen', { ...input, register: 'canopy', monitor: 'terra' })).findings.length, 0);
        const changePolicy = { revision: 1, rules: { ...firstPolicy.rules, minimumMonths: 3 }, reason: 'Short season pilot', reviewArea: 35 };
        await assert.rejects(call('delta', 'policy', changePolicy), /Registry workspace/);
        await call('bharat', 'policy', changePolicy);
        await assert.rejects(call('bharat', 'policy', changePolicy), /changed/);
        assert.equal((await call('bharat', 'policies')).history.length, 2);
        let { id } = await call(developer, 'create', input);
        assert.deepEqual(await call('meena', 'list'), []);
        assert.equal((await call(developer, 'list'))[0].id, id);
        const view = async (): Promise<Period> => (await call(developer, 'workspace', { id })).run;
        async function step(expected: string, extra: Doc = {}) {
            const run = await view(),
                { action, target } = next(run);
            assert.equal(action, expected);
            const req = { id, action, cursor: run.records.length, confirm: true, requestReview: true };
            const ack = await call(developer, 'request', req);
            assert.deepEqual(await call(developer, 'request', req), ack);
            const inbox = await call(target, 'workspace', { id, requestId: ack.messageId });
            const listed = (await call(target, 'list')).filter((p: Doc) => p.id === id);
            assert.equal(listed.length, 1);
            assert.equal(listed[0].pending, ack.messageId);
            assert.equal(listed[0].step.action, action);
            assert.equal(inbox.received.context.action, action);
            assert.equal(inbox.received.context.protocol, action === 'consent' ? 'org.open-dmrv.sandbox.land-permission' : 'org.open-dmrv');
            assert.equal(inbox.received.context.callbackUri, `http://127.0.0.1:14320/on_${action}`);
            assert.equal(inbox.locked, false);
            if (action === 'register') {
                assert.equal(inbox.received.context.profile, 'oncm-registration');
                assert.equal('reviewArea' in inbox.assessment.policy.rules, false);
                if (target === 'bharat' && run.plan.sites.length === 2) assert.match(inbox.internalReview, /35 ha/);
                const post = (packet: Doc) =>
                    fetch(`http://127.0.0.1:${port(target, 14320)}/register`, {
                        method: 'POST',
                        headers: { 'Content-Type': mediaType, 'Idempotency-Key': ack.messageId },
                        body: JSON.stringify(packet),
                    });
                const packet = structuredClone(inbox.received);
                assert.deepEqual(await (await post(packet)).json(), ack);
                packet.message.period.plan.buffer = 98;
                assert.equal((await (await post(packet)).json()).error.code, 'INVALID_SIGNATURE');
                const key = JSON.parse(readFileSync(join(home, developer, 'identity.json'), 'utf8'));
                const conflict = signObject(packet, key.privateKey, 'urn:pilot:delta#1', 'authentication', ack.messageId);
                assert.equal((await post(conflict)).status, 409);
            }
            assert.equal((await view()).records.length, run.records.length);
            const task = {
                id,
                requestId: ack.messageId,
                csv: template(run.plan, true),
                outcome: 'verified_with_qualifications',
                comment: 'Synthetic observations',
                decision: 'accepted',
                reason: 'Reviewed against the published rules.',
                reasonCode: 'ELIGIBLE',
                ...extra,
            };
            if (['monitor', 'report', 'verify', 'attest'].includes(action)) {
                const a = await call(target, 'inspect', task);
                assert.equal(a.qc.blocking, false);
            }
            if (action === 'monitor') {
                const blank = { ...task, csv: template(run.plan, false) };
                assert.equal((await call(target, 'inspect', blank)).qc.blocking, true);
                await assert.rejects(call(target, 'respond', blank), /Must fix/);
            }
            if (action === 'verify')
                await assert.rejects(
                    call(target, 'respond', { ...task, outcome: 'verified_with_qualifications', verified: { SOC: 99999 } }),
                    /verified quantity/
                );
            const receipt = await call(target, 'respond', task);
            assert.deepEqual(await call(target, 'respond', task), receipt);
            assert.equal((await call(target, 'list')).find((p: Doc) => p.id === id).pending, null);
            assert.equal((await view()).records.length, run.records.length + 1);
        }
        for (const a of ['consent', 'consent', 'register', 'monitor', 'report']) await step(a);
        await stop();
        services = launch(env);
        await services.ready;
        const finding = { kind: 'CAR', profile: 'SOC', severity: 'major', due: '2040-01-01', description: 'Repeat the carbon sampling.' };
        await step('verify', { outcome: 'changes_requested', repeat: 'monitor', newFindings: [finding] });
        await step('monitor', { responses: { 'V1-1': 'Recollected and checked the samples.' }, scenario: 'revised', seed: 29 });
        await step('report');
        await step('verify', { resolutions: { 'V1-1': 'closed' }, newFindings: [{ ...finding, kind: 'FAR' }] });
        await step('attest');
        const run = await view(),
            att = latest(run, 'attest')!;
        const manifest = latest(run, 'monitor')!;
        assert.deepEqual(
            manifest.sources.map((s: Doc) => s.issuer),
            ['field', 'lab', 'sky']
        );
        const [field, lab] = manifest.sources;
        assert.equal(lab.fieldCollection, digest(field));
        assert.ok(lab.observations.every((o: Doc) => field.observations.some((s: Doc) => s.sampleId === o.sampleId)));
        const verifyProvider = (doc: Doc, actor: string) =>
            assert.ok(
                verify(doc, {
                    publicKey: readFileSync(join(home, actor + '.pub'), 'utf8'),
                    domain: 'sandbox.open-dmrv.local',
                    verificationMethod: `urn:pilot:${actor}#1`,
                })
            );
        verifySources(run, manifest, verifyProvider);
        const altered = structuredClone(manifest);
        altered.sources[1].observations[0].value = 900;
        assert.throws(() => verifySources(run, altered, verifyProvider));
        const swapped = structuredClone(manifest);
        swapped.sources[1] = run.records.find((r) => r.action === 'monitor')!.sources[1];
        assert.throws(() => verifySources(run, swapped, verifyProvider), /custody/);
        for (const actor of ['field', 'lab', 'sky']) {
            const workspace = await call(actor, 'workspace', { id });
            assert.equal(workspace.journal.filter((e: Doc) => e.source).length, 2);
            assert.equal(workspace.journal[0].source.issuer, actor);
        }
        for (const doc of [manifest, latest(run, 'report')!, ...latest(run, 'report')!.claims, latest(run, 'verify')!, att]) {
            assert.deepEqual(doc.evidenceOrigin, manifest.evidenceOrigin);
            assert.equal(doc.evidenceOrigin.scenario, 'revised');
            assert.equal(doc.evidenceOrigin.type, 'synthetic');
        }
        assert.equal(latest(run, 'verify')!.actions[0].status, 'closed');
        assert.equal(att.quantities.length, 9);
        const [firstReport, revisedReport] = run.records.filter((r) => r.action === 'report');
        const archived = await resolveObject('terra', 'status/' + encodeURIComponent(firstReport.id), 'Status');
        assert.equal(archived.status, 'superseded');
        assert.equal(archived.supersededBy, revisedReport.id);
        assert.deepEqual(await resolveObject('terra', 'reports/' + encodeURIComponent(revisedReport.id), 'PeriodReport'), revisedReport);
        assert.deepEqual(await resolveObject('terra', 'claims/' + encodeURIComponent(firstReport.claims[0].id), 'Claim'), firstReport.claims[0]);
        assert.deepEqual(await resolveObject('department', 'attestations/' + encodeURIComponent(att.id), 'PeriodAttestation'), att);
        assert.equal((await resolveObject('department', 'status/' + encodeURIComponent(att.id), 'Status')).status, 'active');
        assert.ok(latest(run, 'monitor')!.entries.some((e: Doc) => e.withdraws));
        const proof = await call('department', 'public', { hash: digest(att) });
        assert.equal(root(proof.leaves), att.evidenceRoot);
        assert.ok(Object.values(await verifyBundle(proof, digest(att), 'department')).every(Boolean));
        proof.leaves[0] = digest('changed');
        proof.attestation.scope = 'changed';
        const checks = await verifyBundle(proof, digest(att), 'department');
        assert.equal(checks['Authority signature'], false);
        assert.equal(checks['Merkle root'], false);
        assert.equal(checks['Attestation fingerprint'], false);
        const csv = template(run.plan, true);
        assert.throws(() => reproduce(run, csv + ' '), /DIGEST_MISMATCH/);
        const edited = structuredClone(run);
        latest(edited, 'report')!.claims[0].statement.object.net += 1;
        assert.throws(() => reproduce(edited, csv), /CALCULATION_MISMATCH/);
        const second = await call(developer, 'create', { previous: id, start: '2025-07-01', end: '2025-12-31' });
        assert.equal(second.projectId, run.projectId);
        assert.notEqual(second.id, run.id);
        id = (await call(developer, 'create', { ...input, register: 'canopy', sites: ['field-044'], monitor: developer, report: developer, verify: 'proof' }))
            .id;
        for (const a of ['consent', 'register', 'monitor', 'report', 'verify', 'attest']) await step(a);
        assert.equal(latest(await view(), 'attest')!.issuer, 'council');
        id = second.id;
        assert.equal((await view()).plan.forward[0].kind, 'FAR');
        for (const a of ['consent', 'consent', 'register', 'monitor', 'report']) await step(a);
        await step('verify', { outcome: 'changes_requested', repeat: 'report', newFindings: [{ ...finding, kind: 'CL' }] });
        await step('report', { responses: { 'V1-1': 'Clarified the assumptions.' } });
        const recheck = await call(developer, 'request', { id, action: 'verify', cursor: (await view()).records.length, confirm: true });
        await assert.rejects(
            call('audit', 'respond', { id, requestId: recheck.messageId, outcome: 'verified_with_qualifications', comment: 'No response reviewed' }),
            /Close or reopen/
        );
        await step('verify', { outcome: 'changes_requested', repeat: 'report', resolutions: { 'V1-1': 'reopened' } });
        assert.equal(latest(await view(), 'verify')!.actions[0].status, 'reopened');
        await step('report', { responses: { 'V1-1': 'Submitted clarification a second time.' } });
        await step('verify', { outcome: 'rejected', resolutions: { 'V1-1': 'closed' } });
        const rejected = await view();
        assert.equal(next(rejected).action, 'rejected');
        assert.equal(latest(rejected, 'monitor')!.version, 1);
        assert.equal(latest(rejected, 'report')!.version, 3);
        assert.equal(latest(rejected, 'report')!.previousPeriod.digest, digest(latest(run, 'report')));
        await assert.rejects(call(developer, 'request', { id, action: 'attest', cursor: rejected.records.length }), /Refresh/);
        id = (await call(developer, 'create', { ...input, monitor: 'terra' })).id;
        await assert.rejects(call(developer, 'request', { id, action: 'consent', cursor: 0 }), /Eligibility/);
        for (const a of ['consent', 'consent']) await step(a);
        const provisional = await call(developer, 'request', { id, action: 'register', cursor: 2, requestReview: true });
        const reviewInput = { id, requestId: provisional.messageId, reason: 'Another reservation needs review', reasonCode: 'OVERLAPPING_REGISTRATION' };
        await assert.rejects(call('bharat', 'respond', { ...reviewInput, decision: 'accepted' }), /Mandatory/);
        await call('bharat', 'respond', { ...reviewInput, decision: 'under_review' });
        assert.equal((await call(developer, 'workspace', { id })).reviewNotice.decision, 'under_review');
        assert.equal(next(await view()).action, 'register');
        await step('register', { decision: 'changes_requested', reasonCode: 'OVERLAPPING_REGISTRATION' });
        assert.equal(next(await view()).action, 'registration_changes_requested');
        await assert.rejects(call(developer, 'request', { id, action: 'monitor', cursor: 3 }), /Refresh/);
        assert.equal((await call('canopy', 'list')).length, 1);
        assert.equal((await call('meena', 'list')).length, 3);
        assert.deepEqual(await call('grove', 'list'), []);
        assert.equal((await call(developer, 'workspace', { id })).overlaps.length, 1);
        const changedId = id;
        id = (await call(developer, 'create', { ...input, revise: id, revisionReason: 'Moved to a new season', start: '2026-01-01', end: '2026-06-30' })).id;
        assert.equal((await view()).plan.application.revision, 2);
        assert.equal((await view()).records.length, 0);
        assert.equal((await call(developer, 'workspace', { id: changedId })).replacement, id);
        await step('consent');
        await step('consent');
        await step('register', { decision: 'rejected', reasonCode: 'PROGRAMME_DISCRETION' });
        assert.equal(next(await view()).action, 'registration_rejected');
        await assert.rejects(call(developer, 'create', { ...input, revise: id, revisionReason: 'Another try' }), /reconsideration/);
        const refused = id;
        id = (
            await call(developer, 'create', {
                ...input,
                revise: refused,
                appeal: true,
                revisionReason: 'Review the new parcel evidence',
                start: '2026-01-01',
                end: '2026-06-30',
            })
        ).id;
        assert.equal((await view()).plan.application.appeal, true);
        assert.equal((await view()).plan.application.decision.id, latest((await call(developer, 'workspace', { id: refused })).run, 'register')!.id);
        await step('consent');
        await step('consent');
        await step('register');
        const repeat = await call(developer, 'request', { id, action: 'monitor', cursor: 3 });
        const earlier = await call('orbit', 'inspect', { id, requestId: repeat.messageId, csv });
        assert.ok(earlier.qc.findings.some((f: Doc) => f.code === 'DUPLICATE_FILE_OTHER_PROJECT'));
        const seasonal = {
            ...input,
            sites: ['field-042'],
            profiles: ['SOC', 'BIO'],
            clock: 'simulation',
            provider: 'scene-index',
            start: '2028-01-01',
            end: '2028-03-31',
        };
        id = (await call(developer, 'create', seasonal)).id;
        await step('consent', { decline: true });
        assert.equal(next(await view()).action, 'declined');
        await assert.rejects(call(developer, 'request', { id, action: 'register', cursor: 1 }), /Refresh/);
        id = (await call(developer, 'create', seasonal)).id;
        await step('consent');
        await step('register');
        const objectId = latest(await view(), 'register')!.id;
        await call('bharat', 'status', { id, objectId, status: 'suspended', reason: 'Review pending' });
        await assert.rejects(call(developer, 'request', { id, action: 'monitor', cursor: 2 }), /inactive/);
        await call('bharat', 'status', { id, objectId, status: 'active', reason: 'Resolved review' });
        const abandoned = await call(developer, 'request', { id, action: 'monitor', cursor: 2 });
        await assert.rejects(call('ravi', 'withdraw', { id }), /consenting farmer/);
        const withdrawal = await call('meena', 'withdraw', { id });
        assert.deepEqual(await call('meena', 'withdraw', { id }), withdrawal);
        assert.equal(next(await view()).action, 'withdrawn');
        await assert.rejects(call('orbit', 'respond', { id, requestId: abandoned.messageId }), /Participation ended/);
        id = (await call(developer, 'create', seasonal)).id;
        await step('consent');
        await step('register');
        const monitor = await call(developer, 'request', { id, action: 'monitor', cursor: 2 });
        const register = template((await view()).plan, true);
        const partial = { id, requestId: monitor.messageId, asOf: seasonal.start, csv: register.replaceAll(seasonal.end, seasonal.start), version: 0 };
        await assert.rejects(call('orbit', 'respond', partial), /remains open/);
        const saved = await call('orbit', 'draft', partial);
        await assert.rejects(call('orbit', 'draft', partial), /Draft changed/);
        assert.deepEqual((await call('orbit', 'workspace', partial)).draft, saved);
        const file = {
            data: Buffer.from('%PDF-1.4\nsample').toString('base64'),
            name: 'sample.pdf',
            site: 'field-042',
            source: 'Synthetic lab',
            observed: seasonal.end,
        };
        const scenes = replay((await view()).plan);
        scenes[0].cloudPct = 11.5;
        await assert.rejects(call('orbit', 'respond', { ...partial, asOf: seasonal.end, scenes }), /Draft changed/);
        await step('monitor', { asOf: seasonal.end, files: [file], scenes, version: saved.version });
        assert.equal(latest(await view(), 'monitor')!.scenes[0].cloudPct, 11.5);
        const report = await call(developer, 'request', { id, action: 'report', cursor: 3 });
        const preview = await call('terra', 'inspect', { id, requestId: report.messageId });
        assert.equal(preview.files[0].data, file.data);
        await step('report');
        await step('verify', { decisions: { BIO: 'insufficient_evidence' }, findings: { BIO: 'Missing habitat survey' } });
        await step('attest');
        const record = latest(await view(), 'attest')!;
        assert.deepEqual(
            record.quantities.map((r: Doc) => r.code),
            ['SOC']
        );
        assert.equal(record.claims.length, 1);
        assert.equal(record.closure.clock, 'simulation');
        const change = { id, objectId: record.id, status: 'suspended', reason: 'Supporting evidence under review' };
        await assert.rejects(call('audit', 'status', change), /issuing authority/);
        for (const status of ['suspended', 'active', 'revoked']) {
            await call('department', 'status', { ...change, status });
            const bundle = await call('department', 'public', { hash: digest(record) });
            assert.equal(bundle.status.status, status);
            assert.equal((await call(developer, 'workspace', { id })).currentStatus.status, status);
            assert.equal((await verifyBundle(bundle, digest(record), 'department'))['Status signature'], true);
            bundle.status.status = 'forged';
            assert.equal((await verifyBundle(bundle, digest(record), 'department'))['Status signature'], false);
        }
        await assert.rejects(call('department', 'status', { ...change, status: 'active' }), /final/);
        const survey = {
            ...input,
            clock: 'simulation',
            sites: ['survey-142', 'field-044'],
            register: 'canopy',
            profiles: ['SOC'],
            monitor: 'terra',
            report: 'grove',
            start: '2028-01-01',
            end: '2028-06-30',
        };
        id = (await call(developer, 'create', survey)).id;
        await step('consent');
        await step('consent');
        await step('register', {
            decision: 'partially_accepted',
            reasonCode: 'OVERLAPPING_REGISTRATION',
            approvedScope: [{ site: 'field-044', profile: 'SOC' }],
        });
        assert.equal(next(await view()).action, 'registration_partially_accepted');
        const desk = await call(developer, 'workspace', { id });
        assert.equal(desk.pending, null);
        const receipts = desk.journal.filter((e: Doc) => e.overlap);
        assert.equal(receipts.length, 2);
        for (const { overlap } of receipts) {
            verifyProvider(overlap, overlap.registry);
            assert.equal(overlap.matches.length, overlap.registry === 'bharat' ? 1 : 0);
        }
        id = (await call(developer, 'create', { ...survey, revise: id, sites: ['field-044'], confirmScope: true, revisionReason: 'Confirm reduced scope' })).id;
        assert.equal(next(await view()).action, 'consent');
        await step('consent');
        await step('register');
        const plan = (await view()).plan;
        const settings = { scenario: 'monsoon', seed: 77 };
        await step('monitor', { ...settings, asOf: plan.end, csv: generateCSV(plan, template(plan, true), settings) });
        assert.equal(latest(await view(), 'monitor')!.evidenceOrigin.fieldInput, 'generated');
        // Two applications pass screening before either registrar signs.
        const candidates = [];
        for (const registry of ['bharat', 'canopy']) {
            id = (await call(developer, 'create', { ...survey, sites: ['field-044'], profiles: ['BIO'], register: registry, report: 'terra' })).id;
            await step('consent');
            const ack = await call(developer, 'request', { id, action: 'register', cursor: 1 });
            candidates.push({ registry, id, requestId: ack.messageId });
        }
        const decisions = await Promise.allSettled(
            candidates.map((c) => call(c.registry, 'respond', { ...c, decision: 'accepted', reason: 'All checks clear', reasonCode: 'ELIGIBLE' }))
        );
        assert.equal(decisions.filter((d) => d.status === 'fulfilled').length, 1);
        const loser = candidates[decisions.findIndex((d) => d.status === 'rejected')];
        const blocked = await call(loser.registry, 'inspect', loser);
        assert.equal(blocked.findings[0].code, 'OVERLAPPING_REGISTRATION');
        await call(loser.registry, 'respond', {
            ...loser,
            decision: 'rejected',
            reason: 'Another registration covers this scope',
            reasonCode: 'OVERLAPPING_REGISTRATION',
        });
    } finally {
        await stop();
        rmSync(home, { force: true, recursive: true, maxRetries: 3 });
    }
});
