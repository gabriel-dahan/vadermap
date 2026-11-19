from sqlalchemy import update

from src import __app__, db
from src.models import User

with __app__.app_context():
    db.session.execute(update(User).values(patchnote_seen = False))
    db.session.commit()
    print('PatchNote was reset to `unseen`.')
