import test from 'node:test';
import assert from 'node:assert/strict';
import { combine, confidence, dayStats, addHours, artNow, rainFrom } from '../web/logic.js';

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
test('semáforo', () => {
  const m = (tmax, rain) => ({ tmax, tmin: 20, rain });
  assert.equal(confidence({ a: m(30, 0), b: m(31, 0) }).level, 'verde');
  assert.equal(confidence({ a: m(30, 0), b: m(33, 0) }).level, 'amarillo');
  assert.equal(confidence({ a: m(30, 0), b: m(36, 0) }).level, 'rojo');
  assert.equal(confidence({ a: m(30, 0), b: m(30, 0), c: m(30, 12), d: m(30, 8) }).level, 'rojo');
  assert.equal(confidence({ a: m(30, 0) }).level, 'gris');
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
