from flask_wtf import FlaskForm
from wtforms import (
    StringField, PasswordField, SubmitField
)
from wtforms.validators import (
    DataRequired, Length, EqualTo, ValidationError, Regexp
)
import hmac

from flask import current_app
from flask_login import current_user
from passlib.hash import sha256_crypt
from sqlalchemy import select

from . import db
from .models import User

USERNAME_MIN_LENGTH = 3
USERNAME_MAX_LENGTH = 20

class FormErrors:

    FIELD_REQUIRED = "Ce champ est requis."
    INVALID_LENGTH = "Le nom d'utilisateur doit être compris entre {min} et {max} caractères."
    PASSWORD_DOESNT_MATCH = "Les mots de passe ne correspondent pas."
    USERNAME_ALREADY_EXISTS = "Ce nom d'utilisateur existe déjà."
    USERNAME_DOESNT_EXISTS = "Ce nom d'utilisateur n'existe pas."
    INVALID_PASSWORD = "Ce mot de passe est incorrect."

render_kw = dict(
    class_ = 'form-control'
)
render_kw_submit = dict(
    class_ = 'btn btn-primary'
)

class RegistrationForm(FlaskForm):
    username = StringField(
        'Nom d\'utilisateur', 
        validators = [
            DataRequired(FormErrors.FIELD_REQUIRED),
            Length(
                min = USERNAME_MIN_LENGTH, 
                max = USERNAME_MAX_LENGTH, 
                message = FormErrors.INVALID_LENGTH.format(
                    min = USERNAME_MIN_LENGTH, 
                    max = USERNAME_MAX_LENGTH
                )
            ),
            Regexp(
                '^([a-zA-Z0-9]|_)+$', 
                message = 'Le nom d\'utilisateur ne peut que contenir des lettres, chiffres et underscore.'
            )
        ],
        render_kw = render_kw
    )
    password = PasswordField(
        'Mot de passe', 
        validators = [DataRequired(FormErrors.FIELD_REQUIRED),],
        render_kw = render_kw
    )
    confirm_password = PasswordField(
        'Confirmer le mot de passe', 
        validators = [
            DataRequired(FormErrors.FIELD_REQUIRED),
            EqualTo('password', FormErrors.PASSWORD_DOESNT_MATCH),
        ],
        render_kw = render_kw
    )

    master_pwd = PasswordField(
        'Master key',
        validators = [
            DataRequired(FormErrors.FIELD_REQUIRED),
        ],
        render_kw = render_kw
    )

    submit = SubmitField('S\'enregistrer', render_kw = render_kw_submit)

    def validate_username(self, username):
        if db.session.scalar(select(User).filter_by(name = username.data)):
            raise ValidationError(FormErrors.USERNAME_ALREADY_EXISTS)
        
    def validate_master_pwd(self, master_pwd):
        if not hmac.compare_digest(master_pwd.data.encode(), current_app.config['MASTER_KEY'].encode()):
            raise ValidationError('Mot de passe maître invalide... \n S\'il ne vous a pas été explicitement donné, vous n\'êtes probablement pas le/la bienvenu(e) ici :(')
        
class LoginForm(FlaskForm):
    username = StringField(
        'Nom d\'utilisateur', 
        validators = [
            DataRequired(FormErrors.FIELD_REQUIRED), 
        ],
        render_kw = render_kw
    )

    password = PasswordField(
        'Mot de passe', 
        validators = [DataRequired(FormErrors.FIELD_REQUIRED),],
        render_kw = render_kw
    )

    submit = SubmitField('Se connecter', render_kw = render_kw_submit)

    user: User | None = None

    def validate(self, extra_validators = None):
        initial_validation = super().validate(extra_validators)
        if not initial_validation:
            return False

        user: User | None = db.session.scalar(select(User).filter_by(name = self.username.data))
        if not user:
            self.username.errors.append(FormErrors.USERNAME_DOESNT_EXISTS)
            return False
        
        if not sha256_crypt.verify(self.password.data, user.passwd):
            self.password.errors.append(FormErrors.INVALID_PASSWORD)
            return False
        self.user = user
        return True

class EditProfileForm(FlaskForm):
    username = StringField(
        'Nouveau nom d\'utilisateur', 
        validators = [
            Length(
                min = USERNAME_MIN_LENGTH, 
                max = USERNAME_MAX_LENGTH, 
                message = FormErrors.INVALID_LENGTH.format(
                    min = USERNAME_MIN_LENGTH, 
                    max = USERNAME_MAX_LENGTH
                )
            ),
            Regexp(
                '^([a-zA-Z0-9]|_)+$', 
                message = 'Le nouveau nom d\'utilisateur ne peut que contenir des lettres, chiffres et underscore.'
            )
        ],
        render_kw = render_kw
    )

    password = PasswordField(
        'Mot de passe actuel',
        validators = [DataRequired(FormErrors.FIELD_REQUIRED),],
        render_kw = render_kw
    )

    new_password = PasswordField(
        'Nouveau mot de passe',
        render_kw = render_kw
    )

    confirm_password = PasswordField(
        'Confirmer le mot de passe', 
        validators = [
            EqualTo('new_password', FormErrors.PASSWORD_DOESNT_MATCH),
        ],
        render_kw = render_kw
    )

    submit = SubmitField('Modifier le profil', render_kw = render_kw_submit)

    def validate(self, extra_validators = None):
        initial_validation = super().validate(extra_validators)
        if not initial_validation:
            return False

        new_name = self.username.data
        if new_name and new_name != current_user.name and db.session.scalar(select(User).filter_by(name = new_name)):
            self.username.errors.append(FormErrors.USERNAME_ALREADY_EXISTS)
            return False

        if not sha256_crypt.verify(self.password.data, current_user.passwd):
            self.password.errors.append(FormErrors.INVALID_PASSWORD)
            return False
        return True