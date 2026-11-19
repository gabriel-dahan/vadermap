import logging
import math
import time

import bs4.element as el
import requests
from bs4 import BeautifulSoup

logger = logging.getLogger(__name__)


class ImagesScraper:

    # The city list on Invader Spotter changes rarely: refresh it at most this often.
    CACHE_TTL_SECONDS = 6 * 60 * 60
    # After a failed fetch, wait this long before trying again (keeps requests fast while the site is down).
    RETRY_AFTER_FAILURE_SECONDS = 5 * 60

    def __init__(self) -> None:
        self.base_url = 'https://invader-spotter.art/villes.php'
        self.img_base_url = 'https://invader-spotter.art/grosplan/{0}/{1}_{2}-grosplan.png'
        self.soup: BeautifulSoup | None = None
        self.cities: dict = {}
        self._loaded_at: float = 0.0

    def new_request(self) -> bool:
        """Fetch city list from Invader Spotter. Returns True on success."""
        try:
            response = requests.get(
                self.base_url,
                timeout=15,
                headers={'User-Agent': 'VaderMap/2.4'},
            )
            response.raise_for_status()
            self.soup = BeautifulSoup(response.text, 'html.parser')
            self.cities = self._parse_cities()
            self._loaded_at = time.monotonic()
            return True
        except requests.RequestException as exc:
            logger.warning('Invader Spotter unreachable (%s); city images unavailable', exc)
            if self.soup is None:
                self.soup = BeautifulSoup('', 'html.parser')
                self.cities = {}
            self._loaded_at = time.monotonic() - self.CACHE_TTL_SECONDS + self.RETRY_AFTER_FAILURE_SECONDS
            return False

    def _ensure_loaded(self) -> None:
        stale = time.monotonic() - self._loaded_at > self.CACHE_TTL_SECONDS
        if self.soup is None or stale:
            self.new_request()

    def get_image_link(self, city_code: str, number: int) -> str:
        self._ensure_loaded()

        city = self.cities.get(city_code)
        if not city or city['invaders'] <= 0:
            return ''
        max_digit = math.ceil(math.log10(city['invaders']))
        max_digit = max_digit + 1 if max_digit == 1 else max_digit
        return self.img_base_url.format(city_code, city_code, f'{number:0{max_digit}d}')

    def get_cities(self) -> dict:
        self._ensure_loaded()
        return self.cities

    def _parse_cities(self) -> dict:
        if self.soup is None:
            return {}

        links: list[el.Tag] = self.soup.find_all('a', href=True)
        cities = {}

        for link in links:
            href: str = link['href']
            substring = 'javascript:envoi("'
            if href.startswith(substring):
                code = href.replace(substring, '').replace('")', '')
                cities[code] = {}

                name = link.next
                try:
                    invaders_nb = int(name.next.split(' / ')[1].replace(')', ''))
                except (AttributeError, IndexError, ValueError):
                    logger.debug('Could not parse invader count for city %s', code)
                    invaders_nb = 0
                cities[code]['name'] = str(name)
                cities[code]['invaders'] = invaders_nb

        return cities


if __name__ == '__main__':
    scraper = ImagesScraper()
    print(scraper.get_image_link('TK', 17))
