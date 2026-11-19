"""Walking routes from the free, keyless Valhalla server of FOSSGIS (OpenStreetMap Germany)."""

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


def _cache_key(points: list[tuple[float, float]], optimize: bool) -> tuple:
    return optimize, tuple((round(lat, 6), round(lng, 6)) for lat, lng in points)


def walking_route(points: list[tuple[float, float]], optimize: bool) -> dict:
    """Walking itinerary through `points` (lat, lng), in the given order or reordered by Valhalla.

    With `optimize`, Valhalla keeps the first and last points fixed and reorders the middle ones.
    Results are cached in memory for 24 h to respect the server's fair-use policy.
    """
    key = _cache_key(points, optimize)
    with _cache_lock:
        hit = _cache.get(key)
        if hit and time.monotonic() - hit[0] < CACHE_TTL_S:
            return hit[1]

    result = _fetch(points, optimize)

    with _cache_lock:
        _cache.pop(key, None)
        _cache[key] = (time.monotonic(), result)
        while len(_cache) > CACHE_MAX_ENTRIES:
            _cache.popitem(last=False)
    return result


def _fetch(points: list[tuple[float, float]], optimize: bool) -> dict:
    use_optimized = optimize and len(points) >= 3
    endpoint = 'optimized_route' if use_optimized else 'route'
    body = {
        'locations': [{'lat': lat, 'lon': lng} for lat, lng in points],
        'costing': 'pedestrian',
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
