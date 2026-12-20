"""Compare VaderMap invader states with Invader Spotter (https://www.invader-spotter.art), which is authoritative.

Invader Spotter has no API: we use its advanced search (`listing.php`), which accepts one city plus a list of
invader numbers ("14;28;35-157") and returns 50 invaders per page with their last known state.
The search needs a `Referer` from the site itself, otherwise it answers with its 404 page.
"""

import html
import re

import requests

BASE_URL = 'https://www.invader-spotter.art'
SEARCH_URL = f'{BASE_URL}/listing.php'
USER_AGENT = 'VaderMap (self-hosted community map)'
TIMEOUT_S = 20

# The search form's number field is limited to 255 characters.
NUMERO_MAX_LEN = 255

# Paris is searched by arrondissement (plus the suburbs), not by city code.
PARIS_AREAS = [f'PA{n:02d}' for n in range(1, 21)] + ['PA77', 'PA92', 'PA93', 'PA94', 'PA95']

# Invader Spotter label -> VaderMap state (0 bon état, 1 introuvable, 2 détruit, 3 abîmé).
# None: the state cannot be compared (hidden / unknown), VaderMap keeps its own.
STATE_BY_LABEL: dict[str, int | None] = {
    'ok': 0,
    'un peu dégradé': 3,
    'dégradé': 3,
    'très dégradé': 2,   # no longer recognised by the Flash Invaders app
    'détruit': 2,
    'non visible': None,
    'inconnu': None,
}

_UNAVAILABLE = 'Invader Spotter est injoignable pour le moment.'

_NUMERO_RE = re.compile(r'^\d+(-\d+)?(;\d+(-\d+)?)*$')
_CITY_RE = re.compile(r'^[A-Z0-9]{1,6}$')
_ENTRY_RE = re.compile(r'<b>([A-Z0-9]+)_(\d+) \[[^\]]*\]</b>(.*?)</font>', re.S)
_STATE_RE = re.compile(r'Dernier &eacute;tat connu : (?:<img[^>]*>)?\s*([^<]*)<')
_SOURCE_RE = re.compile(r'Date et source : ([^<]*)<')
_PAGE_RE = re.compile(r'changepage\((\d+)\)')


class SpotterError(Exception):
    """Invader Spotter could not be queried. The message is short and safe to show to users."""


def state_from_label(label: str) -> int | None:
    key = label.strip().rstrip('!').strip().lower()
    return STATE_BY_LABEL.get(key)


def compress_numbers(numbers: list[int]) -> list[str]:
    """Sorted, de-duplicated numbers as search ranges: [1, 2, 3, 7] -> ['1-3', '7']."""
    parts = []
    values = sorted(set(numbers))
    i = 0
    while i < len(values):
        j = i
        while j + 1 < len(values) and values[j + 1] == values[j] + 1:
            j += 1
        parts.append(str(values[i]) if i == j else f'{values[i]}-{values[j]}')
        i = j + 1
    return parts


def numero_chunks(numbers: list[int], max_len: int = NUMERO_MAX_LEN) -> list[str]:
    """Search strings ("1-3;7;12") of at most `max_len` characters covering all `numbers`."""
    chunks, current = [], ''
    for part in compress_numbers(numbers):
        candidate = f'{current};{part}' if current else part
        if len(candidate) > max_len and current:
            chunks.append(current)
            current = part
        else:
            current = candidate
    if current:
        chunks.append(current)
    return chunks


def is_valid_query(city: str, numero: str) -> bool:
    return bool(isinstance(city, str) and _CITY_RE.match(city)
                and isinstance(numero, str) and len(numero) <= NUMERO_MAX_LEN and _NUMERO_RE.match(numero))


def parse_listing(page_html: str) -> tuple[list[dict], int]:
    """Invaders of one result page, and the number of pages of the search."""
    entries = []
    for city, number, block in _ENTRY_RE.findall(page_html):
        state_match = _STATE_RE.search(block)
        source_match = _SOURCE_RE.search(block)
        label = html.unescape(state_match.group(1)).strip() if state_match else 'Inconnu'
        entries.append({
            'city': city,
            'inv_id': int(number),
            'full_id': f'{city}_{int(number)}',
            'label': label,
            'source': html.unescape(source_match.group(1)).strip() if source_match else '',
            'state': state_from_label(label),
        })
    pages = max([1, *(int(p) for p in _PAGE_RE.findall(page_html))])
    return entries, pages


def search(city: str, numero: str, page: int = 1) -> dict:
    """One page of Invader Spotter's search for `city` and the numbers in `numero`."""
    data = {area: 'on' for area in PARIS_AREAS} if city == 'PA' else {city: 'on'}
    data['numero'] = numero
    data['page'] = str(max(int(page), 1))

    try:
        response = requests.post(
            SEARCH_URL,
            data=data,
            headers={'User-Agent': USER_AGENT, 'Referer': f'{BASE_URL}/cherche.php'},
            timeout=TIMEOUT_S,
        )
        if response.status_code != 200:
            raise SpotterError(_UNAVAILABLE)
        text = response.content.decode('utf-8', errors='replace')
    except requests.RequestException as exc:
        raise SpotterError(_UNAVAILABLE) from exc

    entries, pages = parse_listing(text)
    return {'page': int(data['page']), 'pages': pages, 'entries': entries}
