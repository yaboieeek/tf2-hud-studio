// Local-only, explicit custom HUD import. Never runs CFG/scripts or modifies the game.
import {openBrowserVpk,decodeStockText,bytesBase64} from './browser-vpk.mjs';
import {readTexture,encodePng} from './browser-pack-preview.mjs';
import {parseKv,serializeKv,findBlock,childBlocks,getPair} from './pack-kv.mjs';
const candidates=new Map(),marker=/^resource\/(?:clientscheme\.res|gamemenu\.res|ui\/(?:mainmenuoverride|hudplayerhealth|hudammoweapons|scoreboard|classloadoutpanel|matchmakingdashboard)\.res)$/i;
const script=/^scripts\/(?:hudlayout\.res|hudanimations[^/]*\.txt|mod_textures\.txt|chapterbackgrounds\.txt)$/i;
const resource=/^resource\/(?:.+\.(?:res|vdf)|[^/]+_[a-z]+\.txt)$/i;
const font=/^resource\/(?:fonts\/)?[^/]+\.(?:ttf|otf)$/i;
const material=/^materials\/(?:.+)\.(?:vmt|vtf)$/i;
const hudMaterial=/^materials\/(?:hud|vgui)\/.+\.(?:vmt|vtf)$/i;
const limits={file:24*1024*1024,total:45*1024*1024,files:3500,preview:240};
function abort(s){if(s?.aborted)throw s.reason||new DOMException('Import cancelled','AbortError')}
function pathKey(p){const x=String(p).replaceAll('\\','/').replace(/^\/+/, '').toLowerCase();return x&&x.split('/').every(v=>v&&v!=='.'&&v!=='..'&&v!=='__proto__'&&v!=='constructor'&&v!=='prototype')?x:null}
function relative(from,to){const target=String(to).replaceAll('\\','/');if(/^(?:[a-z]:|\/)/i.test(target))return null;const p=from.split('/').slice(0,-1);for(const n of target.split('/')){if(!n||n==='.')continue;if(n==='..'){if(!p.length)return null;p.pop()}else p.push(n)}return pathKey(p.join('/'))}
function textFile(file,signal){abort(signal);if(!file||file.size>limits.file)throw Error('Missing or too-large HUD asset');return file.arrayBuffer().then(a=>{abort(signal);return new Uint8Array(a)})}
async function dirFile(dir,path){const names=path.split('/');try{let d=dir;for(const n of names.slice(0,-1))d=await d.getDirectoryHandle(n);return await (await d.getFileHandle(names.at(-1))).getFile()}catch(e){if(e.name==='NotFoundError'||e.name==='TypeMismatchError')return null;throw e}}
async function listDir(dir,{signal,prefix='',out=[]}={}){for await(const entry of dir.values()){abort(signal);const key=pathKey(prefix+entry.name);if(!key)continue;if(entry.kind==='directory'){if(!prefix&&!['resource','materials','scripts'].includes(key))continue;if(/^scripts\/(?:vscripts|items)\//i.test(key+'/'))continue;await listDir(entry,{signal,prefix:key+'/',out})}else if(resource.test(key)||script.test(key)||font.test(key)||material.test(key)||key==='info.vdf')out.push([key,entry]);if(out.length>limits.files)throw Error('Selected HUD has too many supported files.')}return out}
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
   if(/tf2_(?:misc|textures)_dir\.vpk$/i.test(p))continue;const direct=p.match(/^([^/]+)\/(resource|materials|scripts)\/(.+)$/i);if(direct){if(!groups.has(direct[1]))groups.set(direct[1],new Map());const k=pathKey(direct[2]+'/'+direct[3]);if(k)groups.get(direct[1]).set(k,f)}else if(!p.includes('/')&&/\.vpk$/i.test(p))vpks.set(p.toLowerCase(),f)
  }
  for(const [label,map] of groups)if([...map.keys()].some(p=>marker.test(p)))result.push(register(label,'folder',{async open(){return listAccess(map)}}));
  for(const key of vpks.keys())if(!/_\d{3}\.vpk$/i.test(key)){const c=await vpkCandidate(vpks.get(key).name,vpks,key,signal);if(c)result.push(c)}
 }
 return result.sort((a,b)=>a.label.localeCompare(b.label));
}
function textureRef(value,key){const x=String(value||'').trim().replaceAll('\\','/').replace(/^(?:\.\.\/)+/,'').replace(/^materials\//i,'').replace(/\.(?:vmt|vtf)$/i,'');if(!x||/[\s$%{}"<>:]/.test(x))return [];const p=pathKey(x);if(!p)return [];return [p,'vgui/'+p,'hud/'+p].filter((v,i,a)=>a.indexOf(v)===i)}
function refs(src){const out=new Set();for(const m of src.matchAll(/"?(?:image|activeimage|inactiveimage|defaultimage|armedimage|selectedimage|imagepath|icon|texture|material|\$basetexture|\$detail|\$bumpmap|\$envmapmask)"?\s+"([^"\r\n]+)"/gi))for(const p of textureRef(m[1]))out.add(p);return [...out]}
// Keep raw native source when no edit occurs; only preview resolves #base.
function mergeBase(dst,base){for(const e of base.entries||[]){if(e.type==='base')continue;const key=String(e.name??e.key??'').toLowerCase(),condition=e.condition??null;const found=dst.entries.find(x=>x.type===e.type&&String(x.name??x.key??'').toLowerCase()===key&&(x.condition??null)===condition);if(!found)dst.entries.push(structuredClone(e));else if(e.type==='block')mergeBase(found,e)}}
export function resolveHudBases(files,customResources,warn=()=>{}){const originals={},cache=new Map();function resolve(path,seen=new Set()){if(cache.has(path))return cache.get(path);if(seen.has(path))throw Error('Cyclic #base '+path);const src=files[path];if(typeof src!=='string')throw Error('Missing #base '+path);const normalized=src.replace(/^\s*#base\s+"([^"\r\n]+)"/gmi,(m,p)=>m.replace(p,p.replaceAll('\\','/'))).replace(/("?(?:image|activeimage|inactiveimage|defaultimage|armedimage|selectedimage|imagepath|icon|texture|material|font)"?\s+")([^"\r\n]+)(")/gi,(m,a,p,c)=>a+p.replaceAll('\\','/')+c);const tree=parseKv(normalized);const bases=tree.entries.filter(e=>e.type==='base');if(!bases.length)return {tree,text:src};const next=new Set([...seen,path]);for(const e of bases){const target=relative(path,e.path),absolute=pathKey(e.path);const basePath=target&&Object.hasOwn(files,target)?target:absolute&&Object.hasOwn(files,absolute)?absolute:null;if(!basePath)throw Error('Missing #base '+e.path);const result=resolve(basePath,next),a=tree.entries.filter(x=>x.type==='block'),b=result.tree.entries.filter(x=>x.type==='block');if(a.length===1&&b.length===1)mergeBase(a[0],b[0]);else mergeBase(tree,result.tree)}tree.entries=tree.entries.filter(e=>e.type!=='base');const r={tree,text:serializeKv(tree)};cache.set(path,r);return r}for(const path of customResources){const src=files[path];if(typeof src!=='string'||!/^\s*#base\s+/mi.test(src))continue;try{const r=resolve(path);if(r.text!==src){originals[path]=src;files[path]=r.text}}catch(e){warn(path+': '+e.message)}}return originals}
function family(data){try{const d=new DataView(data.buffer,data.byteOffset,data.byteLength),n=i=>d.getUint16(i),u=i=>d.getUint32(i);for(let i=0;i<n(4);i++){const t=12+16*i;if(u(t)!==0x6e616d65)continue;const s=u(t+8),offset=s+n(s+4);for(let j=0;j<n(s+2);j++){const r=s+6+j*12;if(![0,3].includes(n(r))||n(r+6)!==1)continue;const a=offset+n(r+10),str=new TextDecoder('utf-16be').decode(data.subarray(a,a+n(r+8))).trim();if(str&&str.length<128)return str}}}catch{}return null}
export async function overlayBrowserHud(folder,db,preview,localization,selection,{signal,onProgress=()=>{}}={}){
 abort(signal);const candidate=typeof selection==='string'?candidates.get(selection):selection;if(!candidate?.access)throw Error('Choose a listed local HUD before importing.');const source=await candidate.access.open(),paths=await source.list(),available=new Set(paths.map(pathKey).filter(Boolean));
 const out={...db,files:{...db.files},fixed:{...db.fixed},bad:[...db.bad],customAssets:Object.create(null),customResources:[],customOriginalResources:Object.create(null),customLocales:[]},art={...preview,images:{...preview.images},fonts:{...preview.fonts},labels:{...preview.labels}},lang={...localization},selected=new Map(),texts=new Map(),warnings=[];
 const queued=new Set(paths.filter(p=>resource.test(p)||script.test(p)||font.test(p)||hudMaterial.test(p)||p==='info.vdf').map(pathKey).filter(Boolean));let bytes=0,done=0;
 function queue(p){if(p&&available.has(p)&&(resource.test(p)||script.test(p)||font.test(p)||material.test(p)))queued.add(p)}
 try{
  for(const p of queued){abort(signal);if(queued.size>limits.files)throw Error('Selected HUD exceeds supported file count.');let data;try{data=await source.read(p,signal);if(data.length>limits.file)throw Error('File exceeds HUD import limit');bytes+=data.length;if(bytes>limits.total)throw Error('Selected HUD exceeds 45 MiB import limit');selected.set(p,data)}catch(e){abort(signal);if(/limit|exceeds/i.test(e.message))throw e;warnings.push(p+': '+e.message);continue}
   if(resource.test(p)||script.test(p)||/\.vmt$/i.test(p)){const src=decodeStockText(data);texts.set(p,src);
    for(const m of src.matchAll(/^\s*#(?:base|include)\s+"?([^"\r\n]+?)"?\s*$/gmi)){const target=m[1].trim();queue(relative(p,target));queue(pathKey(target))}
    for(const name of refs(src)){queue('materials/'+name+'.vmt');queue('materials/'+name+'.vtf')}
   }
   if(++done%15===0)onProgress({stage:'custom HUD',message:'Reading selected HUD assets',done,total:queued.size});
  }
  for(const [p,data] of selected){abort(signal);if(resource.test(p)||script.test(p)){const src=texts.get(p);if(p.endsWith('.txt')&&/^resource\//.test(p)&&/"Tokens"\s*\{/i.test(src)){lang[p]=src;out.customLocales.push(p);out.customAssets[p]=bytesBase64(data);try{for(const e of findBlock(parseKv(src),'Tokens')?.entries||[])if(e.type==='pair'&&/_english\.txt$/i.test(p))art.labels['#'+e.key.toLowerCase()]=e.value}catch{}continue}out.files[p]=src;out.customResources.push(p);out.bad=out.bad.filter(k=>k!==p);try{parseKv(src)}catch{out.bad.push(p)}}else{out.customAssets[p]=bytesBase64(data);if(font.test(p)){const name=family(data);if(name)art.fonts[name]=bytesBase64(data)}}}
  out.customOriginalResources=resolveHudBases(out.files,out.customResources,m=>warnings.push(m));
  const images=new Set([...selected.keys()].filter(p=>material.test(p)).map(p=>p.slice('materials/'.length).replace(/\.(?:vmt|vtf)$/i,'')));
  let count=0,stock=null;const local={async read(p){const d=selected.get(pathKey(p));if(d)return d;if(folder?.get){stock??=await openBrowserVpk(folder,'tf/tf2_textures_dir.vpk',{signal});return stock.read(p)}throw Error('Missing selected HUD texture '+p)}};
  for(const name of images){abort(signal);if(count>=limits.preview){warnings.push('Custom texture preview limit reached; remaining materials preserved in export.');break}try{let actual=name;const src=texts.get('materials/'+name+'.vmt');if(src){const shader=childBlocks(parseKv(src.replaceAll('\\','/')))[0],base=getPair(shader,'$basetexture')||getPair(shader,'$BaseTexture');if(base)actual=pathKey(base)||name}if(!selected.has('materials/'+actual+'.vtf')&&!folder?.get)continue;art.images[name]=encodePng(await readTexture(local,actual));count++}catch(e){warnings.push('Preview '+name+': '+e.message)}}
  stock?.close();if(![...selected.keys()].some(p=>marker.test(p)))throw Error('Selected HUD lacks recognized native HUD resources.');
  return {db:out,preview:art,localization:lang,name:candidate.label,customFiles:[...selected.keys()],stats:{files:selected.size,bytes,previews:count,warnings}};
 }finally{source.close?.()}
}
export const listBrowserHuds=enumerateBrowserHuds;
