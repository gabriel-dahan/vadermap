"""Seed dataset facts shared by the tests (keep in sync with conftest.SEED_INVADERS)."""
# full_id -> (number "#N", lat, lng, state)
INV = {
    'PA_10': (1, 48.8566, 2.3522, 0),
    'PA_11': (2, 48.8567, 2.3524, 0),
    'PA_12': (3, 48.8568, 2.3526, 1),
    'PA_13': (4, 48.8569, 2.3528, 2),
    'PA_14': (5, 48.8570, 2.3530, 3),
    'PA_15': (6, 48.8571, 2.3532, 3),
    'None_None': (7, 48.8572, 2.3534, 0),
    'PA_16': (8, 48.8573, 2.3536, 2),
    'LDN_5': (9, 51.5074, -0.1278, 0),
}
TOTAL = len(INV)
ALICE_CLAIMED = {'PA_10', 'PA_12', 'PA_14', 'PA_16'}
BOB_CLAIMED = {'PA_10', 'LDN_5'}
PARIS = (48.8566, 2.3522)


def pos(full_id):
    _, lat, lng, _ = INV[full_id]
    return lat, lng


def number(full_id):
    return INV[full_id][0]
