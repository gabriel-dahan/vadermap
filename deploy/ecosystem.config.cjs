/**
 * PM2 for VaderMap (production): PM2 supervises gunicorn, which runs the Flask app.
 *
 * Settings (PORT, WEB_CONCURRENCY…) come from .env, read by gunicorn.conf.py and the app itself.
 * Managed by deploy/deploy.sh:
 *   pm2 start deploy/ecosystem.config.cjs && pm2 save      (first run)
 *   pm2 reload deploy/ecosystem.config.cjs --update-env    (each deploy)
 */
const path = require('node:path')

const root = path.resolve(__dirname, '..')

module.exports = {
  apps: [
    {
      name: 'vadermap',
      cwd: root,
      script: path.join(root, '.venv/bin/gunicorn'),
      args: '-c gunicorn.conf.py',
      interpreter: 'none',
      instances: 1, // gunicorn manages its own worker processes (WEB_CONCURRENCY)
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '400M',
      kill_timeout: 20_000,
      exp_backoff_restart_delay: 200,
      merge_logs: true,
      time: true,
      error_file: path.join(root, 'logs/pm2-error.log'),
      out_file: path.join(root, 'logs/pm2-out.log'),
    },
  ],
}
