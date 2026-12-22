import {
  MODELS, artNow, addDays, parseOpenMeteo, buildDay, hourly, headline, icon, dayIcon, cardinal,
} from './logic.js';

const LAT = -32.9036, LON = -60.785;
const OM_MODELS = ['ecmwf_aifs025_single', 'ecmwf_ifs', 'icon_seamless', 'ncep_gfs_seamless'];
const OM_URL = 'https://api.open-meteo.com/v1/forecast?latitude=' + LAT + '&longitude=' + LON
  + '&timezone=America%2FArgentina%2FBuenos_Aires&forecast_days=8&hourly=temperature_2m,precipitation,'
  + 'weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,cloud_cover&models=';
const LINKS = { radar: 'https://www.smn.gob.ar/radar', alertas: 'https://www.smn.gob.ar/alertas' };
const CACHE_KEY = 'clima-ultimo';
const LEVEL = { verde: 'Confianza alta', amarillo: 'Confianza media', rojo: 'Confianza baja', gris: 'Sin comparación' };

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = (v, d = 0) => (v == null ? '–' : v.toLocaleString('es-AR', { minimumFractionDigits: d, maximumFractionDigits: d }));
const deg = (v) => (v == null ? '–' : num(Math.round(v)) + '°');
const mm = (v) => (v == null ? '–' : (v < 0.05 ? '0' : num(v, 1)) + ' mm');
const name = (m) => MODELS[m]?.name ?? m;
const when = (iso) => new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires', weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).format(new Date(iso));
const dayName = (date, i) => (i === 0 ? 'Hoy' : i === 1 ? 'Mañana'
  : new Intl.DateTimeFormat('es-AR', { weekday: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(date + 'T12:00Z')));
const badge = (level) => `<span class="badge ${level}"><span class="dot"></span>${LEVEL[level]}</span>`;

let data = null;       // {fetchedAt, models, wrf, skill, obs, status, failed}
let fromCache = false;
let loadError = null;
let rankVar = 'temp', rankLead = 1;

async function getJSON(url, ms = 25000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), cache: 'no-cache' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

function readCache() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY)); } catch { return null; }
}

async function load() {
  $('#refresh').disabled = true;
  const results = await Promise.allSettled([
    ...OM_MODELS.map((m) => getJSON(OM_URL + m).then(parseOpenMeteo).then((h) => {
      if (!Object.keys(h).length) throw new Error('respuesta vacía');
      return h;
    })),
    getJSON('data/wrf.json'), getJSON('data/skill.json'), getJSON('data/obs.json'), getJSON('data/status.json'),
  ]);
  $('#refresh').disabled = false;
  const val = (i) => (results[i].status === 'fulfilled' ? results[i].value : null);
  const models = {}, failed = [];
  OM_MODELS.forEach((m, i) => { if (val(i)) models[m] = val(i); else failed.push(name(m)); });
  if (!Object.keys(models).length) {
    // Sin ningún modelo en vivo no se mezcla nada: se muestra el último guardado completo.
    fromCache = true;
    loadError = navigator.onLine ? 'No se pudo consultar Open-Meteo.' : 'Sin conexión.';
    data = data ?? readCache();
  } else {
    fromCache = false;
    loadError = null;
    const old = readCache() ?? {};
    const [wrf, skill, obs, status] = [4, 5, 6, 7].map(val);
    data = { fetchedAt: new Date().toISOString(), models, failed, wrf, skill: skill ?? old.skill, obs, status };
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(data)); } catch { /* sin espacio */ }
  }
  render();
}

function sources() {
  const s = { ...data.models };
  const w = data.wrf;
  if (w?.hours && Date.now() - Date.parse(w.cycle) < 30 * 3600e3) s.smn_wrf = w.hours;
  return s;
}

function notices() {
  const list = [];
  if (fromCache && data) list.push(`${loadError} Estás viendo el pronóstico guardado del ${when(data.fetchedAt)}.`);
  if (data && !fromCache) {
    if (data.failed.length) list.push(`No respondió: ${data.failed.join(', ')}. El pronóstico se arma con el resto.`);
    if (!data.wrf) list.push('El WRF del SMN no está disponible por ahora.');
    else if (Date.now() - Date.parse(data.wrf.cycle) > 30 * 3600e3) list.push(`El WRF del SMN está desactualizado (corrida del ${when(data.wrf.cycle)}) y no se usa.`);
    if (!data.skill) list.push('Todavía no hay historial de aciertos: todos los modelos pesan igual.');
    else {
      if (Date.now() - Date.parse(data.skill.generated) > 72 * 3600e3) list.push(`Los pesos no se actualizan desde el ${when(data.skill.generated)}.`);
      if (data.skill.temp['1']?.equal || data.skill.rain['1']?.equal) list.push('Hay pocos días evaluados: los modelos pesan igual.');
    }
    if (data.status?.errors?.length) list.push('La última actualización automática tuvo fallas en alguna fuente (detalle en “Más”).');
  }
  $('#notices').innerHTML = list.map((t) => `<div class="notice">⚠️ ${esc(t)}</div>`).join('');
}

function modeText(day) {
  const one = (mode, weights) => (mode === 'mejor' ? `solo ${name(Object.keys(weights)[0])} (acierta más que la mezcla)`
    : mode === 'iguales' ? 'promedio con pesos iguales' : 'mezcla según aciertos');
  return `Temperatura: ${one(day.tempMode, day.tempWeights)}. Lluvia: ${one(day.rainMode, day.rainWeights)}.`;
}

const views = {
  hoy(s) {
    const now = artNow(), today = now.slice(0, 10);
    const day = buildDay(s, data.skill, today, 0);
    const rest = hourly(s, data.skill, now, 24 - Number(now.slice(11, 13)));
    const h = rest[0];
    const o = data.obs;
    const fresh = o?.temp != null && Date.now() - Date.parse(o.time) < 2 * 3600e3;
    const temp = fresh ? o.temp : h.temp;
    const wind = fresh && o.wind_kmh != null ? o.wind_kmh : h.wind;
    const dir = fresh && o.wind_kmh != null ? o.wind_dir : h.dir;
    return `
      <section class="card">
        <p class="headline">${esc(headline(day, rest))}</p>
        <div class="now"><span class="big">${deg(temp)}</span><span class="emoji" aria-hidden="true">${icon(h)}</span></div>
        <p class="muted">${fresh ? `Ahora, medido en el aeropuerto de Rosario (${when(o.time)})` : 'Ahora, estimado por los modelos (no hay medición reciente)'}</p>
        <a href="#dias" style="text-decoration:none;color:inherit">${badge(day.confidence.level)}</a>
        <p class="muted">Hoy los modelos: ${esc(day.confidence.reasons.join('; '))}.</p>
      </section>
      <div class="tiles">
        <div class="tile"><span>Máxima</span><b>${deg(day.tmax)}</b></div>
        <div class="tile"><span>Mínima</span><b>${deg(day.tmin)}</b></div>
        <div class="tile"><span>Viento ${fresh ? 'ahora' : ''}</span><b>${num(wind == null ? null : Math.round(wind))} <small>km/h</small></b>
          <span>${dir != null && wind >= 2 ? 'del ' + cardinal(dir) : ''}${day.gust != null ? ` · ráfagas hoy hasta ${num(Math.round(day.gust))}` : ''}</span></div>
        <div class="tile"><span>Lluvia hoy</span><b>${mm(day.rain)}</b><span>${day.wet} de ${day.rainModels} modelos prevén 1 mm o más</span></div>
      </div>
      <div class="links"><a href="${LINKS.radar}" target="_blank" rel="noopener">Radar SMN ↗</a><a href="${LINKS.alertas}" target="_blank" rel="noopener">Alertas SMN ↗</a></div>
      <p class="muted">${esc(modeText(day))}</p>`;
  },

  horas(s) {
    const hs = hourly(s, data.skill, artNow(), 24);
    const rows = hs.map((h, i) => `${i === 0 || h.t.endsWith('00:00') ? `<tr class="sep"><td colspan="5">${dayName(h.t.slice(0, 10), h.t.slice(0, 10) === artNow().slice(0, 10) ? 0 : 1)}</td></tr>` : ''}
      <tr><td>${h.t.slice(11, 16)}</td><td>${icon(h)}</td><td>${deg(h.temp)}</td><td>${mm(h.rain)}</td>
      <td>${num(h.wind == null ? null : Math.round(h.wind))} km/h ${h.dir == null ? '' : `<span class="muted">${cardinal(h.dir)}</span>`}</td></tr>`).join('');
    return `
      <section class="card"><h2>Temperatura (°C)</h2><div class="chart" data-chart="temp"></div><p class="tip muted">Tocá el gráfico para ver cada hora.</p></section>
      <section class="card"><h2>Lluvia por hora (mm)</h2><div class="chart" data-chart="rain"></div><p class="tip muted"></p></section>
      <section class="card scroll"><table><thead><tr><th>Hora</th><th></th><th>Temp.</th><th>Lluvia</th><th>Viento</th></tr></thead><tbody>${rows}</tbody></table></section>`;
  },

  dias(s) {
    const today = artNow().slice(0, 10);
    const cards = Array.from({ length: 7 }, (_, i) => {
      const d = buildDay(s, data.skill, addDays(today, i), i);
      const rows = Object.keys(d.stats).map((m) => {
        const x = d.stats[m];
        if (x.tmax == null && x.rain == null) return `<tr><td>${name(m)}</td><td colspan="5" class="muted">no llega a este día</td></tr>`;
        return `<tr><td>${name(m)}</td><td>${deg(x.tmax)}</td><td>${deg(x.tmin)}</td><td>${mm(x.rain)}</td><td>${num(x.wind == null ? null : Math.round(x.wind))}</td>
          <td>${Math.round(100 * (d.tempWeights[m] ?? 0))} / ${Math.round(100 * (d.rainWeights[m] ?? 0))}</td></tr>`;
      }).join('');
      const best = data.skill?.temp?.[i]?.holdout;
      const past = best?.combined != null
        ? `En días pasados, con esta anticipación, el error típico de temperatura hora a hora fue de ${num(Math.min(best.combined, ...Object.values(best.models)), 1)} a ${num(Math.max(best.combined, ...Object.values(best.models)), 1)} °C según el modelo.` : '';
      return `<details class="day" data-i="${i}"><summary>
          <b>${dayName(d.date, i)}</b><span aria-hidden="true">${dayIcon(d)}</span>
          <span class="temps"><b>${deg(d.tmax)}</b> / ${deg(d.tmin)}<small>${mm(d.rain)}</small></span>
          ${badge(d.confidence.level)}</summary>
        <div class="body"><p class="muted">${esc(d.confidence.reasons.join('; '))}. ${past}</p>
          <div class="scroll"><table class="compact"><thead><tr><th>Modelo</th><th>Máx.</th><th>Mín.</th><th>Lluvia</th><th>Viento</th><th>Peso %</th></tr></thead>
          <tbody>${rows}<tr class="total"><td>Pronóstico</td><td>${deg(d.tmax)}</td><td>${deg(d.tmin)}</td><td>${mm(d.rain)}</td><td>${num(d.wind == null ? null : Math.round(d.wind))}</td><td></td></tr></tbody></table></div>
        </div></details>`;
    }).join('');
    return cards + '<p class="muted">Viento máximo en km/h. Peso: temperatura / lluvia. Tocá un día para ver qué dice cada modelo. Verde: coinciden. Amarillo: difieren algo. Rojo: se contradicen. Que coincidan no garantiza que acierten.</p>';
  },

  aciertos() {
    const k = data.skill;
    if (!k) return '<p class="card">Todavía no hay historial calculado. Se genera con la actualización automática.</p>';
    const temp = rankVar === 'temp';
    const e = k[rankVar][rankLead];
    const unit = temp ? '°C' : 'mm';
    const max = Math.max(...e.ranking.map((r) => r.error), 0.001);
    const list = e.ranking.map((r, i) => `<li><div class="head"><span>${i + 1}. <b>${name(r.model)}</b></span><span>${num(r.error, 2)} ${unit}</span></div>
      <div class="bar" style="width:${Math.max(3, 100 * r.error / max)}%"></div>
      <div class="muted">${temp ? `máxima ±${num(r.tmax, 1)}° · mínima ±${num(r.tmin, 1)}°` : `acertó si llovía o no el ${r.hit}% de los días`} · ${r.n} días · peso ${Math.round(100 * (e.weights[r.model] ?? 0))}%</div></li>`).join('');
    const h = e.holdout;
    let check;
    if (h.wins == null) {
      check = `<p>No hay días suficientes para comprobarlo (${h.n}).</p>`;
    } else {
      const all = [['combinado', h.combined], ...Object.entries(h.models)].sort((a, b) => a[1] - b[1]);
      const rival = Math.min(...Object.values(h.models));
      const tie = Math.abs(h.combined - rival) < 0.03 * rival ? ' La diferencia es mínima: es casi un empate.' : '';
      check = `<p class="verdict">${h.wins ? '✅ Sí: la mezcla le ganó a cada modelo por separado.' : `❌ No: la mezcla no le ganó a todos. Por eso se usa solo ${name(e.use)}, el que más acertó en los últimos ${k.window_days} días.`}${tie}</p>
        <table><thead><tr><th></th><th>Error (${unit})</th></tr></thead><tbody>${all.map(([m, v]) => `<tr class="${m === 'combinado' ? 'total' : ''}"><td>${m === 'combinado' ? 'Mezcla' : name(m)}</td><td>${num(v, 3)}</td></tr>`).join('')}</tbody></table>
        <p class="muted">${h.n} días de prueba (${h.from} a ${h.to})${temp ? '' : `, ${h.rainy_days} con lluvia`}. Para cada día de prueba, los pesos se calcularon solo con días anteriores.</p>`;
    }
    const summary = Array.from({ length: 7 }, (_, n) => {
      const cell = (v) => {
        const x = k[v][n].holdout;
        if (x.wins == null) return '–';
        const best = Math.min(...Object.values(x.models));
        return `${x.wins ? '✅' : '❌'} ${num(x.combined, 2)} / ${num(best, 2)}`;
      };
      return `<tr><td>${n === 0 ? 'mismo día' : n + (n === 1 ? ' día' : ' días')}</td><td>${cell('temp')}</td><td>${cell('rain')}</td></tr>`;
    }).join('');
    return `
      <div class="tabs"><button data-var="temp" aria-pressed="${temp}">Temperatura</button><button data-var="rain" aria-pressed="${!temp}">Lluvia</button>
        <label>Anticipación <select id="lead">${Array.from({ length: 7 }, (_, n) => `<option value="${n}" ${n === rankLead ? 'selected' : ''}>${n === 0 ? 'mismo día' : n + (n === 1 ? ' día antes' : ' días antes')}</option>`).join('')}</select></label></div>
      <section class="card"><h2>Quién acierta más</h2>
        <p class="muted">${temp ? 'Error medio de la temperatura hora a hora.' : 'Error (raíz del error cuadrático) de los milímetros caídos entre las 9 y las 9 del día siguiente.'} Menos es mejor. ${e.from ? `Del ${e.from} al ${e.to}.` : ''} ${temp ? '' : `${e.rainy_days} de ${e.n} días con lluvia.`}</p>
        <ul class="rank">${list}</ul>${e.equal ? '<p>⚠️ Pocos datos: se usan pesos iguales.</p>' : ''}
        ${rankLead > 2 ? '<p class="muted">El WRF no aparece porque solo llega a 72 horas.</p>' : ''}</section>
      <section class="card"><h2>¿La mezcla le gana a cada modelo?</h2>${check}</section>
      <section class="card scroll"><h2>Resumen</h2><table><thead><tr><th>Anticipación</th><th>Temp. (°C)</th><th>Lluvia (mm)</th></tr></thead><tbody>${summary}</tbody></table>
        <p class="muted">Error de la mezcla / error del mejor modelo individual, en los días de prueba.</p></section>
      <p class="muted">Observaciones: estación Rosario Aero. ${k.obs.temp_days} días con temperatura (${k.obs.temp_with_fallback} completados con datos del SMN o METAR) y ${k.obs.rain_days} con lluvia (${k.obs.rain_from_metar} sin milímetros oficiales, tomados como secos porque los METAR no informaron lluvia).</p>`;
  },

  mas() {
    const rows = [
      ['Pronóstico (Open-Meteo)', when(data.fetchedAt)],
      ['WRF SMN (corrida)', data.wrf ? when(data.wrf.cycle) : 'no disponible'],
      ['Medición en el aeropuerto', data.obs ? when(data.obs.time) : 'no disponible'],
      ['Historial y pesos', data.skill ? when(data.skill.generated) : 'no disponible'],
      ['Última actualización automática', data.status ? when(data.status.run) : 'no disponible'],
    ].map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('');
    const errors = data.status?.errors?.length ? `<h3>Fallas en la última actualización</h3><ul class="muted">${data.status.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : '';
    const theme = document.documentElement.dataset.theme ?? '';
    const a = (url, t) => `<a href="${url}" target="_blank" rel="noopener">${t}</a>`;
    return `
      <div class="links"><a href="${LINKS.radar}" target="_blank" rel="noopener">Radar SMN ↗</a><a href="${LINKS.alertas}" target="_blank" rel="noopener">Alertas SMN ↗</a></div>
      <section class="card"><h2>Actualización</h2><div class="scroll"><table><tbody>${rows}</tbody></table></div>${errors}</section>
      <section class="card"><h2>Tema</h2><div class="tabs">${[['', 'Automático'], ['light', 'Claro'], ['dark', 'Oscuro']].map(([v, t]) => `<button data-theme-set="${v}" aria-pressed="${v === theme}">${t}</button>`).join('')}</div></section>
      <section class="card"><h2>Fuentes</h2><ul>
        <li>Pronósticos e historial: ${a('https://open-meteo.com/', 'Weather data by Open-Meteo.com')} (${a('https://creativecommons.org/licenses/by/4.0/', 'CC BY 4.0')}), con modelos de ECMWF (AIFS e IFS), DWD (ICON) y NOAA (GFS). Los valores combinados son un cálculo propio sobre esos datos.</li>
        <li>WRF 4 km: ${a('https://registry.opendata.aws/smn-ar-wrf-dataset/', 'Servicio Meteorológico Nacional, datos abiertos en AWS')} (${a('https://creativecommons.org/licenses/by/2.5/ar/', 'CC BY 2.5 AR')}).</li>
        <li>Observaciones de Rosario Aero: partes SYNOP vía ${a('https://www.ogimet.com/', 'OGIMET')}, ${a('https://www.smn.gob.ar/descarga-de-datos', 'datos abiertos del SMN')}, METAR vía ${a('https://aviationweather.gov/', 'aviationweather.gov')} y ${a('https://mesonet.agron.iastate.edu/', 'Iowa Environmental Mesonet')}.</li>
      </ul><p class="muted">Uso personal, no comercial. No reemplaza las alertas oficiales del SMN.</p></section>`;
  },
};

// Gráficos: una serie cada uno, así no hace falta leyenda ni doble eje.
function drawCharts(s) {
  const hs = hourly(s, data.skill, artNow(), 24);
  const W = 340, H = 150, L = 28, R = 6, T = 14, B = 20;
  const x = (i) => L + (i + 0.5) * (W - L - R) / 24;
  for (const el of document.querySelectorAll('[data-chart]')) {
    const temp = el.dataset.chart === 'temp';
    const vals = hs.map((h) => (temp ? h.temp : h.rain));
    const ok = vals.filter((v) => v != null);
    if (!ok.length) { el.textContent = 'Sin datos.'; continue; }
    const lo = temp ? Math.floor(Math.min(...ok) - 1) : 0;
    const hi = temp ? Math.ceil(Math.max(...ok) + 1) : Math.max(2, Math.ceil(Math.max(...ok)));
    const y = (v) => T + (hi - v) * (H - T - B) / (hi - lo);
    const grid = [lo, (lo + hi) / 2, hi].map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 4}" y="${y(v) + 4}" text-anchor="end">${num(v, Number.isInteger(v) ? 0 : 1)}</text>`).join('');
    const ticks = hs.map((h, i) => (i % 4 === 0 ? `<text x="${x(i)}" y="${H - 4}" text-anchor="middle">${h.t.slice(11, 13)} h</text>` : '')).join('');
    let marks = '';
    if (temp) {
      let d = '', pen = 'M';
      vals.forEach((v, i) => { if (v == null) { pen = 'M'; return; } d += `${pen}${x(i)},${y(v)}`; pen = 'L'; });
      marks = `<path class="temp" d="${d}"/>`;
      for (const v of [Math.max(...ok), Math.min(...ok)]) {
        const i = vals.indexOf(v);
        marks += `<text class="value" x="${x(i)}" y="${y(v) + (v === Math.max(...ok) ? -6 : 14)}" text-anchor="middle">${deg(v)}</text>`;
      }
    } else {
      const w = (W - L - R) / 24 - 2;
      marks = vals.map((v, i) => {
        if (!(v >= 0.05)) return '';
        const top = y(v), r = Math.min(4, w / 2, y(0) - top);
        return `<path class="rain" d="M${x(i) - w / 2},${y(0)}V${top + r}q0,${-r} ${r},${-r}h${w - 2 * r}q${r},0 ${r},${r}V${y(0)}Z"/>`;
      }).join('');
      if (Math.max(...ok) < 0.05) marks = `<text x="${(W + L) / 2}" y="${H / 2 - 8}" text-anchor="middle">Sin lluvia en las próximas 24 horas</text>`;
    }
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${temp ? 'Temperatura' : 'Lluvia'} por hora; los valores están en la tabla de abajo">${grid}${marks}${ticks}<line class="cross" y1="${T}" y2="${H - B}" visibility="hidden"/></svg>`;
    const svg = el.firstElementChild, cross = svg.querySelector('.cross'), tip = el.nextElementSibling;
    const move = (ev) => {
      const box = svg.getBoundingClientRect();
      const i = Math.max(0, Math.min(23, Math.floor(((ev.clientX - box.left) / box.width * W - L) / ((W - L - R) / 24))));
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');
      tip.textContent = `${hs[i].t.slice(11, 16)} h: ${temp ? num(vals[i], 1) + ' °C' : mm(vals[i])}`;
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerdown', move);
  }
}

function render() {
  const page = views[location.hash.slice(1)] ? location.hash.slice(1) : 'hoy';
  document.querySelectorAll('nav a').forEach((a) => a.toggleAttribute('aria-current', false));
  document.querySelector(`nav a[href="#${page}"]`)?.setAttribute('aria-current', 'page');
  notices();
  if (!data) {
    $('#updated').textContent = 'Sin datos';
    $('#view').innerHTML = `<p class="card">${esc(loadError ?? 'No hay datos.')} Todavía no hay un pronóstico guardado en este teléfono.</p>`;
    return;
  }
  $('#updated').textContent = 'Actualizado ' + when(data.fetchedAt);
  const s = sources();
  const open = [...document.querySelectorAll('details.day[open]')].map((d) => d.dataset.i);
  $('#view').innerHTML = views[page](s);
  open.forEach((i) => document.querySelector(`details.day[data-i="${i}"]`)?.setAttribute('open', ''));
  if (page === 'horas') drawCharts(s);
}

$('#view').addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b) return;
  if (b.dataset.var) rankVar = b.dataset.var;
  else if (b.dataset.themeSet != null) {
    const v = b.dataset.themeSet;
    if (v) { document.documentElement.dataset.theme = v; localStorage.setItem('tema', v); }
    else { delete document.documentElement.dataset.theme; localStorage.removeItem('tema'); }
  } else return;
  render();
});
$('#view').addEventListener('change', (ev) => {
  if (ev.target.id === 'lead') { rankLead = Number(ev.target.value); render(); }
});
$('#refresh').addEventListener('click', load);
addEventListener('hashchange', () => { render(); scrollTo(0, 0); });
addEventListener('online', load);
addEventListener('offline', () => { fromCache = true; loadError = 'Sin conexión.'; render(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && (!data || Date.now() - Date.parse(data.fetchedAt) > 30 * 60e3)) load();
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
data = readCache();
if (data) { fromCache = false; render(); }
load();
