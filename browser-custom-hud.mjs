// Local-only, explicit custom HUD import. Never runs CFG/scripts or modifies the game.
import {openBrowserVpk,decodeStockText,bytesBase64} from './browser-vpk.mjs';
import {readTexture,encodePng} from './browser-pack-preview.mjs';
import {parseKv,serializeKv,findBlock,childBlocks,getPair} from './pack-kv.mjs';
const candidates=new Map(),marker=/^resource\/(?:clientscheme\.res|gamemenu\.res|ui\/(?:mainmenuoverride|hudplayerhealth|hudammoweapons|scoreboard|classloadoutpanel|matchmakingdashboard)\.res)$/i;
const script=/^scripts\/(?:hudlayout\.res|hudanimations[^/]*\.txt|mod_textures\.txt|chapterbackgrounds\.txt)$/i;
const dependencyRoot=/^(?:_budhud|_tf2hud|_stream_?|#customization|#customizations|customizations|\^customizations|_extras|#users|#dev)$/i;
const dependency=/^(?:_budhud|_tf2hud|_stream_?|#customization|#customizations|customizations|\^customizations|_extras|#users|#dev)\/.+\.(?:res|vdf|txt)$/i;
const allowedDependency=p=>dependency.test(p)&&(/\.(?:res|vdf)$/i.test(p)||/(?:^|\/)(?:hudanimations[a-z0-9_]*|mod_textures|chapterbackgrounds)\.txt$/i.test(p))&&!p.split('/').some(v=>['cfg','vscripts','maps','sound','items'].includes(v));
const resource=/^resource\/(?:.+\.(?:res|vdf)|[^/]+_[a-z]+\.txt)$/i;
const font=/^resource\/(?:fonts\/)?[^/]+\.(?:ttf|otf)$/i;
const material=/^materials\/(?:.+)\.(?:vmt|vtf)$/i;
const hudMaterial=/^materials\/(?:hud|vgui)\/.+\.(?:vmt|vtf)$/i;
const limits={file:24*1024*1024,total:45*1024*1024,files:3500,preview:240};
function abort(s){if(s?.aborted)throw s.reason||new DOMException('Import cancelled','AbortError')}
function pathKey(p){const x=String(p).replaceAll('\\','/').toLowerCase();return x&&x.length<=220&&/^[a-z0-9_#^./ -]+$/i.test(x)&&x.split('/').every(v=>v&&v!=='.'&&v!=='..'&&v.trim()===v&&!v.endsWith('.')&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(v)&&v!=='__proto__'&&v!=='constructor'&&v!=='prototype')?x:null}
function relative(from,to){const target=String(to).replaceAll('\\','/');if(/^(?:[a-z]:|\/)/i.test(target))return null;const p=from.split('/').slice(0,-1);for(const n of target.split('/')){if(!n||n==='.')continue;if(n==='..'){if(!p.length)return null;p.pop()}else p.push(n)}return pathKey(p.join('/'))}
function textFile(file,signal){abort(signal);if(!file||file.size>limits.file)throw Error('Missing or too-large HUD asset');return file.arrayBuffer().then(a=>{abort(signal);return new Uint8Array(a)})}
async function dirFile(dir,path){const names=path.split('/');try{let d=dir;for(const n of names.slice(0,-1))d=await d.getDirectoryHandle(n);return await (await d.getFileHandle(names.at(-1))).getFile()}catch(e){if(e.name==='NotFoundError'||e.name==='TypeMismatchError')return null;throw e}}
async function listDir(dir,{signal,prefix='',out=[]}={}){for await(const entry of dir.values()){abort(signal);const key=pathKey(prefix+entry.name);if(!key)continue;if(entry.kind==='directory'){if(!prefix&&!['resource','materials','scripts'].includes(key)&&!dependencyRoot.test(key))continue;if(/^scripts\/(?:vscripts|items)\//i.test(key+'/'))continue;await listDir(entry,{signal,prefix:key+'/',out})}else if(resource.test(key)||script.test(key)||font.test(key)||material.test(key)||allowedDependency(key)||key==='info.vdf')out.push([key,entry]);if(out.length>limits.files)throw Error('Selected HUD has too many supported files.')}return out}
function register(label,kind,access){const id=kind+':'+label;const entry={id,label,kind};Object.defineProperty(entry,'access',{value:access});candidates.set(id,entry);return entry}
function listAccess(map){return {async list(){return [...map.keys()]},async read(p,s){const e=map.get(pathKey(p));return textFile(e?.getFile?await e.getFile():e,s)},has:p=>map.has(pathKey(p))}}
async function folderCandidate(dir,signal,explicit=false){const marked=explicit||await dirFile(dir,'resource/clientscheme.res')||await dirFile(dir,'resource/ui/mainmenuoverride.res')||await dirFile(dir,'resource/ui/hudplayerhealth.res')||await dirFile(dir,'resource/ui/scoreboard.res');if(!marked)return null;return register(dir.name,'folder',{async open(){return listAccess(new Map(await listDir(dir,{signal})))}})}
async function vpkCandidate(name,files,path,signal){let v;try{v=await openBrowserVpk({get:async p=>files.get(p)?.getFile?await files.get(p).getFile():files.get(p)||null},path,{signal});if(!v.list().some(p=>marker.test(p)))return null;return register(name,'vpk',{async open(){return openBrowserVpk({get:async p=>files.get(p)?.getFile?await files.get(p).getFile():files.get(p)||null},path,{signal})}})}catch(e){abort(signal);return null}finally{v?.close()}}
export async function enumerateBrowserHuds(source,{signal}={}){
 candidates.clear();abort(signal);const result=[];
 if(!source)return result;
 if(source.kind==='directory'||typeof source.getFileHandle==='function'){
  let custom=source;try{const tf=await source.getDirectoryHandle('tf');custom=await tf.getDirectoryHandle('custom')}catch(e){abort(signal);try{custom=await source.getDirectoryHandle('custom')}catch{}}
  if(await dirFile(custom,'resource/clientscheme.res')||await dirFile(custom,'resource/ui/mainmenuoverride.res')||await dirFile(custom,'resource/ui/hudplayerhealth.res')){const c=await folderCandidate(custom,signal,true);if(c)result.push(c);return result}
  if(custom===source&&!/^custom$/i.test(source.name||''))return result;
  const files=new Map();for await(const entry of custom.values()){abort(signal);if(entry.kind==='file'&&/\.vpk$/i.test(entry.name))files.set(entry.name.toLowerCase(),entry);else if(entry.kind==='directory'){const c=await folderCandidate(entry,signal);if(c)result.push(c)}}
  for(const [key,f] of files)if(!/_\d{3}\.vpk$/i.test(key)){const c=await vpkCandidate(f.name,files,key,signal);if(c)result.push(c)}
 }else{
  const entries=Array.from(source instanceof Blob?[source]:source),groups=new Map(),vpks=new Map();const paths=entries.map(f=>[String(f.webkitRelativePath||f.relativePath||f.name).replaceAll('\\','/'),f]);
  for(const [p,f] of paths){abort(signal);const m=p.match(/(?:^|\/)custom\/([^/]+)(?:\/(.+))?$/i);if(m){if(m[2]){if(!groups.has(m[1]))groups.set(m[1],new Map());const k=pathKey(m[2]);if(k)groups.get(m[1]).set(k,f)}else if(/\.vpk$/i.test(m[1]))vpks.set(m[1].toLowerCase(),f);continue}
   if(/tf2_(?:misc|textures)_dir\.vpk$/i.test(p))continue;const direct=p.match(/^([^/]+)\/(resource|materials|scripts|_budhud|_tf2hud|_stream_?|#customization|#customizations|customizations|\^customizations|_extras|#users|#dev)\/(.+)$/i);if(direct){if(!groups.has(direct[1]))groups.set(direct[1],new Map());const k=pathKey(direct[2]+'/'+direct[3]);if(k)groups.get(direct[1]).set(k,f)}else if(!p.includes('/')&&/\.vpk$/i.test(p))vpks.set(p.toLowerCase(),f)
  }
  for(const [label,map] of groups)if([...map.keys()].some(p=>marker.test(p)))result.push(register(label,'folder',{async open(){return listAccess(map)}}));
  for(const key of vpks.keys())if(!/_\d{3}\.vpk$/i.test(key)){const c=await vpkCandidate(vpks.get(key).name,vpks,key,signal);if(c)result.push(c)}
 }
 return result.sort((a,b)=>a.label.localeCompare(b.label));
}
function textureRef(value,key){const x=String(value||'').trim().replaceAll('\\','/').replace(/^(?:\.\.\/)+/,'').replace(/^materials\//i,'').replace(/\.(?:vmt|vtf)$/i,'');if(!x||/[\s$%{}"<>:]/.test(x))return [];const p=pathKey(x);if(!p)return [];return [p,'vgui/'+p,'hud/'+p].filter((v,i,a)=>a.indexOf(v)===i)}
function refs(src){const out=new Set();for(const m of src.matchAll(/"?(?:image|activeimage|inactiveimage|defaultimage|armedimage|selectedimage|image_default|image_armed|image_selected|imagepath|fg_image|bg_image|teambg_[23](?:_lodef)?|icon|texture|material|\$basetexture|\$detail|\$bumpmap|\$normalmap|\$envmapmask)"?\s+"([^"\r\n]+)"/gi))for(const p of textureRef(m[1]))out.add(p);return [...out]}
// Keep raw native source when no edit occurs; only preview resolves #base.
function mergeBase(dst,base){
 // Native #base is fallback, not an override. A child plain scalar is valid
 // for every platform and masks inherited platform-specific versions of that
 // key. A child conditional scalar masks its matching condition; any missing
 // fallback comes first so the child condition still wins when selected.
 const original=[...dst.entries];
 for(const e of base.entries||[]){
  if(e.type==='base')continue;
  const key=String(e.name??e.key??'').toLowerCase(),condition=e.condition??null;
  const peers=original.filter(x=>x.type===e.type&&String(x.name??x.key??'').toLowerCase()===key);
  const found=dst.entries.find(x=>x.type===e.type&&String(x.name??x.key??'').toLowerCase()===key&&(x.condition??null)===condition);
  if(e.type==='pair'){
   if(found||peers.some(x=>x.condition==null))continue;
   const copy=structuredClone(e);if(peers.length)dst.entries.splice(dst.entries.indexOf(peers[0]),0,copy);else dst.entries.push(copy);
  }else if(!found)dst.entries.push(structuredClone(e));else if(e.type==='block')mergeBase(found,e)
 }
}
export function resolveHudBases(files,customResources,warn=()=>{}){const originals={},cache=new Map();function resolve(path,seen=new Set()){if(cache.has(path))return cache.get(path);if(seen.has(path))throw Error('Cyclic #base '+path);const src=files[path];if(typeof src!=='string')throw Error('Missing #base '+path);const normalized=src.replace(/^\s*#base\s+"([^"\r\n]+)"/gmi,(m,p)=>m.replace(p,p.replaceAll('\\','/'))).replace(/("?(?:image|activeimage|inactiveimage|defaultimage|armedimage|selectedimage|image_default|image_armed|image_selected|imagepath|fg_image|bg_image|teambg_[23](?:_lodef)?|icon|texture|material|font)"?\s+")([^"\r\n]+)(")/gi,(m,a,p,c)=>a+p.replaceAll('\\','/')+c);const tree=parseKv(normalized);const bases=tree.entries.filter(e=>e.type==='base');if(!bases.length)return {tree,text:src};const next=new Set([...seen,path]);for(const e of bases){const target=relative(path,e.path),absolute=pathKey(e.path);const basePath=target&&Object.hasOwn(files,target)?target:absolute&&Object.hasOwn(files,absolute)?absolute:null;if(!basePath){warn(path+': unavailable #base '+e.path);continue}let result;try{result=resolve(basePath,next)}catch(err){warn(path+': '+err.message);continue}const a=tree.entries.filter(x=>x.type==='block'),b=result.tree.entries.filter(x=>x.type==='block');if(a.length===1&&b.length===1)mergeBase(a[0],b[0]);else mergeBase(tree,result.tree)}tree.entries=tree.entries.filter(e=>e.type!=='base');if(!tree.entries.length)throw Error('No available native base resource');const r={tree,text:serializeKv(tree)};cache.set(path,r);return r}for(const path of customResources){const src=files[path];if(typeof src!=='string'||!/^\s*#base\s+/mi.test(src))continue;try{const r=resolve(path);if(r.text!==src){originals[path]=src;files[path]=r.text}}catch(e){warn(path+': '+e.message)}}return originals}
export function refreshCustomHudBases(database,{onWarning=()=>{}}={}){
 if(!database?.customOriginalResources||database.customMergeVersion===3)return database;
 const files={...database.files,...database.customOriginalResources},originals=resolveHudBases(files,database.customResources||[],onWarning);
 return {...database,files,customOriginalResources:{...database.customOriginalResources,...originals},customMergeVersion:3}
}
// Compact derived preview pixels only. Original VTF/material exports stay intact.
export function compactHudPreview(img,max=1024){const {width:w,height:h,data}=img;if(Math.max(w,h)<=max)return img;const ratio=max/Math.max(w,h),width=Math.max(1,Math.round(w*ratio)),height=Math.max(1,Math.round(h*ratio)),out=new Uint8Array(width*height*4);for(let y=0;y<height;y++)for(let x=0;x<width;x++){const sx=Math.min(w-1,Math.floor((x+.5)*w/width)),sy=Math.min(h-1,Math.floor((y+.5)*h/height)),i=(sy*w+sx)*4;out.set(data.subarray(i,i+4),(y*width+x)*4)}return {width,height,data:out}}
// Prioritize actual authored native aliases over duplicate direct VTF names and old stock fallback art.
function orderedHudMaterials(paths,images){
 const names=new Set(paths.filter(p=>material.test(p)).map(p=>p.slice('materials/'.length).replace(/\.(?:vmt|vtf)$/i,''))),available=new Set(paths);
 const priority=name=>available.has('materials/'+name+'.vmt')?(Object.hasOwn(images,name)?0:name.startsWith('hud/')?1:2):3;
 return [...names].sort((a,b)=>priority(a)-priority(b)||a.localeCompare(b))
}
function materialSource(src,name){
 if(!src)return {texture:name};
 const shader=childBlocks(parseKv(src.replaceAll('\\','/')))[0];
 const lookup=k=>shader?.entries.find(e=>e.type==='pair'&&e.key.toLowerCase()===k)?.value;
 if(lookup('$no_draw')==='1')return {hidden:true};
 if(/^refract$/i.test(shader?.name||''))return {unsupported:'Live Refract shader cannot be rendered in a static preview'};
 const base=lookup('$basetexture');
 if(!base)return {unsupported:'Material has no static $baseTexture'};
 const texture=pathKey(base.replace(/^materials\//i,'').replace(/\.vtf$/i,''));
 if(!texture)return {unsupported:'Unsupported material texture reference'};
 return {texture}
}
const transparentMaterial=()=>encodePng({width:1,height:1,data:new Uint8Array(4)});
// Existing local profiles contain the raw selected HUD assets. Rebuild only locally available
// material aliases; a stock base not cached in the profile requires re-import from TF2.
export async function refreshCustomHudMaterials(database,preview,{signal,onWarning=()=>{}}={}){
 const warnings=[],warn=m=>{warnings.push(m);onWarning(m)};
 if(database?.customMaterialVersion===2||!database?.customAssets||!preview?.images)return {changed:false,count:0,warnings};
 const raw=database.customAssets,paths=Object.keys(raw),images=preview.images;
 const from64=x=>Uint8Array.from(atob(x),c=>c.charCodeAt(0)),local={async read(p){const data=raw[pathKey(p)];if(!data)throw Error('Local base texture unavailable; re-import from TF2');return from64(data)}};
 let count=0,growth=0;const maxGrowth=4*1024*1024;
 for(const name of orderedHudMaterials(paths,images)){
  abort(signal);const key='materials/'+name+'.vmt';if(!Object.hasOwn(raw,key))continue;
  if(count>=limits.preview){warn('Cached material preview limit reached; original materials remain intact.');break}
  try{const source=materialSource(decodeStockText(from64(raw[key])),name);let encoded;
   if(source.hidden)encoded=transparentMaterial();else if(source.unsupported){delete images[name];warn('Preview '+name+': '+source.unsupported);continue}
   else if(!Object.hasOwn(raw,'materials/'+source.texture+'.vtf')){warn('Preview '+name+': local base texture unavailable; re-import from TF2');continue}
   else encoded=encodePng(compactHudPreview(await readTexture(local,source.texture)));
   const delta=encoded.length-(images[name]?.length||0);if(growth+Math.max(0,delta)>maxGrowth){warn('Cached material preview growth limit reached; re-import from TF2 for remaining art.');continue}
   if(encoded!==images[name]){images[name]=encoded;growth+=Math.max(0,delta)}count++
  }catch(e){abort(signal);warn('Preview '+name+': '+e.message)}
 }
 database.customMaterialVersion=2;return {changed:true,count,warnings}
}
function family(data){try{const d=new DataView(data.buffer,data.byteOffset,data.byteLength),n=i=>d.getUint16(i),u=i=>d.getUint32(i);for(let i=0;i<n(4);i++){const t=12+16*i;if(u(t)!==0x6e616d65)continue;const s=u(t+8),offset=s+n(s+4);for(let j=0;j<n(s+2);j++){const r=s+6+j*12;if(![0,3].includes(n(r))||n(r+6)!==1)continue;const a=offset+n(r+10),str=new TextDecoder('utf-16be').decode(data.subarray(a,a+n(r+8))).trim();if(str&&str.length<128)return str}}}catch{}return null}
export async function overlayBrowserHud(folder,db,preview,localization,selection,{signal,onProgress=()=>{}}={}){
 abort(signal);const candidate=typeof selection==='string'?candidates.get(selection):selection;if(!candidate?.access)throw Error('Choose a listed local HUD before importing.');const source=await candidate.access.open(),paths=await source.list(),available=new Set(paths.map(pathKey).filter(Boolean));
 const out={...db,files:{...db.files},fixed:{...db.fixed},bad:[...db.bad],customAssets:Object.create(null),customResources:[],customOriginalResources:Object.create(null),customLocales:[],customVariants:[],customMergeVersion:3,customMaterialVersion:2},art={...preview,images:{...preview.images},fonts:{...preview.fonts},labels:{...preview.labels}},lang={...localization},selected=new Map(),texts=new Map(),warnings=[],variantPlans=new Map();
 const queued=new Set(paths.filter(p=>resource.test(p)||script.test(p)||font.test(p)||hudMaterial.test(p)||p==='info.vdf').map(pathKey).filter(Boolean));let bytes=0,done=0;
 function queue(p){if(p&&available.has(p)&&(resource.test(p)||script.test(p)||font.test(p)||material.test(p)||allowedDependency(p)))queued.add(p)}
 function noteVariant(target,wrapper,commented=false){if(!target||!target.endsWith('.res')||!wrapper.endsWith('.res')||target.startsWith('#users/')||wrapper.startsWith('#users/'))return;let source=target;if(!available.has(target)&&target.includes('/_enabled/'))source=target.replace('/_enabled/','/');else if(!commented)return;if(!available.has(source)||!(resource.test(source)||allowedDependency(source))||source===wrapper||!/(?:^|\/)(?:[#^]?customizations?)(?:\/|$)/i.test(source))return;
  const parts=source.split('/'),i=parts.findIndex(p=>/^[#^]?customizations?$/i.test(p)),token=parts[i+1];if(!token)return;const group=parts.slice(0,i+2).join('/');if(!variantPlans.has(group)){if(variantPlans.size>=80)return;const title=token.replace(/\.res$/i,'').replace(/^bh_/i,'').replace(/[_-]+/g,' ').replace(/\b\w/g,c=>c.toUpperCase());let hash=2166136261;for(const c of group)hash=Math.imul(hash^c.charCodeAt(0),16777619);variantPlans.set(group,{id:'variant_'+(hash>>>0).toString(16).padStart(8,'0'),label:title.slice(0,100),targets:[]})}const plan=variantPlans.get(group);if(plan.targets.length>=24||plan.targets.some(x=>x.source===source&&x.wrapper===wrapper&&x.target===target))return;plan.targets.push({source,wrapper,target});queue(source)
 }
 try{
  for(const p of queued){abort(signal);if(queued.size>limits.files)throw Error('Selected HUD exceeds supported file count.');let data;try{data=await source.read(p,signal);if(data.length>limits.file)throw Error('File exceeds HUD import limit');bytes+=data.length;if(bytes>limits.total)throw Error('Selected HUD exceeds 45 MiB import limit');selected.set(p,data)}catch(e){abort(signal);if(/limit|exceeds/i.test(e.message))throw e;warnings.push(p+': '+e.message);continue}
   if(resource.test(p)||script.test(p)||allowedDependency(p)||/\.vmt$/i.test(p)){const src=decodeStockText(data);texts.set(p,src);
    for(const m of src.matchAll(/^\s*#(?:base|include)\s+"?([^"\r\n]+?)"?\s*$/gmi)){const target=m[1].trim(),rel=relative(p,target),absolute=pathKey(target);queue(rel);queue(absolute);noteVariant(rel,p);noteVariant(absolute,p)}
    for(const m of src.matchAll(/^\s*\/\/\s*#base\s+"([^"\r\n]+)"/gmi)){const target=m[1].trim();noteVariant(relative(p,target),p,true);noteVariant(pathKey(target),p,true)}
    if(p.endsWith('hudanimations_manifest.txt')||p.endsWith('notification_manifest.txt'))for(const m of src.matchAll(/"file"\s+"([^"\r\n]+)"/gi)){queue(pathKey(m[1]));queue(relative(p,m[1]))}
    for(const name of refs(src)){queue('materials/'+name+'.vmt');queue('materials/'+name+'.vtf')}
   }
   if(++done%15===0)onProgress({stage:'custom HUD',message:'Reading selected HUD assets',done,total:queued.size});
  }
  for(const [p,data] of selected){abort(signal);if(resource.test(p)||script.test(p)||allowedDependency(p)){const src=texts.get(p);if(p.endsWith('.txt')&&/^resource\//.test(p)&&/"Tokens"\s*\{/i.test(src)){lang[p]=src;out.customLocales.push(p);out.customAssets[p]=bytesBase64(data);try{for(const e of findBlock(parseKv(src),'Tokens')?.entries||[])if(e.type==='pair'&&/_english\.txt$/i.test(p))art.labels['#'+e.key.toLowerCase()]=e.value}catch{}continue}out.files[p]=src;out.customResources.push(p);out.bad=out.bad.filter(k=>k!==p);try{parseKv(src)}catch{out.bad.push(p)}}else{out.customAssets[p]=bytesBase64(data);if(font.test(p)){const name=family(data);if(name)art.fonts[name]=bytesBase64(data)}}}
  out.customVariants=[...variantPlans.values()].map(v=>({...v,targets:v.targets.filter(t=>Object.hasOwn(out.files,t.source)&&Object.hasOwn(out.files,t.wrapper)&&!out.bad.includes(t.source))})).filter(v=>v.targets.length);let optionalBases=0;out.customOriginalResources=resolveHudBases(out.files,out.customResources,m=>{if(/unavailable #base .*?(?:#users|#customization|_stream_?)(?:\/|$)/i.test(m))optionalBases++;else warnings.push(m)});if(optionalBases)warnings.unshift('Skipped '+optionalBases+' absent optional HUD customization #base references; original resource paths retained.');
  const images=orderedHudMaterials([...selected.keys()],art.images);
  let count=0,stock=null;const local={async read(p){const d=selected.get(pathKey(p));if(d)return d;if(folder?.get){stock??=await openBrowserVpk(folder,'tf/tf2_textures_dir.vpk',{signal});return stock.read(p)}throw Error('Missing selected HUD texture '+p)}};
  for(const name of images){abort(signal);if(count>=limits.preview){warnings.push('Custom texture preview limit reached; remaining materials preserved in export.');break}try{
   const src=texts.get('materials/'+name+'.vmt'),source=materialSource(src,name);
   if(source.hidden){art.images[name]=transparentMaterial();count++;continue}
   if(source.unsupported){if(src)delete art.images[name];warnings.push('Preview '+name+': '+source.unsupported);continue}
   if(!selected.has('materials/'+source.texture+'.vtf')&&!folder?.get)continue;
   art.images[name]=encodePng(compactHudPreview(await readTexture(local,source.texture)));count++
  }catch(e){abort(signal);warnings.push('Preview '+name+': '+e.message)}}
  // Existing stock preview cache is copied per profile; large fallback art can be compacted locally too.
  for(const name of Object.keys(art.images)){abort(signal);if(art.images[name].length<=1500000||!folder?.get||!name.includes('/')||selected.has('materials/'+name+'.vmt')||selected.has('materials/'+name+'.vtf'))continue;try{const img=await readTexture(local,name),compact=compactHudPreview(img);if(compact!==img){const encoded=encodePng(compact);if(encoded.length<art.images[name].length)art.images[name]=encoded}}catch(e){abort(signal)}}
  stock?.close();if(![...selected.keys()].some(p=>marker.test(p)))throw Error('Selected HUD lacks recognized native HUD resources.');
  return {db:out,preview:art,localization:lang,name:candidate.label,customFiles:[...selected.keys()],stats:{files:selected.size,bytes,previews:count,warnings}};
 }finally{source.close?.()}
}
export const listBrowserHuds=enumerateBrowserHuds;
