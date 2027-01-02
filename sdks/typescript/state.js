import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { canonicalize, digest } from './index.js';
import { requireThat } from './network.js';

export class Store {
  constructor(path, directory) {
    this.directory = directory;
    this.id = directory.network.localId;
    this.db = new DatabaseSync(path);
    try {
      this.db.exec(readFileSync(new URL('store.sql', import.meta.url), 'utf8'));
      this.transaction(() => {}, true);
    } catch (e) {
      this.close();
      throw e;
    }
  }
  close() {
    this.db.close();
  }
  get(category, id) {
    const row = this.db.prepare('SELECT body FROM dmrv_state WHERE category=? AND id=?').get(category, id);
    return row ? JSON.parse(row.body) : null;
  }
  put(category, id, value) {
    this.db
      .prepare('INSERT INTO dmrv_state VALUES(?,?,?) ON CONFLICT(category,id) DO UPDATE SET body=excluded.body')
      .run(category, id, canonicalize(value));
  }
  transaction(work, initialize = false) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const d = this.directory;
      d.live();
      const prior = this.get('network', 'pin');
      const identity = digest([this.id, d.network.domain, d.network.proofDomain]);
      if (initialize && (!prior || prior.serial < d.serial)) {
        requireThat(!prior || prior.identity === identity, 'INVALID_CONTEXT');
        this.put('network', 'pin', { identity, serial: d.serial, fingerprint: d.fingerprint });
        this.log('directory', d.fingerprint);
      } else requireThat(prior?.identity === identity && prior?.fingerprint === d.fingerprint, 'CONFLICTING_REVISION');
      const result = work();
      requireThat(!result?.then, 'INVALID_CONTEXT');
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  log(event, subject) {
    const last = this.db.prepare('SELECT seq,fingerprint FROM dmrv_log ORDER BY seq DESC LIMIT 1').get();
    const entry = {
      seq: (last?.seq ?? 0) + 1,
      previous: last?.fingerprint ?? null,
      event,
      at: Date.now(),
      subject: digest(subject),
    };
    this.db.prepare('INSERT INTO dmrv_log VALUES(?,?,?)').run(entry.seq, canonicalize(entry), digest(entry));
  }
  audit(checkpoint) {
    let previous = null,
      n = 0,
      seen = !checkpoint;
    for (const row of this.db.prepare('SELECT * FROM dmrv_log ORDER BY seq').iterate()) {
      const entry = JSON.parse(row.entry);
      requireThat(
        row.seq === ++n && entry.seq === n && entry.previous === previous && digest(entry) === row.fingerprint,
        'DIGEST_MISMATCH',
      );
      previous = row.fingerprint;
      if (checkpoint?.seq === n && checkpoint.fingerprint === previous) seen = true;
    }
    requireThat(seen && n > 0, 'DIGEST_MISMATCH');
    return { seq: n, fingerprint: previous };
  }
}
