"""Lo que realmente pasó en Rosario Aero (SAAR, estación SMN 87480).

Temperatura: 1) partes SYNOP (vía Ogimet), 2) datos abiertos del SMN, 3) METAR.
Lluvia: milímetros del SYNOP. Si falta el dato y los METAR de todo el período
no informan lluvia, se toma como día seco. Si no, el día queda sin dato.
"""
import csv
import io
import re
from datetime import datetime, timedelta, timezone

from .common import ART, http_get, local_to_utc, log, now_utc

OGIMET = "https://www.ogimet.com/cgi-bin/getsynop"
SMN_HOURLY = "https://ssl.smn.gob.ar/dpd/descarga_opendata.php"
IEM = "https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py"
AWC = "https://aviationweather.gov/api/data/metar"
UTC = timezone.utc


def decode_rain(rrr):
    if not rrr.isdigit():
        return None
    v = int(rrr)
    if v == 990:
        return 0.0  # traza
    if v > 990:
        return round((v - 990) / 10, 1)
    return float(v)


def parse_synop(message):
    """Devuelve {temp, ir, rain: {horas_del_período: mm}} o None."""
    tokens = message.strip().rstrip("=").split()
    if "87480" not in tokens or "NIL" in tokens:
        return None
    i = tokens.index("87480")
    if len(tokens) < i + 3:
        return None
    ir = tokens[i + 1][0]
    rest = tokens[i + 3:]
    section, temp, rain = 1, None, {}
    hours_by_code = {"1": 6, "2": 12, "4": 24}
    for g in rest:
        if g in ("222", "333", "444", "555"):
            section = int(g[0])
            continue
        if len(g) != 5 or section not in (1, 3):
            continue
        if section == 1 and temp is None and g[0] == "1" and g[1] in "01" and g[2:].isdigit():
            temp = int(g[2:]) / 10 * (-1 if g[1] == "1" else 1)
        if g[0] == "6" and g[4] in hours_by_code:
            mm = decode_rain(g[1:4])
            if mm is not None:
                rain[hours_by_code[g[4]]] = mm
    return {"temp": temp, "ir": ir, "rain": rain}


def fetch_synop(start_utc, end_utc):
    r = http_get(OGIMET, {"block": "87480", "begin": start_utc.strftime("%Y%m%d%H00"),
                          "end": end_utc.strftime("%Y%m%d%H00")}, timeout=120)
    out = {}
    for line in r.text.splitlines():
        p = line.split(",", 6)
        if len(p) < 7 or p[0] != "87480":
            continue
        parsed = parse_synop(p[6])
        if parsed:
            out[datetime(int(p[1]), int(p[2]), int(p[3]), int(p[4]), tzinfo=UTC)] = parsed
    if not out:
        raise RuntimeError("Ogimet no devolvió partes SYNOP: " + r.text[:120])
    return out


def rain_24h(synop, end):
    """Lluvia de las 24 h que terminan en `end` (12 UTC = 9 h local). None si no se sabe."""
    rep = synop.get(end)
    if rep and 24 in rep["rain"]:
        return rep["rain"][24]
    total = 0.0
    for k in range(4):
        r = synop.get(end - timedelta(hours=6 * k))
        if r is None:
            return None
        if 6 in r["rain"]:
            total += r["rain"][6]
        elif r["ir"] != "3":  # 3 = "sin precipitación"
            return None
    return round(total, 1)


def fetch_smn_temps(day):
    """Temperaturas horarias de un día local desde datos abiertos del SMN."""
    r = http_get(SMN_HOURLY, {"file": f"observaciones/datohorario{day:%Y%m%d}.txt"})
    r.encoding = "latin-1"
    out = {}
    for line in r.text.splitlines():
        if "ROSARIO AERO" not in line:
            continue
        f = line.split()
        try:
            out[local_to_utc(day, int(f[1]))] = float(f[2])
        except (ValueError, IndexError):
            continue
    return out


RAIN_CODES = re.compile(r"(?<![A-Z])(?:\+|-|VC|RE)?(?:TS|SH|FZ)?(?:RA|DZ|SN|GR|GS|PL|SG)+(?![A-Z])")


def fetch_metar_history(start_utc, end_utc):
    """{datetime UTC: (temp, hubo_precipitación)} desde el archivo de Iowa State."""
    end = end_utc + timedelta(days=1)
    r = http_get(IEM, [("station", "SAAR"), ("data", "tmpc"), ("data", "metar"),
                       ("year1", start_utc.year), ("month1", start_utc.month), ("day1", start_utc.day),
                       ("year2", end.year), ("month2", end.month), ("day2", end.day),
                       ("tz", "Etc/UTC"), ("format", "onlycomma")], timeout=120)
    out = {}
    for row in csv.DictReader(io.StringIO(r.text)):
        t = datetime.strptime(row["valid"], "%Y-%m-%d %H:%M").replace(tzinfo=UTC)
        try:
            temp = float(row["tmpc"])
        except ValueError:
            temp = None
        body = (row.get("metar") or "").split(" RMK")[0]
        body = body.split("SAAR", 1)[-1]
        out[t] = (temp, bool(RAIN_CODES.search(body)))
    return out


def hourly_rain(metar, day):
    """Para cada hora local: 1 si algún reporte entre h y h+1 informó lluvia, 0 si no, None sin reportes."""
    out = []
    for h in range(24):
        a = local_to_utc(day, h)
        seen = [wet for t, (_, wet) in metar.items() if a < t <= a + timedelta(hours=1)]
        out.append(int(any(seen)) if seen else None)
    return out


def metar_window_dry(metar, end):
    """True si hay METAR casi todas las horas de la ventana y ninguno informa lluvia."""
    hours = 0
    for k in range(24):
        if (end - timedelta(hours=k)) in metar:
            hours += 1
    wet = any(w for t, (_, w) in metar.items() if end - timedelta(hours=24) < t <= end)
    return hours >= 22 and not wet


def observations(days, errors):
    """{fecha: {"t": [24], "ts": [fuentes], "rain": mm|None, "rs": fuente|None}}."""
    days = sorted(days)
    start = local_to_utc(days[0], -12)
    end = min(local_to_utc(days[-1], 37), now_utc().replace(minute=0, second=0, microsecond=0))
    synop, metar = {}, {}
    try:
        synop = fetch_synop(start, end)
    except Exception as e:
        errors.append(f"SYNOP (Ogimet): {e}")
    try:
        metar = fetch_metar_history(start, end)
    except Exception as e:
        errors.append(f"METAR (archivo Iowa State): {e}")

    out, smn_failures = {}, 0
    for d in days:
        temps, src = [None] * 24, set()
        for h in range(24):
            rep = synop.get(local_to_utc(d, h))
            if rep and rep["temp"] is not None:
                temps[h] = rep["temp"]
                src.add("synop")
        if sum(t is not None for t in temps) < 24 and smn_failures < 3:
            try:
                smn = fetch_smn_temps(d)
                for h in range(24):
                    v = smn.get(local_to_utc(d, h))
                    if temps[h] is None and v is not None:
                        temps[h] = v
                        src.add("smn")
            except Exception as e:
                smn_failures += 1
                errors.append(f"SMN datos horarios {d}: {e}")
        for h in range(24):
            m = metar.get(local_to_utc(d, h))
            if temps[h] is None and m and m[0] is not None:
                temps[h] = m[0]
                src.add("metar")

        rain, rs = None, None
        window_end = local_to_utc(d, 33)  # 9 h del día siguiente
        if window_end <= now_utc():
            rain = rain_24h(synop, window_end)
            if rain is not None:
                rs = "synop"
            elif metar and metar_window_dry(metar, window_end):
                rain, rs = 0.0, "metar"
        out[d.isoformat()] = {"t": temps, "ts": sorted(src), "rain": rain, "rs": rs, "w": hourly_rain(metar, d)}
    log(f"observaciones: {len(out)} días, {sum(v['rain'] is not None for v in out.values())} con lluvia conocida")
    return out


def current_conditions():
    """Último METAR de Rosario Aero, para mostrar "ahora"."""
    try:
        m = http_get(AWC, {"ids": "SAAR", "format": "json", "hours": 4}, timeout=30).json()
        m = max(m, key=lambda x: x["obsTime"])
        wdir = m.get("wdir")
        return {"time": datetime.fromtimestamp(m["obsTime"], ART).isoformat(),
                "temp": m.get("temp"), "wind_kmh": None if m.get("wspd") is None else round(m["wspd"] * 1.852),
                "wind_dir": wdir if isinstance(wdir, (int, float)) else None,
                "weather": m.get("wxString"), "raw": m.get("rawOb"), "source": "aviationweather.gov"}
    except Exception as first:
        now = now_utc()
        r = http_get(IEM, [("station", "SAAR"), ("data", "tmpc"), ("data", "sknt"), ("data", "drct"),
                           ("data", "metar"), ("hours", 4), ("tz", "Etc/UTC"), ("format", "onlycomma"),
                           ("year1", (now - timedelta(days=1)).year), ("month1", (now - timedelta(days=1)).month),
                           ("day1", (now - timedelta(days=1)).day), ("year2", (now + timedelta(days=1)).year),
                           ("month2", (now + timedelta(days=1)).month), ("day2", (now + timedelta(days=1)).day)])
        rows = [x for x in csv.DictReader(io.StringIO(r.text)) if x["tmpc"] not in ("M", "")]
        if not rows:
            raise first
        x = rows[-1]
        num = lambda s: None if s in ("M", "") else float(s)
        t = datetime.strptime(x["valid"], "%Y-%m-%d %H:%M").replace(tzinfo=UTC).astimezone(ART)
        kt = num(x["sknt"])
        return {"time": t.isoformat(), "temp": num(x["tmpc"]),
                "wind_kmh": None if kt is None else round(kt * 1.852), "wind_dir": num(x["drct"]),
                "weather": None, "raw": x["metar"], "source": "Iowa Environmental Mesonet"}
