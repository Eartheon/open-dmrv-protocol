import type { Metadata } from 'next';
import 'mapbox-gl/dist/mapbox-gl.css';
import './globals.css';
import './pilot.css';
export const metadata: Metadata = {
    title: 'Open dMRV · Network pilot',
    description: 'Trace an agricultural monitoring report across independent local workspaces.',
};
export default function Layout({ children }: { children: React.ReactNode }) {
    return (
        <html lang='en'>
            <body>
                <a className='skip' href='#main'>
                    Skip to content
                </a>
                {children}
            </body>
        </html>
    );
}
