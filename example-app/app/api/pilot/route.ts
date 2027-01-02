import { port, parties } from '@/pilot/network';
export const runtime = 'nodejs';

// Only sandbox controls pass through Next. Participants exchange signed messages directly.
export async function POST(request: Request) {
    const host = request.headers.get('host'),
        origin = request.headers.get('origin');
    if (
        !host ||
        !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ||
        (origin && origin !== `http://${host}`) ||
        request.headers.get('content-type') !== 'application/json'
    )
        return Response.json({ error: 'Local sandbox only.' }, { status: 403 });
    try {
        const { actor, op, ...body } = await request.json();
        if (
            !parties.some((p) => p.id === actor) ||
            ![
                'list',
                'search',
                'create',
                'workspace',
                'request',
                'respond',
                'inspect',
                'public',
                'draft',
                'withdraw',
                'status',
                'policies',
                'policy',
                'screen',
            ].includes(op)
        )
            return Response.json({ error: 'Unknown operation' }, { status: 400 });
        const response = await fetch(`http://127.0.0.1:${port(actor, Number(process.env.PILOT_PORT || 3420))}/ui/${op}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
            cache: 'no-store',
            redirect: 'error',
            signal: AbortSignal.timeout(40000),
        });
        return new Response(response.body, { status: response.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    } catch {
        return Response.json({ error: 'Participant offline. Start the workspace services with pnpm dev.' }, { status: 503 });
    }
}
