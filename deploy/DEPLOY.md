# Déploiement VaderMap (production)

Stack : **Caddy** (HTTPS, multi-sites, partagé avec Studasso) · **PM2** → **gunicorn** · **PostgreSQL** (serveur système, `:5432`) · **uv** (Python + dépendances verrouillées par `uv.lock`).

| Fichier | Rôle |
| --- | --- |
| [`remote.sh`](remote.sh) | Lancé **depuis ton Mac** (`make deploy`, `make setup-vps`…) : vérifications, tests, puis SSH vers le VPS |
| [`deploy.sh`](deploy.sh) | Lancé **sur le VPS** : `git pull`, `uv sync`, sauvegarde Postgres, migrations, reload PM2, vhost Caddy, health check |
| [`setup.sh`](setup.sh) | Première installation sur le VPS (uv, `.env`, rôle + base Postgres, import SQLite, démarrage) |
| [`import_sqlite.py`](import_sqlite.py) | Import unique de l’ancienne base SQLite vers PostgreSQL |
| [`ecosystem.config.cjs`](ecosystem.config.cjs) | Process PM2 `vadermap` (gunicorn, réglages dans `gunicorn.conf.py` + `.env`) |
| [`caddy/vadermap.caddy`](caddy/vadermap.caddy) | Vhost Caddy, rendu vers `/etc/caddy/sites/vadermap.caddy` (les autres sites ne sont jamais touchés) |
| `.deploy.env` | Réglages locaux de `remote.sh` (hôte SSH, dossier, domaine). Ignoré par git, modèle : [`.deploy.env.example`](.deploy.env.example) |

Chemin de l’app sur le VPS : `/var/www/vadermap`. Domaine : `vadermap.gabrieldahan.me`.

---

## Au quotidien : déployer une nouvelle version

Depuis le Mac, sur `main` :

```bash
git commit -am "…"      # le serveur déploie ce qui est sur origin/main
make deploy
```

`make deploy` :

1. refuse si tu n’es pas sur `main`, si l’arbre git n’est pas propre ou si `main` est en retard sur `origin` ;
2. propose de pousser les commits non poussés ;
3. lance les tests (`uv run pytest`) : s’ils échouent, rien n’est déployé ;
4. se connecte en SSH (**une seule connexion** : le mot de passe n’est demandé qu’une fois, plus celui de `sudo` si le vhost Caddy change) et lance `deploy/deploy.sh` sur le VPS ;
5. vérifie que `https://vadermap.gabrieldahan.me/` répond.

Options (passées à `deploy.sh`) : `make deploy` = `./deploy/remote.sh deploy`, donc par exemple :

```bash
./deploy/remote.sh deploy --skip-tests     # ne pas lancer les tests locaux
./deploy/remote.sh deploy --no-backup      # pas de pg_dump avant les migrations
./deploy/remote.sh deploy --skip-caddy     # ne pas toucher au vhost Caddy
./deploy/remote.sh deploy --restart-only   # juste redémarrer l’app
```

Autres commandes : `make status`, `make logs` (Ctrl+C pour quitter), `make ssh`.

### Modifier la base de données

1. Modifier `src/models.py`.
2. `make migration m="description du changement"` → crée un fichier dans `migrations/versions/` (le relire !).
3. `make migrate` en local, `make test`, commit, `make deploy` (les migrations sont appliquées automatiquement, après une sauvegarde).

### Sauvegardes et retour arrière

Chaque déploiement fait un `pg_dump` dans `/var/www/vadermap/backups/` (les 20 derniers sont gardés), nommé avec la révision **précédente**.

Revenir à une version précédente :

```bash
make ssh
git log --oneline -5
git checkout <révision> && ./deploy/deploy.sh --skip-pull
# puis, une fois corrigé sur main : git checkout main && ./deploy/deploy.sh
```

Restaurer une sauvegarde (écrase la base) :

```bash
pm2 stop vadermap
gunzip -c backups/vadermap-AAAAMMJJ-HHMMSS-<rev>.sql.gz | psql "$(grep ^DATABASE_URL= .env | cut -d= -f2- | sed 's/+psycopg//')"
pm2 start vadermap
```

(Pour une restauration propre dans une base non vide, recréer la base d’abord : `sudo -u postgres dropdb vadermap && sudo -u postgres createdb -O vadermap vadermap`.)

---

## Première installation (une seule fois)

### 0. Prérequis

- **DNS** : un enregistrement `A` `vadermap.gabrieldahan.me` → IP du VPS (déjà en place du temps de nginx).
- **Certificat** : Caddy réutilise le certificat qu’utilisait nginx (`/etc/ssl/cert-gabrieldahan.me.pem` + `/etc/ssl/cert-gabrieldahan.me-pvkey.pem`) : `setup.sh` les détecte et ajoute `TLS_CERT` / `TLS_KEY` à `.env`. S’il s’agit d’un certificat *Origin* Cloudflare, il n’est reconnu que par Cloudflare : laisser le sous-domaine en « proxied » (nuage orange), mode SSL « Full (strict) ».
- **Lecture de la clé par Caddy** : nginx lisait la clé en root, Caddy tourne sous l’utilisateur `caddy`. Si la clé n’est lisible que par root, `deploy.sh` s’arrête **avant** de toucher à Caddy et affiche la commande à lancer :
  `sudo chgrp caddy /etc/ssl/cert-gabrieldahan.me-pvkey.pem && sudo chmod 640 /etc/ssl/cert-gabrieldahan.me-pvkey.pem`
- **nginx** : l’ancien bloc `server` de VaderMap n’a plus lieu d’être (Caddy occupe 80/443 ; voir la doc de Studasso).
- Sur le VPS (déjà en place pour Studasso) : Caddy avec `/etc/caddy/Caddyfile` qui fait `import /etc/caddy/sites/*.caddy`, PM2, PostgreSQL système, git. `uv` est installé automatiquement dans `~/.local/bin`.
- Sur le Mac : `deploy/.deploy.env` rempli (déjà fait : `VPS_HOST=dev@<ip>`), et les changements **poussés** sur GitHub (le VPS clone `origin`).

Conseil : installer une clé SSH pour ne plus taper le mot de passe : `ssh-copy-id dev@<ip>`.

### 1. Lancer l’installation

```bash
make setup-vps
```

Ce que ça fait (relançable sans risque, chaque étape vérifie l’existant) :

1. clone le dépôt dans `/var/www/vadermap` (demande `sudo` si `/var/www` n’est pas accessible) ;
2. installe `uv` si besoin ;
3. crée `.env` (mode 600) en **reprenant `SECRET` et `MASTER_KEY` de l’ancienne installation** (`/var/www/gabrieldahan.me/vadermap/.env`) et choisit un port libre à partir de 8000 ;
4. crée le rôle et la base PostgreSQL `vadermap` (via `sudo -u postgres`, mot de passe aléatoire) et ajoute `DATABASE_URL` à `.env` ;
5. installe les dépendances (`uv sync --frozen`, Python 3.14 géré par uv) et applique les migrations ;
6. si la base est vide, affiche un aperçu de l’import de `/var/www/gabrieldahan.me/vadermap/instance/db.sqlite`, puis demande confirmation avant d’importer ;
7. ajoute `TLS_CERT` / `TLS_KEY` à `.env` si le certificat existant est trouvé dans `/etc/ssl` ;
8. démarre l’app avec PM2, installe le vhost Caddy, recharge Caddy et vérifie que l’app répond.

Ensuite, une seule fois si ce n’est pas déjà fait pour Studasso : `pm2 startup` (affiche une commande `sudo` à copier) puis `pm2 save`, pour que l’app redémarre avec le serveur.

### 2. Vérifier

- [ ] `https://vadermap.gabrieldahan.me` répond, certificat valide
- [ ] Connexion avec un ancien compte (les mots de passe existants restent valides)
- [ ] La carte affiche les invaders, les profils et `/stats` fonctionnent
- [ ] `make status` : process `vadermap` *online*
- [ ] Studasso fonctionne toujours (son vhost n’est pas modifié)

L’ancien fichier SQLite n’est jamais modifié : il peut être archivé une fois la migration validée.

### Import SQLite manuel

Si l’import n’a pas été fait par `setup.sh` (autre chemin, etc.) :

```bash
make ssh
uv run python deploy/import_sqlite.py /chemin/vers/db.sqlite --dry-run   # aperçu, n’écrit rien
uv run python deploy/import_sqlite.py /chemin/vers/db.sqlite             # import (base vide uniquement)
uv run python deploy/import_sqlite.py /chemin/vers/db.sqlite --wipe      # remplace le contenu existant
```

Les lignes incohérentes (réclamations en double, actions liées à un invader supprimé…) sont ignorées et listées ; tout se fait dans une transaction unique.

---

## `.env` de production

| Variable | Rôle |
| --- | --- |
| `SECRET` | Clé secrète Flask (sessions). La changer déconnecte tout le monde. |
| `MASTER_KEY` | Clé à donner aux invités pour créer un compte. |
| `DATABASE_URL` | `postgresql+psycopg://vadermap:<mdp>@127.0.0.1:5432/vadermap` |
| `PORT` | Port local de gunicorn (Caddy s’y connecte ; `deploy.sh` régénère le vhost si ça change). |
| `WEB_CONCURRENCY` | Nombre de workers gunicorn (3 par défaut). |
| `DOMAIN` | Nom de domaine servi par Caddy. |
| `TLS_CERT`, `TLS_KEY` | Certificat et clé utilisés par Caddy (`tls …` dans le vhost). Sans ces deux lignes, Caddy obtient un certificat automatiquement. Un avertissement s’affiche au déploiement si le certificat expire dans moins de 30 jours. |
| `TRUST_PROXY` | `1` derrière Caddy : en-têtes `X-Forwarded-*` acceptés, cookies `Secure`. |
| `VERSION` | Optionnel : libellé affiché dans le pied de page (par défaut `V` + version de `pyproject.toml`). |

Après modification de `.env` : `./deploy/deploy.sh --restart-only` (sur le VPS) ou `./deploy/remote.sh deploy --restart-only --skip-tests`.
