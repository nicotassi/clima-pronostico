# Clima Rosario

App web instalable con el pronóstico donde estés (ajustada para Rosario y alrededores): compara ECMWF AIFS, ECMWF IFS,
ICON, GFS y el WRF 4 km del SMN, pondera según cuánto acertó cada uno en el
aeropuerto de Rosario y muestra cuánta confianza tenerle. Uso personal.

## Cómo funciona

| Parte | Dónde |
|---|---|
| App (HTML, CSS y JavaScript, sin compilación) | `web/` |
| Procesamiento de datos (Python) | `pipeline/` |
| Historial de pronósticos y observaciones | `data/history/` |
| Automatización (cada hora) y publicación en GitHub Pages | `.github/workflows/actualizar.yml` |

Cada hora: medición actual, y el WRF si hay corrida nueva. Una vez por día
(después de las 10 h): observaciones, pronósticos pasados, pesos y ranking.

## Qué hace con los datos

- **Mezcla:** peso = 1 / error², con los últimos 60 días, por anticipación. Si en días no usados
  la mezcla no le gana a cada modelo, usa el mejor.
- **Próximas horas:** corrige la temperatura con la medición del aeropuerto; el efecto se apaga en unas 4 horas.
- **Chance de lluvia por hora:** regresión logística sobre lo que dicen los modelos, ajustada con
  180 días de reportes del aeropuerto.
- **Semáforo:** dispersión de los modelos ponderada por sus aciertos.
- **Ubicación:** la del teléfono (redondeada a ~1 km). A más de 40 km de Rosario no usa la medición
  local, el WRF ni los pesos.

## Fuentes

- [Open-Meteo](https://open-meteo.com/) (CC BY 4.0): pronósticos e historial (Previous Runs API).
- [SMN, WRF en AWS](https://registry.opendata.aws/smn-ar-wrf-dataset/) (CC BY 2.5 AR).
- Observaciones: SYNOP de la estación 87480 vía OGIMET; respaldo con datos abiertos
  del SMN y METAR (Iowa Environmental Mesonet, aviationweather.gov).

## Probar en una computadora

```
pip install -r requirements.txt
python -m unittest discover -s tests -t . && node --test tests/*.mjs
python -m pipeline.update            # --backfill reconstruye todo el historial
python -m http.server -d web 8000
```
