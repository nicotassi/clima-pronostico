"""Pronósticos pasados de Open-Meteo (Previous Runs API)."""
from datetime import timedelta

from .common import LAT, LON, MAX_LEAD, OPENMETEO_MODELS, TZ_NAME, daterange, http_get, log

URL = "https://previous-runs-api.open-meteo.com/v1/forecast"


def names(var):
    return [var] + [f"{var}_previous_day{n}" for n in range(1, MAX_LEAD + 1)]


def fetch_model(model, start, end):
    """{hora local "YYYY-MM-DDTHH:00": índice} y las series horarias."""
    r = http_get(URL, {"latitude": LAT, "longitude": LON, "timezone": TZ_NAME, "models": model,
                       "start_date": start.isoformat(), "end_date": end.isoformat(),
                       "hourly": ",".join(names("temperature_2m") + names("precipitation"))}, timeout=240)
    h = r.json()["hourly"]
    return {t: i for i, t in enumerate(h["time"])}, h


def day_values(index, hourly, d):
    """Temperaturas del día local y lluvia de 9 h a 9 h, para cada anticipación."""
    temps, rain, hours = [], [], []
    for lead in range(MAX_LEAD + 1):
        suffix = "" if lead == 0 else f"_previous_day{lead}"
        ts = hourly.get("temperature_2m" + suffix, [])
        ps = hourly.get("precipitation" + suffix, [])
        day_t = []
        for h in range(24):
            i = index.get(f"{d.isoformat()}T{h:02d}:00")
            day_t.append(ts[i] if i is not None and ts else None)
        temps.append(day_t if any(v is not None for v in day_t) else None)
        # lluvia caída entre h y h+1 (el valor de cada hora es el acumulado de la anterior)
        per_hour = []
        for h in range(24):
            next_day, next_h = (d + timedelta(days=1), 0) if h == 23 else (d, h + 1)
            i = index.get(f"{next_day.isoformat()}T{next_h:02d}:00")
            per_hour.append(ps[i] if i is not None and ps else None)
        hours.append(per_hour if any(v is not None for v in per_hour) else None)
        # precipitación = acumulado de la hora anterior: 10:00 de d a 09:00 de d+1
        window = [(d, h) for h in range(10, 24)] + [(d + timedelta(days=1), h) for h in range(10)]
        vals = []
        for day, h in window:
            i = index.get(f"{day.isoformat()}T{h:02d}:00")
            vals.append(ps[i] if i is not None and ps else None)
        rain.append(None if any(v is None for v in vals) else round(sum(vals), 1))
    return {"t": temps, "r": rain, "p": hours}


def history(days, errors):
    """{fecha: {modelo: {"t": [...], "r": [...]}}} para los días pedidos."""
    days = sorted(days)
    out = {d.isoformat(): {} for d in days}
    for model in OPENMETEO_MODELS:
        start = days[0]
        try:
            while start <= days[-1]:
                end = min(start + timedelta(days=89), days[-1])
                index, hourly = fetch_model(model, start, end + timedelta(days=1))
                for d in daterange(start, end):
                    if d.isoformat() in out:
                        out[d.isoformat()][model] = day_values(index, hourly, d)
                start = end + timedelta(days=1)
            log(f"Open-Meteo {model}: ok")
        except Exception as e:
            errors.append(f"Open-Meteo {model}: {e}")
    return out
