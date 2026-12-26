"""Read source workbooks without executing their macros, formulas or links."""
import base64
from pathlib import Path
import json
import tempfile
import zipfile

from openpyxl import load_workbook
import numpy as np

import co
import hod
import globalfits
import engine
import rawio


def normalize(project):
    if not isinstance(project, dict) or not (project.get('spectra') or project.get('tables')):
        raise ValueError('文件中没有可用光谱或统计表。')
    project.setdefault('notes', [])
    project.setdefault('groups', [])
    project.setdefault('tables', [])
    if {s.get('sheet') for s in project.get('spectra', [])} == {'H216O', 'H218O'}:
        project['kind'] = 'isotope'  # projects saved before 2.1 used another name
    for series in [project] + project['groups']:
        for s in series.get('spectra', []):
            if series is project and project.get('masterSse') is not None:
                s.setdefault('masterTerm', True)
            s.setdefault('stats', True)
            s.setdefault('enabled', True)
            s.setdefault('notes', [])
            s.setdefault('shared', [])
            s.setdefault('bounds', {})
            s.setdefault('links', {})
            s.setdefault('condition', None)
            s.setdefault('bg', [])
            s.setdefault('originalFree', s['free'][:])
            if len(s['models']) > 16:
                raise ValueError('每条谱最多支持 16 个峰。')
            keys = {f'b{i}' for i in range(4)} | {
                f'{k}{i+1}' for i in range(len(s['models'])) for k in 'Acwa'}
            if set(s['params']) != keys or any(m not in ('gauss', 'pv', 'lorentz') for m in s['models']):
                raise ValueError('项目参数与峰型或峰数量不一致，请检查数据文件。')
            if not all(type(s['params'][k]) in (int,float) for k in keys):
                raise ValueError('项目文件中的峰参数须为数值。')
            engine.arrays(s)
    return project


def _sheet(path, sheet):
    if path.suffix.lower() == '.xlsx':
        wb = load_workbook(path, read_only=True, data_only=True, keep_links=False)
        try:
            ws = wb[sheet] if sheet else wb.worksheets[0]
            if (ws.max_row or 1)*(ws.max_column or 1) > 3500000:
                raise ValueError('该工作表的范围过大，请将光谱区域另存为 CSV。')
            return [list(row) for row in ws.values], wb.sheetnames, ws.title
        finally:
            wb.close()
    return rawio.text_rows(path.read_bytes()), ['数据'], '数据'


def generic(path, name, options):
    rows, sheets, sheet = _sheet(path, options.get('sheet'))
    if not rows or not any(rows):
        raise ValueError("未找到数据。")
    rows, transposed = rawio.orient(rows, options.get("transpose"))
    if "x" not in options:
        return rawio.preview(rows, sheets, sheet, transposed)
    spectra, notes = rawio.spectra(rows, name, path.suffix, sheet, options, transposed)
    for s in spectra:
        engine.estimate(s, int(options.get('count', 1)), options.get('model', 'gauss'))
    notes.append('初值按两端基线和谱带极值估计。请核对峰数、峰型及区间后再拟合。')
    return normalize(dict(name=name, kind='data', spectra=spectra, notes=notes))


def load(path, options=None, name=None):
    path = Path(path)
    name = name or path.stem
    suffix = path.suffix.lower()
    if suffix in ('.irfit', '.json'):
        return normalize(json.loads(path.read_text(encoding='utf-8-sig')))
    if suffix == '.xlsx':
        with zipfile.ZipFile(path) as z:
            if sum(m.file_size for m in z.infolist()) > 180_000_000:
                raise ValueError('工作簿解压后过大，请仅保留所需数据表。')
        if options is None:
            for importer in (hod, globalfits, co):
                project = importer.load(path)
                if project:
                    project['name'] = name
                    return normalize(project)
    return generic(path, name, options or {})


def upload(body):
    file = Path(body['filename'])
    if file.suffix.lower() not in ('.txt', '.csv', '.tsv', '.dat', '.xlsx', '.irfit', '.json'):
        raise ValueError('支持 XLSX、CSV、TSV、TXT、DAT 或 IRFit 项目。')
    with tempfile.TemporaryDirectory(prefix='IRFit-') as folder:
        path = Path(folder)/('input'+file.suffix)
        path.write_bytes(base64.b64decode(body['file'], validate=True))
        return load(path, body.get('options'), file.stem)


def demo():
    x = np.linspace(1900, 3000, 550)
    rng = np.random.default_rng(123)
    spectra = []
    for i, condition in enumerate([5, 10, 20, 30, 40, 50]):
        p = dict(b0=0., b1=0., b2=0., b3=0., A1=1.1+1.6*i, c1=2507-i*2.2, w1=165+10*i, a1=.2,
                 A2=-.12-.04*i, c2=2100-i*3, w2=143., a2=.04)
        y = sum(engine.curve(x, p, k, "pv")[0] for k in (1, 2)) + rng.normal(0, .00015, len(x))
        spectra.append(dict(name=f"{condition}% · 模拟谱", x=x.tolist(), y=y.tolist(), origin=2500,
                            condition=condition, fit=[1900, 3000], area=[1900, 3000], params=p,
                            models=['pv', 'pv'], shared=['w2'], free=[k for k in p if k[0] != 'b']))
    return normalize(dict(name='双峰模拟数据', kind='demo', spectra=spectra, notes=['使用模拟数据演示双峰拟合。']))

