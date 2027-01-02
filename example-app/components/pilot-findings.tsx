'use client';
import type { Doc } from '@/lib/model';
import { findingTypes, outstanding } from '@/pilot/corrections';
import { latest, next, who, type Period } from '@/pilot/network';

export function Findings({ run, form, change, outcome, repeat }: { run: Period; form: Doc; change: (value: Doc) => void; outcome: string; repeat: string }) {
    const { action } = next(run);
    const { responses, resolutions, newFindings: items } = form;
    const pending = outstanding(run);
    if (action !== 'verify')
        return (
            <>
                {pending
                    .filter((f) => f.step === action)
                    .map((f) => (
                        <div className='receipt' key={f.id}>
                            <b>
                                {f.id} · {f.kind} · {f.profile} · {f.severity}
                            </b>
                            <p>
                                {f.description} · Due {f.due}
                            </p>
                            {f.assessment && <p>Reopened: {f.assessment}</p>}
                            <label>
                                Response signed with this revision
                                <textarea
                                    maxLength={1000}
                                    value={responses[f.id] ?? ''}
                                    onChange={(e) => change({ responses: { ...responses, [f.id]: e.target.value } })}
                                />
                            </label>
                        </div>
                    ))}
            </>
        );
    const changes = outcome === 'changes_requested';
    const patch = (i: number, item: Doc) => change({ newFindings: items.map((v: Doc, j: number) => (j === i ? { ...v, ...item } : v)) });
    return (
        <>
            {pending.map((f) => (
                <div className='receipt' key={f.id}>
                    <b>
                        {f.id} · {f.kind} · {f.profile} · {f.severity}
                    </b>
                    <p>
                        {f.description} · Due {f.due}
                    </p>
                    <p>
                        {who(f.assignee).name}: {latest(run, f.step)?.responses?.find((r: Doc) => r.findingId === f.id)?.response}
                    </p>
                    <label>
                        Reassessment
                        <select value={resolutions[f.id] ?? ''} onChange={(e) => change({ resolutions: { ...resolutions, [f.id]: e.target.value } })}>
                            <option value=''>Choose a decision</option>
                            <option value='closed'>Close</option>
                            {changes && repeat === f.step && <option value='reopened'>Reopen</option>}
                        </select>
                    </label>
                    <p className='hint'>To reopen, request changes at {f.step}. Explain your decision in the review findings.</p>
                </div>
            ))}
            {changes && <p>Assign a corrective action or clarification to {who(run.plan.roles[repeat]).name}, or reopen an earlier finding.</p>}
            {items.map((f: Doc, i: number) => (
                <div className='receipt' key={i}>
                    <label>
                        Finding {i + 1}
                        <select value={f.kind} onChange={(e) => patch(i, { kind: e.target.value })}>
                            {Object.entries(findingTypes)
                                .filter(([key]) => changes || ['FAR', 'OBS'].includes(key))
                                .map(([key, label]) => (
                                    <option key={key} value={key}>
                                        {key} · {label}
                                    </option>
                                ))}
                        </select>
                    </label>
                    <div className='pair'>
                        <label>
                            Claim
                            <select value={f.profile} onChange={(e) => patch(i, { profile: e.target.value })}>
                                {run.plan.profiles.map((code: string) => (
                                    <option key={code}>{code}</option>
                                ))}
                            </select>
                        </label>
                        <label>
                            Severity
                            <select value={f.severity} onChange={(e) => patch(i, { severity: e.target.value })}>
                                {['minor', 'major', 'critical'].map((key) => (
                                    <option key={key}>{key}</option>
                                ))}
                            </select>
                        </label>
                    </div>
                    {f.kind !== 'OBS' && (
                        <label>
                            Due date (UTC)
                            <input type='date' min={new Date().toISOString().slice(0, 10)} value={f.due} onChange={(e) => patch(i, { due: e.target.value })} />
                        </label>
                    )}
                    <label>
                        Finding and required action
                        <textarea maxLength={1000} value={f.description} onChange={(e) => patch(i, { description: e.target.value })} />
                    </label>
                    <button className='minor' onClick={() => change({ newFindings: items.filter((_: Doc, j: number) => i !== j) })}>
                        Remove finding
                    </button>
                </div>
            ))}
            <button
                className='minor'
                disabled={items.length >= 12}
                onClick={() =>
                    change({
                        newFindings: [
                            ...items,
                            { kind: changes ? 'CAR' : 'OBS', profile: run.plan.profiles[0], severity: changes ? 'major' : 'minor', due: '', description: '' },
                        ],
                    })
                }
            >
                + Add finding
            </button>
        </>
    );
}
