"""Read the HOD height-Gaussian and area-pseudo-Voigt Excel templates.

Inspect both formulas and cached values without executing workbook content.
In particular, SUM(J22:J491) may include empty rows at either end, and a
trapezoid in row n uses the points in rows n and n+1.
"""

from math import isfinite
from pathlib import Path
import posixpath
import re
from statistics import median
from zipfile import ZipFile

from defusedxml import ElementTree as ET
from openpyxl.utils import get_column_letter, range_boundaries


PARAMS = "b0 b1 b2 b3 A1 c1 w1 a1 A2 c2 w2 a2 A3 c3 w3".split()


def _num(value):
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    return n if isfinite(n) else None


def _sheet(book, member, strings, detail=False):
    data, formulas, absolute = {}, {}, {}
    root = ET.fromstring(book.read(member))
    for row in root.iterfind(".//{*}row"):
        skip = detail and int(row.get("r")) > 22
        for cell in row.iterfind("{*}c"):
            key = cell.get("r")
            if skip and key[0] not in "EJOP":
                continue
            v = cell.findtext("{*}v")
            if cell.get("t") == "s":
                v = strings[int(v)]
            elif cell.get("t") == "inlineStr":
                v = "".join(cell.find("{*}is").itertext())
            if v is not None:
                data[key] = v
            node = cell.find("{*}f")
            if node is not None:
                f = node.text or ""
                # A shared formula's followers contain only a shared index.
                # Absolute Master links do not shift when copied across spectra.
                if node.get("t") == "shared" and not detail:
                    if re.fullmatch(r"\$[A-Z]+\$\d+", f):
                        absolute[node.get("si")] = f
                    elif not f:
                        f = absolute.get(node.get("si"), "")
                formulas[key] = f.upper().replace("$", "").replace(" ", "")
    return data, formulas


def _solver(workbook, master_id):
    names = {item.get("name"): (item.text or "").replace("$", "").upper()
             for item in workbook.iterfind(".//{*}definedName")
             if item.get("localSheetId") == str(master_id)}
    free = set()
    for addr in names.get("solver_adj", "").split(","):
        region = addr.split("!")[-1]
        if not re.fullmatch(r"[A-Z]+\d+(?::[A-Z]+\d+)?", region):
            continue
        left, top, right, bottom = range_boundaries(region)
        for i in range(left, min(right, 11) + 1):
            for r in range(top, min(bottom, 17) + 1):
                free.add(f"{get_column_letter(i)}{r}")
    return free, names.get("solver_opt", "").split("!")[-1]


def _window(formulas, result_cell, x_by_row, area=False):
    match = re.fullmatch(r"SUM\(([A-Z]+)(\d+):\1(\d+)\)", formulas.get(result_cell, ""))
    if not match:
        raise ValueError(f"无法识别 HOD 的 {result_cell} 求和范围。")
    col, start, end = match.groups()
    rows = [r for r in x_by_row if int(start) <= r <= int(end) and f"{col}{r}" in formulas]
    if not rows or rows[-1] - rows[0] + 1 != len(rows):
        raise ValueError(f"HOD 的 {result_cell} 计算区间为空或不连续。")
    last = rows[-1] + int(area)
    if last not in x_by_row:
        raise ValueError("HOD 积分缺少末端波数。")
    return sorted((x_by_row[rows[0]], x_by_row[last])), rows[0]


def _condition(name):
    if name == "Pure_D2O":
        return 100.0
    if name.endswith("PER"):
        return _num(name[:-3])
    m = re.fullmatch(r"K_(Pos|Neg)([0-9_]+)V", name)
    if m:
        return float(m[2].replace("_", ".")) * (-1 if m[1] == "Neg" else 1)
    return None


def _reference_group(name, x, y):
    """Voigt books include a raw pure-water column with no Master model."""
    from engine import estimate

    lo, hi = sorted((x[0], x[-1]))
    trace = {
        "name": name, "sheet": "RawData", "condition": 100.0, "x": x, "y": y,
        "origin": (hi + lo) / 2, "fit": [lo, hi], "area": [lo, hi],
        "enabled": True, "stats": False,
        "notes": ["原表仅有原始谱。基线取自两端，单峰参数由数据估算，请核对后拟合。"],
    }
    return {"name": "纯 D₂O 原始谱", "spectra": [estimate(trace, 1, "pv")]}


def load(path):
    """Return the Master series, preserving active rows, links and Solver choices."""
    with ZipFile(path) as book:
        wb = ET.fromstring(book.read("xl/workbook.xml"))
        sheets = {s.get("name"): s.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id")
                  for s in wb.iterfind(".//{*}sheet")}
        if not {"RawData", "Master"} <= sheets.keys():
            return None
        anodic = "K_Neg0_2V" in sheets
        if not anodic and "5PER" not in sheets:
            return None
        rels = ET.fromstring(book.read("xl/_rels/workbook.xml.rels"))
        targets = {r.get("Id"): posixpath.normpath(posixpath.join("xl", r.get("Target"))).lstrip("/")
                   for r in rels if r.get("Type", "").endswith("/worksheet")}
        strings = []
        if "xl/sharedStrings.xml" in book.namelist():
            strings = ["".join(item.itertext()) for item in ET.fromstring(book.read("xl/sharedStrings.xml"))]

        def read(name, detail=False):
            return _sheet(book, targets[sheets[name]], strings, detail)

        master, links = read("Master")
        pv = master.get("C7") == "Voigt"
        if not pv and master.get("B7") != "Gaussian 1":
            return None
        raw, _ = read("RawData")
        solver, objective = _solver(wb, list(sheets).index("Master"))
        raw_rows = sorted(int(k[1:]) for k in raw if re.fullmatch(r"F\d+", k)
                          and int(k[1:]) >= 11 and _num(raw[k]) is not None)
        if len(raw_rows) < 2:
            raise ValueError("HOD 的 RawData 缺少有效波数。")
        x = [float(raw[f"F{r}"]) for r in raw_rows]
        by_row = {r + 11: xi for r, xi in zip(raw_rows, x)}
        labels = PARAMS[:12] if pv else PARAMS
        spectra, groups, notes = [], [], []
        total = "D16" if pv else "C18"
        for index in range(8 if anodic else 7):
            rc = get_column_letter(7 + index)
            mc = get_column_letter((5 if pv else 4) + index)
            name = raw.get(rc + "10")
            if not name:
                continue
            y = [_num(raw.get(f"{rc}{r}")) for r in raw_rows]
            if None in y:
                raise ValueError(f"{name} 的 RawData 存在空白或非数值的测量点。")
            if pv and name == "Pure_D2O" and name not in sheets:
                groups.append(_reference_group(name, x, y))
                continue
            if name not in sheets:
                raise ValueError(f"找不到 HOD 的分谱工作表 {name}。")
            cells, formulas = read(name, True)
            sse_cell = "E17" if pv else "E19"
            fit, start = _window(formulas, sse_cell, by_row)
            area, _ = _window(formulas, "T14" if pv else "R21", by_row, area=True)
            baseline = formulas.get(f"E{start}", "") or next(
                (f for k, f in formulas.items() if k.startswith("E") and "E5*(" in f), "")
            pivot = re.search(r"E5\*\(C\d+-(C22|[0-9.]+)\)", baseline)
            if not pivot:
                raise ValueError(f"无法读取 {name} 的基线原点。")
            origin = by_row[22] if pivot[1] == "C22" else float(pivot[1])
            params, shared, solver_free, warnings = {}, [], [], []
            for r, key in enumerate(labels, 3):
                addr = f"{mc}{r}"
                dest = links.get(addr) or addr
                if dest != addr or addr in links.values():
                    shared.append(key)
                if dest in solver:
                    solver_free.append(key)
                value = _num(master.get(dest, master.get(addr)))
                if key.startswith("w") and (value is None or value <= 0):
                    valid = [_num(master.get(f"{col}{r}")) for col in ("EFGHIJK" if pv else "DEFGHIJK")]
                    good = [w for w in valid if w and w > 0]
                    value = median(good) if good else (fit[1] - fit[0]) / 10
                    warnings.append(f"原表 {addr} 峰宽无效，暂用 {value:.4g} cm⁻¹。请核对后启用并重新拟合。")
                if value is None:
                    raise ValueError(f"Master 中的 {addr} 无法用作 {key}。")
                params[key] = value
            if not pv:
                params["a3"] = 0.0
            goal_cell = mc + ("16" if pv else "18")
            selected = objective == goal_cell or (objective == total and (not anodic or index < 4))
            if anodic:
                free = ["b0", "b1", "A1", "c1", "w1"]
            elif pv and objective != total:
                free = labels[4:]
            else:
                free = solver_free.copy() or ["A1", "c1", "w1", "A2", "c2", "w2"]
            ref = {"sse": _num(cells.get(sse_cell))}
            if pv:
                ref.update(areas=[_num(cells.get("T16"))], bgSse=_num(cells.get("E16")),
                           lorentz1=_num(cells.get("T14")), gaussian1=_num(cells.get("T15")))
            else:
                ref["areas"] = [_num(cells.get("R21")), _num(cells.get("R22"))]
            spectra.append({
                "name": name, "sheet": name, "condition": _condition(name),
                "x": x, "y": y, "fit": fit, "area": area, "origin": origin,
                "models": ["pv"] * 2 if pv else ["gauss"] * 3,
                "params": params, "shared": shared, "free": free,
                "solverFree": solver_free, "solverEnabled": selected and not warnings,
                "reference": ref, "enabled": not warnings, "stats": not warnings, "notes": warnings,
            })
    if not spectra:
        raise ValueError("HOD 工作簿中未找到光谱。")
    invalid = [s["name"] for s in spectra if not s["enabled"]]
    if invalid:
        notes.append("、".join(invalid) + " 的原始峰宽无效。临时峰宽仅供预览，默认不参与拟合和统计。")
    if pv:
        notes.append("原表的 Total Band Area 仅含峰 1 在积分区间内的洛伦兹和高斯面积。A 为全谱面积。")
        if groups:
            notes.append("纯 D₂O 仅有原始数据，单列为独立组。")
    elif anodic:
        notes.append("各电位沿用各自的基线原点和拟合区间。原表的总误差和 Solver 可能只涉及部分光谱。")
    else:
        notes.append("趋势请按实际组成百分比计算，纯 D₂O 按 100% 处理。")
    for i, s in enumerate(spectra):
        s["masterTerm"] = (not anodic or i < 4) and _num(master.get(total)) is not None
    return {"name": Path(path).stem, "kind": "voigt" if pv else "hod", "masterSse": _num(master.get(total)),
            "notes": notes, "spectra": spectra, "groups": groups}
