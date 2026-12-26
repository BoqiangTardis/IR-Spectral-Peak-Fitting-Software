'use strict';
const colors=['#7760c8','#da8b27','#c35183','#309cc4','#6e9041','#ad6249','#4e61ba','#d85c58'];
const peakColor=i=>colors[i%colors.length];
let chartMode='raw',reverse=true,zoom=null,tool='zoom',off=new Set();
function spark(s,active){
  const step=Math.ceil(s.x.length/90), a=s.y.filter((_,i)=>i%step===0), lo=Math.min(...a), hi=Math.max(...a);
  return '<svg class="spark" viewBox="0 0 66 30"><path fill="none" stroke="'+(active?'#087f78':'#8299ae')+'" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" d="M'+a.map((v,i)=>[(reverse?1-i/(a.length-1):i/(a.length-1))*63+1,26-22*(v-lo)/(hi-lo||1)].map(t=>t.toFixed(1)).join(',')).join('L')+'"/></svg>';
}
function linesForChart(){
  const s=S[idx],base=D.base, corr=chartMode==='corrected',series=[];
  const add=(label,y,color,type='',x=s.x)=>series.push({label,x,y,color,type});
  const shift=y=>y.map((v,i)=>v+(corr?0:base[i]));
  if(chartMode==='overlay'){
    S.forEach((a,i)=>{if(a.enabled)add((i+1)+' · '+a.name,a.y,i===idx?'#087f78':peakColor(i),'line',a.x)});
    return series;
  }
  add(corr?'扣基线实测':'实测光谱',corr?D.corrected:s.y,'#293d59','dots');
  add('总拟合',corr?D.fitY.map((v,i)=>v-base[i]):D.fitY,'#058e84','line');
  if(chartMode==='parts' && D.parts.some(p=>p.L)){
    for(const [k,label,c] of [['L','洛伦兹','#7760c8'],['G','高斯','#da8b27']])
      add(label,shift(base.map((_,i)=>D.parts.reduce((sum,p)=>sum+(p[k]?.[i]||0),0))),c,'part');
  }else if(chartMode==='isotope' && D.peaks.length>=3){
    const [a,b,c]=D.peaks;
    add('总拟合 − 基线 − 峰 3',a.map((v,i)=>D.fitY[i]-base[i]-c[i]),colors[0],'line');
    add('峰 1 − 峰 3',a.map((v,i)=>v-c[i]),colors[1],'line');
    add('峰 2 − 峰 3',b.map((v,i)=>v-c[i]),colors[2],'line');
  }else{
    D.peaks.forEach((y,i)=>add('峰 '+(i+1),shift(y),peakColor(i),'part'));
  }
  add(corr?'零线':'基线',corr?base.map(()=>0):base,'#8191a4','dash');
  return series;
}
function plotTools(){
  const series=linesForChart(), hasPV=S[idx].models.some(m=>m==='pv');
  $('#plotTop').innerHTML='<div class="legend">'+series.map((o,i)=>'<button class="'+(off.has(o.label)?'off':'')+'" data-line="'+i+'" title="切换此曲线"><i class="'+o.type+'" style="--c:'+o.color+'"></i>'+esc(o.label)+'</button>').join('')+'</div>'+
  '<div class="switches"><select id="viewMode" aria-label="光谱视图">'+[['raw','原始信号'],['corrected','扣除基线'],...(hasPV?[['parts','L / G 分量']]:[]),...(P.kind==='isotope'?[['isotope','同位素差谱']]:[]),['overlay','多谱叠加']].map(([k,l])=>opt(k,l,k===chartMode)).join('')+'</select><div class="vr"></div>'+
  [['zoom','ZoomIn','拖动放大，双击复原'],['fit','SquareDashedMousePointer','拖动框选拟合区间'],['area','ScanLine','拖动框选积分区间'],['peak','CirclePlus','点击图中峰顶添加一个峰'],['reset','Maximize2','显示全部波数'],['rev','ArrowLeftRight','反转波数轴'],['down','Image','保存 PNG 图像']].map(([k,i,t])=>'<button title="'+t+'" class="only bare '+(tool===k?'on':'')+'" data-tool="'+k+'">'+ic(i)+'</button>').join('')+'</div>';
  $('#viewMode').onchange=e=>{chartMode=e.target.value;off.clear();plotTools();drawPlot()};
  $$('#plotTop [data-line]').forEach(b=>b.onclick=()=>{const k=series[b.dataset.line].label;off.has(k)?off.delete(k):off.add(k);b.classList.toggle('off',off.has(k));drawPlot()});
  $$('#plotTop [data-tool]').forEach(b=>b.onclick=()=>{
    const k=b.dataset.tool;
    if(k==='down')return exportPlot($('#chart svg'),'png');
    if(k==='rev'){reverse=!reverse;renderSide()}
    else if(k==='reset'){zoom=null;tool='zoom'}
    else {tool=k;toast(b.title)}
    drawPlot();plotTools();
  });
}
function ticks(lo,hi,count){
  const ideal=(hi-lo)/count,base=10**Math.floor(Math.log10(ideal)),step=[1,2,2.5,5,10].find(v=>v*base>=ideal-1e-15)*base;
  const a=[];if(!step||!isFinite(step))return a;
  for(let v=Math.ceil(lo/step-1e-8)*step;v<=hi+step*1e-8&&a.length<40;v+=step)a.push(Math.abs(v)<step*1e-7?0:+v.toPrecision(10));
  return a;
}
function nearest(x,v){
  let l=0,r=x.length-1;
  while(r-l>1){let j=(l+r)>>1;if(x[j]<v)l=j;else r=j}
  return Math.abs(x[l]-v)<Math.abs(x[r]-v)?l:r;
}
function drawPlot(){
  const host=$('#chart');
  if(!host.clientWidth||!D||!S.length||view!=='work')return;
  const s=S[idx],x=s.x, all=linesForChart(), show=all.filter(o=>!off.has(o.label));
  const W=host.clientWidth,H=host.clientHeight,margin=W>650?91:74,right=W-24,top=18,
        bottom=H-48,rTop=bottom-Math.max(40,Math.round(H*.145)),end=rTop-26;
  const [lo,hi]=zoom||[x[0],x.at(-1)],span=hi-lo;
  let ymin=Infinity,ymax=-Infinity,emax=0;
  for(const o of show)for(let i=0;i<o.x.length;i++)if(o.x[i]>=lo&&o.x[i]<=hi){ymin=Math.min(ymin,o.y[i]);ymax=Math.max(ymax,o.y[i])}
  for(let i=0;i<x.length;i++)if(x[i]>=lo&&x[i]<=hi)emax=Math.max(emax,Math.abs(D.residual[i]));
  if(!isFinite(ymin)){ymin=0;ymax=1}
  let pad=(ymax-ymin)*.09||Math.abs(ymax)*.05||.01;ymin-=pad;ymax+=pad;emax=(emax||1)*1.12;
  const X=v=>margin+(reverse?(hi-v):(v-lo))/span*(right-margin),Y=v=>end-(v-ymin)/(ymax-ymin)*(end-top),
    R=v=>(bottom+rTop)*.5-v/emax*(bottom-rTop)*.5,
    coord=p=>reverse?hi-(p-margin)/(right-margin)*span:lo+(p-margin)/(right-margin)*span;
  const line=(x1,y1,x2,y2,c='#e5ebf0',dash='')=>'<line x1="'+x1+'" y1="'+y1+'" x2="'+x2+'" y2="'+y2+'" stroke="'+c+'" stroke-width="1" stroke-dasharray="'+dash+'"/>';
  const label=(x,y,t,attr='')=>'<text x="'+x+'" y="'+y+'" '+attr+'>'+esc(t)+'</text>';
  const pt=(x,y)=>x.toFixed(2)+','+y.toFixed(2);
  const path=(d,c,w,attrs='')=>'<path fill="none" d="'+d+'" stroke="'+c+'" stroke-width="'+w+'" stroke-linecap="round" stroke-linejoin="round" '+attrs+'/>';
  const plotPath=(xx,yy,fn)=>'M'+yy.map((v,i)=>pt(X(xx[i]),fn(v))).join('L');
  const rect=(x,y,w,h,a)=>'<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" '+a+'/>';
  let g='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+W+' '+H+'" width="'+W+'" height="'+H+'" font-family="Segoe UI, Microsoft YaHei UI, sans-serif" font-size="'+(W<600?10:11.5)+'" fill="#607389" text-anchor="middle">'+rect(0,0,W,H,'fill="white"')+
    '<defs><clipPath id="crop"><rect x="'+margin+'" y="'+top+'" width="'+(right-margin)+'" height="'+(end-top)+'"/></clipPath><clipPath id="rCrop">'+rect(margin,rTop,right-margin,bottom-rTop,'')+'</clipPath></defs>';
  const ytext=(v,y)=>label(margin-10,y+4,fmt(v,4),'text-anchor="end"');
  for(const v of ticks(ymin,ymax,Math.max(4,(end-top)/41))){g+=line(margin,Y(v),right,Y(v),v===0?'#cbd6df':'#e8edf2')+ytext(v,Y(v))}
  g+=rect(margin,rTop,right-margin,bottom-rTop,'fill="#f7f9fb" rx="3"');
  for(const v of ticks(lo,hi,(right-margin)/84)){
    g+=line(X(v),top,X(v),end,'#eaf0f4','3 4')+line(X(v),rTop,X(v),bottom,'#e1e8ee','3 4')+label(X(v),bottom+17,v);
  }
  for(const [pos,t] of [[(end+top)/2,chartMode==='corrected'?'扣基线信号':'吸光度'],[(rTop+bottom)/2,'残差']])
    g+=label(17,pos,t,'transform="rotate(-90 17 '+pos+')" font-size="12" fill="#3d5369"');
  g+=label((margin+right)/2,H-7,'波数 (cm⁻¹)','font-size="12" fill="#3d5369"')+line(margin,R(0),right,R(0),'#94a6b7','4 3');
  const rv=ticks(-emax,emax,3).filter(v=>v>0).at(-1)||emax*.8;
  g+=ytext(rv,R(rv))+ytext(-rv,R(-rv));
  g+='<g clip-path="url(#crop)">';
  const xl=X(s.fit[0]),xr=X(s.fit[1]);
  if(Math.min(xl,xr)>margin)g+=rect(margin,top,Math.min(xl,xr)-margin,end-top,'fill="#72849a" opacity=".09"');
  if(Math.max(xl,xr)<right)g+=rect(Math.max(xl,xr),top,right-Math.max(xl,xr),end-top,'fill="#72849a" opacity=".09"');
  if(tool==='area'||editor==='ranges')g+=rect(Math.min(X(s.area[0]),X(s.area[1])),top,Math.abs(X(s.area[0])-X(s.area[1])),end-top,'fill="#f3b563" opacity=".14"');
  for(const o of show.filter(o=>o.type==='part')){
    const d=plotPath(o.x,o.y,Y);
    const back=o.x.map((v,i)=>pt(X(v),Y(chartMode==='corrected'?0:D.base[i]))).reverse().join('L');
    g+='<path d="'+d+'L'+back+'Z" fill="'+o.color+'" fill-opacity=".10"/>'+path(d,o.color,1.85);
  }
  for(const o of show.filter(o=>o.type==='dash'))g+=path(plotPath(o.x,o.y,Y),o.color,1.3,'stroke-dasharray="5 4"');
  for(const o of show.filter(o=>o.type==='dots')){
    let d='';o.y.forEach((v,i)=>{if(o.x[i]>=lo&&o.x[i]<=hi)d+='M'+pt(X(o.x[i]),Y(v))+'h.01'});
    g+=path(d,o.color,x.length>999?2.2:3.1,'opacity=".80"');
  }
  for(const o of show.filter(o=>o.type==='line'))g+=path(plotPath(o.x,o.y,Y),o.color,chartMode==='overlay'?1.6:2.4);
  g+='</g><g clip-path="url(#rCrop)">'+path(plotPath(x,D.residual,R),'#536f91',1.25)+'</g>';
  const cursor=tool==='peak'?'crosshair':tool==='zoom'?'zoom-in':'ew-resize';
  g+='<g class="interact"><g id="hair" visibility="hidden">'+line(0,top,0,bottom,'#8093a8','4 4')+'<circle id="mark" r="4" fill="white" stroke="#087f78" stroke-width="2"/></g>'+rect(margin,top,0,bottom-top,'id="brush" fill="#0d9488" opacity=".17"')+rect(margin,top,right-margin,bottom-top,'id="hit" fill="transparent" cursor="'+cursor+'"')+'</g></svg><div class="tip" hidden></div>';
  host.innerHTML=g;
  const hit=$('#hit'),tip=$('#chart .tip'),hair=$('#hair'),brush=$('#brush');
  const px=e=>Math.min(right,Math.max(margin,e.clientX-host.getBoundingClientRect().left));
  let down=null;
  function hide(){tip.hidden=true;hair.setAttribute('visibility','hidden')}
  hit.onpointermove=e=>{
    let p=px(e);
    if(down!==null){hide();brush.setAttribute('x',Math.min(down,p));brush.setAttribute('width',Math.abs(p-down));return}
    const j=nearest(x,coord(p));p=X(x[j]);
    hair.setAttribute('visibility','visible');hair.setAttribute('transform','translate('+p+' 0)');
    $('#mark').setAttribute('cy',Y(chartMode==='corrected'?D.corrected[j]:s.y[j]));
    tip.innerHTML='<strong>'+fmt(x[j],8)+' cm⁻¹</strong>'+show.slice(0,9).map(o=>'<div><span style="color:'+o.color+'">'+esc(o.label)+'</span><b>'+fmt(o.y[nearest(o.x,x[j])],6)+'</b></div>').join('')+'<div><span>残差</span><b>'+fmt(D.residual[j],5)+'</b></div>';
    tip.hidden=false;tip.style.left=Math.max(0,p+tip.offsetWidth+25>W?p-tip.offsetWidth-14:p+14)+'px';tip.style.top='13px';
  };
  hit.onpointerleave=hide;
  hit.onpointerdown=e=>{down=px(e);hit.setPointerCapture(e.pointerId);hide()};
  hit.onpointercancel=()=>{down=null;brush.setAttribute('width',0)};
  hit.onpointerup=e=>{
    if(down===null)return;
    const a=down,b=px(e);down=null;brush.setAttribute('width',0);
    if(tool==='peak'){addPeak(nearest(x,coord(b)));tool='zoom';return}
    if(Math.abs(a-b)<6)return;
    const [j,k]=[nearest(x,coord(a)),nearest(x,coord(b))].sort((j,k)=>j-k);
    if(k<=j)return;
    const v=[x[j],x[k]];
    if(tool==='zoom'){zoom=v;drawPlot()}
    else {
      const ranges={[tool]:v},panel=editor==='ranges';
      if(tool==='fit'&&panel&&$('#sameLimits')?.checked)ranges.area=v.slice();
      applyIntervals(ranges,panel&&$('#allRanges')?.checked);tool='zoom';plotTools()
    }
  };
  hit.ondblclick=()=>{zoom=null;drawPlot()};
}
async function exportPlot(element,format='svg'){
  if(!element)return;
  const svg=element.cloneNode(true);
  svg.querySelectorAll('.interact').forEach(n=>n.remove());
  svg.setAttribute('xmlns','http://www.w3.org/2000/svg');
  const box=svg.viewBox.baseVal;
  let w=box.width||element.clientWidth,h=box.height||element.clientHeight;
  if(element.closest('#chart')){
    const lines=linesForChart().filter(o=>!off.has(o.label));
    const perRow=Math.max(1,Math.floor((w-24)/(chartMode==='overlay'?234:158)));
    const head=42+20*Math.ceil(lines.length/perRow);
    svg.setAttribute('viewBox','0 -'+head+' '+w+' '+(h+head));
    const g=document.createElementNS('http://www.w3.org/2000/svg','g');
    g.innerHTML='<rect width="'+w+'" height="'+head+'" y="'+(-head)+'" fill="white"/><text x="18" y="'+(25-head)+'" text-anchor="start" font-weight="600" font-size="16" fill="#182b40">'+esc(S[idx].name.slice(0,Math.floor(w/12)))+'</text>'+
    lines.map((o,i)=>'<text x="'+(18+i%perRow*(w-24)/perRow)+'" y="'+(50-head+20*Math.floor(i/perRow))+'" text-anchor="start" fill="'+o.color+'" font-size="12">━ '+esc(o.label.length>26?o.label.slice(0,25)+'…':o.label)+'</text>').join('');
    svg.append(g);h+=head;
  }
  svg.setAttribute('width',w);svg.setAttribute('height',h);
  const blob=new Blob([new XMLSerializer().serializeToString(svg)],{type:'image/svg+xml;charset=utf-8'});
  const name=P.name+'_'+(view==='analysis'?'趋势':view==='compare'?'多谱比对':S[idx].name);
  if(format==='svg')return download(blob,name+'.svg');
  const url=URL.createObjectURL(blob);
  try{
    const img=new Image();img.src=url;await img.decode();
    const canvas=document.createElement('canvas');canvas.width=w*3;canvas.height=h*3;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
    canvas.toBlob(b=>download(b,name+'.png'),'image/png');
  }catch(e){toast('图形保存失败，请尝试 SVG。',true)}finally{URL.revokeObjectURL(url)}
}
