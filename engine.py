"""Line shapes, least squares and signed peak detection for IRFit."""
from __future__ import annotations
import math
import numpy as np
from scipy.optimize import least_squares

_HALF = math.sqrt(math.log(2)/math.e)
_PV_HEIGHT = 0.8*math.sqrt(4*math.log(2)/math.pi) + 0.2*2/math.pi
_MODELS = {'gauss', 'pv', 'lorentz'}


def window(x, interval):
    lo, hi = map(float, interval)
    if not np.isfinite([lo, hi]).all() or lo >= hi:
        raise ValueError("区间下限必须小于上限。")
    return (x >= lo - 1e-8) & (x <= hi + 1e-8)


def arrays(s):
    x, y = (np.asarray(s[k], float) for k in ('x', 'y'))
    if (x.ndim != 1 or x.shape != y.shape or len(x) < 3 or
            not np.isfinite(x).all() or not np.isfinite(y).all() or
            not np.all(np.diff(x) > 0)):
        raise ValueError(f"{s['name']} 需要至少三个波数各不相同的有效测量点，按波数递增。")
    z = x - float(s['origin'])
    if s.get('firstOrigin') is not None:
        z[0] = x[0] - float(s['firstOrigin'])
    return x, y, z


def curve(x, p, i, model, derivatives=False, excel_mix=False):
    """Return the peak, its L and G contributions, and analytic derivatives."""
    A, c, w, a = [p[f'{k}{i}'] for k in 'Acwa']
    if w <= 0:
        raise ValueError(f"峰 {i} 的宽度必须大于零。")
    d = x - c
    jac = {}
    if model == 'lorentz':
        den = w*w + 4*d*d
        unit = w*w/den
        y = A*unit
        if derivatives:
            jac = {f'A{i}': unit, f'c{i}': 8*d*y/den,
                   f'w{i}': 8*A*w*d*d/(den*den)}
        return y, {}, jac
    if model == "pv":
        if a < 0 or (a > 1 and not excel_mix):
            raise ValueError(f"峰 {i} 的洛伦兹占比 mL 应在 0 到 1 之间。")
        k = 4 * math.log(2)
        den = 4*d*d + w*w
        L = (2/math.pi) * w / den
        G = math.sqrt(k/math.pi) / w * np.exp(-k*(d/w)**2)
        l, g = A*a*L, A*(1-a)*G
        if derivatives:
            jac = {f'A{i}': a*L + (1-a)*G, f'a{i}': A*(L-G),
                   f'c{i}': l*8*d/den + g*2*k*d/(w*w),
                   f'w{i}': l*(1/w-2*w/den) + g*(2*k*(d/w)**2-1)/w}
        return l+g, {'L': l, 'G': g}, jac
    if model != 'gauss':
        raise ValueError('未知峰型。')
    exp = np.exp(np.clip(a*d, -100, 100))
    t = d*(1+exp)/(2*w)
    unit = np.exp(-math.e*t*t)
    y = A * unit
    if derivatives:
        # At positive clipping the line is already numerically zero.
        q = -2*math.e*y*t
        jac = {f'A{i}': unit, f'c{i}': -q*(1+exp+a*d*exp)/(2*w),
               f'w{i}': -q*t/w, f'a{i}': q*d*d*exp/(2*w)}
    return y, {}, jac


def fwhm(p, i, model):
    """Half-height width in cm⁻¹, distinct from the workbook Gaussian w."""
    w = float(p[f'w{i}'])
    if model in ('pv', 'lorentz'):
        return w
    if model != 'gauss':
        raise ValueError('未知峰型。')
    a = p[f'a{i}']
    goal = 2*w*_HALF
    if not a:
        return goal
    # For r ≥ 0, r*(1+exp(±a*r)) increases strictly from zero. Both
    # half-height distances are enclosed by [0, goal], even for strong skew.
    width = 0.
    for slope in (a, -a):
        lo, hi = 0., goal
        for _ in range(52):
            r = (lo + hi) / 2
            if r*(1+math.exp(min(slope*r, 100))) < goal:
                lo = r
            else:
                hi = r
        width += (lo + hi) / 2
    return width


def integral(x, y, m):
    xx, yy = x[m], y[m]
    if len(xx) < 2:
        raise ValueError("积分区间内至少需要两个数据点。")
    return float(np.sum(np.diff(xx)*(yy[1:] + yy[:-1])*0.5))


def baseline(z, p):
    return p['b0'] + z*(p['b1'] + z*(p['b2'] + z*p['b3']))


def bg_mask(x, s):
    if s.get('bg'):
        return np.logical_or.reduce([window(x, v) for v in s['bg']])
    return window(x, s['fit'])


def evaluate(s):
    x, y, z = arrays(s)
    p = s['params']
    m = window(x, s['fit'])
    a = window(x, s['area'])
    if m.sum() < 2:
        raise ValueError('拟合区间内至少需要两个数据点。')
    if not np.isfinite(list(p.values())).all():
        raise ValueError('请检查峰参数，所有数值都应为有限数。')
    base = baseline(z, p)
    peaks, parts, areas, compatible, part_areas = [], [], [], [], []
    for i, model in enumerate(s['models'], 1):
        peak, part, _ = curve(x, p, i, model, excel_mix=s.get('excelMix', False))
        peaks.append(peak)
        parts.append(part)
        areas.append(integral(x, peak, a))
        part_areas.append({k: integral(x, v, a) for k, v in part.items()})
        compat = areas[-1]
        if s.get('legacyTail') and i <= 2 and abs(s['area'][1]-s['legacyEnd']) < 1e-7:
            j = np.flatnonzero(a)[-1]
            compat -= float(x[j]*peak[j]/2)
        compatible.append(compat)
    fit = base + sum(peaks)
    r = y - fit
    ss = float(r[m] @ r[m])
    tss = float(np.sum((y[m]-np.mean(y[m]))**2))
    if not np.isfinite(ss):
        raise ValueError('结果溢出，请检查参数的数量级。')
    bg = bg_mask(x, s)
    return dict(sse=ss, n=int(m.sum()), rmse=math.sqrt(ss/m.sum()),
                r2=1-ss/tss if tss else None, bgSse=float(np.sum((y[bg]-base[bg])**2)),
                fwhm=[fwhm(p, i, model) for i, model in enumerate(s['models'], 1)],
                areas=areas, compatible=compatible, partAreas=part_areas,
                base=base, fitY=fit, residual=r, corrected=y-base, peaks=peaks, parts=parts,
                rawArea=integral(x, y-base, a), total=sum(areas))


def fit_group(spectra, indices, joint=True, background=False, max_steps=500):
    """Minimize unweighted RSS, representing linked variables exactly once."""
    variables = {}
    specs, init, lower, upper, labels = [], [], [], [], []
    segments = []
    start = 0
    for j in indices:
        s = spectra[j]
        x, y, z = arrays(s)
        m = bg_mask(x, s) if background else window(x, s['fit'])
        p = dict(s['params'])
        modes = s['models']
        mapping = {}
        for k in p:
            if k not in s['free'] or (background and not k.startswith('b')):
                continue
            if k.startswith('a') and modes[int(k[1:])-1] == 'lorentz':
                continue
            linked = joint and k in s.get('shared', [])
            key = (k, 'shared', s.get('links', {}).get(k, 'all')) if linked else (k, j)
            lo, hi = s.get('bounds', {}).get(k, [None, None])
            lo = -math.inf if lo is None else float(lo)
            hi = math.inf if hi is None else float(hi)
            if k.startswith('w'):
                lo = max(lo, 1e-8)
            if k.startswith('a') and modes[int(k[1:])-1] == 'pv':
                lo, hi = max(0, lo), (hi if s.get('excelMix') else min(1, hi))
            if key not in variables:
                variables[key] = len(init)
                init.append(p[k])
                lower.append(lo)
                upper.append(hi)
                labels.append(('共享 ' if linked else f"{s['name']} · ")+k)
            n = mapping[k] = variables[key]
            lower[n], upper[n] = max(lower[n], lo), min(upper[n], hi)
            if lower[n] >= upper[n]:
                raise ValueError(f"{labels[n]} 的上下限没有可用区间。")
        if m.sum() < max(2, len(mapping)):
            raise ValueError(f"{s['name']} 的数据点太少。请扩大区间或固定更多参数。")
        end = start + int(m.sum())
        segments.append((slice(start, end), x[m], y[m], z[m], p, modes, s.get('excelMix', False), mapping))
        start = end
        specs.append(s)
    if not init:
        raise ValueError('没有可调的基线系数。请在基线参数里解锁。' if background else '没有可调参数，请先解锁一个或多个参数。')
    if start*len(init) > 32_000_000:
        raise ValueError('联合拟合规模过大，请减少同时选择的光谱或调整为逐条拟合。')
    scale = max(max(np.max(np.abs(row[2])) for row in segments), 1e-12)
    def compute(v, derivative=False):
        out = np.zeros((start, len(v))) if derivative else np.empty(start)
        for rows, x, y, z, p, modes, excel_mix, mapping in segments:
            for k, idx in mapping.items():
                p[k] = v[idx]
            if derivative:
                for power in range(4):
                    if f'b{power}' in mapping:
                        out[rows, mapping[f'b{power}']] = z**power
            else:
                out[rows] = baseline(z, p) - y
            if not background:
                for i, model in enumerate(modes, 1):
                    peak, _, jac = curve(x, p, i, model, derivative, excel_mix)
                    if derivative:
                        for k, values in jac.items():
                            if k in mapping:
                                out[rows, mapping[k]] = values
                    else:
                        out[rows] += peak
        return out / scale
    initial = np.clip(init, lower, upper)
    result = least_squares(compute, initial, jac=lambda v: compute(v, True),
                           x_scale='jac', bounds=(lower, upper), max_nfev=max_steps,
                           ftol=1e-11, xtol=1e-11, gtol=1e-11)
    if not np.isfinite(result.cost):
        raise ValueError('拟合数值不稳定，请缩小参数范围。')
    for s, row in zip(specs, segments):
        for k, idx in row[-1].items():
            s['params'][k] = float(result.x[idx])
    rank = int(np.linalg.matrix_rank(result.jac / np.maximum(np.linalg.norm(result.jac, axis=0), 1e-50)))
    return dict(steps=result.nfev, converged=bool(result.success), variables=len(init), rank=rank,
                indices=list(indices),
                active=[l for l, a in zip(labels, result.active_mask) if a],
                clipped=[l for l, v, u in zip(labels, initial, init) if v != u])


def solve(spectra, mode, index, background=False, max_steps=500):
    if mode not in ('single', 'batch', 'global'):
        raise ValueError("未知拟合方式。")
    ids = [index] if mode == 'single' else [i for i, s in enumerate(spectra) if s.get('enabled', True)]
    if not ids:
        raise ValueError("请先勾选要拟合的光谱。")
    reports = []
    if mode == 'global':
        reports.append(fit_group(spectra, ids, True, background, max_steps))
    else:
        for i in ids:
            free = spectra[i]['free']
            if mode == 'batch' and not any(not background or k.startswith('b') for k in free):
                continue
            reports.append(fit_group(spectra, [i], False, background, max_steps))
    if not reports:
        raise ValueError("所选光谱没有可调参数，请先解锁。")
    return reports


def _scan(s):
    """Use only the requested fit window. Smoothing never changes the observations."""
    x, y, _ = arrays(s)
    m = window(x, s['fit'])
    x, y = x[m], y[m]
    n = len(x)
    if n < 5:
        raise ValueError(f"{s['name']} 的拟合区间至少需要五个实测点。")
    k = max(1, n//25)
    origin = float((x[0]+x[-1])/2)
    z = x-origin
    b1 = float((np.median(y[-k:])-np.median(y[:k])) /
               (np.median(z[-k:])-np.median(z[:k])))
    b0 = float(np.median(y[:k])-b1*np.median(z[:k]))
    signal = y - b0 - b1*z
    # The second-difference MAD estimates point noise while suppressing a slope.
    dd = np.diff(signal, n=2)
    noise = (np.median(abs(dd-np.median(dd))) / (.67448975*math.sqrt(6))
             if n >= 15 else 0.)
    r = min(4, 1 + n//400) if n > 8 else 0
    kernel = np.arange(-r, r+1)
    kernel = (r+1-abs(kernel)) / (r+1)**2
    smoothed = np.convolve(np.pad(signal, r, 'edge'), kernel, 'valid')
    numeric = 64*np.finfo(float).eps*max(float(np.max(abs(y))), 1e-20)
    threshold = max(5.2*noise*np.linalg.norm(kernel),
                    (.25 if n < 15 else .018)*np.max(abs(smoothed)), numeric)
    candidates = []
    for sign in (1, -1):
        trace = sign*smoothed
        # A resolved extremum must rise AND fall past the same threshold. A
        # positive maximum between two negative bands is not itself an absorption
        # band unless it also clears the provisional baseline.
        rising = False
        low = high = 0
        turning = np.flatnonzero(np.diff(trace[1:] > trace[:-1])) + 1
        for j in np.append(turning, n-1):
            if rising:
                if trace[j] >= trace[high]:
                    high = j
                elif trace[high]-trace[j] >= threshold:
                    if trace[high] >= threshold:
                        candidates.append(int(high))
                    rising = False
                    low = j
            elif trace[j] < trace[low]:
                low = j
            elif trace[j]-trace[low] >= threshold:
                rising = True
                high = j
    candidates.sort(key=lambda j: abs(smoothed[j]), reverse=True)
    dx = float(np.median(np.diff(x)))
    seeds = [_band(x, smoothed, j, dx) for j in candidates[:16]]
    return dict(x=x, signal=smoothed, seeds=seeds, dx=dx, b0=b0, b1=b1,
                origin=origin, threshold=threshold)


def _band(x, y, j, dx):
    """An initial centre, signed height and FWHM on the native sampling grid."""
    height = float(y[j])
    half = abs(height)/2
    sign = math.copysign(1., height)
    radii = []
    for step in (-1, 1):
        k = j
        while 0 <= k+step < len(x):
            a, b = sign*y[k], sign*y[k+step]
            if b <= half:
                f = (a-half)/(a-b) if a > b else 0
                radii.append(abs(x[k]+f*(x[k+step]-x[k])-x[j]))
                break
            k += step
    # Average the sides when noise moves the maximum a few samples off-centre.
    # If a neighbouring band obstructs one crossing, use the shorter side.
    if len(radii) == 2 and max(radii) < 3*min(radii):
        width = sum(radii)
    else:
        width = 2*min(radii) if radii else (x[-1]-x[0])/8
    return float(x[j]), height, max(float(width), 1.5*dx)


def _complete(scan, count, model, seeds, limits):
    """Supplement the detected peaks only when the user requests a fixed count."""
    x, residual = scan['x'], scan['signal'].copy()
    lo, hi = limits
    available = (x >= lo) & (x <= hi)
    selected = list(seeds[:count])
    if len(selected) == count:
        return selected
    def subtract(c, h, w):
        d = (x-c)/w
        if model == 'lorentz':
            residual[:] -= h/(1+4*d*d)
        else:
            residual[:] -= h*np.exp(-4*math.log(2)*d*d)
        available[abs(x-c) < max(w/4, scan['dx'])] = False
    for seed in selected:
        subtract(*seed)
    while len(selected) < count:
        j = int(np.argmax(np.where(available, abs(residual), -1)))
        if available[j] and abs(residual[j]) > np.finfo(float).eps*scan['threshold']:
            seed = _band(x, residual, j, scan['dx'])
        else:
            centers = sorted([lo, hi]+[v[0] for v in selected])
            a, b = max(zip(centers, centers[1:]), key=lambda v: v[1]-v[0])
            c = float((a+b)/2)
            seed = c, float(np.interp(c, x, residual)), float((b-a)/2)
        selected.append(seed)
        subtract(*seed)
    return selected


def _install(s, scan, seeds, model, *, automatic=False, joint=False):
    peaks = sorted(seeds)
    p = dict(b0=scan['b0'], b1=scan['b1'], b2=0., b3=0.)
    free, shared, bounds = ['b0', 'b1'], [], {}
    lo, hi = s['fit']
    for i, (c, h, width) in enumerate(peaks, 1):
        pv = model == 'pv'
        if joint:
            h = float(np.interp(c, scan['x'], scan['signal']))
            shared.extend([f'c{i}', f'w{i}'])
        p.update({f'A{i}': float(h*width/_PV_HEIGHT) if pv else h, f'c{i}': c,
                  f'w{i}': float(width/(2*_HALF) if model == 'gauss' else width),
                  f'a{i}': .2 if pv else 0.})
        free.extend(f'{k}{i}' for k in ('Acwa' if pv else 'Acw'))
        bounds[f'c{i}'] = [lo, hi]
        if automatic:
            # Keep centres ordered and reject sub-sampling-width solutions.
            left = (peaks[i-2][0]+c)/2 if i > 1 else lo
            right = (peaks[i][0]+c)/2 if i < len(peaks) else hi
            bounds[f'c{i}'] = [left, right]
            bounds[f'w{i}'] = [max(1e-8, scan['dx']*.5), (hi-lo)*1.5]
    s.update(origin=scan['origin'], params=p, models=[model]*len(peaks), free=free,
             shared=shared, links={}, bounds=bounds, excelMix=False)
    s.pop('firstOrigin', None)
    return s


def estimate(s, count, model):
    """Reset this trace to a manually chosen count; keep both analysis windows."""
    if not isinstance(count, int) or not 1 <= count <= 16 or model not in _MODELS:
        raise ValueError('请选择 1 至 16 个高斯、洛伦兹或伪 Voigt 峰。')
    scan = _scan(s)
    if len(scan['x']) < count*3:
        raise ValueError("区间内的数据不足以自动估峰。")
    seeds = _complete(scan, count, model, scan['seeds'], s['fit'])
    return _install(s, scan, seeds, model)


def _pool(scans, limits):
    """Cluster resolved bands across selected spectra, including opposite signs."""
    lo, hi = limits
    candidates = []
    for j, scan in enumerate(scans):
        for c, h, w in scan['seeds']:
            if lo <= c <= hi:
                candidates.append((abs(h)/scan['threshold'], c, h, w, j))
    clusters = []
    for score, c, h, w, j in sorted(candidates, reverse=True):
        near = [grp for grp in clusters
                if abs(grp[0][1]-c) <= .45*math.sqrt(grp[0][3]*w)
                and not any(p[4] == j for p in grp)]
        if near:
            min(near, key=lambda grp: abs(grp[0][1]-c)).append((score, c, h, w, j))
        elif len(clusters) < 16:
            clusters.append([(score, c, h, w, j)])
    clusters.sort(key=lambda grp: sum(p[0] for p in grp), reverse=True)
    return [(float(np.median([p[1] for p in grp])), grp[0][2],
             float(np.median([p[3] for p in grp]))) for grp in clusters]


def _survivors(spectra, ids, scans):
    """Remove unsupported automatic candidates after the baseline settles.

    Edge tails in the provisional baseline can turn valleys into negative
    candidates. Retain a shared band if even one spectrum supports it.
    """
    keep = set()
    for j, scan in zip(ids, scans):
        s = spectra[j]
        p = s['params']
        for i, model in enumerate(s['models'], 1):
            height = abs(p[f'A{i}'])
            w = p[f'w{i}']
            if model == 'pv':
                a = p[f'a{i}']
                height *= (a*2/math.pi + (1-a)*math.sqrt(4*math.log(2)/math.pi))/w
            if (height >= .45*scan['threshold'] and w > .8*scan['dx']
                    and w < .999*s['bounds'][f'w{i}'][1]):
                keep.add(i)
    return sorted(keep)


def _retain(s, scan, keep, model, joint):
    """Renumber seeds and rebuild the adjacent-centre bounds before refitting."""
    p = s['params']
    seeds = [(p[f'c{i}'], 0., p[f'w{i}']) for i in keep]
    _install(s, scan, seeds, model, automatic=True, joint=joint)
    s['params'].update({k: p[k] for k in ('b0', 'b1')})
    for i, old in enumerate(keep, 1):
        for k in 'Acwa':
            s['params'][f'{k}{i}'] = p[f'{k}{old}']


def auto_fit(spectra, mode, index, count, model, max_steps=500):
    """Detect bands, initialise and fit. count=0 selects resolved peaks per batch item.

    Global detection pools peaks within common support, with linked centres and widths.
    New variables and results are committed only after each independent fit succeeds.
    """
    if mode not in ('single', 'batch', 'global'):
        raise ValueError('未知拟合方式。')
    if not isinstance(count, int) or not 0 <= count <= 16 or model not in _MODELS:
        raise ValueError('请自动检测峰数，或指定 1 至 16 个峰并选择峰型。')
    ids = [index] if mode == 'single' else [j for j, s in enumerate(spectra) if s.get('enabled', True)]
    if not ids:
        raise ValueError('请先勾选要拟合的光谱。')
    joint = mode == 'global'
    staged = list(spectra)
    reports = []
    for subset in ([ids] if joint else [[j] for j in ids]):
        try:
            scans = [_scan(spectra[j]) for j in subset]
            capacity = min(16, min((len(v['x'])-2)//(4 if model == 'pv' else 3) for v in scans))
            if count > capacity:
                raise ValueError(f'拟合点数不足，最多可拟合 {capacity} 个峰。请减少峰数或扩大区间。')
            limits = (max(v['x'][0] for v in scans), min(v['x'][-1] for v in scans))
            if limits[0] >= limits[1]:
                raise ValueError('所选谱的拟合区间没有重叠，无法共享峰位。可改为逐条拟合。')
            seeds = _pool(scans, limits) if joint else scans[0]['seeds']
            detected = len(seeds)
            n = count or min(capacity, detected)
            if not n and (detected or joint and any(v['seeds'] for v in scans)):
                raise ValueError('共同区间内可用于拟合峰的数据不足。请扩大区间或逐条拟合。')
            reference = max(scans, key=lambda v: len(v['seeds']))
            seeds = _complete(reference, n, model, seeds, limits)
            for j, scan in zip(subset, scans):
                staged[j] = _install(dict(spectra[j]), scan, seeds, model,
                                     automatic=True, joint=joint)
            result = fit_group(staged, subset, joint=joint, max_steps=max_steps)
            if not count and n and result['converged'] and result['steps'] < max_steps:
                keep = _survivors(staged, subset, scans)
                if len(keep) != n:
                    for j, scan in zip(subset, scans):
                        _retain(staged[j], scan, keep, model, joint)
                    n = len(keep)
                    used = result['steps']
                    result = fit_group(staged, subset, joint=joint, max_steps=max_steps-used)
                    result['steps'] += used
            result.update(peakCount=n, detected=detected)
            for j in subset:
                spectra[j].update(staged[j])
                spectra[j].pop('firstOrigin', None)
            reports.append(result)
        except (ValueError, FloatingPointError, np.linalg.LinAlgError) as err:
            if mode != 'batch':
                raise ValueError(str(err)) from err
            reports.append(dict(indices=subset, error=f"{spectra[subset[0]]['name']} · {err}",
                                variables=0, rank=0, converged=False, steps=0, active=[],
                                clipped=[], detected=0, peakCount=0))
    if all('error' in report for report in reports):
        raise ValueError(reports[0]['error'])
    return reports

