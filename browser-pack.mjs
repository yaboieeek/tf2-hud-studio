// Browser-local TF2 import. Reads only selected stock files and never sends them over a network.
import {openBrowserTf2} from './browser-vpk.mjs';
import {buildBrowserDatabase} from './browser-pack-db.mjs';
import {extractBrowserPreview,readTexture,encodePng} from './browser-pack-preview.mjs';
import {buildBrowserLocalization} from './browser-pack-localization.mjs';
import {licensedAssets} from './licensed-pack-assets.mjs';
const check=signal=>{if(signal?.aborted)throw new DOMException('Import cancelled.','AbortError')};
export async function buildBrowserPack(source,{signal,onProgress=()=>{}}={}){
 const report=message=>{
  check(signal);
  if(typeof message==='string')onProgress(message);
  else if(message&&typeof message==='object'){const label=message.message||message.phase||message.stage||'Reading TF2';onProgress(label+(Number.isFinite(message.done)&&Number.isFinite(message.total)?' '+message.done+'/'+message.total:'')+(message.file?' — '+message.file:''),message.done,message.total)}
 };
 report('Opening your selected TF2 folder (read only)...');
 const folder=await openBrowserTf2(source,{signal});check(signal);
 if(folder.tfOnly)throw Error('Select the full Team Fortress 2 installation folder containing tf, hl2 and platform, not the tf subfolder.');
 report('1/3 Reading native HUD resources...');
 const database=await buildBrowserDatabase(folder,{signal,onProgress:report,progress:report,readTexture,encodePng});
 check(signal);database.fa=licensedAssets.fa;database.license=licensedAssets.license;
 database.fixed['resource/fonts/barlowcondensed-semibold.ttf']=licensedAssets.barlow;
 report('2/3 Reading local preview textures, fonts and stock item samples...');
 const preview=await extractBrowserPreview(folder,{signal,onProgress:report,progress:report});check(signal);delete preview.warnings;
 report('3/3 Reading local language resources...');
 const localization=await buildBrowserLocalization(folder,{signal,onProgress:report});check(signal);
 report('Preparing local pack...');
 return {format:'tf2-hud-studio-local-assets-v1',database,preview,localization};
}
