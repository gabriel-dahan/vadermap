import logging
import math

import bs4.element as el
import requests
from bs4 import BeautifulSoup

logger = logging.getLogger(__name__)


class ImagesScraper(object):

    def __init__(self) -> None:
        self.base_url = 'https://invader-spotter.art/villes.php'
        self.img_base_url = 'https://invader-spotter.art/grosplan/{0}/{1}_{2}-grosplan.png'
        self.soup: BeautifulSoup | None = None
        self.cities: dict = {}

    def new_request(self) -> bool:
        """Fetch city list from Invader Spotter. Returns True on success."""
        try:
            raw_html = requests.get(
                self.base_url,
                timeout=15,
                headers={'User-Agent': 'VaderMap/2.4'},
            ).text
            self.soup = BeautifulSoup(raw_html, 'html.parser')
            self.cities = self._parse_cities()
            return True
        except requests.RequestException as exc:
            logger.warning('Invader Spotter unreachable (%s); city images unavailable', exc)
            if self.soup is None:
                self.soup = BeautifulSoup('', 'html.parser')
                self.cities = {}
            return False

    def _ensure_loaded(self) -> None:
        if self.soup is None:
            self.new_request()

    def get_image_link(self, city_code: str, number: int) -> str:
        self.new_request()

        city = self.cities.get(city_code)
        if not city:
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
                invaders_nb = int(name.next.split(' / ')[1].replace(')', ''))
                cities[code]['name'] = name
                cities[code]['invaders'] = invaders_nb

        return cities


if __name__ == '__main__':
    scraper = ImagesScraper()
    print(scraper.get_image_link('TK', 17))
