"""Constantes y utilidades compartidas por los scripts de datos."""
import json
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
HISTORY_DIR = ROOT / "data" / "history"
WEB_DATA = ROOT / "web" / "data"

# Aeropuerto de Rosario (SAAR / estación SMN 87480)
LAT, LON = -32.9036, -60.7850
TZ_NAME = "America/Argentina/Buenos_Aires"
ART = timezone(timedelta(hours=-3))  # Argentina no usa horario de verano

# Nombres tal como figuran en la documentación de Open-Meteo
OPENMETEO_MODELS = ["ecmwf_aifs025_single", "ecmwf_ifs", "icon_seamless", "ncep_gfs_seamless"]
WRF = "smn_wrf"
MAX_LEAD = 6  # hoy + 6 días
WRF_MAX_LEAD = 2  # el WRF llega a 72 h

USER_AGENT = "clima-rosario-pwa/1.0 (uso personal)"
_session = requests.Session()
_session.headers["User-Agent"] = USER_AGENT


def log(*args):
    print(*args, flush=True)


def http_get(url, params=None, timeout=90, tries=3, **kw):
    for attempt in range(tries):
        try:
            r = _session.get(url, params=params, timeout=timeout, **kw)
            if r.status_code == 404:
                r.raise_for_status()
            if r.status_code == 429 or r.status_code >= 500:
                raise requests.HTTPError(f"HTTP {r.status_code} en {url}", response=r)
            r.raise_for_status()
            return r
        except requests.RequestException as e:
            not_found = getattr(e, "response", None) is not None and e.response.status_code == 404
            if not_found or attempt == tries - 1:
                raise
            time.sleep(5 * (attempt + 1))


def now_utc():
    return datetime.now(timezone.utc)


def read_json(path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def write_json(path, obj):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":"), sort_keys=True),
                   encoding="utf-8")
    tmp.replace(path)


def load_history():
    days = {}
    for f in sorted(HISTORY_DIR.glob("*.json")):
        days.update(read_json(f, {}))
    return days


def save_history(days):
    months = {}
    for d, v in days.items():
        months.setdefault(d[:7], {})[d] = v
    for m, content in months.items():
        write_json(HISTORY_DIR / f"{m}.json", content)


def daterange(start, end):
    d = start
    while d <= end:
        yield d
        d += timedelta(days=1)


def local_to_utc(day, hour):
    """Hora local argentina (día, hora 0-23+) a datetime UTC."""
    return datetime(day.year, day.month, day.day, tzinfo=ART).astimezone(timezone.utc) + timedelta(hours=hour)
