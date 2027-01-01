import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { launch } from '../pilot/launch.ts';
process.chdir(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const production = process.argv.includes('--production');
const { children, ready } = launch();
let stopping = false;
function stop(code = 0) {
    if (stopping) return;
    stopping = true;
    process.exitCode = code;
    for (const child of children) child.kill();
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
for (const child of children) child.on('exit', () => stop(1));
try {
    await ready;
    console.log(`${children.length} independent SQLite workspaces ready. Open http://localhost:3000`);
    const web = spawn(
        process.execPath,
        ['node_modules/next/dist/bin/next', production ? 'start' : 'dev', ...(production ? [] : ['--webpack']), '--hostname', '127.0.0.1', '--port', '3000'],
        { stdio: 'inherit' }
    );
    children.push(web);
    web.on('exit', (code) => stop(code || 0));
} catch (error) {
    console.error(error);
    stop(1);
}
