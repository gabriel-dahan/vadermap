import os
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

# Must be set before `src` is imported: the app reads its configuration at import time.
# Real env vars take precedence over .env, so the developer's database is never touched.
_DB_FILE = Path(os.environ.get('PYTEST_TMPDIR', '/tmp')) / f'vadermap-test-{os.getpid()}.sqlite'
os.environ['DATABASE_URL'] = os.environ.get('TEST_DATABASE_URL', f'sqlite:///{_DB_FILE}')
os.environ['SECRET'] = 'test-secret'
os.environ['MASTER_KEY'] = 'test-master-key'
os.environ['TRUST_PROXY'] = '0'

from flask_migrate import upgrade  # noqa: E402
from passlib.hash import sha256_crypt  # noqa: E402

from src import __app__ as flask_app, db, scraper  # noqa: E402
from src.models import User  # noqa: E402


@pytest.fixture(scope='session')
def app():
    flask_app.config.update(TESTING=True, WTF_CSRF_ENABLED=False)
    # Never hit invader-spotter.art from the tests.
    scraper.cities = {'PA': {'name': 'Paris', 'invaders': 1500}, 'LDN': {'name': 'London', 'invaders': 150}, 'LIL': {'name': 'Lille', 'invaders': 6}}
    scraper.soup = object()
    scraper._loaded_at = float('inf')

    def reset_schema():
        db.drop_all()
        db.session.execute(db.text('DROP TABLE IF EXISTS alembic_version'))
        db.session.commit()

    # Don't keep an app context pushed during the tests: requests would reuse it and share `g`
    # (Flask-Login caches the current user there).
    with flask_app.app_context():
        reset_schema()
        upgrade()  # Build the schema through the real migrations.
    yield flask_app
    with flask_app.app_context():
        reset_schema()
    if _DB_FILE.exists():
        _DB_FILE.unlink()


@pytest.fixture(scope='session')
def users(app):
    with app.app_context():
        alice = User(name='alice', passwd=sha256_crypt.hash('pw-alice'), privileges=2)
        bob = User(name='bob', passwd=sha256_crypt.hash('pw-bob'))
        db.session.add_all([alice, bob])
        db.session.commit()
    return {'alice': 'pw-alice', 'bob': 'pw-bob'}


@pytest.fixture()
def client(app):
    return app.test_client()


@pytest.fixture()
def login(client, users):
    def _login(name='alice'):
        r = client.post('/login', data={'username': name, 'password': users[name]})
        assert r.status_code == 302, r.data
        return client
    return _login
