"""
Dual database compatibility layer for MAXMARKET:
- Uses Neon / PostgreSQL via pg8000 when DATABASE_URL or POSTGRES_URL is configured (e.g. Vercel Production).
- Falls back cleanly to SQLite locally or during test suite runs.
Exposes sqlite3-compatible Connection, Cursor, and Row semantics so existing SQL queries operate identically.
"""

import decimal
import os
import re
import sqlite3
import ssl
from urllib.parse import parse_qs, unquote, urlparse

try:
    import pg8000.dbapi as pg_dbapi
    PG8000_AVAILABLE = True
    PG_INTEGRITY_ERRORS = (pg_dbapi.IntegrityError,)
except Exception:  # pragma: no cover - fallback when pg8000 is absent
    pg_dbapi = None
    PG8000_AVAILABLE = False
    PG_INTEGRITY_ERRORS = ()


def get_postgres_url():
    """Return configured Postgres connection URI when active, else empty string."""
    force_sqlite = os.environ.get("MAXMARKET_FORCE_SQLITE", "").strip().lower()
    if force_sqlite in ("1", "true", "yes"):
        return ""
    for key in (
        "DATABASE_URL",
        "POSTGRES_URL",
        "POSTGRES_PRISMA_URL",
        "DATABASE_URL_UNPOOLED",
        "POSTGRES_URL_NON_POOLING",
    ):
        val = (os.environ.get(key) or "").strip()
        if val.startswith(("postgres://", "postgresql://")):
            return val
    return ""


def is_postgres_enabled():
    return bool(PG8000_AVAILABLE and get_postgres_url())


class DbRow(dict):
    """Dict subclass supporting column lookup by name, .keys(), and dict(row) just like sqlite3.Row."""

    @staticmethod
    def _coerce(value):
        if isinstance(value, decimal.Decimal):
            return float(value)
        if isinstance(value, memoryview):
            return bytes(value)
        return value

    def __init__(self, columns, values):
        super().__init__(
            (col, self._coerce(val)) for col, val in zip(columns, values)
        )


def _split_outside_quotes(text, sep=";"):
    """Split SQL script text on `sep` only outside string literals, comments, or identifiers."""
    parts = []
    buf = []
    in_sq = False
    in_dq = False
    in_line_comment = False
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if in_line_comment:
            buf.append(ch)
            if ch == "\n":
                in_line_comment = False
        elif in_sq:
            buf.append(ch)
            if ch == "'":
                if nxt == "'":
                    buf.append(nxt)
                    i += 1
                else:
                    in_sq = False
        elif in_dq:
            buf.append(ch)
            if ch == '"':
                in_dq = False
        else:
            if ch == "-" and nxt == "-":
                buf.append("--")
                i += 1
                in_line_comment = True
            elif ch == "'":
                buf.append(ch)
                in_sq = True
            elif ch == '"':
                buf.append(ch)
                in_dq = True
            elif ch == sep:
                stmt = "".join(buf).strip()
                if stmt:
                    parts.append(stmt)
                buf = []
            else:
                buf.append(ch)
        i += 1
    tail = "".join(buf).strip()
    if tail:
        parts.append(tail)
    return parts


def _replace_outside_quotes(sql, target="?", replacement="%s"):
    """Replace `target` outside single/double-quoted strings so literals remain untouched."""
    out = []
    in_sq = False
    in_dq = False
    i = 0
    n = len(sql)
    t_len = len(target)
    while i < n:
        ch = sql[i]
        nxt = sql[i + 1] if i + 1 < n else ""
        if in_sq:
            out.append(ch)
            if ch == "'":
                if nxt == "'":
                    out.append(nxt)
                    i += 1
                else:
                    in_sq = False
            i += 1
        elif in_dq:
            out.append(ch)
            if ch == '"':
                in_dq = False
            i += 1
        else:
            if ch == "'":
                out.append(ch)
                in_sq = True
                i += 1
            elif ch == '"':
                out.append(ch)
                in_dq = True
                i += 1
            elif sql[i:i + t_len] == target:
                out.append(replacement)
                i += t_len
            else:
                out.append(ch)
                i += 1
    return "".join(out)


def _rewrite_insert_or_replace(sql):
    """Convert known SQLite INSERT OR REPLACE statements into PostgreSQL ON CONFLICT upserts."""
    if re.search(r"INSERT\s+OR\s+REPLACE\s+INTO\s+phone_otps\b", sql, re.IGNORECASE):
        rewritten = re.sub(
            r"INSERT\s+OR\s+REPLACE\s+INTO\s+phone_otps",
            "INSERT INTO phone_otps",
            sql,
            flags=re.IGNORECASE,
        ).rstrip(";")
        return (
            rewritten
            + " ON CONFLICT (phone, email) DO UPDATE SET "
            + "code = EXCLUDED.code, attempts = EXCLUDED.attempts, "
            + "expires_at = EXCLUDED.expires_at, created_at = EXCLUDED.created_at"
        )

    if re.search(r"INSERT\s+OR\s+REPLACE\s+INTO\s+uploaded_assets\b", sql, re.IGNORECASE):
        rewritten = re.sub(
            r"INSERT\s+OR\s+REPLACE\s+INTO\s+uploaded_assets",
            "INSERT INTO uploaded_assets",
            sql,
            flags=re.IGNORECASE,
        ).rstrip(";")
        return (
            rewritten
            + " ON CONFLICT (asset_key) DO UPDATE SET "
            + "mime_type = EXCLUDED.mime_type, data = EXCLUDED.data"
        )

    if re.search(r"INSERT\s+OR\s+REPLACE\s+INTO\s+users\b", sql, re.IGNORECASE):
        rewritten = re.sub(
            r"INSERT\s+OR\s+REPLACE\s+INTO\s+users",
            "INSERT INTO users",
            sql,
            flags=re.IGNORECASE,
        ).rstrip(";")
        return (
            rewritten
            + " ON CONFLICT (id) DO UPDATE SET "
            + "email = EXCLUDED.email, full_name = EXCLUDED.full_name, "
            + "phone = EXCLUDED.phone, role = EXCLUDED.role"
        )
    return sql


def translate_sql_for_postgres(sql):
    """Translate MAXMARKET SQLite SQL statements into valid PostgreSQL statements."""
    stripped = (sql or "").strip()
    if not stripped:
        return None
    if stripped.upper().startswith("PRAGMA "):
        return None

    out = stripped
    # Timestamps formatted identically to SQLite datetime('now') in UTC text
    out = re.sub(
        r"datetime\(\s*'now'\s*\)",
        "to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS')",
        out,
        flags=re.IGNORECASE,
    )

    # DDL adjustments
    if re.match(r"^\s*CREATE\s+TABLE\b", out, re.IGNORECASE):
        out = re.sub(r"\bBLOB\b", "BYTEA", out)
        out = re.sub(r"\bREAL\b", "DOUBLE PRECISION", out)
    elif re.match(r"^\s*ALTER\s+TABLE\b", out, re.IGNORECASE):
        out = re.sub(
            r"\bADD\s+COLUMN\s+(?!IF\s+NOT\s+EXISTS\b)",
            "ADD COLUMN IF NOT EXISTS ",
            out,
            flags=re.IGNORECASE,
        )
        out = re.sub(r"\bBLOB\b", "BYTEA", out)
        out = re.sub(r"\bREAL\b", "DOUBLE PRECISION", out)

    # Insert variants
    if re.search(r"\bINSERT\s+OR\s+IGNORE\s+INTO\b", out, re.IGNORECASE):
        out = re.sub(
            r"\bINSERT\s+OR\s+IGNORE\s+INTO\b",
            "INSERT INTO",
            out,
            flags=re.IGNORECASE,
        ).rstrip(";")
        out = out + " ON CONFLICT DO NOTHING"
    elif re.search(r"\bINSERT\s+OR\s+REPLACE\s+INTO\b", out, re.IGNORECASE):
        out = _rewrite_insert_or_replace(out)

    # Replace `?` placeholders outside quotes with `%s` for pg8000 format paramstyle
    out = _replace_outside_quotes(out, "?", "%s")
    return out


class PgCursor:
    """sqlite3-like Cursor wrapper around a pg8000 cursor."""

    def __init__(self, raw_cursor):
        self._cur = raw_cursor
        self._cols = []

    @property
    def rowcount(self):
        return self._cur.rowcount

    @property
    def description(self):
        return self._cur.description

    def _sync_cols(self):
        desc = self._cur.description
        self._cols = [d[0] for d in desc] if desc else []

    def execute(self, sql, params=()):
        pg_sql = translate_sql_for_postgres(sql)
        if pg_sql is None:
            self._cols = []
            return self
        bound = tuple(params) if params is not None else ()
        self._cur.execute(pg_sql, bound)
        self._sync_cols()
        return self

    def executemany(self, sql, seq_of_params):
        pg_sql = translate_sql_for_postgres(sql)
        if pg_sql is None:
            self._cols = []
            return self
        rows = [tuple(p) for p in seq_of_params]
        if rows:
            self._cur.executemany(pg_sql, rows)
        self._cols = []
        return self

    def executescript(self, script):
        for stmt in _split_outside_quotes(script, ";"):
            self.execute(stmt)
        return self

    def fetchone(self):
        row = self._cur.fetchone()
        if row is None:
            return None
        return DbRow(self._cols, row)

    def fetchall(self):
        rows = self._cur.fetchall()
        if not rows:
            return []
        return [DbRow(self._cols, r) for r in rows]

    def close(self):
        try:
            self._cur.close()
        except Exception:
            pass


class PgConnection:
    """sqlite3-like Connection wrapper around a pg8000 connection."""

    def __init__(self, dsn):
        parsed = urlparse(dsn)
        qs = parse_qs(parsed.query)
        sslmode = (qs.get("sslmode", ["require"])[0] or "require").lower()
        ssl_context = None if sslmode == "disable" else ssl.create_default_context()
        self._conn = pg_dbapi.connect(
            user=unquote(parsed.username or ""),
            password=unquote(parsed.password or ""),
            host=parsed.hostname or "localhost",
            port=int(parsed.port or 5432),
            database=(parsed.path or "").lstrip("/") or "neondb",
            ssl_context=ssl_context,
            timeout=15,
        )

    def cursor(self):
        return PgCursor(self._conn.cursor())

    def execute(self, sql, params=()):
        cur = self.cursor()
        cur.execute(sql, params)
        return cur

    def executemany(self, sql, seq_of_params):
        cur = self.cursor()
        cur.executemany(sql, seq_of_params)
        return cur

    def executescript(self, script):
        cur = self.cursor()
        cur.executescript(script)
        return cur

    def commit(self):
        self._conn.commit()

    def rollback(self):
        self._conn.rollback()

    def close(self):
        try:
            self._conn.close()
        except Exception:
            pass


def open_db_connection(sqlite_path):
    """Open Neon PostgreSQL when configured, otherwise open local SQLite with Row factory."""
    pg_url = get_postgres_url()
    if pg_url and PG8000_AVAILABLE:
        return PgConnection(pg_url)
    conn = sqlite3.connect(sqlite_path, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn
