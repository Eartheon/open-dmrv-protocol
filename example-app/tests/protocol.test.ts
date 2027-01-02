import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalize, keypair, signObject, verifyObject, digest, hash } from '../server/crypto.ts';
import { assess, fields, months, profiles, replay, template } from '../pilot/profiles.ts';
import { capture, root } from '../pilot/assurance.ts';
import { verbs, makePlan } from '../pilot/network.ts';
import { claimSemantics, claimContext, ontologyTerms } from '../lib/semantics.ts';
import { areaHa, parcels } from '../lib/model.ts';

const input = {
    name: 'Field test',
    start: '2024-01-23',
    end: '2024-06-10',
    creditStart: '2024-01-01',
    creditEnd: '2029-01-01',
    register: 'bharat',
    monitor: 'terra',
    report: 'terra',
    verify: 'audit',
    buffer: 10,
    sites: ['field-042'],
    profiles: ['SOC'],
};
const plan = makePlan(input),
    csv = template(plan, true),
    scenes = replay(plan);
const evaluate = (text = csv) => assess(plan, text, scenes);
const codes = (text: string) => evaluate(text).qc.findings.map((x) => x.code);
test('JCS handles key ordering, ECMAScript numbers and Unicode deterministically', () => {
    assert.equal(canonicalize({ z: -0, a: 'soil', b: 1e-7 }), '{"a":"soil","b":1e-7,"z":0}');
    assert.equal(digest({ b: 2, a: 1 }), digest({ a: 1, b: 2 }));
});
test('Invalid I-JSON values are rejected', () => {
    for (const v of [NaN, Infinity, undefined, '\ud800', new Date()]) assert.throws(() => canonicalize(v));
});
test('P-256 proofs detect protected-value changes', () => {
    const keys = keypair(),
        doc = signObject({ id: 'claim', value: 10 }, keys.privateKey, 'key-1');
    assert.equal(verifyObject(doc, keys.publicKey), true);
    doc.value = 100;
    assert.equal(verifyObject(doc, keys.publicKey), false);
});
test('Proof purpose, challenge and domain are also signed', () => {
    const keys = keypair(),
        original = signObject({ id: 'request' }, keys.privateKey, 'key-1', 'authentication', 'message-1');
    for (const field of ['proofPurpose', 'challenge', 'domain']) {
        const changed = structuredClone(original);
        changed.proof[field] = 'forged';
        assert.equal(verifyObject(changed, keys.publicKey), false);
    }
});
test('A valid outer signature does not repair a tampered inner claim', () => {
    const reporter = keypair(),
        verifier = keypair();
    const claim = signObject({ id: 'claim', value: 10 }, reporter.privateKey, 'reporter');
    claim.value = 100;
    const request = signObject({ id: 'verify-request', message: { claim } }, verifier.privateKey, 'verifier');
    assert.equal(verifyObject(request, verifier.publicKey), true);
    assert.equal(verifyObject(request.message.claim, reporter.publicKey), false);
});
test('An honestly signed wrong quantity remains cryptographically valid', () => {
    const keys = keypair(),
        correct = evaluate().results[0],
        doc = signObject({ value: correct.net + 100 }, keys.privateKey, 'reporter');
    assert.equal(verifyObject(doc, keys.publicKey), true);
    assert.equal(assess(plan, csv, scenes, { SOC: doc.value }).qc.blocking, true);
});
test('Exact asset bytes have different hashes after tampering', () => {
    assert.notEqual(hash(csv).toString('hex'), hash(csv.replace('1.2', '9.2')).toString('hex'));
});
test('Illustrative stock calculation has reproducible units and deductions', () => {
    const r = evaluate().results[0];
    assert.equal(r.gross, 276.80195);
    assert.equal(r.net, 249.121755);
    assert.equal(r.unit, 'tCO2e');
});
test('Missing and malformed observations fail with a monitoring correction', () => {
    assert.throws(() => evaluate('incorrect header\n'), /header/);
    assert.ok(codes(csv.replace('1.3', '-1')).includes('VALUE_OUT_OF_RANGE'));
    assert.ok(codes(template(plan, false)).includes('REQUIRED_PARAM_MISSING'));
    assert.throws(() => evaluate(csv.replace('field-042', 'field-043')), /parcel/);
});
test('Map polygons use real geographic coordinates and derived hectares', () => {
    for (const p of parcels) {
        assert.ok(areaHa(p.geometry) > 10);
        assert.ok(areaHa(p.geometry) < 50);
        assert.ok(p.geometry.coordinates[0].every(([lon, lat]) => lon > 79 && lon < 80 && lat > 10 && lat < 11));
    }
});
test('Claim structure uses exact AgrO, ENVO and RESEO types and relationships', () => {
    const claim = claimSemantics('urn:subject:1', 'urn:asset:1');
    assert.equal(claim.agronomicContext!.equipment.type, 'agro:00000416');
    assert.equal(claim.environmentalContext.material.type, 'envo:00001998');
    assert.equal(claim.remoteSensingContext!.product.type, 'reseo:Sentinel2Product');
    assert.deepEqual(claim.remoteSensingContext!.product.hasDataSource.type, ['reseo:DataSource', 'reseo:Sentinel2']);
    assert.equal(claimContext.hasDataSource['@id'], 'reseo:hasDataSource');
    assert.deepEqual([...new Set(ontologyTerms.map((t) => t.ontology))], ['AgrO', 'ENVO', 'RESEO']);
});
test('Five actions; one party can monitor and report but cannot verify itself', () => {
    assert.deepEqual(verbs, ['register', 'monitor', 'report', 'verify', 'attest']);
    assert.equal(plan.roles.monitor, plan.roles.report);
    assert.throws(() => makePlan({ ...input, verify: 'terra' }), /independent/);
    assert.throws(() => makePlan({ ...input, report: 'grove' }), /authorised/);
});
test('Dates include partial months; empty browser inputs do not throw', () => {
    assert.deepEqual(months({ ...plan, start: '' }), []);
    assert.deepEqual(months(plan), ['2024-01-23', '2024-02-01', '2024-03-01', '2024-04-01', '2024-05-01', '2024-06-01']);
    assert.throws(() => makePlan({ ...input, end: '2024-02-30' }), /period/);
    assert.throws(() => makePlan({ ...input, end: '2027-02-01' }), /period/);
});
test('Missing, duplicated or altered scenes block completion for any parcel', () => {
    const p = { ...plan, sites: fields },
        s = replay(p);
    assert.equal(s.length, fields.length * 6);
    for (const broken of [s.slice(1), [...s, s[0]], [{ ...s[0], ndvi: 0 }, ...s.slice(1)]]) {
        assert.equal(assess(p, template(p, true), broken).qc.findings[0].code, 'SATELLITE_COVERAGE');
    }
});
test('Cloud masks are deterministic PNG fixtures', () => {
    assert.equal(capture(10).toString('ascii', 1, 4), 'PNG');
    assert.deepEqual(capture(10), capture(10));
    assert.notDeepEqual(capture(10), capture(11));
});
test('Evidence tree commits to order and duplicates an odd last node', () => {
    assert.equal(root(['a', 'b', 'c']), digest([digest(['a', 'b']), digest(['c', 'c'])]));
    assert.notEqual(root(['a', 'b']), root(['b', 'a']));
    assert.throws(() => root([]));
});
for (const [change, code] of [
    [csv.replace(',%,', ',ha,'), 'UNIT_MISMATCH'],
    [csv.replace(',lab', ',none'), 'MISSING_SUPPORTING_EVIDENCE'],
    [csv.replace('10.772050', '12.772050'), 'GEO_OUTSIDE_SITE'],
    [csv.replace('10.772050', ''), 'GEO_MISSING'],
    [csv.replace(plan.end, '2023-06-01'), 'OBSERVED_OUTSIDE_PERIOD'],
    [csv.replace('1.2,%', '0.5,%'), 'NEGATIVE_RESULT'],
])
    test('QC rejects ' + code, () => assert.ok(codes(change).includes(code)));
test('Repeated numeric rows count once and incur a single warning penalty', () => {
    const row = csv.split('\r\n')[1].replace('1.1,%', '1.10,%');
    const a = evaluate(csv + row + '\n' + row);
    assert.deepEqual(a.results, evaluate().results);
    assert.equal(a.qc.score, 95);
});
test('Distinct Must fix codes cost 15 points each, notes cost zero', () => {
    assert.equal(evaluate(csv.replaceAll(',lab', ',none').replaceAll(',%,', ',kg,')).qc.score, 70);
    const a = assess(plan, csv, scenes, { SOC: 1 });
    assert.equal(a.qc.score, 100);
    assert.equal(a.qc.findings[0].severity, 'Note');
});
test('Grid meter gaps and outliers are visible', () => {
    const p = makePlan({ ...input, profiles: ['RENEWABLE-GRID'] });
    const data = template(p, true).split('\r\n');
    data.splice(1, 2);
    for (const [i, n] of [50, 52, 54, 900].entries()) data[i + 1] = data[i + 1].replace(',55,', `,${n},`);
    assert.deepEqual(
        assess(p, data.join('\n'), scenes).qc.findings.map((f) => f.code),
        ['DATA_GAP', 'OUTLIER']
    );
});
test('All nine methods produce distinct outcomes without a combined total', () => {
    const p = makePlan({ ...input, profiles: Object.keys(profiles) });
    const a = assess(p, template(p, true), scenes);
    assert.equal(a.qc.blocking, false);
    assert.equal(a.results.length, 9);
    assert.deepEqual(
        a.results.filter((r) => r.unit === 'ha').map((r) => [r.code, r.net, r.buffer]),
        [
            ['REGEN', 4, 0],
            ['BIO', 2, 0],
        ]
    );
    assert.equal(a.results.find((r) => r.code === 'RENEWABLE-GRID')!.net, 213.84);
});
