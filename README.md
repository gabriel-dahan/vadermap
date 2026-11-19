**EDIT 19/11/2026 : v2.4.0 : dépendances à jour (Flask 3.1, SQLAlchemy 2.1, Flask-Admin 2.2, gunicorn 27, Python 3.14), migrations de base de données versionnées (Alembic), PostgreSQL en production, tests automatisés et déploiement en une commande (`make deploy`, voir [`deploy/DEPLOY.md`](deploy/DEPLOY.md)).**

> Dernière version en date : ajout de la possibilité de consulter et de modifier l'état d'un invader directement sur son profil (plus simple pour le croisement d'informations avec d'autres sites par exemple, dont Invader Spotter).

# VaderMap

Voici le code source d'un site que j'ai développé à destination d'un comité restreint, constitué d'une carte du monde, modifiée pour favoriser l'entraide de groupe autour de la recherche des [Space Invaders](https://www.space-invaders.com/world/) dans le monde entier.

Voici à quoi ressemble le site lorqu'il est mis en ligne, accessible par l'administrateur et les invités :

![](site.png)

*(Cette image peut être différente de la version actuelle du site, s'il y a eu des mises à jour)*

## Installation (développement)

Prérequis : [`uv`](https://docs.astral.sh/uv/) (il installe lui-même Python 3.14, cf. `.python-version`) et `make`.

```bash
cp .env.example .env     # puis renseigner SECRET et MASTER_KEY
make install             # crée .venv et installe les dépendances (versions figées dans uv.lock)
make migrate             # crée / met à jour la base (SQLite dans instance/ par défaut)
make dev                 # serveur de développement sur http://127.0.0.1:5000
```

`make help` liste toutes les commandes (`make test`, `make run` pour gunicorn comme en production, etc.).

### Configuration (`.env`)

| Variable | Rôle |
| --- | --- |
| `SECRET` | Clé secrète Flask (obligatoire). |
| `MASTER_KEY` | Clé à donner aux invités pour qu'ils puissent créer leur compte (obligatoire). |
| `DATABASE_URL` | URL SQLAlchemy. Par défaut `sqlite:///db.sqlite` ; en production `postgresql+psycopg://…`. L'ancien nom `DB_URI` est toujours accepté. |
| `VERSION` | Optionnel : libellé du pied de page (par défaut `V` + la version de `pyproject.toml`). |
| `PORT`, `WEB_CONCURRENCY` | Optionnels : port et nombre de workers de gunicorn (`make run`). |
| `TRUST_PROXY` | `1` derrière un reverse proxy HTTPS (Caddy). |

### Base de données et migrations

Le schéma est versionné dans `migrations/` (Flask-Migrate / Alembic) :

- `make migrate` applique les migrations ;
- après une modification de `src/models.py` : `make migration m="description"`, relire le fichier généré, puis `make migrate`.

Une base SQLite créée avant la v2.4 (avec `db.create_all()`) n'a pas de table de version : la marquer une fois comme à jour avec `uv run flask --app app db stamp head`.

### Tests

```bash
make test
```

Les tests utilisent une base temporaire (jamais celle de `.env`). Pour les lancer sur PostgreSQL : `TEST_DATABASE_URL=postgresql://… make test`.

## Déploiement

Production : VPS avec Caddy, PM2 et PostgreSQL. Une nouvelle version se déploie depuis sa machine avec :

```bash
make deploy
```

Tout est décrit dans [`deploy/DEPLOY.md`](deploy/DEPLOY.md) (première installation, migration de l'ancienne base SQLite, sauvegardes, retour arrière).

### Fichier `chpriv.py` et privilèges invités

Lorsque le site est fonctionnel, il est alors possible d'inviter de nouveaux utilisateurs à créer leur compte (en leur fournissant la `MASTER_KEY` écrite dans `.env`). Par défaut, un utilisateur n'a pas la permission de supprimer les _invaders_ des autres, si vous voulez la lui donner, vous pouvez executer l'instruction suivante dans un terminal :

```bash
$ uv run python _chpriv.py --privilege=1 --user=username
```

- `--privilege` : 0 correspond au privilège par défaut, 1 et 2 correspondent (pour l'instant) au même privilège (énoncé au dessus), préférez donc 1 pour l'instant.
- `--user` : Le nom de l'utilisateur concerné.
