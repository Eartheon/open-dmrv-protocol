import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { launch } from '../pilot/launch.ts';
import { developer, next, port, latest, parties, type Period } from '../pilot/network.ts';
import { template, profiles } from '../pilot/profiles.ts';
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
        let { id } = await call(developer, 'create', input);
        assert.deepEqual(await call('meena', 'list'), []);
        assert.equal((await call(developer, 'list'))[0].id, id);
        const view = async (): Promise<Period> => (await call(developer, 'workspace', { id })).run;
        async function step(expected: string, extra: Doc = {}) {
            const run = await view(),
                { action, target } = next(run);
            assert.equal(action, expected);
            const req = { id, action, cursor: run.records.length, confirm: true };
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
        await step('verify', { outcome: 'changes_requested', repeat: 'monitor' });
        for (const a of ['monitor', 'report', 'verify', 'attest']) await step(a);
        const run = await view(),
            att = latest(run, 'attest')!;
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
        for (const a of ['consent', 'consent', 'register', 'monitor', 'report']) await step(a);
        await step('verify', { outcome: 'changes_requested', repeat: 'report' });
        await step('report');
        await step('verify', { outcome: 'rejected' });
        const rejected = await view();
        assert.equal(next(rejected).action, 'rejected');
        assert.equal(latest(rejected, 'monitor')!.version, 1);
        assert.equal(latest(rejected, 'report')!.version, 2);
        assert.equal(latest(rejected, 'report')!.previousPeriod.digest, digest(latest(run, 'report')));
        await assert.rejects(call(developer, 'request', { id, action: 'attest', cursor: rejected.records.length }), /Refresh/);
        id = (await call(developer, 'create', { ...input, monitor: 'terra' })).id;
        for (const a of ['consent', 'consent', 'register']) await step(a);
        const pending = await call(developer, 'request', { id, action: 'monitor', cursor: 3 });
        const duplicate = await call('terra', 'inspect', { id, requestId: pending.messageId, csv });
        assert.equal(duplicate.qc.findings[0].code, 'DUPLICATE_FILE_OTHER_PROJECT');
        assert.equal((await call('terra', 'list')).length, 3);
        assert.equal((await call('canopy', 'list')).length, 1);
        assert.equal((await call('meena', 'list')).length, 3);
        assert.deepEqual(await call('grove', 'list'), []);
    } finally {
        await stop();
        rmSync(home, { force: true, recursive: true, maxRetries: 3 });
    }
});
