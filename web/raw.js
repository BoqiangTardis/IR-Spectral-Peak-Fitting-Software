'use strict';
function sourcePicker(anchor){
  menu(anchor,[
    ['FileUp','选择文件…',()=>chooseFiles()],
    ['ClipboardPaste','粘贴光谱…',importBox],
    ['FileChartColumn','打开 .irfit 项目…',()=>chooseFiles(false,true)],
    ...(P?[['Plus','新建空白项目',()=>replace(welcome)]]:[]),
    ['Activity','试用双峰模拟数据',()=>loadSource('')],
    ...(files.length?['','历史工作簿',...files.map(f=>['FileSpreadsheet',f,()=>loadSource(f),P?.name===f.slice(0,-5)])]:[])
  ]);
}
function uploadHeader(){
  return `<div class="sideTop"><div class="listTitle"><h3>数据源</h3><button class="text" id="import">${ic('Plus',15)}导入</button></div>
  <button id="source" title="${esc(P?.name||'打开项目或历史工作簿')}">${ic(P?'FileChartColumn':'FolderOpen',18)}<span class="grow">${esc(P?.name||'打开项目或历史数据')}</span>${ic('ChevronDown',15)}</button>
  ${P?.groups.length?`<select id="group" aria-label="数据组">${opt(0,P.kind==='tma'?'主组 · 原始拟合':'原始拟合区间',group===0)}${P.groups.map((g,i)=>opt(i+1,g.name,i+1===group)).join('')}</select>`:''}
  ${P?`<div class="raw-actions"><button id="rawFiles" title="可同时选择多个文件">${ic('FileUp',14)}文件</button><button id="rawPaste" title="Ctrl+V 可直接粘贴">${ic('ClipboardPaste',14)}粘贴</button></div>`:''}</div>`
}
function bindSources(){
  $('#source').onclick=e=>sourcePicker(e.currentTarget);
  $('#import').onclick=importBox;
  if($('#rawPaste'))$('#rawPaste').onclick=importBox;
  if($('#rawFiles'))$('#rawFiles').onclick=()=>chooseFiles();
  if($('#group'))$('#group').onchange=e=>changeGroup(+e.target.value)
}
function welcome(){
  ++seq;P=null;S=[];idx=group=0;M=[];D=original=null;previous=[];dirty=false;view='start';
  document.title='IRFit · 红外光谱拟合';dlg.close();busy();
  $('#home').disabled=$('#save').disabled=$('#export').disabled=$('#undo').disabled=true;
  $('#tabs').innerHTML='<button class="active">'+ic('ChartSpline',17)+'拟合工作台</button>';
  for(const k of ['work','points','compare','analysis'])$('#'+k).hidden=true;
  $('#sidebar').innerHTML=uploadHeader()+`<div class="listTitle"><h3>光谱列表 <span class="badge">0</span></h3></div>
  <div class="spectra awaiting"><div>${ic('Layers',24)}</div><b>尚未添加光谱</b><p>导入后可勾选多条光谱<br>逐条拟合、全局拟合或叠加比对</p></div>
  <div class="sideBottom"><button id="exampleSide">${ic('CircleHelp')}操作说明</button><div class="local">${ic('HardDrive',15)}仅在本机运行</div></div>`;
  bindSources();$('#exampleSide').onclick=help;
  $('#start').hidden=false;$('#main').scrollTop=0;
  $('#start').innerHTML=`<section class="intro">
    <div class="intro-top"><div><p class="eyebrow">IRFit <span> / </span> 红外光谱拟合</p>
    <h1>导入原始光谱</h1><p>可同时导入多个文件，或直接粘贴数据。无需准备拟合模板。</p></div>${waveMark()}</div>
    <div class="rawCards">
      <button id="dropPick"><span class="fileGlyph">${ic('FileUp',32)}</span>
      <strong>将光谱文件拖到这里</strong><span>CSV、TXT、TSV、DAT、XLSX</span><span class="fileBtn">${ic('FolderOpen',17)}选择一个或多个文件</span></button>
      <div class="pasteCard"><div class="row"><h2>粘贴数据</h2><span class="grow"></span><kbd>Ctrl + V</kbd></div>
      <textarea id="quickPaste" aria-label="粘贴光谱数据" placeholder="波数        样品 A     样品 B&#10;2102.0      0.0321     0.0428&#10;2101.0      0.0325     0.0431&#10;2100.0      0.0332     0.0438&#10;…"></textarea>
      <div class="row"><span class="muted small grow">支持有表头或无表头的数据</span><button id="quickRead" class="primary">读取数据 ${ic('ArrowRight',15)}</button></div></div>
    </div>
    <div class="how"><div class="row">${ic('Table2',17)}<b>支持的数据排列</b></div>
    <div class="rawHints">${[['X　Y₁　Y₂','共用一列波数'],['X₁　Y₁　X₂　Y₂','每条谱独立波数'],['Y₁　Y₂　Y₃','仅信号，手填起点和步长']].map(([a,b])=>`<div><strong>${a}</strong><span>${b}</span></div>`).join('')}</div></div>
    <div class="welcomeLinks"><button class="text" id="openProject">${ic('FolderOpen')}打开保存的项目</button><button class="text" id="history">${ic('FileSpreadsheet')}历史工作簿</button><span class="grow"></span><button id="tryDemo">${ic('Activity')}试用模拟光谱</button></div></section>`;
  $('#dropPick').onclick=()=>chooseFiles();$('#openProject').onclick=()=>chooseFiles(false,true);
  $('#history').onclick=e=>sourcePicker(e.currentTarget);$('#tryDemo').onclick=()=>loadSource('');
  $('#quickRead').onclick=()=>readPaste($('#quickPaste').value);
  $('#quickPaste').onkeydown=e=>{if(e.ctrlKey&&e.key==='Enter')$('#quickRead').click()}
}
function goHome(){
  if(!P)return;
  if(dirty)confirmBox('返回首页','当前项目有未保存的修改。返回首页会清空光谱列表，且无法撤销。如需保留，请先取消并点击「保存项目」。',welcome,'不保存，返回首页');
  else welcome()
}
function waveMark(){
  function trace(f){return 'M'+Array.from({length:325},(_,i)=>i+','+(92-f(i)).toFixed(2)).join('L')}
  const peak=(x,c,w,h)=>h*Math.exp(-(((x-c)/w)**2)),a=x=>peak(x,118,30,54),b=x=>peak(x,159,22,77),c=x=>peak(x,221,24,28);
  return `<svg class="waveMark" viewBox="0 0 325 104" aria-hidden="true"><path stroke="#d1dfe4" stroke-dasharray="2 4" d="M8 92H318M118 10V94M159 4V94M221 28V94"/>
  ${[[a,'#7463bc'],[b,'#10968b'],[c,'#ce903d']].map(([fn,col])=>`<path d="${trace(fn)}" stroke="${col}" fill="${col}" fill-opacity=".08" stroke-width="1.65"/>`).join('')}
  <path d="${trace(x=>a(x)+b(x)+c(x))}" fill="none" stroke="#23465c" stroke-width="1.85" stroke-linecap="round"/>
  ${Array.from({length:50},(_,i)=>{let x=i*6.4+4;return `<circle cx="${x}" cy="${92-a(x)-b(x)-c(x)+1.55*Math.sin(i*11.7)}" r="1.35" fill="#38566b"/>`}).join('')}</svg>`
}
function chooseFiles(manual=false,project=false){
  const f=$('#picker');f.multiple=!project;f.dataset.manual=manual?'1':'0';
  f.accept=project?'.irfit,.json':'.csv,.txt,.tsv,.dat,.xlsx,.irfit,.json';f.value='';f.click()
}
function importBox(){
  dialog('导入原始光谱',`<button class="fileDrop" id="browse">${ic('FileUp',25)}<strong>选择多个文件，或拖放到此处</strong><span>CSV、TXT、TSV、DAT、XLSX、IRFit</span></button>
    <label class="small muted"><input type="checkbox" id="manual">对历史工作簿也手动选取原始数据列</label>
    <label class="field">粘贴一条或多条光谱<textarea id="paste" rows="7" placeholder="波数&#9;样品 A&#9;样品 B&#10;2102&#9;0.121&#9;0.216&#10;2101&#9;0.125&#9;0.218&#10;…"></textarea></label>
    <div class="foot"><span class="grow">${S.length?'下一步可追加到列表或新建项目':'支持波数升序或降序'}</span><button id="applyPaste" class="primary">读取粘贴数据</button></div>`);
  $('#browse').onclick=()=>chooseFiles($('#manual').checked);
  $('#applyPaste').onclick=()=>readPaste($('#paste').value);
  $('#paste').onkeydown=e=>{if(e.ctrlKey&&e.key==='Enter')$('#applyPaste').click()};
  $('#paste').focus()
}
let requestId=0;
function readPaste(text){
  if(!text.trim())return toast('请先粘贴数据。',true);
  readFiles([new File([text],'粘贴数据.tsv')],true)
}
async function requestSource(file,options){
  if(file.demo)return post('open');
  if(file.library)return post('open',{name:file.name,options});
  if(file.size>58*1024*1024)throw Error('文件超过 58 MB，请分段读取。');
  const data=await new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>ok(r.result.split(',')[1]);r.onerror=()=>no(Error('无法读取此文件。'));r.readAsDataURL(file)});
  return post('upload',{filename:file.name,file:data,options})
}
function loadSource(name){return readFiles([name?{library:true,name}:{demo:true,name:'模拟光谱'}])}
async function readFiles(files,manual=false){
  if(!files.length)return;
  if(files.length>1&&files.some(f=>/\.(irfit|json)$/i.test(f.name)))return toast('已保存的项目请单独打开。原始光谱可以多选。',true);
  const id=++requestId,pending=[];dlg.close();busy('正在识别数据…');
  for(const file of files){
    $('#busyText').textContent='正在识别数据　'+(pending.length+1)+' / '+files.length;
    const item={file,name:file.name};
    try{
      const data=await requestSource(file,manual||files.length>1?{}:undefined);
      if(id!==requestId)return;
      if(!data.preview){
        if(!data.spectra?.length&&data.kind!=='summary')throw Error('没有可用光谱或表格。');
        if(data.spectra?.length)await post('eval',{spectra:data.spectra,index:0});
        busy();return replace(()=>setProject(data))
      }
      item.preview=data;
    }catch(e){item.error=e.message}
    pending.push(item)
  }
  if(id!==requestId)return;
  busy();showMapping(pending)
}
async function commitRaw(pending,{append,copy,model,count,andFit,name}){
  const data={name:name||'光谱拟合',spectra:[],kind:'data',tables:[],groups:[],notes:[]};
  const names=new Set(append?S.map(s=>s.name):[]),myID=++requestId;
  const targetSpec=S[idx];let log='';
  for(const o of pending){
    $('#mapStatus').textContent='正在读取 '+o.name;
    let p;
    try{p=await requestSource(o.file,{...o.options,model,count:andFit||copy?1:count||1})}
    catch(e){throw Error(o.name+'　'+e.message)}
    if(myID!==requestId||!dlg.open)return;
    for(const s of p.spectra){
      if(copy){
        for(const k of ['params','models','free','shared','bounds','links','origin','fit','area','bg','excelMix'])s[k]=structuredClone(targetSpec[k]);
        s.originalFree=s.free.slice();
        if(['fit','area'].some(k=>!covers(s,s[k])))throw Error('当前谱的拟合或积分区间不覆盖新数据，请取消套用或先调整区间。')
      }
      let title=s.name.slice(0,180),j=1;
      if(names.has(title)&&!s.source?.startsWith('粘贴数据'))title=(o.name.replace(/\.[^.]+$/,'')+' · '+title).slice(0,180);
      const baseTitle=title;
      while(names.has(title))title=baseTitle+' ('+(++j)+')';
      s.name=title;names.add(title);s.stage='初值';data.spectra.push(s)
    }
    for(const note of p.notes||[])if(!note.includes('初值按两端'))data.notes.push(o.name+' · '+note)
  }
  if(!data.spectra.length)throw Error('未读取到可用光谱。');
  if(copy)data.notes.push('初始参数、约束和窗口沿用 '+targetSpec.name+'。');
  $('#mapStatus').textContent=andFit?'正在拟合新导入的 '+data.spectra.length+' 条光谱…':'正在验证数据…';
  const args={spectra:data.spectra,mode:data.spectra.length===1?'single':'batch',index:0,count,model};
  let result=null;
  const initial=data.spectra.map(snapshot);
  if(andFit){
    try{
      result=await post(copy?'fit':'auto',args);
      for(const [i,c] of result.changes.entries())Object.assign(data.spectra[i],c);
      markFitted(data.spectra,result.reports);
      const issue=warnings(result.reports);
      log=issue.length?issue.join(' '):'已拟合 '+data.spectra.length+' 条光谱。';
    }catch(e){
      log='已保留原始光谱和初值。自动拟合未完成，'+e.message;
      data.notes.push(log)
    }
  }
  if(!result)await post('eval',args);
  if(myID!==requestId||!dlg.open)return;
  dlg.close();
  const submit=async()=>{
    let offset=0;
    if(append){
      remember();offset=S.length;S.push(...data.spectra);active(original).push(...initial);P.notes.push(...data.notes);
      idx=offset;view='work';mode='batch';editor='peaks';zoom=null;chartMode='raw';tool='zoom';off.clear();
      await refresh();
    }else{
      await setProject(data,true);
      original.spectra=initial;
    }
    if(result){
      const reports=result.reports;
      for(const r of reports)if(r.indices)r.indices=r.indices.map(i=>i+offset);
      lastRun={reports,from:null,to:M.slice(offset).reduce((a,m)=>a+m.sse,0),label:'导入拟合 SSE',mode:args.mode,idx:offset,group};
      readouts()
    }
    $('.spec.chosen')?.scrollIntoView({block:'nearest'});
    const warn=log.includes('未完成')||result&&warnings(result.reports).length;
    const skipped=data.notes.filter(v=>v.includes('跳过')).length;
    toast((log||'已'+(append?'追加':'导入')+' '+data.spectra.length+' 条光谱。可直接修改参数或使用自动拟合。')+(skipped?' 部分行或列未导入，详见导入说明。':''),!!warn)
  };
  if(append)await submit();else replace(submit)
}
function bindRaw(){
  $('#picker').onchange=e=>{const files=Array.from(e.target.files);e.target.value='';readFiles(files,e.target.dataset.manual==='1')};
  window.addEventListener('dragover',e=>{e.preventDefault();document.body.classList.add('dropActive')});
  window.addEventListener('dragleave',e=>{if(!e.relatedTarget)document.body.classList.remove('dropActive')});
  window.addEventListener('drop',e=>{e.preventDefault();document.body.classList.remove('dropActive');readFiles(Array.from(e.dataTransfer.files),!!(dlg.open&&$('#manual')?.checked))});
  window.addEventListener('paste',e=>{
    if(dlg.open||e.target.closest('input,textarea,[contenteditable]'))return;
    const t=e.clipboardData?.getData('text/plain')||'';
    if(t.trim()){e.preventDefault();readPaste(t)}
  });
  welcome();post('library').then(list=>files=list).catch(problem)
}

