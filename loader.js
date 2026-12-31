(() => {
 'use strict';
 const FORMAT='tf2-hud-studio-local-assets-v1', DB='HUDStudioHostedAssets', KEY='asset-pack', LIMIT=96*1024*1024;
 const loading=document.getElementById('loading'), assetButton=document.getElementById('assetPack');
 const isObj=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
 const b64=v=>typeof v==='string'&&v.length<=32*1024*1024&&/^[A-Za-z0-9+/]*={0,2}$/.test(v);
 const safePath=p=>typeof p==='string'&&p.length<=220&&/^[a-z0-9_./ #^\-]+$/i.test(p)&&!p.split('/').some(s=>!s||s.trim()!==s||s.endsWith('.')||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s)||['__proto__','constructor','prototype'].includes(s.toLowerCase()));
 const fixedPath=p=>['info.vdf','scripts/hudanimations_manifest.txt','resource/fonts/barlowcondensed-semibold.ttf'].includes(p)||/^materials\/vgui\/(?:cs2_|five_)[a-z0-9_]+\.(?:vmt|vtf)$/i.test(p);
 const resourcePath=p=>safePath(p)&&(/^(?:resource|scripts)\/.+\.res$/i.test(p)||['scripts/hudanimations_tf.txt','scripts/hudanimations_custom.txt','scripts/hudanimations_manifest.txt','scripts/hudanimations.txt','scripts/chapterbackgrounds.txt','scripts/mod_textures.txt'].includes(p));

 const customAssetPath=p=>safePath(p)&&(/^(?:materials\/.+\.(?:vmt|vtf)|resource\/(?:fonts\/)?[^/]+\.(?:ttf|otf))$/i.test(p)||p==='info.vdf'||customLocalePath(p));
 const customLocalePath=p=>safePath(p)&&/^resource\/[a-z0-9_/-]+_[a-z]+\.txt$/i.test(p);
 const customIncludePath=p=>/^(?:_budhud|_tf2hud|_stream_?|#customization|#users|#dev|customizations|\^customizations|#customizations|_extras)\/(?:.+\.(?:res|vdf)|(?:.*\/)?(?:hudanimations[a-z0-9_]*\.txt|mod_textures\.txt|chapterbackgrounds\.txt))$/i.test(p)&&!p.toLowerCase().split('/').some(s=>['cfg','vscripts','maps','sound','items'].includes(s));
 const customResourcePath=p=>safePath(p)&&(/^(?:resource\/.+\.(?:res|vdf)|scripts\/(?:hudlayout\.res|hudanimations[a-z0-9_]*\.txt|mod_textures\.txt|chapterbackgrounds\.txt))$/i.test(p)||customLocalePath(p)||customIncludePath(p));
 function checkCustomPack(p){
  const d=p.database,profile=p.profileKey!=='stock',assets=d.customAssets??{},resources=d.customResources??[],locales=d.customLocales??[],originals=d.customOriginalResources??{};
  if(!isObj(assets)||!isObj(originals)||Object.keys(originals).length>3500||!Array.isArray(resources)||!Array.isArray(locales)||Object.keys(assets).length>3500||resources.length>3500||locales.length>128)throw Error('Invalid imported HUD content.');
  if(!profile&&(Object.keys(assets).length||resources.length||locales.length||Object.keys(originals).length))throw Error('Custom resources require a separate HUD profile.');
  const invalidAsset=Object.entries(assets).find(([k,v])=>!customAssetPath(k)||!b64(v)),invalidRes=resources.find(k=>!customResourcePath(k)||!Object.hasOwn(d.files,k)),invalidLocale=locales.find(k=>!customLocalePath(k)||!Object.hasOwn(p.localization,k));
  if(invalidAsset||invalidRes!==undefined||invalidLocale!==undefined)throw Error('Invalid or unsupported custom HUD path: '+String(invalidAsset?.[0]??invalidRes??invalidLocale).slice(0,240)+'.');
  if(!Object.entries(originals).every(([k,v])=>resources.includes(k)&&typeof v==='string'&&v.length<=6000000))throw Error('Invalid original HUD resources.');
  const variants=d.customVariants??[];
  if(!Array.isArray(variants)||variants.length>80||!profile&&variants.length||!variants.every(v=>isObj(v)&&typeof v.id==='string'&&v.id.length<=220&&typeof v.label==='string'&&v.label.length<=180&&Array.isArray(v.targets)&&v.targets.length>0&&v.targets.length<=24&&v.targets.every(t=>isObj(t)&&[t.source,t.wrapper,t.target].every(k=>typeof k==='string'&&k.endsWith('.res')&&customResourcePath(k))&&resources.includes(t.source)&&Object.hasOwn(d.files,t.wrapper))))throw Error('Invalid local HUD customization preset metadata.');
  const bytes=Object.values(assets).reduce((n,v)=>n+v.length,0);if(bytes>64*1024*1024)throw Error('Selected custom HUD assets exceed the 64 MB encoded limit.');
  return {profile,resources:new Set(resources),locales:new Set(locales),bytes:bytes+Object.values(originals).reduce((n,v)=>n+v.length*2,0)}
 }
 function validatePack(p){
  if(!isObj(p)||p.format!==FORMAT||!isObj(p.database)||!isObj(p.preview)||!isObj(p.localization))throw Error('Choose a compatible HUD Studio local asset pack.');
  const d=p.database,q=p.preview;
  if(p.profileKey==null)p.profileKey='stock';if(p.profileLabel==null)p.profileLabel='Stock TF2';
  if(typeof p.profileKey!=='string'||!/^(?:stock|custom_[a-f0-9]{16})$/.test(p.profileKey)||typeof p.profileLabel!=='string'||p.profileLabel.length<1||p.profileLabel.length>160||/[\x00-\x1f\x7f]/.test(p.profileLabel))throw Error('Invalid HUD profile metadata.');
  if(!isObj(d.files))throw Error('Invalid local resources.');
  const custom=checkCustomPack(p);
  if(Object.keys(d.files).length>(custom.profile?5000:1600)||!Object.entries(d.files).every(([k,v])=>(resourcePath(k)||custom.resources.has(k))&&typeof v==='string'&&v.length<=6000000))throw Error('Invalid local resource paths.');
  for(const f of ['resource/ui/mainmenuoverride.res','resource/ui/matchmakingdashboard.res','resource/clientscheme.res','scripts/hudlayout.res','scripts/hudanimations_custom.txt'])if(!Object.hasOwn(d.files,f))throw Error('Incomplete pack: missing '+f);
  if(!isObj(d.fixed)||Object.keys(d.fixed).length>45||!Object.entries(d.fixed).every(([k,v])=>safePath(k)&&fixedPath(k)&&b64(v))||!d.fixed['resource/fonts/barlowcondensed-semibold.ttf'])throw Error('Invalid fixed assets; startup scripts and maps are not permitted.');
  if(!Array.isArray(d.names)||d.names.join('|')!=='|Scout|Sniper|Soldier|Demoman|Medic|Heavy|Pyro|Spy|Engineer'||!Array.isArray(d.pics)||d.pics.length!==10||!d.pics.every(b64)||!b64(d.stage)||!b64(d.game)||!Array.isArray(d.cards)||d.cards.length!==10||!d.cards.every(v=>typeof v==='string'&&v.length<=100000)||!Array.isArray(d.bad)||!d.bad.every(f=>Object.hasOwn(d.files,f))||!isObj(d.fa)||typeof d.license!=='string')throw Error('Invalid local preview data.');
  if(!isObj(q.images)||Object.keys(q.images).length>1200||!Object.values(q.images).every(b64)||!isObj(q.fonts)||Object.keys(q.fonts).length>32||!Object.values(q.fonts).every(b64)||!isObj(q.labels)||!isObj(q.inventory))throw Error('Invalid local preview cache.');
  if(Object.keys(p.localization).length>(custom.profile?128:64)||!Object.entries(p.localization).every(([k,v])=>(/^resource\/(?:tf_(?:english|russian)|chat_[a-z]+)\.txt$/.test(k)||custom.locales.has(k))&&typeof v==='string'&&v.length<=8000000))throw Error('Invalid localization data.');
  if(p.importWarnings!==undefined&&(!Array.isArray(p.importWarnings)||p.importWarnings.length>30||!p.importWarnings.every(w=>typeof w==='string'&&w.length<=500)))throw Error('Invalid custom HUD warning list.');
  const lengths=Object.values(d.files).reduce((n,v)=>n+v.length*2,0)+Object.values(p.localization).reduce((n,v)=>n+v.length*2,0)+[...Object.values(d.fixed),...d.pics,d.stage,d.game,...Object.values(q.images),...Object.values(q.fonts)].reduce((n,v)=>n+v.length,0)+custom.bytes;
  if(lengths>LIMIT)throw Error('Local asset pack exceeds 96 MB; selected HUD is too large.');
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

 async function upgradeLocalPack(pack){
  if(pack.profileKey==='stock')return pack;
  const merge=pack.database.customMergeVersion!==3&&Object.keys(pack.database.customOriginalResources||{}).length;
  const materials=pack.database.customMaterialVersion!==2&&Object.keys(pack.database.customAssets||{}).length;
  if(!merge&&!materials)return pack;
  try{
   const {refreshCustomHudBases,refreshCustomHudMaterials}=await import('./browser-custom-hud.mjs');
   const database=merge?refreshCustomHudBases(pack.database):{...pack.database},preview={...pack.preview,images:{...pack.preview.images}};
   if(materials)await refreshCustomHudMaterials(database,preview);
   return validatePack({...pack,database,preview})
  }catch(e){console.warn('Could not upgrade local HUD inheritance/material previews; original cached pack retained.',e);return pack}
 }
 async function cacheAndLaunch(pack,status){
  pack=await upgradeLocalPack(pack);let saved=true;status.textContent='Saving private local asset pack in this browser...';try{await cache('readwrite',s=>s.put(pack,KEY))}catch{saved=false}
  clearSwitch();launch(pack,saved?'Opening locally cached asset pack:':'Opening pack for this session; browser storage is unavailable.');
 }

 const switching=()=>location.hash==='#studio-asset-setup';
 function clearSwitch(){if(switching())history.replaceState(null,'',location.pathname+location.search)}
 function setup(message='',currentPack=null){
  loading.replaceChildren();loading.style.color='#f1eee8';
  const panel=node('div');panel.className='packSetup';
  panel.style.maxHeight='90vh';panel.style.overflow='auto';
  const link=(text,href,download)=>{const a=node('a',text);a.href=href;if(download)a.download=download;else{a.target='_blank';a.rel='noopener noreferrer'}return a};
  const getPack=link('Download Pack Generator for Windows','./HUD-Studio-Pack-Generator.zip','HUD-Studio-Pack-Generator.zip');getPack.id='downloadGenerator';
  Object.assign(getPack.style,{display:'inline-block',background:'#efcc50',color:'#181817',fontWeight:'700',padding:'10px 15px',borderRadius:'5px',textDecoration:'none'});
  panel.append(node('h1','TF2 HUD Studio'),node('p','Open your installed Team Fortress 2 folder. HUD Studio builds a private asset pack inside your browser from your locally installed game. Choose the original stock HUD or one installed custom HUD. No Node.js or separate setup download required.'));
  const steps=node('ol');
  steps.append(node('li','Open Steam, right-click Team Fortress 2, then Manage, then Browse local files.'),node('li','Pick the Team Fortress 2 folder (the folder containing tf, hl2 and platform). Do not choose the tf subfolder.'),node('li','Choose Stock TF2 or one of your existing HUDs in tf/custom, then wait for the local extraction.'));
  panel.append(steps);
  const input=node('input');input.type='file';input.accept='.hudpack,.json,.gz,application/json,application/gzip';input.setAttribute('aria-label','Open local TF2 asset pack');input.id='localAssetPicker';input.hidden=true;
  const select=node('button','Choose .hudpack and open editor');select.className='wide';select.id='openPack';select.onclick=()=>input.click();
  const status=node('p',message);status.id='packStatus';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const folder=node('input');folder.type='file';folder.multiple=true;folder.setAttribute('webkitdirectory','');folder.id='tf2FolderPicker';folder.setAttribute('aria-label','Choose Team Fortress 2 installation folder');folder.hidden=true;
  const choose=node('button','Choose Team Fortress 2 folder');choose.className='hot wide';choose.id='chooseGameFolder';
  const fallback=node('button','Use standard folder picker');fallback.id='fallbackGameFolder';fallback.className='wide';fallback.hidden=false;fallback.onclick=()=>folder.click();
  const cancel=node('button','Cancel extraction');cancel.id='cancelGameImport';cancel.className='wide';cancel.hidden=true;
  const progress=node('progress');progress.hidden=true;progress.style.width='100%';progress.setAttribute('aria-label','Local asset extraction progress');
  const candidates=node('div');candidates.id='hudChoices';candidates.hidden=true;
  const setupControls=[select,input,choose,fallback,folder];let controller=null;
  function busy(value){for(const c of setupControls)c.disabled=value;cancel.hidden=!value;progress.hidden=!value}
  const notify=(label,current,total)=>{if(controller?.signal.aborted)return;status.textContent=String(label||'Extracting local assets...');if(Number.isFinite(current)&&Number.isFinite(total)&&total>0){progress.max=total;progress.value=current}else progress.removeAttribute('value')};
  function chooseHud(found,signal){
   return new Promise((ok,fail)=>{
    candidates.replaceChildren();candidates.hidden=false;
    const valid=Array.isArray(found)?found.filter(x=>x&&typeof x.id==='string'&&typeof x.label==='string'):[];
    const stock=node('button','Open stock TF2');stock.id='chooseStockHud';stock.className='hot wide';
    const list=node('select');list.id='installedHudChoices';list.setAttribute('aria-label','Installed custom HUD');list.style.width='100%';
    for(const entry of valid){const option=node('option',entry.label+' ('+(entry.kind==='folder'?'folder':'VPK')+')');option.value=entry.id;list.append(option)}
    const custom=node('button','Import selected custom HUD');custom.id='chooseCustomHud';custom.className='wide';
    const cleanup=()=>{signal.removeEventListener('abort',cancelChoice);candidates.hidden=true;candidates.replaceChildren()};
    const cancelChoice=()=>{cleanup();fail(new DOMException('Import cancelled.','AbortError'))};
    const pick=value=>{cleanup();ok(value)};
    stock.onclick=()=>pick(null);custom.onclick=()=>{const item=valid.find(x=>x.id===list.value);if(item)pick(item)};
    candidates.append(node('h2','Which HUD do you want to edit?'),node('p','Stock uses the game files without an installed custom HUD.'),stock);
    if(valid.length)candidates.append(node('p','Choose one installed HUD from tf/custom. We do not merge multiple packages or guess which HUD Steam loaded.'),list,custom,node('p','Custom HUD import is a local design baseline, not a live game preview. Unsupported content and game-driven behavior may differ. Only import a HUD you trust.'));
    else candidates.append(node('p','No compatible custom HUD folder or VPK was detected. You can still open stock TF2.'));
    status.textContent=valid.length?valid.length+' possible custom HUD'+(valid.length===1?'':'s')+' found. Choose one or open stock.':'Choose stock TF2 to continue.';
    progress.hidden=true;signal.addEventListener('abort',cancelChoice,{once:true});if(signal.aborted)cancelChoice()
   })
  }
  function reviewCustomPack(pack,signal){
   return new Promise((ok,fail)=>{
    candidates.replaceChildren();candidates.hidden=false;progress.hidden=true;
    candidates.append(node('h2','Imported '+pack.profileLabel),node('p',(pack.database.customResources?.length||0)+' native resource files and '+(Object.keys(pack.database.customAssets||{}).length)+' local supporting assets. Runtime inventory, model rendering and game-triggered panels remain approximations.'));
    const warnings=pack.importWarnings||[];
    if(warnings.length){const list=node('ul');for(const w of warnings)list.append(node('li',w));candidates.append(node('h3','Preview/import limitations'),list)}
    const open=node('button','Open imported HUD');open.id='openImportedHud';open.className='hot wide';
    const cleanup=()=>{signal.removeEventListener('abort',cancelReview);candidates.hidden=true;candidates.replaceChildren()};
    const cancelReview=()=>{cleanup();fail(new DOMException('Import cancelled.','AbortError'))};
    open.onclick=()=>{cleanup();ok()};candidates.append(open);
    status.textContent='Review local import before opening.';signal.addEventListener('abort',cancelReview,{once:true});if(signal.aborted)cancelReview()
   })
  }
  async function runFolder(source){
   if(controller)return;
   const task=controller=new AbortController();cancel.disabled=false;busy(true);notify('Reading local folder metadata...');
   try{
    const {listBrowserHuds,buildBrowserPack}=await import('./browser-pack.mjs');task.signal.throwIfAborted();
    notify('Finding installed HUD folders and VPKs...');const found=await listBrowserHuds(source,{signal:task.signal});task.signal.throwIfAborted();
    const custom=await chooseHud(found,task.signal);task.signal.throwIfAborted();progress.hidden=false;
    const pack=validatePack(await buildBrowserPack(source,{signal:task.signal,onProgress:notify,custom}));
    if(custom)await reviewCustomPack(pack,task.signal);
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
  panel.append(choose,fallback,folder,cancel,progress,status,candidates,node('p','Local files stay on this device. HUD Studio reads stock archives and the single custom HUD you choose, if any; nothing is uploaded. Steam and TF2 are not modified. The browser saves the private pack locally when storage is available.'));
  if(currentPack){
   const keep=node('button','Return to '+currentPack.profileLabel);keep.id='returnCurrentPack';keep.className='wide';keep.onclick=()=>{if(controller)return;clearSwitch();launch(currentPack,'Opening your current local asset pack...')};
   const remove=node('button','Forget locally cached pack');remove.className='wide';remove.onclick=async()=>{if(controller||!confirm('Forget this locally cached pack? Saved designs are preserved. You can import the HUD again.'))return;await forget();setup('Pack forgotten. Choose a new source.')};
   setupControls.push(keep,remove);panel.append(node('p','Current pack: '+currentPack.profileLabel+'. Changing packs keeps that HUD design saved locally.'),keep,remove)
  }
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
 if(assetButton)assetButton.onclick=async()=>{
  if(!confirm('Change the asset pack or installed HUD? Your current design stays saved locally. Reloading starts a new Undo history. Save a design file first if you need a separate backup.'))return;
  try{if(typeof window.__studioBeforePackSwitch==='function'&&!await window.__studioBeforePackSwitch()){alert('Finish your current edit and make sure the design is saved before changing HUDs.');return}}
  catch{alert('Could not save your design. Save it before changing HUDs.');return}
  history.replaceState(null,'',location.pathname+location.search+'#studio-asset-setup');location.reload()
 };
 (async()=>{try{const p=await cache('readonly',s=>s.get(KEY));if(p){const previous=validatePack(p),pack=await upgradeLocalPack(previous);if(pack!==previous)try{await cache('readwrite',s=>s.put(pack,KEY))}catch{}if(switching()){setup('Choose a different source or return to your existing pack.',pack);return}launch(pack,'Opening locally cached asset pack:');return}}catch(e){await forget()}setup()})();
})();
