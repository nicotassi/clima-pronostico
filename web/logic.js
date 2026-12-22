// Lógica pura (sin pantalla): combinación de modelos, semáforo y frase del día.

export const MODELS = {
  ecmwf_aifs025_single: { name: 'ECMWF AIFS', desc: 'Europeo, inteligencia artificial, ~28 km' },
  ecmwf_ifs: { name: 'ECMWF IFS', desc: 'Europeo, ~9 km' },
  icon_seamless: { name: 'ICON', desc: 'Alemán (DWD), ~11 km' },
  ncep_gfs_seamless: { name: 'GFS', desc: 'Estadounidense (NOAA), ~13 km' },
  smn_wrf: { name: 'WRF SMN', desc: 'Argentino, 4 km, hasta 72 h' },
};
export const RAIN_MM = 1;

const pad = (n) => String(n).padStart(2, '0');
const fmt = (n, d = 1) => n.toLocaleString('es-AR', { minimumFractionDigits: d, maximumFractionDigits: d });
// Las horas se manejan como texto en hora argentina (UTC-3 fijo), sin depender del reloj del teléfono.
export function artNow(ms = Date.now()) {
  return new Date(ms - 3 * 3600e3).toISOString().slice(0, 13) + ':00';
}
export function addHours(t, h) {
  return new Date(Date.parse(t + 'Z') + h * 3600e3).toISOString().slice(0, 16);
}
export const addDays = (date, n) => addHours(date + 'T00:00', 24 * n).slice(0, 10);
export const hoursOf = (date) => Array.from({ length: 24 }, (_, h) => `${date}T${pad(h)}:00`);

export function parseOpenMeteo(json) {
  const h = json.hourly;
  const hours = {};
  h.time.forEach((t, i) => {
    if (h.temperature_2m[i] == null) return;
    hours[t] = {
      t: h.temperature_2m[i], p: h.precipitation[i], ws: h.wind_speed_10m?.[i],
      wd: h.wind_direction_10m?.[i], g: h.wind_gusts_10m?.[i], code: h.weather_code?.[i],
      cc: h.cloud_cover?.[i],
    };
  });
  return hours;
}

const present = (xs) => xs.filter((x) => x != null && Number.isFinite(x));
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// La precipitación de cada modelo es la acumulada en la hora ANTERIOR: la que cae de t a t+1 está en t+1.
export const rainFrom = (hours, t) => hours[addHours(t, 1)]?.p ?? null;

export function dayStats(hours, date) {
  const ts = hoursOf(date);
  const temps = present(ts.map((t) => hours[t]?.t));
  const rains = present(ts.map((t) => rainFrom(hours, t)));
  const winds = present(ts.map((t) => hours[t]?.ws));
  const gusts = present(ts.map((t) => hours[t]?.g));
  const codes = present(ts.map((t) => hours[t]?.code));
  const full = temps.length >= 22;
  return {
    tmax: full ? Math.max(...temps) : null,
    tmin: full ? Math.min(...temps) : null,
    rain: rains.length >= 22 ? rains.reduce((a, b) => a + b, 0) : null,
    wind: winds.length >= 22 ? Math.max(...winds) : null,
    gust: gusts.length ? Math.max(...gusts) : null,
    storm: codes.length ? codes.some((c) => c >= 95) : null,
  };
}

// values: {modelo: número}. entry: lo calculado en skill.json para esa variable y anticipación.
export function combine(entry, values) {
  const avail = Object.keys(values).filter((m) => values[m] != null);
  if (!avail.length) return { value: null, weights: {}, mode: 'sin datos' };
  if (entry && entry.use !== 'combinado' && avail.includes(entry.use)) {
    return { value: values[entry.use], weights: { [entry.use]: 1 }, mode: 'mejor' };
  }
  let weights = {};
  let total = 0;
  for (const m of avail) {
    const w = entry?.weights?.[m];
    if (w > 0) { weights[m] = w; total += w; }
  }
  let mode = entry && !entry.equal ? 'combinado' : 'iguales';
  if (!total) {
    weights = Object.fromEntries(avail.map((m) => [m, 1]));
    total = avail.length;
    mode = 'iguales';
  }
  let value = 0;
  for (const m of Object.keys(weights)) {
    weights[m] /= total;
    value += weights[m] * values[m];
  }
  return { value, weights, mode };
}

const byModel = (obj, f) => Object.fromEntries(Object.entries(obj).map(([m, v]) => [m, f(v, m)]));

export function buildDay(sources, skill, date, lead) {
  const stats = byModel(sources, (hours) => dayStats(hours, date));
  const tempE = skill?.temp?.[lead];
  const rainE = skill?.rain?.[lead];
  const pick = (key) => byModel(stats, (s) => s[key]);
  const tmax = combine(tempE, pick('tmax'));
  const tmin = combine(tempE, pick('tmin'));
  const rain = combine(rainE, pick('rain'));
  const winds = present(Object.values(pick('wind')));
  const gusts = present(Object.values(pick('gust')));
  const storms = Object.values(pick('storm')).filter((x) => x != null);
  const rains = present(Object.values(pick('rain')));
  return {
    date, lead, stats,
    tmax: tmax.value, tmin: tmin.value, rain: rain.value,
    tempMode: tmax.mode, rainMode: rain.mode, tempWeights: tmax.weights, rainWeights: rain.weights,
    wind: mean(winds), gust: mean(gusts),
    wet: rains.filter((r) => r >= RAIN_MM).length, rainModels: rains.length,
    storm: storms.length > 0 && storms.filter(Boolean).length * 2 >= storms.length,
    confidence: confidence(stats),
  };
}

// Semáforo: cuánto se parecen los modelos entre sí.
export function confidence(stats) {
  const s = Object.values(stats);
  const highs = present(s.map((x) => x.tmax));
  const lows = present(s.map((x) => x.tmin));
  const rains = present(s.map((x) => x.rain));
  if (highs.length < 2) return { level: 'gris', reasons: ['hay un solo modelo disponible, no se puede comparar'] };
  const range = (xs) => Math.max(...xs) - Math.min(...xs);
  const spread = Math.max(range(highs), range(lows));
  let temp = spread <= 2 ? 0 : spread <= 4 ? 1 : 2;
  let rain = 0;
  if (rains.length >= 2) {
    const wet = rains.filter((r) => r >= RAIN_MM).length;
    const top = Math.max(...rains);
    const split = Math.min(wet, rains.length - wet);
    if (split >= 2 && top >= 5) rain = 2;
    else if (split >= 1) rain = 1;
    else if (wet === rains.length && range(rains) >= 10 && top >= 2.5 * Math.min(...rains)) rain = 1;
  }
  const level = ['verde', 'amarillo', 'rojo'][Math.max(temp, rain)];
  const reasons = [];
  reasons.push(temp === 0 ? `temperaturas parecidas (diferencia de ${fmt(spread)} °C)`
    : `difieren ${fmt(spread)} °C en la temperatura`);
  if (rains.length >= 2) {
    const wet = rains.filter((r) => r >= RAIN_MM).length;
    if (wet === 0) reasons.push('ninguno prevé lluvia importante');
    else if (wet === rains.length) {
      reasons.push(`todos prevén lluvia, entre ${Math.min(...rains).toFixed(0)} y ${Math.max(...rains).toFixed(0)} mm`);
    } else reasons.push(`${wet} de ${rains.length} prevén lluvia y el resto no`);
  }
  return { level, reasons };
}

export function hourly(sources, skill, start, n = 24) {
  const today = start.slice(0, 10);
  return Array.from({ length: n }, (_, k) => {
    const t = addHours(start, k);
    const lead = Math.round((Date.parse(t.slice(0, 10)) - Date.parse(today)) / 864e5);
    const get = (f) => byModel(sources, (hours) => f(hours) ?? null);
    const temp = combine(skill?.temp?.[lead], get((h) => h[t]?.t));
    const rain = combine(skill?.rain?.[lead], get((h) => rainFrom(h, t)));
    const list = (key) => present(Object.values(sources).map((h) => h[t]?.[key]));
    // viento: promedio simple; dirección: promedio de vectores
    let x = 0, y = 0;
    for (const d of list('wd')) { x += Math.sin(d * Math.PI / 180); y += Math.cos(d * Math.PI / 180); }
    const codes = list('code');
    return {
      t, temp: temp.value, rain: rain.value, wind: mean(list('ws')),
      dir: list('wd').length ? (Math.atan2(x, y) * 180 / Math.PI + 360) % 360 : null,
      cloud: mean(list('cc')),
      storm: codes.filter((c) => c >= 95).length >= 2,
    };
  });
}

export function icon(h) {
  const hour = Number(h.t.slice(11, 13));
  const night = hour < 6 || hour >= 20;
  // Promediar modelos deja restos de décimas en muchas horas: recién desde 0,5 mm se dibuja lluvia.
  if (h.storm && h.rain >= 0.5) return '⛈️';
  if (h.rain >= 0.5) return '🌧️';
  if (h.cloud > 70) return '☁️';
  if (h.cloud > 30) return night ? '☁️' : '⛅';
  return night ? '🌙' : '☀️';
}

export function dayIcon(day) {
  if (day.rain >= RAIN_MM) return day.storm ? '⛈️' : '🌧️';
  if (day.wet > 0) return '🌦️';
  return '☀️';
}

export const cardinal = (deg) =>
  deg == null ? '' : ['norte', 'noreste', 'este', 'sudeste', 'sur', 'sudoeste', 'oeste', 'noroeste'][Math.round(deg / 45) % 8];

const periodName = (h) => (h < 6 ? 'de madrugada' : h < 12 ? 'a la mañana' : h < 19 ? 'a la tarde' : 'a la noche');

// La frase de arriba. `rest` son las horas que quedan de hoy, ya combinadas.
export function headline(day, rest) {
  const x = day.tmax;
  if (x == null) return 'No hay datos suficientes para resumir el día.';
  const feel = x >= 35 ? 'muy caluroso' : x >= 30 ? 'caluroso' : x >= 24 ? 'cálido'
    : x >= 18 ? 'templado' : x >= 12 ? 'fresco' : 'frío';
  const total = rest.reduce((a, h) => a + (h.rain || 0), 0);
  const share = day.rainModels ? day.wet / day.rainModels : 0;
  let rain = 'sin lluvia a la vista';
  if (total >= 0.5 || share >= 0.6) {
    const peak = rest.reduce((a, b) => ((b.rain || 0) > (a.rain || 0) ? b : a), rest[0]);
    const when = peak && peak.rain >= 0.2 ? ' ' + periodName(Number(peak.t.slice(11, 13))) : '';
    const what = day.storm ? 'tormentas' : 'lluvia';
    if (total < 0.5 && share >= 0.6) rain = `la ${what === 'lluvia' ? 'lluvia' : 'tormenta'} ya habría pasado en su mayor parte`;
    else if (share >= 0.6) rain = `con ${what} probable${day.storm ? 's' : ''}${when}`;
    else rain = `puede llover${when}`;
  } else if (share > 0) rain = 'con poca chance de lluvia';
  const wind = day.wind >= 30 || day.gust >= 55 ? ' y ventoso' : '';
  return `Día ${feel}${wind}, ${rain}.`;
}
