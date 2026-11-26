CREATE TABLE IF NOT EXISTS account_limits (
    id TEXT PRIMARY KEY CHECK (id = 'global'),
    day TEXT NOT NULL,
    daily_uploads INTEGER NOT NULL DEFAULT 0 CHECK (daily_uploads >= 0),
    used_bytes INTEGER NOT NULL DEFAULT 0 CHECK (used_bytes >= 0)
);

INSERT OR IGNORE INTO account_limits (id, day, daily_uploads, used_bytes)
VALUES ('global', date('now'), 0, 0);
