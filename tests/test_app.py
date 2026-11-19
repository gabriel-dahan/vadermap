from src import db
from src.config import normalize_database_url
from src.models import Action, Invader, User


def test_public_pages(client, users):
    for path in ['/', '/login', '/signup', '/user/alice']:
        assert client.get(path).status_code == 200, path


def test_unknown_user_is_404(client):
    assert client.get('/user/nobody').status_code == 404


def test_protected_pages_redirect_to_login(client):
    for path in ['/map', '/stats', '/profile', '/api/map', '/api/change-theme']:
        r = client.get(path)
        assert r.status_code == 302 and '/login' in r.headers['Location'], path


def test_login_rejects_bad_password(client, users):
    r = client.post('/login', data={'username': 'alice', 'password': 'nope'})
    assert r.status_code == 200
    assert 'incorrect' in r.get_data(as_text=True)


def test_login_next_is_not_an_open_redirect(client, users):
    r = client.post('/login?next=https://evil.example/x', data={'username': 'bob', 'password': users['bob']})
    assert r.status_code == 302 and r.headers['Location'] == '/map'
    client.get('/logout')
    r = client.post('/login?next=/stats', data={'username': 'bob', 'password': users['bob']})
    assert r.headers['Location'] == '/stats'


def test_signup_requires_master_key(client, app):
    data = {'username': 'carol', 'password': 'x', 'confirm_password': 'x', 'master_pwd': 'wrong'}
    assert client.post('/signup', data=data).status_code == 200
    data['master_pwd'] = 'test-master-key'
    assert client.post('/signup', data=data).status_code == 302
    with app.app_context():
        assert db.session.scalar(db.select(User).filter_by(name='carol')) is not None


def test_invader_lifecycle_and_actions(login, app):
    client = login('alice')
    lat, lng = 48.8566, 2.3522

    client.post('/api/add-invader', json={'lat': lat, 'lng': lng, 'city': 'PA', 'inv_id': 42})
    client.post('/api/invader-change-state', json={'lat': lat, 'lng': lng, 'state': 3})
    client.post('/api/update-invader-comment', json={'lat': lat, 'lng': lng, 'comment': 'Derrière le kiosque'})
    client.post('/api/update-invader', json={'lat': lat, 'lng': lng, 'city': 'PA', 'inv_id': 43})
    client.post('/api/move-invader', json={'lat': lat, 'lng': lng, 'new_lat': 48.86, 'new_lng': 2.35})
    client.post('/api/claim-invader', json={'lat': 48.86, 'lng': 2.35})  # un-claim (added invaders are claimed)

    data = client.get('/api/map').get_json()
    inv = next(i for i in data['invaders'] if i['full_id'] == 'PA_43')
    assert (inv['lat'], inv['lng'], inv['state'], inv['comment']) == (48.86, 2.35, 3, 'Derrière le kiosque')
    assert inv['users'] == []

    actions = client.get('/api/get-paginated-actions?per_page=100').get_json()
    types = sorted(a['type'] for a in actions['actions'])
    assert types == [1, 2, 3, 4, 5]
    moved = next(a for a in actions['actions'] if a['type'] == 5)
    assert moved['new_data'] == '48.86;2.35'  # the new position, not the old one
    state = next(a for a in actions['actions'] if a['type'] == 3)
    assert (state['old_data'], state['new_data']) == ('0', '3')

    assert client.get('/user/alice').status_code == 200
    assert client.get('/stats').status_code == 200
    assert client.get('/map').status_code == 200

    r = client.post('/api/delete-invader', json={'lat': 48.86, 'lng': 2.35}).get_json()
    assert 'message' in r
    with app.app_context():
        assert db.session.scalar(db.select(db.func.count(Invader.id))) == 0
        assert db.session.scalar(db.select(db.func.count(Action.id))) == 0  # cascade


def test_api_missing_invader_does_not_crash(login):
    client = login('bob')
    for endpoint in ['move-invader', 'update-invader', 'update-invader-comment', 'delete-invader']:
        r = client.post(f'/api/{endpoint}', json={'lat': 1.5, 'lng': 1.5, 'new_lat': 2.5, 'new_lng': 2.5})
        assert r.status_code == 200 and 'error' in r.get_json(), endpoint


def test_pagination_bounds(login):
    client = login('bob')
    for qs in ['per_page=0', 'per_page=-5', 'page=-1', 'page=999', 'per_page=1000']:
        assert client.get(f'/api/get-paginated-actions?{qs}').status_code == 200, qs


def test_theme_toggle_and_settings(login, app):
    client = login('bob')
    assert client.post('/api/change-theme').get_json() == {'success': True}
    r = client.post('/profile/settings', data={'username': 'alice', 'password': 'pw-bob'})
    assert r.status_code == 200 and 'existe déjà' in r.get_data(as_text=True)
    with app.app_context():
        assert db.session.scalar(db.select(User).filter_by(name='bob')).theme == 1


def test_admin_requires_privileges(login):
    client = login('bob')
    assert client.get('/admin/').status_code == 403
    client.get('/logout')
    client = login('alice')
    assert client.get('/admin/').status_code == 200
    assert client.get('/admin/invader/').status_code == 200
    assert client.get('/admin/user/').status_code == 200


def test_normalize_database_url():
    assert normalize_database_url('postgresql://u:p@h/db') == 'postgresql+psycopg://u:p@h/db'
    assert normalize_database_url('postgres://u:p@h/db') == 'postgresql+psycopg://u:p@h/db'
    assert normalize_database_url('postgresql+psycopg://u@h/db') == 'postgresql+psycopg://u@h/db'
    assert normalize_database_url('sqlite:///x.sqlite') == 'sqlite:///x.sqlite'



def test_route_decodes_legs_and_caches(login, monkeypatch):
    client = login('alice')
    # Polyline6 shapes (lat,lng): leg 1 is P0 -> P2 (via P1), leg 2 is P2 -> P1; the joint P2 is shared.
    legs = [
        {'shape': 'o`~d|AocqnCovAooB_|B_|B', 'summary': {'length': 0.6, 'time': 300}},
        {'shape': '_ude|A_qxnC~{B~{B', 'summary': {'length': 0.3, 'time': 150}},
    ]
    payload = {
        'trip': {
            'legs': legs,
            'summary': {'length': 0.9, 'time': 450},
            'locations': [{'original_index': 0}, {'original_index': 2}, {'original_index': 1}],
        }
    }
    calls = []

    class FakeResponse:
        status_code = 200

        def json(self):
            return payload

    def fake_post(url, **kwargs):
        calls.append(url)
        return FakeResponse()

    monkeypatch.setattr('src.routing.requests.post', fake_post)
    body = {'points': [[48.8566, 2.3522], [48.8580, 2.3540], [48.8600, 2.3560]], 'optimize': True}

    r = client.post('/api/route', json=body)
    assert r.status_code == 200
    data = r.get_json()
    assert data['geometry'] == {'type': 'LineString', 'coordinates': [
        [2.3522, 48.8566], [2.3540, 48.8580], [2.3560, 48.8600], [2.3540, 48.8580]]}
    assert (data['distance_km'], data['duration_s']) == (0.9, 450)
    assert data['order'] == [0, 2, 1]
    assert data['legs'] == [{'distance_km': 0.6, 'duration_s': 300}, {'distance_km': 0.3, 'duration_s': 150}]
    assert calls == ['https://valhalla1.openstreetmap.de/optimized_route']

    assert client.post('/api/route', json=body).get_json() == data  # served from cache
    assert len(calls) == 1


def test_route_validation_and_auth(login, client):
    ok = [[48.85, 2.35], [48.86, 2.36]]
    assert client.post('/api/route', json={'points': ok}).status_code == 302  # not logged in yet
    client = login('bob')
    assert client.post('/api/route', json={'points': ok[:1]}).status_code == 400
    assert client.post('/api/route', json={'points': ok * 6}).status_code == 400  # 12 points
    assert client.post('/api/route', json={'points': [[91, 2.35], [48.86, 2.36]]}).status_code == 400
