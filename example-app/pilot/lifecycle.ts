import type { Doc } from '../lib/model.ts';
import { check, dateOK, replay, stamp } from './profiles.ts';
import { intersections } from './spatial.ts';

// All pilot parcels are in India. The monitoring end is inclusive; real time
// closes only after midnight following the last monitoring day.
export const todayIST = (time = Date.now()) => stamp(time + 330 * 60000);
export function calendar(input: Doc) {
    const { projectStart = input.creditStart, projectEnd = input.creditEnd, clock = 'realtime', cropCycles = [] } = input;
    check(clock === 'realtime' || clock === 'simulation', 'Choose a monitoring clock.');
    check(
        dateOK(projectStart) && dateOK(projectEnd) && projectStart <= input.creditStart && projectEnd >= input.creditEnd,
        'The project lifetime must include the entire crediting window.'
    );
    check(Array.isArray(cropCycles) && cropCycles.length <= 36, 'Use up to 36 crop cycles.');
    const cycles = cropCycles
        .map(({ crop, sowing, harvest }) => {
            check(
                typeof crop === 'string' &&
                    crop.trim().length > 0 &&
                    crop.length <= 80 &&
                    dateOK(sowing) &&
                    dateOK(harvest) &&
                    input.start <= sowing &&
                    sowing < harvest &&
                    harvest <= input.end,
                'Each crop cycle needs a crop and sowing and harvest dates within this monitoring period.'
            );
            return { crop: crop.trim(), sowing, harvest };
        })
        .sort((a, b) => a.sowing.localeCompare(b.sowing));
    check(
        cycles.every((c, i) => !i || c.sowing > cycles[i - 1].harvest),
        'Crop cycles for the same parcel group cannot overlap.'
    );
    const provider = input.provider ?? 'synthetic';
    check(['synthetic', 'scene-index'].includes(provider), 'Choose a satellite provider.');
    return { projectStart, projectEnd, clock, cropCycles: cycles, provider };
}

export function monitoring(plan: Doc, simulatedDay?: string, time = Date.now()) {
    const simulation = plan.clock === 'simulation';
    const day = simulation ? (simulatedDay ?? plan.start) : todayIST(time);
    check(dateOK(day) && (!simulation || (day >= plan.start && day <= plan.end)), 'Choose a replay date within the period.');
    const closed = simulation ? day === plan.end : day > plan.end;
    const captures = replay(plan);
    return {
        day,
        simulation,
        closed,
        stage: day < plan.start ? 'Scheduled' : closed ? 'Period closed' : 'Collecting observations',
        available: captures.filter((s: Doc) => s.observed <= day).length,
        total: captures.length,
        harvests: (plan.cropCycles ?? []).filter((c: Doc) => c.harvest <= day).length,
    };
}

export function requireClosed(plan: Doc, day?: string, time = Date.now()) {
    const state = monitoring(plan, day, time);
    check(state.closed, 'Monitoring remains open. Close after the last day in India or advance the simulation to the end date.');
    return { clock: plan.clock ?? 'realtime', asOf: state.day };
}

export function conflicts(plan: Doc, periods: Doc[]) {
    return periods.flatMap((p) => {
        if (
            p.plan.end < plan.start ||
            p.plan.start > plan.end ||
            p.records.some((r: Doc) => r.outcome === 'rejected' || ['withdrawn', 'declined'].includes(r.decision))
        )
            return [];
        const matches = intersections(plan.sites, p.plan.sites);
        const parcels = matches.map((m) => `${m.parcel} / ${m.other} · ${m.hectares < 0.01 ? '<0.01' : m.hectares.toFixed(2)} ha`);
        const profiles = plan.profiles.filter((code: string) => p.plan.profiles.includes(code));
        return parcels.length && profiles.length
            ? [
                  {
                      periodId: p.id ?? null,
                      name: p.plan.name,
                      registry: p.plan.roles.register,
                      parcels,
                      intersections: matches,
                      profiles,
                      start: p.plan.start,
                      end: p.plan.end,
                  },
              ]
            : [];
    });
}

export function reviewRows(report: Doc, options: Doc) {
    const approved = options.outcome === 'verified_with_qualifications';
    const decisions = (report.claims as Doc[]).map((claim: Doc) => {
        const r = claim.statement.object;
        const decision = approved ? (options.decisions?.[r.code] ?? 'qualified') : options.outcome;
        check(!approved || ['qualified', 'rejected', 'insufficient_evidence'].includes(decision), 'Unknown claim decision.');
        const value = options.verified?.[r.code] ?? Math.min(r.net, r.claimed);
        const accepted = decision === 'qualified';
        check(
            !accepted || (Number.isFinite(value) && value >= 0 && value <= Math.min(r.net, r.claimed)),
            `${r.code}: verified quantity must be within both the computed and claimed amounts.`
        );
        const reason = options.findings?.[r.code]?.trim() || options.comment;
        check(typeof reason === 'string' && reason.trim().length >= 3 && reason.length <= 1000, `${r.code}: record the reason for this decision.`);
        return { code: r.code, decision, reason, verified: accepted ? value : null };
    });
    check(!approved || decisions.some((r: Doc) => r.decision === 'qualified'), 'No claims remain. Reject the period or request changes.');
    return decisions;
}
