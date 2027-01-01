'use client';
import { useState } from 'react';
import { developer, latest, next, who, type Period } from '@/pilot/network';
import { assess, replay, template, stamp } from '@/pilot/profiles';
import type { Doc } from '@/lib/model';
import { download, Grid, Numbers, Quality, Tree } from './pilot-report';

type TaskProps = { run: Period; actor: string; workspace: Doc; busy: boolean; send: (op: string, body: Doc) => Promise<any>; switchTo: (id: string) => void };
const explanations: Record<string, string> = {
    consent: 'Ask this farmer to approve the specified land, period and monitoring purpose. Consent is a registration prerequisite.',
    register: 'Submit the monitoring plan, farmer permissions and selected roles to the programme registry.',
    monitor: 'Request monthly satellite coverage and a field register for the entire period.',
    report: 'Ask the reporting provider to check the current evidence and calculate one result per profile.',
    verify: 'Submit this exact report version for independent review. Your declaration travels with the request.',
    attest: 'Ask the designated authority to endorse this report, its qualifications and the verified quantities.',
};
export function Task({ run, actor, workspace, busy, send, switchTo }: TaskProps) {
    const { action, target } = next(run),
        { plan } = run;
    const pending = workspace.pending ?? workspace.received;
    const [confirm, setConfirm] = useState(false);
    const [start, setStart] = useState(stamp(Date.parse(plan.end) + 86400000));
    const [end, setEnd] = useState(stamp(Math.min(Date.parse(plan.creditEnd), Date.parse(plan.end) + 365 * 86400000)));
    if (action === 'complete') {
        return (
            <>
                <h2>Period attested</h2>
                <p>The signed record is frozen. Check the public proof or print the monitoring report. This concludes the pilot.</p>
                {actor === developer && run.plan.end < run.plan.creditEnd && (
                    <details>
                        <summary>Open the next monitoring period</summary>
                        <p>Reuse the project, parcels, roles and methods with fresh consent. Earlier reports stay intact.</p>
                        <div className='pair'>
                            <label>
                                From
                                <input type='date' value={start} onChange={(e) => setStart(e.target.value)} />
                            </label>
                            <label>
                                Until
                                <input type='date' value={end} onChange={(e) => setEnd(e.target.value)} />
                            </label>
                        </div>
                        <button className='primary' disabled={busy} onClick={() => send('create', { previous: run.id, start, end })}>
                            Start new period
                        </button>
                    </details>
                )}
            </>
        );
    }
    if (action === 'rejected')
        return (
            <>
                <h2>Period rejected</h2>
                <p>{latest(run, 'verify')?.comment}. Attestation is blocked. The signed decision is retained.</p>
            </>
        );
    if (!pending)
        return (
            <>
                <h2>{action === 'consent' ? 'Request farmer consent' : `Send /${action}`}</h2>
                <p>{explanations[action]}</p>
                <p>
                    <b>To · {who(target).name}</b>
                    {target === developer ? ' (in-house)' : ''}
                </p>
                {action === 'verify' && (
                    <>
                        <Numbers results={latest(run, 'report')!.claims.map((c: Doc) => c.statement.object)} />
                        <label className='option'>
                            <input type='checkbox' checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />I declare the evidence complete, collected
                            under this plan and not claimed elsewhere in this simulation.
                        </label>
                    </>
                )}
                <button
                    className='primary'
                    disabled={busy || (action === 'verify' && !confirm)}
                    onClick={() => send('request', { action, cursor: run.records.length, confirm })}
                >
                    {action === 'verify' ? 'Sign declaration & send /verify' : action === 'consent' ? 'Request permission' : `Send /${action}`} →
                </button>
                <p className='hint'>The receiver acknowledges delivery first. You will then open its workspace to review and return a signed result.</p>
            </>
        );
    if (!workspace.received)
        return (
            <>
                <h2>{workspace.delivered ? 'Request acknowledged' : 'Delivery pending'}</h2>
                <p>
                    Open {who(target).name} to review this request and manually send {action === 'consent' ? 'a signed permission' : <code>/on_{action}</code>}.
                </p>
                {workspace.delivered ? (
                    <button className='primary' disabled={busy} onClick={() => switchTo(target)}>
                        Open {who(target).name} →
                    </button>
                ) : (
                    <button className='primary' disabled={busy} onClick={() => send('request', { action, cursor: run.records.length })}>
                        Retry original request
                    </button>
                )}
            </>
        );
    return <Reply run={workspace.received.message.period} actor={actor} workspace={workspace} busy={busy} send={send} switchTo={switchTo} />;
}
function Reply({ run, actor, workspace, busy, send }: TaskProps) {
    const { action } = next(run),
        { plan } = run;
    const [selectedScene, setSelectedScene] = useState(0);
    const [csv, setCsv] = useState(''),
        [filename, setFilename] = useState(''),
        [checked, setPreview] = useState<Doc | null>(null);
    const [outcome, setOutcome] = useState('verified_with_qualifications'),
        [comment, setComment] = useState('');
    const [repeat, setRepeat] = useState('report'),
        [visit, setVisit] = useState(''),
        [values, setValues] = useState<Doc>({});
    const [confirmed, setConfirmed] = useState(false);
    const [error, setError] = useState('');
    const { message, context } = workspace.received;
    const body = {
        requestId: context.messageId,
        csv,
        comment,
        outcome,
        repeat,
        visit,
        [action === 'report' ? 'claimed' : 'verified']: Object.fromEntries(
            Object.entries(values)
                .filter(([, v]) => v !== '')
                .map(([k, v]) => [k, Number(v)])
        ),
    };
    const inspect = async () => {
        const a = await send('inspect', body);
        if (a) setPreview(a);
    };
    const sceneList = replay(plan);
    const scene = sceneList[selectedScene];
    const preview = action === 'report' && checked ? { ...checked, ...assess(plan, checked.csv, sceneList, body.claimed) } : checked;
    const review = ['report', 'verify', 'attest'].includes(action);
    const canReply =
        workspace.locked ||
        (confirmed && ((!review && action !== 'monitor') || (preview && !preview.qc.blocking)) && (action !== 'verify' || comment.trim().length >= 3));
    const prompt: Record<string, string> = {
        consent: `I authorise ${plan.sites
            .filter((s: Doc) => s.controller === actor)
            .map((s: Doc) => s.name)
            .join(', ')} for this synthetic monitoring period and independent review.`,
        register: 'I accept the selected roles, parcel permissions and pinned monitoring plan.',
        monitor: 'I confirm the field file and monthly readings belong to this period.',
        report: 'I accept responsibility for these claims and the disclosed method limitations.',
        verify: 'I am independent of the developer, monitor and reporter. This is my review of the submitted version.',
        attest: 'I endorse this review with all qualifications. No certification or credits will be issued.',
    };
    return (
        <>
            <h2>
                {
                    {
                        consent: 'Review land permission',
                        register: 'Review the registration',
                        monitor: 'Collect observations',
                        report: 'Prepare the report',
                        verify: 'Review the claims',
                        attest: 'Endorse the result',
                    }[action]
                }
            </h2>
            <p>
                From {who(developer).name} · {plan.start} — {plan.end}
            </p>
            {workspace.locked ? (
                <p>Your response is signed. Retry delivery using the same message ID.</p>
            ) : (
                <>
                    {['register', 'consent'].includes(action) && (
                        <>
                            <Grid
                                head={['Land', 'Farmer', 'Area']}
                                rows={plan.sites
                                    .filter((s: Doc) => action === 'register' || s.controller === actor)
                                    .map((s: Doc) => [s.name, who(s.controller).name, s.hectares + ' ha'])}
                            />
                            <p>
                                {plan.profiles.join(' · ')} · monthly satellite + field observations · {plan.buffer}% carbon buffer.
                            </p>
                            {action === 'register' && (
                                <Grid head={['Role', 'Appointed organisation']} rows={Object.keys(plan.roles).map((k) => [k, who(plan.roles[k]).name])} />
                            )}
                        </>
                    )}
                    {action === 'monitor' && (
                        <>
                            <h3>1 · Field observations</h3>
                            <p>
                                Download the template, fill the value column and upload it here. Keep the column names and units. The sample is ready to use.
                                Use synthetic data only.
                            </p>
                            <div className='buttons'>
                                {[false, true].map((filled) => (
                                    <button
                                        className='minor'
                                        key={String(filled)}
                                        onClick={() => download(filled ? 'sample.csv' : 'observations.csv', template(plan, filled))}
                                    >
                                        {filled ? 'Sample CSV ↓' : 'Blank CSV ↓'}
                                    </button>
                                ))}
                            </div>
                            <label>
                                Upload completed CSV
                                <input
                                    type='file'
                                    accept='.csv,text/csv'
                                    onChange={async (e) => {
                                        const f = e.target.files?.[0];
                                        setPreview(null);
                                        setConfirmed(false);
                                        setCsv('');
                                        setFilename('');
                                        setError('');
                                        if (!f) return;
                                        if (f.size > 256000 || !f.name.toLowerCase().endsWith('.csv')) {
                                            setError('Select a CSV up to 250 KiB.');
                                            return;
                                        }
                                        try {
                                            const bytes = await f.arrayBuffer();
                                            setCsv(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
                                            setFilename(f.name);
                                        } catch {
                                            setError('Select a UTF-8 CSV file.');
                                        }
                                    }}
                                />
                            </label>
                            {error && <p role='alert'>{error}</p>}
                            <p className='hint'>File, photo and lab references are synthetic fixtures. Only the CSV is uploaded.</p>
                            <h3>2 · Satellite replay</h3>
                            <p>
                                Generate {sceneList.length} simulated Sentinel-2 readings across {plan.sites.length} parcels. These observations support
                                coverage checks. They cannot establish removals by themselves.
                            </p>
                            <button className='minor' disabled={!csv || busy} onClick={inspect}>
                                Replay period & check CSV
                            </button>
                            {preview && (
                                <>
                                    <h3>{filename}</h3>
                                    <Quality qc={preview.qc} />
                                    <div className='capture'>
                                        <img
                                            width='160'
                                            height='100'
                                            alt='Simulated field colours and cloud mask'
                                            src={'data:image/png;base64,' + preview.images[scene.cloudPct]}
                                        />
                                        <label>
                                            Simulated satellite capture
                                            <select value={selectedScene} onChange={(e) => setSelectedScene(+e.target.value)}>
                                                {sceneList.map((s: Doc, i: number) => (
                                                    <option key={s.product} value={i}>
                                                        {s.site} · {s.observed}
                                                    </option>
                                                ))}
                                            </select>
                                            <small>
                                                {scene.cloudPct}% cloud · NDVI {scene.ndvi}
                                            </small>
                                        </label>
                                    </div>
                                    <p className='hint'>The image illustrates cloud cover. The vegetation index (NDVI) is a separate synthetic reading.</p>
                                    <details>
                                        <summary>Field register · {preview.entries.length} readings</summary>
                                        <Grid
                                            head={['Parcel', 'Date', 'Parameter', 'Value', 'Support']}
                                            rows={preview.entries.map((e: Doc) => [e.site, e.observed, e.key, `${e.value} ${e.unit}`, e.support])}
                                        />
                                    </details>
                                    <details>
                                        <summary>Satellite register · {sceneList.length} captures</summary>
                                        <Grid
                                            head={['Parcel', 'Date', 'Cloud', 'NDVI']}
                                            rows={sceneList.map((s: Doc) => [s.site, s.observed, s.cloudPct + '%', s.ndvi])}
                                        />
                                    </details>
                                </>
                            )}
                        </>
                    )}
                    {review && (
                        <>
                            <p>
                                Request a two-minute evidence grant from {who(plan.roles.monitor).name}. Check the file fingerprint, current evidence and method
                                calculations.
                            </p>
                            <button className='minor' disabled={busy} onClick={inspect}>
                                {preview ? 'Recheck source data' : 'Retrieve & check evidence'}
                            </button>
                            {preview && (
                                <>
                                    <Quality qc={preview.qc} />
                                    <Numbers results={preview.results} />
                                    <button className='minor' onClick={() => download('observations.csv', preview.csv)}>
                                        Source CSV ↓
                                    </button>
                                    {action === 'verify' && (
                                        <>
                                            <h3>Independent decision</h3>
                                            <p>{message.declaration.statement}</p>
                                            <label>
                                                Decision
                                                <select
                                                    value={outcome}
                                                    onChange={(e) => {
                                                        setConfirmed(false);
                                                        setOutcome(e.target.value);
                                                    }}
                                                >
                                                    <option value='verified_with_qualifications'>Approve with qualifications</option>
                                                    <option value='changes_requested'>Request changes</option>
                                                    <option value='rejected'>Reject period</option>
                                                </select>
                                            </label>
                                            {outcome === 'changes_requested' && (
                                                <label>
                                                    Correct at
                                                    <select
                                                        value={repeat}
                                                        onChange={(e) => {
                                                            setConfirmed(false);
                                                            setRepeat(e.target.value);
                                                        }}
                                                    >
                                                        <option value='report'>Reporting · revise claims</option>
                                                        <option value='monitor'>Monitoring · replace evidence</option>
                                                    </select>
                                                </label>
                                            )}
                                            <label>
                                                Site visit · leave blank for remote
                                                <input
                                                    type='date'
                                                    min={plan.start}
                                                    value={visit}
                                                    onChange={(e) => {
                                                        setConfirmed(false);
                                                        setVisit(e.target.value);
                                                    }}
                                                />
                                            </label>
                                            <label>
                                                Findings, exceptions and materiality
                                                <textarea
                                                    maxLength={1000}
                                                    value={comment}
                                                    onChange={(e) => {
                                                        setConfirmed(false);
                                                        setComment(e.target.value);
                                                    }}
                                                    placeholder='Public if endorsed. Avoid personal data.'
                                                />
                                            </label>
                                        </>
                                    )}
                                    {(action === 'report' || (action === 'verify' && outcome === 'verified_with_qualifications')) && (
                                        <>
                                            <p>
                                                {action === 'report'
                                                    ? 'Blank uses computed net. Carbon claims may exceed it by at most 1%.'
                                                    : 'Blank uses the lower of claimed and computed. Verified values cannot exceed either.'}
                                            </p>
                                            {preview.results.map((r: Doc) => (
                                                <label key={r.code}>
                                                    {r.code} · {action === 'report' ? 'Claimed' : 'Verified'} ({r.unit})
                                                    <input
                                                        type='number'
                                                        step='any'
                                                        min={0}
                                                        value={values[r.code] ?? ''}
                                                        placeholder={String(action === 'report' ? r.net : Math.min(r.net, r.claimed))}
                                                        onChange={(e) => {
                                                            setValues({ ...values, [r.code]: e.target.value });
                                                            setConfirmed(false);
                                                        }}
                                                    />
                                                </label>
                                            ))}
                                        </>
                                    )}
                                    {action === 'attest' && (
                                        <>
                                            <p>{latest(run, 'verify')!.comment}</p>
                                            <Grid
                                                head={['Profile', 'Verified', 'Unit']}
                                                rows={latest(run, 'verify')!.assessments.map((x: Doc) => [x.code, x.verified, x.unit])}
                                            />
                                        </>
                                    )}
                                </>
                            )}
                        </>
                    )}
                    <details>
                        <summary>Incoming /{action} request</summary>
                        <Tree value={workspace.received} />
                    </details>
                    <label className='option'>
                        <input type='checkbox' checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                        {prompt[action]}
                    </label>
                </>
            )}
            <button className='primary' disabled={busy || !canReply} onClick={() => send('respond', body)}>
                {workspace.locked ? 'Retry' : 'Sign & send'} {action === 'consent' ? 'permission' : `/on_${action}`} →
            </button>
        </>
    );
}
