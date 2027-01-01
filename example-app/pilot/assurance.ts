import { randomUUID } from 'node:crypto';
import { digest, hash } from '../server/crypto.ts';
import { assess, check, dateOK, replay } from './profiles.ts';
import { claimSemantics } from '../lib/semantics.ts';
import { syntheticCapture } from '../server/synthetic-capture.ts';
import { developer, latest, next, reportId, who, type Period } from './network.ts';
import type { Doc } from '../lib/model.ts';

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
export function inventory(run: Period, csv: string, assessment: ReturnType<typeof assess>) {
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
    for (const s of replay(run.plan)) append({ ...s, fileDigest: 'sha256:' + hash(capture(s.cloudPct)).toString('hex'), status: 'active' });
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
    const evidence = assess(run.plan, csv, manifest.scenes, claimed);
    assertClear(evidence);
    const at = run.records.indexOf(manifest);
    const current = inventory({ ...run, records: run.records.slice(0, at) }, csv, evidence);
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
    const version = (previous?.version ?? 0) + 1;
    const base = {
        id: uid(),
        periodId: run.id,
        activityId: run.projectId,
        action,
        version,
        issuer: target,
        issuedAt: now(),
        planDigest: digest(plan),
        ...(previous ? { revisionOf: previous.id, supersedes: digest(previous), revisionReason: latest(run, 'verify')?.comment || 'Reassessment' } : {}),
    };
    if (action === 'consent')
        return sign({
            ...base,
            type: 'SubjectAuthorisation',
            subjects: plan.sites.filter((s: Doc) => s.controller === target).map((s: Doc) => s.id),
            purpose: 'Synthetic monitoring and independent review for this period',
            start: plan.start,
            end: plan.end,
        });
    if (action === 'register')
        return sign({
            ...base,
            type: 'RegistrationResult',
            objectId: run.projectId,
            status: 'accepted',
            projectNumber: `${target}-${run.projectId.slice(-8)}`,
            participants: plan.roles,
            authorisations: run.records.map(ref),
            profileVersions: plan.methods.map((m: Doc) => `${m.code}@${m.version}`),
        });
    const manifest = latest(run, 'monitor'),
        report = latest(run, 'report'),
        verification = latest(run, 'verify');
    if (action === 'monitor') {
        const scenes = replay(plan),
            a = assess(plan, csv, scenes);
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
        return sign({
            ...base,
            type: 'EvidenceManifest',
            registration: ref(latest(run, 'register')!),
            scenes,
            subjects: plan.sites.map((s: Doc) => s.id),
            temporal: { start: plan.start, end: plan.end },
            assets: [asset],
            asset,
            limitations: ['Synthetic field observations and simulated satellite readings.'],
            ...inventory(run, csv, a),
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
        const approved = outcome === 'verified_with_qualifications';
        const assessments = a.results.map((r, i) => {
            const value = options.verified?.[r.code] ?? Math.min(r.net, r.claimed);
            check(
                !approved || (Number.isFinite(value) && value >= 0 && value <= Math.min(r.net, r.claimed)),
                `${r.code}: verified quantity must be within both the computed and claimed amounts.`
            );
            return { claim: ref(report!.claims[i]), code: r.code, unit: r.unit, verified: approved ? value : null };
        });
        check(developerSignature?.report.digest === digest(report), 'Developer must sign this report version.');
        return sign({
            ...base,
            type: 'VerificationResult',
            report: ref(report!),
            developerSignature,
            assessments,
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
    return sign({
        ...base,
        type: 'Attestation',
        decision: 'endorsed_with_qualifications',
        scope: 'Fictional programme only. No credits issued.',
        report: ref(report!),
        claims: report!.claims.map(ref),
        verificationResult: ref(verification),
        qualifications: verification.comment,
        quantities: verification.assessments,
        manifest: ref(manifest!),
        evidenceRoot: manifest!.root,
        entriesFrozen: manifest!.entries.length,
        registry: plan.roles.register,
        anchor: 'Not anchored',
    });
}
