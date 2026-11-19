import math
import os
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

    return render_template(
        'profile.html',
        user = user,
        invaders = db.session.scalars(select(Invader)).all(),
        sort_with_none = sort_with_none,
        user_invaders_by_city = user_invaders_by_city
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

    vmap.claim_invader(lat, lng)
    return jsonify({
        'message': 'Invader claimed successfully.'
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

from .routing import RoutingError, walking_route

ROUTE_MAX_POINTS = 10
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
    if points is None or not isinstance(optimize, bool):
        return jsonify({
            'error': f'points must be 2 to {ROUTE_MAX_POINTS} [lat, lng] pairs within range; optimize must be a boolean.'
        }), 400

    if _route_rate_limited(current_user.id):
        return jsonify({'error': 'Trop de demandes, réessayez dans une minute.'}), 429

    try:
        result = walking_route(points, optimize)
    except RoutingError as exc:
        return jsonify({'error': str(exc)}), 502
    return jsonify(result)

__app__.register_blueprint(api, url_prefix = '/api')

from .models import Invader, User, Action, action_as_text

# --- ADMIN PAGE --- #

from .admin import admin, SecuredModelView, SecuredFileView

path = os.path.join(os.path.dirname(__file__), 'static')
admin.add_view(SecuredFileView(path, '/static/', name = 'Static Files'))

admin.add_view(SecuredModelView(Invader, db))
admin.add_view(SecuredModelView(User, db))
