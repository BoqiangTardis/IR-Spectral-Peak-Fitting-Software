"""Check the end-user XLSX export in memory with synthetic spectra."""
from copy import deepcopy
from io import BytesIO
import unittest

from openpyxl import load_workbook

from engine import evaluate
from reports import report


def trace(name, condition):
    return dict(
        name=name, x=[1., 2., 3., 4., 5., 6.], y=[0., 0.1, 0.4, 0.6, 0.2, 0.1],
        fit=[2., 5.], area=[2., 6.], origin=4., condition=condition,
        params=dict(b0=0.1, b1=0.01, b2=0., b3=0.,
                    A1=1., c1=4., w1=2., a1=0.3, A2=-0.1, c2=3., w2=3., a2=0.),
        shared=["w1"], free=["A1", "A2", "w1"], models=["pv", "gauss"],
        bounds={"A1": [0, 10]}, enabled=True, stats=True,
    )


class TestExports(unittest.TestCase):
    def _book(self, project, group=0):
        result = load_workbook(BytesIO(report(project, group)), keep_links=False)
        self.addCleanup(result.close)
        return result

    def test_curves_and_signed_areas(self):
        s = trace("synthetic", 0.4)
        expected = evaluate(s)
        w = self._book({"spectra": [s]})
        self.assertAlmostEqual(w["拟合结果"]["G5"].value, expected["sse"])
        self.assertAlmostEqual(w["拟合结果"]["L5"].value, sum(expected["areas"]))
        self.assertLess(w["分峰参数"]["J6"].value, 0)
        rows = list(w["曲线 01"].values)
        for label, value in [
                ("峰 1 Δ面积", expected["areas"][0]),
                ("峰 2 Δ面积", expected["areas"][1]),
                ("峰 1 L Δ面积", expected["partAreas"][0]["L"]),
                ("峰 1 G Δ面积", expected["partAreas"][0]["G"]),
                ("扣基线实测 Δ面积", expected["rawArea"])]:
            j = rows[3].index(label)
            self.assertIsNone(rows[4][j])
            self.assertIsNone(rows[-1][j])
            self.assertAlmostEqual(sum(r[j] for r in rows[5:-1]), value)
        self.assertAlmostEqual(rows[6][rows[3].index("基线 + 峰 1")],
                               expected["base"][2] + expected["peaks"][0][2])
        self.assertEqual(w["拟合结果"].freeze_panes, "C5")
        self.assertEqual(len(w["光谱图"]._charts), 1)

    def test_pseudo_voigt_components_and_baseline_errors(self):
        mixed = trace("mixed", 1)
        pair = trace("pair", 2)
        pair["models"][1] = "pv"
        pair["params"]["a2"] = 0.6
        pair["bg"] = [[1, 2], [5, 6]]
        w = self._book({"spectra": [mixed, pair]})
        for i, s in enumerate([mixed, pair], 1):
            expected = evaluate(s)
            rows = list(w[f"曲线 {i:02}"].values)
            squared_errors = 0.
            for j, row in enumerate(rows[4:]):
                current = dict(zip(rows[3], row))
                base = expected["base"][j]
                self.assertAlmostEqual(current["(实测 − 基线)²"], (s["y"][j] - base) ** 2)
                if current["基线区间"] == "是":
                    squared_errors += current["(实测 − 基线)²"]
                for key in ("L", "G"):
                    expected_sum = sum(p[key][j] for p in expected["parts"] if key in p)
                    self.assertAlmostEqual(current[f"基线 + Σ{key}"], base + expected_sum)
            self.assertAlmostEqual(squared_errors, expected["bgSse"])

    def test_baseline_only_and_source_master_selection(self):
        a, b, c = trace("a", 1), trace("b", 2), trace("c", 3)
        a.update(masterTerm=True, enabled=False)
        b.update(masterTerm=False)
        c.update(masterTerm=True, stats=False)
        for i, s in enumerate((a, b, c)):
            s.update(models=[], shared=[], free=["b0"], bounds={},
                     params=dict(b0=i / 10, b1=0., b2=0., b3=0.))
        expected = evaluate(a)["sse"] + evaluate(c)["sse"]
        w = self._book({"spectra": [a, b, c], "masterSse": 0.25})
        self.assertNotIn("分峰参数", w.sheetnames)
        self.assertNotIn("基线 + ΣG", list(w["曲线 01"].values)[3])
        self.assertEqual(w["拟合结果"]["L5"].value, 0)
        notes = dict(list(w["说明"].values)[4:])
        self.assertAlmostEqual(notes["原表 Master 求和范围的 SSE"], expected)
        self.assertAlmostEqual(notes["导入时原表 Master SSE"], 0.25)
        self.assertAlmostEqual(notes["Master SSE 差值（当前 − 导入时）"], expected - 0.25)
        w = self._book({"spectra": [a, trace("with peaks", 4)]})
        self.assertIsNone(w["拟合结果"]["M5"].value)
        self.assertEqual(w["拟合结果"]["M6"].value, 4)
        self.assertNotIn("导入时原表 Master SSE", dict(list(w["说明"].values)[4:]))

    def test_input_strings_stay_text(self):
        s = trace("=1+1", None)
        s["notes"] = ["#REF!", "text\x07"]
        w = self._book({"name": "=NOW()", "spectra": [s]})
        self.assertEqual(w["拟合结果"]["A2"].value, "=NOW()")
        self.assertEqual(w["拟合结果"]["B5"].value, "=1+1")
        for sheet in w:
            for row in sheet:
                for cell in row:
                    self.assertNotIn(cell.data_type, ("e", "f"))

    def test_mixed_shapes_widths_and_provenance(self):
        a, b, c = trace("PV and skew", 1), trace("Lorentz", 2), trace("Gaussian", 3)
        a["params"]["a2"] = .4
        b.update(source="=my data.csv", xColumn="C", yColumn="D", sourceRows=[3, 8],
                 transposed=True, stage="已拟合")
        for s, shape, height in [(b, "lorentz", -2.), (c, "gauss", 4.)]:
            s.update(models=[shape], free=["A1"])
            s["params"].update(A1=height, a1=0.)
            for k in "Acwa":
                del s["params"][k + "2"]
        w = self._book({"spectra": [a, b, c]})

        def data(sheet):
            rows = list(w[sheet].values)
            return [dict(zip(rows[3], r)) for r in rows[4:]]

        summary = data("拟合结果")
        for r, s in zip(summary, (a, b, c)):
            widths = evaluate(s)["fwhm"]
            for i, width in enumerate(widths, 1):
                self.assertAlmostEqual(r[f"峰 {i} FWHM (cm⁻¹)"], width)
                self.assertAlmostEqual(r[f"峰 {i} HWHM (cm⁻¹)"], width/2)
        for k in ("峰 2 峰位 (cm⁻¹)", "峰 2 面积", "峰 2 FWHM (cm⁻¹)", "峰 2 HWHM (cm⁻¹)"):
            self.assertIsNone(summary[1][k])
        self.assertEqual(summary[1]["处理阶段"], "已拟合")
        peaks = data("分峰参数")
        self.assertEqual(peaks[0]["A 含义"], "全谱面积")
        self.assertEqual(peaks[2]["A 含义"], "峰高")
        self.assertEqual(peaks[2]["峰型"], "洛伦兹")
        self.assertEqual(peaks[2]["FWHM (cm⁻¹)"], 2.)
        self.assertEqual(peaks[2]["HWHM (cm⁻¹)"], 1.)
        self.assertIsNone(peaks[2]["a 或 mL"])
        self.assertAlmostEqual(peaks[1]["FWHM (cm⁻¹)"], evaluate(a)["fwhm"][1])
        self.assertNotAlmostEqual(peaks[1]["FWHM (cm⁻¹)"], a["params"]["w2"])
        source = data("拟合设置")[1]
        self.assertEqual([source[k] for k in ("数据来源", "波数列 X", "信号列 Y", "转置读取",
                                               "读取行范围", "处理阶段")],
                         ["=my data.csv", "C", "D", "是", "3–8", "已拟合"])
        stats = {r["指标"]: r for r in data("统计与趋势")}
        self.assertEqual(stats["峰 1 峰高 A"]["样本数"], 2)
        self.assertEqual(stats["峰 1 峰高 A"]["均值"], 1.)
        self.assertEqual(stats["峰 1 全谱面积 A"]["样本数"], 1)
        self.assertEqual(stats["峰 1 FWHM (cm⁻¹)"]["样本数"], 3)
        self.assertEqual(stats["峰 2 FWHM (cm⁻¹)"]["样本数"], 1)
        self.assertEqual(stats["峰 2 峰位 (cm⁻¹)"]["样本数"], 1)
        self.assertAlmostEqual(stats["峰 1 HWHM (cm⁻¹)"]["均值"],
                               stats["峰 1 FWHM (cm⁻¹)"]["均值"]/2)
        self.assertIn("洛伦兹", dict(list(w["说明"].values)[4:]))

    def test_group_and_statistics_independent_of_fit(self):
        a, b, c = trace("a", -1), trace("b", 0), trace("c", 1)
        b["enabled"] = False
        b["params"]["c1"] = 6
        c["stats"] = False
        project = {"spectra": [c], "groups": [{"name": "second", "spectra": [a, b, c]}]}
        w = self._book(project, 1)
        metrics = {row[0]: row for row in list(w["统计与趋势"].values)[4:]}
        center = metrics["峰 1 峰位 (cm⁻¹)"]
        self.assertEqual(center[1:3], (2, 5))
        self.assertEqual(center[7:10], (2, 6, None))
        self.assertEqual(w["拟合结果"]["B5"].value, "a")
        self.assertRaises(ValueError, report, project, -1)
        self.assertRaises(ValueError, report, project, 2)

    def test_recalculate_only_replicate_tables(self):
        t = {"name": "area", "n": 2, "columns": [f"x{i}" for i in range(16)],
             "rows": [["wave", 0, 1, 2] + [None] * 6 + [3, -4, 7, 2, 0, 0]]}
        original = deepcopy(t)
        w = self._book({"kind": "summary", "tables": [t]})
        self.assertEqual(w["area"]["I5"].value, 4)
        self.assertEqual(t, original)
        t = {"name": "data", "columns": ["x", "y"], "rows": [[1, 4], [2, 6]]}
        w = self._book({"kind": "tea", "tables": [t]})
        self.assertEqual(w["data"]["B5"].value, 4)
        self.assertEqual(w["统计与趋势"]["H5"].value, 2)


if __name__ == "__main__":
    unittest.main()
