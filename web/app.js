import {
  MODELS, artNow, addDays, addHours, parseOpenMeteo, buildDay, hourly, nowcast, rainWindows,
  headline, sky, daySky, cardinal, windowText, hh, EMOJI,
} from './logic.js';
import { art } from './art.js';

const AIRPORT = { lat: -32.9036, lon: -60.785 };
const DEFAULT_PLACE = { lat: -32.9, lon: -60.91, name: 'Roldán' };
const NEAR_KM = 40; // hasta acá valen la medición del aeropuerto, el WRF y los pesos
const OM_MODELS = ['ecmwf_aifs025_single', 'ecmwf_ifs', 'icon_seamless', 'ncep_gfs_seamless'];
const omUrl = (p, m) => `https://api.open-meteo.com/v1/forecast?latitude=${p.lat}&longitude=${p.lon}`
  + '&timezone=America%2FArgentina%2FBuenos_Aires&forecast_days=8&daily=sunrise,sunset&hourly=temperature_2m,apparent_temperature,'
  + `precipitation,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,cloud_cover&models=${m}`;
const LINKS = { radar: 'https://www.smn.gob.ar/radar', alertas: 'https://www.smn.gob.ar/alertas' };
const CACHE_KEY = 'clima-ultimo';
const LEVEL = { verde: 'Confianza alta', amarillo: 'Confianza media', rojo: 'Confianza baja', gris: 'Sin comparación' };
const SKY = { sol: 'despejado', luna: 'despejado', parcial: 'algo nublado', 'parcial-noche': 'algo nublado', nublado: 'nublado', lluvia: 'lluvia', tormenta: 'tormenta' };

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = (v, d = 0) => (v == null ? '–' : v.toLocaleString('es-AR', { minimumFractionDigits: d, maximumFractionDigits: d }));
const deg = (v) => (v == null ? '–' : num(Math.round(v) || 0) + '°');
const mm = (v) => (v == null ? '–' : (v < 0.05 ? '0' : num(v, v < 10 ? 1 : 0)) + ' mm');
const pct = (p) => (p == null ? '' : p < 0.1 ? '' : Math.round(p * 20) * 5 + '%');
const when = (iso) => new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires', weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).format(new Date(iso));
const clock = (iso) => new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
const dayName = (date, i) => (i === 0 ? 'Hoy' : i === 1 ? 'Mañana'
  : new Intl.DateTimeFormat('es-AR', { weekday: 'long', timeZone: 'UTC' }).format(new Date(date + 'T12:00Z')));
// "2026-12-22T05:58" (hora argentina) → "5:58"
const sunTimes = (date) => (data.sun?.[date] ?? []).map((t) => (t ? `${hh(t)}:${t.slice(14, 16)}` : '–'));
const badge = (level) => `<span class="badge ${level}"><i></i>${LEVEL[level]}</span>`;

let data = null;   // {fetchedAt, place, models, wrf, skill, obs, status, failed}
let notice = null; // problema de conexión o de ubicación
let locationNote = null;
let loading = false;

function km(a, b) {
  const rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  return Math.hypot(x, (b.lat - a.lat) * rad) * 6371;
}

async function getJSON(url, ms = 25000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), cache: 'no-cache' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
function readCache() {
  try { const d = JSON.parse(localStorage.getItem(CACHE_KEY)); return d?.place ? d : null; } catch { return null; }
}

// Ubicación del teléfono, redondeada a ~1 km. Sin permiso se usa la última conocida o Roldán.
async function locate(last) {
  locationNote = null;
  try {
    const pos = await new Promise((ok, fail) => navigator.geolocation.getCurrentPosition(ok, fail, { timeout: 15000, maximumAge: 30e3 }));
    const p = { lat: Math.round(pos.coords.latitude * 100) / 100, lon: Math.round(pos.coords.longitude * 100) / 100 };
    if (last && last.lat === p.lat && last.lon === p.lon && last.name !== 'Tu ubicación') return { ...last, auto: true };
    try {
      const g = await getJSON(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${p.lat}&longitude=${p.lon}&localityLanguage=es`, 6000);
      return { ...p, name: g.locality || g.city || g.principalSubdivision || 'Tu ubicación', auto: true };
    } catch { return { ...p, name: 'Tu ubicación', auto: true }; }
  } catch (error) {
    const p = last ?? DEFAULT_PLACE;
    const why = error?.code === 1 ? 'La app no tiene permiso de ubicación. Activalo en Chrome: ⋮ → Configuración → Configuración de sitios → Ubicación.'
      : 'Revisá que la ubicación del equipo esté encendida y tocá ↻.';
    locationNote = `No pude saber dónde estás: muestro ${p.name}. ${why}`;
    return { ...p, auto: false };
  }
}

async function load() {
  if (loading) return;
  loading = true;
  $('#refresh').classList.add('spin');
  try {
    const old = readCache();
    const place = await locate(old?.place);
    const near = km(place, AIRPORT) <= NEAR_KM;
    let sun = null; // salida y puesta del sol por fecha; no depende del modelo
    const results = await Promise.allSettled([
      ...OM_MODELS.map((m) => getJSON(omUrl(place, m)).then((json) => {
        const h = parseOpenMeteo(json);
        const d = json.daily;
        if (d?.sunrise && d?.sunset) sun ??= Object.fromEntries(d.time.map((t, i) => [t, [d.sunrise[i], d.sunset[i]]]));
        if (!Object.keys(h).length) throw new Error('respuesta vacía');
        return h;
      })),
      getJSON('data/wrf.json'), getJSON('data/skill.json'), getJSON('data/obs.json'), getJSON('data/status.json'),
    ]);
    const val = (i) => (results[i].status === 'fulfilled' ? results[i].value : null);
    const models = {}, failed = [];
    OM_MODELS.forEach((m, i) => { if (val(i)) models[m] = val(i); else failed.push(MODELS[m].name); });
    if (!Object.keys(models).length) {
      // Sin ningún modelo en vivo no se mezcla nada: se muestra el último guardado completo.
      notice = navigator.onLine ? 'No se pudo consultar Open-Meteo.' : 'Sin conexión.';
      data = data ?? old;
    } else {
      notice = null;
      const [wrf, skill, obs, status] = [4, 5, 6, 7].map(val);
      data = { fetchedAt: new Date().toISOString(), place, sun, models, failed, wrf, skill: skill ?? old?.skill, obs, status };
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(data)); } catch { /* sin espacio */ }
    }
  } finally {
    loading = false;
    $('#refresh').classList.remove('spin');
    render();
  }
}

// Todo lo que depende de dónde estás
function context() {
  const near = km(data.place, AIRPORT) <= NEAR_KM;
  const sources = { ...data.models };
  const w = data.wrf;
  if (near && w?.hours && Date.now() - Date.parse(w.cycle) < 30 * 3600e3) sources.smn_wrf = w.hours;
  // Lejos de Rosario los pesos no valen (pesos iguales); la calibración de lluvia se usa igual, como aproximación
  const skill = near ? data.skill : { rain_hour: data.skill?.rain_hour };
  const o = near ? data.obs : null;
  const obs = o?.temp != null && Date.now() - Date.parse(o.time) < 2 * 3600e3 ? o : null;
  return { near, sources, skill, obs };
}

function next24(c) {
  let hours = hourly(c.sources, c.skill, artNow(), 24);
  if (c.obs) hours = nowcast(hours, c.obs.temp, artNow(Date.parse(c.obs.time)));
  return hours;
}

function notices(c) {
  const list = [];
  if (notice && data) list.push(`${notice} Estás viendo el pronóstico de las ${when(data.fetchedAt)}.`);
  if (locationNote) list.push(locationNote);
  if (data && !notice) {
    if (data.failed.length) list.push(`No respondió ${data.failed.join(', ')}. Se usa el resto.`);
    if (!c.near) list.push('Estás lejos de Rosario: no hay medición local ni WRF, y los modelos pesan igual.');
    else if (!c.sources.smn_wrf) list.push('El WRF del SMN no está disponible por ahora.');
    if (c.near && !data.skill) list.push('Todavía no hay historial: los modelos pesan igual.');
    else if (c.near && Date.now() - Date.parse(data.skill.generated) > 72 * 3600e3) list.push(`El ajuste de los modelos no se actualiza desde el ${when(data.skill.generated)}.`);
  }
  $('#notices').innerHTML = list.map((t) => `<p class="notice">${esc(t)}</p>`).join('');
}

const links = () => `<div class="links">
  <a href="${LINKS.radar}" target="_blank" rel="noopener"><span>📡</span>Radar SMN</a>
  <a href="${LINKS.alertas}" target="_blank" rel="noopener"><span>⚠️</span>Alertas SMN</a></div>`;

function rainCard(hours) {
  const windows = rainWindows(hours);
  const today = artNow().slice(0, 10);
  const items = windows.map((w) => `<li><span class="emoji">${w.storm ? '⛈️' : '🌧️'}</span>
    <div><b>${w.from.startsWith(today) ? '' : 'Mañana '}${windowText(w)}</b>
    <small>${w.max ? `hasta ${pct(w.max)} de chance · ` : ''}${mm(w.mm)}</small></div></li>`).join('');
  return `<section class="card"><h2>Lluvia en las próximas 24 h</h2>
    ${windows.length ? `<ul class="windows">${items}</ul>` : '<p class="muted">No se espera lluvia.</p>'}</section>`;
}

const views = {
  hoy(c) {
    const now = artNow(), today = now.slice(0, 10);
    const day = buildDay(c.sources, c.skill, today, 0);
    const hours = next24(c);
    const h = hours[0];
    const rest = hours.filter((x) => x.t.startsWith(today));
    const o = c.obs;
    const temp = o ? o.temp : h.temp;
    const feels = temp == null || h.feels == null ? null : temp + (h.feels - h.temp);
    const raining = o && /RA|DZ/.test(o.weather ?? '') ? (o.weather.includes('TS') ? 'tormenta' : 'lluvia') : null;
    const kind = raining ?? sky(h);
    const wind = o?.wind_kmh ?? h.wind;
    const dir = o?.wind_kmh != null ? o.wind_dir : h.dir;
    const max = day.tmax == null || !o ? day.tmax : Math.max(day.tmax, o.temp);
    const min = day.tmin == null || !o ? day.tmin : Math.min(day.tmin, o.temp);
    const strip = hours.map((x, i) => `<li><small>${i === 0 ? 'Ahora' : hh(x.t) + ' h'}</small><span class="emoji">${EMOJI[sky(x)]}</span>
      <b>${deg(i === 0 ? temp : x.temp)}</b><small class="drop-pct">${pct(x.prob)}</small></li>`).join('');
    const [rise, set] = sunTimes(today);
    return `
      <section class="hero">
        <div class="hero-top">
          <div><p class="big">${deg(temp)}</p><p class="feels">Sensación <b>${deg(feels)}</b></p></div>
          ${art(kind, SKY[kind])}
        </div>
        <p class="headline">${raining ? 'Está lloviendo. ' : ''}${esc(headline(day, rest))}</p>
        <p class="fine">${o ? `Medido en el aeropuerto a las ${clock(o.time)}` : 'Estimado por los modelos'}</p>
      </section>
      <section class="card flush"><ul class="strip">${strip}</ul></section>
      ${rainCard(hours)}
      <div class="tiles">
        <div class="tile"><small>Máxima · mínima</small><b>${deg(max)} <em>${deg(min)}</em></b></div>
        <div class="tile"><small>Lluvia hoy</small><b>${mm(day.rain)}</b></div>
        <div class="tile"><small>Viento ${dir != null && wind >= 2 ? 'del ' + cardinal(dir) : ''}</small><b>${num(wind == null ? null : Math.round(wind))} <em>km/h</em></b></div>
        <div class="tile"><small>Ráfagas hoy</small><b>${num(day.gust == null ? null : Math.round(day.gust))} <em>km/h</em></b></div>
        ${rise ? `<div class="tile"><small>🌅 Amanece</small><b>${rise}</b></div>
        <div class="tile"><small>🌇 Atardece</small><b>${set}</b></div>` : ''}
      </div>
      <section class="card">${badge(day.confidence.level)}<p class="muted">${esc(day.confidence.reasons.join(' y '))}.</p></section>
      ${links()}`;
  },

  horas(c) {
    const hours = next24(c);
    const today = artNow().slice(0, 10);
    const rows = hours.map((h, i) => `${i === 0 || hh(h.t) === 0 ? `<li class="sep">${h.t.startsWith(today) ? 'Hoy' : 'Mañana'}</li>` : ''}
      <li><span class="time">${hh(h.t)} h</span><span class="emoji">${EMOJI[sky(h)]}</span>
        <span class="t"><b>${deg(h.temp)}</b><small>ST ${deg(h.feels)}</small></span>
        <span class="r">${pct(h.prob) ? `<b>${pct(h.prob)}</b>` : ''}<small>${h.rain >= 0.1 && (h.prob == null || h.prob >= 0.3) ? mm(h.rain) : ''}</small></span>
        <span class="w">${num(h.wind == null ? null : Math.round(h.wind))} km/h<small>${h.dir == null ? '' : cardinal(h.dir)}</small></span></li>`).join('');
    return `
      <section class="card"><h2>Temperatura</h2><p class="legend"><i class="l-temp"></i>Temperatura <i class="l-feels"></i>Sensación</p>
        <div class="chart" data-chart="temp"></div><p class="tip muted">Tocá el gráfico.</p></section>
      <section class="card"><h2>Chance de lluvia</h2><div class="chart" data-chart="prob"></div><p class="tip muted"></p></section>
      <section class="card flush"><ul class="hours">${rows}</ul></section>`;
  },

  dias(c) {
    const today = artNow().slice(0, 10);
    const days = Array.from({ length: 7 }, (_, i) => buildDay(c.sources, c.skill, addDays(today, i), i));
    const all = days.flatMap((d) => [d.tmin, d.tmax]).filter((v) => v != null);
    const lo = Math.min(...all), span = Math.max(1, Math.max(...all) - lo);
    return days.map((d, i) => {
      const kind = daySky(d);
      const rows = Object.entries(d.stats).filter(([, x]) => x.tmax != null || x.rain != null)
        .map(([m, x]) => `<tr><td>${MODELS[m].name}</td><td>${deg(x.tmax)}</td><td>${deg(x.tmin)}</td><td>${mm(x.rain)}</td></tr>`).join('');
      const rain = d.windows.length ? 'Lluvia probable ' + d.windows.map(windowText).join(' y ') : 'Sin horarios de lluvia marcados';
      return `<details class="day" data-i="${i}"><summary>
          <span class="emoji" title="${SKY[kind]}">${EMOJI[kind]}</span>
          <span class="name"><b>${dayName(d.date, i)}</b><small>${d.rain >= 0.5 ? '💧 ' + mm(d.rain) : ''}</small></span>
          <span class="temps"><em>${deg(d.tmin)}</em><span class="range"><i style="left:${(100 * (d.tmin - lo)) / span}%;right:${100 - (100 * (d.tmax - lo)) / span}%"></i></span><b>${deg(d.tmax)}</b></span>
          <span class="dot ${d.confidence.level}" title="${LEVEL[d.confidence.level]}"></span></summary>
        <div class="body">${badge(d.confidence.level)}
          <p>${rain}. Sensación máxima ${deg(d.feelsMax)}.</p>
          ${sunTimes(d.date).length ? `<p>🌅 Amanece ${sunTimes(d.date)[0]} · 🌇 Atardece ${sunTimes(d.date)[1]}</p>` : ''}
          <p class="muted">${esc(d.confidence.reasons.join(' y '))}.</p>
          <table><thead><tr><th>Modelo</th><th>Máx.</th><th>Mín.</th><th>Lluvia</th></tr></thead><tbody>${rows}</tbody></table>
        </div></details>`;
    }).join('') + `<p class="key"><span class="dot verde"></span>Alta <span class="dot amarillo"></span>Media <span class="dot rojo"></span>Baja confianza</p>`;
  },

  mas(c) {
    const rows = [
      ['Ubicación', `${data.place.name}${data.place.auto ? ' (automática)' : ''}`],
      ['Pronóstico', when(data.fetchedAt)],
      ['WRF del SMN', data.wrf ? when(data.wrf.cycle) : 'no disponible'],
      ['Medición del aeropuerto', data.obs ? when(data.obs.time) : 'no disponible'],
      ['Ajuste de los modelos', data.skill ? when(data.skill.generated) : 'no disponible'],
    ].map(([a, b]) => `<tr><td>${a}</td><td>${esc(b)}</td></tr>`).join('');
    const errors = data.status?.errors?.length ? `<p class="muted">Fallas en la última actualización: ${data.status.errors.map(esc).join(' · ')}</p>` : '';
    const theme = document.documentElement.dataset.theme ?? '';
    const a = (url, t) => `<a href="${url}" target="_blank" rel="noopener">${t}</a>`;
    return `
      ${links()}
      <section class="card"><h2>Actualizado</h2><table><tbody>${rows}</tbody></table>${errors}</section>
      <section class="card"><h2>Apariencia</h2><div class="seg">${[['', 'Automática'], ['light', 'Clara'], ['dark', 'Oscura']].map(([v, t]) => `<button data-theme-set="${v}" aria-pressed="${v === theme}">${t}</button>`).join('')}</div></section>
      <section class="card fuentes"><h2>Fuentes</h2>
        <p>${a('https://open-meteo.com/', 'Weather data by Open-Meteo.com')} (${a('https://creativecommons.org/licenses/by/4.0/', 'CC BY 4.0')}), con modelos de ECMWF, DWD y NOAA.</p>
        <p>WRF 4 km: ${a('https://registry.opendata.aws/smn-ar-wrf-dataset/', 'Servicio Meteorológico Nacional')} (${a('https://creativecommons.org/licenses/by/2.5/ar/', 'CC BY 2.5 AR')}).</p>
        <p>Observaciones de Rosario Aero: ${a('https://www.ogimet.com/', 'OGIMET')}, ${a('https://www.smn.gob.ar/descarga-de-datos', 'datos abiertos del SMN')}, ${a('https://aviationweather.gov/', 'aviationweather.gov')} e ${a('https://mesonet.agron.iastate.edu/', 'Iowa Environmental Mesonet')}.</p>
        <p>Nombre del lugar: ${a('https://www.bigdatacloud.com/', 'BigDataCloud')}.</p>
        <p class="muted">Los valores combinados son un cálculo propio. Uso personal. No reemplaza las alertas oficiales.</p></section>`;
  },
};

// Gráficos de las próximas 24 horas
function drawCharts(c) {
  const hs = next24(c);
  const L = 30, R = 6, T = 14, B = 20;
  for (const el of document.querySelectorAll('[data-chart]')) {
    const W = Math.max(280, el.clientWidth), H = W > 500 ? 190 : 140;
    const x = (i) => L + (i + 0.5) * (W - L - R) / 24;
    const temp = el.dataset.chart === 'temp';
    const vals = hs.map((h) => (temp ? h.temp : h.prob == null ? null : h.prob * 100));
    const feels = hs.map((h) => h.feels);
    const ok = (temp ? [...vals, ...feels] : vals).filter((v) => v != null);
    if (!ok.length) { el.textContent = 'Sin datos.'; continue; }
    const lo = temp ? Math.floor(Math.min(...ok) - 1) : 0;
    const hi = temp ? Math.ceil(Math.max(...ok) + 1) : 100;
    const y = (v) => T + (hi - v) * (H - T - B) / (hi - lo);
    const grid = [lo, Math.round((lo + hi) / 2), hi].map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 4}" y="${y(v) + 4}" text-anchor="end">${v}${temp ? '°' : '%'}</text>`).join('');
    const ticks = hs.map((h, i) => (i % 4 === 0 ? `<text x="${x(i)}" y="${H - 4}" text-anchor="middle">${hh(h.t)} h</text>` : '')).join('');
    const line = (series, cls) => {
      let d = '', pen = 'M';
      series.forEach((v, i) => { if (v == null) { pen = 'M'; return; } d += `${pen}${x(i)},${y(v)}`; pen = 'L'; });
      return `<path class="${cls}" d="${d}"/>`;
    };
    let marks;
    if (temp) marks = line(feels, 'feels-line') + line(vals, 'temp-line');
    else {
      const w = (W - L - R) / 24 - 2;
      marks = vals.map((v, i) => {
        if (!(v >= 3)) return '';
        const top = y(v), r = Math.min(4, w / 2, y(0) - top);
        return `<path class="bar" d="M${x(i) - w / 2},${y(0)}V${top + r}q0,${-r} ${r},${-r}h${w - 2 * r}q${r},0 ${r},${r}V${y(0)}Z"/>`;
      }).join('');
    }
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${temp ? 'Temperatura y sensación' : 'Chance de lluvia'} por hora; los valores están en la lista de abajo">${grid}${marks}${ticks}<line class="cross" y1="${T}" y2="${H - B}" visibility="hidden"/></svg>`;
    const svg = el.firstElementChild, cross = svg.querySelector('.cross'), tip = el.nextElementSibling;
    const move = (ev) => {
      const box = svg.getBoundingClientRect();
      const i = Math.max(0, Math.min(23, Math.floor(((ev.clientX - box.left) / box.width * W - L) / ((W - L - R) / 24))));
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');
      tip.textContent = temp ? `${hh(hs[i].t)} h: ${deg(hs[i].temp)}, sensación ${deg(hs[i].feels)}`
        : `${hh(hs[i].t)} h: ${pct(hs[i].prob) || 'menos de 10%'} · ${mm(hs[i].rain)}`;
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerdown', move);
  }
}

let shown = null;
function render() {
  const page = views[location.hash.slice(1)] ? location.hash.slice(1) : 'hoy';
  document.querySelectorAll('nav a').forEach((a) => a.removeAttribute('aria-current'));
  $(`nav a[href="#${page}"]`)?.setAttribute('aria-current', 'page');
  if (!data) {
    notices(null);
    $('#view').innerHTML = `<p class="card">${esc(notice ?? 'No hay datos.')} Todavía no hay un pronóstico guardado en este teléfono.</p>`;
    return;
  }
  const c = context();
  notices(c);
  $('#place').textContent = data.place.name;
  $('#updated').textContent = 'Actualizado ' + when(data.fetchedAt);
  const open = [...document.querySelectorAll('details.day[open]')].map((d) => d.dataset.i);
  const scroll = $('.strip')?.scrollLeft;
  $('#view').classList.toggle('enter', shown !== page); // la animación de entrada, solo al cambiar de pantalla
  shown = page;
  $('#view').dataset.page = page;
  $('#view').innerHTML = views[page](c);
  open.forEach((i) => $(`details.day[data-i="${i}"]`)?.setAttribute('open', ''));
  if (scroll) $('.strip').scrollLeft = scroll;
  if (page === 'horas') drawCharts(c);
}

$('#view').addEventListener('click', (ev) => {
  const v = ev.target.closest('button')?.dataset.themeSet;
  if (v == null) return;
  if (v) { document.documentElement.dataset.theme = v; localStorage.setItem('tema', v); }
  else { delete document.documentElement.dataset.theme; localStorage.removeItem('tema'); }
  render();
});
$('#refresh').addEventListener('click', load);
let resize;
addEventListener('resize', () => {
  clearTimeout(resize);
  resize = setTimeout(() => { if (data && location.hash === '#horas') drawCharts(context()); }, 150);
});
addEventListener('hashchange', () => { render(); scrollTo(0, 0); });
addEventListener('online', load);
addEventListener('offline', () => { notice = 'Sin conexión.'; render(); });
// Al volver a la app (queda abierta en segundo plano) y cada 10 minutos mientras se mira,
// se vuelve a preguntar la ubicación y se actualiza todo.
const refreshIfOld = (seconds) => {
  if (!document.hidden && (!data || Date.now() - Date.parse(data.fetchedAt) > seconds * 1000)) load();
};
document.addEventListener('visibilitychange', () => refreshIfOld(60));
addEventListener('pageshow', () => refreshIfOld(60));
addEventListener('focus', () => refreshIfOld(60));
setInterval(() => refreshIfOld(10 * 60), 60e3);
// Si se da o se quita el permiso, actualizar en el momento
navigator.permissions?.query({ name: 'geolocation' })
  .then((status) => status.addEventListener('change', () => load())).catch(() => {});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
data = readCache();
if (data) render();
load();
