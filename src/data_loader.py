from flask_login import current_user
from sqlalchemy import select, delete

from . import db
from .models import Invader, Action, Route, RouteStop, RouteMember, RouteDone, users_favorites

from typing import Union, Literal
from datetime import datetime
import math


def _find_invader(lat: float, lng: float) -> Invader | None:
    return db.session.scalar(select(Invader).where(Invader.lat == lat, Invader.lng == lng))


def _text(value) -> str | None:
    """Action.old_data / new_data are TEXT columns: store everything as strings (PostgreSQL is strict about types)."""
    return None if value is None else str(value)


class MapData:

    def all(self) -> dict:
        return {
            'invaders': [invader.as_json() for invader in db.session.scalars(select(Invader))],
            'favorites': [invader.id for invader in current_user.favorites] if current_user.is_authenticated else []
        }

    def claim_invader(self, lat: float, lng: float) -> bool | None:
        if current_user.is_authenticated and (invader := _find_invader(lat, lng)):
            if current_user in invader.users:
                invader.users.remove(current_user)
                claimed = False
            else:
                invader.users.append(current_user)
                claimed = True
                self._mark_routes_done(invader)
            db.session.commit()
            return claimed
        return None

    def _mark_routes_done(self, invader: Invader) -> None:
        """ The user just flashed `invader`: it is done in every route they follow where it is a stop. """
        route_ids = db.session.scalars(
            select(RouteStop.route_id)
            .join(RouteMember, RouteMember.route_id == RouteStop.route_id)
            .where(RouteStop.invader_id == invader.id, RouteMember.user_id == current_user.id)
        ).all()
        if not route_ids:
            return
        already = set(db.session.scalars(
            select(RouteDone.route_id).where(
                RouteDone.user_id == current_user.id, RouteDone.invader_id == invader.id, RouteDone.route_id.in_(route_ids)
            )
        ))
        for route_id in route_ids:
            if route_id not in already:
                db.session.add(RouteDone(route_id = route_id, user_id = current_user.id, invader_id = invader.id, kind = 'flashed'))

    def invader_change_state(self, lat: float, lng: float, state: Literal[0, 1, 2, 3]) -> None:
        try:
            state = int(state)
        except (TypeError, ValueError):
            return None
        if current_user.is_authenticated and (invader := _find_invader(lat, lng)):
            action = Action(
                kind = 3,
                user_name = current_user.name, # ensures to keep the username in case the user is deleted (which implies user_id being None).
                user_id = current_user.id,
                invader_id = invader.id,
                old_data = _text(invader.state),
                new_data = _text(state)
            )
            db.session.add(action)
            invader.state = state
            db.session.commit()
        return None

    def add_invader(self, lat: float, lng: float, city: str, inv_id: int) -> dict:
        new_invader = Invader(
            lat = lat,
            lng = lng,
            city = city,
            inv_id = inv_id
        )
        db.session.add(new_invader)
        db.session.flush() # assigns new_invader.id

        action = Action(
            kind = 1,
            user_name = current_user.name, # ensures to keep the username in case the user is deleted (which implies user_id being None).
            user_id = current_user.id,
            invader_id = new_invader.id,
            new_data = f'{city}_{inv_id}' if city and inv_id is not None else f'NN (#{new_invader.id})'
        )
        db.session.add(action)

        current_user.invaders.append(new_invader)
        db.session.commit()

        return new_invader.as_json()

    def move_invader(self, lat: float, lng: float, new_lat: float, new_lng: float) -> dict | None:
        invader = _find_invader(lat, lng)
        if invader is None:
            return None
        action = Action(
            kind = 5,
            user_name = current_user.name, # ensures to keep the username in case the user is deleted (which implies user_id being None).
            user_id = current_user.id,
            invader_id = invader.id,
            old_data = f"{invader.lat};{invader.lng}", # formated for map web url.
            new_data = f"{new_lat};{new_lng}"
        )
        db.session.add(action)

        invader.lat = new_lat
        invader.lng = new_lng

        db.session.commit()
        return invader.as_json()

    def update_invader(self, lat: float, lng: float, city: str, inv_id: int) -> dict | None:
        invader = _find_invader(lat, lng)
        if invader is None:
            return None

        action = Action(
            kind = 2,
            user_name = current_user.name, # ensures to keep the username in case the user is deleted (which implies user_id being None).
            user_id = current_user.id,
            invader_id = invader.id,
            old_data = f"{invader.city}_{invader.inv_id}" if invader.inv_id is not None and invader.city else "NN",
            new_data = f"{city}_{inv_id}" if inv_id is not None and city else f'NN (#{invader.id})',
        )
        db.session.add(action)

        invader.city = city
        invader.inv_id = inv_id

        db.session.commit()
        return invader.as_json()

    def update_invader_comment(self, lat: float, lng: float, comment: str | None) -> dict | None:
        invader = _find_invader(lat, lng)
        if invader is None:
            return None
        action = Action(
            kind = 4,
            user_name = current_user.name, # ensures to keep the username in case the user is deleted (which implies user_id being None).
            user_id = current_user.id,
            invader_id = invader.id,
            old_data = invader.comment,
            new_data = comment
        )
        db.session.add(action)

        invader.comment = comment

        db.session.commit()
        return invader.as_json()

    def delete_invader(self, lat: float, lng: float) -> Union[dict, None]:
        if invader := _find_invader(lat, lng):
            data = invader.as_json()
            now = datetime.now()
            routes = db.session.scalars(select(Route).join(RouteStop, RouteStop.route_id == Route.id).where(RouteStop.invader_id == invader.id)).all()
            for route in routes:
                route.version = (route.version or 0) + 1
                route.updated_at = now
            # Done explicitly: SQLite only cascades with PRAGMA foreign_keys.
            for model in (RouteStop, RouteDone):
                db.session.execute(delete(model).where(model.invader_id == invader.id))
            db.session.execute(delete(users_favorites).where(users_favorites.c.invader_id == invader.id))
            db.session.delete(invader)
            db.session.commit()
            return data
        return None

def get_formated_deltatime(iso_datetime: str) -> str:
    date = datetime.fromisoformat(iso_datetime)
    now = datetime.now()

    deltatime = (now - date).total_seconds()
    deltatime_min = math.floor(deltatime / 60)
    deltatime_hours = math.floor(deltatime / (60 * 60))
    deltatime_days = math.floor(deltatime / (60 * 60 * 24))

    if deltatime_days > 0:
        return f'Ajouté il y a {deltatime_days} jour(s).'
    elif deltatime_hours > 0:
        return f'Ajouté il y a {deltatime_hours} heure(s).'
    elif deltatime_min > 0:
        return f'Ajouté il y a {deltatime_min} minute(s).'
    return 'Ajouté il y a quelques secondes.'
