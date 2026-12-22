// Dibujos animados del cielo (SVG + CSS, sin imágenes).
const sun = (x, y, r) => `<g transform="translate(${x} ${y})"><circle class="halo" r="${r * 1.7}"/>
  <g class="rays">${Array.from({ length: 8 }, (_, i) => `<path transform="rotate(${i * 45})" d="M0 ${-r - 5}v-7"/>`).join('')}</g>
  <circle class="sun" r="${r}"/></g>`;
const moon = (x, y) => `<g transform="translate(${x} ${y})"><path class="moon" d="M6-20a21 21 0 1 0 15 30A17 17 0 0 1 6-20Z"/>
  <circle class="star" cx="-28" cy="-14" r="1.8"/><circle class="star s2" cx="26" cy="-18" r="1.4"/><circle class="star s3" cx="-22" cy="18" r="1.2"/></g>`;
const cloud = (x, y, k, cls = '') => `<g transform="translate(${x} ${y}) scale(${k})"><g class="drift ${cls}">
  <path class="cloud" d="M-28 14a14 14 0 0 1 2-28 20 20 0 0 1 37-6 17 17 0 0 1 17 34Z"/></g></g>`;
const drops = () => [34, 48, 62, 76].map((x, i) => `<path class="drop d${i}" d="M${x} 68l-4 10"/>`).join('');

const ART = {
  sol: () => sun(60, 50, 22),
  luna: () => moon(56, 48),
  parcial: () => sun(72, 34, 17) + cloud(52, 58, 1),
  'parcial-noche': () => moon(70, 36) + cloud(52, 60, 1),
  nublado: () => cloud(72, 38, 0.75, 'back') + cloud(52, 56, 1.1),
  lluvia: () => cloud(56, 46, 1.15) + drops(),
  tormenta: () => cloud(56, 44, 1.15) + '<path class="bolt" d="M58 56l-12 18h9l-5 16 18-22h-10l6-12Z"/>' + drops(),
};

export const art = (kind, label = '') =>
  `<svg class="art" viewBox="0 0 110 95" role="img" aria-label="${label || kind}">${ART[kind]()}</svg>`;
