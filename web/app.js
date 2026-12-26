'use strict';
const $=s=>document.querySelector(s), $$=s=>Array.from(document.querySelectorAll(s));
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ic=(key,size=16)=>`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[key]||''}</svg>`;
const opt=(v,label,sel=false)=>`<option value="${esc(v)}" ${sel?'selected':''}>${esc(label)}</option>`;
function fmt(n,d=5){if(n==null||!Number.isFinite(+n))return '—';if(+n===0)return '0';return Math.abs(n)<1e-4||Math.abs(n)>=1e6?(+n).toExponential(Math.max(1,d-1)):String(+(+n).toPrecision(d))}
const number=(key,v,extra='')=>`<input type="number" step="any" id="${key}" value="${v==null?'':esc(+Number(v).toPrecision(12))}" ${extra}>`;
let P=null,S=[],D=null,M=[],group=0,idx=0,view='work',mode='single',editor='peaks',files=[],dirty=false,previous=[],lastRun=null,seq=0;
let toastTimer,loadingTimer,original=null;
const dlg=$('#dialog');
function initialZoom(s){
  if(!s)return null;
  const a=s.x[0],b=s.x.at(-1),[l,h]=s.fit,span=h-l;
  if(span>=(b-a)*.62)return null;
  return [Math.max(a,l-span*.13),Math.min(b,h+span*.13)]
}
function toast(text,error=false){
  const el=$('#toast');if(dlg.open)dlg.append(el);else document.body.append(el);
  el.hidden=false;el.className=error?'error':'';el.textContent=text;
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.hidden=true,error?7300:4200)
}
function busy(msg){
  clearTimeout(loadingTimer);
  if(msg){$('#busyText').textContent=msg;loadingTimer=setTimeout(()=>$('#busy').hidden=false,170)}
  else $('#busy').hidden=true;
}
async function post(route,data={}){
  const r=await fetch(route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  if(!r.ok)throw new Error((await r.json().catch(()=>({}))).error||'无法读取，请检查数据格式。');
  return route==='report'?await r.blob():await r.json()
}
function problem(e){busy();toast(e.message==='Failed to fetch'?'本地服务没有响应，请保存项目并重新启动 IRFit。':e.message||String(e),true)}
function dialog(title,body,width=520){
  $('#menu').hidden=true;dlg.style.width=width+'px';
  $('#inside').innerHTML=`<div class="modalTitle"><h2>${esc(title)}</h2><button id="close" class="only bare" title="关闭">${ic('X',19)}</button></div><div class="modalBody">${body}</div>`;
  $('#close').onclick=()=>dlg.close();
  if(!dlg.open)dlg.showModal();dlg.scrollTop=0;
}
function confirmBox(title,text,go,label='确定'){
  dialog(title,`<p>${esc(text)}</p><div class="foot"><button id="cancel">取消</button><button class="primary" id="confirm">${label}</button></div>`,430);
  $('#confirm').onclick=()=>{dlg.close();go()};$('#cancel').onclick=()=>dlg.close();
}
function menu(anchor,items){
  const el=$('#menu'),r=anchor.getBoundingClientRect();
  el.innerHTML=items.map((a,i)=>typeof a==='string'?a?`<h4>${esc(a)}</h4>`:'<hr>':`<button data-item="${i}" class="${a[3]?'on':''}">${ic(a[0])}${esc(a[1])}</button>`).join('');
  el.hidden=false;el.style.top=Math.min(innerHeight-el.offsetHeight-6,r.bottom+5)+'px';
  el.style.left=Math.max(6,Math.min(innerWidth-el.offsetWidth-9,r.left))+'px';
  $$('[data-item]').forEach(b=>b.onclick=()=>{el.hidden=true;items[b.dataset.item][2]()});
}
document.addEventListener('pointerdown',e=>{if(!e.target.closest('#menu'))$('#menu').hidden=true});
function download(blob,filename){
  const url=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=url;a.download=filename.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_');document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),15000)
}
function csv(rows,name){
  const safe=v=>typeof v==='number'?v:'"'+String(v??'').replace(/^\s*[=+\-@]/,"'$&").replace(/"/g,'""')+'"';
  download(new Blob(['\ufeff'+rows.map(r=>r.map(safe).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}),name)
}
function saved(){if(!P)return;download(new Blob([JSON.stringify({...P,session:{index:idx,group,mode}})],{type:'application/json'}),P.name+'.irfit');dirty=false;toast('已生成项目文件，重新导入 .irfit 即可继续。')}
function active(p=P,g=group){return g?p.groups[g-1].spectra:p.spectra}
function snapshot(s){
  // Measured arrays are immutable. Keep the references even through append/remove/undo.
  const {x,y,...rest}=s;
  return {x,y,...structuredClone(rest)}
}
function remember(keepLog=false){
  const item={group,idx,mode,series:S.map(snapshot),sources:active(original).slice(),tables:structuredClone(P.tables),notes:[...P.notes],name:P.name};
  previous.push(item);if(previous.length>32)previous.shift();dirty=true;if(!keepLog)lastRun=null;$('#undo').disabled=false
}
function undo(){
  const a=previous.pop();if(!a)return;group=a.group;idx=a.idx;mode=a.mode;S=active();lastRun=null;
  S.splice(0,S.length,...a.series);const old=active(original);old.splice(0,old.length,...a.sources);
  Object.assign(P,{tables:a.tables,notes:a.notes,name:a.name});
  document.title=P.name+' · IRFit';$('#undo').disabled=!previous.length;zoom=initialZoom(S[idx]);off.clear();
  chartMode='raw';tool='zoom';refresh()
}
function setProject(project,modified=false){
  P=project;original=structuredClone(P);previous=[];dirty=modified;lastRun=null;$('#undo').disabled=true;
  view=P.kind==='summary'?'analysis':'work';mode=['voigt','tma'].includes(P.kind)||P.spectra.some(s=>s.shared.length)?'global':P.kind==='data'&&P.spectra.length>1?'batch':'single';
  if(['single','global','batch'].includes(P.session?.mode))mode=P.session.mode;
  document.title=P.name+' · IRFit';
  $('#main').scrollTop=0;$('#start').hidden=true;$('#home').disabled=$('#save').disabled=false;$('#export').disabled=false;
  return changeGroup(P.groups[P.session?.group-1]?P.session.group:0,P.session?.index)
}
function changeGroup(g,focus){
  group=g;S=active();idx=Math.max(0,S.findIndex(s=>s.enabled));
  if(S.length===6&&['voigt','demo'].includes(P.kind)&&S[3].enabled)idx=3;
  if(Number.isInteger(focus)&&S[focus])idx=focus;
  chartMode='raw';editor='peaks';zoom=initialZoom(S[idx]);tool='zoom';off.clear();lastRun=null;
  return refresh()
}
function replace(go){if(dirty)confirmBox('新建或切换项目','当前项目还没有保存。继续将替换当前列表。如需保留，请先取消并保存项目。',go,'继续切换');else return go()}
function markFitted(series,reports,background=false){
  for(const r of reports)for(const i of r.indices||[]){
    series[i].stage=r.error?'未拟合':!r.converged?'未收敛':background?'已拟合基线':!series[i].models.length?'仅基线':'已拟合'
  }
}
async function refresh(action='eval',extra={}){
  const serial=++seq;
  if(!S.length){D=null;M=[];render();busy();return}
  try{
    if(action!=='eval')busy(action==='fit'?'正在求解最小二乘…':action==='auto'?'正在识别峰并自动拟合…':'正在估计峰位和峰宽…');
    const before=M, target=S;
    const r=await post(action,{spectra:S,index:idx,mode,...extra});
    if(serial!==seq||target!==S)return;
    if(r.changes){
      remember();r.changes.forEach((v,i)=>S[i]={x:S[i].x,y:S[i].y,...v});
      if(action==='estimate'||action==='auto'){editor='peaks';chartMode='raw';off.clear()}
      if(action==='estimate'){S.forEach((s,i)=>{if(mode==='single'?i===idx:s.enabled)s.stage='初值'});toast('已更新峰和基线初值，请核对后开始拟合。')}
    }
    D=r.details;M=r.metrics;
    if(r.reports){
      markFitted(S,r.reports,extra.background);
      const key=extra.background?'bgSse':'sse', sum=list=>list.reduce((a,b,i)=>a+((mode==='single'?i===idx:S[i].enabled)?b[key]:0),0);
      lastRun={reports:r.reports,from:sum(before),to:sum(M),label:extra.background?'基线 SSE':'SSE',mode,idx,group};
      const issues=warnings(lastRun.reports);
      toast(`${r.reports.every(q=>q.converged)?'拟合收敛':r.reports.some(q=>q.error)?'部分拟合失败':'未完全收敛'}　${lastRun.label}　${fmt(lastRun.from)} → ${fmt(lastRun.to)}${issues.length?'\n'+issues.join(' '):''}`,!!issues.length)
    }
    if(extra.inline&&view==='work'){
      drawPlot();readouts();renderSide();
      $$('[data-area]').forEach(el=>{const v=D.areas[+el.dataset.area];el.textContent=fmt(v,6);el.title=String(v)});
      if($('#areaTotal'))$('#areaTotal').textContent=fmt(D.total,6);
      $$('[data-param]').forEach(el=>{const k=el.dataset.param;
        if(document.activeElement!==el)el.value=fmt(k[0]==='w'?widthValue(S[idx],+k.slice(1)):S[idx].params[k],8)})
    }else render();
    busy();
  }catch(e){
    if(serial!==seq)return;
    if(action==='eval'&&previous.length){undo()}
    problem(e)
  }
}
function warnings(reports){
  let w=[];
  if(reports.some(r=>r.error))w.push('部分光谱未拟合，请查看拟合记录。');
  if(reports.some(r=>!r.error&&!r.converged))w.push('未完全收敛，请检查初值。');
  if(reports.some(r=>r.peakCount===0&&!r.error))w.push('有光谱未检测到明显峰，仅拟合基线。');
  if(reports.some(r=>r.rank<r.variables))w.push('有参数无法独立确定，建议固定部分参数。');
  if(reports.some(r=>r.active.length))w.push('部分参数达到边界。');
  if(reports.some(r=>r.clipped.length))w.push('超界初值已移入约束范围。');
  return w
}
function showRun(){
  if(!lastRun)return;
  const r=lastRun;
  dialog('拟合记录',`<p>${r.label}　${r.from==null?'':fmt(r.from,9)+' → '}${fmt(r.to,9)}</p>${warnings(r.reports).map(v=>`<div class="info warnText">${esc(v)}</div>`).join('')}
  <div class="scroll"><table class="grid"><tr><th>光谱</th><th>峰数</th><th>求值次数</th><th>秩 / 变量</th><th>状态</th><th>边界参数</th></tr>
  ${r.reports.map((a,i)=>`<tr><td>${esc(r.mode==='global'?'全局':S[a.indices?.[0]??i]?.name||i+1)}</td><td>${a.error?'—':a.peakCount??S[a.indices?.[0]??i]?.models.length}</td><td>${a.steps}</td><td>${a.rank} / ${a.variables}</td><td>${esc(a.error||(a.converged?'收敛':'未收敛'))}</td><td>${esc(a.active.join(', ')||'—')}</td></tr>`).join('')}</table></div>
  <p>全局拟合只将已解锁、已关联、同名的参数共同求解。秩小于变量数时，应检查是否有重复峰或零振幅峰。</p>`,730)
}
function selectSpectrum(i){
  if(!S[i])return;idx=i;view='work';zoom=initialZoom(S[idx]);tool='zoom';off.clear();
  if(chartMode==='parts'&&!S[i].models.includes('pv'))chartMode='raw';
  if(innerWidth<=900)$('#layout').classList.add('closed');refresh()
}
function showTab(key){
  view=key;$('#main').scrollTop=0;render()
}
function render(){
  $('#tabs').innerHTML=[['work','ChartSpline','拟合工作台'],['compare','Layers','多谱比对'],['analysis','ChartNoAxesCombined','趋势与统计'],['points','Table2','逐点数据']].map(([k,i,t])=>`<button data-page="${k}" class="${k===view?'active':''}" ${!S.length&&k!=='analysis'?'disabled':''}>${ic(i,17)}${t}</button>`).join('');
  $$('[data-page]').forEach(b=>b.onclick=()=>showTab(b.dataset.page));
  for(const k of ['work','compare','analysis','points'])$('#'+k).hidden=k!==view;
  renderSide();
  if(view==='analysis')renderAnalysis();
  else if(view==='compare')renderCompare();
  else if(view==='points')renderTable();
  else {heading();plotTools();readouts();editPanel();drawPlot()}
}
function unit(){
  if(['co','tea'].includes(P.kind)||P.kind==='hod'&&S.some(s=>s.name.startsWith('K_')))return ' V';
  if(['voigt','hod','demo'].includes(P.kind))return '%';
  return '';
}
function renderSide(){
  const length=S.filter(s=>s.enabled).length,side=$('#sidebar'),scroll=$('.spectra')?.scrollTop||0;
  side.innerHTML=uploadHeader()+(S.length?`<div class="listTitle"><h3>光谱列表 <span class="badge">${S.length}</span></h3><button class="text small" id="selectAll">${length===S.length?'全不选':'全选'}</button></div>
  <div class="spectra">${S.map((s,i)=>`<div class="spec ${i===idx?'chosen':''}"><input type="checkbox" data-enabled="${i}" aria-label="纳入批量拟合 ${esc(s.name)}" ${s.enabled?'checked':''}>
  <button data-spectrum="${i}" title="${esc([s.name,s.source,s.stage].filter(Boolean).join(' · '))}"><div class="cut"><strong class="cut">${esc(s.name)}</strong><small>${s.condition!=null?fmt(s.condition)+unit()+' · ':''}${s.x.length} 点${s.stage?' · '+esc(s.stage):''}</small></div>${s.notes?.length&&!s.enabled?'<span class="warn">'+ic('AlertTriangle',15)+'</span>':spark(s,i===idx)}</button></div>`).join('')}</div>`:`<div class="listTitle"><h3>统计表</h3></div><div class="spectra">${P.tables.map(t=>`<p style="padding:8px">${esc(t.name)} <span class="muted small">${t.rows.length} 行</span></p>`).join('')}</div>`)+
  `<div class="sideBottom">${S.length?`<div class="row"><span class="muted small grow">批量拟合已选 ${length} / ${S.length} 条</span><button class="text small" id="compareSelected">${ic('Layers',14)}比对</button></div>`:''}
  <button id="notes">${ic('Info')}导入说明与核对<span class="grow"></span>${ic('ChevronRight',15)}</button><div class="local">${ic('HardDrive',15)}仅在本机运行</div></div>`;
  bindSources();$('#notes').onclick=notes;
  if($('#compareSelected'))$('#compareSelected').onclick=()=>showTab('compare');
  if($('#selectAll'))$('#selectAll').onclick=()=>{remember(true);S.forEach(s=>s.enabled=length!==S.length);render()};
  $$('[data-enabled]').forEach(b=>b.onchange=()=>{remember(true);S[b.dataset.enabled].enabled=b.checked;render()});
  $$('[data-spectrum]').forEach(b=>b.onclick=()=>selectSpectrum(+b.dataset.spectrum));
  $('.spectra').scrollTop=scroll;
}
function heading(){
  const s=S[idx],title=$('#heading');
  title.innerHTML=`<div class="grow title"><div class="row"><h1 class="cut" title="${esc(s.name)}">${esc(s.name)}</h1>${s.notes.length?`<button class="bare only" title="查看来源说明" id="tipNotes">${ic('Info',16)}</button>`:''}</div>
  <div class="sub cut">${fmt(s.x[0],8)} – ${fmt(s.x.at(-1),8)} cm⁻¹ <span>·</span> ${s.x.length} 个采样点</div></div>
  <div class="seg">${[['single','单谱'],['batch','逐条'],['global','全局']].map(([k,t])=>`<button data-mode="${k}" class="${mode===k?'selected':''}">${t}</button>`).join('')}</div>
  <button id="estimate" title="自动找峰并拟合，或仅生成初值">${ic('Sparkles')}自动拟合</button>
  <button class="primary" id="run" title="沿用当前模型、锁定项和上下限求解">${ic('Play',15)}${mode==='single'?'按参数拟合':(mode==='batch'?'逐条拟合':'全局拟合')+' ('+S.filter(s=>s.enabled).length+')'}</button>`;
  if($('#tipNotes'))$('#tipNotes').onclick=notes;
  $$('[data-mode]').forEach(b=>b.onclick=()=>{mode=b.dataset.mode;heading();editPanel()});
  $('#estimate').onclick=autoBox;
  $('#run').onclick=()=>{
    if(mode==='single'&&!s.enabled)confirmBox('光谱未勾选','这条谱已从批量拟合中排除。请核对临时初值及导入说明，再决定是否单独拟合。',()=>refresh('fit'),'单独拟合');
    else refresh('fit')
  }
}
function readouts(){
  const s=S[idx],m=M[idx];
  $('#readouts').innerHTML=`<div class="metric">R²<b>${fmt(m.r2,6)}</b></div><div class="metric">RMSE<b>${fmt(m.rmse,4)}</b></div><div class="metric">SSE<b>${fmt(m.sse,5)}</b></div>
  <div class="metric">拟合点<b>${m.n}</b></div><button class="text" id="fitRange">${fmt(s.fit[0],8)} – ${fmt(s.fit[1],8)} cm⁻¹</button>
  <span class="grow"></span>${lastRun?`<button class="text" id="runLog">${ic(warnings(lastRun.reports).length?'AlertTriangle':'CircleCheck',14)}拟合记录</button>`:`<span class="small">${s.reference?.sse!=null?(Math.abs(m.sse-s.reference.sse)<1e-10?'与原表 SSE 一致':'已调整参数或区间'):esc(s.stage||'当前参数预览')}</span>`}`;
  $('#fitRange').onclick=()=>{editor='ranges';editPanel();drawPlot()};
  if($('#runLog'))$('#runLog').onclick=showRun
}


function pName(k,s=S[idx],display=false){
  const n=k.slice(1),type=s.models[+n-1],pv=type==='pv';
  if(k[0]==='b')return ['常数 b₀','一次 b₁','二次 b₂','三次 b₃'][+n];
  const wLabel=display&&widthMode!=='w'?(widthMode==='fwhm'?'半高全宽 FWHM':'半高半宽 HWHM'):type==='gauss'?'高斯宽度 w':'FWHM';
  return '峰 '+n+' · '+({A:pv?'面积 A':'峰高 A',c:'峰位 x₀',w:wLabel,a:pv?'占比 mL':'偏斜 a'})[k[0]]
}
function field(k){
  const s=S[idx],fixed=!s.free.includes(k),share=s.shared.includes(k),n=+k.slice(1),v=k[0]==='w'?widthValue(s,n):s.params[k],t=pName(k,s,true);
  if(k[0]==='a'&&s.models[n-1]==='lorentz')return '<span class="muted" title="纯洛伦兹峰没有混合或偏斜参数">—</span>';
  return `<div class="pfield"><div><input aria-label="${t}" type="number" step="any" class="${fixed?'fixed':''}" title="${t}　${esc(v)}" data-param="${k}" value="${fmt(v,8)}">
  <button class="lock bare only ${fixed?'locked':''}" title="${fixed?'固定，点击解锁':'可调，点击固定'}" data-lock="${k}">${ic(fixed?'Lock':'LockOpen',13)}</button></div>
  ${mode==='global'?`<button class="link bare ${share?'on':''}" data-link="${k}" title="${share?'已共享，点击改为独立参数':'在勾选的光谱之间共享该参数'}">${ic('Link2',14)}</button>`:''}</div>`
}
function fieldsBox(){
  const s=S[idx],m=M[idx],allpv=s.models.every(v=>v==='pv'),anypv=s.models.includes('pv');
  return `<div class="scroll"><table class="grid"><thead><tr><th>分峰</th><th>峰形</th><th>${allpv?'面积 A':anypv?'峰高 / 面积 A':'峰高 A'}</th><th>峰位 (cm⁻¹)</th>
  <th><select id="widthMode" aria-label="宽度定义" title="切换参数的显示与输入方式，单位 cm⁻¹">${[['fwhm','半高全宽 FWHM'],['hwhm','半高半宽 HWHM'],['w','原始宽度 w']].map(([v,t])=>opt(v,t,v===widthMode)).join('')}</select></th>
  <th>${allpv?'洛伦兹占比 mL':anypv?'a / mL':'偏斜 a'}</th><th>区间面积</th><th></th></tr></thead><tbody>
  ${s.models.map((v,j)=>`<tr><td><span class="tag"><i class="dot" style="background:${peakColor(j)}"></i>峰 ${j+1}</span></td>
  <td><select aria-label="峰 ${j+1} 峰形" data-shape="${j}">${modelOptions(v)}</select></td>
  ${'Acwa'.split('').map(k=>'<td>'+field(k+(j+1))+'</td>').join('')}
  <td data-area="${j}" title="${esc(m.areas[j])}">${fmt(m.areas[j],6)}</td>
  <td><button class="only bare" data-delete="${j}" title="删除此峰">${ic('Trash2',14)}</button></td></tr>`).join('')}</tbody></table></div>
  ${s.models.length?'':'<p class="info">当前仅使用基线。选择峰数或点「添加峰」，然后在图上点选峰顶。</p>'}
  <div class="foot"><span class="row">${ic('Lock',13)} 固定</span><span class="row">${ic('LockOpen',13)} 可调</span>${mode==='global'?`<span class="row" style="color:#087f78">${ic('Link2',14)} 共享</span>`:''}<span class="grow"></span><span>区间积分　${fmt(s.area[0],8)} – ${fmt(s.area[1],8)} cm⁻¹</span><span>合计 <b id="areaTotal">${fmt(m.total,6)}</b></span></div>`
}
function baseBox(){
  const s=S[idx];
  return `<div class="baseline">${[0,1,2,3].map(j=>`<div class="field">${pName('b'+j)}${field('b'+j)}</div>`).join('')}<label class="field">参考波数 xᵣ${number('origin',s.origin)}</label></div>
  <div class="formRow"><span class="small muted grow">B = b₀ + b₁z + b₂z² + b₃z³，z = x − xᵣ　基线 SSE　${fmt(D.bgSse,6)}</span>
  ${s.firstOrigin!=null?`<label class="field">首点参考波数${number('firstOrigin',s.firstOrigin)}</label>`:''}
  <label class="field">基线区域（可多段）<input style="max-width:280px;width:240px" id="bg" placeholder="留空使用拟合区间" value="${esc(s.bg.map(a=>a.join('–')).join(', '))}"></label>
  <button id="edge">选取两端 10%</button><button id="fitBase" class="primary">仅拟合基线</button></div><div class="foot">仅使用可调的基线系数。可先选取两端无峰区域，拟合后锁定基线。多段格式如 1900–1980, 2860–3000。</div>`
}
function rangeBox(){
  const s=S[idx];return `<div class="formRow">${[['fit','拟合区间'],['area','积分区间']].map(([k,t])=>`<div class="field">${t} (cm⁻¹)<div class="row">${number(k+'Lo',s[k][0])} 至 ${number(k+'Hi',s[k][1])}</div></div>`).join('')}
  <button id="full">全波段</button><button class="primary" id="applyRange">应用区间</button>
  <button id="zoomFit">查看拟合区间</button></div>
  <div class="rangeOptions"><label><input type="checkbox" id="allRanges" ${S.length>1&&mode!=='single'?'checked':''}>应用到已勾选的光谱</label><label><input type="checkbox" id="sameLimits">积分区间跟随拟合区间</label><button id="drawRange" class="text">${ic('SquareDashedMousePointer')}在图上框选拟合区间</button></div>
  <div class="foot">可按升序或降序填写。批量操作默认保留各谱原积分区间，除非修改积分边界或勾选跟随。<span class="grow"></span>扣基线实测面积 ${fmt(D.rawArea,7)}</div>`
}
function settingsBox(){
 const s=S[idx];return `<div class="formRow"><label class="field">谱名<input id="sname" value="${esc(s.name)}"></label><label class="field">实验条件${unit()}${number('condition',s.condition)}</label><button id="rename">修改标签</button>
 <button id="bounds2">${ic('SlidersHorizontal')}参数上下限</button><button id="copy">复制设置到已选谱</button>
 <button id="preset">选择求解参数</button><button id="restore">还原当前谱</button><button id="removeTrace">${ic('Trash2',14)}移除当前谱</button></div>
 <div class="foot">逐条拟合独立优化每条勾选的谱。全局拟合通过链条按钮共享参数，共享值仅在全局拟合时共同求解。</div>`
}
function toggle(a,v,yes){const i=a.indexOf(v);if(yes&&i<0)a.push(v);if(!yes&&i>=0)a.splice(i,1)}
function editPanel(){
  const s=S[idx];
  $('#editor').innerHTML=`<div class="edHead">${[['peaks','峰参数'],['ranges','拟合范围'],['base','基线'],['setup','拟合设置']].map(([k,t])=>`<button data-editor="${k}" class="tab ${editor===k?'selected':''}">${t}</button>`).join('')}<span class="grow"></span>
  ${editor==='peaks'?`<label class="countLabel">峰数<select id="peakCount" aria-label="峰数">${Array.from({length:17},(_,i)=>opt(i,i,s.models.length===i)).join('')}</select></label>${S.length>1?'<button class="text" id="copySelected">复制到已选谱</button>':''}`:''}
  <button class="text" id="boundsBtn">${ic('SlidersHorizontal',15)}约束</button>${editor==='peaks'?`<button id="addPeak" class="text">${ic('Plus',16)}添加峰</button>`:''}</div>`+({peaks:fieldsBox,base:baseBox,ranges:rangeBox,setup:settingsBox})[editor]();
  $$('[data-editor]').forEach(b=>b.onclick=()=>{editor=b.dataset.editor;editPanel();drawPlot()});
  $('#boundsBtn').onclick=boundsBox;
  $$('[data-param]').forEach(b=>b.onchange=()=>setParam(b));
  $$('[data-lock]').forEach(b=>b.onclick=()=>{
    const k=b.dataset.lock,free=!s.free.includes(k);remember();toggle(s.free,k,free);
    if(mode==='global'&&s.shared.includes(k)&&s.enabled)S.filter(r=>r.enabled&&r.shared.includes(k)).forEach(r=>toggle(r.free,k,free));
    editPanel();readouts()
  });
  $$('[data-link]').forEach(b=>b.onclick=()=>{
    const k=b.dataset.link,share=!s.shared.includes(k),n=+k.slice(1)-1;
    if(!s.enabled&&share)return toast('请先勾选当前谱。');
    const targets=S.filter(r=>r.enabled&&k in r.params&&(k[0]==='b'||r.models[n]===s.models[n]));
    if(share&&targets.length<2)return toast('请勾选至少两条含相同峰型的光谱。');
    remember();
    if(share)targets.forEach(r=>{toggle(r.shared,k,true);toggle(r.free,k,true);if(r.params[k]!==s.params[k])r.stage='已调整';r.params[k]=s.params[k];delete r.links[k]});
    else S.forEach(r=>toggle(r.shared,k,false));
    refresh()
  });
  if(editor==='peaks'){
    $('#widthMode').onchange=e=>{widthMode=e.target.value;editPanel()};
    $('#peakCount').onchange=e=>changeCount(+e.target.value);
    if($('#copySelected'))$('#copySelected').onclick=()=>{copyBox();$('#copy-params').checked=true};
    $('#addPeak').onclick=()=>{tool='peak';plotTools();drawPlot();toast('在图中点击新峰的峰顶。')};
    $$('[data-delete]').forEach(b=>b.onclick=()=>removePeak(+b.dataset.delete));
    $$('[data-shape]').forEach(b=>b.onchange=()=>changeShape(+b.dataset.shape,b.value));
  }
  if(editor==='base'){
    ['origin','firstOrigin'].forEach(k=>{const el=$('#'+k);if(el)el.onchange=()=>{if(isFinite(el.valueAsNumber)){remember();s[k]=el.valueAsNumber;s.stage='已调整';refresh()}else editPanel()}});
    $('#edge').onclick=()=>{remember();const [a,b]=s.fit,w=(b-a)/10;s.bg=[[a,a+w],[b-w,b]];toggle(s.free,'b0',true);toggle(s.free,'b1',true);refresh()};
    $('#bg').onchange=e=>{
      const text=e.target.value.trim(),v=text?text.split(/[,，;；]+/).map(r=>r.trim().split(/\s*(?:–|—|-|~|至)\s*/).map(Number)):[];
      if(v.some(a=>a.length!==2||!(a[0]<a[1])||!s.x.some(x=>x>=a[0]&&x<=a[1]))){editPanel();return toast('请输入有效区间，例如 1902–1980, 2880–2990。',true)}
      remember();s.bg=v;refresh()
    };
    $('#fitBase').onclick=()=>refresh('fit',{background:true})
  }
  if(editor==='ranges'){
    $('#drawRange').onclick=()=>{tool='fit';plotTools();drawPlot();toast('在图上横向拖动，松开即可应用所选范围。')};
    $('#full').onclick=()=>{for(const k of ['fit','area']){$('#'+k+'Lo').value=s.x[0];$('#'+k+'Hi').value=s.x.at(-1)}};
    $('#applyRange').onclick=()=>{
      const a={};
      for(const k of ['fit','area'])a[k]=[$('#'+k+'Lo').valueAsNumber,$('#'+k+'Hi').valueAsNumber];
      if($('#sameLimits').checked)a.area=a.fit.slice();
      else if($('#allRanges').checked&&a.area.every((v,i)=>Math.abs(v-s.area[i])<1e-8))delete a.area;
      applyIntervals(a,$('#allRanges').checked)
    };
    $('#sameLimits').onchange=e=>{$('#areaLo').disabled=$('#areaHi').disabled=e.target.checked};
    $('#zoomFit').onclick=()=>{zoom=s.fit;drawPlot()}
  }
  if(editor==='setup'){
    $('#removeTrace').onclick=removeTrace;
    $('#bounds2').onclick=boundsBox;$('#copy').onclick=copyBox;$('#preset').onclick=presetBox;
    $('#rename').onclick=()=>{
      const name=$('#sname').value.trim()||s.name;
      if(name!==s.name&&S.some(t=>t!==s&&t.name===name))return toast('已有同名光谱，请使用其他名称。',true);
      remember(true);s.name=name;s.condition=$('#condition').value===''?null:+$('#condition').value;refresh()
    };
    $('#restore').onclick=()=>{remember();S[idx]=structuredClone(active(original)[idx]);zoom=null;chartMode='raw';refresh()}
  }
}
function boundsBox(){
  const s=S[idx], keys=Object.keys(s.params).filter(k=>k[0]!=='a'||s.models[+k.slice(1)-1]!=='lorentz').sort((a,b)=>a[0]==='b'&&b[0]!=='b'?-1:a[0]!=='b'&&b[0]==='b'?1:+a.slice(1)- +b.slice(1));
  dialog('当前谱的参数约束',`<p>勾选可调参数。空白表示未指定边界。高斯峰的锁定、共享和上下限作用于原始宽度 w，其余峰使用 FWHM。宽度始终为正，mL 默认限于 0 至 1。</p>
  ${s.models.includes('pv')?`<label><input type="checkbox" id="excelMix" ${s.excelMix?'checked':''}>沿用原表的 mL ≥ 0 约束。超过 1 时高斯权重会变为负值。</label>`:''}
  <div class="scroll"><table class="grid"><tr><th>参数</th><th>可调</th><th>当前值</th><th>下限</th><th>上限</th></tr>${keys.map(k=>`<tr><td>${esc(pName(k))}</td><td><input type="checkbox" id="f-${k}" ${s.free.includes(k)?'checked':''}></td><td>${fmt(s.params[k],7)}</td><td>${number('lo-'+k,s.bounds[k]?.[0])}</td><td>${number('hi-'+k,s.bounds[k]?.[1])}</td></tr>`).join('')}</table></div>
  <div class="foot"><button id="clearBounds">清空上下限</button><button id="applyBounds" class="primary">应用约束</button></div>`,660);
  $('#clearBounds').onclick=()=>$$('.modalBody input[type=number]').forEach(b=>b.value='');
  $('#applyBounds').onclick=()=>{
    const bounds={},free=[];
    for(const k of keys){
      const vals=['lo','hi'].map(v=>$('#'+v+'-'+k)).map(el=>el.value===''?null:el.valueAsNumber);
      if((vals[0]??-Infinity)>=(vals[1]??Infinity))return toast(pName(k)+' 的下限必须小于上限。',true);
      if(vals.some(v=>v!==null))bounds[k]=vals;
      if($('#f-'+k).checked)free.push(k)
    }
    const excelMix=!!$('#excelMix')?.checked;
    if(!excelMix&&s.models.some((m,i)=>m==='pv'&&s.params['a'+(i+1)]>1))return toast('请先将 mL 调回 0 到 1 之间。',true);
    remember();Object.assign(s,{bounds,free,excelMix});dlg.close();render()
  }
}
function copyBox(){
  dialog('应用到其他已选光谱',`<p>从当前谱复制到另外 ${S.filter((s,i)=>s.enabled&&idx!==i).length} 条已勾选的谱。实测数据保持不变。</p>
  ${[['params','峰型、峰数、初值和基线系数'],['limits','锁定、共享与上下限'],['ranges','拟合、积分和基线区间及参考波数']].map(([k,t])=>`<label><input type="checkbox" id="copy-${k}" ${k==='limits'?'checked':''}>${t}</label>`).join('')}<div class="foot"><button id="applyCopy" class="primary">复制设置</button></div>`);
  $('#applyCopy').onclick=()=>{
    const a=S[idx],targets=S.filter((s,i)=>s.enabled&&idx!==i),params=$('#copy-params').checked;
    if(!targets.length)return toast('请先勾选其他光谱。');
    if(!params&&!$('#copy-limits').checked&&!$('#copy-ranges').checked)return toast('请至少选择一项设置。');
    if($('#copy-ranges').checked&&targets.some(t=>!covers(t,a.fit)||!covers(t,a.area)))return toast('有光谱在这个拟合或积分区间内不足两个点，请调整区间。',true);
    if(!params&&$('#copy-limits').checked&&targets.some(s=>s.models.join()!=a.models.join()))return toast('峰型或数量不一致。请同时复制峰型和初值。',true);
    remember();
    for(const b of targets){
      if(params||$('#copy-ranges').checked)b.stage='已调整';
      if(params)for(const k of ['params','models'])b[k]=structuredClone(a[k]);
      if(params||$('#copy-limits').checked)for(const k of ['free','shared','links','bounds','excelMix'])b[k]=structuredClone(a[k]);
      if($('#copy-ranges').checked)for(const k of ['origin','firstOrigin','fit','area','bg'])b[k]=structuredClone(a[k])
    }
    dlg.close();refresh()
  }
}
function presetBox(){
  dialog('选择求解参数',`<p>为本组光谱设置可调参数。峰数与原表不同的谱将跳过。应用 Master 时同时恢复原表选中的谱和共享关系。</p>
  <select id="presetValue">${[['originalFree','导入时的推荐设置'],['solverFree','原表 Master 的 Solver 变量'],['individualFree','单谱页 Solver 变量'],['all','基线常数、斜率、所有峰的 A、峰位和宽度'],['height','仅调整各峰的 A']].filter(([k])=>['all','height'].includes(k)||S.some(s=>s[k]?.length)).map(([k,t])=>opt(k,t)).join('')}</select>
  <div class="foot"><button class="primary" id="presetApply">应用</button></div>`);
  $('#presetApply').onclick=()=>{
    const k=$('#presetValue').value;
    remember();S.forEach((s,i)=>{
      if(k==='all'||k==='height'){s.free=Object.keys(s.params).filter(v=>k==='all'?/^(b[01]|[Acw]\d+)$/.test(v):v.startsWith('A'));return}
      const o=active(original)[i];if(!o[k]||o.models.join()!=s.models.join())return;
      s.free=[...o[k]];s.shared=[...o.shared];s.enabled=k==='solverFree'?o.solverEnabled??o.enabled:o.enabled
      if(k==='solverFree'&&P.kind==='voigt')s.excelMix=true;
    });
    if(k==='solverFree')mode='global';if(k==='individualFree')mode='batch';dlg.close();refresh()
  }
}

function pointRows(){
  const s=S[idx],cols=[['波数 (cm⁻¹)',s.x],['实测',s.y],['基线',D.base],['总拟合',D.fitY],['残差',D.residual],['残差²',D.residual.map(v=>v*v)],['扣基线',D.corrected],['扣基线²',D.corrected.map(v=>v*v)]];
  const withBase=y=>y.map((v,i)=>v+D.base[i]);
  const trap=y=>y.map((v,j)=>j+1<y.length&&s.x[j]>=s.area[0]-1e-8&&s.x[j+1]<=s.area[1]+1e-8?(s.x[j+1]-s.x[j])*(v+y[j+1])/2:null);
  D.peaks.forEach((y,i)=>{
    const k='峰 '+(i+1);cols.push([k,y],[k+' + 基线',withBase(y)],[k+' 分段面积',trap(y)]);
    for(const [key,a] of Object.entries(D.parts[i]))cols.push([k+' '+key,a],[k+' '+key+' 分段面积',trap(a)])
  });
  if(D.parts.some(p=>p.L))for(const k of ['L','G'])cols.push(['基线 + ∑'+k,withBase(s.x.map((x,i)=>D.parts.reduce((a,b)=>a+(b[k]?.[i]||0),0)))]);
  if(P.kind==='isotope'&&D.peaks.length>=3){
    const [a,b,c]=D.peaks;
    cols.push(['总拟合 − 基线 − 峰 3',a.map((v,i)=>D.fitY[i]-D.base[i]-c[i])],['峰 1 − 峰 3',a.map((v,i)=>v-c[i])],['峰 2 − 峰 3',b.map((v,i)=>v-c[i])])
  }
  return [cols.map(c=>c[0]),...s.x.map((x,i)=>cols.map(c=>c[1][i]))]
}
function renderTable(){
  const s=S[idx],rows=pointRows();
  $('#points').innerHTML=`<div class="subhead"><h2 class="cut grow">${esc(s.name)} · 逐点数据</h2><button id="previous" class="only" title="上一条" ${idx===0?'disabled':''}>${ic('ChevronLeft')}</button><button id="next" class="only" title="下一条" ${idx===S.length-1?'disabled':''}>${ic('ChevronRight')}</button><button id="pointCSV">${ic('Download')}导出 CSV</button></div><p class="muted small">共 ${s.x.length} 个点。浅色行在拟合区间外，模型为外推值。分段面积归在左端点。CSV 保留完整数值精度。</p>
  <div class="panel"><table class="grid"><thead><tr>${rows[0].map(t=>`<th>${esc(t)}</th>`).join('')}</tr></thead><tbody>
  ${rows.slice(1).map(r=>`<tr class="${r[0]<s.fit[0]||r[0]>s.fit[1]?'outside':''}">${r.map(v=>`<td>${fmt(v,8)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  $('#pointCSV').onclick=()=>csv(rows,s.name+'.csv');
  $('#previous').onclick=()=>{idx--;zoom=initialZoom(S[idx]);refresh()};$('#next').onclick=()=>{idx++;zoom=initialZoom(S[idx]);refresh()}
}
function notes(){
  const s=S[idx],m=M[idx];
  dialog('导入说明与数值核对',`<p style="overflow-wrap:anywhere">${esc(P.name)}</p>
  <ul>${[...P.notes,...(s?.notes||[])].map(v=>`<li>${esc(v)}</li>`).join('')}</ul>
  ${s?`<h3>${esc(s.name)} · ${esc(s.sheet||'当前谱')}</h3>
  <div class="scroll"><table class="grid"><tr><th>计算量</th><th>当前值</th><th>Excel 缓存</th></tr>
  ${[['拟合 SSE',m.sse,s.reference?.sse],['基线 SSE',m.bgSse,s.reference?.bgSse],...m.areas.map((v,i)=>['峰 '+(i+1)+' 区间面积',v,s.reference?.areas?.[i]]),
    ...m.partAreas.flatMap((p,i)=>Object.entries(p).map(([k,v])=>['峰 '+(i+1)+' '+k+' 面积',v,i===0?s.reference?.[k==='L'?'lorentz1':'gaussian1']:null])),
    ...(s.legacyTail?m.compatible.slice(0,2).map((v,i)=>['峰 '+(i+1)+' 末端补零兼容值',v,s.reference?.areas?.[i]]):[]),
    ...(group===0&&P.masterSse!=null?[['原表 Master 范围 SSE',M.reduce((a,v,i)=>a+(S[i].masterTerm?v.sse:0),0),P.masterSse]]:[]),
    ['所选谱 SSE 合计',M.reduce((a,v,i)=>a+(S[i].enabled?v.sse:0),0),null]].map(([k,v,a])=>`<tr><td>${k}</td><td>${fmt(v,10)}</td><td>${fmt(a,10)}</td></tr>`).join('')}</table></div>
  <p>空缺表示原表没有可比较的数值。当前参数和区间如已修改，结果会随之变化。原始文件保持只读。</p>`:''}`,665)
}
function help(){
  dialog('IRFit 使用说明',`<h3>1　导入原始数据</h3><p>拖入一个或多个 CSV、TXT、TSV、DAT 或 XLSX 文件，或用 Ctrl+V 粘贴数字。预览时核对数据首行、波数列和信号列。支持各谱共用 X、成对 X/Y 和横向排列。只有 Y 时，请填起始波数和步长，降序用负步长。左上角的数据源菜单可以打开历史表格。点击顶部的「首页」可清空当前列表并回到导入页面。</p>
  <h3>2　选谱并确定区间</h3><p>点谱名切换当前谱，勾选框控制批量拟合和多谱比对。单谱只处理当前谱，逐条分别求解勾选的各谱，全局拟合可用链条图标关联同名参数。切换到「拟合范围」可输入上下限或在图上框选，也可同时设置已勾选的谱。普通拖动只放大视图，双击恢复。</p>
  <h3>3　自动找峰或手动调整</h3><p>「导入并自动拟合」默认逐条识别正峰与负峰。若没有明显峰，可能只拟合基线。重叠峰、肩峰和噪声会影响判断，请检查残差并按需指定峰数。已知峰形时也可先「仅导入」，再在「峰参数」修改峰数、点图加峰、调整位置、宽度与峰形。</p>
  <p><b>要保留手动设置，请点击绿色拟合按钮。</b>「自动拟合」会重估基线和峰，重设锁定、共享与约束。可用 Ctrl+Z 撤销。基线可单独用无峰区间求解，也可和各峰一起拟合。闭锁参数保持固定，开锁参数参与优化。</p>
  <h3>4　峰形、峰宽与面积</h3><p>高斯和洛伦兹的 A 是峰高。伪 Voigt 的 A 是全峰带符号面积，mL 是洛伦兹占比。宽度可输入半高全宽 FWHM 或其一半 HWHM。高斯按工作簿公式换算，锁定、共享及上下限作用于原始 w。偏斜 a 改变时实际 FWHM 也可能改变。</p>
  <p>区间面积按波数递增做梯形积分，保留正负号。SSE 是拟合区间内的残差平方和。先在「拟合记录」检查收敛、参数边界和秩，再看「多谱比对」的叠加曲线与参数。按峰序号对照时请先核实峰位是否对应。</p>
  <h3>5　保存和导出</h3><p>Ctrl+S 保存 .irfit 项目以便继续编辑。Excel 导出为当前数据组的数值快照及图表。趋势页有独立的统计勾选和回归区间。比对页可导出曲线 CSV、PNG 或 SVG。原始文件保持只读。</p>
  <p class="muted">IRFit 2.1　离线计算　MIT 或 GPL-3.0 许可　<a href="THIRD_PARTY_NOTICES.txt" target="_blank" rel="noopener">第三方许可</a></p>`,650)
}
async function report(){
  try{busy('正在生成 Excel 报告…');const b=await post('report',{project:P,group});download(b,P.name+'_拟合结果.xlsx');busy();toast('已生成 Excel 报告。')}catch(e){problem(e)}
}
function exportMenu(){
  const el=view==='work'?$('#chart svg'):view==='analysis'?$('#analysis svg[viewBox]:not([width="16"])'):null;
  menu($('#export'),[['FileSpreadsheet','Excel 结果与图表',report],...(S.length?[['Table2','当前谱逐点数据 CSV',()=>csv(pointRows(),S[idx].name+'.csv')]]:[]),
  ...(el&&view==='work'?['',['Image','高清图像 PNG',()=>exportPlot(el,'png')],['ChartSpline','矢量图 SVG',()=>exportPlot(el)]]:[])])
}
function init(){
  $('#fold').innerHTML=ic('PanelLeft',18);$('#fold').onclick=()=>$('#layout').classList.toggle('closed');
  if(innerWidth<=900)$('#layout').classList.add('closed');
  matchMedia('(max-width:900px)').addEventListener('change',e=>$('#layout').classList.toggle('closed',e.matches));
  $('#home').innerHTML=ic('House',17)+'<span>首页</span>';$('#home').onclick=goHome;
  $('#help').innerHTML=ic('CircleHelp',18);$('#help').onclick=help;
  $('#undo').innerHTML=ic('Undo2',18);$('#undo').onclick=undo;
  $('#save').innerHTML=ic('Save')+'保存项目';$('#save').onclick=saved;
  $('#export').innerHTML=ic('Download')+'导出'+ic('ChevronDown',14);$('#export').onclick=exportMenu;
  bindRaw();
  window.addEventListener('keydown',e=>{
    if(e.key==='Escape'){$('#menu').hidden=true;if(view==='work'&&!dlg.open){tool='zoom';plotTools();drawPlot()}}
    if(dlg.open)return;
    if(e.ctrlKey&&e.key.toLowerCase()==='s'){e.preventDefault();saved()}
    if(['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName))return;
    if(e.ctrlKey&&e.key.toLowerCase()==='z'){e.preventDefault();undo()}
    if(view==='work'&&['ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();selectSpectrum(idx+(e.key==='ArrowUp'?-1:1))}
  });
  window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue=''}});
  new ResizeObserver(()=>{if(view==='work')drawPlot()}).observe($('#chart'));
  setInterval(()=>post('ping').catch(()=>{}),25000);
}
init();
