import { areaHa, parcels, type Doc } from '../lib/model.ts';
import { contains } from './spatial.ts';
import { satellite } from './simulator.ts';

// These are versioned teaching profiles. Keep their formulas out of the transport.
export type Parameter = {
    key: string;
    unit: string;
    aggregation: 'sum' | 'mean' | 'last' | 'max';
    sample: number;
    evidence: 'file' | 'photo' | 'lab' | 'none';
    min: number;
    max: number | null;
    required: boolean;
};
const param = (
    key: string,
    unit: string,
    aggregation: Parameter['aggregation'],
    sample: number,
    evidence: Parameter['evidence'] = 'none',
    min = 0,
    max: number | null = null,
    required = true
): Parameter => ({ key, unit, aggregation, sample, evidence, min, max, required });
const emissions = (key: string, sample: number, required = true) => param(key, 'tCO2e', 'sum', sample, required ? 'file' : 'none', 0, null, required);
type Profile = {
    title: string;
    kind: 'removal' | 'avoidance' | 'practice' | 'biodiversity';
    unit: string;
    formula: string;
    params: Parameter[];
    compute: (v: Record<string, number>, hectares: number) => number;
};
const fraction = (key: string, sample: number) => param(key, 'fraction', 'mean', sample, 'none', 0, 1);
export const profiles: Record<string, Profile> = {
    SOC: {
        title: 'Soil organic carbon',
        kind: 'removal',
        unit: 'tCO2e',
        params: [
            param('baseline', '%', 'mean', 1.1, 'lab', 0, 100),
            param('current', '%', 'mean', 1.2, 'lab', 0, 100),
            param('density', 'g/cm3', 'mean', 1.3, 'lab', 0.1, 3),
            param('depth', 'cm', 'mean', 30, 'file', 1, 200),
            fraction('rock', 0.05),
            emissions('project', 3),
            emissions('leakage', 1, false),
        ],
        formula: '(current − baseline) × density × depth × (1 − rock) × hectares × 44/12 − project − leakage',
        compute: (v, a) => ((v.current - v.baseline) * v.density * v.depth * (1 - v.rock) * a * 44) / 12 - v.project - v.leakage,
    },
    ARR: {
        title: 'Agroforestry & tree biomass',
        kind: 'removal',
        unit: 'tCO2e',
        params: [
            param('area', 'ha', 'last', 5, 'file'),
            param('stockChange', 'tC/ha', 'mean', 2, 'file', 0, 30),
            param('survival', 'fraction', 'mean', 0.9, 'photo', 0.5, 1),
            param('ndvi', 'index', 'mean', 0.6, 'none', -1, 1, false),
            emissions('project', 1, false),
            emissions('leakage', 0, false),
        ],
        formula: 'area × stockChange × 44/12 − project − leakage',
        compute: (v) => (v.area * v.stockChange * 44) / 12 - v.project - v.leakage,
    },
    AWD: {
        title: 'Paddy · alternate wetting & drying',
        kind: 'avoidance',
        unit: 'tCO2e',
        params: [
            param('baselineCH4', 'kgCH4/ha', 'mean', 110, 'file'),
            param('actualCH4', 'kgCH4/ha', 'mean', 72, 'file'),
            param('gwp', 'tCO2e/tCH4', 'last', 27.2, 'file'),
            param('dryCycles', 'count', 'sum', 3, 'photo', 1),
            emissions('leakage', 0, false),
        ],
        formula: '(baselineCH4 − actualCH4) × hectares × gwp / 1000 − leakage',
        compute: (v, a) => ((v.baselineCH4 - v.actualCH4) * a * v.gwp) / 1000 - v.leakage,
    },
    REGEN: {
        title: 'Regenerative practice adoption',
        kind: 'practice',
        unit: 'ha',
        params: [param('coverCropped', 'ha', 'last', 4, 'photo'), param('practiceDays', 'days', 'sum', 15, 'file', 1)],
        formula: 'coverCropped',
        compute: (v) => v.coverCropped,
    },
    BIO: {
        title: 'Biodiversity · habitat co-benefit',
        kind: 'biodiversity',
        unit: 'ha',
        params: [param('habitat', 'ha', 'last', 2, 'photo'), param('speciesObserved', 'count', 'max', 14, 'file')],
        formula: 'habitat',
        compute: (v) => v.habitat,
    },
    'GENERIC-ER': {
        title: 'Avoided emissions',
        kind: 'avoidance',
        unit: 'tCO2e',
        params: [emissions('baseline', 84), emissions('project', 35), emissions('leakage', 2, false)],
        formula: 'baseline − project − leakage',
        compute: (v) => v.baseline - v.project - v.leakage,
    },
    BIOCHAR: {
        title: 'Biochar',
        kind: 'removal',
        unit: 'tCO2e',
        params: [
            param('produced', 't', 'sum', 20, 'file'),
            param('applied', 't', 'sum', 18, 'photo'),
            param('organic', 'fraction', 'mean', 0.7, 'lab', 0.1, 1),
            param('hc', 'ratio', 'max', 0.4, 'lab', 0, 0.7),
            param('permanence', 'fraction', 'last', 0.8, 'none', 0, 1),
            emissions('production', 1),
            emissions('transport', 0.3, false),
        ],
        formula: 'min(produced, applied) × organic × permanence × 44/12 − production − transport',
        compute: (v) => (Math.min(v.produced, v.applied) * v.organic * v.permanence * 44) / 12 - v.production - v.transport,
    },
    COOKSTOVE: {
        title: 'Clean cookstoves',
        kind: 'avoidance',
        unit: 'tCO2e',
        params: [
            param('stoves', 'count', 'last', 42, 'file'),
            param('usage', 'fraction', 'mean', 0.9, 'file', 0, 1),
            param('fuelSaved', 't', 'mean', 1.1, 'file', 0, 5),
            fraction('fNRB', 0.6),
            param('factor', 'tCO2/t', 'last', 1.6, 'none', 0, 3),
            param('leakage', 'fraction', 'last', 0.02, 'none', 0, 1, false),
        ],
        formula: 'stoves × usage × fuelSaved × fNRB × factor × (1 − leakage)',
        compute: (v) => v.stoves * v.usage * v.fuelSaved * v.fNRB * v.factor * (1 - v.leakage),
    },
    'RENEWABLE-GRID': {
        title: 'Grid renewable power',
        kind: 'avoidance',
        unit: 'tCO2e',
        params: [param('exported', 'MWh', 'sum', 55, 'file'), param('gridFactor', 'tCO2/MWh', 'last', 0.72, 'file', 0.3, 1.2)],
        formula: 'exported × gridFactor',
        compute: (v) => v.exported * v.gridFactor,
    },
};

export const fields = parcels.map((p, i) => ({
    ...p,
    controller: ['meena', 'ravi', 'lakshmi', 'meena'][i],
    hectares: areaHa(p.geometry),
    centre: p.geometry.coordinates[0].slice(0, -1).reduce(([x, y], [lon, lat]) => [x + lon / 4, y + lat / 4], [0, 0]),
    radiusKm: 0.45,
}));
export const stamp = (time: number) => new Date(time).toISOString().slice(0, 10);
export function months(plan: Doc) {
    const out: string[] = [];
    if (!dateOK(plan.start) || !dateOK(plan.end) || plan.start > plan.end) return out;
    for (let d = new Date(plan.start.slice(0, 7) + '-01'); stamp(+d) <= plan.end && out.length < 37; d.setUTCMonth(d.getUTCMonth() + 1))
        out.push(stamp(+d) < plan.start ? plan.start : stamp(+d));
    return out;
}
export function replay(plan: Doc) {
    return plan.sites.flatMap((s: Doc) =>
        months(plan).map((date, index) => {
            const seed = Date.parse(date) / 86400000 + Number(s.id.slice(-2)) * 17 + 719528;
            return {
                site: s.id,
                observed: date,
                ...(plan.clock ? { provider: 'synthetic-s2/1', acquiredAt: `${date}T05:00:00Z`, processing: 'pilot-ndvi/1', footprint: s.geometry } : {}),
                source: 'Synthetic Sentinel-2',
                product: `S2-DEMO-${s.id}-${date}`,
                cloudPct: seed % 19,
                ndvi: (35 + (seed % 44)) / 100,
                synthetic: true,
                ...(plan.evidenceProfile ? satellite(plan, s, date, index) : {}),
            };
        })
    );
}
// Provider-neutral monthly parcel summaries. Never dereference a supplied scene URL.
export function sceneIndex(plan: Doc, rows?: Doc[]): Doc[] {
    const schedule: Doc[] = replay(plan);
    if (plan.provider !== 'scene-index') return schedule;
    check(Array.isArray(rows) && rows.length === schedule.length, 'Supply exactly one satellite summary per parcel and month.');
    const used = new Set<string>();
    return schedule.map((slot) => {
        const scene = rows.find((r) => r?.site === slot.site && typeof r.observed === 'string' && r.observed.slice(0, 7) === slot.observed.slice(0, 7));
        check(scene && dateOK(scene.observed) && scene.observed >= plan.start && scene.observed <= plan.end, 'Missing or out-of-period satellite acquisition.');
        const { site, observed, product, acquiredAt, source, processing, footprint, cloudPct, ndvi } = scene;
        check(
            [product, source, processing].every((v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 160) && !used.has(site + ':' + product),
            'Give each parcel capture a distinct product ID, provider and processing reference.'
        );
        used.add(site + ':' + product);
        check(
            typeof acquiredAt === 'string' &&
                /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(acquiredAt) &&
                dateOK(acquiredAt.slice(0, 10)) &&
                Number.isFinite(Date.parse(acquiredAt)) &&
                stamp(Date.parse(acquiredAt) + 330 * 60000) === observed,
            'Acquisition timestamp must match the observation day in India.'
        );
        check(
            footprint?.type === 'Polygon' && JSON.stringify(footprint.coordinates) === JSON.stringify(slot.footprint.coordinates),
            'Expected a summary clipped to the enrolled parcel.'
        );
        check(
            Number.isFinite(cloudPct) && cloudPct >= 0 && cloudPct <= 100 && Number.isFinite(ndvi) && Math.abs(ndvi) <= 1,
            'Invalid cloud percentage or NDVI.'
        );
        return {
            site,
            observed,
            product,
            acquiredAt,
            source,
            processing,
            footprint: slot.footprint,
            cloudPct,
            ndvi,
            provider: 'scene-index/1',
            synthetic: true,
        };
    });
}
export const header = 'parcel,profile,parameter,value,unit,date,latitude,longitude,support';
export function template(plan: Doc, filled: boolean) {
    const lines = [header];
    for (const site of plan.sites)
        for (const code of plan.profiles)
            for (const p of profiles[code].params) {
                if (p.key === 'ndvi') continue; // derived from the replay
                for (const date of p.key === 'exported' ? months(plan) : [plan.end]) {
                    lines.push(
                        [site.id, code, p.key, filled ? p.sample : '', p.unit, date, site.centre[1].toFixed(6), site.centre[0].toFixed(6), p.evidence].join(',')
                    );
                }
            }
    return lines.join('\r\n') + '\r\n';
}
export const round = (v: number) => Number(v.toFixed(6));
export function check(condition: unknown, message: string): asserts condition {
    if (!condition) throw Error(message);
}
export function dateOK(s: string) {
    return /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && stamp(Date.parse(s)) === s;
}
const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b),
        mid = Math.floor(sorted.length / 2);
    return (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
};
export function assess(plan: Doc, csv: string, scenes: Doc[], claimed: Doc = {}, duplicate = false) {
    const lines = csv
        .replace(/^\uFEFF/, '')
        .trim()
        .split(/\r?\n/);
    check(lines.shift() === header && lines.length <= 1500, 'Use the supplied CSV header and up to 1,500 rows.');
    const findings: Doc[] = [],
        entries: Doc[] = [],
        parameters: Doc[] = [],
        results: Doc[] = [];
    function flag(code: string, detail: string, severity = 'Must fix') {
        findings.push({ code, detail, severity });
    }
    if (!lines.length) flag('NO_EVIDENCE', 'Upload completed observations.');
    if (duplicate) flag('DUPLICATE_FILE_OTHER_PROJECT', 'This CSV fingerprint is already registered to a different project.');
    const expected: Doc[] = sceneIndex(plan, scenes);
    if (
        scenes.length !== expected.length ||
        expected.some(
            (s, i) =>
                !scenes[i] ||
                Object.keys(s).length !== Object.keys(scenes[i]).length ||
                Object.keys(s).some((k) =>
                    k === 'footprint'
                        ? scenes[i].footprint?.type !== s.footprint.type ||
                          JSON.stringify(scenes[i].footprint?.coordinates) !== JSON.stringify(s.footprint.coordinates)
                        : s[k] !== scenes[i][k]
                )
        )
    )
        flag('SATELLITE_COVERAGE', 'Monthly captures must match every enrolled parcel and month.');
    if (plan.evidenceProfile) {
        if (scenes.some((s) => s?.unavailable)) flag('SATELLITE_COVERAGE', 'A scheduled acquisition is missing. Restore coverage before signing.');
        const cloudy = scenes.filter((s) => s?.cloudPct >= 80);
        if (cloudy.length) flag('CLOUD_MASK', `${cloudy.length} captures excluded from vegetation statistics (≥80% cloud).`, 'Check');
        for (const site of plan.sites) if (!scenes.some((s) => s?.site === site.id && s.cloudPct < 80 && !s.unavailable)) flag('NO_CLEAR_SCENE', site.name);
    }
    const seen = new Set<string>(),
        readings = new Map<string, number>();
    for (const [i, line] of lines.entries()) {
        const cols = line.split(',').map((s) => s.trim());
        const [site, profile, key, raw, unit, observed, lat, lon, support] = cols,
            where = `Row ${i + 2} · ${site} / ${profile} / ${key}`;
        const parcel = plan.sites.find((s: Doc) => s.id === site);
        check(cols.length === 9 && parcel && plan.profiles.includes(profile), `${where}: invalid columns, parcel or profile.`);
        const spec = profiles[profile].params.find((x) => x.key === key);
        if (!spec || key === 'ndvi') {
            flag('UNKNOWN_PARAMETER', where, 'Check');
            continue;
        }
        if (!raw && !spec.required) continue;
        const value = Number(raw);
        if (
            !/^-?\d+(\.\d+)?$/.test(raw) ||
            !Number.isFinite(value) ||
            value < spec.min ||
            (spec.max !== null && value > spec.max) ||
            (['ha'].includes(unit) && value > parcel.hectares) ||
            (['days', 'count'].includes(unit) && !Number.isInteger(value))
        ) {
            flag('VALUE_OUT_OF_RANGE', where);
            continue;
        }
        if (unit !== spec.unit) flag('UNIT_MISMATCH', where);
        if (!dateOK(observed) || observed < plan.start || observed > plan.end) flag('OBSERVED_OUTSIDE_PERIOD', where);
        if (spec.evidence !== support) flag('MISSING_SUPPORTING_EVIDENCE', `${where} requires ${spec.evidence}`);
        const [x, y] = parcel.centre;
        if (!lat || !lon || !Number.isFinite(+lat) || !Number.isFinite(+lon)) flag('GEO_MISSING', where);
        else if (plan.evidenceProfile ? !contains(parcel.geometry, [+lon, +lat]) : Math.hypot((+lat - y) * 111, (+lon - x) * 109) > parcel.radiusKm)
            flag('GEO_OUTSIDE_SITE', where);
        const reading = JSON.stringify([site, profile, key, value, unit, observed, +lat, +lon, support]);
        if (seen.has(reading)) {
            flag('DUPLICATE_FILE', `${where}: repeated row excluded`, 'Check');
            continue;
        }
        seen.add(reading);
        const point = JSON.stringify([site, profile, key, observed, +lat, +lon]);
        if (plan.evidenceProfile && readings.has(point) && readings.get(point) !== value) flag('CONFLICTING_MEASUREMENT', where);
        readings.set(point, value);
        entries.push({ site, profile, key, value, unit, observed, lat, lon, support, row: i + 2, source: 'Synthetic field register' });
    }
    for (const code of plan.profiles) {
        const profile = profiles[code],
            working: Doc[] = [];
        let total = 0;
        for (const site of plan.sites) {
            const values: Record<string, number> = {};
            for (const spec of profile.params) {
                const label = `${site.name} / ${code} / ${spec.key}`;
                const rows: Doc[] =
                    spec.key === 'ndvi'
                        ? scenes
                              .filter((s) => s.site === site.id && (!plan.evidenceProfile || (!s.unavailable && s.cloudPct < 80)))
                              .map((s) => ({ ...s, value: s.ndvi }))
                        : entries
                              .filter((e) => e.site === site.id && e.profile === code && e.key === spec.key)
                              .sort((a, b) => a.observed.localeCompare(b.observed));
                if (!rows.length && spec.required) flag('REQUIRED_PARAM_MISSING', label);
                if (spec.key === 'exported' && new Set(rows.map((r) => r.observed.slice(0, 7))).size < months(plan).length * 0.8)
                    flag('DATA_GAP', label, 'Check');
                const series = rows.map((r) => r.value),
                    sum = series.reduce((a, b) => a + b, 0);
                if (series.length >= 3) {
                    const m = median(series),
                        mad = median(series.map((v) => Math.abs(v - m)));
                    if (mad && series.some((v) => (0.6745 * Math.abs(v - m)) / mad > 3.5)) flag('OUTLIER', label, 'Check');
                }
                const value = !rows.length
                    ? 0
                    : spec.aggregation === 'sum'
                      ? sum
                      : spec.aggregation === 'mean'
                        ? sum / rows.length
                        : spec.aggregation === 'max'
                          ? Math.max(...series)
                          : series.at(-1);
                values[spec.key] = value;
                parameters.push({
                    site: site.id,
                    profile: code,
                    ...spec,
                    readings: rows.length,
                    value: rows.length ? value : null,
                    evidenceMet: (!spec.required || !!rows.length) && rows.every((r) => spec.key === 'ndvi' || r.support === spec.evidence),
                    sources: rows.map((r) => r.row ?? r.product),
                });
            }
            const gross = profile.compute(values, site.hectares);
            if (!Number.isFinite(gross)) flag('QUANTIFICATION_ERROR', site.name);
            if (gross < 0) flag('NEGATIVE_RESULT', `${code} / ${site.name}`);
            working.push({ site: site.id, hectares: site.hectares, values, gross: round(gross) });
            total += gross;
        }
        const buffer = profile.unit === 'tCO2e' ? (total * plan.buffer) / 100 : 0;
        const net = round(total - buffer),
            amount = claimed[code] ?? net;
        if (!Number.isFinite(net) || !Number.isFinite(amount) || amount < 0 || amount > net * (profile.unit === 'tCO2e' ? 1.01 : 1))
            flag('CLAIM_EXCEEDS_COMPUTED', code);
        if (amount < net * 0.95) flag('CLAIM_BELOW_COMPUTED', code, 'Note');
        results.push({
            code,
            kind: profile.kind,
            unit: profile.unit,
            formula: profile.formula,
            working,
            gross: round(total),
            buffer: round(buffer),
            net,
            claimed: amount,
        });
    }
    const penalty = (severity: string) => new Set(findings.filter((f) => f.severity === severity).map((f) => f.code)).size;
    return {
        entries,
        scenes,
        parameters,
        results,
        qc: {
            engine: 'pilot-qc/1',
            findings,
            blocking: !!penalty('Must fix'),
            score: Math.max(0, 100 - 15 * penalty('Must fix') - 5 * penalty('Check')),
            covered: entries.length + scenes.length,
        },
    };
}
