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
    assert client.post('/api/route', json={'points': ok * 26}).status_code == 400  # 52 points
    assert client.post('/api/route', json={'points': [[91, 2.35], [48.86, 2.36]]}).status_code == 400


SPOTTER_PAGE = """
<b>LIL_00 [50 pts]</b><br/>Date de pose : 11/01/1999<br/>Dernier &eacute;tat connu : <img src='nav/spot_invader_degraded.png' class='banniere' width=25> Un peu d&eacute;grad&eacute;<br/>Date et source : octobre 2017 (report)<br/></font>
<b>LIL_02 [10 pts]</b><br/>Dernier &eacute;tat connu : <img src='nav/spot_invader_destroyed.png'> D&eacute;truit !<br/>Date et source : mai 2025<br/></font>
<b>LIL_03 [10 pts]</b><br/>Dernier &eacute;tat connu : <img src='nav/spot_invader_neutre.png'> Non visible<br/></font>
<a href='javascript:changepage(2)'>2</a> <a href='javascript:changepage(3)'>3</a>
"""


def test_spotter_parsing_and_numbers():
    from src import spotter

    entries, pages = spotter.parse_listing(SPOTTER_PAGE)
    assert pages == 3
    assert [(e['full_id'], e['state']) for e in entries] == [('LIL_0', 3), ('LIL_2', 2), ('LIL_3', None)]
    assert entries[0]['label'] == 'Un peu dégradé' and entries[0]['source'] == 'octobre 2017 (report)'
    assert [spotter.state_from_label(l) for l in ('OK', 'Dégradé', 'Très dégradé', 'Inconnu')] == [0, 3, 2, None]

    assert spotter.compress_numbers([7, 1, 3, 2, 2]) == ['1-3', '7']
    chunks = spotter.numero_chunks(list(range(1, 2000, 2)))
    assert len(chunks) > 1 and all(len(c) <= 255 and spotter.is_valid_query('PA', c) for c in chunks)
    assert not spotter.is_valid_query('PA', '1;x') and not spotter.is_valid_query('pa<', '1')


def test_spotter_check_is_admin_only_and_applies(login, client, app, monkeypatch):
    from src import spotter

    with app.app_context():
        lil = Invader(lat=50.61, lng=3.01, city='LIL', inv_id=0, state=0)
        unknown = Invader(lat=50.62, lng=3.02, city='ZZZ', inv_id=4)
        db.session.add_all([lil, unknown])
        db.session.commit()
        lil_id = lil.id

    login('bob')
    for method, path in [('get', '/api/spotter/plan'), ('post', '/api/spotter/check'), ('post', '/api/spotter/apply')]:
        assert getattr(client, method)(path, json={}).status_code == 403, path
    assert client.get('/spotter').status_code == 403
    client.get('/logout')

    login('alice')
    assert client.get('/spotter').status_code == 200
    plan = client.get('/api/spotter/plan').get_json()
    assert {'city': 'LIL', 'city_name': 'Lille', 'numero': '0'} in plan['tasks']
    assert 'ZZZ_4' in [i['full_id'] for i in plan['unknown_city']]
    assert 'LIL_0' in [i['full_id'] for i in plan['invaders']]

    calls = []
    def fake_post(url, data, headers, timeout):
        calls.append(data)
        class R:
            status_code = 200
            content = SPOTTER_PAGE.encode()
        return R()
    monkeypatch.setattr(spotter.requests, 'post', fake_post)
    page = client.post('/api/spotter/check', json={'city': 'LIL', 'numero': '0', 'page': 2}).get_json()
    assert page['pages'] == 3 and page['entries'][0]['state'] == 3
    assert calls[-1]['LIL'] == 'on' and calls[-1]['page'] == '2'
    client.post('/api/spotter/check', json={'city': 'PA', 'numero': '1-3', 'page': 1})
    assert 'PA' not in calls[-1] and calls[-1]['PA01'] == 'on'
    assert client.post('/api/spotter/check', json={'city': 'LIL', 'numero': 'DROP', 'page': 1}).status_code == 400

    assert client.post('/api/spotter/apply', json={'changes': [{'id': lil_id, 'state': 9}]}).status_code == 400
    r = client.post('/api/spotter/apply', json={'changes': [{'id': lil_id, 'state': 3}, {'id': lil_id, 'state': 3}]})
    assert r.get_json() == {'updated': [lil_id]}
    with app.app_context():
        assert db.session.get(Invader, lil_id).state == 3
        action = db.session.scalars(db.select(Action).where(Action.invader_id == lil_id)).one()
        assert (action.kind, action.user_name, action.user_id, action.old_data, action.new_data) == (3, 'Invader Spotter', None, '0', '3')
