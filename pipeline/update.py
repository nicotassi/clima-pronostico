"""Punto de entrada que corre GitHub Actions cada hora. Es idempotente.

  python -m pipeline.update              # actualización normal
  python -m pipeline.update --force      # recalcula historial y pesos ahora
  python -m pipeline.update --backfill   # reconstruye el historial desde cero
"""
import argparse
import sys
from datetime import date, datetime, timedelta

from . import obs, openmeteo, skill, wrf
from .common import (ART, WEB_DATA, WRF, daterange, load_history, log, now_utc, read_json,
                     save_history, write_json)

HISTORY_DAYS = 200
WRF_HISTORY_DAYS = 160
REFRESH_DAYS = 12  # se vuelven a pedir los últimos días para tapar huecos


def update_history(history, today, errors, backfill, workers):
    last = today - timedelta(days=1)
    n = HISTORY_DAYS if backfill or not history else REFRESH_DAYS
    if history and not backfill:  # si el proceso estuvo parado, cubrir el hueco
        gap = (last - date.fromisoformat(max(history))).days
        n = min(max(n, gap + REFRESH_DAYS), HISTORY_DAYS)
    days = list(daterange(last - timedelta(days=n - 1), last))

    for d, value in obs.observations(days, errors).items():
        old = history.setdefault(d, {}).get("obs")
        if old:  # nunca reemplazar un dato que ya teníamos por un hueco
            value["t"] = [v if v is not None else o for v, o in zip(value["t"], old["t"])]
            value["ts"] = sorted(set(value["ts"]) | set(old["ts"]))
            if value["rain"] is None or (old["rs"] == "synop" and value["rs"] != "synop"):
                value["rain"], value["rs"] = old["rain"], old["rs"]
            if "w" in old:
                value["w"] = [v if v is not None else o for v, o in zip(value["w"], old["w"])]
        history[d]["obs"] = value

    for d, models in openmeteo.history(days, errors).items():
        history.setdefault(d, {}).setdefault("m", {}).update(models)

    wrf_days = WRF_HISTORY_DAYS if backfill else REFRESH_DAYS
    missing = []
    for d in days[-wrf_days:]:
        have = history.get(d.isoformat(), {}).get("m", {}).get(WRF)
        if not have or any(r is None for r in have["r"]) or any(t is None or None in t for t in have["t"]):
            missing.append(d)
    if missing:
        try:
            for d, value in wrf.history(missing, errors, workers).items():
                history[d].setdefault("m", {})[WRF] = value
        except Exception as e:
            errors.append(f"WRF SMN (historial): {e}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--backfill", action="store_true")
    ap.add_argument("--workers", type=int, default=8)
    args = ap.parse_args()
    errors = []
    now = now_utc()
    today = now.astimezone(ART).date()

    try:
        write_json(WEB_DATA / "obs.json", obs.current_conditions())
    except Exception as e:
        errors.append(f"Observación actual: {e}")

    try:
        result = wrf.forecast(read_json(WEB_DATA / "wrf.json"), args.workers)
        if result:
            write_json(WEB_DATA / "wrf.json", result)
            log("WRF: nuevo ciclo", result["cycle"])
        else:
            log("WRF: sin ciclo nuevo")
    except Exception as e:
        errors.append(f"WRF SMN: {e}")

    current = read_json(WEB_DATA / "skill.json")
    generated_today = current and current.get("date") == today.isoformat()
    # A las 13 UTC ya está el parte de lluvia de las 9 h local. Si algo falló,
    # se reintenta recién a las 4 horas para no insistirle a las fuentes.
    due = (now.hour >= 13 and not generated_today
           and now - datetime.fromisoformat((current or {}).get("generated", "2000-01-01T00:00:00+00:00"))
           > timedelta(hours=4))
    if args.force or args.backfill or not current or due:
        try:
            history = load_history()
            update_history(history, today, errors, args.backfill, args.workers)
            save_history(history)
            result = skill.build(history, now.isoformat(timespec="seconds"))
            # Si algo falló, no se marca el día como hecho: se reintenta en la próxima corrida
            result["date"] = None if errors else today.isoformat()
            write_json(WEB_DATA / "skill.json", result)
            log("pesos y ranking actualizados")
        except Exception as e:
            errors.append(f"Historial y pesos: {e}")

    write_json(WEB_DATA / "status.json", {"run": now.isoformat(timespec="seconds"), "errors": errors})
    for e in errors:
        log("::warning::" + e)
    return 0


if __name__ == "__main__":
    sys.exit(main())
