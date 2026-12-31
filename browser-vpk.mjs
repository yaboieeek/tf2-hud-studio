// Local stock archive reader for browser import; only index and requested ranges are read.
const utf8=new TextDecoder('utf-8'),utf16=new TextDecoder('utf-16le');
export const decodeStockText=b=>((b[0]===255&&b[1]===254||b[1]===0)?utf16:utf8).decode(b).replaceAll('\r','');
export function bytesBase64(b){if(typeof b==='string')b=new TextEncoder().encode(b);let s='';for(let i=0;i<b.length;i+=0x8000)s+=String.fromCharCode(...b.subarray(i,i+0x8000));return btoa(s)}
const cleanPath=p=>{const key=String(p).replaceAll('\\','/').replace(/^\/+/, '').toLowerCase();if(!key||key.split('/').some(v=>!v||v==='.'||v==='..'))throw Error('Invalid asset path '+p);return key};
const aborted=s=>{if(s?.aborted)throw s.reason||new DOMException('Import cancelled','AbortError')};
async function readRange(file,start,length,signal){aborted(signal);if(!Number.isSafeInteger(start)||!Number.isSafeInteger(length)||start<0||length<0||start+length>file.size)throw Error('Stock VPK range exceeds archive');const b=new Uint8Array(await file.slice(start,start+length).arrayBuffer());aborted(signal);if(b.length!==length)throw Error('Short read in stock VPK archive');return b}
export async function openBrowserVpk(folder,relativeVpkPath,{signal}={}){
 const key=cleanPath(relativeVpkPath),file=await folder.get(key);if(!file)throw Error('Missing stock VPK '+key);
 const header=await readRange(file,0,Math.min(file.size,28),signal),hv=new DataView(header.buffer);if(header.length<12||hv.getUint32(0,true)!==0x55aa1234)throw Error('Invalid stock VPK '+key);
 const version=hv.getUint32(4,true),treeSize=hv.getUint32(8,true);if(version!==1&&version!==2)throw Error('Unsupported VPK version '+version);const headerSize=version===1?12:28;
 if(header.length<headerSize||treeSize>128*1024*1024||headerSize+treeSize>file.size)throw Error('Invalid VPK tree size '+key);
 const dataStart=headerSize+treeSize,tree=await readRange(file,headerSize,treeSize,signal),view=new DataView(tree.buffer),entries=new Map(),archives=new Map();let pos=0,ended=false;
 function cstr(){let end=pos;while(end<tree.length&&tree[end]!==0)end++;if(end>=tree.length)throw Error('Unterminated VPK string');const s=utf8.decode(tree.subarray(pos,end));pos=end+1;return s}
 while(pos<tree.length){const ext=cstr();if(!ext){ended=true;break}while(true){const dir=cstr();if(!dir)break;while(true){const name=cstr();if(!name)break;if(pos+18>tree.length)throw Error('Truncated VPK entry');const preloadSize=view.getUint16(pos+4,true),index=view.getUint16(pos+6,true),offset=view.getUint32(pos+8,true),length=view.getUint32(pos+12,true);if(view.getUint16(pos+16,true)!==0xffff)throw Error('Bad stock VPK entry terminator');pos+=18;if(pos+preloadSize>tree.length)throw Error('Truncated VPK preload');const preload=tree.subarray(pos,pos+preloadSize);pos+=preloadSize;const entry=cleanPath((dir===' '?'':dir+'/')+name+(ext===' '?'':'.'+ext));entries.set(entry,{index,offset,length,preload})}}}
 if(!ended)throw Error('Unterminated VPK tree');
 const archiveBase=key.replace(/_dir\.vpk$/i,'').replace(/\.vpk$/i,'');
 async function archive(index){if(!archives.has(index)){archives.set(index,Promise.resolve(folder.get(archiveBase+'_'+String(index).padStart(3,'0')+'.vpk')))}const a=await archives.get(index);if(!a)throw Error('Missing split archive '+archiveBase+'_'+String(index).padStart(3,'0')+'.vpk');return a}
 return {list:()=>[...entries.keys()],has:entry=>entries.has(cleanPath(entry)),async read(entry){aborted(signal);const e=entries.get(cleanPath(entry));if(!e)throw Error('Missing stock asset '+entry);if(e.length>128*1024*1024)throw Error('Stock asset too large '+entry);if(!e.length)return e.preload.slice();const a=e.index===0x7fff?file:await archive(e.index),offset=e.index===0x7fff?dataStart+e.offset:e.offset;const data=await readRange(a,offset,e.length,signal);if(!e.preload.length)return data;const out=new Uint8Array(e.preload.length+data.length);out.set(e.preload);out.set(data,e.preload.length);return out},close(){archives.clear()}}
}
// A directory handle opens only requested stock files. FileList fallback reads
// metadata paths only (no contents) and supports selecting the TF subfolder.
export async function openBrowserTf2(source,{signal}={}){
 aborted(signal);if(!source)throw Error('Choose the Team Fortress 2 installation folder.');
 let get,tfOnly=false;
 if(typeof source.getFileHandle==='function'){
  const handles=new Map();const fetch=async p=>{aborted(signal);p=cleanPath(p);const segments=p.split('/');let dir=source;try{for(const segment of segments.slice(0,-1)){aborted(signal);dir=await dir.getDirectoryHandle(segment)}const f=await (await dir.getFileHandle(segments.at(-1))).getFile();aborted(signal);return f}catch(e){aborted(signal);if(e.name==='NotFoundError'||e.name==='TypeMismatchError')return null;throw e}};
  tfOnly=Boolean(await fetch('tf2_misc_dir.vpk'));get=async path=>{let p=cleanPath(path);if(tfOnly){if(!p.startsWith('tf/'))return null;p=p.slice(3)}if(!handles.has(p))handles.set(p,fetch(p));return handles.get(p)};
 }else{
  const items=Array.from(source),map=new Map();const keys=items.map(f=>[String(f.webkitRelativePath||f.relativePath||f.name).replaceAll('\\','/').toLowerCase(),f]);
  const rootSiblings=keys.some(([p])=>p.startsWith('hl2/'))&&keys.some(([p])=>p.startsWith('platform/'));
  const selected=keys.find(([p])=>p.endsWith('/tf/tf2_misc_dir.vpk'))||(rootSiblings&&keys.find(([p])=>p==='tf/tf2_misc_dir.vpk'));
  const tfSelected=keys.find(([p])=>p.endsWith('/tf2_misc_dir.vpk')||p==='tf2_misc_dir.vpk');
  if(!selected&&!tfSelected)throw Error('The selected files do not contain the stock TF2 VPKs. Select the full Team Fortress 2 folder.');
  const rootPrefix=selected?selected[0].slice(0,-'tf/tf2_misc_dir.vpk'.length):tfSelected[0].slice(0,-'tf2_misc_dir.vpk'.length);tfOnly=!selected;
  for(const [p,f] of keys)if(p.startsWith(rootPrefix)){const relative=(tfOnly?'tf/':'')+p.slice(rootPrefix.length);map.set(cleanPath(relative),f)}
  get=async p=>{aborted(signal);return map.get(cleanPath(p))||null};
 }
 if(!await get('tf/tf2_misc_dir.vpk')||!await get('tf/tf2_textures_dir.vpk'))throw Error('Select the Team Fortress 2 folder containing tf/tf2_misc_dir.vpk and tf/tf2_textures_dir.vpk.');
 return {get,tfOnly,openVpk:(p,opts={})=>openBrowserVpk({get},p,{signal,...opts})};
}
