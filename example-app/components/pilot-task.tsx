'use client';
import { useState } from 'react';
import { developer, latest, next, who, type Period } from '@/pilot/network';
import { assess, replay, template, stamp, sceneIndex } from '@/pilot/profiles';
import type { Doc } from '@/lib/model';
import { download, Grid, Numbers, Quality, Tree } from './pilot-report';
import { CropCalendar } from './pilot-calendar';
import { monitoring } from '@/pilot/lifecycle';
import { generateCSV, scenarios, simulatedPlan } from '@/pilot/simulator';
import { Findings } from './pilot-findings';
import { outstanding } from '@/pilot/corrections';
import { RegistrationReview, Revision, Screening } from './pilot-registration';
import { projectsUrl } from './pilot-home';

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
    const [cropCycles, setCycles] = useState<Doc[]>([]);
    const [start, setStart] = useState(stamp(Date.parse(plan.end) + 86400000));
    const [end, setEnd] = useState(stamp(Math.min(Date.parse(plan.creditEnd), Date.parse(plan.end) + 365 * 86400000)));
    if (workspace.replacement)
        return (
            <>
                <h2>Earlier application</h2>
                <p>This revision is read-only.</p>
                <a className='minor' href={projectsUrl(developer, workspace.replacement)}>
                    Open next revision →
                </a>
            </>
        );
    if (action.startsWith('registration_')) return <Revision run={run} busy={busy} send={send} />;
    const screen = workspace.assessment;
    const blocked = !!screen?.findings.length;
    const inactive = latest(run, 'register')?.status === 'accepted' && plan.clock && workspace.enrolmentStatus?.status !== 'active';
    if (action === 'register' && pending?.context.profile === 'oncm-pilot')
        return (
            <>
                <h2>Update the pending application</h2>
                <p>
                    This request predates registry review. Return to Delta to reissue it with the same plan and farmer signatures. The original stays in the
                    journal.
                </p>
                {actor === developer && (
                    <button
                        className='primary'
                        disabled={busy}
                        onClick={() => send('request', { action, cursor: run.records.length, renew: true, requestReview: true })}
                    >
                        Reissue for registry review
                    </button>
                )}
            </>
        );
    if (action === 'complete') {
        return (
            <>
                <h2>Period attested</h2>
                {actor === developer && (
                    <p className={workspace.currentStatus?.status === 'active' ? 'receipt' : 'warning'}>
                        Current authority status: <b>{workspace.currentStatus?.status ?? 'Unavailable'}</b> {workspace.currentStatus?.reason}
                    </p>
                )}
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
                        <CropCalendar cycles={cropCycles} start={start} end={end} change={setCycles} />
                        <button className='primary' disabled={busy} onClick={() => send('create', { previous: run.id, start, end, cropCycles })}>
                            Start new period
                        </button>
                    </details>
                )}
            </>
        );
    }
    if (action === 'declined' || action === 'withdrawn')
        return (
            <>
                <h2>Participation {action}</h2>
                <p>
                    {who(run.records.at(-1)!.issuer).name} ended participation. This period is closed to further work. Earlier signatures remain in its history.
                </p>
            </>
        );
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
                {screen && (
                    <>
                        <Screening assessment={screen} owner />
                        <a className='minor' href={'/projects/new?revise=' + encodeURIComponent(run.id)}>
                            Edit application
                        </a>
                        {blocked && (
                            <label className='option'>
                                <input type='checkbox' checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
                                Request registry review despite these findings. Farmer consent is still required.
                            </label>
                        )}
                    </>
                )}
                {plan.forward?.map((f: Doc) => (
                    <p className='receipt' key={f.id}>
                        Previous period · {f.id} · {f.profile} · Due {f.due}
                        <br />
                        {f.description}
                    </p>
                ))}
                {outstanding(run).map((f) => (
                    <p className='receipt' key={f.id}>
                        {f.id} · {f.kind} · {f.profile} · {who(f.assignee).name} · Due {f.due}
                        <br />
                        {f.description}
                    </p>
                ))}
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
                    disabled={busy || inactive || ((blocked || action === 'verify') && !confirm)}
                    onClick={() => send('request', { action, cursor: run.records.length, confirm, requestReview: blocked && confirm })}
                >
                    {action === 'report' && workspace.overlaps?.length
                        ? 'Check conflict with both registries'
                        : action === 'verify'
                          ? 'Sign declaration & send /verify'
                          : action === 'consent'
                            ? 'Request permission'
                            : `Send /${action}`}{' '}
                    →
                </button>
                <p className='hint'>The receiver acknowledges delivery first. You will then open its workspace to review and return a signed result.</p>
            </>
        );
    if (!workspace.received)
        return (
            <>
                <h2>
                    {workspace.reviewNotice && action === 'register'
                        ? 'Under registry review'
                        : workspace.delivered
                          ? 'Request acknowledged'
                          : 'Delivery pending'}
                </h2>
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
    if (action === 'register') return <RegistrationReview key={workspace.assessment.policy.version} workspace={workspace} run={run} busy={busy} send={send} />;
    return <Reply run={workspace.received.message.period} actor={actor} workspace={workspace} busy={busy} send={send} switchTo={switchTo} />;
}
function Reply({ run, actor, workspace, busy, send }: TaskProps) {
    const { action } = next(run),
        { plan } = run;
    const [selectedScene, setSelectedScene] = useState(0);
    const [saved, setSaved] = useState<Doc | null>(workspace.draft);
    const [scenario, setScenario] = useState<string>(saved?.scenario ?? 'seasonal');
    const [seed, setSeed] = useState<string>(String(saved?.seed ?? 4271));
    const validSeed = Number.isInteger(+seed) && +seed >= 1 && +seed <= 999999;
    const [form, setForm] = useState<Doc>({ newFindings: [], responses: {}, resolutions: {} });
    const [csv, setCsv] = useState<string>(saved?.csv ?? ''),
        [filename, setFilename] = useState(saved ? 'Saved observations' : ''),
        [checked, setPreview] = useState<Doc | null>(null);
    const [append, setAppend] = useState(false);
    const [files, setFiles] = useState<Doc[]>(saved?.files ?? []);
    const [scenes, setScenes] = useState<Doc[] | null>(saved?.scenes ?? null);
    const [decline, setDecline] = useState(false);
    const [decisions, setDecisions] = useState<Doc>({});
    const [findings, setFindings] = useState<Doc>({});
    const [asOf, setDay] = useState<string>(saved?.day ?? plan.start);
    const progress = plan.clock === 'simulation' ? monitoring(plan, asOf) : workspace.monitoring;
    const [outcome, setOutcome] = useState('verified_with_qualifications'),
        [comment, setComment] = useState('');
    const [repeat, setRepeat] = useState('report'),
        [visit, setVisit] = useState(''),
        [values, setValues] = useState<Doc>({});
    const [confirmed, setConfirmed] = useState(false);
    const [error, setError] = useState('');
    const { message, context } = workspace.received;
    const manifest = latest(run, 'monitor');
    const findingControls = plan.evidenceProfile && (
        <Findings
            run={run}
            form={form}
            change={(patch) => {
                setForm({ ...form, ...patch });
                setConfirmed(false);
            }}
            outcome={outcome}
            repeat={repeat}
        />
    );
    const reset = () => {
        setPreview(null);
        setConfirmed(false);
        setError('');
        setSelectedScene(0);
    };
    const body = {
        ...form,
        scenario,
        seed: +seed,
        requestId: context.messageId,
        asOf,
        files,
        scenes,
        decline,
        decisions,
        findings,
        version: saved?.version ?? 0,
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
    const sceneList = checked?.scenes ?? scenes ?? replay(plan);
    const scene = sceneList[selectedScene];
    const preview =
        action === 'report' && checked
            ? { ...checked, ...assess(simulatedPlan(plan, manifest?.evidenceOrigin), checked.csv, sceneList, body.claimed) }
            : checked;
    const review = ['report', 'verify', 'attest'].includes(action);
    const canReply =
        workspace.locked ||
        (confirmed && ((!review && action !== 'monitor') || (preview && !preview.qc.blocking)) && (action !== 'verify' || comment.trim().length >= 3));
    const prompt: Record<string, string> = {
        consent: decline
            ? 'I decline participation. This ends work on the whole period.'
            : `I authorise ${plan.sites
                  .filter((s: Doc) => s.controller === actor)
                  .map((s: Doc) => s.name)
                  .join(', ')} for this synthetic monitoring period and independent review.`,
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
                    {['monitor', 'report'].includes(action) && findingControls}
                    {action === 'consent' && (
                        <>
                            <Grid
                                head={['Land', 'Farmer', 'Area']}
                                rows={plan.sites
                                    .filter((s: Doc) => s.controller === actor)
                                    .map((s: Doc) => [s.name, who(s.controller).name, s.hectares + ' ha'])}
                            />
                            <p>
                                {plan.profiles.join(' · ')} · monthly satellite + field observations · {plan.buffer}% carbon buffer.
                            </p>
                            {action === 'consent' && (
                                <label>
                                    Participation decision
                                    <select
                                        value={decline ? 'decline' : 'grant'}
                                        onChange={(e) => {
                                            setDecline(e.target.value === 'decline');
                                            setConfirmed(false);
                                        }}
                                    >
                                        <option value='grant'>Grant permission</option>
                                        <option value='decline'>Decline participation</option>
                                    </select>
                                </label>
                            )}
                        </>
                    )}
                    {action === 'monitor' && (
                        <>
                            <div className='receipt'>
                                <b>
                                    {progress.stage} · {progress.day}
                                </b>
                                {progress.simulation && (
                                    <label>
                                        Replay through end of day
                                        <input
                                            type='date'
                                            min={saved?.day ?? plan.start}
                                            max={plan.end}
                                            value={asOf}
                                            onChange={(e) => {
                                                const day = e.target.value;
                                                if (day >= (saved?.day ?? plan.start) && day <= plan.end) {
                                                    setDay(day);
                                                    setPreview(null);
                                                    setConfirmed(false);
                                                }
                                            }}
                                        />
                                    </label>
                                )}
                                <p>
                                    Monthly captures due: {progress.available} / {progress.total} · Harvests elapsed: {progress.harvests}
                                </p>
                                {!progress.closed && (
                                    <p>
                                        {progress.simulation
                                            ? 'Advance to the final day to close the replay.'
                                            : 'You can save observations as they arrive. Final checks unlock after the last day in India.'}
                                    </p>
                                )}
                            </div>
                            {plan.evidenceProfile && (
                                <div className='receipt'>
                                    <label>
                                        Synthetic evidence scenario
                                        <select
                                            value={scenario}
                                            onChange={(e) => {
                                                setScenario(e.target.value);
                                                reset();
                                            }}
                                        >
                                            {Object.entries(scenarios)
                                                .filter(([key]) => plan.provider !== 'scene-index' || !['monsoon', 'gap', 'revised'].includes(key))
                                                .map(([key, label]) => (
                                                    <option key={key} value={key}>
                                                        {label}
                                                    </option>
                                                ))}
                                        </select>
                                    </label>
                                    <label>
                                        Replay seed
                                        <input
                                            type='number'
                                            min={1}
                                            max={999999}
                                            value={seed}
                                            onChange={(e) => {
                                                setSeed(e.target.value);
                                                reset();
                                            }}
                                        />
                                    </label>
                                    <p>
                                        Generate a field CSV for this scenario or supply your own. Changing settings preserves the current CSV until you replace
                                        it.
                                    </p>
                                    <button
                                        className='minor'
                                        disabled={busy || !validSeed}
                                        onClick={() => {
                                            reset();
                                            setAppend(false);
                                            setFilename(`Generated · ${scenario} · ${seed}`);
                                            setCsv(generateCSV(plan, template(plan, true), { scenario, seed: +seed }));
                                        }}
                                    >
                                        {csv ? 'Replace CSV with scenario' : 'Generate scenario CSV'}
                                    </button>
                                    {!validSeed && <p className='warning'>Choose a whole number from 1 to 999999.</p>}
                                    <p className='hint'>
                                        On submission, the field station, satellite archive and any required lab sign separate synthetic records.
                                    </p>
                                </div>
                            )}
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
                            {csv && (
                                <label className='option'>
                                    <input type='checkbox' checked={append} onChange={(e) => setAppend(e.target.checked)} />
                                    Append the next CSV to these readings
                                </label>
                            )}
                            <label>
                                Upload completed CSV
                                <input
                                    type='file'
                                    accept='.csv,text/csv'
                                    onChange={async (e) => {
                                        const f = e.target.files?.[0];
                                        setPreview(null);
                                        setConfirmed(false);
                                        setError('');
                                        if (!f) return;
                                        if (f.size > 256000 || !f.name.toLowerCase().endsWith('.csv')) {
                                            setError('Select a CSV up to 250 KiB.');
                                            return;
                                        }
                                        try {
                                            const bytes = await f.arrayBuffer();
                                            const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
                                            if (append && csv && csv.split(/\r?\n/)[0] !== text.split(/\r?\n/)[0]) throw Error();
                                            setCsv(append && csv ? csv.trimEnd() + '\r\n' + text.split(/\r?\n/).slice(1).join('\r\n') : text);
                                            setFilename(append && csv ? 'Combined observations' : f.name);
                                            e.target.value = '';
                                        } catch {
                                            setError('Select a UTF-8 CSV file.');
                                        }
                                    }}
                                />
                            </label>
                            {error && <p role='alert'>{error}</p>}
                            {csv && (
                                <p>
                                    {filename} · {csv.trim().split(/\r?\n/).length - 1} {csv.trim().split(/\r?\n/).length === 2 ? 'row' : 'rows'}
                                </p>
                            )}
                            <details>
                                <summary>Supporting files · {files.length} / 4</summary>
                                <p>
                                    Optional synthetic lab PDFs and parcel photos (JPEG or PNG, 512 KiB each). Reviewers receive the original files. CSV support
                                    labels remain illustrative.
                                </p>
                                {files.map((file, i) => (
                                    <div className='receipt' key={i}>
                                        <b>{file.name}</b>
                                        {['source', 'site', 'observed'].map((k) => {
                                            const change = (v: string) => {
                                                setFiles(files.map((f, j) => (j === i ? { ...f, [k]: v } : f)));
                                                setPreview(null);
                                                setConfirmed(false);
                                            };
                                            return (
                                                <label key={k}>
                                                    {k === 'source' ? 'Lab, photographer or device' : k === 'site' ? 'Parcel' : 'Observation date'}
                                                    {k === 'site' ? (
                                                        <select value={file.site} onChange={(e) => change(e.target.value)}>
                                                            {plan.sites.map((s: Doc) => (
                                                                <option value={s.id} key={s.id}>
                                                                    {s.name}
                                                                </option>
                                                            ))}
                                                        </select>
                                                    ) : (
                                                        <input
                                                            type={k === 'observed' ? 'date' : 'text'}
                                                            value={file[k]}
                                                            onChange={(e) => change(e.target.value)}
                                                        />
                                                    )}
                                                </label>
                                            );
                                        })}
                                        <button
                                            className='minor'
                                            onClick={() => {
                                                setFiles(files.filter((_, j) => j !== i));
                                                setPreview(null);
                                                setConfirmed(false);
                                            }}
                                        >
                                            Remove file
                                        </button>
                                    </div>
                                ))}
                                {files.length < 4 && (
                                    <label>
                                        Add supporting file
                                        <input
                                            type='file'
                                            accept='.png,.jpg,.jpeg,.pdf'
                                            onChange={async (e) => {
                                                const file = e.target.files?.[0];
                                                if (!file) return;
                                                e.target.value = '';
                                                setError('');
                                                setPreview(null);
                                                setConfirmed(false);
                                                if (file.size > 524288) {
                                                    setError('Select a file up to 512 KiB.');
                                                    return;
                                                }
                                                const bytes = new Uint8Array(await file.arrayBuffer());
                                                let raw = '';
                                                for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
                                                setFiles((old) => [
                                                    ...old,
                                                    {
                                                        name: file.name,
                                                        data: btoa(raw),
                                                        site: plan.sites[0].id,
                                                        observed: progress.day < plan.end ? progress.day : plan.end,
                                                        source: '',
                                                    },
                                                ]);
                                            }}
                                        />
                                    </label>
                                )}
                            </details>
                            <div className='buttons'>
                                <button
                                    className='minor'
                                    disabled={!csv || busy || progress.stage === 'Scheduled'}
                                    onClick={async () => {
                                        const data = await send('draft', body);
                                        if (data) setSaved(data);
                                    }}
                                >
                                    Save draft
                                </button>
                                {csv && (
                                    <button className='minor' onClick={() => download('draft.csv', csv)}>
                                        Current CSV ↓
                                    </button>
                                )}
                            </div>
                            {saved && (
                                <p className='hint'>
                                    Saved draft {saved.version} · {saved.rows} {saved.rows === 1 ? 'row' : 'rows'} · {saved.files.length}{' '}
                                    {saved.files.length === 1 ? 'file' : 'files'} ·{' '}
                                    {new Date(saved.savedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST
                                </p>
                            )}
                            <h3>2 · Satellite coverage</h3>
                            {plan.provider === 'scene-index' ? (
                                <>
                                    <p>
                                        One summary per parcel and month. Use synthetic data. The clipped footprint, timestamp, product and processing reference
                                        are checked.
                                    </p>
                                    <button
                                        className='minor'
                                        onClick={() => download('satellite.json', JSON.stringify(sceneIndex(plan, replay(plan)), null, 2))}
                                    >
                                        Sample JSON ↓
                                    </button>
                                    <label>
                                        Upload scene index
                                        <input
                                            type='file'
                                            accept='.json'
                                            onChange={async (e) => {
                                                const file = e.target.files?.[0];
                                                if (!file) return;
                                                setScenes(null);
                                                setPreview(null);
                                                setConfirmed(false);
                                                setError('');
                                                if (file.size > 524288) {
                                                    setError('Select a JSON file up to 512 KiB.');
                                                    return;
                                                }
                                                try {
                                                    setScenes(sceneIndex(plan, JSON.parse(await file.text())));
                                                } catch (err) {
                                                    setError((err as Error).message);
                                                }
                                            }}
                                        />
                                    </label>
                                    {scenes && <p>{scenes.length} summaries validated.</p>}
                                </>
                            ) : (
                                <p>
                                    Generate simulated Sentinel-2 readings for each parcel and month. These observations support coverage checks. They cannot
                                    establish removals by themselves.
                                </p>
                            )}
                            <button
                                className='minor'
                                disabled={!csv || busy || !validSeed || !progress.closed || (plan.provider === 'scene-index' && !scenes)}
                                onClick={inspect}
                            >
                                Replay period & check CSV
                            </button>
                            {preview && (
                                <>
                                    <h3>{filename}</h3>
                                    <Quality qc={preview.qc} />
                                    <div className='capture'>
                                        {plan.provider !== 'scene-index' && !scene.unavailable && (
                                            <img
                                                width='160'
                                                height='100'
                                                alt='Simulated field colours and cloud mask'
                                                src={'data:image/png;base64,' + preview.images[scene.cloudPct]}
                                            />
                                        )}
                                        <label>
                                            Simulated satellite capture
                                            <select value={selectedScene} onChange={(e) => setSelectedScene(+e.target.value)}>
                                                {sceneList.map((s: Doc, i: number) => (
                                                    <option key={s.site + s.product} value={i}>
                                                        {s.site} · {s.observed}
                                                    </option>
                                                ))}
                                            </select>
                                            <small>
                                                {scene.unavailable
                                                    ? 'Missing acquisition'
                                                    : `${scene.cloudPct}% cloud · NDVI ${scene.ndvi}${scene.cloudPct >= 80 ? ' · excluded' : ''}`}
                                            </small>
                                        </label>
                                    </div>
                                    <p className='hint'>
                                        {scene.source} · {scene.product} · {scene.acquiredAt} · {scene.processing}
                                    </p>
                                    {plan.provider !== 'scene-index' && (
                                        <p className='hint'>The image illustrates cloud cover. The vegetation index (NDVI) is a separate synthetic reading.</p>
                                    )}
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
                                            head={['Parcel', 'Date', 'Cloud', 'NDVI', 'Rain (mm)']}
                                            rows={sceneList.map((s: Doc) => [
                                                s.site,
                                                s.observed,
                                                s.unavailable ? 'Missing' : s.cloudPct + '%',
                                                s.unavailable ? '—' : s.cloudPct >= 80 ? 'Excluded' : s.ndvi,
                                                s.rainfallMm ?? '—',
                                            ])}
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
                                    {manifest?.sources && (
                                        <details>
                                            <summary>{manifest.sources.length} source signatures checked · synthetic</summary>
                                            {manifest.sources.map((s: Doc) => (
                                                <Tree key={s.id} label={`${who(s.issuer).name} · ${s.observations.length} records`} value={s} />
                                            ))}
                                        </details>
                                    )}
                                    <button className='minor' onClick={() => download('observations.csv', preview.csv)}>
                                        Source CSV ↓
                                    </button>
                                    {preview.files?.map((file: Doc, i: number) => (
                                        <button
                                            className='minor'
                                            key={i}
                                            onClick={() =>
                                                download(
                                                    file.name,
                                                    Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0))
                                                )
                                            }
                                        >
                                            {file.name} ↓
                                        </button>
                                    ))}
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
                                                        if (e.target.value !== 'changes_requested')
                                                            setForm({
                                                                ...form,
                                                                newFindings: form.newFindings.filter((f: Doc) => !['CAR', 'CL'].includes(f.kind)),
                                                                resolutions: {},
                                                            });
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
                                                            setForm({ ...form, resolutions: {} });
                                                        }}
                                                    >
                                                        <option value='report'>Reporting · revise claims</option>
                                                        <option value='monitor'>Monitoring · replace evidence</option>
                                                    </select>
                                                </label>
                                            )}
                                            {findingControls}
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
                                                <div key={r.code}>
                                                    {action === 'verify' && (
                                                        <>
                                                            <label>
                                                                {r.code} · Decision
                                                                <select
                                                                    value={decisions[r.code] ?? 'qualified'}
                                                                    onChange={(e) => {
                                                                        setDecisions({ ...decisions, [r.code]: e.target.value });
                                                                        setConfirmed(false);
                                                                    }}
                                                                >
                                                                    <option value='qualified'>Approve with qualifications</option>
                                                                    <option value='insufficient_evidence'>Insufficient evidence</option>
                                                                    <option value='rejected'>Reject claim</option>
                                                                </select>
                                                            </label>
                                                            <label>
                                                                Claim finding
                                                                <input
                                                                    type='text'
                                                                    placeholder='Defaults to overall findings'
                                                                    value={findings[r.code] ?? ''}
                                                                    onChange={(e) => {
                                                                        setFindings({ ...findings, [r.code]: e.target.value });
                                                                        setConfirmed(false);
                                                                    }}
                                                                />
                                                            </label>
                                                        </>
                                                    )}
                                                    {(action === 'report' || !decisions[r.code] || decisions[r.code] === 'qualified') && (
                                                        <label>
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
                                                    )}
                                                </div>
                                            ))}
                                        </>
                                    )}
                                    {action === 'attest' && (
                                        <>
                                            <p>{latest(run, 'verify')!.comment}</p>
                                            <Grid
                                                head={['Profile', 'Verified', 'Unit', 'Decision']}
                                                rows={latest(run, 'verify')!.assessments.map((x: Doc, i: number) => [
                                                    x.code,
                                                    x.verified ?? 'Excluded',
                                                    x.unit,
                                                    latest(run, 'verify')!.claimDecisions?.[i]?.decision ?? 'qualified',
                                                ])}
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
                {workspace.locked ? 'Retry' : 'Sign & send'} {action === 'consent' ? (decline ? 'refusal' : 'permission') : `/on_${action}`} →
            </button>
        </>
    );
}
