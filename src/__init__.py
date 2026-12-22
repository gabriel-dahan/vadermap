import math
import os
import secrets
import time
from collections import defaultdict, deque
from datetime import datetime
from functools import wraps
from urllib.parse import urlsplit

from flask import Blueprint, Flask, abort, jsonify, redirect, render_template, request, url_for
from flask_login import LoginManager, current_user, login_required, login_user, logout_user
from flask_migrate import Migrate
from flask_sqlalchemy import SQLAlchemy
from passlib.hash import sha256_crypt
from sqlalchemy import func, select
from werkzeug.middleware.proxy_fix import ProxyFix

from .config import load_config

__app__ = Flask(
    __name__,
    static_url_path='',
    static_folder='static',
    template_folder='templates'
)
__app__.config.update(load_config())

__app__.url_map.strict_slashes = False

if __app__.config['TRUST_PROXY']:
    # Behind Caddy: trust X-Forwarded-For / -Proto / -Host from the single local proxy.
    __app__.wsgi_app = ProxyFix(__app__.wsgi_app, x_for=1, x_proto=1, x_host=1)


# DATABASE
db = SQLAlchemy(__app__)
migrate = Migrate(
    __app__, db,
    directory=os.path.join(os.path.dirname(os.path.dirname(__file__)), 'migrations'),
    render_as_batch=True,  # Needed for ALTER TABLE support on SQLite (local dev).
    compare_type=True,
)

# LOGIN MANAGER
login_manager = LoginManager(__app__)
login_manager.login_view = 'login'

@login_manager.user_loader
def load_user(user_id):
    try:
        return db.session.get(User, int(user_id))
    except (TypeError, ValueError):
        return None

from .data_loader import MapData
vmap = MapData()

from .invaders_img_data import ImagesScraper
scraper = ImagesScraper()

from .jinja2_external import sort_with_none

@__app__.context_processor
def inject_globals():
    return dict(
        now = datetime.now,
        version = __app__.config['VERSION']
    )

def safe_next_url(fallback_endpoint: str = 'map') -> str:
    """Return the `?next=` target if it is a local path, otherwise the fallback (prevents open redirects)."""
    target = request.args.get('next', '')
    parts = urlsplit(target)
    if target and not parts.scheme and not parts.netloc and target.startswith('/') and not target.startswith('//'):
        return target
    return url_for(fallback_endpoint)

@__app__.route('/reset-patchnote-message') # DEBUGGING PURPOSES
@login_required
def reset_patchnote_message():
    current_user.patchnote_seen = False
    db.session.commit()
    return redirect(url_for('home'))

@__app__.route('/')
def home():
    return render_template('index.html', users = db.session.scalars(select(User).order_by(User.id)).all())

@__app__.route('/map')
@login_required
def map():
    return render_template('map.html', invaders = db.session.scalars(select(Invader)).all())

@__app__.route('/profile')
@login_required
def my_profile():
    return redirect(url_for('user_profile', username = current_user.name))

@__app__.route('/user/<username>')
def user_profile(username: str):
    user: User | None = db.session.scalar(select(User).filter_by(name = username))
    if user is None:
        abort(404)

    totals_by_city = dict(db.session.execute(
        select(Invader.city, func.count(Invader.id)).group_by(Invader.city)
    ).all())
    user_totals_by_city = dict(db.session.execute(
        select(Invader.city, func.count(Invader.id))
        .where(Invader.users.any(User.id == user.id))
        .group_by(Invader.city)
    ).all())

    user_invaders_by_city = [
        (city, user_totals_by_city.get(city, 0), totals_by_city.get(city, 0))
        for city in scraper.get_cities()
    ]

    my_routes = []
    if current_user.is_authenticated and current_user.id == user.id:
        found = db.session.scalars(
            select(Route).where(Route.members.any(RouteMember.user_id == user.id)).order_by(Route.updated_at.desc())
        ).all()
        for r in found:
            if r.is_empty_leftover(user):
                continue
            item = r.summary(user)
            item['updated'] = r.updated_at.strftime('%d/%m/%Y')
            my_routes.append(item)

    return render_template(
        'profile.html',
        user = user,
        invaders = db.session.scalars(select(Invader)).all(),
        sort_with_none = sort_with_none,
        user_invaders_by_city = user_invaders_by_city,
        my_routes = my_routes
    )

from .forms import LoginForm, RegistrationForm, EditProfileForm

@__app__.route('/profile/settings', methods = ['GET', 'POST'])
@login_required
def profile_settings():
    form = EditProfileForm()
    if form.validate_on_submit():
        # The current password was checked by EditProfileForm.validate().
        if form.new_password.data:
            current_user.passwd = sha256_crypt.hash(form.new_password.data)
        if form.username.data:
            current_user.name = form.username.data
        db.session.commit()
        return redirect(safe_next_url())
    elif request.method == 'GET':
        form.username.data = current_user.name
    return render_template('settings.html', form = form)

@__app__.route('/login', methods = ['GET', 'POST'])
def login():
    if current_user.is_authenticated:
        return redirect(url_for('map'))
    form = LoginForm()
    if form.validate_on_submit():
        # Username and password were checked by LoginForm.validate().
        login_user(form.user)
        return redirect(safe_next_url())
    return render_template('login.html', form = form)

@__app__.route('/signup', methods = ['GET', 'POST'])
def signup():
    if current_user.is_authenticated:
        return redirect(url_for('map'))
    form = RegistrationForm()
    if form.validate_on_submit():
        # Adding the user to the database
        user = User(
            name = form.username.data,
            passwd = sha256_crypt.hash(form.password.data)
        )
        db.session.add(user)
        db.session.commit()
        return redirect(url_for('login'))
    return render_template('signup.html', form = form)

@__app__.route('/logout')
def logout():
    if current_user.is_authenticated:
        logout_user()
    return redirect(url_for('map'))

@__app__.route('/stats')
@login_required
def stats():
    return render_template('stats.html')

# --- API --- #

api = Blueprint('api', __name__)

@api.route('/get-paginated-actions')
@login_required
def get_paginated_actions():
    list_page = request.args.get('page', 1, type = int)
    per_page = min(max(request.args.get('per_page', 7, type = int), 1), 100)

    total = db.session.scalar(select(func.count(Action.id)))
    max_pages = max(math.ceil(total / per_page), 1)

    if list_page == -1:
        list_page = max_pages
    list_page = max(list_page, 1)
    start = (list_page - 1) * per_page

    actions = db.session.scalars(
        select(Action).order_by(Action.date.desc()).offset(start).limit(per_page)
    ).all()

    return jsonify({
        'actions': [action.as_json() for action in actions],
        'page': list_page,
        'per_page': per_page,
        'max_pages': max_pages
    })

@api.route('/update-patchnote-seen', methods = ['GET', 'POST']) # Called when the message is shown to the user, to change the status of User.patchnote_seen
@login_required
def update_patchnote_seen():
    current_user.patchnote_seen = True
    db.session.commit()
    return jsonify(success = True)

@api.route('/change-theme', methods = ['GET', 'POST'])
@login_required
def change_theme():
    current_user.theme = 1 - (current_user.theme or 0)
    db.session.commit()
    return jsonify(success = True)

## SECURED API ##

def secured_bp(bp: Blueprint, *args, **kwargs):
    def decorator(f):
        @bp.route(*args, **kwargs)
        @login_required
        @wraps(f)
        def wrapper(*args, **kwargs):
            return f(*args, **kwargs)
        return f
    return decorator

secured_api = lambda *args, **kwargs : secured_bp(api, *args, **kwargs)

def _json_body() -> dict:
    return request.get_json(silent = True) or {}

@secured_api('/map')
def get_map():
    return jsonify(vmap.all())

@secured_api('/claim-invader', methods = ['POST'])
def claim_invader():
    data = _json_body()
    lat = data.get('lat')
    lng = data.get('lng')

    if not lat or not lng:
        return jsonify({
            'error': 'Missing one argument.'
        })

    claimed = vmap.claim_invader(lat, lng)
    return jsonify({
        'message': 'Invader claimed successfully.',
        'claimed': bool(claimed)
    })

@secured_api('/invader-change-state', methods = ['POST'])
def invader_change_state():
    data = _json_body()
    lat = data.get('lat')
    lng = data.get('lng')
    state = data.get('state')

    if not lat or not lng:
        return jsonify({
            'error': 'Missing one argument.'
        })
    vmap.invader_change_state(lat, lng, state)
    return jsonify({
        'message': 'Invader status changed successfully.'
    })

@secured_api('/add-invader', methods = ['POST'])
def add_invader():
    data = _json_body()
    lat = data.get('lat')
    lng = data.get('lng')
    city = data.get('city')
    inv_id = data.get('inv_id')

    if not lat or not lng:
        return jsonify({
            'error': 'Missing one argument.'
        })

    vmap.add_invader(lat, lng, city, inv_id)

    return jsonify({
        'message': 'Invader added successfuly'
    })

@secured_api('/move-invader', methods = ['POST'])
def move_invader():
    data = _json_body()
    lat = data.get('lat')
    lng = data.get('lng')
    new_lat = data.get('new_lat')
    new_lng = data.get('new_lng')

    if not (lat and lng and new_lat and new_lng):
        return jsonify({
            'error': 'Missing one argument.'
        })

    if vmap.move_invader(lat, lng, new_lat, new_lng) is None:
        return jsonify({'error': 'Invader was not found.'})
    return jsonify({
        'message': f'Invader moved successfuly to pos [{new_lat}, {new_lng}].'
    })

@secured_api('/update-invader', methods = ['POST'])
def update_invader():
    data = _json_body()
    lat = data.get('lat')
    lng = data.get('lng')
    city = data.get('city')
    inv_id = data.get('inv_id')

    if not lat or not lng:
        return jsonify({
            'error': 'Missing one argument.'
        })

    if vmap.update_invader(lat, lng, city, inv_id) is None:
        return jsonify({'error': 'Invader was not found.'})
    return jsonify({
        'message': 'Invader updated successfuly.'
    })

@secured_api('/update-invader-comment', methods = ['POST'])
def update_invader_comment():
    data = _json_body()
    lat = data.get('lat')
    lng = data.get('lng')
    comment = data.get('comment')

    if vmap.update_invader_comment(lat, lng, comment) is None:
        return jsonify({'error': 'Invader was not found.'})
    return jsonify({
        'message': 'Invader\'s comment successfuly updated.'
    })

@secured_api('/delete-invader', methods = ['POST'])
def delete_invader():
    data = _json_body()
    lat = data.get('lat')
    lng = data.get('lng')

    if not lat or not lng:
        return jsonify({
            'error': 'Missing one argument.'
        })

    deleted = vmap.delete_invader(lat, lng)
    if not deleted:
        return jsonify({
        'error': 'Invader was not found.'
    })

    return jsonify({
        'message': 'Invader removed successfully.'
    })

@secured_api('/current-user', methods = ['GET'])
def get_current_user():
    return jsonify({
        'current_user': current_user.as_json() if current_user.is_authenticated else None
    })

@secured_api('/get-user', methods = ['GET'])
def get_user():
    data = request.args
    name = data.get('user')

    if not name:
        return jsonify({
            'error': 'Missing user argument.'
        })

    user = db.session.scalar(select(User).filter_by(name = name))
    if not user:
        return jsonify({
            'error': f'User {name} does not exist.'
        })

    return jsonify({
        'user': user.as_json()
    })

@secured_api('/get-invader-image', methods = ['GET'])
def get_invader_image():
    data = request.args

    city = data.get('city')
    inv_id = data.get('inv_id')

    if not (city and inv_id):
        return jsonify({
            'error': 'Missing parameters (city and inv_id are required).'
        })

    try:
        inv_id = int(inv_id)
    except ValueError:
        return jsonify({'error': 'inv_id must be an integer.'})

    return jsonify({ 'img' : scraper.get_image_link(city, inv_id) })

@secured_api('/get-cities')
def get_cities():
    return jsonify({ 'cities' : scraper.get_cities() })

## FAVOURITES ##

def _json_dict() -> dict:
    data = _json_body()
    return data if isinstance(data, dict) else {}

def _int_id(value) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None

@secured_api('/favorite-invader', methods = ['POST'])
def favorite_invader():
    invader_id = _int_id(_json_dict().get('id'))
    invader = db.session.get(Invader, invader_id) if invader_id is not None else None
    if invader is None:
        return jsonify({'error': 'Invader was not found.'}), 404

    if invader in current_user.favorites:
        current_user.favorites.remove(invader)
        favorite = False
    else:
        current_user.favorites.append(invader)
        favorite = True
    db.session.commit()
    return jsonify({'favorite': favorite})

## NAMED ROUTES ##

ROUTE_NAME_MAX = 60
ROUTE_LIMIT_ERROR = 'Un itinéraire est limité à 50 invaders.'

def _clean_route_name(raw) -> str | None:
    """Trimmed name, or None when it is not a 1..60 chars string."""
    if not isinstance(raw, str):
        return None
    name = raw.strip()
    return name if 1 <= len(name) <= ROUTE_NAME_MAX else None

def _route_or_404(token: str, member_required: bool = True):
    """(route, error response): 404 for an unknown token, 403 when the user is not a member."""
    route = db.session.scalar(select(Route).filter_by(token = token))
    if route is None:
        return None, (jsonify({'error': 'Itinéraire introuvable.'}), 404)
    if member_required and not route.is_member(current_user):
        return None, (jsonify({'error': 'Vous ne participez pas à cet itinéraire.'}), 403)
    return route, None

def _route_edited(route: Route):
    route.touch()
    db.session.commit()
    return jsonify(route.as_json(current_user))

def _renumber(stops: list[RouteStop]) -> None:
    for position, stop in enumerate(stops):
        stop.position = position

def _add_stops(route: Route, invader_ids: list[int]) -> bool:
    """Appends the invaders not yet in the route; False when the limit would be exceeded."""
    present = {s.invader_id for s in route.stops}
    new_ids = [i for i in dict.fromkeys(invader_ids) if i not in present]
    if len(present) + len(new_ids) > ROUTE_MAX_STOPS:
        return False
    for invader_id in new_ids:
        route.stops.append(RouteStop(invader_id = invader_id, position = len(route.stops)))
    return True

@secured_api('/routes', methods = ['GET'])
def list_routes():
    """My routes. Empty leftovers (Route.is_empty_leftover) are deleted, except the one open on this device (?keep=)."""
    keep = request.args.get('keep')
    routes = db.session.scalars(
        select(Route).join(RouteMember, RouteMember.route_id == Route.id)
        .where(RouteMember.user_id == current_user.id).order_by(Route.updated_at.desc(), Route.id.desc())
    ).all()
    leftovers = [r for r in routes if r.token != keep and r.is_empty_leftover(current_user)]
    if leftovers:
        for route in leftovers:
            db.session.delete(route)
        db.session.commit()
    return jsonify({'routes': [route.summary(current_user) for route in routes if route not in leftovers]})

@secured_api('/routes', methods = ['POST'])
def create_route():
    data = _json_dict()
    name = data.get('name')
    name = datetime.now().strftime('Itinéraire du %d/%m') if name is None else _clean_route_name(name)
    mode = data.get('mode', 'pedestrian')
    invader_ids = data.get('invader_ids', [])
    if name is None or mode not in NAMED_ROUTE_MODES or not isinstance(invader_ids, list) or not all(_int_id(i) is not None for i in invader_ids):
        return jsonify({'error': 'Nom, mode ou liste d\'invaders invalide.'}), 400
    existing = set(db.session.scalars(select(Invader.id).where(Invader.id.in_(invader_ids))).all()) if invader_ids else set()
    invader_ids = [i for i in dict.fromkeys(invader_ids) if i in existing]
    if len(invader_ids) > ROUTE_MAX_STOPS:
        return jsonify({'error': ROUTE_LIMIT_ERROR}), 400

    route = Route(token = secrets.token_urlsafe(16), name = name, mode = mode, owner_id = current_user.id, version = 1)
    route.members.append(RouteMember(user_id = current_user.id))
    _add_stops(route, invader_ids)
    db.session.add(route)
    db.session.commit()
    return jsonify(route.as_json(current_user)), 201

@secured_api('/routes/<token>', methods = ['GET'])
def get_route(token: str):
    route, error = _route_or_404(token, member_required = False)
    if error:
        return error
    if route.is_member(current_user):
        since = request.args.get('since', type = int)
        done = request.args.get('done', type = int)
        if since is not None and done is not None and route.version == since and len(route.done_for(current_user)) == done:
            return jsonify({'changed': False})
    else:
        route.members.append(RouteMember(user_id = current_user.id))  # Opening the link joins the route.
        db.session.commit()
    return jsonify(route.as_json(current_user))

@secured_api('/routes/<token>/stops', methods = ['POST'])
def add_route_stop(token: str):
    route, error = _route_or_404(token)
    if error:
        return error
    invader_id = _int_id(_json_dict().get('invader_id'))
    if invader_id is None or db.session.get(Invader, invader_id) is None:
        return jsonify({'error': 'Invader was not found.'}), 404
    if any(s.invader_id == invader_id for s in route.stops):
        return jsonify(route.as_json(current_user))
    if not _add_stops(route, [invader_id]):
        return jsonify({'error': ROUTE_LIMIT_ERROR}), 400
    return _route_edited(route)

@secured_api('/routes/<token>/stops/<int:invader_id>', methods = ['DELETE'])
def remove_route_stop(token: str, invader_id: int):
    route, error = _route_or_404(token)
    if error:
        return error
    stop = next((s for s in route.stops if s.invader_id == invader_id), None)
    if stop is not None:
        route.stops.remove(stop)
        db.session.flush()
        _renumber(route.stops)
    return _route_edited(route)

@secured_api('/routes/<token>/order', methods = ['PUT'])
def reorder_route(token: str):
    route, error = _route_or_404(token)
    if error:
        return error
    ids = _json_dict().get('invader_ids')
    if not isinstance(ids, list) or not all(_int_id(i) is not None for i in ids):
        return jsonify({'error': 'invader_ids must be a list of ids.'}), 400
    by_id = {s.invader_id: s for s in route.stops}
    listed = [by_id[i] for i in dict.fromkeys(ids) if i in by_id]
    listed_ids = {s.invader_id for s in listed}
    # Stops not listed (e.g. added by a friend meanwhile) keep their previous relative order, after the listed ones.
    _renumber(listed + [s for s in route.stops if s.invader_id not in listed_ids])
    return _route_edited(route)

@secured_api('/routes/<token>', methods = ['PATCH'])
def update_route(token: str):
    route, error = _route_or_404(token)
    if error:
        return error
    data = _json_dict()
    if 'name' in data:
        name = _clean_route_name(data['name'])
        if name is None:
            return jsonify({'error': f'Le nom doit faire de 1 à {ROUTE_NAME_MAX} caractères.'}), 400
        route.name = name
    if 'mode' in data:
        if data['mode'] not in NAMED_ROUTE_MODES:
            return jsonify({'error': 'Mode invalide.'}), 400
        route.mode = data['mode']
    return _route_edited(route)

@secured_api('/routes/<token>/done', methods = ['POST'])
def mark_route_done(token: str):
    route, error = _route_or_404(token)
    if error:
        return error
    data = _json_dict()
    invader_id, kind = _int_id(data.get('invader_id')), data.get('kind')
    if kind not in ('skipped', 'passed'):  # 'flashed' only comes from the claim hook.
        return jsonify({'error': 'kind must be skipped or passed.'}), 400
    if not any(s.invader_id == invader_id for s in route.stops):
        return jsonify({'error': 'Invader was not found.'}), 404
    row = db.session.get(RouteDone, (route.id, current_user.id, invader_id))
    if row is None:
        db.session.add(RouteDone(route_id = route.id, user_id = current_user.id, invader_id = invader_id, kind = kind))
    else:
        row.kind, row.date = kind, datetime.now()
    db.session.commit()
    db.session.refresh(route)
    return jsonify(route.as_json(current_user))

@secured_api('/routes/<token>', methods = ['DELETE'])
def delete_route(token: str):
    route, error = _route_or_404(token)
    if error:
        return error
    if route.owner_id == current_user.id:
        db.session.delete(route)
        db.session.commit()
        return jsonify({'deleted': True})
    for member in [m for m in route.members if m.user_id == current_user.id]:
        route.members.remove(member)
    for row in route.done_for(current_user):
        route.done.remove(row)
    db.session.commit()
    return jsonify({'left': True})

from .routing import MODES as ROUTE_MODES, RoutingError, compute_route

ROUTE_MAX_POINTS = 51
ROUTE_MAX_REQUESTS_PER_MINUTE = 20
_route_requests: defaultdict[int, deque] = defaultdict(deque)  # user id -> timestamps of recent requests

def _route_rate_limited(user_id: int) -> bool:
    now = time.monotonic()
    hits = _route_requests[user_id]
    while hits and now - hits[0] > 60:
        hits.popleft()
    if len(hits) >= ROUTE_MAX_REQUESTS_PER_MINUTE:
        return True
    hits.append(now)
    return False

def _parse_route_points(raw) -> list[tuple[float, float]] | None:
    if not isinstance(raw, list) or not 2 <= len(raw) <= ROUTE_MAX_POINTS:
        return None
    points = []
    for pair in raw:
        if not (isinstance(pair, list) and len(pair) == 2):
            return None
        if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in pair):
            return None
        lat, lng = pair
        if not (-90 <= lat <= 90 and -180 <= lng <= 180):
            return None
        points.append((float(lat), float(lng)))
    return points

@secured_api('/route', methods = ['POST'])
def route():
    data = _json_body()
    if not isinstance(data, dict):
        data = {}
    points = _parse_route_points(data.get('points'))
    optimize = data.get('optimize', False)
    mode = data.get('mode', 'pedestrian')
    if points is None or not isinstance(optimize, bool) or mode not in ROUTE_MODES:
        return jsonify({
            'error': f'points must be 2 to {ROUTE_MAX_POINTS} [lat, lng] pairs within range; optimize must be a boolean; '
                     f'mode must be one of {", ".join(ROUTE_MODES)}.'
        }), 400

    if _route_rate_limited(current_user.id):
        return jsonify({'error': 'Trop de demandes, réessayez dans une minute.'}), 429

    try:
        result = compute_route(points, optimize, mode)
    except RoutingError as exc:
        return jsonify({'error': str(exc)}), 502
    return jsonify(result)

# --- INVADER SPOTTER CHECK (admins only) --- #

from . import spotter

SPOTTER_ACTOR = 'Invader Spotter'  # Action.user_name of the state changes taken from Invader Spotter.

def is_admin() -> bool:
    return current_user.is_authenticated and current_user.privileges == 2

def admin_api(f):
    """JSON endpoint reserved to admins (same rule as Flask-Admin: privileges == 2)."""
    @wraps(f)
    def wrapper(*args, **kwargs):
        if not is_admin():
            return jsonify({'error': 'Réservé aux administrateurs.'}), 403
        return f(*args, **kwargs)
    return wrapper

@__app__.route('/spotter')
@login_required
def spotter_check():
    if not is_admin():
        abort(403)
    return render_template('spotter.html')

@secured_api('/spotter/plan')
@admin_api
def spotter_plan():
    """What to ask Invader Spotter: one task per (city, chunk of numbers) of the named invaders of the map."""
    spotter_cities = scraper.get_cities()
    by_city: defaultdict[str, list[Invader]] = defaultdict(list)
    unnamed = 0
    for invader in db.session.scalars(select(Invader)):
        if invader.city and invader.inv_id is not None:
            by_city[invader.city].append(invader)
        else:
            unnamed += 1

    def brief(invader: Invader) -> dict:
        return {key: value for key, value in invader.as_json_norel().items() if key not in ('comment', 'date')}

    tasks, invaders, unknown_city = [], [], []
    for city in sorted(by_city):
        city_invaders = by_city[city]
        if spotter_cities and city not in spotter_cities:
            unknown_city.extend(brief(invader) for invader in city_invaders)
            continue
        invaders.extend(brief(invader) for invader in city_invaders)
        for numero in spotter.numero_chunks([invader.inv_id for invader in city_invaders]):
            tasks.append({
                'city': city,
                'city_name': (spotter_cities.get(city) or {}).get('name', city),
                'numero': numero,
            })

    return jsonify({
        'tasks': tasks,
        'invaders': invaders,
        'unknown_city': unknown_city,
        'unnamed': unnamed,
    })

@secured_api('/spotter/check', methods = ['POST'])
@admin_api
def spotter_page():
    """One result page of Invader Spotter for a task of the plan."""
    data = _json_body()
    city, numero, page = data.get('city'), data.get('numero'), data.get('page', 1)
    if not spotter.is_valid_query(city, numero) or not isinstance(page, int) or not 1 <= page <= 1000:
        return jsonify({'error': 'city, numero or page is invalid.'}), 400
    try:
        return jsonify(spotter.search(city, numero, page))
    except spotter.SpotterError as exc:
        return jsonify({'error': str(exc)}), 502

@secured_api('/spotter/apply', methods = ['POST'])
@admin_api
def spotter_apply():
    """Set the given invaders to Invader Spotter's state; each change is logged as coming from Invader Spotter."""
    changes = _json_body().get('changes')
    if not isinstance(changes, list) or not all(
        isinstance(c, dict) and isinstance(c.get('id'), int) and c.get('state') in (0, 1, 2, 3) for c in changes
    ):
        return jsonify({'error': 'changes must be a list of {id, state} with state in 0..3.'}), 400

    updated = []
    for change in changes:
        invader = db.session.get(Invader, change['id'])
        if invader is None or invader.state == change['state']:
            continue
        db.session.add(Action(
            kind = 3,
            user_name = SPOTTER_ACTOR,
            user_id = None,
            invader_id = invader.id,
            old_data = str(invader.state),
            new_data = str(change['state'])
        ))
        invader.state = change['state']
        updated.append(invader.id)
    db.session.commit()
    return jsonify({'updated': updated})

__app__.register_blueprint(api, url_prefix = '/api')

from .models import Invader, User, Action, Route, RouteStop, RouteMember, RouteDone, ROUTE_MAX_STOPS, ROUTE_MODES as NAMED_ROUTE_MODES, action_as_text

# --- ADMIN PAGE --- #

from .admin import admin, SecuredModelView, SecuredFileView

path = os.path.join(os.path.dirname(__file__), 'static')
admin.add_view(SecuredFileView(path, '/static/', name = 'Static Files'))

admin.add_view(SecuredModelView(Invader, db))
admin.add_view(SecuredModelView(User, db))
