import pytest

from src import db
from src.models import Invader, Route, RouteDone, RouteMember, RouteStop, User


@pytest.fixture()
def invaders(app):
    """Ten fresh invaders (ids returned); everything route-related is wiped around each test."""
    with app.app_context():
        items = [Invader(lat=48.0 + i / 1000, lng=2.0 + i / 1000, city='PA', inv_id=900 + i) for i in range(10)]
        db.session.add_all(items)
        db.session.commit()
        ids = [i.id for i in items]
    yield ids
    with app.app_context():
        for model in (RouteDone, RouteStop, RouteMember, Route):
            db.session.execute(db.delete(model))
        for user in db.session.scalars(db.select(User)):
            user.favorites.clear()
            user.invaders.clear()
        db.session.execute(db.delete(Invader).where(Invader.id.in_(ids)))
        db.session.commit()


def other_client(app, users, name):
    c = app.test_client()
    assert c.post('/login', data={'username': name, 'password': users[name]}).status_code == 302
    return c


def stop_ids(route):
    return [s['invader_id'] for s in route['stops']]


def test_favorite_toggle_and_map(login, invaders):
    c = login('alice')
    assert c.get('/api/map').get_json()['favorites'] == []
    assert c.post('/api/favorite-invader', json={'id': invaders[0]}).get_json() == {'favorite': True}
    assert c.get('/api/map').get_json()['favorites'] == [invaders[0]]
    assert c.post('/api/favorite-invader', json={'id': invaders[0]}).get_json() == {'favorite': False}
    assert c.get('/api/map').get_json()['favorites'] == []
    assert c.post('/api/favorite-invader', json={'id': 999999}).status_code == 404


def test_create_join_edit_and_limits(login, app, users, invaders):
    alice = login('alice')
    r = alice.post('/api/routes', json={'invader_ids': invaders[:3]})
    assert r.status_code == 201
    route = r.get_json()
    token = route['token']
    assert route['name'].startswith('Itinéraire du ') and route['mode'] == 'pedestrian' and route['version'] == 1
    assert route['is_owner'] and stop_ids(route) == invaders[:3] and [m['name'] for m in route['members']] == ['alice']

    bob = other_client(app, users, 'bob')
    assert bob.post(f'/api/routes/{token}/stops', json={'invader_id': invaders[5]}).status_code == 403  # not a member yet
    joined = bob.get(f'/api/routes/{token}').get_json()  # GET joins
    assert not joined['is_owner'] and {m['name'] for m in joined['members']} == {'alice', 'bob'}

    added = bob.post(f'/api/routes/{token}/stops', json={'invader_id': invaders[5]}).get_json()
    assert stop_ids(added) == invaders[:3] + [invaders[5]] and added['version'] == 2
    assert bob.post(f'/api/routes/{token}/stops', json={'invader_id': invaders[5]}).get_json()['version'] == 2  # no-op
    assert bob.post(f'/api/routes/{token}/stops', json={'invader_id': 999999}).status_code == 404

    # Reorder with a concurrent add (invaders[5]) and an unknown id: unlisted stops keep their relative order, after.
    reordered = alice.put(f'/api/routes/{token}/order', json={'invader_ids': [invaders[2], 424242, invaders[0]]}).get_json()
    assert stop_ids(reordered) == [invaders[2], invaders[0], invaders[1], invaders[5]] and reordered['version'] == 3

    removed = alice.delete(f'/api/routes/{token}/stops/{invaders[0]}').get_json()
    assert stop_ids(removed) == [invaders[2], invaders[1], invaders[5]]

    patched = alice.patch(f'/api/routes/{token}', json={'name': '  Balade  ', 'mode': 'bicycle'}).get_json()
    assert (patched['name'], patched['mode']) == ('Balade', 'bicycle')
    assert alice.patch(f'/api/routes/{token}', json={'name': ' '}).status_code == 400
    assert alice.patch(f'/api/routes/{token}', json={'mode': 'car'}).status_code == 400
    assert alice.get('/api/routes/unknown').status_code == 404

    summary = bob.get('/api/routes').get_json()['routes'][0]
    assert (summary['name'], summary['stops'], summary['remaining'], summary['owner'], summary['is_owner'], summary['members']) == ('Balade', 3, 3, 'alice', False, 2)


def test_route_limit_50(login, app, invaders):
    from src.models import Invader as Inv
    with app.app_context():
        extra = [Inv(lat=10 + i / 100, lng=10, city='LDN', inv_id=i) for i in range(45)]
        db.session.add_all(extra)
        db.session.commit()
        extra_ids = [i.id for i in extra]
    try:
        c = login('alice')
        route = c.post('/api/routes', json={'invader_ids': invaders + extra_ids[:40]}).get_json()
        assert len(route['stops']) == 50
        r = c.post(f"/api/routes/{route['token']}/stops", json={'invader_id': extra_ids[40]})
        assert r.status_code == 400 and r.get_json()['error'] == 'Un itinéraire est limité à 50 invaders.'
        assert c.post('/api/routes', json={'invader_ids': invaders + extra_ids}).status_code == 400
    finally:
        with app.app_context():
            for model in (RouteStop, RouteMember, Route):
                db.session.execute(db.delete(model))
            db.session.execute(db.delete(Inv).where(Inv.id.in_(extra_ids)))
            db.session.commit()


def test_claim_hook_marks_done_on_transition_only(login, app, users, invaders):
    alice = login('alice')
    token = alice.post('/api/routes', json={'invader_ids': invaders[:2]}).get_json()['token']
    with app.app_context():
        inv = {i.id: (i.lat, i.lng) for i in db.session.scalars(db.select(Invader).where(Invader.id.in_(invaders)))}

    def claim(client, i):
        lat, lng = inv[i]
        return client.post('/api/claim-invader', json={'lat': lat, 'lng': lng}).get_json()['claimed']

    assert claim(alice, invaders[0]) is True
    route = alice.get(f'/api/routes/{token}').get_json()
    assert route['done'] == [{'invader_id': invaders[0], 'kind': 'flashed'}]
    assert alice.get('/api/routes').get_json()['routes'][0]['remaining'] == 1
    assert claim(alice, invaders[0]) is False  # unclaiming keeps the done row
    assert len(alice.get(f'/api/routes/{token}').get_json()['done']) == 1
    assert claim(alice, invaders[7]) is True  # not a stop of the route: nothing
    assert len(alice.get(f'/api/routes/{token}').get_json()['done']) == 1

    # Already claimed before being added: not done.
    assert claim(alice, invaders[8]) is True
    alice.post(f'/api/routes/{token}/stops', json={'invader_id': invaders[8]})
    assert len(alice.get(f'/api/routes/{token}').get_json()['done']) == 1

    # Non-member bob: no done row on that route; and done rows are personal.
    bob = other_client(app, users, 'bob')
    assert claim(bob, invaders[1]) is True
    assert alice.get(f'/api/routes/{token}').get_json()['done'] == [{'invader_id': invaders[0], 'kind': 'flashed'}]


def test_since_short_answer_and_skip(login, app, users, invaders):
    alice = login('alice')
    route = alice.post('/api/routes', json={'invader_ids': invaders[:2]}).get_json()
    token, version = route['token'], route['version']
    assert alice.get(f'/api/routes/{token}?since={version}&done=0').get_json() == {'changed': False}
    assert alice.get(f'/api/routes/{token}?since={version - 1}&done=0').get_json()['token'] == token

    skipped = alice.post(f'/api/routes/{token}/done', json={'invader_id': invaders[0], 'kind': 'skipped'}).get_json()
    assert skipped['done'] == [{'invader_id': invaders[0], 'kind': 'skipped'}] and skipped['version'] == version  # no bump
    assert alice.get(f'/api/routes/{token}?since={version}&done=0').get_json()['token'] == token  # done count changed
    assert alice.get(f'/api/routes/{token}?since={version}&done=1').get_json() == {'changed': False}
    assert alice.post(f'/api/routes/{token}/done', json={'invader_id': invaders[0], 'kind': 'passed'}).get_json()['done'][0]['kind'] == 'passed'
    assert alice.post(f'/api/routes/{token}/done', json={'invader_id': invaders[0], 'kind': 'flashed'}).status_code == 400

    bob = other_client(app, users, 'bob')  # personal: bob sees none of alice's rows
    assert bob.get(f'/api/routes/{token}').get_json()['done'] == []


def test_leave_vs_owner_delete(login, app, users, invaders):
    alice = login('alice')
    token = alice.post('/api/routes', json={'name': 'Partagé', 'invader_ids': invaders[:2]}).get_json()['token']
    bob = other_client(app, users, 'bob')
    bob.get(f'/api/routes/{token}')
    bob.post(f'/api/routes/{token}/done', json={'invader_id': invaders[0], 'kind': 'skipped'})

    assert bob.delete(f'/api/routes/{token}').get_json() == {'left': True}
    assert bob.get('/api/routes').get_json()['routes'] == []
    with app.app_context():
        assert db.session.scalar(db.select(db.func.count()).select_from(RouteDone)) == 0
    assert [m['name'] for m in alice.get(f'/api/routes/{token}').get_json()['members']] == ['alice']

    assert alice.delete(f'/api/routes/{token}').get_json() == {'deleted': True}
    assert alice.get(f'/api/routes/{token}').status_code == 404


def test_deleting_an_invader_bumps_routes(login, app, invaders):
    alice = login('alice')
    route = alice.post('/api/routes', json={'invader_ids': invaders[:2]}).get_json()
    with app.app_context():
        inv = db.session.get(Invader, invaders[0])
        lat, lng = inv.lat, inv.lng
    assert alice.post('/api/delete-invader', json={'lat': lat, 'lng': lng}).status_code == 200
    after = alice.get(f"/api/routes/{route['token']}").get_json()
    assert stop_ids(after) == [invaders[1]] and after['version'] == route['version'] + 1


def test_listing_drops_my_empty_unshared_routes_except_the_kept_one(login, app, users, invaders):
    alice = login('alice')
    kept = alice.post('/api/routes', json={'name': 'Ouvert'}).get_json()['token']
    alice.post('/api/routes', json={'name': 'Oublié'})
    shared = alice.post('/api/routes', json={'name': 'Partagé'}).get_json()['token']
    other_client(app, users, 'bob').get(f'/api/routes/{shared}')  # bob joins: no longer a leftover
    alice.post('/api/routes', json={'name': 'Plein', 'invader_ids': invaders[:1]})

    names = [r['name'] for r in alice.get(f'/api/routes?keep={kept}').get_json()['routes']]
    assert sorted(names) == ['Ouvert', 'Partagé', 'Plein']
    assert sorted(r['name'] for r in alice.get('/api/routes').get_json()['routes']) == ['Partagé', 'Plein']
