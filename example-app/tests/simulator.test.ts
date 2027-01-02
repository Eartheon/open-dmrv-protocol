import test from 'node:test';
import assert from 'node:assert/strict';
import { assess, replay, template, fields, profiles } from '../pilot/profiles.ts';
import { makePlan, validatePlan } from '../pilot/network.ts';
import { overlapHa, contains } from '../pilot/spatial.ts';
import { simulatedPlan, generateCSV } from '../pilot/simulator.ts';
import { reviewActions } from '../pilot/corrections.ts';
import type { Doc } from '../lib/model.ts';

const input = {
    name: 'Summer rice',
    start: '2026-03-01',
    end: '2026-08-31',
    creditStart: '2026-01-01',
    creditEnd: '2027-01-01',
    sites: ['field-042'],
    register: 'bharat',
    monitor: 'terra',
    report: 'delta',
    verify: 'audit',
    profiles: Object.keys(profiles),
    buffer: 10,
    cropCycles: [{ crop: 'Rice', sowing: '2026-03-01', harvest: '2026-07-01' }],
};
const plan = makePlan(input);
function exercise(scenario: string, seed = 42) {
    const p = simulatedPlan(plan, { scenario, seed });
    const csv = generateCSV(p, template(p, true), p);
    const result = assess(p, csv, replay(p));
    return { ...result, csv, codes: result.qc.findings.map((f) => f.code) };
}
test('Seeds reproduce field and seasonal satellite series; growth follows the crop calendar', () => {
    const a = exercise('seasonal');
    assert.deepEqual(a, exercise('seasonal'));
    assert.equal(a.qc.blocking, false);
    assert.notEqual(a.csv, exercise('seasonal', 43).csv);
    assert.ok(a.scenes[2].ndvi > a.scenes[0].ndvi && a.scenes[2].ndvi > a.scenes[4].ndvi);
    assert.ok(exercise('revised').scenes.every((s: Doc, i: number) => s.supersedesProduct === a.scenes[i].product));
    assert.throws(() => exercise('unknown'));
    assert.throws(() => exercise('seasonal', -2));
    const { evidenceProfile, ...old } = plan;
    assert.deepEqual(validatePlan(old), old);
});
test('Scenario failures and cloud exclusion change QC and usable samples', () => {
    for (const [scenario, code] of Object.entries({
        gap: 'SATELLITE_COVERAGE',
        missing: 'REQUIRED_PARAM_MISSING',
        boundary: 'GEO_OUTSIDE_SITE',
        conflict: 'CONFLICTING_MEASUREMENT',
    })) {
        const a = exercise(scenario);
        assert.equal(a.qc.blocking, true);
        assert.ok(a.codes.includes(code));
    }
    const rain = exercise('monsoon');
    assert.ok(rain.codes.includes('CLOUD_MASK'));
    assert.equal(rain.parameters.find((p) => p.key === 'ndvi')!.readings, 4);
    assert.equal(rain.qc.blocking, false);
    const dup = exercise('duplicate');
    assert.ok(dup.codes.includes('DUPLICATE_FILE'));
    assert.deepEqual(dup.results, exercise('seasonal').results);
});
test('Intersection distinguishes a different survey, disjoint parcels and boundary contact', () => {
    const [a, b, , west] = fields;
    const area = overlapHa(a.geometry, west.geometry);
    assert.ok(area > 0 && area < west.hectares);
    assert.ok(Math.abs(area - overlapHa(west.geometry, a.geometry)) < 1e-7);
    assert.equal(overlapHa(a.geometry, b.geometry), 0);
    const square = (x: number) => ({
        type: 'Polygon',
        coordinates: [
            [
                [x, 0],
                [x + 1, 0],
                [x + 1, 1],
                [x, 1],
                [x, 0],
            ],
        ],
    });
    assert.equal(overlapHa(square(0), square(1)), 0);
    assert.ok(contains(a.geometry, a.centre));
    assert.throws(() => makePlan({ ...input, sites: [a.id, west.id] }), /Overlapping/);
});
test('Blocking findings need correction; observations and forward actions are non-blocking', () => {
    const run = {
        plan,
        id: 'p',
        projectId: 'project',
        createdAt: '',
        previous: null,
        records: [
            { action: 'monitor', root: 'root' },
            { action: 'report', id: 'r', claims: [{ id: 'c', profile: 'SOC' }] },
        ],
    };
    const f = { kind: 'CAR', profile: 'SOC', severity: 'major', description: 'Check the sample', due: '2027-03-01' };
    const check = (items: Doc[], outcome = 'verified_with_qualifications') =>
        reviewActions(run, { outcome, repeat: 'monitor', newFindings: items }, '2027-01-01T00:00:00Z');
    assert.throws(() => check([f]), /require changes/);
    assert.throws(() => check([], 'changes_requested'), /Add a corrective/);
    assert.throws(() => check([{ ...f, due: '2024-01-01' }], 'changes_requested'), /due date/);
    assert.equal(check([f], 'changes_requested')[0].assignee, 'terra');
    assert.deepEqual(
        check([
            { ...f, kind: 'FAR' },
            { ...f, kind: 'OBS' },
        ]).map((x) => x.status),
        ['forward', 'noted']
    );
});
