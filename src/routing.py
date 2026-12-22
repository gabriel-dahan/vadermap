"""Walking and cycling routes from the free, keyless Valhalla server of FOSSGIS (OpenStreetMap Germany)."""

import math
import threading
import time
from collections import OrderedDict

import requests

VALHALLA_URL = 'https://valhalla1.openstreetmap.de'
USER_AGENT = 'VaderMap (self-hosted community map)'
TIMEOUT_S = 15
CACHE_TTL_S = 24 * 3600
CACHE_MAX_ENTRIES = 256

_UNAVAILABLE = 'Itinéraire indisponible pour le moment.'


class RoutingError(Exception):
    """No itinerary could be produced. The message is short and safe to show to users."""


_cache: 'OrderedDict[tuple, tuple[float, dict]]' = OrderedDict()
_cache_lock = threading.Lock()


def decode_polyline6(encoded: str) -> list[list[float]]:
    """Decode an encoded polyline (precision 6) into [lng, lat] pairs."""
    coords = []
    index = lat = lng = 0
    while index < len(encoded):
        deltas = []
        for _ in range(2):
            result = shift = 0
            while True:
                byte = ord(encoded[index]) - 63
                index += 1
                result |= (byte & 0x1F) << shift
                shift += 5
                if byte < 0x20:
                    break
            deltas.append(~(result >> 1) if result & 1 else result >> 1)
        lat += deltas[0]
        lng += deltas[1]
        coords.append([lng / 1e6, lat / 1e6])
    return coords


MODES = ('pedestrian', 'bicycle')
MAX_LOCATIONS = 10  # hard limit of the FOSSGIS Valhalla server, for route and optimized_route alike


def _cache_key(points: list[tuple[float, float]], optimize: bool, mode: str) -> tuple:
    return mode, optimize, tuple((round(lat, 6), round(lng, 6)) for lat, lng in points)


def chunk_bounds(n: int, size: int = MAX_LOCATIONS) -> list[tuple[int, int]]:
    """(start, end) slices of n points, overlapping by one point, computed from the END.

    The last chunk is the last `size` points; each previous chunk ends on the first point of the next one; the first
    chunk is the remainder (always >= 2 points). Dropping the first points only changes the first chunk.
    """
    if n <= size:
        return [(0, n)]
    start = n - size
    bounds = [(start, n)]
    while start > 0:
        end = start + 1
        start = max(0, end - size)
        bounds.append((start, end))
    return bounds[::-1]


def compute_route(points: list[tuple[float, float]], optimize: bool = False, mode: str = 'pedestrian') -> dict:
    """Itinerary through `points` (lat, lng) in the given order, or reordered when `optimize` (first and last fixed).

    Up to MAX_LOCATIONS points go to Valhalla in one request; beyond, the route is split into overlapping chunks
    requested one after the other and merged. Each chunk is cached in memory for 24 h (fair-use policy).
    """
    if mode not in MODES:
        raise ValueError(mode)
    if len(points) <= MAX_LOCATIONS:
        return _cached_fetch(points, optimize, mode)

    order = _local_order(points) if optimize else list(range(len(points)))
    ordered = [points[i] for i in order]
    geometry: list[list[float]] = []
    legs: list[dict] = []
    for start, end in chunk_bounds(len(ordered)):
        part = _cached_fetch(ordered[start:end], False, mode)
        for coord in part['geometry']['coordinates']:
            if not geometry or geometry[-1] != coord:  # drop the duplicated joint between chunks
                geometry.append(coord)
        legs.extend(part['legs'])
    return {
        'geometry': {'type': 'LineString', 'coordinates': geometry},
        'distance_km': sum(leg['distance_km'] for leg in legs),
        'duration_s': sum(leg['duration_s'] for leg in legs),
        'order': order,
        'legs': legs,
    }


def _haversine(a: tuple[float, float], b: tuple[float, float]) -> float:
    lat1, lng1, lat2, lng2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lng2 - lng1) / 2) ** 2
    return 12742.0 * math.asin(math.sqrt(h))


def _local_order(points: list[tuple[float, float]], max_passes: int = 200) -> list[int]:
    """Visiting order with first and last fixed: nearest neighbour on the middle points, then 2-opt."""
    n = len(points)
    dist = [[_haversine(a, b) for b in points] for a in points]
    remaining = set(range(1, n - 1))
    path = [0]
    while remaining:
        nxt = min(remaining, key=lambda j: dist[path[-1]][j])
        remaining.remove(nxt)
        path.append(nxt)
    path.append(n - 1)

    for _ in range(max_passes):
        improved = False
        for i in range(1, n - 2):
            for j in range(i + 1, n - 1):
                a, b, c, d = path[i - 1], path[i], path[j], path[j + 1]
                if dist[a][c] + dist[b][d] < dist[a][b] + dist[c][d] - 1e-9:
                    path[i:j + 1] = reversed(path[i:j + 1])
                    improved = True
        if not improved:
            break
    return path


def _cached_fetch(points: list[tuple[float, float]], optimize: bool, mode: str) -> dict:
    key = _cache_key(points, optimize, mode)
    with _cache_lock:
        hit = _cache.get(key)
        if hit and time.monotonic() - hit[0] < CACHE_TTL_S:
            return hit[1]

    result = _fetch(points, optimize, mode)

    with _cache_lock:
        _cache.pop(key, None)
        _cache[key] = (time.monotonic(), result)
        while len(_cache) > CACHE_MAX_ENTRIES:
            _cache.popitem(last=False)
    return result


def _fetch(points: list[tuple[float, float]], optimize: bool, mode: str) -> dict:
    use_optimized = optimize and len(points) >= 3
    endpoint = 'optimized_route' if use_optimized else 'route'
    body = {
        'locations': [{'lat': lat, 'lon': lng} for lat, lng in points],
        'costing': mode,
        'directions_options': {'units': 'kilometers', 'language': 'fr-FR'},
    }

    try:
        response = requests.post(
            f'{VALHALLA_URL}/{endpoint}',
            json=body,
            headers={'User-Agent': USER_AGENT},
            timeout=TIMEOUT_S,
        )
        if response.status_code != 200:
            raise RoutingError(_UNAVAILABLE)
        data = response.json()
    except (requests.RequestException, ValueError) as exc:
        raise RoutingError(_UNAVAILABLE) from exc

    if not isinstance(data, dict) or 'error' in data or 'trip' not in data:
        raise RoutingError(_UNAVAILABLE)

    try:
        trip = data['trip']
        coordinates: list[list[float]] = []
        legs = []
        for leg in trip['legs']:
            for point in decode_polyline6(leg['shape']):
                if not coordinates or coordinates[-1] != point:  # drop the duplicated joint between legs
                    coordinates.append(point)
            legs.append({
                'distance_km': float(leg['summary']['length']),
                'duration_s': float(leg['summary']['time']),
            })

        if use_optimized:
            order = [int(loc['original_index']) for loc in trip['locations']]
        else:
            order = list(range(len(points)))

        return {
            'geometry': {'type': 'LineString', 'coordinates': coordinates},
            'distance_km': float(trip['summary']['length']),
            'duration_s': float(trip['summary']['time']),
            'order': order,
            'legs': legs,
        }
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        raise RoutingError(_UNAVAILABLE) from exc
