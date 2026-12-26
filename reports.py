"""Portable, numeric XLSX reports for the offline application.

Export the current state, never run a solver or follow workbook links. All
user-controlled strings are explicitly written as text. Chart references only
use local worksheet coordinates created below.
"""
from collections import defaultdict
from copy import deepcopy
from io import BytesIO
from math import isfinite
from numbers import Real
import re
from statistics import mean, stdev
import unicodedata

import numpy as np
from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.chart import Reference, ScatterChart, Series
from openpyxl.styles import Alignment, Font, NamedStyle, PatternFill
from openpyxl.utils import get_column_letter

from engine import arrays, bg_mask, evaluate, window
from globalfits import recalc


_BAD = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")
_COLORS = ("496276", "00857A", "9C6C31", "6F64BC", "CA605D", "2F80AB")
_FIRST = 5
_SHAPES = {"gauss": "高斯", "pv": "伪 Voigt", "lorentz": "洛伦兹"}


def _text(v):
    return _BAD.sub("", str(v))[:32767]


def _width(v):
    return sum(2 if unicodedata.east_asian_width(c) in "FW" else 1 for c in _text(v))


def _numeric(v):
    return isinstance(v, Real) and not isinstance(v, bool) and isfinite(v)


def _cell(ws, value, style=None):
    if value is None:
        return None
    if isinstance(value, (bool, np.bool_)):
        value = "是" if value else "否"
    if isinstance(value, Real):
        if not isfinite(value):
            return None
        cell = WriteOnlyCell(ws, value)
        if value and (abs(value) < 0.0001 or abs(value) >= 1e8):
            cell.number_format = "0.00000000E+00"
        elif value != int(value):
            cell.number_format = "0.0########"
    else:
        cell = WriteOnlyCell(ws, _text(value))
        # Excel error codes and strings starting with '=' must stay literal.
        cell.data_type = "s"
    if style is not None:
        cell.style = style
    return cell


def _styles(wb):
    for name, color, size, bold in [
        ("heading", "133A48", 14, True),
        ("label", "FFFFFF", 10, True),
        ("note", "304B5A", 10, False)
    ]:
        style = NamedStyle(name=name)
        style.font = Font(name="Microsoft YaHei", size=size, bold=bold, color=color)
        style.alignment = Alignment(vertical="center", wrap_text=name == "note",
                                    horizontal="center" if name == "label" else "left")
        if name == "label":
            style.fill = PatternFill("solid", fgColor="24576A")
        wb.add_named_style(style)


def _sheet(wb, name, title, columns, count, widths=(), freeze="B5"):
    clean = re.sub(r"[/\\:*?\[\]']", "_", _text(name)).strip()[:31] or "数据"
    used = {t.casefold() for t in wb.sheetnames}
    base, suffix = clean, 1
    while clean.casefold() in used:
        suffix += 1
        clean = base[:30 - len(str(suffix))] + " " + str(suffix)
    ws = wb.create_sheet(clean)
    ws.sheet_view.showGridLines = False
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.print_title_rows = "1:4"
    ws.freeze_panes = freeze
    ws.sheet_format.defaultRowHeight = 18
    ws.row_dimensions[2].height = 26
    ws.row_dimensions[4].height = 24
    for i, h in enumerate(columns):
        size = max(_width(h) + 5, widths[i] if i < len(widths) else 19)
        ws.column_dimensions[get_column_letter(i + 1)].width = min(100, size)
    if count:
        ws.auto_filter.ref = f"A4:{get_column_letter(len(columns))}{count + 4}"
    ws.append([])
    ws.append([_cell(ws, title, "heading")])
    ws.append([])
    ws.append([_cell(ws, v, "label") for v in columns])
    return ws


def _row(ws, values):
    ws.append([_cell(ws, v) for v in values])


def _chart(gallery, number, source, title, xcol, series, n, xlabel, ylabel, *,
           points=False, start=0, limits=None):
    """Attach editable native XY series, preserving irregular X spacing."""
    if not n or not series:
        return
    plot = ScatterChart()
    plot.title = _text(title)[:100]
    plot.scatterStyle = "marker" if points else "lineMarker"
    plot.width, plot.height = 20.6, 11.2
    plot.x_axis.title, plot.y_axis.title = _text(xlabel), _text(ylabel)
    plot.x_axis.tickLblPos = "low"
    plot.y_axis.tickLblPos = "low"
    plot.legend.position = "b"
    if limits is not None:
        plot.x_axis.scaling.min, plot.x_axis.scaling.max = limits

    def ref(col):
        return Reference(source, min_col=col, min_row=_FIRST + start, max_row=n + _FIRST + start - 1)

    for i, (col, label) in enumerate(series):
        line = Series(ref(col), ref(xcol), title=_text(label)[:60])
        color = _COLORS[i % len(_COLORS)]
        if points or i == 0:
            line.marker.symbol = "circle"
            line.marker.size = 5 if points else 3
            line.marker.graphicalProperties.solidFill = color
            line.marker.graphicalProperties.line.noFill = True
            line.graphicalProperties.line.noFill = True
        else:
            line.graphicalProperties.line.solidFill = color
            line.graphicalProperties.line.width = 22000 if i == 1 else 14500
            line.marker.symbol = "none"
            if i > 1:
                line.graphicalProperties.line.prstDash = "dash"
        line.smooth = False
        plot.series.append(line)
    gallery.add_chart(plot, f"{'A' if number % 2 == 0 else 'N'}{2 + 23 * (number // 2)}")


def _steps(x, y, area):
    """An increment is stored on its left endpoint, with no synthetic tail."""
    steps = np.diff(x) * (y[:-1] + y[1:]) * 0.5
    return [v if inside else None for v, inside in zip(steps, area[:-1] & area[1:])] + [None]


def _curve_sheet(wb, number, s, result, isotope):
    x, y, _ = arrays(s)
    mask = window(x, s["area"])
    base, peaks = result["base"], result["peaks"]
    cols = {
        "波数 (cm⁻¹)": x, "实测": y, "拟合": result["fitY"], "基线": base,
        "残差": result["residual"], "残差²": result["residual"] ** 2,
        "实测减基线": result["corrected"], "拟合区间": window(x, s["fit"]),
        "基线区间": bg_mask(x, s), "积分区间": mask,
        "扣基线实测 Δ面积": _steps(x, result["corrected"], mask),
        "(实测 − 基线)²": result["corrected"] ** 2
    }
    series = [(2, "实测"), (3, "拟合"), (4, "基线")]
    for i, (peak, parts) in enumerate(zip(peaks, result["parts"]), 1):
        label = f"峰 {i}"
        cols[label] = peak
        cols["基线 + " + label] = base + peak
        if np.any(peak):
            series.append((len(cols), "基线 + " + label))
        cols[label + " Δ面积"] = _steps(x, peak, mask)
        for k, values in parts.items():
            cols[f"{label} {k}"] = values
            cols[f"{label} {k} Δ面积"] = _steps(x, values, mask)
    # Only weighted components of pseudo-Voigt peaks contribute to these
    # totals. A separate Gaussian peak in a mixed model is not a G component.
    for key in ("L", "G"):
        contributions = [p[key] for p in result["parts"] if key in p]
        if contributions:
            cols[f"基线 + Σ{key}"] = base + sum(contributions)
    if isotope and len(peaks) >= 3:
        cols["拟合 − (基线 + 峰 3)"] = result["fitY"] - (base + peaks[2])
        cols["峰 1 − 峰 3"] = peaks[0] - peaks[2]
        cols["峰 2 − 峰 3"] = peaks[1] - peaks[2]
    ws = _sheet(wb, f"曲线 {number:02}", s["name"], cols, len(x))
    for row in zip(*cols.values()):
        _row(ws, row)
    return ws, series


def _stats(entries):
    """Mean and sample SD over selected values, OLS over valid (x,y) pairs."""
    ys = [float(y) for x, y in entries if _numeric(y)]
    pairs = [(float(x), float(y)) for x, y in entries if _numeric(x) and _numeric(y)]
    slope = offset = r2 = None
    if len(pairs) >= 2:
        x, y = np.array(pairs).T
        dx, dy = x - x.mean(), y - y.mean()
        if np.ptp(x) > 0:
            slope = (dx @ dy) / (dx @ dx)
            offset = y.mean() - slope * x.mean()
            if len(pairs) > 2 and np.ptp(y) > 0:
                r2 = 1 - np.sum((dy - slope * dx) ** 2) / (dy @ dy)
    return [len(ys), mean(ys) if ys else None, stdev(ys) if len(ys) > 1 else None,
            min(ys, default=None), max(ys, default=None), len(pairs), slope, offset, r2]


def _condition(kind, spectra):
    if kind == "demo" or (kind in ("hod", "voigt") and
                          any(s["name"].endswith(("PER", "D2O")) for s in spectra)):
        return "组成 (%)"
    if kind in ("co", "tea", "hod"):
        return "电位 (V)"
    return "实验条件"


def _study(wb, kind, title, spectra, results, stats, notes, master_sse=None):
    n = len(spectra)
    count = max(len(s["models"]) for s in spectra)
    xlabel = _condition(kind, spectra)
    common = ["序号", "光谱", xlabel]
    metrics = ["SSE", "RMSE", "R²", "基线 SSE", "实测扣基线面积", "分峰面积总和"]
    keys = ["sse", "rmse", "r2", "bgSse", "rawArea", "total"]
    centers = [f"峰 {i} 峰位 (cm⁻¹)" for i in range(1, count + 1)]
    areas = [f"峰 {i} 面积" for i in range(1, count + 1)]
    full = [f"峰 {i} FWHM (cm⁻¹)" for i in range(1, count + 1)]
    half = [f"峰 {i} HWHM (cm⁻¹)" for i in range(1, count + 1)]
    measures = metrics + centers + areas + full + half
    head = common + ["参与拟合", "参与统计", "拟合点数"] + measures + ["处理阶段"]
    widths = [10, max(18, max(_width(s["name"]) for s in spectra) + 5)]
    main = _sheet(wb, "拟合结果", title, head, n, widths, "C5")
    main.sheet_properties.tabColor = "176C78"
    gallery = wb.create_sheet("光谱图")
    gallery.sheet_view.showGridLines = False
    gallery.sheet_format.defaultColWidth = 9
    gallery.sheet_format.defaultRowHeight = 15
    peak_sheet = _sheet(wb, "分峰参数", "各峰参数与区间积分", common + [
        "峰序号", "峰型", "A", "c (cm⁻¹)", "w (cm⁻¹)", "a 或 mL", "积分面积",
        "洛伦兹面积", "高斯分量面积", "原表末端算法面积", "导入时原表面积",
        "FWHM (cm⁻¹)", "HWHM (cm⁻¹)", "A 含义"],
        sum(len(s["models"]) for s in spectra), widths, "C5") if count else None
    settings = _sheet(wb, "拟合设置", "基线系数与计算区间 (cm⁻¹)", common + [
        "基线原点", "首点特殊原点", "b0", "b1", "b2", "b3", "拟合起点", "拟合终点",
        "积分起点", "积分终点", "基线拟合区间", "源工作表", "导入时原表 SSE",
        "原 Solver 选择", "Master 可调参数", "单谱可调参数", "计入原表 Master 求和",
        "数据来源", "波数列 X", "信号列 Y", "转置读取", "读取行范围", "处理阶段",
        "手填起始波数 (cm⁻¹)", "手填步长 (cm⁻¹)"],
        n, widths + [20] * 11 + [60, 40, 24, 19, 60, 60, 26, 60], "C5")
    controls = _sheet(wb, "参数约束", "参数值、可调状态和共享范围", [
        "序号", "光谱", "参数", "当前值", "可调", "共享", "共享范围", "自定下限", "自定上限"],
        sum(len(s["params"]) for s in spectra), widths, "C5")
    charts = 0
    if len({s.get("condition") for s in spectra if _numeric(s.get("condition"))}) >= 2:
        for j, (cols, name) in enumerate([(centers, "峰位 (cm⁻¹)"), (areas, "面积")]):
            visible = [(7 + len(keys) + j * count + k, label) for k, label in enumerate(cols)
                       if any(len(r["peaks"]) > k and np.any(r["peaks"][k]) for r in results)]
            _chart(gallery, charts, main, f"{name}与{xlabel}", 3, visible, n,
                   xlabel, name, points=True)
            charts += bool(visible)
    for i, (s, result) in enumerate(zip(spectra, results), 1):
        p = s["params"]
        prefix = [i, s["name"], s.get("condition")]
        enabled, selected = s.get("enabled", True), s.get("stats", True)
        stage = s.get("stage")
        # Each metric group occupies count columns. Missing peak slots must
        # remain blank even if the next metric has valid values.
        padding = [None]*(count-len(s["models"]))
        values = [result[k] for k in keys] + [
            p[f"c{k + 1}"] if k < len(s["models"]) else None for k in range(count)
        ] + result["areas"] + padding + result["fwhm"] + padding + [
            width / 2 for width in result["fwhm"]
        ] + padding
        _row(main, prefix + [enabled, selected, result["n"]] + values + [stage])
        if selected:
            for label, value in zip(measures, values):
                if _numeric(value):
                    stats[label].append((prefix[2], value))
        for k, model in enumerate(s["models"], 1):
            parts = result["partAreas"][k - 1]
            old = s.get("reference", {}).get("areas", [])
            legacy = s.get("legacyTail") and abs(s["area"][1] - s["legacyEnd"]) < 1e-7
            compatible = result["compatible"][k - 1] if legacy and k <= 2 else None
            width = result["fwhm"][k - 1]
            meaning = "全谱面积" if model == "pv" else "峰高"
            _row(peak_sheet, prefix + [k, _SHAPES[model],
                 *(p[f"{key}{k}"] for key in "Acw"), None if model == "lorentz" else p[f"a{k}"],
                 result["areas"][k - 1], parts.get("L"), parts.get("G"), compatible,
                 old[k - 1] if k <= len(old) else None, width, width/2, meaning])
            if selected:
                fields = [("A", f"{meaning} A")]
                if model == "gauss":
                    fields += [("w", "高斯 w (cm⁻¹)"), ("a", "偏斜 a (cm)")]
                elif model == "pv":
                    fields.append(("a", "洛伦兹占比 mL"))
                for key, label in fields:
                    stats[f"峰 {k} {label}"].append((prefix[2], p[f"{key}{k}"]))
                for key, value in parts.items():
                    stats[f"峰 {k} {key} 面积"].append((prefix[2], value))
        intervals = s.get("bg") or [s["fit"]]
        _row(settings, prefix + [s["origin"], s.get("firstOrigin"),
             *(p[f"b{j}"] for j in range(4)), *s["fit"], *s["area"],
             "，".join(f"{a} 至 {b}" for a, b in intervals), s.get("sheet"),
             s.get("reference", {}).get("sse"), s.get("solverEnabled"),
             ", ".join(s.get("solverFree", [])), ", ".join(s.get("individualFree", [])),
             s.get("masterTerm"), s.get("source"), s.get("xColumn"), s.get("yColumn"),
             s.get("transposed"), "–".join(map(str, s.get("sourceRows") or [])), stage,
             s.get("x0"), s.get("step")])
        for key in sorted(p, key=lambda k: (k[0] != "b", k[1:], k[0])):
            shared = key in s.get("shared", [])
            group = s.get("links", {}).get(key, "全部共享谱") if shared else None
            _row(controls, prefix[:2] + [key, p[key], key in s["free"], shared, group,
                 *s.get("bounds", {}).get(key, [None, None])])
        for message in s.get("notes", []):
            notes.append((s["name"], message))
        if s.get("excelMix") and "pv" in s["models"]:
            notes.append((s["name"], "沿用原表 mL ≥ 0。mL 超过 1 时，高斯分量的权重为负。"))
        curve, series = _curve_sheet(wb, i, s, result, kind == "isotope" and i == 2)
        # Focus on the fitted band, especially for a narrow isotope peak whose
        # full raw trace is hundreds of wavenumbers wider than the fit window.
        x = np.asarray(s["x"])
        lo, hi = s["fit"]
        margin = (hi - lo) * 0.15
        start, stop = np.searchsorted(x, lo - margin), np.searchsorted(x, hi + margin, side="right")
        _chart(gallery, charts, curve, f"{i:02}   {s['name']}", 1, series,
               stop - start, "波数 (cm⁻¹)", "信号", start=start, limits=(x[start], x[stop - 1]))
        charts += 1
    terms = [r["sse"] for s, r in zip(spectra, results) if s.get("masterTerm") is True]
    if terms:
        current = sum(terms)
        notes.append(("原表 Master 求和范围的 SSE", current))
        if _numeric(master_sse):
            notes.append(("导入时原表 Master SSE", master_sse))
            notes.append(("Master SSE 差值（当前 − 导入时）", current - master_sse))
    notes.extend([
        ("全部光谱 SSE 之和", sum(r["sse"] for r in results)),
        ("勾选拟合的光谱 SSE 之和", sum(r["sse"] for s, r in zip(spectra, results) if s.get("enabled", True))),
        ("拟合残差", "残差为实测减拟合。SSE 只对拟合区间内的残差平方求和，基线 SSE 只计算基线区间。"),
        ("图谱范围", "光谱图显示拟合区间及两侧各 15% 的邻域。各曲线页保留全部实测点。"),
        ("面积", "Δ面积为这一点与下一点之间的有符号梯形面积，两点都必须在积分区间内。面积单位为信号单位乘以 cm⁻¹。"),
        ("基线", "以 z 表示波数减去基线原点。基线等于 b0 + b1·z + b2·z² + b3·z³。"),
        ("高斯", "A 为峰高，a 为不对称参数，w 沿用原表定义。峰形为 A·exp(−e·[(x−c)·(1+exp(a·(x−c)))/(2w)]²)。"),
        ("洛伦兹", "A 为带符号峰高，w 为半高全宽。峰形为 A / [1 + 4((x−c)/w)²]，无偏斜或混合参数。"),
        ("伪 Voigt", "A 为全谱有符号面积，w 为半高全宽。mL 为洛伦兹比例，L 和 G 为加权后的洛伦兹和高斯分量。"),
        ("半高宽", "FWHM 是分峰两侧半峰高位置之差，HWHM 取 FWHM 的一半。偏斜高斯的左右半宽可能不同，HWHM 是两侧的平均值。"),
        ("分峰统计", "按峰序号匹配，缺失的峰不计入统计。峰高 A 和全谱面积 A 分开计算。比较不同光谱前，请确认峰序号对应同一条谱带。"),
        ("导入区域", "转置读取时，列号和行范围指转置后的预览区域。只有信号列时，波数由手填起始值和步长生成。"),
        ("约束", "宽度始终为正。伪 Voigt 的 mL 默认范围为 0 至 1，原表模式另列。共享范围只在全局拟合时生效。")
    ])
    if kind == "isotope" and n > 1 and len(spectra[0]["models"]) >= 3 and spectra[1]["models"]:
        notes.append(("同位素位移 (cm⁻¹)", spectra[0]["params"]["c3"] - spectra[1]["params"]["c1"]))
    return gallery, charts


def report(project, group=0):
    """Return bytes for the selected group. Additional groups are one-based."""
    if group < 0 or group > len(project.get("groups", [])):
        raise ValueError("所选光谱组不存在。")
    series = project["groups"][group - 1] if group else project
    kind = project.get("kind", "data")
    title = project.get("name", "光谱拟合") + ("   " + series["name"] if group else "")
    spectra = series.get("spectra", [])
    tables = project.get("tables", [])
    if not spectra and not tables:
        raise ValueError("没有可导出的光谱或数据表。")
    if any(len(s["x"]) > 1048572 for s in spectra):
        raise ValueError("光谱行数超过 Excel 单页上限。请截取波数范围后重试。")
    results = [evaluate(s) for s in spectra]
    wb = Workbook(write_only=True)
    _styles(wb)
    stats = defaultdict(list)
    notes = [("项目", title), ("导出说明", "此文件保存导出时的数值。请在拟合程序中调整参数并重新导出。")]
    notes.extend(("项目说明", note) for note in project.get("notes", []))
    gallery, charts = None, 0
    if spectra:
        gallery, charts = _study(wb, kind, title, spectra, results, stats, notes, project.get("masterSse"))
    for table in tables:
        if kind == "summary":
            table = recalc(deepcopy(table))
        rows, columns = table["rows"], table["columns"]
        ws = _sheet(wb, table["name"], f"{table['name']}   {title}", columns, len(rows))
        for row in rows:
            _row(ws, row)
        if gallery is None:
            gallery = wb.create_sheet("趋势图")
            gallery.sheet_view.showGridLines = False
            gallery.sheet_format.defaultColWidth = 9
        plots = [(1, [2, 3], "峰位 (cm⁻¹)"), (1, [4, 6, 8], "面积")] if kind == "summary" else [
            (0, [1], "峰位 (cm⁻¹)")]
        for x, ys, label in plots:
            if not rows or len(columns) <= max(ys):
                continue
            _chart(gallery, charts, ws, f"{table['name']}   {label}", x + 1,
                   [(i + 1, columns[i]) for i in ys], len(rows), columns[x], label, points=True)
            charts += 1
            for y in ys:
                stats[f"{table['name']}   {columns[y]}"] = [(r[x], r[y]) for r in rows]
    if stats:
        summary = _sheet(wb, "统计与趋势", "选中光谱与附表的统计结果", [
            "指标", "样本数", "均值", "样本标准差", "最小值", "最大值",
            "回归点数", "斜率", "截距", "回归 R²"], len(stats), [45])
        for label, entries in stats.items():
            _row(summary, [label, *_stats(entries)])
        wb.move_sheet(summary.title, offset=2 - wb.index(summary))
        notes.append(("统计与趋势", "光谱统计仅包括勾选参与统计的记录。附表单独统计。线性回归以实验条件为 x、指标为 y，忽略缺失的数值对。"))
    info = _sheet(wb, "说明", "计算方法与数据来源", ["项目", "说明或数值"], len(notes), [40, 98])
    for n, (label, value) in enumerate(notes, _FIRST):
        info.row_dimensions[n].height = min(400, 19 * max(
            1, (_width(value) + 80) // 81, (_width(label) + 32) // 33))
        info.append([_cell(info, label, "note"), _cell(info, value, None if _numeric(value) else "note")])
    buffer = BytesIO()
    wb.save(buffer)
    return buffer.getvalue()
