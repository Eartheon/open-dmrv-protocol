import type { Doc } from '../lib/model.ts';
import { latest, type Period } from './network.ts';
import { check, dateOK, stamp } from './profiles.ts';

export const findingTypes = { CAR: 'Corrective action', CL: 'Clarification', FAR: 'Forward action', OBS: 'Observation' };
export function outstanding(run: Period): Doc[] {
    return (latest(run, 'verify')?.actions ?? []).filter((f: Doc) => ['open', 'reopened'].includes(f.status));
}
function text(value: unknown) {
    check(typeof value === 'string' && value.trim().length >= 3 && value.length <= 1000, 'Write a response or finding (3–1,000 characters).');
    return value.trim();
}
export function responses(run: Period, action: string, options: Doc) {
    return outstanding(run)
        .filter((f) => f.step === action)
        .map((f) => ({
            findingId: f.id,
            reviewId: latest(run, 'verify')!.id,
            response: text(options.responses?.[f.id]),
            status: 'submitted',
            assignee: run.plan.roles[action],
        }));
}
// Every review resolves or reopens every outstanding item against a signed
// revision. New findings can share one restart step in a review round.
export function reviewActions(run: Period, options: Doc, issuedAt: string): Doc[] {
    const report = latest(run, 'report')!,
        manifest = latest(run, 'monitor')!;
    const changes = options.outcome === 'changes_requested';
    const pending = outstanding(run);
    const previous = pending.map((f) => {
        const revision = latest(run, f.step)!;
        const response = revision.responses?.find((r: Doc) => r.findingId === f.id && r.reviewId === latest(run, 'verify')!.id);
        check(response && revision.issuer === f.assignee, 'An assigned participant must respond before reassessment.');
        const status = options.resolutions?.[f.id];
        check(['closed', 'reopened'].includes(status), 'Close or reopen each submitted finding.');
        check(status !== 'reopened' || (changes && f.step === options.repeat), 'Reopened findings require changes at the assigned step.');
        return { ...f, status, reviewedReport: report.id, responseRevision: revision.id, assessment: text(options.comment), reviewedRoot: manifest.root };
    });
    const added: Doc[] = options.newFindings ?? [];
    check(Array.isArray(added) && added.length <= 12, 'Use up to twelve findings per review.');
    const fresh = added.map((item, i) => {
        const { kind, profile, severity, due } = item;
        check(
            Object.hasOwn(findingTypes, kind) && run.plan.profiles.includes(profile) && ['minor', 'major', 'critical'].includes(severity),
            'Select a finding type, claim and severity.'
        );
        const blocking = ['CAR', 'CL'].includes(kind);
        check(!blocking || changes, 'Corrective actions and clarifications require changes.');
        check(kind === 'OBS' || (dateOK(due) && due >= stamp(Date.parse(issuedAt))), 'Set a due date on or after the review day (UTC).');
        const step = blocking ? options.repeat : 'implement';
        return {
            id: `V${(latest(run, 'verify')?.version ?? 0) + 1}-${i + 1}`,
            kind,
            profile,
            severity,
            due: kind === 'OBS' ? null : due,
            description: text(item.description),
            report: report.id,
            claim: report.claims.find((c: Doc) => c.profile === profile).id,
            evidenceRoot: manifest.root,
            step,
            assignee: blocking ? run.plan.roles[step] : run.plan.developer,
            status: blocking ? 'open' : kind === 'FAR' ? 'forward' : 'noted',
        };
    });
    const actions = [...previous, ...fresh];
    check(!changes || actions.some((f) => ['open', 'reopened'].includes(f.status)), 'Add a corrective action or clarification, or reopen an existing finding.');
    return actions;
}
