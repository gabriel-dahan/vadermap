import pytest

from . import _data as d, ui

pytestmark = pytest.mark.e2e

ALICE_ICONS = {
    'LDN_5': 'invader-logo.png',
    'PA_10': 'invader-logo-white.png',
    'PA_11': 'invader-logo.png',
    'PA_12': 'invader-logo-white-inexistent.png',
    'PA_13': 'invader-logo-broken.png',
    'PA_14': 'invader-logo-white-damaged.png',
    'PA_15': 'invader-logo-damaged.png',
    'PA_16': 'invader-logo-white-broken.png',
    'None_None': 'invader-logo.png',
}


def test_map_loads_all_invaders(alice_map):
    invaders = ui.map_invaders(alice_map)
    assert sorted(i['full_id'] for i in invaders) == sorted(d.INV)
    for i in invaders:  # positions come from the database
        assert (i['lat'], i['lng']) == d.pos(i['full_id'])


def test_icon_for_every_state_and_claim(alice_map):
    invaders = {i['full_id']: i for i in ui.map_invaders(alice_map)}
    assert {k: v['icon'] for k, v in invaders.items()} == ALICE_ICONS
    assert {k for k, v in invaders.items() if v['claimed']} == d.ALICE_CLAIMED


def test_icons_depend_on_the_current_user(bob_map):
    invaders = {i['full_id']: i for i in ui.map_invaders(bob_map)}
    assert {k for k, v in invaders.items() if v['claimed']} == d.BOB_CLAIMED
    assert invaders['PA_10']['icon'] == 'invader-logo-white.png'
    assert invaders['LDN_5']['icon'] == 'invader-logo-white.png'
    assert invaders['PA_12']['icon'] == 'invader-logo-inexistent.png'
    assert invaders['PA_16']['icon'] == 'invader-logo-broken.png'
    # together, alice's and bob's views exercise the 8 icons (4 states x claimed or not)
    assert len(set(ALICE_ICONS.values()) | {i['icon'] for i in invaders.values()}) == 8


def test_markers_are_displayed_in_the_dom_when_unclustered(alice_map):
    ui.set_view(alice_map, *d.PARIS, 18)
    assert ui.map_clusters(alice_map) == []
    assert ui.displayed_marker_count(alice_map) >= 8  # the 8 Paris invaders, drawn individually


def test_clusters_over_paris_at_low_zoom(alice_map):
    ui.set_view(alice_map, *d.PARIS, 10)
    ui.expect_poll(lambda: ui.map_clusters(alice_map)).to_be([{'count': 8, 'dark': True}])
    # London is far enough to be a standalone marker, not a cluster
    ui.set_view(alice_map, 51.5074, -0.1278, 10)
    assert ui.map_clusters(alice_map) == []


def test_everything_clusters_together_at_world_zoom(alice_map):
    ui.set_view(alice_map, 48.0, 1.0, 4)
    ui.expect_poll(lambda: ui.map_clusters(alice_map)).to_be([{'count': 9, 'dark': True}])


def test_unclustered_from_zoom_18(alice_map):
    ui.set_view(alice_map, *d.PARIS, 17)
    ui.set_view(alice_map, *d.PARIS, 18)
    ui.expect_poll(lambda: ui.map_clusters(alice_map)).to_be([])
    ui.set_view(alice_map, *d.PARIS, 12)
    ui.expect_poll(lambda: len(ui.map_clusters(alice_map))).to_be(1)


def test_cluster_is_light_when_everything_in_it_is_claimed(alice_map):
    ui.set_filters(alice_map, 'Marqués')
    ui.set_view(alice_map, *d.PARIS, 10)
    ui.expect_poll(lambda: ui.map_clusters(alice_map)).to_be([{'count': 4, 'dark': False}])


def test_cluster_is_light_when_unclaimed_ones_are_broken_or_not_found(alice_map):
    # unclaimed PA_13 is détruit (2); PA_12 introuvable (1) and PA_16 détruit are claimed anyway
    ui.set_filters(alice_map, 'Détruits', 'Introuvables')
    ui.set_view(alice_map, *d.PARIS, 10)
    ui.expect_poll(lambda: ui.map_clusters(alice_map)).to_be([{'count': 3, 'dark': False}])


def test_cluster_is_dark_with_an_unclaimed_available_invader(alice_map):
    ui.set_filters(alice_map, 'Non marqués', 'Bon état')  # PA_11 + unnamed in Paris
    ui.set_view(alice_map, *d.PARIS, 10)
    ui.expect_poll(lambda: ui.map_clusters(alice_map)).to_be([{'count': 2, 'dark': True}])


def test_dark_rule_depends_on_the_user(bob_map):
    # bob only claimed PA_10 and LDN_5: the Paris cluster still has plenty of obtainable invaders
    ui.set_view(bob_map, *d.PARIS, 10)
    ui.expect_poll(lambda: ui.map_clusters(bob_map)).to_be([{'count': 8, 'dark': True}])
    ui.set_filters(bob_map, 'Marqués')
    ui.set_view(bob_map, *d.PARIS, 10)
    ui.expect_poll(lambda: ui.map_clusters(bob_map)).to_be([])  # only PA_10 left in Paris: a lone marker
