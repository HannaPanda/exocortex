# The stealth fetch service for the built-in AI (issue #407).
#
# One task: an address in, the rendered page out, in a browser that is new for
# every request and has no profile, no login and no stored cookie. Scrapling's
# StealthyFetcher drives a patched Chromium (patchright) that passes common bot
# checks, Cloudflare's interstitial included. Every connection the browser
# opens goes through guard_proxy.py, which dials public addresses only; the
# host firewall drops private targets for the whole bridge as well.
#
#   docker compose build stealth-fetch && docker compose up -d stealth-fetch
#
# The build runs the tests, the browser ones included, so an image whose guard
# or isolation is broken is never tagged.
FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright \
    LANG=C.UTF-8

COPY requirements.txt /app/requirements.txt
RUN pip install -r /app/requirements.txt \
 && python -m patchright install --with-deps --no-shell chromium \
 && python -m pip uninstall --yes pip \
 && rm -rf /var/lib/apt/lists/* /root/.cache \
 && useradd --system --uid 10001 --no-create-home --home-dir /nonexistent \
      --shell /usr/sbin/nologin fetch

COPY server.py fetch_one.py guard_proxy.py /app/
COPY tests /app/tests
WORKDIR /app
USER 10001

RUN cd /app/tests \
 && HOME=/tmp PYTHONPATH=/app STEALTH_FETCH_BROWSER_TESTS=1 \
    python -m unittest test_guard test_blocked test_isolation

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/health', timeout=4).read()"]
CMD ["python", "/app/server.py"]
