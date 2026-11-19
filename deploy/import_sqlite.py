"""One-time import of an old VaderMap SQLite database into the database configured in .env (PostgreSQL).

Usage (from the project root, after `flask --app app db upgrade`):

    uv run python deploy/import_sqlite.py /path/to/old/db.sqlite            # import
    uv run python deploy/import_sqlite.py /path/to/old/db.sqlite --dry-run  # check only, write nothing
    uv run python deploy/import_sqlite.py /path/to/old/db.sqlite --wipe     # replace existing data

What it does:
  * opens the SQLite file read-only (the old file is never modified);
  * copies users, invaders, users_invaders and actions, keeping their ids;
  * only copies columns that exist on both sides (older schemas are fine) and converts values to the
    column types PostgreSQL expects (SQLite is lax about types, PostgreSQL is not);
  * skips rows that would break foreign keys (e.g. an action whose invader no longer exists) and duplicate
    claims, and reports them;
  * refuses to import into a non-empty database unless --wipe is given;
  * resets the PostgreSQL id sequences so new rows get fresh ids;
  * everything runs in a single transaction: on error, nothing is written.
"""
import argparse
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import sqlalchemy as sa  # noqa: E402

from src import __app__, db  # noqa: E402
from src import models  # noqa: E402,F401  (registers the tables on db.metadata)

TABLES = ['users', 'invaders', 'users_invaders', 'actions']


def coerce(value, column: sa.Column):
    """Convert a raw SQLite value to the Python type of the target column."""
    if value is None:
        return None
    col_type = column.type
    if isinstance(col_type, sa.Boolean):
        if isinstance(value, str):
            return value.strip().lower() in {'1', 'true', 't', 'yes'}
        return bool(value)
    if isinstance(col_type, sa.Integer):
        if value == '':
            return None
        return int(value)
    if isinstance(col_type, sa.Float):
        return float(value)
    if isinstance(col_type, sa.DateTime):
        if isinstance(value, datetime):
            return value
        if isinstance(value, (int, float)):
            return datetime.fromtimestamp(value)
        return datetime.fromisoformat(str(value).strip())
    if isinstance(col_type, (sa.String, sa.Text)):
        return str(value)
    return value


def fallback(column: sa.Column):
    """Value used when the source has NULL (or no column) but the target column is NOT NULL."""
    col_type = column.type
    if isinstance(col_type, sa.Boolean):
        return False
    if isinstance(col_type, (sa.Integer, sa.Float)):
        return 0
    if isinstance(col_type, sa.DateTime):
        return datetime.now()
    return ''


def read_source(path: Path) -> dict[str, list[dict]]:
    conn = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
    conn.row_factory = sqlite3.Row
    try:
        existing = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        data = {}
        for name in TABLES:
            if name not in existing:
                print(f'  ! table {name!r} missing in the SQLite file: nothing to import for it')
                data[name] = []
                continue
            data[name] = [dict(row) for row in conn.execute(f'SELECT * FROM "{name}"')]
        return data
    finally:
        conn.close()


def build_rows(source: dict[str, list[dict]]) -> tuple[dict[str, list[dict]], list[str]]:
    metadata = db.metadata
    report: list[str] = []
    out: dict[str, list[dict]] = {}

    def convert(table_name: str, row: dict) -> dict:
        table = metadata.tables[table_name]
        result = {}
        for column in table.columns:
            value = coerce(row.get(column.name), column) if column.name in row else None
            if value is None and not column.nullable:
                value = fallback(column)
            result[column.name] = value
        return result

    users = [convert('users', r) for r in source['users']]
    invaders = [convert('invaders', r) for r in source['invaders']]
    user_ids = {u['id'] for u in users}
    user_names = {u['id']: u['name'] for u in users}
    invader_ids = {i['id'] for i in invaders}

    claims, seen = [], set()
    for r in source['users_invaders']:
        row = convert('users_invaders', r)
        key = (row['invader_id'], row['user_id'])
        if row['invader_id'] not in invader_ids or row['user_id'] not in user_ids:
            report.append(f'skipped claim {key}: user or invader no longer exists')
            continue
        if key in seen:
            report.append(f'skipped duplicate claim {key}')
            continue
        seen.add(key)
        claims.append(row)

    actions = []
    for r in source['actions']:
        row = convert('actions', r)
        if row['invader_id'] not in invader_ids:
            report.append(f"skipped action #{row['id']}: invader #{row['invader_id']} no longer exists")
            continue
        if row['user_id'] is not None and row['user_id'] not in user_ids:
            report.append(f"action #{row['id']}: user #{row['user_id']} no longer exists, user_id set to NULL")
            row['user_id'] = None
        if not row['user_name']:
            row['user_name'] = user_names.get(row['user_id'], 'inconnu')
        actions.append(row)

    out.update(users=users, invaders=invaders, users_invaders=claims, actions=actions)
    return out, report


def check_lengths(rows: dict[str, list[dict]]) -> list[str]:
    """PostgreSQL enforces VARCHAR(n) lengths, SQLite does not."""
    problems = []
    for table_name, table_rows in rows.items():
        for column in db.metadata.tables[table_name].columns:
            limit = getattr(column.type, 'length', None)
            if not limit:
                continue
            for row in table_rows:
                value = row.get(column.name)
                if isinstance(value, str) and len(value) > limit:
                    problems.append(f'{table_name}.{column.name} (id {row.get("id")}): {value!r} is longer than {limit}')
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('sqlite_path', type=Path)
    parser.add_argument('--wipe', action='store_true', help='delete existing data in the target database first')
    parser.add_argument('--dry-run', action='store_true', help='check and report, write nothing')
    args = parser.parse_args()

    if not args.sqlite_path.is_file():
        print(f'SQLite file not found: {args.sqlite_path}', file=sys.stderr)
        return 1

    with __app__.app_context():
        engine = db.engine
        print(f'Source: {args.sqlite_path}')
        print(f'Target: {engine.url.render_as_string(hide_password=True)}')

        missing = [t for t in TABLES if not sa.inspect(engine).has_table(t)]
        if missing:
            print(f'Target schema missing tables {missing}: run `flask --app app db upgrade` first.', file=sys.stderr)
            return 1

        source = read_source(args.sqlite_path)
        rows, report = build_rows(source)

        problems = check_lengths(rows)
        if problems:
            print('\nValues too long for the PostgreSQL columns (fix them in the SQLite file, then retry):', file=sys.stderr)
            for p in problems:
                print(f'  - {p}', file=sys.stderr)
            return 1

        with engine.connect() as conn:
            existing = {t: conn.execute(sa.select(sa.func.count()).select_from(db.metadata.tables[t])).scalar_one() for t in TABLES}
        if any(existing.values()) and not args.wipe:
            print(f'\nTarget database is not empty ({existing}). Use --wipe to replace its content.', file=sys.stderr)
            return 1

        print('\nRows to import:')
        for t in TABLES:
            print(f'  {t:15} {len(rows[t]):6}  (source: {len(source[t])})')
        for line in report:
            print(f'  note: {line}')

        if args.dry_run:
            print('\nDry run: nothing written.')
            return 0

        with engine.begin() as conn:
            if args.wipe:
                for t in reversed(TABLES):
                    conn.execute(db.metadata.tables[t].delete())
            for t in TABLES:
                if rows[t]:
                    conn.execute(db.metadata.tables[t].insert(), rows[t])
            if engine.dialect.name == 'postgresql':
                for t in ['users', 'invaders', 'actions']:
                    conn.execute(sa.text(
                        f"SELECT setval(pg_get_serial_sequence('{t}', 'id'), "
                        f"COALESCE((SELECT MAX(id) FROM {t}), 0) + 1, false)"
                    ))

        print('\nImport done.')
        return 0


if __name__ == '__main__':
    sys.exit(main())
