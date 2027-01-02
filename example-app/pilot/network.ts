import { check, dateOK, fields, months, profiles } from './profiles.ts';
import type { Doc } from '../lib/model.ts';
import { calendar } from './lifecycle.ts';
import { intersections } from './spatial.ts';

export const developer = 'delta';
export const programmes: Record<string, { name: string; authority: string; path: string }> = {
    bharat: { name: 'Bharat Climate Register', authority: 'department', path: 'Domestic · CCTS-inspired' },
    canopy: { name: 'Canopy Standard', authority: 'council', path: 'Voluntary · independent programme' },
};
export const verbs = ['register', 'monitor', 'report', 'verify', 'attest'];
export const labels: Record<string, string> = {
    consent: 'Farmer consent',
    register: 'Registration',
    monitor: 'Monitoring',
    report: 'Reporting',
    verify: 'Verification',
    attest: 'Attestation',
};
export type Party = { id: string; name: string; roles: string[]; detail: string; registries: string[]; accreditation?: Doc };
const both = Object.keys(programmes);
function party(id: string, name: string, roles: string[], detail: string, registries = both): Party {
    return {
        id,
        name,
        roles,
        detail,
        registries,
        ...(roles.includes('verify')
            ? {
                  accreditation: {
                      body: 'Pilot Assurance Board',
                      number: 'VVB-' + id.toUpperCase(),
                      scope: Object.keys(profiles),
                      validUntil: '2035-12-31',
                      kyc: 'simulated',
                  },
              }
            : {}),
    };
}
export const parties = [
    party(developer, 'Delta Projects', ['implement', 'monitor', 'report'], 'Project developer · in-house field team and carbon accounting'),
    party('meena', 'Meena Ravi', ['consent'], 'Kaveri North · land steward'),
    party('ravi', 'Ravi Kumar', ['consent'], 'Canal East · land steward'),
    party('lakshmi', 'Lakshmi Devi', ['consent'], 'Mango Bend · land steward'),
    party('bharat', programmes.bharat.name, ['register'], 'Domestic project registrar', ['bharat']),
    party('canopy', programmes.canopy.name, ['register'], 'Voluntary project registrar', ['canopy']),
    party('terra', 'Terra Fieldworks', ['monitor', 'report'], 'Monthly satellite observations, field studies and quantification'),
    party('orbit', 'Orbit Surveys', ['monitor'], 'Satellite time series and ground survey collection', ['bharat']),
    party('grove', 'Grove Analytics', ['report'], 'Land use and emissions accounting', ['canopy']),
    party('audit', 'South Assurance', ['verify'], 'Independent review · all nine profiles'),
    party('proof', 'Cedar Validation', ['verify'], 'Independent voluntary projects review', ['canopy']),
    party('india', 'Deccan Verification', ['verify'], 'Accredited domestic projects review', ['bharat']),
    party('department', 'Department of Climate Action', ['attest'], 'Designated public department', ['bharat']),
    party('council', 'Canopy Programme Council', ['attest'], 'Voluntary programme authority', ['canopy']),
    party('field', 'Cauvery Field Station', ['field'], 'Synthetic field collection and sample custody'),
    party('lab', 'Delta Soils Laboratory', ['lab'], 'Independent synthetic laboratory measurements'),
    party('sky', 'Sky Survey Archive', ['satellite'], 'Synthetic monthly satellite summaries'),
];
export const who = (id: string) => {
    const p = parties.find((a) => a.id === id);
    check(p, 'Unknown network participant.');
    return p;
};
export const port = (id: string, base = 3420) => base + parties.indexOf(who(id));
export function makePlan(input: Doc, forward: Doc[] = [], application?: Doc) {
    const { name, start, end, buffer, register, monitor, report, verify, sites, profiles: codes, creditStart, creditEnd } = input;
    check(typeof name === 'string' && name.trim().length >= 2 && name.length <= 100, 'Enter a project name (2–100 characters).');
    check(
        [start, end, creditStart, creditEnd].every(dateOK) && creditStart <= start && start <= end && end <= creditEnd && months(input).length <= 36,
        'Choose a period of up to 36 calendar months within your crediting dates.'
    );
    check(Number.isFinite(buffer) && buffer >= 0 && buffer <= 100, 'Buffer must be between 0 and 100%.');
    check(Object.hasOwn(programmes, register), 'Select a programme.');
    check(
        Array.isArray(codes) && codes.length && codes.every((c) => typeof c === 'string' && Object.hasOwn(profiles, c)) && new Set(codes).size === codes.length,
        'Select distinct methodologies.'
    );
    const selected = fields.filter((f) => sites?.includes(f.id));
    check(Array.isArray(sites) && selected.length && selected.length === sites.length, 'Choose one or more mapped parcels.');
    check(!selected.some((s, i) => intersections([s], selected.slice(i + 1)).length), 'Overlapping parcels cannot be enrolled together.');
    const roles: Record<string, string> = { register, monitor, report, verify, attest: programmes[register].authority };
    check(![developer, monitor, report, ...selected.map((s) => s.controller)].includes(verify), 'An independent third-party verifier is required.');
    for (const [role, id] of Object.entries(roles)) {
        const p = who(id);
        check(p.roles.includes(role) && p.registries.includes(register), `${p.name} is not authorised for ${role} in this registry.`);
    }
    check(who(verify).accreditation!.validUntil >= end, 'Verifier accreditation ends before this period.');
    check(
        Array.isArray(forward) &&
            forward.every(
                (f) =>
                    f.kind === 'FAR' &&
                    f.status === 'forward' &&
                    codes.includes(f.profile) &&
                    dateOK(f.due) &&
                    typeof f.description === 'string' &&
                    f.assignee === developer &&
                    typeof f.review?.digest === 'string'
            ),
        'Invalid forward actions.'
    );
    return {
        name: name.trim(),
        ...calendar(input),
        evidenceProfile: 'synthetic/2',
        ...(application ? { application } : {}),
        ...(forward.length ? { forward } : {}),
        start,
        end,
        buffer,
        creditStart,
        creditEnd,
        sites: selected,
        roles,
        developer,
        profiles: codes,
        methods: codes.map((code: string) => {
            const { title, params, formula, kind, unit } = profiles[code];
            return {
                code,
                title,
                version: '1.0',
                params,
                formula,
                kind,
                unit,
                source: ['SOC', 'BIO', 'REGEN', 'AWD'].includes(code) ? 'Pilot extension' : 'ICN v1 · appendix A',
            };
        }),
        cadence: 'monthly',
        timezone: 'Asia/Kolkata',
        qualityProfile: 'pilot-qc/1',
    };
}
export function validatePlan(plan: Doc) {
    const validated = makePlan({ ...plan, ...plan.roles, sites: plan.sites.map((s: Doc) => s.id) }, plan.forward, plan.application);
    if (!Object.hasOwn(plan, 'evidenceProfile')) Reflect.deleteProperty(validated, 'evidenceProfile');
    // Preserve the original digest for periods signed before the calendar extension.
    if (!Object.hasOwn(plan, 'clock')) {
        const { clock, cropCycles, projectStart, projectEnd, provider, ...legacy } = validated;
        return legacy;
    }
    return validated;
}
export type Period = { id: string; projectId: string; createdAt: string; previous: Doc | null; plan: Doc; records: Doc[] };
export function latest(run: Period, action: string) {
    return run.records.findLast((r) => r.action === action);
}
export function next(run: Period): { action: string; target: string } {
    const last = run.records.at(-1);
    if (last?.action === 'register' && last.status !== 'accepted') return { action: `registration_${last.decision}`, target: developer };
    if (last?.action === 'consent' && ['declined', 'withdrawn'].includes(last.decision)) return { action: last.decision, target: developer };
    const farmer = run.plan.sites.find((s: Doc) => !run.records.some((r) => r.action === 'consent' && r.issuer === s.controller));
    if (farmer) return { action: 'consent', target: farmer.controller };
    let action = 'register';
    if (last && last.action !== 'consent') {
        if (last.outcome === 'rejected') action = 'rejected';
        else if (last.outcome === 'changes_requested') action = last.repeat;
        else action = verbs[verbs.indexOf(last.action) + 1] ?? 'complete';
    }
    return { action, target: run.plan.roles[action] ?? developer };
}
export function reportId(run: Period, version: number) {
    return `MRV-${run.plan.roles.register}-${run.projectId.slice(-8)}-${run.plan.start.replaceAll('-', '')}-v${version}`;
}
