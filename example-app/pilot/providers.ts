import type { Doc } from '../lib/model.ts';
import { digest, hash } from '../server/crypto.ts';
import { check, template } from './profiles.ts';
import { generateCSV, simulation } from './simulator.ts';
import type { Period } from './network.ts';

export function origin(plan: Doc, settings: Doc, csv: string, generatedAt: string) {
    const options = simulation(plan, settings);
    return {
        type: 'synthetic',
        provider: 'open-dmrv-simulator',
        generatorVersion: '2.0.0',
        ...options,
        generatedAt,
        fieldInput: csv === generateCSV(plan, template(plan, true), options) ? 'generated' : 'supplied',
        satelliteInput: plan.provider,
    };
}
type Batch = { run: Period; version: number; origin: Doc; csvDigest: string; entries: Doc[]; scenes: Doc[] };
export interface EvidenceProvider {
    issuer: string;
    type: string;
    instrument: string;
    observations: (data: Batch) => Doc[];
}
// Only fields from the canonical CSV are copied; the monitor adds register
// sequence numbers and hashes later. A laboratory sample starts in field custody.
const sampleId = (data: Batch, r: Doc) => 'S-' + digest([data.run.id, data.version, r.site, r.profile, r.observed, r.row]).slice(7, 23);
function reading(r: Doc) {
    const { row, site, profile, key, value, unit, observed, lat, lon, support } = r;
    return { row, site, profile, key, value, unit, observed, lat, lon, support };
}
export const providers: EvidenceProvider[] = [
    {
        issuer: 'field',
        type: 'FieldCollection',
        instrument: 'DEMO-GPS-12',
        observations: (data) =>
            data.entries.map((r) =>
                r.support === 'lab'
                    ? {
                          sampleId: sampleId(data, r),
                          site: r.site,
                          profile: r.profile,
                          key: r.key,
                          observed: r.observed,
                          lat: r.lat,
                          lon: r.lon,
                          transferTo: 'lab',
                      }
                    : reading(r)
            ),
    },
    {
        issuer: 'lab',
        type: 'LaboratoryResult',
        instrument: 'DEMO-ANALYSER-03',
        observations: (data) =>
            data.entries
                .filter((r) => r.support === 'lab')
                .map((r) => ({
                    ...reading(r),
                    sampleId: sampleId(data, r),
                    receivedFrom: 'field',
                    method: `pilot-${r.profile}-${r.key}/1`,
                })),
    },
    {
        issuer: 'sky',
        type: 'SatelliteSeries',
        instrument: 'DEMO-S2',
        observations: (data) => data.scenes.map((s) => ({ site: s.site, observed: s.observed, product: s.product, digest: digest(s) })),
    },
];
export function batch(run: Period, version: number, evidenceOrigin: Doc, csv: string, assessment: Doc): Batch {
    return { run, version, origin: evidenceOrigin, csvDigest: 'sha256:' + hash(csv).toString('hex'), entries: assessment.entries, scenes: assessment.scenes };
}
export function statement(provider: EvidenceProvider, data: Batch, collection?: Doc) {
    const { run, version, origin, csvDigest } = data;
    const rows = provider.observations(data);
    check(rows.length, 'No observations for this provider.');
    return {
        type: provider.type,
        issuer: provider.issuer,
        periodId: run.id,
        activityId: run.projectId,
        planDigest: digest(run.plan),
        version,
        evidenceOrigin: origin,
        csvDigest,
        instrument: provider.instrument,
        calibration: `${provider.instrument}-fixture-v1`,
        ...(provider.issuer === 'lab' ? { fieldCollection: digest(collection) } : {}),
        observations: rows,
    };
}
type Verify = (doc: Doc, issuer: string) => void;
export function verifySource(proof: Doc, provider: EvidenceProvider, data: Batch, verify: Verify, field?: Doc) {
    verify(proof, provider.issuer);
    const { proof: signature, id, issuedAt, ...protectedData } = proof;
    check(
        typeof id === 'string' &&
            Date.parse(issuedAt) >= Date.parse(data.origin.generatedAt) &&
            Date.parse(issuedAt) <= Date.now() + 60000 &&
            digest(protectedData) === digest(statement(provider, data, field)),
        'Source observation or custody mismatch.'
    );
}
export function verifySources(run: Period, manifest: Doc, verify: Verify) {
    const entries = manifest.entries.slice(manifest.activeFrom).filter((r: Doc) => r.key);
    check(entries.length > 0 && manifest.scenes.length > 0, 'Missing field or satellite observations.');
    const data: Batch = { run, version: manifest.version, origin: manifest.evidenceOrigin, csvDigest: manifest.asset.digest, entries, scenes: manifest.scenes };
    const expected = providers.filter((p) => p.observations(data).length);
    check(Array.isArray(manifest.sources) && manifest.sources.length === expected.length, 'Missing provider signature.');
    expected.forEach((p, i) => verifySource(manifest.sources[i], p, data, verify, manifest.sources[0]));
}
