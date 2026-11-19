import pytest

from . import _data as d, ui

pytestmark = pytest.mark.e2e

ALL = set(d.INV)


def shown(page):
    return {i['full_id'] for i in ui.map_invaders(page)}


def check(page, filters, expected):
    ui.set_filters(page, *filters)
    ui.expect_poll(lambda: shown(page)).to_be(expected)


def test_filter_options_are_available(alice_map):
    labels = ui.filter_labels_available(alice_map)
    for label in ['Marqués', 'Non marqués', 'Bon état', 'Abîmés', 'Détruits', 'Introuvables', 'Favoris']:
        assert label in labels


@pytest.mark.parametrize('filters,expected', [
    (['Marqués'], d.ALICE_CLAIMED),
    (['Non marqués'], ALL - d.ALICE_CLAIMED),
    (['Bon état'], {'PA_10', 'PA_11', 'None_None', 'LDN_5'}),
    (['Abîmés'], {'PA_14', 'PA_15'}),
    (['Détruits'], {'PA_13', 'PA_16'}),
    (['Introuvables'], {'PA_12'}),
])
def test_single_filter(alice_map, filters, expected):
    check(alice_map, filters, expected)


@pytest.mark.parametrize('filters,expected', [
    # OR inside the claim group
    (['Marqués', 'Non marqués'], ALL),
    # OR inside the state group
    (['Abîmés', 'Détruits'], {'PA_14', 'PA_15', 'PA_13', 'PA_16'}),
    (['Bon état', 'Introuvables'], {'PA_10', 'PA_11', 'None_None', 'LDN_5', 'PA_12'}),
    (['Bon état', 'Abîmés', 'Détruits', 'Introuvables'], ALL),
    # AND across groups
    (['Marqués', 'Abîmés'], {'PA_14'}),
    (['Non marqués', 'Abîmés'], {'PA_15'}),
    (['Non marqués', 'Bon état'], {'PA_11', 'None_None', 'LDN_5'}),
    (['Marqués', 'Détruits', 'Introuvables'], {'PA_16', 'PA_12'}),
    (['Marqués', 'Non marqués', 'Détruits'], {'PA_13', 'PA_16'}),
])
def test_filter_combinations(alice_map, filters, expected):
    check(alice_map, filters, expected)


def test_favorites_shows_nothing(alice_map):
    check(alice_map, ['Favoris'], set())
    check(alice_map, ['Favoris', 'Marqués'], set())


def test_clearing_the_filters_restores_everything(alice_map):
    check(alice_map, ['Marqués', 'Détruits'], {'PA_16'})
    check(alice_map, [], ALL)


def test_filters_follow_the_current_user(bob_map):
    check(bob_map, ['Marqués'], d.BOB_CLAIMED)
    check(bob_map, ['Non marqués', 'Bon état'], {'PA_11', 'None_None'})


def test_filters_keep_the_markers_clickable(alice_map):
    check(alice_map, ['Détruits'], {'PA_13', 'PA_16'})
    ui.open_popup(alice_map, *d.pos('PA_13'))
    assert ui.popup_name(alice_map) == 'PA_13'
