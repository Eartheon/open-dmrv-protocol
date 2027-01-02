import type { Doc } from '../lib/model.ts';

export const scenarios = {
    seasonal: 'Seasonal growth',
    monsoon: 'Monsoon · exclude cloudy scenes',
    gap: 'Missing acquisition',
    missing: 'Missing field or laboratory result',
    boundary: 'Observation outside the parcel',
    conflict: 'Conflicting measurements',
    duplicate: 'Repeated observation',
    revised: 'Reprocessed satellite product',
};

export function simulation(plan: Doc, settings: Doc = {}) {
    const { scenario = 'seasonal', seed = 4271 } = settings;
    if (!Object.hasOwn(scenarios, scenario) || !Number.isInteger(seed) || seed < 1 || seed > 999999)
        throw Error('Select a scenario and a seed from 1 to 999999.');
    if (plan.provider === 'scene-index' && ['monsoon', 'gap', 'revised'].includes(scenario))
        throw Error('Use the built-in satellite simulator for this scenario.');
    return { scenario, seed };
}
export function simulatedPlan(plan: Doc, settings?: Doc): Doc {
    return plan.evidenceProfile ? { ...plan, ...simulation(plan, settings) } : plan;
}

// Stateless per-observation sampling makes results independent of parcel ordering.
function sample(seed: number, key: string) {
    let n = seed;
    for (const c of key) n = Math.imul(n ^ c.charCodeAt(0), 16777619);
    n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
export function satellite(plan: Doc, site: Doc, date: string, index: number) {
    const { scenario, seed } = simulation(plan, plan);
    const random = sample(seed, site.id + date);
    const cycle = plan.cropCycles.find((c: Doc) => date >= c.sowing && date <= c.harvest);
    const elapsed = Date.parse(date) - Date.parse(cycle?.sowing ?? plan.start);
    const span = Date.parse(cycle?.harvest ?? plan.end) - Date.parse(cycle?.sowing ?? plan.start);
    const phase = cycle ? elapsed / span : plan.cropCycles.length ? 0 : ((elapsed / 86400000) % 150) / 150;
    const growth = Math.sin(Math.PI * phase) ** 2;
    const revised = scenario === 'revised';
    const product = `S2-DEMO-${site.id}-${date}-${seed}`;
    const storm = scenario === 'monsoon' && index % 3 === 0;
    return {
        provider: 'synthetic-s2/2',
        processing: revised ? 'pilot-ndvi/3' : 'pilot-ndvi/2',
        product: revised ? product + '-R2' : product,
        ...(revised ? { supersedesProduct: product } : {}),
        cloudPct: Math.floor(storm ? 85 + random * 15 : random * 28),
        ndvi: +(0.17 + 0.59 * growth + random * 0.05 + (revised ? 0.01 : 0)).toFixed(3),
        rainfallMm: Math.round((storm ? 85 : 12) + random * 45 + growth * 35),
        ...(scenario === 'gap' && index === 0 ? { unavailable: true } : {}),
    };
}

export function generateCSV(plan: Doc, template: string, settings: Doc) {
    const { scenario, seed } = simulation(plan, settings);
    const [header, ...lines] = template.trim().split(/\r?\n/);
    const rows = lines.map((line) => {
        const row = line.split(',');
        const [site, code, key, value, unit] = row;
        const rand = sample(seed, site + code + key + row[5]);
        if (key === 'baseline' || key === 'baselineCH4') row[5] = plan.start;
        if (
            ['current', 'density', 'actualCH4', 'stockChange', 'exported', 'habitat', 'coverCropped', 'produced', 'applied', 'fuelSaved', 'project'].includes(
                key
            )
        ) {
            row[3] = String(+(+value * (0.97 + rand * 0.06)).toFixed(3));
        }
        if (unit === 'count') row[3] = String(+value + Math.floor(rand * 3));
        return row;
    });
    if (scenario === 'boundary') rows[0][7] = String(+rows[0][7] + 0.01);
    if (scenario === 'missing') {
        const target = rows.find((r) => r[8] === 'lab') ?? rows[0];
        for (let i = rows.length - 1; i >= 0; i--) {
            if (rows[i][0] === target[0] && rows[i][1] === target[1] && rows[i][2] === target[2]) rows.splice(i, 1);
        }
    }
    if (scenario === 'duplicate') rows.push(rows[0]);
    if (scenario === 'conflict') {
        const copy = rows[0].slice();
        copy[3] = String(+copy[3] + 1);
        rows.push(copy);
    }
    return [header, ...rows.map((r) => r.join(',')), ''].join('\r\n');
}
