// Earlier installations may have generated evidence under public/assets.
// Keep those files on disk while retiring the static evidence URLs.
export const config = { matcher: '/assets/:path*' };

export function proxy() {
    return new Response(null, { status: 410, headers: { 'Cache-Control': 'no-store' } });
}
