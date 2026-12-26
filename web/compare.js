/* Overlay independent, ascending native grids without resampling their stored data. */
(() => {
  'use strict';
  const modes = {raw:'实测', fitY:'总拟合', corrected:'扣基线', residual:'残差'};
  const models = {gauss:'高斯', pv:'伪 Voigt', lorentz:'洛伦兹'};
  const colors = ['#087f78','#7760c8','#da8417','#2673be','#cb5577','#609028','#7d4a27','#0296b2','#ad4dab','#53677c'];
  const color = i => colors[i] || `hsl(${(i*137.508)%360}, 65%, 41%)`;
  const el = id => document.querySelector('#compare '+id);
  const finite = Number.isFinite;
  function label(o, maxWidth=22) {
    // Instrument filenames frequently differ only by the scan number at the end.
    const chars=Array.from(o.name);
    const width=c=>c.charCodeAt(0)>255?2:1;
    if(chars.reduce((a,c)=>a+width(c),0)<=maxWidth)return o.name;
    const limit=Math.floor((maxWidth-1)/2);
    let left='',right='',used=0;
    for(const c of chars){used+=width(c);if(used>limit)break;left+=c}
    used=0;
    for(const c of chars.reverse()){used+=width(c);if(used>limit)break;right=c+right}
    return left+'…'+right;
  }
  let project, seriesGroup, lastMetrics, ui, entries=[], span, overlap, observer, serial=0;
  let cache = new WeakMap();
  let visible = [], range;
  const pick = (a,b) => a?.[b];
  const spanOf = o => [o.x[0],o.x.at(-1)];
  const isShown = o => !ui.hidden.has(o.x);
  const symbol = o => `<i class="cmp-chip" style="--cmp-color:${o.color}"></i>`;
  function lower(x,v) {
    let l=0, h=x.length;
    while(l<h) {
      const m=(l+h)>>>1;
      if(x[m]<v)l=m+1; else h=m;
    }
    return l;
  }
  // Interpolate only between measured neighboring samples. Never extend a trace.
  function at(o,v) {
    const {x,y}=o, j=lower(x,v);
    if(j===x.length)return null;
    if(x[j]===v)return finite(y[j]) ? y[j] : null;
    if(!j||!finite(y[j])||!finite(y[j-1]))return null;
    return y[j-1] + (v-x[j-1])/(x[j]-x[j-1])*(y[j]-y[j-1]);
  }

  function intervalState(o,lo,hi) {
    if(hi<o.x[0] || lo>o.x.at(-1))return null;
    const start=lower(o.x,lo), stop=lower(o.x,hi);
    let min=Infinity, max=-Infinity;
    function accept(v){
      if(finite(v)) { min=Math.min(min,v);max=Math.max(max,v) }
    }
    accept(at(o,lo));accept(at(o,hi));
    for(let i=start;i<stop;i++)accept(o.y[i]);
    if(min>max)return null;
    const divisor = ui.normalize ? Math.max(Math.abs(min),Math.abs(max))||1 : 1;
    return {...o,start,stop,min:min/divisor,max:max/divisor,divisor};
  }

  function ticks(a,b,n) {
    const raw=(b-a)/Math.max(1,n), base=10**Math.floor(Math.log10(raw));
    const step=base*[1,2,2.5,5,10].find(i=>i*base>=raw), t=[];
    if(!finite(step)||step<=0)return t;
    for(let v=Math.ceil(a/step-1e-9)*step;v<=b+step*1e-8&&t.length<50;v+=step)
      t.push(Math.abs(v)<step*1e-8?0:+v.toPrecision(10));
    return t;
  }

  function draw() {
    const box=el('.cmp-plot');
    if(!box||!box.clientWidth)return;
    const W=box.clientWidth, H=box.clientHeight, [a,b]=range;
    const x0=W>=640?94:71, x1=W-21, y0=14, y1=H-51;
    const need=entries.filter(isShown);
    visible=need.map(o=>intervalState(o,a,b)).filter(Boolean);
    const note=el('.cmp-note');
    const outside=need.length-visible.length;
    note.innerHTML=`<span>${visible.length} 条可见 · 波数 ${fmt(a,8)} 至 ${fmt(b,8)} cm⁻¹</span>
      ${outside?`<span class="cmp-warning">${outside} 条超出显示区间</span>`:''}
      <span class="grow"></span><span>${ui.normalize?'各谱除以显示区间内的最大绝对值，保留正负号。':'拖动放大，双击恢复全谱。点击图例隐藏曲线。'}</span>`;
    if(entries.length===1)note.insertAdjacentHTML('afterbegin','<span class="cmp-warning">请在左侧再勾选光谱进行比对。</span>');
    if(!visible.length){
      box.innerHTML=`<div class="cmp-empty">${need.length?'本区间没有实测数据，请调整波数范围。':'曲线已全部隐藏，点击图例恢复显示。'}</div>`;
      el('.cmp-title').querySelectorAll('button').forEach(b=>b.disabled=true);
      return;
    }
    el('.cmp-title').querySelectorAll('button').forEach(b=>b.disabled=false);
    let ymin=Infinity,ymax=-Infinity;
    visible.forEach(o=>{ymin=Math.min(ymin,o.min);ymax=Math.max(ymax,o.max)});
    const padding=(ymax-ymin)*.085 || Math.abs(ymax)*.06 || .01;
    ymin-=padding;ymax+=padding;
    const X=v=>x0+(ui.reverse?b-v:v-a)/(b-a)*(x1-x0);
    const Y=v=>y1-(v-ymin)/(ymax-ymin)*(y1-y0);
    const dataX=p=>ui.reverse?b-(p-x0)/(x1-x0)*(b-a):a+(p-x0)/(x1-x0)*(b-a);
    const line=(ax,ay,bx,by,stroke='#e4ebf1',dash='')=>`<line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}" stroke="${stroke}" stroke-dasharray="${dash}"/>`;
    let svg=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="Segoe UI, Microsoft YaHei UI, sans-serif" font-size="${W<640?10:11.5}" fill="#607389" text-anchor="middle" role="img" aria-label="已选光谱叠加图">
      <rect width="${W}" height="${H}" fill="#fff"/>
      <defs><clipPath id="cmp-clip"><rect x="${x0-1}" y="${y0}" width="${x1-x0+2}" height="${y1-y0}"/></clipPath></defs>`;
    for(const t of ticks(ymin,ymax,(y1-y0)/44)){
      svg+=line(x0,Y(t),x1,Y(t),t===0?'#b4c4d2':'#e4eaf0')+`<text x="${x0-9}" y="${Y(t)+4}" text-anchor="end">${fmt(t,5)}</text>`;
    }
    for(const t of ticks(a,b,(x1-x0)/83)){
      svg+=line(X(t),y0,X(t),y1,'#e4ebf1','3 4')+`<text x="${X(t)}" y="${y1+18}">${t}</text>`;
    }
    const yTitle=(ui.normalize?'归一化':'')+modes[ui.field]+(ui.field==='residual'?'':'信号');
    svg+=`<text x="15" y="${(y1+y0)/2}" transform="rotate(-90 15 ${(y1+y0)/2})" fill="#395166" font-size="12">${yTitle}</text>
      <text x="${(x1+x0)/2}" y="${H-8}" fill="#395166" font-size="12">波数 (cm⁻¹)</text>
      <g clip-path="url(#cmp-clip)">`;
    for(const o of visible) {
      let d='',pen=false,points=0;
      function point(x,y){
        if(!finite(y)){pen=false;return}
        d+=(pen?'L':'M')+X(x).toFixed(2)+','+Y(y/o.divisor).toFixed(2);
        pen=true;points++;
      }
      if(o.x[o.start]!==a)point(a,at(o,a));
      // Keep extrema of each bucket if the sample count far exceeds the pixel width.
      const stride=Math.max(1,Math.floor((o.stop-o.start)/(x1-x0)/2));
      for(let j=o.start;j<o.stop;j+=stride){
        const last=Math.min(j+stride,o.stop);
        let min=j,max=j;
        for(let k=j+1;k<last;k++){
          if(o.y[k]<o.y[min])min=k;
          if(o.y[k]>o.y[max])max=k;
        }
        const first=Math.min(min,max),second=Math.max(min,max);
        point(o.x[first],o.y[first]);
        if(second!==first)point(o.x[second],o.y[second]);
        if(last===o.stop&&last-1!==second)point(o.x[last-1],o.y[last-1]);
      }
      point(b,at(o,b));
      if(points===1)d+='h.01';
      svg+=`<path stroke="${o.color}" stroke-width="${points===1?4:visible.length>9?1.45:1.95}" fill="none" stroke-linecap="round" stroke-linejoin="round" d="${d}"/>`;
    }
    box.innerHTML=svg+`</g>
      <g class="interact">
        <g id="cmp-guide" visibility="hidden"></g>
        <rect id="cmp-brush" y="${y0}" height="${y1-y0}" fill="#0d9488" opacity=".13" width="0"/>
        <rect id="cmp-hit" x="${x0}" y="${y0}" width="${x1-x0}" height="${y1-y0}" fill="transparent" cursor="crosshair"/>
      </g></svg><div class="cmp-hover" hidden></div>`;
    const hit=el('#cmp-hit'),tip=el('.cmp-hover'),guide=el('#cmp-guide'),brush=el('#cmp-brush');
    const pixel=e=>Math.min(x1,Math.max(x0,e.clientX-box.getBoundingClientRect().left));
    const hide=()=>{tip.hidden=true;guide.setAttribute('visibility','hidden')};
    let drag=null;
    hit.onpointerleave=hide;
    hit.onpointerdown=e=>{hide();drag=pixel(e);hit.setPointerCapture(e.pointerId)};
    hit.onpointercancel=()=>{drag=null;brush.setAttribute('width',0)};
    hit.onpointerup=e=>{
      if(drag==null)return;
      const x=pixel(e), from=drag;
      drag=null;brush.setAttribute('width',0);
      if(Math.abs(x-from)>5)setRange(...[dataX(x),dataX(from)].sort((u,v)=>u-v));
    };
    hit.ondblclick=()=>setRange(...span);
    hit.onpointermove=e=>{
      const x=pixel(e),y=e.clientY-box.getBoundingClientRect().top;
      if(drag!==null){
        brush.setAttribute('x',Math.min(x,drag));brush.setAttribute('width',Math.abs(x-drag));return;
      }
      const v=dataX(x), values=[];
      let path=line(x,y0,x,y1,'#8299ad','4 4');
      for(const o of visible){
        const current=at(o,v);
        if(!finite(current))continue;
        const val=current/o.divisor, py=Y(val);
        values.push({o,val,distance:Math.abs(y-py)});
        path+=`<circle cx="${x}" cy="${py}" r="3.6" stroke="#fff" stroke-width="1.5" fill="${o.color}"/>`;
      }
      if(!values.length){hide();return}
      guide.innerHTML=path;
      guide.setAttribute('visibility','visible');
      const maxRows=Math.min(10,Math.max(3,Math.floor((H-80)/22)));
      if(values.length>maxRows)values.sort((p,q)=>p.distance-q.distance);
      tip.innerHTML=`<b>${fmt(v,8)} cm⁻¹</b>　<small>线性插值</small><hr>`+
        values.slice(0,maxRows).map(({o,val})=>`<div>${symbol(o)}<span class="cut grow">${esc(label(o,18))}</span><b>${fmt(val,6)}</b></div>`).join('')+
        (values.length>maxRows?`<small>显示距指针最近的 ${maxRows} 条</small>`:'');
      tip.hidden=false;
      tip.style.left=Math.max(4,x+tip.offsetWidth+22>W?x-tip.offsetWidth-14:x+14)+'px';
      tip.style.top=Math.max(3,Math.min(H-tip.offsetHeight-5,y-tip.offsetHeight*.45))+'px';
    };
  }

  function setRange(a,b){
    if(!finite(a)||!finite(b)||a>=b||b<span[0]||a>span[1]||Math.min(b,span[1])<=Math.max(a,span[0])){
      toast('请输入与已选光谱重合的显示区间，下限应小于上限。',true);return;
    }
    range=[Math.max(a,span[0]),Math.min(b,span[1])];
    ui.range=(range[0]===span[0]&&range[1]===span[1])?null:range;
    el('#cmp-lo').value=+range[0].toPrecision(12);
    el('#cmp-hi').value=+range[1].toPrecision(12);
    draw();
  }

  function legend(){
    el('.cmp-legend').innerHTML=entries.map(o=>`<button type="button" data-cmp-line="${o.i}" aria-pressed="${isShown(o)}" title="${esc(o.name)}"><i class="cmp-line" style="--cmp-color:${o.color}"></i><span class="cut">${esc(label(o,18))}</span></button>`).join('')+
      (entries.some(o=>!isShown(o))?'<button class="cmp-restore">全部显示</button>':'');
    el('.cmp-legend').onclick=e=>{
      const btn=e.target.closest('button');
      if(!btn)return;
      if(btn.classList.contains('cmp-restore'))ui.hidden=new WeakSet();
      else{
        const o=entries.find(o=>o.i===Number(btn.dataset.cmpLine));
        if(o)ui.hidden[isShown(o)?'add':'delete'](o.x);
      }
      legend();draw();
    };
  }

  function table(){
    let total=0;
    for(const o of entries)total=Math.max(total,o.s.models.length);
    if(ui.peak>total)ui.peak=0;
    const selector=total>1?`<select id="cmp-peak" aria-label="比较分峰"><option value="0">全部分峰</option>${Array.from({length:total},(_,k)=>`<option value="${k+1}" ${ui.peak===k+1?'selected':''}>峰 ${k+1}</option>`).join('')}</select>`:'';
    const cols=['光谱','条件','分峰','峰型','峰位 (cm⁻¹)','FWHM (cm⁻¹)','区间面积','各峰总面积','拟合 SSE','拟合范围 (cm⁻¹)','积分范围 (cm⁻¹)'];
    const source=[];
    for(const o of entries){
      const {s,m}=o;
      for(let j=0;j<Math.max(s.models.length,ui.peak,1);j++){
        if(ui.peak&&ui.peak!==j+1)continue;
        const type=s.models[j], center=s.params['c'+(j+1)];
        const interval=r=>r?fmt(r[0],8)+'–'+fmt(r[1],8):'—';
        source.push({o,row:[o.name,s.condition,type?'峰 '+(j+1):'—',models[type]||'—',center,
          pick(m.fwhm,j),pick(m.areas,j),m.total,m.sse,interval(s.fit),interval(s.area)]});
      }
    }
    const renderCell=v=>`<td title="${esc(v)}">${typeof v==='string'?esc(v):fmt(v,7)}</td>`;
    el('.cmp-data').innerHTML=`<div class="cmp-tabletop"><h3>分峰结果</h3>${selector}
        <span class="grow"></span><button id="cmp-parameters">${ic('Download',15)}参数 CSV</button></div>
      <p class="cmp-hint">按峰序号列出勾选光谱的当前参数。图上缩放、隐藏或归一化均不改变表格。点击谱名返回拟合。</p>
      <div class="cmp-scroll"><table><thead><tr>${cols.map(t=>`<th>${t}</th>`).join('')}</tr></thead><tbody>
      ${source.map(({o,row})=>`<tr><td><button type="button" data-cmp-row="${o.i}" title="${esc(o.name)}">${symbol(o)}<span class="cut">${esc(label(o,21))}</span></button></td>${row.slice(1).map(renderCell).join('')}</tr>`).join('')}
      </tbody></table></div>`;
    if(el('#cmp-peak'))el('#cmp-peak').onchange=e=>{ui.peak=Number(e.target.value);table()};
    el('.cmp-scroll').onclick=e=>{const b=e.target.closest('[data-cmp-row]');if(b)selectSpectrum(Number(b.dataset.cmpRow))};
    el('#cmp-parameters').onclick=()=>csv([cols,...source.map(r=>r.row)],P.name+'_分峰参数.csv');
  }

  function curveCSV(){
    const [a,b]=range;
    const rows=[['光谱','波数 (cm⁻¹)',modes[ui.field]+'信号','图示值','归一化除数']];
    for(const o of visible){
      for(let j=lower(o.x,a);j<o.x.length&&o.x[j]<=b;j++){
        const v=o.y[j];
        rows.push([o.name,o.x[j],v,finite(v)?v/o.divisor:null,o.divisor]);
      }
    }
    if(rows.length===1)return toast('此范围内只有插值，没有实测点。请扩大范围。');
    csv(rows,P.name+'_'+modes[ui.field]+'_比对曲线.csv');
  }

  function save(format){
    const original=el('.cmp-plot svg');
    if(!original)return;
    const svg=original.cloneNode(true), box=svg.viewBox.baseVal;
    const width=box.width,height=box.height, n=Math.max(1,Math.floor((width-30)/202));
    const title=(ui.normalize?'归一化 · ':'')+modes[ui.field]+'光谱比对';
    const header=44+21*Math.ceil(visible.length/n);
    svg.setAttribute('viewBox',`0 -${header} ${width} ${height+header}`);
    const g=document.createElementNS('http://www.w3.org/2000/svg','g');
    g.setAttribute('text-anchor','start');
    g.innerHTML=`<rect x="0" y="-${header}" width="${width}" height="${header}" fill="white"/>
      <text x="18" y="${24-header}" fill="#182b40" font-size="15" font-weight="600">${title}</text>`+
      visible.map((o,i)=>{
        const x=18+(i%n)*(width-30)/n,y=49-header+21*Math.floor(i/n);
        return `<path d="M${x},${y-4}h18" stroke="${o.color}" stroke-width="3"/><text x="${x+25}" y="${y}" font-size="12" fill="#3f5369">${esc(label(o,16))}</text>`;
      }).join('');
    svg.append(g);
    exportPlot(svg,format);
  }

  function mount(){
    const cmp=document.querySelector('#compare');
    const scroll=cmp.scrollTop;
    const r=ui.range;
    range=r&&Math.min(r[1],span[1])>Math.max(r[0],span[0])?[Math.max(r[0],span[0]),Math.min(r[1],span[1])]:span;
    const common=overlap[1]>overlap[0];
    cmp.innerHTML=`<div class="cmp-frame">
      <div class="cmp-title"><h2>多谱比对</h2><span>已勾选 ${entries.length} 条</span>
        <div class="cmp-actions">
          <button id="cmp-svg" title="导出图形 SVG">${ic('Download',15)}SVG</button>
          <button id="cmp-png" title="导出图形 PNG">${ic('Image',15)}PNG</button>
          <button id="cmp-csv" title="按显示范围导出可见曲线的原始采样点">${ic('Download',15)}曲线 CSV</button>
        </div>
      </div>
      <section class="panel">
        <div class="cmp-tools">
          <div class="cmp-section">
            <div class="seg">${Object.entries(modes).map(([key,t])=>`<button data-cmp-mode="${key}" class="${key===ui.field?'selected':''}">${t}</button>`).join('')}</div>
            <label class="small" title="各曲线除以当前显示范围内的最大绝对值"><input id="cmp-normal" type="checkbox" ${ui.normalize?'checked':''}>归一化</label>
          </div>
          <div class="cmp-range">
            <label for="cmp-lo">波数 (cm⁻¹)</label>
            <form id="cmp-range"><input type="number" id="cmp-lo" aria-label="波数下限" value="${+range[0].toPrecision(12)}" step="any" required> 至
            <input type="number" id="cmp-hi" aria-label="波数上限" value="${+range[1].toPrecision(12)}" step="any" required><button>应用</button></form>
            <button id="cmp-intersection" ${common?'':'disabled'} title="${common?'显示所有已选光谱共同覆盖的波数':'勾选光谱没有共同的波数区间'}">共同区间</button>
            <button id="cmp-full">全谱</button>
            <button id="cmp-reverse" title="反转波数轴" aria-label="反转波数轴">${ic('ArrowLeftRight')}</button>
          </div>
        </div>
        <div class="cmp-legend"></div>
        <div class="cmp-plot"></div>
        <div class="cmp-note"></div>
      </section>
      <section class="panel cmp-data"></section>
    </div>`;
    legend();table();
    el('.cmp-section').onclick=e=>{
      const btn=e.target.closest('[data-cmp-mode]');
      if(btn&&btn.dataset.cmpMode!==ui.field){ui.field=btn.dataset.cmpMode;renderCompare()}
    };
    el('#cmp-normal').onchange=e=>{ui.normalize=e.target.checked;draw()};
    el('#cmp-reverse').onclick=()=>{ui.reverse=!ui.reverse;draw()};
    el('#cmp-full').onclick=()=>setRange(...span);
    el('#cmp-intersection').onclick=()=>setRange(...overlap);
    el('#cmp-range').onsubmit=e=>{
      e.preventDefault();setRange(el('#cmp-lo').valueAsNumber,el('#cmp-hi').valueAsNumber)
    };
    el('#cmp-csv').onclick=curveCSV;
    el('#cmp-svg').onclick=()=>save('svg');
    el('#cmp-png').onclick=()=>save('png');
    draw();
    observer=new ResizeObserver(draw);
    observer.observe(el('.cmp-plot'));
    cmp.scrollTop=scroll;
  }

  async function renderCompare() {
    const id=++serial;
    observer?.disconnect();
    const cmp=document.querySelector('#compare');
    if(!cmp)return;
    if(project!==P||seriesGroup!==group){
      project=P;seriesGroup=group;
      ui={field:'raw',normalize:false,reverse:true,hidden:new WeakSet(),range:null,peak:0};
      cmp.scrollTop=0;
    }
    if(M!==lastMetrics){lastMetrics=M;cache=new WeakMap()}
    const selected=[];
    S.forEach((s,i)=>{
      if(s.enabled&&s.x.length)selected.push({s,i,name:s.name||('光谱 '+(i+1)),x:s.x,color:color(i),m:M[i]||{}});
    });
    if(!selected.length){
      cmp.innerHTML='<div class="panel cmp-empty"><h2>选择光谱进行比对</h2>请在光谱列表勾选需要叠加的光谱。</div>';return;
    }
    const seen=new Set();
    for(const o of selected) {
      let name=o.name,n=2;
      while(seen.has(name))name=o.name+' ('+(n++)+')';
      seen.add(name);o.name=name;
    }
    const pending=selected.filter(o=>!cache.has(o.s));
    if(ui.field!=='raw'&&pending.length){
      cmp.innerHTML='<div class="panel cmp-empty">正在计算所选谱的拟合曲线…</div>';
      try{
        const response=await post('compare',{spectra:pending.map(o=>o.s)});
        if(id!==serial)return;
        pending.forEach((o,j)=>cache.set(o.s,response.curves[j]));
      }catch(e){
        if(id!==serial)return;
        toast(e.message||'读取曲线失败。',true);
        ui.field='raw';
      }
    }
    if(id!==serial)return;
    for(const o of selected)o.y=ui.field==='raw'?o.s.y:cache.get(o.s)?.[ui.field]||[];
    entries=selected;
    span=[Infinity,-Infinity];overlap=[-Infinity,Infinity];
    for(const o of entries){
      const [lo,hi]=spanOf(o);
      span=[Math.min(span[0],lo),Math.max(span[1],hi)];
      overlap=[Math.max(overlap[0],lo),Math.min(overlap[1],hi)];
    }
    mount();
  }
  window.renderCompare=renderCompare;
})();
