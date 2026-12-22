import unittest
from datetime import date, datetime, timedelta, timezone

from pipeline import obs, skill, wrf

UTC = timezone.utc


class Synop(unittest.TestCase):
    def test_parte_real(self):
        p = obs.parse_synop("AAXX 10124 87480 12965 12609 10222 20156 30038 40068 52016 60254 80001 "
                            "333 10222 20138 30013 56007 81070=")
        self.assertEqual(p["temp"], 22.2)
        self.assertEqual(p["rain"], {24: 25.0})

    def test_codigos(self):
        self.assertEqual(obs.decode_rain("990"), 0.0)
        self.assertEqual(obs.decode_rain("993"), 0.3)
        self.assertIsNone(obs.decode_rain("///"))

    def test_lluvia_desconocida_no_es_cero(self):
        end = datetime(2026, 1, 2, 12, tzinfo=UTC)
        self.assertIsNone(obs.rain_24h({}, end))
        dry = {end - timedelta(hours=6 * k): {"ir": "3", "rain": {}} for k in range(4)}
        self.assertEqual(obs.rain_24h(dry, end), 0.0)

    def test_metar_con_lluvia(self):
        self.assertTrue(obs.RAIN_CODES.search(" 9999 -TSRA FEW050CB"))
        self.assertFalse(obs.RAIN_CODES.search(" 9999 TS FEW050CB 26/24 Q1005"))


class HourlyRain(unittest.TestCase):
    def test_reporte_cuenta_para_la_hora_que_termina(self):
        day = date(2026, 1, 10)
        metar = {datetime(2026, 1, 10, 4, 0, tzinfo=UTC): (20, True)}  # 1:00 hora local
        wet = obs.hourly_rain(metar, day)
        self.assertEqual(wet[0], 1)
        self.assertIsNone(wet[5])


class Wrf(unittest.TestCase):
    def test_ciclo_segun_anticipacion(self):
        valid = datetime(2026, 1, 10, 15, tzinfo=UTC)
        for lead in range(3):
            init, fh = wrf.cycle_for(valid, lead)
            self.assertEqual(init.hour % 6, 0)
            self.assertTrue(24 * lead < fh <= 24 * lead + 6)
            self.assertEqual(init + timedelta(hours=fh), valid)


class Skill(unittest.TestCase):
    def fake(self, n):
        h = {}
        for i in range(n):
            d = date(2026, 1, 1) + timedelta(days=i)
            truth = [20.0 + h_ % 5 for h_ in range(24)]
            h[d.isoformat()] = {
                "obs": {"t": truth, "ts": ["synop"], "rain": 0.0, "rs": "synop"},
                "m": {m: {"t": [[v + off for v in truth]] * 7, "r": [off] * 7}
                      for m, off in zip(skill.ALL_MODELS, (1, -1, 2, 3, 4))},
            }
        return h

    def test_pocos_datos_pesos_iguales(self):
        e = skill.evaluate(self.fake(10), "temp", 1)
        self.assertTrue(e["equal"])
        self.assertIsNone(e["holdout"]["wins"])

    def test_el_mejor_pesa_mas_y_la_mezcla_gana_si_los_errores_se_compensan(self):
        e = skill.evaluate(self.fake(80), "temp", 1)
        self.assertGreater(e["weights"]["ecmwf_ifs"], e["weights"]["ncep_gfs_seamless"])
        self.assertTrue(e["holdout"]["wins"])
        self.assertEqual(e["use"], "combinado")

    def test_si_la_mezcla_pierde_se_usa_el_mejor(self):
        h = self.fake(80)
        for day in h.values():  # un modelo perfecto
            day["m"]["ecmwf_ifs"] = {"t": [day["obs"]["t"]] * 7, "r": [0] * 7}
        e = skill.evaluate(h, "temp", 1)
        self.assertFalse(e["holdout"]["wins"])
        self.assertEqual(e["use"], "ecmwf_ifs")

    def test_la_prueba_no_usa_dias_futuros(self):
        h = self.fake(100)
        base = skill.evaluate(h, "temp", 3)["holdout"]
        last = max(h)
        h[last]["obs"]["t"] = [99.0] * 24
        after = skill.evaluate(h, "temp", 3)["holdout"]
        # cambiar el último día solo puede mover los errores por ese día, no por los pesos
        self.assertEqual(base["n"], after["n"])


if __name__ == "__main__":
    unittest.main()
