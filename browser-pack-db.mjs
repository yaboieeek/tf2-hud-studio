// Build only local stock HUD data from a browser-selected TF2 directory.
import {openBrowserVpk,decodeStockText,bytesBase64 as b64} from './browser-vpk.mjs';
import {parseKv,findBlock} from './pack-kv.mjs';
const names=['','Scout','Sniper','Soldier','Demoman','Medic','Heavy','Pyro','Spy','Engineer'];
const required=['resource/clientscheme.res','resource/chatscheme.res','resource/gamemenu.res','resource/ui/mainmenuoverride.res','resource/ui/matchmakingdashboard.res','resource/ui/charinfopanel.res','resource/ui/charinfoloadoutsubpanel.res','resource/ui/classloadoutpanel.res','resource/ui/loadoutpresetpanel.res','resource/ui/itemselectionpanel.res','resource/ui/scoreboard.res','scripts/hudlayout.res','scripts/hudanimations_manifest.txt','scripts/hudanimations_tf.txt','scripts/mod_textures.txt'];
const scriptFiles=new Set(['scripts/hudlayout.res','scripts/hudanimations_manifest.txt','scripts/hudanimations_tf.txt','scripts/hudanimations.txt','scripts/chapterbackgrounds.txt','scripts/mod_textures.txt']);
function cardBlock(name,props,children=''){
 return '\n\t"'+name+'"\n\t{\n'+Object.entries(props).map(([k,v])=>'\t\t"'+k+'"\t"'+v+'"').join('\n')+children+'\n\t}\n'
}
function cards(){
 // Original authored stage camera transforms; references the local game's
 // class models and weapon models, not copied mesh/model assets.
 const transforms=[[847,36,-31,194],[860,-37,-31,166],[840,67,-35,207],[840,-67,-35,153],[767,0,-35,190]];
 const shadows=Array.from({length:5},(_,i)=>cardBlock('FootShadow'+i,{ControlName:'Panel',fieldName:'FootShadow'+i,xpos:0,ypos:0,wide:0,tall:0,visible:0,enabled:0,mouseinputenabled:0}));
 return [...shadows,...transforms.map(([ox,oy,oz,yaw],i)=>{const id='Class'+i+'3D';return cardBlock(id,{ControlName:'CModelPanel',fieldName:id,xpos:0,ypos:0,zpos:-155+i,wide:'f0',tall:480,visible:1,enabled:1,fov:24,mouseinputenabled:0},cardBlock('model',{modelname:'models/player/scout.mdl',skin:0,angles_x:0,angles_y:yaw,angles_z:0,origin_x:ox,origin_y:oy,origin_z:oz,spotlight:1},cardBlock('animation',{name:'idle',sequence:'competitive_winnerstate_idle',default:1})+cardBlock('attached_model',{modelname:'models/weapons/c_models/c_scattergun.mdl',skin:0})))})]
}
function addStudioFont(s){
 const fonts=findBlock(parseKv(s),'Fonts');if(!fonts)throw Error('Stock ClientScheme missing Fonts.');
 let out=s;
 if(!findBlock(fonts,'HudFont_body')){
  const alias='\n\t\t"HudFont_body"\n\t\t{\n\t\t\t"1" { "name" "TF2 Secondary" "tall" "14" "weight" "600" "antialias" "1" }\n\t\t}\n';
  out=s.replace(/(^\s*"?Fonts"?\s*\{)/m,'$1'+alias);if(out===s||!findBlock(parseKv(out),'HudFont_body'))throw Error('Cannot add Studio font alias')
 }
 // Licensed Barlow is packaged by the generator; register its actual native font file.
 if(!/resource\/fonts\/barlowcondensed-semibold\.ttf/i.test(out)){
  const list=findBlock(parseKv(out),'CustomFontFiles');if(!list)throw Error('Stock ClientScheme missing CustomFontFiles.');
  const id=1+Math.max(0,...list.entries.map(e=>Number(e.name||e.key)||0));
  const entry='\n\t\t"'+id+'" { "font" "resource/fonts/barlowcondensed-semibold.ttf" "name" "Barlow Condensed" }\n';
  const next=out.replace(/(^\s*"?CustomFontFiles"?\s*\{)/m,'$1'+entry);if(next===out)throw Error('Cannot register licensed Barlow font');out=next;
 }
 parseKv(out);return out
}
function customManifest(s){if(/scripts\/hudanimations_custom\.txt/i.test(s))return s;const out=s.replace(/}\s*$/,'\t"file" "scripts/hudanimations_custom.txt"\n}\n');parseKv(out);return out}
function cancelled(signal){if(signal?.aborted)throw signal.reason||new DOMException('Import cancelled','AbortError')}
function neutralBackdrop(width=1280,height=720,shade=36){const c=document.createElement('canvas');c.width=width;c.height=height;const x=c.getContext('2d'),g=x.createRadialGradient(width/2,height/2,0,width/2,height/2,width*.7);g.addColorStop(0,'rgb('+(shade+17)+','+(shade+15)+','+(shade+12)+')');g.addColorStop(1,'rgb('+shade+','+(shade-2)+','+(shade-5)+')');x.fillStyle=g;x.fillRect(0,0,width,height);return c.toDataURL('image/png').split(',')[1]}
async function portrait(stock,name,readTexture,encodePng){const {width:w,height:h,data}=await readTexture(stock,'vgui/class_portraits/'+name.toLowerCase());let left=w,right=-1,top=h,bottom=-1;for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(data[(y*w+x)*4+3]>35){left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y)}if(right<left)throw Error('Empty class portrait');const height=380,width=Math.max(1,Math.round(height*(right-left+1)/(bottom-top+1))),out=new Uint8ClampedArray(width*height*4);for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=4*((top+Math.floor(y*(bottom-top+1)/height))*w+left+Math.floor(x*(right-left+1)/width));out.set(data.subarray(i,i+4),(y*width+x)*4)}return encodePng({width,height,data:out})}
export async function buildBrowserDatabase(folder,{signal,onProgress=()=>{},readTexture,encodePng}={}){
 const files=Object.create(null),fixed=Object.create(null),bad=[];const layers=[['platform','platform_misc_dir.vpk'],['hl2','hl2_misc_dir.vpk'],['tf','tf2_misc_dir.vpk']];
 for(const [sub,vpkName] of layers){cancelled(signal);const key=sub+'/'+vpkName;if(!await folder.get(key))continue;const vpk=await openBrowserVpk(folder,key,{signal});try{const entries=vpk.list().filter(k=>/^resource\/.+\.res$/.test(k)||scriptFiles.has(k));let i=0;for(const entry of entries){cancelled(signal);files[entry]=decodeStockText(await vpk.read(entry));if(++i%50===0)onProgress({stage:'resources',message:'Reading '+sub+' stock resources',done:i,total:entries.length})}}finally{vpk.close()}}
 for(const key of required)if(!files[key])for(const sub of ['tf','hl2','platform']){cancelled(signal);const f=await folder.get(sub+'/'+key);if(f){files[key]=decodeStockText(new Uint8Array(await f.arrayBuffer()));break}}
 const missing=required.filter(k=>!files[k]);if(missing.length)throw Error('Missing stock resources: '+missing.join(', ')+'. Select the full Team Fortress 2 installation folder.');
 files['resource/clientscheme.res']=addStudioFont(files['resource/clientscheme.res']);files['scripts/hudanimations_custom.txt']='// HUD Studio: add custom animation events here.\n';fixed['info.vdf']=b64('"HUD Studio"\n{\n "ui_version" "3"\n}\n');fixed['scripts/hudanimations_manifest.txt']=b64(customManifest(files['scripts/hudanimations_manifest.txt']));
 for(const [key,src] of Object.entries(files)){cancelled(signal);try{parseKv(src)}catch{bad.push(key)}}if(required.some(k=>k.endsWith('.res')&&bad.includes(k)))throw Error('A required stock resource could not be parsed: '+required.filter(k=>k.endsWith('.res')&&bad.includes(k)).join(', '));
 const pics=[''],stock=await openBrowserVpk(folder,'tf/tf2_textures_dir.vpk',{signal}),stage=neutralBackdrop(),game=neutralBackdrop(1280,720,47);
 try{for(const name of names.slice(1)){cancelled(signal);try{if(!readTexture||!encodePng)throw Error('Stock portrait decoder unavailable');pics.push(await portrait(stock,name,readTexture,encodePng))}catch(e){cancelled(signal);pics.push(neutralBackdrop(380,380,54))}onProgress({stage:'portraits',message:'Reading stock class portraits',done:pics.length-1,total:9})}}finally{stock.close()}
 return {files,fixed,names:[...names],pics,cards:cards(),bad,stage,game,license:'',fa:{}}
}
export {buildBrowserDatabase as buildBrowserPackDatabase};
