"""WRF 4 km del SMN (s3://smn-ar-wrf). Se extrae solo el punto de Rosario.

Cada archivo horario pesa ~35 MB; con pedidos HTTP parciales se bajan solo las
variables necesarias (~3 MB cada una).
"""
import io
import re
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timedelta, timezone

import h5py
import numpy as np
import requests

from .common import ART, LAT, LON, WRF_MAX_LEAD, http_get, local_to_utc, log, now_utc

BASE = "https://smn-ar-wrf.s3.us-west-2.amazonaws.com/"
UTC = timezone.utc
BLOCK = 1 << 16
_session = None
_grid = None  # (iy, ix) del punto más cercano; no cambia


class RangeFile(io.RawIOBase):
    """Archivo remoto de solo lectura que pide bloques a medida que h5py los necesita."""

    def __init__(self, url):
        global _session
        _session = _session or requests.Session()
        self.url, self.pos, self.cache, self.size = url, 0, {}, None
        self._blocks(0, 0)

    def _request(self, a, b):
        for attempt in range(4):
            try:
                r = _session.get(self.url, headers={"Range": f"bytes={a}-{b}"}, timeout=90)
                if r.status_code == 404:
                    raise FileNotFoundError(self.url)
                r.raise_for_status()
                self.size = int(r.headers["Content-Range"].split("/")[-1])
                return r.content
            except requests.RequestException:
                if attempt == 3:
                    raise

    def _blocks(self, i, j):
        missing = [k for k in range(i, j + 1) if k not in self.cache]
        if missing:
            a, b = missing[0], missing[-1]
            data = self._request(a * BLOCK, (b + 1) * BLOCK - 1)
            for k in range(a, b + 1):
                self.cache[k] = data[(k - a) * BLOCK:(k - a + 1) * BLOCK]

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, offset, whence=0):
        self.pos = offset if whence == 0 else (self.pos if whence == 1 else self.size) + offset
        return self.pos

    def readinto(self, buf):
        n = max(0, min(len(buf), self.size - self.pos))
        if n:
            i, j = self.pos // BLOCK, (self.pos + n - 1) // BLOCK
            self._blocks(i, j)
            data = b"".join(self.cache[k] for k in range(i, j + 1))
            start = self.pos - i * BLOCK
            buf[:n] = data[start:start + n]
            self.pos += n
        return n


def key(init, fh):
    return (f"DATA/WRF/DET/{init:%Y/%m/%d/%H}/WRFDETAR_01H_{init:%Y%m%d}_{init:%H}_{fh:03d}.nc")


def nearest(f):
    lat, lon = f["lat"][:], f["lon"][:]
    d = (lat - LAT) ** 2 + ((lon - LON) * np.cos(np.radians(LAT))) ** 2
    iy, ix = np.unravel_index(np.argmin(d), d.shape)
    if d[iy, ix] > 0.1 ** 2:
        raise RuntimeError("la grilla del WRF no cubre Rosario")
    return int(iy), int(ix)


def read_point(task):
    """task = (init, fh, variables). Devuelve (init, fh, valores|None)."""
    global _grid
    init, fh, variables = task
    try:
        with h5py.File(RangeFile(BASE + key(init, fh)), "r") as f:
            _grid = _grid or nearest(f)
            values = {}
            for v in variables:
                x = float(f[v][(0,) + _grid])
                values[v] = x if np.isfinite(x) and abs(x) < 1e19 else None
        return init, fh, values
    except FileNotFoundError:
        return init, fh, None
    except Exception as e:  # un archivo roto no debe frenar al resto
        log(f"WRF {key(init, fh)}: {e}")
        return init, fh, None


def read_many(tasks, workers):
    if not tasks:
        return {}
    with ProcessPoolExecutor(workers) as ex:
        return {(i, fh): v for i, fh, v in ex.map(read_point, tasks, chunksize=1)}


def latest_cycle():
    """Último ciclo que ya tiene las 73 horas publicadas."""
    t = now_utc().replace(minute=0, second=0, microsecond=0)
    t -= timedelta(hours=t.hour % 6)
    for k in range(8):
        init = t - timedelta(hours=6 * k)
        prefix = f"DATA/WRF/DET/{init:%Y/%m/%d/%H}/WRFDETAR_01H_"
        xml = http_get(BASE, {"list-type": "2", "prefix": prefix}).text
        if len(re.findall(r"<Key>", xml)) >= 73:
            return init
    raise RuntimeError("no hay ningún ciclo completo en las últimas 48 h")


def as_hour(v):
    return {
        "t": round(v["T2"], 1),
        "p": None if v["PP"] is None else round(max(v["PP"], 0), 1),
        "ws": None if v["magViento10"] is None else round(v["magViento10"] * 3.6, 1),
        "wd": None if v["dirViento10"] is None else round(v["dirViento10"]),
    }


def forecast(previous=None, workers=8):
    """Pronóstico horario del último ciclo. None si `previous` ya está al día."""
    init = latest_cycle()
    if previous and previous.get("cycle") == init.isoformat():
        return None
    variables = ["T2", "PP", "magViento10", "dirViento10"]
    data = read_many([(init, fh, variables) for fh in range(73)], workers)
    hours = {}
    for fh in range(73):
        v = data.get((init, fh))
        if not v or v["T2"] is None:
            continue
        t = (init + timedelta(hours=fh)).astimezone(ART).strftime("%Y-%m-%dT%H:00")
        hours[t] = as_hour(v)
        if fh == 0:
            hours[t]["p"] = None  # no hay hora anterior acumulada
    if len(hours) < 60:
        raise RuntimeError(f"ciclo {init:%d/%m %H} UTC incompleto ({len(hours)} horas)")
    # Las horas ya pasadas de hoy salen del ciclo anterior o, si no está, del archivo
    today = now_utc().astimezone(ART).date()
    old = (previous or {}).get("hours", {})
    tasks = {}
    for h in range(24):
        t = f"{today}T{h:02d}:00"
        if t in hours and hours[t]["p"] is not None:
            continue
        if old.get(t, {}).get("p") is not None:
            hours[t] = old[t]
        else:
            c, fh = cycle_for(local_to_utc(today, h), 0)
            if c < init:
                tasks[t] = (c, fh, variables)
    earlier = read_many(list(tasks.values()), workers)
    for t, (c, fh, _) in tasks.items():
        v = earlier.get((c, fh))
        if v and v["T2"] is not None:
            hours[t] = as_hour(v)
    return {"cycle": init.isoformat(), "generated": now_utc().isoformat(timespec="seconds"),
            "hours": hours}


def cycle_for(valid, lead):
    """Ciclo y hora de pronóstico con anticipación en (24·lead, 24·lead+6] horas."""
    t = valid - timedelta(hours=24 * lead + 1)
    init = t.replace(hour=t.hour - t.hour % 6)
    return init, int((valid - init).total_seconds() // 3600)


def history(days, errors, workers=8):
    """{fecha: {"t": [...por anticipación], "r": [...]}} a partir del archivo del SMN."""
    temp_times = {d: [local_to_utc(d, h) for h in range(24)] for d in days}
    rain_times = {d: [local_to_utc(d, h) for h in range(10, 34)] for d in days}
    needed = set()
    for d in days:
        for lead in range(WRF_MAX_LEAD + 1):
            for valid in temp_times[d] + rain_times[d] + [local_to_utc(d, 24)]:
                init, fh = cycle_for(valid, lead)
                if init + timedelta(hours=fh) <= now_utc():
                    needed.add((init, fh))
    log(f"WRF historial: {len(needed)} archivos")
    data = read_many([(i, fh, ["T2", "PP"]) for i, fh in sorted(needed)], workers)

    def value(valid, lead, var):
        v = data.get(cycle_for(valid, lead))
        return None if not v else v[var]

    out = {}
    for d in days:
        temps, rain, hourly = [], [], []
        for lead in range(WRF_MAX_LEAD + 1):
            t = [value(x, lead, "T2") for x in temp_times[d]]
            t = [None if v is None else round(v, 1) for v in t]
            temps.append(t if any(v is not None for v in t) else None)
            p = [value(x, lead, "PP") for x in rain_times[d]]
            rain.append(None if any(v is None for v in p) else round(sum(max(v, 0) for v in p), 1))
            # lluvia entre h y h+1
            q = [value(x + timedelta(hours=1), lead, "PP") for x in temp_times[d]]
            q = [None if v is None else round(max(v, 0), 1) for v in q]
            hourly.append(q if any(v is not None for v in q) else None)
        if any(temps):
            out[d.isoformat()] = {"t": temps, "r": rain, "p": hourly}
    if not out:
        errors.append("WRF SMN: no se pudo leer ningún archivo histórico")
    return out
