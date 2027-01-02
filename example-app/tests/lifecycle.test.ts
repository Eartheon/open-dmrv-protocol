import assert from 'node:assert/strict';
import test from 'node:test';
import { calendar, conflicts, monitoring, requireClosed, reviewRows } from '../pilot/lifecycle.ts';
import { draft, supportingFiles } from '../pilot/evidence.ts';
import { makePlan, validatePlan } from '../pilot/network.ts';
import { defaultPolicy, rules, evaluateRegistration, decisionFields, minimumEnd } from '../pilot/registration.ts';
import { template, sceneIndex, replay } from '../pilot/profiles.ts';

const cycle = { crop: 'Rice', sowing: '2033-02-01', harvest: '2033-04-20' };
const input = {
    name: 'Future season',
    sites: ['field-042'],
    profiles: ['AWD'],
    register: 'bharat',
    verify: 'audit',
    report: 'delta',
    monitor: 'terra',
    start: '2033-02-01',
    end: '2033-04-30',
    creditStart: '2033-01-01',
    creditEnd: '2034-12-31',
    projectStart: '2032-01-01',
    projectEnd: '2035-01-01',
    buffer: 10,
    cropCycles: [cycle],
};
const plan = makePlan(input);
const simulation = makePlan({ ...input, clock: 'simulation' });
test('Programme duration is inclusive and uses calendar months across leap days', () => {
    assert.equal(minimumEnd('2024-01-01', 12), '2024-12-31');
    assert.equal(minimumEnd('2024-01-31', 1), '2024-02-29');
    assert.equal(minimumEnd('2025-01-15', 3), '2025-04-14');
    assert.equal(minimumEnd('2024-02-29', 12), '2025-02-28');
});
test('Only affected parcel/profile combinations are excluded, with area and duration reevaluated on partial approval', () => {
    const proposal = makePlan({ ...input, profiles: ['AWD', 'ARR'], sites: ['field-042', 'field-043'] });
    const policy = { version: 'bharat.2', rules: { ...defaultPolicy('bharat'), minimumMonths: 3 } };
    const matches = conflicts(proposal, [{ id: 'prior', plan, records: [] }]);
    const assessment = evaluateRegistration(proposal, policy, matches, input.start);
    assert.deepEqual(
        assessment.cells.map((c) => c.eligible),
        [false, true, true, true]
    );
    const decision = { decision: 'partially_accepted', reason: 'Reduce scope', reasonCode: 'SCOPE_REDUCTION' };
    const offer = (site: string, profile: string) => decisionFields(proposal, assessment, { ...decision, approvedScope: [{ site, profile }] });
    assert.throws(() => offer('field-042', 'AWD'), /mandatory/);
    assert.equal(offer('field-042', 'ARR').status, 'accepted_with_conditions');
    assert.equal(offer('field-043', 'AWD').approvedScope.length, 1);
    assert.throws(
        () => decisionFields(proposal, assessment, { ...decision, approvedScope: assessment.cells.filter((c) => c.eligible) }),
        /every selected parcel/
    );
    const higher = evaluateRegistration(proposal, { ...policy, rules: { ...policy.rules, minimumHa: 25 } }, matches, input.start);
    assert.throws(() => decisionFields(proposal, higher, { ...decision, approvedScope: [{ site: 'field-043', profile: 'AWD' }] }), /mandatory/);
});
test('Programme controls independently restrict profile, verifier, retrospective start and stacking', () => {
    const proposal = makePlan({ ...input, profiles: ['AWD', 'SOC'] });
    const options = { ...defaultPolicy('bharat'), profiles: ['AWD'], verifiers: ['india'], allowMultiple: false, allowRetrospective: false };
    assert.throws(() => rules('bharat', { ...options, verifiers: ['proof'] }), /authorised/);
    const assessment = evaluateRegistration(proposal, { rules: rules('bharat', options) }, [], input.end);
    assert.deepEqual(
        assessment.findings.map((f) => f.code),
        ['MINIMUM_DURATION', 'RETROSPECTIVE_PERIOD', 'VERIFIER_NOT_APPROVED', 'PROFILE_NOT_APPROVED', 'SINGLE_PROFILE']
    );
});
test('Scene imports are pinned to parcel geometry, acquisition date, processing and monthly coverage', () => {
    const imported = { ...plan, provider: 'scene-index' };
    const scenes = replay(imported);
    assert.equal(sceneIndex(imported, [...scenes].reverse())[0].observed, plan.start);
    assert.throws(() => sceneIndex(imported, scenes.slice(1)), /exactly one/);
    for (const bad of [{ footprint: {} }, { ndvi: 2 }, { acquiredAt: '2020-01-01T00:00:00Z' }, { processing: '' }]) {
        assert.throws(() => sceneIndex(imported, [{ ...scenes[0], ...bad }, ...scenes.slice(1)]));
    }
});

test('The end date is inclusive in India; a caller cannot advance the real clock', () => {
    const midnight = Date.parse('2033-04-30T18:30:00Z');
    assert.equal(monitoring(plan, undefined, Date.parse('2027-01-01')).stage, 'Scheduled');
    assert.throws(() => requireClosed(plan, '2034-01-01', midnight - 1), /remains open/);
    assert.deepEqual(requireClosed(plan, undefined, midnight), { clock: 'realtime', asOf: '2033-05-01' });
});
test('Calendar enforces lifetime, crediting, observation and crop boundaries', () => {
    assert.throws(() => calendar({ ...input, projectStart: plan.start }), /lifetime/);
    assert.throws(() => calendar({ ...input, cropCycles: [cycle, cycle] }), /overlap/);
    assert.throws(() => calendar({ ...input, cropCycles: [{ ...cycle, harvest: '2033-05-01' }] }), /crop cycle/);
    assert.deepEqual(validatePlan(plan), plan);
    const { clock, cropCycles, projectStart, projectEnd, provider, evidenceProfile, ...prior } = plan;
    assert.deepEqual(validatePlan(prior), prior);
});
test('Simulated coverage and drafts advance by day and preserve the real signing clock', () => {
    const csv = template(simulation, true);
    assert.equal(monitoring(simulation, '2033-03-20').available, 2);
    assert.equal(monitoring(simulation, '2033-04-21').harvests, 1);
    assert.throws(() => draft(simulation, { csv, asOf: '2033-03-20' }), /elapsed/);
    const saved = draft(simulation, { csv: csv.replaceAll(plan.end, '2033-03-10'), asOf: '2033-03-20' });
    assert.throws(() => draft(simulation, { csv, asOf: '2033-03-01' }, saved), /backwards/);
    assert.throws(() => requireClosed(simulation, '2033-04-29'), /open/);
    assert.deepEqual(requireClosed(simulation, plan.end), { clock: 'simulation', asOf: plan.end });
});
test('Overlap requires common parcels, profiles and intersecting inclusive dates', () => {
    const record = { plan, records: [] };
    assert.equal(conflicts(plan, [record]).length, 1);
    assert.equal(conflicts({ ...plan, profiles: ['BIO'] }, [record]).length, 0);
    assert.equal(conflicts({ ...plan, start: '2033-05-01' }, [record]).length, 0);
    assert.equal(conflicts(plan, [{ ...record, records: [{ decision: 'withdrawn' }] }]).length, 0);
});
test('Supporting bytes are checked against file headers and elapsed scope', () => {
    const file = { name: 'lab.pdf', observed: plan.end, source: 'Lab sample', site: 'field-042', data: Buffer.from('%PDF-1.4\nsample').toString('base64') };
    assert.equal(supportingFiles(simulation, [file], plan.end)[0].descriptor.mediaType, 'application/pdf');
    assert.throws(() => supportingFiles(simulation, [file], plan.start), /elapsed/);
    assert.throws(() => supportingFiles(simulation, [file, file], plan.end), /Repeated/);
    assert.throws(() => supportingFiles(simulation, [{ ...file, name: 'lab.png' }], plan.end), /header/);
});
test('A qualified review needs an accepted claim; excluded claims have no quantity', () => {
    const report = { claims: ['AWD', 'BIO'].map((code) => ({ statement: { object: { code, claimed: 5, net: 4 } } })) };
    const opts = { outcome: 'verified_with_qualifications', comment: 'Evidence reviewed', decisions: { BIO: 'insufficient_evidence' } };
    assert.deepEqual(
        reviewRows(report, opts).map((x) => x.verified),
        [4, null]
    );
    assert.throws(() => reviewRows(report, { ...opts, decisions: { ...opts.decisions, AWD: 'rejected' } }), /No claims remain/);
});
