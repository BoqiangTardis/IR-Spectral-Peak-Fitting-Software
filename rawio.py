"""Delimited IR spectra and layout suggestions. Column indices are zero-based."""
import csv
from io import StringIO
import math
import re

from openpyxl.utils import get_column_letter


def number(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        if isinstance(value, str):
            value = value.strip().replace('−', '-').replace('﹣', '-')
            value = value.replace('D', 'E').replace('d', 'e').replace(',', '.')
        f = float(value)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError, OverflowError):
        return None


def _delimiter(lines):
    """Prefer the separator that produces complete numeric rows, ignoring metadata."""
    sample = lines if len(lines) <= 90 else (
        lines[:30] + lines[len(lines)//2:len(lines)//2+30] + lines[-30:])
    best = None
    high = (-1, -1, -1)
    for sep in ('\t', ';', ',', None):
        full = partial = present = 0
        for line in sample:
            if sep:
                if sep not in line:
                    continue
                values = next(csv.reader([line], delimiter=sep))
            else:
                values = line.split()
            if len(values) < 2:
                continue
            present += 1
            used = [v for v in values[:30] if v.strip()]
            valid = sum(number(v) is not None for v in used)
            full += valid >= 2 and valid == len(used)
            partial += valid >= 2
        # Spaces inside tab-separated labels such as "−0.4 V" must be retained.
        # Numeric fields take priority over the incidental separator count.
        rank = (full, 0, 0) if full else (0, partial, present)
        if rank > high:
            best, high = sep, rank
    return best


def text_rows(raw):
    encodings = ['utf-16'] if raw[:2] in (b'\xff\xfe', b'\xfe\xff') else [
        'utf-8-sig', 'gb18030', 'cp1252']
    for codec in encodings:
        try:
            text = raw.decode(codec)
            break
        except UnicodeError:
            continue
    else:
        raise ValueError('无法识别文本编码，请另存为 UTF-8。')
    text = text.strip('\r\n')
    if not text.strip():
        return []
    lines = text.splitlines()
    sep = _delimiter(lines)
    if sep:
        return list(csv.reader(StringIO(text, newline=''), delimiter=sep))
    return [line.split() for line in lines]


def value_at(row, col):
    return row[col] if 0 <= col < len(row) else None


def _axis_label(label):
    text = str(label or '').lower().strip(' #')
    return bool(re.search(r'wave[\s_-]*num|波数|cm\s*\^?\s*[-−⁻]\s*[1¹]', text)
                or re.fullmatch(r'[_ ]*(?:wn|x)\d*', text))


def _monotonic(values):
    if len(values) < 5:
        return False
    direction = values[-1] - values[0]
    return direction != 0 and all((b-a)*direction > 0 for a, b in zip(values, values[1:]))


def _numbers(row):
    return [n for v in row if (n := number(v)) is not None]


def orientation(rows, forced):
    if forced is not None:
        return bool(forced)
    # Avoid interpreting a wide table of potential headers as a horizontal axis.
    if len(rows) == 1:
        return len(_numbers(rows[0])) >= 5
    for i, row in enumerate(rows[:30]):
        if len(row) < 5:
            continue
        axis = _numbers(row[:100])
        if not _monotonic(axis):
            continue
        if len(rows)-i < 5:
            return True
        first = _numbers([value_at(r, 0) for r in rows[i+1:i+101]])
        if _monotonic(first) and max(map(abs, first)) >= max(map(abs, axis)):
            return False
        if _axis_label(row[0]) or len(row) > 2*(len(rows)-i):
            return i+1 < len(rows) and len(_numbers(rows[i+1])) >= 5
        return False
    return False


def orient(rows, forced=None):
    transposed = orientation(rows, forced)
    if not transposed:
        return rows, False
    size = max(map(len, rows))
    if size * len(rows) > 3_500_000:
        raise ValueError('转置区域过大，请选取需要的光谱区域。')
    return [[value_at(row, i) for row in rows] for i in range(size)], True


def _label(row, j):
    value = value_at(row, j)
    return str(value).strip() if value is not None else ''


def labels_before(rows, start, width):
    """Header immediately before the numeric data, skipping empty rows."""
    for i in range(start-1, max(-1, start-6), -1):
        row = rows[i]
        if any(_label(row, j) for j in range(min(width, len(row)))):
            return [_label(row, j) for j in range(width)]
    return ['']*width


def condition(label):
    value = re.fullmatch(r'\s*([+−-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][-+]?\d+)?)\s*(?:V|%)?\s*',
                         label, re.I)
    return number(value[1]) if value else None


def _sample(rows):
    """Find the first sustained numeric block past instrument preambles."""
    candidate = []
    for i, row in enumerate(rows):
        if any(number(value) is not None for value in row[:512]):
            candidate.append(i)
            if len(candidate) >= 5 and candidate[-1] - candidate[-5] <= 5:
                return candidate[-5]
    return candidate[0] if candidate else 0


def _headings_and_layout(rows, start, cols):
    width = len(cols)
    sample = rows[start:start+150]
    columns = {j: _numbers([value_at(r, j) for r in sample]) for j in range(width)}
    numeric = [j for j, values in columns.items() if len(values) >= 5]
    if not numeric:
        numeric = [j for j, values in columns.items() if values]
    if not numeric:
        return 0, [], [], 'shared', 0, len(rows)
    # A numeric potential/exposure header can precede the first row with an X value.
    for i, row in enumerate(sample[:20]):
        if not any(_axis_label(value_at(row, j)) for j in numeric):
            continue
        start += i+1
        break
    labels = labels_before(rows, start, width)
    candidates = [j for j in numeric if _axis_label(labels[j])]
    if not candidates:
        candidates = [j for j in numeric if _monotonic(columns[j])]
    x = (candidates or numeric)[0]
    ys = [j for j in numeric if j != x]
    # A row counter often precedes the physical wavenumber column.
    index = numeric[0]
    index_values = columns[index]
    if (len(numeric) > 2 and index_values[0] in (0, 1)
            and all(b-a == 1 for a, b in zip(index_values, index_values[1:]))
            and not _axis_label(labels[index])):
        second = numeric[1]
        if x == index and second in candidates and max(map(abs, columns[second])) > 100:
            x = second
        if x != index:
            ys = [j for j in numeric if j not in (index, x)]
            numeric = [x] + ys
    layout = 'shared'
    if not ys:
        layout = 'yonly'
        ys = [x]
    elif len(numeric) >= 4 and len(numeric) % 2 == 0 and x == numeric[0]:
        axes = numeric[::2]
        adjacent = all(j == k+1 for k, j in zip(axes, numeric[1::2]))
        explicit = all(_axis_label(labels[j]) for j in axes)
        similar = (all(_monotonic(columns[j]) for j in axes) and all(
            abs(columns[j][0] - columns[x][0]) <= max(10, abs(columns[x][0])*.25)
            and abs(columns[j][-1] - columns[x][-1]) <= max(10, abs(columns[x][-1])*.25)
            for j in axes[1:]))
        if adjacent and (explicit or similar):
            layout = 'pairs'
            ys = numeric[1::2]

    def is_data(row):
        if layout == 'yonly':
            return number(value_at(row, x)) is not None
        return any(number(value_at(row, j-1 if layout == 'pairs' else x)) is not None and
                   number(value_at(row, j)) is not None for j in ys)

    lo = next((i for i in range(start, len(rows)) if is_data(rows[i])), start)
    end = next((i+1 for i in range(len(rows)-1, lo-1, -1) if is_data(rows[i])), len(rows))
    return x, ys, numeric, layout, lo, end


def preview(rows, sheets, sheet, transposed):
    start = _sample(rows)
    n = max((len(r) for r in rows[start:start+150]), default=0)
    cols = [get_column_letter(j+1) for j in range(min(512, n))]
    x, ys, numeric, layout, start, end = _headings_and_layout(rows, start, cols)
    labels = labels_before(rows, start, len(cols))
    warnings = []
    if n > len(cols):
        warnings.append('可选范围为前 512 列，较大的文件请分批导入。')
    if transposed:
        warnings.append('当前按横向光谱读取，行号与列号对应转置后的数据。')
    if layout == 'yonly':
        warnings.append('仅检测到信号列，请填写第一个波数和带正负号的步长。')
    elif layout == 'pairs':
        warnings.append('每条谱使用信号列左邻的波数列。')
    if not numeric:
        warnings.append('未识别出连续数值，请核对数据区域和排列方向。')
    return dict(preview=[[str(v)[:80] if v is not None else '' for v in row[:80]]
                         for row in rows[:40]],
                sheets=sheets, sheet=sheet, columns=cols, numeric=numeric, start=start+1,
                length=len(rows), x=x, ys=ys, layout=layout, labels=labels, end=end,
                transpose=transposed, warnings=warnings, requiresAxis=layout == 'yonly')


def _name(label, file_name, j, multiple):
    if not label or re.fullmatch(r'abs(?:orbance)?|signal|intensity|y|吸光度|强度|信号', label, re.I):
        return f'{file_name} · {get_column_letter(j+1)}' if multiple else file_name
    return label


def spectra(rows, name, suffix, sheet, options, transposed):
    layout = options.get('layout', 'shared')
    if layout not in ('shared', 'pairs', 'yonly'):
        raise ValueError('请选择共用波数、成对列或仅含信号的排列方式。')
    xcol = int(options.get('x') or 0)
    ys = list(dict.fromkeys(int(j) for j in options.get('ys', [])))
    start = int(options.get('start') or 1) - 1
    end = int(options.get('end') or len(rows))
    if not 0 <= start < end <= len(rows):
        raise ValueError('请检查数据首行和末行是否在预览范围内。')
    if not ys or min(ys) < 0 or max(ys) >= 512:
        raise ValueError('请至少选择一列信号。')
    if layout == 'pairs' and min(ys) == 0:
        raise ValueError('在成对列模式下，信号列左侧须有一列波数。')
    x0, step = number(options.get('x0')), number(options.get('step'))
    if layout == 'yonly' and (x0 is None or not step):
        raise ValueError('仅有信号时，请输入起始波数及非零步长。波数递减时使用负步长。')
    labels = labels_before(rows, start, max(ys)+1)
    traces, notes, names = [], [], set()
    for j in ys:
        if layout == 'shared' and j == xcol:
            continue
        xx = j - 1 if layout == 'pairs' else xcol
        points = []
        for i in range(start, end):
            row = rows[i]
            y = number(value_at(row, j))
            if y is None:
                continue
            x = x0 + step*(i-start) if layout == 'yonly' else number(value_at(row, xx))
            if x is not None:
                points.append((x, y))
        label = labels[j]
        caption = _name(label, name, j, len(ys)>1)
        if caption in names:
            caption += ' · ' + get_column_letter(j+1)
        names.add(caption)
        if len(points) < 5:
            notes.append(f'{caption} 数值点少于 5 个，已跳过。')
            continue
        points.sort()
        if any(a[0] == b[0] for a, b in zip(points, points[1:])):
            raise ValueError(f'{caption} 含有重复波数，请检查数据起止行和波数列。')
        messages = []
        if len(points) < end-start:
            messages.append(f'{caption} 已跳过 {end-start-len(points)} 个不完整或非数值行。')
            notes.extend(messages)
        x, y = map(list, zip(*points))
        s = dict(name=caption, sheet=sheet, x=x, y=y, condition=condition(label),
                 source=name+suffix, transposed=transposed, sourceRows=[start+1, end],
                 xColumn=get_column_letter(xx+1) if layout != 'yonly' else None,
                 yColumn=get_column_letter(j+1), notes=messages,
                 origin=0, fit=[x[0], x[-1]], area=[x[0], x[-1]])
        if layout == 'yonly':
            s.update(x0=x0, step=step)
        traces.append(s)
    if not traces:
        raise ValueError('请选择有效信号列，检查起止行，至少需要 5 对波数与信号。')
    if layout == 'yonly':
        notes.append(f'波数按起始值 {x0:g} cm⁻¹、步长 {step:g} cm⁻¹ 生成。')
    return traces, notes
