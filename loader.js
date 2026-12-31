(() => {
 'use strict';
 const FORMAT='tf2-hud-studio-local-assets-v1', DB='HUDStudioHostedAssets', KEY='asset-pack', LIMIT=96*1024*1024;
 const loading=document.getElementById('loading'), assetButton=document.getElementById('assetPack');
 const isObj=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
 const b64=v=>typeof v==='string'&&v.length<=32*1024*1024&&/^[A-Za-z0-9+/]*={0,2}$/.test(v);
 const safePath=p=>typeof p==='string'&&p.length<=220&&/^[a-z0-9_./ -]+$/i.test(p)&&!p.split('/').some(s=>!s||s.trim()!==s||s.endsWith('.')||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s));
 const fixedPath=p=>['info.vdf','scripts/hudanimations_manifest.txt','resource/fonts/barlowcondensed-semibold.ttf'].includes(p)||/^materials\/vgui\/(?:cs2_|five_)[a-z0-9_]+\.(?:vmt|vtf)$/i.test(p);
 const resourcePath=p=>safePath(p)&&(/^(?:resource|scripts)\/.+\.res$/i.test(p)||['scripts/hudanimations_tf.txt','scripts/hudanimations_custom.txt','scripts/mod_textures.txt'].includes(p));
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
 function setup(message=''){
  loading.replaceChildren();loading.style.color='#f1eee8';
  const panel=node('div');panel.className='packSetup';
  panel.append(node('h1','TF2 HUD Studio'),node('p','Use your own local TF2 asset pack to edit and export HUDs. This website contains the original editor code only; Valve game resources and screenshots are not supplied.'));
  const steps=node('ol');
  for(const text of ['Keep a compatible portable HUD-Studio.html from your local TF2 setup.','Download the code-only pack converter and run it locally with Node.js.','Choose the resulting .hudpack file here. It stays in your browser and is never uploaded.'])steps.append(node('li',text));
  const converter=node('a','Download local pack converter');converter.href='./make-local-pack.mjs';converter.download='make-local-pack.mjs';
  const docs=node('a','Setup instructions and limitations');docs.href='./README.md';docs.target='_blank';docs.rel='noopener';
  const input=node('input');input.type='file';input.accept='.hudpack,.json,.gz,application/json,application/gzip';input.setAttribute('aria-label','Open local TF2 asset pack');input.id='localAssetPicker';
  const select=node('button','Choose local asset pack');select.className='hot wide';select.onclick=()=>input.click();
  const status=node('p',message);status.id='packStatus';status.setAttribute('role','status');
  panel.append(steps,converter,node('p','No compatible local portable editor? This hosted version cannot generate the game data from Steam directly yet.'),docs,node('hr'),select,input,status,node('p','Only import packs you created or trust. Exported HUD resource commands may run inside TF2. The custom live-player showcase map and startup configuration are disabled in this hosted edition.'));
  loading.append(panel);input.style.maxWidth='100%';
  input.onchange=async()=>{
   const f=input.files[0];if(!f)return;select.disabled=input.disabled=true;status.textContent='Reading local asset pack…';
   try{
    if(f.size>50*1024*1024)throw Error('Local pack exceeds 50 MB.');
    const data=new Uint8Array(await f.arrayBuffer());
    let stream=new Blob([data]).stream();
    if(data[0]===31&&data[1]===139)stream=stream.pipeThrough(new DecompressionStream('gzip'));
    const reader=stream.getReader(),decoder=new TextDecoder();let total=0,text='';
    for(;;){const part=await reader.read();if(part.done)break;total+=part.value.byteLength;if(total>LIMIT){await reader.cancel();throw Error('Decoded asset pack exceeds 96 MB.')}text+=decoder.decode(part.value,{stream:true})}
    text+=decoder.decode();const pack=validatePack(JSON.parse(text));
    let saved=true;try{await cache('readwrite',s=>s.put(pack,KEY))}catch{saved=false}
    launch(pack,saved?'Opening locally cached asset pack…':'Opening pack for this session; browser storage is unavailable.');
   }catch(e){status.textContent=e.message||String(e);select.disabled=input.disabled=false;input.value=''}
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
 (async()=>{try{const p=await cache('readonly',s=>s.get(KEY));if(p){launch(validatePack(p),'Opening locally cached asset pack…');return}}catch(e){await forget()}setup()})();
})();
