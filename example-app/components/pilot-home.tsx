import { developer, who } from '@/pilot/network';
import type { Doc } from '@/lib/model';

export function projectsUrl(actor: string, period?: string) {
    const query = new URLSearchParams();
    if (actor !== developer) query.set('actor', actor);
    if (period) query.set('period', period);
    return '/projects' + (query.size ? '?' + query : '');
}

export function Forum() {
    return (
        <a className='forum' href='https://urbaninformatics.forum/' target='_blank' rel='noreferrer'>
            <img src='/forum-logo.webp' alt='Forum for Urban Informatics' width='180' height='33' />
        </a>
    );
}

function Landscape() {
    return (
        <svg className='landscape' aria-hidden='true' viewBox='0 0 560 320' fill='none'>
            <defs>
                <pattern id='rows' patternUnits='userSpaceOnUse' width='8' height='8' patternTransform='rotate(32)'>
                    <path d='M0 0V8' stroke='#c2e6ab' strokeWidth='2' />
                </pattern>
                <pattern id='grid' patternUnits='userSpaceOnUse' width='24' height='24'>
                    <path d='M0 24L24 24V0' stroke='#dcf3cf' strokeWidth='1' opacity='.35' />
                </pattern>
            </defs>
            <g stroke='#bce4af' strokeLinejoin='round'>
                <path d='M38 178 281 60 522 178 281 296Z' fill='url(#grid)' opacity='.55' />
                <path d='M38 153 281 35 522 153 281 271Z' fill='#287060' />
                <path d='M38 153 168 90 316 163 189 227Z' fill='url(#rows)' />
                <path d='M168 90 281 35 428 107 316 163Z' fill='#82aa70' />
                <path d='M189 227 316 163 410 208 281 271Z' fill='#638c59' />
                <path d='M316 163 428 107 522 153 410 208Z' fill='url(#rows)' />
                <path d='M240 55Q218 96 281 100T351 151Q348 189 438 194' stroke='#124f47' strokeWidth='13' />
                <path d='M240 55Q218 96 281 100T351 151Q348 189 438 194' stroke='#91d5cd' strokeWidth='6' />
                <path d='M38 153V178M281 271V296M522 153V178' strokeDasharray='3 4' />
                {[
                    [139, 158, 89],
                    [309, 197, 100],
                    [398, 157, 44],
                ].map(([x, y, h]) => (
                    <g key={x}>
                        <ellipse cx={x} cy={y} rx='16' ry='8' fill='#f7ffd2' fillOpacity='.2' />
                        <path d={`M${x} ${y}V${h}`} strokeDasharray='4 4' />
                        <circle cx={x} cy={h} r='7' fill='#e3f5b0' />
                    </g>
                ))}
                <path d='M139 89 309 100 398 44' strokeDasharray='4 6' />
            </g>
        </svg>
    );
}

export function Landing({ actor }: { actor: string }) {
    return (
        <div className='landing'>
            <section className='hero'>
                <div>
                    <span className='kicker'>Open dMRV · Protocol in practice</span>
                    <h1>
                        See how <em>trust is built.</em>
                    </h1>
                    <p>
                        Follow an environmental claim from field evidence to a signed attestation. Step into each participant’s workspace to see what they
                        receive, check and sign.
                    </p>
                </div>
                <Landscape />
                <ol>
                    {['Register', 'Monitor', 'Report', 'Verify', 'Attest'].map((name, i) => (
                        <li key={name}>
                            <em>0{i + 1}</em>
                            {name}
                        </li>
                    ))}
                </ol>
            </section>
            <div className='heading'>
                <h2>Choose your context</h2>
                <Forum />
            </div>
            <div className='split'>
                <article className='box'>
                    <div className='line'>
                        <span className='kicker'>Agriculture</span>
                        <span className='tag'>Available</span>
                    </div>
                    <h2>Carbon Markets</h2>
                    <p>
                        Map farms, collect permissions and combine field observations with satellite readings. Review the resulting claims with an independent
                        verifier.
                    </p>
                    <div className='buttons'>
                        {actor === developer && (
                            <a className='primary' href='/projects/new'>
                                Start a project →
                            </a>
                        )}
                        <a className={actor === developer ? 'minor' : 'primary'} href={projectsUrl(actor)}>
                            Browse projects →
                        </a>
                    </div>
                </article>
                <article className='box soon'>
                    <div className='line'>
                        <span className='kicker'>Built environment</span>
                        <span className='tag'>Coming soon</span>
                    </div>
                    <h2>Digital Twins</h2>
                    <p>Trace environmental observations into a digital twin. Check the sources, review changes and see who approved each release.</p>
                </article>
            </div>
            <details className='guide'>
                <summary>How to explore the pilot</summary>
                <p>
                    Start as Delta Projects. Send a request and open the recipient’s workspace to sign the reply. The Protocol tab shows both the delivery
                    receipt and the callback. Try asking for changes during verification to compare report versions.
                </p>
            </details>
        </div>
    );
}

export function ProjectList({ actor, items, title }: { actor: string; items: Doc[]; title: (action: string) => string }) {
    const groups = Object.groupBy(items, (p) => p.projectId);
    const owner = actor === developer;
    const registry = who(actor).roles.includes('register');
    return (
        <>
            <div className='heading'>
                <div>
                    <div className='kicker'>
                        {who(actor).name} ·{' '}
                        {owner ? 'Project implementor' : registry ? 'Registry' : who(actor).roles.includes('consent') ? 'Farmer' : 'Participant'}
                    </div>
                    <h1>{registry ? 'Registration applications' : 'Projects'}</h1>
                    {registry && items.length > 0 && (
                        <p>
                            {Object.entries(Object.groupBy(items, (p) => p.status))
                                .map(([label, entries]) => `${label}: ${entries?.length}`)
                                .join(' · ')}
                        </p>
                    )}
                    <p>
                        {owner
                            ? 'Open a monitoring period to resume work or review its report.'
                            : 'This list shows the projects and requests received by this workspace.'}
                    </p>
                </div>
                {owner && (
                    <a className='primary' href='/projects/new'>
                        + New project
                    </a>
                )}
            </div>
            {!items.length && (
                <section className='box empty'>
                    <h2>{owner ? 'No projects yet' : 'No projects received yet'}</h2>
                    <p>
                        {owner
                            ? 'Create your first project to select farms, set a monitoring period and invite participants.'
                            : `Projects appear here when the implementor sends a request to ${who(actor).name}.`}
                    </p>
                    {!owner && (
                        <a className='minor' href='/projects'>
                            View implementor projects →
                        </a>
                    )}
                </section>
            )}
            {Object.entries(groups).map(([project, periods]) => {
                if (!periods) return null;
                const first = periods[0];
                return (
                    <section className='box portfolio' key={project}>
                        <h2>{first.name}</h2>
                        <p>
                            {who(first.registry).name} · {periods.length} {periods.length === 1 ? 'entry' : 'entries'}
                        </p>
                        {periods
                            .sort((a, b) => b.start.localeCompare(a.start))
                            .map((p) => (
                                <a key={p.id} className='projectrow' href={projectsUrl(actor, p.id)}>
                                    <span>
                                        {p.start} → {p.end}
                                        <small>
                                            {p.profiles.join(' / ')} {p.application && `· Application v${p.application.revision}`}{' '}
                                            {p.registry !== first.registry && who(p.registry).name}
                                        </small>
                                        {p.clock === 'simulation' && <small>Simulated replay</small>}
                                    </span>
                                    <span className='tag'>
                                        {registry ? p.status : title(p.step.action)}
                                        {!registry &&
                                            (p.status ? ' · ' + p.status : p.decision === 'under_review' ? ' · Under review' : p.pending ? ' · pending' : '')}
                                    </span>
                                    <span aria-hidden='true'>→</span>
                                </a>
                            ))}
                    </section>
                );
            })}
        </>
    );
}
