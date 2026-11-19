from src import __app__ as app, scraper

if __name__ == '__main__':
    # Development server only. In production the app is served by gunicorn (see gunicorn.conf.py).
    app.run(debug = True, host = '0.0.0.0')
