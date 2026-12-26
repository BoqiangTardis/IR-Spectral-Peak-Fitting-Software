"""Read CO / TEAHCO3 individual-peak templates without running Excel or Solver."""

import math
import re
from contextlib import closing
from copy import deepcopy
from pathlib import Path
from zipfile import ZipFile

from defusedxml.ElementTree import fromstring
from openpyxl import load_workbook
from openpyxl.utils import column_index_from_string, get_column_letter


# E4:E18 on a fit sheet correspond to rows 3:17 on Master.
PARAMS = "b0 b1 b2 b3 A1 c1 w1 a1 A2 c2 w2 a2 A3 c3 w3".split()
DEFAULT_FREE = ["b0", "b1", "b2", "A1", "c1", "w1"]


def _numeric(value):
    return type(value) in (int, float) and math.isfinite(value)


def _metadata(path):
    with ZipFile(path) as z:
        doc = fromstring(z.read("xl/workbook.xml"))
    sheets = [item.get("name") for item in doc.findall(".//{*}sheet")]
    if "Master" not in sheets:
        return None
    if "RawData_Truncated" in sheets:
        raw, kind = "RawData_Truncated", "co"
    elif "RawData" in sheets and any(re.match(r"TEAHCO3\s*[-\d]", s, re.I) for s in sheets):
        raw, kind = "RawData", "tea"
    elif "RawData" in sheets and any(re.match(r"wave\d+_\d{6}_exp", s, re.I) for s in sheets):
        raw, kind = "RawData", "co"
    else:
        return None

    # Only named ranges describing Solver variables are needed. Formulae and
    # external links are never evaluated. All four books use vertical ranges.
    adjustable = {}
    for item in doc.findall(".//{*}definedName"):
        index = int(item.get("localSheetId", "-1"))
        if item.get("name") != "solver_adj" or not 0 <= index < len(sheets):
            continue
        addresses = set()
        for part in (item.text or "").replace("$", "").split(","):
            m = re.fullmatch(r"([A-Z]+)(\d+)(?::\1(\d+))?", part.rsplit("!", 1)[-1])
            if m:
                col, a, b = m.groups()
                addresses.update(col + str(n) for n in range(int(a), min(18, int(b or a)) + 1))
        adjustable[sheets[index]] = addresses
    return raw, kind, adjustable


def _cells(sheet, end, width):
    return {c.coordinate: c.value for row in sheet.iter_rows(max_row=end, max_col=width)
            for c in row if c.value is not None}


def _potential(heading, label):
    if _numeric(heading):
        return round(heading, 12)
    s = re.sub(r"^TEAHCO3", "", str(label), flags=re.I)
    m = re.fullmatch(r"\s*([+-]?\d+(?:\.\d+)?)\s*V?\s*", s, re.I)
    return float(m[1]) if m else None


def _origin(formula, first_x):
    m = re.search(r"\(C\d+-(C22|[-+]?\d+(?:\.\d+)?)\)", str(formula).replace("$", ""))
    if not m:
        raise ValueError("无法识别 CO 工作表里的基线参考波数。")
    return first_x if m[1] == "C22" else float(m[1])


def _limits(formula, col, x, last):
    """Map the actual SUM range onto measured x, ignoring empty worksheet tails."""
    m = re.search(fr"{col}(\d+):{col}(\d+)", str(formula).replace("$", "").upper())
    if not m:
        raise ValueError("无法识别 CO 工作表里的拟合或积分区间。")
    lo, hi = int(m[1]), int(m[2])
    if not 22 <= lo < min(last, hi):
        raise ValueError("CO 工作表中的计算区间没有足够的数据点。")
    # Each trapezoid in column O uses the next row as its right endpoint.
    upper = min(last, hi + (col == "O"))
    return sorted([x[lo - 22], x[upper - 22]]), hi >= last


def _raw_xy(raw_rows, col):
    usable = [(row[0], row[col]) for row in raw_rows if _numeric(row[0])]
    if not any(_numeric(y) for _, y in usable):
        return None
    if len(usable) < 3 or not all(_numeric(y) for _, y in usable):
        raise ValueError("原始光谱中存在缺失或无效的吸光度。请检查原始列。")
    if any(a[0] >= b[0] for a, b in zip(usable, usable[1:])):
        raise ValueError("CO 模板需要波数按升序排列。请检查重复或倒序的波数。")
    return [x for x, _ in usable], [y for _, y in usable]


def _params(formulas, values, master):
    params, links = {"a3": 0.0}, {}
    for row, name in enumerate(PARAMS, 4):
        key = "E" + str(row)
        value = formulas.get(key)
        if isinstance(value, str) and value.startswith("=Master!"):
            address = value[8:].replace("$", "")
            links[name] = address
            value = master.get(address)
        if not _numeric(value):
            value = values.get(key)
        if not _numeric(value):
            raise ValueError(f"缺少有效的峰参数 {key}，请在 Excel 中重算并保存工作簿。")
        params[name] = value
    return params, links


def _provisional(name, x, y, template):
    """Supply a reversible starting point for a raw trace with no fitted sheet."""
    s = deepcopy(template)
    for field in ("reference", "legacyTail", "legacyEnd", "firstOrigin"):
        s.pop(field, None)
    note = "原表没有这条光谱的拟合页。参数根据邻近谱和两端数据估计，默认不参与拟合和统计。"
    s.update(name=name, sheet="RawData", condition=0.0, x=x, y=y, notes=[note],
             enabled=False, stats=False, solverEnabled=False, solverFree=[], free=DEFAULT_FREE.copy())
    slope = (y[-1] - y[0]) / (x[-1] - x[0])
    b0 = y[0] + (s["origin"] - x[0]) * slope
    peak = min(range(len(x)), key=lambda i: abs(x[i] - s["params"]["c1"]))
    s["params"].update(b0=b0, b1=slope, b2=0., b3=0., A1=y[peak] - b0 - slope * (x[peak] - s["origin"]))
    return s


def _tables(book):
    tables = []
    for name, start, end, col in [("Sheet1", 11, 19, 9), ("Sheet3", 7, 16, 9), ("Master", 62, 69, 4)]:
        if name not in book.sheetnames:
            continue
        rows = book[name].iter_rows(min_row=start, max_row=end, min_col=col, max_col=col + 1,
                                    values_only=True)
        data = [list(row) for row in rows if all(_numeric(v) for v in row)]
        if data:
            tables.append({"name": name, "columns": ["电位 (V)", "峰位 (cm⁻¹)"], "rows": data})
    return tables


def load(path):
    """Return an editable project, or None for a different workbook family."""
    meta = _metadata(path)
    if not meta:
        return None
    raw, kind, adjustable = meta
    with closing(load_workbook(path, read_only=True, keep_links=False)) as formulas, \
            closing(load_workbook(path, read_only=True, data_only=True, keep_links=False)) as cache:
        return _read(Path(path).stem, raw, kind, adjustable, formulas, cache)


def _read(name, raw, kind, adjustable, formulas, cache):
    shortened = raw == "RawData_Truncated"
    x_col, header_row = (1, 2) if shortened else (6, 10)
    data = list(cache[raw].iter_rows(min_col=x_col, min_row=header_row - 1, values_only=True))
    master = _cells(cache["Master"], 18, 32)
    master_fx = _cells(formulas["Master"], 18, 32)
    stats = re.findall(r"S(\d+):S(\d+)", str(master_fx.get("S15", "")).replace("$", ""))
    spectra, series, notes = [], [], []
    if len(data) < 5:
        return None
    missing = 0
    for sheet in formulas.worksheets:
        if not re.match(r"(?:wave|none|TEAHCO3)", sheet.title, re.I):
            continue
        fx = _cells(sheet, min(len(data) + 21, 10000), 18)
        if fx.get("D8") != "A1" or "E19" not in fx:
            continue
        m = re.search(r"!([A-Z]+)\d+$", str(fx.get("D21")).replace("$", ""))
        if not m:
            raise ValueError(f"{sheet.title} 的 D21 无法定位原始光谱。")
        index = column_index_from_string(m[1]) - x_col
        xy = _raw_xy(data[2:], index) if 0 < index < len(data[0]) else None
        if xy is None:
            missing += 1
            continue
        x, y = xy
        label = str(data[1][index]).strip()
        voltage = _potential(data[0][index], label if kind == "tea" else data[0][index])
        vals = _cells(cache[sheet.title], 22, 18)
        params, links = _params(fx, vals, master)
        origin = _origin(fx["E23"], x[0])
        first = _origin(fx["E22"], x[0])
        last = max(i for i in range(22, len(x) + 22) if "E" + str(i) in fx)
        fit, _ = _limits(fx["E19"], "J", x, last)
        area, tail = _limits(fx["R21"], "O", x, last)
        messages = []
        col = get_column_letter(index + 3)
        excluded = "not include" in str(master.get(col + "1")).lower()
        if excluded:
            messages.append("Master 标记为不纳入，默认不参加批量拟合。")
        if "#REF!" in str(fx.get("D22", "")):
            messages.append("拟合页开头引用损坏，已按原始表的波数逐行读取吸光度。")
        provisional = False
        for key in ("w1", "w2", "w3"):
            if params[key] <= 0:
                provisional = True
                params[key] = abs(params[key]) or 20.
                messages.append(f"{key} 非正，已设临时宽度，默认不参与拟合或统计。")
        master_free = [key for key, addr in links.items() if addr in adjustable.get("Master", ())]
        local = [key for n, key in enumerate(PARAMS, 4)
                 if f"E{n}" in adjustable.get(sheet.title, ())]
        selected = any(int(a) <= index + 2 <= int(b) for a, b in stats) if stats else not excluded
        s = {
            "name": label, "sheet": sheet.title, "condition": voltage, "x": x, "y": y,
            "origin": origin, "fit": fit, "area": area, "params": params, "models": ["gauss"] * 3,
            "free": local if kind == "tea" and local else DEFAULT_FREE.copy(), "shared": [],
            "solverFree": master_free, "solverEnabled": bool(master_free) and not provisional,
            "individualFree": local, "enabled": not (excluded or provisional),
            "stats": selected and not provisional, "notes": messages,
        }
        if first != origin:
            s["firstOrigin"] = first
            messages.append(f"首点沿用原表的基线参考波数 {first:g}，其余点用 {origin:g} cm⁻¹。")
        if tail and f"O{last}" in fx:
            s.update(legacyTail=True, legacyEnd=x[last - 22])
        if _numeric(vals.get("E19")):
            s["reference"] = {"sse": vals["E19"], "areas": [
                vals[k] if _numeric(vals.get(k)) else None for k in ("R21", "R22")]}
        series.append(index)
        spectra.append(s)
    if not spectra:
        return None
    project = {"name": name, "kind": kind, "spectra": spectra, "notes": notes}
    if _numeric(master.get("C18")):
        interval = re.search(r"SUM\(([A-Z]+)18:([A-Z]+)18\)", str(master_fx.get("C18")).replace("$", ""))
        if interval:
            lo, hi = map(column_index_from_string, interval.groups())
            project["masterSse"] = master["C18"]
            for item, col_idx in zip(spectra, series):
                item["masterTerm"] = lo <= col_idx + 3 <= hi
    if missing:
        notes.append(f"已跳过 {missing} 个没有实测数据的占位页。")
    if stats:
        notes.append("面积统计沿用 Master 中的统计范围，其中可能包含标记为不纳入拟合的光谱。")
    if master.get("C18") == "#DIV/0!":
        notes.append("Master 的总误差包含无数据页，Excel 出现除零错误。请按需要勾选光谱后重新计算。")
    elif shortened and master_fx.get("C18") == "=SUM(G18:Q18)":
        notes.append("Master 总误差只包含部分光谱。这里可分别勾选全部有数据的光谱。")
    elif master_fx.get("C18") == "=SUM(D18:N18)" and any(not s["enabled"] for s in spectra):
        notes.append("Master 总误差包括所有光谱。这里按原表的手动标注，默认排除不纳入项。")
    if kind == "tea":
        project["tables"] = _tables(cache)
        notes.append("拟合参数取自各电位的工作表。Master 的求解变量与实际拟合脱节，部分引用已损坏。附表为原始记录。")
        notes.append("原表末段面积可能将空白波数按零处理，与实测区间积分略有差异。")
        if 1 not in series and _potential(None, data[1][1]) == 0:
            xy = _raw_xy(data[2:], 1)
            if xy:
                spectra.append(_provisional(str(data[1][1]), *xy, spectra[0]))
                notes.append("缺少拟合页的光谱已附在末尾，默认不参与拟合和统计。")
    else:
        notes.append("默认拟合二次基线和第一峰的峰高、峰位、宽度。原表 Master 的求解设置只调整一条光谱。")
    if shortened:
        whole = next((s for s in cache.worksheets if s.title.startswith("All_Raw_Data")), None)
        if whole is not None:
            rows = list(whole.iter_rows(min_row=3, values_only=True))
            extra = []
            for s, index in zip(spectra, series):
                xy = _raw_xy(rows, index)
                if xy:
                    item = deepcopy(s)
                    item.update(x=xy[0], y=xy[1], sheet=whole.title)
                    extra.append(item)
            if extra:
                project["groups"] = [{"name": "完整波数范围", "spectra": extra}]
    return project
