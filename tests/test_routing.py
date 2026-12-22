import time

import pytest

from src import routing


def _fake_valhalla(monkeypatch):
    """Fake Valhalla: straight legs between consecutive locations. Returns the list of request bodies."""
    calls = []

    class FakeResponse:
        status_code = 200

        def __init__(self, body):
            self.body = body

        def json(self):
            locs = self.body['locations']
            legs = [{'shape': routing_encode([(a['lat'], a['lon']), (b['lat'], b['lon'])]),
                     'summary': {'length': 1.0, 'time': 60.0}} for a, b in zip(locs, locs[1:])]
            return {'trip': {'legs': legs, 'summary': {'length': len(legs), 'time': 60.0 * len(legs)},
                             'locations': [{'original_index': i} for i in range(len(locs))]}}

    def fake_post(url, json=None, **kwargs):
        calls.append((url, json))
        return FakeResponse(json)

    monkeypatch.setattr('src.routing.requests.post', fake_post)
    routing._cache.clear()
    return calls


def routing_encode(latlngs):
    out, plat, plng = [], 0, 0
    for lat, lng in latlngs:
        for cur, prev in ((round(lat * 1e6), plat), (round(lng * 1e6), plng)):
            v = cur - prev
            v = ~(v << 1) if v < 0 else v << 1
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1F)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        plat, plng = round(lat * 1e6), round(lng * 1e6)
    return ''.join(out)


def pts(n):
    return [(48.0 + 0.001 * i, 2.0 + 0.002 * ((i * 7) % 11)) for i in range(n)]


@pytest.mark.parametrize('n', [2, 10, 11, 19, 25, 51])
def test_chunking(monkeypatch, n):
    calls = _fake_valhalla(monkeypatch)
    points = pts(n)
    result = routing.compute_route(points, False, 'pedestrian')
    assert all(len(body['locations']) <= 10 and len(body['locations']) >= 2 for _, body in calls)
    bounds = routing.chunk_bounds(n)
    assert bounds[0][0] == 0 and bounds[-1][1] == n
    assert all(a[1] - 1 == b[0] for a, b in zip(bounds, bounds[1:]))  # consecutive chunks share a point
    assert len(result['legs']) == n - 1
    assert result['order'] == list(range(n))
    assert result['distance_km'] == n - 1
    coords = result['geometry']['coordinates']
    assert len(coords) == n
    assert all(a != b for a, b in zip(coords, coords[1:]))
    assert coords[0] == [points[0][1], points[0][0]] and coords[-1] == [points[-1][1], points[-1][0]]


def test_advancing_reuses_later_chunks(monkeypatch):
    calls = _fake_valhalla(monkeypatch)
    points = pts(25)
    routing.compute_route(points, False, 'pedestrian')
    first = len(calls)
    assert first == 3
    routing.compute_route(points[1:], False, 'pedestrian')
    assert len(calls) == first + 1


def test_local_optimisation(monkeypatch):
    calls = _fake_valhalla(monkeypatch)
    points = pts(30)
    start = time.perf_counter()
    order = routing._local_order(points)
    assert time.perf_counter() - start < 0.5
    assert order[0] == 0 and order[-1] == 29 and sorted(order) == list(range(30))
    result = routing.compute_route(points, True, 'pedestrian')
    assert sorted(result['order']) == list(range(30)) and result['order'][0] == 0 and result['order'][-1] == 29
    assert len(result['legs']) == 29
    assert all(url.endswith('/route') for url, _ in calls)


def test_small_optimize_uses_valhalla_and_mode(monkeypatch):
    calls = _fake_valhalla(monkeypatch)
    routing.compute_route(pts(5), True, 'bicycle')
    url, body = calls[0]
    assert url.endswith('/optimized_route') and body['costing'] == 'bicycle'
    with pytest.raises(ValueError):
        routing.compute_route(pts(3), False, 'car')


def test_endpoint_validation(login, monkeypatch):
    client = login('bob')
    _fake_valhalla(monkeypatch)
    ok = [[48.85 + 0.001 * i, 2.35] for i in range(51)]
    assert client.post('/api/route', json={'points': ok, 'mode': 'bicycle'}).status_code == 200
    assert client.post('/api/route', json={'points': ok[:2], 'mode': 'car'}).status_code == 400
    assert client.post('/api/route', json={'points': ok + ok[:1]}).status_code == 400
