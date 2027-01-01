import { fork } from 'node:child_process';
import { parties } from './network.ts';

export function launch(env = process.env) {
    const children = parties.map((p) =>
        fork('pilot/participant.ts', [p.id], {
            execArgv: ['--experimental-strip-types', '--disable-warning=ExperimentalWarning'],
            env,
        })
    );
    const ready = Promise.all(
        children.map(
            (child, i) =>
                new Promise<void>((resolve, reject) => {
                    child.once('message', () => resolve());
                    child.once('error', reject);
                    child.once('exit', () => reject(Error(`${parties[i].name} could not start.`)));
                })
        )
    );
    return { children, ready };
}
