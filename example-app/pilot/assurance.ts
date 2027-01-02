import { randomUUID } from 'node:crypto';
import { digest, hash } from '../server/crypto.ts';
import { assess, check, dateOK, sceneIndex } from './profiles.ts';
import { claimSemantics } from '../lib/semantics.ts';
import { syntheticCapture } from '../server/synthetic-capture.ts';
import { developer, latest, next, reportId, who, type Period } from './network.ts';
import type { Doc } from '../lib/model.ts';
import { requireClosed, reviewRows } from './lifecycle.ts';
import { supportingFiles } from './evidence.ts';
import { simulatedPlan } from './simulator.ts';
import { origin } from './providers.ts';
import { responses, reviewActions } from './corrections.ts';

export const uid = () => `urn:uuid:${randomUUID()}`;
export const now = () => new Date().toISOString();
export const ref = (d: Doc) => ({ id: d.id, digest: digest(d) });
export const fileHash = (csv: string) => 'sha256:' + hash(csv).toString('hex');
const rasters = new Map<number, Buffer>();
export function capture(cloud: number) {
    check(Number.isInteger(cloud) && cloud >= 0 && cloud <= 100, 'Invalid cloud cover.');
    if (!rasters.has(cloud)) rasters.set(cloud, syntheticCapture(cloud));
    return rasters.get(cloud)!;
}
export type Sign = (d: Doc, purpose?: string, challenge?: string) => Doc;
export function root(leaves: string[]) {
    check(leaves.length, 'Empty evidence register.');
    let level = leaves;
    while (level.length > 1) {
        const parents = [];
        for (let i = 0; i < level.length; i += 2) parents.push(digest([level[i], level[i + 1] ?? level[i]]));
        level = parents;
    }
    return level[0];
}
// Preserve every earlier entry and append withdrawal events when a snapshot is replaced.
export function inventory(run: Period, csv: string, assessment: ReturnType<typeof assess>, support: Doc[] = [], sources: Doc[] = []) {
    const prior = latest(run, 'monitor');
    const entries: Doc[] = [...(prior?.entries ?? [])];
    function append(data: Doc) {
        const row = { ...data, sequence: entries.length + 1, previousHash: entries.at(-1)?.entryHash ?? null };
        entries.push({ ...row, entryHash: digest(row) });
    }
    if (prior)
        for (const old of prior.entries.slice(prior.activeFrom))
            append({ withdraws: old.sequence, reason: 'Superseded field submission', status: 'withdrawn' });
    const activeFrom = entries.length;
    const fingerprint = fileHash(csv);
    for (const e of assessment.entries)
        append({
            ...e,
            file: 'observations.csv',
            fileDigest: fingerprint,
            status: 'active',
            supportingFixture: e.support === 'none' ? null : { type: e.support, synthetic: true, digest: digest([run.id, e]) },
        });
    for (const s of assessment.scenes)
        append({ ...s, fileDigest: run.plan.provider === 'scene-index' ? digest(s) : 'sha256:' + hash(capture(s.cloudPct)).toString('hex'), status: 'active' });
    for (const item of support) append({ ...item, fileDigest: item.digest, status: 'active' });
    for (const item of sources) append({ file: item.type, fileDigest: digest(item), source: item.issuer, observed: item.issuedAt, status: 'active' });
    return { entries, activeFrom, root: root(entries.map((e) => e.entryHash)) };
}
export function assertClear(a: ReturnType<typeof assess>) {
    check(
        !a.qc.blocking,
        a.qc.findings
            .filter((f) => f.severity === 'Must fix')
            .map((f) => `${f.code}: ${f.detail}`)
            .slice(0, 4)
            .join('; ')
    );
}
export function snapshot(run: Period, csv: string, claimed: Doc = {}) {
    const manifest = latest(run, 'monitor')!;
    check(fileHash(csv) === manifest.asset.digest, 'DIGEST_MISMATCH: evidence bytes differ from the signed file.');
    const evidence = assess(simulatedPlan(run.plan, manifest.evidenceOrigin), csv, manifest.scenes, claimed);
    if (run.plan.evidenceProfile)
        check(
            digest(origin(run.plan, manifest.evidenceOrigin, csv, manifest.evidenceOrigin.generatedAt)) === digest(manifest.evidenceOrigin),
            'Wrong evidence origin.'
        );
    assertClear(evidence);
    const at = run.records.indexOf(manifest);
    const current = inventory({ ...run, records: run.records.slice(0, at) }, csv, evidence, manifest.support, manifest.sources);
    check(
        current.root === manifest.root && digest(current.entries) === digest(manifest.entries) && current.activeFrom === manifest.activeFrom,
        'Evidence register does not reproduce.'
    );
    return evidence;
}
export function reproduce(run: Period, csv: string) {
    const report = latest(run, 'report')!;
    const amounts = Object.fromEntries(report.claims.map((c: Doc) => [c.profile, c.statement.object.claimed]));
    const a = snapshot(run, csv, amounts);
    check(
        digest(report.parameters) === digest(a.parameters) &&
            digest(report.qc.result) === digest(a.qc) &&
            report.qc.evidenceRoot === latest(run, 'monitor')!.root &&
            report.claims.length === a.results.length,
        'Stale QC or parameter values.'
    );
    for (const [i, result] of a.results.entries()) {
        const claim = report.claims[i];
        check(
            claim.profile === result.code && digest(result) === digest(claim.statement.object) && claim.evidence[0].digest === digest(latest(run, 'monitor')),
            'CALCULATION_MISMATCH: report cannot be reproduced.'
        );
    }
    return a;
}
export function declaration(run: Period, sign: Sign) {
    return sign({
        id: uid(),
        type: 'DeveloperDeclaration',
        issuer: developer,
        periodId: run.id,
        report: ref(latest(run, 'report')!),
        issuedAt: now(),
        statement: 'I declare this evidence complete, collected under the plan and not claimed elsewhere in this simulation.',
    });
}
export function issue(run: Period, options: Doc, csv: string, sign: Sign, developerSignature?: Doc) {
    const { action, target } = next(run),
        { plan } = run;
    const previous = run.records.findLast((r) => r.action === action && r.issuer === target);
    const closure = ['monitor', 'report', 'verify', 'attest'].includes(action)
        ? requireClosed(plan, action === 'monitor' ? options.asOf : latest(run, 'monitor')?.closure?.asOf)
        : undefined;
    const version = (previous?.version ?? 0) + 1;
    const evidenceOrigin = action === 'monitor' ? options.evidenceOrigin : latest(run, 'monitor')?.evidenceOrigin;
    const base = {
        id: uid(),
        periodId: run.id,
        activityId: run.projectId,
        action,
        version,
        issuer: target,
        issuedAt: now(),
        ...(closure ? { closure } : {}),
        ...(closure && plan.evidenceProfile ? { evidenceOrigin } : {}),
        ...(plan.evidenceProfile && ['monitor', 'report'].includes(action) ? { responses: responses(run, action, options) } : {}),
        planDigest: digest(plan),
        ...(previous ? { revisionOf: previous.id, supersedes: digest(previous), revisionReason: latest(run, 'verify')?.comment || 'Reassessment' } : {}),
    };
    if (action === 'consent')
        return sign({
            ...base,
            type: 'SubjectAuthorisation',
            decision: options.decline === true ? 'declined' : 'granted',
            subjects: plan.sites.filter((s: Doc) => s.controller === target).map((s: Doc) => s.id),
            purpose: 'Synthetic monitoring and independent review for this period',
            start: plan.start,
            end: plan.end,
        });
    if (action === 'register')
        return sign({
            ...base,
            type: options.registration?.decision === 'under_review' ? 'RegistrationReview' : 'RegistrationResult',
            objectId: run.projectId,
            ...(options.registration ?? { status: 'accepted' }),
            ...(!options.registration || options.registration.decision === 'accepted' ? { projectNumber: `${target}-${run.projectId.slice(-8)}` } : {}),
            participants: plan.roles,
            authorisations: run.records.map(ref),
            profileVersions: plan.methods.map((m: Doc) => `${m.code}@${m.version}`),
        });
    const manifest = latest(run, 'monitor'),
        report = latest(run, 'report'),
        verification = latest(run, 'verify');
    if (action === 'monitor') {
        const files = supportingFiles(plan, options.files, options.asOf);
        const model = simulatedPlan(plan, evidenceOrigin);
        const scenes = sceneIndex(model, options.scenes),
            a = assess(model, csv, scenes);
        assertClear(a);
        const asset = {
            id: uid(),
            name: 'observations.csv',
            mediaType: 'text/csv',
            custodian: target,
            sizeBytes: Buffer.byteLength(csv),
            accessService: '/evidence/access-grants',
            digest: fileHash(csv),
        };
        const attachments = files.map((f) => ({ id: uid(), custodian: target, accessService: asset.accessService, ...f.descriptor }));
        const support = files.map((f, i) => ({ ...f.metadata, assetId: attachments[i].id, file: f.descriptor.name }));
        return sign({
            ...base,
            type: 'EvidenceManifest',
            registration: ref(latest(run, 'register')!),
            scenes,
            subjects: plan.sites.map((s: Doc) => s.id),
            temporal: { start: plan.start, end: plan.end },
            assets: [asset, ...attachments],
            support,
            asset,
            limitations: ['Synthetic field observations and simulated satellite readings.'],
            ...(plan.evidenceProfile ? { sources: options.sources } : {}),
            ...inventory(run, csv, a, support, options.sources),
        });
    }
    if (action === 'report') {
        const a = snapshot(run, csv, options.claimed);
        const claims = a.results.map((result) =>
            sign({
                id: uid(),
                type: ['Claim', result.unit === 'tCO2e' ? 'CarbonOutcomeClaim' : 'ObservationClaim'],
                issuer: target,
                issuedAt: base.issuedAt,
                activityId: run.projectId,
                periodId: run.id,
                profile: result.code,
                ...(plan.evidenceProfile ? { evidenceOrigin } : {}),
                version,
                subject: { type: 'ParcelGroup', ids: plan.sites.map((s: Doc) => s.id) },
                temporal: { start: plan.start, end: plan.end },
                methodologyReference: { id: `urn:open-dmrv:pilot:${result.code}`, version: '1.0' },
                ...(result.code === 'SOC'
                    ? claimSemantics(
                          run.projectId,
                          manifest!.id + ':series',
                          undefined,
                          result.working.map((w: Doc) => w.values.depth)
                      )
                    : {}),
                planDigest: base.planDigest,
                statement: { predicate: `urn:open-dmrv:outcomes:${result.kind}`, object: result },
                evidence: [ref(manifest!)],
                limitations: [
                    'Synthetic observations and simplified method. No certification or issuance.',
                    'Satellite series provides context, not proof of carbon impact.',
                ],
                ...(report
                    ? {
                          revisionOf: report.claims.find((c: Doc) => c.profile === result.code).id,
                          supersedes: digest(report.claims.find((c: Doc) => c.profile === result.code)),
                          revisionReason: base.revisionReason,
                      }
                    : {}),
            })
        );
        return sign({
            ...base,
            type: 'PeriodReport',
            reportId: reportId(run, version),
            previousPeriod: run.previous,
            claims,
            preparedBy: who(target).name,
            parameters: a.parameters,
            qc: { id: uid(), runAt: base.issuedAt, evidenceRoot: manifest!.root, result: a.qc },
        });
    }
    const a = reproduce(run, csv);
    if (action === 'verify') {
        const { outcome, comment, repeat, visit } = options;
        check(['verified_with_qualifications', 'changes_requested', 'rejected'].includes(outcome), 'Choose a review outcome.');
        check(typeof comment === 'string' && comment.trim().length >= 3 && comment.length <= 1000, 'Record findings or qualifications (3–1,000 characters).');
        if (outcome === 'changes_requested') check(['monitor', 'report'].includes(repeat), 'Choose the step to repeat.');
        if (visit) check(dateOK(visit) && visit >= plan.start && visit <= now().slice(0, 10), 'Choose a site visit between monitoring start and today.');
        const claimDecisions = reviewRows(report!, options);
        const assessments = a.results.map((r, i) => ({ claim: ref(report!.claims[i]), code: r.code, unit: r.unit, verified: claimDecisions[i].verified }));
        check(developerSignature?.report.digest === digest(report), 'Developer must sign this report version.');
        return sign({
            ...base,
            type: 'VerificationResult',
            report: ref(report!),
            developerSignature,
            assessments,
            claimDecisions,
            ...(plan.evidenceProfile ? { actions: reviewActions(run, options, base.issuedAt) } : {}),
            accreditation: who(target).accreditation,
            independentOf: [...new Set([developer, plan.roles.report, plan.roles.monitor])],
            procedure: 'pilot-qc/1 + independent replay',
            statement: 'Independent review of plan, current register, QC and calculations. Synthetic data only.',
            outcome,
            comment,
            siteVisit: visit || 'Remote only',
            ...(outcome === 'changes_requested' ? { repeat } : {}),
        });
    }
    check(
        action === 'attest' && verification?.outcome === 'verified_with_qualifications' && verification.report.digest === digest(report),
        'Only a current accepted review may be endorsed.'
    );
    const accepted = verification.assessments.filter((x: Doc) => x.verified !== null);
    check(accepted.length, 'No accepted quantities to endorse.');
    return sign({
        ...base,
        type: 'Attestation',
        decision: 'endorsed_with_qualifications',
        scope: 'Fictional programme only. No credits issued.',
        report: ref(report!),
        claims: accepted.map((x: Doc) => x.claim),
        verificationResult: ref(verification),
        qualifications: verification.comment,
        quantities: accepted,
        manifest: ref(manifest!),
        evidenceRoot: manifest!.root,
        entriesFrozen: manifest!.entries.length,
        registry: plan.roles.register,
        anchor: 'Not anchored',
    });
}
