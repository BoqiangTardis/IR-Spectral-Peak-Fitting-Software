"""Read TMA global fits, paired isotope fits and potential/area tables.

The files are opened read-only. Excel formulas and links are never executed.
Each model uses Excel's original w convention and the native wavenumber grid.
"""
from copy import deepcopy
from math import isfinite
from pathlib import Path
import re
from statistics import mean, stdev

from openpyxl import load_workbook
from openpyxl.utils import range_boundaries


def _number(value):
    if type(value) in (int, float) and isfinite(value):
        return value
    return None


def _numbers(values, where):
    if any(_number(v) is None for v in values):
        raise ValueError(f"{where} 缺少数值。请检查原始数据，并在 Excel 中重新计算后保存。")
    return list(values)


def _grid(sheet, rows, cols):
    """Template coordinates are one-based. Limit reading to the expected block."""
    return [None] + [(None,) + row for row in sheet.iter_rows(
        max_row=rows, max_col=cols, values_only=True
    )]


def _variables(master):
    """Solver's adjustable ranges on Master, in (row, column) coordinates."""
    adj = master.defined_names.get("solver_adj")
    cells = set()
    if adj:
        for name, address in adj.destinations:
            if name == master.title:
                left, top, right, bottom = range_boundaries(address)
                for col in range(left, min(11, right) + 1):
                    for row in range(top, min(17, bottom) + 1):
                        cells.add((row, col))
    return cells


def _spectrum(ws, index, adjustable, *, tma):
    if tma:
        fields = "b0 b1 b2 b3 A1 c1 w1 a1 A2 c2 w2 a2 A3 c3 w3".split()
        start, end, first, last = 22, 155, 70, 116
    else:
        fields = "b0 b1 b2 b3 A1 c1 w1 A2 c2 w2 a2 A3 c3 w3".split()
        start, end, first, last = 21, 330, 226, 258
    data = _grid(ws, end, 18)
    x = _numbers([r[3] for r in data[start:]], ws.title)
    y = _numbers([r[4] for r in data[start:]], ws.title)
    values = _numbers([data[i][5] for i in range(4, 4 + len(fields))], ws.title)
    params = {"a1": 0, "a3": 0, **dict(zip(fields, values))}
    shared = ["c1", "c2"] if tma else []
    # Each spectrum occupies a Master column beginning at D, except that
    # TMA's two shared centres are referenced through column K.
    free = [key for row, key in enumerate(fields, 3)
            if (row, 11 if key in shared else 4 + index) in adjustable]
    s = dict(name=str(data[start - 1][4] or ws.title), sheet=ws.title,
             condition=None, x=x, y=y, origin=1490 if tma else 0,
             fit=sorted([data[first][3], data[last][3]]), area=[min(x), max(x)],
             params=params, models=["gauss"] * 3, shared=shared, free=free,
             solverFree=free.copy(), solverEnabled=tma or index == 0,
             enabled=tma or index == 0, stats=not (tma and index == 5),
             reference={"sse": _number(data[start - 3][5])}, notes=[])
    if tma:
        s["reference"]["areas"] = [_number(data[i][18]) for i in (21, 22)] + [None]
        if index == 0:
            s.update(origin=x[0], firstOrigin=1490)
            s["notes"].append("首点的基线原点为 1490 cm⁻¹，其余点以第一个波数为原点。")
        if index == 5:
            s["notes"].append("原表标有噪声。保留共享峰位，锁定局部参数，不参与面积统计。")
    elif index == 1:
        s.update(free=["b0", "b1", "A1", "A2"])
        s["notes"].append("原表只优化 ¹⁶O。启用 ¹⁸O 后可调整线性基线与两个非零峰的峰高。")
    for key in ("w1", "w2", "w3"):
        if params[key] <= 0:
            s.update(enabled=False, solverEnabled=False, stats=False)
            params[key] = abs(params[key]) or abs(x[1] - x[0]) or 1
            s["notes"].append(f"原表 {key} 非正，已临时改为 {params[key]:g}，复核后再启用。")
    return s


def _wave_groups(wb, spectra):
    """Original measurement sheets contain other waves without fitted results."""
    groups = {}
    sources = [ws for ws in wb if re.match(r"^\d{6}TMA_", ws.title, re.I)]
    for source, initial in zip(sources, spectra):
        data = _grid(source, 144, 14)
        for col in range(8, 15):
            label = data[10][col]
            if not label:
                continue
            wave = str(label).strip()
            s = deepcopy(initial)
            for key in ("reference", "firstOrigin", "solverFree", "solverEnabled"):
                s.pop(key, None)
            s.update(name=f"{wave}_{source.title}", sheet=source.title,
                     x=_numbers([row[6] for row in data[11:]], source.title),
                     y=_numbers([row[col] for row in data[11:]], source.title),
                     origin=1490, enabled=True, stats=True,
                     free=["b0", "b1", "b2", "A1", "A2", "c1", "c2"],
                     notes=["此组仅含实测数据，峰位与峰宽沿用主组初值，请重新拟合。"])
            s["area"] = [min(s["x"]), max(s["x"])]
            # Remove the main group's offset. The local polynomial and both
            # amplitudes remain adjustable for all of the other wave series.
            s["params"].update(b0=(s["y"][0] + s["y"][-1]) / 2, b1=0, b2=0, b3=0)
            groups.setdefault(wave, []).append(s)
    return [{"name": wave, "spectra": traces} for wave, traces in groups.items()]


def recalc(table):
    """Recompute summary columns and paired totals in place, retaining blanks."""
    n = table["n"]
    for row in table["rows"]:
        g1 = [_number(v) for v in row[10:10 + n]]
        g2 = [_number(v) for v in row[10 + n:10 + 2 * n]]
        totals = [a + b if a is not None and b is not None else None
                  for a, b in zip(g1, g2)]
        row[10 + 2 * n:10 + 3 * n] = totals
        for i, group in enumerate((g1, g2, totals)):
            values = [v for v in group if v is not None]
            row[4 + 2 * i] = mean(values) if values else None
            row[5 + 2 * i] = stdev(values) if len(values) > 1 else None
    return table


def _wave(value):
    return re.sub(r"\s+", "", str(value or "")).lower()


def _summary(ws):
    # Join on wave ID, not row number. The position and area lists have
    # different lengths, and TMAOH carries a second set of wave identifiers.
    oh = ws.title == "TMAOH"
    n, header, second = (3, 27, 13) if oh else (6, 25, 16)
    data = _grid(ws, header + 11, 24 if oh else 33)
    labels = [re.sub(r"^wave\d+_", "", str(v)) for v in data[header][7:7 + n]]
    columns = ["Wave", "电位 / V (Ag/AgCl)", "G1 峰位 / cm⁻¹", "G2 峰位 / cm⁻¹",
               "G1 均值", "G1 SD", "G2 均值", "G2 SD", "总面积均值", "总面积 SD"]
    columns += [f"{kind} {label}" for kind in ("G1", "G2", "总面积") for label in labels]
    if oh:
        columns.append("Wave (第二组编号)")
    positions = {}
    for r in data[8:19]:
        wave = _wave(r[5 if oh else 4])
        if wave:
            positions[wave] = [_number(r[j]) for j in ((7, 8, 10) if oh else (6, 7, 12))]
    rows = []
    for r in data[header + 1:]:
        wave = _wave(r[5])
        if not wave:
            continue
        values = [_number(v) for v in r[7:7 + n] + r[second:second + n]]
        row = [wave, *positions.get(wave, [None] * 3), *([None] * 6), *values, *([None] * n)]
        if oh:
            row.append(_wave(r[4]))
        rows.append(row)
    return recalc(dict(name=ws.title, n=n, columns=columns, rows=rows))


def load(path):
    """Return a project for a matching workbook layout, or None."""
    path = Path(path)
    wb = load_workbook(path, read_only=True, data_only=True, keep_links=False)
    try:
        names = set(wb.sheetnames)
        if {"TMAHCO3", "TMAOH"} <= names:
            tables = [_summary(wb[name]) for name in ("TMAHCO3", "TMAOH")]
            return dict(name=path.stem, kind="summary", spectra=[], tables=tables, notes=[
                "面积按重复实验配对求和。均值与样本标准差由各次面积重新计算，保留负值。",
                "各列统一使用 G1 的实验编号。",
                "引用外部文件的均值改由同一行的重复测量计算。缺少电位或峰位的行保留为空。",
                "没有光谱编号的行不纳入统计。"])
        if not {"Master", "RawData"} <= names:
            return None
        if {"H216O", "H218O"} <= names:
            adjustable = _variables(wb["Master"])
            spectra = [_spectrum(wb[name], i, adjustable, tma=False)
                       for i, name in enumerate(("H216O", "H218O"))]
            return dict(name=path.stem, kind="isotope", spectra=spectra,
                        masterSse=_number(wb['Master']['C17'].value), notes=[
                "¹⁸O 默认仅供比较。同位素位移取 ¹⁶O 的 c3 减去 ¹⁸O 的 c1。",
                "面积仅用相邻实测波数做梯形积分。"])
        if all(f"wave88_{i}" in names for i in range(1, 8)):
            adjustable = _variables(wb["Master"])
            spectra = [_spectrum(wb[f"wave88_{i + 1}"], i, adjustable, tma=True)
                       for i in range(7)]
            return dict(name=path.stem, kind="tma", spectra=spectra,
                        masterSse=_number(wb['Master']['C18'].value),
                        groups=_wave_groups(wb, spectra), notes=[
                            "主组共享前两个峰位。标为噪声的光谱计入总残差，但不参与面积统计。",
                            "其他 wave 组只有实测数据，沿用主组峰位与峰宽作为初值，开放两峰高度和二次基线。"])
        return None
    finally:
        wb.close()
