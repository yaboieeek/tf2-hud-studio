// Browser-local stock preview extraction. Selected File handles are read by range only.
import {openBrowserVpk,decodeStockText,bytesBase64} from './browser-vpk.mjs';
import {decodeDXT1,decodeDXT5} from './browser-dxt.mjs';
import {parseKv,findBlock,childBlocks,getPair} from './pack-kv.mjs';

const safeKey=f=>{const key=String(f).replaceAll('\\','/').replace(/^\/+/, '').toLowerCase();if(!key||key.split('/').some(v=>!v||v==='.'||v==='..'))throw Error('Invalid asset path '+f);return key};
function checkSignal(signal){if(signal?.aborted)throw signal.reason||new DOMException('Import cancelled','AbortError')}
export async function readTexture(vpk,key,frame){
 const buf=await vpk.read(safeKey('materials/'+key+'.vtf'));
 if(buf.length<64||buf[0]!==86||buf[1]!==84||buf[2]!==70||buf[3]!==0)throw Error('Invalid VTF '+key);
 const view=new DataView(buf.buffer,buf.byteOffset,buf.byteLength);
 const width=view.getUint16(16,true),height=view.getUint16(18,true),size=width*height;
 if(!width||!height||width>4096||height>4096)throw Error('Unsupported texture dimensions '+key);
 const format=view.getUint32(52,true),blocks=Math.ceil(width/4)*Math.ceil(height/4);
 const length=format===15?blocks*16:format===13||format===20?blocks*8:format===12||format===1||format===0?size*4:format===2||format===3?size*3:0;
 if(!length)throw Error('Unsupported VTF format '+format+' for '+key);
 const flags=view.getUint32(20,true),frames=Math.max(1,view.getUint16(24,true)),first=view.getUint16(26,true),depth=buf.length>=65?Math.max(1,view.getUint16(63,true)):1;
 // A 2D VTF highest-resolution mip stores every frame contiguously at the end;
 // static preview uses its authored first frame rather than the last one.
 const multi=frames>1&&!(flags&0x4000)&&depth===1,chosen=multi?Math.min(frames-1,Math.max(0,Number.isInteger(frame)?frame:first<frames?first:0)):0;
 const offset=multi?buf.length-length*(frames-chosen):buf.length-length;
 if(offset<64||offset+length>buf.length)throw Error('Truncated texture '+key);
 let data;
 if(format===15)data=decodeDXT5(buf,offset,width,height);
 else if(format===13||format===20)data=decodeDXT1(buf,offset,width,height);
 else if(format===2||format===3){const raw=buf.subarray(offset,offset+length);data=new Uint8Array(size*4);for(let i=0,j=0;i<raw.length;i+=3,j+=4){data[j]=raw[i+(format===3?2:0)];data[j+1]=raw[i+1];data[j+2]=raw[i+(format===3?0:2)];data[j+3]=255}}
 else{data=buf.slice(offset,offset+length);if(format===12)for(let i=0;i<data.length;i+=4)[data[i],data[i+2]]=[data[i+2],data[i]];else if(format===1)for(let i=0;i<data.length;i+=4){[data[i],data[i+3]]=[data[i+3],data[i]];[data[i+1],data[i+2]]=[data[i+2],data[i+1]]}}
 return {width,height,data}
}
export function encodePng({width,height,data}){
 if(!width||!height||width>4096||height>4096||data.length!==width*height*4)throw Error('Invalid preview image dimensions.');
 const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
 const ctx=canvas.getContext('2d');if(!ctx)throw Error('Browser canvas unavailable.');
 const img=ctx.createImageData(width,height);img.data.set(data);ctx.putImageData(img,0,0);
 const png=canvas.toDataURL('image/png');canvas.width=canvas.height=0;if(!png.startsWith('data:image/png;base64,'))throw Error('Browser failed to encode preview PNG.');
 return png.slice('data:image/png;base64,'.length)
}
export const decodeBrowserTexture=readTexture,encodeBrowserPng=encodePng;

export async function extractBrowserPreview(folder,{signal,onProgress=()=>{},onWarning=()=>{}}={}){
 checkSignal(signal);
 const stock=await openBrowserVpk(folder,'tf/tf2_textures_dir.vpk',{signal});let misc;
 try{misc=await openBrowserVpk(folder,'tf/tf2_misc_dir.vpk',{signal})}catch(e){stock.close();throw e}
 const warnings=[];
 const warning=(what,e)=>{checkSignal(signal);const message=what+': '+(e?.message||String(e));warnings.push(message);onWarning(message)};
 const read=async f=>{checkSignal(signal);const key=safeKey(f);try{return await misc.read(key)}catch(e){checkSignal(signal);const loose=await folder.get("tf/"+key);if(loose)return new Uint8Array(await loose.arrayBuffer());throw e}};
 const resource=async f=>decodeStockText(await read(f)).replaceAll('\r','');
 const texture=async key=>{checkSignal(signal);return await readTexture(stock,key)};
const images={};
function save(name,img){
 if(!img.data.some((v,i)=>i%4===3&&v>0))throw Error('Empty texture '+name);
 images[name]=encodePng(img)
}
// Approximate the Source distance-alpha shader using each VMT's own thresholds.
async function decodeMaterial(name,key=name){
 if(images[key])return;
 const src=(await resource('materials/'+name+'.vmt')).replaceAll('\\','/');
 const shader=childBlocks(parseKv(src))[0];
 const props=Object.fromEntries(shader.entries.filter(e=>e.key).map(e=>[e.key.toLowerCase(),e.value]));
 const base=await texture(name==='vgui/item_carousel_bg'&&props.$basetexture.toLowerCase()==='vgui/item_carousel_bg.psd'?'vgui/item_carousel_bg':props.$basetexture.toLowerCase());
 if(!props.$detail)return save(key,base);
 if(props.$distancealphafromdetail!=='1')throw Error('Unsupported detail material '+name);
 const img=await texture(props.$detail.toLowerCase());
 const color=(props.$outlinecolor||'').match(/[\d.]+/g)?.map(v=>Math.round(255*Number(v)));
 // Source material floats accept a numeric prefix (some stock VMTs contain malformed trailing decimal text).
 const smooth=(a,b,t)=>{a=Number.parseFloat(a);b=Number.parseFloat(b);if(!Number.isFinite(a)||!Number.isFinite(b))return 0;if(a===b)return t>=b?1:0;const u=Math.max(0,Math.min(1,(t-a)/(b-a)));return u*u*(3-2*u)};
 for(let y=0;y<img.height;y++)for(let x=0;x<img.width;x++){
  const i=(y*img.width+x)*4,j=(Math.floor(y*base.height/img.height)*base.width+Math.floor(x*base.width/img.width))*4;
  const t=img.data[i+3]/255;
  const coverage=smooth(props.$edgesoftnessend,props.$edgesoftnessstart,t),fill=coverage*base.data[j+3]/255;
  const line=props.$outline==='1'?smooth(props.$outlinestart0,props.$outlinestart1,t)*(1-smooth(props.$outlineend0,props.$outlineend1,t)):0;
  const glow=props.$glow==='1'?smooth(props.$glowstart,props.$glowend,t)*props.$glowalpha:0;
  const alpha=line+(1-line)*(fill+(1-coverage)*glow);
  for(let k=0;k<3;k++)img.data[i+k]=alpha?Math.round(((color?.[k]||0)*line+base.data[j+k]*fill*(1-line))/alpha):0;
  img.data[i+3]=Math.round(255*alpha)
 }
 save(key,img)
}
async function material(name,key=name){
 checkSignal(signal);
 if(images[key])return true;
 try{await decodeMaterial(name,key);return Boolean(images[key])}catch(e){warning('Preview material '+name,e);return false}
}
try{
 onProgress('Reading stock class and HUD materials…');
 const classes=['scout','sniper','soldier','demo','medic','heavy','pyro','spy','engineer'];
 for(const name of classes){
  for(const color of ['red','blue'])await material('hud/class_'+(name==='engineer'?'engi':name)+color);
  await material('hud/leaderboard_class_'+name);
  for(const state of ['red','blu','inactive'])await material('vgui/class_sel_sm_'+name+'_'+state);
  for(const suffix of ['_alpha','_blue_alpha','_grey_alpha','_blue_grey_alpha'])await material('vgui/class_portraits/'+(name==='demo'?'demoman':name)+suffix)
 }
 for(const color of ['red','blue']){
  for(const id of ['ammo_@_bg','medic_charge_@_bg','misc_ammo_area_@','misc_ammo_area_horiz1_@','misc_ammo_area_horiz2_@','misc_ammo_area_horiz3_@','misc_ammo_area_@_lodef','ico_stickybomb_@','ico_stickybomb_@_faded','defense_buff_bullet_@','defense_buff_explosion_@','defense_buff_fire_@','character_@_bg','objectives_timepanel_@_bg','score_panel_@_bg_solid','team_@','objectives_flagpanel_compass_@'])await material('hud/'+id.replace('@',color))
 }
 for(const id of ['health_bg','health_color','health_over_bg','objectives_flagpanel_briefcase','objectives_flagpanel_ico_flag_home','objectives_flagpanel_bg_left','objectives_flagpanel_bg_right','objectives_flagpanel_bg_outline','objectives_flagpanel_bg_playingto','objectives_timepanel_progressbar','objectives_timepanel_active_bg','ico_health_cluster','tournament_panel_brown','color_panel_brown_opaque','color_panel_brown','color_panel_red','color_panel_blu','backpack_01_grey','ico_reel'])await material('hud/'+id);
 for(const id of ['crosshairs/default','close_button','glyph_message','glyph_options','glyph_quit','glyph_items','trading_parcel_gray','paintkit_tool_bw','crafting_anvil_gray','catalog_book_gray','loadout_rect','loadout_header','loadout_bottom_gradient','loadout_solid_line','loadout_dotted_line','loadout_round_rect','loadout_round_rect_selected','backpack_rect','backpack_rect_color','backpack_rect_mouseover','backpack_rect_mouseover_color','backpack_rect_selected','item_carousel_bg','store/store_redteam','store/store_blueteam','glyph_workshop_edit','store/store_zoom','store/store_fullscreen','store/store_fullscreen_exit'])await material('vgui/'+id);
 // Stock paths are VGUI-relative. Normalize separators before parsing the Backpack reference.
 let classButtons;try{classButtons=parseKv((await resource('resource/ui/charinfoloadoutsubpanel.res')).replaceAll('\\','/'))}catch(e){warning('Class-picker resource',e)}
 for(const name of ['Backpack','Crafting','Armory','Trade','Paintkits']){
  const button=findBlock(classButtons,'Show'+name+'Button');
  for(const state of ['activeimage','inactiveimage']){
   const image=getPair(button,state);
   if(!image){warning('Class Picker '+name+' '+state,'Missing stock reference');continue}
   await material(image.startsWith('../')?image.slice(3):'vgui/'+image)
  }
 }
 let icons;try{icons=findBlock(parseKv(await resource('scripts/mod_textures.txt')),'TextureData')}catch(e){warning('HUD icon resource',e)}
 for(const id of ['obj_status_sentrygun_1','obj_status_dispenser','obj_status_tele_entrance','obj_status_tele_exit','obj_status_background_tall_disabled','obj_status_background_disabled','ico_metal','sniperrifle','hud_menu_bg','hud_menu_item_bg','hud_menu_item_bg_outline','hud_menu_item_bg_active','hud_menu_sentry_build','hud_menu_dispenser_build','hud_menu_tele_entrance_build','hud_menu_tele_exit_build','ico_demolish','ico_build','ico_key_blank','cappoint_progressbar_teardrop','cappoint_progressbar_teardrop_left','cappoint_progressbar_teardrop_right','cappoint_progressbar_blocked']){
  const value=getPair(findBlock(icons,id),id==='sniperrifle'?'dfile':'file');if(value)await material(value.toLowerCase());else warning('HUD icon '+id,'Missing stock reference')
 }
 // Additional contextual mode and round art, actual installed native aliases only.
 for(const name of ["passtime/hud/passtime_ballcontrol_bar","passtime/hud/passtime_goal_blue_icon","passtime/hud/passtime_goal_red_icon","passtime/hud/passtime_ball","passtime/hud/passtime_powerball_meter_frame","passtime/hud/portrait_scout_blu","passtime/hud/portrait_scout_red","passtime/hud/portrait_soldier_blu","passtime/hud/portrait_soldier_red","hud/tournament_panel_blu","hud/tournament_panel_tan","hud/leaderboard_class_critical","hud/leaderboard_class_tank","hud/mvm_cash","hud/freezecam_black_bg","hud/leaderboard_nemesis_freezecam","hud/ico_camera","hud/health_equip_bg","vgui/hud/checkmark","vgui/competitive/competitive_coin_gold","vgui/competitive/competitive_coin_silver","vgui/competitive/competitive_coin_bronze","vgui/hud_connecting","hud/hud_obj_status_sentry_1","hud/hud_obj_status_sentry_2","hud/hud_obj_status_sentry_3","hud/hud_obj_status_dispenser","hud/hud_obj_status_tele_entrance","hud/hud_obj_status_tele_exit","hud/hud_upgrade_1","hud/hud_upgrade_2","hud/hud_upgrade_3","hud/eng_status_area_tele_blue","hud/eng_status_area_tele_red","hud/eng_status_area_tele_disabled","hud/eng_status_area_tele_alrt","hud/eng_status_area_sentry_blue","hud/eng_status_area_sentry_red","hud/eng_status_area_sentry_disabled","hud/eng_status_area_sentry_alrt","hud/eng_status_area_sentry_alrt_nocolor","hud/eng_status_alert_ico_wrench","hud/hud_obj_status_sapper","hud/ico_spy","vgui/achievements/tf_medic_heal_grind","vgui/icon_trash_on","hud/hud_obj_status_ammo_64","hud/hud_obj_status_kill_64","hud/hud_obj_status_rockets_64","hud/hud_obj_status_teleport_64"])await material(name);
 // Joining, crafting and CTF state art (native material aliases).
 for(const name of ["ico_flag_moving_alt","ico_flag_home_alt","carried_blue","bg_playingto_hidef","carried_outline","carried_red","ico_flag_moving","ico_flag_dropped","compass_blue_noarrow","compass_red_noarrow","compass_grey_with_red","compass_grey"])await material('hud/objectives_flagpanel_'+name);
 for(const name of ['class_sel_sm_random','class_sel_sm_random_red','class_sel_sm_random_blu','class_sel_sm_random_inactive','mvm/class_upgraded'])await material('vgui/'+name);
 for(const category of ['crafting_items','common_items','rare_items','special_blueprints'])for(const state of ['','_over'])await material('vgui/crafticon_'+category+state);
 // Native Engineer, Payload and Control Point contextual scene art (local VPK only).
 for(const name of ["cart_track","cart_track_neutral_opaque","cart_track_red","cart_track_blue","cart_track_red_opaque","cart_track_blue_opaque","cart_track_arrow","cart_home_blue","cart_home_red","cart_home_blue_opaque","cart_home_red_opaque","cart_home_blue_square","cart_home_red_square","cart_point_neutral","cart_point_red","cart_point_blue","cart_point_neutral_opaque","cart_point_red_opaque","cart_point_blue_opaque","cart_neutral","cart_blue","cart_red","cart_neutral_bottom","cart_blue_bottom","cart_red_bottom","cart_alert","cart_arrow_left","cart_arrow_right","cart_blocked","cart_icon"])await material('hud/'+name);
 for(const name of ["capture_icon","capture_icon_white","progress_bar_red","progress_bar_blu","progress_bar_nocap","progress_bar_pointer","progress_bar_pointer_left","progress_bar_pointer_right"])await material('vgui/'+name);
 for(const name of ["icon_obj_timer","icon_obj_neutral","icon_obj_red","icon_obj_blu","icon_obj_neutral_locked","icon_obj_red_locked","icon_obj_blu_locked","icon_obj_white","icon_obj_a","icon_obj_b","icon_obj_c","icon_obj_d","icon_obj_e","icon_obj_cap_mask","capture_highlight","warning_highlight"])await material('sprites/obj_icons/'+name);
 try{save('fort',await texture('vgui/maps/menu_photos_ctf_2fort'))}catch(e){checkSignal(signal);throw Error('Required stock map photo unavailable: '+e.message)}
 try{save('unknown',await texture('vgui/class_portraits/silhouette'))}catch(e){warning('Stock unknown silhouette',e)}
 await material('vgui/class_portraits/silhouette_alpha');
 // Native menu preview art is read from the selected local stock archive.
 onProgress('Reading stock menu art, logo and button icons...');
 await material('logo/new_tf2_logo');
 await material('console/background_2fort_widescreen');
 const menuCharacters={};
 try{
  const characters=childBlocks(parseKv((await resource('scripts/characterbackgrounds.txt')).replaceAll('\\','/')))[0];
  for(const entry of childBlocks(characters).filter(b=>/^basic_/.test(b.name))){
   const image=getPair(entry,'image');if(image?.startsWith('../')){const key=image.slice(3).toLowerCase();if(await material(key))menuCharacters[entry.name.slice(6).toLowerCase()]=key}
  }
 }catch(e){warning('Stock menu character art',e)}
 const menuImages=new Set(),menuBorders=new Set();
 const walkMenu=(b,collectBorders=true)=>{
  for(const e of b?.entries||[]){
   if(e.type==='block'){if(!/^if_|SaxxySettings|icon_generator/i.test(e.name))walkMenu(e,collectBorders);continue}
   if(e.type!=='pair'||!e.value)continue;
   const k=e.key.toLowerCase(),v=e.value.replaceAll('\\','/').replace(/\.vmt$/i,'');
   if(['image','subimage'].includes(k)&&!v.startsWith('%')){
    const name=(v.startsWith('../')?v.slice(3):'vgui/'+v).toLowerCase();
    if(!name.startsWith('console/')&&!name.includes('..'))menuImages.add(name)
   }else if(collectBorders&&/^border(?:_|$)/.test(k))menuBorders.add(v)
  }
 };
 for(const f of ['resource/ui/mainmenuoverride.res','resource/ui/matchmakingdashboard.res','resource/ui/dashboardpartymember.res','resource/gamemenu.res']){
  try{walkMenu(parseKv((await resource(f)).replaceAll('\\','/')))}catch(e){warning('Stock menu resource '+f,e)}
 }
 try{
  const borders=findBlock(parseKv((await resource('resource/clientscheme.res')).replaceAll('\\','/')),'Borders');
  for(const name of menuBorders){const b=findBlock(borders,name);if(b)walkMenu(b,false)}
 }catch(e){warning('Stock menu borders',e)}
 for(const name of menuImages)await material(name);
 onProgress('Reading installed fonts and English labels…');
 const fonts={};
 for(const [family,f] of Object.entries({'TF2':'tf2','TF2 Build':'tf2build','TF2 Secondary':'tf2secondary','TF2 Professor':'tf2professor'})){
  try{fonts[family]=bytesBase64(await read('resource/'+f+'.ttf'))}catch(e){warning('Stock font '+family,e)}
 }
 const labels={},allLabels=labels;
 try{
  const english=decodeStockText(await read('resource/tf_english.txt'));
  try{
   const block=findBlock(parseKv(english),'Tokens');
   for(const e of block?.entries||[])if(e.type==='pair')labels['#'+e.key.toLowerCase()]=e.value
  }catch(e){for(const [,key,value] of english.matchAll(/^\s*"([^"]+)"\s*"([^"\r\n]+)"/gm))labels['#'+key.toLowerCase()]=value.replaceAll('\\n','\n')}
 }catch(e){warning('Stock English labels',e)}
 onProgress('Reading stock item definitions and inventory art…');
 // Inventory artwork belongs to the shown item, not the HUD slot or the killfeed.
 for(const power of ['ubercharge','refill_ammo','recall','critboost','building_instant'])await material('hud/ico_powerup_'+power+'_red');
 const itemDefs={bat:0,bottle:1,fireaxe:2,machete:3,knife:4,fists:5,shovel:6,wrench:7,bonesaw:8,shotgun:9,
  scattergun:13,sniperrifle:14,minigun:15,smg:16,syringegun:17,rocketlauncher:18,grenadelauncher:19,
  stickybomb_launcher:20,flamethrower:21,pistol:22,revolver:24,pda_engineer:25,cigarette_case:27,medigun:29,
  invis_watch:30,sapper:735,double_barrel:45,bow:56,directhit:127,lochnload:308,soda_popper:448,shortstop:220,
  leechgun:36,tomislav:424,backburner:40,ambassador:61,frontierjustice:141,
  scrap_metal:5000,reclaimed_metal:5001,refined_metal:5002,manco_key:5021,ghastly_gibus:116,ghostly_gibus:940,pyrovision_goggles:744,ellis_hat:263,bills_hat:126,earbuds:143,team_captain:378};
 const itemFile='scripts/items/items_game.txt';
 let schema;try{schema=parseKv(await resource(itemFile))}catch(e){warning('Stock inventory schema',e)}
 const blocks=name=>new Map(childBlocks(findBlock(schema,name)).map(b=>[b.name,b]));
 const items=blocks('items'),prefabs=blocks('prefabs'),inventory={};
 function inventoryField(block,field,seen=new Set()){
  if(!block||seen.has(block.name))throw Error('Missing or cyclic inventory prefab: '+block?.name);
  const local=getPair(block,field);
  if(local)return local;
  const parents=(getPair(block,'prefab')||'').trim().split(/\s+/).filter(Boolean);
  const paths=new Set(parents.map(n=>inventoryField(prefabs.get(n),field,new Set([...seen,block.name]))).filter(Boolean));
  if(paths.size>1)throw Error('Ambiguous inherited inventory art: '+block.name);
  return [...paths][0]
 }
 for(const [key,defindex] of Object.entries(itemDefs)){
  try{const item=items.get(String(defindex)),image=inventoryField(item,'image_inventory');
  if(!image)throw Error('Missing stock image_inventory for '+key+' / '+defindex);
  const token=inventoryField(item,'item_name'),name=allLabels[token?.toLowerCase()]||token||key;
  inventory[key]={defindex,image,name};
  await material(image,key)}catch(e){warning('Stock inventory '+key,e)}
 }
 checkSignal(signal);onProgress('Stock preview materials ready.');
 return {images,fonts,labels,inventory,menuCharacters,warnings}
}finally{stock.close();misc.close()}


}
