from src import db
from src.models import Route, RouteMember, User


def test_profile_lists_own_routes_only(app, client, login):
    with app.app_context():
        alice = db.session.scalar(db.select(User).filter_by(name='alice'))
        bob = db.session.scalar(db.select(User).filter_by(name='bob'))
        r = Route(token='tok-profile-1', name='Balade <b>Marais</b>', mode='bicycle', owner_id=bob.id)
        r.members = [RouteMember(user_id=bob.id), RouteMember(user_id=alice.id)]
        db.session.add(r)
        db.session.commit()

    login('alice')
    html = client.get('/user/alice').get_data(as_text=True)
    assert 'Itinéraires' in html
    assert '/map?route=tok-profile-1' in html
    assert 'Balade &lt;b&gt;Marais&lt;/b&gt;' in html and '<b>Marais</b>' not in html
    assert 'À vélo' in html and 'par bob' in html and '2 participants' in html and '0 restant' in html and '0 restants' not in html

    # Bob's own profile does not list alice's view, and alice viewing bob's profile sees no section.
    assert 'pf-routes' not in client.get('/user/bob').get_data(as_text=True)
    client.get('/logout')
    assert 'pf-routes' not in client.get('/user/alice').get_data(as_text=True)

    login('bob')
    assert 'Aucun itinéraire' not in client.get('/user/bob').get_data(as_text=True)
    with app.app_context():
        db.session.delete(db.session.scalar(db.select(Route).filter_by(token='tok-profile-1')))
        db.session.commit()
    assert 'Aucun itinéraire' in client.get('/user/bob').get_data(as_text=True)
