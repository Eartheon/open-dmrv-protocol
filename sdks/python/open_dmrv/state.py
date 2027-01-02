import json
import sqlite3
from contextlib import contextmanager
from importlib.resources import files
from threading import RLock

from . import canonicalize, digest
from .network import now, require


class Store:
    def __init__(self, path, directory):
        self.directory = directory
        self.id = directory.network.local_id
        self.lock = RLock()
        self.db = sqlite3.connect(path, isolation_level=None, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        try:
            self.db.executescript(files(__package__).joinpath("store.sql").read_text())
            with self.transaction(True):
                pass
        except BaseException:
            self.close()
            raise

    def close(self):
        with self.lock:
            self.db.close()

    def get(self, category, key):
        row = self.db.execute(
            "SELECT body FROM dmrv_state WHERE category=? AND id=?", (category, key)
        ).fetchone()
        return json.loads(row[0]) if row else None

    def put(self, category, key, value):
        self.db.execute(
            "INSERT INTO dmrv_state VALUES(?,?,?) ON CONFLICT(category,id) DO UPDATE SET body=excluded.body",
            (category, key, canonicalize(value).decode()),
        )

    @contextmanager
    def transaction(self, initialize=False):
        with self.lock:
            self.db.execute("BEGIN IMMEDIATE")
            try:
                d = self.directory
                d.live()
                prior = self.get("network", "pin")
                identity = digest([self.id, d.network.domain, d.network.proof_domain])
                if initialize and (not prior or prior["serial"] < d.serial):
                    require(
                        not prior or prior["identity"] == identity, "INVALID_CONTEXT"
                    )
                    self.put(
                        "network",
                        "pin",
                        {
                            "identity": identity,
                            "serial": d.serial,
                            "fingerprint": d.fingerprint,
                        },
                    )
                    self.log("directory", d.fingerprint)
                else:
                    require(
                        prior
                        and prior["identity"] == identity
                        and prior["fingerprint"] == d.fingerprint,
                        "CONFLICTING_REVISION",
                    )
                yield
                self.db.execute("COMMIT")
            except BaseException:
                self.db.execute("ROLLBACK")
                raise

    def log(self, event, subject):
        last = self.db.execute(
            "SELECT seq,fingerprint FROM dmrv_log ORDER BY seq DESC LIMIT 1"
        ).fetchone()
        entry = {
            "seq": last[0] + 1 if last else 1,
            "previous": last[1] if last else None,
            "event": event,
            "at": now(),
            "subject": digest(subject),
        }
        self.db.execute(
            "INSERT INTO dmrv_log VALUES(?,?,?)",
            (entry["seq"], canonicalize(entry).decode(), digest(entry)),
        )

    def audit(self, checkpoint=None):
        previous, n, seen = None, 0, not checkpoint
        with self.lock:
            for row in self.db.execute("SELECT * FROM dmrv_log ORDER BY seq"):
                n += 1
                entry = json.loads(row["entry"])
                require(
                    row["seq"] == entry["seq"] == n
                    and entry["previous"] == previous
                    and digest(entry) == row["fingerprint"],
                    "DIGEST_MISMATCH",
                )
                previous = row["fingerprint"]
                if (
                    checkpoint
                    and checkpoint["seq"] == n
                    and checkpoint["fingerprint"] == previous
                ):
                    seen = True
        require(seen and n > 0, "DIGEST_MISMATCH")
        return {"seq": n, "fingerprint": previous}
