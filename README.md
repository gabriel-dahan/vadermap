**EDIT 26/09/2026 : Le projet utilise désormais `pyproject.toml`, Flask 3 / Werkzeug 3.1+, Flask-Admin 2.x, et Python ≥ 3.10 (dont 3.14).**

> Dernière version en date : ajout de la possibilité de consulter et de modifier l'état d'un invader directement sur son profil (plus simple pour le croisement d'informations avec d'autres sites par exemple, dont Invader Spotter).

# VaderMap

Voici le code source d'un site que j'ai développé à destination d'un comité restreint, constitué d'une carte du monde, modifiée pour favoriser l'entraide de groupe autour de la recherche des [Space Invaders](https://www.space-invaders.com/world/) dans le monde entier.

Voici à quoi ressemble le site lorqu'il est mis en ligne, accessible par l'administrateur et les invités :

![](site.png)

*(Cette image peut être différente de la version actuelle du site, s'il y a eu des mises à jour)*

## Installation

Prérequis : **Python 3.10+** (testé avec 3.14) et [`uv`](https://docs.astral.sh/uv/) *ou* `pip` / `venv`.

### Fichier `.env`

Tout d'abord, il faut créer un fichier `.env` à la racine du projet, contenant :

```conf
SECRET=une_longue_chaine_secrete
DB_URI=sqlite:///db.sqlite/ # Ou toute autre url à votre goût.

MASTER_KEY=la_clef_de_création_de_compte_pour_invités
VERSION=V2.3.2
```

### Environnement et dépendances

Avec **uv** (recommandé) :

```bash
uv venv --python 3.14 .venv
source .venv/bin/activate
uv pip install -e .
```

Avec **pip** :

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -U pip
python -m pip install -e .
```

Les dépendances sont déclarées dans `pyproject.toml` (plus dans un `requirements.txt` figé).

### Premier lancement

Au premier lancement, la base de donnée **n'est pas initialisée** ! Pour l'initialiser, il faut executer les instructions suivantes dans un terminal situé à la racine du projet :

```bash
$ python
>>> from src import __app__, db
>>> with __app__.app_context():
...     db.create_all()
>>> exit()
```

### Lancer le serveur

```bash
./run.sh
# ou, en développement :
python app.py
```

Le serveur gunicorn écoute sur `http://127.0.0.1:8000`.

### Fichier `chpriv.py` et privilèges invités

Lorsque le site est fonctionnel, il est alors possible d'inviter de nouveaux utilisateurs à créer leur compte (en leur fournissant la `MASTER_KEY` écrite dans `.env`). Par défaut, un utilisateur n'a pas la permission de supprimer les _invaders_ des autres, si vous voulez la lui donner, vous pouvez executer l'instruction suivante dans un terminal :

```bash
$ python _chpriv.py --privilege=1 --user=username
```

- `--privilege` : 0 correspond au privilège par défaut, 1 et 2 correspondent (pour l'instant) au même privilège (énoncé au dessus), préférez donc 1 pour l'instant.
- `--user` : Le nom de l'utilisateur concerné.
