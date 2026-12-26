// Trend charts, least-squares regression, and paired area summaries.
(() => {
  'use strict';
  const finite = Number.isFinite;
  const root = () => document.querySelector('#analysis');
  const display = (v, n = 6) => finite(v) ? fmt(v, n) : '—';
  const valid = values => values.filter(finite);
  const sum = a => a.reduce((u, v) => u + v, 0);
  const mean = a => a.length ? sum(a) / a.length : null;
  const sd = a => {
    const m = mean(a);
    return a.length > 1 ? Math.sqrt(sum(a.map(x => (x - m) ** 2)) / (a.length - 1)) : null;
  };
  let ui = {}, view, activeProject, activeGroup;

  function recalc(table) {
    // Mirrors globalfits.recalc. Pair by experiment, never by filtered position.
    const n = table.n;
    for (const r of table.rows) {
      const g1 = r.slice(10, 10 + n), g2 = r.slice(10 + n, 10 + 2 * n);
      const pair = g1.map((v, i) => finite(v) && finite(g2[i]) ? v + g2[i] : null);
      r.splice(10 + 2 * n, n, ...pair);
      [g1, g2, pair].forEach((a, i) => {
        const vs = valid(a);
        r[4 + 2 * i] = mean(vs);
        r[5 + 2 * i] = sd(vs);
      });
    }
  }

  function line(points) {
    if (points.length < 2) return null;
    const mx = mean(points.map(p => p.x)), my = mean(points.map(p => p.y));
    const xx = sum(points.map(p => (p.x - mx) ** 2));
    const yy = sum(points.map(p => (p.y - my) ** 2));
    if (xx === 0) return null;
    const xy = sum(points.map(p => (p.x - mx) * (p.y - my)));
    const slope = xy / xx, intercept = my - slope * mx;
    const r2 = yy > 0 && points.length > 2 ? Math.min(1, xy ** 2 / (xx * yy)) : null;
    return {slope, intercept, r2, value: x => my + slope * (x - mx)};
  }

  function metrics() {
    const list = {};
    if (P.kind === 'isotope') {
      list.isotope = ['同位素对应峰位 / cm⁻¹', s => s.sheet === 'H216O' ? s.params.c3 : s.params.c1];
    }
    const count = S.reduce((m, s) => Math.max(m, s.models.length), 0);
    for (let i = 0; i < count; ++i) {
      const k = i + 1, name = `峰 ${k} · `;
      const models = new Set(S.map(s => s.models[i]).filter(Boolean));
      const pv = models.has('pv'), mixed = models.size > 1;
      list['c' + k] = [name + '峰位 / cm⁻¹', s => s.params['c' + k]];
      list['area' + k] = [name + '积分面积', (s, m) => m.areas?.[i]];
      list['fwhm' + k] = [name + '半高全宽 FWHM / cm⁻¹', (s, m) => m.fwhm?.[i]];
      if (models.has('gauss')) list['w' + k] = [name + '高斯宽度 w / cm⁻¹', s => s.models[i]==='gauss' ? s.params['w' + k] : null];
      if (!pv || mixed) list['A' + k] = [name + '峰高 A', s => s.models[i]==='pv' ? null : s.params['A' + k]];
      if (models.has('gauss')) list['a' + k] = [name + '不对称系数 a', s => s.models[i]==='gauss' ? s.params['a' + k] : null];
      if (pv) {
        list[(mixed?'pvArea':'A') + k] = [name + '全谱面积 A', s => s.models[i]==='pv' ? s.params['A' + k] : null];
        list[(mixed?'mL':'a') + k] = [name + '洛伦兹占比 mL', s => s.models[i]==='pv' ? s.params['a' + k] : null];
        list['L' + k] = [name + '洛伦兹面积', (s, m) => m.partAreas?.[i]?.L];
        list['G' + k] = [name + '高斯面积', (s, m) => m.partAreas?.[i]?.G];
      }
    }
    list.total = ['各峰面积之和', (s, m) => m.total];
    list.raw = ['扣基线实测面积', (s, m) => m.rawArea];
    list.sse = ['残差平方和 SSE', (s, m) => m.sse];
    list.bg = ['基线残差平方和', (s, m) => m.bgSse];
    list.rmse = ['均方根误差', (s, m) => m.rmse];
    list.r2 = ['拟合 R²', (s, m) => m.r2];
    return list;
  }

  function data() {
    const summary = P.kind === 'summary';
    const table = P.tables?.[ui.table], ref = !!table && !summary;
    const concentration = ['voigt', 'demo'].includes(P.kind) ||
      (P.kind === 'hod' && S.some(s => /PER|Pure_D2O/.test(s.name)));
    const condition = summary ? '电位 / V (Ag/AgCl)' : concentration ? '组成 / %' :
      ref || ['co', 'tea', 'hod'].includes(P.kind) ? '电位 / V' : '实验条件';
    const tableMetrics = summary ? {
      area1: ['G1 面积均值', 4, 5], area2: ['G2 面积均值', 6, 7], total: ['总面积均值', 8, 9],
      c1: ['G1 峰位 / cm⁻¹', 2], c2: ['G2 峰位 / cm⁻¹', 3]
    } : {c1: ['峰位 / cm⁻¹', 1]};
    const fields = table ? tableMetrics : metrics();
    if (!Object.hasOwn(fields, ui.field)) {
      ui.field = summary ? 'total' : P.kind === 'tma' ? 'area1' : P.kind === 'isotope' ? 'isotope' : 'c1';
      if (!Object.hasOwn(fields, ui.field)) ui.field = 'sse';
    }
    const [ylabel, key, errorKey] = fields[ui.field];
    const pts = table ? table.rows.map((r, i) => ({
      i, name: summary ? String(r[0] || `第 ${i + 1} 行`) : `${table.name} · ${i + 1}`,
      condition: r[summary ? 1 : 0], y: r[key], error: r[errorKey], included: true
    })) : S.map((s, i) => ({
      i, name: s.name, condition: s.condition, y: key(s, M[i] || {}), included: s.stats !== false
    }));
    if (!ui.axis) {
      ui.axis = pts.some(p => finite(p.condition)) ? 'condition' : 'index';
      ui.mode = ui.axis === 'condition' ? 'reg' : 'off';
    }
    for (const p of pts) p.x = ui.axis === 'index' ? p.i + 1 : p.condition;
    const eligible = pts.filter(p => p.included && finite(p.x) && finite(p.y)).sort((a, b) => a.x - b.x);
    let points = eligible, message = '';
    if (ui.mode === 'pair') {
      if (!eligible.some(p => p.i === ui.a)) ui.a = eligible[0]?.i;
      if (!eligible.some(p => p.i === ui.b)) ui.b = eligible.at(-1)?.i;
      points = eligible.filter(p => p.i === ui.a || p.i === ui.b);
    } else if (ui.mode === 'reg') {
      if (finite(ui.lo) && finite(ui.hi) && ui.lo > ui.hi) message = '下限应小于或等于上限';
      points = eligible.filter(p => p.x >= (ui.lo ?? -Infinity) && p.x <= (ui.hi ?? Infinity));
    }
    points.forEach(p => { p.used = true; });
    const fit = ui.mode === 'off' ? null : line(points);
    if (!fit && ui.mode !== 'off' && !message) message = '拟合需要两个不同的横坐标';
    const xlabel = ui.axis === 'index' ? (table ? '行序号' : '光谱序号') : condition;
    return {pts, points, eligible, fit, message, table, summary, ref, fields, condition, xlabel, ylabel,
      errors: errorKey !== undefined, ys: points.map(p => p.y)};
  }

  function scale(values, n, integer = false) {
    let min = values.reduce((a, b) => Math.min(a, b), Infinity);
    let max = values.reduce((a, b) => Math.max(a, b), -Infinity);
    const pad = max === min ? Math.abs(min) * .005 || 1 : (max - min) * .09;
    min -= pad;
    max += pad;
    const rough = (max - min) / n, order = 10 ** Math.floor(Math.log10(rough));
    const step = Math.max(integer ? 1 : 0, [1, 2, 2.5, 5, 10].find(x => x >= rough / order) * order);
    const ticks = [];
    for (let i = 0; i <= n + 1; ++i) {
      const t = (Math.ceil(min / step) + i) * step;
      if (t > max) break;
      ticks.push(Number(t.toPrecision(12)));
    }
    return {ticks, norm: v => (v - min) / (max - min)};
  }

  function tick(value, max) {
    const label = String(value);
    if (label.length <= max) return label;
    return value.toExponential(Math.max(1, max - 7));
  }

  function chart(v) {
    const shown = v.pts.filter(p => finite(p.x) && finite(p.y));
    if (!shown.length) return '<div class="an-empty">当前坐标没有有效数据，请更改指标或改用序号。</div>';
    const ys = shown.flatMap(p => [p.y + (p.error || 0), p.y - (p.error || 0)]);
    const xs = shown.map(p => p.x);
    const start = v.points[0]?.x, end = v.points.at(-1)?.x;
    if (v.fit) ys.push(v.fit.value(start), v.fit.value(end));
    const x = scale(xs, 8, ui.axis === 'index'), y = scale(ys, 6);
    const X = z => 94 + x.norm(z) * 638, Y = z => 221 - y.norm(z) * 184;
    const teal = '#087f78', ink = '#475b70', grey = '#7b8fa4', violet = '#7760c8';
    let svg = `<svg viewBox="0 0 754 280" width="754" height="280" xmlns="http://www.w3.org/2000/svg"
      font-family="Segoe UI,Microsoft YaHei UI,sans-serif" font-size="13" fill="${ink}" role="img"
      aria-label="${esc(v.ylabel)}随${esc(v.xlabel)}的变化">
      <rect width="754" height="280" fill="#fff"/>
      <text x="94" y="19" font-weight="600" fill="#182b40">${esc(v.ylabel)}${v.errors ? ' ± 1 SD' : ''}</text>
      <text text-anchor="middle" x="412" y="273">${esc(v.xlabel)}</text>`;
    const showFit = !!v.fit;
    const legendX = showFit ? 486 : 578;
    svg += `<circle cx="${legendX}" cy="15" r="4" fill="${teal}"/><text x="${legendX+10}" y="19">纳入统计</text>
      <circle cx="${legendX+90}" cy="15" r="4" fill="white" stroke="${grey}" stroke-width="2"/><text x="${legendX+100}" y="19">未纳入</text>`;
    if (showFit) svg += `<path d="M658 15h19" stroke="${violet}" stroke-width="2.5"/><text x="684" y="19">${ui.mode === 'pair' ? '两点线' : '回归线'}</text>`;
    for (const t of y.ticks) {
      svg += `<path d="M94 ${Y(t)}H732" stroke="${t === 0 ? '#b6c5d5' : '#e6ecf2'}"/>
        <text x="84" y="${Y(t)+4}" text-anchor="end">${tick(t, 10)}</text>`;
    }
    svg += '<path d="M94 37V221H732" fill="none" stroke="#b6c5d5"/>';
    for (const t of x.ticks) {
      svg += `<path d="M${X(t)} 221v5" stroke="#b6c5d5"/><text x="${X(t)}" y="243" text-anchor="middle">${tick(t, 8)}</text>`;
    }
    if (v.fit) svg += `<line stroke="${violet}" stroke-width="2.25" x1="${X(start)}" x2="${X(end)}"
      y1="${Y(v.fit.value(start))}" y2="${Y(v.fit.value(end))}"/>`;
    for (const p of shown) {
      const color = p.used ? teal : grey, cx = X(p.x), cy = Y(p.y);
      const err = finite(p.error) ? ' ± ' + display(p.error) : '';
      svg += `<g><title>${esc(p.name)} · ${display(p.x)}，${display(p.y, 8)}${err}</title>`;
      if (finite(p.error)) {
        const a = Y(p.y + p.error), b = Y(p.y - p.error);
        svg += `<path d="M${cx} ${a}V${b} M${cx-5} ${a}h10 M${cx-5} ${b}h10" stroke="${color}" stroke-width="1.5"/>`;
      }
      svg += `<circle cx="${cx}" cy="${cy}" r="4.8" fill="${p.used ? color : '#fff'}"
        stroke="${p.used ? '#fff' : color}" stroke-width="${p.used ? 1.25 : 2}"/></g>`;
    }
    return svg + '</svg>';
  }

  const button = (action, label, icon = '', more = '') =>
    `<button type="button" data-do="${action}" ${more}>${icon ? ic(icon, 15) : ''}${esc(label)}</button>`;
  const choose = (key, label, options) =>
    `<label>${esc(label)}<select data-ui="${key}" aria-label="${esc(label)}">${options.map(([v, t]) =>
      `<option value="${esc(String(v))}"${ui[key] === v ? ' selected' : ''}>${esc(t)}</option>`
    ).join('')}</select></label>`;
  const numInput = (k, label) =>
    `<input aria-label="${label}" data-ui="${k}" type="number" step="any" value="${ui[k] ?? ''}" placeholder="${label}">`;

  function controls(v) {
    const source = P.tables?.length ? choose('table', '数据源', [
      ...(!v.summary ? [[-1, '当前拟合']] : []),
      ...P.tables.map((t, i) => [i, v.summary ? t.name : t.name + ' · 原表'])
    ]) : '';
    const axis = choose('axis', '横轴', [['condition', v.condition], ['index', v.table ? '行序号' : '光谱序号']]);
    const y = choose('field', '纵轴', Object.entries(v.fields).map(([k, f]) => [k, f[0]]));
    const mode = choose('mode', '方法', [['reg', '线性回归'], ['pair', '两点斜率'], ['off', '仅统计']]);
    const pairs = v.eligible.map(p => [p.i, `${p.i + 1} · ${display(p.x)}`]);
    let range = '';
    if (ui.mode === 'reg') range = `<label>横轴范围 ${numInput('lo', '下限')} 至 ${numInput('hi', '上限')}</label>${button('clear', '全部范围')}`;
    if (ui.mode === 'pair') range = choose('a', '起点', pairs) + choose('b', '终点', pairs);
    const hint = v.message || (ui.mode === 'pair' ? '按所选两点计算' : '');
    return `<div class="an-row">${source}${axis}${y}
      <div class="an-end">${button('svg', 'SVG', 'Download')}${button('png', 'PNG', 'Image')}</div></div>
      <div class="an-row an-lower">${mode}${range}<span class="an-message">${hint}</span></div>`;
  }

  function figures(v) {
    const items = [['有效点数', v.points.length], ['均值', mean(v.ys)], ['样本标准差', sd(v.ys)]];
    if (ui.mode !== 'off') {
      items.push(['斜率', v.fit?.slope], ['截距', v.fit?.intercept]);
      if (ui.mode !== 'pair') items.push(['回归 R²', v.fit?.r2]);
    }
    return `<aside class="an-values">${items.map(([name, n]) => `<div title="${finite(n) ? n : '无有效结果'}">
        <span>${name}</span><strong>${display(n)}</strong></div>`).join('')}</aside>`;
  }

  function isotope() {
    if (P.kind !== 'isotope') return '';
    const a = S.find(s => s.sheet === 'H216O')?.params.c3;
    const b = S.find(s => s.sheet === 'H218O')?.params.c1;
    return `<div class="an-tip">同位素位移　¹⁶O 峰 3 − ¹⁸O 峰 1
      <strong>${finite(a) && finite(b) ? display(a - b, 7) + ' cm⁻¹' : '—'}</strong></div>`;
  }

  function editCell(row, col, value, text = false) {
    const label = view.table ? view.table.columns[col] : view.condition;
    const val = text ? String(value ?? '') : finite(value) ? String(value) : '';
    return `<td><input data-row="${row}" data-col="${col}" type="${text ? 'text' : 'number'}"
      aria-label="第 ${row + 1} 行 ${esc(label)}" value="${esc(val)}" title="${esc(val)}"
      ${text ? 'maxlength="100"' : 'step="any"'} placeholder="—"></td>`;
  }

  const cell = value => `<td title="${finite(value) ? value : ''}">${display(value, 7)}</td>`;

  function tableContent(v) {
    let headers, rows, annotation, tools = '';
    if (v.summary) {
      const t = v.table, n = t.n;
      const first = [0, ...(t.columns.length > 10 + 3 * n ? [10 + 3 * n] : []), 1];
      const cols = ui.page < 0 ? [...first, 2, 3, 4, 5, 6, 7, 8, 9] :
        [...first, ...Array.from({length:n}, (_, i) => 10 + ui.page * n + i), 4 + 2 * ui.page, 5 + 2 * ui.page];
      headers = cols.map(c => esc(t.columns[c]));
      rows = t.rows.map((r, i) => `<tr>${cols.map(c => {
        const text = c === 0 || c >= 10 + 3 * n;
        const editable = text || c <= 3 || (c >= 10 && c < 10 + 2 * n);
        return editable ? editCell(i, c, r[c], text) :
          `<td data-out="${c}" title="${finite(r[c]) ? r[c] : ''}">${display(r[c], 7)}</td>`;
      }).join('')}</tr>`);
      tools = choose('page', '编辑', [[-1,'峰位与汇总'], [0,'G1 重复值'], [1,'G2 重复值'], [2,'成对总面积']]) +
        button('add', '新增行', 'Plus');
      annotation = '切换到 G1 或 G2 重复值可编辑面积。各组只统计有效值，总面积要求同次实验两峰齐全。误差棒为样本标准差。';
    } else if (v.ref) {
      headers = v.table.columns.map(s => esc(s));
      rows = v.table.rows.map(r => `<tr>${r.map(cell).join('')}</tr>`);
      annotation = '原表参考值独立于当前拟合，仅供对照。';
    } else {
      const count = S.reduce((n, s) => Math.max(n, s.models.length), 0);
      const areas = Array.from({length:count}, (_, i) => i);
      const extra = ['total', 'sse', ...areas.map(i => 'area' + (i + 1))].includes(ui.field) ? [] : [esc(v.ylabel)];
      headers = ['统计', '光谱', esc(v.condition), ...extra,
        ...areas.map(i => `峰 ${i+1} 面积`), '总面积', 'SSE'];
      rows = S.map((s, i) => {
        const m = M[i] || {}, checked = s.stats !== false;
        const detail = esc([s.name, ...(s.notes || [])].join('　'));
        return `<tr class="${i === idx ? 'an-current' : ''} ${checked ? '' : 'an-skip'}">
          <td><input type="checkbox" data-stats="${i}" ${checked ? 'checked' : ''} aria-label="第 ${i + 1} 条参与统计"></td>
          <td><button type="button" data-select="${i}" title="${detail}">${esc(s.name)}</button></td>
          ${editCell(i, 1, s.condition)}${extra.length ? cell(v.pts[i].y) : ''}
          ${areas.map(j => cell(m.areas?.[j])).join('')}${cell(m.total)}${cell(m.sse)}</tr>`;
      });
      annotation = '勾选只影响统计。可修改实验条件，点击光谱名称回到拟合。图中仅统计指定范围内横纵坐标均有效的点。';
    }
    return `<div class="an-row"><h3>${v.summary ? '重复实验' : v.ref ? '原始记录' : '逐谱结果'}</h3>${tools}
      <div class="an-end">${button('csv', '导出 CSV', 'FileDown')}</div></div>
      <p class="an-info">${annotation}</p>
      <div class="an-scroll"><table><thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead>
        <tbody>${rows.join('')}</tbody></table></div>`;
  }

  function exportData(v) {
    const curve = [['编号', '名称', v.xlabel, v.ylabel, '样本标准差', '纳入统计', '趋势线预测值'],
      ...v.pts.map(p => [p.i + 1, p.name, p.x, p.y, p.error, p.used ? '是' : '否', p.used && v.fit ? v.fit.value(p.x) : null]),
      [], ['有效点数','均值','样本标准差','斜率','截距','回归 R²'],
      [v.points.length, mean(v.ys), sd(v.ys), v.fit?.slope, v.fit?.intercept, v.fit?.r2]];
    if (v.table) curve.push([], v.table.columns, ...v.table.rows);
    else {
      const fields = Object.values(v.fields);
      curve.push([], ['光谱',v.condition,'参与统计',...fields.map(f => f[0])],
        ...S.map((s,i) => [s.name,s.condition,s.stats === false ? '否' : '是', ...fields.map(f => f[1](s, M[i] || {}))]));
    }
    csv(curve, `${P.name}_${v.table?.name || '趋势与统计'}.csv`);
  }

  function resetRange() {
    ui.a = ui.b = ui.lo = ui.hi = null;
  }

  function render() {
    const el = root();
    if (!el) return;
    if (!P || !S.length && !P.tables?.length) {
      el.textContent = '';
      return;
    }
    if (activeProject !== P || activeGroup !== group) {
      activeProject = P;
      activeGroup = group;
      ui = {table: P.kind === 'summary' ? 0 : -1, mode: 'reg', page: -1};
      resetRange();
      el.scrollTop = 0;
    }
    if (!P.tables?.[ui.table]) ui.table = P.kind === 'summary' ? 0 : -1;
    const left = el.querySelector('.an-scroll')?.scrollLeft || 0;
    const top = el.scrollTop;
    view = data();
    el.innerHTML = `<div class="an-frame">
      <section class="an-card"><div class="an-controls">${controls(view)}</div>${isotope()}
        <div class="an-grid"><div class="an-plot">${chart(view)}</div>${figures(view)}</div></section>
      <section class="an-card an-table">${tableContent(view)}</section></div>`;
    el.querySelector('.an-scroll').scrollLeft = left;
    el.scrollTop = top;
    if (!el.dataset.anBound) {
      el.dataset.anBound = '1';
      el.addEventListener('click', action);
      el.addEventListener('change', change);
      el.addEventListener('paste', paste);
    }
  }

  function action(event) {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.dataset.select != null) return selectSpectrum(Number(target.dataset.select));
    const mode = target.dataset.do;
    if (mode === 'csv') return exportData(view);
    if (mode === 'clear') { resetRange(); render(); return; }
    if (mode === 'svg' || mode === 'png') {
      const svg = root().querySelector('.an-plot svg');
      if (svg) exportPlot(svg, mode);
      else toast('尚无可导出的图形。');
    }
    if (mode === 'add' && view.summary) {
      remember();
      const table = view.table;
      table.rows.push(Array(table.columns.length).fill(null));
      refresh();
      root().querySelector('tbody tr:last-child input')?.focus();
    }
  }

  function number(s) {
    const text = s.trim().replace('−','-');
    return text === '' ? null : Number(text);
  }

  function redraw() {
    // Leave input nodes in place so Tab and click can move to the next edit.
    view = data();
    root().querySelector('.an-grid').innerHTML =
      `<div class="an-plot">${chart(view)}</div>${figures(view)}`;
    if (ui.mode === 'pair') root().querySelector('.an-controls').innerHTML = controls(view);
    else root().querySelector('.an-message').textContent = view.message;
  }

  function commit(changes) {
    if (!changes.length) return;
    remember();
    for (const {row, col, value} of changes) {
      if (view.summary) view.table.rows[row][col] = value;
      else S[row].condition = value;
    }
    if (view.summary) recalc(view.table);
    const body = root().querySelector('tbody');
    for (const {row, col, value} of changes) {
      const el = body.rows[row].querySelector(`[data-col="${col}"]`);
      el.title = el.value = value ?? '';
    }
    if (view.summary) {
      for (const row of new Set(changes.map(c => c.row))) {
        for (const cell of body.rows[row].querySelectorAll('[data-out]')) {
          const value = view.table.rows[row][Number(cell.dataset.out)];
          cell.textContent = display(value, 7);
          cell.title = value ?? '';
        }
      }
    } else if (typeof renderSide === 'function') renderSide();
    redraw();
  }

  function change(event) {
    const el = event.target, d = el.dataset;
    if (d.ui) {
      const key = d.ui;
      if (['table','axis'].includes(key)) resetRange();
      if (key === 'table') {
        ui.axis = null;
        ui.page = -1;
        ui.field = null;
      }
      ui[key] = ['axis','field','mode'].includes(key) ? el.value : number(el.value);
      if (key === 'lo' || key === 'hi') redraw();
      else render();
    } else if (d.stats != null) {
      remember();
      S[Number(d.stats)].stats = el.checked;
      refresh();
    } else if (d.row != null) {
      const value = el.type === 'text' ? el.value.trim() : number(el.value);
      if (el.validity.badInput || typeof value === 'number' && !finite(value)) {
        toast('请输入有限数值，留空表示缺失。');
        render();
        return;
      }
      commit([{row:Number(d.row), col:Number(d.col), value}]);
    }
  }

  function paste(event) {
    const el = event.target;
    if (el.dataset.row == null) return;
    const text = event.clipboardData?.getData('text/plain') || '';
    if (!/[\n\t]/.test(text)) return;
    event.preventDefault();
    const rows = text.replace(/\r/g,'').replace(/\n$/, '').split('\n');
    const changes = [];
    const body = el.closest('tbody'), row = Number(el.dataset.row), col = el.closest('td').cellIndex;
    for (let j = 0; j < rows.length; ++j) {
      const fields = rows[j].split('\t');
      for (let k = 0; k < fields.length; ++k) {
        const input = body.rows[row+j]?.cells[col+k]?.querySelector('input[data-row]');
        if (!input) return toast('粘贴区域超出可编辑范围。请先新增行或缩小选区。');
        const value = input.type === 'text' ? fields[k].trim() : number(fields[k]);
        if (typeof value === 'number' && !finite(value)) return toast(`第 ${j + 1} 行含有无效数值。`);
        changes.push({row: row+j, col: Number(input.dataset.col), value});
      }
    }
    commit(changes);
  }

  window.renderAnalysis = render;
})();
