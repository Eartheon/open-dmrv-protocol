import type { Doc } from '../lib/model.ts';
import { check, profiles, stamp } from './profiles.ts';
import { who, parties, programmes } from './network.ts';

export const decisionNames: Record<string, string> = {
    accepted: 'Accept',
    partially_accepted: 'Accept selected scope',
    changes_requested: 'Request changes',
    under_review: 'Keep under review',
    rejected: 'Reject',
};
export const resultNames: Record<string, string> = {
    accepted: 'Registered',
    partially_accepted: 'Partial approval',
    changes_requested: 'Registration changes requested',
    under_review: 'Under review',
    rejected: 'Registration rejected',
};
export function defaultPolicy(registry: string) {
    check(Object.hasOwn(programmes, registry), 'Registry workspace required.');
    const domestic = registry === 'bharat';
    return {
        minimumMonths: domestic ? 12 : 3,
        minimumHa: domestic ? 10 : 5,
        allowRetrospective: true,
        allowMultiple: true,
        profiles: Object.keys(profiles),
        verifiers: parties.filter((p) => p.roles.includes('verify') && p.registries.includes(registry)).map((p) => p.id),
        jurisdiction: domestic ? 'India' : 'All pilot locations',
    };
}
export function rules(registry: string, input: Doc) {
    const defaults = defaultPolicy(registry);
    const { minimumMonths, minimumHa, allowRetrospective, allowMultiple } = input;
    check(Number.isInteger(minimumMonths) && minimumMonths >= 1 && minimumMonths <= 36, 'Minimum duration must be 1–36 whole months.');
    check(Number.isFinite(minimumHa) && minimumHa > 0 && minimumHa <= 100000, 'Set a positive minimum area of at most 100,000 ha.');
    check(typeof allowMultiple === 'boolean' && typeof allowRetrospective === 'boolean', 'Invalid policy options.');
    const selected = (values: string[], offered: string[]) => {
        check(
            Array.isArray(values) && values.length && new Set(values).size === values.length && values.every((x) => offered.includes(x)),
            'Select at least one authorised option in each list.'
        );
        return offered.filter((x) => values.includes(x));
    };
    return {
        ...defaults,
        minimumMonths,
        minimumHa,
        allowMultiple,
        allowRetrospective,
        profiles: selected(input.profiles, defaults.profiles),
        verifiers: selected(input.verifiers, defaults.verifiers),
    };
}
export function scope(plan: Doc) {
    return (plan.sites as Doc[]).flatMap((s) => (plan.profiles as string[]).map((profile) => ({ site: s.id, profile })));
}
export function narrow(plan: Doc, cells: Doc[]) {
    const sites = plan.sites.filter((s: Doc) => cells.some((c) => c.site === s.id));
    const codes = plan.profiles.filter((p: string) => cells.some((c) => c.profile === p));
    const reduced = { ...plan, sites, profiles: codes };
    check(
        cells.length > 0 &&
            scope(reduced).length === cells.length &&
            scope(reduced).every((x) => cells.some((c) => x.site === c.site && x.profile === c.profile)),
        'Select at least one parcel and one profile. Each selected profile must apply to every selected parcel.'
    );
    return reduced;
}
export function minimumEnd(start: string, months: number) {
    const d = new Date(start),
        day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + months);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day - 1, last));
    return stamp(+d);
}
export function evaluateRegistration(plan: Doc, policy: Doc, matches: Doc[], today: string) {
    const p = policy.rules;
    const findings: Doc[] = [];
    const flag = (code: string, message: string, affected = scope(plan)) => findings.push({ code, message, affected });
    const area = plan.sites.reduce((n: number, s: Doc) => n + s.hectares, 0);
    const earliest = minimumEnd(plan.start, p.minimumMonths);
    if (plan.end < earliest) flag('MINIMUM_DURATION', `At least ${p.minimumMonths} months required. Earliest end: ${earliest}.`);
    if (area < p.minimumHa) flag('MINIMUM_AREA', `Minimum enrolled area: ${p.minimumHa} ha. Proposed: ${area.toFixed(2)} ha.`);
    if (!p.allowRetrospective && plan.start < today) flag('RETROSPECTIVE_PERIOD', 'Monitoring must start on or after the application review date.');
    const verifier = who(plan.roles.verify);
    if (!p.verifiers.includes(verifier.id) || !verifier.accreditation || verifier.accreditation.validUntil < plan.end)
        flag('VERIFIER_NOT_APPROVED', 'Choose a verifier approved for this registry and period.');
    const unsupported = scope(plan).filter((c) => !p.profiles.includes(c.profile) || !verifier.accreditation?.scope.includes(c.profile));
    if (unsupported.length) flag('PROFILE_NOT_APPROVED', 'Remove the unapproved profiles or change programme.', unsupported);
    for (const conflict of matches) {
        const affected = scope(plan).filter((c) => conflict.profiles.includes(c.profile) && conflict.intersections.some((i: Doc) => i.parcel === c.site));
        if (affected.length)
            flag(
                'OVERLAPPING_REGISTRATION',
                `${conflict.name} · ${who(conflict.registry).name} · ${conflict.profiles.join(', ')} · ${conflict.start} – ${conflict.end} · ${conflict.parcels.join(', ')}`,
                affected
            );
    }
    const cells = scope(plan).map((c) => ({
        ...c,
        eligible: !findings.some((f) => f.affected.some((a: Doc) => a.site === c.site && a.profile === c.profile)),
    }));
    if (!p.allowMultiple && plan.profiles.length > 1)
        findings.push({ code: 'SINGLE_PROFILE', message: 'Select one outcome profile for this programme.', affected: [] });
    return { policy, checkedOn: today, findings, cells, matches, recommendation: findings.length ? 'changes_requested' : 'accepted' };
}
export function decisionFields(plan: Doc, assessment: Doc, input: Doc) {
    const { decision, reason, reasonCode } = input;
    check(Object.hasOwn(decisionNames, decision), 'Choose a registry decision.');
    check(typeof reason === 'string' && reason.trim().length >= 3 && reason.length <= 1000, 'Give the applicant a reason (3–1,000 characters).');
    check(typeof reasonCode === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(reasonCode), 'Select a decision reason code.');
    let approvedScope = decision === 'accepted' ? scope(plan) : decision === 'partially_accepted' ? input.approvedScope : [];
    if (decision === 'accepted') check(!assessment.findings.length, 'Mandatory eligibility findings prevent registration.');
    if (decision === 'partially_accepted') {
        check(Array.isArray(approvedScope) && approvedScope.length < assessment.cells.length, 'Choose a smaller eligible scope.');
        const selected = narrow(plan, approvedScope);
        approvedScope = scope(selected);
        const test = evaluateRegistration(selected, assessment.policy, assessment.matches, assessment.checkedOn);
        check(!test.findings.length, 'Selected scope still has mandatory eligibility findings.');
    }
    return {
        decision,
        reason: reason.trim(),
        reasonCode,
        approvedScope,
        assessment,
        policyVersion: assessment.policy.version,
        resubmissionAllowed: ['changes_requested', 'partially_accepted'].includes(decision),
        reviewRoute: 'Request reconsideration from ' + who(plan.roles.register).name + ' with a linked application and supporting reasons.',
        ...(decision === 'under_review'
            ? {}
            : { status: decision === 'accepted' ? 'accepted' : decision === 'partially_accepted' ? 'accepted_with_conditions' : 'rejected' }),
    };
}
