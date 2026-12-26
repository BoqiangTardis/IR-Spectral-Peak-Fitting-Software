'use strict';
const modelNames={gauss:'高斯',lorentz:'洛伦兹',pv:'伪 Voigt'};
const modelOptions=selected=>Object.entries(modelNames).map(([k,v])=>opt(k,v,k===selected)).join('');
let widthMode='fwhm';
const halfGauss=Math.sqrt(Math.LN2/Math.E);
function gaussFwhm(w,a){
  if(!a)return 2*halfGauss*w;
  let total=0;
  for(const sign of [-1,1]){
    let lo=0,hi=2*w*halfGauss;
    for(let j=0;j<56;j++){
      const r=(lo+hi)/2;
      if(r*(1+Math.exp(Math.min(100,sign*a*r)))>2*w*halfGauss)hi=r;else lo=r
    }
    total+=(lo+hi)/2
  }
  return total
}
function widthValue(s,n){
  const w=s.params['w'+n];
  if(widthMode==='w')return w;
  const f=s.models[n-1]==='gauss'?gaussFwhm(w,s.params['a'+n]):w;
  return widthMode==='hwhm'?f/2:f
}
function toWidth(s,n,v){
  if(widthMode==='w')return v;
  const f=widthMode==='hwhm'?v*2:v;
  if(s.models[n-1]!=='gauss')return f;
  const a=s.params['a'+n];
  if(!a)return f/(2*halfGauss);
  let lo=0,hi=f/halfGauss;
  for(let j=0;j<56;j++){
    const w=(lo+hi)/2;
    if(gaussFwhm(w,a)>f)hi=w;else lo=w
  }
  return (lo+hi)/2
}
function autoBox(){
  const s=S[idx],multi=mode!=='single',cnt=multi?S.filter(t=>t.enabled).length:1;
  if(!cnt)return toast('请先勾选光谱。',true);
  dialog('自动拟合',`<p>${multi?(mode==='batch'?'逐条处理已选的 ':'共同拟合已选的 ')+cnt+' 条光谱。':'处理当前光谱 '+esc(s.name)+'。'}按各自的拟合区间寻找正峰和负峰。</p>
  <div class="row"><label class="field grow">峰形<select id="model">${modelOptions(s.models[0]||'gauss')}</select></label>
  <label class="field grow">峰数<select id="count">${opt(0,'自动识别')+Array.from({length:16},(_,i)=>opt(i+1,i+1)).join('')}</select></label></div>
  <div class="info">自动拟合将重估线性基线、峰位和宽度，重设锁定与约束。${mode==='global'?'全局自动拟合会共享峰位和宽度。':''}保留当前设置请使用工作台的「按参数拟合」或批量拟合。可用 Ctrl+Z 撤销。</div>
  <div class="foot"><button id="seedOnly" title="先选择具体峰数">仅估初值</button><button id="autoGo" class="primary">${ic('Sparkles')}开始自动拟合</button></div>`);
  const run=action=>{const count=+$('#count').value,model=$('#model').value;
    if(action==='estimate'&&!count)return toast('仅生成初值时，请指定峰数。');
    dlg.close();refresh(action,{count,model})};
  $('#seedOnly').onclick=()=>run('estimate');$('#autoGo').onclick=()=>run('auto')
}
function covers(s,v){
  let n=0;for(const x of s.x)if(x>=v[0]-1e-8&&x<=v[1]+1e-8&&++n>=2)return true;return false
}
function applyIntervals(ranges,multi){
  const targets=multi?S.filter(s=>s.enabled):[S[idx]];
  if(!targets.length)return toast('请先勾选要统一设置区间的光谱。',true);
  for(const [key,v] of Object.entries(ranges)){
    if(!v.every(Number.isFinite))return toast('请输入有效的波数范围。',true);
    v.sort((a,b)=>a-b);
    const missing=targets.find(s=>!covers(s,v));
    if(missing)return toast(missing.name+' 的'+(key==='fit'?'拟合':'积分')+'区间不足两个点。请调整范围。',true)
  }
  remember();
  for(const s of targets){
    if(ranges.fit){
      for(let i=1;i<=s.models.length;i++){
        const bound=s.bounds['c'+i];
        if(bound&&bound[0]===s.fit[0]&&bound[1]===s.fit[1])s.bounds['c'+i]=[...ranges.fit]
      }
      s.stage='已调整';
    }
    for(const [k,v] of Object.entries(ranges))s[k]=v.slice()
  }
  if(ranges.fit)zoom=initialZoom(S[idx]);
  refresh();if(multi)toast('已更新 '+targets.length+' 条谱。原有峰参数保留，可重新拟合。')
}
function setParam(el){
  const s=S[idx],k=el.dataset.param,i=+k.slice(1),v=el.valueAsNumber;
  if(!Number.isFinite(v)||k.startsWith('w')&&v<=0||k.startsWith('a')&&s.models[i-1]==='pv'&&(v<0||!s.excelMix&&v>1)){
    editPanel();return toast('宽度须大于 0，mL 默认在 0 到 1 之间。请核对数值。',true)
  }
  remember();s.params[k]=k[0]==='w'?toWidth(s,i,v):v;s.stage='已调整';
  if(s.shared.includes(k)&&mode==='global'&&s.enabled){
    S.filter(r=>r.enabled&&r.shared.includes(k)&&r.free.includes(k)&&r.links[k]===s.links[k]).forEach(r=>{r.params[k]=s.params[k];r.stage='已调整'})
  }
  refresh('eval',{inline:true})
}
function pushPeak(s,j,model='gauss'){
  const n=s.models.length+1,c=s.x[j],span=s.fit[1]-s.fit[0],f=span/Math.max(12,n*3);
  const amplitude=D.residual[j]||D.corrected[j]||0;
  const pv=model==='pv',w=model==='gauss'?f/(2*halfGauss):f;
  s.models.push(model);
  Object.assign(s.params,{['A'+n]:pv?amplitude*f/pvHeight(.2):amplitude,['c'+n]:c,['w'+n]:w,['a'+n]:pv?.2:0});
  s.free.push('A'+n,'c'+n,'w'+n);if(pv)s.free.push('a'+n);
  s.bounds['c'+n]=s.fit.slice();
}
function splicePeak(s,j){
  s.models.splice(j,1);
  for(const k of 'Acwa'){
    for(let i=j+1;i<=s.models.length+1;i++){
      const a=k+i,b=k+(i+1);
      for(const o of [s.params,s.links,s.bounds]){if(b in o)o[a]=o[b];else delete o[a]}
      for(const list of [s.free,s.shared])toggle(list,a,list.includes(b))
    }
  }
}
function modifyPeaks(fn){
  const s=S[idx];remember();fn(s);s.stage='已调整';editor='peaks';chartMode='raw';off.clear();refresh()
}
function addPeak(j){
  const s=S[idx];if(s.models.length>=16)return toast('最多可添加 16 个峰。');
  if(s.x[j]<s.fit[0]||s.x[j]>s.fit[1])return toast('该点在拟合区间外。请先扩大区间。',true);
  modifyPeaks(t=>pushPeak(t,j,t.models.at(-1)||'gauss'))
}
function removePeak(j){modifyPeaks(s=>splicePeak(s,j))}
function changeCount(count){
  const s=S[idx];
  if(count===s.models.length)return;
  if(count<0||count>16||!Number.isInteger(count)){editPanel();return toast('峰数应为 0 到 16 之间的整数。',true)}
  modifyPeaks(s=>{
    while(s.models.length>count)splicePeak(s,s.models.length-1);
    while(s.models.length<count){
      let max=-Infinity,j=nearest(s.x,(s.fit[0]+s.fit[1])/2);
      const centers=s.models.map((_,i)=>s.params['c'+(i+1)]);
      const dx=(s.fit[1]-s.fit[0])/Math.max(15,count*2);
      for(let i=0;i<s.x.length;i++){
        const x=s.x[i];if(x<s.fit[0]||x>s.fit[1]||centers.some(v=>Math.abs(v-x)<dx))continue;
        const score=Math.abs(D.residual[i]);
        if(score>max){max=score;j=i}
      }
      pushPeak(s,j,s.models.at(-1)||'gauss')
    }
  })
}
const pvHeight=a=>a*2/Math.PI+(1-a)*Math.sqrt(4*Math.LN2/Math.PI);
function changeShape(j,v){
  modifyPeaks(s=>{
    const p=s.params,n=j+1,k='a'+n,old=s.models[j],w=p['w'+n];
    const f=old==='gauss'?gaussFwhm(w,p[k]):w;
    const height=p['A'+n]*(old==='pv'?pvHeight(p[k])/w:1);
    s.models[j]=v;p[k]=v==='pv'?.2:0;
    p['A'+n]=v==='pv'?height*f/pvHeight(.2):height;
    p['w'+n]=v==='gauss'?f/(2*halfGauss):f;
    toggle(s.free,k,v==='pv');
    for(const q of 'Awa'){delete s.bounds[q+n];toggle(s.shared,q+n,false);delete s.links[q+n]}
  });
  toast('已保留峰位、峰高与半高全宽，并清除该峰幅值、宽度和形状的边界与共享。')
}
function removeTrace(){
  if(S.length===1)return replace(welcome);
  confirmBox('从列表移除','仅移除当前谱 '+S[idx].name+'，原始文件保持不变。可撤销。',()=>{
    remember();S.splice(idx,1);active(original).splice(idx,1);selectSpectrum(Math.min(idx,S.length-1))
  },'移除当前谱')
}

