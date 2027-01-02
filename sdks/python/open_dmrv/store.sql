PRAGMA busy_timeout=5000;
PRAGMA journal_mode=WAL;
PRAGMA synchronous=FULL;
PRAGMA trusted_schema=OFF;
PRAGMA secure_delete=ON;
CREATE TABLE IF NOT EXISTS dmrv_state (
  category TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY(category,id)
) STRICT;
CREATE TABLE IF NOT EXISTS dmrv_holds (
  namespace TEXT NOT NULL, subject TEXT NOT NULL, profile TEXT NOT NULL,
  start TEXT NOT NULL, end TEXT NOT NULL, reservation TEXT NOT NULL,
  PRIMARY KEY(namespace,subject,profile,start,reservation)
) STRICT;
CREATE INDEX IF NOT EXISTS dmrv_reservation ON dmrv_holds(reservation);
CREATE TABLE IF NOT EXISTS dmrv_log (
  seq INTEGER PRIMARY KEY, entry TEXT NOT NULL, fingerprint TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS dmrv_mail (
  id TEXT PRIMARY KEY, direction TEXT NOT NULL, packet TEXT NOT NULL, fingerprint TEXT NOT NULL,
  state TEXT NOT NULL, created INTEGER NOT NULL, due INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  lease TEXT, receipt TEXT, correlation TEXT UNIQUE, error TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS dmrv_due ON dmrv_mail(state,due,created);
