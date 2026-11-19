import pytest
from playwright.sync_api import expect

from . import ui

pytestmark = pytest.mark.e2e


def test_login_with_a_wrong_password(page, base_url, seed):
    page.goto(f'{base_url}/login')
    page.get_by_label("Nom d'utilisateur").fill('alice')
    page.get_by_label('Mot de passe').fill('nope')
    page.locator('input[type=submit], button[type=submit]').click()
    expect(page.get_by_text('incorrect')).to_be_visible()


def test_login_redirects_to_the_map(page, base_url, seed):
    page.goto(f'{base_url}/login')
    page.get_by_label("Nom d'utilisateur").fill('bob')
    page.get_by_label('Mot de passe').fill(seed['bob'])
    page.locator('input[type=submit], button[type=submit]').click()
    page.wait_for_url(f'{base_url}/map')


def test_signup_then_login(page, base_url, seed):
    page.goto(f'{base_url}/signup')
    page.get_by_label("Nom d'utilisateur").fill('dave')
    page.get_by_label('Mot de passe', exact=True).fill('pw-dave')
    page.get_by_label('Confirmer le mot de passe').fill('pw-dave')
    page.get_by_label('Master key').fill('test-master-key')
    page.locator('input[type=submit], button[type=submit]').click()
    page.wait_for_url(f'{base_url}/login')
    ui.login(page, base_url, 'dave', 'pw-dave')


def test_change_username_in_settings(login, base_url):
    page = login('bob')
    page.goto(f'{base_url}/profile/settings')
    page.get_by_label("Nouveau nom d'utilisateur").fill('bobby')
    page.get_by_label('Mot de passe actuel').fill('pw-bob')
    page.locator('input[type=submit], button[type=submit]').click()
    page.wait_for_url(f'{base_url}/map')
    expect(ui.banner(page)).to_contain_text('bobby')
