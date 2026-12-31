(() => {
 'use strict';
 const FORMAT='tf2-hud-studio-local-assets-v1', DB='HUDStudioHostedAssets', KEY='asset-pack', LIMIT=96*1024*1024;
 const loading=document.getElementById('loading'), assetButton=document.getElementById('assetPack');
 const isObj=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
 const b64=v=>typeof v==='string'&&v.length<=32*1024*1024&&/^[A-Za-z0-9+/]*={0,2}$/.test(v);
 const safePath=p=>typeof p==='string'&&p.length<=220&&/^[a-z0-9_./ -]+$/i.test(p)&&!p.split('/').some(s=>!s||s.trim()!==s||s.endsWith('.')||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s));
 const fixedPath=p=>['info.vdf','scripts/hudanimations_manifest.txt','resource/fonts/barlowcondensed-semibold.ttf'].includes(p)||/^materials\/vgui\/(?:cs2_|five_)[a-z0-9_]+\.(?:vmt|vtf)$/i.test(p);
 const resourcePath=p=>safePath(p)&&(/^(?:resource|scripts)\/.+\.res$/i.test(p)||['scripts/hudanimations_tf.txt','scripts/hudanimations_custom.txt','scripts/hudanimations_manifest.txt','scripts/hudanimations.txt','scripts/chapterbackgrounds.txt','scripts/mod_textures.txt'].includes(p));
 function validatePack(p){
  if(!isObj(p)||p.format!==FORMAT||!isObj(p.database)||!isObj(p.preview)||!isObj(p.localization))throw Error('Choose a compatible HUD Studio local asset pack.');
  const d=p.database,q=p.preview;
  if(!isObj(d.files)||Object.keys(d.files).length>1600||!Object.entries(d.files).every(([k,v])=>resourcePath(k)&&typeof v==='string'&&v.length<=6000000))throw Error('Invalid local resource paths.');
  for(const f of ['resource/ui/mainmenuoverride.res','resource/ui/matchmakingdashboard.res','resource/clientscheme.res','scripts/hudlayout.res','scripts/hudanimations_custom.txt'])if(!Object.hasOwn(d.files,f))throw Error('Incomplete pack: missing '+f);
  if(!isObj(d.fixed)||Object.keys(d.fixed).length>45||!Object.entries(d.fixed).every(([k,v])=>safePath(k)&&fixedPath(k)&&b64(v))||!d.fixed['resource/fonts/barlowcondensed-semibold.ttf'])throw Error('Invalid fixed assets; startup scripts and maps are not permitted.');
  if(!Array.isArray(d.names)||d.names.join('|')!=='|Scout|Sniper|Soldier|Demoman|Medic|Heavy|Pyro|Spy|Engineer'||!Array.isArray(d.pics)||d.pics.length!==10||!d.pics.every(b64)||!b64(d.stage)||!b64(d.game)||!Array.isArray(d.cards)||d.cards.length!==10||!d.cards.every(v=>typeof v==='string'&&v.length<=100000)||!Array.isArray(d.bad)||!d.bad.every(f=>Object.hasOwn(d.files,f))||!isObj(d.fa)||typeof d.license!=='string')throw Error('Invalid local preview data.');
  if(!isObj(q.images)||Object.keys(q.images).length>1200||!Object.values(q.images).every(b64)||!isObj(q.fonts)||Object.keys(q.fonts).length>32||!Object.values(q.fonts).every(b64)||!isObj(q.labels)||!isObj(q.inventory))throw Error('Invalid local preview cache.');
  if(Object.keys(p.localization).length>64||!Object.entries(p.localization).every(([k,v])=>/^resource\/(?:tf_(?:english|russian)|chat_[a-z]+)\.txt$/.test(k)&&typeof v==='string'&&v.length<=8000000))throw Error('Invalid localization data.');
  return p;
 }
 let dbPromise;
 function openDb(){
  if(!dbPromise)dbPromise=new Promise((ok,fail)=>{
   const request=indexedDB.open(DB,1);
   request.onupgradeneeded=()=>request.result.createObjectStore('packs');
   request.onsuccess=()=>ok(request.result);request.onerror=()=>fail(request.error);request.onblocked=()=>fail(Error('Browser storage is busy.'));
  });
  return dbPromise;
 }
 async function cache(mode,action){
  const db=await openDb();return new Promise((ok,fail)=>{
   const tx=db.transaction('packs',mode),store=tx.objectStore('packs'),req=action(store);
   tx.oncomplete=()=>ok(req.result);tx.onerror=()=>fail(tx.error);tx.onabort=()=>fail(tx.error);
  });
 }
 async function forget(){try{await cache('readwrite',s=>s.delete(KEY))}catch{}}
 function node(tag,text){const n=document.createElement(tag);if(text!=null)n.textContent=text;return n}

 async function cacheAndLaunch(pack,status){
  let saved=true;status.textContent='Saving private local asset pack in this browser...';try{await cache('readwrite',s=>s.put(pack,KEY))}catch{saved=false}
  launch(pack,saved?'Opening locally cached asset pack:':'Opening pack for this session; browser storage is unavailable.');
 }

 function setup(message=''){
  loading.replaceChildren();loading.style.color='#f1eee8';
  const panel=node('div');panel.className='packSetup';
  panel.style.maxHeight='90vh';panel.style.overflow='auto';
  const link=(text,href,download)=>{const a=node('a',text);a.href=href;if(download)a.download=download;else{a.target='_blank';a.rel='noopener noreferrer'}return a};
  const getPack=link('Download Pack Generator for Windows','./HUD-Studio-Pack-Generator.zip','HUD-Studio-Pack-Generator.zip');getPack.id='downloadGenerator';
  Object.assign(getPack.style,{display:'inline-block',background:'#efcc50',color:'#181817',fontWeight:'700',padding:'10px 15px',borderRadius:'5px',textDecoration:'none'});
  panel.append(node('h1','TF2 HUD Studio'),node('p','Open your installed Team Fortress 2 folder. HUD Studio builds a private asset pack inside your browser from your locally installed game. No existing HUD, Node.js or separate setup download required.'));
  const steps=node('ol');
  steps.append(node('li','Open Steam, right-click Team Fortress 2, then Manage, then Browse local files.'),node('li','Pick the Team Fortress 2 folder (the folder containing tf, hl2 and platform). Do not choose the tf subfolder.'),node('li','Wait for the local extraction, then edit your HUD. You only need to set this up once in this browser.'));
  panel.append(steps);
  const input=node('input');input.type='file';input.accept='.hudpack,.json,.gz,application/json,application/gzip';input.setAttribute('aria-label','Open local TF2 asset pack');input.id='localAssetPicker';input.hidden=true;
  const select=node('button','Choose .hudpack and open editor');select.className='wide';select.id='openPack';select.onclick=()=>input.click();
  const status=node('p',message);status.id='packStatus';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const folder=node('input');folder.type='file';folder.multiple=true;folder.setAttribute('webkitdirectory','');folder.id='tf2FolderPicker';folder.setAttribute('aria-label','Choose Team Fortress 2 installation folder');folder.hidden=true;
  const choose=node('button','Choose Team Fortress 2 folder');choose.className='hot wide';choose.id='chooseGameFolder';
  const fallback=node('button','Use standard folder picker');fallback.id='fallbackGameFolder';fallback.className='wide';fallback.hidden=false;fallback.onclick=()=>folder.click();
  const cancel=node('button','Cancel extraction');cancel.id='cancelGameImport';cancel.className='wide';cancel.hidden=true;
  const progress=node('progress');progress.hidden=true;progress.style.width='100%';progress.setAttribute('aria-label','Local asset extraction progress');
  const setupControls=[select,input,choose,fallback,folder];let controller=null;
  function busy(value){for(const c of setupControls)c.disabled=value;cancel.hidden=!value;progress.hidden=!value}
  const notify=(label,current,total)=>{if(controller?.signal.aborted)return;status.textContent=String(label||'Extracting local assets...');if(Number.isFinite(current)&&Number.isFinite(total)&&total>0){progress.max=total;progress.value=current}else progress.removeAttribute('value')};
  async function runFolder(source){
   if(controller)return;
   const task=controller=new AbortController();cancel.disabled=false;busy(true);notify('Reading local folder metadata...');
   try{
    const {buildBrowserPack}=await import('./browser-pack.mjs');task.signal.throwIfAborted();
    const pack=validatePack(await buildBrowserPack(source,{signal:task.signal,onProgress:notify}));
    task.signal.throwIfAborted();cancel.hidden=true;await cacheAndLaunch(pack,status)
   }catch(e){status.textContent=task.signal.aborted||e?.name==='AbortError'?'Folder import cancelled. No pack was saved.':(e?.message||String(e));busy(false);folder.value=''}
   finally{controller=null}
  }
  cancel.onclick=()=>{if(controller){controller.abort();status.textContent='Cancelling local extraction...';cancel.disabled=true}};
  choose.onclick=()=>{
   cancel.disabled=false;
   if(typeof window.showDirectoryPicker!=='function'){folder.click();return}
   // Invoke the permission chooser during the user gesture, before any async extraction.
   window.showDirectoryPicker({id:'hud-studio-tf2',mode:'read'}).then(root=>runFolder(root)).catch(e=>{
    status.textContent=e?.name==='AbortError'?'Folder selection cancelled.':'Folder access was blocked. Try the standard folder picker below.';
    fallback.hidden=false
   })
  };
  folder.onchange=()=>{if(folder.files.length){cancel.disabled=false;runFolder(folder.files)}};
  panel.append(choose,fallback,folder,cancel,progress,status,node('p','Local files stay on this device. HUD Studio reads only stock game archives and related resources; nothing is uploaded. Steam and TF2 are not modified. The browser saves the private pack locally when storage is available.'));
  panel.append(node('h2','Already have an asset pack?'),select,input);
  const optional=node('details');optional.append(node('summary','Optional offline generator / help'),node('p','Prefer to build the pack outside your browser, or is folder access blocked? Use the optional Windows generator instead.'),getPack,node('p','Extract the ZIP, install Node.js 22+ if needed, and double-click Generate-Pack.cmd. Import the .hudpack file shown when it finishes.'),link('Install Node.js','https://nodejs.org/en/download/'),node('p','Already have a compatible portable HUD-Studio.html? The older converter still works.'),link('Download portable-HTML converter','./make-local-pack.mjs','make-local-pack.mjs'),node('p','Read the full setup instructions for platform requirements and troubleshooting. Only import packs you created or trust.'),link('Setup instructions and limitations','./README.md'));
  optional.append(node('p','The hosted editor does not package or launch the live showcase map or startup configuration. HUD export still uses game-native resources, which require retail testing. Keep your local pack private.'));
  panel.append(optional);loading.append(panel);
  input.onchange=async()=>{
   const f=input.files[0];if(!f||controller)return;for(const c of setupControls)c.disabled=true;status.textContent='Reading local asset pack...';
   try{
    if(f.size>50*1024*1024)throw Error('Local pack exceeds 50 MB.');
    const data=new Uint8Array(await f.arrayBuffer());
    let stream=new Blob([data]).stream();
    if(data[0]===31&&data[1]===139)stream=stream.pipeThrough(new DecompressionStream('gzip'));
    const reader=stream.getReader(),decoder=new TextDecoder();let total=0,text='';
    for(;;){const part=await reader.read();if(part.done)break;total+=part.value.byteLength;if(total>LIMIT){await reader.cancel();throw Error('Decoded asset pack exceeds 96 MB.')}text+=decoder.decode(part.value,{stream:true})}
    text+=decoder.decode();const pack=validatePack(JSON.parse(text));
    await cacheAndLaunch(pack,status);
   }catch(e){status.textContent=e.message||String(e);for(const c of setupControls)c.disabled=false;input.value=''}
  };
 }
 function errorScreen(e){
  loading.replaceChildren();const panel=node('div');panel.className='packSetup';panel.append(node('h2','Could not open this asset pack'),node('p',String(e?.message||e||'Startup failed.')));
  const retry=node('button','Forget pack and reload');retry.onclick=async()=>{await forget();location.reload()};panel.append(retry);loading.append(panel);
 }
 window.__studioPackLoadFailed=errorScreen;
 function launch(pack,message){
  loading.textContent=message;window.__studioAssetPack=pack;
  const script=node('script');script.src='./studio.js';script.onerror=()=>errorScreen(Error('Editor code failed to load.'));document.body.append(script);
 }
 if(assetButton)assetButton.onclick=async()=>{if(confirm('Forget the locally cached asset pack? Saved design JSON and editor autosave are not removed. You will need to import a compatible pack again.')){await forget();location.reload()}};
 (async()=>{try{const p=await cache('readonly',s=>s.get(KEY));if(p){launch(validatePack(p),'Opening locally cached asset pack:');return}}catch(e){await forget()}setup()})();
})();
