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
      cc: h.cloud_cover?.[i], at: h.apparent_temperature?.[i],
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
  const rains = present(Object.values(pick('rain')));
  const storms = Object.values(pick('storm')).filter((x) => x != null);
  const hours = hoursOf(date).map((t) => hourAt(sources, skill, t, lead));
  const tmax = combine(tempE, pick('tmax')).value;
  // La sensación es la temperatura combinada más la diferencia que calculan los modelos
  const feels = present(hours.map((h) => h.feels));
  return {
    date, lead, stats, hours,
    tmax, tmin: combine(tempE, pick('tmin')).value, rain: combine(rainE, pick('rain')).value,
    feelsMax: feels.length >= 22 ? Math.max(...feels) : null,
    gust: mean(present(Object.values(pick('gust')))),
    wet: rains.filter((r) => r >= RAIN_MM).length, rainModels: rains.length,
    storm: storms.length > 0 && storms.filter(Boolean).length * 2 >= storms.length,
    windows: rainWindows(hours),
    confidence: confidence(stats, tempE, rainE),
  };
}

// Semáforo. Cada modelo cuenta según lo que acierta: uno flojo que se va lejos casi no pesa.
export function confidence(stats, tempEntry, rainEntry) {
  const values = (key) => byModel(stats, (s) => s[key]);
  const highs = present(Object.values(values('tmax')));
  const rains = present(Object.values(values('rain')));
  if (highs.length < 2) return { level: 'gris', reasons: ['hay un solo modelo, no se puede comparar'] };
  const blend = (entry) => entry && { ...entry, use: 'combinado' };
  // Dispersión ponderada de máximas y mínimas alrededor del pronóstico
  let spread = 0;
  for (const key of ['tmax', 'tmin']) {
    const v = values(key);
    const c = combine(blend(tempEntry), v);
    if (c.value == null) continue;
    const variance = Object.entries(c.weights).reduce((a, [m, w]) => a + w * (v[m] - c.value) ** 2, 0);
    spread = Math.max(spread, Math.sqrt(variance));
  }
  const temp = spread <= 1.5 ? 0 : spread <= 2.5 ? 1 : 2;
  const reasons = [temp === 0 ? 'Coinciden en la temperatura'
    : temp === 1 ? 'Difieren un poco en la temperatura' : 'No se ponen de acuerdo en la temperatura'];

  let rain = 0;
  if (rains.length >= 2) {
    const c = combine(blend(rainEntry), values('rain'));
    const share = Object.entries(c.weights).reduce((a, [m, w]) => a + (stats[m].rain >= RAIN_MM ? w : 0), 0);
    const top = Math.max(...rains);
    const range = `entre ${Math.min(...rains).toFixed(0)} y ${top.toFixed(0)} mm`;
    if (share <= 0.2) reasons.push('casi todos dicen que no llueve');
    else if (share >= 0.8) reasons.push(`casi todos prevén lluvia, ${range}`);
    else {
      rain = share >= 0.35 && share <= 0.65 && top >= 5 ? 2 : 1;
      reasons.push('no todos prevén lluvia');
    }
  }
  return { level: ['verde', 'amarillo', 'rojo'][Math.max(temp, rain)], reasons };
}

// Probabilidad de lluvia en la hora t. Mismo cálculo que pipeline/skill.py, que ajusta `coef`.
export function rainProbability(sources, coef, t) {
  if (!coef) return null;
  const exact = [], near = [], mm = [];
  const day = t.slice(0, 10);
  for (const hours of Object.values(sources)) {
    const p = rainFrom(hours, t);
    if (p == null) continue;
    const around = [-1, 0, 1].map((k) => addHours(t, k)).filter((x) => x.startsWith(day));
    exact.push(p >= 0.1 ? 1 : 0);
    near.push(around.some((x) => (rainFrom(hours, x) ?? 0) >= 0.1) ? 1 : 0);
    mm.push(p);
  }
  if (!mm.length) return null;
  const z = coef[0] + coef[1] * mean(exact) + coef[2] * mean(near) + coef[3] * Math.log1p(mean(mm));
  return 1 / (1 + Math.exp(-z));
}

function hourAt(sources, skill, t, lead) {
  const get = (f) => byModel(sources, (hours) => f(hours) ?? null);
  const temp = combine(skill?.temp?.[lead], get((h) => h[t]?.t));
  const rain = combine(skill?.rain?.[lead], get((h) => rainFrom(h, t)));
  const list = (key) => present(Object.values(sources).map((h) => h[t]?.[key]));
  const extra = {};
  for (const [m, hours] of Object.entries(sources)) {
    if (hours[t]?.at != null) extra[m] = hours[t].at - hours[t].t;
  }
  const delta = combine(skill?.temp?.[lead] && { ...skill.temp[lead], use: 'combinado' }, extra).value;
  // Con calibración la lluvia horaria se calcula con los modelos usados para ajustarla (WRF solo hasta mañana)
  const forProb = lead <= 1 ? sources : byModel(sources, (h, m) => (m === 'smn_wrf' ? {} : h));
  // viento: promedio simple; dirección: promedio de vectores
  let x = 0, y = 0;
  for (const d of list('wd')) { x += Math.sin(d * Math.PI / 180); y += Math.cos(d * Math.PI / 180); }
  const codes = list('code');
  return {
    t, temp: temp.value, rain: rain.value,
    feels: temp.value == null || delta == null ? null : temp.value + delta,
    prob: rainProbability(forProb, skill?.rain_hour?.[lead]?.coef, t),
    wind: mean(list('ws')),
    dir: list('wd').length ? (Math.atan2(x, y) * 180 / Math.PI + 360) % 360 : null,
    cloud: mean(list('cc')),
    storm: codes.filter((c) => c >= 95).length >= 2,
  };
}

export function hourly(sources, skill, start, n = 24) {
  const today = start.slice(0, 10);
  return Array.from({ length: n }, (_, k) => {
    const t = addHours(start, k);
    const lead = Math.round((Date.parse(t.slice(0, 10)) - Date.parse(today)) / 864e5);
    return hourAt(sources, skill, t, lead);
  });
}

// Corrige las próximas horas con lo que se está midiendo; el efecto se apaga en unas 4 horas.
export function nowcast(hours, obsTemp, obsTime) {
  const base = hours.find((h) => h.t === obsTime) ?? hours[0];
  if (obsTemp == null || base?.temp == null) return hours;
  const error = obsTemp - base.temp;
  return hours.map((h) => {
    const age = Math.max(0, (Date.parse(h.t + 'Z') - Date.parse(obsTime + 'Z')) / 3600e3);
    const fix = error * Math.exp(-age / 4);
    return { ...h, temp: h.temp == null ? null : h.temp + fix, feels: h.feels == null ? null : h.feels + fix };
  });
}

// Tramos seguidos en los que conviene contar con lluvia.
export function rainWindows(hours) {
  const out = [];
  let cur = null;
  for (const h of hours) {
    const wet = h.prob != null ? h.prob >= 0.3 : h.rain >= 0.5;
    if (!wet) { cur = null; continue; }
    if (!cur) { cur = { from: h.t, max: 0, mm: 0, storm: false }; out.push(cur); }
    cur.to = addHours(h.t, 1);
    cur.max = Math.max(cur.max, h.prob ?? 0);
    cur.mm += h.rain ?? 0;
    cur.storm ||= h.storm;
  }
  return out;
}

export const hh = (t) => Number(t.slice(11, 13));
export const windowText = (w) => `de ${hh(w.from)} a ${hh(w.to)} h`;

// Qué dibujo corresponde a una hora
export function sky(h) {
  const night = hh(h.t) < 6 || hh(h.t) >= 20;
  const wet = h.prob != null ? h.prob >= 0.4 : h.rain >= 0.5;
  if (wet) return h.storm ? 'tormenta' : 'lluvia';
  if (h.cloud > 70) return 'nublado';
  if (h.cloud > 30) return night ? 'parcial-noche' : 'parcial';
  return night ? 'luna' : 'sol';
}

export function daySky(day) {
  if (day.rain >= RAIN_MM && day.windows.length) return day.storm ? 'tormenta' : 'lluvia';
  const clouds = mean(present(day.hours.slice(8, 20).map((h) => h.cloud)));
  if (day.rain >= RAIN_MM || day.windows.length || clouds > 30) return clouds > 70 ? 'nublado' : 'parcial';
  return 'sol';
}

export const EMOJI = { sol: '☀️', luna: '🌙', parcial: '⛅', 'parcial-noche': '☁️', nublado: '☁️', lluvia: '🌧️', tormenta: '⛈️' };

export const cardinal = (deg) =>
  deg == null ? '' : ['norte', 'noreste', 'este', 'sudeste', 'sur', 'sudoeste', 'oeste', 'noroeste'][Math.round(deg / 45) % 8];

// La frase de arriba. `rest` son las horas que quedan de hoy.
export function headline(day, rest) {
  const x = day.tmax;
  if (x == null) return 'No hay datos suficientes para resumir el día.';
  const feel = x >= 35 ? 'muy caluroso' : x >= 30 ? 'caluroso' : x >= 24 ? 'cálido'
    : x >= 18 ? 'templado' : x >= 12 ? 'fresco' : 'frío';
  const windows = rainWindows(rest);
  const chance = Math.max(0, ...rest.map((h) => h.prob ?? 0));
  let rain = 'Sin lluvia a la vista';
  if (windows.length) {
    // los dos tramos con más chance, en orden horario
    const main = [...windows].sort((a, b) => b.max - a.max || b.mm - a.mm).slice(0, 2)
      .sort((a, b) => a.from.localeCompare(b.from));
    const what = main.some((w) => w.storm) || day.storm ? 'Tormentas probables' : 'Lluvia probable';
    rain = `${what} ${main.map(windowText).join(' y ')}`;
  } else if (chance >= 0.15) rain = 'Poca chance de lluvia';
  const wind = day.gust >= 55 ? ' y ventoso' : '';
  return `Día ${feel}${wind}. ${rain}.`;
}
