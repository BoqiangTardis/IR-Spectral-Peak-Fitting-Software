"""End-to-end numerical checks that only need generated spectra."""

from copy import deepcopy
import math
from pathlib import Path
import tempfile
import unittest

import numpy as np

import dataio
import engine


def reference_peak(x, model, amplitude, center, width, mix):
    """Independent workbook formulae, using the workbook width conventions."""
    d = x - center
    if model == "gauss":
        local_width = 2 * width / (1 + np.exp(mix * d))
        return amplitude * np.exp(-math.e * (d / local_width) ** 2)
    halfwidth = width / 2
    sigma = width / math.sqrt(8 * math.log(2))
    lorentzian = halfwidth / (np.pi * (d**2 + halfwidth**2))
    gaussian = np.exp(-0.5 * (d / sigma)**2) / (sigma * math.sqrt(2 * math.pi))
    return amplitude * (mix * lorentzian + (1 - mix) * gaussian)


def trace(model="gauss", amplitude=0.02, center=2100.5, width=24.0, mix=0.0):
    x = np.linspace(1980, 2220, 241)
    z = x - 2100
    y = -0.03 + 1.4e-5 * z - 8e-8 * z**2 + 2e-10 * z**3
    y += reference_peak(x, model, amplitude, center, width, mix)
    return dict(name="Synthetic", x=x.tolist(), y=y.tolist(), origin=2100,
                fit=[1980, 2220], area=[1980, 2220], models=[model],
                params=dict(b0=-0.03, b1=1.4e-5, b2=-8e-8, b3=2e-10,
                            A1=amplitude, c1=center, w1=width, a1=mix),
                free=["A1", "c1", "w1"], bounds={}, shared=[])


class TestProfiles(unittest.TestCase):
    def test_analytic_derivatives(self):
        x = np.array([1982.3, 2020, 2034.65, 2053.75, 2061.25, 2077.5, 2090, 2114])
        for model, mix in [("gauss", 0), ("gauss", -0.011), ("pv", 0.34)]:
            params = dict(A2=-0.72, c2=2061.25, w2=31.2, a2=mix)
            peak, parts, jac = engine.curve(x, params, 2, model, derivatives=True)
            expected = reference_peak(x, model, -0.72, 2061.25, 31.2, mix)
            np.testing.assert_allclose(peak, expected, rtol=1e-12, atol=1e-16)
            if model == "pv":
                np.testing.assert_allclose(parts["G"] + parts["L"], peak)
            self.assertEqual(set(jac), set(params))
            for key, h in [("A2", 1e-5), ("c2", 1e-4), ("w2", 1e-4), ("a2", 1e-7)]:
                with self.subTest(model=model, mix=mix, key=key):
                    plus = {**params, key: params[key] + h}
                    minus = {**params, key: params[key] - h}
                    dy = engine.curve(x, plus, 2, model)[0] - engine.curve(x, minus, 2, model)[0]
                    np.testing.assert_allclose(jac[key], dy / (2 * h), rtol=2e-6, atol=2e-9)

    def test_pseudo_voigt_width_and_signed_area(self):
        for mix in [0.0, 0.4, 1.0]:
            s = trace("pv", amplitude=-1, center=2100, width=18, mix=mix)
            out = engine.evaluate(s)
            peak = out["peaks"][0]
            self.assertAlmostEqual(peak[120] / 2, peak[111])
            self.assertAlmostEqual(peak[120] / 2, peak[129])
            self.assertLess(out["total"], 0)
            self.assertAlmostEqual(sum(out["partAreas"][0].values()), out["total"])
            self.assertAlmostEqual(out["rawArea"], out["total"])

    def test_fit_and_area_use_independent_windows(self):
        s = trace()
        s["y"][0] += 1.25
        s["y"][-1] -= 0.5
        all_points = engine.evaluate(s)
        self.assertAlmostEqual(all_points["sse"], 1.25**2 + 0.5**2)
        self.assertAlmostEqual(all_points["residual"][-1], -0.5)
        self.assertAlmostEqual(all_points["rmse"], math.sqrt(all_points["sse"] / 241))
        s["fit"] = [1981, 2219]
        cropped = engine.evaluate(s)
        self.assertEqual(cropped["n"], 239)
        self.assertLess(cropped["sse"], 1e-26)
        self.assertEqual(cropped["areas"], all_points["areas"])
        s["area"] = [2100, 2104]
        small = engine.evaluate(s)
        self.assertLess(small["total"], cropped["total"])
        self.assertEqual(small["sse"], cropped["sse"])
        self.assertAlmostEqual(small["total"], np.trapezoid(cropped["peaks"][0][120:125]))

    def test_input_checks(self):
        for changes in [dict(w1=0), dict(a1=1.01), dict(A1=float("inf"))]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                s = trace("pv")
                s["params"].update(changes)
                engine.evaluate(s)
        for key, bad in [("fit", [0, 1]), ("area", [2050, 2049]), ("area", [2050, 2050.1])]:
            with self.subTest(key=key, bad=bad), self.assertRaises(ValueError):
                engine.evaluate({**trace(), key: bad})


class TestLeastSquares(unittest.TestCase):
    def test_asymmetric_and_pseudo_voigt_recovery_with_locks(self):
        for model, amplitude, mix in [("gauss", 0.02, -0.012), ("pv", -0.75, 0.57)]:
            with self.subTest(model=model):
                s = trace(model, amplitude, mix=mix)
                target = s["params"].copy()
                s["params"].update(b0=-0.025, A1=amplitude / 2, c1=2095, w1=20,
                                   a1=0.15 if model == "pv" else 0)
                s["free"].extend(["b0", "a1"])
                s["bounds"].update(c1=[2085, 2115], w1=[15, 35])
                report, = engine.solve([s], "single", 0)
                self.assertTrue(report["converged"])
                self.assertEqual(report["rank"], len(s["free"]))
                self.assertLess(engine.evaluate(s)["sse"], 1e-20)
                for key in target:
                    if key in s["free"]:
                        self.assertAlmostEqual(s["params"][key], target[key], places=7)
                    else:
                        self.assertEqual(s["params"][key], target[key])

    def test_clipped_initial_value_and_active_bound(self):
        s = trace()
        s.update(free=["A1"], bounds={"A1": [0.005, 0.01]})
        s["params"]["A1"] = 0.03
        result, = engine.solve([s], "single", 0)
        self.assertTrue(result["active"])
        self.assertTrue(result["clipped"])
        self.assertAlmostEqual(s["params"]["A1"], 0.01, places=8)

    def test_global_subset_links_and_exclusion(self):
        traces = [trace(amplitude=h, center=c) for c, h in
                  [(2091, 0.02), (2091, -0.01), (2104, 0.03), (2104, 0.04), (2090, 0.06)]]
        for i, s in enumerate(traces):
            s.update(free=["A1", "c1"], shared=["c1"], links={"c1": "A" if i < 2 else "B"})
            s["params"].update(c1=2098, A1=s["params"]["A1"] * 0.7)
        traces[-1]["enabled"] = False
        excluded = deepcopy(traces[-1])
        traces[0]["bounds"]["c1"] = [2085, 2098]
        traces[1]["bounds"]["c1"] = [2090, 2110]
        report, = engine.solve(traces, "global", 0)
        self.assertEqual(report["variables"], 6)
        self.assertEqual(report["rank"], 6)
        self.assertEqual(traces[-1], excluded)
        for s, center in zip(traces, [2091, 2091, 2104, 2104]):
            self.assertAlmostEqual(s["params"]["c1"], center)
            self.assertLess(engine.evaluate(s)["sse"], 1e-20)

    def test_batch_ignores_global_links_and_skips_locked_spectra(self):
        traces = [trace(center=2095), trace(center=2105), trace(center=2108)]
        for s in traces:
            s.update(free=["c1"], shared=["c1"])
            s["params"]["c1"] = 2100
        traces[-1]["free"] = []
        reports = engine.solve(traces, "batch", 0)
        self.assertEqual(len(reports), 2)
        centers = [s["params"]["c1"] for s in traces]
        np.testing.assert_allclose(centers, [2095, 2105, 2100], atol=1e-7, rtol=0)

    def test_disjoint_shared_bounds_rejected_before_mutation(self):
        traces = [trace(), trace()]
        for s, bounds in zip(traces, [[10, 15], [22, 30]]):
            s.update(shared=["w1"], bounds={"w1": bounds})
        before = deepcopy(traces)
        with self.assertRaises(ValueError):
            engine.solve(traces, "global", 0)
        self.assertEqual(traces, before)

    def test_baseline_only_uses_two_selected_windows(self):
        s = trace()
        target = s["params"].copy()
        s["params"].update(b0=0, b1=0, b2=0, b3=0, A1=0.01, c1=2105)
        locked_peak = s["params"].copy()
        s["free"].extend(["b0", "b1", "b2", "b3"])
        s["fit"] = [2070, 2140]
        s["bg"] = [[1980, 2010], [2180, 2220]]
        s["y"][120] += 4
        report, = engine.solve([s], "single", 0, background=True)
        self.assertEqual(report["variables"], 4)
        for key, value in s["params"].items():
            if key.startswith("b"):
                self.assertAlmostEqual(value, target[key], places=10)
            else:
                self.assertEqual(value, locked_peak[key])
        out = engine.evaluate(s)
        self.assertLess(out["bgSse"], 1e-22)
        self.assertGreater(out["sse"], 10)


class TestEstimationAndCSV(unittest.TestCase):
    def test_invalid_model_or_peak_count_rejected(self):
        for count, model in [(0, "gauss"), (-1, "gauss"), (17, "pv"), (2, "unknown")]:
            with self.subTest(count=count, model=model), self.assertRaises(ValueError):
                engine.estimate(trace(), count, model)

    def test_numeric_potential_header_not_treated_as_data(self):
        rows = ["Wavenumber,-0.3,-0.4"] + [f"{i},1,2" for i in range(2000, 2010)]
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "potentials.csv"
            path.write_text("\n".join(rows), encoding="utf-8")
            preview = dataio.generic(path, path.stem, {})
            self.assertEqual(preview["start"], 2)
            self.assertEqual(preview["numeric"], [0, 1, 2])
            options = dict(start=preview["start"], x=0, ys=[1, 2], count=1, model="pv")
            project = dataio.generic(path, path.stem, options)
        self.assertEqual([s["condition"] for s in project["spectra"]], [-0.3, -0.4])
        self.assertEqual(project["spectra"][0]["x"], list(range(2000, 2010)))

    def test_seed_both_signs_with_outlier_outside_fit(self):
        x = np.linspace(1800, 2400, 601)
        for model in ["gauss", "pv"]:
            with self.subTest(model=model):
                y = 0.12 + (x - 2100) * 3e-6
                y += reference_peak(x, model, -0.6, 2000, 20, 0)
                y += reference_peak(x, model, 0.4, 2200, 30, 0)
                y[0] = 10
                s = dict(name="Two peaks", x=x.tolist(), y=y.tolist(), origin=0,
                         fit=[1900, 2300], area=[1900, 2300])
                engine.estimate(s, 2, model)
                self.assertEqual(s["models"], [model, model])
                self.assertLess(s["params"]["A1"], 0)
                self.assertGreater(s["params"]["A2"], 0)
                for i, center in [(1, 2000), (2, 2200)]:
                    self.assertAlmostEqual(s["params"][f"c{i}"], center, delta=1)
                    self.assertEqual(s["bounds"][f"c{i}"], s["fit"])
                before = engine.evaluate(s)["sse"]
                engine.solve([s], "single", 0)
                self.assertLess(engine.evaluate(s)["sse"], before * 1e-6)

    def test_preview_and_import_descending_csv_with_missing_sample(self):
        x = np.arange(2200, 1999, -1)
        y = reference_peak(x, "gauss", 0.5, 2100, 18, 0)
        rows = ["Wavenumber,-0.4 V,10 %"]
        for i, (xi, yi) in enumerate(zip(x, y)):
            rows.append(f"{xi},{yi},{-yi if i != 13 else ''}")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "synthetic.csv"
            path.write_text("\n".join(rows), encoding="utf-8-sig")
            preview = dataio.generic(path, path.stem, {})
            self.assertEqual(preview["start"], 2)
            self.assertEqual(preview["numeric"], [0, 1, 2])
            opts = dict(start=preview["start"], x=0, ys=[1, 2], count=1, model="gauss")
            project = dataio.generic(path, path.stem, opts)
        a, b = project["spectra"]
        self.assertEqual([a["condition"], b["condition"]], [-0.4, 10])
        self.assertTrue(project["notes"])
        self.assertEqual(len(b["x"]), len(x) - 1)
        self.assertNotIn(x[13], b["x"])
        np.testing.assert_allclose(a["x"], x[::-1])
        np.testing.assert_allclose(a["y"], y[::-1])
        engine.solve(project["spectra"], "batch", 0)
        for s in (a, b):
            self.assertAlmostEqual(s["params"]["c1"], 2100, places=6)
            self.assertAlmostEqual(s["params"]["w1"], 18, places=6)

    def test_reject_duplicate_wavenumbers(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "duplicate.csv"
            path.write_text("x,y\n1,2\n2,4\n3,6\n3,7\n4,8\n", encoding="utf-8")
            options = dict(start=2, x=0, ys=[1], count=1, model="pv")
            with self.assertRaises(ValueError):
                dataio.generic(path, path.stem, options)


if __name__ == "__main__":
    unittest.main()
