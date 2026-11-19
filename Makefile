# VaderMap — common tasks. `make help` lists them.
.DEFAULT_GOAL := help
.PHONY: help install dev run test migrate migration deploy setup-vps status logs ssh

help: ## List the available commands
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

install: ## Install dependencies (incl. dev tools) in .venv
	uv sync

dev: ## Run the development server (auto-reload) on http://127.0.0.1:5000
	uv run flask --app app run --debug

run: ## Run with gunicorn, like production
	./run.sh

test: ## Run the test suite
	uv run pytest -q

migrate: ## Apply database migrations
	uv run flask --app app db upgrade

migration: ## Create a migration after changing src/models.py: make migration m="add foo"
	uv run flask --app app db migrate -m "$(m)"

deploy: ## Deploy the pushed main branch to the VPS (tests first)
	./deploy/remote.sh deploy

setup-vps: ## First install on the VPS (Postgres, .env, import, PM2, Caddy)
	./deploy/remote.sh setup

status: ## Show the app status on the VPS
	./deploy/remote.sh status

logs: ## Follow the app logs on the VPS
	./deploy/remote.sh logs

ssh: ## Open a shell in the app directory on the VPS
	./deploy/remote.sh ssh
