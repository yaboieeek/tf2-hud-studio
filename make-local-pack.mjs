// Convert a compatible local portable HUD-Studio.html into a private, no-map browser asset pack.
// Only read the file you explicitly name. No network use, no game modification.
import fs from 'node:fs';
import path from 'node:path';
import {gzipSync,gunzipSync,deflateSync} from 'node:zlib';
const [source,output='HUD-Studio-Local-Assets.hudpack']=process.argv.slice(2);
if(!source){console.error('Usage: node make-local-pack.mjs path/to/HUD-Studio.html [output.hudpack]');process.exit(1)}
const html=fs.readFileSync(source,'utf8').replaceAll('\r\n','\n');
const data=html.match(/<script\b[^>]*\bid="data"[^>]*>([\s\S]*?)<\/script>/i)?.[1];
if(!data)throw Error('This is not a compatible portable HUD-Studio.html.');
const database=JSON.parse(gunzipSync(Buffer.from(data.trim(),'base64')));
function readConstant(name,next){
 const marker='const '+name+'=',start=html.indexOf(marker);
 if(start<0)throw Error('Missing compatible embedded '+name+' data.');
 const begin=start+marker.length,end=html.indexOf(';\nconst '+next,begin);
 if(end<0)throw Error('Unrecognized portable editor version: '+name);
 return JSON.parse(html.slice(begin,end));
}
const preview=readConstant('preview','iconFile'),localization=readConstant('localizationSources','localizationCache');
// Public-hosted editions do not include or launch the locally built showcase map.
const permittedFixed=p=>['info.vdf','scripts/hudanimations_manifest.txt','resource/fonts/barlowcondensed-semibold.ttf'].includes(p)||/^materials\/vgui\/(?:cs2_|five_)[a-z0-9_]+\.(?:vmt|vtf)$/i.test(p);
database.fixed=Object.fromEntries(Object.entries(database.fixed).filter(([f])=>permittedFixed(f)));
// Original neutral preview (not a screenshot, texture extraction, or copied scene).
const crcTable=Array.from({length:256},(_,i)=>{let x=i;for(let j=0;j<8;j++)x=x&1?0xedb88320^(x>>>1):x>>>1;return x>>>0});
function crc(b){let x=0xffffffff;for(const c of b)x=crcTable[(x^c)&255]^(x>>>8);return (x^0xffffffff)>>>0}
function chunk(type,payload){
 const t=Buffer.from(type),out=Buffer.alloc(payload.length+12);
 out.writeUInt32BE(payload.length,0);t.copy(out,4);payload.copy(out,8);out.writeUInt32BE(crc(Buffer.concat([t,payload])),payload.length+8);return out;
}
function neutralPng(){
 const w=640,h=360,header=Buffer.alloc(13),raw=Buffer.alloc(h*(1+w*3));
 header.writeUInt32BE(w,0);header.writeUInt32BE(h,4);header[8]=8;header[9]=2;
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const i=y*(1+w*3)+1+x*3,rad=Math.max(0,1-Math.hypot((x-w/2)/w,(y-h/2)/h)*1.5);
  raw[i]=Math.round(22+25*rad);raw[i+1]=Math.round(24+26*rad);raw[i+2]=Math.round(29+31*rad);
 }
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]).toString('base64');
}
database.stage=database.game=neutralPng();
const pack={format:'tf2-hud-studio-local-assets-v1',database,preview,localization};
fs.writeFileSync(output,gzipSync(JSON.stringify(pack),{level:6}),{flag:'wx'});
console.log('PRIVATE LOCAL PACK:',path.resolve(output),fs.statSync(output).size,'bytes. Keep it out of public repositories.');
