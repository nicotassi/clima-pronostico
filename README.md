# Clima Rosario

App web instalable con el pronóstico para Rosario: compara ECMWF AIFS, ECMWF IFS,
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

## Cómo se calculan los pesos

- Ventana: los últimos 60 días con datos. Con menos de 20, pesos iguales.
- Peso = 1 / error². Temperatura: error absoluto medio hora a hora.
  Lluvia: error cuadrático medio del acumulado de 9 a 9 h (el día pluviométrico oficial).
- Por separado para cada anticipación (mismo día a 6 días).
- Verificación: últimos 90 días, cada uno con pesos calculados solo con días anteriores.
  Si la mezcla no le gana a todos los modelos, se usa el que más acertó en la ventana.
  Como esa decisión se toma mirando la prueba, el error real del sistema puede ser
  algo mayor que el que muestra la tabla.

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
