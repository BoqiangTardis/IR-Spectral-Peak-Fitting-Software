/* Review raw measurements before replacing a project or adding to the current group. */
(() => {
  'use strict';

  function defaults(t) {
    return {sheet:t.sheet, x:t.x, ys:[...t.ys], start:t.start, end:t.end,
      layout:t.layout, transpose:t.transpose, x0:null, step:null};
  }

  function validate(item) {
    if (!item.preview || item.error) return item.error || '未能读取此文件。';
    const o=item.options;
    if (!Number.isInteger(o.start) || !Number.isInteger(o.end) ||
        o.start<1 || o.end>item.preview.length || o.end-o.start<4)
      return '请检查起止行，至少需要 5 个采样点。';
    if (!o.ys.length) return '请在预览表头勾选至少一列信号。';
    if (o.layout==='yonly' && (!Number.isFinite(o.x0) || !Number.isFinite(o.step) || !o.step))
      return '只有信号列时，请填写第一个波数和非零步长。';
    return '';
  }

  window.showMapping = function showMapping(pending) {
    if (!pending.length) return toast('没有可导入的数据。', true);
    const many=pending.length>1, canAppend=!!S.length;
    const selected=new Set();
    const filename=item=>item.name || item.file?.name || '粘贴数据';
    const fileErrors=pending.filter(item=>item.error || !item.preview);
    for (const item of pending) {
      if (!fileErrors.includes(item)) {
        item.options=defaults(item.preview);
        selected.add(item);
      }
    }
    let index=Math.max(0,pending.findIndex(item=>selected.has(item)));
    let waiting=false;
    const checked=()=>pending.filter(item=>selected.has(item));
    const initialName=many?'多谱拟合':filename(pending[0]).replace(/\.[^/.]+$/,'');
    const append=canAppend && P?.kind==='data';
    const destination=canAppend?`<label class="field">导入到
      <select id="mapDestination">${opt('append','追加到光谱列表',append)}${opt('new','新建项目',!append)}</select></label>`:'';
    const errors=fileErrors.length?`<details class="map-errors" ${!selected.size?'open':''}>
      <summary>${fileErrors.length} 个文件无法读取，已跳过</summary>
      ${fileErrors.map(item=>`<div><b>${esc(filename(item))}</b>　${esc(item.error?.message||item.error||'未能读取数据。')}</div>`).join('')}
    </details>`:'';
    dialog('导入原始光谱',`<div id="rawMap">
      ${errors}
      <div class="map-files">
        <span class="map-file-icon">${ic('FileSpreadsheet',18)}</span>
        ${many?`<select id="mapFile" aria-label="选择要预览的文件"></select>
          <button id="mapPrev" class="bare only" title="上一个文件">${ic('ChevronLeft')}</button>
          <button id="mapNext" class="bare only" title="下一个文件">${ic('ChevronRight')}</button>
          <label class="map-include"><input type="checkbox" id="mapInclude">导入此文件</label>`:
          `<b class="grow cut" title="${esc(filename(pending[0]))}">${esc(filename(pending[0]))}</b>`}
        <span id="mapSummary"></span>
      </div>
      <div id="mapMain"></div>
      <div class="map-settings">
        ${destination}
        <label class="field map-project">项目名称<input id="mapName" type="text" maxlength="120" value="${esc(initialName)}"></label>
        ${canAppend?`<label class="map-reuse" title="沿用当前光谱的峰参数、基线、拟合区间与约束"><input type="checkbox" id="useModel">套用当前谱设置</label>`:''}
        <label class="field map-model">初始峰型<select id="model">${modelOptions('gauss')}</select></label>
        <label class="field map-count">峰数<select id="count">${opt(0,'自动识别',true)}${Array.from({length:16},(_,i)=>opt(i+1,i+1+' 个')).join('')}</select></label>
      </div>
      <div class="map-actions">
        <span id="mapStatus" role="status" aria-live="polite"></span>
        <button id="mapped">仅导入</button>
        <button id="mapFit" class="primary">${ic('Sparkles',15)}导入并自动拟合</button>
      </div>
    </div>`, 930);
    const root=$('#rawMap');
    const target=()=>$('#mapDestination')?.value==='append';
    const reuse=()=>!!$('#useModel')?.checked;

    function updateSummary() {
      const files=checked();
      const n=files.reduce((sum,item)=>sum+item.options.ys.length,0);
      $('#mapSummary').textContent=(many?files.length+' / '+pending.length+' 个文件　':'')+n+' 条光谱';
      if (many) {
        $('#mapFile').innerHTML=pending.map((item,i)=>{
          const status=selected.has(item)?(validate(item)?'待检查':item.options.ys.length+' 条'):'跳过';
          return opt(i,`${i+1}.  ${filename(item)}  ·  ${status}`,i===index);
        }).join('');
      }
      const invalid=files.find(item=>validate(item));
      const error=invalid?validate(invalid):files.length?'':'请至少选择一个文件。';
      const status=$('#mapStatus');
      status.classList.toggle('map-warning',!!error);
      if (!waiting) {
        const prefix=invalid && many?'第 '+(pending.indexOf(invalid)+1)+' 个文件　':'';
        status.textContent=error?prefix+error:reuse()?'沿用当前谱的峰、基线、区间及参数约束。':
          $('#count').value==='0'?'自动拟合时识别峰数。「仅导入」先用单峰预览。':'仅导入可先检查初值、手动调整拟合范围。';
      }
      $('#mapped').disabled=$('#mapFit').disabled=waiting || !files.length;
      $('#count').disabled=$('#model').disabled=reuse();
    }

    function updateProject() {
      const input=$('#mapName');
      if (input.disabled!==target()) {
        if (target()) {
          input.dataset.newName=input.value;
          input.value=P.name;
        } else input.value=input.dataset.newName || initialName;
        input.disabled=target();
      }
      updateSummary();
    }

    function showTable(reset=false) {
      const item=pending[index], t=item.preview, o=item.options;
      const table=$('#mapTable');
      const scroll=table.scrollLeft, top=table.scrollTop;
      const chosen=new Set(o.ys);
      const isX=j=>o.layout==='pairs'?chosen.has(j+1):o.layout==='shared' && j===o.x;
      const colors=t.columns.map((_,j)=>isX(j)?'map-x':chosen.has(j)?'map-y':'map-ignored');
      const label=j=>String(t.preview[o.start-2]?.[j]??(o.start===t.start?t.labels[j]:'')).trim();
      const header=t.columns.map((letter,j)=>{
        const hint=label(j), axis=isX(j) || o.layout==='pairs' && j===0;
        const title=hint?letter+' · '+hint:letter;
        return `<th class="${colors[j]}"><div title="${esc(title)}">
          ${axis?`<span>${letter}　${isX(j)?'波数':'待配对'}</span>`:
            `<label><input type="checkbox" data-y="${j}" ${chosen.has(j)?'checked':''}>${letter}　信号</label>`}
          ${hint?`<small class="cut">${esc(hint)}</small>`:''}</div></th>`;
      }).join('');
      const data=t.preview.map((r,i)=>{
        const row=i+1;
        return `<tr class="${row<o.start||row>o.end?'map-out':''}">
          <th>${row}</th>${t.columns.slice(0,80).map((_,j)=>`<td class="${colors[j]}"><div class="cut" title="${esc(r[j])}">${esc(r[j])}</div></td>`).join('')}
          ${t.columns.length>80?`<td colspan="${t.columns.length-80}" class="map-ignored">仅预览前 80 列</td>`:''}</tr>`;
      }).join('');
      table.innerHTML=`<table><thead><tr><th>行</th>${header}</tr></thead><tbody>${data}</tbody></table>`;
      if (reset && o.start>3 && o.start<=t.preview.length) {
        table.scrollTop=(o.start-2)*(table.querySelector('tbody tr')?.offsetHeight||25);
      } else {
        table.scrollTop=top;table.scrollLeft=scroll;
      }
      $('#mapSignalCount').textContent=o.ys.length+' 列信号';
      updateSummary();
    }

    function renderFile() {
      const item=pending[index], t=item.preview, o=item.options, invalid=!!item.error || !t;
      if (many) {
        $('#mapPrev').disabled=index===0;
        $('#mapNext').disabled=index===pending.length-1;
        $('#mapInclude').checked=selected.has(item);
        $('#mapInclude').disabled=invalid;
      }
      const main=$('#mapMain');
      if (invalid) {
        main.innerHTML='<div class="map-hint map-warning">无法读取此文件。可切换到其他文件继续导入。</div>';
        return updateSummary();
      }
      const start=number('mapStart',o.start,`min="1" max="${t.length}"`);
      const end=number('endRow',o.end,`min="1" max="${t.length}"`);
      main.innerHTML=`<div class="map-fields">
        ${t.sheets.length>1?`<label class="field map-sheet">工作表<select id="sheet">${t.sheets.map(v=>opt(v,v,v===o.sheet)).join('')}</select></label>`:''}
        <label class="field">排列方向<select id="transpose">${opt('0','每列一条谱',!o.transpose)}${opt('1','每行一条谱',o.transpose)}</select></label>
        <label class="field">波数与信号<select id="mapLayout">${opt('shared','共用波数列',o.layout==='shared')}${opt('pairs','波数 + 信号成对',o.layout==='pairs')}${opt('yonly','仅有信号列',o.layout==='yonly')}</select></label>
        ${o.layout==='shared'?`<label class="field map-narrow">波数列<select id="xColumn">${t.columns.map((v,j)=>opt(j,v,j===o.x)).join('')}</select></label>`:''}
        <label class="field map-narrow">起始行${start}</label><label class="field map-narrow">结束行${end}</label>
        ${many?`<button class="text" id="mapSync" title="复制列选择和起止行到列数与排列方向相同的已选文件">${ic('Copy',14)}应用到同列数文件</button>`:''}
      </div>
      ${o.layout==='yonly'?`<div class="map-axis">
        <label class="field">起始波数 (cm⁻¹)${number('mapX0',o.x0,'placeholder="例如 4000"')}</label>
        <label class="field">步长 (cm⁻¹)${number('mapStep',o.step,'placeholder="例如 −2"')}</label>
        <span>按数据原顺序填写。波数递减时使用负步长。</span></div>`:''}
      <div class="map-subtitle"><b>勾选信号列</b><span id="mapSignalCount"></span>
        <button class="text" id="allY">全选</button><button class="text" id="noY">全不选</button>
        <span class="grow"></span><span>预览前 ${t.preview.length} 行，共 ${t.length} 行</span></div>
      <div id="mapTable" tabindex="0"></div>
      <div class="map-hint">${ic('Info',14)}
        <span>${o.layout==='pairs'?'每个选中的信号列与左边相邻的波数列配对。':
                '首个数据行的上一行用作谱名，灰色行不参与计算。'}
          ${o.transpose?'行号与列号对应转置后的数据。':''}
          ${t.warnings?.filter(msg=>msg.includes('512')).map(esc).join('')||''}
        </span></div>`;
      showTable(true);
    }

    function hold(on,message='') {
      waiting=on;
      root.inert=on;
      $('#close').disabled=on;
      $('#mapped').disabled=$('#mapFit').disabled=on;
      $('#mapStatus').textContent=message;
    }

    async function reload(item,request) {
      hold(true,'正在重新读取数据…');
      try {
        const t=await requestSource(item.file,request);
        if (!t?.preview) throw Error('未能读取工作表，请检查数据区域。');
        item.preview=t;
        item.options=defaults(t);
      } catch (err) {
        toast(err.message||String(err),true);
      } finally {
        if (root.isConnected) { hold(false);renderFile() }
      }
    }

    async function submit(andFit) {
      if (waiting) return;
      const files=checked(), invalid=files.find(item=>validate(item));
      if (!files.length) return toast('请选择要导入的文件。',true);
      if (invalid) {
        index=pending.indexOf(invalid);renderFile();
        const input=$('#mapX0') && !Number.isFinite(invalid.options.x0) ? $('#mapX0') : $('#mapStep');
        input?.focus();
        return toast(validate(invalid),true);
      }
      const options={append:target(),copy:reuse(),model:$('#model').value,
        count:+$('#count').value,andFit,name:$('#mapName').value.trim()||initialName};
      hold(true,andFit?'正在导入并拟合…':'正在导入光谱…');
      try {
        await commitRaw(files,options);
      } catch (err) {
        toast(err.message||String(err),true);
      } finally {
        if (root.isConnected && dlg.open) { hold(false);updateSummary() }
      }
    }

    function allSignals(item) {
      const o=item.options, t=item.preview;
      const available=t.numeric.length?t.numeric:t.columns.map((_,j)=>j);
      if (o.layout==='pairs') return t.layout==='pairs'?[...t.ys]:
        available.filter(j=>j>o.x && (j-o.x)%2===1);
      return available.filter(j=>o.layout==='yonly' || o.x!==j);
    }

    root.addEventListener('input',e=>{
      const o=pending[index].options;
      if (['mapX0','mapStep'].includes(e.target.id)) {
        o[e.target.id==='mapX0'?'x0':'step']=e.target.valueAsNumber;
        updateSummary();
      }
    });

    root.addEventListener('change',e=>{
      if (waiting) return;
      const el=e.target, item=pending[index], o=item.options;
      switch (el.id) {
        case 'mapFile': index=+el.value;return renderFile();
        case 'mapInclude':
          if (el.checked) selected.add(item);else selected.delete(item);
          return updateSummary();
        case 'sheet': return reload(item,{sheet:el.value});
        case 'transpose': return reload(item,{sheet:o.sheet,transpose:el.value==='1'});
        case 'mapLayout':
          o.layout=el.value;o.ys=allSignals(item);return renderFile();
        case 'mapStart': o.start=el.valueAsNumber;return showTable();
        case 'endRow': o.end=el.valueAsNumber;return showTable();
        case 'xColumn':
          o.x=+el.value;o.ys=allSignals(item);return showTable();
        case 'mapDestination':case 'useModel':case 'count': return updateProject();
      }
      if (el.dataset.y!=null) {
        const j=+el.dataset.y;
        toggle(o.ys,j,el.checked);
        if (el.checked && o.layout==='pairs') toggle(o.ys,j-1,false);
        o.ys.sort((a,b)=>a-b);
        showTable();
      }
    });

    root.addEventListener('click',e=>{
      const btn=e.target.closest('button');
      if (!btn || waiting) return;
      const item=pending[index], o=item.options;
      switch(btn.id) {
        case 'mapPrev': index--;return renderFile();
        case 'mapNext': index++;return renderFile();
        case 'noY': o.ys=[];return showTable();
        case 'allY': o.ys=allSignals(item);return showTable();
        case 'mapped':return submit(false);
        case 'mapFit':return submit(true);
        case 'mapSync': {
          let count=0;
          for (const dest of checked()) {
            if (item===dest || item.preview.columns.length!==dest.preview.columns.length ||
                item.preview.transpose!==dest.preview.transpose) continue;
            const end=o.end===item.preview.end?dest.preview.end:Math.min(o.end,dest.preview.length);
            dest.options={...o,ys:[...o.ys],sheet:dest.preview.sheet,end};
            count++;
          }
          updateSummary();
          return toast(count?'已复制到另外 '+count+' 个文件。':'没有其他同列数、同排列方向的已选文件。');
        }
      }
    });
    renderFile();
    updateProject();
  };
})();

