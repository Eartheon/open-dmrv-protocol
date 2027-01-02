'use client';
import { useState } from 'react';
import type { Doc } from '@/lib/model';
import { developer, who, type Period } from '@/pilot/network';
import { decisionFields, decisionNames, defaultPolicy, narrow } from '@/pilot/registration';
import { Grid, Tree, ist } from './pilot-report';
import { projectsUrl } from './pilot-home';

type Send = (op: string, body: Doc) => Promise<any>;
export function Screening({ assessment, owner = false }: { assessment: Doc; owner?: boolean }) {
    const { policy, findings, cells, matches } = assessment;
    const { minimumHa, minimumMonths, jurisdiction } = policy.rules;
    const blocked = !!findings.length;
    return (
        <div className={blocked ? 'warning' : 'receipt'}>
            <b>
                {blocked
                    ? matches.length
                        ? 'Potential double counting · full registration blocked'
                        : 'Registration requirements unmet'
                    : owner
                      ? 'Preliminary checks passed'
                      : 'Programme checks passed'}
            </b>
            <p>
                {policy.version} · {jurisdiction} · minimum {minimumHa} ha and {minimumMonths} months
            </p>
            {findings.map((f: Doc, i: number) => (
                <p key={i}>{f.message}</p>
            ))}
            {owner &&
                matches.map((m: Doc) => (
                    <p key={m.periodId}>
                        <a href={projectsUrl(developer, m.periodId)} target='_blank' rel='noreferrer'>
                            View {m.name} ↗
                        </a>
                    </p>
                ))}
            <details open={blocked}>
                <summary>Eligibility by parcel and profile</summary>
                <Grid
                    head={['Parcel', 'Profile', 'Result']}
                    rows={cells.map((c: Doc) => [c.site, c.profile, c.eligible ? 'Eligible individually' : 'Blocked'])}
                />
            </details>
            <details>
                <summary>Signed programme policy</summary>
                <Tree label='Policy' value={policy} />
            </details>
            {blocked && <p>{owner ? 'Edit the plan or request a review. ' : ''}The registry cannot approve scope with unresolved findings.</p>}
        </div>
    );
}

function Options({
    title,
    values,
    selected,
    change,
    label = (s) => s,
}: {
    title: string;
    values: string[];
    selected: string[];
    change: (v: string[]) => void;
    label?: (v: string) => string;
}) {
    return (
        <div>
            <h3>{title}</h3>
            {values.map((v) => (
                <label className='option' key={v}>
                    <input
                        type='checkbox'
                        checked={selected.includes(v)}
                        onChange={(e) => change(e.target.checked ? [...selected, v] : selected.filter((x) => x !== v))}
                    />
                    {label(v)}
                </label>
            ))}
        </div>
    );
}
export function PolicyEditor({ data, send, busy }: { data: Doc; send: Send; busy: boolean }) {
    const { current, history } = data;
    const [rules, setRules] = useState<Doc>(current.rules);
    const [reviewArea, setReviewArea] = useState<number>(data.internal?.reviewArea ?? 50);
    const [reason, setReason] = useState('');
    const defaults = defaultPolicy(current.issuer);
    const set = (k: string, v: unknown) => setRules({ ...rules, [k]: v });
    return (
        <section className='box'>
            <details>
                <summary>Eligibility policy · {current.version}</summary>
                <p>
                    {rules.jurisdiction} · Fictional rules for new decisions, including pending applications. Farmer consent, independent verification and
                    conflict checks are mandatory.
                </p>
                <div className='pair'>
                    <label>
                        Minimum area (ha)
                        <input type='number' min='0.01' step='0.01' value={rules.minimumHa} onChange={(e) => set('minimumHa', Number(e.target.value))} />
                    </label>
                    <label>
                        Minimum months
                        <input type='number' min='1' max='36' value={rules.minimumMonths} onChange={(e) => set('minimumMonths', Number(e.target.value))} />
                    </label>
                </div>
                <label className='option'>
                    <input type='checkbox' checked={rules.allowRetrospective} onChange={(e) => set('allowRetrospective', e.target.checked)} />
                    Allow periods that have already started
                </label>
                <label className='option'>
                    <input type='checkbox' checked={rules.allowMultiple} onChange={(e) => set('allowMultiple', e.target.checked)} />
                    Allow multiple profiles per application
                </label>
                <div className='pair'>
                    <Options title='Approved profiles' values={defaults.profiles} selected={rules.profiles} change={(v) => set('profiles', v)} />
                    <Options
                        title='Approved verifiers'
                        values={defaults.verifiers}
                        selected={rules.verifiers}
                        label={(v) => who(v).name}
                        change={(v) => set('verifiers', v)}
                    />
                </div>
                <label>
                    Internal review threshold (ha)
                    <input type='number' min='0.01' step='0.01' value={reviewArea} onChange={(e) => setReviewArea(Number(e.target.value))} />
                </label>
                <p>At this area or above, the registry recommends further review. This threshold stays in this workspace.</p>
                <label>
                    Public reason for change
                    <input maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
                </label>
                <button
                    className='primary'
                    disabled={busy || reason.trim().length < 3}
                    onClick={() => send('policy', { revision: current.revision, rules, reason, reviewArea })}
                >
                    Sign & publish policy
                </button>
                <h3>Policy history</h3>
                {history.map((p: Doc) => (
                    <div key={p.id}>
                        <p>
                            {p.version} · {ist(p.issuedAt)} IST · {p.reason}
                        </p>
                        <details>
                            <summary>Signed policy</summary>
                            <Tree value={p} label='Policy' />
                        </details>
                    </div>
                ))}
            </details>
        </section>
    );
}

export function RegistrationReview({ workspace, run, send, busy }: { workspace: Doc; run: Period; send: Send; busy: boolean }) {
    const { assessment, received, reviewNotice, locked } = workspace;
    const { plan } = run;
    const recommendation = workspace.internalReview && !reviewNotice && !assessment.findings.length ? 'under_review' : assessment.recommendation;
    const [decision, choose] = useState<string>(recommendation);
    const [reason, setReason] = useState('');
    const [code, setCode] = useState('');
    const [sites, setSites] = useState<string[]>(plan.sites.map((s: Doc) => s.id));
    const [codes, setCodes] = useState<string[]>(plan.profiles);
    const requestId = received.context.messageId;
    if (locked)
        return (
            <button className='primary' disabled={busy} onClick={() => send('respond', { requestId })}>
                Retry signed decision
            </button>
        );
    const approvedScope = assessment.cells
        .filter((c: Doc) => sites.includes(c.site) && codes.includes(c.profile))
        .map(({ site, profile }: Doc) => ({ site, profile }));
    const reasons = [...new Set<string>([...assessment.findings.map((f: Doc) => f.code), 'PROGRAMME_DISCRETION', 'ADDITIONAL_REVIEW', 'SCOPE_REDUCTION'])];
    const reasonCode = decision === 'accepted' ? 'ELIGIBLE' : code || (decision === 'under_review' ? 'ADDITIONAL_REVIEW' : reasons[0]);
    const input = { requestId, decision, reasonCode, reason, approvedScope, policyVersion: assessment.policy.version };
    let problem = '';
    try {
        decisionFields(plan, assessment, { ...input, reason: 'Preview' });
    } catch (e) {
        problem = (e as Error).message;
    }
    return (
        <>
            <h2>Review registration</h2>
            <p>
                {run.records.length} signed farmer {run.records.length === 1 ? 'permission' : 'permissions'} · {who(plan.roles.verify).name} verifies the
                claims.
            </p>
            <Grid head={['Parcel', 'Farmer', 'Area']} rows={plan.sites.map((s: Doc) => [s.name, who(s.controller).name, `${s.hectares} ha`])} />
            <Screening assessment={assessment} />
            {workspace.internalReview && <p className='warning'>Registry only · {workspace.internalReview}</p>}
            <p>
                Recommendation: <b>{decisionNames[recommendation]}</b>
            </p>
            <label>
                Registry decision
                <select
                    value={decision}
                    onChange={(e) => {
                        choose(e.target.value);
                        setCode('');
                        setReason('');
                    }}
                >
                    {Object.entries(decisionNames).map(([v, label]) => (
                        <option
                            key={v}
                            value={v}
                            disabled={
                                (v === 'accepted' && assessment.findings.length > 0) ||
                                (v === 'under_review' && !!reviewNotice) ||
                                (v === 'partially_accepted' && assessment.cells.length === 1)
                            }
                        >
                            {label}
                        </option>
                    ))}
                </select>
            </label>
            {decision === 'partially_accepted' && (
                <>
                    <p>Keep only the parcels and profiles to offer. Each selected profile applies to every selected parcel.</p>
                    <Options title='Parcels' values={plan.sites.map((s: Doc) => s.id)} selected={sites} change={setSites} />
                    <Options title='Profiles' values={plan.profiles} selected={codes} change={setCodes} />
                </>
            )}
            {problem && <p className='warning'>{problem}</p>}
            {decision !== 'accepted' && (
                <label>
                    Reason code
                    <select value={reasonCode} onChange={(e) => setCode(e.target.value)}>
                        {reasons.map((c) => (
                            <option key={c}>{c}</option>
                        ))}
                    </select>
                </label>
            )}
            <label>
                Reason and instructions for the applicant
                <textarea rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
            <button className='primary' disabled={busy || !!problem || reason.trim().length < 3} onClick={() => send('respond', input)}>
                Sign & send {decision === 'under_review' ? 'review notice' : 'registration decision'}
            </button>
        </>
    );
}

export function revisionForm(run: Period) {
    const { plan } = run;
    return {
        ...plan,
        ...plan.roles,
        sites: plan.sites.map((s: Doc) => s.id),
        revise: run.id,
        revisionReason: '',
        appeal: run.records.at(-1)?.decision === 'rejected',
    };
}
export function Revision({ run, busy, send }: { run: Period; busy: boolean; send: Send }) {
    const result = run.records.at(-1)!;
    const offer = result.decision === 'partially_accepted' ? narrow(run.plan, result.approvedScope) : null;
    return (
        <>
            <h2>{offer ? 'Confirm the reduced scope' : result.decision === 'rejected' ? 'Registration declined' : 'Revise the application'}</h2>
            <p>{result.reason}</p>
            {offer && (
                <>
                    <p>
                        {offer.sites.map((s: Doc) => s.name).join(', ')} · {offer.profiles.join(', ')}
                    </p>
                    <button
                        className='primary'
                        disabled={busy}
                        onClick={() =>
                            send('create', {
                                ...revisionForm({ ...run, plan: offer }),
                                confirmScope: true,
                                revisionReason: 'Confirmed the registry’s reduced scope.',
                            })
                        }
                    >
                        Confirm scope & start new revision
                    </button>
                </>
            )}
            <p>Each revision needs fresh farmer signatures and final registry approval before monitoring. Earlier decisions stay in the project history.</p>
            <a className='minor' href={'/projects/new?revise=' + encodeURIComponent(run.id)}>
                {result.decision === 'rejected' ? 'Request reconsideration' : 'Edit & resubmit'}
            </a>
        </>
    );
}
