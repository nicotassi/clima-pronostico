import test from 'node:test';
import assert from 'node:assert/strict';
import { combine, confidence, dayStats, addHours, artNow, rainFrom, rainProbability, rainWindows, nowcast } from '../web/logic.js';

test('pondera y renormaliza cuando falta un modelo', () => {
  const entry = { use: 'combinado', equal: false, weights: { a: 0.5, b: 0.25, c: 0.25 } };
  const r = combine(entry, { a: 10, b: 20, c: null });
  assert.ok(Math.abs(r.value - 40 / 3) < 1e-9);
  assert.equal(r.mode, 'combinado');
});
test('usa el mejor modelo si la mezcla no ganó, y vuelve a mezclar si ese falta', () => {
  const entry = { use: 'a', equal: false, weights: { a: 0.6, b: 0.4 } };
  assert.equal(combine(entry, { a: 1, b: 9 }).value, 1);
  assert.equal(combine(entry, { a: null, b: 9 }).value, 9);
});
test('sin historial: pesos iguales; sin datos: null', () => {
  assert.equal(combine(undefined, { a: 2, b: 4 }).value, 3);
  assert.equal(combine(undefined, { a: null }).value, null);
});
test('semáforo: 3 grados de diferencia no bajan la confianza', () => {
  const m = (tmax, rain = 0) => ({ tmax, tmin: 20, rain });
  assert.equal(confidence({ a: m(28), b: m(31) }).level, 'verde');
  assert.equal(confidence({ a: m(26), b: m(30) }).level, 'amarillo');
  assert.equal(confidence({ a: m(24), b: m(32) }).level, 'rojo');
  assert.equal(confidence({ a: m(30), b: m(30), c: m(30, 12), d: m(30, 8) }).level, 'rojo');
  assert.equal(confidence({ a: m(30) }).level, 'gris');
});
test('semáforo: un modelo que acierta poco y se va lejos casi no pesa', () => {
  const entry = { use: 'a', weights: { a: 0.45, b: 0.45, c: 0.1 } };
  const m = (tmax, rain) => ({ tmax, tmin: 20, rain });
  assert.equal(confidence({ a: m(30, 0), b: m(30.5, 0), c: m(34, 9) }, entry, entry).level, 'verde');
});
test('probabilidad de lluvia, tramos y ajuste con la medición', () => {
  const t = '2026-01-01T10:00';
  const coef = [-3, 1, 3, 0.2];
  const dry = rainProbability({ a: { '2026-01-01T11:00': { p: 0 } } }, coef, t);
  const wet = rainProbability({ a: { '2026-01-01T11:00': { p: 4 } } }, coef, t);
  assert.ok(dry < 0.1 && wet > 0.7);
  assert.equal(rainProbability({}, coef, t), null);
  const hs = [0, 0.5, 0.6, 0].map((prob, i) => ({ t: addHours(t, i), prob, rain: prob, temp: 20, feels: 21 }));
  assert.deepEqual(rainWindows(hs).map((w) => [w.from, w.to]), [[addHours(t, 1), addHours(t, 3)]]);
  const fixed = nowcast(hs, 22, t);
  assert.equal(fixed[0].temp, 22);
  assert.ok(fixed[3].temp > 20 && fixed[3].temp < 21.5);
});
test('horas en hora argentina y lluvia de la hora siguiente', () => {
  assert.equal(artNow(Date.parse('2026-12-22T02:30:00Z')), '2026-12-21T23:00');
  assert.equal(addHours('2026-12-31T23:00', 1), '2027-01-01T00:00');
  assert.equal(rainFrom({ '2026-01-01T01:00': { p: 3 } }, '2026-01-01T00:00'), 3);
});
test('un día incompleto no inventa máxima ni lluvia', () => {
  const s = dayStats({ '2026-01-01T12:00': { t: 30, p: 1 } }, '2026-01-01');
  assert.equal(s.tmax, null);
  assert.equal(s.rain, null);
});
