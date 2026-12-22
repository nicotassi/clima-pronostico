"""Ranking, pesos y verificación fuera de muestra del pronóstico combinado.

Peso de cada modelo = 1 / error², con error medido en los últimos días:
  temperatura: error absoluto medio de las temperaturas horarias (°C)
  lluvia: error cuadrático medio del acumulado de 9 a 9 h (mm)

La verificación es "hacia adelante": para cada día de prueba los pesos se
calculan solo con días que ya habían terminado al momento de hacer ese
pronóstico, y se compara el combinado contra cada modelo en esos mismos días.
"""
from datetime import date, timedelta
from math import log1p, sqrt

import numpy as np

from .common import MAX_LEAD, OPENMETEO_MODELS, WRF, WRF_MAX_LEAD

WINDOW = 60  # días usados para calcular pesos
TEST_DAYS = 90  # días máximos de prueba
MIN_DAYS = 20
ALL_MODELS = OPENMETEO_MODELS + [WRF]
RAIN_MM = 1.0  # umbral para decir "llovió"


def mean(xs):
    return sum(xs) / len(xs) if xs else None


def models_for(lead):
    return [m for m in ALL_MODELS if m != WRF or lead <= WRF_MAX_LEAD]


def pick(day, model, var, lead):
    try:
        return day["m"][model][var][lead]
    except (KeyError, IndexError, TypeError):
        return None


def samples(history, var, lead):
    """Lista de (fecha, observado, {modelo: pronóstico}) y los modelos comparables."""
    key = "t" if var == "temp" else "r"
    rows = []
    for d in sorted(history):
        day = history[d]
        obs = day.get("obs") or {}
        truth = obs.get("t") if var == "temp" else obs.get("rain")
        if truth is None or (var == "temp" and sum(v is not None for v in truth) < 20):
            continue
        fc = {}
        for m in models_for(lead):
            v = pick(day, m, key, lead)
            if v is None:
                continue
            if var == "temp" and sum(a is not None and b is not None for a, b in zip(truth, v)) < 20:
                continue
            fc[m] = v
        rows.append((date.fromisoformat(d), truth, fc))
    recent = rows[-TEST_DAYS:]
    models = [m for m in models_for(lead)
              if recent and sum(m in fc for _, _, fc in recent) >= 0.7 * len(recent)]
    common = [(d, t, {m: fc[m] for m in models}) for d, t, fc in rows
              if models and all(m in fc for m in models)]
    return common, models


def day_error(var, truth, forecast):
    """Temperatura: MAE horario del día. Lluvia: error al cuadrado."""
    if var == "temp":
        return mean([abs(f - o) for o, f in zip(truth, forecast) if o is not None and f is not None])
    return (forecast - truth) ** 2


def aggregate(var, errors):
    m = mean(errors)
    return m if var == "temp" else sqrt(m)


def weights_from(var, rows, models):
    inv = {m: 1 / max(aggregate(var, [day_error(var, t, fc[m]) for _, t, fc in rows]), 0.1) ** 2
           for m in models}
    total = sum(inv.values())
    return {m: v / total for m, v in inv.items()}


def combine(var, forecasts, weights):
    if var == "rain":
        return sum(forecasts[m] * w for m, w in weights.items())
    out = []
    for h in range(24):
        have = [(forecasts[m][h], w) for m, w in weights.items() if forecasts[m][h] is not None]
        total = sum(w for _, w in have)
        out.append(sum(v * w for v, w in have) / total if total else None)
    return out


def holdout(var, rows, models, lead):
    errs = {m: [] for m in models + ["combinado"]}
    tested = []
    for d, truth, fc in rows[-TEST_DAYS:]:
        limit = d - timedelta(days=lead + 1)
        train = [r for r in rows if r[0] <= limit][-WINDOW:]
        if len(train) < MIN_DAYS:
            continue
        combined = combine(var, fc, weights_from(var, train, models))
        errs["combinado"].append(day_error(var, truth, combined))
        for m in models:
            errs[m].append(day_error(var, truth, fc[m]))
        tested.append((d, truth))
    if len(tested) < MIN_DAYS:
        return {"n": len(tested), "wins": None}
    result = {m: round(aggregate(var, e), 3) for m, e in errs.items()}
    combined = result.pop("combinado")
    out = {"n": len(tested), "from": tested[0][0].isoformat(), "to": tested[-1][0].isoformat(),
           "combined": combined, "models": result, "wins": combined < min(result.values())}
    if var == "rain":
        out["rainy_days"] = sum(t >= RAIN_MM for _, t in tested)
    return out


def ranking(var, rows, models):
    out = []
    for m in models:
        entry = {"model": m, "n": len(rows),
                 "error": round(aggregate(var, [day_error(var, t, fc[m]) for _, t, fc in rows]), 2)}
        if var == "temp":
            for name, f in (("tmax", max), ("tmin", min)):
                diffs = []
                for _, truth, fc in rows:
                    pairs = [(o, p) for o, p in zip(truth, fc[m]) if o is not None and p is not None]
                    diffs.append(abs(f(p for _, p in pairs) - f(o for o, _ in pairs)))
                entry[name] = round(mean(diffs), 2)
        else:
            entry["hit"] = round(100 * mean([(fc[m] >= RAIN_MM) == (t >= RAIN_MM) for _, t, fc in rows]))
        out.append(entry)
    return sorted(out, key=lambda e: e["error"])


def evaluate(history, var, lead):
    rows, models = samples(history, var, lead)
    train = rows[-WINDOW:]
    if not models:
        return {"n": 0, "equal": True, "use": "combinado", "weights": {}, "ranking": [],
                "holdout": {"n": 0, "wins": None}}
    out = {"n": len(train), "ranking": ranking(var, train, models) if train else []}
    if train:
        out["from"], out["to"] = train[0][0].isoformat(), train[-1][0].isoformat()
    if var == "rain":
        out["rainy_days"] = sum(t >= RAIN_MM for _, t, _ in train)
    check = holdout(var, rows, models, lead)
    out["holdout"] = check
    if len(train) < MIN_DAYS:
        out.update(equal=True, use="combinado", weights={m: round(1 / len(models), 4) for m in models})
        return out
    out["equal"] = False
    out["weights"] = {m: round(w, 4) for m, w in weights_from(var, train, models).items()}
    # Si el combinado no le ganó a todos en días no usados, se usa el mejor modelo
    out["use"] = out["ranking"][0]["model"] if check["wins"] is False else "combinado"
    return out


# Probabilidad de lluvia en una hora dada: regresión logística sobre tres datos
# de los modelos, ajustada contra los reportes del aeropuerto.
RAIN_HOUR_MM = 0.1
CALIBRATION_DAYS = 180


def rain_features(series, h):
    """series = lluvia horaria de cada modelo. Mismo cálculo que hace la app (logic.js)."""
    exact, near, mm = [], [], []
    for p in series:
        if p[h] is None:
            continue
        exact.append(p[h] >= RAIN_HOUR_MM)
        near.append(max(v or 0 for v in p[max(h - 1, 0):h + 2]) >= RAIN_HOUR_MM)
        mm.append(p[h])
    if not mm:
        return None
    return [1.0, mean(exact), mean(near), log1p(mean(mm))]


def fit_logistic(rows, truth, ridge=1.0):
    x, y = np.array(rows, float), np.array(truth, float)
    penalty = np.diag([0.0] + [ridge] * (x.shape[1] - 1))
    w = np.zeros(x.shape[1])
    for _ in range(30):
        p = 1 / (1 + np.exp(-x @ w))
        hessian = (x * (p * (1 - p))[:, None]).T @ x + penalty + 1e-9 * np.eye(len(w))
        w -= np.linalg.solve(hessian, x.T @ (p - y) + penalty @ w)
    return w


def rain_probability(history, lead):
    rows, truth, days = [], [], 0
    for d in sorted(history)[-CALIBRATION_DAYS:]:
        wet = (history[d].get("obs") or {}).get("w")
        series = [s for m in models_for(lead) if (s := pick(history[d], m, "p", lead))]
        if not wet or not series:
            continue
        days += 1
        for h in range(24):
            f = rain_features(series, h) if wet[h] is not None else None
            if f:
                rows.append(f)
                truth.append(wet[h])
    if days < MIN_DAYS or sum(truth) < 30:
        return None
    return {"coef": [round(float(v), 4) for v in fit_logistic(rows, truth)], "days": days}


def build(history, generated):
    obs_days = [d for d, v in history.items() if v.get("obs")]
    rain = [history[d]["obs"] for d in obs_days if history[d]["obs"].get("rain") is not None]
    temps = [history[d]["obs"] for d in obs_days
             if sum(v is not None for v in history[d]["obs"]["t"]) >= 20]
    return {
        "generated": generated,
        "window_days": WINDOW, "min_days": MIN_DAYS, "test_days": TEST_DAYS,
        "obs": {
            "temp_days": len(temps), "rain_days": len(rain),
            "rain_from_metar": sum(o["rs"] == "metar" for o in rain),
            "temp_with_fallback": sum(o["ts"] != ["synop"] for o in temps),
            "first": min(obs_days) if obs_days else None, "last": max(obs_days) if obs_days else None,
        },
        "temp": {str(n): evaluate(history, "temp", n) for n in range(MAX_LEAD + 1)},
        "rain": {str(n): evaluate(history, "rain", n) for n in range(MAX_LEAD + 1)},
        "rain_hour": {str(n): rain_probability(history, n) for n in range(MAX_LEAD + 1)},
    }
