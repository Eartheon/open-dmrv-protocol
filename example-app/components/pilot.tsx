'use client';
import { useEffect, useState } from 'react';
import { developer, labels, latest, parties, who, type Period } from '@/pilot/network';
import type { Doc } from '@/lib/model';
import { Setup } from './pilot-setup';
import { Landing, ProjectList, Forum, projectsUrl } from './pilot-home';
import { Task } from './pilot-task';
import { Incoming, Report, Tree, ist, short, ProofLink } from './pilot-report';
import { verifyBundle } from '@/pilot/public-check';

async function api(actor: string, op: string, body: Doc = {}) {
    const response = await fetch('/api/pilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, actor, op }),
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error);
    return data;
}
function PublicProof({ issuer, hash }: { issuer: string; hash: string }) {
    const [data, setData] = useState<Doc | null>(null),
        [error, setError] = useState('');
    useEffect(() => {
        api(issuer, 'public', { hash })
            .then(async (bundle) => {
                const checks = await verifyBundle(bundle, hash, issuer);
                setData({ ...bundle, checks });
            })
            .catch((e) => setError(e.message));
    }, [issuer, hash]);
    return (
        <div className='pilot'>
            <main id='main'>
                <a href='/'>← Open dMRV</a>
                <section className='box proof'>
                    <div className='kicker'>Public verification · sandbox</div>
                    <h1>Attestation integrity</h1>
                    <code>{hash}</code>
                    {error && <p role='alert'>{error}</p>}
                    {data ? (
                        <>
                            <h2>{who(issuer).name}</h2>
                            {Object.entries(data.checks).map(([k, v]) => (
                                <p key={k} className={v ? 'receipt' : 'warning'}>
                                    {v ? '✓ Pass' : '✕ Failed'} · {k}
                                </p>
                            ))}
                            <p>
                                These checks run in your browser with the sandbox authority’s supplied public key. They establish internal consistency.
                                Accreditation and scientific validity require external review.
                            </p>
                            <Tree value={data.attestation} />
                        </>
                    ) : (
                        !error && <p>Checking the record…</p>
                    )}
                </section>
            </main>
        </div>
    );
}
const title = (action: string) => labels[action] ?? (action === 'complete' ? 'Attested' : 'Rejected');
function Log({ events }: { events: Doc[] }) {
    return (
        <>
            <h2>Protocol exchanges</h2>
            <p>
                Signed requests receive HTTP 202. A manual callback returns the result and receives HTTP 200. Expand any exchange to inspect both signatures and
                its ACK.
            </p>
            {!events.length && <p>No messages here yet.</p>}
            {events.map((e, i) => (
                <details key={i}>
                    <summary>
                        {e.packet ? `${e.direction} · /${e.packet.context.action} · ${e.status} ACK` : 'Evidence grant'} <small>{ist(e.at)} IST</small>
                    </summary>
                    {e.packet && (
                        <p>
                            {who(e.packet.context.sender.partyId).name} → {who(e.packet.context.receiver.partyId).name}
                        </p>
                    )}
                    <Tree value={e} label='Exchange' />
                </details>
            ))}
        </>
    );
}
export function Home({ initial = 'home' }: { initial?: 'home' | 'list' | 'create' }) {
    const [catalog, setCatalog] = useState<Doc[]>([]),
        [items, setItems] = useState<Doc[]>([]);
    const [screen, setScreen] = useState<string>(initial === 'home' ? 'home' : 'loading'),
        [actor, setActor] = useState(developer),
        [tab, setTab] = useState('Activity');
    const [id, setId] = useState(''),
        [desk, setDesk] = useState<Doc | null>(null),
        [guide, setGuide] = useState<Doc | null>(null);
    const [busy, setBusy] = useState(false),
        [error, setError] = useState(''),
        [proof, setProof] = useState<Doc | null>(null);
    async function load(pid: string, as: string, view = 'Activity') {
        if (!pid) {
            setItems(await api(as, 'list'));
            setActor(as);
            setId('');
            setScreen('list');
            setDesk(null);
            setGuide(null);
            return;
        }
        const records = await api(developer, 'list');
        const summary = records.find((p: Doc) => p.id === pid);
        if (!summary) throw Error('Period unavailable. Open Projects to choose a saved report.');
        const w = await api(as, 'workspace', { id: pid, requestId: summary.pending });
        if (!w.run) {
            location.assign(projectsUrl(as));
            return;
        }
        setActor(as);
        setId(pid);
        setGuide(summary);
        setDesk(w);
        setScreen('period');
        setTab(view);
    }
    async function perform(work: () => Promise<any>) {
        setBusy(true);
        setError('');
        try {
            return await work();
        } catch (e) {
            setError((e as Error).message);
            return null;
        } finally {
            setBusy(false);
        }
    }
    useEffect(() => {
        const params = new URLSearchParams(location.search);
        if (params.has('proof')) {
            setProof({ issuer: params.get('issuer'), hash: params.get('proof') });
            return;
        }
        const as = parties.find((p) => p.id === params.get('actor'))?.id ?? developer;
        if (initial === 'home' && !params.has('period')) {
            setActor(as);
            return;
        }
        void perform(async () => {
            if (initial === 'create') {
                setCatalog(await api(developer, 'search'));
                setScreen('create');
            } else await load(params.get('period') || '', as);
        });
    }, [initial]);
    const open = (pid: string, as = developer, view = 'Activity') =>
        perform(async () => {
            await load(pid, as, view);
            history.replaceState(null, '', projectsUrl(as, pid));
            window.scrollTo(0, 0);
        });
    const send = (op: string, body: Doc) =>
        perform(async () => {
            const result = await api(actor, op, { ...body, id });
            if (op === 'inspect') return result;
            const key = op === 'create' ? result.id : id;
            if (op === 'create') {
                location.assign(projectsUrl(developer, key));
                return result;
            }
            await load(key, developer);
            history.replaceState(null, '', projectsUrl(developer, key));
            window.scrollTo(0, 0);
            return result;
        });
    if (proof) return <PublicProof issuer={proof.issuer} hash={proof.hash} />;
    const run: Period | null = desk?.run;
    const action = guide?.step.action,
        target = guide?.step.target;
    const active = screen === 'period' && desk && guide;
    const assigned = active && (actor === developer || (actor === target && desk.received));
    const latestDoc = run?.records.at(-1);
    const localReply = desk?.inbox[0]?.result;
    const replyDoc = localReply
        ? (Object.values(localReply.message)
              .flat()
              .find((d: any) => d?.proof) as Doc)
        : undefined;
    const record = actor !== developer && replyDoc && !desk?.received ? replyDoc : latestDoc;
    const viewRun = run && replyDoc && !desk?.received && actor !== developer ? { ...run, records: [...run.records, replyDoc] } : run;
    return (
        <div className='pilot'>
            <header>
                <div>
                    <a className='word' aria-label='Open dMRV home' href={actor === developer ? '/' : '/?actor=' + actor}>
                        <svg width='34' height='34' viewBox='0 0 36 36' fill='none' stroke='currentColor' strokeWidth='2.4'>
                            <path d='m3 11 15-8 15 8-15 8Z M3 18l15 8 15-8 M3 25l15 8 15-8' />
                        </svg>
                        Open <b>dMRV</b>
                    </a>
                    <nav>
                        <a href={projectsUrl(actor)} aria-current={screen === 'list' ? 'page' : undefined}>
                            Projects
                        </a>
                        {actor === developer && (
                            <a href='/projects/new' aria-current={screen === 'create' ? 'page' : undefined}>
                                + New project
                            </a>
                        )}
                    </nav>
                    <label className='actor'>
                        <span>Active workspace</span>
                        <select
                            aria-label='Active organisation'
                            disabled={busy}
                            value={actor}
                            onChange={(e) => {
                                if (active) void open(id, e.target.value);
                                else location.assign(projectsUrl(e.target.value));
                            }}
                        >
                            {parties.map((p) => (
                                <option key={p.id} value={p.id}>
                                    {p.name}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>
            </header>
            <main id='main'>
                {error && (
                    <div role='alert'>
                        {error}{' '}
                        <button className='minor' onClick={() => location.reload()}>
                            Reload
                        </button>
                    </div>
                )}
                {screen === 'loading' && <p>Opening local workspaces…</p>}
                {screen === 'home' && <Landing actor={actor} />}
                {screen === 'create' && <Setup catalog={catalog} busy={busy} create={(body) => send('create', body)} />}
                {screen === 'list' && <ProjectList actor={actor} items={items} title={title} />}
                {active && (
                    <>
                        <div className='heading'>
                            <div>
                                <div className='kicker'>
                                    {who(actor).name} · localhost:{desk.port}
                                </div>
                                <h1>{guide.name}</h1>
                                <p>
                                    {guide.start} — {guide.end} · {guide.profiles.join(' / ')} · {who(guide.registry).name}
                                </p>
                            </div>
                            <button className='minor' disabled={busy} onClick={() => open(id, actor, tab)}>
                                Refresh ↻
                            </button>
                        </div>
                        <div className='track'>
                            {Object.entries(labels).map(([key, label], i) => (
                                <div
                                    key={key}
                                    className={
                                        action === key
                                            ? 'current'
                                            : action === 'complete' || i < Object.keys(labels).indexOf(action === 'rejected' ? 'verify' : action)
                                              ? 'done'
                                              : ''
                                    }
                                >
                                    <em>{i ? '0' + i : 'Pre'}</em>
                                    {label}
                                </div>
                            ))}
                        </div>
                        <div className='split work'>
                            <section className='box task' aria-busy={busy}>
                                <div className='kicker'>
                                    {actor === developer
                                        ? desk.received
                                            ? 'In-house service'
                                            : 'Project implementor'
                                        : desk.received
                                          ? `${title(action)} · inbox`
                                          : 'Organisation workspace'}
                                </div>
                                {assigned && run ? (
                                    <>
                                        {desk.failed && (
                                            <p className='warning'>
                                                Last request failed: {desk.failed.code} · {desk.failed.message}. Review the request before resubmitting.
                                            </p>
                                        )}
                                        <Task
                                            key={`${actor}-${id}-${run.records.length}-${guide.pending}`}
                                            run={run}
                                            actor={actor}
                                            workspace={desk}
                                            busy={busy}
                                            send={send}
                                            switchTo={(v) => open(id, v)}
                                        />
                                    </>
                                ) : (
                                    <>
                                        <h2>{who(actor).name}</h2>
                                        <p>{who(actor).detail}</p>
                                        <p>No outstanding request here for this period. Your workspace only receives records shared through its exchanges.</p>
                                        <button className='primary' onClick={() => open(id, guide.pending ? target : developer)}>
                                            Continue as {who(guide.pending ? target : developer).name} →
                                        </button>
                                    </>
                                )}
                                {actor !== developer && (
                                    <button className='minor' onClick={() => open(id)}>
                                        ← Project implementor
                                    </button>
                                )}
                            </section>
                            <section className='box reference'>
                                <div className='tabs'>
                                    {['Activity', 'Report', 'Protocol', 'JSON'].map((t) => (
                                        <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
                                            {t}
                                        </button>
                                    ))}
                                </div>
                                {tab === 'Activity' && (
                                    <>
                                        {desk.received && (
                                            <div className='receipt'>
                                                <span className='kicker'>New request · {action === 'consent' ? 'Land permission' : '/' + action}</span>
                                                <h3>
                                                    {who(developer).name} → {who(actor).name}
                                                </h3>
                                                <p>
                                                    {run?.plan.sites.length} parcels · {guide.profiles.join(' / ')} · {guide.start} — {guide.end}
                                                </p>
                                                <button className='minor' onClick={() => setTab('Report')}>
                                                    {['verify', 'attest'].includes(action) ? 'Review incoming report' : 'Review plan and records'} →
                                                </button>
                                            </div>
                                        )}
                                        {record && <Incoming doc={record} />}
                                        {!record && !desk.received && (
                                            <p>
                                                {run
                                                    ? 'Your plan is saved. Signed responses will appear here as they arrive.'
                                                    : 'Nothing has been shared with this organisation yet.'}
                                            </p>
                                        )}
                                        {viewRun && latest(viewRun, 'attest') && <ProofLink doc={latest(viewRun, 'attest')!} />}
                                        {viewRun && (
                                            <>
                                                <h3>Assigned workspaces</h3>
                                                <p>Switch organisation to see its inbox, report and local protocol history.</p>
                                                {[
                                                    ...new Set<string>([
                                                        developer,
                                                        ...viewRun.plan.sites.map((s: Doc) => s.controller),
                                                        ...(Object.values(viewRun.plan.roles) as string[]),
                                                    ]),
                                                ].map((a) => (
                                                    <button key={a} className='projectrow' disabled={busy || actor === a} onClick={() => open(id, a)}>
                                                        <span>
                                                            {who(a).name}
                                                            <small>
                                                                {[
                                                                    a === developer ? 'Implementor' : '',
                                                                    who(a).roles.includes('consent') ? 'Farmer' : '',
                                                                    ...Object.keys(viewRun.plan.roles)
                                                                        .filter((k) => viewRun.plan.roles[k] === a)
                                                                        .map((k) => labels[k]),
                                                                ]
                                                                    .filter(Boolean)
                                                                    .join(' · ')}
                                                            </small>
                                                        </span>
                                                        {a === actor ? 'Here' : a === target && guide.pending ? 'Inbox →' : '↗'}
                                                    </button>
                                                ))}
                                            </>
                                        )}
                                    </>
                                )}
                                {tab === 'Report' && (viewRun ? <Report key={`${actor}-${id}`} run={viewRun} /> : <p>No report received.</p>)}
                                {tab === 'Protocol' && <Log events={desk.journal} />}
                                {tab === 'JSON' && (
                                    <>
                                        <p>Inspect the local copy, including prior versions. Expand only the fields you need.</p>
                                        {record && <Tree key={record.id} value={record} label={record.type} />}
                                        {viewRun && <Tree value={viewRun} label={'Period · ' + short(viewRun.id)} />}
                                    </>
                                )}
                            </section>
                        </div>
                    </>
                )}
                <div className='foot'>
                    {screen === 'home' ? <b>Open dMRV · ONCM pilot sandbox</b> : <Forum />}
                    <span>Fictional participants · synthetic evidence · no credit issuance</span>
                </div>
            </main>
            {busy && <div role='status'>Contacting local workspaces…</div>}
        </div>
    );
}
