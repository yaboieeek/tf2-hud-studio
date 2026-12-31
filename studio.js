class KvParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'KvParseError';
  }
}

function tokenize(text) {
  const tokens = [];
  let i = 0;
  const n = text.length;
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  while (i < n) {
    const c = text[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++;
      if (i >= n) throw new KvParseError('Unterminated block comment');
      i += 2;
      continue;
    }
    if (c === '{' || c === '}') {
      tokens.push({ t: c, start:i, end:i+1 });
      i++;
      continue;
    }
    if (c === '[') {
      let j = i + 1;
      while (j < n && text[j] !== ']') j++;
      if (j >= n) throw new KvParseError('Unterminated condition');
      tokens.push({ t: 'cond', v: text.slice(i, j + 1) });
      i = j + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let out = '';
      let closed = false;
      while (j < n) {
        const ch = text[j];
        if (ch === '\\') {
          if (j + 1 >= n) break;
          const nx = text[j + 1];
          if (nx === '"' || nx === '\\') out += nx;
          else if (nx === 'n') out += '\n';
          else if (nx === 't') out += '\t';
          else out += ch + nx;
          j += 2;
          continue;
        }
        if (ch === '"') {
          closed = true;
          j++;
          break;
        }
        out += ch;
        j++;
      }
      if (!closed) throw new KvParseError('Unterminated quoted string');
      tokens.push({ t: 'str', v: out,start:i,end:j });
      i = j;
      continue;
    }
    let j = i;
    while (j < n && !/[\s{}"\[\]]/.test(text[j])) j++;
    if (j === i) throw new KvParseError(`Unexpected character ${JSON.stringify(c)} at ${i}`);
    tokens.push({ t: 'word', v: text.slice(i, j),start:i,end:j });
    i = j;
  }
  return tokens;
}

function parseKv(text) {
  const tokens = tokenize(String(text ?? ''));
  let pos = 0;

  function parseEntries(expectClose) {
    const entries = [];
    while (pos < tokens.length) {
      const tok = tokens[pos];
      if (tok.t === '}') {
        if (!expectClose) throw new KvParseError('Unexpected }');
        pos++;
        return entries;
      }
      if (tok.t !== 'str' && tok.t !== 'word') {
        throw new KvParseError(`Expected key or block name, got ${tok.t}`);
      }
      if (tok.t === 'word' && tok.v.toLowerCase() === '#base') {
        pos++;
        const p = tokens[pos];
        if (!p || (p.t !== 'str' && p.t !== 'word')) throw new KvParseError('#base requires a path');
        entries.push({ type: 'base', path: p.v });
        pos++;
        continue;
      }
      const name = tok.v;
      pos++;
      let condition = null;
      if (tokens[pos]?.t === 'cond') {
        condition = tokens[pos].v;
        pos++;
      }
      if (tokens[pos]?.t === '{') {
        pos++;
        const children = parseEntries(true);
        entries.push({ type: 'block', name, condition, entries: children, start:tok.start, close:tokens[pos-1].start });
        continue;
      }
      if (tokens[pos]?.t === 'str' || tokens[pos]?.t === 'word') {
        const {v:value,start,end}=tokens[pos];
        pos++;
        let valueCondition = null;
        if (tokens[pos]?.t === 'cond') {
          valueCondition = tokens[pos].v;
          pos++;
        }
        entries.push({ type: 'pair', key: name, value, start,end, condition: valueCondition });
        continue;
      }
      throw new KvParseError(`Expected value or { after key ${JSON.stringify(name)}`);
    }
    if (expectClose) throw new KvParseError('Unexpected end of input; missing }');
    return entries;
  }

  return { type: 'root', entries: parseEntries(false) };
}

function esc(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function serializeEntry(entry, depth, lines) {
  const ind = '\t'.repeat(depth);
  if (entry.type === 'base') {
    lines.push(`${ind}#base "${esc(entry.path)}"`);
    return;
  }
  if (entry.type === 'pair') {
    const cond = entry.condition ? `\t${entry.condition}` : '';
    lines.push(`${ind}"${esc(entry.key)}"\t\t"${esc(entry.value)}"${cond}`);
    return;
  }
  const cond = entry.condition ? ` ${entry.condition}` : '';
  lines.push(`${ind}"${esc(entry.name)}"${cond}`);
  lines.push(`${ind}{`);
  for (const child of entry.entries) serializeEntry(child, depth + 1, lines);
  lines.push(`${ind}}`);
}

function serializeKv(root) {
  const lines = [];
  for (const entry of root.entries) serializeEntry(entry, 0, lines);
  return lines.join('\n') + (lines.length ? '\n' : '');
}

function entriesOf(node) {
  return node?.type === 'root' || node?.type === 'block' ? node.entries : [];
}

function findBlock(node, name) {
  const direct = entriesOf(node).find((e) => e.type === 'block' && e.name === name);
  if (direct) return direct;
  for (const entry of entriesOf(node)) {
    if (entry.type !== 'block') continue;
    const found = findBlock(entry, name);
    if (found) return found;
  }
  return undefined;
}

function findAllBlocks(node, name) {
  return entriesOf(node).filter((e) => e.type === 'block' && e.name === name);
}

function childBlocks(node) {
  return entriesOf(node).filter((e) => e.type === 'block');
}

function getPair(block, key, condition) {
  const pairs = entriesOf(block).filter((e) => e.type === 'pair' && e.key === key);
  if (condition === undefined) {
    const plain = pairs.find((p) => p.condition == null);
    return (plain ?? pairs[0])?.value;
  }
  const want = condition ?? null;
  return pairs.find((p) => (p.condition ?? null) === want)?.value;
}

function setPair(block, key, value, condition = null) {
  const want = condition ?? null;
  const pair = entriesOf(block).find(
    (e) => e.type === 'pair' && e.key === key && (e.condition ?? null) === want,
  );
  if (pair) {
    pair.value = String(value);
    return pair;
  }
  const created = { type: 'pair', key, value: String(value), condition: want };
  block.entries.push(created);
  return created;
}

function removePair(block, key, condition) {
  const entries = entriesOf(block);
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type !== 'pair' || e.key !== key) continue;
    if (condition === undefined) {
      entries.splice(i, 1);
    } else if ((e.condition ?? null) === (condition ?? null)) {
      entries.splice(i, 1);
    }
  }
}

function panelShape(scene,name,y,h,fill,opacity,gradient='solid',w=854){
 return {scene,name,type:'Rectangle',x:-Math.round(w/2),y,w,h,fill,opacity,gradient,stroke:'#000000',edge:0,radius:0,angle:0,size:28,text:'',blend:'source-over',src:'',fit:'stretch',visible:true,locked:false}
}
function chromeShapes(screen){
 const [w,h]=screen.split('x').map(Number),wide=Math.ceil(w*480/h);
 return ['Menu','Pause'].flatMap(scene=>[
  panelShape(scene,scene==='Menu'?'Stage vignette':'Pause dimmer',0,480,'#0a0c10',scene==='Menu'?44:58,scene==='Menu'?'vignette':'solid',wide),
  panelShape(scene,'Bottom fade',390,90,'#06080b',100,'down',wide),
  {...panelShape(scene,'Navigation bar',0,36,'#0a0e14',92,'solid',wide),chromeRole:'header'}
 ])
}

function menuHeaderIndex(target=scene){
 return S.graphics.findLastIndex(g=>g.scene===target&&(g.chromeRole==='header'||g.name==='Navigation bar'))
}
function isMenuHeader(g){return ['Menu','Pause'].includes(g?.scene)&&(g.chromeRole==='header'||g.name==='Navigation bar')}
function editMenuHeader(){
 if(!['Menu','Pause'].includes(scene)||!leave())return;
 draft=false;const i=menuHeaderIndex();
 if(i>=0){showItem('Layers',i);return}
 change(()=>{
  if(S.graphics.length>=64)throw Error('A design supports up to 64 layers.');
  const shape=chromeShapes(S.screen).find(g=>g.scene===scene&&isMenuHeader(g));clearPageSelection();
  S.graphics.push(shape);tab='Layers';sel=S.graphics.length-1
 },'Header artwork added')
}

function migrateDesign(p){
 if(p?.version!==1||!Array.isArray(p.buttons)||typeof p.screen!=='string')return;
 p.graphics=[...chromeShapes(p.screen),...(p.graphics||[])];
 p.buttons=p.buttons.filter(b=>{
  const i=b.action,old=['QUEUE 2FORT','CANCEL QUEUE','RELOAD HUD','RESTART SOUND'];
  if(i>=0&&i<4&&old[i]===b.label){
   const initial={...newButton(i,i*114-225,444),label:old[i]};
   if(Object.keys(b).every(k=>b[k]===initial[k]))return false
  }
  if(i===27)b.action=custom;
  if(i===0||i===1||i===15){b.action=custom;b.cmd='';b.show=false;b.obsolete=true}
  return true
 });p.version=2
}
function stripOldChrome(src){
 const root=childBlocks(parseKv(src))[0];
 for(const c of childBlocks(root).filter(b=>['NavigationStrip','BottomCover','StageOverlay'].includes(b.name)).sort((a,b)=>b.start-a.start))src=src.slice(0,c.start)+src.slice(c.close+1);
 return src
}
function setupGradient(c,g){
 const k=g.gradient;if(!k||k==='solid')return;
 const fade=k==='vignette'?c.createRadialGradient(0,0,0,0,0,Math.hypot(g.w,g.h)/2):c.createLinearGradient(0,-g.h/2,0,g.h/2);
 fade.addColorStop(k==='vignette'?.38:0,k==='up'?g.fill:g.fill+'00');fade.addColorStop(1,k==='up'?g.fill+'00':g.fill);c.fillStyle=fade
}
function mergeLayers(){
 if(tab!=='Layers'||selected().length<2||moving||draft)return;
 const chosen=selected(),layers=S.graphics.filter(g=>chosen.includes(g)),top=layers.at(-1);
 const first=S.graphics.indexOf(layers[0]),end=S.graphics.indexOf(top);
 if(S.graphics.slice(first,end).some(g=>g.scene===scene&&g.visible&&!chosen.includes(g))||layers.some(g=>g.blend!=='source-over')){
  if(!confirm('Flatten selected layers on transparency at the top selected position? Blends with unselected layers or intervening artwork may change.'))return
 }
 change(()=>{
  const rect=unionBox(layers.map(g=>{
   if(g.src&&!decals.get(g.src))throw Error('Wait for the layer image to load.');
   const v=visual(g),pad=Math.ceil(g.edge*.75+(g.type==='Text'?g.size*.5:0));
   return {x:v.x-pad,y:v.y-pad,w:v.w+2*pad,h:v.h+2*pad}
  }));
  const x=Math.floor(rect.x-W/2+1e-6),y=Math.floor(rect.y+1e-6);
  const w=Math.ceil(rect.x-W/2+rect.w-x-1e-6),h=Math.ceil(rect.y+rect.h-y-1e-6);
  if(w>2048||h>1000)throw Error('Move the layers closer together before merging.');
  const cv=el('canvas'),s=Math.min(scale,4096/w,4096/h);
  cv.width=Math.ceil(w*s);cv.height=Math.ceil(h*s);
  const c=cv.getContext('2d');c.scale(cv.width/w,cv.height/h);c.translate(-x-W/2,-y);
  for(const layer of layers)paintGraphic(c,layer,W);
  const src=cv.toDataURL('image/png');
  const g={...panelShape(scene,('Merged · '+top.name).slice(0,79),y,h,'#ffffff',100,'solid',w),x,src};
  S.graphics=S.graphics.flatMap(v=>v===top?[g]:chosen.includes(v)?[]:[v]);
  checkArt(S);decals.set(src,cv);sel=S.graphics.indexOf(g);extraSelection=[]
 },'Merged '+layers.length+' layers · Undo to separate')
}
function stackPick(t,i,e){
 if(e.ctrlKey||e.metaKey){togglePageLayer(t,i);return}
 if(e.shiftKey&&tab===t&&arranging()&&eligible(objects()[sel])&&eligible(objects()[i])){
  const group=objects().slice(Math.min(i,sel),Math.max(i,sel)+1).filter(eligible);
  sel=i;extraSelection=group.filter(o=>o!==objects()[i]);render()
 }else if(e.shiftKey)extendPageLayer(t,i);
 else showItem(t,i)
}
window.addEventListener('keydown',e=>{
 if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='e'&&tab==='Layers'&&!/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)){
  e.preventDefault();mergeLayers()
 }
});

const MAIN='resource/ui/mainmenuoverride.res',DASH='resource/ui/matchmakingdashboard.res',LAY='scripts/hudlayout.res',SCHEME='resource/clientscheme.res',UI='resource/ui/';
const required=[MAIN,DASH,SCHEME,'scripts/hudanimations_custom.txt'];
const commands=[
 ['Practice','training_showdlg','Open training and offline practice.'],
 ['Mute players','OpenMutePlayerDialog','Open player voice controls in a match.','menu'],
 ['Reload HUD','hud_reloadscheme','Reload layout and animation scripts. Restart TF2 for menu changes.'],
 ['Restart sound','snd_restart','Restart the audio system to clear looping sounds.'],
 ['Loadout','open_charinfo','Open the character and equipment screen.'],
 ['Backpack','open_charinfo_backpack','Open your inventory directly.'],
 ['Crafting','open_charinfo_crafting','Open the crafting screen.'],
 ['Current class','open_charinfo_direct','Show your current class loadout.'],
 ['Contracts','show_quest_log','Open the ConTracker map.'],
 ['Armory','open_charinfo_armory','Open the item catalog in the armory.'],
 ['Store','open_store','Open the Mann Co. Store.'],
 ['Console','showconsole','Open the developer console.'],
 ['Server browser','OpenServerBrowser','Show the community server browser.','menu'],
 ['Options','OpenOptionsDialog','Open game options.','menu'],
 ['Advanced options','opentf2options','Open TF2 advanced options.'],
 ['Leave party','tf_party_leave','Leave your current matchmaking party.'],
 ['Achievements','OpenAchievementsDialog','Open achievements.','menu'],
 ['Class selection','changeclass','Choose a different class during a game.'],
 ['Team selection','changeteam','Open team selection when the server allows it.'],
 ['Vote','callvote','Open the vote dialog in a match.'],
 ['Resume','ResumeGame','Return to a running game.','menu'],
 ['Toggle minimal HUD','toggle cl_hud_minmode 0 1','Switch between the normal and minimal layout.'],
 ['Toggle FPS','toggle cl_showfps 0 1','Show or hide the frame rate.'],
 ['Toggle network graph','toggle net_graph 0 1','Show or hide network performance.'],
 ['Toggle viewmodel','toggle r_drawviewmodel 0 1','Show or hide the first-person weapon.'],
 ['Toggle hitsounds','toggle tf_dingalingaling 0 1','Turn hit confirmation sounds on or off.'],
 ['Screenshot','screenshot','Capture the game window.'],
 ["Create server","OpenCreateMultiplayerGameDialog","Open the local server and map setup dialog.","menu"],
 ["Developer commentary","OpenLoadSingleplayerCommentaryDialog","Open the commentary map picker.","menu"],
 ["Demo playback","demoui","Open the demo playback controls."],
 ["Workshop","OpenSteamWorkshopDialog","Open the Steam Workshop submission window."],
 ["Rank display","open_rank_type_menu","Choose the rank shown in the menu.","menu"],
 ["Close contracts","close_quest_map","Close the ConTracker map.","menu"],
 ["Console clear","clear","Clear the developer console history."],
 ["Hide console","hideconsole","Close the developer console."],
 ["JPEG screenshot","jpeg","Capture a JPEG screenshot."],
 ["Server status","status","Print the current server and connection information in the console."],
 ["Ping","ping","Print connection latency in the console during a match."],
 ["Stop sounds","stopsound","Stop currently playing sounds."],
 ["Drop objective","dropitem","Drop a carried objective when allowed."],
 ["Last weapon","lastinv","Switch to the previous weapon during a match."],
 ["Primary weapon","slot1","Select the first weapon slot during a match."],
 ["Secondary weapon","slot2","Select the second weapon slot during a match."],
 ["Melee","slot3","Select the third weapon slot during a match."],
 ["Ready up","player_ready_toggle","Toggle ready status in applicable matches, including MvM."],
 ["Return to game","gameui_hide","Close the Game UI while playing."],
 ["Disable game audio","volume 0","Set master volume to zero."],
 ["Half game volume","volume 0.5","Set master volume to 50%."],
 ["Full game volume","volume 1","Set master volume to 100%."],
 ["Field of view 75","fov_desired 75","Set your preferred playing FOV to 75 degrees."],
 ["Field of view 90","fov_desired 90","Set your preferred playing FOV to 90 degrees."],
 ["Weapon FOV 54","viewmodel_fov 54","Set first-person weapon FOV to 54."],
 ["Weapon FOV 70","viewmodel_fov 70","Set first-person weapon FOV to 70."],
 ["Weapon FOV 90","viewmodel_fov 90","Set first-person weapon FOV to 90."],
 ["Crosshair size 15","cl_crosshair_scale 15","Set the crosshair scale to 15."],
 ["Crosshair size 24","cl_crosshair_scale 24","Set the crosshair scale to 24."],
 ["Crosshair size 32","cl_crosshair_scale 32","Set the crosshair scale to 32."],
 ["Crosshair size 48","cl_crosshair_scale 48","Set the crosshair scale to 48."],
 ["Automatic reload","toggle cl_autoreload 0 1","Reload weapons automatically between shots on or off."],
 ["Fast weapon switching","toggle hud_fastswitch 0 1","Select weapons without confirmation on or off."],
 ["Position readout","toggle cl_showpos 0 1","Display position and speed where allowed on or off."],
 ["Toggle healing","toggle tf_medigun_autoheal 0 1","Switch between click-to-heal and hold-to-heal on or off."],
 ["Kill sound","toggle tf_dingalingaling_lasthit 0 1","Play the last-hit sound on or off."],
 ["Hide target health","toggle tf_hud_target_id_disable_floating_health 0 1","Disable floating target health on or off."],
 ["Time limit","toggle tf_hud_show_servertimelimit 0 1","Display the server time limit on or off."],
 ["Numeric ping","toggle tf_scoreboard_ping_as_text 0 1","Show ping numbers on the scoreboard on or off."],
 ["Scoreboard mouse","toggle tf_scoreboard_mouse_mode 0 1","Enable mouse interaction with the scoreboard on or off."],
 ["Alternate class icons","toggle tf_scoreboard_alt_class_icons 0 1","Use alternate scoreboard class icons on or off."],
 ["Minimal viewmodels","toggle tf_use_min_viewmodels 0 1","Lower first-person weapon models on or off."],
 ["Hide scoped crosshair","toggle tf_hud_no_crosshair_on_scope_zoom 0 1","Hide the crosshair during scope zoom on or off."],
 ["Sniper charge bell","toggle tf_sniper_fullcharge_bell 0 1","Play a sound at full sniper charge on or off."],
 ["Remember weapon","toggle tf_remember_activeweapon 0 1","Restore the active weapon on respawn on or off."],
 ["Remember last weapon","toggle tf_remember_lastswitched 0 1","Restore the previous weapon on respawn on or off."],
 ["Colorblind assistance","toggle tf_colorblindassist 0 1","Show extra team indicators on or off."],
 ["Compact disguises","toggle tf_simple_disguise_menu 0 1","Use the compact Spy disguise menu on or off."],
 ["Damage numbers","toggle hud_combattext 0 1","Show damage numbers over targets on or off."],
 ["Damage batching","toggle hud_combattext_batching 0 1","Combine consecutive damage numbers on or off."],
 ["Healing numbers","toggle hud_combattext_healing 0 1","Display healing amounts on or off."],
 ["Backpack rarity","toggle cl_showbackpackrarities 0 1","Show item quality colors in the backpack on or off."],
 ["3D class portrait","toggle cl_hud_playerclass_use_playermodel 0 1","Use the player model in the class HUD on or off."],
 ["Tournament spectator HUD","toggle cl_use_tournament_specgui 0 1","Use tournament spectator controls on or off."],
 ["Help tips","toggle cl_showhelp 0 1","Show in-game hints on or off."],
 ["Voice chat","toggle voice_enable 0 1","Enable in-game voice communication on or off."],
 ["Vertical sync","toggle mat_vsync 0 1","Synchronize frame presentation with the display on or off."],
 ["Target avatars","toggle tf_hud_target_id_show_avatars 0 1","Show player avatars on target identification on or off."],
 ["Hide freeze HUD","toggle hud_freezecamhide 0 1","Hide the freeze camera HUD on or off."],
 ["Spectator items","toggle cl_spec_carrieditems 0 1","Show carried items while spectating on or off."],
 ["Sniper auto zoom","toggle cl_autorezoom 0 1","Re-enter scope after a shot on or off."],
 ["Respawn outlines","toggle tf_enable_glows_after_respawn 0 1","Show teammates through walls briefly after respawning on or off."],
 ["Crosshair","toggle crosshair 0 1","Display the crosshair on or off."],
 ["Resupply after change","toggle tf_respawn_on_loadoutchanges 0 1","Respawn on loadout changes inside spawn on or off."],
 ["Mute all communication","toggle cl_mute_all_comms 0 1","Apply player muting to text as well as voice on or off."],
 ["First-person tracers","toggle r_drawtracers_firstperson 0 1","Show first-person bullet tracers on or off."],
 ["Heal target marker","toggle hud_medichealtargetmarker 0 1","Mark the player being healed on or off."],
 ["Medic auto-call","toggle hud_medicautocallers 0 1","Highlight injured teammates automatically on or off."],
 ['Custom command','','Enter one console command with arguments or an existing alias. TF2 must support the command.']
];
const custom=commands.length-1, defaults=[8,3,1,6,2],positions=['Left','Upper left','Center','Upper right','Right'];
const uiColors=['#52a4ff','#1e2834','#edf0f3'];
const newButton=(i=2,x=-54,y=394)=>({icon:'',display:'text',iconSize:16,iconColor:'#ffffff',iconAlpha:100,label:['PRACTICE','MUTE PLAYERS','RELOAD HUD','RESTART SOUND'][i]||'NEW BUTTON',action:i,cmd:'',x,y,w:108,h:24,bg:i===0?uiColors[0]:uiColors[1],fg:i===0?'#0a0e14':uiColors[2],hover:i===1?'#953531':'#4e79a6',over:'#ffffff',alpha:100,border:'#93a9bf',edge:0,edgeAlpha:100,textAlpha:100,font:'HudFont_body',show:true});
const validHudName=name=>typeof name==='string'&&name.length>=1&&name.length<=64&&/^[A-Za-z0-9_][A-Za-z0-9_ -]*$/.test(name)&&name===name.trim()&&!/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(name);
const initialHudName=()=>{const name=globalThis.__studioAssetPack?.profileLabel;if(globalThis.__studioAssetPack?.profileKey?.startsWith('custom_')&&typeof name==='string'){const safe=name.replace(/\.vpk$/i,'').replace(/[^A-Za-z0-9_ -]/g,'-').trim().slice(0,64).trim();if(validHudName(safe))return safe}return 'MyCustomHud'};
const blank=()=>({hudName:initialHudName(),quickReticle:quickReticleDefaults(),visualUploads:{},visualSounds:{},animatedTextures:{},themeMaterials:{},menuAnimation:'',stockUploads:{},stockSamples:{},stockGeometry:{},stockHidden:{},gameBackgrounds:{},decorationBackups:{},graphics:globalThis.__studioAssetPack?[]:chromeShapes('1920x1080'),showPlayers:false,gear:"stock",snap:true,grid:false,step:8,version:2,fontData:'',family:'',screen:'1920x1080',files:{},slots:[...defaults],buttons:[],mode:'stage',image:'',fit:'cover',dim:15,opacity:35,panX:50,panY:50,matte:'#161616'});
let db,S=blank(),image=null,generatedNamespaceCache=null;
function generatedNamespace(){
 if(generatedNamespaceCache)return generatedNamespaceCache;
 if(!db?.customResources?.length)return {panel:'Studio',material:'studio_'};
 const text=db.customResources.map(f=>db.files[f]).join('\n')+'\n'+Object.keys(db.customAssets||{}).join('\n');
 for(let i=1;i<=128;i++){const panel='HUDStudioEdit'+i,material='hudstudio_edit'+i+'_';if(!text.includes(panel)&&!text.toLowerCase().includes(material)){generatedNamespaceCache={panel,material};return generatedNamespaceCache}}
 throw Error('Cannot safely allocate unique generated HUD control names.');
}
const generatedPanel=s=>s.replace(/^Studio/,generatedNamespace().panel),generatedMaterial=s=>s.replace(/^studio_/,generatedNamespace().material);
const clamp=(v,l,h)=>Math.max(l,Math.min(h,v)),str=s=>String(s),px=s=>parseFloat(s)||0;
const rgb=(hex,a=100)=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)).concat(Math.round(a*2.55+1e-8)).join(' ');
const clean=(s,max=96)=>typeof s==='string'&&s.trim().length>0&&s.length<=max&&!/["\\\x00-\x1f]/.test(s);
function action(b){
 const a=commands[b.action];if(!a)throw Error('Select an action.');
 if(b.action===custom&&/^(?:engine +)?tf_party_queue(?:_cancel)?\b/i.test(b.cmd.trim()))throw Error('This queue command is unavailable in retail TF2. Use Play and the native queue controls.');
 const cmd=b.action===custom?b.cmd.trim().replace(/^engine\s+/i,''):a[1];
 if(!clean(cmd,180)||!/^[-+a-zA-Z_][\w+.-]*(?: +[^;]*)?$/.test(cmd)||cmd.includes('//'))throw Error('Enter one command or alias without quotes, semicolons or slashes starting a comment.');
 return (a[3]?'':'engine ')+cmd;
}
const file=f=>S.files[f]??db.files[f];
let cache=new Map();
function tree(f){
 const s=file(f);if(cache.get(f)?.s!==s)cache.set(f,{s,v:parseKv(s)});return cache.get(f).v;
}
const pcs=(b,k)=>b?.entries?.filter(e=>e.type==='pair'&&e.key.toLowerCase()===k.toLowerCase()&&!/X360|PS3|LINUX|OSX|!\$WIN|\$_disabled_/i.test(e.condition||''))||[];
const val=(b,k,d='')=>pcs(b,k).at(-1)?.value??d;
function patch(f,b,props){
 let t=file(f),ops=[],extra='';
 for(const [k,v] of Object.entries(props)){
   if(!clean(k)||!clean(str(v),512))throw Error('Use a single value without quotes or backslashes.');
   const matches=pcs(b,k);
   if(matches.length)for(const e of matches)ops.push([e.start,e.end,'"'+v+'"']);
   else extra+='\n\t\t"'+k+'"\t"'+v+'"\n\t';
 }
 if(extra)ops.push([b.close,b.close,extra]);
 for(const [a,z,v] of ops.sort((a,b)=>b[0]-a[0]))t=t.slice(0,a)+v+t.slice(z);
 parseKv(t);S.files[f]=t;
}
function block(name,props){
 return '\t"'+name+'"\n\t{\n'+Object.entries(props).map(([k,v])=>'\t\t"'+k+'"\t\t"'+v+'"').join('\n')+'\n\t}\n';
}
function buttonRes(b,i){
 b=buttonAppearance(b);
 if(!b.show)return '';
 const id=generatedPanel('StudioButton')+i;
 const rect=(name,x,y,w,h,extra)=>block(name,{ControlName:'Panel',fieldName:name,xpos:x,ypos:y,wide:w,tall:h,visible:1,enabled:1,zpos:15060+i*2,paintborder:0,paintbackground:1,PaintBackgroundType:0,roundedcorners:0,mouseinputenabled:0,keyboardinputenabled:0,...extra});
 const {w,h,edge:e}=b,x=0,y=0;
 const main=rect('SubButton',x,y,w,h,{ControlName:'CExImageButton',mouseinputenabled:1,actionsignallevel:1,default:0,textAlignment:b.display==='both'?'west':'center',use_proportional_insets:1,textinsetx:iconPos(b).inset,textinsety:0,labeltext:b.display==='icon'?'':b.label,command:trigger(b,i),font:b.font,defaultBgColor_override:rgb(b.bg,b.alpha),armedBgColor_override:rgb(b.hover,b.alpha),depressedBgColor_override:rgb(b.hover,b.alpha),defaultFgColor_override:rgb(b.fg,b.textAlpha),armedFgColor_override:rgb(b.over,b.textAlpha),depressedFgColor_override:rgb(b.over,b.textAlpha),sound_depressed:'UI/buttonclick.wav',sound_released:'UI/buttonclickrelease.wav'});
 const inside=main+iconRes(b,i)+(e?[[x,y,w,e],[x,y+h-e,w,e],[x,y+e,e,h-2*e],[x+w-e,y+e,e,h-2*e]].map(([a,c,d,g],j)=>rect(id+'Edge'+j,a,c,d,g,{zpos:15061+i*2,bgcolor_override:rgb(b.border,b.edgeAlpha)})).join(''):'');
 return containerRes(id,inside,{xpos:'c'+(b.x>=0?'+':'')+b.x,ypos:b.y,wide:w,tall:h,zpos:15060+i*2,mouseinputenabled:1})
}
function compileMenu(){
 if(globalThis.__studioAssetPack&&!menuTexture()&&!S.menuAnimation&&!hasGraphics('Pause')&&!(S.showPlayers&&isStock()&&S.slots.some(Boolean))&&!S.buttons.some(b=>b.show))return file(MAIN);
 let s=globalThis.__studioAssetPack?file(MAIN):stripOldChrome(file(MAIN)),root=parseKv(s).entries.find(e=>e.type==='block');
 if(!root)throw Error('Missing main menu root');
 let extra='';
 if(S.menuAnimation)extra+=block(generatedPanel('StudioAnimatedBackdrop'),{ControlName:'ScalableImagePanel',fieldName:generatedPanel('StudioAnimatedBackdrop'),xpos:0,ypos:0,wide:'f0',tall:480,zpos:-192,visible:1,enabled:1,scaleImage:1,mouseinputenabled:0,keyboardinputenabled:0,image:S.menuAnimation});
 if(menuTexture()){ 
  extra+=block(generatedPanel('StudioBackdrop'),{ControlName:'ImagePanel',fieldName:generatedPanel('StudioBackdrop'),xpos:0,ypos:0,wide:'f0',tall:480,zpos:-190,visible:1,enabled:1,scaleImage:1,mouseinputenabled:0,image:generatedMaterial('studio_background')});
 }
 if(S.showPlayers&&isStock()){
   const order=[1,3,0,4,2],guns=['','scattergun','sniperrifle','rocketlauncher','grenadelauncher','syringegun','minigun','flamethrower','revolver','shotgun'];
   S.slots.forEach((v,i)=>{if(v)extra+=db.cards[i]});
   order.forEach((slot,index)=>{
    const v=S.slots[slot];if(!v)return;
    const gun='c_'+guns[v],path='models/weapons/c_models/'+(v===1?'':gun+'/')+gun+'.mdl';
    extra+=db.cards[index+5].replace(/\w+3D/g,generatedPanel('StudioClass')+slot).replace(/models\/player\/[^"]+/, 'models/player/'+(v===4?'demo':db.names[v].toLowerCase())+'.mdl').replace(/models\/weapons\/[^"]+/,path);
   });
  }
 if(extra)extra=containerRes(generatedPanel('StudioMenuArt'),extra);
 if(hasGraphics('Pause'))extra+=containerRes(generatedPanel('StudioPauseArt'),block(generatedPanel('StudioPauseBackdrop'),{ControlName:'ImagePanel',fieldName:generatedPanel('StudioPauseBackdrop'),xpos:0,ypos:0,wide:'f0',tall:480,visible:1,enabled:1,scaleImage:1,mouseinputenabled:0,image:generatedMaterial('studio_pause')}));
 extra+=S.buttons.map(buttonRes).join('')+S.buttons.map(popupRes).join('');
 const res=s.slice(0,root.close)+extra+s.slice(root.close);parseKv(res);return res;
}
function validate(p,localDraft=false){
 migrateDesign(p);if(p&&!Object.hasOwn(p,'hudName'))p.hudName='MyCustomHud';if(!validHudName(p?.hudName))throw Error('Use a HUD name of 1–64 letters, numbers, spaces, underscores or hyphens; avoid Windows reserved names.');if(p&& !Object.hasOwn(p,'showPlayers'))p.showPlayers=true;if(!p||typeof p.showPlayers!=='boolean'||p.version!==2||!sizes.includes(p.screen)||!['photo','stage','overlay'].includes(p.mode)||!['cover','contain','stretch','tile','center'].includes(p.fit))throw Error('Invalid HUD Studio design.');
 if(!Array.isArray(p.slots)||p.slots.length!==5||!p.slots.every(x=>Number.isInteger(x)&&x>=0&&x<=9))throw Error('Check the five class slots.');
 if(!p.files||typeof p.files!=='object'||Array.isArray(p.files))throw Error('Invalid resource list.');
 if(!Array.isArray(p.buttons)||p.buttons.length>32)throw Error('Limit the menu to 32 custom buttons.');
 const color=c=>/^#[0-9a-f]{6}$/i.test(c),num=(v,a,b)=>Number.isInteger(v)&&v>=a&&v<=b;
 if(!color(p.matte)||![p.panX,p.panY,p.dim,p.opacity].every(x=>num(x,0,100)))throw Error('Invalid background settings.');
 if(typeof p.image!=='string'||(p.image&&!/^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/.test(p.image))||(p.mode!=='stage'&&!p.image))throw Error('Choose a PNG, JPEG or WebP background.');
 for(const [i,b] of p.buttons.entries()){
  if(!['Menu','Pause'].includes(buttonPageOf(b)))throw Error('Invalid button page.');checkIcon(b);if(b.opacity!=null&&(!Number.isInteger(b.opacity)||b.opacity<0||b.opacity>100))throw Error('Invalid button opacity.');if(!clean(b.label,48)||!clean(b.font)||!num(b.action,0,custom)||typeof b.cmd!=='string'||typeof b.show!=='boolean'||![b.bg,b.fg,b.hover,b.over,b.border].every(color)||![b.alpha,b.textAlpha,b.edgeAlpha].every(v=>num(v,0,100))||!num(b.edge,0,5)||!num(b.w,24,1200)||!num(b.h,12,200)||!num(b.x,-1200,1200)||!num(b.y,0,479))throw Error('Check button '+(i+1)+' label, size or colors.');
  if(b.popup)checkPopup(b,localDraft||!b.show);if(b.show&&!localDraft){if(!b.popup)action(b);const [w,h]=p.screen.split('x').map(Number);const half=w*240/h;if(b.x < -half-1 || b.x+b.w>half+1 || b.y+b.h>480)throw Error('Move '+b.label+' inside the screen or hide it.');}
 }
 checkArt(p);checkQuickReticle(p);checkLocalization(p);checkStockImages(p);checkStockGeometry(p);checkStockHidden(p);checkGameBackgrounds(p);checkDecorationBackups(p);
 if(p.fontData&&(typeof p.fontData!=='string'||p.fontData.length>11000000||!clean(p.family,80)||fontName(bytes(p.fontData))!==p.family))throw Error('Invalid font.');
 for(const [f,t] of Object.entries(p.files)){
  if(!Object.hasOwn(db.files,f)||typeof t!=='string'||!t.trim())throw Error('Unsupported resource file.');
  if(f.endsWith('.res')&&!db.bad.includes(f))parseKv(t);
 }
 checkVisualUploads(p);checkVisualSounds(p);checkAnimatedTextures(p);checkThemeMaterials(p)
}
const sizes=['1920x1080','2560x1440','3840x2160','1600x900','1280x720','1024x576','1920x1200','1280x1024','1024x768','2560x1080','3440x1440'];
function fitted(ctx,img,w,h,p){
 const iw=img.naturalWidth,ih=img.naturalHeight;
 ctx.fillStyle=p.matte;ctx.fillRect(0,0,w,h);
 if(p.fit==='tile'){
  ctx.save();ctx.translate((p.panX-50)*iw/100,(p.panY-50)*ih/100);
  ctx.fillStyle=ctx.createPattern(img,'repeat');ctx.fillRect(-iw,-ih,w+2*iw,h+2*ih);ctx.restore();
 }else{
  const k=p.fit==='center'?1:p.fit==='cover'?Math.max(w/iw,h/ih):Math.min(w/iw,h/ih);
  const a=p.fit==='stretch'?w:iw*k,b=p.fit==='stretch'?h:ih*k;
  ctx.drawImage(img,(w-a)*p.panX/100,(h-b)*p.panY/100,a,b);
 }
 ctx.fillStyle='rgba(0,0,0,'+p.dim/100+')';ctx.fillRect(0,0,w,h);
}
function texture(target='Menu'){
 const [w,h]=S.screen.split('x').map(Number),tw=w>2048?4096:2048,th=tw===4096?1024:2048;
 const cv=document.createElement('canvas');cv.width=tw;cv.height=th;
 const c=composite(cv,target,w,h,tw,th);
 return encodePixels(c,tw,th,target);
}
function encodePixels(c,tw,th,target=null){
 const rgba=c.getImageData(0,0,tw,th).data;
 const out=new Uint8Array(80+rgba.length),v=new DataView(out.buffer);
 for(const [o,n] of [[0,0x00465456],[4,7],[8,2],[12,80],[20,0x2300],[52,12],[57,0xffffffff]])v.setUint32(o,n,true);
 for(const [o,n] of [[16,tw],[18,th],[24,1],[63,1]])v.setUint16(o,n,true);
 out[56]=1;
 const a=target==='Menu'&&!hasGraphics('Menu')?(S.mode==='overlay'?Math.round(255*S.opacity/100):255):null;
 for(let i=0;i<rgba.length;i+=4){out[i+80]=rgba[i+2];out[i+81]=rgba[i+1];out[i+82]=rgba[i];out[i+83]=a??rgba[i+3]}
 return out;
}
const enc=new TextEncoder(),bytes=b=>{const s=atob(b),a=new Uint8Array(s.length);for(let i=0;i<s.length;i++)a[i]=s.charCodeAt(i);return a};
const table=Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0});
function crc(a){let x=-1;for(const b of a)x=(x>>>8)^table[(x^b)&255];return (x^-1)>>>0}
function zip(files,map){
 const local=[],central=[];let offset=0,len=0;
 const header=(n,items)=>{const a=new Uint8Array(n),v=new DataView(a.buffer);for(const [o,k,s] of items)v[s===2?'setUint16':'setUint32'](o,k,true);return a};
  const packed={...files};delete packed['maps/zz_podium_live.bsp'];
  if(usesShowcaseMap()){if(!map)throw Error('Missing showcase map for the equipped display.');packed['maps/zz_podium_live.bsp']=null}
  for(const [f,source] of Object.entries(packed)){
  const name=enc.encode(S.hudName+'/'+f);
  const a=source===null?map.subarray(10,-8):typeof source==='string'?enc.encode(source):source;
  const tail=source===null?new DataView(map.buffer,map.byteOffset+map.length-8):null;
  const sum=tail?tail.getUint32(0,true):crc(a),size=tail?tail.getUint32(4,true):a.length;
  const parts=[[4,20,2],[6,2048,2],[8,tail?8:0,2],[12,33,2],[14,sum],[18,a.length],[22,size],[26,name.length,2]];
  const h=header(30,[[0,0x04034b50],...parts]);
  const c=header(46,[[0,0x02014b50],[4,20,2],...parts.map(([o,...rest])=>[o+2,...rest]),[42,offset]]);
  local.push(h,name,a);central.push(c,name);offset+=h.length+name.length+a.length;len+=46+name.length;
 }
 return new Blob([...local,...central,header(22,[[0,0x06054b50],[8,central.length/2,2],[10,central.length/2,2],[12,len],[16,offset]])],{type:'application/zip'});
}
function compile(){
 validate(S);
 const files={};
  const showcase=usesShowcaseMap();
  for(const [f,b] of Object.entries({...db.fixed,...db.customAssets})){
   if(!showcase&&f==='scripts/vscripts/podium_live.nut')continue;
   if(!showcase&&f==='cfg/autoexec.cfg'){
    const source=new TextDecoder().decode(bytes(b));files[f]=source.replace(/^echo \[PodiumFive\] Loading zz_podium_live\r?\n/gm,'').replace(/^map_background zz_podium_live\r?\n?/gm,'')
   }else files[f]=bytes(b)
  }
 for(const f of [...required,...(db.customResources||[]),...Object.keys(S.files)])files[f]=file(f);
 files[MAIN]=compileMenu();
 files[GM]=compileVisibility();
 if(hasGraphics('Pause')){
  files['materials/vgui/'+generatedMaterial('studio_pause')+'.vmt']='"UnlitGeneric"\n{\n "$basetexture" "vgui/'+generatedMaterial('studio_pause')+'"\n "$translucent" "1"\n "$ignorez" "1"\n "$vertexalpha" "1"\n}\n';
  files['materials/vgui/'+generatedMaterial('studio_pause')+'.vtf']=texture('Pause')
 }
 if(S.fontData){files[SCHEME]=addFont(files[SCHEME],S.family);files['resource/fonts/studio-custom.ttf']=bytes(S.fontData)}
 if(showcase)files['scripts/vscripts/podium_roster.nut']='slots = ['+S.slots.join(',')+']\n';
 for(const g of S.graphics)if(g.visible&&g.src&&!decals.get(g.src))throw Error('Wait for layer images to finish loading.');
 exportIcons(files);exportStockImages(files);exportLocalization(files);
 exportGameplay(files);exportQuickReticle(files);
 if(menuTexture()){
  if(S.mode!=='stage'&&!image)throw Error('Wait for your background to load.');
  files['materials/vgui/'+generatedMaterial('studio_background')+'.vmt']='"UnlitGeneric"\n{\n "$basetexture" "vgui/'+generatedMaterial('studio_background')+'"\n "$translucent" "1"\n "$ignorez" "1"\n "$vertexcolor" "1"\n "$vertexalpha" "1"\n}\n';
  files['materials/vgui/'+generatedMaterial('studio_background')+'.vtf']=texture();
 }
 exportVisualUploads(files);exportVisualSounds(files);exportAnimatedTextures(files);exportThemeMaterials(files);
 // Preserve raw imported includes and original conditional source when untouched.
 for(const [f,source] of Object.entries(db.customOriginalResources||{}))if(files[f]===db.files[f]&&!Object.hasOwn(S.files,f))files[f]=source;
 const infoText=files['info.vdf'] instanceof Uint8Array?new TextDecoder().decode(files['info.vdf']):files['info.vdf'];
 files['info.vdf']=typeof infoText==='string'&&/^\s*"[^"\r\n]+"\s*\{/m.test(infoText)?infoText.replace(/^\s*"[^"\r\n]+"(?=\s*\{)/m,'"'+S.hudName+'"'):'"'+S.hudName+'"\n{\n "ui_version" "3"\n}\n';
 return files;
}
function fontName(bytesIn){
 const d=new DataView(bytesIn.buffer,bytesIn.byteOffset,bytesIn.byteLength);
 const n=i=>d.getUint16(i),u=i=>d.getUint32(i);
 if(u(0)!==65536&&u(0)!==0x74727565)throw Error('Choose a TrueType font with .ttf extension.');
 for(let i=0;i<n(4);i++){
  const t=12+16*i;if(u(t)!==0x6e616d65)continue;
  const start=u(t+8),offset=start+n(start+4);
  for(const lang of [1033,null])for(let j=0;j<n(start+2);j++){
   const r=start+6+j*12;
   if(![0,3].includes(n(r))||n(r+6)!==1||(lang&&n(r+4)!==lang))continue;
   const a=offset+n(r+10),s=new TextDecoder('utf-16be').decode(bytesIn.subarray(a,a+n(r+8))).trim();
   if(clean(s,80))return s;
  }
 }
 throw Error('Could not read the font family.');
}
function addFont(s,family){
 const list=findBlock(parseKv(s),'CustomFontFiles');if(!list)throw Error('Missing CustomFontFiles.');
 const id=1+Math.max(0,...list.entries.map(e=>Number(e.name||e.key)||0));
 return s.slice(0,list.close)+block(String(id),{font:'resource/fonts/studio-custom.ttf',name:family})+s.slice(list.close);
}

const $=id=>document.getElementById(id),canvas=$('view'),ctx=canvas.getContext('2d');
const specialEditorTabs=['Screens','Text','Customize'];
const advancedEditorTab=t=>['Resources','Colors','Typography',...specialEditorTabs].includes(t);
const historyBack=[],future=[],art={},buttons=['Buttons','Players','Background','Layers'],tabs=[...buttons,'Gameplay','Menu & pause','Colors','Typography','Resources',...specialEditorTabs];
let tab='Buttons',sel=0,layer=0,role=1,pause=false,guide=false,res=LAY,blockId=0,filter='',draft=false,hover=-1,moving=null,hits=[],W,H=480,scale=1,dirty=false,mode='CTF',photoSrc='',lastTab='Gameplay';
const el=(tag,txt,cls='')=>{let n=document.createElement(tag);if(txt!=null)n.textContent=txt;if(cls)n.className=cls;return n};
const add=(root,...nodes)=>{root.append(...nodes);return root},row=(...n)=>add(el('div',null,'row'),...n),grid=(...n)=>add(el('div',null,'grid'),...n),hint=t=>el('div',t,'hint'),title=t=>el('h3',t),fileLabel=t=>el('div',t,'file');
function btn(t,fn,cls=''){let b=el('button',t,cls);b.onclick=fn;return b}
function field(name,control){return add(el('label',name),control)}
function input(v,fn,type='text',min,max,step=1){
 const n=el('input');n.type=type;if(min!=null)n.min=min;if(max!=null)n.max=max;n.step=step;n.value=v;
 n.onchange=()=>{const x=type==='number'||type==='range'?clamp(Math.round(Number(n.value)),min,max):n.value;fn(x)};return n;
}
function select(items,value,fn){
 const s=el('select');for(const opt of items){const [v,t]=Array.isArray(opt)?opt:[opt,opt];s.add(new Option(t,v))}s.value=value;s.onchange=()=>fn(s.value);return s;
}
function noticeStudio(text,fail=false){$('msg').textContent=text;$('msg').style.color=fail?'#ffa18d':''}
function warn(e){noticeStudio(e.message||str(e),true)}
function snapshot(){return {...S,quickReticle:{...S.quickReticle},visualUploads:{...S.visualUploads},visualSounds:{...S.visualSounds},animatedTextures:{...S.animatedTextures},themeMaterials:{...S.themeMaterials},stockUploads:{...S.stockUploads},stockSamples:{...S.stockSamples},stockGeometry:{...S.stockGeometry},stockHidden:{...S.stockHidden},gameBackgrounds:{...S.gameBackgrounds},decorationBackups:{...S.decorationBackups},graphics:S.graphics.map(g=>({...g})),slots:[...S.slots],buttons:S.buttons.map(b=>b.popup?{...b,popup:{...b.popup,items:b.popup.items.map(x=>({...x}))}}:{...b}),files:{...S.files}}}
function remember(before){historyBack.push(before);if(historyBack.length>50)historyBack.shift();future.length=0;dirty=true}
function change(fn,note='Design changed'){
 const before=snapshot();try{fn();remember(before);noticeStudio(note);render()}catch(e){S=before;render();warn(e)}
}
function leave(){return !draft||confirm('Discard unapplied resource text?')}
function go(t){if(!leave())return;clearPageSelection();if(t==='Gameplay')scene='Gameplay';else if(['Buttons','Players','Background','Menu & pause'].includes(t))scene='Menu';draft=false;tab=t;$('inspect').scrollTop=0;document.querySelector('section').scrollTop=0;sel=t==='Layers'?S.graphics.findLastIndex(g=>g.scene===scene):0;filter='';if(!advancedEditorTab(tab))lastTab=tab;render();autosave()}
function historyStep(from,to){if(!from.length||!leave())return;draft=false;clearPageSelection();to.push(snapshot());S=from.pop();dirty=true;render();noticeStudio('Design updated')}
function download(blob,name){const a=el('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000)}
function loadImage(src){return new Promise((ok,no)=>{const a=new Image();a.onload=()=>ok(a);a.onerror=()=>no(Error('Image could not be decoded.'));a.src=src})}
function loadPhoto(){
 if(photoSrc===S.image)return;photoSrc=S.image;image=null;
 const src=photoSrc;if(src)loadImage(src).then(img=>{if(src===S.image){image=img;draw();populateStack()}}).catch(warn);
}
const pfile=UI+'hudplayerhealth.res',afile=UI+'hudammoweapons.res',score=UI+'scoreboard.res';
const genericMeterDefs=[
 ['cleaver','Scout cleaver',1,'Cleaver'],['demoman','Demoman heads / shared kill count',4,'Heads'],['engineer','Engineer revenge crits',9,'Crits'],
 ['halloweensouls','Halloween souls',1,'Souls'],['heavy','Heavy weapon meter',6,'Rage'],['kartcharge','Halloween kart charge',1,'Charge'],
 ['killstreak','Killstreak counter',1,'Killstreak'],['organs','Organ counter',5,'Organs'],['particlecannon','Soldier Cow Mangler',3,'Charge'],
 ['pomson','Engineer Pomson',9,'Charge'],['powerupbottle','Power-up canteen',1,'Charges'],['pyro','Pyro shared weapon meter',7,'Charge'],
 ['raygun','Soldier energy weapon',3,'Charge'],['sapper','Spy Sapper',8,'Charge'],['scout','Scout drink / shared recharge',1,'Drink'],
 ['sniper','Sniper heads',2,'Heads'],['sniperfocus','Sniper focus',2,'Focus'],['sodapopper','Scout Soda Popper',1,'Hype'],
 ['spy','Spy shared counter',8,'Crits'],['spyknife','Spy knife recharge',8,'Recharge']
];
const game=[
 ['Health',pfile,'HudPlayerHealth','health'],['Class portrait',UI+'hudplayerclass.res','PlayerStatusClassImage','class'],
 ['Ammo',LAY,'HudWeaponAmmo','ammo'],['Chat',UI+'basechat.res','HudChat','chat'],['Kill feed',LAY,'HudDeathNotice','feed'],['Round timer',UI+'hudmatchstatus.res','ObjectiveStatusTimePanel','timer'],
 ['Shared item meter (base)',UI+'huditemeffectmeter.res','HudItemEffectMeter','meter',1,'Ball'],['Medic charge',LAY,'HudMedicCharge','medic',5],
 ['Stickybombs',LAY,'HudDemomanPipes','pipes',4],['Sticky launch charge',LAY,'HudDemomanCharge','shield',4],
 ['Engineer buildings',LAY,'BuildingStatus_Engineer','building',9],['Spy disguise',LAY,'DisguiseStatus','disguise',8],
 ['Bow charge',LAY,'HudBowCharge','bow',2],['King of the Hill',LAY,'HudKothTimeStatus','koth'],
 ['Team status',UI+'hudmatchstatus.res','TeamStatus','teams'],['Damage numbers',LAY,'CDamageAccountPanel','damage'],['Crosshair',LAY,'HudCrosshair','cross'],
 ['Target ID',LAY,'CMainTargetID','target'],['CTF objectives',UI+'hudobjectiveflagpanel.res','ObjectiveStatusFlagPanel','flag'],
 ['Metal',LAY,'CHudAccountPanel','metal',9],
 ['Health background',pfile,'PlayerStatusHealthImageBG','healthBg'],
 ['Ammo background',afile,'HudWeaponAmmoBG','ammoBg'],
 ['Class portrait background',UI+'hudplayerclass.res','PlayerStatusClassImageBG','classBg'],
 ...genericMeterDefs.map(([id,name,who,sample])=>[name,UI+'huditemeffectmeter_'+id+'.res','HudItemEffectMeter','meter',who,sample])
];
const meterBackgroundDefs=game.flatMap((l,i)=>{
 if(l[3]==='meter')return [[l[0]+' background',l[1].endsWith('_pyro.res')?game[6][1]:l[1],'ItemEffectMeterBG','meterBg',l[4],i]];
 if(l[3]==='medic')return [[l[0]+' background',UI+'hudmediccharge.res','Background','meterBg',l[4],i]];
 if(l[3]==='pipes')return [[l[0]+' background',UI+'huddemomanpipes.res','background','meterBg',l[4],i]];
 return []
});
game.push(...meterBackgroundDefs);
const menu=[
 ['News',MAIN,'MOTD_ShowButtonPanel','top',''],['Loadout',MAIN,'CharacterSetupButton','top','LOADOUT'],['Store',MAIN,'GeneralStoreButton','top','STORE'],['Settings',MAIN,'SettingsButton','top',''],
 ['Play',DASH,'FindAGameButton','top','PLAY'],['Quit',DASH,'QuitButton','top',''],['Resume',DASH,'ResumeButton','top','RESUME'],['Disconnect',DASH,'DisconnectButton','top','DISCONNECT'],['News panel',MAIN,'MOTD_Panel','news']
];
const list=()=>stockPages[tab]||(tab==='Menu & pause'?menu:game);
// Older designs may intentionally omit stock blocks using the source editor.
const requiredControls=()=>[...game.filter(l=>!gameBackgroundLayer(l)&&!['timer','teams','flag','metal','meter','meterBg','speedometer'].includes(l[3])),...menu.slice(0,9)];
function layerBlock(l){const imported=importedNativeBackground(l);if(imported)return imported.node;return /^mode(?:Root|Frame|Native|Runtime)$/.test(l[3])?contextModeNode(l):/^round/.test(l[3])?contextRoundNode(l):/^special/.test(l[3])?contextSpecialNode(l):/^inspection/.test(l[3])?contextInspectionNode(l):l[1]===contextBackpackFile?contextBackpackNode(l):l[1]===contextCraftingFile?contextCraftingNode(l):contextJoinNames.some(k=>l[1]===contextJoinFiles[k])?contextJoinNode(l):dashboardLayer(l)?characterNavNode(l):l[1]===score?(l[3]==='stat'?statNodes(l[2]).find(Boolean):scoreNode(l[2])):[characterFile,classPickerFile,equipmentFile,itemPickerFile].includes(l[1])?scoreFind(tree(l[1]),l[2]):findBlock(tree(l[1]),l[2])}
function hasControl(l){return !!layerBlock(l)}
function info(l){const b=layerBlock(l);if(!b)throw Error('Missing '+l[2]);return b}
function num(v,total,size=0){
 v=str(v).trim();
 const m=v.match(/^(cs|rs|p)([+-]?[\d.]+)([+-][\d.]+)?$/);
 if(m){
  const [,type,factor,offset]=m;
  return (type==='p'?total*px(factor):type==='cs'?total/2+size*px(factor):total-size*px(factor))+px(offset)
 }
 return v.startsWith('c')?total/2+px(v.slice(1)):v.startsWith('r')||v.startsWith('f')?total-px(v.slice(1)):px(v)
}
function controlParent(l){
 if(l[3]==='speedometer')return nativeSpeedometerParent(l);
 if(globalThis.__studioAssetPack&&menu.includes(l))return nativeMenuParent(l);
 if(stockPages[tab]&&stockPages[tab].includes(l))return stockParent(l);
 if(l[3]==='meterBg')return pos(game[l[5]]);
 if(l[3]==='healthBg')return pos(game[0]);
 if(l[3]==='ammoBg')return pos(game[2]);
 if(l[3]==='classBg')return controlParent(game[1]);
 if(l[1]===DASH)return localRect(findBlock(tree(DASH),'TopBar'),localRect(findBlock(tree(DASH),'MMDashboard')));
 if(l[3]==='class')return localRect(findBlock(tree(l[1]),'HudPlayerClass'),gameLayoutRect(findBlock(tree(LAY),'HudPlayerStatus')));
 if(l[3]==='health')return gameLayoutRect(findBlock(tree(LAY),'HudPlayerStatus'));
 if(['teams','timer'].includes(l[3]))return gameLayoutRect(findBlock(tree(LAY),'HudMatchStatus'));
 if(l[3]==='flag')return gameLayoutRect(findBlock(tree(LAY),'HudObjectiveStatus'));
 return [0,0,W,H]
}
function pos(l){const imported=importedNativeBackground(l);if(imported)return gameResourceRect(imported.file,imported.node,controlParent(l));if(l[3]==='speedometer')return nativeSpeedometerPos(l);if(globalThis.__studioAssetPack&&menu.includes(l))return nativeMenuRect(l,scene);if(contextLayerInPage(l))return contextPagePos(l);if(l[1]===score)return l[3]==='stat'?statRect(l[2]):scoreRect(info(l));if(dashboardLayer(l))return characterNavRect(l);if(l[1]===LAY&&game.includes(l))return gameLayoutRect(info(l));return l[3]==='meter'&&l[1].endsWith('_pyro.res')?meterParentRect(l):localRect(info(l),controlParent(l))}
function anchor(v,total,size,raw){const n=Math.round(v);return raw.startsWith('r')?'r'+Math.round(total-v):raw.startsWith('c')?'c'+Math.round(v-total/2):str(n)}
function css(v,fallback='#e8dfca'){
 const root=tree(SCHEME),colors=findBlock(root,'Colors'),settings=findBlock(root,'BaseSettings');
 for(let i=0;v&&i<6;i++){
  if(/^\d+\s+\d+\s+\d+/.test(v)){
   const a=v.trim().split(/\s+/).map(Number);
   if(a.every(Number.isFinite))return 'rgba('+a.slice(0,3).join(',')+','+((a[3]??255)/255)+')'
  }
  v=quickPaletteColorValue(v)||val(colors,v,val(settings,v))
 }
 return fallback
}
function asHex(v){const c=css(v,'rgba(239,235,222,1)').match(/\d+/g);return '#'+c.slice(0,3).map(n=>(+n).toString(16).padStart(2,'0')).join('')}
function box(x,y,w,h,c){ctx.fillStyle=c;ctx.fillRect(x,y,w,h)}
function text(t,x,y,size,c='#fff',max=900,align='center',font=''){ctx.fillStyle=c;ctx.font=canvasFont(font,size);ctx.textAlign=align;ctx.textBaseline='middle';ctx.fillText(t,x,y,max)}
function line(x,y,w,h,c='#f7d254'){ctx.strokeStyle=c;ctx.lineWidth=1;ctx.strokeRect(x,y,w,h)}
function hit(kind,i,x,y,w,h,active){
 if(pageSelection!==null)active=pageLayerSelected(kind,i);
 hits.push({kind,i,x,y,w,h});if(guide||active)line(x-1,y-1,w+2,h+2,active?'#ffdc62':'#ffffff65')
}
function cover(img,x,y,w,h){const k=Math.max(w/img.width,h/img.height);ctx.save();ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();ctx.drawImage(img,x+(w-img.width*k)/2,y+(h-img.height*k)/2,img.width*k,img.height*k);ctx.restore()}
const types=['Rectangle','Rounded','Ellipse','Triangle','Diamond','Hexagon','Star','Text'];
const blends=['source-over','multiply','screen','overlay','darken','lighten','color-dodge','color-burn','hard-light','soft-light','difference','exclusion','hue','saturation','color','luminosity','lighter'];
const artTargets=['Menu','Pause','Gameplay'];
const defaultsArt=()=>({graphics:[],gear:'loadout',snap:true,grid:false,step:8});
const isStock=()=>true;
const usesShowcaseMap=()=>false;
const hasGraphics=target=>S.graphics.some(g=>g.scene===target&&g.visible);
const menuTexture=()=>S.mode!=='stage'||hasGraphics('Menu');
const decals=new Map(),drawing=document.createElement('canvas'),photoBuffer=document.createElement('canvas');
let scene='Menu',clipArt=null;
function prepareImages(){
 const need=new Set([...S.graphics.map(x=>x.src).filter(Boolean),...Object.values(S.stockUploads||{}),...Object.values(S.stockSamples||{}).filter(validSrc),...visualUploadSources()]);
 for(const k of decals.keys())if(!need.has(k))decals.delete(k);
 for(const src of need)if(!decals.has(src)){
  decals.set(src,null);loadImage(src).then(img=>{if(decals.has(src)){decals.set(src,img);if(tab==='Screens'){if(!draft)mountVisualResources(detail)}else{draw();populateStack()}}}).catch(warn)
 }
}
function checkArt(p){
 for(const [k,v] of Object.entries(defaultsArt()))if(!Object.hasOwn(p,k))p[k]=v;
 if(!['stock','loadout'].includes(p.gear)||!Array.isArray(p.graphics)||p.graphics.length>64||![4,8,12,16,24,32,48].includes(p.step)||!['grid','snap'].every(k=>typeof p[k]==='boolean'))throw Error('Check the grid, gear and layer settings.');
 let total=p.image.length;
 for(const g of p.graphics){
  if(g.fillOpacity!=null&&(!Number.isInteger(g.fillOpacity)||g.fillOpacity<0||g.fillOpacity>100))throw Error('Invalid layer fill.');
  if(!artTargets.includes(g.scene)||!types.includes(g.type)||!blends.includes(g.blend)||!clean(g.name,80)||typeof g.text!=='string'||g.text.length>150||!['visible','locked'].every(k=>typeof g[k]==='boolean')||!['fill','fit','stretch','tile'].includes(g.fit)||![g.fill,g.stroke].every(c=>/^#[0-9a-f]{6}$/i.test(c)))throw Error('Invalid layer settings.');
  for(const [k,a,b] of [['x',-2048,2048],['y',-1000,1000],['w',2,2048],['h',2,1000],['angle',-180,180],['opacity',0,100],['radius',0,500],['edge',0,60],['size',4,300]])if(!Number.isInteger(g[k])||g[k]<a||g[k]>b)throw Error('Check '+g.name+' '+k);
  if(typeof g.src!=='string'||g.src&&!/^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/.test(g.src))throw Error('Unsupported layer image.');
  total+=g.src.length;
 }
 if(total>90000000)throw Error('Use smaller images to bring the design below 67 MB of artwork.');
}
function shapePath(c,g){
 const w=g.w,h=g.h; c.beginPath();
 if(g.type==='Ellipse')c.ellipse(0,0,w/2,h/2,0,0,Math.PI*2);
 else if(g.type==='Rounded')c.roundRect(-w/2,-h/2,w,h,Math.min(w/2,h/2,g.radius));
 else if(['Star','Triangle','Hexagon','Diamond'].includes(g.type)){
  const count={Star:10,Triangle:3,Hexagon:6,Diamond:4}[g.type],pts=[];
  for(let i=0;i<count;i++){const t=2*Math.PI*i/count-Math.PI/2,r=g.type==='Star'&&i%2?.46:1;pts.push([Math.cos(t)*r,Math.sin(t)*r])}
  const min=axis=>Math.min(...pts.map(v=>v[axis])),max=axis=>Math.max(...pts.map(v=>v[axis]));
  pts.forEach(([x,y],i)=>c[i?'lineTo':'moveTo'](w*((x-min(0))/(max(0)-min(0))-.5),h*((y-min(1))/(max(1)-min(1))-.5)));
 }else c.rect(-w/2,-h/2,w,h);
 c.closePath()
}
function paintGraphic(c,g,wide){
 c.save();c.translate(wide/2+g.x+g.w/2,g.y+g.h/2);c.rotate(g.angle*Math.PI/180);
 const full=g.opacity/100,fill=full*(g.fillOpacity??100)/100;c.globalAlpha=fill;c.globalCompositeOperation=g.blend;c.strokeStyle=g.stroke;c.fillStyle=g.fill;c.lineWidth=g.edge||1;c.lineJoin='round';
 setupGradient(c,g);
 if(g.type==='Text'){
  c.font=g.size+'px Barlow, sans-serif';c.textAlign='center';c.textBaseline='middle';
  if(g.edge){c.globalAlpha=full;c.strokeText(g.text,0,0,g.w);c.globalAlpha=fill}c.fillText(g.text,0,0,g.w)
 }else{
  shapePath(c,g);const img=decals.get(g.src);
  if(img){
   c.save();c.clip();c.translate(-g.w/2,-g.h/2);
   if(g.fit==='tile'){c.fillStyle=c.createPattern(img,'repeat');c.fillRect(0,0,g.w,g.h)}
   else{
    const k=(g.fit==='fit'?Math.min:Math.max)(g.w/img.width,g.h/img.height),w=g.fit==='stretch'?g.w:img.width*k,h=g.fit==='stretch'?g.h:img.height*k;
    c.drawImage(img,(g.w-w)/2,(g.h-h)/2,w,h)
   }
   c.restore()
  }else if(!g.src)c.fill();
  if(g.edge){c.globalAlpha=full;c.stroke()}
 }
 c.restore()
}
function composite(cv,sceneName,w,h,tw=w,th=h){
 if(cv.width!==tw||cv.height!==th){cv.width=tw;cv.height=th}
 const c=cv.getContext('2d');c.resetTransform();c.clearRect(0,0,tw,th);
 if(sceneName==='Menu'&&S.mode!=='stage'&&image){
  if(photoBuffer.width!==w||photoBuffer.height!==h){photoBuffer.width=w;photoBuffer.height=h}
  fitted(photoBuffer.getContext('2d'),image,w,h,S);
  c.save();c.globalAlpha=S.mode==='overlay'?S.opacity/100:1;c.drawImage(photoBuffer,0,0,tw,th);c.restore();
 }
 c.setTransform(tw*h/(w*480),0,0,th/480,0,0);
 for(const g of S.graphics)if(g.visible&&g.scene===sceneName)paintGraphic(c,g,w*480/h);
 return c
}
function showGraphics(target){
 if(target==='Menu'?!menuTexture():!hasGraphics(target))return;
 composite(drawing,target,canvas.width,canvas.height);ctx.drawImage(drawing,0,0,W,H)
}
function exportGameplay(files){
 if(!hasGraphics('Gameplay'))return;
 const f=UI+'hudplayerclass.res',s=file(f),end=parseKv(s).entries.find(x=>x.type==='block').close;
 const img=block(generatedPanel('StudioGameplayArt'),{ControlName:'ImagePanel',fieldName:generatedPanel('StudioGameplayArt'),xpos:0,ypos:0,wide:'f0',tall:480,zpos:-190,visible:1,enabled:1,scaleImage:1,mouseinputenabled:0,keyboardinputenabled:0,image:generatedMaterial('studio_gameplay')});
 files[f]=s.slice(0,end)+img+s.slice(end);parseKv(files[f]);
 files['materials/vgui/'+generatedMaterial('studio_gameplay')+'.vmt']='"UnlitGeneric"\n{\n "$basetexture" "vgui/'+generatedMaterial('studio_gameplay')+'"\n "$translucent" "1"\n "$ignorez" "1"\n "$vertexcolor" "1"\n "$vertexalpha" "1"\n}\n';
 files['materials/vgui/'+generatedMaterial('studio_gameplay')+'.vtf']=texture('Gameplay')
}
function snap(n,bypass=false){return S.snap&&!bypass?Math.round(n/S.step)*S.step:Math.round(n)}
function drawGrid(){
 if(!S.grid&&!(moving&&S.snap))return;
 ctx.save();ctx.lineWidth=1/scale;
 for(let i=-Math.floor(W/(2*S.step));i<=W/(2*S.step);i++){
  const x=W/2+i*S.step;ctx.strokeStyle=i===0?'#ffde6eab':i%4?'#ffffff24':'#ffffff53';ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,H);ctx.stroke()
 }
 for(let y=0;y<=H;y+=S.step){ctx.strokeStyle=y%(S.step*4)?'#ffffff24':'#ffffff53';ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(W,y);ctx.stroke()}
 ctx.restore()
}
function bounds(g){return {kind:'Layers',i:S.graphics.indexOf(g),x:W/2+g.x,y:g.y,w:g.w,h:g.h}}
function picked(x,y,target=scene){
 for(let i=S.graphics.length-1;i>=0;i--){
  const g=S.graphics[i];if(g.scene!==target||!g.visible||g.locked)continue;
  const dx=x-W/2-g.x-g.w/2,dy=y-g.y-g.h/2,t=g.angle*Math.PI/180;
  if(Math.abs(dx*Math.cos(t)+dy*Math.sin(t))<=g.w/2&&Math.abs(dy*Math.cos(t)-dx*Math.sin(t))<=g.h/2)return bounds(g)
 }
}
function selectedOutline(){
 const g=S.graphics[sel];if(!g||g.scene!==scene||!g.visible)return;
 const x=W/2+g.x;ctx.save();ctx.setLineDash([4,2]);line(x,g.y,g.w,g.h,g.locked?'#c2c2c2':'#ffdc62');ctx.restore();
 
}
function addGraphic(type='Rectangle',x=W/2,y=H/2,copy=null){
 change(()=>{
  if(S.graphics.length>=64)throw Error('A design supports up to 64 layers.');
  const w=type==='Text'?170:112,h=type==='Text'?48:72;
  const g=copy?{...copy,scene,locked:false,visible:true,name:(copy.name.slice(0,70)+' copy')}:{name:type+' '+(S.graphics.length+1),type,scene,w,h,fill:'#e5bf4c',stroke:'#171717',edge:0,radius:12,opacity:100,angle:0,size:28,text:'YOUR TEXT',blend:'source-over',src:'',fit:'fill',visible:true,locked:false};
  g.x=snap(x-W/2-g.w/2);g.y=snap(y-g.h/2);if(copy)delete g.chromeRole;clearPageSelection();S.graphics.push(g);sel=S.graphics.length-1;tab='Layers'
 })
}
function activeArt(){return S.graphics[sel]?.scene===scene?S.graphics[sel]:null}
function shiftArt(dir){
 const g=activeArt();if(!g||g.locked)return;
 const indices=S.graphics.map((x,i)=>x.scene===scene?i:-1).filter(i=>i>=0);
 const to=indices[clamp(indices.indexOf(sel)+dir,0,indices.length-1)];if(to===sel)return;
 change(()=>{S.graphics.splice(sel,1);S.graphics.splice(to,0,g);sel=to})
}
function duplicateArt(){const g=activeArt();if(g)addGraphic(g.type,W/2+g.x+g.w/2+S.step,g.y+g.h/2+S.step,g)}
function deleteArt(){if(activeArt()&&!activeArt().locked)change(()=>{S.graphics.splice(sel,1);sel=S.graphics.findLastIndex(g=>g.scene===scene)})}
function uploadArt(){
 const g=activeArt();if(!g||g.locked)return;
 const picker=el('input');picker.type='file';picker.accept='image/png,image/jpeg,image/webp';
 picker.onchange=async()=>{
  const f=picker.files[0];if(!f)return;
  try{
   if(f.size>16000000||!['image/png','image/jpeg','image/webp'].includes(f.type))throw Error('Choose a PNG, JPEG or WebP under 16 MB.');
   const src=await new Promise((ok,no)=>{const reader=new FileReader();reader.onload=()=>ok(reader.result);reader.onerror=no;reader.readAsDataURL(f)});
   const im=await loadImage(src);
   if(!S.graphics.includes(g))return;
   decals.set(src,im);change(()=>{g.src=src;checkArt(S)},'Image clipped to '+g.name)
  }catch(e){warn(e)}
 };picker.click()
}
function modeChoice(){
 const s=select([['off','Off (no showcase map)'],['stock','Stock models (no showcase map)']],S.showPlayers?'stock':'off',v=>change(()=>{S.showPlayers=v==='stock';S.gear='stock'}));
 return field('Player displays',s)
}
function layersPanel(){
 const g=activeArt();
 detail.append(hint('Right-click the canvas to add a shape here. Drag the yellow corner to resize. Hold Shift during a drag to keep proportions or move along one axis. Hold Alt for free movement.'),hint(scene!=='Gameplay'?'Blend modes combine artwork and the uploaded background. Live 3D models render separately.':'Gameplay art sits on the class panel. TF2 hides it when the panel is hidden. Blend modes apply within the artwork.'));
 if(!g){right.append(el('h2','Layers'),hint('Select any HUD element in the layer stack to edit its properties.'));return}
 const edit=(k,v)=>change(()=>{if(isMenuHeader(g))g.chromeRole='header';g[k]=v;checkArt(S)});
 const number=(l,k,min,max)=>field(l,input(g[k],v=>edit(k,v),'number',min,max));
 right.append(el('h2',isMenuHeader(g)?(scene==='Pause'?'Pause header':'Menu header'):'Layer'),row(btn(g.visible?'Hide':'Show',()=>edit('visible',!g.visible)),btn(g.locked?'Unlock':'Lock',()=>edit('locked',!g.locked))));
 if(g.locked){right.append(hint('Unlock to edit this layer.'));return}
 right.append(field('Name',input(g.name,v=>edit('name',v))),field('Shape',select(types,g.type,v=>edit('type',v))),grid(number('X from center','x',-2048,2048),number('Y from top','y',-1000,1000),number('Width','w',2,2048),number('Height','h',2,1000)),range(g,'angle','Rotation',-180,180,'°'));
 if(!g.src)right.append(field('Fill style',select([['solid','Solid'],['down','Fade to bottom'],['up','Fade to top'],['vignette','Vignette']],g.gradient||'solid',v=>edit('gradient',v))));
 if(g.type==='Rounded')right.append(number('Corner radius','radius',0,500));
 if(g.type==='Text')right.append(field('Text',input(g.text,v=>edit('text',v))),number('Font size','size',4,300));
 else{
  right.append(btn(g.src?'Replace image':'Add image to shape',uploadArt,'wide'));
  if(g.src)right.append(field('Image fit',select([['fill','Fill and crop'],['fit','Fit'],['stretch','Stretch'],['tile','Tile']],g.fit,v=>edit('fit',v))),btn('Clear image',()=>edit('src',''),'wide'))
 }
 if(!g.src||g.type==='Text')right.append(color(g,'fill','Fill'));
 right.append(grid(color(g,'stroke','Outline'),number('Width','edge',0,60)),field('Blend mode',select(blends.map(x=>[x,x==='source-over'?'Normal':x==='lighter'?'Add':x[0].toUpperCase()+x.slice(1).replace('-',' ')]),g.blend,v=>edit('blend',v))),range(g,'opacity','Opacity'),
 row(btn('Move up',()=>shiftArt(1)),btn('Move down',()=>shiftArt(-1))),row(btn('Duplicate',duplicateArt),btn('Delete',deleteArt,'danger')))
}

const iconDefaults=()=>({icon:'',display:'text',iconSize:16,iconColor:'#ffffff',iconAlpha:100});
const symbolList=[];
async function setupIcons(){
 for(const [style,f] of Object.entries(db.fa)){
  const face=await new FontFace('FA'+style,bytes(f.ttf).buffer).load();
  document.fonts.add(face);
  for(const name of Object.keys(f.icons))symbolList.push(style+'/'+name)
 }
 $('license').textContent=db.license;
}
function iconGlyph(id){
 const [style,name]=id.split('/');
 const code=db.fa[style]?.icons?.[name];
 if(!code||!Object.hasOwn(db.fa[style].icons,name))throw Error('Choose a Font Awesome icon.');
 return {style,name,glyph:String.fromCodePoint(parseInt(code,16))}
}
function iconNode(id){
 const {style,glyph}=iconGlyph(id),n=el('span',glyph,'glyph');n.style.fontFamily='FA'+style;n.setAttribute('aria-hidden','true');return n;
}
function checkIcon(b){
 for(const [key,d] of Object.entries(iconDefaults()))if(!Object.hasOwn(b,key))b[key]=d;
 if(!['icon','text','both'].includes(b.display)||typeof b.icon!=='string'||(b.icon&&!symbolList.includes(b.icon))||(!b.icon&&b.display!=='text')||!/^#[\da-f]{6}$/i.test(b.iconColor)||!Number.isInteger(b.iconSize)||b.iconSize<4||b.iconSize>150||!Number.isInteger(b.iconAlpha)||b.iconAlpha<0||b.iconAlpha>100)throw Error('Invalid icon settings.');
}
function hasIcon(b){return b.icon&&b.display!=='text'}
function iconPos(b){
 const pad=3+b.edge,size=Math.max(2,Math.min(b.iconSize,b.h-2*b.edge-2,b.w-2*pad));
 const x=b.display==='icon'?Math.round((b.w-size)/2):pad+1;
 return {x,y:Math.round((b.h-size)/2),size,inset:b.display==='both'?x+size+4:0}
}
function paintIcon(c,b,x,y,side){
 const {glyph,style}=iconGlyph(b.icon);c.save();c.textAlign='left';c.textBaseline='alphabetic';c.font='100px FA'+style;
 const m=c.measureText(glyph),w=m.actualBoundingBoxLeft+m.actualBoundingBoxRight,h=m.actualBoundingBoxAscent+m.actualBoundingBoxDescent;
 const k=side*.95/Math.max(1,w,h);
 c.translate(x+(side-k*w)/2,y+(side-k*h)/2);c.scale(k,k);c.fillStyle=b.iconColor;c.globalAlpha=b.iconAlpha/100;
 c.fillText(glyph,m.actualBoundingBoxLeft,m.actualBoundingBoxAscent);c.restore();
}
function iconRes(b,i){
 if(!hasIcon(b))return '';
 const p=iconPos(b),x=b.x+p.x,id=generatedPanel('StudioIcon')+i;
 return block(id,{ControlName:'ImagePanel',fieldName:id,xpos:p.x,ypos:p.y,zpos:15061+i*2,wide:p.size,tall:p.size,visible:1,enabled:1,mouseinputenabled:0,keyboardinputenabled:0,paintbackground:0,paintborder:0,scaleImage:1,image:generatedMaterial('studio_icon_')+i})
}
function exportIcons(files){
 S.buttons.forEach((b,i)=>{
  if(!b.show||!hasIcon(b))return;b=buttonAppearance(b);
  const cv=document.createElement('canvas'),s=b.iconSize>40?256:128;
  cv.width=cv.height=s;const c=cv.getContext('2d');paintIcon(c,b,0,0,s);
  const name='vgui/'+generatedMaterial('studio_icon_')+i;
  files['materials/'+name+'.vtf']=encodePixels(c,s,s);
  files['materials/'+name+'.vmt']='"UnlitGeneric"\n{\n "$basetexture" "'+name+'"\n "$translucent" "1"\n "$ignorez" "1"\n "$vertexcolor" "1"\n "$vertexalpha" "1"\n}\n';
  files['Font-Awesome-LICENSE.txt']=db.license
 })
}
const iconAliases={envelope:'mail mailbox inbox news message',gear:'cog options settings',gears:'tools settings',rotate:'refresh reload restart',arrowsRotate:'refresh restart reload','arrows-rotate':'refresh restart reload',xmark:'close cancel delete',play:'queue search',shirt:'loadout cosmetics',gun:'weapon pistol',volume:'sound audio','volume-high':'sound audio',store:'shop market',users:'team party',power:'quit exit','power-off':'quit exit','box-open':'inventory backpack',wrench:'engineer tools',crosshairs:'aim target',house:'home menu',heart:'health medic'};
function pickIcon(b){
 const picker=$('iconDialog'),q=$('iconQuery'),style=$('iconStyle'),results=$('iconResults');let page=0;
 const common=['envelope','play','xmark','gear','arrows-rotate','volume-high','store','box-open','shirt','users','power-off','gun','crosshairs','wrench','heart','house','star','medal','trophy','flag','bolt','magnifying-glass','terminal','music','skull','eye','video','cart-shopping','computer','gamepad','headset'];
 const top=common.map(n=>'solid/'+n).concat('brands/steam','brands/discord').filter(id=>symbolList.includes(id));
 const pool=top.concat(symbolList.filter(id=>!top.includes(id)));
 const redraw=()=>{
  results.replaceChildren();
  const words=q.value.toLowerCase().trim().replace(/^fa-/,'').split(/\s+/);
  const filtered=pool.filter(id=>{const [s,n]=id.split('/');return (!style.value||s===style.value)&&words.every(w=>(id+' '+(iconAliases[n]||'')).includes(w))});
  $('iconCount').textContent=filtered.length+' icons';
  $('iconPage').textContent=(page+1)+' / '+Math.max(1,Math.ceil(filtered.length/60));
  $('prevIcons').disabled=!page;$('nextIcons').disabled=(page+1)*60>=filtered.length;
  for(const id of filtered.slice(page*60,page*60+60)){
   const a=btn('',()=>{picker.close();change(()=>{b.icon=id;if(b.display==='text')b.display='icon'})},b.icon===id?'active':'');
   a.title=id;a.setAttribute('aria-label',id);a.append(iconNode(id),el('small',id.split('/')[1]));results.append(a)
  }
  if(!filtered.length)results.append(hint('No matching icons.'));results.scrollTop=0
 };
 q.value='';style.value='';q.oninput=style.onchange=()=>{page=0;redraw()};
 $('prevIcons').onclick=()=>{page--;redraw()};$('nextIcons').onclick=()=>{page++;redraw()};
 redraw();picker.showModal();q.focus()
}
function iconControls(b,edit){
 const choose=btn('',()=>pickIcon(b),'wide iconChoice');
 if(b.icon)choose.append(iconNode(b.icon),document.createTextNode(b.icon.split('/')[1]));
 else choose.textContent='Choose Font Awesome icon';
 right.append(title('Icon'),choose);
 if(!b.icon)return;
 right.append(field('Display',select([['icon','Icon only'],['both','Icon and text'],['text','Text only']],b.display,v=>edit('display',v))));
 if(hasIcon(b)){
  right.append(grid(color(b,'iconColor','Icon color'),field('Size',input(b.iconSize,v=>edit('iconSize',v),'number',4,150))),range(b,'iconAlpha','Icon opacity'));
  if(b.display==='icon')right.append(btn('Make square',()=>change(()=>{const w=Math.max(24,b.h);b.x=Math.round(b.x+(b.w-w)/2);b.w=b.h=w}),'wide'));
 }
 right.append(btn('Remove icon',()=>change(()=>Object.assign(b,iconDefaults())),'tiny'))
}

const preview=globalThis.__studioAssetPack.preview;
const iconFile='scripts/mod_textures.txt';
function stockText(token,sample=''){
 return localizationText(token,preview.labels[token.toLowerCase()]??(/^(#|%)/.test(token)?sample:token))
}
function materialKey(path){
 path=path.toLowerCase().replaceAll('\\','/').replace(/\.vmt$/,'');
 return path.startsWith('../')?path.slice(3):'vgui/'+path
}
function className(n){return n===4?'demo':db.names[n].toLowerCase()}
function classImage(n,side){return 'hud/class_'+(n===9?'engi':className(n))+side}
function schemeFont(name){return nativeTypographyFont(name)}
function fontHeight(name,fallback){
 const b=schemeFont(name);
 return px(val(b,'tall'))/(val(b,'yres')?scale:1)||fallback
}
function canvasFont(name,size){
 const b=schemeFont(name),face=val(b,'name');
 const family=S.fontData&&face===S.family?'MyHud':
  face==='Barlow Condensed'?'Barlow':
  Object.hasOwn(preview.fonts,face)||['Arial','Verdana','Tahoma','Trebuchet MS','Impact','Segoe UI'].includes(face)?face:'Barlow';
 const weight=Number(val(b,'weight','500'))||400,style=val(b,'italic')==='1'?'italic ':'';
 return style+Math.max(100,Math.min(900,Math.round(weight/100)*100))+' '+size+'px "'+family.replace(/"/g,'')+'", sans-serif'
}
function sprite(key,rect,tint,source){
 const img=stockImage(key);
 if(!img||rect[2]<=0||rect[3]<=0)return;
 const crop=source||[0,0,img.width,img.height];
 if(!tint||tint==='rgba(255,255,255,1)')return ctx.drawImage(img,...crop,...rect);
 const buffer=el('canvas');
 buffer.width=crop[2];buffer.height=crop[3];
 const c=buffer.getContext('2d');
 c.drawImage(img,...crop,0,0,buffer.width,buffer.height);
 const pixels=c.getImageData(0,0,buffer.width,buffer.height),rgba=tint.slice(5,-1).split(',').map(Number);
 for(let i=0;i<pixels.data.length;i+=4){
  for(let k=0;k<3;k++)pixels.data[i+k]*=rgba[k]/255;
  pixels.data[i+3]*=rgba[3]
 }
 c.putImageData(pixels,0,0);
 ctx.drawImage(buffer,...rect)
}
function hudIcon(id,rect,tint,field='file'){
 const icon=findBlock(tree(iconFile),id);
 const key=val(icon,field).toLowerCase(),img=art[key];
 if(!img)return;
 const crop=['x','y','width','height'].map(k=>px(val(icon,k)));
 if(crop.some(v=>v<0)||crop[2]<=0||crop[3]<=0||crop[0]+crop[2]>img.width||crop[1]+crop[3]>img.height)return;
 sprite(key,rect,tint,crop)
}
// ScalableImagePanel and scheme borders preserve the four texture corners.
function panelImage(b,rect,side='',tint=null){
 const [x,y,w,h]=rect;
 const path=side?val(b,side==='red'?'teambg_2':'teambg_3',val(b,'image')):val(b,'image');
 const key=materialKey(path),img=stockImage(key);
 if(!img||w<=0||h<=0)return;
 if(val(b,'tileImage')==='1'){
  const tw=img.width/scale,th=img.height/scale;
  ctx.save();ctx.beginPath();ctx.rect(...rect);ctx.clip();
  const endY=val(b,'tileVertically')==='0'?y+th:Math.min(y+h,H);
  for(let j=y;j<endY&&j-y<H;j+=th)for(let i=x;i<Math.min(x+w,W)&&i-x<W;i+=tw)ctx.drawImage(img,i,j,tw,th);
  ctx.restore();return
 }
 const sw=px(val(b,'src_corner_width')),sh=px(val(b,'src_corner_height'));
 const dw=Math.min(w/2,px(val(b,'draw_corner_width'))),dh=Math.min(h/2,px(val(b,'draw_corner_height')));
 if(!sw||!sh||!dw||!dh)return sprite(key,rect,tint||css(val(b,'drawcolor'),null));
 const sx=[0,sw,img.width-sw,img.width],sy=[0,sh,img.height-sh,img.height];
 const dx=[x,x+dw,x+w-dw,x+w],dy=[y,y+dh,y+h-dh,y+h];
 for(let i=0;i<3;i++)for(let j=0;j<3;j++){
  const source=[sx[i],sy[j],sx[i+1]-sx[i],sy[j+1]-sy[j]],dest=[dx[i],dy[j],dx[i+1]-dx[i],dy[j+1]-dy[j]];
  if(source[2]<=0||source[3]<=0||dest[2]<=0||dest[3]<=0)continue;
  if(tint&&tint!=='rgba(255,255,255,1)')sprite(key,dest,tint,source);else ctx.drawImage(img,...source,...dest)
 }
}
function drawBorder(name,rect){
 if(!name)return;const b=scoreDirect(scoreFind(tree(SCHEME),'Borders'),name);if(!b)return;
 if(val(b,'image')){panelImage(b,rect,'',css(val(b,'color'),null));return}
 const [x,y,w,h]=rect;
 for(const [side,horizontal] of [['Top',true],['Bottom',true],['Left',false],['Right',false]]){
  const lines=scoreChildren(scoreDirect(b,side));for(const [i,l] of lines.entries()){
   const color=val(l,'color'),offset=val(l,'offset','0 0').trim().split(/\s+/).map(px);if(!color)continue;
   const a=offset[0]||0,z=offset[1]||0;if(horizontal)box(x+a,side==='Top'?y+i:y+h-1-i,Math.max(0,w-a-z),1,css(color));else box(side==='Left'?x+i:x+w-1-i,y+a,1,Math.max(0,h-a-z),css(color))
  }
 }
}
function nativeRestMaterial(b){for(const k of ['image_default','defaultimage','default_image','image_normal','normalimage','normal_image','inactiveimage','image_inactive','inactive_image','image']){const v=val(b,k);if(v)return v}return ''}
function paintNativeControlImage(b,rect,tint=null){const p=nativeRestMaterial(b);if(!p)return;if(p===val(b,'image'))panelImage(b,rect,'',tint);else sprite(materialKey(p),rect,tint||css(val(b,'drawcolor'),null))}
function drawButton(b,rect,sample=''){
 if(!b)return;
 if(val(b,'paintbackground')!=='0')box(...rect,css(val(b,'defaultBgColor_override','Button.BgColor')));
 if(val(b,'paintborder')!=='0')drawBorder(val(b,'border_default'),rect);
 const image=findBlock(b,'SubImage');
 if(visibleControl(image))paintNativeControlImage(image,localRect(image,rect),css(val(b,'image_drawcolor'),null));
 else if(nativeRestMaterial(b))paintNativeControlImage(b,rect,css(val(b,'image_drawcolor'),null));
 const caption=stockText(val(b,'labeltext',sample),sample).replace(/&&|&(?=[A-Za-z0-9])/g,m=>m==='&&'?'&':'');
 if(caption)hudLabel(b,caption,rect,css('Button.TextColor'),'defaultFgColor_override')
}

// Native retail menu preview, using local stock resources and SDK runtime geometry.
// The connected/idle sample does not expose a user's real friends, rank or party.

function nativeMenuImported(){return !!globalThis.__studioAssetPack&&(/^(?:custom_)/.test(globalThis.__studioAssetPack.profileKey||'')||db.customResources?.includes(MAIN))}
const nativePinNames=['PIN_TOPLEFT','PIN_TOPRIGHT','PIN_BOTTOMLEFT','PIN_BOTTOMRIGHT','PIN_CENTER_TOP','PIN_CENTER_RIGHT','PIN_CENTER_BOTTOM','PIN_CENTER_LEFT'];
function nativeMenuPinCorner(value,w,h){
 const index=/^\d$/.test(value)?+value:nativePinNames.indexOf(String(value).toUpperCase());
 const points=[[0,0],[w,0],[0,h],[w,h],[w/2,0],[w,h/2],[w/2,h],[0,h/2]];
 return points[index]||points[0]
}
function nativeMenuPinnedRect(b,parent,siblings,rects=new Map(),resolving=new Set()){
 if(rects.has(b))return rects.get(b);
 const rect=nativeMenuLocalRect(b,parent),target=nativeMenuValue(b,'pin_to_sibling');
 if(!target||resolving.has(b))return rect;
 const sibling=siblings.find(c=>c!==b&&(c.name.toLowerCase()===target.toLowerCase()||nativeMenuValue(c,'fieldName').toLowerCase()===target.toLowerCase()));
 if(!sibling){rects.set(b,rect);return rect}
 const next=new Set(resolving);next.add(b);
 if(next.has(sibling))return rect;
 const sr=nativeMenuPinnedRect(sibling,parent,siblings,rects,next),sp=nativeMenuPinCorner(nativeMenuValue(b,'pin_to_sibling_corner'),sr[2],sr[3]),own=nativeMenuPinCorner(nativeMenuValue(b,'pin_corner_to_sibling'),rect[2],rect[3]);
 // Source sibling pins use signed offsets in the opposite direction: a negative raw Y offsets down.
 // Anchored nonliteral offsets and runtime-dependent siblings remain an approximation.
 const offset=k=>/^[+-]?\d+(?:\.\d+)?$/.test(nativeMenuValue(b,k))?+nativeMenuValue(b,k):0;
 rect[0]=sr[0]+sp[0]-own[0]-offset('xpos');rect[1]=sr[1]+sp[1]-own[1]-offset('ypos');
 rects.set(b,rect);return rect
}
const nativeMenuLayouts=new Map();
function nativeMenuImportedLayout(f){
 const src=tree(f),old=nativeMenuLayouts.get(f);
 if(old?.src===src&&old.w===W&&old.h===H)return old;
 const wrapper=childBlocks(src)[0],frame=wrapper&&childBlocks(wrapper).find(b=>b.name.toLowerCase()===(f===DASH?'mmdashboard':'mainmenuoverride'));
 const viewport=frame&&nativeMenuValue(frame,'wide')!==''?nativeMenuLocalRect(frame):[0,0,W,H];
 const rects=new Map(),parents=new Map(),owners=new Map(),siblingsOf=new Map(),rootChildren=childBlocks(wrapper);
 function layout(siblings,parent,owner=null){
  const local=new Map();
  for(const b of siblings){
   const rec=b===frame?viewport:nativeMenuPinnedRect(b,parent,siblings,local);rects.set(b,rec);parents.set(b,parent);owners.set(b,owner);siblingsOf.set(b,siblings);
   layout(childBlocks(b),rec,b)
  }
 }
 layout(rootChildren,viewport);
 const result={f,src,w:W,h:H,wrapper,frame,viewport,rects,parents,owners,siblingsOf};nativeMenuLayouts.set(f,result);return result
}
function nativeMenuPinnedLayer(l){return !!globalThis.__studioAssetPack&&l&&hasControl(l)&&nativeMenuValue(info(l),'pin_to_sibling')!==''}

function extraNativeMenuRows(){
 const main=[['TF2 logo','TFLogoImage','nativeImage'],['Character illustration','TFCharacterImage','nativeCharacter'],['Footer background','BackgroundFooter','nativeImage'],['Footer divider','FooterLine','nativeImage'],['Friends panel','FriendsContainer','nativeFriends'],['Rank panel','RankPanel','nativeRank'],['Rank type','CycleRankTypeButton','top'],['Notifications','Notifications_ShowButtonPanel','nativeConditional'],['Notification panel','Notifications_Panel','nativeConditional'],['Quest log','QuestLogButton','nativeConditional'],['Watch streams','WatchStreamButton','nativeConditional'],['Advanced settings','TF2SettingsButton','top'],['Help and forums','NewUserForumsButton','top'],['Achievements','AchievementsButton','top'],['Commentary','CommentaryButton','top'],['Coach players','CoachPlayersButton','top'],['Workshop','WorkshopButton','top'],['Replays','ReplayButton','top'],['Report a bug','ReportBugButton','top'],['Report player','ReportPlayerButton','nativeGameButton'],['Call vote','CallVoteButton','nativeGameButton'],['Mute players','MutePlayersButton','nativeGameButton'],['Request coach','RequestCoachButton','nativeGameButton']];
 const dashboard=[['Dashboard bar','TopBar','nativeDashboard'],['Party chat','ToggleChatButton','top'],...Array.from({length:6},(_,i)=>['Party slot '+(i+1),'PartySlot'+i,'nativeParty']),['Queue status','QueueContainer','nativeConditional'],['Join party match','JoinPartyLobbyContainer','nativeConditional']];
 const rows=[...main.map(([n,id,k])=>[n,MAIN,id,k,'']),...dashboard.map(([n,id,k])=>[n,DASH,id,k,''])];
 // Imported native Studio artwork/button containers remain represented by their own source controls.
 const root=childBlocks(tree(MAIN))[0],seen=new Set([...menu,...rows].map(l=>l[2])),counts=new Map();
 const count=b=>{for(const child of childBlocks(b)){counts.set(child.name,(counts.get(child.name)||0)+1);count(child)}};count(root);
 const runtime=new Set(['mouseoveritempanel','RankModelPanel','RankTooltipPanel','NoGCMessage','NoGCImage','RankBorder','TooltipPanel','VRBGPanel','VRModeButton','CompetitiveAccessInfoPanel','EventPromo','SafeMode','ShowPromoCodesButton','SettingsButtonSDK','TF2SettingsButtonSDK','StoreHasNewItemsImage','BackToReplaysButton','icon_generator']);
 const add=(b,kind)=>{if(!seen.has(b.name)&&counts.get(b.name)===1&&val(b,'xpos')!==''&&val(b,'wide')!==''){rows.push([b.name,MAIN,b.name,kind,'']);seen.add(b.name)}};
 const children=b=>{for(const c of childBlocks(b)){if(val(c,'ControlName'))add(c,'nativeImportedChild');children(c)}};
 for(const b of childBlocks(root)){if(seen.has(b.name)||!val(b,'ControlName'))continue;
  const kind=b.name==='Background'?'nativeImportedBackground':runtime.has(b.name)?'nativeConditional':'nativeImported';add(b,kind);if(kind==='nativeImported')children(b)
 }
 if(nativeMenuImported()){
  const dashRoot=childBlocks(tree(DASH))[0],dashCounts=new Map(),dashSeen=new Set([...menu,...rows].filter(l=>l[1]===DASH).map(l=>l[2]));
  const countDash=b=>{for(const child of childBlocks(b)){dashCounts.set(child.name,(dashCounts.get(child.name)||0)+1);countDash(child)}};
  const scanDash=b=>{for(const c of childBlocks(b)){if(!dashSeen.has(c.name)&&dashCounts.get(c.name)===1&&nativeMenuValue(c,'ControlName')&&nativeMenuValue(c,'wide')!==''){rows.push([c.name,DASH,c.name,'nativeImportedChild','']);dashSeen.add(c.name)}scanDash(c)}};
  countDash(dashRoot);scanDash(dashRoot)
 }
 return rows
}
function nativeMenuPath(l){
 const search=(b,path=[])=>{for(const c of childBlocks(b)){const p=[...path,c];if(c.name===l[2])return p;const found=search(c,p);if(found)return found}};
 return search(tree(l[1]))||[]
}
function nativeMenuGameEntry(id){
 const file='resource/gamemenu.res';return db.files[file]?findBlock(tree(file),id):undefined
}
function nativeMenuHere(l,page=scene){
 if(!l)return false;const id=l[2],pause=page==='Pause';
 if(['QuitButton','TFCharacterImage','MOTD_ShowButtonPanel','MOTD_Panel'].includes(id))return !pause;
 if(['ResumeButton','DisconnectButton','ReportPlayerButton','CallVoteButton','MutePlayersButton','RequestCoachButton'].includes(id))return pause;
 const parents=nativeMenuPath(l),entry=nativeMenuGameEntry(id)||parents.map(p=>nativeMenuGameEntry(p.name)).find(Boolean);
 if(val(entry,'OnlyInGame')==='1'&&!pause)return false;if(val(entry,'OnlyAtMenu')==='1'&&pause)return false;
 if(parents.some(p=>p.name==='StudioMenuArt'||/HUDStudioEdit\d+MenuArt/i.test(p.name)))return !pause;if(parents.some(p=>p.name==='StudioPauseArt'||/HUDStudioEdit\d+PauseArt/i.test(p.name)))return pause;
 return val(entry,'OnlyInReplay')!=='1'&&val(entry,'OnlyWhenVREnabled')!=='1'
}
const nativeMenuShared=l=>nativeMenuHere(l,'Menu')&&nativeMenuHere(l,'Pause');
const nativeMenuDashAutoMove=l=>l?.[1]===DASH&&['FindAGameButton','ResumeButton'].includes(l[2]);
const nativeMenuRuntimeMove=l=>nativeMenuMoveAxes(l).length===0;
const nativeMenuRuntimeVisibility=l=>l?.[1]===DASH&&['QuitButton','ResumeButton','DisconnectButton'].includes(l[2]);
function nativeMenuNum(raw,total,size=0,other=0){
 const s=String(raw||'0').trim(),m=s.match(/^(cs|rs|c|r|f|p|o)?([+-]?(?:\d+(?:\.\d*)?|\.\d+))?((?:[+-](?:\d+(?:\.\d*)?|\.\d+))*)$/i);
 if(!m)return px(s);const value=Number(m[2]||0),offset=(m[3].match(/[+-](?:\d+(?:\.\d*)?|\.\d+)/g)||[]).reduce((a,b)=>a+Number(b),0);
 return ({cs:total/2+size*value,rs:total-size*value,c:total/2+value,r:total-value,f:total-value,p:total*value,o:other*value}[m[1]]??value)+offset
}
function nativeMenuValue(b,key,d=''){
 const values=b?.entries.filter(e=>e.type==='pair'&&e.key.toLowerCase()===key.toLowerCase()&&(!e.condition||/^\[\$(?:WIN32|WINDOWS)\]$/i.test(e.condition)||/^\[!\$(?:POSIX|LINUX|OSX|X360|PS3)\]$/i.test(e.condition)))||[];
 return values.at(-1)?.value??d
}
function nativeMenuLocalRect(b,parent=[0,0,W,H]){
 const [x,y,pw,ph]=parent,a=nativeMenuValue(b,'wide','100'),d=nativeMenuValue(b,'tall','30');
 let w=nativeMenuNum(a,pw),h=nativeMenuNum(d,ph);
 if(a.startsWith('o'))w=nativeMenuNum(a,pw,0,h);if(d.startsWith('o'))h=nativeMenuNum(d,ph,0,w);
 return [x+nativeMenuNum(nativeMenuValue(b,'xpos'),pw,w),y+nativeMenuNum(nativeMenuValue(b,'ypos'),ph,h),w,h]
}
const nativeMenuActiveCondition=b=>!b?.condition||/^\[\$(?:WIN32|WINDOWS)\]$/i.test(b.condition)||/^\[!\$(?:POSIX|LINUX|OSX|X360|PS3)\]$/i.test(b.condition);
function nativeMenuPinTarget(layout,b){
 const target=nativeMenuValue(b,'pin_to_sibling');if(!target)return null;
 const matches=(layout.siblingsOf.get(b)||[]).filter(c=>c!==b&&nativeMenuActiveCondition(c)&&(c.name.toLowerCase()===target.toLowerCase()||nativeMenuValue(c,'fieldName').toLowerCase()===target.toLowerCase()));
 return matches.length===1?matches[0]:null
}
function nativeMenuValidPin(layout,b){
 if(!nativeMenuValue(b,'pin_to_sibling'))return true;
 const seen=new Set([b]);let p=b;
 while(nativeMenuValue(p,'pin_to_sibling')){
  p=nativeMenuPinTarget(layout,p);if(!p||seen.has(p))return false;seen.add(p)
 }
 return true
}
function nativeMenuRuntimeRect(layout,b,page=scene,memo=new Map(),seen=new Set()){
 if(!b)return layout.viewport;
 if(memo.has(b))return memo.get(b);
 const base=layout.rects.get(b)||nativeMenuLocalRect(b,layout.parents.get(b)||layout.viewport),r=[...base];
 if(seen.has(b))return r;
 const next=new Set(seen);next.add(b);
 const owner=layout.owners.get(b);
 if(owner){
  const parent=nativeMenuRuntimeRect(layout,owner,page,memo,next),start=layout.rects.get(owner);
  if(start){r[0]+=parent[0]-start[0];r[1]+=parent[1]-start[1]}
 }
 const pin=nativeMenuPinTarget(layout,b);
 if(pin&&nativeMenuValidPin(layout,b)){
  const s=nativeMenuRuntimeRect(layout,pin,page,memo,next),sp=nativeMenuPinCorner(nativeMenuValue(b,'pin_to_sibling_corner'),s[2],s[3]),own=nativeMenuPinCorner(nativeMenuValue(b,'pin_corner_to_sibling'),r[2],r[3]);
  const offset=k=>/^[+-]?\d+(?:\.\d+)?$/.test(nativeMenuValue(b,k))?+nativeMenuValue(b,k):0;
  r[0]=s[0]+sp[0]-own[0]-offset('xpos');r[1]=s[1]+sp[1]-own[1]-offset('ypos')
 }
 if(layout.f===DASH&&['FindAGameButton','ResumeButton'].includes(b.name)){
  // The SDK updates only X. Y remains the source position, including inherited parent delta.
  const right=findBlock(layout.src,page==='Pause'?'DisconnectButton':'QuitButton'),play=findBlock(layout.src,'FindAGameButton');
  if(right){const a=nativeMenuRuntimeRect(layout,right,page,memo,next);r[0]=b.name==='FindAGameButton'?a[0]-r[2]-1:a[0]-(play?layout.rects.get(play)?.[2]||0:0)-r[2]-2}
 }
 memo.set(b,r);return r
}
function nativeMenuParent(l,page=scene){
 const layout=nativeMenuImportedLayout(l[1]),b=info(l),owner=layout.owners.get(b);
 return owner?nativeMenuRuntimeRect(layout,owner,page):layout.viewport
}
function nativeMenuRect(l,page=scene){
 const layout=nativeMenuImportedLayout(l[1]);return [...nativeMenuRuntimeRect(layout,info(l),page)]
}
// Canvas movement edits the effective native source pair only, preserving all other
// condition variants, existing #base resources, native commands and shared Menu/Pause identity.
const nativeMenuLiteral=/^[+-]?\d+(?:\.\d+)?$/;
const nativeMenuAnchorPattern=/^(cs|rs|c|r|f|p|o)?([+-]?(?:\d+(?:\.\d*)?|\.\d+))?((?:[+-](?:\d+(?:\.\d*)?|\.\d+))*)$/i;
function nativeMenuSourcePair(b,k){
 return b?.entries.filter(e=>e.type==='pair'&&e.key.toLowerCase()===k.toLowerCase()&&(!e.condition||/^\[\$(?:WIN32|WINDOWS)\]$/i.test(e.condition)||/^\[!\$(?:POSIX|LINUX|OSX|X360|PS3)\]$/i.test(e.condition))).at(-1)
}
function nativeMenuPositionValue(raw,delta,pinned=false){
 delta=Math.round(delta);if(!delta)return String(raw);
 if(pinned){if(!nativeMenuLiteral.test(raw))throw Error('This sibling pin uses a nonliteral offset. Edit its native resource directly.');return String(Math.round((+raw-delta)*10000)/10000)}
 const m=String(raw).trim().match(nativeMenuAnchorPattern);if(!m||m[0]==='')throw Error('Unsupported native position anchor.');
 const prefix=m[1]||'',value=Number(m[2]||0),suffix=(m[3].match(/[+-](?:\d+(?:\.\d*)?|\.\d+)/g)||[]).reduce((a,b)=>a+Number(b),0);
 const fmt=n=>String(Math.round(n*10000)/10000),signed=n=>n?(n>0?'+':'')+fmt(n):'';
 if(!prefix)return fmt(value+suffix+delta);
 if(['c','r','f'].includes(prefix.toLowerCase())&&!m[3])return prefix+fmt(value+(prefix.toLowerCase()==='c'?delta:-delta));
 return prefix+(m[2]||'0')+signed(suffix+delta)
}
function nativeMenuMoveAxes(l){
 if(!l||![MAIN,DASH].includes(l[1])||!hasControl(l))return [];
 const b=info(l),layout=nativeMenuImportedLayout(l[1]);
 if(!layout.rects.has(b)||b===layout.frame||!nativeMenuActiveCondition(b)||!nativeMenuValidPin(layout,b))return [];
 const corners=['pin_corner_to_sibling','pin_to_sibling_corner'].map(k=>nativeMenuValue(b,k));
 if(nativeMenuValue(b,'pin_to_sibling')&&corners.some(v=>v!==''&&!/^[0-7]$/.test(v)&&!nativePinNames.includes(v.toUpperCase())))return [];
 // Runtime positioning applies only to actual dashboard Play/Resume X, not all controls.
 const pinned=!!nativeMenuValue(b,'pin_to_sibling');
 return ['xpos','ypos'].filter(k=>{
  if(k==='xpos'&&nativeMenuDashAutoMove(l))return false;
  const e=nativeMenuSourcePair(b,k);if(!e)return false;
  return pinned?nativeMenuLiteral.test(e.value):!!e.value&&nativeMenuAnchorPattern.test(e.value)
 })
}
function nativeMenuMoveHint(l){
 const axes=nativeMenuMoveAxes(l);
 if(nativeMenuDashAutoMove(l))return 'TF2 positions this button horizontally next to Quit/Disconnect. Drag vertically or move that neighboring button to change the horizontal layout.';
 if(nativeMenuPinnedLayer(l))return axes.length?'This button keeps its native sibling pin. Dragging edits the signed offsets; moving its anchor also moves dependent controls.':'The native sibling pin is unresolved or uses unsupported nonnumeric offsets. Edit the native resource directly.';
 if(!axes.length)return 'This panel has no independently editable native position here.';
 return ''
}
function nativeMenuPatchFields(l,values){
 const b=info(l),ops=[];let s=file(l[1]);
 for(const [k,v] of Object.entries(values)){
  const e=nativeMenuSourcePair(b,k);if(!e||String(v)===e.value)continue;
  if(!/^[a-z0-9+.-]+$/i.test(String(v))||!Number.isInteger(e.start)||!Number.isInteger(e.end))throw Error('Invalid source position value.');
  ops.push([e.start,e.end,'"'+String(v)+'"'])
 }
 if(!ops.length)return false;
 for(const [a,z,v] of ops.sort((a,b)=>b[0]-a[0]))s=s.slice(0,a)+v+s.slice(z);
 parseKv(s);S.files[l[1]]=s;return true
}
function nativeMenuMoveLayer(l,dx,dy){
 const axes=nativeMenuMoveAxes(l),b=info(l),pinned=!!nativeMenuValue(b,'pin_to_sibling'),values={};
 for(const [k,d] of [['xpos',dx],['ypos',dy]])if(axes.includes(k)&&Number.isFinite(d)&&Math.abs(d)>0)values[k]=nativeMenuPositionValue(nativeMenuSourcePair(b,k).value,d,pinned);
 return nativeMenuPatchFields(l,values)
}
function nativeMenuMoveOwner(l,page=scene){
 if(!l||!hasControl(l))return null;
 const layout=nativeMenuImportedLayout(l[1]),seen=new Set(),rowFor=b=>b&&menu.find(v=>v!==l&&v[1]===l[1]&&hasControl(v)&&info(v)===b);
 let b=info(l);
 while(b&&!seen.has(b)){
  seen.add(b);const pin=nativeMenuPinTarget(layout,b),parent=layout.owners.get(b),target=pin&&nativeMenuValidPin(layout,b)?pin:parent;
  const r=rowFor(target);if(r)return r;b=target
 }
 return null
}
function nativeMenuResizeLayer(l,x,y,w,h,horizontal,vertical,page=scene){
 const b=info(l),axes=nativeMenuMoveAxes(l),old=nativeMenuRect(l,page),parent=nativeMenuParent(l,page),pinned=!!nativeMenuValue(b,'pin_to_sibling'),values={};
 if(!axes.length)return false;
 const dw=horizontal&&nativeMenuSourcePair(b,'wide'),dh=vertical&&nativeMenuSourcePair(b,'tall');
 const nw=dw?Math.max(1,Math.round(w)):old[2],nh=dh?Math.max(1,Math.round(h)):old[3];
 if(dw){const raw=dw.value,base=nativeMenuNum(raw,parent[2],0,nh);values.wide=nativeMenuPositionValue(raw,nw-base)}
 if(dh){const raw=dh.value,base=nativeMenuNum(raw,parent[3],0,nw);values.tall=nativeMenuPositionValue(raw,nh-base)}
 const pinOld=pinned?nativeMenuPinCorner(nativeMenuValue(b,'pin_corner_to_sibling'),old[2],old[3]):null,pinNew=pinned?nativeMenuPinCorner(nativeMenuValue(b,'pin_corner_to_sibling'),nw,nh):null;
 for(const [axis,k,goal,size,other] of [[0,'xpos',dw?x:old[0],nw,nh],[1,'ypos',dh?y:old[1],nh,nw]]){
  if(!axes.includes(k))continue;
  const raw=nativeMenuSourcePair(b,k).value,current=pinned?old[axis]+pinOld[axis]-pinNew[axis]:parent[axis]+nativeMenuNum(raw,parent[axis+2],size,other);
  values[k]=nativeMenuPositionValue(raw,goal-current,pinned)
 }
 return nativeMenuPatchFields(l,values)
}
function drawNativeMenuBackdrop(){
 if(nativeMenuImported()&&(!Array.isArray(db.customResources)||db.customResources.includes(MAIN))){
  if(scene!=='Menu')return;
  box(0,0,W,H,'#151616');const layout=nativeMenuImportedLayout(MAIN),bg=findBlock(layout.src,'Background');
  const frame=layout.frame,fill=nativeMenuValue(frame,'bgcolor_override',nativeMenuValue(frame,'bgcolor'));
  if(fill&&nativeMenuValue(frame,'paintbackground')!=='0')box(...layout.viewport,css(fill,'rgba(0,0,0,0)'));
  if(bg&&nativeMenuValue(bg,'visible','1')!=='0')drawNativeImportedNode(bg,layout,layout.rects.get(bg),new Map(),true);
  return
 }
 const img=art['console/background_2fort_widescreen'];
 if(scene==='Menu'&&img&&!usesShowcaseMap())ctx.drawImage(img,0,0,W,H);else if(scene==='Menu'&&!usesShowcaseMap())box(0,0,W,H,'#302b27')
}
function nativeMenuButton(b,rect,sample='',overrideIcon=''){
 if(val(b,'paintbackground')!=='0')box(...rect,css(val(b,'defaultBgColor_override','Button.BgColor')));
 if(val(b,'paintborder')!=='0')drawBorder(val(b,'border_default'),rect);
 const im=findBlock(b,'SubImage');
 if(visibleControl(im)){
  const r=nativeMenuLocalRect(im,rect),tint=css(val(b,'image_drawcolor'),null);
  if(overrideIcon)sprite(materialKey(overrideIcon),r,tint);else paintNativeControlImage(im,r,tint)
 }else if(nativeRestMaterial(b))paintNativeControlImage(b,rect,css(val(b,'image_drawcolor'),null));
 const caption=stockText(val(b,'labeltext',sample),sample).replace(/&&|&(?=[A-Za-z0-9])/g,m=>m==='&&'?'&':'');
 if(caption)hudLabel(b,caption,rect,css('Button.TextColor'),'defaultFgColor_override')
}
function nativeMenuNode(b,rect,sample='',force=false){
 if(!b||(!force&&!visibleControl(b))||rect[2]<=0||rect[3]<=0)return;
 const ctrl=val(b,'ControlName').toLowerCase(),label=val(b,'labelText',sample);
 if(ctrl.includes('button')){nativeMenuButton(b,rect,sample);return}
 if(ctrl.includes('imagepanel')||nativeRestMaterial(b)){const fill=val(b,'fillcolor',val(b,'bgcolor_override'));if(fill&&val(b,'paintbackground','1')!=='0')box(...rect,css(fill,'rgba(0,0,0,0)'));if(nativeRestMaterial(b))paintNativeControlImage(b,rect);if(val(b,'paintborder','1')!=='0')drawBorder(val(b,'border'),rect);return}
 if(ctrl.includes('label')){if(label)hudLabel(b,stockText(label,sample),rect);return}
 if(val(b,'paintbackground')==='1'||val(b,'bgcolor_override'))box(...rect,css(val(b,'bgcolor_override'),'rgba(0,0,0,0)'));
 if(val(b,'paintborder')==='1'||val(b,'border'))drawBorder(val(b,'border'),rect);
 for(const child of childBlocks(b).filter(x=>val(x,'ControlName')).sort((a,b)=>px(val(a,'zpos'))-px(val(b,'zpos'))))nativeMenuNode(child,nativeMenuLocalRect(child,rect))
}
function nativeMenuParty(rect){
 const f=UI+'dashboardpartymember.res';if(!db.files[f])return;
 const root=tree(f),empty=findBlock(root,'EmptyImage'),button=findBlock(root,'InteractButton');
 if(empty)panelImage(empty,nativeMenuLocalRect(empty,rect));
 if(button)nativeMenuButton(button,nativeMenuLocalRect(button,rect))
}
function nativeMenuFriends(b,rect){
 if(val(b,'paintbackground')==='1'||val(b,'bgcolor_override'))box(...rect,css(val(b,'bgcolor_override')));
 drawBorder(val(b,'border'),rect);
 const title=findBlock(b,'TitleLabel'),dark=findBlock(b,'BelowDarken'),list=findBlock(b,'SteamFriendsList');
 if(dark&&visibleControl(dark))nativeMenuNode(dark,nativeMenuLocalRect(dark,rect));
 if(title)hudLabel(title,stockText(val(title,'labelText'),'Friends'),nativeMenuLocalRect(title,rect));
 if(list){const [x,y,w,h]=nativeMenuLocalRect(list,rect);text('Friends list (sample)',x+w/2,y+h/2,10,css('TanLight'),w)}
}

const nativeMenuIdleHidden=new Set(['MOTD_Panel','Notifications_Panel','mouseoveritempanel','RankTooltipPanel','TooltipPanel','NoGCMessage','NoGCImage','CompetitiveAccessInfoPanel','EventPromo','SafeMode','ShowPromoCodesButton','SettingsButtonSDK','TF2SettingsButtonSDK','VRBGPanel','VRModeButton','StoreHasNewItemsImage','BackToReplaysButton','QueueContainer','JoinPartyLobbyContainer','icon_generator']);
function nativeMenuImportedVisible(b,f){
 if(!b||nativeMenuValue(b,'visible','1')==='0')return false;
 if(b.condition&&!/^\[\$(?:WIN32|WINDOWS)\]$/i.test(b.condition)&&!/^\[!\$(?:POSIX|LINUX|OSX|X360|PS3)\]$/i.test(b.condition))return false;
 if(nativeMenuIdleHidden.has(b.name))return false;
 const pause=scene==='Pause',id=b.name;
 if((id==='TFCharacterImage'||id==='QuitButton'||id==='MOTD_ShowButtonPanel')&&pause)return false;
 if(['ResumeButton','DisconnectButton','ReportPlayerButton','CallVoteButton','MutePlayersButton','RequestCoachButton'].includes(id)&&!pause)return false;
 if(id==='TFCharacterImage'&&S.showPlayers)return false;
 if((id==='StudioMenuArt'||/HUDStudioEdit\d+MenuArt/i.test(id))&&pause)return false;
 if((id==='StudioPauseArt'||/HUDStudioEdit\d+PauseArt/i.test(id))&&!pause)return false;
 const entry=f===MAIN?nativeMenuGameEntry(id):undefined;
 return !(val(entry,'OnlyInGame')==='1'&&!pause||val(entry,'OnlyAtMenu')==='1'&&pause||val(entry,'OnlyInReplay')==='1'||val(entry,'OnlyWhenVREnabled')==='1')
}
function nativeMenuImportedControl(b){return !!b&&!!(nativeMenuValue(b,'ControlName')||nativeMenuValue(b,'fieldName'))&&!/(?:_kv$|^if_)/i.test(b.name)}
function nativeMenuImportedRectVisible(r){return !!r&&r[2]>0&&r[3]>0&&r[0]<W&&r[1]<H&&r[0]+r[2]>0&&r[1]+r[3]>0}
function drawNativeImportedNode(b,layout,rect,rowMap,background=false){
 const f=layout.f;if(!nativeMenuImportedVisible(b,f)||!nativeMenuImportedControl(b)||!nativeMenuImportedRectVisible(rect))return false;
 if(b.name==='Background'&&!background)return false;
 // Runtime models (including rank/friends/party/account details) are not fabricated.
 const ctrl=nativeMenuValue(b,'ControlName').toLowerCase(),label=nativeMenuValue(b,'labelText');
 if(/modelpanel|steamfriendslist|avatarimagepanel/.test(ctrl))return false;
 const paint=nativeMenuValue(b,'paintbackground'),fill=nativeMenuValue(b,'fillcolor',nativeMenuValue(b,'bgcolor_override',nativeMenuValue(b,'bgcolor')));
 if(ctrl.includes('button')){
  if(paint!=='0')box(...rect,css(nativeMenuValue(b,'defaultBgColor_override','Button.BgColor')));
  if(nativeMenuValue(b,'paintborder')!=='0')drawBorder(nativeMenuValue(b,'border_default'),rect);
  if(nativeRestMaterial(b)&&!scoreDirect(b,'SubImage'))paintNativeControlImage(b,rect,css(nativeMenuValue(b,'image_drawcolor'),null));
  const caption=label?stockText(label,'').replace(/&&|&(?=[A-Za-z0-9])/g,m=>m==='&&'?'&':''):'';
  if(caption)hudLabel(b,caption,rect,css('Button.TextColor'),'defaultFgColor_override')
 }else{
  if(paint==='1'||fill&&paint!=='0')box(...rect,css(fill,'rgba(0,0,0,0)'));
  if(nativeMenuValue(b,'paintborder')==='1'||nativeMenuValue(b,'border'))drawBorder(nativeMenuValue(b,'border'),rect);
  if(ctrl.includes('imagepanel')||nativeRestMaterial(b))paintNativeControlImage(b,rect);
  if(ctrl.includes('label')&&label)hudLabel(b,stockText(label,''),rect)
 }
 // Children use the actual pinned/local layout; if an engine-repositioned parent is translated, inherit its delta.
 const original=nativeMenuRuntimeRect(layout,b),dx=rect[0]-original[0],dy=rect[1]-original[1];
 for(const c of childBlocks(b).sort((a,b)=>px(nativeMenuValue(a,'zpos'))-px(nativeMenuValue(b,'zpos')))){
  if(!nativeMenuImportedControl(c))continue;
  const r=nativeMenuRuntimeRect(layout,c);if(!r)continue;
  const cr=[r[0]+dx,r[1]+dy,r[2],r[3]];
  if(ctrl.includes('button')&&c.name==='SubImage'&&nativeMenuImportedVisible(c,f)&&nativeMenuImportedRectVisible(cr)){
   paintNativeControlImage(c,cr,css(nativeMenuValue(b,'image_drawcolor'),null));
  }else drawNativeImportedNode(c,layout,cr,rowMap,background)
 }
 return true
}
function drawImportedNativeMenu(cleanView){
 for(const f of [MAIN,DASH]){
  const layout=nativeMenuImportedLayout(f),rowMap=new Map();
  for(let i=0;i<menu.length;i++){const l=menu[i];if(l[1]===f&&hasControl(l))rowMap.set(info(l),{l,i})}
  const children=childBlocks(layout.wrapper).sort((a,b)=>px(nativeMenuValue(a,'zpos'))-px(nativeMenuValue(b,'zpos')));
  for(const b of children){
   if(b===layout.frame||b.name==='Background')continue;
   const row=rowMap.get(b),rect=row?nativeMenuRect(row.l):nativeMenuRuntimeRect(layout,b);drawNativeImportedNode(b,layout,rect,rowMap)
  }
  if(cleanView)continue;
  // Selection follows the same actual geometry, separately from painting: no hidden samples are forced on.
  for(const {l,i} of [...rowMap.values()].sort((a,b)=>px(nativeMenuValue(info(a.l),'zpos'))-px(nativeMenuValue(info(b.l),'zpos')))){
   const active=tab==='Menu & pause'&&sel===i;
   if(!nativeMenuHere(l)||l[2]==='Background'&&scene==='Pause')continue;
   const path=nativeMenuPath(l).slice(1),visible=path.every(b=>nativeMenuImportedVisible(b,f)),r=nativeMenuRect(l);
   if((visible||active)&&nativeMenuImportedRectVisible(r))hit('Menu & pause',i,...r,active)
  }
 }
}

function drawNativeMenu(cleanView){
 if(nativeMenuImported())return drawImportedNativeMenu(cleanView);
 const rows=menu.map((l,i)=>({l,i})).filter(({l})=>nativeMenuHere(l)&&hasControl(l));
 // Render the dashboard as the highest native group; children have local Z-order.
 rows.sort((a,b)=>((a.l[1]===DASH?10000:0)+px(val(info(a.l),'zpos')))-((b.l[1]===DASH?10000:0)+px(val(info(b.l),'zpos'))));
 for(const {l,i} of rows){
  const b=info(l),id=l[2],kind=l[3],rect=nativeMenuRect(l),active=tab==='Menu & pause'&&sel===i;
  const conditional=kind==='nativeConditional'||id==='MOTD_Panel';
  if(conditional&&!active)continue;
  if(id==='TFCharacterImage'){
   if(S.showPlayers||!visibleControl(b))continue;
   const key=val(b,'image')?materialKey(val(b,'image')):(preview.menuCharacters?.[(db.names[role]||'Scout').toLowerCase()]||'console/characters/'+(db.names[role]||'Scout').toLowerCase());sprite(key,rect)
  }else if(kind==='nativeParty'){if(!visibleControl(b))continue;nativeMenuParty(rect)}
  else if(kind==='nativeFriends'){if(!visibleControl(b))continue;nativeMenuFriends(b,rect)}
  else if(kind==='nativeRank'){
   if(val(b,'visible')==='0'&&!active&&val(findBlock(parseKv(db.files[l[1]]),id),'visible')!=='0')continue;
   const rankFile=UI+'pvprankpanel.res',r=db.files[rankFile]?findBlock(tree(rankFile),'BGPanel'):null;
   if(r){const bg=nativeMenuLocalRect(r,rect);nativeMenuNode(r,bg,'',true);const n=findBlock(r,'NameLabel');if(n)hudLabel(n,'Casual rank (sample)',nativeMenuLocalRect(n,bg))}
   else if(active){const [x,y,w,h]=rect;text('Rank preview (live data unavailable)',x+w/2,y+h/2,12,css('TanLight'),w)}
  }else if(kind==='nativeDashboard'){
   if(!visibleControl(b))continue;
   for(const name of ['OuterShadow','BGPanel','Gradient']){const c=findBlock(b,name);if(c)nativeMenuNode(c,nativeMenuLocalRect(c,rect))}
  }else if(id==='MOTD_ShowButtonPanel'){
   if(!visibleControl(b))continue;nativeMenuNode(findBlock(b,'MOTD_ShowButtonPanel_SB'),rect)
  }else if(id==='MOTD_Panel'){nativeMenuNode(b,rect,'TF2 Blog',true)}
  else if(kind==='nativeGameButton'){
   const button=findBlock(b,'SubButton'),entry=nativeMenuGameEntry(id);if(button)nativeMenuButton(button,nativeMenuLocalRect(button,rect),stockText(val(entry,'label')),val(entry,'subimage'))
  }else if(kind==='nativeImported'){if(!visibleControl(b)&&!active)continue;nativeMenuNode(b,rect,'',active)}
  else if(kind==='nativeImportedChild'){if(!visibleControl(b)||nativeMenuPath(l).slice(0,-1).some(p=>val(p,'visible')==='0'))continue}
  else if(id==='QuitButton'||id==='ResumeButton'||id==='DisconnectButton'){
   nativeMenuButton(b,rect,l[4])
  }else{
   if(!visibleControl(b)&&!active)continue;
   nativeMenuNode(b,rect,l[4],active&&conditional)
  }
  if(!cleanView&&rect[2]>0&&rect[3]>0)hit('Menu & pause',i,...rect,active)
 }
}

// An installed HUD can deliberately park the stock image off-screen and supply its own fill panel.
// Only map verified budhud native controls; unknown HUDs retain the stock material workflow.
function importedNativeBackground(l){
 if(!db?.customResources?.length||!l)return null;
 const id={healthBg:'bh_HealthBG',ammoBg:'bh_AmmoBG'}[l[3]];if(!id||!db.files[l[1]])return null;
 const node=findBlock(tree(l[1]),id),base=findBlock(parseKv(db.files[l[1]]),id);if(!node||!base)return null;
 if(!/^(?:label|cexlabel|panel|editablepanel)$/i.test(val(node,'ControlName'))||val(node,'labelText')||!val(node,'bgcolor_override')||!pcs(base,'alpha').length||!pcs(base,'visible').length)return null;
 return {file:l[1],id,node,base,stock:findBlock(tree(l[1]),l[2]),keys:['xpos','ypos','wide','tall','zpos','alpha','bgcolor_override','paintbackgroundtype','paintbackground','pin_to_sibling','pin_corner_to_sibling','pin_to_sibling_corner'].filter(k=>pcs(node,k).length)}
}
function nativeBackgroundAnimationFiles(){
 const manifest=Object.hasOwn(db.files,quickManifest)?file(quickManifest):db.fixed?.[quickManifest]?new TextDecoder().decode(bytes(db.fixed[quickManifest])):'';
 return [...new Set([...quickAnimationMask(manifest).matchAll(/"file"\s+"([^"\r\n]+)"/gi)].map(m=>m[1].replaceAll('\\','/').toLowerCase()))].filter(f=>Object.hasOwn(db.files,f)&&f.endsWith('.txt'))
}
function nativeBackgroundAlphaRows(src,target){
 const escaped=target.replace(/[.*+?^\$\{\}()|[\]\\]/g,'\\$&');
 const re=new RegExp('(^|\\n)([ \\t]*Animate[ \\t]+(?:"'+escaped+'"|'+escaped+')[ \\t]+(?:"alpha"|alpha)[ \\t]+)("?)(\\d{1,3})\\3(?=[ \\t])','gi'),out=[];
 for(const m of quickAnimationMask(src).matchAll(re)){
  const start=m.index+m[1].length+m[2].length+m[3].length,value=Number(m[4]);if(value<0||value>255)continue;
  out.push({start,end:start+m[4].length,value})
 }
 return out
}
function nativeBackgroundAlphaOwners(id){
 return nativeBackgroundAnimationFiles().map(f=>({f,rows:nativeBackgroundAlphaRows(file(f),id)})).filter(x=>x.rows.length)
}
function importedBackgroundVisible(l){
 const t=importedNativeBackground(l);if(!t)return false;
 return visibleControl(t.node)&&Number(val(t.node,'alpha','255'))>0
}
function writeNativeBackgroundAlphas(f,rows,values){
 let src=file(f);for(let i=rows.length-1;i>=0;i--)src=src.slice(0,rows[i].start)+String(values[i])+src.slice(rows[i].end);
 if(src===db.files[f])delete S.files[f];else if(src!==file(f))S.files[f]=src
}
function setImportedBackgroundVisible(l,on){
 const t=importedNativeBackground(l);if(!t)throw Error('Missing installed background panel.');
 const alpha=on?255:0;
 // The same exact target alpha can be reset by native low/buff/normal animation events.
 const owners=nativeBackgroundAlphaOwners(t.id);
 patch(t.file,t.node,{visible:1,alpha});
 for(const {f,rows} of owners)writeNativeBackgroundAlphas(f,rows,rows.map(()=>alpha));
 if(file(t.file)===db.files[t.file])delete S.files[t.file];
}
function restoreImportedBackground(l){
 const t=importedNativeBackground(l);if(!t)return;
 const owners=nativeBackgroundAlphaOwners(t.id),plans=owners.map(({f,rows})=>{
  const base=nativeBackgroundAlphaRows(db.files[f]||'',t.id);
  if(base.length!==rows.length)throw Error('Animation source changed structurally. Undo or restore the original animation resource instead.');
  return {f,rows,values:base.map(r=>r.value)}
 });
 patch(t.file,t.node,{visible:val(t.base,'visible','1'),alpha:val(t.base,'alpha','0')});
 if(file(t.file)===db.files[t.file])delete S.files[t.file];
 for(const p of plans)writeNativeBackgroundAlphas(p.f,p.rows,p.values)
}
function inspectImportedBackground(l){
 const t=importedNativeBackground(l);if(!t)return false;
 const visible=importedBackgroundVisible(l),owners=nativeBackgroundAlphaOwners(t.id);
 right.append(hint('This installed HUD uses '+t.id+' instead of the off-screen stock image. Its fill, alpha and geometry are native.'),field('Background visibility',select([['1','Visible'],['0','Transparent / hidden']],visible?'1':'0',v=>change(()=>setImportedBackgroundVisible(l,v==='1')))),btn(visible?'Remove background':'Show imported background',()=>change(()=>setImportedBackgroundVisible(l,!visible)),'wide'),props(t.file,t.node,t.keys.filter(k=>!/^(?:xpos|ypos|wide|tall|zpos)/i.test(k))),btn('Restore imported visibility defaults',()=>change(()=>restoreImportedBackground(l)),'wide'));
 if(owners.length)right.append(hint('Visibility also updates '+owners.reduce((n,x)=>n+x.rows.length,0)+' existing native Alpha directives in '+owners.map(x=>x.f).join(', ')+'. Other animation properties and timing stay untouched.'));
 const fill=css(val(t.node,'bgcolor_override'),'rgba(0,0,0,0)'),alpha=Number(fill.match(/,\s*([0-9.]+)\)$/)?.[1]??0);
 if(!alpha)right.append(hint('Its current fill color is fully transparent or unresolved. Choose an opaque native background color too.'));
 return true
}

const kothFile=UI+'hudobjectivekothtimepanel.res',timeFile=UI+'hudobjectivetimepanel.res',flagFile=UI+'hudobjectiveflagpanel.res';
const medicFile=UI+'hudmediccharge.res',pipesFile=UI+'huddemomanpipes.res';
const stockClassStats=[
 [],[125,6,32],[125,0,25],[200,4,20],[175,4,16],[150,40,150],
 [300,0,200],[175,0,200],[125,6,24],[125,6,32]
];
let team='RED',healthState='Full',teamSize=6,gameClassPreview='model',gameFlagPreview='home';
function progressBar(meter,parent,owner,percent=.7){
 if(!visibleControl(meter))return;
 const [x,y,w,h]=localRect(meter,parent);
 box(x,y,w,h,css(val(meter,'bgcolor_override',val(owner,'MeterBG','ProgressBar.BgColor'))));
 box(x,y,w*percent,h,css(val(meter,'fgcolor_override',val(owner,'MeterFG','ProgressBar.FgColor'))))
}
function buildingStrip(parent){
 // CHudBuildingStatusContainer::RepositionObjectPanels stacks each resource at a 9-unit inset.
 const x=parent[0]+9,y=parent[1]+9;
 let top=y,width=0;
 for(const name of ['sentrygun','dispenser','tele_entrance','tele_exit']){
  const f=tree(UI+'hud_obj_'+name+'.res'),root=findBlock(f,'BuildingStatusItem');
  if(!visibleControl(root))continue;
  const rect=[x,top,px(val(root,'wide')),px(val(root,'tall'))];
  for(const b of childBlocks(childBlocks(f)[0])){
   if(!visibleControl(b)||!val(b,'icon'))continue;
   const box=localRect(b,rect);
   hudIcon(val(b,'icon'),box);
   width=Math.max(width,box[0]+box[2]-x)
  }
  const panel=findBlock(f,'NotBuiltPanel'),label=findBlock(panel,'NotBuiltLabel');
  if(visibleControl(panel)&&visibleControl(label))hudLabel(label,stockText(val(label,'labelText')),localRect(label,localRect(panel,rect)));
  top+=rect[3]
 }
 return [x,y,width,top-y]
}
function smallHealth(b,parent){
 if(!b)return;
 const rect=localRect(b,parent),f=tree(UI+'spectatorguihealth.res');
 const bg=findBlock(f,'PlayerStatusHealthImageBG'),fill=findBlock(f,'PlayerStatusHealthImage'),label=findBlock(f,'PlayerStatusHealthValue');
 if(visibleControl(bg))panelImage(bg,localRect(bg,rect));
 if(visibleControl(fill))sprite('hud/health_color',localRect(fill,rect));
 if(visibleControl(label))hudLabel(label,'125',localRect(label,rect));
 return rect
}
function matchBackdrop(){
 // The top photo in the stock 2Fort sheet has a thin tilted paper border.
 const width=272,height=204,k=Math.max(W/width,H/height);
 ctx.drawImage(art.fort,26+(width-W/k)/2,27+(height-H/k)/2,W/k,H/k,0,0,W,H)
}

function importedGameplay(){return !!globalThis.__studioAssetPack&&db?.customResources?.length>0&&(scene==='Gameplay'||scene==='Pause')}
function gameSourceValue(b,k,d=''){
 if(!importedGameplay()||db.customMergeVersion>=2)return val(b,k,d);
 // Old imported packs can contain late inherited Windows/disabled fallback pairs.
 // Authored unconditional values take precedence; never interpret unknown platform flags.
 const fields=b?.entries.filter(e=>e.type==='pair'&&e.key.toLowerCase()===k.toLowerCase())||[];
 return (fields.filter(e=>!e.condition).at(-1)||fields.filter(e=>/^\[\$(?:WIN32|WINDOWS)\]$/i.test(e.condition||'')||/^\[!\$(?:POSIX|LINUX|OSX|X360|PS3)\]$/i.test(e.condition||'')).at(-1))?.value??d
}
function nativeGameRect(b,parent){
 const [x,y,pw,ph]=parent,a=gameSourceValue(b,'wide','100'),d=gameSourceValue(b,'tall','30');
 let w=nativeMenuNum(a,pw),h=nativeMenuNum(d,ph);
 if(a.startsWith('o'))w=nativeMenuNum(a,pw,0,h);if(d.startsWith('o'))h=nativeMenuNum(d,ph,0,w);
 return [x+nativeMenuNum(gameSourceValue(b,'xpos'),pw,w),y+nativeMenuNum(gameSourceValue(b,'ypos'),ph,h),w,h]
}
function nativeGamePinnedRect(b,parent,siblings,seen=new Set()){
 const r=nativeGameRect(b,parent),target=gameSourceValue(b,'pin_to_sibling');
 if(!target||seen.has(b))return r;
 const sibling=siblings.find(c=>c!==b&&(c.name.toLowerCase()===target.toLowerCase()||gameSourceValue(c,'fieldName').toLowerCase()===target.toLowerCase()));
 if(!sibling||seen.has(sibling))return r;
 const next=new Set(seen);next.add(b);const s=nativeGamePinnedRect(sibling,parent,siblings,next),a=nativeMenuPinCorner(gameSourceValue(b,'pin_corner_to_sibling'),r[2],r[3]),z=nativeMenuPinCorner(gameSourceValue(b,'pin_to_sibling_corner'),s[2],s[3]);
 const offset=k=>/^[+-]?\d+(?:\.\d+)?$/.test(gameSourceValue(b,k))?+gameSourceValue(b,k):0;
 r[0]=s[0]+z[0]-a[0]-offset('xpos');r[1]=s[1]+z[1]-a[1]-offset('ypos');return r
}
function gameResourceRect(f,b,parent){
 if(!importedGameplay()||!b)return localRect(b,parent);
 const wrapper=childBlocks(tree(f))[0];
 const search=(node,target,path=[])=>{for(const child of childBlocks(node)){const next=[...path,{b:child,siblings:childBlocks(node)}];if(child===target)return next;const p=search(child,target,next);if(p)return p}};
 const path=search(wrapper,b);
 // The passed origin is already the runtime panel's rectangle; resource roots are not applied twice.
 const rootName=({[pfile]:'HudPlayerHealth',[afile]:'HudWeaponAmmo',[flagFile]:'ObjectiveStatusFlagPanel',[timeFile]:'ObjectiveStatusTimePanel',[medicFile]:'HudMedicCharge',[pipesFile]:'HudDemomanPipes'})[f];
 let r=parent;
 for(const entry of path||[]){if(entry.b.name===rootName&&entry.b!==b)continue;r=nativeGamePinnedRect(entry.b,r,entry.siblings)}
 return path?r:nativeGameRect(b,parent)
}
function gameLayoutRect(b){const screen=[0,0,W,H];return importedGameplay()?nativeGamePinnedRect(b,screen,childBlocks(childBlocks(tree(LAY))[0])):localRect(b,screen)}
const gameplayPinnedLayer=l=>importedNativeBackground(l)?!!val(importedNativeBackground(l).node,'pin_to_sibling'):l?.[3]==='speedometer'?hasControl(l)&&nativeSpeedometerFixed(l):l?.[1]===LAY&&game.includes(l)&&hasControl(l)&&!!val(info(l),'pin_to_sibling');
function nativeGameInView(r){return r&&r[2]>0&&r[3]>0&&r[0]<W&&r[1]<H&&r[0]+r[2]>0&&r[1]+r[3]>0}
function nativeGameAlpha(b){const n=Number(gameSourceValue(b,'alpha','255'));return Number.isFinite(n)?Math.max(0,Math.min(1,n/255)):1}
function nativeGameDecorative(b){
 const type=gameSourceValue(b,'ControlName').toLowerCase();
 return (/^(?:imagepanel|ctfimagepanel|scalableimagepanel|editablepanel|panel)$/.test(type)||['label','cexlabel'].includes(type)&&!gameSourceValue(b,'labelText'))&&['image','teambg_2','teambg_3','fillcolor','bgcolor_override','bgcolor'].some(k=>gameSourceValue(b,k))
}
function nativeGameRootChildren(f,id){
 const wrapper=childBlocks(tree(f))[0],root=childBlocks(wrapper).find(b=>b.name.toLowerCase()===id.toLowerCase());
 return [...childBlocks(wrapper).filter(b=>b!==root),...childBlocks(root).filter(b=>gameSourceValue(b,'ControlName'))].filter(b=>gameSourceValue(b,'ControlName'))
}
function drawNativeGameDecoration(f,b,parent,options={}){
 const alpha=nativeGameAlpha(b);
 if(!b||!alpha||!options.runtime&&!visibleControl(b))return null;
 const r=gameResourceRect(f,b,parent);if(!nativeGameInView(r))return null;
 const fill=gameSourceValue(b,'fillcolor'),bg=gameSourceValue(b,'bgcolor_override',gameSourceValue(b,'bgcolor'));
 ctx.save();ctx.globalAlpha*=alpha;
 // ImagePanel fillcolor is its own native image fill, independent of Panel::PaintBackground.
 if(fill)box(...r,css(fill,'rgba(0,0,0,0)'));
 else if(bg&&gameSourceValue(b,'paintbackground','1')!=='0')box(...r,css(bg,'rgba(0,0,0,0)'));
 const side=options.side||'';
 if(gameSourceValue(b,'image')||side&&gameSourceValue(b,side==='red'?'teambg_2':'teambg_3'))panelImage(b,r,side);
 ctx.restore();return r
}
function drawNativeGameExtras(f,id,parent,excluded,side=''){
 if(!importedGameplay())return;
 // Custom HUDs can add arbitrarily named image/fill siblings, not just "*BG".
 // Draw static source controls only; do not guess dynamic text, models, or game panels.
 const known=new Set(excluded.map(v=>v.toLowerCase()));
 for(const b of nativeGameRootChildren(f,id).filter(v=>!known.has(v.name.toLowerCase())&&nativeGameDecorative(v)).sort((a,b)=>px(gameSourceValue(a,'zpos'))-px(gameSourceValue(b,'zpos'))))drawNativeGameDecoration(f,b,parent,{side})
}
function nativeGameTeamPortrait(n,color,own,rect){
 const stem=(db.names[n]||'Scout').toLowerCase(),key=own?'vgui/class_portraits/'+stem+(color==='blue'?'_blue':'')+'_alpha':'vgui/class_portraits/silhouette_alpha';
 if(stockImage(key))sprite(key,rect);else if(own&&art[n])portrait(art[n],...rect);
 // Unknown enemy classes are intentional in the real client. Do not invent enemy class or use an opaque silhouette texture.
}

function visibleControl(b){return b&&gameSourceValue(b,'visible')!=='0'}
function portrait(img,x,y,w,h){
 if(!img||w<=0||h<=0)return;
 const k=Math.min(w/img.width,h/img.height),iw=img.width*k,ih=img.height*k;
 ctx.drawImage(img,x+(w-iw)/2,y+h-ih,iw,ih)
}
function teamStrip(b,parent){
 const style=findBlock(b,'playerpanels_kv'),frame=findBlock(tree(UI+'hudmatchstatus.res'),'BGFrame');
 if(frame&&visibleControl(findBlock(frame,'if_match')||frame))drawBorder(val(frame,'border'),localRect(frame,controlParent(game[14])));
 const [x,y,w]=parent,gap=px(val(b,teamSize===6?'6v6_gap':'12v12_gap'));
 const health=[1,.84,.27,.54,.75,1];
 const ranges=[];
 const bg=findBlock(style,'classimagebg'),face=findBlock(style,'classimage'),bar=findBlock(style,'healthbar');
 for(const [prefix,color] of [['team1','blue'],['team2','red']]){
  const start=x+num(val(b,prefix+'_base_x'),w),west=val(b,prefix+'_grow_dir')==='west';
  const size=teamSize===6?px(val(b,'max_size')):(px(val(b,prefix+'_max_expand'))-gap*(teamSize-1))/teamSize;
  const own=(team==='RED')===(color==='red');
  for(let i=0;i<teamSize;i++){
   const left=start+(west?-size-i*(size+gap):i*(size+gap));
   const rect=[left,y,size,px(val(style,'tall'))];
   ctx.save();ctx.beginPath();ctx.rect(...rect);ctx.clip();
   if(visibleControl(bg))box(...localRect(bg,rect),css(val(style,'color_portrait_bg_'+color)));
   const n=i?(role+i-1)%9+1:role;
   if(visibleControl(face)){const r=localRect(face,rect);if(importedGameplay())nativeGameTeamPortrait(n,color,own,r);else sprite(own?classImage(n,color):'unknown',r)}
   if(own&&visibleControl(bar)){
    const [a,c,d,e]=localRect(bar,rect);
    const fraction=i===0&&healthState==='Low'?.22:health[i%health.length];
    const category=fraction<px(val(style,'percentage_health_low'))?'low':fraction<px(val(style,'percentage_health_med'))?'med':'high';
    box(a,c,d,e,css(val(bar,'bgcolor_override')));box(a,c,d*fraction,e,css(val(style,'color_bar_health_'+category)))
   }
   ctx.restore();
   ranges.push({x:left,y,w:size,h:px(val(bar,'ypos'))+px(val(bar,'tall'))})
  }
 }
 return unionBox(ranges)
}
function localRect(b,parent=[0,0,W,H]){
 if(importedGameplay())return nativeGameRect(b,parent);
 const [x,y,pw,ph]=parent,w=num(val(b,'wide','100'),pw),h=num(val(b,'tall','30'),ph);
 return [x+num(val(b,'xpos','0'),pw,w),y+num(val(b,'ypos','0'),ph,h),w,h]
}
function hudLabel(b,value,rect,fallback=css('TanLight'),colorKey='fgcolor_override',labelFont='font',forcedColor=''){
 const [x,y,w,h]=rect,align=val(b,'textAlignment','center').toLowerCase();
 const horizontal=align.includes('west')||align.includes('left')?'left':align.includes('east')||align.includes('right')?'right':'center';
 const font=val(b,labelFont),size=fontHeight(font,16),inset=px(val(b,'textinsetx'));
 const tx=horizontal==='left'?x+inset:horizontal==='right'?x+w-inset:x+w/2;
 const ty=align.includes('south')?y+h-size*.45:align.includes('north')?y+size*.45:y+h/2;
 const colors=forcedColor||val(b,colorKey,val(b,'fgcolor'));
 if(w<=0||h<=0)return;
 const lines=String(value).split('\n');
 lines.forEach((line,i)=>text(line,tx,ty+px(val(b,'textinsety'))+(i-(lines.length-1)/2)*size,size,css(colors,fallback),Math.max(1,w-inset*2),horizontal,font))
}

const transparentBackground='studio_controls/transparent_bg';
const gameBackgroundLayer=l=>['healthBg','ammoBg','classBg'].includes(l?.[3]);
const gameBackgroundFields=l=>l[3]==='healthBg'?['image']:['image','teambg_2','teambg_3','teambg_2_lodef','teambg_3_lodef'];
const gameBackgroundLayers=()=>game.filter(gameBackgroundLayer);
function checkGameBackgrounds(p){
 if(!Object.hasOwn(p,'gameBackgrounds'))p.gameBackgrounds={};
 const map=p.gameBackgrounds;
 if(!map||typeof map!=='object'||Array.isArray(map)||Object.keys(map).length>3)throw Error('Invalid background settings.');
 for(const [id,refs] of Object.entries(map)){
  const l=gameBackgroundLayers().find(v=>v[2]===id);
  if(!l||!refs||typeof refs!=='object'||Array.isArray(refs)||!Object.entries(refs).every(([k,v])=>gameBackgroundFields(l).includes(k)&&clean(v,512)&&materialKey(v)!=='vgui/'+transparentBackground))throw Error('Invalid background material.')
 }
}
function gameBackgroundVisible(l){
 if(importedNativeBackground(l))return importedBackgroundVisible(l);
 if(!gameBackgroundLayer(l)||!hasControl(l))return false;
 const b=info(l);return visibleControl(b)&&gameBackgroundFields(l).some(k=>val(b,k)&&materialKey(val(b,k))!=='vgui/'+transparentBackground)
}
function setGameBackgroundVisible(l,visible){
 if(importedNativeBackground(l))return setImportedBackgroundVisible(l,visible);
 if(!gameBackgroundLayer(l)||!hasControl(l))throw Error('Missing background control.');
 const b=info(l),keys=gameBackgroundFields(l),base=findBlock(parseKv(db.files[l[1]]),l[2]);
 const map={...S.gameBackgrounds},backup=map[l[2]],values={};
 if(visible){
  for(const k of keys){
   const current=val(b,k);
   const v=materialKey(current)!=='vgui/'+transparentBackground&&current?current:backup?.[k]||val(base,k)||val(base,'image');
   if(v)values[k]=v.replaceAll('\\','/')
  }
  values.visible=1;delete map[l[2]];
 }else{
  const refs={...backup};
  for(const k of keys){
   const v=val(b,k);if(v&&materialKey(v)!=='vgui/'+transparentBackground)refs[k]=v.replaceAll('\\','/');
   values[k]=transparentBackground
  }
  map[l[2]]=refs
 }
 patch(l[1],b,values);S.gameBackgrounds=map;checkGameBackgrounds(S)
}
function inspectGameBackground(l){
 if(inspectImportedBackground(l))return;
 const visible=gameBackgroundVisible(l);
 right.append(field('Background visibility',select([['1','Visible'],['0','Transparent / hidden']],visible?'1':'0',v=>change(()=>setGameBackgroundVisible(l,v==='1')))));
 right.append(btn(visible?'Remove background':'Restore background',()=>change(()=>setGameBackgroundVisible(l,!visible)),'wide'));
 if(visible)inspectImages(l);
 right.append(hint('This changes only the native background material. Transparent material works even when TF2 re-shows a health panel or switches its team image. The numbers, health fill and warning effects stay separate.'))
}
function inspectParentBackground(l){
 const kind={health:'healthBg',ammo:'ammoBg',class:'classBg'}[l[3]],child=game.find(v=>v[3]===kind);
 if(!child||!hasControl(child))return;
 const visible=gameBackgroundVisible(child);
 right.append(title('Background'),btn(visible?'Remove background':importedNativeBackground(child)?'Show imported background':'Restore background',()=>change(()=>setGameBackgroundVisible(child,!visible)),'wide'),btn('Edit background layer',()=>chooseLayer(game.indexOf(child)),'wide'))
}


const meterKinds=['meter','medic','pipes','shield','bow'];
const sharedMeterLayers=()=>game.filter(l=>meterKinds.includes(l[3])&&hasControl(l));
function selectedMeterIndex(){return game[sel]?.[3]==='meterBg'?game[sel][5]:sel}
const meterBackdrop=owner=>meterBackgroundDefs.find(l=>l[5]===owner);
let pipePreview='count',medicPreview='normal';
const meterFile=l=>l[3]==='meter'?l[1]:({medic:medicFile,pipes:pipesFile,shield:UI+'huddemomancharge.res',bow:UI+'hudbowcharge.res'}[l[3]]);
function meterChild(l,id){
 const f=meterFile(l);if(!f)return null;
 const b=findBlock(tree(f),id);if(b)return {file:f,block:b};
 // Pyro inherits the default item-effect resource instead of supplying its own children.
 if(l[3]==='meter'&&f.endsWith('_pyro.res')){const base=game[6][1],inherited=findBlock(tree(base),id);if(inherited)return {file:base,block:inherited}}
 return null
}
function meterRootValue(l,k){
 const v=val(info(l),k);return v||((l[3]==='meter'&&l[1].endsWith('_pyro.res'))?val(info(game[6]),k):'')
}
function meterParentRect(l){
 const w=num(meterRootValue(l,'wide')||'100',W),h=num(meterRootValue(l,'tall')||'50',H);
 return [num(meterRootValue(l,'xpos')||'0',W,w),num(meterRootValue(l,'ypos')||'0',H,h),w,h]
}
function meterBar(l){
 const n=meterChild(l,l[3]==='meter'?'ItemEffectMeter':'ChargeMeter');
 return n&&visibleControl(n.block)&&val(n.block,'enabled')!=='0'?n:null
}
function applySharedMeterStyle(source,{position=true,size=true,colors=false,alignBars=false}={}){
 if(!meterKinds.includes(source[3])||!hasControl(source))throw Error('Choose a native meter.');
 const src=meterBar(source),sourceRect=pos(source),layout={};
 const sourceBarRect=src?localRect(src.block,sourceRect):null;
 if(position)for(const k of ['xpos','ypos','xpos_minmode','ypos_minmode']){const v=meterRootValue(source,k);if(v)layout[k]=v}
 const dims={};if(size&&src)for(const k of ['wide','tall','wide_minmode','tall_minmode']){const v=val(src.block,k);if(v)dims[k]=v}
 const shade={};if(colors)for(const k of ['MeterFG','MeterBG']){const v=meterRootValue(source,k);if(v)shade[k]=v}
 const done=new Set();
 for(const target of sharedMeterLayers()){
  if(target===source)continue;
  const b=info(target),parentProps={},targetRect=pos(target);let bar=meterBar(target);
  for(const [k,v] of Object.entries({...layout,...shade}))if(val(b,k))parentProps[k]=v;
  if(position&&alignBars&&bar&&sourceBarRect){
   const [x,y,w,h]=localRect(bar.block,targetRect);
   parentProps.xpos=anchor(sourceBarRect[0]-(x-targetRect[0]),W,0,meterRootValue(source,'xpos'));
   parentProps.ypos=anchor(sourceBarRect[1]-(y-targetRect[1]),H,0,meterRootValue(source,'ypos'))
  }
  if(bar&&Object.keys(dims).length){
   const [x,y,w,h]=localRect(bar.block,[0,0,targetRect[2],targetRect[3]]);
   if(val(b,'wide')&&x+px(dims.wide)>targetRect[2])parentProps.wide=Math.ceil(x+px(dims.wide));
   if(val(b,'tall')&&y+px(dims.tall)>targetRect[3])parentProps.tall=Math.ceil(y+px(dims.tall))
  }
  if(Object.keys(parentProps).length)patch(target[1],b,parentProps);
  bar=meterBar(target);if(!bar||!Object.keys(dims).length)continue;
  const key=bar.file+'/'+bar.block.name;if(done.has(key))continue;done.add(key);
  if(src&&bar.file===src.file&&bar.block.name===src.block.name)continue;
  const oldWidth=px(val(bar.block,'wide')),newWidth=px(dims.wide),origin=px(val(bar.block,'xpos'));
  const props={};for(const [k,v] of Object.entries(dims))if(val(bar.block,k))props[k]=v;
  if(Object.keys(props).length)patch(bar.file,bar.block,props);
  if(target[3]==='medic'&&oldWidth>0&&newWidth>0){
   const ratio=newWidth/oldWidth;
   for(let i=1;i<=4;i++){
    const seg=meterChild(target,'ChargeMeter'+i);if(!seg)continue;
    const b=seg.block,p={wide:Math.max(1,Math.round(px(val(b,'wide'))*ratio)),xpos:Math.round(origin+(px(val(b,'xpos'))-origin)*ratio)};
    if(dims.tall)p.tall=dims.tall;
    patch(seg.file,b,p)
   }
  }
 }
}
function inspectMeterLayer(l){
 if(l[3]==='flag'){inspectNativeFlagObjective();return}
 if(!meterKinds.includes(l[3]))return;
 const variants=sharedMeterLayers();
 right.append(title('Shared meter layout'),field('Weapon / item variant',select(variants.map(v=>[game.indexOf(v),gameNames[game.indexOf(v)]]),game.indexOf(l),v=>{chooseLayer(+v);autosave()})));
 const decoration=meterBackdrop(game.indexOf(l));
 if(decoration&&hasControl(decoration))right.append(btn(decorationVisible(decoration)?'Remove meter background':'Restore meter background',()=>change(()=>setDecorationVisible(decoration,!decorationVisible(decoration))),'wide'));
 if(l[3]==='pipes')right.append(field('Preview state',select([['count','Active stickybombs'],['shield','Shield recharge']],pipePreview,v=>{pipePreview=v;render();autosave()})));
 if(l[3]==='medic')right.append(field('Preview state',select([['normal','Standard Medigun'],['vaccinator','Vaccinator (four segments)']],medicPreview,v=>{medicPreview=v;render();autosave()})));
 const opts={position:true,size:!!meterBar(l),colors:false,alignBars:!!meterBar(l)};
 for(const [k,name] of [['position','Match panel location'],['alignBars','Align progress bars at the same spot'],['size','Match progress bar width and height'],['colors','Match supported meter colors']]){
  const c=el('input');c.type='checkbox';c.checked=opts[k];c.disabled=['size','alignBars'].includes(k)&&!meterBar(l)||k==='colors'&&!meterRootValue(l,'MeterFG');c.onchange=()=>opts[k]=c.checked;const row=field(name,c);row.className='score-check';right.append(row)
 }
 right.append(btn('Apply to all meter variants',()=>change(()=>applySharedMeterStyle(l,opts),'Applied shared layout to native meter resources'),'wide'),hint('TF2 uses separate native resources for stickies, Mediguns, bows and other item meters. This copies the selected settings to those resources; it does not replace the game\'s weapon logic or runtime colors. Multiple equipped meters can be shifted by TF2; sticky count and launch charge can coexist, so check the individual placement if they overlap.'));
 const root=info(l);if(val(root,'MeterFG'))right.append(title('Native meter palette'),props(l[1],root,['MeterFG','MeterBG']));
 const names=l[3]==='meter'?[
 ['ItemEffectMeterBG','Background'],['ItemEffectMeterLabel','Label'],['ItemEffectMeter','Progress bar'],['ItemEffectMeterCount','Count'],['ItemEffectIcon','Icon']
 ]:l[3]==='medic'?[['Background','Background'],['ChargeLabel','Charge label'],['IndividualChargesLabel','Vaccinator label'],['ChargeMeter','Progress bar'],...[1,2,3,4].map(n=>['ChargeMeter'+n,'Vaccinator segment '+n])]:l[3]==='pipes'?[['background','Background'],['ChargeLabel','Recharge label'],['ChargeMeter','Shield recharge bar'],['PipesPresentPanel','Active count panel'],['NoPipesPresentPanel','Empty count panel']]:[['ChargeMeter','Progress bar']];
 for(const [id,titleText] of names){
  const n=meterChild(l,id);if(!n)continue;const b=n.block,isLabel=val(b,'ControlName').toLowerCase().includes('label'),isImage=val(b,'ControlName').toLowerCase().includes('imagepanel');
  right.append(title(titleText),...(n.file!==meterFile(l)?[hint('Inherited from the base item meter.')]:[]),props(n.file,b,isLabel?labelKeys:isImage?[...layoutKeys,'visible','image',...['teambg_2','teambg_3'].filter(k=>val(b,k))]:layoutKeys));
 }
}
function renderGenericMeter(l,parent,side){
 const bg=meterChild(l,'ItemEffectMeterBG'),name=meterChild(l,'ItemEffectMeterLabel'),count=meterChild(l,'ItemEffectMeterCount'),icon=meterChild(l,'ItemEffectIcon'),bar=meterBar(l);
 const sample=l[5]||'Ball';
 if(bg&&visibleControl(bg.block))panelImage(bg.block,localRect(bg.block,parent),side);
 if(name&&visibleControl(name.block))hudLabel(name.block,sample,localRect(name.block,parent));
 if(count&&visibleControl(count.block))hudLabel(count.block,'3',localRect(count.block,parent));
 if(icon&&visibleControl(icon.block))panelImage(icon.block,localRect(icon.block,parent),side);
 if(bar)progressBar(bar.block,parent,l[1].endsWith('_pyro.res')&&!val(info(l),'MeterFG')?info(game[6]):info(l));
}


const flagStatusFile=UI+'flagstatus.res',flagMaterialRoot='hud/objectives_flagpanel_';
const nativeFlagOptions=[
 ['home','Both flags home'],['enemyDropped','Enemy flag dropped'],['enemyStolen','Enemy flag stolen'],
 ['ownDropped','Own flag dropped'],['ownStolen','Own flag stolen'],['carrying','Carrying enemy flag'],
 ['observing','Spectating teammate carrying flag']
];
function nativeFlagSample(){
 const own=team==='RED'?'red':'blue',enemy=own==='red'?'blue':'red',states={blue:'home',red:'home'};
 if(gameFlagPreview.startsWith('enemy'))states[enemy]=gameFlagPreview.endsWith('Dropped')?'dropped':'stolen';
 if(gameFlagPreview.startsWith('own'))states[own]=gameFlagPreview.endsWith('Dropped')?'dropped':'stolen';
 if(['carrying','observing'].includes(gameFlagPreview))states[enemy]='stolen';
 return {own,enemy,states,carrying:gameFlagPreview==='carrying',observing:gameFlagPreview==='observing'}
}
function nativeFlagCompass(color,noArrow=false){return flagMaterialRoot+'compass_'+color+(noArrow?'_noarrow':'')}
function nativeFlagStatus(status){return flagMaterialRoot+'ico_flag_'+(status==='stolen'?'moving':status)}
function nativeFlagCarried(color){return flagMaterialRoot+'carried_'+color}
function nativeFlagPaint(key,block,rect,runtime=false){
 const alpha=nativeGameAlpha(block);if(!block||!alpha||!nativeGameInView(rect)||!runtime&&!visibleControl(block))return null;
 // Hardcoded engine material keys are resolved from the selected local pack, including its VMT aliases.
 // Missing images stay unrendered rather than silently substituting a different state or stock art.
 if(!stockImage(key))return null;
 ctx.save();ctx.globalAlpha*=alpha;sprite(key,rect,gameSourceValue(block,'ControlName').toLowerCase()==='ctfarrowpanel'?null:css(gameSourceValue(block,'drawcolor'),null));ctx.restore();return rect
}
function nativeFlagLabel(b,value,rect,runtime=false){
 const alpha=nativeGameAlpha(b);if(!b||!alpha||!nativeGameInView(rect)||!runtime&&!visibleControl(b))return null;
 ctx.save();ctx.globalAlpha*=alpha;hudLabel(b,value,rect);ctx.restore();return rect
}
function drawNativeFlagObjective(root,parent){
 const sample=nativeFlagSample(),nodes=nativeGameRootChildren(flagFile,'ObjectiveStatusFlagPanel');
 const rects=[],remember=r=>{if(nativeGameInView(r))rects.push({x:r[0],y:r[1],w:r[2],h:r[3]})};
 const sort=(a,b)=>px(gameSourceValue(a,'zpos'))-px(gameSourceValue(b,'zpos'));
 const scores={BlueScore:'1',BlueScoreShadow:'1',RedScore:'0',RedScoreShadow:'0',PlayingTo:'Playing to 3'};
 for(const b of nodes.sort(sort)){
  const id=b.name,r=gameResourceRect(flagFile,b,parent);
  if(id==='BlueFlag'||id==='RedFlag'){
   if(sample.carrying||!nativeGameAlpha(b)||!nativeGameInView(r))continue;
   const color=id==='BlueFlag'?'blue':'red',state=sample.states[color],parts=nativeGameRootChildren(flagStatusFile,'FlagStatus').sort(sort);
   for(const p of parts){
    const q=gameResourceRect(flagStatusFile,p,r);
    if(p.name==='Arrow')remember(nativeFlagPaint(nativeFlagCompass(color,sample.observing&&color===sample.enemy),p,q));
    else if(p.name==='StatusIcon')remember(nativeFlagPaint(nativeFlagStatus(state),p,q));
    else if(nativeGameDecorative(p))remember(drawNativeGameDecoration(flagStatusFile,p,r))
   }
  }else if(id==='CaptureFlag'){
   if(sample.carrying)remember(nativeFlagPaint(nativeFlagCompass(sample.own),b,r,true))
  }else if(id==='CarriedImage'||id==='SpecCarriedImage'){
   if(id==='CarriedImage'?sample.carrying:sample.observing)remember(nativeFlagPaint(nativeFlagCarried(sample.enemy),b,r,true))
  }else if(Object.hasOwn(scores,id))remember(nativeFlagLabel(b,scores[id],r,id==='PlayingTo'));
  else if(['PoisonTimeLabel','PoisonIcon','OutlineImage'].includes(id))continue; // Powerup-only controls and SDK-initialized alpha 0 animated carried outline.
  else if(nativeGameDecorative(b))remember(drawNativeGameDecoration(flagFile,b,parent,{runtime:id==='PlayingToBG'}));
  else if(visibleControl(b)&&gameSourceValue(b,'ControlName').toLowerCase().includes('label')){
   const value=gameSourceValue(b,'labelText');if(value&&!value.startsWith('%'))remember(nativeFlagLabel(b,stockText(value),r))
  }
 }
 if(!rects.length)return parent;
 const bounds=unionBox(rects);return [bounds.x,bounds.y,bounds.w,bounds.h]
}
function inspectNativeGameExtras(l){
 const spec=l[3]==='health'?[pfile,'HudPlayerHealth',['PlayerStatusHealthImageBG','PlayerStatusHealthImage','PlayerStatusHealthBonusImage','PlayerStatusHealthValue','PlayerStatusHealthValueShadow','PlayerStatusMaxHealthValue']]:l[3]==='ammo'?[afile,'HudWeaponAmmo',['HudWeaponAmmoBG','AmmoInClip','AmmoInClipShadow','AmmoInReserve','AmmoInReserveShadow','AmmoNoClip','AmmoNoClipShadow']]:null;
 if(!spec||!importedGameplay())return;
 const [f,id,excluded]=spec,known=new Set(excluded.map(v=>v.toLowerCase()));
 const nodes=nativeGameRootChildren(f,id).filter(b=>!known.has(b.name.toLowerCase())&&nativeGameDecorative(b));
 if(!nodes.length)return;
 const panel=el('details');panel.append(el('summary','Imported native decorations'));
 for(const b of nodes){
 const keys=['xpos','ypos','wide','tall','zpos','visible','alpha','image','teambg_2','teambg_3','fillcolor','bgcolor_override','bgcolor','drawcolor'].filter(k=>gameSourceValue(b,k)!=='');
 panel.append(title(b.name),props(f,b,keys));inspectNativeButtonArt([b.name,f,b.name,'nativeImage'],panel);
 }
 right.append(panel)
}
function inspectNativeFlagObjective(){
 right.append(title('Flag preview'),field('Sample flag state',select(nativeFlagOptions,gameFlagPreview,v=>{gameFlagPreview=v;render();autosave()})),hint('Static sample, not live flag positions. The compass uses the game-owned material for each team. A no-arrow compass is only used when spectating a carrier in first person. Status icons and carried pictures are selected by TF2 at runtime. Missing decoded local materials will not be replaced with mock art. The game’s pulsing carried-flag animation is not simulated.'));
 for(const [f,id] of [[flagFile,'ObjectiveStatusFlagPanel'],[flagStatusFile,'FlagStatus']]){
  for(const b of nativeGameRootChildren(f,id)){
   const n=b.name,kind=gameSourceValue(b,'ControlName').toLowerCase();
   if(!nativeGameDecorative(b)&&!kind.includes('label')&&!['BlueFlag','RedFlag','Arrow','CaptureFlag','CarriedImage','SpecCarriedImage','StatusIcon'].includes(n))continue;
   const runtimeImage=['Arrow','CaptureFlag','CarriedImage','SpecCarriedImage','StatusIcon'].includes(n);
   const runtimeVisibility=['BlueFlag','RedFlag','CaptureFlag','CarriedImage','SpecCarriedImage','PlayingTo','PlayingToBG','PoisonIcon','PoisonTimeLabel','OutlineImage'].includes(n);
   const keys=['xpos','ypos','wide','tall','zpos','alpha',...(!runtimeVisibility?['visible']:[]),...(!runtimeImage?['image','teambg_2','teambg_3']:[]),'fillcolor','bgcolor_override','drawcolor','font','fgcolor','fgcolor_override','textAlignment'].filter(k=>gameSourceValue(b,k)!=='');
   if(!keys.length)continue;
   right.append(title(n),props(f,b,keys));
   if(runtimeImage||runtimeVisibility)right.append(hint(runtimeImage?'TF2 selects this material dynamically. Edit geometry here; do not override the resource image expecting a runtime material change.':'TF2 controls this panel’s visibility. Its source geometry and alpha still apply.'));
   if(!runtimeImage&&nativeButtonArtRows([n,f,n,'nativeImage']).length)inspectNativeButtonArt([n,f,n,'nativeImage']);
   right.append(btn('Inspect native control',()=>openRes(f,n),'wide'))
  }
 }
}

function drawGame(cleanView,options={}){
 matchBackdrop();showGraphics('Gameplay');
 const cream=css('TanLight'),dark='#242120da',side=team==='RED'?'red':'blue';
 const [maxHp,clip,reserve]=stockClassStats[role];
 const isGame=scene==='Gameplay';let reticlePainted=false;
 const meterIndex=selectedMeterIndex(),selectedKind=isGame&&tab==='Gameplay'?game[meterIndex]?.[3]:'';
 const medigun=role===5&&selectedKind==='medic';
 const backdropHit=(id,b,parent)=>{
  const i=game.findIndex(l=>l[2]===id);if(i<0||cleanView||!isGame)return;
  const target=importedNativeBackground(game[i])?.node||b;if(!target)return;
  const rect=gameResourceRect(game[i][1],target,parent);if(nativeGameInView(rect)&&(gameBackgroundVisible(game[i])||tab==='Gameplay'&&sel===i))hit('Gameplay',i,...rect,tab==='Gameplay'&&sel===i)
 };
 const label=(f,id,value,parent,runtime=false,forcedColor='')=>{
  const b=findBlock(tree(f),id);
  if(b&&(runtime||visibleControl(b))){const rect=[pfile,afile,flagFile,medicFile].includes(f)?gameResourceRect(f,b,parent):localRect(b,parent);if(!importedGameplay()||nativeGameInView(rect)&&gameSourceValue(b,'alpha','255')!=='0')hudLabel(b,value,rect,css('TanLight'),'fgcolor_override','font',forcedColor)}
 };
 for(const i of [1,0,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,...game.map((l,i)=>i>19&&l[3]==='meter'?i:-1).filter(i=>i>=0)]){
  const l=game[i],kind=l[3],b=findBlock(tree(l[1]),l[2]);
  if(!b||options.skipKinds?.includes(kind))continue;
  if(!visibleControl(b)&&!['target','timer'].includes(kind))continue;
  if(kind==='ammo'&&medigun||kind==='medic'&&!medigun||['bow','shield','disguise'].includes(kind)&&kind!==selectedKind||
     l[4]&&role!==l[4]||kind==='koth'&&mode!=='KOTH'||['flag','teams'].includes(kind)&&mode!=='CTF'||
     kind==='timer'&&mode!=='Round'||['target','damage'].includes(kind)&&selectedKind!==kind||
     kind==='meter'&&!(tab==='Gameplay'&&meterIndex===i))continue;
  let [x,y,w,h]=pos(l);
  const parent=[x,y,w,h];
  switch(kind){
   case 'teams': {
    const r=teamStrip(b,parent);
    [x,y,w,h]=[r.x,r.y,r.w,r.h];break
   }
   case 'class': {
    const source=tree(l[1]),bg=findBlock(source,'PlayerStatusClassImageBG'),model=findBlock(source,'classmodelpanel'),modelBg=findBlock(source,'classmodelpanelBG');
    // Retail defaults to the live 3D model when both model controls exist. A browser cannot render the game model.
    if(importedGameplay()&&gameClassPreview==='model'&&model&&modelBg){
     drawNativeGameDecoration(l[1],modelBg,controlParent(l));
     if(!cleanView&&isGame&&tab==='Gameplay'&&sel===i&&nativeGameInView(parent))hit('Gameplay',i,...parent,true);
     continue
    }
    if(importedGameplay()){
     drawNativeGameDecoration(l[1],bg,controlParent(l));
     if(nativeGameInView(parent)&&gameSourceValue(b,'alpha','255')!=='0')sprite(classImage(role,side),parent)
    }else{if(visibleControl(bg))panelImage(bg,localRect(bg,controlParent(l)),side);sprite(classImage(role,side),parent)}
    backdropHit('PlayerStatusClassImageBG',bg,controlParent(l));break
   }
   case 'health': {
    const hb=findBlock(tree(pfile),'PlayerStatusHealthImageBG');
    [x,y,w,h]=gameResourceRect(pfile,hb,parent);
    const low=healthState==='Low',bonus=healthState==='Overheal',hp=low?Math.round(maxHp*.22):bonus?Math.floor(maxHp*1.5/5)*5:maxHp;
    const threshold=maxHp*px(val(b,'HealthDeathWarning')),warning=hp<threshold;
    const tint=warning?css(val(b,'HealthDeathWarningColor')):null;
    if(bonus||warning){
     const [a,c,d,e]=localRect(findBlock(tree(pfile),'PlayerStatusHealthBonusImage'),parent);
     const offset=Math.round((bonus?1:1-hp/threshold)*px(val(b,'HealthBonusPosAdj')));
     ctx.save();ctx.beginPath();ctx.rect(...parent);ctx.clip();
     panelImage(findBlock(tree(pfile),'PlayerStatusHealthBonusImage'),[a-offset,c-offset,d+2*offset,e+2*offset],'',tint);ctx.restore()
    }
    if(visibleControl(hb))panelImage(hb,[x,y,w,h]);
    drawNativeGameExtras(pfile,'HudPlayerHealth',parent,['PlayerStatusHealthImageBG','PlayerStatusHealthImage','PlayerStatusHealthBonusImage','PlayerStatusHealthValue','PlayerStatusHealthValueShadow','PlayerStatusMaxHealthValue'],side);
    backdropHit('PlayerStatusHealthImageBG',hb,parent);
    const fill=findBlock(tree(pfile),'PlayerStatusHealthImage');
    if(visibleControl(fill)){
     const [a,c,d,e]=localRect(fill,parent);[x,y,w,h]=[a,c,d,e];
     const fraction=Math.min(1,hp/maxHp);
     ctx.save();ctx.beginPath();ctx.rect(a,c+e*(1-fraction),d,e*fraction);ctx.clip();
     sprite('hud/health_color',[a,c,d,e],tint);ctx.restore()
    }
    if(maxHp-hp>=5)label(pfile,'PlayerStatusMaxHealthValue',String(maxHp),parent);
    const stateAlias=low?'bh_Health_Low':bonus?'bh_Health_Buff':'',event=low?'HudHealthDyingPulse':'HudHealthBonusPulse';
    const sampleColor=stateAlias&&quickPaletteColorValue(stateAlias)&&quickAnimationFiles(event).some(f=>file(f).includes(stateAlias))?stateAlias:'';
    if(importedGameplay())label(pfile,'PlayerStatusHealthValueShadow',String(hp),parent);
    label(pfile,'PlayerStatusHealthValue',String(hp),parent,false,sampleColor);
    if(importedGameplay()){const n=findBlock(tree(pfile),'PlayerStatusHealthValue');if(n)[x,y,w,h]=gameResourceRect(pfile,n,parent)}break
   }
   case 'ammo': {
    const ab=findBlock(tree(afile),'HudWeaponAmmoBG');
    if(visibleControl(ab))panelImage(ab,gameResourceRect(afile,ab,parent),side);
    drawNativeGameExtras(afile,'HudWeaponAmmo',parent,['HudWeaponAmmoBG','AmmoInClip','AmmoInClipShadow','AmmoInReserve','AmmoInReserveShadow','AmmoNoClip','AmmoNoClipShadow'],side);
    backdropHit('HudWeaponAmmoBG',ab,parent);
    // TF2 selects clip/reserve or no-clip labels at runtime, even when the RES starts hidden.
    if(clip){
     label(afile,'AmmoInClipShadow',String(clip),parent,true);label(afile,'AmmoInReserveShadow',String(reserve),parent,true);
     label(afile,'AmmoInClip',String(clip),parent,true);label(afile,'AmmoInReserve',String(reserve),parent,true)
    }else{
     label(afile,'AmmoNoClipShadow',String(reserve),parent,true);label(afile,'AmmoNoClip',String(reserve),parent,true)
    }
    break
   }
   case 'chat': {
    const history=findBlock(tree(l[1]),'HudChatHistory');
    if(!visibleControl(history))continue;
    [x,y,w,h]=localRect(history,parent);
    const font=val(history,'font'),size=fontHeight(font,12);
    y+=h-size*2;h=size*2;
    text('Scout: Incoming!',x,y+size*.5,size,css('TeamRed',cream),w,'left',font);
    text('Medic: UberCharge ready',x,y+size*1.5,size,cream,w,'left',font);break
   }
   case 'feed': {
    if(px(val(b,'MaxDeathNotices'))<=0)continue;
    const font=val(b,'TextFont'),size=fontHeight(font,12);
    const icon=findBlock(tree(iconFile),'sniperrifle'),k=px(val(b,'IconScale'));
    const iw=px(val(icon,'width'))*k,ih=px(val(icon,'height'))*k,pad=px(val(b,'CornerRadius'));
    ctx.font=canvasFont(font,size);
    const left=ctx.measureText('Sniper').width||size*3,right=ctx.measureText('Heavy').width||size*3;
    w=left+right+iw+4*pad;h=px(val(b,'LineHeight'));
    if(val(b,'RightJustify')==='1')x+=parent[2]-w;
    ctx.beginPath();ctx.roundRect(x,y,w,h,Math.max(0,pad));ctx.fillStyle=css(val(b,'BaseBackgroundColor'),dark);ctx.fill();
    text('Sniper',x+pad,y+h/2,size,css(val(b,'TeamBlue'),cream),left,'left',font);
    hudIcon('sniperrifle',[x+left+pad*2,y+(h-ih)/2,iw,ih],css(val(b,'IconColor'),cream),'dfile');
    text('Heavy',x+w-pad,y+h/2,size,css(val(b,'TeamRed'),cream),right,'right',font);break
   }
   case 'timer':
   case 'koth': {
    const bg=findBlock(tree(timeFile),'TimePanelBG');
    const timers=kind==='koth'?['BlueTimer','RedTimer'].map(n=>findBlock(tree(kothFile),n)):[null];
    const rects=[];
    if(kind==='koth'){
     const active=findBlock(tree(kothFile),'ActiveTimerBG');
     if(active&&visibleControl(timers[0])){
      const rect=localRect(active,parent);rect[0]=x+px(val(b,'blue_active_xpos'));panelImage(active,rect)
     }
    }
    timers.forEach((timer,j)=>{
     if(timer&&!visibleControl(timer))return;
     const origin=timer?localRect(timer,parent):parent,rect=localRect(bg,origin);
     if(visibleControl(bg)){
      const color=timer?(j?'red':'blue'):side;
      sprite(materialKey(val(bg,'image')).replace('timepanel_blue_bg','timepanel_'+color+'_bg'),rect)
     }
     const progress=findBlock(tree(timeFile),'TimePanelProgressBar');
     if(visibleControl(progress)){
      const [a,c,d,e]=localRect(progress,origin);
      const key=materialKey(val(progress,'image'));
      sprite(key,[a,c,d,e],css(val(progress,'color_inactive')));
      ctx.save();ctx.beginPath();ctx.moveTo(a+d/2,c+e/2);
      const remaining=timer?(j?95:134)/180:292/600;
      ctx.arc(a+d/2,c+e/2,Math.max(0,d,e),-Math.PI/2,Math.PI*(2*remaining-.5));ctx.clip();
      sprite(key,[a,c,d,e],css(val(progress,'color_active')));ctx.restore()
     }
     const value=j?'1:35':timer?'2:14':'4:52',clock=findBlock(timer||b,'TimePanelValue');
     if(visibleControl(clock))hudLabel(clock,value,localRect(clock,origin));
     rects.push({x:rect[0],y:rect[1],w:rect[2],h:rect[3]})
    });
    if(rects.length){const r=unionBox(rects);[x,y,w,h]=[r.x,r.y,r.w,r.h]}break
   }
   case 'flag': {
    [x,y,w,h]=drawNativeFlagObjective(b,parent);
    break
   }
   case 'medic': {
    const bg=findBlock(tree(medicFile),'Background'),meter=findBlock(tree(medicFile),'ChargeMeter');
    [x,y,w,h]=localRect(bg,parent);
    if(visibleControl(bg))panelImage(bg,[x,y,w,h],side);
    const icon=findBlock(tree(medicFile),'HealthClusterIcon');
    if(visibleControl(icon))panelImage(icon,localRect(icon,parent));
    if(medicPreview==='vaccinator'){
     label(medicFile,'IndividualChargesLabel','Charges: 2',parent);
     for(let j=1;j<=4;j++)progressBar(findBlock(tree(medicFile),'ChargeMeter'+j),parent,b,j<3?1:j===3?.8:0);
    }else{
     label(medicFile,'ChargeLabel','UberCharge: 70%',parent);progressBar(meter,parent,b)
    }
    break
   }
   case 'pipes': {
    const bg=findBlock(tree(pipesFile),'background'),icon=findBlock(tree(pipesFile),'PipeIcon');
    [x,y,w,h]=localRect(bg,parent);
    if(visibleControl(bg))panelImage(bg,[x,y,w,h],side);
    if(pipePreview==='shield'&&selectedKind==='pipes'){
     const bar=findBlock(tree(pipesFile),'ChargeMeter');progressBar(bar,parent,b);label(pipesFile,'ChargeLabel','Charge',parent,true)
    }else{
     const panel=findBlock(tree(pipesFile),'PipesPresentPanel');
     if(visibleControl(panel)){
      const rect=localRect(panel,parent);
      if(visibleControl(icon))panelImage(icon,localRect(icon,rect),side);
      label(pipesFile,'NumPipesLabelDropshadow','3',rect);label(pipesFile,'NumPipesLabel','3',rect)
     }
    }
    break
   }
   case 'meter':renderGenericMeter(l,parent,side);break;
   case 'bow':case 'shield': {
    const f=tree(meterFile(l));progressBar(findBlock(f,'ChargeMeter'),parent,b);break
   }
   case 'disguise':case 'target': {
    const spy=kind==='disguise',f=tree(UI+(spy?'disguisestatuspanel':'targetid')+'.res');
    const bg=findBlock(f,spy?'DisguiseStatusBG':'TargetIDBG');
    if(!bg)continue;
    const name=findBlock(f,spy?'DisguiseNameLabel':'TargetNameLabel'),health=findBlock(f,'SpectatorGUIHealth');
    // CTargetID::PerformLayout centers the measured name plus the health panel and two insets.
    if(!spy){
     const font=val(name,'font');
     ctx.font=canvasFont(font,fontHeight(font,14));
     w=5+px(val(health,'wide'))+(ctx.measureText('Scout').width||0)+10;
     x=(W-w)/2;parent[0]=x;parent[2]=w
    }
    ctx.save();ctx.beginPath();ctx.rect(...parent);ctx.clip();
    const rect=localRect(bg,parent);
    if(!spy){rect[2]=w;rect[3]=h}
    if(visibleControl(bg))panelImage(bg,rect,spy?(side==='red'?'blue':'red'):side);
    const hp=smallHealth(health,parent);
    if(visibleControl(name)){
     const title=localRect(name,parent);
     if(!spy&&hp)title[0]+=hp[2];
     hudLabel(name,'Scout',title)
    }
    if(spy){
     const weapon=findBlock(f,'WeaponNameLabel');
     if(visibleControl(weapon))hudLabel(weapon,'Scattergun',localRect(weapon,parent));
     [x,y,w,h]=rect
    }
    ctx.restore();break
   }
   case 'building':[x,y,w,h]=buildingStrip(parent);break;
   case 'metal':{
    const f=UI+'hudaccountpanel.res',bg=findBlock(tree(f),'AccountBG'),icon=findBlock(tree(f),'MetalIcon');
    [x,y,w,h]=localRect(bg,parent);
    if(visibleControl(bg))panelImage(bg,[x,y,w,h],side);
    if(visibleControl(icon))hudIcon(val(icon,'icon'),localRect(icon,parent),css(val(icon,'iconColor')));
    label(f,'AccountValue','200',parent);break
   }
   case 'damage':{
    const style=findBlock(tree(UI+'huddamageaccount.res'),'CDamageAccountPanel'),font=val(style,'delta_item_font');
    h=fontHeight(font,14);w=h*3;x=W/2+px(val(style,'text_x'));y=H/2-3*h+px(val(style,'text_y'));
    text('-84',x+w/2,y+h/2,h,quickDamageColor,w,'center',font);break
   }
   case 'cross':{
    // The fallback crosshair_default sprite is transparent. Sample TF2's selectable default at scale 32.
    w=h=64/scale;x=(W-w)/2;y=(H-h)/2;
    if(!drawQuickGameplayReticle())sprite('vgui/crosshairs/default',[x,y,w,h]);reticlePainted=true;break
   }
  }
  if(!cleanView&&isGame){
   hit('Gameplay',i,x,y,w,h,tab==='Gameplay'&&sel===i);
   const bg=meterBackdrop(i);if(bg&&hasControl(bg)){
    const child=game.indexOf(bg);
    if(decorationVisible(bg)||tab==='Gameplay'&&sel===child)hit('Gameplay',child,...localRect(info(bg),parent),tab==='Gameplay'&&sel===child)
   }
  }
 }
 if(!reticlePainted)drawQuickGameplayReticle();
 if(S.quickReticle?.hit&&quickHitSample)paintQuickReticle(ctx,W/2,H/2,S.quickReticle,true);
 drawNativeSpeedometer(cleanView)
}




// Native ImagePanel/ImageButton fields are exported. Inventory samples stay in the design only.
const classButtonOrder=[[1,'scout'],[3,'soldier'],[7,'pyro'],[4,'demoman'],[6,'heavyweapons'],[9,'engineer'],[5,'medic'],[2,'sniper'],[8,'spy']];
// The game uses two materials; distance controls continuously resize inactive neighbors.
function classTileZoom(distance,root){
 const min=px(val(root,'class_distance_min')),max=px(val(root,'class_distance_max'));
 return clamp((max-distance)/Math.max(1,max-min),0,1)
}
const classPortraitKey=(who=role,side=team)=>'vgui/class_sel_sm_'+className(who)+(side==='BLU'?'_blu':'_red');
function classActiveMaterial(l,b,side=team){
 const key=materialKey(val(b,'activeimage'));
 // Team changes in this editor are a preview; customized native state artwork stays intact.
 return side==='BLU'&&key===classPortraitKey(l[6],'RED')?classPortraitKey(l[6],'BLU'):key
}
let presetPreview=0,classPreviewState='active',equipmentDesignPreview=false;
const runtimePreviewPage=()=>['Loadout','Equipment'].includes(scene);
const previewEditingAllowed=()=>!runtimePreviewPage()||equipmentDesignPreview;
function setExperimentalMode(enabled){equipmentDesignPreview=!!enabled;render();autosave()}
function clearRuntimePreviewOffsets(){change(()=>{const match=scene==='Loadout'?/^class_/:/^(?:card_|preset_)/;S.stockGeometry=Object.fromEntries(Object.entries(S.stockGeometry||{}).filter(([id])=>!match.test(id)));equipmentDesignPreview=false},'Preview offsets cleared. Native HUD unchanged.')}
function nativeSharedMoveLayer(l){return !previewEditingAllowed()&&(previewGeometryLayer(l)||l?.[3]==='sheet')}
function moveNativeSharedLayer(l,dx,dy){const kind=l[3],values={};dx=Math.round(dx);dy=Math.round(dy);if(['presets','presetButton'].includes(kind))return moveNativePreset(l,dx,dy);if(kind==='sheet'){const b=characterSheet();if(dx)values.tabxindent=Math.max(0,px(val(b,'tabxindent'))+dx);if(dy)values.yoffset=Math.max(0,px(val(b,'yoffset'))+dy);if(Object.keys(values).length)patch(characterFile,b,values);return !!Object.keys(values).length}if(kind==='classButton'){const b=findBlock(tree(classPickerFile),'CharInfoLoadoutSubPanel');if(dy)patch(classPickerFile,b,{class_ypos:px(val(b,'class_ypos'))+dy});return !!dy}const b=findBlock(tree(equipmentFile),'class_loadout_panel');if(kind==='card'&&dx){const k=l[6]<4?'item_xpos_offcenter_a':'item_xpos_offcenter_b';values[k]=px(val(b,k))+dx}if(dy)values.item_ypos=px(val(b,'item_ypos'))+dy;if(Object.keys(values).length)patch(equipmentFile,b,values);return !!Object.keys(values).length}
function resizeNativeSharedLayer(l,w,h){if(!['card','presets','presetButton'].includes(l[3]))return false;if(['presets','presetButton'].includes(l[3]))return resizeNativePreset(l,w,h);patch(l[1],info(l),{wide:Math.round(w),tall:Math.round(h)});return true}
function nativeSharedHint(l){return l[3]==='classButton'?'Native drag moves the whole class strip vertically; use shared spacing to change size and gap.':l[3]==='card'?'Native drag moves this whole column horizontally and every card vertically. Resizing changes the shared card size.':l[3]==='presets'||l[3]==='presetButton'?'Native drag creates independent VGUI sibling anchors for the strip and A-D buttons. Retail in-game rendering still needs verification.':''}
function classFocusRole(){
 if(scene!=='Loadout'||tab!=='Loadout'||stockPages.Loadout[sel]?.[3]!=='classButton'||classPreviewState==='active')return role;
 const index=classButtonOrder.findIndex(([who])=>who===role),distance=classPreviewState==='near'?1:2;
 return classButtonOrder[index+distance<classButtonOrder.length?index+distance:Math.max(0,index-distance)]?.[0]||role
}
const presetFile=UI+'loadoutpresetpanel.res';
// TF2 constructs LoadPresetButton0..3 before loading its resource. Sibling
// anchors permit native offsets while its ordinary layout still calls SetPos.
const presetAnchorName=i=>i==null?'StudioPresetAnchor':'StudioPresetAnchor'+i;
const presetButtonName=i=>'LoadPresetButton'+i;
const nativePresetLayout=()=>!!findBlock(tree(equipmentFile),presetAnchorName())&&[0,1,2,3].every(i=>findBlock(tree(presetFile),presetAnchorName(i))&&findBlock(tree(presetFile),presetButtonName(i)))&&!findBlock(tree(presetFile),'presetbutton_kv');
const presetButtonId=i=>findBlock(tree(presetFile),presetButtonName(i))?presetButtonName(i):'presetbutton_kv';
function presetDescriptor(i){const l=['Preset '+'ABCD'[i],presetFile,'presetbutton_kv','presetButton','ABCD'[i],['wide','tall','font','textAlignment'],i];Object.defineProperty(l,2,{get:()=>presetButtonId(i),enumerable:true});return l}
const pinProps=name=>({pin_to_sibling:name,pin_corner_to_sibling:'PIN_TOPLEFT',pin_to_sibling_corner:'PIN_BOTTOMRIGHT'});
function presetAnchorBlock(name,x,y){return block(name,{ControlName:'EditablePanel',fieldName:name,xpos:Math.round(x),ypos:Math.round(y),wide:0,tall:0,visible:1,enabled:1,paintbackground:0,paintborder:0,mouseinputenabled:0,keyboardinputenabled:0})}
function appendPresetBlock(f,parent,source){const t=file(f);const out=t.slice(0,parent.close)+'\n'+source+t.slice(parent.close);parseKv(out);S.files[f]=out}
function nativePresetRoot(){return findBlock(tree(presetFile),'loadout_preset_panel')}
function nativePresetStripRect(){
 const l=stockPages.Equipment.find(v=>v[3]==='presets'),b=info(l);
 const root=findBlock(tree(equipmentFile),'class_loadout_panel'),parent=stockParent(l),w=px(val(b,'wide')),h=px(val(b,'tall'));
 const pin=findBlock(tree(equipmentFile),presetAnchorName());
 return [(W-w)/2+(pin?px(val(pin,'xpos')):0),parent[1]+px(val(root,'item_ypos'))+(pin?px(val(pin,'ypos')):0),w,h]
}
function nativePresetButtonRect(l){
 const [x,y,w]=nativePresetStripRect(),b=info(l),bw=px(val(b,'wide')),bh=px(val(b,'tall'));
 const first=findBlock(tree(presetFile),presetButtonId(0)),step=px(val(first,'wide'))+2;
 const pin=findBlock(tree(presetFile),presetAnchorName(l[6]));
 return [x+Math.round((w-4*step)/2)+l[6]*step+(pin?px(val(pin,'xpos')):0),y+(pin?px(val(pin,'ypos')):0),bw,bh]
}
function presetStripRect(){const l=stockPages.Equipment.find(v=>v[3]==='presets');return previewRect(l,nativePresetStripRect())}
function presetButtonRect(l){const [x,y,w,h]=nativePresetButtonRect(l),base=nativePresetStripRect(),strip=presetStripRect();return previewRect(l,[x+strip[0]-base[0]+(strip[2]-base[2])/2,y+strip[1]-base[1],w,h])}
function enableNativePresetLayout(){
 if(nativePresetLayout())return;
 const shared=findBlock(tree(presetFile),'presetbutton_kv');if(!shared)throw Error('Missing stock preset layout. Restore the preset resource before creating independent anchors.');
 const parent=findBlock(tree(equipmentFile),'loadout_preset_panel'),root=tree(equipmentFile).entries.find(e=>e.type==='block'),w=px(val(parent,'wide')),h=px(val(parent,'tall'));
 if(!root||!parent||!w||!h)throw Error('Missing preset strip geometry.');
 if(findBlock(tree(equipmentFile),presetAnchorName())||[0,1,2,3].some(i=>findBlock(tree(presetFile),presetButtonName(i))||findBlock(tree(presetFile),presetAnchorName(i))))throw Error('This resource already has custom preset controls. Inspect or revert it before generating a new layout.');
 appendPresetBlock(equipmentFile,root,presetAnchorBlock(presetAnchorName(),0,0));
 patch(equipmentFile,findBlock(tree(equipmentFile),'loadout_preset_panel'),pinProps(presetAnchorName()));
 // The generated named buttons inherit the user\'s existing shared style.
 const style=Object.fromEntries(shared.entries.filter(e=>e.type==='pair').map(e=>[e.key,e.value]));
 const buttons=[0,1,2,3].map(i=>presetAnchorBlock(presetAnchorName(i),0,0)+block(presetButtonName(i),{...style,ControlName:'CExButton',fieldName:presetButtonName(i),visible:1,enabled:1,...pinProps(presetAnchorName(i))})).join('');
 const source=file(presetFile),out=source.slice(0,shared.start)+buttons+source.slice(shared.close+1);parseKv(out);S.files[presetFile]=out;
 patch(presetFile,nativePresetRoot(),{wide:w,tall:h,paintbackground:0,...pinProps(presetAnchorName())});
}
function applyNativePresetGeometry(strip,rects){
 enableNativePresetLayout();
 const [x,y,w,h]=strip.map(Math.round),root=findBlock(tree(equipmentFile),'class_loadout_panel'),l=stockPages.Equipment.find(v=>v[3]==='presets'),parent=stockParent(l);
 patch(equipmentFile,info(l),{wide:w,tall:h});patch(presetFile,nativePresetRoot(),{wide:w,tall:h});
 patch(equipmentFile,findBlock(tree(equipmentFile),presetAnchorName()),{xpos:Math.round(x-(W-w)/2),ypos:Math.round(y-parent[1]-px(val(root,'item_ypos')))});
 const step=Math.round(rects[0][2])+2;
 for(let i=0;i<4;i++){
  const [bx,by,bw,bh]=rects[i].map(Math.round),base=Math.round((w-4*step)/2)+i*step;
  patch(presetFile,findBlock(tree(presetFile),presetButtonName(i)),{wide:bw,tall:bh});
  patch(presetFile,findBlock(tree(presetFile),presetAnchorName(i)),{xpos:bx-x-base,ypos:by-y})
 }
}
function presetNativeRects(){return stockPages.Equipment.filter(v=>v[3]==='presetButton').map(nativePresetButtonRect)}
function fitNativePresetStrip(strip,rects){const x=Math.min(strip[0],...rects.map(r=>r[0])),y=Math.min(strip[1],...rects.map(r=>r[1])),r=Math.max(strip[0]+strip[2],...rects.map(r=>r[0]+r[2])),b=Math.max(strip[1]+strip[3],...rects.map(r=>r[1]+r[3]));return [x,y,r-x,b-y]}
function moveNativePreset(l,dx,dy){
 if(!dx&&!dy)return false;
 let strip=nativePresetStripRect(),rects=presetNativeRects();
 if(l[3]==='presets'){strip[0]+=dx;strip[1]+=dy;for(const r of rects){r[0]+=dx;r[1]+=dy}}
 else{rects[l[6]][0]+=dx;rects[l[6]][1]+=dy;strip=fitNativePresetStrip(strip,rects)}
 applyNativePresetGeometry(strip,rects);return true
}
function resizeNativePreset(l,w,h){
 let strip=nativePresetStripRect(),rects=presetNativeRects();
 if(l[3]==='presets'){strip[2]=Math.max(4,w);strip[3]=Math.max(4,h)}else{rects[l[6]][2]=Math.max(4,w);rects[l[6]][3]=Math.max(4,h)}
 applyNativePresetGeometry(fitNativePresetStrip(strip,rects),rects);return true
}
function setNativePresetOrientation(vertical){
 const strip=nativePresetStripRect(),rects=presetNativeRects(),gap=2;
 let offset=0;
 rects.forEach(r=>{r[0]=strip[0]+(vertical?0:offset);r[1]=strip[1]+(vertical?offset:0);offset+=(vertical?r[3]:r[2])+gap});
 strip[2]=vertical?Math.max(...rects.map(r=>r[2])):offset-gap;strip[3]=vertical?offset-gap:Math.max(...rects.map(r=>r[3]));
 applyNativePresetGeometry(strip,rects)
}
function inspectPresets(l){
 if(!['presets','presetButton'].includes(l[3]))return;
 const active=nativePresetLayout();
 if(l[3]==='presets'&&!active){const b=findBlock(tree(presetFile),'presetbutton_kv');if(b)right.append(el('h3','Shared native button size'),props(presetFile,b,['wide','tall','font','textAlignment']))}
 if(!active)right.append(btn('Enable independent native preset positions',()=>change(enableNativePresetLayout),'wide'));
 right.append(btn('Vertical A-D presets',()=>change(()=>setNativePresetOrientation(true)),'wide'),btn('Horizontal A-D presets',()=>change(()=>setNativePresetOrientation(false)),'wide'));
 if(active){const f=l[3]==='presets'?equipmentFile:presetFile,b=findBlock(tree(f),presetAnchorName(l[3]==='presets'?null:l[6]));right.append(el('h3','Native anchor offset'),props(f,b,['xpos','ypos']))}
 right.append(hint('Native resource sibling anchors preserve the real preset buttons and bindings; their independent geometry is exported. Retail rendering still needs testing. Experimental offsets remain separate.'),field('Preview equipped preset',select([0,1,2,3].map(i=>[i,'ABCD'[i]]),presetPreview,v=>{presetPreview=+v;render();autosave()})))
}
// CBaseLoadoutPanel first applies modelpanels_kv. ItemSelectionPanel adds
// modelpanels_selection_kv only in filtered selection mode. The latter has no
// stock image child; the shared base template is its genuine source.
const backpackFile=UI+'econ/backpackpanel.res',globalItemFile=UI+'econ/itemmodelpanel.res';
const itemTemplateKinds=['slotStyle','card','itemStyle','items'];
const inventoryStyleKeys=['wide','tall','bgcolor_override','paintborder','noitem_textcolor','model_xpos','model_ypos','model_wide','model_tall','model_center_x','model_center_y','text_xpos','text_ypos','text_wide','text_yoffset','text_center','text_forcesize','name_only','model_only','inset_eq_x','inset_eq_y'];
const inventoryIconFiles=()=>[equipmentFile,itemPickerFile,backpackFile,globalItemFile,UI+'econ/itemmodelpanelcollectionitem.res',UI+'econ/itemmodelpanelcollectioncosmeticitem.res',UI+'itemquickswitch.res',UI+'hudinspectpanel.res',UI+'econ/inspectionpanel.res',UI+'econ/inspectionpanel_cosmetic.res',UI+'econ/store/v2/storepreviewitempanel.res',UI+'econ/store/v2/storepreviewitempanel_fullscreen.res',UI+'econ/store/v2/storepage.res'];
function itemStyleNode(l){if(!itemTemplateKinds.includes(l?.[3]))return null;return l[3]==='items'?findBlock(info(l),'modelpanels_selection_kv'):info(l)}
function inventoryImageNode(l){const root=itemStyleNode(l);if(!root)return null;return findBlock(root,'itemmodelpanel')||(l[1]===itemPickerFile?findBlock(findBlock(tree(l[1]),'modelpanels_kv'),'itemmodelpanel'):null)}
function setInventoryImageType(l,type){const b=inventoryImageNode(l);if(!b||![0,1,2].includes(+type))throw Error('Invalid inventory image type');patch(l[1],b,{inventory_image_type:+type})}
function inventoryImageNodes(root){return (root?.entries||[]).flatMap(e=>e.type==='block'?[...(e.name.toLowerCase()==='itemmodelpanel'?[e]:[]),...inventoryImageNodes(e)]:[])}
function setAllInventoryImageTypes(type){if(![0,1,2].includes(+type))throw Error('Invalid inventory image type');let count=0;for(const f of inventoryIconFiles()){if(!Object.hasOwn(db.files,f))continue;const n=inventoryImageNodes(tree(f)).length;for(let i=0;i<n;i++){patch(f,inventoryImageNodes(tree(f))[i],{inventory_image_type:+type});count++}}return count}
const inventoryCaptionFont=style=>({1:'ItemFontNameLarge',2:'ItemFontNameSmall',3:'ItemFontNameSmallest',4:'ItemFontNameLarger'})[px(val(style,'text_forcesize'))]||'HudFontSmallest';
const inventoryQualityChoices=[[0,'Small (stock)'],[1,'Large / high resolution'],[2,'Detailed (fallback large)']];
const inventoryTextSizes=[[0,'Automatic (game fits text)'],[1,'Large'],[2,'Small'],[3,'Smallest'],[4,'Larger']];
function setInventoryTextSize(l,size){const b=itemStyleNode(l);if(!b||![0,1,2,3,4].includes(+size))throw Error('Invalid item text size');patch(l[1],b,{text_forcesize:+size})}
// g_szItemBorders in backpack_panel.cpp chooses these names at runtime. Editing
// the scheme, not an arbitrary border on each item, retains the native states.
let inventoryBorderPreview='';
const inventoryBorderNames=()=>childBlocks(findBlock(tree(SCHEME),'Borders')).filter(b=>['EconItemBorder','LoadoutItemMouseOverBorder'].includes(b.name)||/^BackpackItem(?:Border|MouseOverBorder|SelectedBorder|GreyedOutBorder|GreyedOutSelectedBorder|GrayedOut_Selected)(?:_|$)/.test(b.name)).map(b=>b.name);
const inventoryBorderNode=name=>findBlock(findBlock(tree(SCHEME),'Borders'),name||(scene==='Equipment'?'EconItemBorder':'BackpackItemBorder'));
function drawInventoryBorder(rect){const b=inventoryBorderNode(inventoryBorderPreview),key=materialKey(val(b,'image'));if(b&&stockImage(key))panelImage(b,rect,'',css(val(b,'color'),null));else drawBorder('EconItemBorder',rect)}
function inventoryStyleDetails(label,file,node,extra=[]){const d=el('details');d.append(el('summary',label),props(file,node,[...new Set([...inventoryStyleKeys.filter(k=>!!val(node,k)),...extra])]));return d}
function inspectNativeLoadout(l){
 if(l[3]==='model'){const b=info(l);right.append(field('Manipulate 3D class model',select([['0','Off'],['1','On']],val(b,'allow_manip','0'),v=>change(()=>patch(l[1],info(l),{allow_manip:v})))),hint('Enables mouse manipulation of the actual TF2 class preview; Studio still uses a static sample.'))}
 const style=itemStyleNode(l),node=inventoryImageNode(l);if(!style)return;
 right.append(el('h3','Native item style'),field('Item label size',select(inventoryTextSizes,px(val(style,'text_forcesize')),v=>change(()=>setInventoryTextSize(l,+v)))),inventoryStyleDetails('Cell layout and labels',l[1],style,['model_center_x','text_ypos','text_center','name_only','model_only','paintborder']));
 if(node)right.append(field('Inventory image quality',select(inventoryQualityChoices,px(val(node,'inventory_image_type')),v=>change(()=>setInventoryImageType(l,+v)))),hint('Native icon rendition for the shared template. Filtered Items use their base model template unless an override exists; sample image may not show full resolution.'));
 if(!['slotStyle','itemStyle','items'].includes(l[3]))return;
 const global=el('details');global.append(el('summary','Backpack and global item settings'),hint('Native export, shared by real item displays. Backpack is not a full live inventory preview.'));
 if(Object.hasOwn(db.files,backpackFile)){const root=findBlock(tree(backpackFile),'backpack_panel'),cards=findBlock(root,'modelpanels_kv'),model=findBlock(cards,'itemmodelpanel');if(root&&cards){global.append(el('h3','Backpack grid'),props(backpackFile,root,['item_ypos','item_backpack_offcenter_x','item_backpack_xdelta','item_backpack_ydelta','page_button_y','page_button_x_delta','page_button_y_delta','page_button_per_row','page_button_height']),inventoryStyleDetails('Backpack cells',backpackFile,cards,['text_forcesize','paintborder','name_only','model_only']));if(model)global.append(field('Backpack icon quality',select(inventoryQualityChoices,px(val(model,'inventory_image_type')),v=>change(()=>patch(backpackFile,findBlock(findBlock(tree(backpackFile),'modelpanels_kv'),'itemmodelpanel'),{inventory_image_type:+v})))))} }
 if(Object.hasOwn(db.files,globalItemFile)){const root=findBlock(tree(globalItemFile),'MainContentsContainer'),model=findBlock(root,'itemmodelpanel'),label=findBlock(root,'namelabel'),attrib=findBlock(root,'attriblabel'),equipped=findBlock(root,'equippedlabel');if(model)global.append(field('Global icon quality',select(inventoryQualityChoices,px(val(model,'inventory_image_type')),v=>change(()=>patch(globalItemFile,findBlock(findBlock(tree(globalItemFile),'MainContentsContainer'),'itemmodelpanel'),{inventory_image_type:+v})))));for(const [name,b] of [['Item name',label],['Attributes',attrib],['Equipped label',equipped]])if(b){const d=el('details');d.append(el('summary',name),props(globalItemFile,b,['font','textAlignment','fgcolor','xpos','ypos','wide','tall','visible']));global.append(d)}}
 global.append(btn('High-resolution icons: all inventory templates',()=>change(()=>setAllInventoryImageTypes(1),'Native high-resolution inventory icons enabled.'),'wide'),btn('Small icons: all inventory templates',()=>change(()=>setAllInventoryImageTypes(0),'Native small inventory icons enabled.'),'wide'));
 const border=inventoryBorderNode(inventoryBorderPreview);if(border){const d=el('details');d.append(el('summary','Native rarity and hover borders'),field('Border to edit / sample',select([['','Game default'],...inventoryBorderNames()],inventoryBorderPreview,v=>{inventoryBorderPreview=v;render()})),props(SCHEME,border,['image','src_corner_width','src_corner_height','draw_corner_width','draw_corner_height',...(val(border,'color')?['color']:[])]),hint('TF2 chooses the scheme border by item quality and mouse state. These edits affect every use of that actual named border; border color preview can differ from the game.'));global.append(d)}
 right.append(global)
}
const stockImageFields=l=>gameBackgroundLayer(l)?gameBackgroundFields(l):l[3]==='meterBg'?['image','teambg_2','teambg_3','teambg_2_lodef','teambg_3_lodef'].filter(k=>val(findBlock(parseKv(db.files[l[1]]),l[2]),k)):['classButton','shortcut'].includes(l[3])?['inactiveimage','activeimage']:l[3]==='chrome'||l[3]==='emblem'||l[3]==='nativeImage'||l[3]==='image'&&decorativeLayer(l)?['image']:[];
const nativeImageLayers=()=>[...Object.values(stockPages).flat(),...gameBackgroundLayers(),...game.filter(l=>l[3]==='meterBg'),...menu.filter(l=>l[3]==='nativeImage')];
const imageId=(l,k)=>'studio_controls/'+l[1].split('/').pop().split('.')[0]+'_'+l[2].toLowerCase()+'_'+k;
const sampleId=(l,who=role)=>'sample_'+who+'_'+(l[3]==='model'?'model':l[6]);
const sampleLayer=l=>l[3]==='card'||l[3]==='model';
const stockMaterialPath=key=>key.startsWith('vgui/')?key.slice(5):'../'+key;
const stockMaterialChoices=()=>Object.keys(preview.images).filter(k=>k.startsWith('vgui/')||k.startsWith('hud/')).sort();
const sampleName=(i,who=role)=>(who===8?['Secondary','Melee','Invis Watch','Sapper'][i]:who===9&&i===3?'Construction PDA':null)||cardLabels[i];
const validSrc=v=>typeof v==='string'&&v.length<=1500000&&/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(v);
function checkStockImages(p){
 const entries=o=>o&&typeof o==='object'&&!Array.isArray(o)?Object.entries(o):null;
 if(!Object.hasOwn(p,'stockUploads'))p.stockUploads={};if(!Object.hasOwn(p,'stockSamples'))p.stockSamples={};
 const natives=new Set(nativeImageLayers().flatMap(l=>stockImageFields(l).map(k=>imageId(l,k))));
 let total=0;
 for(const [map,valid] of [[p.stockUploads,(k,v)=>natives.has(k)&&validSrc(v)],[p.stockSamples,(k,v)=>/^sample_[1-9]_(?:[0-7]|model)$/.test(k)&&(validSrc(v)||typeof v==='string'&&Object.hasOwn(preview.images,v))]]){
  const group=entries(map);if(!group||group.length>120)throw Error('Invalid HUD control artwork.');
  for(const [k,v] of group){if(!valid(k,v))throw Error('Invalid HUD control icon.');total+=v.length}
 }
 if(total>32000000)throw Error('Use smaller control icons (32 MB design limit).')
}
function stockNativeImageNode(l){return importedNativeBackground(l)?.stock||info(l)}
function stockImage(key){
 const generated=themeMaterialImage(key);if(generated)return generated;
 const animated=animatedTextureImage(key);if(animated)return animated;
 if(key?.startsWith('vgui/studio_controls/'))return decals.get(S.stockUploads?.[key.slice(5)]);
 if(key?.startsWith('vgui/studio_visual/'))return decals.get(S.visualUploads?.[key.slice(5)]);
 return art[key]
}
function inspectImages(l){
 const sample=sampleLayer(l),who=role;
 if(!sample&&!stockImageFields(l).length)return;
 if(sample&&!previewEditingAllowed()){right.append(hint('TF2 controls this live item/model. Sample art is available only in Experimental preview.'),btn('Open Experimental preview',()=>setExperimentalMode(true),'wide'));return}
 const b=info(l),sampleKey=sampleId(l,who);
 const sourceTree=sample?null:parseKv(db.files[l[1]]);
 const originalSample=sample?(l[3]==='model'?art[classPortraitKey(who)]:l[6]<4?art[weaponsByClass[who][l[6]]]:null):null;
 const teamPairs=new Map();
 for(const k of sample?['preview']:stockImageFields(l)){
  const teamKey=!sample&&k.match(/^teambg_([23])(_lodef)?$/i);let fieldHost=right;
  if(teamKey){const groupKey=teamKey[2]||'normal';let pair=teamPairs.get(groupKey);if(!pair){pair=el('div',null,'native-team-pair');teamPairs.set(groupKey,pair);right.append(pair)}fieldHost=el('div',null,'native-team-card');fieldHost.setAttribute('data-native-team',teamKey[1]==='2'?'RED':'BLU');pair.append(fieldHost)}
  const value=sample?S.stockSamples?.[sampleKey]:val(b,k),id=sample?'':imageId(l,k);
  const title=sample?'Preview image':k==='activeimage'?'Active icon':k==='inactiveimage'?'Resting icon':gameBackgroundLayer(l)?({image:'Background material',teambg_2:'RED background',teambg_3:'BLU background',teambg_2_lodef:'RED low-definition background',teambg_3_lodef:'BLU low-definition background'}[k]):'Strip image';
  const baseLayer=sample?null:findBlock(sourceTree,l[2]);
  const options=sample?Object.keys(preview.images).sort():(l[3]==='nativeImage'?Object.keys(preview.images).filter(k=>k.includes('/')).sort():stockMaterialChoices()).map(stockMaterialPath);
  const set=(choice,src)=>change(()=>{
   if(sample){
    if(!previewEditingAllowed())throw Error('Open Experimental preview before editing sample art.');
    const map={...S.stockSamples};if(choice)map[sampleKey]=choice;else delete map[sampleKey];S.stockSamples=map;
   }else{
    patch(l[1],info(l),{[k]:choice});
    const map={...S.stockUploads};if(src)map[id]=src;else if(!nativeImageLayers().some(layer=>stockImageFields(layer).some(prop=>hasControl(layer)&&materialKey(val(stockNativeImageNode(layer),prop))==='vgui/'+id)))delete map[id];S.stockUploads=map;
   }
   checkStockImages(S);checkAnimatedTextures(S)
  });
  const valNow=sample&&validSrc(value)?'__uploaded':value||'';
  const current=sample?sampleImage(l,originalSample):stockImage(materialKey(value||''));
  if(current){const cv=el('canvas');cv.width=90;cv.height=48;const z=Math.min(90/current.width,48/current.height);cv.getContext('2d').drawImage(current,(90-current.width*z)/2,(48-current.height*z)/2,current.width*z,current.height*z);cv.setAttribute('aria-label',title+' preview');fieldHost.append(cv)}
  fieldHost.append(field(title,select([['',sample?'Default sample':'Choose a stock material'],...(valNow&&!options.includes(valNow)?[[valNow,valNow==='__uploaded'?'Uploaded image':advancedProperties?valNow:friendlyMaterialLabel(valNow)]]:[]),...options.map(p=>[p,advancedProperties?p:friendlyMaterialLabel(p)])],valNow,x=>{if(x&&x!=='__uploaded')set(x);else if(!x&&sample)set('')})));
  fieldHost.append(row(btn('Upload '+title.toLowerCase(),()=>chooseControlPng(src=>set(sample?src:id,sample?null:src))),btn('Restore '+title.toLowerCase(),()=>set(sample?'':val(baseLayer,k).replaceAll('\\','/')))));
  if(!sample){const target=nativeActionRow(l[1],b,k,'image',title);if(target)mountAnimationImport(fieldHost,{label:'Animation: '+title,material:value,apply:(frames,fps)=>change(()=>{if(file(target.file)!==target.source||draft)throw Error('Native image changed. Reopen the inspector.');const aid=registerAnimatedTexture(frames,fps);setNativeActionValue(target,aid);checkStockImages(S);checkAnimatedTextures(S)},'Animated native image applied.')})}
 }
 right.append(hint(sample?'Preview only: TF2 supplies the equipped item or live model. This image is saved in your design, not exported to the HUD.':'Native resource: material changes are included in the exported HUD. Custom uploads are packaged alongside the control.'))
}
function chooseControlPng(accept){
 const picker=el('input');picker.type='file';picker.accept='image/png,image/jpeg,image/webp';const design=S;
 picker.onchange=async()=>{
  const f=picker.files[0];if(!f)return;
  try{
   if(f.size>8000000||!['image/png','image/jpeg','image/webp'].includes(f.type))throw Error('Choose a PNG, JPEG or WebP under 8 MB.');
   const url=URL.createObjectURL(f);let img;try{img=await loadImage(url)}finally{URL.revokeObjectURL(url)}
   const cv=el('canvas'),len=n=>Math.min(512,Math.max(1,2**Math.round(Math.log2(n))));
   cv.width=len(img.naturalWidth||img.width);cv.height=len(img.naturalHeight||img.height);
   cv.getContext('2d').drawImage(img,0,0,cv.width,cv.height);const src=cv.toDataURL('image/png');
   if(S!==design)return;
   decals.set(src,cv);accept(src)
  }catch(e){warn(e)}
 };picker.click()
}
function exportStockImages(files){
 const done=new Set();
 for(const l of nativeImageLayers()){
  if(!hasControl(l))continue;
  for(const k of stockImageFields(l)){
   const key=materialKey(val(stockNativeImageNode(l),k));if(!key.startsWith('vgui/studio_controls/')||done.has(key))continue;
   if(key==='vgui/'+transparentBackground){
    files['materials/'+key+'.vtf']=encodePixels({getImageData:()=>({data:new Uint8Array(16)})},2,2);
    files['materials/'+key+'.vmt']='"UnlitGeneric"\n{\n "$basetexture" "'+key+'"\n "$translucent" "1"\n "$ignorez" "1"\n "$vertexalpha" "1"\n}\n';done.add(key);continue
   }
   const src=S.stockUploads?.[key.slice(5)],img=src&&decals.get(src);
   if(!img)throw Error('Missing or loading uploaded artwork for '+l[0]+'.');
   const cv=el('canvas');cv.width=img.width;cv.height=img.height;
   if(!cv.width||!cv.height||cv.width>512||cv.height>512)throw Error('Invalid control icon dimensions.');
   const c=cv.getContext('2d');c.drawImage(img,0,0);
   files['materials/'+key+'.vtf']=encodePixels(c,cv.width,cv.height);
   files['materials/'+key+'.vmt']='"UnlitGeneric"\n{\n "$basetexture" "'+key+'"\n "$translucent" "1"\n "$ignorez" "1"\n "$vertexcolor" "1"\n "$vertexalpha" "1"\n}\n';done.add(key)
  }
 }
}
function sampleImage(l,fallback){
 if(!previewEditingAllowed())return fallback;
 const v=S.stockSamples?.[sampleId(l)];
 return v?(validSrc(v)?decals.get(v):art[v]):fallback
}

// Geometry offsets for runtime-owned controls are intentionally design-only.
const previewGeometryLayer=l=>['classButton','card','presets','presetButton'].includes(l?.[3]);
const previewGeometryId=(l,who=role)=>l[3]==='classButton'?'class_'+l[2]:l[3]==='presets'?'preset_strip':l[3]==='presetButton'?'preset_'+l[6]:'card_'+who+'_'+l[6];

const previewHideable=l=>previewGeometryLayer(l)||l?.[3]==='model';
const previewHiddenId=(l,who=role)=>l[3]==='model'?'model_'+who:previewGeometryId(l,who);
function previewHidden(l,who=role){return !!(previewHideable(l)&&S.stockHidden?.[previewHiddenId(l,who)])}
function effectivePreviewHidden(l,who=role){return !previewEditingAllowed()?false:previewHidden(l,who)}
function checkStockHidden(p){
 if(!Object.hasOwn(p,'stockHidden'))p.stockHidden={};
 const map=p.stockHidden;
 if(!map||typeof map!=='object'||Array.isArray(map)||Object.keys(map).length>100)throw Error('Invalid hidden preview layers.');
 for(const [id,value] of Object.entries(map)){
  if(value!==true||!classButtonOrder.some(([,k])=>id==='class_'+k)&&! /^(?:card_[1-9]_[0-7]|model_[1-9]|preset_[0-3]|preset_strip)$/.test(id))throw Error('Invalid hidden preview layer.')
 }
}
function setPreviewHidden(l,hide,who=role){
 if(!previewHideable(l))throw Error('This is a native control, not a removable preview layer.');
 if(!previewEditingAllowed())throw Error('Open Experimental preview before hiding game-controlled layers.');
 const id=previewHiddenId(l,who);S.stockHidden={...S.stockHidden};if(hide)S.stockHidden[id]=true;else delete S.stockHidden[id];
 checkStockHidden(S)
}

const scoreboardDecorations=new Set(['MainBG','TimerBG','PlayerNameBG','ServerTimeLeftInsetBG','BlueScoreBG','RedScoreBG','ShadedBar','VerticalLine','HorizontalLine']);
function decorationKind(l){
 if(!l)return '';
 if(gameBackgroundLayer(l))return 'gameBg';
 if(l[3]==='meterBg')return 'visibility';
 if(l[1]===MAIN&&l[3]==='nativeImage'&&['BackgroundFooter','FooterLine','TFLogoImage'].includes(l[2]))return 'visibility';
 if(l[3]==='chrome'&&((l[1]===characterFile&&['BackgroundHeader','BackgroundFooter','FooterLine','HeaderLine'].includes(l[2]))||(l[1]===equipmentFile&&l[2]==='TopLine')||(l[1]===itemPickerFile&&['TopLine','BottomLine'].includes(l[2]))))return 'visibility';
 if(l[1]===score&&(scoreboardDecorations.has(l[2])||l[3]==='scoreDecoration'))return 'visibility';
 if(l[3]==='characterDecoration'||l[3]==='dashChrome')return 'visibility';
 if(l[1]===score&&['BlueTeamImage','RedTeamImage'].includes(l[2]))return 'emblem';
 if(l[3]==='background'&&[[classPickerFile,'CharInfoLoadoutSubPanel'],[equipmentFile,'class_loadout_panel'],[itemPickerFile,'ItemSelectionPanel']].some(([f,id])=>l[1]===f&&l[2]===id))return 'paint';
 if(l[3]==='title'&&l[1]===characterFile&&l[2]==='character_info')return 'title';
 if(l[3]==='tabStyle'&&l[1]===characterFile&&l[2]==='tabskv')return 'tabs';
 if((l[3]==='slotStyle'&&l[1]===equipmentFile&&l[2]==='modelpanels_kv')||(l[3]==='itemStyle'&&l[1]===itemPickerFile&&l[2]==='modelpanels_selection_kv'))return 'border';
 return ''
}
const decorativeLayer=l=>!!decorationKind(l);
const decorationId=l=>l[1]+'|'+l[2];
const paintKeys=['bgcolor_override','infocus_bgcolor_override','outoffocus_bgcolor_override','paintbackground'];
const visibilityKeys=['visible','visible_minmode','visible_lodef','visible_hidef'];
function decorationKeys(l){
 return ({visibility:visibilityKeys,emblem:['image'],paint:paintKeys,title:['titlebarbgcolor_override'],tabs:['activeborder_override','normalborder_override','paintbackground'],border:['paintborder']}[decorationKind(l)]||[])
}
function decorationVisible(l){
 if(!decorativeLayer(l)||!hasControl(l))return false;
 const b=info(l),kind=decorationKind(l);
 if(kind==='gameBg')return gameBackgroundVisible(l);
 if(kind==='visibility')return visibleControl(b);
 if(kind==='emblem')return scoreVisible(b)&&materialKey(val(b,'image'))!=='vgui/'+transparentBackground;
 if(kind==='paint')return val(b,'paintbackground')!=='0'&&paintKeys.slice(0,3).some(k=>val(b,k)&&schemeAlpha(val(b,k))>0);
 if(kind==='title')return schemeAlpha(val(b,'titlebarbgcolor_override'))>0;
 if(kind==='tabs')return val(b,'paintbackground')==='1'||['activeborder_override','normalborder_override'].some(k=>val(b,k)&&val(b,k).toLowerCase()!=='noborder');
 return val(b,'paintborder','1')!=='0'
}
function checkDecorationBackups(p){
 if(!Object.hasOwn(p,'decorationBackups'))p.decorationBackups={};
 const map=p.decorationBackups,all=[...Object.values(stockPages).flat(),...game.filter(l=>l[3]==='meterBg'),...menu].filter(decorativeLayer);
 if(!map||typeof map!=='object'||Array.isArray(map)||Object.keys(map).length>100)throw Error('Invalid decoration settings.');
 for(const [id,values] of Object.entries(map)){
  const l=all.find(v=>decorationId(v)===id);
  if(!l||!values||typeof values!=='object'||Array.isArray(values)||Object.keys(values).length>20)throw Error('Invalid decoration backup.');
  for(const [k,v] of Object.entries(values))if(!(decorationKeys(l).includes(k)||decorationKind(l)==='visibility'&&/^if_[a-z0-9_]+\/visible$/i.test(k))||!clean(v,512))throw Error('Invalid decoration value.')
 }
}
function setDecorationVisible(l,visible){
 if(!decorativeLayer(l)||!hasControl(l))throw Error('Only independent decorations can be removed.');
 const kind=decorationKind(l);if(kind==='gameBg'){setGameBackgroundVisible(l,visible);return}
 const b=info(l),base=findBlock(parseKv(db.files[l[1]]),l[2]),id=decorationId(l),keys=decorationKeys(l),map={...S.decorationBackups},old=map[id],out={};
 const conditions=kind==='visibility'?childBlocks(b).filter(c=>/^if_[a-z0-9_]+$/i.test(c.name)&&val(c,'visible')):[];
 if(visible){
  if(kind==='visibility'){
   out.visible=1;for(const k of keys.slice(1))if(old?.[k])out[k]=old[k]
  }else if(kind==='emblem'){
   out.image=old?.image||val(base,'image');out.visible=1
  }else{
   for(const k of keys){const v=old?.[k]||val(base,k)||(k==='paintborder'?'1':'');if(v)out[k]=v}
  }
 }else{
  if(!old){
   const refs={};
   for(const k of keys){const v=val(b,k);if(v&&materialKey(v)!=='vgui/'+transparentBackground)refs[k]=v.replaceAll('\\','/')}
   for(const c of conditions)refs[c.name+'/visible']=val(c,'visible');
   map[id]=refs
  }
  if(kind==='visibility'){out.visible=0;for(const k of keys.slice(1))if(val(b,k))out[k]=0}
  else if(kind==='emblem')out.image=transparentBackground;
  else if(kind==='paint'){for(const k of paintKeys.slice(0,3))if(val(b,k))out[k]='0 0 0 0';if(val(b,'paintbackground'))out.paintbackground=0}
  else if(kind==='title')out.titlebarbgcolor_override='0 0 0 0';
  else if(kind==='tabs')Object.assign(out,{activeborder_override:'NoBorder',normalborder_override:'NoBorder',paintbackground:0});
  else if(kind==='border')out.paintborder=0
 }
 patch(l[1],b,out);
 for(const c of conditions){
  const block=findBlock(info(l),c.name),v=visible?old?.[c.name+'/visible']:0;
  if(block&&v!==undefined)patch(l[1],block,{visible:v})
 }
 if(visible)delete map[id];S.decorationBackups=map;checkDecorationBackups(S)
}
function inspectDecoration(l){
 if(!decorativeLayer(l)||decorationKind(l)==='gameBg')return;
 const visible=decorationVisible(l),kind=decorationKind(l),label=kind==='border'?'card outlines':kind==='tabs'?'tab decoration':kind==='paint'?'background fill':kind==='title'?'title bar fill':'decoration';
 right.append(btn((visible?'Delete ':'Restore ')+label,()=>change(()=>setDecorationVisible(l,!visible)),'wide'),hint('Native decoration only. Removing it keeps the game content, labels and buttons intact.'));
 if(l[3]==='meterBg')inspectImages(l)
}
function deleteSafeSelected(){
 const selectedLayers=pageSelected().map(r=>r.t==='Gameplay'?game[r.i]:stockPages[r.t]?.[r.i]);
 const rows=selectedLayers.filter(l=>decorativeLayer(l)||previewHideable(l)&&previewEditingAllowed());
 if(!rows.length&&selectedLayers.some(previewHideable)){noticeStudio('Game-controlled layers are protected in Native view. Open Experimental preview to hide samples.',true);return true}
 if(!rows.length)return false;
 change(()=>{
  const done=new Set();
  for(const l of rows){
   if(decorativeLayer(l)){const id=decorationId(l);if(done.has(id))continue;done.add(id);setDecorationVisible(l,false)}
   else setPreviewHidden(l,true)
  }
 },'Decorative and preview-only layers removed. Native content preserved.');
 return true
}

function deletePreviewSelected(){return deleteSafeSelected()}
function safeLayerMenu(l,item=actionRow){if(decorativeLayer(l)){item(decorationVisible(l)?'Delete decoration':'Restore decoration',()=>change(()=>setDecorationVisible(l,!decorationVisible(l))))}else if(previewHideable(l)){if(previewEditingAllowed())item(effectivePreviewHidden(l)?'Restore preview layer':'Delete preview layer',()=>change(()=>setPreviewHidden(l,!effectivePreviewHidden(l))));else item('Open Experimental preview (sample only)',()=>setExperimentalMode(true))}else item('Protected native control',()=>noticeStudio('This game content cannot be deleted independently.',true))}
function selectedSafeLayerMenu(){const selected=pageSelected();if(selected.length<2)return false;const rows=selected.map(r=>r.t==='Gameplay'?game[r.i]:stockPages[r.t]?.[r.i]);if(rows.some(l=>decorativeLayer(l)||previewHideable(l)&&previewEditingAllowed()))actionRow('Delete selected decorations / previews',deleteSafeSelected);else actionRow('Protected selection (no safe deletions)',()=>noticeStudio('Select decorative controls to delete them.',true));return true}

const previewOffsets=(l,who=role)=>S.stockGeometry?.[previewGeometryId(l,who)]||{dx:0,dy:0,dw:0,dh:0};
function previewRect(l,rect,who=role){
 if(!previewEditingAllowed())return rect;
 const {dx,dy,dw,dh}=previewOffsets(l,who);
 return [rect[0]+dx,rect[1]+dy,Math.max(4,rect[2]+dw),Math.max(4,rect[3]+dh)]
}
function setPreviewGeometry(l,values,who=role){
 if(!previewEditingAllowed())throw Error('Open Experimental preview before changing individual offsets.');
 const key=previewGeometryId(l,who),v={...previewOffsets(l,who),...values};
 S.stockGeometry={...S.stockGeometry};
 if(Object.values(v).some(Boolean))S.stockGeometry[key]=v;else delete S.stockGeometry[key];
 checkStockGeometry(S)
}
function checkStockGeometry(p){
 if(!Object.hasOwn(p,'stockGeometry'))p.stockGeometry={};
 const g=p.stockGeometry;
 if(!g||typeof g!=='object'||Array.isArray(g)||Object.keys(g).length>86)throw Error('Invalid preview geometry.');
 for(const [key,v] of Object.entries(g)){
  if(!classButtonOrder.some(([,id])=>key==='class_'+id)&&!/^card_[1-9]_[0-7]$/.test(key)&&!/^preset_(?:strip|[0-3])$/.test(key))throw Error('Invalid preview control.');
  if(!v||typeof v!=='object'||Object.keys(v).length!==4||!['dx','dy','dw','dh'].every(k=>Number.isInteger(v[k])&&Math.abs(v[k])<=2048))throw Error('Invalid preview geometry.')
 }
}
function inspectPreviewGeometry(l){
 if(!previewGeometryLayer(l))return;
 if(!previewEditingAllowed()){right.append(hint(nativeSharedHint(l)),btn('Open Experimental preview',()=>setExperimentalMode(true),'wide'));return}
 const value=previewOffsets(l),fields=el('div',null,'grid');
 for(const [key,label] of [['dx','X offset'],['dy','Y offset'],['dw','Width offset'],['dh','Height offset']]){
  fields.append(field(label,input(value[key],n=>change(()=>setPreviewGeometry(l,{[key]:n})),'number',-2048,2048)))
 }
 right.append(el('h3','Preview geometry'),fields,btn('Restore preview position and size',()=>change(()=>setPreviewGeometry(l,{dx:0,dy:0,dw:0,dh:0})),'wide'),hint('Preview only: TF2 recalculates class, equipment and preset positions. The native shared sizing and spacing controls still export.'))
}

const scoreStats=[
 ['Kills','Kills',14],['Deaths','Deaths',6],['Assists','Assists',4],['Destruction','Buildings destroyed',2],
 ['Captures','Captures',1],['Defenses','Defenses',3],['Domination','Dominations',1],['Revenge','Revenge',0],
 ['Invuln','ÜberCharges',0],['Headshots','Headshots',0],['Teleports','Teleports',0],['Healing','Healing',0],
 ['Backstabs','Backstabs',0],['Bonus','Bonus',0],['Support','Support',12],['Damage','Damage',1832]
];
const scoreColumns=[
 ['medal_column_width','Medal'],['avatar_width','Avatar'],['spacer','Avatar gap'],['killstreak_width','Killstreak'],
 ['killstreak_image_width','Killstreak icon'],['nemesis_width','Domination / nemesis'],['score_width','Score'],
 ['class_width','Class'],['ping_width','Ping']
];
const statsPanel=()=>scoreNode('LocalPlayerStatsPanel');
const statNodes=id=>scoreStatNodesFrom(statsPanel(),id);
const statVisible=id=>statNodes(id).every(scoreVisible);
function setStatVisible(id,visible){
 if(!scoreStats.some(([k])=>k===id)||statNodes(id).some(b=>!b))throw Error('Missing scoreboard stat '+id);
 const names=statNodes(id).map(b=>b.name);for(const name of names)patch(score,scoreDirect(statsPanel(),name),{visible:visible?1:0})
}
function statParent(){return scoreRect(statsPanel())}
function statRect(id){
 const nodes=statNodes(id).filter(Boolean);
 if(!nodes.length)return [0,0,0,0];
 const r=unionBox(nodes.map(b=>{const [x,y,w,h]=scoreRect(b);return {x,y,w,h}}));
 return [r.x,r.y,r.w,r.h]
}
function moveStat(id,dx,dy){
 const rect=statRect(id),[ax,ay,aw,ah]=statParent(),[fx,fy,fw,fh]=scoreLayout().frame;
 const left=Math.max(ax,fx,0),top=Math.max(ay,fy,0),right=Math.min(ax+aw,fx+fw,W),bottom=Math.min(ay+ah,fy+fh,H);
 if(dx)dx=clamp(dx,Math.min(0,left-rect[0]),Math.max(0,right-rect[0]-rect[2]));
 if(dy)dy=clamp(dy,Math.min(0,top-rect[1]),Math.max(0,bottom-rect[1]-rect[3]));
 for(const name of statNodes(id).filter(Boolean).map(b=>b.name)){
  const b=scoreDirect(statsPanel(),name);if(!b)continue;
  const p={},factor=val(b,'pin_to_sibling')?-1:1;
  if(dx)p.xpos=groupMoveAnchor(val(b,'xpos'),dx*factor);
  if(dy)p.ypos=groupMoveAnchor(val(b,'ypos'),dy*factor);
  if(Object.keys(p).length)patch(score,b,p)
 }
}
function setColumnWidth(key,n){
 if(!scoreColumns.some(([k])=>k===key)||!Number.isInteger(n)||n<0||n>250)throw Error('Invalid scoreboard column width.');
 patch(score,scoreNode('scores'),{[key]:n})
}
function compactScoreStats(){
 const base=scoreFind(parseKv(db.files[score]),'LocalPlayerStatsPanel');
 const shown=scoreStats.filter(([id])=>statVisible(id));
 shown.forEach(([id],i)=>{
  const slot=scoreStats[i][0];
  for(let j=0;j<2;j++){
   const target=statNodes(id)[j],source=scoreStatNodesFrom(base,slot)[j];
   if(target&&source)patch(score,target,Object.fromEntries(layoutKeys.map(k=>[k,val(source,k)])))
  }
 })
}
function inspectShortcutGeometry(l){
 if(l[3]!=='shortcut')return;
 const choices=stockPages.Loadout.filter(v=>v[3]==='shortcut'&&v!==l&&hasControl(v));
 right.append(field('Swap position with',select([['','Choose tile'],...choices.map(v=>[v[2],v[4]])],'',id=>{
  const other=choices.find(v=>v[2]===id);if(!other)return;
  change(()=>{
   const a=Object.fromEntries(['xpos','ypos'].map(k=>[k,val(info(l),k)]));
   const b=Object.fromEntries(['xpos','ypos'].map(k=>[k,val(info(other),k)]));
   patch(l[1],info(l),b);patch(other[1],info(other),a)
  },'Tile positions swapped')
 })))
}
function inspectScoreStats(l){
 if(l[3]!=='statistics'&&l[3]!=='stat')return;
 if(l[3]==='stat'){
  const id=l[2],nodes=statNodes(id);
  right.append(field('Show stat',select([['1','Visible'],['0','Hidden']],statVisible(id)?'1':'0',v=>change(()=>setStatVisible(id,v==='1')))));
  right.append(hint('Drag this stat pair within the footer. Move Player statistics to shift the whole group; fine-tune the label and number separately below.'));
  for(const [i,title] of ['Label','Value'].entries())if(nodes[i])right.append(el('h3',title),props(score,nodes[i],labelKeys));
  return
 }
 right.append(el('h3','Local player stats'),hint('Choose the stats shown in the scoreboard footer. These are native TF2 values, not columns for every player.'));
 for(const [id,title] of scoreStats){
  if(statNodes(id).some(n=>!n))continue;
  const c=el('input');c.type='checkbox';c.checked=statVisible(id);c.onchange=()=>change(()=>setStatVisible(id,c.checked));const label=field(title,c);label.className='score-check';right.append(label)
 }
 right.append(btn('Compact visible stats',()=>change(compactScoreStats,'Visible stats arranged'),'wide'),btn('Show all stats',()=>change(()=>scoreStats.forEach(([id])=>{if(statNodes(id).every(Boolean))setStatVisible(id,true)})),'wide'),btn('Hide all stats',()=>change(()=>scoreStats.forEach(([id])=>{if(statNodes(id).every(Boolean))setStatVisible(id,false)})),'wide'))
}
function inspectScoreColumns(l){
 if(l[3]!=='frame'&&l[3]!=='players')return;
 const root=scoreNode('scores'),base=scoreFind(parseKv(db.files[score]),'scores');
 right.append(el('h3','Shared roster columns'),hint('Both teams use the native fixed column order. Zero width clips a column where the game permits; the name column automatically fills the space. Avatar and ping display can also depend on game settings.'));
 for(const [key,title] of scoreColumns){
  const n=px(val(root,key)),c=el('input');c.type='checkbox';c.checked=n>0;c.onchange=()=>change(()=>setColumnWidth(key,c.checked?px(val(base,key)):0));
  const size=input(n,v=>change(()=>setColumnWidth(key,v)),'number',0,250);
  size.setAttribute('aria-label',title+' width');right.append(field(title,add(el('span',null,'score-column'),c,size)))
 }
 right.append(btn('Restore stock column widths',()=>change(()=>scoreColumns.forEach(([key])=>setColumnWidth(key,px(val(base,key))))),'wide'))
}





// Scoreboard: screen-relative frame, real VGUI sibling pins and case-insensitive control names.
// PvP sample deliberately excludes duel/MvM/other runtime-only controls.
const scoreCondition=b=>!b?.condition||/^\[\$(?:WIN32|WINDOWS)\]$/i.test(b.condition)||/^\[!\$(?:POSIX|LINUX|OSX|X360|PS3)\]$/i.test(b.condition);
const scoreChildren=b=>childBlocks(b).filter(c=>scoreCondition(c)&&!/^if_/i.test(c.name));
const scoreDirect=(b,id)=>scoreChildren(b).find(c=>c.name.toLowerCase()===id.toLowerCase())||scoreChildren(b).find(c=>val(c,'fieldName').toLowerCase()===id.toLowerCase());
function scoreFind(b,id){
 const direct=scoreDirect(b,id);if(direct)return direct;
 for(const c of scoreChildren(b)){const v=scoreFind(c,id);if(v)return v}
}
const scoreNode=id=>scoreFind(tree(score),id);
let scoreLayoutCache;
function scoreLayout(){
 const src=tree(score),prior=scoreLayoutCache;
 if(prior?.src===src&&prior.w===W&&prior.h===H)return prior;
 const wrapper=scoreChildren(src).find(b=>scoreDirect(b,'scores')),root=scoreDirect(wrapper,'scores');
 const viewport=[0,0,W,H],frame=root?nativeMenuLocalRect(root,viewport):viewport,rects=new Map(),parents=new Map(),owners=new Map(),siblingsOf=new Map();
 function walk(nodes,parent,owner,top=false){
  const local=new Map();
  for(const b of nodes){
   const r=top&&b===root?frame:nativeMenuPinnedRect(b,parent,nodes,local);
   rects.set(b,r);parents.set(b,b===root?viewport:parent);owners.set(b,owner);siblingsOf.set(b,nodes);
   walk(scoreChildren(b),r,b)
  }
 }
 walk(scoreChildren(wrapper),frame,root,true);
 return scoreLayoutCache={src,w:W,h:H,root,wrapper,frame,rects,parents,owners,siblingsOf}
}
const scoreRect=b=>scoreLayout().rects.get(b)||[0,0,0,0];
const scorePinnedLayer=l=>l?.[1]===score&&hasControl(l)&&!!nativeMenuValue(info(l),'pin_to_sibling');
// Native scoreboard positions are resource-owned. The client updates dialog variables and
// roster/badge content at runtime, not the team-score labels' authored offsets.
function scorePinTarget(b,layout=scoreLayout()){
 const pin=nativeMenuValue(b,'pin_to_sibling');if(!pin)return null;
 const matches=(layout.siblingsOf.get(b)||[]).filter(n=>n!==b&&scoreCondition(n)&&(n.name.toLowerCase()===pin.toLowerCase()||nativeMenuValue(n,'fieldName').toLowerCase()===pin.toLowerCase()));
 return matches.length===1?matches[0]:null
}
function scoreValidPin(b,layout=scoreLayout()){
 const seen=new Set([b]);let p=b;
 while(nativeMenuValue(p,'pin_to_sibling')){
  p=scorePinTarget(p,layout);if(!p||seen.has(p))return false;seen.add(p)
 }
 return true
}
function scoreNodeMoveAxes(b,layout=scoreLayout()){
 if(!b||!scoreCondition(b)||!layout.rects.has(b)||!scoreValidPin(b,layout))return [];
 const pinned=!!nativeMenuValue(b,'pin_to_sibling'),corners=['pin_corner_to_sibling','pin_to_sibling_corner'].map(k=>nativeMenuValue(b,k));
 if(pinned&&corners.some(v=>v!==''&&!/^[0-7]$/.test(v)&&!nativePinNames.includes(v.toUpperCase())))return [];
 return ['xpos','ypos'].filter(k=>{
  const e=nativeMenuSourcePair(b,k);return !!e&&(pinned?nativeMenuLiteral.test(e.value):!!e.value&&nativeMenuAnchorPattern.test(e.value))
 })
}
const scorePrimaryName=id=>/^(?:Blue|Red)TeamScore$/i.test(id||'');
const scoreShadowName=id=>/^(?:Blue|Red)TeamScoreDropshadow$/i.test(id||'');
// A visible, same-parent matching score drop-shadow belongs to the score's visual pair.
// Do not resurrect hidden imported shadows or move arbitrarily duplicated token labels.
function scoreLinkedShadow(b,layout=scoreLayout()){
 if(!b||!scorePrimaryName(b.name))return null;
 const matches=(layout.siblingsOf.get(b)||[]).filter(n=>n.name.toLowerCase()===(b.name+'Dropshadow').toLowerCase()&&scoreVisible(n));
 if(matches.length!==1)return null;const shadow=matches[0],token=nativeMenuValue(b,'labelText').toLowerCase();
 if(!token||nativeMenuValue(shadow,'labelText').toLowerCase()!==token)return null;
 if(!scoreValidPin(b,layout)||!scoreValidPin(shadow,layout))return null;
 const anchor=scorePinTarget(b,layout),shadowAnchor=scorePinTarget(shadow,layout);
 return shadowAnchor===b||anchor===shadowAnchor?shadow:null
}
function scoreMoveAxes(l){
 if(!l||l[1]!==score||l[3]==='stat'||!hasControl(l))return [];
 const b=info(l),layout=scoreLayout(),axes=scoreNodeMoveAxes(b,layout),shadow=scoreLinkedShadow(b,layout);
 if(!shadow||scorePinTarget(shadow,layout)===b)return axes;
 const secondary=scoreNodeMoveAxes(shadow,layout);return axes.filter(k=>secondary.includes(k))
}
function scoreMoveHint(l){
 if(!l||l[1]!==score||l[3]==='stat'||!hasControl(l))return '';
 const b=info(l),axes=scoreMoveAxes(l);
 if(scoreLinkedShadow(b))return 'Drag the native score and its visible matching drop-shadow together. Their original relative offset and sibling pins are preserved.';
 if(scorePinnedLayer(l))return axes.length?'This native sibling pin is retained. Dragging edits its signed offsets; the anchor’s own movement still carries this control.':'The native sibling pin is ambiguous or uses an unsupported offset. Edit the resource directly.';
 if(!axes.length)return 'This control has no independently editable native position here.';
 return ''
}
function scorePatchValues(edits){
 const ops=[];let source=file(score);
 for(const [b,values] of edits)for(const [k,v] of Object.entries(values)){
  const e=nativeMenuSourcePair(b,k);if(!e||String(v)===e.value)continue;
  if(!/^[a-z0-9+.-]+$/i.test(String(v))||!Number.isInteger(e.start)||!Number.isInteger(e.end))throw Error('Invalid scoreboard position value.');
  ops.push([e.start,e.end,'"'+String(v)+'"'])
 }
 if(!ops.length)return false;
 for(const [a,z,v] of ops.sort((a,b)=>b[0]-a[0]))source=source.slice(0,a)+v+source.slice(z);
 parseKv(source);if(source===db.files[score])delete S.files[score];else S.files[score]=source;return true
}
function scoreTranslateNode(b,axes,dx,dy){
 const pinned=!!nativeMenuValue(b,'pin_to_sibling'),values={};
 for(const [k,d] of [['xpos',dx],['ypos',dy]])if(axes.includes(k)&&Number.isFinite(d)&&d)values[k]=nativeMenuPositionValue(nativeMenuSourcePair(b,k).value,d,pinned);
 return values
}
function scoreMoveLayer(l,dx,dy){
 const axes=scoreMoveAxes(l);if(!axes.length)return false;
 const b=info(l),layout=scoreLayout(),shadow=scoreLinkedShadow(b,layout),edits=[[b,scoreTranslateNode(b,axes,dx,dy)]];
 if(shadow&&scorePinTarget(shadow,layout)!==b)edits.push([shadow,scoreTranslateNode(shadow,axes,dx,dy)]);
 return scorePatchValues(edits)
}
function scoreMoveOwner(l){
 if(!l||l[1]!==score||!hasControl(l))return null;
 const rows=stockPages.Scoreboard,layout=scoreLayout(),rowFor=b=>b&&rows.find(v=>v!==l&&v[3]!=='stat'&&hasControl(v)&&info(v)===b);
 if(l[3]==='stat')return rows.find(v=>v[3]==='statistics')||null;
 let b=info(l);if(b===layout.root)return null;
 if(scoreShadowName(b.name)){
  const parent=layout.owners.get(b),main=(layout.siblingsOf.get(b)||[]).find(n=>n.name.toLowerCase()===b.name.toLowerCase().replace(/dropshadow$/,''));
  if(main&&scoreLinkedShadow(main,layout)===b){const row=rowFor(main);if(row)return row}
 }
 const seen=new Set();
 while(b&&!seen.has(b)){
  seen.add(b);const pin=scorePinTarget(b,layout),parent=layout.owners.get(b),owner=pin&&scoreValidPin(b,layout)?pin:parent;
  if(!owner||owner===b)return null;const row=rowFor(owner);if(row)return row;b=owner
 }
 return null
}
function scoreResizePlan(b,axes,goal,horizontal,vertical,layout,targetShift=[0,0]){
 const old=layout.rects.get(b),parent=layout.parents.get(b)||[0,0,W,H],pinned=!!nativeMenuValue(b,'pin_to_sibling'),values={};
 if(!old||!axes.length)return {values,rect:old||[0,0,0,0]};
 const dw=horizontal&&nativeMenuSourcePair(b,'wide'),dh=vertical&&nativeMenuSourcePair(b,'tall');
 const nw=dw?Math.max(1,Math.round(goal[2])):old[2],nh=dh?Math.max(1,Math.round(goal[3])):old[3],newRect=[axes.includes('xpos')?goal[0]:old[0],axes.includes('ypos')?goal[1]:old[1],nw,nh];
 if(dw)values.wide=nativeMenuPositionValue(dw.value,nw-nativeMenuNum(dw.value,parent[2],0,nh));
 if(dh)values.tall=nativeMenuPositionValue(dh.value,nh-nativeMenuNum(dh.value,parent[3],0,nw));
 const ownOld=pinned?nativeMenuPinCorner(nativeMenuValue(b,'pin_corner_to_sibling'),old[2],old[3]):null,ownNew=pinned?nativeMenuPinCorner(nativeMenuValue(b,'pin_corner_to_sibling'),nw,nh):null;
 for(const [axis,k,size,other] of [[0,'xpos',nw,nh],[1,'ypos',nh,nw]]){
  if(!axes.includes(k))continue;
  const raw=nativeMenuSourcePair(b,k).value,current=pinned?old[axis]+targetShift[axis]+ownOld[axis]-ownNew[axis]:parent[axis]+nativeMenuNum(raw,parent[axis+2],size,other);
  values[k]=nativeMenuPositionValue(raw,newRect[axis]-current,pinned)
 }
 return {values,rect:newRect}
}
function scoreResizeLayer(l,x,y,w,h,horizontal,vertical){
 const axes=scoreMoveAxes(l);if(!axes.length)return false;
 const b=info(l),layout=scoreLayout(),old=layout.rects.get(b),p=scoreResizePlan(b,axes,[x,y,w,h],horizontal,vertical,layout),shadow=scoreLinkedShadow(b,layout),edits=[[b,p.values]];
 if(shadow){
  const sr=layout.rects.get(shadow),sa=scoreNodeMoveAxes(shadow,layout),delta=p.rect.map((v,i)=>v-old[i]),goal=sr.map((v,i)=>v+delta[i]),shift=[0,0];
  if(scorePinTarget(shadow,layout)===b){
   const corner=nativeMenuValue(shadow,'pin_to_sibling_corner'),a=nativeMenuPinCorner(corner,old[2],old[3]),z=nativeMenuPinCorner(corner,p.rect[2],p.rect[3]);
   shift[0]=delta[0]+z[0]-a[0];shift[1]=delta[1]+z[1]-a[1]
  }
  edits.push([shadow,scoreResizePlan(shadow,sa,goal,horizontal,vertical,layout,shift).values])
 }
 return scorePatchValues(edits)
}
function scorePreferredHit(candidates,x,y){
 const rows=stockPages.Scoreboard,top=candidates.at(-1),selected=tab==='Scoreboard'&&candidates.find(h=>h.kind==='Scoreboard'&&h.i===sel);
 if(selected&&scorePrimaryName(rows[selected.i]?.[2]))return selected;
 // A stock matching shadow overlaps the number by one pixel. Prefer the foreground
 // score, while retaining the shadow's separate layer for fine inspector edits.
 if(top&&scoreShadowName(rows[top.i]?.[2])){
  const id=rows[top.i][2].replace(/dropshadow$/i,'').toLowerCase(),primary=candidates.find(h=>h.kind==='Scoreboard'&&rows[h.i]?.[2].toLowerCase()===id);
  if(primary)return primary
 }
 return top
}
function scoreVisible(b){
 if(!b||nativeMenuValue(b,'visible','1')==='0'||!scoreCondition(b))return false;
 const layout=scoreLayout(),parent=layout.owners.get(b);
 return b===layout.root||!parent||parent===b||scoreVisible(parent)
}
function scoreStatNodesFrom(root,id){
 const original=scoreDirect(root,id),label=scoreDirect(root,id+'Label'),token=val(original,'labelText','%'+id.toLowerCase()+'%').toLowerCase();
 const aliases=scoreChildren(root).filter(b=>b!==original&&nativeMenuValue(b,'labelText').toLowerCase()===token);
 // Use the authored replacement even after hiding it in the editor; do not resurrect an off-screen stock value.
 const value=aliases.find(b=>nativeMenuValue(b,'visible','1')!=='0')||(original&&nativeMenuValue(original,'visible','1')!=='0'?original:aliases[0]||original);
 return [label,value]
}
function scoreSample(b,fallback=''){
 const values={blueteamname:'BLU',redteamname:'RED',blueteamscore:'2',redteamscore:'1',blueteamplayercount:teamSize+' players',redteamplayercount:teamSize+' players',servertime:'12:34',servertimeleft:'12:34',server:'Community server (sample)',mapname:mode==='CTF'?'ctf_2fort':mode==='KOTH'?'koth_viaduct':'cp_foundry',playername:db.names[role],playerscore:'35',spectators:'',waitingtoplay:''};
 const label=nativeMenuValue(b,'labelText',fallback);return /%[a-z0-9_]+%/i.test(label)?label.replace(/%([a-z0-9_]+)%/gi,(_,k)=>values[k.toLowerCase()]??fallback):stockText(label,fallback);
}
function extraScoreRows(){
 const root=scoreChildren(tree(score)).find(b=>scoreDirect(b,'scores'));
 const seen=new Set(stockPages.Scoreboard.map(l=>l[2].toLowerCase())),rows=[];
 const skip=/^(?:localplayerduelstatspanel|mvmscoreboard|classmodelpanel|classimage)$/i;
 const scan=b=>{
  for(const c of scoreChildren(b)){
   if(skip.test(c.name)||c.name.toLowerCase()==='localplayerstatspanel')continue;
   if(!seen.has(c.name.toLowerCase())&&c.name.length<=100&&nativeMenuValue(c,'wide')!==''&&nativeMenuValue(c,'ControlName')){
    const ctrl=nativeMenuValue(c,'ControlName'),kind=/label/i.test(ctrl)?'label':/sectionedlistpanel/i.test(ctrl)?'players':/imagepanel/i.test(ctrl)?'scoreVisual':/editablepanel|panel/i.test(ctrl)?'scoreVisual':'';
    if(kind){const safeDecor=kind==='scoreVisual'&&!scoreChildren(c).some(x=>val(x,'ControlName'))&&!val(c,'command')&&/bg|background|divider|line|strip/i.test(c.name);
     rows.push([c.name,score,c.name,safeDecor?'scoreDecoration':kind,'',kind==='label'?labelKeys:[...layoutKeys,'visible','image','drawcolor','fillcolor','bgcolor_override','paintbackground','paintborder','border']]);seen.add(c.name.toLowerCase())}
   }
   if(c!==scoreDirect(root,'scores'))scan(c)
  }
 };
 if(root)scan(root);return rows
}
function scoreDrawBorder(name,rect){
 if(!name)return;
 const borders=scoreDirect(tree(SCHEME),'Scheme')||tree(SCHEME);
 const b=scoreDirect(scoreFind(borders,'Borders'),name);if(!b)return;
 panelImage(b,rect,'',css(val(b,'color'),null))
}

// Shared character-info chrome and global dashboard. The left/right gallery arrows are not game controls.
const characterTabRows=()=>[
 ['Loadout / Stats tabs',characterFile,'Sheet','sheet','',['tabxindent','tabxdelta','tabwidth','tabheight','yoffset']],
 ['Tab style',characterFile,'tabskv','tabStyle','',['textinsetx','font','selectedcolor','unselectedcolor','defaultBgColor_override','paintbackground','activeborder_override','normalborder_override']]
];
const dashboardRows=()=>[
 ['Dashboard bar',DASH,'TopBar','dashBar','',[...layoutKeys,'visible']],
 ['Dashboard background',DASH,'BGPanel','dashChrome','',[...layoutKeys,'visible','bgcolor_override','border']],
 ['Dashboard shadow',DASH,'OuterShadow','dashChrome','',[...layoutKeys,'visible','bgcolor_override','border']],
 ['Dashboard gradient',DASH,'Gradient','dashChrome','',[...layoutKeys,'visible','image','drawcolor']],
 ['Party chat',DASH,'ToggleChatButton','dashButton','',buttonKeys],
 ...Array.from({length:6},(_,i)=>['Party slot '+(i+1),DASH,'PartySlot'+i,'dashParty','',layoutKeys]),
 ['Find a game / back arrow',DASH,'FindAGameButton','dashButton','',buttonKeys],
 ['Quit / close',DASH,'QuitButton','dashButton','',buttonKeys]
];
const dashboardLayer=l=>l?.[1]===DASH&&/^dash/.test(l[3]);
function characterNavNode(l){
 const top=scoreFind(tree(DASH),'TopBar');
 return l[2]==='TopBar'?top:scoreDirect(top,l[2])
}
function characterNavParent(l){
 const layout=nativeMenuImportedLayout(DASH);return layout.parents.get(info(l))||layout.viewport
}
function characterNavRect(l){
 const b=info(l),layout=nativeMenuImportedLayout(DASH);
 const rect=[...(layout.rects.get(b)||nativeMenuLocalRect(b,characterNavParent(l)))];
 if(l[2]==='FindAGameButton'){
  const right=scoreDirect(characterNavNode({2:'TopBar'}),'QuitButton'),r=layout.rects.get(right);
  if(r){rect[0]=r[0]-rect[2]-1;rect[1]=characterNavParent(l)[1]}
 }
 return rect
}
const characterPinnedLayer=l=>!!l&&hasControl(l)&&(dashboardLayer(l)&&(l[2]==='FindAGameButton'||l[2]==='TopBar'||!!val(info(l),'pin_to_sibling'))||l[1]===characterFile&&!!val(info(l),'pin_to_sibling'));
function characterExtraRows(){
 const root=childBlocks(tree(characterFile))[0],rows=[],known=new Set(['character_info','BackgroundHeader','BackgroundFooter','FooterLine','Sheet','BackButton','NotificationsPresentPanel'].map(s=>s.toLowerCase()));
 for(const b of scoreChildren(root)){
  if(known.has(b.name.toLowerCase())||!val(b,'ControlName'))continue;
  const ctrl=val(b,'ControlName'),command=val(b,'command'),kind=/button/i.test(ctrl)?'button':/label/i.test(ctrl)?'label':/imagepanel|editablepanel/i.test(ctrl)?'characterChrome':'';
  if(!kind||!val(b,'wide'))continue;
  const safe=kind==='characterChrome'&&!scoreChildren(b).some(c=>val(c,'ControlName'))&&!command;
  rows.push([command.toLowerCase()==='back'?'Back button ('+b.name+')':b.name,characterFile,b.name,safe?'characterDecoration':kind,'',kind==='button'?buttonKeys:kind==='label'?labelKeys:[...layoutKeys,'visible','image','fillcolor','bgcolor_override','border','paintbackground','paintborder']])
 }
 return rows
}
function setupCharacterNavigation(){
 const extras=characterExtraRows();
 for(const page of ['Loadout','Equipment','Items']){
  const rows=stockPages[page];
  for(const l of [...characterTabRows(),...extras,...dashboardRows()])if(!rows.some(x=>x[1]===l[1]&&x[2]===l[2])&&hasControl(l))rows.push(l)
 }
}
function characterFrame(){
 const b=scoreFind(tree(characterFile),'character_info');return nativeMenuLocalRect(b)
}
function characterLayerRect(l,parent){
 if(dashboardLayer(l))return characterNavRect(l);
 const b=info(l),siblings=l[1]===characterFile?l[2]==='HeaderLine'?scoreChildren(characterSheet()):scoreChildren(childBlocks(tree(characterFile))[0]):[];
 return siblings.length?nativeMenuPinnedRect(b,parent,siblings):nativeMenuLocalRect(b,parent)
}
function paintCharacterPanel(b,rect){
 const fill=val(b,'fillcolor',val(b,'bgcolor_override'));
 if(fill&&val(b,'paintbackground','1')!=='0')box(...rect,css(fill,'rgba(0,0,0,0)'));
 if(val(b,'image'))panelImage(b,rect);
 if(val(b,'paintborder','1')!=='0')drawBorder(val(b,'border'),rect)
}
function drawCharacterNavigation(cleanView){
 const rows=stockPages[scene].map((l,i)=>({l,i})).filter(({l})=>dashboardLayer(l)&&hasControl(l));
 const bar=rows.find(({l})=>l[2]==='TopBar');
 if(!bar||!visibleControl(info(bar.l)))return;
 // Native z-order for the dashboard decorations and interactable children.
 rows.sort((a,b)=>a.l[3]==='dashBar'?-1:b.l[3]==='dashBar'?1:px(val(info(a.l),'zpos'))-px(val(info(b.l),'zpos')));
 for(const {l,i} of rows){
  const b=info(l),r=characterNavRect(l);
  if(!visibleControl(b)||!nativeMenuImportedRectVisible(r))continue;
  if(l[3]==='dashChrome')paintCharacterPanel(b,r);
  else if(l[3]==='dashButton'){
   nativeMenuButton(b,r); // existing resource icon, no invented command.
  }else if(l[3]==='dashParty')nativeMenuParty(r); // empty party slots, no personal/live data.
  if(!cleanView){const [x,y,w,h]=r,top=Math.max(0,y),left=Math.max(0,x);hit(scene,i,left,top,Math.min(W,x+w)-left,Math.min(H,y+h)-top,tab===scene&&sel===i)}
 }
}
function inspectCharacterNavigation(l){
 if(dashboardLayer(l)){
  right.append(hint('This global native dashboard is shared with the Main and Pause menus. Editing it changes those pages too.'));
  if(l[2]==='FindAGameButton')right.append(hint('The game positions Find a Game immediately to the left of Quit/Disconnect. Edit width and icon; X is runtime-owned.'));
  const icon=scoreDirect(info(l),'SubImage');if(icon)right.append(el('h3','Native button icon'),props(DASH,icon,[...layoutKeys,'image','visible','drawcolor']));
  if(l[3]==='dashParty'&&db.files[UI+'dashboardpartymember.res'])right.append(btn('Edit shared party slot template',()=>openRes(UI+'dashboardpartymember.res','EmptyImage'),'wide'),hint('Preview uses the actual empty-slot resource. TF2 supplies live party avatar and status.'))
 }
}

const characterFile=UI+'charinfopanel.res',classPickerFile=UI+'charinfoloadoutsubpanel.res';
const equipmentFile=UI+'classloadoutpanel.res',itemPickerFile=UI+'itemselectionpanel.res';
const layoutKeys=['xpos','ypos','wide','tall'],labelKeys=[...layoutKeys,'font','textAlignment','fgcolor_override'];
const buttonKeys=[...layoutKeys,'font','defaultFgColor_override','defaultBgColor_override','armedFgColor_override','armedBgColor_override','border_default'];
const bgKeys=['bgcolor_override','paintbackground','border'];
const loadoutFooter=['Back button',characterFile,'BackButton','button','‹ Back',buttonKeys];
const scoreLabel=(name,id,sample)=>[name,score,id,'label',sample,labelKeys];
const scoreList=(name,id)=>[name,score,id,'players',name,[...layoutKeys,'linespacing','linegap']];
const weaponsByClass=[
 [],['scattergun','pistol','bat'],['sniperrifle','smg','machete'],['rocketlauncher','shotgun','shovel'],
 ['grenadelauncher','stickybomb_launcher','bottle'],['syringegun','medigun','bonesaw'],['minigun','shotgun','fists'],
 ['flamethrower','shotgun','fireaxe'],['revolver','knife','invis_watch','sapper'],['shotgun','pistol','wrench','pda_engineer']
];
const sampleAlternates=[[],['double_barrel','shortstop','soda_popper'],['bow'],['directhit'],['lochnload'],['leechgun'],['tomislav'],['backburner'],['ambassador'],['frontierjustice']];
const pickerBackground=['Class picker background',classPickerFile,'CharInfoLoadoutSubPanel','background','',['bgcolor_override','infocus_bgcolor_override','outoffocus_bgcolor_override']];
const chromeLayer=(file,id,name)=>[name,file,id,'chrome','',[...layoutKeys,'visible','tileImage','scaleImage']];
const sharedChrome=()=>[['BackgroundHeader','Header strip'],['HeaderLine','Header line'],['BackgroundFooter','Footer strip'],['FooterLine','Footer line']].map(([id,name])=>chromeLayer(characterFile,id,name));
const cardLabels=['Primary','Secondary','Melee','PDA','Cosmetic 1','Cosmetic 2','Cosmetic 3','Action'];
// The client creates two property-sheet tabs in CharacterInfoPanel, not a title label.
// 24-unit sheet inset calibrated from the 1920x1080 retail Equipment screenshot;
// tab dimensions and offsets subsequently follow the resource, not a fixed canvas raster.
const characterSheet=()=>findBlock(tree(characterFile),'Sheet');
function characterSheetRect(frame){
 const b=scoreFind(tree(characterFile),'character_info'),top=val(b,'settitlebarvisible')==='0'?0:24+px(val(b,'titletextinsetY'));
 return [frame[0],frame[1]+top,frame[2],Math.max(0,frame[3]-top-px(val(b,'sheetinset_bottom')))]
}
function equipmentPageRect(frame){
 const [x,y,w,h]=characterSheetRect(frame),sheet=characterSheet();
 const header=px(val(sheet,'tabheight','20'))+px(val(sheet,'yoffset','14'));
 return [x,y+header,w,Math.max(0,h-header)]
}
function characterTabs(frame){
 const sheet=characterSheet(),style=findBlock(sheet,'tabskv');
 const [x,y,w]=characterSheetRect(frame),font=val(style,'font'),size=fontHeight(font,16),inset=px(val(style,'textinsetx','40'));
 const offset=px(val(sheet,'yoffset','14')),height=px(val(sheet,'tabheight','20')),maxWidth=px(val(sheet,'tabwidth','240')),gap=px(val(sheet,'tabxdelta','10'));
 let left=x+px(val(sheet,'tabxindent','80'));
 // Retail tabs use text-sized widths. The stock width calibration is 140/112 units;
 // sizing follows editable font/inset settings and the native tabwidth cap.
 return ['#loadout','#stats'].map((token,i)=>{
  const caption=stockText(token,i?'STATS':'LOADOUT'),textWidth=(i?32:60)*size/18;
  const width=Math.max(1,Math.min(maxWidth||w,textWidth+2*inset));
  const rect=[left,y+offset,width,height];left+=width+gap;
  return {rect,caption,font,style,active:i===0}
 })
}
function paintCharacterTabs(frame){
 const tabs=characterTabs(frame);
 for(const {rect,caption,font,style,active} of tabs){
  if(val(style,'paintbackground')==='1')box(...rect,css(val(style,'defaultBgColor_override')));
  drawBorder(val(style,active?'activeborder_override':'normalborder_override'),rect);
  const [x,y,w,h]=rect,size=fontHeight(font,16);
  text(caption,x+w/2,y+h/2,size,css(val(style,active?'selectedcolor':'unselectedcolor')),w,'center',font)
 }
 return tabs
}
const stockPages={
 Scoreboard:[
  ['Scoreboard frame',score,'scores','frame','',layoutKeys],
  ['Main background',score,'MainBG','panel','',[...layoutKeys,...bgKeys]],
  ['BLU header',score,'BlueScoreBG','image','',[...layoutKeys,'image','drawcolor']],
  ['RED header',score,'RedScoreBG','image','',[...layoutKeys,'image','drawcolor']],
  ['BLU emblem',score,'BlueTeamImage','emblem','',layoutKeys],
  ['RED emblem',score,'RedTeamImage','emblem','',layoutKeys],
  scoreLabel('BLU score','BlueTeamScore','2'),scoreLabel('RED score','RedTeamScore','1'),
  scoreLabel('BLU player count','BlueTeamPlayerCount',()=>teamSize+' players'),scoreLabel('RED player count','RedTeamPlayerCount',()=>teamSize+' players'),
  scoreList('BLU player list','BluePlayerList'),scoreList('RED player list','RedPlayerList'),
  ['Clock background',score,'TimerBG','panel','',[...layoutKeys,...bgKeys]],
  scoreLabel('Time left title','ServerTimeLeftLabel','TIME LEFT'),scoreLabel('Time left value','ServerTimeLeftValue','12:34'),
  ['Player details background',score,'PlayerNameBG','panel','',[...layoutKeys,...bgKeys]],
  scoreLabel('Player name','PlayerNameLabel',()=>db.names[role]),scoreLabel('Server name','ServerLabelNew','Community server'),scoreLabel('Map name','MapName',()=>mode==='CTF'?'ctf_2fort':mode==='KOTH'?'koth_viaduct':'cp_foundry'),
  ['Player statistics',score,'LocalPlayerStatsPanel','statistics','',['xpos','ypos']],
  ...scoreStats.map(([id,title,value])=>[title,score,id,'stat',String(value),[]]),
  ['Player details shading',score,'ShadedBar','fill','',[...layoutKeys,'fillcolor']],
  ['Clock inset border',score,'ServerTimeLeftInsetBG','panel','',[...layoutKeys,...bgKeys]],
  ['Team divider',score,'VerticalLine','fill','',[...layoutKeys,'fillcolor']],
  ['Statistics divider',score,'HorizontalLine','fill','',[...layoutKeys,'fillcolor']]
 ],
 Loadout:[
  pickerBackground,
  ...sharedChrome(),
  ['Screen title',characterFile,'character_info','title','Items',[
   'title','title_font','titlebarfgcolor_override','titlebarbgcolor_override','titletextinsetX','titletextinsetY']],
  ['Class spacing (shared)',classPickerFile,'CharInfoLoadoutSubPanel','classes','',[
   'class_ypos','class_xdelta','class_wide_min','class_wide_max','class_tall_min','class_tall_max','class_distance_min','class_distance_max']],
  ...classButtonOrder.map(([n,id])=>[id==='heavyweapons'?'Heavy':id[0].toUpperCase()+id.slice(1),classPickerFile,id,'classButton','',[],n]),
  ['Class prompt',classPickerFile,'SelectLabel','prompt','Select a class to edit its loadout',['font','fgcolor_override','textAlignment']],
  ['Prompt position',classPickerFile,'CharInfoLoadoutSubPanel','promptPosition','',['selectlabely_default','selectlabely_onchanges']],
  ...[['Backpack','Backpack'],['Crafting','Crafting'],['Armory','Armory'],['Trade','Trading'],['Paintkits','War Paint']].map(([id,name])=>
   [name+' tile',classPickerFile,'Show'+id+'Button','shortcut',name,layoutKeys]),
  loadoutFooter
 ],
 Equipment:[
  ['Equipment background',equipmentFile,'class_loadout_panel','background','',['bgcolor_override','infocus_bgcolor_override','outoffocus_bgcolor_override']],
  ...sharedChrome(),
  ['Loadout / Stats tabs',characterFile,'Sheet','sheet','',['tabxindent','tabxdelta','tabwidth','tabheight','yoffset']],
  ['Tab style',characterFile,'tabskv','tabStyle','',['textinsetx','font','selectedcolor','unselectedcolor','defaultBgColor_override','paintbackground','activeborder_override','normalborder_override']],
  chromeLayer(equipmentFile,'TopLine','Equipment divider'),
  ['Class heading',equipmentFile,'ClassLabel','label',()=>db.names[role],labelKeys],
  ['Class model',equipmentFile,'classmodelpanel','model','',layoutKeys],
  ['Equipment columns',equipmentFile,'class_loadout_panel','slots','',['item_xpos_offcenter_a','item_xpos_offcenter_b','item_ypos','item_ydelta']],
  ['Equipment cards',equipmentFile,'modelpanels_kv','slotStyle','',['wide','tall','bgcolor_override','noitem_textcolor','model_wide','model_tall','model_ypos']],
  ...cardLabels.map((t,i)=>[t+' card',equipmentFile,'modelpanels_kv','card','',[],i]),
  ['Character equipment toggle',equipmentFile,'CharacterLoadoutButton','toggle','',layoutKeys],
  ['Taunt equipment toggle',equipmentFile,'TauntLoadoutButton','toggle','',layoutKeys],
  ['Preset strip',equipmentFile,'loadout_preset_panel','presets','',['wide','tall']],
  ...[0,1,2,3].map(presetDescriptor),
  loadoutFooter
 ],
 Items:[
  ['Item picker background',itemPickerFile,'ItemSelectionPanel','background','',['bgcolor_override']],
  ...sharedChrome(),chromeLayer(itemPickerFile,'TopLine','Top divider'),chromeLayer(itemPickerFile,'BottomLine','Bottom divider'),
  ['Class heading',itemPickerFile,'ClassLabel','label',()=>db.names[role]+' loadout',labelKeys],
  ['Slot heading',itemPickerFile,'ItemSlotLabel','label','Primary weapon',labelKeys],
  ['Search label',itemPickerFile,'NameFilterLabel','label','Search items',labelKeys],
  ['Search field',itemPickerFile,'NameFilterTextEntry','search','',[...layoutKeys,'font','bgcolor_override','fgcolor_override']],
  ['Item grid spacing',itemPickerFile,'ItemSelectionPanel','items','',['item_ypos','item_backpack_offcenter_x','item_backpack_xdelta','item_backpack_ydelta']],
  ['Item grid card size',itemPickerFile,'modelpanels_selection_kv','itemStyle','',['wide','tall','model_wide','model_tall','model_ypos']],
  ['Previous page',itemPickerFile,'PrevPageButton','button','‹',buttonKeys],
  ['Page number',itemPickerFile,'CurPageLabel','label','1 / 2',labelKeys],
  ['Next page',itemPickerFile,'NextPageButton','button','›',buttonKeys],
  ['Show backpack',itemPickerFile,'ShowBackpack','button','Show backpack',buttonKeys],
  ['Cancel',itemPickerFile,'CancelButton','button','Cancel',buttonKeys]
 ]
};
const editableScreens={
 Scoreboard:'Native PvP scoreboard with sample rosters, scores and statistics. TF2 fixes the roster column order; imported sibling-pin layout and source colors are preserved.',
 Loadout:'Drag utility tiles to move them in the game. Individual class geometry is preview only; shared spacing exports to TF2.',
 Equipment:'Native layout follows game-controlled positions and stock samples. Experimental preview shows editor-only offsets, art and visibility; these are not exported. Live inventory/model are not simulated.',
 Items:'The item picker opened from an equipment slot. TF2 supplies the inventory, filtering and page count.'
};
function missingControl(l){
 right.append(el('h2',l[0]),hint('This control is not present in the selected HUD.'),propertyAdvancedAction('Inspect resource',()=>openRes(l[1])))
}
function inspectStockPage(){
 const l=stockPages[scene][sel];
 if(!hasControl(l))return missingControl(l);
 const b=info(l);
 right.append(el('h2',l[0]),propertySource(l[1],l[2]),props(l[1],b,l[5]));
 mountNativeTypography(right,l);
 if(advancedProperties)right.append(btn('Inspect resource',()=>openRes(l[1],l[1]===score?b.name:l[2]),'wide'),btn('Revert this file',()=>resetResource(l[1]),'wide'));
 right.append(hint(editableScreens[scene]));
 if(scene==='Scoreboard'){const moveHint=scoreMoveHint(l);if(moveHint)right.append(hint(moveHint))}else if(characterPinnedLayer(l)&&!dashboardLayer(l))right.append(hint('This native control is pinned to a sibling. Edit its offsets here; the anchor determines its actual position.'));
 if(previewHideable(l))right.append(previewEditingAllowed()?btn(effectivePreviewHidden(l)?'Restore preview layer':'Delete preview layer',()=>change(()=>setPreviewHidden(l,!effectivePreviewHidden(l))),'wide'):btn('Open Experimental preview to hide sample',()=>setExperimentalMode(true),'wide'),hint('Preview visibility only. TF2 native controls, values and layout are unchanged.'));
 inspectCharacterNavigation(l);inspectDecoration(l);inspectNativeLayerOptions(l);
 if(contextPage(scene)){inspectImages(l);inspectContextPage(l);return}
 inspectShortcutGeometry(l);inspectImages(l);inspectPreviewGeometry(l);inspectScoreStats(l);inspectScoreColumns(l);inspectPresets(l);inspectNativeLoadout(l);
 if(l[2]==='BackgroundHeader')right.append(hint('The body covers the lower part of this shared header. Edit its full width and height in the inspector.'));
 if(l[3]==='shortcut')right.append(hint('Native geometry: drag the tile or resize its handles. The pinned caption follows it automatically.'));
 if(l[3]==='classButton')right.append(field('Class tile preview state',select([['active','Active'],['near','Inactive near'],['far','Inactive far']],classPreviewState,v=>{classPreviewState=v;render();autosave()})));
 if(l[3]==='classButton'||l[3]==='classes')right.append(hint('Three visual situations, two native materials: active, enlarged inactive neighbor, resting inactive. The distance controls interpolate size; inactive artwork is shared. RED/BLU here previews stock team art without changing the saved material.'));
 if(l[3]==='card'&&l[6]<4&&!weaponsByClass[role][l[6]])right.append(hint('No sample item in this slot for this class.'));
 if(scene!=='Scoreboard'){
  detail.append(field('Preview class',select(db.names.slice(1).map((n,i)=>[i+1,n]),role,v=>{role=+v;render();autosave()})),field('Preview team',select([['RED','RED'],['BLU','BLU']],team,v=>{team=v;render();autosave()})));
  if(runtimePreviewPage())detail.append(field(scene==='Equipment'?'Equipment view':'Loadout view',select([['native','Native (game layout)'],['design','EXPERIMENTAL (not exported)']],equipmentDesignPreview?'design':'native',v=>setExperimentalMode(v==='design'))),hint(equipmentDesignPreview?'EXPERIMENTAL: changes to individual sample positions, visibility and art are not exported to TF2.':'Native game layout. Saved experimental offsets are preserved but not applied.'),btn('Use native layout',()=>setExperimentalMode(false)),btn('Clear preview offsets',clearRuntimePreviewOffsets));
  if(scene==='Loadout'){detail.append(btn('Open class equipment preview',()=>switchPage('Equipment')));if(contextPage('Backpack'))detail.append(btn('Open Backpack page',()=>switchPage('Backpack')));if(contextPage('Crafting'))detail.append(btn('Open Crafting page',()=>switchPage('Crafting')))}
  if(scene==='Equipment')detail.append(btn('Open item picker preview',()=>switchPage('Items')))
 }
}
function stockParent(l){
 if(contextLayerInPage(l))return contextPageParent(l);
 if(scene==='Scoreboard')return l[3]==='stat'?statParent():scoreLayout().parents.get(info(l))||[0,0,W,H];
 const frame=characterFrame();
 if(dashboardLayer(l))return characterNavParent(l);
 if(l[1]===characterFile)return l[2]==='HeaderLine'?characterSheetRect(frame):frame;
 const picker=equipmentPageRect(frame);
 if(scene==='Loadout')return picker;
 if(l[1]===classPickerFile)return picker;
 const slot=localRect(findBlock(tree(classPickerFile),'class_loadout_panel'),picker);
 const root=scoreFind(tree(equipmentFile),'class_loadout_panel'),equipment=localRect(root,slot);
 if(!val(root,'tall'))equipment[3]=scene==='Equipment'?frame[3]:slot[3];
 return scene==='Items'?localRect(findBlock(tree(itemPickerFile),'ItemSelectionPanel'),equipment):equipment
}
function drawTitle(frame){
 const b=findBlock(tree(characterFile),'character_info');
 if(val(b,'settitlebarvisible')==='0')return;
 const font=val(b,'title_font');
 text(stockText(val(b,'title'),'Items'),frame[0]+px(val(b,'titletextinsetX')),frame[1]+frame[3]/2+px(val(b,'titletextinsetY')),fontHeight(font,20),css(val(b,'titlebarfgcolor_override')),frame[2],'left',font)
}
function itemImage(style,weapon,x,y,w,sample=null){
 const iw=px(val(style,'model_wide')),ih=px(val(style,'model_tall'));
 const dx=val(style,'model_center_x')==='1'?(w-iw)/2:px(val(style,'model_xpos'));
 const rect=[x+dx,y+px(val(style,'model_ypos')),iw,ih];
 if(sample){const img=sampleImage(sample,art[weapon]);if(img)ctx.drawImage(img,...rect)}else sprite(weapon,rect)
}
function drawStockPage(cleanView){
 const page=stockPages[scene],isScore=scene==='Scoreboard',isPicker=scene==='Loadout';
 if(isScore)matchBackdrop();
 else if(hasControl(page[0])&&decorationVisible(page[0]))box(0,0,W,H,css(val(info(page[0]),'bgcolor_override')));
 else matchBackdrop();
 if(!hasControl(page[0]))return;
 const root=info(page[0]),rootRect=isScore?scoreLayout().frame:stockParent(page[0]);
 const cream=css('TanLight'),effects=[],captionHits=[];
 const frame=isScore?rootRect:stockParent(loadoutFooter),titleRect=[frame[0],frame[1],frame[2],rootRect[1]-frame[1]];
 const frameRoot=isScore?null:findBlock(tree(characterFile),'character_info');
 const paint=page.map((l,i)=>({l,i})).filter(({l})=>!dashboardLayer(l));
 if(!isScore){const headers=paint.filter(({l})=>l[1]===characterFile&&/backgroundheader/i.test(l[2]));for(const row of headers){paint.splice(paint.indexOf(row),1);paint.splice(1,0,row)};const sheet=paint.findIndex(({l})=>l[3]==='sheet');const line=paint.findIndex(({l})=>l[2]==='HeaderLine');if(line>=0&&sheet>=0&&line<sheet){const [row]=paint.splice(line,1);paint.splice(sheet,0,row)}}
 if(isScore){const move=(id,target,after=false)=>{const index=paint.findIndex(v=>v.l[2]===id);if(index<0)return;const [layer]=paint.splice(index,1);const at=paint.findIndex(v=>v.l[2]===target);paint.splice(Math.max(0,at+(after?1:0)),0,layer)};move('ShadedBar','MainBG');move('ServerTimeLeftInsetBG','TimerBG',true);if(db.customResources?.includes(score))paint.sort((a,b)=>{const z=l=>l[3]==='frame'?-1000:l[3]==='stat'?3:px(nativeMenuValue(hasControl(l)?info(l):null,'zpos'));return z(a.l)-z(b.l)})}
 if(isPicker){const focus=classButtonOrder.findIndex(([who])=>who===classFocusRole()),first=paint.findIndex(v=>v.l[3]==='classButton');
  const sorted=paint.slice(first,first+9).map((v,i)=>({...v,d:Math.abs(i-focus)})).sort((a,b)=>b.d-a.d);paint.splice(first,9,...sorted)
 }
 paint.forEach(({l,i})=>{
  if(!hasControl(l)||effectivePreviewHidden(l))return;
  if(l[3]==='presetButton'&&effectivePreviewHidden(stockPages.Equipment.find(v=>v[3]==='presets')))return;
  const b=info(l),kind=l[3],g=(k,d)=>val(b,k,d);
  if(kind==='emblem'&&!decorationVisible(l))return;
  if(!['slotStyle','itemStyle','card','stat','presetButton'].includes(kind)&&!(isScore?scoreVisible(b):visibleControl(b)))return;
  if(kind==='stat'&&!statNodes(l[2]).some(scoreVisible))return;
  const parent=stockParent(l);
  let [x,y,w,h]=isScore?scoreRect(b):characterLayerRect(l,parent);
  if(isScore&&kind!=='stat'&&kind!=='statistics'&&(w<=0||h<=0||x>=W||y>=H||x+w<=0||y+h<=0))return;
  const sample=typeof l[4]==='function'?l[4]():l[4];
  switch(kind){
   case 'frame':{
    [x,y,w,h]=rootRect;break
   }
   case 'background':{
    [x,y,w,h]=rootRect;if(decorationVisible(l))box(x,y,w,h,css(g('bgcolor_override')));
    if(!isScore&&val(frameRoot,'settitlebarvisible')!=='0')box(...titleRect,css(val(frameRoot,'titlebarbgcolor_override')));
    const carat=findBlock(tree(l[1]),'CaratLabel');
    if(visibleControl(carat))hudLabel(carat,val(carat,'labelText'),localRect(carat,rootRect));
    break
   }
   case 'title':return; // The runtime property sheet and dashboard cover the legacy frame title.
   case 'sheet':{
    const tabs=paintCharacterTabs(frame),rect=unionBox(tabs.map(({rect:[x,y,w,h]})=>({x,y,w,h})));[x,y,w,h]=[rect.x,rect.y,rect.w,rect.h];break
   }
   case 'tabStyle':return;
   case 'chrome':case 'characterDecoration':case 'characterChrome': {
    const header=/backgroundheader/i.test(l[2]);
    if(header){
     // The child content panel covers the part of the stock header below the title.
     ctx.save();ctx.beginPath();ctx.rect(...titleRect);ctx.clip();paintCharacterPanel(b,[x,y,w,h]);ctx.restore();
      const endY=Math.min(y+h,titleRect[1]+titleRect[3]);y=Math.max(y,titleRect[1]);h=endY-y
    }else paintCharacterPanel(b,[x,y,w,h]);
    break
   }
   case 'panel':
    if(g('paintbackground','1')!=='0'&&g('bgcolor_override'))box(x,y,w,h,css(g('bgcolor_override')));
    if(g('paintborder','1')!=='0')(isScore?scoreDrawBorder:drawBorder)(g('border'),[x,y,w,h]);
    break;
   case 'scoreDecoration':case 'scoreVisual':{
    const rect=[x,y,w,h];if(g('fillcolor'))box(...rect,css(g('fillcolor')));if(g('paintbackground','1')!=='0'&&g('bgcolor_override'))box(...rect,css(g('bgcolor_override')));if(g('image'))panelImage(b,rect);if(g('paintborder','1')!=='0')scoreDrawBorder(g('border'),rect);break
   }
   case 'fill':box(x,y,w,h,css(g('fillcolor')));break;
   case 'image':case 'emblem':panelImage(b,[x,y,w,h]);break;
   case 'prompt':
    y=parent[1]+px(val(root,'selectlabely_default'));
    hudLabel(b,stockText(g('labelText'),sample),[x,y,w,h],cream);break;
   case 'label':{
    const shadow=isScore?scoreNode(l[2]+'Dropshadow'):findBlock(tree(l[1]),l[2]+'Dropshadow');
    if(!isScore&&visibleControl(shadow))hudLabel(shadow,sample,localRect(shadow,parent));else if(isScore&&!db.customResources?.includes(score)&&scoreVisible(shadow))hudLabel(shadow,sample,scoreRect(shadow));
    const caption=isScore?scoreSample(b,sample):stockText(g('labelText',sample),sample).replace(/%loadoutclass%/gi,db.names[role]);
    hudLabel(b,caption,[x,y,w,h],cream);break
   }
   case 'button':case 'toggle':drawButton(b,[x,y,w,h],sample);break;
   case 'search':box(x,y,w,h,css(g('bgcolor_override')));break;
   case 'model':portrait(sampleImage(l,art[classPortraitKey(role)]),x,y,w,h);break;
   case 'classes':return;
   case 'classButton': {
    const n=l[6],j=classButtonOrder.findIndex(([who])=>who===n),focus=classButtonOrder.findIndex(([who])=>who===classFocusRole());
    const v=k=>px(val(root,k)),gap=v('class_xdelta'),cw=v('class_wide_min'),ch=v('class_tall_min');
    const zoom=classTileZoom(Math.abs(j-focus)*(cw+gap),root);
    w=cw+(v('class_wide_max')-cw)*zoom;h=ch+(v('class_tall_max')-ch)*zoom;
    x=parent[0]+(parent[2]-(9*cw+8*gap))/2+j*(cw+gap)+(cw-w)/2;y=parent[1]+v('class_ypos')+(ch-h)/2;
    [x,y,w,h]=previewRect(l,[x,y,w,h]);sprite(n===classFocusRole()?classActiveMaterial(l,b):materialKey(g('inactiveimage')),[x,y,w,h]);break
   }
   case 'shortcut': {
    sprite(materialKey(g(tab===scene&&sel===i?'activeimage':'inactiveimage')),[x,y,w,h]);
    const label=findBlock(tree(classPickerFile),l[2].replace('Button','Label'));
    if(visibleControl(label)){
     const lw=px(val(label,'wide'));
     const rect=[x+(w-lw)/2+px(val(label,'xpos')),y+h+px(val(label,'ypos')),lw,px(val(label,'tall'))];
     hudLabel(label,stockText(val(label,'labelText'),sample),rect);if(!cleanView)captionHits.push([i,rect])
    }
    break
   }
   case 'slots':return;
   case 'card': {
    const k=l[6],row=k%4,weapon=k<4&&weaponsByClass[role][row];if(k<4&&!weapon)return;
    const g=k=>val(root,k),style=b;
    w=px(val(style,'wide'));h=px(val(style,'tall'));
    x=parent[0]+parent[2]/2+px(g(k<4?'item_xpos_offcenter_a':'item_xpos_offcenter_b'));y=parent[1]+px(g('item_ypos'))+row*px(g('item_ydelta'));
    [x,y,w,h]=previewRect(l,[x,y,w,h]);box(x,y,w,h,css(val(style,'bgcolor_override'),'#52463d'));
    if(val(style,'paintborder')!=='0')drawInventoryBorder([x,y,w,h]);
    const sampleOverride=equipmentDesignPreview&&S.stockSamples?.[sampleId(l)];
    if(weapon||sampleOverride)itemImage(style,weapon,x,y,w,l);
    const font=inventoryCaptionFont(style),size=fontHeight(font,11),caption=weapon?preview.inventory?.[weapon]?.name||sampleName(k):sampleName(k);
    if(val(style,'model_only')!=='1')text(caption,x+w/2,weapon||sampleOverride?y+px(val(style,'text_ypos'))+size/2:y+h/2,size,weapon?cream:css(val(style,'noitem_textcolor')),w,'center',font);break
   }
   case 'items': {
    const style=findBlock(b,'modelpanels_selection_kv'),base=findBlock(b,'modelpanels_kv'),cw=px(val(style,'wide')),ch=px(val(style,'tall'));
    const dx=cw+px(g('item_backpack_xdelta')),dy=ch+px(g('item_backpack_ydelta'));
    const samples=[weaponsByClass[role][0],...sampleAlternates[role]],columns=6;
    w=(Math.min(samples.length,columns)-1)*dx+cw;h=Math.floor((samples.length-1)/columns)*dy+ch;
    x=parent[0]+parent[2]/2+px(g('item_backpack_offcenter_x'));y=parent[1]+px(g('item_ypos'));
    samples.forEach((weapon,j)=>{
     const a=x+j%columns*dx,c=y+Math.floor(j/columns)*dy;
     const fill=val(style,'bgcolor_override',val(base,'bgcolor_override'));if(fill)box(a,c,cw,ch,css(fill,'rgba(0,0,0,0)'));
     if(val(style,'paintborder',val(base,'paintborder','1'))!=='0')drawInventoryBorder([a,c,cw,ch]);
     itemImage(style,weapon,a,c,cw);
     if(!j){
      const label=findBlock(tree(UI+'econ/itemmodelpanel.res'),'equippedlabel');
      if(visibleControl(label)){
       const rect=[a+px(val(style,'inset_eq_x')),c+px(val(style,'inset_eq_y')),px(val(label,'wide')),px(val(label,'tall'))];
       box(...rect,css(val(label,'bgcolor_override')));
       hudLabel(label,stockText(val(label,'labelText'),'Equipped'),rect)
      }
     }
    });break
   }
   case 'presets':[x,y,w,h]=presetStripRect();break;
   case 'presetButton':{
    const strip=stockPages.Equipment.find(v=>v[3]==='presets');
    if(!hasControl(strip)||!visibleControl(info(strip)))return;
    [x,y,w,h]=presetButtonRect(l);
    const loaded=l[6]===presetPreview,fg=loaded?'Econ.Button.PresetDefaultColorFg':val(b,'defaultFgColor_override','Button.TextColor'),bg=loaded?'Econ.Button.PresetDefaultColorBg':val(b,'defaultBgColor_override','Button.BgColor');
    if(val(b,'paintbackground','1')!=='0')box(x,y,w,h,css(bg));
    if(val(b,'paintborder','1')!=='0')drawBorder(val(b,'border_default'),[x,y,w,h]);
    hudLabel(b,sample,[x,y,w,h],css(fg),'defaultFgColor_override','font',fg);break
   }
   case 'statistics':h=Math.min(h,50);break;
   case 'stat': {
    const id=l[2],nodes=statNodes(id),rect=statRect(id);
    ctx.save();ctx.beginPath();ctx.rect(...rootRect);ctx.clip();ctx.beginPath();ctx.rect(...parent);ctx.clip();
    for(const [j,node] of nodes.entries())if(scoreVisible(node))hudLabel(node,j?sample:stockText(val(node,'labelText'),l[0]),scoreRect(node));ctx.restore();
    [x,y,w,h]=rect; // stock labels overlap vertically; target the actual centered row text
    if(h>12){y+=(h-10)/2;h=10}
    break
   }
   case 'players': {
    const blue=/^blue/i.test(l[2]),own=blue===(team==='BLU');
    const unit=k=>Math.max(0,px(val(root,k))),row=px(g('linespacing')),gap=px(g('linegap'));
    const widths=scoreColumns.flatMap(([k])=>k==='nemesis_width'?[unit(k),unit(k)]:[unit(k)]);
    const [medal,avatar,space,streak,streakIcon,dom,nem,points,cls,ping]=widths;
    const nameWidth=Math.max(0,w-widths.reduce((a,b)=>a+b,0)-space-10);
    const cols=[['medal',medal],['avatar',avatar],['spacer',space],['name',nameWidth],['killstreak',streak],['killstreak_icon',streakIcon],['domination',dom],['nemesis',nem],['score',points],['class',cls],['ping',ping]];
    // The client applies live player-resource team colors, default font and a translucent row background.
    const font='Default',size=fontHeight(font,10),fg=blue?'rgba(153,204,255,1)':'rgba(255,64,64,1)';
    if(row<=0)break;
    ctx.save();ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();
    for(let j=-1;j<teamSize;j++){
     const cy=y+row/2+(j+1)*row+(j>=0?gap:0);
     if(cy+row/2>y+h)break;
     const n=1+(role-1+j+9)%9,color=j<0?'#fff':fg;
     if(j>=0)box(x,cy-row/2,w,Math.max(1,row-1),'rgba(0,0,0,0.314)');
     let tx=x+5;
     for(const [key,cw] of cols){
      if(cw>0){
       const end=tx+cw,labels={name:'Name',score:'Score',ping:'Ping'},values={name:db.names[n],score:String(35-j*3),ping:String(25+j*4),killstreak:j%3===0?'3':'',killstreak_icon:j%3===0?'◆':'',domination:j%4===0?'D':'',nemesis:j%5===0?'N':''};
       if(key==='class'&&j>=0&&own){const d=Math.min(cw,row);sprite('hud/leaderboard_class_'+className(n),[end-d,cy-d/2,d,d])}
       else if(key==='avatar'&&j>=0){box(tx+2,cy-Math.min(row,cw)/2,Math.max(1,Math.min(row,cw)-2),Math.min(row,cw),'#6b6158')}
       else if(key==='medal'&&j===0)text('◆',tx+cw/2,cy,size,cream,cw,'center',font);
       else if(j<0?labels[key]:values[key])text(j<0?labels[key]:values[key],key==='name'?tx:end,cy,size,color,cw,key==='name'?'left':'right',font)
      }
      tx+=cw
     }
    }
    ctx.restore();break
   }
   case 'slotStyle':case 'itemStyle':case 'promptPosition':return
  }
  if(!cleanView&&w>0&&h>0)effects.push([scene,i,x,y,w,h,tab===scene&&sel===i])
 });
 // Native Sheet tabs are drawn on each character-info page, not a generic title.
 if(isScore){
  const image=findBlock(tree(score),'ClassImage');
  if(image&&(!db.customResources?.includes(score)||scoreVisible(image)))sprite(classImage(role,team==='RED'?'red':'blue'),scoreRect(image))
 }
 effects.forEach(args=>hit(...args));
 if(!isScore)drawCharacterNavigation(cleanView);
 for(const [i,rect] of captionHits){const h=hits.find(v=>v.kind===scene&&v.i===i);if(h)h.caption=rect}
}



// Editable backpack is a separate native CBackpackPanel surface, not the equipment item picker.
// Inventory count, item identities, quality, selected page and live tool state come from TF2 at runtime.
const contextBackpackFile='resource/ui/econ/backpackpanel.res';
const contextBackpackGeometry=['item_backpack_offcenter_x','item_ypos','item_backpack_xdelta','item_backpack_ydelta'];
const contextBackpackPaging=['page_button_y','page_button_x_delta','page_button_y_delta','page_button_per_row','page_button_height'];
let backpackPreviewPage=1,backpackPreviewCount=20;
const contextBackpackWrapper=()=>childBlocks(tree(contextBackpackFile))[0];
const contextBackpackRoot=()=>scoreDirect(contextBackpackWrapper(),'backpack_panel');
const contextBackpackCard=()=>scoreDirect(contextBackpackRoot(),'modelpanels_kv');
const contextBackpackPager=()=>scoreDirect(contextBackpackRoot(),'pagebuttons_kv');
const contextBackpackButton=()=>scoreDirect(contextBackpackPager(),'Button');
const contextBackpackKeys=(b,keys)=>keys.filter(k=>pcs(b,k).length);
function contextBackpackRows(){
 if(!db.files[contextBackpackFile])return [];
 const root=contextBackpackRoot(),cards=contextBackpackCard(),pager=contextBackpackPager();
 if(!root)return [];
 const rows=[],seen=new Set(),add=(label,b,kind,sample,keys)=>{
  if(!b)return;rows.push([label,contextBackpackFile,b.name,kind,sample,contextBackpackKeys(b,keys)])
 };
 add('Backpack background',root,'backpackRoot','',[...layoutKeys,'bgcolor_override','infocus_bgcolor_override','outoffocus_bgcolor_override','border','paintbackground','paintborder']);
 rows.push(...sharedChrome(),...characterTabRows(),loadoutFooter,...characterExtraRows(),...dashboardRows());
 add('Inventory grid (10 × 5)',root,'backpackGrid','',contextBackpackGeometry);
 add('Shared inventory card',cards,'backpackCards','',['wide','tall','model_xpos','model_ypos','model_wide','model_tall','model_center_x','model_hide','text_ypos','text_center','name_only','model_only','bgcolor_override','noitem_textcolor','paintbackground','paintborder']);
 add('Page button layout',root,'backpackPages','',contextBackpackPaging);
 add('Shared page button style',pager,'backpackPageButton','',['wide','tall','bgcolor_override','paintbackground','paintborder']);
 const labels={CaratLabel:'Heading chevron',ClassLabel:'Backpack title',ShowRarityComboBox:'Rarity filter',ShowBaseItemsCheckbox:'Show stock items',NameFilterLabel:'Search label',NameFilterTextEntry:'Search field',SortByComboBox:'Sort filter',DragToNextPageButton:'Drag to next page (conditional)',DragToPrevPageButton:'Drag to previous page (conditional)',CancelApplyToolButton:'Cancel tool (conditional)',ShowExplanationsButton:'Help button'};
 const samples={ClassLabel:'BACKPACK',ShowRarityComboBox:'All items',ShowBaseItemsCheckbox:'Show stock items',NameFilterLabel:'Search:',SortByComboBox:'Sort by quality',DragToNextPageButton:'>',DragToPrevPageButton:'<',CancelApplyToolButton:'Cancel',ShowExplanationsButton:'?'};
 const nativeKeys=[...new Set([...layoutKeys,'visible','enabled','zpos','pin_to_sibling','pin_corner_to_sibling','pin_to_sibling_corner','font','labelText','textAlignment','textinsetx','textinsety','fgcolor','fgcolor_override','bgcolor_override','defaultFgColor_override','defaultBgColor_override','armedFgColor_override','armedBgColor_override','border','border_default','border_armed','paintbackground','paintborder','image','drawcolor'])];
 // Top-level controls are genuine siblings in this panel. Templates, dynamic tooltip and tutorial popups are not idle inventory cells.
 for(const b of scoreChildren(contextBackpackWrapper())){
  const ctrl=val(b,'ControlName');
  if(b===root||!ctrl||!val(b,'wide')||!val(b,'tall')||/explanationpopup|itemmodelpanel/i.test(ctrl)||b.name==='tool_icon'||seen.has(b.name.toLowerCase()))continue;
  seen.add(b.name.toLowerCase());add(labels[b.name]||b.name,b,'backpackNative',samples[b.name]||'',nativeKeys)
 }
 // Avoid duplicate shared resource rows when a custom character file includes an alias.
 return rows.filter(l=>hasControl(l)).filter((l,i,a)=>a.findIndex(v=>v[1]===l[1]&&v[2]===l[2]&&v[3]===l[3])===i)
}
function contextBackpackNode(l){
 if(l[1]!==contextBackpackFile)return info(l);
 const root=contextBackpackRoot();
 if(['backpackRoot','backpackGrid','backpackPages'].includes(l[3]))return root;
 if(l[3]==='backpackCards')return contextBackpackCard();
 if(l[3]==='backpackPageButton')return contextBackpackPager();
 return scoreDirect(contextBackpackWrapper(),l[2])||scoreFind(contextBackpackWrapper(),l[2])
}
function contextBackpackViewport(){
 const page=equipmentPageRect(characterFrame()),root=contextBackpackRoot();
 if(!root)return page;
 const p=nativeMenuLocalRect(root,page);
 // CBackpackPanel is stretched by the parent sheet. A stock missing tall field is not a 30-unit panel.
 if(!val(root,'wide'))p[2]=page[2];if(!val(root,'tall'))p[3]=page[3];
 return p
}
function contextBackpackParent(l){
 const frame=characterFrame();
 if(dashboardLayer(l))return characterNavParent(l);
 if(l[1]===characterFile)return l[2]==='HeaderLine'?characterSheetRect(frame):frame;
 if(l[3]==='backpackRoot')return equipmentPageRect(frame);
 return contextBackpackViewport()
}
function contextBackpackCells(){
 const root=contextBackpackRoot(),style=contextBackpackCard(),[x,y,pw,ph]=contextBackpackViewport();
 if(!root||!style)return [];
 const w=Math.max(0,nativeMenuNum(val(style,'wide'),pw)),h=Math.max(0,nativeMenuNum(val(style,'tall'),ph));
 if(!(w>0&&h>0))return [];
 const x0=x+pw/2+px(val(root,'item_backpack_offcenter_x')),y0=y+px(val(root,'item_ypos'));
 const sx=w+px(val(root,'item_backpack_xdelta')),sy=h+px(val(root,'item_backpack_ydelta'));
 return Array.from({length:50},(_,i)=>[x0+i%10*sx,y0+Math.floor(i/10)*sy,w,h])
}
function contextBackpackPageSlots(){
 const root=contextBackpackRoot(),button=contextBackpackButton(),[x,y,pw,ph]=contextBackpackViewport();
 if(!root||!button)return [];
 const per=Math.max(1,Math.min(50,Math.round(px(val(root,'page_button_per_row'))||20))),gap=px(val(root,'page_button_x_delta')),ygap=px(val(root,'page_button_y_delta')),off=px(val(root,'item_backpack_offcenter_x'));
 const w=Math.max(0,Math.floor((2*Math.abs(off)-(per-1)*gap)/per)),h=Math.max(0,px(val(root,'page_button_height'))||nativeMenuNum(val(button,'tall'),ph));
 if(!w||!h)return [];
 const count=Math.max(1,Math.min(50,Math.round(backpackPreviewCount)));
 const y0=y+px(val(root,'page_button_y')),x0=x+pw/2+off;
 // SDK creates each outer page panel from the shared grid width and per-row spacing.
 return Array.from({length:count},(_,i)=>[x0+i%per*(w+gap),y0+Math.floor(i/per)*(h+ygap),w,h])
}
function contextBackpackPages(){
 const b=contextBackpackButton();return b?contextBackpackPageSlots().map(r=>nativeMenuLocalRect(b,r)):[]
}
function contextBackpackUnion(rects){
 if(!rects.length)return [0,0,0,0];
 const u=unionBox(rects.map(([x,y,w,h])=>({x,y,w,h})));return [u.x,u.y,u.w,u.h]
}
function contextBackpackPos(l){
 if(dashboardLayer(l)||l[1]===characterFile)return characterLayerRect(l,contextBackpackParent(l));
 if(l[3]==='backpackRoot')return contextBackpackViewport();
 if(['backpackGrid','backpackCards'].includes(l[3]))return contextBackpackUnion(contextBackpackCells());
 if(['backpackPages','backpackPageButton'].includes(l[3]))return contextBackpackUnion(contextBackpackPages());
 const b=contextBackpackNode(l),parent=contextBackpackParent(l);
 return b?nativeMenuPinnedRect(b,parent,scoreChildren(contextBackpackWrapper())):[0,0,0,0]
}
function contextBackpackFixed(l){
 if(!l)return false;
 if(dashboardLayer(l)||l[1]===characterFile)return characterPinnedLayer(l)||['sheet','tabStyle'].includes(l[3]);
 if(l[1]!==contextBackpackFile)return false;
 return l[3]!=='backpackNative'||!!nativeMenuValue(contextBackpackNode(l),'pin_to_sibling')
}
function contextBackpackHit(l,i,rect,cleanView){
 if(cleanView||!rect||!nativeMenuImportedRectVisible(rect))return;
 const [x,y,w,h]=rect,top=Math.max(0,y),left=Math.max(0,x);
 if(Math.min(W,x+w)>left&&Math.min(H,y+h)>top)hit('Backpack',i,left,top,Math.min(W,x+w)-left,Math.min(H,y+h)-top,tab==='Backpack'&&sel===i)
}
function contextBackpackItemKeys(){
 return Object.keys(preview.inventory||{}).filter(k=>!!art[k])
}
function paintContextBackpackInventory(){
 const style=contextBackpackCard(),rects=contextBackpackCells(),samples=contextBackpackItemKeys();
 if(!style)return;
 // Representative installed schema artwork only; no real user inventory or fake per-slot assignments.
 for(const [i,r] of rects.entries()){
  const [x,y,w,h]=r,key=backpackPreviewPage===1?samples[i]:i<Math.min(12,samples.length)?samples[(i+backpackPreviewPage)%samples.length]:undefined;
  const fill=val(style,'bgcolor_override');if(fill&&val(style,'paintbackground','1')!=='0')box(...r,css(fill,'rgba(0,0,0,0)'));
  if(val(style,'paintborder','1')!=='0')drawBorder(key?'BackpackItemBorder_Unique':'BackpackItemBorder',r);
  if(key&&val(style,'model_hide','0')!=='1')itemImage(style,key,x,y,w);
  const caption=key&&preview.inventory?.[key]?.name;
  if(caption&&val(style,'model_only','0')!=='1'){
   const oy=px(val(style,'text_ypos'));if(oy>=0&&oy<h-3){
    const font=inventoryCaptionFont(style),size=fontHeight(font,8);text(caption,x+w/2,y+oy+size/2,size,css('TanLight'),w-4,'center',font)
   }
  }
 }
}
function paintContextBackpackPager(){
 const style=contextBackpackButton();if(!style)return;
 for(const [i,r] of contextBackpackPages().entries()){
  const [x,y,w,h]=r,active=i+1===backpackPreviewPage;
  const color=val(style,active?'armedFgColor_override':'defaultFgColor_override',active?'TFOrange':'TanLight'),fill=val(style,active?'armedBgColor_override':'defaultBgColor_override',val(style,'bgcolor_override'));
  if(fill&&val(style,'paintbackground','1')!=='0')box(...r,css(fill,'rgba(0,0,0,0)'));
  if(val(style,'paintborder','1')!=='0')drawBorder(val(style,active?'border_armed':'border_default',val(style,'border')),r);
  const f=val(style,'font'),size=fontHeight(f,9);text(String(i+1),x+w/2,y+h/2,size,css(color),Math.max(1,w-2),'center',f)
 }
}
function paintContextBackpackControl(b,r,sample=''){
 const kind=val(b,'ControlName').toLowerCase(),[x,y,w,h]=r;
 if(!nativeMenuImportedRectVisible(r)||!visibleControl(b))return;
 if(kind.includes('combobox')){
  const fill=val(b,'bgcolor_override','0 0 0 0');box(...r,css(fill,'rgba(0,0,0,0)'));drawBorder(val(b,'border'),r);
  const f=val(b,'font'),size=fontHeight(f,10),fg=css(val(b,'fgcolor_override','TanLight'));text(sample,x+3,y+h/2,size,fg,w-12,'left',f);text('▼',x+w-7,y+h/2,size,fg,10,'center',f);return
 }
 if(kind.includes('textentry')){
  box(...r,css(val(b,'bgcolor_override','0 0 0 0'),'rgba(0,0,0,0)'));drawBorder(val(b,'border'),r);return
 }
 if(kind.includes('checkbutton')){
  const f=val(b,'font'),size=fontHeight(f,10),fg=css(val(b,'fgcolor_override','TanLight')),z=Math.max(4,Math.min(11,h-2));
  drawBorder(val(b,'border'),r);line(x+1,y+(h-z)/2,z,z,fg);
  text(stockText(val(b,'labelText',sample),sample),x+z+4,y+h/2,size,fg,Math.max(1,w-z-5),'left',f);return
 }
 if(kind.includes('label')){
  const caption=b.name==='ClassLabel'?stockText('#backpacktitle','BACKPACK'):stockText(val(b,'labelText',sample),sample);hudLabel(b,caption,r,css('TanLight'));return
 }
 nativeMenuNode(b,r,sample)
}
function drawContextBackpackPage(cleanView){
 const rows=stockPages.Backpack||contextBackpackRows(),root=contextBackpackRoot(),frame=characterFrame(),page=equipmentPageRect(frame);
 if(!root)return;
 const frameBlock=scoreFind(tree(characterFile),'character_info');
 if(val(frameBlock,'bgcolor_override'))box(...frame,css(val(frameBlock,'bgcolor_override')));
 const rootRect=contextBackpackViewport(),fill=val(root,'bgcolor_override');if(fill&&val(root,'paintbackground','1')!=='0')box(...rootRect,css(fill));
 const sorted=rows.map((l,i)=>({l,i})),body=sorted.filter(({l})=>l[1]===contextBackpackFile&&l[3]==='backpackNative').sort((a,b)=>px(val(contextBackpackNode(a.l),'zpos'))-px(val(contextBackpackNode(b.l),'zpos')));
 const base=sorted.find(({l})=>l[3]==='backpackRoot');
 if(base)contextBackpackHit(base.l,base.i,rootRect,cleanView);
 // The frame chrome and native tab styles are shared between the character screens.
 for(const {l,i} of sorted.filter(({l})=>l[1]===characterFile&&!['sheet','tabStyle'].includes(l[3]))){
  const b=info(l);if(!visibleControl(b))continue;
  let r=contextBackpackPos(l);
  if(/backgroundheader/i.test(l[2])){
   ctx.save();ctx.beginPath();ctx.rect(frame[0],frame[1],frame[2],Math.max(0,page[1]-frame[1]));ctx.clip();paintCharacterPanel(b,r);ctx.restore();
   const end=Math.min(r[1]+r[3],page[1]);r=[r[0],Math.max(r[1],frame[1]),r[2],Math.max(0,end-Math.max(r[1],frame[1]))]
  }else if(l[3]==='button')nativeMenuButton(b,r,l[4]);else if(l[3]==='label')hudLabel(b,stockText(val(b,'labelText',l[4]),l[4]),r);else paintCharacterPanel(b,r);
  contextBackpackHit(l,i,r,cleanView)
 }
 const tabs=paintCharacterTabs(frame),sheet=sorted.find(({l})=>l[3]==='sheet');if(sheet)contextBackpackHit(sheet.l,sheet.i,contextBackpackUnion(tabs.map(t=>t.rect)),cleanView);
 paintContextBackpackInventory();
 for(const {l,i} of sorted.filter(({l})=>['backpackGrid','backpackCards'].includes(l[3])))contextBackpackHit(l,i,contextBackpackPos(l),cleanView);
 paintContextBackpackPager();
 for(const {l,i} of sorted.filter(({l})=>['backpackPages','backpackPageButton'].includes(l[3])))contextBackpackHit(l,i,contextBackpackPos(l),cleanView);
 for(const {l,i} of body){const b=contextBackpackNode(l),r=contextBackpackPos(l);if(!visibleControl(b)||!nativeMenuImportedRectVisible(r))continue;paintContextBackpackControl(b,r,l[4]);contextBackpackHit(l,i,r,cleanView)}
 drawCharacterNavigation(cleanView)
}
function inspectContextBackpack(l){
 const kind=l[3],b=contextBackpackNode(l);
 if(l[1]===contextBackpackFile){
  right.append(hint('This resource defines the actual Backpack, separate from the class item picker. Preview contains only stock-installed sample icons and empty cells, never your real inventory.'));
  if(['backpackGrid','backpackCards'].includes(kind))right.append(hint('TF2 creates 50 item panels (10 columns × 5 rows). Edit the shared native grid origin, gaps, or card template; individual items cannot be independently positioned by the HUD.'));
  if(kind==='backpackCards'){
   const model=scoreDirect(b,'itemmodelpanel');
   if(model){const keys=contextBackpackKeys(model,['inventory_image_type','allow_rot','use_item_rendertarget']);if(keys.length)right.append(title('Native item image settings'),props(contextBackpackFile,model,keys))}
  }
  if(['backpackPages','backpackPageButton'].includes(kind)){
   const template=contextBackpackButton(),keys=contextBackpackKeys(template,[...layoutKeys,'visible','font','textAlignment','textinsetx','bgcolor_override','defaultFgColor_override','defaultBgColor_override','armedFgColor_override','armedBgColor_override','border_default','border_armed','paintbackground','paintborder']);
   if(template&&keys.length)right.append(title('Shared numbered button'),props(contextBackpackFile,template,keys));
   right.append(hint('Number buttons are created at runtime according to inventory page count. Preview uses the native row/gap/template geometry with a representative count; no independent page cells are exported.'));
  }
  if(kind==='backpackNative'&&contextBackpackFixed(l))right.append(hint('Pinned native control. Edit the signed source offsets; the selected sibling determines actual position.'));
 }
 detail.append(field('Sample pages (preview only)',select([1,5,10,20,30,50].map(n=>[n,String(n)]),backpackPreviewCount,v=>{backpackPreviewCount=+v;backpackPreviewPage=Math.min(backpackPreviewPage,backpackPreviewCount);render();autosave()})),
  field('Sample selected page (preview only)',select(Array.from({length:backpackPreviewCount},(_,i)=>[i+1,String(i+1)]),backpackPreviewPage,v=>{backpackPreviewPage=+v;render();autosave()})),
  hint('The real client supplies search results, item quality, sort choices, paging, tool mode, and actual inventory. These sample controls never perform game actions.'));
}

// Context scenes model native panels and real templates using explicit, synthetic game states.
const contextGameNames=['EngineerBuild','EngineerDestroy','Medic','Payload','ControlPoints'];
const contextBuildFile=UI+'build_menu/hudmenuengybuild.res',contextDestroyFile=UI+'destroy_menu/hudmenuengydestroy.res',
 contextEscortFile=UI+'objectivestatusescort.res',contextCPFile=UI+'controlpointicon.res',contextCPProgressFile=UI+'controlpointprogressbar.res';
const contextTargetFile=UI+'targetid.res',contextTargetHealthFile=UI+'spectatorguihealth.res';
const contextBuildings=['sentry','dispenser','tele_entrance','tele_exit'];
const contextBuildingNames=['Sentry','Dispenser','Teleporter entrance','Teleporter exit'];
const contextCosts=[130,100,50,50]; // Stock-cost sample, never the player's actual metal or item attributes.
const contextStates={EngineerBuild:['active','already_built','cant_afford','unavailable'],EngineerDestroy:['active','inactive']};
const contextStateLabels={active:'Available / built',already_built:'Already built',cant_afford:'Not enough metal',unavailable:'Unavailable',inactive:'Not built'};
const contextStateLabel=(page,state)=>state==='active'?(page==='EngineerDestroy'?'Built / can destroy':'Available to build'):contextStateLabels[state];
let contextState={EngineerBuild:['active','active','active','active'],EngineerDestroy:['active','active','inactive','inactive'],medic:'normal',charge:70,target:'scout',payloadProgress:46,payloadMotion:'push',cpCapture:'capture'};
const contextFields=/^(?:xpos|ypos|wide|tall|zpos|visible|alpha|enabled|font|textalignment|textinset[xy]|labeltext|image|fg_image|bg_image|icon|iconcolor|fillcolor|bgcolor(?:_override)?|fgcolor(?:_override)?|[a-z0-9_]*(?:fgcolor|bgcolor)(?:_override)?|paintbackground|paintbackgroundtype|paintborder|border|scaleimage|tileimage|pin_to_sibling|pin_corner_to_sibling|pin_to_sibling_corner|progress_xpos|progress_wide|[a-z0-9_]+_(?:minmode|lodef))$/i;
function contextKVKeys(b){return [...new Set((b?.entries||[]).filter(e=>e.type==='pair'&&contextFields.test(e.key)&&!/\$_disabled_|LINUX|OSX|PS3|X360/i.test(e.condition||'')).map(e=>e.key))]}
function contextDescriptor(name,f,id,kind,meta={},sample=''){
 if(!Object.hasOwn(db.files,f))return null;
 const b=findBlock(tree(f),id);if(!b)return null;
 return [name,f,id,kind,sample,contextKVKeys(b),meta]
}
function contextControl(b){return b&&(nativeMenuValue(b,'ControlName')||nativeMenuValue(b,'fieldName'))&&nativeMenuValue(b,'wide')!==''&&nativeMenuValue(b,'tall')!==''}
function contextOwnRows(f,kind,meta={},only=null){
 if(!Object.hasOwn(db.files,f))return [];
 const wrapper=childBlocks(tree(f))[0],counts=new Map(),out=[];
 function count(node){for(const b of childBlocks(node)){counts.set(b.name,(counts.get(b.name)||0)+1);count(b)}}count(wrapper);
 function visit(node){for(const b of childBlocks(node)){if(contextControl(b)&&counts.get(b.name)===1&&(!only||only(b)))out.push(contextDescriptor(b.name,f,b.name,kind,meta));if(!/^if_|(?:_kv|model)$/i.test(b.name))visit(b)}}visit(wrapper);
 return out.filter(Boolean)
}
function contextBuildRoot(sceneId){return sceneId==='EngineerBuild'?'HudMenuEngyBuild':'HudMenuEngyDestroy'}
function contextBuildMenuFile(sceneId){return sceneId==='EngineerBuild'?contextBuildFile:contextDestroyFile}
function contextBuildDir(sceneId){return UI+(sceneId==='EngineerBuild'?'build_menu/':'destroy_menu/')}
function contextSlotId(sceneId,state,index){
 if(sceneId==='EngineerDestroy'&&state!=='active')return 'inactive_item_'+(index+1);
 return state+'_item_'+(index+1)
}

function contextItemAuthored(f){
 const keys=new Map(),seen=new Set(),basename=f.split('/').at(-1).toLowerCase();
 function collect(path){
  if(seen.has(path)||!Object.hasOwn(db.files,path))return;seen.add(path);
  // Imported resolved files can carry many shared inherited keys. Recover locally authored
  // item overrides from preserved originals and same-named per-item #base dependencies only.
  let t;try{t=parseKv(db.customOriginalResources?.[path]??file(path))}catch{return}
  const scan=node=>{for(const b of childBlocks(node)){const owned=contextKVKeys(b);if(owned.length){if(!keys.has(b.name))keys.set(b.name,new Set());for(const k of owned)keys.get(b.name).add(k.toLowerCase())}if(!/^if_|(?:_kv|model)$/i.test(b.name))scan(b)}};
  const wrapper=childBlocks(t)[0];if(wrapper)scan(wrapper);
  for(const entry of t.entries.filter(x=>x.type==='base')){const dep=contextResolvePath(path,entry.path);if(dep&&dep.split('/').at(-1).toLowerCase()===basename)collect(dep)}
 }
 collect(f);return keys
}
function contextItemRows(page,state,slot,f){
 if(!Object.hasOwn(db.files,f))return [];
 const authored=contextItemAuthored(f),display=contextDisplayTree(f),actual=tree(f),counts=new Map(),out=[];
 function count(node){for(const b of childBlocks(node)){counts.set(b.name,(counts.get(b.name)||0)+1);count(b)}}count(childBlocks(actual)[0]);
 for(const [id,owned] of authored){
  if(counts.get(id)!==1||!findBlock(display,id))continue;
  const row=contextDescriptor(contextBuildingNames[slot]+' / '+contextStateLabel(page,state)+' / '+id,f,id,'contextItem',{page,state,slot});
  if(!row)continue;row[5]=row[5].filter(k=>owned.has(k.toLowerCase()));if(row[5].length)out.push(row)
 }
 return out
}

function contextGamePages(){
 const pages={};for(const sceneId of ['EngineerBuild','EngineerDestroy']){
  const f=contextBuildMenuFile(sceneId),dir=contextBuildDir(sceneId),rows=[contextDescriptor('Menu position',LAY,contextBuildRoot(sceneId),'contextRoot',{page:sceneId})].filter(Boolean);
  rows.push(...contextOwnRows(f,'contextPanel',{page:sceneId},b=>!/_item_\d+$/i.test(b.name)));
  for(const state of contextStates[sceneId]){
   for(let i=0;i<4;i++){const id=contextSlotId(sceneId,state,i),l=contextDescriptor(contextBuildingNames[i]+' ? '+contextStateLabel(sceneId,state),f,id,'contextSlot',{page:sceneId,state,slot:i});if(l)rows.push(l)}
   const base=dir+'base_'+state+'.res';
   for(const l of contextOwnRows(base,'contextTemplate',{page:sceneId,state})){l[0]=contextStateLabel(sceneId,state)+' / '+l[2];rows.push(l)}
   for(let i=0;i<4;i++){const item=dir+contextBuildings[i]+'_'+state+'.res';rows.push(...contextItemRows(sceneId,state,i,item))}
  }
  pages[sceneId]=rows
 }
 const targetRoot=contextDescriptor('Target ID (runtime centered)',LAY,'CMainTargetID','contextTargetRoot',{page:'Medic'});
 if(targetRoot)targetRoot[5]=targetRoot[5].filter(k=>!/^xpos|^wide|^visible$/i.test(k));
 const targetRows=contextOwnRows(contextTargetFile,'contextTarget',{page:'Medic'});
 for(const l of targetRows){l[0]='Target ID / '+l[0];if(['TargetNameLabel','TargetDataLabel'].includes(l[2]))l[5]=l[5].filter(k=>!/^xpos/i.test(k));if(l[2]==='TargetIDBG')l[5]=l[5].filter(k=>!/^wide|^tall/i.test(k))}
 const healthRows=contextOwnRows(contextTargetHealthFile,'contextTargetHealth',{page:'Medic'});for(const l of healthRows)l[0]='Target health / '+l[0];
 pages.Medic=[contextDescriptor('Charge panel position',LAY,'HudMedicCharge','contextRoot',{page:'Medic'}),...contextOwnRows(medicFile,'contextPanel',{page:'Medic'}),targetRoot,...targetRows,...healthRows].filter(Boolean);
 pages.Payload=[...contextOwnRows(contextEscortFile,'contextPanel',{page:'Payload'})].filter(Boolean);
 pages.ControlPoints=[contextDescriptor('Control point strip position',LAY,'HudControlPointIcons','contextRoot',{page:'ControlPoints'}),...contextOwnRows(contextCPFile,'contextCP',{page:'ControlPoints'}),...contextOwnRows(contextCPProgressFile,'contextCPProgress',{page:'ControlPoints'})].filter(Boolean);
 return pages
}
function contextResolvePath(owner,base){
 const parts=[];for(const p of (owner.slice(0,owner.lastIndexOf('/')+1)+base.replaceAll('\\','/')).split('/')){if(!p||p==='.')continue;if(p==='..')parts.pop();else parts.push(p)}
 const rel=parts.join('/').toLowerCase(),absolute=base.replaceAll('\\','/').replace(/^\.\.\//,'').toLowerCase();
 return Object.hasOwn(db.files,rel)?rel:Object.hasOwn(db.files,absolute)?absolute:null
}
function contextMerge(target,source){
 for(const e of source.entries||[]){if(e.type==='base')continue;const key=(e.name||e.key||'').toLowerCase();
  const match=target.entries.find(p=>p.type===e.type&&(p.name||p.key||'').toLowerCase()===key&&p.condition===e.condition);
  if(!match)target.entries.push(structuredClone(e));else if(e.type==='block')contextMerge(match,e)
 }
}
function contextDisplayTree(f,seen=new Set()){
 if(!Object.hasOwn(db.files,f)||seen.has(f))return null;
 const node=structuredClone(tree(f)),wrapper=childBlocks(node)[0],next=new Set(seen);next.add(f);
 for(const base of node.entries.filter(e=>e.type==='base')){const path=contextResolvePath(f,base.path);if(path){const b=contextDisplayTree(path,next);if(b&&wrapper)contextMerge(wrapper,b)}}
 return wrapper
}
function contextScreen(){return [0,0,W,H]}
function contextRootRect(page){
 const screen=contextScreen();
 if(page==='EngineerBuild'||page==='EngineerDestroy'){
  const root=findBlock(tree(LAY),contextBuildRoot(page)),siblings=childBlocks(childBlocks(tree(LAY))[0]);return root?nativeMenuPinnedRect(root,screen,siblings):screen
 }
 if(page==='Medic'){const root=findBlock(tree(LAY),'HudMedicCharge');return root?nativeMenuPinnedRect(root,screen,childBlocks(childBlocks(tree(LAY))[0])):screen}
 if(page==='Payload'){const b=findBlock(tree(contextEscortFile),'ObjectiveStatusEscort'),owner=findBlock(tree(LAY),'HudObjectiveStatus');return b?nativeMenuLocalRect(b,owner?nativeMenuLocalRect(owner,screen):screen):screen}
 if(page==='ControlPoints'){const root=findBlock(tree(LAY),'HudControlPointIcons');return root?nativeMenuPinnedRect(root,screen,childBlocks(childBlocks(tree(LAY))[0])):screen}
 return screen
}
function contextRectIn(f,b,parent,info=false){return contextRectInWrapper(childBlocks(tree(f))[0],b,parent,info)}
function contextRectInWrapper(wrapper,b,parent,info=false){
 if(!b)return info?{parent,rect:parent}:parent;
 function search(node,path=[]){const siblings=childBlocks(node);for(const n of siblings){const next=[...path,{n,siblings}];if(n===b)return next;const child=search(n,next);if(child)return child}}
 const path=search(wrapper);let r=parent,p=parent;
 for(const {n,siblings} of path||[]){p=r;r=nativeMenuPinnedRect(n,r,siblings)}
 if(!path)r=nativeMenuLocalRect(b,parent);
 return info?{parent:p,rect:r}:r
}
function contextSlotRect(page,state,slot){
 const f=contextBuildMenuFile(page),b=findBlock(tree(f),contextSlotId(page,state,slot));
 return b?contextRectIn(f,b,contextRootRect(page)):null
}
function contextTemplateSlot(page,state){const at=contextState[page].indexOf(state);return at<0?0:at}
function contextPayloadCartRect(){
 const root=contextRootRect('Payload'),f=contextEscortFile,b=findBlock(tree(f),'EscortItemPanel'),bar=findBlock(tree(f),'LevelBar');
 if(!b)return root;const r=contextRectIn(f,b,root);if(bar){const track=contextRectIn(f,bar,root);r[0]=track[0]+track[2]*contextState.payloadProgress/100-r[2]/2}return r
}
function contextCPOrigin(){
 const root=contextRootRect('ControlPoints'),b=findBlock(tree(contextCPFile),'ControlPointIcon'),r=b?nativeMenuLocalRect(b,root):[0,0,33,33];
 // Map supplies actual count/spacing. A single centered point is the native template sample.
 return [root[0]+(root[2]-r[2])/2,root[1],r[2],r[3]]
}
function contextCPProgressOrigin(){
 const cp=contextCPOrigin(),b=findBlock(tree(contextCPProgressFile),'ControlPointProgressBar'),r=b?nativeMenuLocalRect(b,contextScreen()):[0,0,100,65];
 return [cp[0]+(cp[2]-r[2])/2,cp[1]-r[3],r[2],r[3]]
}

function contextTargetSample(){
 return contextState.target==='medic'?{targetName:'Medic',targetData:'UberCharge: 55%',targetHealth:150}:{targetName:'Scout',targetData:'',targetHealth:125}
}
function contextTargetWidths(b,value){
 if(!b||!value)return 0;const font=nativeMenuValue(b,'font'),size=fontHeight(font,14);
 ctx.save();ctx.font=canvasFont(font,size);const w=Math.ceil(ctx.measureText(value).width);ctx.restore();return w
}
function contextTargetLayout(){
 const source=tree(contextTargetFile),root=findBlock(tree(LAY),'CMainTargetID'),name=findBlock(source,'TargetNameLabel'),data=findBlock(source,'TargetDataLabel'),health=findBlock(source,'SpectatorGUIHealth'),sample=contextTargetSample();
 const rect=root?nativeMenuLocalRect(root,contextScreen()):contextScreen(),healthWidth=health?nativeMenuNum(nativeMenuValue(health,'wide','32'),rect[2]):0;
 // CTargetID::PerformLayout: 5+10 screen-unit margins, health width, maximum measured text width.
 // Sample intentionally has no live Steam avatar, building-move controls, or arena offset.
 const width=15+healthWidth+Math.max(contextTargetWidths(name,sample.targetName),contextTargetWidths(data,sample.targetData));
 rect[0]=(W-width)/2;rect[2]=width;
 return {source,rect,healthWidth,health,sample}
}
function contextTargetChildRect(b,layout=contextTargetLayout()){
 const rect=contextRectIn(contextTargetFile,b,layout.rect);
 if(b.name==='TargetNameLabel'||b.name==='TargetDataLabel')rect[0]=layout.rect[0]+8+layout.healthWidth;
 if(b.name==='TargetIDBG'){rect[2]=layout.rect[2];rect[3]=layout.rect[3]}
 return rect
}
function contextTargetHealthRect(layout=contextTargetLayout()){
 return layout.health?contextTargetChildRect(layout.health,layout):layout.rect
}
function drawContextTargetHealth(layout){
 if(!layout.health||!Object.hasOwn(db.files,contextTargetHealthFile))return;
 const parent=contextTargetHealthRect(layout),wrapper=childBlocks(tree(contextTargetHealthFile))[0],siblings=childBlocks(wrapper);
 // Health subpanel is created by the target runtime. Use normal-health authored decorations and native values only.
 ctx.save();ctx.beginPath();ctx.rect(...parent);ctx.clip();
 for(const b of [...siblings].sort((a,b)=>px(nativeMenuValue(a,'zpos'))-px(nativeMenuValue(b,'zpos')))){
  if(!contextControl(b)||!/health/i.test(b.name)||/bonus|buffed|building/i.test(b.name))continue;
  const r=nativeMenuPinnedRect(b,parent,siblings);
  if(b.name==='PlayerStatusHealthImage'&&contextVisible(b)&&nativeMenuValue(b,'image')===''){
   if(stockImage('hud/health_color'))sprite('hud/health_color',r);
  }else contextPaint(b,r,layout.sample)
 }
 ctx.restore()
}
function drawContextTarget(){
 if(!Object.hasOwn(db.files,contextTargetFile)||!findBlock(tree(LAY),'CMainTargetID'))return;
 const layout=contextTargetLayout(),wrapper=childBlocks(layout.source)[0];
 for(const b of [...childBlocks(wrapper)].sort((a,b)=>px(nativeMenuValue(a,'zpos'))-px(nativeMenuValue(b,'zpos')))){
  if(!contextControl(b)||/^(?:TargetIDBG_Spec_|MoveableSubPanel|AvatarImage|AmmoIcon|KillStreakIcon)/i.test(b.name))continue;
  if(b.name==='SpectatorGUIHealth'){drawContextTargetHealth(layout);continue}
  contextPaint(b,contextTargetChildRect(b,layout),layout.sample)
 }
}

function contextParentInfo(l){
 const meta=l[6]||{},page=meta.page||scene,screen=contextScreen(),f=l[1],b=info(l);
 if(l[3]==='contextRoot')return {parent:screen,rect:contextRootRect(page)};
 if(l[3]==='contextTargetRoot')return {parent:screen,rect:contextTargetLayout().rect};
 if(l[3]==='contextTarget'){const layout=contextTargetLayout();return {parent:layout.rect,rect:contextTargetChildRect(b,layout)}}
 if(l[3]==='contextTargetHealth'){const parent=contextTargetHealthRect();return contextRectIn(f,b,parent,true)}
 let parent=contextRootRect(page);
 if(l[3]==='contextTemplate'){const slot=contextTemplateSlot(page,meta.state);parent=contextSlotRect(page,meta.state,slot)||parent}
 if(l[3]==='contextItem'){
  const wrapper=contextDisplayTree(f),item=findBlock(wrapper,l[2]);parent=contextSlotRect(page,meta.state,meta.slot)||parent;
  return contextRectInWrapper(wrapper,item,parent,true)
 }
 if(page==='Payload'&&l[2]==='ObjectiveStatusEscort')return {parent:screen,rect:parent};
 if(page==='Payload'&&l[2]==='EscortItemPanel')return {parent,rect:contextPayloadCartRect()};
 if(page==='Payload'){
  const cart=findBlock(tree(f),'EscortItemPanel');if(cart&&findBlock(cart,l[2])===b&&b!==cart){
   parent=contextPayloadCartRect();return {parent,rect:nativeMenuLocalRect(b,parent)}
  }
 }
 if(page==='ControlPoints'){
  parent=l[3]==='contextCPProgress'?contextCPProgressOrigin():contextCPOrigin();
  if(['ControlPointIcon','ControlPointProgressBar'].includes(l[2]))return {parent:contextRootRect(page),rect:parent}
 }
 return contextRectIn(f,b,parent,true)
}
const contextGameParent=l=>contextParentInfo(l).parent;
const contextGamePos=l=>contextParentInfo(l).rect;
function contextGameFixed(l){
 if(!l?.[6]?.page)return false;
 return !!nativeMenuValue(info(l),'pin_to_sibling')||['contextTemplate','contextItem','contextCP','contextCPProgress','contextTargetRoot','contextTarget','contextTargetHealth'].includes(l[3])||l[6].page==='Payload'&&(l[2]==='EscortItemPanel'||findBlock(findBlock(tree(l[1]),'EscortItemPanel'),l[2])===info(l))
}
const contextGameRuntimeMove=contextGameFixed;
function contextVisible(b,force=false){return b&&(force||nativeMenuValue(b,'visible','1')!=='0')&&nativeMenuValue(b,'alpha','255')!=='0'}
function contextRectOnscreen(r){return r&&r[2]>0&&r[3]>0&&r[0]<W&&r[1]<H&&r[0]+r[2]>0&&r[1]+r[3]>0}
function contextSample(b,data={}){
 const label=nativeMenuValue(b,'labelText');
 if(label.toLowerCase()==='%targetname%')return data.targetName||'';
 if(label.toLowerCase()==='%targetdata%')return data.targetData||'';
 if(label.toLowerCase()==='%health%')return data.targetHealth==null?'':String(data.targetHealth);
 if(b.name==='ChargeLabel')return 'UberCharge: '+(data.charge??70)+'%';
 if(b.name==='IndividualChargesLabel')return 'Charges: '+Math.floor((data.charge??70)/25);
 if(b.name==='CapNumPlayers')return '2';
 if(b.name==='ProgressText')return 'CAPTURING';
 if(b.name==='CapCountdownLabel')return '8';
 if(label==='%metal%')return String(data.cost??100);
 if(label==='%recede%')return data.recede?'12':'';
 if(label==='%capturetime%')return '8';
 if(/^%.*%$/.test(label))return '';
 const fallback=data.name&&b.name==='ItemNameLabel'?data.name:b.name==='TitleLabel'||b.name==='TitleLabelDropshadow'?(data.destroy?'DESTROY':'BUILD'):'';
 return label?stockText(label,fallback):''
}
function contextIcon(b,r){
 const name=nativeMenuValue(b,'icon'),key=name&&val(findBlock(tree(iconFile),name),'file').toLowerCase();
 if(key&&stockImage(key)){hudIcon(name,r,css(nativeMenuValue(b,'iconColor'),null));return true}
 return false
}
function contextPaint(b,r,data={},force=false){
 if(!contextVisible(b,force)||!contextRectOnscreen(r))return;
 const control=nativeMenuValue(b,'ControlName').toLowerCase(),fill=nativeMenuValue(b,'fillcolor',nativeMenuValue(b,'bgcolor_override',nativeMenuValue(b,'bgcolor')));
 if(fill&&nativeMenuValue(b,'paintbackground','1')!=='0')box(...r,css(fill,'rgba(0,0,0,0)'));
 const border=nativeMenuValue(b,'border');if(border)drawBorder(border,r);
 const image=nativeMenuValue(b,'image'),icon=nativeMenuValue(b,'icon');
 if(image){const key=materialKey(image);if(stockImage(key))panelImage(b,r,team==='RED'?'red':'blue');else if(!icon){line(...r,'rgba(220,210,185,0.28)');if(r[2]>35&&r[3]>16)text('Native material',r[0]+r[2]/2,r[1]+r[3]/2,7,'#c7c4b8',r[2]-4)}}
 if(icon&&!contextIcon(b,r)&&image===''){line(...r,'rgba(220,210,185,0.28)');if(r[2]>35&&r[3]>16)text('Native icon',r[0]+r[2]/2,r[1]+r[3]/2,7,'#c7c4b8',r[2]-4)}
 if(control.includes('progressbar')&&data.progress!=null){
  const p=Math.max(0,Math.min(1,data.progress)),fg=css(nativeMenuValue(b,'fgcolor_override','ProgressBar.FgColor')),bg=css(nativeMenuValue(b,'bgcolor_override','ProgressBar.BgColor'));
  if(control.includes('circular')){
   const front=materialKey(nativeMenuValue(b,'fg_image')),back=materialKey(nativeMenuValue(b,'bg_image'));
   if(stockImage(back))sprite(back,r);if(stockImage(front)){
    const [x,y,w,h]=r,cx=x+w/2,cy=y+h/2;
    ctx.save();ctx.beginPath();ctx.moveTo(cx,cy);ctx.arc(cx,cy,Math.max(w,h),-Math.PI/2,-Math.PI/2+2*Math.PI*p);ctx.closePath();ctx.clip();sprite(front,r);ctx.restore()
   }else line(...r,'rgba(220,210,185,0.28)')
  }else{box(...r,bg);box(r[0],r[1],r[2]*p,r[3],fg)}
 }
 const label=contextSample(b,data);
 if(label&&control.includes('label'))hudLabel(b,label,r)
}
function contextDrawTree(wrapper,parent,data={},filter=()=>true){
 if(!wrapper)return;const siblings=childBlocks(wrapper),ordered=[...siblings].sort((a,b)=>px(nativeMenuValue(a,'zpos'))-px(nativeMenuValue(b,'zpos'))),cache=new Map();
 for(const b of ordered){if(!contextControl(b)||!filter(b))continue;const r=nativeMenuPinnedRect(b,parent,siblings,cache);if(!contextVisible(b))continue;contextPaint(b,r,data);contextDrawTree(b,r,data,filter)}
}
function drawContextBuild(page){
 const f=contextBuildMenuFile(page),root=contextRootRect(page),wrapper=childBlocks(tree(f))[0],dir=contextBuildDir(page);
 contextDrawTree(wrapper,root,{destroy:page==='EngineerDestroy'},b=>!/_item_\d+$/i.test(b.name));
 for(let i=0;i<4;i++){
  const state=contextState[page][i],r=contextSlotRect(page,state,i);if(!r)continue;
  const file=dir+contextBuildings[i]+'_'+state+'.res',base=dir+'base_'+state+'.res',data={slot:i,name:contextBuildingNames[i],cost:contextCosts[i],destroy:page==='EngineerDestroy'};
  const card=contextDisplayTree(file)||contextDisplayTree(base);contextDrawTree(card,r,data)
 }
}
function drawContextMedic(){
 const root=contextRootRect('Medic'),wrapper=childBlocks(tree(medicFile))[0],vacc=contextState.medic==='vaccinator',charge=contextState.charge;
 const siblings=childBlocks(wrapper);
 for(const b of [...siblings].sort((a,b)=>px(nativeMenuValue(a,'zpos'))-px(nativeMenuValue(b,'zpos')))){
  if(!contextControl(b))continue;
  const segment=b.name.match(/^ChargeMeter([1-4])$/),normal=b.name==='ChargeMeter'||b.name==='ChargeLabel',individual=b.name==='IndividualChargesLabel';
  if(vacc&&normal||!vacc&&(segment||individual||b.name==='ResistIcon'))continue;
  const r=nativeMenuPinnedRect(b,root,siblings),progress=segment?Math.max(0,Math.min(1,(charge-(+segment[1]-1)*25)/25)):b.name==='ChargeMeter'?charge/100:undefined;
  contextPaint(b,r,{charge,progress})
 }
}
function drawContextPayload(){
 const f=contextEscortFile,root=contextRootRect('Payload'),wrapper=childBlocks(tree(f))[0],cart=findBlock(tree(f),'EscortItemPanel');
 contextDrawTree(wrapper,root,{progress:contextState.payloadProgress/100},b=>!['ObjectiveStatusEscort','EscortItemPanel','SimpleControlPointTemplate'].includes(b.name));
 if(cart){const r=contextPayloadCartRect(),siblings=childBlocks(cart);for(const b of siblings){
  const show={Speed_Backwards:contextState.payloadMotion==='recede',CapPlayerImage:contextState.payloadMotion==='push',CapNumPlayers:contextState.payloadMotion==='push',Blocked:contextState.payloadMotion==='blocked',RecedeTime:contextState.payloadMotion==='recede'};
  if(Object.hasOwn(show,b.name)&&!show[b.name]||['EscortItemImageBottom','EscortItemImageAlert','EscortTeardrop'].includes(b.name))continue;
  contextPaint(b,nativeMenuPinnedRect(b,r,siblings),{recede:contextState.payloadMotion==='recede'},!!show[b.name])
 }}
}
function drawContextControlPoints(){
 const cp=contextCPOrigin(),wrapper=childBlocks(tree(contextCPFile))[0];
 if(stockImage('sprites/obj_icons/icon_obj_neutral'))sprite('sprites/obj_icons/icon_obj_neutral',cp);else line(...cp,'#bdb8a955'); // Neutral stock icon sample; map owns actual icons.
 contextDrawTree(wrapper,cp,{},b=>!['ControlPointIcon','CapPlayerImage','CapNumPlayers','CPTimerLabel','CPTimerBG','OverlayImage'].includes(b.name));
 if(contextState.cpCapture!=='idle'){
  for(const name of ['CapPlayerImage','CapNumPlayers']){const b=findBlock(wrapper,name);if(b)contextPaint(b,nativeMenuPinnedRect(b,cp,childBlocks(wrapper)),{},true)}
  const progress=contextCPProgressOrigin(),p=childBlocks(tree(contextCPProgressFile))[0],blocked=contextState.cpCapture==='blocked';
  contextDrawTree(p,progress,{progress:blocked?0:.62},b=>!['ControlPointProgressBar','TeardropSide'].includes(b.name)&&(blocked?b.name!=='ProgressBar':b.name!=='Blocked'))
 }
}
function drawContextGamePage(cleanView=false){
 drawContextGameBackdrop(scene);
 if(scene==='EngineerBuild'||scene==='EngineerDestroy')drawContextBuild(scene);
 else if(scene==='Medic'){drawContextMedic();drawContextTarget()}
 else if(scene==='Payload')drawContextPayload();
 else if(scene==='ControlPoints')drawContextControlPoints();
 if(cleanView)return;const rows=stockPages[scene]||[];
 rows.forEach((l,i)=>{
  if(!hasControl(l))return;const m=l[6]||{},active=tab===scene&&sel===i;
  if(l[3]==='contextSlot'&&contextState[scene]?.[m.slot]!==m.state&&!active)return;
  if(l[3]==='contextItem'&&contextState[scene]?.[m.slot]!==m.state)return;
  if(l[3]==='contextTemplate'&&!contextState[scene]?.includes(m.state)&&!active)return;
  let r=contextGamePos(l);const painted=l[3]==='contextItem'?findBlock(contextDisplayTree(l[1]),l[2]):info(l);if(contextRectOnscreen(r)&&(contextVisible(painted)||active||l[3]==='contextSlot'))hit(scene,i,...r,active)
 })
}
function inspectContextGame(l){
 const page=l[6]?.page||scene,rerender=()=>{render();autosave()};
 if(page==='EngineerBuild'||page==='EngineerDestroy'){
  detail.append(title('Building state sample'));
  for(let i=0;i<4;i++)detail.append(field(contextBuildingNames[i],select(contextStates[page].map(s=>[s,contextStateLabel(page,s)]),contextState[page][i],v=>{contextState[page][i]=v;rerender()})));
  if(l[3]==='contextItem'){
   const m=l[6];if(contextState[page][m.slot]!==m.state)detail.append(btn('Preview this building state',()=>{contextState[page][m.slot]=m.state;rerender()},'wide'));
   detail.append(hint('These fields are authored for this item/state only. Its displayed geometry includes inherited template fields; those are edited in the shared template rows.'))
  }
  detail.append(hint('Game-created menu slots load per-building state resources. Shared template edits affect inheriting items only; item-specific overrides take precedence. Metal costs are a stock sample, not your inventory.'))
 }else if(page==='Medic'){
  detail.append(title('Charge state sample'),field('Medigun',select([['normal','Standard'],['vaccinator','Vaccinator (four segments)']],contextState.medic,v=>{contextState.medic=v;rerender()})),field('Charge %',input(contextState.charge,v=>{contextState.charge=v;rerender()},'number',0,100)));
  detail.append(title('Target ID sample'),field('Target',select([['scout','Scout (125 HP)'],['medic','Medic (150 HP, 55% Uber)']],contextState.target,v=>{contextState.target=v;rerender()})));
  detail.append(hint('Preview only: TF2 supplies actual charge, resist type, glow and animation. The target panel is centered at runtime from the measured name/data and native health width; Y/height remain editable. No live avatar or target is simulated. Native charge and Target ID resources export normally.'))
 }else if(page==='Payload'){
  detail.append(title('Payload state sample'),field('Cart progress %',input(contextState.payloadProgress,v=>{contextState.payloadProgress=v;rerender()},'number',0,100)),field('Cart state',select([['push','2 players pushing'],['blocked','Blocked'],['recede','Rolling back']],contextState.payloadMotion,v=>{contextState.payloadMotion=v;rerender()})));
  detail.append(hint('TF2 repositions the cart along the LevelBar using real progress. The game supplies track layout and checkpoint locations; this preview models one straight track.'))
 }else detail.append(title('Control point sample'),field('Point state',select([['capture','Capturing'],['blocked','Blocked'],['idle','Idle']],contextState.cpCapture,v=>{contextState.cpCapture=v;rerender()})),hint('One centered native point template. TF2 maps supply actual icon textures, point count and layout. The stock neutral icon (or outline if unavailable) is a preview-only sample.'));
 if(contextGameFixed(l))detail.append(hint('This panel is pinned, shared, or repositioned by the game. Change the native source fields/anchor, not an independent canvas position.'));
}

// Native pre-spawn selection panels. Game networking/model state is never executed.
const contextJoinNames=['TeamPicker','ClassPicker'];
const contextJoinFiles={TeamPicker:'resource/ui/teammenu.res',ClassPicker:'resource/ui/classselection.res'};
const contextJoinClasses=['scout','soldier','pyro','demoman','heavyweapons','engineer','medic','sniper','spy','random'];
const contextJoinClassNames=['Scout','Soldier','Pyro','Demoman','Heavy','Engineer','Medic','Sniper','Spy','Random'];
const contextJoinTeamNames=['BLU','RED','Random','Spectate'];
let contextJoinState={team:'blue',classId:'soldier',teamState:'normal',mvm:false};
const contextJoinFields=/^(?:xpos|ypos|wide|tall|zpos|visible|enabled|alpha|pin_to_sibling|pin_corner_to_sibling|pin_to_sibling_corner|font|labeltext|textalignment|textinset[xy]|command|image|image_default|image_armed|image_selected|image_drawcolor|image_armedcolor|image_selectedcolor|scaleimage|fillcolor|drawcolor|draw_corner_width|draw_corner_height|paintbackground|paintbackgroundtype|paintborder|border(?:_[a-z]+)?|[a-z0-9_]*(?:fgcolor|bgcolor)(?:_override)?)$/i;
const contextJoinKeys=b=>[...new Set((b?.entries||[]).filter(e=>e.type==='pair'&&contextJoinFields.test(e.key)&&!/\$_disabled_|LINUX|OSX|PS3|X360/i.test(e.condition||'')).map(e=>e.key))];
function contextJoinWrapper(page){const f=contextJoinFiles[page];return f&&db.files[f]?childBlocks(tree(f))[0]:null}
function contextJoinRows(page){
 const f=contextJoinFiles[page],wrapper=contextJoinWrapper(page);if(!wrapper)return [];
 const rows=[],seen=new Set();for(const b of childBlocks(wrapper)){
  const ctrl=nativeMenuValue(b,'ControlName');if(!ctrl||nativeMenuValue(b,'wide')===''||nativeMenuValue(b,'tall')===''||seen.has(b.name.toLowerCase()))continue;
  seen.add(b.name.toLowerCase());const model=/modelpanel/i.test(ctrl),classIndex=contextJoinClasses.indexOf(b.name.toLowerCase()),teamIndex=b.name.match(/^teambutton([0-3])$/i),name=page==='ClassPicker'&&classIndex>=0?contextJoinClassNames[classIndex]+' class button':teamIndex?contextJoinTeamNames[+teamIndex[1]]+' team button':b.name;
  rows.push([name,f,b.name,model?'joinModel':'joinNative','',contextJoinKeys(b),{page}])
 }return rows
}
function contextJoinPages(){return Object.fromEntries(contextJoinNames.map(page=>[page,contextJoinRows(page)]))}
function contextJoinPage(l){return l?.[6]?.page||contextJoinNames.find(page=>contextJoinFiles[page]===l?.[1])||scene}
function contextJoinNode(l){return scoreDirect(contextJoinWrapper(contextJoinPage(l)),l[2])}
function contextJoinViewport(page){const w=contextJoinWrapper(page),frame=scoreDirect(w,page==='ClassPicker'?'class':'team');return frame?nativeMenuLocalRect(frame,[0,0,W,H]):[0,0,W,H]}
function contextJoinParent(l){return /^(?:class|team)$/i.test(l[2])?[0,0,W,H]:contextJoinViewport(contextJoinPage(l))}
function contextJoinPos(l){const b=contextJoinNode(l),p=contextJoinParent(l);return b?nativeMenuPinnedRect(b,p,childBlocks(contextJoinWrapper(contextJoinPage(l)))):[0,0,0,0]}
function contextJoinFixed(l){return !!l&&(/^class$|^team$/i.test(l[2])||!!nativeMenuValue(contextJoinNode(l),'pin_to_sibling'))}
function contextJoinVisible(b,page){
 if(!b||nativeMenuValue(b,'visible','1')==='0')return false;
 const id=b.name;
 if(b.condition&&!/^\[\$(?:WIN32|WINDOWS)\]$/i.test(b.condition)&&!/^\[!\$(?:POSIX|LINUX|OSX|X360|PS3)\]$/i.test(b.condition))return false;
 if(/^(?:SysMenu|MapInfo|mapname|StartExplanation|ClassHighlightPanel)$/i.test(id))return false;
 if(page==='TeamPicker'&&/^(?:TeamsFull|Highlander)/i.test(id))return false;
 if(page==='ClassPicker'&&/^MvMUpgradeImage/i.test(id)&&!contextJoinState.mvm)return false;
 return true
}
function contextJoinSample(b,page){
 const id=b.name.toLowerCase(),s=nativeMenuValue(b,'labelText');
 if(page==='TeamPicker'){if(/^bluecount$|^bh_bluecountshadow$/.test(id))return '6';if(/^redcount$|^bh_redcountshadow$/.test(id))return '5'}
 if(page==='ClassPicker'&&/^num(?:scout|soldier|pyro|demoman|heavy|engineer|medic|sniper|spy)$/.test(id))return id==='numsoldier'?'2':'1';
 return stockText(s,'').replace(/&&|&(?=[A-Za-z0-9])/g,m=>m==='&&'?'&':'')
}
function contextJoinPaintClass(b,r){
 const im=scoreDirect(b,'SubImage'),selected=b.name.toLowerCase()===contextJoinState.classId;
 if(nativeMenuValue(b,'paintbackground')!=='0')box(...r,css(nativeMenuValue(b,'defaultBgColor_override','Button.BgColor')));
 if(nativeMenuValue(b,'paintborder')!=='0')drawBorder(nativeMenuValue(b,'border_default'),r);
 if(im&&nativeMenuValue(im,'visible','1')!=='0'){
  const ir=nativeMenuLocalRect(im,r),src=nativeMenuValue(b,selected?'image_armed':'image_default',nativeMenuValue(im,'image')),base=materialKey(src),standard=/^vgui\/class_sel_sm_(.+)_inactive$/i.exec(base);let key=base;
  // Only game-standard class icons have a verified team variant; custom material assignments win.
  if(standard&&selected){const candidate='vgui/class_sel_sm_'+standard[1]+'_'+(contextJoinState.team==='blue'?'blu':'red');if(stockImage(candidate))key=candidate}
  const tint=css(nativeMenuValue(b,selected?'image_selectedcolor':'image_drawcolor'),null);
  if(key&&stockImage(key))sprite(key,ir,tint);else panelImage(im,ir,'',tint)
 }
 const caption=contextJoinSample(b,'ClassPicker');if(caption)hudLabel(b,caption,r,css('TanLight'),'defaultFgColor_override')
}
function contextJoinPaintModel(b,r,page){
 // Actual 3D meshes, animations, door interaction and equipped cosmetics belong to the game.
 if(page!=='ClassPicker'||b.name!=='TFPlayerModel')return;
 const cls=contextJoinState.classId==='random'?'soldier':contextJoinState.classId,alias=({heavyweapons:'heavy',demoman:'demo'})[cls]||cls;
 const side=contextJoinState.team==='blue'?'blue':'red';
 const candidates=['vgui/class_portraits/'+(alias==='demo'?'demoman':alias)+(side==='blue'?'_blue_alpha':'_alpha'),'hud/class_'+(alias==='engineer'?'engi':alias)+side];
 const image=candidates.find(k=>stockImage(k));if(!image)return;
 const a=stockImage(image),h=r[3]*.76,w=Math.min(r[2]*.8,h*a.width/a.height);sprite(image,[r[0]+(r[2]-w)/2,r[1]+(r[3]-h)/2,w,h]);
}
function drawContextJoinPage(cleanView=false){
 const page=scene,wrapper=contextJoinWrapper(page);if(!wrapper)return;box(0,0,W,H,'#302b27');
 const rows=stockPages[page]||contextJoinRows(page),ordered=rows.map((l,i)=>({l,i,b:contextJoinNode(l)})).filter(x=>x.b).sort((a,b)=>px(nativeMenuValue(a.b,'zpos'))-px(nativeMenuValue(b.b,'zpos')));
 const customTeam=page==='TeamPicker'&&!!scoreDirect(wrapper,'bh_TeamBlue');
 for(const {l,i,b} of ordered){const r=contextJoinPos(l),active=tab===page&&sel===i;if(!contextJoinVisible(b,page)||!nativeMenuImportedRectVisible(r)){if(!cleanView&&active&&nativeMenuImportedRectVisible(r))hit(page,i,...r,true);continue}
  const id=b.name.toLowerCase(),ctrl=nativeMenuValue(b,'ControlName').toLowerCase();
  if(l[3]==='joinModel')contextJoinPaintModel(b,r,page);
  else if(page==='ClassPicker'&&contextJoinClasses.includes(id))contextJoinPaintClass(b,r);
  else if(page==='TeamPicker'&&/^teambutton[0-3]$/.test(id)){
   if(!customTeam){const n=+id.at(-1),colors=['#546f86','#994c44','#69615b','#6b6460'];box(...r,colors[n]);line(...r,'#b2a794');const [x,y,w,h]=r;text(contextJoinTeamNames[n],x+w/2,y+h*.6,14,'#ebe2cc',w,'center')}
   const caption=contextJoinSample(b,page);if(caption)hudLabel(b,caption,r,css('TanLight'),'defaultFgColor_override')
  }else if(ctrl.includes('label'))hudLabel(b,contextJoinSample(b,page),r);
  else {const fill=nativeMenuValue(b,'fillcolor');if(fill)box(...r,css(fill,'rgba(0,0,0,0)'));nativeMenuNode(b,r,contextJoinSample(b,page))}
  if(!cleanView)hit(page,i,...r,active)
 }
 // Conditions are game-owned; the stock doors are deliberately represented by simple labeled regions.
 if(page==='TeamPicker'&&contextJoinState.teamState!=='normal')for(const id of contextJoinState.teamState==='full'?['TeamsFullLabelShadow','TeamsFullLabel','TeamsFullArrow']:['HighlanderLabelShadow','HighlanderLabel']){
  const b=scoreDirect(wrapper,id);if(!b)continue;const l=rows.find(v=>v[2]===b.name);if(!l)continue;const r=contextJoinPos(l);if(nativeMenuImportedRectVisible(r))nativeMenuNode(b,r,contextJoinSample(b,page),true)
 }
}
function inspectContextJoin(l){
 const page=contextJoinPage(l),b=contextJoinNode(l),refresh=()=>{render();autosave()};if(!b)return;
 if(l[3]==='joinModel')right.append(hint('Native model panel bounds are editable. The editor cannot render a live 3D model/door or equipped cosmetics; the class player model uses a stock icon sample only.'));
 const im=scoreDirect(b,'SubImage');if(im){const keys=contextJoinKeys(im);if(keys.length)right.append(title('Native nested image'),props(l[1],im,keys));right.append(hint('Image fields point to the selected local material, not a copied screenshot. Class selection/hover art may be changed by TF2 at runtime.'))}
 if(contextJoinFixed(l))right.append(hint('This panel is pinned or full-screen. Edit native source offsets/anchor instead of independent canvas drag.'));
 if(nativeMenuValue(b,'command'))right.append(hint('Native action: '+nativeMenuValue(b,'command')+'. The editor never executes game commands.'));
 if(page==='ClassPicker')detail.append(title('Class selection sample'),field('Team',select([['blue','BLU'],['red','RED']],contextJoinState.team,v=>{contextJoinState.team=v;refresh()})),field('Selected class',select(contextJoinClasses.map((id,i)=>[id,contextJoinClassNames[i]]),contextJoinState.classId,v=>{contextJoinState.classId=v;refresh()})),field('Mode',select([['normal','Normal'],['mvm','MvM']],contextJoinState.mvm?'mvm':'normal',v=>{contextJoinState.mvm=v==='mvm';refresh()})),hint('Actual team membership, class counts, upgraded classes, tips and 3D model animations are game-owned. Preview is a synthetic selection.'));
 else detail.append(title('Team selection sample'),field('Team condition',select([['normal','Normal'],['full','Teams full'],['highlander','Highlander']],contextJoinState.teamState,v=>{contextJoinState.teamState=v;refresh()})),hint('Stock 3D doors and animated characters require the game engine; preview uses labeled team regions. Imported 2D team art is drawn from actual native resources. Counts and availability are sample values.'));
}

// Semantic native Crafting page. Recipe counts/art are representative stock schema samples, never a live inventory or craft operation.
const contextCraftingFile='resource/ui/craftingpanel.res';
const contextCraftingGridKeys=['item_crafting_offcenter_x','item_ypos','output_item_ypos','item_backpack_xdelta','item_backpack_ydelta'];
const contextCraftingFilterKeys=['filter_xoffset','filter_ypos','filter_xdelta'];
const contextCraftingCategoryNames=['Crafting Items','Common Items','Rare Items','Special'];
const contextCraftingFilterArt=['crafticon_crafting_items','crafticon_common_items','crafticon_rare_items','crafticon_special_blueprints'];
// IDs, names, descriptions and quantities checked against the installed items_game recipe definitions. These are sample-only.
const contextCraftingRecipeSamples=[
 [[3,'Smelt class weapons','Requires: 2 weapons used by the same class',2,1,'scrap_metal','Scrap Metal'],[4,'Combine Scrap Metal','Requires: 3 Scrap Metal',3,1,'reclaimed_metal','Reclaimed Metal'],[5,'Combine Reclaimed Metal','Requires: 3 Reclaimed Metal',3,1,'refined_metal','Refined Metal'],[7,'Fabricate Class Token','Requires: 3 weapons used by the same class',3,1,'','Class Token'],[8,'Fabricate Slot Token','Requires: 3 weapons equipped in the same loadout slot',3,1,'','Slot Token'],[13,'Rebuild Class Token','Requires: 1 weapon, 1 Class Token',2,1,'','Class Token'],[14,'Rebuild Slot Token','Requires: 1 weapon, 1 Slot Token',2,1,'','Slot Token'],[15,'Smelt Tokens','Requires: 3 Tokens',3,1,'reclaimed_metal','Reclaimed Metal'],[22,'Smelt Reclaimed Metal','Requires: 1 Reclaimed Metal',1,3,'scrap_metal','Scrap Metal'],[23,'Smelt Refined Metal','Requires: 1 Refined Metal',1,3,'reclaimed_metal','Reclaimed Metal']],
 [[29,'Fabricate Shortstop','Requires: Reclaimed Metal, Force-a-Nature',2,1,'shortstop','Shortstop'],[48,'Fabricate Loch-n-Load','Requires: Reclaimed Metal, Scottish Resistance',2,1,'lochnload','Loch-n-Load'],[66,'Fabricate Soda Popper','Requires: Reclaimed Metal, Bonk! Atomic Punch, Force-a-Nature',3,1,'soda_popper','Soda Popper'],[70,'Fabricate Tomislav','Requires: 2 Reclaimed Metal, Brass Beast',3,1,'tomislav','Tomislav']],
 [[6,'Fabricate headgear','Requires: 3 Refined Metal',3,1,'','Piece of headwear'],[9,'Rebuild headgear','Requires: 2 pieces of headwear',2,1,'','Piece of headwear'],[10,'Fabricate class headgear','Requires: 4 Refined Metal, 1 Class Token',5,1,'','Class specific headwear'],[16,'Fabricate Bonk Helm',"Requires: 2 Bonk! Atomic Punch, Batter's Helmet",3,1,'','Bonk Helm']],
 [[42,'Fabricate Saxton Hale Halloween Mask','Requires: 9 costume masks',9,1,'','Saxton Hale Halloween Mask'],[43,"Fabricate Horseless Headless Horsemann's Headtaker","Requires: Scotsman's Skullcutter, Refined Metal, Haunted Metal Scrap",3,1,'',"Horseless Headless Horsemann's Headtaker"],[44,'Fabricate Haunted Headgear','Requires: 4 Refined Metal, Haunted Metal Scrap',5,1,'','Haunted Headgear'],[116,'Fabricate Power Up Canteen','Requires: 4 Scrap Metal',4,1,'','Power Up Canteen'],[-1,'Custom Blueprint','Craft any set of items you like, and the game attempts to match a blueprint.',12,0,'','']]
];
let contextCraftingCategory=0,contextCraftingRecipeIndex=0;
const contextCraftingSample=()=>contextCraftingRecipeSamples[contextCraftingCategory]?.[contextCraftingRecipeIndex]||contextCraftingRecipeSamples[0][0];
const contextCraftingWrapper=()=>childBlocks(tree(contextCraftingFile))[0];
const contextCraftingRoot=()=>scoreDirect(contextCraftingWrapper(),'crafting_panel');
const contextCraftingSelected=()=>scoreDirect(contextCraftingWrapper(),'selectedrecipecontainer');
const contextCraftingScroller=()=>scoreDirect(contextCraftingWrapper(),'recipecontainerscroller');
const contextCraftingContainer=()=>scoreDirect(contextCraftingWrapper(),'recipecontainer');
const contextCraftingCards=()=>scoreDirect(contextCraftingRoot(),'modelpanels_kv');
const contextCraftingRecipes=()=>scoreDirect(contextCraftingRoot(),'recipebuttons_kv');
const contextCraftingFilters=()=>scoreDirect(contextCraftingRoot(),'recipefilterbuttons_kv');
const contextCraftingKeys=(b,keys)=>keys.filter(k=>pcs(b,k).length);
function contextCraftingRows(){
 if(!db.files[contextCraftingFile]||!contextCraftingRoot())return [];
 const rows=[],ids=new Set(),add=(label,b,kind,sample,keys)=>{
  if(!b)return;rows.push([label,contextCraftingFile,b.name,kind,sample,contextCraftingKeys(b,keys)])
 };
 const root=contextCraftingRoot(),selected=contextCraftingSelected(),scroller=contextCraftingScroller(),container=contextCraftingContainer();
 add('Crafting background',root,'craftingRoot','',[...layoutKeys,'bgcolor_override','infocus_bgcolor_override','outoffocus_bgcolor_override','paintbackground','paintborder','border']);
 rows.push(...sharedChrome(),...characterTabRows(),loadoutFooter,...characterExtraRows(),...dashboardRows());
 add('Shared item slot geometry',root,'craftingGrid','',contextCraftingGridKeys);
 add('Shared item card style',contextCraftingCards(),'craftingCards','',['wide','tall','model_xpos','model_ypos','model_wide','model_tall','model_center_x','text_ypos','text_center','noitem_textcolor','bgcolor_override','paintbackground','paintborder','name_only','model_only']);
 add('Category filter layout',root,'craftingFilterLayout','',contextCraftingFilterKeys);
 add('Shared category button template',contextCraftingFilters(),'craftingFilterStyle','',['wide','tall','font','visible','enabled','drawcolor','activeimage','inactiveimage','scaleImage','paintbackground','paintborder','bgcolor_override']);
 add('Shared blueprint button template',contextCraftingRecipes(),'craftingRecipeStyle','',['xpos','wide','tall','font','visible','textAlignment','textinsetx','defaultFgColor_override','defaultBgColor_override','armedFgColor_override','armedBgColor_override','depressedFgColor_override','depressedBgColor_override','paintbackground','paintborder','border_default','border_armed']);
 const props=[...new Set([...layoutKeys,'visible','enabled','zpos','pin_to_sibling','pin_corner_to_sibling','pin_to_sibling_corner','font','labelText','textAlignment','textinsetx','textinsety','fgcolor','fgcolor_override','bgcolor_override','defaultFgColor_override','defaultBgColor_override','armedFgColor_override','armedBgColor_override','depressedFgColor_override','depressedBgColor_override','border','border_default','border_armed','paintbackground','paintborder','image','drawcolor','wrap'])];
 add('Blueprint list viewport',scroller,'craftingNative','',[...props,'autohide_buttons']);
 // Runtime sets container tall to selected recipe count; position is scroller-local.
 add('Blueprint list container',container,'craftingListContainer','',['xpos','ypos','wide','bgcolor_override','paintbackground','paintborder','border']);
 add('Selected blueprint panel',selected,'craftingNative','',props);
 const names={ClassLabel:'Crafting title',RecipeTitle:'Selected recipe title',RecipeInputStringLabel:'Recipe requirements',InputLabel:'Input heading',OutputLabel:'Output heading',CraftButton:'Craft button (preview)',FreeAccountLabel:'Premium restriction (conditional)',UpgradeButton:'Upgrade button (conditional)',ShowExplanationsButton:'Help button'};
 const sample={ClassLabel:'Select a blueprint to use',InputLabel:'Will consume:',OutputLabel:'Will Create:',CraftButton:'Craft!',FreeAccountLabel:'Premium account required',UpgradeButton:'Upgrade',ShowExplanationsButton:'?'};
 for(const b of [...scoreChildren(contextCraftingWrapper()),...scoreChildren(selected)]){
  if([root,selected,scroller,container].includes(b)||!val(b,'ControlName')||!val(b,'wide')||!val(b,'tall')||/itemmodelpanel/i.test(val(b,'ControlName'))||b.name==='TooltipPanel'||ids.has(b.name.toLowerCase()))continue;
  ids.add(b.name.toLowerCase());add(names[b.name]||b.name,b,'craftingNative',sample[b.name]||'',props)
 }
 return rows.filter(l=>hasControl(l)).filter((l,i,a)=>a.findIndex(v=>v[1]===l[1]&&v[2]===l[2]&&v[3]===l[3])===i)
}
function contextCraftingNode(l){
 if(l[1]!==contextCraftingFile)return info(l);
 if(['craftingRoot','craftingGrid','craftingFilterLayout'].includes(l[3]))return contextCraftingRoot();
 if(l[3]==='craftingCards')return contextCraftingCards();
 if(l[3]==='craftingRecipeStyle')return contextCraftingRecipes();
 if(l[3]==='craftingFilterStyle')return contextCraftingFilters();
 return scoreDirect(contextCraftingWrapper(),l[2])||scoreDirect(contextCraftingSelected(),l[2])||scoreFind(contextCraftingWrapper(),l[2])
}
function contextCraftingViewport(){
 const page=equipmentPageRect(characterFrame()),root=contextCraftingRoot();
 if(!root)return page;
 const p=nativeMenuLocalRect(root,page);if(!val(root,'wide'))p[2]=page[2];if(!val(root,'tall'))p[3]=page[3];return p
}
function contextCraftingSelectedRect(){
 const root=contextCraftingSelected(),p=contextCraftingViewport();
 return root?nativeMenuPinnedRect(root,p,scoreChildren(contextCraftingWrapper())):p
}
function contextCraftingScrollerRect(){
 const root=contextCraftingScroller(),p=contextCraftingViewport();
 return root?nativeMenuPinnedRect(root,p,scoreChildren(contextCraftingWrapper())):p
}
function contextCraftingParent(l){
 const frame=characterFrame();
 if(dashboardLayer(l))return characterNavParent(l);
 if(l[1]===characterFile)return l[2]==='HeaderLine'?characterSheetRect(frame):frame;
 if(l[3]==='craftingRoot')return equipmentPageRect(frame);
 if(l[3]==='craftingRecipeStyle'||l[3]==='craftingListContainer')return contextCraftingScrollerRect();
 if(['craftingCards','craftingGrid'].includes(l[3])||scoreChildren(contextCraftingSelected()).includes(contextCraftingNode(l)))return contextCraftingSelectedRect();
 return contextCraftingViewport()
}
function contextCraftingItemRects(inputCount=contextCraftingSample()[3],outputCount=contextCraftingSample()[4]){
 const root=contextCraftingRoot(),style=contextCraftingCards(),[x,y,pw,ph]=contextCraftingSelectedRect();
 if(!root||!style)return {inputs:[],outputs:[]};
 const w=Math.max(0,nativeMenuNum(val(style,'wide'),pw)),h=Math.max(0,nativeMenuNum(val(style,'tall'),ph));
 if(!(w>0&&h>0))return {inputs:[],outputs:[]};
 const x0=x+px(val(root,'item_crafting_offcenter_x')),sx=w+px(val(root,'item_backpack_xdelta')),sy=h+px(val(root,'item_backpack_ydelta'));
 const make=(count,y0,max)=>Array.from({length:Math.max(0,Math.min(max,count))},(_,i)=>[x0+i%4*sx,y+y0+Math.floor(i/4)*sy,w,h]);
 return {inputs:make(inputCount,px(val(root,'item_ypos')),12),outputs:make(outputCount,px(val(root,'output_item_ypos')),4)}
}
function contextCraftingRecipeRects(){
 const template=contextCraftingRecipes(),scroller=contextCraftingScrollerRect(),block=contextCraftingContainer();
 if(!template||!block)return [];
 // C++ positions generated blueprint buttons at template X, row*(height+2), in the scroller's child container.
 const parent=nativeMenuLocalRect(block,scroller),[x,y,pw,ph]=parent,w=nativeMenuNum(val(template,'wide'),pw),h=nativeMenuNum(val(template,'tall'),ph);
 if(!(w>0&&h>0))return [];
 const x0=x+nativeMenuNum(val(template,'xpos'),pw,w),count=contextCraftingRecipeSamples[contextCraftingCategory].length;
 return Array.from({length:count},(_,i)=>[x0,y+i*(h+2),w,h])
}
function contextCraftingFilterRects(){
 const root=contextCraftingRoot(),style=contextCraftingFilters(),[x,y,pw,ph]=contextCraftingViewport();
 if(!root||!style)return [];
 const w=nativeMenuNum(val(style,'wide'),pw),h=nativeMenuNum(val(style,'tall'),ph);if(!(w>0&&h>0))return [];
 const x0=x+pw/2+px(val(root,'filter_xoffset')),y0=y+px(val(root,'filter_ypos')),step=w+px(val(root,'filter_xdelta'));
 return Array.from({length:4},(_,i)=>[x0+i*step,y0,w,h])
}
function contextCraftingUnion(rects){return contextBackpackUnion(rects)}
function contextCraftingPos(l){
 if(dashboardLayer(l)||l[1]===characterFile)return characterLayerRect(l,contextCraftingParent(l));
 if(l[3]==='craftingRoot')return contextCraftingViewport();
 if(['craftingGrid','craftingCards'].includes(l[3])){const {inputs,outputs}=contextCraftingItemRects();return contextCraftingUnion([...inputs,...outputs])}
 if(['craftingFilterLayout','craftingFilterStyle'].includes(l[3]))return contextCraftingUnion(contextCraftingFilterRects());
 if(l[3]==='craftingRecipeStyle')return contextCraftingUnion(contextCraftingRecipeRects());
 const b=contextCraftingNode(l),p=contextCraftingParent(l);
 const siblings=scoreChildren(contextCraftingSelected()).includes(b)?scoreChildren(contextCraftingSelected()):scoreChildren(contextCraftingWrapper());
 return b?nativeMenuPinnedRect(b,p,siblings):[0,0,0,0]
}
function contextCraftingFixed(l){
 if(!l)return false;if(dashboardLayer(l)||l[1]===characterFile)return characterPinnedLayer(l)||['sheet','tabStyle'].includes(l[3]);
 if(l[1]!==contextCraftingFile)return false;
 return l[3]!=='craftingNative'||!!nativeMenuValue(contextCraftingNode(l),'pin_to_sibling')
}
function contextCraftingHit(l,i,r,cleanView){
 if(cleanView||!r||!nativeMenuImportedRectVisible(r))return;
 const [x,y,w,h]=r,top=Math.max(0,y),left=Math.max(0,x);
 if(Math.min(W,x+w)>left&&Math.min(H,y+h)>top)hit('Crafting',i,left,top,Math.min(W,x+w)-left,Math.min(H,y+h)-top,tab==='Crafting'&&sel===i)
}
function paintContextCraftingFilters(){
 const style=contextCraftingFilters();if(!style)return;
 for(const [i,r] of contextCraftingFilterRects().entries()){
  const [x,y,w,h]=r,active=i===contextCraftingCategory,base='vgui/'+contextCraftingFilterArt[i],key=active&&art[base+'_over']?base+'_over':base;
  if(art[key])sprite(key,r);
  else{
   // Native stock image missing from this pack, so state is explicitly schematic rather than invented art.
   const bg=val(style,'bgcolor_override');if(bg)box(...r,css(bg));line(...r,css(active?'TFOrange':'TanLight'));
   const labels=['Crafting','Common','Rare','Special'];text(labels[i],x+w/2,y+h/2,7,css(active?'TFOrange':'TanLight'),w-2,'center','MenuKeys')
  }
 }
}
function paintContextCraftingRecipes(){
 const style=contextCraftingRecipes();if(!style)return;const clip=contextCraftingScrollerRect();
 ctx.save();ctx.beginPath();ctx.rect(...clip);ctx.clip();
 for(const [i,r] of contextCraftingRecipeRects().entries()){
  const [x,y,w,h]=r,active=i===contextCraftingRecipeIndex;
  const bg=val(style,active?'depressedBgColor_override':'defaultBgColor_override'),fg=val(style,active?'depressedFgColor_override':'defaultFgColor_override','TanLight');
  if(bg&&val(style,'paintbackground','1')!=='0')box(...r,css(bg));
  if(val(style,'paintborder','1')!=='0')drawBorder(val(style,'border_default'),r);
  const font=val(style,'font'),size=fontHeight(font,10),align=val(style,'textAlignment').toLowerCase().includes('west')?'left':'center',inset=px(val(style,'textinsetx'));
  text(contextCraftingRecipeSamples[contextCraftingCategory][i][1],align==='left'?x+inset:x+w/2,y+h/2,size,css(fg),w-2*inset,align,font)
 }
 ctx.restore()
}
function paintContextCraftingItems(){
 const style=contextCraftingCards(),sample=contextCraftingSample(),{inputs,outputs}=contextCraftingItemRects();if(!style)return;
 function draw(r,key,label){
  const [x,y,w,h]=r,bg=val(style,'bgcolor_override');
  if(bg&&val(style,'paintbackground','1')!=='0')box(...r,css(bg));
  if(val(style,'paintborder','1')!=='0')drawBorder('EconItemBorder',r);
  if(key&&art[key]){
   // Crafting often omits model_wide; fit the actual stock inventory image into the authored model area.
   const modelW=px(val(style,'model_wide'))||Math.max(0,w-4),modelH=px(val(style,'model_tall'))||Math.max(0,h-4);
   const oy=px(val(style,'model_ypos')),ox=val(style,'model_xpos')!==''?px(val(style,'model_xpos')):(w-modelW)/2;
   sprite(key,[x+ox,y+oy,modelW,modelH])
  }else if(label){const font=inventoryCaptionFont(style),size=fontHeight(font,9);text(label,x+w/2,y+h/2,size,css(val(style,'noitem_textcolor','TanLight')),w-4,'center',font)}
 }
 // Empty input slots: they are editable style samples, not selected actual items.
 for(const r of inputs)draw(r,'','Select item');
 for(const r of outputs)draw(r,sample[5],sample[6])
}
function paintContextCraftingNative(l,b,r){
 const sample=contextCraftingSample(),id=l[2];
 if(!visibleControl(b)||!nativeMenuImportedRectVisible(r)||['FreeAccountLabel','UpgradeButton'].includes(id)||id==='OutputLabel'&&!sample[4])return false;
 if(id==='RecipeTitle')hudLabel(b,sample[1],r);
 else if(id==='RecipeInputStringLabel')hudLabel(b,sample[2],r);
 else if(id==='InputLabel'||id==='OutputLabel'||id==='ClassLabel')hudLabel(b,stockText(val(b,'labelText',l[4]),l[4]),r);
 else if(id==='CraftButton')nativeMenuButton(b,r,l[4]); // button is rendered only; no command is ever issued.
 else nativeMenuNode(b,r,l[4]);
 return true
}
function drawContextCraftingPage(cleanView){
 const rows=stockPages.Crafting||contextCraftingRows(),root=contextCraftingRoot(),frame=characterFrame(),page=equipmentPageRect(frame);if(!root)return;
 const frameBlock=scoreFind(tree(characterFile),'character_info');if(val(frameBlock,'bgcolor_override'))box(...frame,css(val(frameBlock,'bgcolor_override')));
 const rootRect=contextCraftingViewport();if(val(root,'bgcolor_override')&&val(root,'paintbackground','1')!=='0')box(...rootRect,css(val(root,'bgcolor_override')));
 const sorted=rows.map((l,i)=>({l,i})),base=sorted.find(({l})=>l[3]==='craftingRoot');if(base)contextCraftingHit(base.l,base.i,rootRect,cleanView);
 for(const {l,i} of sorted.filter(({l})=>l[1]===characterFile&&!['sheet','tabStyle'].includes(l[3]))){
  const b=info(l);if(!visibleControl(b))continue;let r=contextCraftingPos(l);
  if(/backgroundheader/i.test(l[2])){
   ctx.save();ctx.beginPath();ctx.rect(frame[0],frame[1],frame[2],Math.max(0,page[1]-frame[1]));ctx.clip();paintCharacterPanel(b,r);ctx.restore();
   const end=Math.min(r[1]+r[3],page[1]);r=[r[0],Math.max(r[1],frame[1]),r[2],Math.max(0,end-Math.max(r[1],frame[1]))]
  }else if(l[3]==='button')nativeMenuButton(b,r,l[4]);else if(l[3]==='label')hudLabel(b,stockText(val(b,'labelText',l[4]),l[4]),r);else paintCharacterPanel(b,r);
  contextCraftingHit(l,i,r,cleanView)
 }
 const tabs=paintCharacterTabs(frame),sheet=sorted.find(({l})=>l[3]==='sheet');if(sheet)contextCraftingHit(sheet.l,sheet.i,contextCraftingUnion(tabs.map(t=>t.rect)),cleanView);
 // Native panel containers must be painted below the generated recipe buttons/cards and their editable labels.
 const containers=['recipecontainerscroller','recipecontainer','selectedrecipecontainer'];
 for(const {l,i} of sorted.filter(({l})=>l[1]===contextCraftingFile&&containers.includes(l[2]))){
  const b=contextCraftingNode(l),r=contextCraftingPos(l);if(!visibleControl(b))continue;paintCharacterPanel(b,r);contextCraftingHit(l,i,r,cleanView)
 }
 paintContextCraftingFilters();paintContextCraftingRecipes();paintContextCraftingItems();
 for(const {l,i} of sorted.filter(({l})=>['craftingFilterLayout','craftingFilterStyle','craftingRecipeStyle','craftingGrid','craftingCards'].includes(l[3])))contextCraftingHit(l,i,contextCraftingPos(l),cleanView);
 for(const {l,i} of sorted.filter(({l})=>l[3]==='craftingNative'&&!containers.includes(l[2])).sort((a,b)=>px(val(contextCraftingNode(a.l),'zpos'))-px(val(contextCraftingNode(b.l),'zpos')))){
  const b=contextCraftingNode(l),r=contextCraftingPos(l);if(paintContextCraftingNative(l,b,r))contextCraftingHit(l,i,r,cleanView)
 }
 drawCharacterNavigation(cleanView)
}
function inspectContextCrafting(l){
 const b=contextCraftingNode(l),kind=l[3];
 if(l[1]===contextCraftingFile){
  right.append(hint('Native Crafting layout; selected blueprint, required ingredients, outputs and premium/craft state are runtime-owned. Preview is a representative stock recipe sample only.'));
  if(['craftingGrid','craftingCards'].includes(kind))right.append(hint('The client creates 12 inputs (4 columns × 3 rows) and 4 output slots (4 × 1), then shows only those required by the chosen blueprint. Edit shared spacing/card properties, not invented independent cells.'));
  if(kind==='craftingCards'){
   const model=scoreFind(b,'itemmodelpanel'),keys=contextCraftingKeys(model,['inventory_image_type','allow_rot','use_item_rendertarget']);
   if(model&&keys.length)right.append(title('Native item image settings'),props(contextCraftingFile,model,keys))
  }
  if(['craftingFilterLayout','craftingFilterStyle','craftingRecipeStyle','craftingListContainer'].includes(kind))right.append(hint('The runtime positions four category buttons from the authored template/gap, generates recipe rows at template height + 2, and sizes the scroll container to its recipe count.'));
  if(kind==='craftingNative'&&contextCraftingFixed(l))right.append(hint('Pinned native control; use signed source offsets.'));
 }
 detail.append(field('Recipe category (sample only)',select(contextCraftingCategoryNames.map((name,i)=>[i,name]),contextCraftingCategory,v=>{contextCraftingCategory=+v;contextCraftingRecipeIndex=0;render();autosave()})),
  field('Blueprint (sample only)',select(contextCraftingRecipeSamples[contextCraftingCategory].map((r,i)=>[i,r[1]]),contextCraftingRecipeIndex,v=>{contextCraftingRecipeIndex=+v;render();autosave()})),
  hint('Selecting a sample updates only this preview. It never uses inventory or calls the actual craft button.'));
}

// Native animated menu/material texture encoder. User-supplied pixels only; no audio or network.
// VTF 7.2, BGRA8888, one mip, no thumbnail, 2D frame sequence; Source AnimatedTexture proxy.
const animatedTextureLimits=Object.freeze({minSize:2,maxSize:1024,minFrames:2,maxFrames:120,minFps:1,maxFps:30,maxBytes:24*1024*1024});
function animatedTexturePowerOfTwo(n){return Number.isSafeInteger(n)&&n>=animatedTextureLimits.minSize&&n<=animatedTextureLimits.maxSize&&(n&(n-1))===0}
function animatedTextureFps(fps){if(typeof fps!=='number'||!Number.isFinite(fps)||fps<animatedTextureLimits.minFps||fps>animatedTextureLimits.maxFps)throw Error('Animation FPS must be between 1 and 30.');return Math.round(fps*1000)/1000}
function animatedTextureFrameData(frame,width,height){
 const data=ArrayBuffer.isView(frame)?frame:frame?.data;
 if(!ArrayBuffer.isView(data)||Object.prototype.toString.call(data)!=='[object Uint8Array]'&&Object.prototype.toString.call(data)!=='[object Uint8ClampedArray]'||data.byteLength!==width*height*4)throw Error('Every animation frame must contain exact RGBA8 pixels.');
 if(!ArrayBuffer.isView(frame)&&(frame.width!==width||frame.height!==height))throw Error('Every animation frame must have the same texture dimensions.');
 return data
}
function validateAnimatedTextureFrames({width,height,frames,fps}){
 if(!animatedTexturePowerOfTwo(width)||!animatedTexturePowerOfTwo(height))throw Error('Animation texture dimensions must be powers of two, from 2 to 1024 pixels.');
 if(!Array.isArray(frames)||frames.length<animatedTextureLimits.minFrames||frames.length>animatedTextureLimits.maxFrames)throw Error('Use 2 to 120 animation frames.');
 const rate=animatedTextureFps(fps),frameBytes=width*height*4,byteLength=80+frameBytes*frames.length;
 if(byteLength>animatedTextureLimits.maxBytes)throw Error('Animation exceeds the 24 MiB native texture limit. Reduce the size or frame count.');
 const pixels=frames.map(frame=>animatedTextureFrameData(frame,width,height));
 return {width,height,frameCount:pixels.length,frameBytes,byteLength,fps:rate,pixels}
}
function encodeAnimatedVtf(input){
 const {width,height,frameCount,frameBytes,byteLength,pixels}=validateAnimatedTextureFrames(input),out=new Uint8Array(byteLength),v=new DataView(out.buffer);
 // Signature, version, header size, TextureFlags: no mipmaps, no LOD, eight-bit alpha.
 for(const [offset,value] of [[0,0x00465456],[4,7],[8,2],[12,80],[20,0x2300],[52,12],[57,0xffffffff]])v.setUint32(offset,value,true);
 for(const [offset,value] of [[16,width],[18,height],[24,frameCount],[26,0],[63,1]])v.setUint16(offset,value,true);
 v.setFloat32(48,1,true);out[56]=1;
 // A 2D VTF highest-resolution mip stores every frame contiguously in authored order.
 for(let f=0;f<frameCount;f++){
  const data=pixels[f],start=80+f*frameBytes;
  for(let i=0;i<frameBytes;i+=4){out[start+i]=data[i+2];out[start+i+1]=data[i+1];out[start+i+2]=data[i];out[start+i+3]=data[i+3]}
 }
 return out
}
function animatedTextureMaterialPath(material){
 // Only Studio's generated local material namespace may be emitted; never accept an arbitrary VMT or script.
 if(typeof material!=='string'||!/^vgui\/studio_animated\/[a-z0-9][a-z0-9_-]{0,79}$/.test(material))throw Error('Invalid generated animation material path.');return material
}
function animatedTextureVmt(material,fps,translucent=true){
 const key=animatedTextureMaterialPath(material),rate=animatedTextureFps(fps);
 if(typeof translucent!=='boolean')throw Error('Invalid animation translucency.');
 return '"UnlitGeneric"\n{\n\t"$basetexture" "'+key+'"\n\t"$translucent" "'+(translucent?'1':'0')+'"\n\t"$vertexcolor" "1"\n\t"$vertexalpha" "1"\n\t"Proxies"\n\t{\n\t\t"AnimatedTexture"\n\t\t{\n\t\t\t"animatedtexturevar" "$basetexture"\n\t\t\t"animatedtextureframenumvar" "$frame"\n\t\t\t"animatedtextureframerate" "'+rate+'"\n\t\t}\n\t}\n}\n'
}
function encodeAnimatedTexture(input){
 const material=animatedTextureMaterialPath(input.material),fps=animatedTextureFps(input.fps),translucent=input.translucent===undefined?true:input.translucent;
 const vmt=animatedTextureVmt(material,fps,translucent),vtf=encodeAnimatedVtf(input),meta=animatedTextureInfo(vtf);
 return {vtf,vmt,material,fps,width:meta.width,height:meta.height,frameCount:meta.frameCount,byteLength:vtf.byteLength}
}
function animatedTextureBytes(input){if(input instanceof ArrayBuffer)return new Uint8Array(input);if(ArrayBuffer.isView(input))return new Uint8Array(input.buffer,input.byteOffset,input.byteLength);throw Error('Expected native VTF bytes.')}
function animatedTextureInfo(input){
 const b=animatedTextureBytes(input);if(b.length<65||b[0]!==86||b[1]!==84||b[2]!==70||b[3]!==0)throw Error('Invalid VTF signature.');
 const v=new DataView(b.buffer,b.byteOffset,b.byteLength),major=v.getUint32(4,true),minor=v.getUint32(8,true),headerSize=v.getUint32(12,true),width=v.getUint16(16,true),height=v.getUint16(18,true),flags=v.getUint32(20,true),frameCount=v.getUint16(24,true),firstFrame=v.getUint16(26,true),format=v.getUint32(52,true),mipCount=b[56],lowFormat=v.getUint32(57,true),lowWidth=b[61],lowHeight=b[62],depth=minor>=2?v.getUint16(63,true):1;
 if(major!==7||minor<2||minor>5||headerSize<65||headerSize>b.length||!width||!height||!frameCount||!mipCount||!depth)throw Error('Unsupported or invalid VTF metadata.');
 return {major,minor,headerSize,width,height,flags,frameCount,firstFrame,format,mipCount,lowFormat,lowWidth,lowHeight,depth,byteLength:b.length}
}
function decodeAnimatedVtfFrame(input,index){
 const b=animatedTextureBytes(input),m=animatedTextureInfo(b);
 // Pure round-trip decoder is deliberately limited to the exact Studio writer format.
 // Installed compressed/mipped textures use the existing audited browser VTF reader.
 if(m.minor!==2||m.headerSize!==80||m.format!==12||m.mipCount!==1||m.lowWidth!==0||m.lowHeight!==0||m.lowFormat!==0xffffffff||m.depth!==1||m.flags&0x4000)throw Error('Use the native VTF reader for this installed material format.');
 if(!Number.isSafeInteger(index)||index<0||index>=m.frameCount)throw Error('Invalid animation frame index.');
 const frameBytes=m.width*m.height*4,total=80+frameBytes*m.frameCount;if(!Number.isSafeInteger(total)||total!==b.length||total>animatedTextureLimits.maxBytes)throw Error('Invalid or oversized generated VTF frame data.');
 const data=new Uint8Array(frameBytes),start=80+index*frameBytes;for(let i=0;i<frameBytes;i+=4){data[i]=b[start+i+2];data[i+1]=b[start+i+1];data[i+2]=b[start+i];data[i+3]=b[start+i+3]}
 return {width:m.width,height:m.height,data}
}
// Content-addressed design entries; only their actual native resource references are exported.
const animatedTextureDesignLimit=32000000;
const animatedTextureIdPattern=/^studio_animated\/anim_[0-9a-f]{16}$/;
const animatedTextureFieldPattern=/^(?:image|subimage|image_(?:default|normal|armed|selected|depressed|disabled)|(?:active|inactive|default|armed|selected)image|imagepath|fg_image|bg_image|teambg_[23](?:_lodef)?)$/i;
function animatedTextureId(value){if(typeof value!=='string')return null;const normalized=value.toLowerCase().replaceAll('\\','/').replace(/^(?:\.\.\/)?vgui\//,'').replace(/\.vmt$/,'');return animatedTextureIdPattern.test(normalized)?normalized:null}
function animatedTextureBase64(b){let s='';for(let i=0;i<b.length;i+=0x8000)s+=String.fromCharCode(...b.subarray(i,i+0x8000));return btoa(s)}
function animatedTextureFromBase64(src){if(typeof src!=='string'||!src.length||src.length>animatedTextureDesignLimit||src.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(src))throw Error('Invalid encoded native animation.');const text=atob(src),out=new Uint8Array(text.length);for(let i=0;i<text.length;i++)out[i]=text.charCodeAt(i);return out}
function animatedTextureHash(input,fps){const b=animatedTextureBytes(input),rate=animatedTextureFps(fps);let a=2166136261,bh=3335557771;
 const byte=x=>{a=Math.imul(a^x,16777619);bh=Math.imul(bh^x,2246822519)};for(const x of b)byte(x);byte(0);for(const x of String(rate))byte(x.charCodeAt(0));const part=n=>(n>>>0).toString(16).padStart(8,'0');return 'studio_animated/anim_'+part(a)+part(bh)
}
function animatedTextureImported(id){const key='materials/vgui/'+id,assets=db?.customAssets||{},fixed=db?.fixed||{};return !!((Object.hasOwn(assets,key+'.vtf')||Object.hasOwn(fixed,key+'.vtf'))&&(Object.hasOwn(assets,key+'.vmt')||Object.hasOwn(fixed,key+'.vmt')))}
function animatedTexturePathCollision(id){const key='materials/vgui/'+id,assets=db?.customAssets||{},fixed=db?.fixed||{};return ['.vtf','.vmt'].some(ext=>Object.hasOwn(assets,key+ext)||Object.hasOwn(fixed,key+ext))}
function animatedTextureRefs(files){const refs=new Set();for(const [path,source] of Object.entries(files||{})){
 if(typeof source!=='string'||!path.toLowerCase().endsWith('.res')||!/studio_animated/i.test(source))continue;
 const walk=node=>{for(const e of node.entries||[]){if(e.type==='block')walk(e);else if(e.type==='pair'&&animatedTextureFieldPattern.test(e.key)){const id=animatedTextureId(e.value);if(id)refs.add(id)}}};walk(parseKv(source))
 }return refs}
const animatedTextureVerified=new Map();
function verifyAnimatedTextureEntry(id,entry){
 if(!animatedTextureIdPattern.test(id)||!entry||typeof entry!=='object'||Array.isArray(entry)||Object.keys(entry).some(k=>!['fps','vtf'].includes(k)))throw Error('Invalid native animation entry.');
 const rate=animatedTextureFps(entry.fps);if(rate!==entry.fps||typeof entry.vtf!=='string')throw Error('Invalid native animation frame rate or bytes.');
 const old=animatedTextureVerified.get(id);if(old&&old.vtf===entry.vtf&&old.fps===entry.fps)return old;
 const bytes=animatedTextureFromBase64(entry.vtf),m=animatedTextureInfo(bytes),valid=m.major===7&&m.minor===2&&m.headerSize===80&&m.flags===0x2300&&m.format===12&&m.mipCount===1&&m.lowFormat===0xffffffff&&m.lowWidth===0&&m.lowHeight===0&&m.depth===1&&m.firstFrame===0&&animatedTexturePowerOfTwo(m.width)&&animatedTexturePowerOfTwo(m.height)&&m.frameCount>=animatedTextureLimits.minFrames&&m.frameCount<=animatedTextureLimits.maxFrames&&m.byteLength===80+m.width*m.height*m.frameCount*4&&m.byteLength<=animatedTextureLimits.maxBytes;
 if(!valid||animatedTextureHash(bytes,rate)!==id)throw Error('Invalid or changed native animation frame data.');
 const verified={fps:rate,vtf:entry.vtf,meta:m};animatedTextureVerified.set(id,verified);while(animatedTextureVerified.size>4)animatedTextureVerified.delete(animatedTextureVerified.keys().next().value);return verified
}
function registerAnimatedTexture(frames,fps){
 if(!Array.isArray(frames)||!frames.length)throw Error('Choose a decoded animation with at least two frames.');
 const {width,height}=frames[0],rate=animatedTextureFps(fps),vtf=encodeAnimatedVtf({width,height,frames,fps:rate}),id=animatedTextureHash(vtf,rate),src=animatedTextureBase64(vtf),current=S.animatedTextures||{},existing=current[id];
 if(animatedTexturePathCollision(id))throw Error('Animation material conflicts with an imported native file. Choose different frames or FPS.');
 if(existing&&(existing.vtf!==src||existing.fps!==rate))throw Error('Animation material identifier collision. Choose different frames.');
 const next={...current,[id]:{fps:rate,vtf:src}},total=Object.values(next).reduce((n,x)=>n+(typeof x?.vtf==='string'?x.vtf.length:animatedTextureDesignLimit),0);
 if(Object.keys(next).length>32||total>animatedTextureDesignLimit)throw Error('Use fewer or smaller animated materials (32 MB design limit).');
 verifyAnimatedTextureEntry(id,next[id]);S.animatedTextures=next;return id
}
function checkAnimatedTextures(p){
 if(!Object.hasOwn(p,'animatedTextures'))p.animatedTextures={};if(!Object.hasOwn(p,'menuAnimation'))p.menuAnimation='';
 const map=p.animatedTextures;if(!map||typeof map!=='object'||Array.isArray(map)||Object.keys(map).length>32)throw Error('Invalid native animations.');
 let total=0;for(const [id,entry] of Object.entries(map)){
  if(animatedTexturePathCollision(id))throw Error('Generated animation collides with an imported native material.');
  if(typeof entry?.vtf!=='string'||(total+=entry.vtf.length)>animatedTextureDesignLimit)throw Error('Use fewer or smaller animated materials (32 MB design limit).');
  verifyAnimatedTextureEntry(id,entry)
 }
 const refs=animatedTextureRefs(p.files);
 if(p.menuAnimation!==''){const id=animatedTextureId(p.menuAnimation);if(!id||p.menuAnimation!==id)throw Error('Invalid menu animation selection.');refs.add(id)}
 for(const id of refs)if(!Object.hasOwn(map,id)&&!animatedTextureImported(id))throw Error('Missing native animated material: '+id);
 // Undo/reset or replacing the final source image can safely discard unreachable generated bytes.
 p.animatedTextures=Object.fromEntries(Object.entries(map).filter(([id])=>refs.has(id)))
}
function exportAnimatedTextures(files){
 for(const id of animatedTextureRefs(files)){
  const entry=S.animatedTextures?.[id],key='materials/vgui/'+id;
  if(!entry){if(animatedTextureImported(id)&&Object.hasOwn(files,key+'.vtf')&&Object.hasOwn(files,key+'.vmt'))continue;throw Error('Missing native animated material: '+id)}
  if(animatedTexturePathCollision(id)||Object.hasOwn(files,key+'.vtf')||Object.hasOwn(files,key+'.vmt'))throw Error('Animation export would overwrite an existing native material.');
  verifyAnimatedTextureEntry(id,entry);files[key+'.vtf']=animatedTextureFromBase64(entry.vtf);files[key+'.vmt']=animatedTextureVmt('vgui/'+id,entry.fps,true)
 }
}

// Local user-owned animation import and native AnimatedTexture sample. No remote media or audio.
const animationImportMaxInput=32*1024*1024;
const animationImportMaxDimension=4096;
function animationImportPower(v){return 2**Math.max(1,Math.min(10,Math.round(Math.log2(v))))}
function animationImportDimensions(w,h,count){
 if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w>animationImportMaxDimension||h>animationImportMaxDimension||!Number.isInteger(count)||count<animatedTextureLimits.minFrames||count>animatedTextureLimits.maxFrames)throw Error('Use 2-120 frames, each no larger than 4096 pixels per side.');
 const width=animationImportPower(w),height=animationImportPower(h);
 if(80+width*height*4*count>animatedTextureLimits.maxBytes)throw Error('Animation exceeds the 24 MiB decoded texture budget. Shorten it or use smaller source frames.');
 return {width,height}
}
function animationImportPixels(image,width,height){
 const c=el('canvas');c.width=width;c.height=height;const g=c.getContext('2d',{willReadFrequently:true});
 if(!g)throw Error('Canvas decoding unavailable.');
 g.clearRect(0,0,width,height);g.drawImage(image,0,0,width,height);
 return {width,height,data:new Uint8Array(g.getImageData(0,0,width,height).data)}
}
function animationImportSort(files){
 return [...files].sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true,sensitivity:'base'}))
}
async function decodeAnimationFiles(input,{onProgress=()=>{},signal}={}){
 const files=animationImportSort(input),check=()=>{if(signal?.aborted)throw new DOMException('Animation import cancelled','AbortError')};
 if(!files.length||files.length>animatedTextureLimits.maxFrames||files.reduce((sum,f)=>sum+f.size,0)>animationImportMaxInput)throw Error('Choose a GIF or 2-120 numbered image frames, up to 32 MiB total.');
 const gif=files.length===1&&(/\.gif$/i.test(files[0].name)||files[0].type==='image/gif');
 const frames=[],durations=[];let sourceWidth,sourceHeight,width,height;
 const setup=(w,h,count)=>{sourceWidth=w;sourceHeight=h;({width,height}=animationImportDimensions(w,h,count))};
 if(gif){
  const f=files[0],header=new Uint8Array(await f.slice(0,10).arrayBuffer());
  if(header.length!==10||!/^GIF8[79]a$/.test(String.fromCharCode(...header.slice(0,6))))throw Error('Invalid GIF file.');
  const w=header[6]+header[7]*256,h=header[8]+header[9]*256;
  if(w<1||h<1||w>animationImportMaxDimension||h>animationImportMaxDimension)throw Error('GIF canvas exceeds 4096 pixels per side.');
  if(typeof ImageDecoder==='undefined'||!await ImageDecoder.isTypeSupported('image/gif'))throw Error('This browser cannot decode GIF animation. Export numbered PNG frames and use the frame sequence option.');
  const decoder=new ImageDecoder({data:await f.arrayBuffer(),type:'image/gif'});
  try{
   await decoder.tracks.ready;check();const track=decoder.tracks.selectedTrack,count=track?.frameCount;
   setup(w,h,count);
   for(let i=0;i<count;i++){
    check();const result=await decoder.decode({frameIndex:i,completeFramesOnly:true}),image=result.image;
    try{
     if(image.displayWidth!==w||image.displayHeight!==h)throw Error('GIF frame canvas differs from its logical screen.');
     frames.push(animationImportPixels(image,width,height));durations.push(Number(image.duration)||0)
    }finally{image.close()}
    onProgress(i+1,count)
   }
  }finally{decoder.close()}
 }else{
  if(files.length<2||files.some(f=>!/^\S.*\.(?:png|webp|jpe?g)$/i.test(f.name)))throw Error('Choose 2-120 numbered PNG, WebP or JPEG frames of equal size.');
  for(let i=0;i<files.length;i++){
   check();const image=await createImageBitmap(files[i]);
   try{
    if(i===0)setup(image.width,image.height,files.length);
    if(image.width!==sourceWidth||image.height!==sourceHeight)throw Error('Every frame must have the same dimensions.');
    frames.push(animationImportPixels(image,width,height))
   }finally{image.close()}
   onProgress(i+1,files.length)
  }
 }
 check();
 const positive=durations.filter(n=>n>0),mean=positive.reduce((a,b)=>a+b,0)/positive.length;
 const fps=Number.isFinite(mean)?Math.max(1,Math.min(30,Math.round(1000000/mean))):12;
 return {frames,width,height,sourceWidth,sourceHeight,fps,variableTiming:positive.some(n=>Math.abs(n-mean)>1000),gif}
}
const animationImportVideoLimits=Object.freeze({maxDuration:8,maxFps:15,maxPixels:8*1024*1024,timeout:10000});
function animationImportIsVideo(file){return !!file&&(/\.(mp4|webm)$/i.test(file.name)||/^video\/(mp4|webm)$/i.test(file.type))}
function animationImportVideoOptions({start=0,duration=3,fps=8}={}){
 if(!Number.isFinite(start)||start<0||!Number.isFinite(duration)||duration<=0||duration>animationImportVideoLimits.maxDuration||!Number.isInteger(fps)||fps<1||fps>animationImportVideoLimits.maxFps)throw Error('Use a nonnegative start time, 0–8 second clip and 1–15 sample FPS.');
 return {start,duration,fps}
}
function animationImportVideoWait(video,events,{signal,ready=()=>false,begin=()=>{}}={}){
 return new Promise((resolve,reject)=>{
  let settled=false,timer=null;
  const finish=(error)=>{if(settled)return;settled=true;clearTimeout(timer);for(const n of events)video.removeEventListener(n,onEvent);video.removeEventListener('error',onError);signal?.removeEventListener('abort',onAbort);if(error)reject(error);else resolve()};
  const onEvent=()=>{if(ready())finish()},onError=()=>finish(Error('Video could not decode in this browser. Use a GIF or numbered image frames instead.')),onAbort=()=>finish(new DOMException('Animation import cancelled','AbortError'));
  if(signal?.aborted){onAbort();return}
  for(const n of events)video.addEventListener(n,onEvent);video.addEventListener('error',onError);signal?.addEventListener('abort',onAbort,{once:true});
  timer=setTimeout(()=>finish(Error('Video decoding timed out. Use a shorter local clip or numbered frames.')),animationImportVideoLimits.timeout);
  try{begin();if(video.error)onError();else if(ready())finish()}catch(e){finish(e)}
 })
}
async function decodeAnimationVideo(file,{start=0,duration=3,fps=8,onProgress=()=>{},signal}={}){
 ({start,duration,fps}=animationImportVideoOptions({start,duration,fps}));
 if(!animationImportIsVideo(file)||!Number.isFinite(file.size)||file.size<=0||file.size>animationImportMaxInput)throw Error('Choose a local MP4 or WebM, up to 32 MiB.');
 const check=()=>{if(signal?.aborted)throw new DOMException('Animation import cancelled','AbortError')};check();
 const video=el('video');video.muted=true;video.defaultMuted=true;video.volume=0;video.playsInline=true;video.preload='auto';
 const url=URL.createObjectURL(file);
 try{
  await animationImportVideoWait(video,['loadedmetadata'],{signal,ready:()=>video.readyState>=1,begin:()=>{video.src=url;video.load()}});
  check();
  const sourceWidth=video.videoWidth,sourceHeight=video.videoHeight,length=video.duration;
  if(!Number.isFinite(length)||length<=0||start>=length)throw Error('Clip start must be inside a finite video.');
  if(!Number.isInteger(sourceWidth)||!Number.isInteger(sourceHeight)||sourceWidth<1||sourceHeight<1||sourceWidth>animationImportMaxDimension||sourceHeight>animationImportMaxDimension||sourceWidth*sourceHeight>animationImportVideoLimits.maxPixels)throw Error('Video source exceeds 4096 pixels per side or 8 megapixels. Resize it first.');
  duration=Math.min(duration,length-start);
  const count=Math.floor(duration*fps+1e-6);
  if(count<2)throw Error('Clip is too short for two sampled frames. Increase its length or sample FPS.');
  const {width,height}=animationImportDimensions(sourceWidth,sourceHeight,count),frames=[];
  for(let i=0;i<count;i++){
   check();const t=start+i/fps;
   await animationImportVideoWait(video,['seeked','loadeddata','canplay'],{signal,ready:()=>!video.seeking&&video.readyState>=2&&Math.abs(video.currentTime-t)<0.02,begin:()=>{if(Math.abs(video.currentTime-t)>0.00001)video.currentTime=t}});
   check();frames.push(animationImportPixels(video,width,height));onProgress(i+1,count)
  }
  return {frames,width,height,sourceWidth,sourceHeight,fps,video:true,start,duration:count/fps}
 }finally{video.pause();video.removeAttribute('src');video.load();URL.revokeObjectURL(url)}
}
function animationAssetKey(value){
 const key=String(value||'').trim().replaceAll('\\','/').replace(/^(?:\.\.\/)+/,'').replace(/^materials\//i,'').replace(/\.(?:vmt|vtf)$/i,'').toLowerCase();
 return key&&key.length<=190&&/^[a-z0-9_#./ -]+$/.test(key)&&key.split('/').every(v=>v&&v!=='.'&&v!=='..'&&v.trim()===v)?key:''
}
const animationGeneratedMeta=new Map();
const animationImportedMeta=new Map();let animationRejectedAssets=null,animationRejected=new Set();
function nativeAnimationInfo(material){
 const key=animationAssetKey(material);if(!key)return null;
 const id=key.replace(/^vgui\//,'');
 const own=S?.animatedTextures?.[id];
 if(own&&/^studio_animated\/anim_[a-f0-9]{16}$/.test(id)){
  try{
   const raw=own.vtf;if(typeof raw!=='string'||raw.length>32*1024*1024||!Number.isFinite(own.fps)||own.fps<1||own.fps>30)return null;
   const memo=animationGeneratedMeta.get(raw);if(memo&&memo.fps===own.fps&&memo.material==='vgui/'+id)return memo;
   const h=bytes(raw.slice(0,108)),v=new DataView(h.buffer,h.byteOffset,h.byteLength);
   if(h[0]!==86||h[1]!==84||h[2]!==70||h[3]!==0||v.getUint32(52,true)!==12)return null;
   const width=v.getUint16(16,true),height=v.getUint16(18,true),frames=v.getUint16(24,true);
   if(!animatedTexturePowerOfTwo(width)||!animatedTexturePowerOfTwo(height)||frames<2||frames>120||80+width*height*4*frames>animatedTextureLimits.maxBytes)return null;
   const meta={material:'vgui/'+id,texture:'vgui/'+id,raw,width,height,frames,fps:own.fps,generated:true};
   animationGeneratedMeta.clear();animationGeneratedMeta.set(raw,meta);return meta
  }catch{return null}
 }
 if(!db?.customAssets)return null;
 if(animationRejectedAssets!==db.customAssets){animationRejectedAssets=db.customAssets;animationRejected=new Set()}
 if(animationRejected.has(key))return null;
 const chosen=[key,key.startsWith('vgui/')?key:'vgui/'+key].find(k=>Object.hasOwn(db.customAssets,'materials/'+k+'.vmt'));if(!chosen)return null;
 const reject=()=>{animationRejected.add(key);return null};
 const memo=animationImportedMeta.get(chosen);if(memo&&memo.vmt===db.customAssets['materials/'+chosen+'.vmt']&&memo.raw===db.customAssets['materials/'+memo.texture+'.vtf'])return memo;
 try{
  const vmt=db.customAssets['materials/'+chosen+'.vmt'];if(typeof vmt!=='string'||vmt.length>100000)return reject();
  const shader=childBlocks(parseKv(new TextDecoder().decode(bytes(vmt)).replaceAll('\\','/')))[0],proxies=scoreDirect(shader,'Proxies'),animation=scoreDirect(proxies,'AnimatedTexture');
  if(!shader||!animation||scoreChildren(proxies).length!==1||val(animation,'animatedtexturevar').toLowerCase()!=='$basetexture'||val(animation,'animatedtextureframenumvar').toLowerCase()!=='$frame')return reject();
  const fps=Number(val(animation,'animatedtextureframerate')),texture=animationAssetKey(val(shader,'$basetexture')),raw=db.customAssets['materials/'+texture+'.vtf'];
  if(!texture||!Number.isFinite(fps)||fps<1||fps>60||typeof raw!=='string'||raw.length<96||raw.length>64*1024*1024)return null;
  const h=bytes(raw.slice(0,96)),v=new DataView(h.buffer,h.byteOffset,h.byteLength);
  if(h[0]!==86||h[1]!==84||h[2]!==70||h[3]!==0)return null;
  const width=v.getUint16(16,true),height=v.getUint16(18,true),flags=v.getUint32(20,true),frames=v.getUint16(24,true),format=v.getUint32(52,true),depth=Math.max(1,v.getUint16(63,true));
  if(!width||!height||width>4096||height>4096||width*height>4194304||flags&0x4000||depth!==1||frames<2||frames>10000||![0,1,2,3,12,13,15,20].includes(format))return null;
  const meta={material:chosen,texture,raw,width,height,frames,fps,vmt};animationImportedMeta.set(chosen,meta);while(animationImportedMeta.size>8)animationImportedMeta.delete(animationImportedMeta.keys().next().value);return meta
 }catch{return reject()}
}
let animationNativeRawCache=null;
async function decodeNativeAnimationFrame(meta,index,decoder){
 if(!meta?.raw||!Number.isInteger(index)||index<0||index>=meta.frames)throw Error('Invalid native animation frame.');
 if(animationNativeRawCache?.raw!==meta.raw)animationNativeRawCache={raw:meta.raw,data:bytes(meta.raw)};
 const data=animationNativeRawCache.data;
 if(meta.generated)return decodeAnimatedVtfFrame(data,index);
 if(!decoder)decoder=(await import('./browser-pack-preview.mjs')).readTexture;
 const frame=await decoder({async read(path){if(path!=='materials/'+meta.texture+'.vtf')throw Error('Invalid local texture path.');return data}},meta.texture,index);
 if(frame?.width!==meta.width||frame?.height!==meta.height||frame.data?.length!==meta.width*meta.height*4)throw Error('Unexpected native animation frame.');
 return frame
}
function animationPaintFrame(canvas,frame){
 canvas.width=frame.width;canvas.height=frame.height;const g=canvas.getContext('2d'),im=g.createImageData(frame.width,frame.height);im.data.set(frame.data);g.putImageData(im,0,0)
}
function animationPreviewPane(host,{count,fps,decode}){
 const canvas=el('canvas');Object.assign(canvas.style,{width:'100%',maxWidth:'320px',height:'auto',objectFit:'contain'});canvas.setAttribute('aria-label','Local animation frame');
 const status=hint(''),scrub=el('input');scrub.type='range';scrub.min=0;scrub.max=count-1;scrub.value=0;scrub.step=1;scrub.setAttribute('aria-label','Animation frame');
 let playing=false,busy=false,wanted=0,timer=null,last=-1,failed=false,disposed=false;
 function stop(){playing=false;if(timer!==null)clearTimeout(timer);timer=null;play.textContent='Play preview'}
 function dispose(){disposed=true;stop()}
 async function show(index){
  wanted=Math.max(0,Math.min(count-1,index));scrub.value=wanted;if(busy||disposed||failed)return;busy=true;
  const i=wanted;try{
   const frame=await decode(i);if(disposed||canvas.isConnected===false){dispose();return}
   animationPaintFrame(canvas,frame);last=i;status.textContent='Frame '+(i+1)+' / '+count
  }catch(e){if(!disposed){failed=true;stop();status.textContent=String(e.message||e)}}finally{busy=false;if(!failed&&!disposed&&wanted!==i)show(wanted)}
 }
 function tick(){
  if(!playing||disposed||canvas.isConnected===false){stop();return}
  if(!busy)show((Math.max(0,last)+1)%count);
  timer=setTimeout(tick,1000/Math.max(1,Number(typeof fps==='function'?fps():fps)||12))
 }
 const play=btn('Play preview',()=>{if(playing)stop();else{if(failed||disposed)return;playing=true;play.textContent='Pause preview';tick()}});
 scrub.oninput=()=>{stop();show(Number(scrub.value))};host.append(canvas,field('Frame',scrub),play,status);
 return {show,dispose}
}
function mountAnimationImport(host,{label='Native animation',apply,material}={}){
 if(typeof apply!=='function'&&!material)return false;
 const panel=el('details');panel.append(el('summary',label),hint('Only your local artwork. Native texture animation uses a constant frame rate. Local video clips become silent texture frames, not native video playback. A browser sample does not guarantee every retail VGUI panel advances the material.'));
 host.append(panel);
 const native=nativeAnimationInfo(material);
 if(native){
  panel.append(fileLabel((advancedProperties?native.material+' / ':'')+native.width+' x '+native.height+' / '+native.frames+' frames / '+native.fps+' FPS'),hint('Actual existing local AnimatedTexture material, unchanged.'));
  const p=animationPreviewPane(panel,{count:native.frames,fps:native.fps,decode:i=>decodeNativeAnimationFrame(native,i)});panel.addEventListener('toggle',()=>{if(panel.open)p.show(0)})
 }
 if(typeof apply!=='function')return true;
 const picker=el('input');picker.type='file';picker.accept='.gif,.png,.webp,.jpg,.jpeg,.mp4,.webm';picker.multiple=true;picker.setAttribute('aria-label','Choose local animation frames');
 const rate=el('input');rate.type='number';rate.min=1;rate.max=30;rate.step=1;rate.value=12;rate.setAttribute('aria-label','Native animation FPS');
 const status=hint('Choose a local GIF, 2–120 numbered PNG/WebP/JPEG frames, or one MP4/WebM clip. Max 32 MiB input, 24 MiB native texture.');
 const previewHost=el('div'),clipHost=el('div');clipHost.hidden=true;let imported=null,pane=null,controller=null;
 const clipNumber=(name,value,min,max,step)=>{const input=el('input');input.type='number';input.value=value;input.min=min;input.max=max;input.step=step;input.setAttribute('aria-label',name);clipHost.append(field(name,input));return input};
 const clipStart=clipNumber('Clip start (s)',0,0,86400,.1),clipDuration=clipNumber('Clip length (s)',3,.1,8,.1),clipFps=clipNumber('Sample FPS',8,1,15,1);
 const submit=btn('Apply animation',()=>{try{
  if(!imported)return;const fps=Number(rate.value);if(!Number.isInteger(fps)||fps<1||fps>30)throw Error('Choose an integer FPS from 1 to 30.');
  apply(imported.frames,fps);pane?.dispose()
 }catch(e){status.textContent=String(e.message||e)}},'wide');submit.disabled=true;
 function clearImport(){
  controller?.abort();pane?.dispose();previewHost.replaceChildren();imported=null;submit.disabled=true
 }
 async function readLocal(isVideo){
  clearImport();controller=new AbortController();const current=controller;
  try{
   const opts={signal:current.signal,onProgress:(i,n)=>{status.textContent='Reading local frame '+i+' / '+n}};
   const data=isVideo?await decodeAnimationVideo(picker.files[0],{...opts,start:Number(clipStart.value),duration:Number(clipDuration.value),fps:Number(clipFps.value)}):await decodeAnimationFiles(picker.files,opts);
   if(current.signal.aborted||panel.isConnected===false)return;
   imported=data;rate.value=data.fps;status.textContent=data.frames.length+' frames / '+data.width+' x '+data.height+' native texture.'+(data.sourceWidth!==data.width||data.sourceHeight!==data.height?' Source '+data.sourceWidth+' x '+data.sourceHeight+' resampled to power-of-two dimensions.':'')+(data.gif?' GIF delays converted to constant FPS'+(data.variableTiming?' (original delays vary).':'.'):'')+(data.video?' Silent '+data.duration.toFixed(2)+'s clip sampled at '+data.fps+' FPS.':'');
   pane=animationPreviewPane(previewHost,{count:data.frames.length,fps:()=>Number(rate.value),decode:async i=>data.frames[i]});pane.show(0);submit.disabled=false
  }catch(e){if(!current.signal.aborted)status.textContent=String(e.message||e)}
 }
 const readClip=btn('Read clip',()=>readLocal(true),'wide');clipHost.append(readClip);
 for(const input of [clipStart,clipDuration,clipFps])input.onchange=()=>{clearImport();status.textContent='Choose clip settings, then Read clip. No audio is read into the animation.'};
 picker.onchange=()=>{
  clearImport();const video=picker.files.length===1&&animationImportIsVideo(picker.files[0]);clipHost.hidden=!video;
  if(video)status.textContent='Choose clip settings, then Read clip (silent, max 8 seconds).';
  else if(picker.files.length)readLocal(false);
 };

 panel.append(picker,clipHost,field('Native FPS (1-30)',rate),status,previewHost,submit);return true
}

let animationCanvasFrames=new Map(),animationDrawTimer=null;
function scheduleAnimationDraw(){
 if(animationDrawTimer!==null||typeof document==='undefined'||document.hidden)return;
 animationDrawTimer=setTimeout(()=>{animationDrawTimer=null;if(!document.hidden&&!specialEditorTabs.includes(tab))draw()},1000/30)
}
// Main preview hook. Returns a decoded frame canvas or null while the static fallback is drawn.
// Only redraw while this material is requested; bounded caches, one outstanding decode per material.
function animatedTextureImage(material){
 const meta=nativeAnimationInfo(material);if(!meta)return null;
 let entry=animationCanvasFrames.get(meta.material);
 if(!entry||entry.raw!==meta.raw||entry.fps!==meta.fps){
  entry={raw:meta.raw,fps:meta.fps,start:performance.now(),index:-1,pending:false,failed:false,canvas:el('canvas')};
  animationCanvasFrames.set(meta.material,entry);
  while(animationCanvasFrames.size>3)animationCanvasFrames.delete(animationCanvasFrames.keys().next().value)
 }
 if(entry.failed)return null;
 const target=Math.floor((performance.now()-entry.start)*meta.fps/1000)%meta.frames;
 if(!entry.pending&&entry.index!==target){
  entry.pending=true;
  decodeNativeAnimationFrame(meta,target).then(frame=>{
   if(animationCanvasFrames.get(meta.material)!==entry)return;
   animationPaintFrame(entry.canvas,frame);entry.index=target
  },()=>{entry.failed=true}).finally(()=>{entry.pending=false})
 }
 scheduleAnimationDraw();
 return entry.index>=0?entry.canvas:null
}

// Native action/art inspectors edit existing VGUI value tokens only, never execute a command.
const nativeActionGameMenu='resource/gamemenu.res';
function nativeActionCondition(e){
 const s=String(e?.condition||'').trim();if(!s)return true;
 const m=s.match(/^\[(!?)\$(WIN32|WINDOWS|X360|PS3|LINUX|OSX|POSIX)\]$/i);
 if(!m)return false;const win=['WIN32','WINDOWS'].includes(m[2].toUpperCase());return m[1]?!win:win
}
const nativeActionPairs=(b,k)=>b?.entries.filter(e=>e.type==='pair'&&e.key.toLowerCase()===k.toLowerCase()&&nativeActionCondition(e))||[];
function nativeActionLocator(root,target){
 const walk=(b,path=[])=>{const counts=new Map();for(const c of childBlocks(b)){
  const key=c.name.toLowerCase(),ordinal=counts.get(key)||0;counts.set(key,ordinal+1);
  const p=[...path,{name:c.name,ordinal}];if(c===target)return p;const deeper=walk(c,p);if(deeper)return deeper
 }};return walk(root)||null
}
function nativeActionLocate(root,path){
 let b=root;
 for(const p of path||[]){b=childBlocks(b).filter(c=>c.name.toLowerCase()===p.name.toLowerCase())[p.ordinal];if(!b)return null}
 return b
}
function nativeActionAncestors(root,path){
 const out=[];for(let i=1;i<=path.length;i++){const b=nativeActionLocate(root,path.slice(0,i));if(b)out.push(b)}return out
}
function nativeActionBasePath(from,to){
 const key=String(to).replaceAll('\\','/').toLowerCase();if(/^(?:[a-z]:|\/)/i.test(key))return null;
 const parts=from.split('/').slice(0,-1);
 for(const bit of key.split('/')){if(!bit||bit==='.')continue;if(bit==='..'){if(!parts.length)return null;parts.pop()}else parts.push(bit)}
 const p=parts.join('/');return Object.hasOwn(db.files,p)?p:Object.hasOwn(db.files,key)&&!key.includes('..')?key:null
}
function nativeActionOriginalOwner(f,path,key){
 const visit=(file,seen=new Set())=>{
  if(seen.has(file)||typeof db.files[file]!=='string')return null;
  const source=db.customOriginalResources?.[file]??db.files[file],next=new Set([...seen,file]);let t;
  try{t=parseKv(source)}catch{return null}
  let b=nativeActionLocate(t,path);
  if(!b&&path.length>1&&childBlocks(t).length===1)b=nativeActionLocate(childBlocks(t)[0],path.slice(1));
  if(nativeActionPairs(b,key).length)return {file,node:b.name};
  for(const entry of t.entries.filter(x=>x.type==='base')){const p=nativeActionBasePath(file,entry.path),owner=p&&visit(p,next);if(owner)return owner}
  return null
 };
 return visit(f)||{file:f,node:path.at(-1)?.name||''}
}
function nativeActionRow(f,b,key,kind,label){
 const e=nativeActionPairs(b,key).at(-1);if(!e)return null;
 const path=nativeActionLocator(tree(f),b);if(!path)return null;
 const owner=nativeActionOriginalOwner(f,path,e.key);
 return {file:f,path,key:e.key,condition:e.condition??null,value:e.value,source:file(f),kind,label,owner}
}
function nativeActionControl(b){
 const ctrl=val(b,'ControlName').toLowerCase();return ctrl.includes('button')||childBlocks(b).some(c=>c.name.toLowerCase()==='subbutton'&&val(c,'ControlName').toLowerCase().includes('button'))
}
function nativeActionRows(l){
 if(!l||!hasControl(l))return [];
 const f=l[1],b=info(l),path=nativeActionLocator(tree(f),b);if(!path)return [];
 const out=[],seen=new Set(),add=row=>{if(!row)return;const id=row.file+'|'+JSON.stringify(row.path)+'|'+row.key.toLowerCase();if(!seen.has(id)){seen.add(id);out.push(row)}};
 // Main menu runtime binds GameMenu entries to the named parent's SubButton.
 if(f===MAIN&&Object.hasOwn(db.files,nativeActionGameMenu)){
  const candidates=nativeActionAncestors(tree(f),path).reverse();
  for(const c of candidates){if(!childBlocks(c).some(n=>n.name.toLowerCase()==='subbutton'&&val(n,'ControlName').toLowerCase().includes('button')))continue;
   const entry=findBlock(tree(nativeActionGameMenu),c.name);
   if(nativeActionPairs(entry,'command').length){add(nativeActionRow(nativeActionGameMenu,entry,'command','gamemenu','Effective GameMenu action'));break}
  }
 }
 add(nativeActionRow(f,b,'command','direct',out.length?'Authored direct command (GameMenu may override)':'Direct command'));
 for(const c of childBlocks(b))if(c.name.toLowerCase()==='subbutton'&&val(c,'ControlName').toLowerCase().includes('button'))add(nativeActionRow(f,c,'command','direct',out.length?'Authored nested command (GameMenu may override)':'Nested SubButton action'));
 if(!out.length){
  const outer=nativeActionAncestors(tree(f),path).slice(0,-1).reverse().find(nativeActionControl);
  if(outer){add(nativeActionRow(f,outer,'command','direct','Parent button action'));for(const c of childBlocks(outer))if(c.name.toLowerCase()==='subbutton')add(nativeActionRow(f,c,'command','direct','Parent SubButton action'))}
 }
 return out
}
function nativeActionCurrent(row){
 if(file(row.file)!==row.source)throw Error('This native resource changed. Reopen the control before editing.');
 const b=nativeActionLocate(tree(row.file),row.path),e=nativeActionPairs(b,row.key).at(-1);
 if(!e||(e.condition??null)!==row.condition||e.value!==row.value||!Number.isInteger(e.start)||!Number.isInteger(e.end))throw Error('The native field no longer matches.');
 return e
}
function nativeActionValidValue(value){
 return typeof value==='string'&&value.length<=512&&!/["\\\x00-\x1f\x7f]/.test(value)
}
function nativeActionSplice(row,token){
 const e=nativeActionCurrent(row),next=row.source.slice(0,e.start)+token+row.source.slice(e.end);
 parseKv(next);if(next===db.files[row.file])delete S.files[row.file];else S.files[row.file]=next;
}
function setNativeActionValue(row,value){
 if(!nativeActionValidValue(value))throw Error('Use a single-line native value up to 512 characters, without quotes or backslashes.');
 nativeActionSplice(row,'"'+value+'"')
}
function nativeActionBaseline(row){
 const source=db.files[row.file];if(typeof source!=='string')return null;
 const b=nativeActionLocate(parseKv(source),row.path),e=b?.entries.filter(e=>e.type==='pair'&&e.key.toLowerCase()===row.key.toLowerCase()&&(e.condition??null)===row.condition).at(-1);
 return e&&Number.isInteger(e.start)&&Number.isInteger(e.end)?{value:e.value,token:source.slice(e.start,e.end)}:null
}
function restoreNativeAction(row){
 const old=nativeActionBaseline(row);if(!old)throw Error('No matching native baseline field.');
 nativeActionSplice(row,old.token)
}
function openNativeActionSource(row){
 openRes(row.file);
 if(tab==='Resources'&&res===row.file){const b=nativeActionLocate(tree(row.file),row.path),i=blocks(tree(row.file)).findIndex(v=>v.b===b);if(i>=0){blockId=i;render()}}
}
function nativeActionFieldInfo(row,host){
 if(advancedProperties){host.append(fileLabel(row.file+' / '+row.path.map(p=>p.name).join(' / ')+' / '+row.key+(row.condition?' '+row.condition:'')));
 if(row.owner.file!==row.file)host.append(hint('Imported definition: '+row.owner.file+' / '+row.owner.node+'. This edits the effective native resource; the original imported definition remains available for restore.'))}
 const original=nativeActionBaseline(row),buttons=rowOfNativeActionButtons(row,original);if(buttons.children.length)host.append(buttons)
}
function rowOfNativeActionButtons(target,original){
 const buttons=row(...(advancedProperties?[btn('Inspect source',()=>openNativeActionSource(target))]:[]));
 if(original&&original.value!==target.value)buttons.append(btn('Restore original',()=>change(()=>{restoreNativeAction(target);if(target.kind==='image'){checkVisualUploads(S);checkAnimatedTextures(S)}},'Native value restored.')));
 return buttons
}
function inspectNativeActions(l,host=right){
 const actions=nativeActionRows(l);if(!actions.length){if(l&&hasControl(l)&&nativeActionControl(info(l)))host.append(hint('No existing native action field found for this button.'));return false}
 const panel=el('details');panel.open=true;panel.append(el('summary','Button action'),hint(advancedProperties?'Native command values are exported only; Studio does not run them. GameMenu bindings take precedence for registered main-menu SubButtons. Semicolon chains are shown exactly as defined.':'Choose an existing game action. This editor never runs it. Custom commands are preserved and editable in Advanced Properties.'));
 for(const target of advancedProperties?actions:[actions[0]]){
  const apply=v=>change(()=>setNativeActionValue(target,v),'Native action updated.');
  const known=commands.filter((a,i)=>i!==custom).map(a=>[(a[3]?'':'engine ')+a[1],a[0]]);for(const [v,label] of [['jointeam blue','Join BLU'],['jointeam red','Join RED'],['jointeam auto','Auto assign'],['jointeam spectate','Spectate'],...Array.from({length:9},(_,i)=>['select '+(i+1),'Select '+db.names[i+1]]),['select 12','Random class'],['vguicancel','Cancel'],['openloadout','Edit loadout']])known.push([v,label]);
  if(!known.some(([v])=>v===target.value))known.unshift([target.value,'Keep current custom action']);
  const control=advancedProperties?input(target.value,apply):select(known,target.value,apply);control.setAttribute('aria-label',target.label);panel.append(field(advancedProperties?target.label:'Action',control));nativeActionFieldInfo(target,panel)
 }
 host.append(panel);return true
}

const nativeButtonImagePattern=/^(?:image|(?:active|inactive|normal|armed|depressed|default|selected|hover)_?image|image_(?:default|armed|selected|normal|depressed|active|inactive|hover))$/i;
function nativeButtonArtRows(l){
 if(!l||!hasControl(l))return [];
 const f=l[1],b=info(l),out=[],seen=new Set();
 const add=(node,key,kind,label)=>{const r=nativeActionRow(f,node,key,kind,label);if(!r)return;const id=JSON.stringify(r.path)+'|'+r.key.toLowerCase();if(!seen.has(id)){seen.add(id);out.push(r)}};
 const imageFields=node=>{for(const key of new Set(node.entries.filter(e=>e.type==='pair'&&nativeButtonImagePattern.test(e.key)).map(e=>e.key.toLowerCase())))add(node,key,'image',node.name+' / '+key)};
 const glyphFields=node=>{
  const ctrl=val(node,'ControlName').toLowerCase();if(!ctrl.includes('label')||!/subimage|glyph|icon/i.test(node.name))return;
  for(const key of ['labeltext','text','font'])if(nativeActionPairs(node,key).length)add(node,key,'glyph',node.name+' / '+key)
 };
 imageFields(b);glyphFields(b);
 if(nativeActionControl(b)||val(b,'ControlName').toLowerCase().includes('button')){
  for(const c of childBlocks(b)){
   if(c.name.toLowerCase()==='subbutton'){imageFields(c);for(const image of childBlocks(c))if(/subimage|glyph|icon/i.test(image.name)||val(image,'ControlName').toLowerCase().includes('imagepanel')){imageFields(image);glyphFields(image)}}
   else if(/subimage|glyph|icon/i.test(c.name)||val(c,'ControlName').toLowerCase().includes('imagepanel')){imageFields(c);glyphFields(c)}
  }
 }
 return out
}
function nativeButtonMaterialPath(key){return key.startsWith('vgui/')?key.slice(5):'../'+key}
function nativeButtonMaterialChoices(value){
 const keys=new Set(Object.keys(preview.images||{}).filter(k=>k.includes('/')&&!k.includes('..')));
 for(const p of Object.keys(db.customAssets||{}))if(/^materials\/.+\.vmt$/i.test(p))keys.add(p.slice(10,-4).toLowerCase());
 const values=[...keys].sort().map(key=>[nativeButtonMaterialPath(key),key]);return values.some(([v])=>v===value)?values:[[value,value||'(empty)'],...values]
}
function nativeButtonUpload(target,png){
 if(target.kind!=='image'||!validSrc(png))throw Error('Choose a supported native button image.');
 nativeActionCurrent(target);
 const id=vrImageId(png),existing=S.visualUploads?.[id];if(existing&&existing!==png)throw Error('Image identifier collision.');
 S.visualUploads={...S.visualUploads,[id]:png};setNativeActionValue(target,id);checkVisualUploads(S);checkAnimatedTextures(S)
}
let nativeButtonArtState='';
function inspectNativeButtonArt(l,host=right){
 const records=nativeButtonArtRows(l);if(!records.length)return false;
 const panel=el('details');panel.open=true;panel.append(el('summary','Native button artwork'),hint('Image states use their existing native material fields. Glyph icons are text/font fields, not fabricated textures.'));
 const imageRows=records.filter(r=>r.kind==='image');
 if(imageRows.length){
  const id=r=>JSON.stringify(r.path)+'|'+r.key,selected=imageRows.find(r=>id(r)===nativeButtonArtState)||imageRows[0];
  panel.append(field('Existing image state',select(imageRows.map(r=>[id(r),r.label]),id(selected),v=>{nativeButtonArtState=v;render()})));
  const imgSrc=S.visualUploads?.[visualTextureId(selected.value)]||stockImage(materialKey(selected.value))?.src;
  if(imgSrc){const img=el('img');img.src=imgSrc;img.alt=selected.label;Object.assign(img.style,{display:'block',width:'64px',height:'64px',objectFit:'contain'});panel.append(img)}
  panel.append(field('Local material',select(nativeButtonMaterialChoices(selected.value).map(([v,label])=>[v,advancedProperties?label:friendlyMaterialLabel(label)]),selected.value,v=>change(()=>{setNativeActionValue(selected,v);checkVisualUploads(S);checkAnimatedTextures(S)},'Native material changed.'))));
  panel.append(btn('Upload PNG / image',()=>chooseControlPng(png=>{if(file(selected.file)!==selected.source||draft){noticeStudio('Native image changed. Choose the file again.',true);return}change(()=>nativeButtonUpload(selected,png),'Native button image replaced.')}),'wide'));
  mountAnimationImport(panel,{label:'Animated artwork',material:selected.value,apply:(frames,fps)=>change(()=>{if(file(selected.file)!==selected.source||draft)throw Error('Native image changed. Reopen the inspector.');const id=registerAnimatedTexture(frames,fps);setNativeActionValue(selected,id);checkVisualUploads(S);checkAnimatedTextures(S)},'Animated native image applied.')});
  nativeActionFieldInfo(selected,panel)
 }
 for(const target of records.filter(r=>r.kind==='glyph'&&(advancedProperties||r.key.toLowerCase()!=='font'))){
  const control=target.key.toLowerCase()==='font'?select([...new Set([target.value,...fonts()])],target.value,v=>change(()=>setNativeActionValue(target,v),'Native glyph font changed.')):input(target.value,v=>change(()=>setNativeActionValue(target,v),'Native glyph text changed.'));
  panel.append(field(target.label,control));nativeActionFieldInfo(target,panel)
 }
 host.append(panel);return true
}

// Contextual gameplay modes: authored native resources with synthetic game state.
// Real map logic, player counts, enemy waves and economy are owned by TF2.
const contextModeNames=['PassTime','Arena','MvM'];
const contextModeState={passProgress:56,passPower:64,passState:'carried',arenaPhase:'playing',blueAlive:5,redAlive:4,mvmPhase:'wave',mvmProgress:65,mvmCurrency:850};
const modeFiles={passBall:UI+'hudpasstimeballstatus.res',passScore:UI+'hudpasstimeteamscore.res',arenaCount:UI+'hudarenaplayercount.res',arenaVS:UI+'hudarenavspanel.res',arenaClock:UI+'hudarenacappointcountdown.res',mvmMain:UI+'hudmannvsmachinestatus.res',mvmWave:UI+'wavestatuspanel.res',mvmEnemy:UI+'enemycountpanel.res',mvmBoss:UI+'tankstatuspanel.res',mvmTank:UI+'tankprogressbar.res',mvmCash:UI+'hudcurrencyaccount.res',mvmWorld:UI+'mvminworldcurrency.res',mvmScore:UI+'mvmscoreboard.res',mvmCredit:UI+'mvmcreditsubpanel.res',mvmSpend:UI+'mvmcreditspendpanel.res'};
const modeFieldPattern=/^(?:xpos|ypos|wide|tall|zpos|visible|enabled|alpha|pin_to_sibling|pin_to_sibling_corner|pin_corner_to_sibling|font|labeltext|textalignment|textinset[xy]|image|drawcolor|scaleimage|tileimage|fillcolor|paintbackground(?:type)?|paintborder|border(?:_[a-z]+)?|[a-z0-9_]*(?:fgcolor|bgcolor)(?:_override)?|src_corner_width|src_corner_height|draw_corner_width|draw_corner_height|color_[a-z0-9_]+|[a-z0-9_]+_minmode|count_ypos|count_offset|count_bg_min_width|support_label_yoffset|width_spacer|verbose|normal_height|verbose_height(?:_no_numbers)?)$/i;
const modeSpec={PassTime:[{id:'ball',file:modeFiles.passBall,frame:'HudPasstimeBallStatus',label:'Ball / track'},{id:'score',file:modeFiles.passScore,frame:'HudTeamScore',label:'Team scores'}],Arena:[{id:'arenaCount',file:modeFiles.arenaCount,layout:'HudArenaPlayerCount',label:'Alive players'},{id:'arenaClock',file:modeFiles.arenaClock,layout:'HudArenaCapPointCountdown',label:'Capture countdown'},{id:'arenaVS',file:modeFiles.arenaVS,layout:'HudArenaVsPanel',label:'Pre-round versus'}],MvM:[{id:'mvmMain',file:modeFiles.mvmMain,layout:'HudMannVsMachineStatus',only:['WaveStatusPanel','BossStatusPanel','InWorldCurrencyPanel'],label:'Wave / boss position'},{id:'mvmWave',file:modeFiles.mvmWave,owner:'WaveStatusPanel',label:'Wave progress'},{id:'mvmEnemy',file:modeFiles.mvmEnemy,owner:'WaveStatusPanel',frame:'EnemyCountPanel',label:'Shared enemy tile'},{id:'mvmBoss',file:modeFiles.mvmBoss,owner:'BossStatusPanel',label:'Boss background'},{id:'mvmTank',file:modeFiles.mvmTank,owner:'BossStatusPanel',frame:'TankProgressBar',label:'Shared boss bar'},{id:'mvmCash',file:modeFiles.mvmCash,layout:'CurrencyStatusPanel',label:'Player credits'},{id:'mvmWorld',file:modeFiles.mvmWorld,owner:'InWorldCurrencyPanel',label:'Credits in world'},{id:'mvmScore',file:modeFiles.mvmScore,label:'Scoreboard'},{id:'mvmCredit',file:modeFiles.mvmCredit,label:'Shared credit summary'},{id:'mvmSpend',file:modeFiles.mvmSpend,label:'Shared credit spending'}]};
const modeKeys=b=>[...new Set((b?.entries||[]).filter(e=>e.type==='pair'&&modeFieldPattern.test(e.key)&&!/\$_disabled_|LINUX|OSX|PS3|X360/i.test(e.condition||'')).map(e=>e.key))];
const modeWrapper=f=>db.files[f]?childBlocks(tree(f))[0]:null;
const modeChildPath=(node,path)=>path.reduce((b,i)=>childBlocks(b)[i],node);
const modePathNode=(file,path)=>modeChildPath(modeWrapper(file),path);
function contextModeSpec(l){return modeSpec[l[6]?.page]?.find(s=>s.id===l[6]?.spec)}
function modeRuntimeXY(b,spec){return !!b&&((spec==='ball'&&/^(?:ProgressBallIcon|ProgressSelfPlayerIcon|ProgressBallCarrierName|playericon\d+|Goal(?:Blue|Red)\d+)$/i.test(b.name))||(spec==='mvmEnemy'&&b.name==='EnemyCountPanel')||(spec==='mvmTank'&&b.name==='TankProgressBar')||(spec==='mvmWave'&&b.name==='Background'))}
function contextModeRows(page){
 const out=[];for(const spec of modeSpec[page]||[]){const wrapper=modeWrapper(spec.file);if(!wrapper)continue;
  if(spec.layout){const root=modeWrapper(LAY),idx=childBlocks(root).findIndex(b=>b.name===spec.layout);if(idx>=0&&!out.some(l=>l[1]===LAY&&l[2]===spec.layout)){const b=childBlocks(root)[idx];out.push([spec.label+' / native panel position',LAY,b.name,'modeRoot','',modeKeys(b),{page,spec:spec.id,path:[idx]}])}}
  function visit(parent,path=[],label=[]){childBlocks(parent).forEach((b,i)=>{
   if(spec.only&&path.length===0&&!spec.only.includes(b.name)||/^if_|\$_disabled_|model$|_kv$/i.test(b.name))return;
   // Conditions under a native control are edited through native source; don't duplicate state overrides as independent controls.
   const ctrl=nativeMenuValue(b,'ControlName')||nativeMenuValue(b,'fieldName'),keys=modeKeys(b),here=[...path,i],chain=[...label,b.name];
   if(ctrl&&keys.length){let kind=modeRuntimeXY(b,spec.id)?'modeRuntime':spec.frame===b.name?'modeFrame':'modeNative';
    if(spec.id==='ball'&&/^playericon\d+$/i.test(b.name))return; // identical runtime player placeholders; expose native first representative below.
    if(kind==='modeRuntime')keys.splice(0,keys.length,...keys.filter(k=>spec.id==='mvmWave'&&b.name==='Background'?!/^(?:xpos|wide|tall)(?:_minmode)?$/i.test(k):!/^[xy]pos(?:_minmode)?$/i.test(k)));
    if(spec.id==='mvmMain'&&b.name==='WaveStatusPanel')for(const k of ['count_ypos','count_offset','count_bg_min_width','support_label_yOffset','width_spacer','normal_height','verbose_height','verbose_height_no_numbers','color_normal','color_miniboss'])if(!keys.some(x=>x.toLowerCase()===k.toLowerCase()))keys.push(k);
    out.push([spec.label+' / '+chain.join(' / '),spec.file,b.name,kind,'',keys,{page,spec:spec.id,path:here}]);
   }
   visit(b,here,chain)
  })}visit(wrapper);
  if(spec.id==='ball'){const i=childBlocks(wrapper).findIndex(b=>b.name==='playericon0'),b=childBlocks(wrapper)[i];if(i>=0)out.push(['Ball / track / player icon 0 (sample)',spec.file,b.name,'modeRuntime','',modeKeys(b).filter(k=>!/^[xy]pos/i.test(k)),{page,spec:spec.id,path:[i]}])}
 }return out
}
function contextModePages(){return Object.fromEntries(contextModeNames.map(p=>[p,contextModeRows(p)]))}
function contextModeNode(l){return l?.[6]?.path?modePathNode(l[1],l[6].path):null}
function modeLayoutRect(name){const b=scoreDirect(modeWrapper(LAY),name);return b?nativeMenuLocalRect(b,[0,0,W,H]):[0,0,W,H]}
function modeRootRect(spec){const wrapper=modeWrapper(spec.file);if(spec.layout)return modeLayoutRect(spec.layout);
 if(spec.owner){if(spec.owner==='WaveStatusPanel'&&contextModeState.mvmPhase==='scoreboard'){const score=modeWrapper(modeFiles.mvmScore),b=scoreDirect(score,'WaveStatusPanel');if(b)return nativeMenuLocalRect(b,[(W-600)/2,35,600,400])}const m=modeWrapper(modeFiles.mvmMain),b=scoreDirect(m,spec.owner),parent=modeLayoutRect('HudMannVsMachineStatus'),siblings=childBlocks(m),cache=new Map(),wave=scoreDirect(m,'WaveStatusPanel');if(wave){const r=nativeMenuPinnedRect(wave,parent,siblings);r[3]=modeWaveValue(contextModeState.mvmPhase==='setup'?'verbose_height':'normal_height',contextModeState.mvmPhase==='setup'?65:35)+2;cache.set(wave,r)}return b?nativeMenuPinnedRect(b,parent,siblings,cache):[0,0,W,H]}
 if(spec.id==='mvmScore')return [(W-600)/2,35,600,400];
 if(spec.id==='mvmCredit'||spec.id==='mvmSpend'){const base=modeWrapper(modeFiles.mvmScore),credit=scoreDirect(base,'CreditStatsContainer'),host=credit?nativeMenuLocalRect(credit,[(W-600)/2,35,600,400]):[(W-400)/2,265,400,205],child=scoreDirect(credit,spec.id==='mvmCredit'?'PreviousWaveCreditInfoPanel':'PreviousWaveCreditSpendPanel');return child?nativeMenuLocalRect(child,host):host}
 if(spec.frame){const b=scoreDirect(wrapper,spec.frame);return b?nativeMenuLocalRect(b,[0,0,W,H]):[0,0,W,H]}
 return [0,0,W,H]
}
function modeWaveValue(key,d){const b=scoreDirect(modeWrapper(contextModeState.mvmPhase==='scoreboard'?modeFiles.mvmScore:modeFiles.mvmMain),'WaveStatusPanel');const n=Number(nativeMenuValue(b,key,String(d)));return Number.isFinite(n)?n:d}
function modeEnemyRect(spec,index=0){const host=modeRootRect(spec),root=scoreDirect(modeWrapper(spec.file),'EnemyCountPanel'),base=nativeMenuLocalRect(root,host),count=3,gap=modeWaveValue('count_offset',5),width=base[2],x=host[0]+host[2]/2-(count*width+(count-1)*gap)/2;return [x+index*(width+gap),host[1]+modeWaveValue('count_ypos',32),width,base[3]]}
function modeTemplateRect(spec,index=0){if(spec.id==='mvmEnemy')return modeEnemyRect(spec,index);const host=modeRootRect(spec),b=scoreDirect(modeWrapper(spec.file),spec.frame),r=nativeMenuLocalRect(b,host);return [host[0]+(host[2]-r[2])/2,host[1]+3,r[2],r[3]]}
function modeParentForPath(spec,path){const root=modeWrapper(spec.file);let parent=modeRootRect(spec),owner=root;
 for(const idx of path){const b=childBlocks(owner)[idx];if(!b)break;if(owner===root&&spec.frame===b.name){parent=['mvmEnemy','mvmTank'].includes(spec.id)?modeTemplateRect(spec):parent}else {const r=nativeMenuPinnedRect(b,parent,childBlocks(owner));if(spec.id==='ball'&&b.name==='BallPowerMeterFinalSectionContainer'){const fill=scoreDirect(owner,'BallPowerMeterFillContainer'),fr=nativeMenuLocalRect(fill,parent);r[0]+=fr[2]*.8;r[2]=fr[2]*.2}parent=r}owner=b}return parent
}
function contextModeParent(l){const spec=contextModeSpec(l);if(!spec||l[1]===LAY)return [0,0,W,H];return modeParentForPath(spec,l[6].path.slice(0,-1))}
function modePosition(spec,b,path,copy=0){const root=modeWrapper(spec.file),parent=modeParentForPath(spec,path.slice(0,-1)),owner=modeChildPath(root,path.slice(0,-1));
 if(spec.frame===b.name&&path.length===1)return ['mvmEnemy','mvmTank'].includes(spec.id)?modeTemplateRect(spec,copy):modeRootRect(spec);
 let r=nativeMenuPinnedRect(b,parent,childBlocks(owner));
 if(spec.id==='ball'&&b.name==='BallPowerMeterFinalSectionContainer'){const fill=scoreDirect(owner,'BallPowerMeterFillContainer'),fr=nativeMenuLocalRect(fill,parent);r[0]+=fr[2]*.8;r[2]=fr[2]*.2}
 if(spec.id==='ball'&&modeRuntimeXY(b,spec.id)){
  const lo=scoreDirect(root,'BlueProgressEnd'),hi=scoreDirect(root,'RedProgressEnd'),left=nativeMenuLocalRect(lo,modeRootRect(spec)),right=nativeMenuLocalRect(hi,modeRootRect(spec));
  const progress=contextModeState.passProgress/100,baseX=left[0]+(right[0]-left[0])*progress,baseY=left[1]+(right[1]-left[1])*progress;
  if(b.name==='ProgressBallIcon')r=[baseX-r[2]/2,baseY-r[3]/2,r[2],r[3]];
  else if(b.name==='ProgressSelfPlayerIcon')r=[left[0]+(right[0]-left[0])*.25-r[2]/2,baseY-r[3]/2,r[2],r[3]];
  else if(b.name==='ProgressBallCarrierName')r=[baseX-r[2]/2,baseY-33,r[2],r[3]];
  else if(/^Goal(?:Blue|Red)\d+$/i.test(b.name)){const side=/Blue/i.test(b.name)?left:right;r=[side[0]-r[2]/2,side[1]-r[3]/2,r[2],r[3]]}
  else if(/^playericon/i.test(b.name))r=[left[0]+(right[0]-left[0])*.4-r[2]/2,baseY-r[3]/2,r[2],r[3]]
 }
 if(['mvmEnemy','mvmTank'].includes(spec.id)&&path.length>1&&copy){const base=modeTemplateRect(spec,0),shift=modeTemplateRect(spec,copy);r=[r[0]+shift[0]-base[0],r[1]+shift[1]-base[1],r[2],r[3]]}
 if(spec.id==='mvmWave'&&b.name==='Background'){const host=modeRootRect(spec),w=Math.max(1,modeWaveValue('count_bg_min_width',200)),h=modeWaveValue(contextModeState.mvmPhase!=='wave'?'verbose_height':'normal_height',contextModeState.mvmPhase!=='wave'?65:35);r=[host[0]+(host[2]-w)/2,r[1],w,h]}
 return r
}
function contextModePos(l){const b=contextModeNode(l),spec=contextModeSpec(l);if(!b||!spec)return [0,0,0,0];if(l[1]===LAY)return nativeMenuLocalRect(b,[0,0,W,H]);return modePosition(spec,b,l[6].path)}
function contextModeFixed(l){const b=contextModeNode(l);return !!b&&(l[3]==='modeRuntime'||l[3]==='modeFrame'||!!nativeMenuValue(b,'pin_to_sibling')||l[3]==='modeRoot'||(l[6]?.spec==='mvmMain'&&b.name==='WaveStatusPanel'))}
function contextModeFolder(page,l){return contextModeSpec(l)?.label||'Native mode layout'}
function modeInScenario(spec){const s=contextModeState;
 if(spec.id==='arenaVS')return s.arenaPhase==='preround';if(spec.id==='arenaCount'||spec.id==='arenaClock')return s.arenaPhase!=='preround';
 if(spec.id==='mvmScore'||spec.id==='mvmCredit'||spec.id==='mvmSpend')return s.mvmPhase==='scoreboard';if(spec.id==='mvmEnemy')return s.mvmPhase!=='wave';if(spec.id==='mvmWave')return true;if(spec.id==='mvmBoss'||spec.id==='mvmTank')return s.mvmPhase==='wave';if(spec.id==='mvmMain'||spec.id==='mvmWave'||spec.id==='mvmCash'||spec.id==='mvmWorld')return s.mvmPhase!=='scoreboard';return true
}
function modeVisible(spec,b,path){const id=b.name,s=contextModeState;
 if(spec.id==='ball'){
  if(/^Goal(?:Blue|Red)\d+$/i.test(id))return /0$/.test(id);if(/^playericon\d+$/i.test(id))return id==='playericon0';
  if(/ProgressBallCarrierName/.test(id)&&s.passState!=='carried')return false;if(/^Event(?:Title|Bonus|Detail)Label$/.test(id)&&s.passState!=='stolen')return false;
  if(/Progress(?:BallIcon|SelfPlayerIcon)/.test(id))return true;
 }
 if(spec.id==='mvmWorld'&&id==='CurrencyGood')return false;
 if(spec.id==='mvmMain'&&id==='BossStatusPanel'&&s.mvmPhase!=='wave')return false;
 if(spec.id==='mvmEnemy'&&id==='EnemyCountPanel'||spec.id==='mvmTank'&&id==='TankProgressBar')return true;
 if(spec.id==='mvmEnemy'&&id==='EnemyCountCritImageBG')return false;
 if(!contextVisible(b))return false;
 return true
}
function modeSampleLabel(b,spec,copy=0){const s=contextModeState,label=nativeMenuValue(b,'labelText');const map={bluescore:'1',redscore:'2',blue_alive:String(s.blueAlive),red_alive:String(s.redAlive),capturetime:'8',wave_count:'3 / 6',enemy_count:['15','24','8'][copy]||'8',currency:String(s.mvmCurrency),popfile:'mannworks (sample)',difficultyvalue:'Advanced',header:spec.id==='mvmCredit'?'Previous wave':'Credits spent',creditscollected:'425',creditsmissed:'25',creditbonus:'50',ratingshadow:'A',rating:'A',upgrades:'400',buybacks:'0',bottles:'50',blueleader:'BLU Team',redleader:'RED Team',respecstatus:'',world_currency:'150'};
 if(label.toLowerCase()==='#tf_playingto')return 'Playing to 5';
 if(b.name==='ProgressBallCarrierName')return s.passState==='carried'?'Sample carrier':'';
 if(b.name==='EventTitleLabel')return 'BALL STOLEN';if(b.name==='EventDetailLabel')return 'Sample RED player stole the ball';if(b.name==='EventBonusLabel')return '';
 if(spec.id==='mvmCash'&&/^(?:Currency|CurrencyShadow)$/i.test(b.name))return String(s.mvmCurrency);if(spec.id==='mvmWorld'&&/^(?:CurrencyGood|CurrencyBad|bh_CurrencyBadShadow)$/i.test(b.name))return '150';
 if(/^%.*%$/.test(label))return map[label.slice(1,-1).toLowerCase()]??'';return stockText(label,'')
}
function modeDynamicMaterial(b,spec,copy){if(spec.id==='mvmEnemy'&&b.name==='EnemyCountImage')return 'hud/leaderboard_class_'+['soldier','demo','heavy'][copy%3];if(spec.id==='ball'&&b.name==='ProgressSelfPlayerIcon')return 'passtime/hud/portrait_scout_'+(team==='RED'?'red':'blu');if(spec.id==='ball'&&/^playericon/i.test(b.name))return 'passtime/hud/portrait_soldier_'+(team==='RED'?'blu':'red');return ''}
// Static authored VMT color is applied multiplicatively, as in the actual game material.
const modeVmtColors=new Map();
function modeMaterialTint(key,b){
 const raw=db.customAssets?.['materials/'+key+'.vmt'],old=modeVmtColors.get(key);let rgba=old&&old.raw===raw?old.rgba:null;
 if(raw&&old?.raw!==raw){try{const txt=atob(raw),match=txt.match(/"?\$color"?\s+"([^"\r\n]+)"/i);if(match){const v=match[1].trim(),n=v.replace(/[{}\[\]]/g,'').trim().split(/\s+/).map(Number);if(n.length>=3&&n.every(Number.isFinite)){const normalized=v.startsWith('[');rgba=[...n.slice(0,3).map(x=>Math.max(0,Math.min(255,Math.round(normalized?x*255:x)))),n.length>3?Math.max(0,Math.min(1,normalized?n[3]:n[3]/255)):1]}}}catch{}modeVmtColors.set(key,{raw,rgba})}
 const tint=css(nativeMenuValue(b,'drawcolor'),null);if(!rgba)return tint;
 const c=tint?.match(/^rgba\(([^)]+)\)$/)?.[1].split(',').map(Number);if(c&&c.length===4)rgba=rgba.map((v,i)=>i===3?v*c[i]:Math.round(v*c[i]/255));
 return 'rgba('+rgba.join(',')+')'
}
function modeImage(b,r,key,tint,dynamic=false){
 const img=stockImage(key),sw=px(nativeMenuValue(b,'src_corner_width')),sh=px(nativeMenuValue(b,'src_corner_height'));
 // A replacement may be smaller than inherited stock pixel corner dimensions. A full
 // texture sample preserves authored pixels instead of drawing invalid nine-slice strips.
 if(dynamic||sw*2>=img.width||sh*2>=img.height)sprite(key,r,tint);else panelImage(b,r,'',tint)
}
function modePaint(b,r,spec,copy=0){if(!contextRectOnscreen(r))return;const ctrl=nativeMenuValue(b,'ControlName').toLowerCase(),id=b.name,fill=nativeMenuValue(b,'fillcolor',nativeMenuValue(b,'bgcolor_override',nativeMenuValue(b,'bgcolor'))),border=nativeMenuValue(b,'border');
 if(/avatarimagepanel|modelpanel/.test(ctrl))return;
 if(fill&&nativeMenuValue(b,'paintbackground','1')!=='0')box(...r,css(fill,'rgba(0,0,0,0)'));if(border)drawBorder(border,r);
 const source=nativeMenuValue(b,'image'),key=modeDynamicMaterial(b,spec,copy)||materialKey(source);
 if(source||modeDynamicMaterial(b,spec,copy)){
  if(stockImage(key)){
   const mvm=spec.id==='mvmWave'||spec.id==='mvmTank',fillBar=mvm&&id==='ProgressBar',backgroundBar=mvm&&id==='ProgressBarBG';
   if(fillBar||backgroundBar){const spacer=spec.id==='mvmWave'?modeWaveValue('width_spacer',2):Math.max(0,px(nativeMenuValue(scoreDirect(modeWrapper(spec.file),'TankProgressBar'),'width_spacer','2')));r=[r[0],r[1],Math.max(0,r[2]*(fillBar?contextModeState.mvmProgress/100:1)+spacer),r[3]]}
   const clipped=spec.id==='ball'&&id==='BallPowerMeterFill';
   if(clipped){ctx.save();ctx.beginPath();ctx.rect(r[0],r[1],r[2]*contextModeState.passPower/100,r[3]);ctx.clip()}
   modeImage(b,r,key,modeMaterialTint(key,b),!!modeDynamicMaterial(b,spec,copy));if(clipped)ctx.restore()
  }else if(!/white$/i.test(source)){line(...r,'rgba(220,210,185,0.28)')}else box(r[0],r[1],id==='BallPowerMeterFill'?r[2]*contextModeState.passPower/100:r[2],r[3],css(nativeMenuValue(b,'drawcolor','TanLight')))
 }
 if(ctrl.includes('label')){const v=modeSampleLabel(b,spec,copy);if(v)hudLabel(b,v,r)}
 if(ctrl==='sectionedlistpanel'){
  const [x,y,w,h]=r;const font=nativeMenuValue(b,'font','ScoreboardMedium'),size=fontHeight(font,10),names=['Sample Scout','Sample Soldier','Sample Pyro','Sample Demoman','Sample Engineer','Sample Medic'];
  for(let i=0;i<names.length;i++){const ry=y+18+i*19;if(ry+16>y+h)break;if(i%2===0)box(x,ry,w,18,'rgba(255,255,255,.035)');text(names[i],x+8,ry+8,size,css('TanLight'),w*.6,'left',font);text(String(1000+i*80),x+w*.85,ry+8,size,css('TanLight'),w*.14,'center',font)}
 }
}
function drawContextModePage(cleanView=false){const page=scene,rows=stockPages[page]||contextModeRows(page);drawContextGameBackdrop(page);
 for(const spec of modeSpec[page]||[]){if(!modeWrapper(spec.file))continue;const active=modeInScenario(spec),group=rows.map((l,i)=>({l,i,b:contextModeNode(l)})).filter(x=>x.b&&x.l[6]?.spec===spec.id),selected=group.find(x=>tab===page&&sel===x.i);
  // Inactive scenario controls can be selected in Layers; inspection remains native.
  if(!active){if(!cleanView&&selected){const r=contextModePos(selected.l);if(contextRectOnscreen(r))hit(page,selected.i,...r,true)}continue}
  const draw=(wrapper,path=[],copy=0)=>{const a=childBlocks(wrapper).map((b,i)=>({b,i})).sort((x,y)=>px(nativeMenuValue(x.b,'zpos'))-px(nativeMenuValue(y.b,'zpos'))||((spec.id==='mvmWave'||spec.id==='mvmTank')?(Number(y.b.name==='ProgressBarBG')-Number(x.b.name==='ProgressBarBG')):0));for(const {b,i} of a){
   if(spec.only&&path.length===0&&!spec.only.includes(b.name)||/^if_|\$_disabled_|model$|_kv$/i.test(b.name)||!(nativeMenuValue(b,'ControlName')||nativeMenuValue(b,'fieldName')))continue;
   const p=[...path,i],r=modePosition(spec,b,p,copy),row=group.find(v=>v.l[1]===spec.file&&v.l[6].path.join(',')===p.join(',')),chosen=row&&row.i===sel&&tab===page;
   if(!modeVisible(spec,b,p)){if(!cleanView&&chosen&&contextRectOnscreen(r))hit(page,row.i,...r,true);continue}
   // Frame and generated owners control the real child geometry, not a decorative rectangle.
   if(spec.frame!==b.name&&!(spec.id==='mvmMain'))modePaint(b,r,spec,copy);
   if(!cleanView&&row&&copy===0&&contextRectOnscreen(r))hit(page,row.i,...r,chosen);const clip=spec.id==='ball'&&/BallPowerMeter(?:FinalSection|Fill)Container/.test(b.name);if(clip){ctx.save();ctx.beginPath();ctx.rect(...r);ctx.clip()}draw(b,p,copy);if(clip)ctx.restore()
  }};
  if(spec.id==='mvmEnemy'){for(let i=0;i<3;i++)draw(modeWrapper(spec.file),[],i)}else draw(modeWrapper(spec.file));
  if(!cleanView)for(const {l,i} of group.filter(x=>x.l[1]===LAY)){const r=contextModePos(l);if(tab===page&&sel===i&&contextRectOnscreen(r))hit(page,i,...r,true)}
 }
}
function inspectContextMode(l){const page=l[6]?.page||scene,b=contextModeNode(l),spec=contextModeSpec(l),refresh=()=>{render();autosave()};if(!b||!spec)return;
 if(l[3]==='modeRuntime')right.append(hint('TF2 repositions this panel at runtime. Native style/size is editable; its independent canvas X/Y is not exported.'));
 if(contextModeFixed(l)&&l[3]!=='modeRuntime')right.append(hint('Native container or pinned control. Edit the signed source offsets/anchor and native fields.'));
 if(spec.id==='mvmMain'&&b.name==='WaveStatusPanel')right.append(hint('Count spacing, count Y, minimum background width and heights use native CWaveStatusPanel settings. Blank fields use game defaults; the game sizes the background to match the wave.'));
 if(spec.id==='mvmEnemy'||spec.id==='mvmCredit'||spec.id==='mvmSpend')right.append(hint('Shared resource template: changes apply to all generated instances. Preview shows a representative instance only.'));
 if(page==='PassTime')detail.append(title('PASS Time sample'),field('Ball %',input(contextModeState.passProgress,v=>{contextModeState.passProgress=clamp(Number(v),0,100);refresh()},'number',0,100)),field('Power %',input(contextModeState.passPower,v=>{contextModeState.passPower=clamp(Number(v),0,100);refresh()},'number',0,100)),field('Ball event',select([['carried','Carried'],['free','Free'],['stolen','Stolen event']],contextModeState.passState,v=>{contextModeState.passState=v;refresh()})),hint('Actual maps supply goal locations and players. Track marker positions use native anchor controls; ball and power are synthetic preview samples.'));
 else if(page==='Arena')detail.append(title('Arena sample'),field('Phase',select([['playing','Playing'],['preround','Pre-round versus']],contextModeState.arenaPhase,v=>{contextModeState.arenaPhase=v;refresh()})),field('BLU alive',input(contextModeState.blueAlive,v=>{contextModeState.blueAlive=clamp(Math.round(Number(v)),0,32);refresh()},'number',0,32)),field('RED alive',input(contextModeState.redAlive,v=>{contextModeState.redAlive=clamp(Math.round(Number(v)),0,32);refresh()},'number',0,32)),hint('TF2 decides when the alive counts and versus panel are visible. All counts and names are samples.'));
 else detail.append(title('MvM sample'),field('Scenario',select([['wave','Active wave'],['setup','Wave setup / enemies'],['scoreboard','MvM scoreboard']],contextModeState.mvmPhase,v=>{contextModeState.mvmPhase=v;refresh()})),field('Wave %',input(contextModeState.mvmProgress,v=>{contextModeState.mvmProgress=clamp(Number(v),0,100);refresh()},'number',0,100)),field('Credits',input(contextModeState.mvmCurrency,v=>{contextModeState.mvmCurrency=clamp(Math.round(Number(v)),0,99999);refresh()},'number',0,99999)),hint('TF2 creates enemy/boss rows, scoreboard columns and economy values at runtime. The editable resources define their shared native presentation, not actual wave or credits.'))
}
function restoreContextModeState(p){const s=p?.contextModeState||p;if(!s||typeof s!=='object')return;for(const [k,allowed] of Object.entries({passState:['carried','free','stolen'],arenaPhase:['playing','preround'],mvmPhase:['wave','setup','scoreboard']}))if(allowed.includes(s[k]))contextModeState[k]=s[k];for(const [k,max] of Object.entries({passProgress:100,passPower:100,blueAlive:32,redAlive:32,mvmProgress:100,mvmCurrency:99999}))if(Number.isFinite(s[k]))contextModeState[k]=Math.max(0,Math.min(max,s[k]))}

// Native spectator, freeze-cam and round-result scenes. All players, times and scores are representative samples.
const contextRoundNames=['Spectator','Killcam','RoundEnd'];
const roundSpec=UI+'spectator.res',roundTournament=UI+'spectatortournament.res',roundTournamentHealth=UI+'spectatortournamentguihealth.res',
 roundFreeze=UI+'freezepanel_basic.res',roundFreezeHealth=UI+'freezepanelkillerhealth.res',roundWin=UI+'winpanel.res',roundSummary=UI+'hudmatchsummary.res';
let contextRoundState={spectator:'normal',killcam:'normal',round:'win',winner:'red',roster:6,itemCard:false};
const roundFiles={
 Spectator:[[roundSpec,'normal','main'],[roundTournament,'tournament','main'],[roundTournamentHealth,'tournament','health']],
 Killcam:[[roundFreeze,'all','main'],[roundFreezeHealth,'all','health']],
 RoundEnd:[[roundWin,'win','main'],[roundSummary,'summary','main']]
};
const roundFields=/^(?:xpos|ypos|wide|tall|zpos|visible|alpha|enabled|font|textalignment|textinset[xy]|labeltext|image|drawcolor|teambg_[23]|fg_image|bg_image|icon|iconcolor|fillcolor|bgcolor(?:_override)?|fgcolor(?:_override)?|[a-z0-9_]*(?:fgcolor|bgcolor)(?:_override)?|paintbackground|paintbackgroundtype|paintborder|border|scaleimage|tileimage|pin_to_sibling|pin_corner_to_sibling|pin_to_sibling_corner|team[12]_player_(?:base_(?:offset_)?[xy]|delta_[xy])|color_ready|color_notready|linegap|linespacing|[a-z]+_width|spacer|horiz_inset|[a-z0-9_]+_(?:minmode|lodef))$/i;
const roundKeys=b=>[...new Set((b?.entries||[]).filter(e=>e.type==='pair'&&roundFields.test(e.key)&&roundActive(e)).map(e=>e.key))];
const roundActive=b=>!b?.condition||/^\[\$(?:WIN32|WINDOWS)\]$/i.test(b.condition)||/^\[!\$(?:POSIX|LINUX|OSX|X360|PS3)\]$/i.test(b.condition);
const roundValue=(b,k,d='')=>nativeMenuValue(b,k,d);
const roundPath=p=>p.join('.');
const roundScreen=()=>[0,0,W,H];
const roundChildren=(raw,p)=>childBlocks(raw).map((b,i)=>({raw:b,path:[...p,i]}));
const roundTrees=new WeakMap();
// Source custom HUD #base can leave a plain authored override alongside its inherited WIN32 block.
// Merge only this explicit plain/Windows pair for preview, never rewrite the source AST.
function roundEffective(f){
 const t=tree(f);if(roundTrees.has(t))return roundTrees.get(t);
 function visit(candidates){
  const active=candidates.filter(v=>roundActive(v.raw)&&!/^if_|^\$_disabled/i.test(v.raw.name));
  const result=[],used=new Set();
  for(const entry of active){
   if(used.has(entry))continue;
   const peers=active.filter(v=>v.raw.name.toLowerCase()===entry.raw.name.toLowerCase()),plain=peers.find(v=>!v.raw.condition),win=peers.find(v=>!!v.raw.condition);
   const group=plain&&win?[plain,win]:[entry];group.forEach(x=>used.add(x));
   const primary=group[0],pairs=primary.raw.entries.filter(e=>e.type==='pair'),keys=new Set(pairs.filter(roundActive).map(e=>e.key.toLowerCase()));
   for(const extra of group.slice(1))for(const e of extra.raw.entries.filter(e=>e.type==='pair'&&roundActive(e)))if(!keys.has(e.key.toLowerCase())){pairs.push(e);keys.add(e.key.toLowerCase())}
   const sources=group.flatMap(v=>roundChildren(v.raw,v.path));
   // Child overrides inside a merged platform wrapper are plain too. In that case combine
   // same-name inherited children as fallback, keeping the authored raw ordinal.
   let kids;if(group.length>1){
    const childGroups=new Map();for(const v of sources){const key=v.raw.name.toLowerCase();if(!childGroups.has(key))childGroups.set(key,[]);childGroups.get(key).push(v)}
    kids=[];for(const values of childGroups.values()){const a=values[0];if(values.length===2&&!a.raw.condition&&!values[1].raw.condition){
      const inherited={...values[1].raw,condition:'[$WIN32]'};kids.push(...visit([a,{raw:inherited,path:values[1].path}]))
     }else kids.push(...visit(values))}
   }else kids=visit(sources);
   const b={...primary.raw,entries:[...pairs,...kids.map(n=>n.b)]};
   result.push({b,path:primary.path,children:kids})
  }
  return result
 }
 const root=childBlocks(t)[0],r=visit(roundChildren(root,[0]));roundTrees.set(t,r);return r
}
function roundFind(nodes,id){for(const n of nodes){if(n.b.name.toLowerCase()===id.toLowerCase())return n;const v=roundFind(n.children,id);if(v)return v}}
function roundNativeNode(l){let b=tree(l[1]);for(const i of l[6]?.path||[])b=childBlocks(b)[i];return b?.name===l[2]?b:null}
function contextRoundNode(l){return roundNativeNode(l)}
function roundRow(name,f,n,page,variant,source,template=false){
 const l=[name,f,n.b.name,'roundNative','',[],{page,variant,source,template,path:n.path,round:true}];
 l[5]=roundKeys(roundNativeNode(l));if(!l[5].length)return null;
 if(/Avatar|RankModel|RankPanel|ModelPanel|ParticlePanel|DrawingPanel/i.test(n.b.name))l[3]='roundGameOwned';
 return l
}
function roundResourceRows(f,page,variant,source){
 if(!Object.hasOwn(db.files,f))return [];
 const rows=[],prefix=source==='health'?'Health / ':page==='Spectator'?(variant==='tournament'?'Tournament / ':'Normal / '):page==='RoundEnd'?(variant==='summary'?'Match summary / ':'Round result / '):'';
 function walk(nodes,parents=[],template=false){
  for(const n of nodes){
   const b=n.b,id=b.name,member=template||id.toLowerCase()==='playerpanels_kv',control=roundValue(b,'ControlName');
   if((control||member||id==='MainStatsContainer')&&(!/^itemmodelpanel$/i.test(id))){const label=prefix+(member?'Player template / ':'')+id+(parents.includes('FreezePanelBase')?' (Windows)':'');const l=roundRow(label,f,n,page,variant,source,member);if(l)rows.push(l)}
   if(!/^(?:itemmodelpanel|modelpanels_kv|rankmodelpanel)$/i.test(id))walk(n.children,[...parents,id],member)
  }
 }
 walk(roundEffective(f));return rows
}
function roundLayoutRow(page,id,variant='all'){
 if(!Object.hasOwn(db.files,LAY))return null;
 const n=roundEffective(LAY).find(v=>v.b.name.toLowerCase()===id.toLowerCase());
 return n?roundRow(id+' position',LAY,n,page,variant,'layout'):null
}
function contextRoundPages(){
 const pages={};for(const page of contextRoundNames){
  const rows=[];if(page==='Killcam')rows.push(roundLayoutRow(page,'FreezePanel'));
  if(page==='RoundEnd')rows.push(roundLayoutRow(page,'WinPanel','win'),roundLayoutRow(page,'MatchSummary','summary'));
  for(const [f,v,s] of roundFiles[page])rows.push(...roundResourceRows(f,page,v,s));
  pages[page]=rows.filter(Boolean)
 }return pages
}
function roundNum(raw,total,size=0,other=0){
 const s=String(raw||'0');const mixed=s.match(/^([rfc]|[cr]s)?([+-]?(?:\d+(?:\.\d*)?|\.\d+))?([+-])p(\d*\.\d+|\d+)$/i);
 if(mixed)return nativeMenuNum((mixed[1]||'')+(mixed[2]||'0'),total,size,other)+(mixed[3]==='-'?-1:1)*total*+mixed[4];
 return nativeMenuNum(s,total,size,other)
}
function roundLocalRect(b,parent,frame=false){
 const [x,y,pw,ph]=parent,a=roundValue(b,'wide',frame?'f0':'100'),d=roundValue(b,'tall',frame?'f0':'30');
 let w=roundNum(a,pw),h=roundNum(d,ph);if(a.startsWith('o'))w=roundNum(a,pw,0,h);if(d.startsWith('o'))h=roundNum(d,ph,0,w);
 return [x+roundNum(roundValue(b,'xpos'),pw,w),y+roundNum(roundValue(b,'ypos'),ph,h),w,h]
}
function roundRect(n,parent,siblings,seen=new Set(),frame=false){
 const b=n.b,r=roundLocalRect(b,parent,frame),pin=roundValue(b,'pin_to_sibling');
 if(!pin||seen.has(n))return r;
 const sib=siblings.find(c=>c!==n&&(c.b.name.toLowerCase()===pin.toLowerCase()||roundValue(c.b,'fieldName').toLowerCase()===pin.toLowerCase()));
 if(!sib||seen.has(sib))return r;
 const next=new Set(seen);next.add(n);const s=roundRect(sib,parent,siblings,next),a=nativeMenuPinCorner(roundValue(b,'pin_corner_to_sibling'),r[2],r[3]),z=nativeMenuPinCorner(roundValue(b,'pin_to_sibling_corner'),s[2],s[3]);
 const offset=k=>/^[+-]?\d+(?:\.\d+)?$/.test(roundValue(b,k))?+roundValue(b,k):0;
 r[0]=s[0]+z[0]-a[0]-offset('xpos');r[1]=s[1]+z[1]-a[1]-offset('ypos');return r
}
function roundVariant(page){return page==='Spectator'?contextRoundState.spectator:page==='RoundEnd'?(contextRoundState.round==='summary'?'summary':'win'):'all'}
function roundOwnerRect(page,variant){
 const id=page==='Killcam'?'FreezePanel':page==='RoundEnd'?(variant==='summary'?'MatchSummary':'WinPanel'):'';
 const n=id?roundEffective(LAY).find(v=>v.b.name.toLowerCase()===id.toLowerCase()):null;
 return n?roundRect(n,roundScreen(),roundEffective(LAY),new Set(),true):roundScreen()
}
function roundPrimaryFile(page,variant){return page==='Spectator'?(variant==='tournament'?roundTournament:roundSpec):page==='Killcam'?roundFreeze:variant==='summary'?roundSummary:roundWin}
function roundPrimaryFrame(f,host){
 const nodes=roundEffective(f),id=f===roundSpec?'Spectator':f===roundTournament?'specgui':f===roundSummary?'MatchSummary':'';
 const n=id?roundFind(nodes,id):null;
 if(n&&roundValue(n.b,'tall')!=='')return roundRect(n,host,nodes,new Set(),true);return host
}
function roundRosterInstances(n,parent){
 const b=n.b,t=roundFind(n.children,'playerpanels_kv');if(!t)return [];
 const w=roundNum(roundValue(t.b,'wide'),parent[2]),h=roundNum(roundValue(t.b,'tall'),parent[3]),out=[];
 for(const [side,color] of [[1,'blue'],[2,'red']])for(let i=0;i<contextRoundState.roster;i++){
  const p='team'+side+'_player_',off=px(roundValue(b,p+'base_offset_x')),x=(off?parent[2]/2+off:px(roundValue(b,p+'base_x')))+i*px(roundValue(b,p+'delta_x')),y=px(roundValue(b,p+'base_y'))+i*px(roundValue(b,p+'delta_y'));
  const spec=color==='blue'?6-i:7+i;
  out.push({r:[parent[0]+x,parent[1]+y,w,h],color,i,hp:[125,170,175,95,150,80][i%6],maxHp:[125,200,175,175,150,125][i%6],classId:[1,3,4,4,5,8][i%6],specIndex:spec>0&&spec<=12?spec:0,name:'Player '+(color==='blue'?i+1:i+contextRoundState.roster+1)})
 }
 return out
}
function roundHealthHost(page,variant,source){
 const f=roundPrimaryFile(page,variant),layout=roundLayout(f,page,variant),name=page==='Killcam'?'FreezePanelHealth':'HealthIcon';
 const n=roundFind(roundEffective(f),name),r=n&&layout.rects.get(roundPath(n.path));return r||[0,0,0,0]
}
function roundLayout(f,page,variant){
 const nodes=roundEffective(f),rects=new Map(),parents=new Map(),items=[],isHealth=f===roundFreezeHealth||f===roundTournamentHealth,host=isHealth?roundHealthHost(page,variant):roundPrimaryFrame(f,roundOwnerRect(page,variant)),primary=f===roundSpec?'spectator':f===roundTournament?'specgui':f===roundSummary?'matchsummary':'';
 function walk(values,parent,ancestors=[],template=false){
  for(const n of values){
   const b=n.b,id=b.name,lower=id.toLowerCase(),frame=!ancestors.length&&lower===primary,member=template||lower==='playerpanels_kv';
   let r=frame?host:roundRect(n,parent,values);
   if(f===roundSummary&&/^(?:Blue|Red)TeamPanel$/.test(id))r[0]=parent[0]; // HudMatchSummary_SlideInPanels ends at x=0.
   if(/^(?:itempanel)$/i.test(id)){r[0]=W-10-r[2];r[1]=H-12-r[3]} // SDK positions inspected item card bottom-right.
   if(f===roundFreeze&&id==='FreezeLabelKiller'){
    const avatar=values.find(v=>v.b.name==='AvatarImage');if(avatar)r[0]=roundRect(avatar,parent,values)[0]; // no avatar in sample.
   }
   if(lower==='playerpanels_kv'){const owner=ancestors.at(-1),first=owner&&roundRosterInstances(owner,parent)[0];if(first)r=first.r}
   const k=roundPath(n.path);rects.set(k,r);parents.set(k,parent);items.push({n,r,parent,ancestors,template:member,frame});
   walk(n.children,r,[...ancestors,n],member)
  }
 }
 walk(nodes,host);return {rects,parents,items,host}
}
function contextRoundParent(l){
 const {page,variant,source,path}=l[6];if(source==='layout')return roundScreen();return roundLayout(l[1],page,variant).parents.get(roundPath(path))||roundScreen()
}
function contextRoundPos(l){
 const {page,variant,source,path}=l[6];if(source==='layout'){const n={b:roundNativeNode(l)};return roundRect(n,roundScreen(),[n],new Set(),true)}
 return roundLayout(l[1],page,variant).rects.get(roundPath(path))||[0,0,0,0]
}
function contextRoundFixed(l){
 const b=roundNativeNode(l),id=l[2],m=l[6];
 return m.template||m.source==='health'||l[3]==='roundGameOwned'||!!roundValue(b,'pin_to_sibling')||/^(?:Spectator|specgui|MatchSummary|itempanel|BlueTeamPanel|RedTeamPanel|FreezeLabelKiller)$/i.test(id)
}
function roundStateVisible(item,f){
 const {n,ancestors,frame}=item,b=n.b,id=b.name,lower=id.toLowerCase(),parentNames=ancestors.map(v=>v.b.name.toLowerCase());
 if(frame||/^(?:freezePanel|playerpanels_kv)$/i.test(id))return false;
 if(/avatar|rankpanel|rankmodel|particlepanel|drawingpanel|badge/i.test(id))return false;
 if(parentNames.some(v=>/rankpanel|rankmodel/.test(v))||lower==='spectator_extras')return false;
 const liveCard=lower==='itempanel'||parentNames.includes('itempanel');
 if(liveCard){if(!contextRoundState.itemCard||contextRoundState.round==='summary'&&f===roundSummary)return false;if(lower==='itempanel')return true}
 if(f===roundFreeze){
  if(lower.includes('nemesis')||parentNames.includes('nemesissubpanel')){if(contextRoundState.killcam!=='nemesis')return false;if(lower==='nemesislabel2')return false}
  if(lower.includes('screenshot')||parentNames.includes('screenshotpanel'))return false
 }
 if(f===roundWin){
  if(/^advancingteamlabel/i.test(id))return contextRoundState.round==='advancing'&&contextVisible(b);
  if(/^winningteamlabel/i.test(id)&&contextRoundState.round==='advancing')return false;
  if((lower==='teamscorespanel'||parentNames.includes('teamscorespanel'))&&contextRoundState.round==='advancing')return false
 }
 if(f===roundSummary){
  if(/teamwinner/i.test(id)||/teamlabel/i.test(id)||/leaderavatar/i.test(id))return false;
  if(['statsbgpanel','statslabelpanel'].includes(lower))return contextVisible(b,true);
 }
 if(['buybacklabel','readybg','readyimage','respawntime'].includes(lower))return false;
 return contextVisible(b)&&!ancestors.some(a=>!contextVisible(a.b)&&!['playerpanels_kv','specgui','matchsummary','mainstatscontainer','statslabelpanel','statspanel',...(liveCard?['itempanel']:[])].includes(a.b.name.toLowerCase()))
}
function roundSampleLabel(b,f,d={}){
 const id=b.name.toLowerCase(),value=roundValue(b,'labelText'),win=contextRoundState.winner==='blue'?'BLU':'RED';
 const dynamic={reinforcementslabel:'Respawn in 8 seconds',maplabel:'Map: ctf_2fort',switchcammodekeylabel:'SPACE',cycletargetfwdkeylabel:'MOUSE1',cycletargetrevkeylabel:'MOUSE2',tiplabel:'Tip: Stay near your teammates.',freezelabel:contextRoundState.killcam==='nemesis'?'Your nemesis':'Killed by',freezelabelkiller:'Sample player',freezelabelkiller2:'Sample player',nemesislabel:'Your nemesis',winningteamlabel:contextRoundState.round==='stalemate'?'STALEMATE':win+' wins',advancingteamlabel:win+' advances',winreasonlabel:contextRoundState.round==='stalemate'?'Time expired':'Captured all control points',detailslabel:'',topplayerslabel:contextRoundState.round==='stalemate'?'Top players':win+' MVPs',blueteamlabel:'BLU',redteamlabel:'RED',blueteamscore:'2',redteamscore:'3',playername:d.name||'',specindex:d.specIndex?String(d.specIndex):'',chargeamount:d.classId===5?'55%':'',respawntime:'',playerstatushealthvalue:String(d.hp??125)};
 const base=id.replace(/dropshadow$/,'');if(Object.hasOwn(dynamic,base))return dynamic[base];
 const match=id.match(/^(?:killstreak)?player(\d+)(name|class|score)$/);if(match){const idx=+match[1]-1;return match[2]==='name'?['Sample Scout','Sample Soldier','Sample Medic'][idx%3]:match[2]==='class'?['Scout','Soldier','Medic'][idx%3]:String([18,12,8][idx%3])}
 if(id.endsWith('medalvalue'))return '0';
 if(id==='itemlabel'&&contextRoundState.itemCard)return 'Sample player’s item';
 const vars={...dynamic,killername:'Sample player',nemesisname:'Your nemesis',nemesisadvice:'',tip:dynamic.tiplabel,playername:d.name||'',health:String(d.hp??125),blue: 'BLU',red:'RED',blueteamname:'BLU',redteamname:'RED'};
 if(/%[a-z0-9_]+%/i.test(value))return value.replace(/%([a-z0-9_]+)%/gi,(_,k)=>vars[k.toLowerCase()]??'');
 return stockText(value,'')
}
function roundDrawNative(item,f,d={}){
 const {n,r,frame}=item,b=n.b,id=b.name,lower=id.toLowerCase();if(!contextRectOnscreen(r)||!roundStateVisible(item,f))return false;
 const a=Number(roundValue(b,'alpha','255'));ctx.save();ctx.globalAlpha*=Number.isFinite(a)?clamp(a,0,255)/255:1;
 const fill=roundValue(b,'fillcolor'),bg=roundValue(b,'bgcolor_override',roundValue(b,'bgcolor')),control=roundValue(b,'ControlName').toLowerCase();
 if(fill)box(...r,css(fill,'rgba(0,0,0,0)'));else if(bg&&roundValue(b,'paintbackground','1')!=='0')box(...r,css(bg,'rgba(0,0,0,0)'));
 else if(f===roundSpec&&['topbar','bottombarblank'].includes(lower))box(...r,css('Panel.BgColor','#000000'));
 let border=roundValue(b,'border');if(f===roundWin&&['winpanelbgborder','bluescorebg','redscorebg'].includes(lower)){
  // CTFWinPanel sets the native scheme border using the winning team.
  if(lower==='winpanelbgborder')border=contextRoundState.round==='stalemate'?'TFFatLineBorder':'TFFatLineBorder'+(contextRoundState.winner==='blue'?'Blue':'Red')+'BG';
  else border='TFFatLineBorder'+(lower==='bluescorebg'?'Blue':'Red')+'BG'
 }
 if(border)drawBorder(border,r);
 if(control==='ctfclassimage'&&d.classId){
  // CTFPlayerPanel::Update uses the live class portrait's _alpha material, not the opaque menu image.
  const stem=(db.names[d.classId]||'Scout').toLowerCase(),k='vgui/class_portraits/'+stem+(d.color==='blue'?'_blue':'')+'_alpha';
  if(stockImage(k))sprite(k,r)
 }
 else if(/playerstatushealthimage$/.test(lower)){
  // CTFHealthPanel::Paint shows only the bottom health fraction of the material.
  const fraction=Math.min(1,Math.max(0,(d.hp??125)/(d.maxHp??125)));
  if(stockImage('hud/health_color')&&fraction>0){ctx.save();ctx.beginPath();ctx.rect(r[0],r[1]+r[3]*(1-fraction),r[2],r[3]*fraction);ctx.clip();sprite('hud/health_color',r);ctx.restore()}
 }
 else if(roundValue(b,'image')){const side=d.color||(f===roundFreeze?'blue':contextRoundState.winner);panelImage(b,r,side)}
 if(control.includes('label')){const text=roundSampleLabel(b,f,d);if(text)hudLabel(b,text,r)}
 ctx.restore();return !frame
}
function roundDrawHealth(f,parent,d,collect){
 if(!Object.hasOwn(db.files,f)||!contextRectOnscreen(parent))return;
 // VGUI clips children to their HealthIcon parent. Depleting HUD variants use a
 // deliberately enormous health sprite which must not leak into adjacent labels.
 ctx.save();ctx.beginPath();ctx.rect(...parent);ctx.clip();
 try{
  for(const n of [...roundEffective(f)].sort((a,b)=>px(roundValue(a.b,'zpos'))-px(roundValue(b.b,'zpos')))){
   if(/bonus|buildingstatushealth/i.test(n.b.name))continue;
   const r=roundRect(n,parent,roundEffective(f)),item={n,r,ancestors:[],frame:false};
   if(roundDrawNative(item,f,d)){
    const x=Math.max(r[0],parent[0]),y=Math.max(r[1],parent[1]),w=Math.min(r[0]+r[2],parent[0]+parent[2])-x,h=Math.min(r[1]+r[3],parent[1]+parent[3])-y;
    if(w>0&&h>0)collect(f,n,[x,y,w,h])
   }
  }
 }finally{ctx.restore()}
}
function drawContextRoundPage(cleanView){
 matchBackdrop();const page=scene,variant=roundVariant(page),f=roundPrimaryFile(page,variant);
 if(!Object.hasOwn(db.files,f))return;
 const layout=roundLayout(f,page,variant),rows=stockPages[page];
 const collect=(file,n,r)=>{if(cleanView)return;const i=rows.findIndex(l=>l[1]===file&&roundPath(l[6].path)===roundPath(n.path));if(i>=0&&contextRectOnscreen(r))hit(page,i,...r,tab===page&&sel===i)};
 const items=layout.items;
 // Whole scene's native top-level stacking and nested control hierarchy.
 const renderLevel=(ancestors=[])=>{
  const children=items.filter(o=>o.ancestors.length===ancestors.length&&o.ancestors.every((v,i)=>v===ancestors[i])&&!o.template).sort((a,b)=>px(roundValue(a.n.b,'zpos'))-px(roundValue(b.n.b,'zpos')));
  for(const o of children){
   if(roundDrawNative(o,f))collect(f,o.n,o.r);
   if(f===roundFreeze&&o.n.b.name==='FreezePanelHealth'&&roundStateVisible(o,f))roundDrawHealth(roundFreezeHealth,o.r,{hp:125},collect);
   renderLevel([...ancestors,o.n])
  }
 };
 renderLevel();
 if(f===roundTournament){
  const gui=roundFind(roundEffective(f),'specgui'),tpl=gui&&roundFind(gui.children,'playerpanels_kv');
  if(tpl)for(const d of roundRosterInstances(gui,layout.host)){
   ctx.save();ctx.beginPath();ctx.rect(...d.r);ctx.clip();
   // CTFPlayerPanel::UpdateBorder selects the team scheme border at runtime.
   drawBorder('TFFatLineBorder'+(d.color==='blue'?'Blue':'Red')+'BG',d.r);
   for(const n of [...tpl.children].sort((a,b)=>px(roundValue(a.b,'zpos'))-px(roundValue(b.b,'zpos')))){
    const r=roundRect(n,d.r,tpl.children),item={n,r,ancestors:[tpl],frame:false};
    if(roundDrawNative(item,f,d))collect(f,n,r);
    if(n.b.name==='HealthIcon'&&roundStateVisible(item,f))roundDrawHealth(roundTournamentHealth,r,d,collect)
   }
   ctx.restore();collect(f,tpl,d.r)
  }
 }
 if(!cleanView&&tab===page){const l=rows[sel];if(l?.[6]?.source==='layout')hit(page,sel,...contextRoundPos(l),true)}
}
function inspectContextRound(l){
 const page=l[6].page,variant=l[6].variant;
 const set=(k,v)=>{
  const prior=roundVariant(page);contextRoundState[k]=v;const next=roundVariant(page);
  if(next!==prior&&tab===page&&variant!=='all'&&variant!==next){const i=stockPages[page].findIndex(x=>x[6]?.variant===next&&x[6]?.source==='main');if(i>=0)sel=i}
  render();autosave()
 };
 const controls=[];
 if(page==='Spectator'){
  controls.push(field('Spectator sample',select([['normal','Normal spectator'],['tournament','Tournament team rosters']],contextRoundState.spectator,v=>set('spectator',v))));
  if(contextRoundState.spectator==='tournament')controls.push(field('Team size (sample)',select([[6,'6 players'],[9,'9 players'],[12,'12 players']],contextRoundState.roster,v=>set('roster',+v))))
 }
 if(['Spectator','Killcam'].includes(page))controls.push(field('Inspected item',select([['off','Hidden'],['on','Native card only']],contextRoundState.itemCard?'on':'off',v=>set('itemCard',v==='on'))));
 if(page==='Killcam')controls.push(field('Death sample',select([['normal','Killed by'],['nemesis','Nemesis']],contextRoundState.killcam,v=>set('killcam',v))));
 if(page==='RoundEnd')controls.push(field('Round state',select([['win','Team wins'],['stalemate','Stalemate'],['advancing','Team advances'],['summary','Match summary']],contextRoundState.round,v=>set('round',v))),field('Winning team',select([['red','RED'],['blue','BLU']],contextRoundState.winner,v=>set('winner',v))));
 detail.append(row(...controls));
 if(variant!=='all'&&variant!==roundVariant(page))right.append(btn('Preview this resource state',()=>set(page==='Spectator'?'spectator':'round',variant==='normal'?'normal':variant),'wide'));
 if(l[6].template)right.append(hint('This is a native shared roster template. Geometry changes affect every repeated player; drag is disabled because the game supplies each row’s position.'));
 if(l[3]==='roundGameOwned')right.append(hint('Game-owned content: live avatars, model, rank, particle effects and item descriptions cannot be simulated or exported as game data.'));
 right.append(hint(page==='RoundEnd'?'Representative result values; match-summary animation starts off-screen and ends in the shown position. Live list rows, medals/rank and avatars are engine-owned.':page==='Spectator'?'Sample spectator overlay. Team names, health and class portraits are synthetic samples; inspected item content and live camera/bindings are game-owned.':'Sample native Windows freeze panel; no live opponent avatar, equipped items or death camera content.'))
}
function restoreContextRoundState(saved){
 if(!saved||typeof saved!=='object')return;
 if(['normal','tournament'].includes(saved.spectator))contextRoundState.spectator=saved.spectator;
 if(['normal','nemesis'].includes(saved.killcam))contextRoundState.killcam=saved.killcam;
 if(['win','stalemate','advancing','summary'].includes(saved.round))contextRoundState.round=saved.round;
 if(['red','blue'].includes(saved.winner))contextRoundState.winner=saved.winner;
 if([6,9,12].includes(saved.roster))contextRoundState.roster=saved.roster;
 if(saved.itemCard===true||saved.itemCard===false)contextRoundState.itemCard=saved.itemCard
}
function contextRoundFolder(page,l){
 const m=l[6];if(m.source==='layout')return 'Native panel position';if(m.source==='health')return 'Shared health template';if(m.template)return 'Tournament player template';
 if(page==='Spectator')return m.variant==='tournament'?'Tournament frame & controls':'Normal spectator';
 if(page==='Killcam')return /nemesis/i.test(l[2])?'Nemesis panel':/item/i.test(l[2])?'Inspected item template':'Freeze panel';
 return m.variant==='summary'?'Match summary':'Round result & MVPs'
}


// Distinct game-owned contextual panels. All sample states are preview-only.
const contextSpecialNames=['EngineerStatus','SpyDisguise','ItemPickup'];
const specialBuildingFiles=['hud_obj_sentrygun','hud_obj_dispenser','hud_obj_tele_entrance','hud_obj_tele_exit'].map(x=>UI+x+'.res');
const specialBuildingLabels=['Sentry','Dispenser','Teleporter entrance','Teleporter exit'];
const specialSpyFile=UI+'disguise_menu/hudmenuspydisguise.res',specialPickupFile=UI+'econ/itempickuppanel.res';
const specialClasses=['scout','soldier','pyro','demoman','heavy','engineer','medic','sniper','spy'];
const specialClassNames=['Scout','Soldier','Pyro','Demoman','Heavy','Engineer','Medic','Sniper','Spy'];
const specialSpyItem=(side,slot)=>UI+'disguise_menu/'+specialClasses[slot]+'_'+side+'.res';
let contextSpecialState={buildings:['running','running','building','absent'],levels:[3,2,1,1],sampleBuilding:0,spyTeam:'red',spyGroup:false,spyGroupIndex:-1,pickup:'multiple'};
const specialBuildingStates=['absent','building','running','alert'];
function restoreContextSpecialState(v){
 if(!v||typeof v!=='object')return;
 contextSpecialState.buildings=Array.from({length:4},(_,i)=>specialBuildingStates.includes(v.buildings?.[i])?v.buildings[i]:contextSpecialState.buildings[i]);
 contextSpecialState.levels=Array.from({length:4},(_,i)=>[1,2,3].includes(v.levels?.[i])?v.levels[i]:contextSpecialState.levels[i]);
 if(Number.isInteger(v.sampleBuilding)&&v.sampleBuilding>=0&&v.sampleBuilding<4)contextSpecialState.sampleBuilding=v.sampleBuilding;
 if(['red','blue'].includes(v.spyTeam))contextSpecialState.spyTeam=v.spyTeam;if(typeof v.spyGroup==='boolean')contextSpecialState.spyGroup=v.spyGroup;if([-1,0,1,2].includes(v.spyGroupIndex))contextSpecialState.spyGroupIndex=v.spyGroupIndex;
 if(['single','multiple','discarded','achievement'].includes(v.pickup))contextSpecialState.pickup=v.pickup
}
function specialPathNode(treeNode,path){
 let b=treeNode;for(const e of path||[]){b=childBlocks(b).filter(x=>x.name.toLowerCase()===e.name.toLowerCase())[e.ordinal];if(!b)return null}return b
}
const contextSpecialNode=l=>l&&db.files[l[1]]?specialPathNode(tree(l[1]),l[6]?.path):null;
function specialPathChildren(b,path=[]){
 const counts=new Map();return childBlocks(b).map(c=>{const key=c.name.toLowerCase(),ordinal=counts.get(key)||0;counts.set(key,ordinal+1);return {b:c,path:[...path,{name:c.name,ordinal}]}})
}
const specialWindows=b=>!/(?:LINUX|OSX|PS3|X360|!\$WIN|\$_disabled_)/i.test(b.condition||'');
const specialPropertyKeys=b=>[...new Set([...contextKVKeys(b),...(b?.entries||[]).filter(e=>e.type==='pair'&&/^(?:modelpanels_(?:spacing|width|height|ypos)|model_(?:xpos|ypos|wide|tall|center_[xy])|text_(?:xpos|ypos|wide|tall|center|forcesize)|inventory_image_type|hide_collection_panel|name_only|model_only|image_\w+)$/i.test(e.key)&&pcs(b,e.key).length).map(e=>e.key)])];
function contextSpecialPages(){
 const pages=Object.fromEntries(contextSpecialNames.map(p=>[p,[]]));
 const add=(page,f,b,path,kind,meta={},name=b.name,filter=null)=>{
  if(!b||!specialWindows(b))return;
  const keys=specialPropertyKeys(b).filter(k=>!filter||filter(k));if(!keys.length)return;
  pages[page].push([name,f,b.name,kind,'',keys,{page,path,...meta}])
 };
 const root=(page,id)=>{const a=specialPathChildren(tree(LAY))[0];if(!a)return;const p=specialPathChildren(a.b,a.path).find(x=>x.b.name===id);if(p)add(page,LAY,p.b,p.path,'specialRoot',{},page==='EngineerStatus'?'Building status position':'Disguise menu position')};
 const scan=(page,f,meta={},prefix='')=>{
  if(!db.files[f])return;const a=specialPathChildren(tree(f))[0];if(!a)return;
  function visit(b,path){for(const x of specialPathChildren(b,path)){
   if(!specialWindows(x.b)||/^if_|^\$/i.test(x.b.name))continue;
   const id=x.b.name,ctrl=nativeMenuValue(x.b,'ControlName');
   if(page==='EngineerStatus'&&id==='BuildingStatusItem')add(page,f,x.b,x.path,'specialBuildingRoot',meta,prefix+' / Card size',k=>!/^(?:xpos|ypos|visible)/i.test(k));
   else if(page==='ItemPickup'&&id==='item_pickup')add(page,f,x.b,x.path,'specialPickupRoot',meta,'Pickup frame & shared card geometry',k=>!/^(?:xpos|ypos|wide|tall|visible)/i.test(k));
   else if(page==='ItemPickup'&&['modelpanelskv','itemmodelpanel'].includes(id.toLowerCase()))add(page,f,x.b,x.path,'specialPickupTemplate',meta,id==='modelpanelskv'?'Shared item card style':'Item image style');
   else if(ctrl&&(nativeMenuValue(x.b,'wide')!==''&&nativeMenuValue(x.b,'tall')!==''))add(page,f,x.b,x.path,'specialNative',meta,(prefix?prefix+' / ':'')+id,(page==='EngineerStatus'&&/^(?:BuiltPanel|NotBuiltPanel|RunningPanel|BuildingPanel|Icon_(?:Sentry|Upgrade)_\d|WrenchIcon|SapperIcon|AlertTray|Health|Background)$/i.test(id)||page==='SpyDisguise'&&/^class_item_|^Number(?:Label|Bg)/i.test(id))?k=>!/^visible$|^icon$/i.test(k):null);
   visit(x.b,x.path)
  }}visit(a.b,a.path)
 };
 root('EngineerStatus','BuildingStatus_Engineer');
 specialBuildingFiles.forEach((f,slot)=>scan('EngineerStatus',f,{slot},specialBuildingLabels[slot]));
 root('SpyDisguise','HudMenuSpyDisguise');
 scan('SpyDisguise',specialSpyFile);
 for(const side of ['red','blue'])for(let slot=0;slot<9;slot++)scan('SpyDisguise',specialSpyItem(side,slot),{side,slot},side.toUpperCase()+' / '+specialClassNames[slot]);
 scan('ItemPickup',specialPickupFile);
 return pages
}
const specialScreen=()=>[0,0,W,H];
const specialRoot=(page)=>findBlock(tree(LAY),page==='EngineerStatus'?'BuildingStatus_Engineer':'HudMenuSpyDisguise');
function specialRootRect(page){const b=specialRoot(page);return b?nativeMenuLocalRect(b,specialScreen()):specialScreen()}
function specialBuildingRect(slot){
 const p=specialRootRect('EngineerStatus');let y=p[1]+9;for(let i=0;i<slot;i++){const b=findBlock(tree(specialBuildingFiles[i]),'BuildingStatusItem');y+=px(nativeMenuValue(b,'tall','31'))}
 const b=findBlock(tree(specialBuildingFiles[slot]),'BuildingStatusItem');return [p[0]+9,y,px(nativeMenuValue(b,'wide','150')),px(nativeMenuValue(b,'tall','31'))]
}
function specialSpySlotRect(side,slot){const wrapper=childBlocks(tree(specialSpyFile))[0],siblings=childBlocks(wrapper),b=siblings.find(x=>x.name.toLowerCase()==='class_item_'+side+'_'+(slot+1));return b?nativeMenuPinnedRect(b,specialRootRect('SpyDisguise'),siblings):[0,0,0,0]}
const specialPickupRoot=()=>findBlock(tree(specialPickupFile),'item_pickup');
function specialPickupCardRect(index=0){const b=specialPickupRoot(),w=px(nativeMenuValue(b,'modelpanels_width','500')),h=px(nativeMenuValue(b,'modelpanels_height','260')),spacing=px(nativeMenuValue(b,'modelpanels_spacing','40'));return [W/2-w/2+index*(w+spacing),px(nativeMenuValue(b,'modelpanels_ypos','110')),w,h]}
function specialParentAndPos(l){
 const b=contextSpecialNode(l),m=l[6],p=m.page;
 if(!b)return {parent:specialScreen(),rect:[0,0,0,0]};
 if(l[3]==='specialRoot')return {parent:specialScreen(),rect:specialRootRect(p)};
 if(l[3]==='specialBuildingRoot')return {parent:specialRootRect(p),rect:specialBuildingRect(m.slot)};
 if(l[3]==='specialPickupRoot')return {parent:specialScreen(),rect:specialScreen()};
 if(l[3]==='specialPickupTemplate')return {parent:specialScreen(),rect:specialPickupCardRect()};
 let parent=p==='EngineerStatus'?specialBuildingRect(m.slot):p==='SpyDisguise'?(m.side?specialSpySlotRect(m.side,m.slot):specialRootRect(p)):specialScreen(),cur=tree(l[1]);
 for(const [i,e] of m.path.entries()){
  const siblings=childBlocks(cur),node=siblings.filter(x=>x.name.toLowerCase()===e.name.toLowerCase())[e.ordinal];if(!node)break;
  if(i===m.path.length-1)return {parent,rect:nativeMenuPinnedRect(node,parent,siblings)};
  if(i>0&&nativeMenuValue(node,'ControlName')&&nativeMenuValue(node,'wide')!==''&&nativeMenuValue(node,'tall')!=='')parent=nativeMenuPinnedRect(node,parent,siblings);
  cur=node
 }
 return {parent,rect:[0,0,0,0]}
}
const contextSpecialParent=l=>specialParentAndPos(l).parent,contextSpecialPos=l=>specialParentAndPos(l).rect;
function contextSpecialFixed(l){return !l||l[3]!=='specialNative'&&l[3]!=='specialRoot'||!!nativeMenuValue(contextSpecialNode(l),'pin_to_sibling')}
function specialShown(l,b){
 const m=l[6],p=m.page,id=b.name,anc=m.path.map(x=>x.name);
 // Custom HUDs deliberately park unused controls at r-6969. Pin helpers approximate
 // nonliteral offsets, so do not paint those authored offscreen controls at a fake pin origin.
 if(['xpos','ypos'].some(k=>{const v=nativeMenuValue(b,k),n=v.match(/[+-]?\d+(?:\.\d+)?$/);return n&&Math.abs(Number(n[0]))>=6000}))return false;
 if(l[3]==='specialRoot'||l[3]==='specialBuildingRoot'||l[3]==='specialPickupTemplate'||l[3]==='specialPickupRoot')return true;
 if(p==='EngineerStatus'){
  const state=contextSpecialState.buildings[m.slot],level=contextSpecialState.levels[m.slot],active=state!=='absent',running=active&&state!=='building';
  if(anc.includes('NotBuiltPanel'))return !active&&(id==='NotBuiltPanel'||contextVisible(b));
  if(anc.includes('BuiltPanel')&&!active)return false;
  if(anc.includes('BuildingPanel')&&state!=='building'||anc.includes('RunningPanel')&&!running)return false;
  if(['BuiltPanel','BuildingPanel','RunningPanel'].includes(id))return true;
  if(/^Icon_Sentry_\d$/.test(id))return +id.at(-1)===(active?level:1);
  if(/^Icon_Upgrade_\d$/.test(id))return running&&+id.at(-1)===level;
  if(id==='AlertTray'||id==='WrenchIcon')return state==='alert';
  if(id==='SapperIcon')return false;
  if(id==='Health')return active;
  if(/^Upgrade(?:Icon)?$/.test(id)&&level===3)return false;
  if(anc.includes('ChargingPanel'))return false;if(id==='FullyChargedPanel')return running;
 }else if(p==='SpyDisguise'){
  if(m.side&&m.side!==contextSpecialState.spyTeam)return false;
  const item=id.match(/^class_item_(red|blue)_\d+$/);if(item)return item[1]===contextSpecialState.spyTeam;
  if(/^Number(?:Bg|Label)[123]$/.test(id))return contextSpecialState.spyGroup&&contextSpecialState.spyGroupIndex===-1;
  const keyVisible=!contextSpecialState.spyGroup||contextSpecialState.spyGroupIndex===Math.floor((m.slot??0)/3);
  if(m.side&&id==='NumberBg')return keyVisible;
  if(m.side&&id==='NewNumberLabel')return contextSpecialState.spyGroup&&keyVisible;
  if(m.side&&id==='NumberLabel')return !contextSpecialState.spyGroup
 }else if(p==='ItemPickup'){
  const sample=contextSpecialState.pickup;
  if(id==='DiscardedLabel')return sample==='discarded';
  if(/^classimage/i.test(id))return sample==='achievement';
  if(id==='PrevButton'||id==='NextButton')return sample==='multiple';
  if(id==='DiscardButton')return sample!=='discarded';
 }
 // Respect explicit resource visibility and hidden ancestors except runtime-controlled state panels.
 return contextVisible(b)&&!anc.slice(1,-1).some((n,i)=>{const owner=specialPathNode(tree(l[1]),m.path.slice(0,i+2));return owner&&!contextVisible(owner)&&!['BuiltPanel','BuildingPanel','RunningPanel','NotBuiltPanel','FullyChargedPanel','ChargingPanel'].includes(n)})
}
function specialDrawBuilding(l,b,r){
 const m=l[6],state=contextSpecialState.buildings[m.slot],id=b.name,ctrl=nativeMenuValue(b,'ControlName').toLowerCase();
 if(id==='Background'&&/^obj_status_background/.test(nativeMenuValue(b,'icon'))){const icon='obj_status_background'+(m.slot===0?'_tall':'')+'_'+(state==='absent'?'disabled':team==='RED'?'red':'blue');hudIcon(icon,r,css(nativeMenuValue(b,'iconColor'),null));return}
 if(ctrl==='cbuildinghealthbar'){box(...r,css('Black'));box(r[0],r[1]+r[3]*.27,r[2],r[3]*.73,css(state==='alert'?'LowHealthRed':'ProgressOffWhite'));return}
 if(id==='KillsLabel'){hudLabel(b,'3 + 1',r);return}
 if(id==='TimesUsedLabel'){hudLabel(b,'5',r);return}
 contextPaint(b,r,{progress:state==='building'?.55:.72},true)
}
function specialDrawPickupCards(){
 if(contextSpecialState.pickup==='discarded')return;
 const root=specialPickupRoot(),template=scoreDirect(root,'modelpanelskv'),keys=['rocketlauncher','shotgun','shovel'];
 if(!template)return;let count=contextSpecialState.pickup==='multiple'?2:1;
 // Same centered native modelpanels spacing/width/y as CItemPickupPanel::PerformLayout.
 for(let i=0;i<count;i++){const r=specialPickupCardRect(i),[x,y,w,h]=r;
  const bg=nativeMenuValue(template,'bgcolor_override');if(bg)box(...r,css(bg,'rgba(0,0,0,0)'));if(nativeMenuValue(template,'paintborder','1')!=='0')line(...r,css('TanLight'));
  const modelW=px(nativeMenuValue(template,'model_wide','240')),modelH=px(nativeMenuValue(template,'model_tall','160')),mx=x+px(nativeMenuValue(template,'model_xpos','0')),my=nativeMenuValue(template,'model_center_y')==='1'?y+(h-modelH)/2:y+px(nativeMenuValue(template,'model_ypos','0'));
  const key=keys[i],im=art[key]?key:preview.inventory?.[key]?.image;if(im&&stockImage(im)){const a=stockImage(im),s=Math.min(modelW/a.width,modelH/a.height);sprite(im,[mx+(modelW-a.width*s)/2,my+(modelH-a.height*s)/2,a.width*s,a.height*s])}
  else {text(i?'Shotgun':'Rocket Launcher',mx+modelW/2,my+modelH/2,13,css('TanLight'),modelW,'center')}
  const tx=x+px(nativeMenuValue(template,'text_xpos','245')),tw=px(nativeMenuValue(template,'text_wide','230'));text(i?'Shotgun':'Rocket Launcher',tx+tw/2,y+h/2,17,css('TanLight'),tw,'center');text('Sample stock item',tx+tw/2,y+h/2+24,10,css('TanLight'),tw,'center')
 }
}
function drawContextSpecialPage(cleanView=false){
 const page=scene,rows=stockPages[page]||contextSpecialPages()[page]||[];
 if(page==='ItemPickup'){const root=specialPickupRoot();box(0,0,W,H,css(nativeMenuValue(root,'bgcolor_override','46 43 42 255')));specialDrawPickupCards()}
 else{const prior={scene,tab,role,mode};try{scene='Gameplay';tab='Layers';mode='Round';role=page==='EngineerStatus'?9:8;drawGame(true,{skipKinds:page==='EngineerStatus'?['flag','teams','building']:['flag','teams','disguise']})}finally{({scene,tab,role,mode}=prior)}}
 const order=rows.map((l,i)=>({l,i,b:contextSpecialNode(l)})).filter(x=>x.b).sort((a,b)=>{const rank=x=>x.l[3]!=='specialNative'?-100:px(nativeMenuValue(x.b,'zpos'));return rank(a)-rank(b)});
 for(const {l,i,b} of order){
  const r=contextSpecialPos(l),active=tab===page&&sel===i;if(!contextRectOnscreen(r))continue;
  const shown=specialShown(l,b);if(!shown){if(active&&!cleanView)hit(page,i,...r,true);continue}
  if(l[3]==='specialNative'){
   if(page==='EngineerStatus')specialDrawBuilding(l,b,r);
   else if(page==='SpyDisguise'){if(l[6].side&&/^NewNumberLabel$|^NumberLabel$/.test(b.name))hudLabel(b,String(contextSpecialState.spyGroup?l[6].slot%3+1:l[6].slot+1),r);else contextPaint(b,r,{},true)}
   else {const count=contextSpecialState.pickup==='multiple'?2:1,labels={ItemsFoundLabel:stockText(nativeMenuValue(b,'labelText'),'New items acquired').replace(/%numitems%/gi,String(count)),SelectedItemFoundMethodLabel:'You found a new item!',SelectedItemNumberLabel:contextSpecialState.pickup==='multiple'?'1 / 2':'1 / 1',OpenLoadoutButton:'Open loadout'};if(labels[b.name]&&/label/i.test(nativeMenuValue(b,'ControlName')))hudLabel(b,labels[b.name],r);else nativeMenuNode(b,r,labels[b.name]||stockText(nativeMenuValue(b,'labelText'),''),true)}
  }
  if(!cleanView){const [x,y,w,h]=r,left=Math.max(0,x),top=Math.max(0,y),rw=Math.min(W,x+w)-left,rh=Math.min(H,y+h)-top;if(rw>0&&rh>0)hit(page,i,left,top,rw,rh,active)}
 }
}
function inspectContextSpecial(l){
 const page=l[6].page,b=contextSpecialNode(l),refresh=()=>{render();autosave()};if(!b)return;
 if(page==='EngineerStatus'){
  const i=contextSpecialState.sampleBuilding;
  detail.append(field('Building',select(specialBuildingLabels.map((label,j)=>[String(j),label]),String(i),v=>{const n=Number(v);if(Number.isInteger(n)&&n>=0&&n<4){contextSpecialState.sampleBuilding=n;refresh()}})),
   field('State',select(specialBuildingStates,contextSpecialState.buildings[i],v=>{if(specialBuildingStates.includes(v)){contextSpecialState.buildings[i]=v;refresh()}})),
   field('Level',select([['1','1'],['2','2'],['3','3']],String(contextSpecialState.levels[i]),v=>{const n=Number(v);if([1,2,3].includes(n)){contextSpecialState.levels[i]=n;refresh()}})));
  right.append(hint('TF2 stacks status cards by building priority with a native 9-unit inset. Root position, card size, child geometry and style are native. Card X/Y, built visibility, background team icons and live counters are game-owned. Alert sample is illustrative.'))
 }else if(page==='SpyDisguise'){
  detail.append(field('Disguise team',select([['red','RED'],['blue','BLU']],contextSpecialState.spyTeam,v=>{contextSpecialState.spyTeam=v;refresh()})),field('Number selection',select([['single','Nine keys'],['group','Three groups']],contextSpecialState.spyGroup?'group':'single',v=>{contextSpecialState.spyGroup=v==='group';refresh()})));
  right.append(hint('Team and disguise selection are simulated. The native menu has independent RED/BLU slot geometry and class artwork. Game owns visibility and live key choices.'));
  if(contextSpecialState.spyGroup)detail.append(field('Group stage',select([['-1','Choose category'],['0','Offense'],['1','Defense'],['2','Support']],String(contextSpecialState.spyGroupIndex),v=>{contextSpecialState.spyGroupIndex=+v;refresh()})));
  if(l[6].side&&l[6].side!==contextSpecialState.spyTeam)detail.append(btn('Preview selected team',()=>{contextSpecialState.spyTeam=l[6].side;refresh()},'wide'))
 }else{detail.append(field('Sample state',select([['multiple','Multiple items'],['single','Single item'],['achievement','Achievement'],['discarded','Discarded']],contextSpecialState.pickup,v=>{contextSpecialState.pickup=v;refresh()})));right.append(hint('Full-screen bounds and item card centering are forced by TF2. Shared modelpanels_* geometry and actual template values export; item images, names, count and model attributes are examples, not your inventory. No item or command is ever executed.'))}
 if(contextSpecialFixed(l))right.append(hint('This geometry is game-owned or shared. Adjust the editable native fields, not independent canvas positioning.'))
}
function contextSpecialFolder(t,l){
 const m=l[6];if(t==='EngineerStatus')return m.slot==null?'Native status position':specialBuildingLabels[m.slot];
 if(t==='SpyDisguise')return m.side?m.side.toUpperCase()+' class cards':'Native panel & slots';
 return /Template|Root/.test(l[3])?'Shared card & screen layout':'Acquired item controls'
}

// Native economy inspection contexts. All items/classes shown are representative stock schema samples.
// No user inventory, purchase, equip, game execution or fabricated 3D rendering.
const contextInspectionNames=['QuickSwitch','HudInspect','ItemInspect'];
const contextInspectionState={quickSlot:'primary',quickEmpty:false,inspectKind:'weapon'};
const inspectionFiles={quick:UI+'itemquickswitch.res',preset:UI+'loadoutpresetpanel.res',hud:UI+'hudinspectpanel.res',weapon:UI+'econ/inspectionpanel.res',cosmetic:UI+'econ/inspectionpanel_cosmetic.res'};
const inspectionSpecs={
 QuickSwitch:[{id:'quick',file:inspectionFiles.quick,folder:'Quickswitch',frame:'ItemQuickSwitchPanel'},{id:'preset',file:inspectionFiles.preset,folder:'Shared loadout presets'}],
 HudInspect:[{id:'hud',file:inspectionFiles.hud,folder:'Inspected teammate item',layout:'HudInspectPanel'}],
 ItemInspect:[{id:'weapon',file:inspectionFiles.weapon,folder:'Weapon inspection'},{id:'cosmetic',file:inspectionFiles.cosmetic,folder:'Cosmetic inspection'}]
};
const inspectionField=/^(?:xpos|ypos|wide|tall|zpos|visible|enabled|alpha|pin_to_sibling|pin_to_sibling_corner|pin_corner_to_sibling|font|labeltext|textalignment|textinset[xy]|image|image_default|image_armed|image_selected|image_drawcolor|image_armedcolor|image_selectedcolor|drawcolor|scaleimage|tileimage|fillcolor|paintbackground(?:type)?|paintborder|border(?:_[a-z]+)?|[a-z0-9_]*(?:fgcolor|bgcolor)(?:_override)?|model_(?:xpos|ypos|wide|tall|center_x|center_y|hide|only|rotate_yaw_speed)|text_(?:xpos|ypos|wide|center|forcesize)|itempanel_xpos|itempanel_ydelta|name_only|model_only|noitem_use_fullpanel|noitem_textcolor|padding_height|max_text_height|resize_to_text|inventory_image_type|use_item_rendertarget|allow_rot|allow_manip|useparentbg|auto_wide_tocontents|autohide_buttons|auto_layout|auto_scale|display_vertically|auto_layout_vertical_buffer|auto_layout_horizontal_buffer|small_vertical_break_size|medium_vertical_break_size|big_vertical_break_size|horizontal_break_size)$/i;
const inspectionWrapper=f=>db.files[f]?childBlocks(tree(f))[0]:null;
const inspectionPathNode=(file,path)=>path.reduce((b,i)=>childBlocks(b)[i],inspectionWrapper(file));
const inspectionSpec=l=>inspectionSpecs[l[6]?.page]?.find(s=>s.id===l[6]?.spec);
const inspectionKey=(b,name,fallback='')=>nativeMenuValue(b,name,fallback);
const inspectionKeys=b=>[...new Set((b?.entries||[]).filter(e=>e.type==='pair'&&inspectionField.test(e.key)&&!/\$_disabled_|LINUX|OSX|PS3|X360/i.test(e.condition||'')).map(e=>e.key))];
const inspectionCardIds=new Set(['itemskv','itempanel','ItemName','PreviewItemModelPanel']);
const inspectionIgnore=/^(?:model|lights|animation|attached_model|fixed_item|fixed_paintkit|consume_mode|if_|\$_disabled_)$/i;
function inspectionAllowed(s,b,path){
 if(inspectionIgnore.test(b.name))return false;
 if(s.id==='weapon'&&path.length===1&&b.name==='PaintkitPreviewContainer')return false;
 if(s.id==='cosmetic'&&path.length===1&&/^(?:storepreviewitem|ItemIcon[2-9]|ClassUsageImage[2-9])$/i.test(b.name))return false;
 return true
}
function contextInspectionRows(page){
 const out=[];
 for(const spec of inspectionSpecs[page]||[]){
  const root=inspectionWrapper(spec.file);if(!root)continue;
  if(spec.layout){const w=inspectionWrapper(LAY),i=childBlocks(w).findIndex(b=>b.name===spec.layout),b=childBlocks(w)[i];if(i>=0)out.push(['Native HUD anchor (Y follows item height)',LAY,b.name,'inspectionRoot','',inspectionKeys(b).filter(k=>!/^ypos$/i.test(k)),{page,spec:spec.id,path:[i]}])}
  const walk=(owner,path=[],names=[])=>childBlocks(owner).forEach((b,i)=>{
   const p=[...path,i],chain=[...names,b.name];if(!inspectionAllowed(spec,b,p))return;
   const ctrl=inspectionKey(b,'ControlName')||inspectionKey(b,'fieldName'),keys=inspectionKeys(b);
   const nav=names.includes("TeamNavPanel"),special=inspectionCardIds.has(b.name)||b.name.toLowerCase()==='itemmodelpanel'||spec.id==='preset'&&b.name==='presetbutton_kv'||nav&&["ButtonSettings","all","scout","SubImage"].includes(b.name);
   if((ctrl||special)&&keys.length){
    const kind=b.name==='itemskv'||spec.id==='preset'&&b.name==='presetbutton_kv'?'inspectionTemplate':b.name.toLowerCase()==='itemmodelpanel'?'inspectionImageStyle':nav&&['ButtonSettings','all','scout','SubImage'].includes(b.name)?'inspectionNavTemplate':'inspectionNative';
    let nativeKeys=keys;if(spec.id==='cosmetic'&&['DetailsView','ScrollableChild'].includes(b.name))nativeKeys=keys.filter(k=>!/^[xy]pos$/i.test(k)||b.name==='DetailsView');
    if(spec.id==='cosmetic'&&/^(?:ItemLevelInfoLabel|Restrictions(?:Text)?Label|UsedBy(?:Text)?Label|Slot(?:Text)?Label|ArmoryTextLabel|AttributesLabel|ItemWikiPageButton)$/i.test(b.name))nativeKeys=keys.filter(k=>!/^[xy]pos$/i.test(k));
    if(/^(?:ModelInspectionPanel|classmodelpanel)$/i.test(b.name)){for(const k of ['allow_rot','allow_manip','inventory_image_type'])if(!nativeKeys.includes(k)&&inspectionKey(b,k)!=='')nativeKeys.push(k)}
    out.push([spec.folder+' / '+chain.join(' / '),spec.file,b.name,kind,'',nativeKeys,{page,spec:spec.id,path:p}])
   }
   walk(b,p,chain)
  });
  walk(root)
 }
 return out
}
function contextInspectionPages(){return Object.fromEntries(contextInspectionNames.map(p=>[p,contextInspectionRows(p)]))}
function contextInspectionNode(l){return l?.[6]?.path?inspectionPathNode(l[1],l[6].path):null}
function inspectionDirect(f,name){return scoreDirect(inspectionWrapper(f),name)}
function inspectionQuickRect(){const b=inspectionDirect(inspectionFiles.quick,'ItemQuickSwitchPanel');return b?nativeMenuLocalRect(b,[0,0,W,H]):[(W-275)/2,280,275,160]}
function inspectionPresetHost(){const b=inspectionDirect(inspectionFiles.quick,'loadout_preset_panel');return b?nativeMenuLocalRect(b,inspectionQuickRect()):[0,0,0,0]}
function inspectionHudHeight(){const b=inspectionDirect(inspectionFiles.hud,'itempanel');return b?Math.max(1,nativeMenuNum(inspectionKey(b,'tall','100'),H)):100}
function inspectionHudRect(){const b=scoreDirect(inspectionWrapper(LAY),'HudInspectPanel'),r=b?nativeMenuLocalRect(b,[0,0,W,H]):[W-200,0,190,H];r[1]=H-12-inspectionHudHeight();return r}
function inspectionRootRect(spec){return spec.id==='quick'?inspectionQuickRect():spec.id==='preset'?inspectionPresetHost():spec.id==='hud'?inspectionHudRect():[0,0,W,H]}
function inspectionQuickItems(){return contextInspectionState.quickSlot==='secondary'?['shotgun','pistol']:contextInspectionState.quickSlot==='melee'?['shovel','wrench','fists']:['rocketlauncher','directhit','scattergun']}
function inspectionSampleKey(spec){return spec.id==='cosmetic'?'ghastly_gibus':'rocketlauncher'}
function inspectionQuickCardRects(){
 const root=inspectionDirect(inspectionFiles.quick,'ItemQuickSwitchPanel'),style=scoreDirect(root,'itemskv'),scroll=inspectionDirect(inspectionFiles.quick,'itemcontainerscroller'),container=inspectionDirect(inspectionFiles.quick,'itemcontainer');if(!root||!style||!scroll||!container||contextInspectionState.quickEmpty)return [];
 const sr=nativeMenuLocalRect(scroll,inspectionQuickRect()),cr=nativeMenuLocalRect(container,sr),w=nativeMenuNum(inspectionKey(style,'wide','220'),cr[2]),h=nativeMenuNum(inspectionKey(style,'tall','40'),cr[3]),dx=px(inspectionKey(root,'itempanel_xpos')),gap=px(inspectionKey(root,'itempanel_ydelta'));
 return inspectionQuickItems().map((_,i)=>[cr[0]+dx,cr[1]+i*(h+gap),w,h])
}
function inspectionPresetButtonRects(){
 const b=inspectionDirect(inspectionFiles.preset,'loadout_preset_panel')||inspectionWrapper(inspectionFiles.preset),kv=scoreDirect(b,'presetbutton_kv')||scoreFind(b,'presetbutton_kv'),host=inspectionPresetHost();if(!kv)return [];
 const w=nativeMenuNum(inspectionKey(kv,'wide','20'),host[2]),h=nativeMenuNum(inspectionKey(kv,'tall','20'),host[3]),y=px(inspectionKey(b,'item_ypos','0'));
 return Array.from({length:4},(_,i)=>[host[0],host[1]+y+i*(h+2),w,h])
}
function inspectionPathParent(spec,path){
 const root=inspectionWrapper(spec.file);let owner=root,parent=inspectionRootRect(spec);
 for(const i of path){const b=childBlocks(owner)[i];if(!b)break;
  if(spec.id==='quick'&&owner===root&&b.name==='ItemQuickSwitchPanel')parent=inspectionQuickRect();
  else if(spec.id==='quick'&&b.name==='itemskv')parent=inspectionQuickCardRects()[0]||[...inspectionQuickRect().slice(0,2),220,40];
  else if(spec.id==='quick'&&owner===root&&b.name==='itemcontainer'){const sc=inspectionDirect(spec.file,'itemcontainerscroller');parent=nativeMenuLocalRect(b,nativeMenuLocalRect(sc,inspectionQuickRect()))}
  else if(spec.id==='cosmetic'&&b.name==='ScrollableChild')parent=[parent[0],parent[1],parent[2],Math.max(parent[3],nativeMenuNum(inspectionKey(b,'tall'),parent[3]))];
  else if(spec.id==='preset'&&/loadout_?preset_?panel/i.test(b.name))parent=inspectionPresetHost();
  else if(spec.id==='preset'&&b.name==='presetbutton_kv')parent=inspectionPresetButtonRects()[0]||inspectionPresetHost();
  else parent=nativeMenuPinnedRect(b,parent,childBlocks(owner));owner=b
 }
 return parent
}
function contextInspectionParent(l){const spec=inspectionSpec(l);if(!spec||l[1]===LAY)return [0,0,W,H];if(spec.id==='quick'&&l[6].path.length===1&&l[2]==='ItemQuickSwitchPanel')return [0,0,W,H];return inspectionPathParent(spec,l[6].path.slice(0,-1))}
function inspectionNavRects(spec){
 const nav=inspectionDirect(spec.file,'TeamNavPanel');if(!nav)return [];
 const host=nativeMenuLocalRect(nav,[0,0,W,H]),settings=scoreDirect(nav,'ButtonSettings'),buttons=scoreDirect(nav,'Buttons'),w=nativeMenuNum(inspectionKey(settings,'wide','19'),host[2]),h=nativeMenuNum(inspectionKey(settings,'tall','19'),host[3]),vertical=inspectionKey(nav,'display_vertically')==='1',gap=vertical?px(inspectionKey(nav,'auto_layout_vertical_buffer','-4')):px(inspectionKey(nav,'auto_layout_horizontal_buffer','0'));
 return childBlocks(buttons).slice(0,2).map((b,i)=>({b,r:[host[0]+(vertical?0:i*(w+gap)),host[1]+(vertical?i*(h+gap):0),w,h]}))
}
function inspectionDetailsRect(spec,b,path,parent){
 const owner=inspectionPathNode(spec.file,path.slice(0,-1));
 if(owner?.name!=='ScrollableChild')return null;
 const scroll=inspectionDirect(spec.file,'storepreviewitem'),small=px(inspectionKey(scroll,'small_vertical_break_size','0')),medium=px(inspectionKey(scroll,'medium_vertical_break_size','6')),big=px(inspectionKey(scroll,'big_vertical_break_size','7'));
 let y=parent[1];for(const row of childBlocks(owner)){
  const h=Math.max(1,nativeMenuNum(inspectionKey(row,'tall','10'),parent[3]));
  if(row===b)return [parent[0],y,Math.max(1,nativeMenuNum(inspectionKey(row,'wide',String(parent[2])),parent[2])),h];
  if(!contextVisible(row)||row.name==='collectionhighlight')continue;
  y+=h+(/^(?:ItemLevelInfoLabel|RestrictionsTextLabel|UsedByTextLabel|SlotTextLabel)$/.test(row.name)?medium:/ArmoryTextLabel/.test(row.name)?big:small)
 }return null
}
function contextInspectionPos(l){
 const spec=inspectionSpec(l),b=contextInspectionNode(l);if(!spec||!b)return [0,0,0,0];if(l[1]===LAY)return inspectionHudRect();
 if(spec.id==='quick'&&l[2]==='ItemQuickSwitchPanel')return inspectionQuickRect();
 if(l[3]==='inspectionTemplate')return spec.id==='quick'?inspectionQuickCardRects()[0]||inspectionQuickRect():inspectionPresetButtonRects()[0]||inspectionPresetHost();
 if(l[3]==='inspectionImageStyle')return contextInspectionParent(l);
 if(l[3]==='inspectionNavTemplate'){const entries=inspectionNavRects(spec),owner=inspectionPathNode(spec.file,l[6].path.slice(0,-1));return (entries.find(x=>x.b===b||x.b===owner)||entries[0])?.r||contextInspectionParent(l)}
 if(spec.id==='cosmetic'&&b.name==='ScrollableChild'){const p=contextInspectionParent(l);return [p[0],p[1],p[2],Math.max(p[3],nativeMenuNum(inspectionKey(b,'tall'),p[3]))]}
 if(spec.id==='cosmetic'){const r=inspectionDetailsRect(spec,b,l[6].path,contextInspectionParent(l));if(r)return r}
 if(spec.id==='quick'&&l[2]==='itemcontainer'){const sc=inspectionDirect(spec.file,'itemcontainerscroller');return nativeMenuLocalRect(b,nativeMenuLocalRect(sc,inspectionQuickRect()))}
 const owner=inspectionPathNode(spec.file,l[6].path.slice(0,-1));
 return nativeMenuPinnedRect(b,contextInspectionParent(l),childBlocks(owner))
}
function contextInspectionFixed(l){const b=contextInspectionNode(l);return !!b&&(['inspectionRoot','inspectionTemplate','inspectionImageStyle','inspectionNavTemplate'].includes(l[3])||!!inspectionKey(b,'pin_to_sibling')||l[6]?.spec==='cosmetic'&&/^(?:ItemLevelInfoLabel|Restrictions(?:Text)?Label|UsedBy(?:Text)?Label|Slot(?:Text)?Label|ArmoryTextLabel|AttributesLabel|ItemWikiPageButton|ScrollableChild)$/i.test(b.name))}
function contextInspectionFolder(page,l){return inspectionSpec(l)?.folder||'Native inspection'}
function inspectionDrawCard(b,r,key,caption=true,afterBg=()=>{}){
 if(!contextRectOnscreen(r))return;
 const [x,y,w,h]=r,fill=inspectionKey(b,'bgcolor_override');if(fill&&inspectionKey(b,'paintbackground','1')!=='0')box(...r,css(fill,'rgba(0,0,0,0)'));if(inspectionKey(b,'paintborder','1')!=='0'&&inspectionKey(b,'border'))drawBorder(inspectionKey(b,'border'),r);
 afterBg();
 if(inspectionKey(b,'model_hide','0')!=='1'&&art[key])itemImage(b,key,x,y,w);
 if(caption&&inspectionKey(b,'model_only','0')!=='1'){
  const label=preview.inventory?.[key]?.name||key.replaceAll('_',' '),f=inventoryCaptionFont(b),size=fontHeight(f,10),tx=px(inspectionKey(b,'text_xpos','4')),ty=px(inspectionKey(b,'text_ypos',String(Math.max(5,h-size-4)))),tw=Math.max(1,Math.min(w-tx,px(inspectionKey(b,'text_wide',String(w-tx-3)))));text(label,x+tx+(inspectionKey(b,'text_center')==='1'?tw/2:0),y+ty+size/2,size,css('TanLight'),tw,inspectionKey(b,'text_center')==='1'?'center':'left',f)
 }
}
function inspectionDrawModel(b,r,key){
 if(!contextRectOnscreen(r))return;const img=art[key];if(!img)return;
 const [x,y,w,h]=r,pad=Math.min(w,h)*.15,iw=Math.max(1,w-pad*2),ih=Math.max(1,h-pad*2),scale=Math.min(iw/(img.naturalWidth||img.width||1),ih/(img.naturalHeight||img.height||1)),dw=(img.naturalWidth||img.width||1)*scale,dh=(img.naturalHeight||img.height||1)*scale;
 ctx.drawImage(img,x+(w-dw)/2,y+(h-dh)/2,dw,dh)
}
function inspectionLabel(spec,b){const sample=inspectionSampleKey(spec),key=preview.inventory?.[sample]?.name||'Sample item';
 const names={ClassLabel:'SOLDIER',ItemSlotLabel:contextInspectionState.quickSlot==='secondary'?'SECONDARY WEAPON':contextInspectionState.quickSlot==='melee'?'MELEE WEAPON':'PRIMARY WEAPON',CurrentlyEquippedBackground:'Equipped',NoItemsLabel:'No items to equip',ItemLabel:'Sample teammate',ItemNameLabel:key,ItemLevelInfoLabel:'Level 1 (sample)',UsedByLabel:'Used by:',UsedByTextLabel:'Soldier (sample)',SlotLabel:'Slot:',SlotTextLabel:'Cosmetic',AttributesLabel:'Sample attributes',RestrictionsLabel:'Restrictions'};
 return names[b.name]||stockText(inspectionKey(b,'labelText'),inspectionKey(b,'labelText'))
}
function inspectionPaint(b,r,spec,force=false){
 if(!contextRectOnscreen(r)||!contextVisible(b,force))return;const ctrl=inspectionKey(b,'ControlName').toLowerCase(),id=b.name;
 if(/^(?:modelinspectionpanel|classmodelpanel)$/.test(id.toLowerCase())){if(id==='ModelInspectionPanel')inspectionDrawModel(b,r,inspectionSampleKey(spec));return}
 if(inspectionCardIds.has(id)&&id!=='itemskv'){inspectionDrawCard(b,r,inspectionSampleKey(spec));return}
 if(ctrl.includes('button')){nativeMenuButton(b,r,inspectionLabel(spec,b));return}
 if(ctrl.includes('label')){hudLabel(b,inspectionLabel(spec,b),r);return}
 const fill=inspectionKey(b,'fillcolor',inspectionKey(b,'bgcolor_override'));if(fill&&inspectionKey(b,'paintbackground','1')!=='0')box(...r,css(fill,'rgba(0,0,0,0)'));
 if(inspectionKey(b,'border'))drawBorder(inspectionKey(b,'border'),r);if(nativeRestMaterial(b))paintNativeControlImage(b,r);
}
function inspectionActive(spec){return spec.id!=='weapon'&&spec.id!=='cosmetic'||contextInspectionState.inspectKind===spec.id}
function drawContextInspectionPage(cleanView=false){
 const page=scene,rows=stockPages[page]||contextInspectionRows(page);
 if(page==='ItemInspect')box(0,0,W,H,css('Black','rgba(25,25,25,1)'));else drawContextGameBackdrop(page);
 for(const spec of inspectionSpecs[page]||[]){
  const root=inspectionWrapper(spec.file);if(!root||!inspectionActive(spec))continue;
  const group=rows.map((l,i)=>({l,i,b:contextInspectionNode(l)})).filter(x=>x.b&&x.l[6]?.spec===spec.id);
  if(spec.id==='preset'){
   const kv=group.find(x=>x.l[3]==='inspectionTemplate'),r=inspectionPresetButtonRects();for(const [i,p] of r.entries()){const style=kv?.b,fill=style&&inspectionKey(style,'bgcolor_override');if(fill)box(...p,css(fill));if(style)drawBorder(inspectionKey(style,'border_default',inspectionKey(style,'border')),p);const f=style&&inspectionKey(style,'font','HudFontSmallestBold');text('ABCD'[i],p[0]+p[2]/2,p[1]+p[3]/2,fontHeight(f,10),css('TanLight'),p[2],'center',f)}if(kv&&!cleanView&&r.length)hit(page,kv.i,...r[0],tab===page&&sel===kv.i);continue
  }
  const draw=(owner,path=[],filter=()=>true)=>{
   const children=childBlocks(owner).map((b,i)=>({b,i})).sort((a,b)=>px(inspectionKey(a.b,'zpos'))-px(inspectionKey(b.b,'zpos')));
   for(const {b,i} of children){const p=[...path,i];if(!filter(b)||!inspectionAllowed(spec,b,p))continue;
    const row=group.find(x=>x.l[1]===spec.file&&x.l[6].path.join(',')===p.join(',')),cho=row&&tab===page&&sel===row.i;
    if(!row){continue}
    const r=contextInspectionPos(row.l);
    if(row.l[3]==='inspectionTemplate'&&spec.id==='quick'){
     const cardRects=inspectionQuickCardRects(),scroll=inspectionDirect(spec.file,'itemcontainerscroller'),sr=nativeMenuLocalRect(scroll,inspectionQuickRect());ctx.save();ctx.beginPath();ctx.rect(...sr);ctx.clip();cardRects.forEach((rect,k)=>inspectionDrawCard(b,rect,inspectionQuickItems()[k]));ctx.restore();if(!cleanView&&cardRects.length&&contextRectOnscreen(r))hit(page,row.i,...r,cho);continue
    }
    if(['inspectionImageStyle','inspectionNavTemplate'].includes(row.l[3]))continue;
    const force=spec.id==='quick'&&b.name==='ItemQuickSwitchPanel'||spec.id==='hud'&&b.name==='itempanel'||spec.id==='quick'&&b.name==='NoItemsLabel'&&contextInspectionState.quickEmpty;
    const hidden=spec.id==='quick'&&(b.name==='NoItemsLabel'&&!contextInspectionState.quickEmpty||b.name==='CurrentlyEquippedBackground'&&contextInspectionState.quickEmpty);
    if(hidden||!contextVisible(b,force)){if(cho&&!cleanView&&contextRectOnscreen(r))hit(page,row.i,...r,true);continue}
    if(spec.id==='hud'&&b.name==='itempanel'){
     inspectionDrawCard(b,r,inspectionSampleKey(spec),true,()=>draw(b,p,n=>px(inspectionKey(n,'zpos'))<0));
     draw(b,p,n=>px(inspectionKey(n,'zpos'))>=0)
    }else if(b.name==='TeamNavPanel'){
     inspectionPaint(b,r,spec,force);
     for(const {b:button,r:br} of inspectionNavRects(spec)){
      const key=materialKey(inspectionKey(button,'image_default',inspectionKey(scoreDirect(button,'SubImage'),'image')));if(stockImage(key))sprite(key,br);
      if(!cleanView){const target=group.find(x=>x.b===button);if(target&&contextRectOnscreen(br))hit(page,target.i,...br,tab===page&&sel===target.i)}
     }
    }else inspectionPaint(b,r,spec,force);
    if(!cleanView&&contextRectOnscreen(r))hit(page,row.i,...r,cho);
    // Child controls are drawn in actual ordinal source order, except the engine-generated card template.
    if(!inspectionCardIds.has(b.name)&&b.name!=='TeamNavPanel')draw(b,p)
   }
  };
  draw(root);
  if(!cleanView)for(const {l,i} of group.filter(x=>x.l[1]===LAY)){const r=contextInspectionPos(l);if(tab===page&&sel===i&&contextRectOnscreen(r))hit(page,i,...r,true)}
 }
}
function inspectContextInspection(l){
 const page=l[6]?.page||scene,b=contextInspectionNode(l),spec=inspectionSpec(l),refresh=()=>{render();autosave()};if(!b||!spec)return;
 if(l[3]==='inspectionRoot')right.append(hint('Game sets inspect Y from the actual item height, 12 units above the bottom. Native X and the child card geometry remain editable.'));
 if(l[3]==='inspectionTemplate')right.append(hint('Shared native template. TF2 creates actual entries; editing changes shared size/presentation, not individual items.'));
 if(l[3]==='inspectionImageStyle'){if(!pcs(b,'inventory_image_type').length)right.append(field('Inventory image quality',select([[0,'Small (stock)'],[1,'Large / high resolution'],[2,'Detailed (large fallback)']],0,v=>change(()=>patch(l[1],contextInspectionNode(l),{inventory_image_type:String(v)}),'Native inventory image quality changed.'))));right.append(hint('Native inventory image quality. Browser uses available installed sample artwork; TF2 supplies actual item texture.'))}
 if(page==='QuickSwitch')detail.append(title('Quickswitch sample'),field('Item slot',select([['primary','Primary'],['secondary','Secondary'],['melee','Melee']],contextInspectionState.quickSlot,v=>{contextInspectionState.quickSlot=v;refresh()})),field('Sample state',select([['items','Items available'],['empty','No items']],contextInspectionState.quickEmpty?'empty':'items',v=>{contextInspectionState.quickEmpty=v==='empty';refresh()})),hint('Game owns list population, equipped item and input. Preview only uses stock sample items. Native card size, spacing and text remain editable.'));
 if(page==='HudInspect')detail.append(title('Teammate inspect sample'),hint('Runtime card height follows actual item attributes; this preview uses its authored dimensions. The game positions the root vertically. Only source geometry and styling export.'));
 if(page==='ItemInspect')detail.append(title('Item inspection sample'),field('Item kind',select([['weapon','Weapon'],['cosmetic','Cosmetic']],contextInspectionState.inspectKind,v=>{contextInspectionState.inspectKind=v;const rows=stockPages.ItemInspect||[];const i=rows.findIndex(x=>x[6]?.spec===v&&hasControl(x)&&visibleControl(info(x)));if(i>=0)sel=i;refresh()})),hint('Uses representative 2D item artwork, not a live 3D model or an owned item. Real team, model, zoom and button actions remain native game behavior.'));
}
function restoreContextInspectionState(p){const s=p?.contextInspectionState||p;if(!s||typeof s!=='object')return;if(['primary','secondary','melee'].includes(s.quickSlot))contextInspectionState.quickSlot=s.quickSlot;if(typeof s.quickEmpty==='boolean')contextInspectionState.quickEmpty=s.quickEmpty;if(['weapon','cosmetic'].includes(s.inspectKind))contextInspectionState.inspectKind=s.inspectKind}

// Imported native speedometer sample. Only the selected local HUD's own supported PlayerSpeed/Clamp material is accepted.
// No game command, shader execution or generated animation. Decode one actual VTF frame at a time.
const speedometerFile='resource/ui/hudplayerclass.res';
let speedometerSample=320;
const speedometerFrameLimit=8;
let speedometerRawCache=null,speedometerMetaCache=null,speedometerFrames=new Map(),speedometerPending=null,speedometerDesired=null,speedometerPreviewCanvas=null,speedometerPreviewStatus=null,speedometerFailed='';
function speedometerAssetKey(value){
 const key=String(value||'').trim().replaceAll('\\','/').replace(/^(?:\.\.\/)+/,'').replace(/^materials\//i,'').replace(/\.(?:vmt|vtf)$/i,'').toLowerCase();
 if(!key||key.length>190||!/^[a-z0-9_#./ -]+$/.test(key)||key.split('/').some(v=>!v||v==='.'||v==='..'||v.trim()!==v))return '';
 return key
}
function speedometerMaterialMeta(image){
 if(!db?.customAssets||!image)return null;
 const key=speedometerAssetKey(image);if(!key)return null;
 const material=[key,key.startsWith('vgui/')?key:'vgui/'+key].find(k=>Object.hasOwn(db.customAssets,'materials/'+k+'.vmt'));
 if(!material)return null;
 const vmt=db.customAssets['materials/'+material+'.vmt'];
 if(typeof vmt!=='string'||vmt.length>100000)return null;
 if(speedometerMetaCache?.material===material&&speedometerMetaCache?.vmt===vmt&&db.customAssets['materials/'+speedometerMetaCache.texture+'.vtf']===speedometerMetaCache.raw)return speedometerMetaCache;
 try{
  const shader=childBlocks(parseKv(new TextDecoder().decode(bytes(vmt)).replaceAll('\\','/')))[0],proxies=scoreDirect(shader,'Proxies');
  // Accept exactly the observed simple native speed-to-frame path, not arbitrary proxy or shader evaluation.
  if(!shader||!/^unlitgeneric$/i.test(shader.name)||!proxies||scoreChildren(proxies).length!==2)return null;
  const speed=scoreDirect(proxies,'PlayerSpeed'),clampNode=scoreDirect(proxies,'Clamp');
  if(!speed||!clampNode||Number(val(speed,'scale','1'))!==1||!val(speed,'resultVar')||val(speed,'resultVar').toLowerCase()!==val(clampNode,'srcVar1').toLowerCase()||val(clampNode,'resultVar').toLowerCase()!=='$frame')return null;
  const min=Number(val(clampNode,'min')),max=Number(val(clampNode,'max')),texture=speedometerAssetKey(val(shader,'$basetexture'));
  if(!texture||!Number.isInteger(min)||!Number.isInteger(max)||min<0||max<min||max>65535)return null;
  const raw=db.customAssets['materials/'+texture+'.vtf'];if(typeof raw!=='string'||raw.length<96||raw.length>32*1024*1024)return null;
  const h=bytes(raw.slice(0,96)),v=new DataView(h.buffer,h.byteOffset,h.byteLength);
  if(h[0]!==86||h[1]!==84||h[2]!==70||h[3]!==0)return null;
  const width=v.getUint16(16,true),height=v.getUint16(18,true),flags=v.getUint32(20,true),frames=v.getUint16(24,true),format=v.getUint32(52,true),depth=Math.max(1,v.getUint16(63,true));
  if(!width||!height||width>512||height>128||depth!==1||flags&0x4000||format!==15||frames<2||frames>10000||max>=frames)return null;
  const imageBytes=Math.ceil(width/4)*Math.ceil(height/4)*16,bytesApprox=Math.floor(raw.length*3/4);
  if(bytesApprox<imageBytes*frames+64)return null;
  speedometerMetaCache={material,texture,raw,vmt,width,height,frames,min,max};return speedometerMetaCache
 }catch{return null}
}
function speedometerNodes(f){
 if(!db.files[f])return [];
 try{
  const wrapper=childBlocks(tree(f))[0],out=[];
  function walk(p){for(const b of scoreChildren(p)){if(/speedometer/i.test(b.name)&&/imagepanel/i.test(val(b,'ControlName'))&&val(b,'image'))out.push(b);walk(b)}}
  walk(wrapper);return out
 }catch{return []}
}
function nativeSpeedometerInfo({includeVariant=true}={}){
 if(!globalThis.__studioAssetPack||!db?.customResources?.length||!db.customAssets)return null;
 const find=(f,variantId='')=>{
  const nodes=speedometerNodes(f);
  for(const node of nodes.filter(b=>!/shadow/i.test(b.name))){
   const meta=speedometerMaterialMeta(val(node,'image'));if(!meta)continue;
   const siblings=nodes.filter(b=>b===node||/shadow/i.test(b.name)&&speedometerMaterialMeta(val(b,'image'))?.texture===meta.texture);
   return {...meta,f,id:node.name,node,nodes:siblings,variantId,active:f===speedometerFile}
  }
  return null
 };
 const direct=find(speedometerFile);if(direct||!includeVariant)return direct;
 for(const plan of db.customVariants||[])for(const target of plan.targets||[]){
  if(target.wrapper!==speedometerFile||!target.source.endsWith('.res'))continue;
  const pending=find(target.source,plan.id);if(pending)return pending
 }
 return null
}
function nativeSpeedometerRows(){
 const info=nativeSpeedometerInfo({includeVariant:false});if(!info)return [];
 return info.nodes.map(b=>[/shadow/i.test(b.name)?'Speedometer shadow':'Speedometer',speedometerFile,b.name,'speedometer','',[...layoutKeys,'visible','drawcolor'].filter(k=>pcs(b,k).length)])
}
function restoreSpeedometerSample(p){
 speedometerSample=Number.isInteger(p?.speedometerSample)&&p.speedometerSample>=0&&p.speedometerSample<=65535?p.speedometerSample:320;
 const meta=nativeSpeedometerInfo();if(meta)speedometerSample=Math.min(meta.max,Math.max(meta.min,speedometerSample))
}
function setSpeedometerSample(value){
 const n=Number(value),meta=nativeSpeedometerInfo();if(!Number.isInteger(n)||n<0||n>65535)throw Error('Invalid speedometer sample.');
 speedometerSample=meta?Math.min(meta.max,Math.max(meta.min,n)):n;return speedometerSample
}
function speedometerFrame(meta,value=speedometerSample){return Math.max(meta.min,Math.min(meta.max,Math.round(Number(value)||0)))}
function speedometerPrepare(meta){
 if(speedometerRawCache?.texture!==meta.texture||speedometerRawCache?.raw!==meta.raw){
  speedometerRawCache={texture:meta.texture,raw:meta.raw,data:bytes(meta.raw)};
  speedometerFrames=new Map();speedometerFailed='';
 }
 return speedometerRawCache
}
async function decodeNativeSpeedometerFrame(meta,frame,decoder){
 if(!meta?.raw||!Number.isInteger(frame)||frame<meta.min||frame>meta.max)throw Error('Invalid native speedometer frame.');
 const cached=speedometerPrepare(meta);
 if(!decoder)decoder=(await import('./browser-pack-preview.mjs')).readTexture;
 const adapter={async read(p){if(p!=='materials/'+meta.texture+'.vtf')throw Error('Only the selected local speedometer VTF may be decoded.');return cached.data}};
 const result=await decoder(adapter,meta.texture,frame);
 if(result?.width!==meta.width||result?.height!==meta.height||result.data?.length!==meta.width*meta.height*4)throw Error('Unexpected native speedometer frame dimensions.');
 return result
}
function speedometerCanvas(img,tint=''){
 const c=el('canvas');c.width=img.width;c.height=img.height;const g=c.getContext('2d'),pixels=g.createImageData(img.width,img.height);pixels.data.set(img.data);
 const rgba=/^rgba\(([^)]+)\)$/.exec(tint)?.[1].split(',').map(Number);
 if(rgba?.length===4&&rgba.every(Number.isFinite))for(let i=0;i<pixels.data.length;i+=4){for(let j=0;j<3;j++)pixels.data[i+j]=Math.round(pixels.data[i+j]*rgba[j]/255);pixels.data[i+3]=Math.round(pixels.data[i+3]*rgba[3])}
 g.putImageData(pixels,0,0);return c
}
function speedometerReady(meta,frame){
 if(speedometerRawCache?.texture!==meta.texture||speedometerRawCache?.raw!==meta.raw)return null;
 const img=speedometerFrames.get(frame);if(img){speedometerFrames.delete(frame);speedometerFrames.set(frame,img)}
 return img||null
}
function paintSpeedometerSample(meta,frame){
 const canvas=speedometerPreviewCanvas;
 if(!canvas||canvas.isConnected===false)return;
 const img=speedometerReady(meta,frame);
 if(!img){if(speedometerPreviewStatus)speedometerPreviewStatus.textContent=speedometerFailed===meta.texture+':'+frame?'Frame preview unavailable. Native file remains unchanged.':'Loading local frame '+frame+'...';return}
 canvas.width=img.width;canvas.height=img.height;const g=canvas.getContext('2d');g.drawImage(speedometerCanvas(img),0,0);
 if(speedometerPreviewStatus)speedometerPreviewStatus.textContent='Actual stored frame '+frame+' of '+(meta.frames-1)+' (sample only)'
}
function requestNativeSpeedometer(meta,frame){
 if(!meta||speedometerReady(meta,frame)||speedometerFailed===meta.texture+':'+frame)return;
 speedometerDesired={meta,frame};
 if(speedometerPending)return;
 const job=speedometerDesired;speedometerDesired=null;
 speedometerPending=decodeNativeSpeedometerFrame(job.meta,job.frame).then(img=>{
  if(speedometerRawCache?.raw!==job.meta.raw)return;
  speedometerFrames.set(job.frame,img);while(speedometerFrames.size>speedometerFrameLimit)speedometerFrames.delete(speedometerFrames.keys().next().value);
 },()=>{speedometerFailed=job.meta.texture+':'+job.frame}).finally(()=>{
  speedometerPending=null;
  const current=nativeSpeedometerInfo(),want=speedometerDesired;speedometerDesired=null;
  if(current){const frame=speedometerFrame(current);paintSpeedometerSample(current,frame);if(current.active&&['Gameplay','Pause'].includes(scene))draw()}
  if(want&&current?.raw===want.meta.raw)requestNativeSpeedometer(want.meta,want.frame)
 });
}
function nativeSpeedometerParent(l){return controlParent(game[1])}
function nativeSpeedometerRect(b){return gameResourceRect(speedometerFile,b,nativeSpeedometerParent())}
function nativeSpeedometerPos(l){return nativeSpeedometerRect(info(l))}
function nativeSpeedometerFixed(l){return !!val(info(l),'pin_to_sibling')}
function drawNativeSpeedometer(cleanView=true){
 if(!['Gameplay','Pause'].includes(scene))return;
 const meta=nativeSpeedometerInfo({includeVariant:false});if(!meta)return;
 const frame=speedometerFrame(meta),img=speedometerReady(meta,frame);
 if(!img){requestNativeSpeedometer(meta,frame);return}
 // The native shadow is pinned to the main image. Render actual source rects and drawcolor only.
 for(const b of [...meta.nodes].sort((a,b)=>px(val(a,'zpos'))-px(val(b,'zpos'))||Number(/shadow/i.test(b.name))-Number(/shadow/i.test(a.name)))){
  if(!visibleControl(b))continue;
  const r=nativeSpeedometerRect(b);if(!nativeGameInView(r))continue;
  const color=val(b,'drawcolor'),tint=color?css(color,null):'',alpha=nativeGameAlpha(b);
  ctx.save();ctx.globalAlpha*=alpha;ctx.drawImage(speedometerCanvas(img,tint),...r);ctx.restore();
  if(!cleanView&&scene==='Gameplay'){const i=game.findIndex(l=>l[1]===speedometerFile&&l[2]===b.name);if(i>=0)hit('Gameplay',i,...r,tab==='Gameplay'&&sel===i)}
 }
}
function mountNativeSpeedometer(host){
 const meta=nativeSpeedometerInfo();if(!meta)return false;
 const card=el('section',null,'quick-card');card.append(title('Native speedometer'),hint('Detected the selected local HUD material using PlayerSpeed -> Clamp -> frame. The sample reads actual stored frames; it is not live speed, shader execution, or a new HUD feature.'));
 if(!meta.active){
  card.append(hint('This native local preset is available but not applied.'),btn('Apply local speedometer preset',()=>change(()=>{const result=applyQuickVariant(meta.variantId);if(!result.changed)throw Error('Preset already matches this design.')},'Applied native speedometer preset'),'wide'))
 }else{
  for(const b of meta.nodes)card.append(title(/shadow/i.test(b.name)?'Native shadow':'Native position and color'),propertySource(speedometerFile,b.name),props(speedometerFile,b,[...layoutKeys,'visible','drawcolor'].filter(k=>pcs(b,k).length)));
  card.append(hint('Native resource geometry/color edits export normally. The sample speed is editor-only.'));
 }
 const range=el('input');range.type='range';range.min=meta.min;range.max=meta.max;range.step=1;range.value=speedometerFrame(meta);range.setAttribute('aria-label','Native speedometer sample speed');
 const value=el('span',String(range.value)+' u/s');const canvas=el('canvas');canvas.width=meta.width;canvas.height=meta.height;canvas.style.width='100%';canvas.style.maxWidth='256px';canvas.style.imageRendering='pixelated';canvas.setAttribute('aria-label','Actual local speedometer frame');
 const status=hint('');speedometerPreviewCanvas=canvas;speedometerPreviewStatus=status;
 const refresh=()=>{const n=setSpeedometerSample(range.value);value.textContent=n+' u/s';paintSpeedometerSample(meta,n);requestNativeSpeedometer(meta,n)};
 range.oninput=refresh;range.onchange=()=>{refresh();autosave()};card.append(field('Sample speed (u/s)',range),value,canvas,status,fileLabel((advancedProperties?'Local material '+meta.material+' / ':'Local speedometer / ')+meta.width+' x '+meta.height+' / '+meta.frames+' stored frames'));
 host.append(card);paintSpeedometerSample(meta,speedometerFrame(meta));requestNativeSpeedometer(meta,speedometerFrame(meta));return true
}

// Contextual scene navigation stays compact. Native source edits use the same editor/undo/export pipeline.
const contextPageNames={Backpack:'Backpack',Crafting:'Crafting',TeamPicker:'Team picker (join game)',ClassPicker:'Class picker (join game)',EngineerBuild:'Engineer build menu',EngineerDestroy:'Engineer destroy menu',Medic:'Medic / ÜberCharge',Payload:'Payload',ControlPoints:'Control points',PassTime:'PASS Time',Arena:'Arena',MvM:'Mann vs. Machine',Spectator:'Spectator / tournament',Killcam:'Killcam / death',RoundEnd:'Round end / match summary',EngineerStatus:'Engineer building status',SpyDisguise:'Spy disguise menu',ItemPickup:'Item pickup',QuickSwitch:'Quick switch',HudInspect:'Inspect player item',ItemInspect:'Item inspection'};
const contextPageDescriptions={
 Backpack:'Native backpack panel: shared 10 × 5 grid, filter controls, page-button templates and stock sample items. No live inventory.',
 Crafting:'Native Crafting recipe list, filter and input/output card templates. Representative stock recipe; no items consumed or game command run.',
 TeamPicker:'Native joining-team menu, real controls and synthetic availability/counts. Live 3D doors are not rendered.',
 ClassPicker:'Native joining-class menu, separate from equipment loadout. Real class icons, count/state and stock model samples; no actual player join.' ,
 EngineerBuild:'Native Engineer build menu. Choose representative building states; edit actual panel, slot and shared template resources.',
 EngineerDestroy:'Native Engineer destroy menu. Choose built/not-built state samples; native layout and template edits are shared.',
 Medic:'Native Medic charge and target panels over a representative match. TF2 supplies actual charge, target and animations.',
 Payload:'Native Payload track, cart and progress state sample. The map supplies real geometry and checkpoints.',
 ControlPoints:'Native control point and capture-progress template sample. TF2 supplies map icons and actual point positions.',
 PassTime:'Native PASS Time ball and goals, progress and score. Representative gameplay states, not a live match.',
 Arena:'Native Arena count, versus and capture countdown representative state.',
 MvM:'Native Mann vs. Machine wave, credits and scoreboard representative state.',
 Spectator:'Native spectator/tournament panels and representative team status, not live players.',
 Killcam:'Native death/freezepanel layout and representative player details.',
 RoundEnd:'Native round-end and match summary templates with sample outcomes.',
 EngineerStatus:'Native built building status panel templates with representative health and levels.',
 SpyDisguise:'Native disguise selection menu and actual team/class choices, no game action.',
 ItemPickup:'Native acquired-item dialog and card templates, sample stock items only.',
 QuickSwitch:'Native quick switch frame and shared item card template. Sample stock items; no actual equip.',
 HudInspect:'Native player item inspection HUD. Runtime text and bottom positioning are sampled.',
 ItemInspect:'Native weapon/cosmetic item inspection. Real source controls, stock item art samples; no actual 3D model or purchase.'
};
const contextPage=page=>Object.hasOwn(contextPageNames,page)&&!!stockPages[page];
function setupContextPages(){
 const pages={...contextGamePages(),...contextJoinPages(),...contextModePages(),...contextRoundPages(),...contextSpecialPages(),...contextInspectionPages()};
 const backpack=contextBackpackRows();if(backpack.length)pages.Backpack=backpack;
 const crafting=contextCraftingRows();if(crafting.length)pages.Crafting=crafting;
 for(const [page,rows] of Object.entries(pages))if(rows.length){stockPages[page]=rows;pageNames[page]=contextPageNames[page];editableScreens[page]=contextPageDescriptions[page]}
}
function contextLayerInPage(l,page=scene){return contextPage(page)&&stockPages[page].includes(l)}
function contextPageParent(l){return scene==='Backpack'?contextBackpackParent(l):scene==='Crafting'?contextCraftingParent(l):contextJoinNames.includes(scene)?contextJoinParent(l):contextModeNames.includes(scene)?contextModeParent(l):contextRoundNames.includes(scene)?contextRoundParent(l):contextSpecialNames.includes(scene)?contextSpecialParent(l):contextInspectionNames.includes(scene)?contextInspectionParent(l):contextGameParent(l)}
function contextPagePos(l){return scene==='Backpack'?contextBackpackPos(l):scene==='Crafting'?contextCraftingPos(l):contextJoinNames.includes(scene)?contextJoinPos(l):contextModeNames.includes(scene)?contextModePos(l):contextRoundNames.includes(scene)?contextRoundPos(l):contextSpecialNames.includes(scene)?contextSpecialPos(l):contextInspectionNames.includes(scene)?contextInspectionPos(l):contextGamePos(l)}
function contextPageFixed(l,page=scene){
 return contextLayerInPage(l,page)&&hasControl(l)&&(page==='Backpack'?contextBackpackFixed(l):page==='Crafting'?contextCraftingFixed(l):contextJoinNames.includes(page)?contextJoinFixed(l):contextModeNames.includes(page)?contextModeFixed(l):contextRoundNames.includes(page)?contextRoundFixed(l):contextSpecialNames.includes(page)?contextSpecialFixed(l):contextInspectionNames.includes(page)?contextInspectionFixed(l):contextGameFixed(l))
}
function contextPageGroupOwner(ref,l){
 if(!contextLayerInPage(l,ref.t))return null;
 const rows=stockPages[ref.t],node=info(l);let ancestors=[];
 function search(b,path=[]){for(const c of childBlocks(b)){if(c===node){ancestors=path;return true}if(search(c,[...path,c]))return true}}
 search(tree(l[1]));for(const b of ancestors.reverse()){
  const i=rows.findIndex(x=>x[1]===l[1]&&x!==l&&hasControl(x)&&info(x)===b);if(i>=0)return {t:ref.t,i}
 }
 if(ref.t==='HudInspect'&&l[3]!=='inspectionRoot'){const i=rows.findIndex(x=>x[3]==='inspectionRoot');if(i>=0)return {t:ref.t,i}}
 if(contextSpecialNames.includes(ref.t)&&l[3]!=='specialRoot'){const i=rows.findIndex(x=>x[3]==='specialRoot');if(i>=0)return {t:ref.t,i}}
 if(ref.t!=='Backpack'){
  const i=rows.findIndex(x=>x[3]==='contextRoot'||x[2]==='ObjectiveStatusEscort');
  if(i>=0&&rows[i]!==l&&l[6]?.page===ref.t&&!(l[6]?.target)&&l[2]!=='CMainTargetID')return {t:ref.t,i}
 }
 return null
}
function drawContextPage(cleanView){if(scene==='Backpack')drawContextBackpackPage(cleanView);else if(scene==='Crafting')drawContextCraftingPage(cleanView);else if(contextJoinNames.includes(scene))drawContextJoinPage(cleanView);else if(contextModeNames.includes(scene))drawContextModePage(cleanView);else if(contextRoundNames.includes(scene))drawContextRoundPage(cleanView);else if(contextSpecialNames.includes(scene))drawContextSpecialPage(cleanView);else if(contextInspectionNames.includes(scene))drawContextInspectionPage(cleanView);else drawContextGamePage(cleanView)}
function inspectContextPage(l){if(scene==='Backpack')inspectContextBackpack(l);else if(scene==='Crafting')inspectContextCrafting(l);else if(contextJoinNames.includes(scene))inspectContextJoin(l);else if(contextModeNames.includes(scene))inspectContextMode(l);else if(contextRoundNames.includes(scene))inspectContextRound(l);else if(contextSpecialNames.includes(scene))inspectContextSpecial(l);else if(contextInspectionNames.includes(scene))inspectContextInspection(l);else inspectContextGame(l)}
function drawContextGameBackdrop(page){
 const prior={scene,tab,role,mode};
 try{
  scene='Gameplay';tab='Layers';mode='Round';
  if(page==='EngineerBuild'||page==='EngineerDestroy')role=9;else if(page==='Medic')role=5;else if(page==='QuickSwitch')role=3;
  drawGame(true,{skipKinds:page==='Medic'?['ammo','medic','flag','teams','target']:['Arena','MvM'].includes(page)?['flag','teams','timer','koth']:['flag','teams']});
 }finally{({scene,tab,role,mode}=prior)}
}
function contextPageFolder(t,l){
 if(contextModeNames.includes(t))return contextModeFolder(t,l);
 if(contextRoundNames.includes(t))return contextRoundFolder(t,l);
 if(contextSpecialNames.includes(t))return contextSpecialFolder(t,l);
 if(contextInspectionNames.includes(t))return contextInspectionFolder(t,l);
 if(t==='Backpack'){
  if(dashboardLayer(l))return 'Shared dashboard navigation';
  if(l[1]===characterFile)return 'Shared frame & tabs';
  if(['backpackRoot','backpackGrid','backpackCards'].includes(l[3]))return 'Inventory grid & card template';
  if(['backpackPages','backpackPageButton'].includes(l[3])||/page|arrow/i.test(l[2]))return 'Paging';
  return 'Filters & controls'
 }
 if(t==='Crafting'){
  if(dashboardLayer(l))return 'Shared dashboard navigation';if(l[1]===characterFile)return 'Shared frame & tabs';
  if(/filter/i.test(l[3]))return 'Recipe filters';if(/grid|card/i.test(l[3]))return 'Input/output card template';
  if(/recipe|scroller|list/i.test(l[2]+' '+l[3]))return 'Native recipe list & selection';return 'Crafting controls'
 }
 if(contextJoinNames.includes(t)){
  if(l[3]==='joinModel')return 'Native 3D model (sample)';if(/team|join|red|blue|spectate|auto/i.test(l[2])&&t==='TeamPicker')return 'Team selection controls';
  if(contextJoinClasses.includes(l[2].toLowerCase())||/^num/i.test(l[2]))return 'Class selection controls';return 'Native frame & controls'
 }
 if(['EngineerBuild','EngineerDestroy'].includes(t)){
  if(l[3]==='contextItem')return (contextBuildingNames[l[6]?.slot]||'Building')+' specific overrides';
  if(l[3]==='contextTemplate')return 'Shared '+(contextStateLabels[l[6]?.state]||l[6]?.state||'state')+' template';
  if(l[3]==='contextSlot')return 'Building slot states';
  return 'Menu frame & labels'
 }
 if(t==='Medic')return /^contextTarget/.test(l[3])||/target/i.test(l[1]+' '+l[2])?'Target ID':'ÜberCharge';
 return l[3]==='contextRoot'?'Native panel position':t==='Payload'?'Payload track & cart':'Control point & capture progress'
}
function restoreContextPreview(p){
 restoreContextModeState(p.contextModeState);restoreContextRoundState(p.contextRoundState);restoreContextSpecialState(p.contextSpecialState);restoreContextInspectionState(p.contextInspectionState);restoreSpeedometerSample(p);
 backpackPreviewCount=[1,5,10,20,30,50].includes(p.backpackPreviewCount)?p.backpackPreviewCount:20;
 backpackPreviewPage=Number.isInteger(p.backpackPreviewPage)?clamp(p.backpackPreviewPage,1,backpackPreviewCount):1;
 contextCraftingCategory=Number.isInteger(p.contextCraftingCategory)?clamp(p.contextCraftingCategory,0,contextCraftingCategoryNames.length-1):0;
 contextCraftingRecipeIndex=Number.isInteger(p.contextCraftingRecipeIndex)?clamp(p.contextCraftingRecipeIndex,0,contextCraftingRecipeSamples[contextCraftingCategory].length-1):0;
 const j=p.contextJoinState;if(j&&typeof j==='object'){
  if(['blue','red'].includes(j.team))contextJoinState.team=j.team;if(contextJoinClasses.includes(j.classId))contextJoinState.classId=j.classId;
  if(['normal','full','highlander'].includes(j.teamState))contextJoinState.teamState=j.teamState;contextJoinState.mvm=j.mvm===true
 }
 const s=p.contextState;
 if(!s||typeof s!=='object')return;
 for(const page of ['EngineerBuild','EngineerDestroy'])if(Array.isArray(s[page])&&s[page].length===4&&s[page].every(v=>contextStates[page].includes(v)))contextState[page]=[...s[page]];
 if(['normal','vaccinator'].includes(s.medic))contextState.medic=s.medic;
 if(['scout','medic'].includes(s.target))contextState.target=s.target;
 if(Number.isFinite(s.charge))contextState.charge=clamp(s.charge,0,100);
 if(Number.isFinite(s.payloadProgress))contextState.payloadProgress=clamp(s.payloadProgress,0,100);
 if(['push','blocked','recede'].includes(s.payloadMotion))contextState.payloadMotion=s.payloadMotion;
 if(['capture','blocked','idle'].includes(s.cpCapture))contextState.cpCapture=s.cpCapture;
}

// Source and chat scheme editors preserve #base and target the owning resource.
const sourceSchemeFile='resource/sourcescheme.res',sourceSchemeBaseFile='resource/sourceschemebase.res',chatSchemeFile='resource/chatscheme.res';
const editorSchemes=[[SCHEME,'Client HUD'],[sourceSchemeFile,'Source / menus'],[sourceSchemeBaseFile,'Source base'],[chatSchemeFile,'Chat']];
let activeEditorScheme=SCHEME,extendedFontRow='',extendedFontVariant='',minmodeSample=false,minmodeControl='health';
function schemeChooser(){
 left.append(field('Scheme',select(editorSchemes,activeEditorScheme,v=>{activeEditorScheme=v;filter='';extendedFontRow='';extendedFontVariant='';render()})));
}
function schemeResourceChain(f){
 // SourceScheme inherits its stock base; show the owners rather than flattening it.
 return f===sourceSchemeFile&&tree(f).entries.some(n=>n.type==='base'&&n.path.toLowerCase()==='sourceschemebase.res')?[sourceSchemeBaseFile,f]:[f]
}
function nativeSchemePairs(f){
 const rows=new Map();
 for(const file of schemeResourceChain(f)){
  for(const group of ['Colors','BaseSettings']){
   const b=findBlock(tree(file),group);
   for(const e of b?.entries||[]){
    if(e.type==='pair'&&windowsSchemePairs(b,e.key).at(-1)===e)rows.set(group+'/'+e.key.toLowerCase(),{file,group,block:b,key:e.key,value:e.value})
   }
  }
 }
 return [...rows.values()]
}
function schemeRgba(f,v,rows=nativeSchemePairs(f)){
 for(let i=0;i<12;i++){
  const a=String(v).trim();
  if(/^\d+\s+\d+\s+\d+(?:\s+\d+)?$/.test(a)){
   const vals=a.split(/\s+/).map(Number);if(vals.some(n=>n>255))return null;
   return [...vals.slice(0,3),vals[3]??255]
  }
  const r=rows.find(p=>p.group==='Colors'&&p.key.toLowerCase()===a.toLowerCase())||rows.find(p=>p.key.toLowerCase()===a.toLowerCase());
  if(!r)return null;v=r.value
 }
 return null
}
function replaceSchemeColor(f,group,key,rgba){
 if(!editorSchemes.some(([p])=>p===f)||!['Colors','BaseSettings'].includes(group)||!Array.isArray(rgba)||rgba.length!==4||!rgba.every(n=>Number.isInteger(n)&&n>=0&&n<=255))throw Error('Invalid scheme color.');
 const b=findBlock(tree(f),group);
 if(!b||!windowsSchemePairs(b,key).length)throw Error('Missing native scheme setting.');
 writeSchemePair(f,b,key,rgba.join(' '))
}
function extendedSchemePalette(){
 if(activeEditorScheme===SCHEME)return false;
 const f=activeEditorScheme,rows=nativeSchemePairs(f),colors=rows.map(r=>({...r,rgba:schemeRgba(f,r.value,rows)})).filter(r=>r.rgba);
 const label=editorSchemes.find(([p])=>p===f)[1];
 right.append(el('h2',label+' colors'),fileLabel(f),hint('Colors and aliases are native. Editing an alias replaces that setting with a literal; inherited entries are edited in their named base file. Other consumers of that base may also change.'),btn('Inspect scheme resource',()=>openRes(f,'Colors'),'wide'),btn('Revert selected scheme file',()=>resetResource(f),'wide'));
 if(f===sourceSchemeFile&&schemeResourceChain(f).length>1)right.append(btn('Inspect inherited Source base',()=>openRes(sourceSchemeBaseFile,'Colors'),'wide'));
 const find=input('',()=>{});find.placeholder='Search '+colors.length+' colors';find.value=filter;
 const fieldset=el('div',null,'fields');
 const fill=()=>{
  fieldset.replaceChildren();
  for(const r of colors.filter(o=>(o.key+' '+o.group+' '+o.value).toLowerCase().includes(filter.toLowerCase()))){
   const hex='#'+r.rgba.slice(0,3).map(n=>n.toString(16).padStart(2,'0')).join(''),a=r.rgba[3];
   const set=(color,alpha)=>change(()=>replaceSchemeColor(r.file,r.group,r.key,[1,3,5].map(i=>parseInt(color.slice(i,i+2),16)).concat(alpha)));
   const n=input(hex,x=>set(x,a),'color'),alpha=input(a,x=>set(hex,x),'number',0,255);
   n.setAttribute('aria-label',r.key+' color');alpha.setAttribute('aria-label',r.key+' alpha');
   const control=field(r.key+(r.file!==f?' (base)':''),add(el('span',null,'pick'),n,alpha));
   control.title=r.file+' / '+r.group+' / '+r.value;fieldset.append(control)
  }
 };
 find.oninput=()=>{filter=find.value;fill()};fill();detail.append(find,fieldset);
 return true
}
function windowsSchemeBlock(b){
 const c=String(b.condition||'').trim();if(!c)return true;
 const m=c.match(/^\[(!?)\$(WIN32|WINDOWS|X360|PS3|LINUX|OSX|POSIX)\]$/i);if(!m)return false;
 const win=['WIN32','WINDOWS'].includes(m[2].toUpperCase());return m[1]?!win:win
}
const windowsSchemePairs=(b,k)=>b?.entries.filter(e=>e.type==='pair'&&e.key.toLowerCase()===k.toLowerCase()&&windowsSchemeBlock(e))||[];
function writeSchemePair(f,b,k,v){
 v=String(v);if(!clean(k)||!clean(v,512))throw Error('Use a single value without quotes or backslashes.');
 const t=file(f),e=windowsSchemePairs(b,k).at(-1);
 const a=e?t.slice(0,e.start)+'"'+v+'"'+t.slice(e.end):t.slice(0,b.close)+'\n\t\t"'+k+'"\t"'+v+'"\t[$WIN32]\n\t'+t.slice(b.close);
 parseKv(a);S.files[f]=a
}
function nativeSchemeFonts(f){
 const rows=new Map();
 for(const file of schemeResourceChain(f)){
  const fonts=findBlock(tree(file),'Fonts');
  for(const g of childBlocks(fonts).filter(windowsSchemeBlock)){
   for(const b of childBlocks(g).filter(windowsSchemeBlock)){
    const id=g.name+'/'+b.name,key=id.toLowerCase();
    rows.set(key,{id,file,group:g.name,variant:b.name,b,condition:b.condition||g.condition||'',base:rows.get(key)||null})
   }
  }
 }
 return [...rows.values()]
}
function nativeFontValue(row,key){
 const v=windowsSchemePairs(row?.b,key).at(-1)?.value??'';
 return v!==''?v:row?.base?nativeFontValue(row.base,key):''
}
function extendedSchemeTypography(){
 if(activeEditorScheme===SCHEME)return false;
 const f=activeEditorScheme,rows=nativeSchemeFonts(f),groups=[...new Set(rows.map(r=>r.group))];
 right.append(el('h2',editorSchemes.find(([p])=>p===f)[1]+' typography'),fileLabel(f),btn('Inspect all raw font variants',()=>openRes(f,'Fonts'),'wide'),hint('Native Windows variants and inherited entries. Platform-specific edit targets preserve other conditional alternatives; shared unconditional fields still affect all platforms. Client HUD supports custom font import; these schemes use installed or registered families.'));
 if(!groups.length){detail.append(hint('No Windows font entries in this resource.'));return true}
 const group=groups.includes(extendedFontRow)?extendedFontRow:groups[0],choices=rows.filter(r=>r.group===group),entry=choices.find(r=>r.variant===extendedFontVariant)||choices[0];
 const q=input('',()=>{});q.placeholder='Search fonts';
 const listEl=el('div',null,'list');
 const show=()=>{listEl.replaceChildren();for(const name of groups.filter(o=>o.toLowerCase().includes(q.value.toLowerCase())))listEl.append(btn(name,()=>{extendedFontRow=name;extendedFontVariant='';render()},name===group?'active':''))};
 q.oninput=show;show();left.append(title('Font styles'),q,listEl);
 right.append(field('Resolution variant',select(choices.map(r=>[r.variant,r.variant+(nativeFontValue(r,'yres')?' · '+nativeFontValue(r,'yres'):'')+(r.file!==f?' (base)':'')]),entry.variant,v=>{extendedFontRow=group;extendedFontVariant=v;render()})),fileLabel(entry.file+' / '+entry.id));
 const keys=['name','tall','weight','antialias','outline','dropshadow','blur','additive'];
 for(const key of keys){
  const v=nativeFontValue(entry,key);
  const c=input(v,x=>change(()=>writeSchemePair(entry.file,entry.b,key,x)));
  right.append(field(key==='name'?'Family':key,c))
 }
 right.append(btn('Inspect this font group',()=>openRes(entry.file,entry.group),'wide'));
 const preview=el('div',f===chatSchemeFile?'Scout: Incoming! · Medic: Charge ready':'Community servers · Settings · Console','fontdemo');
 preview.style.fontFamily=(nativeFontValue(entry,'name')||'Arial')+', sans-serif';
 preview.style.fontSize=clamp(px(nativeFontValue(entry,'tall'))*1.6||20,15,68)+'px';
 preview.style.fontWeight=String(px(nativeFontValue(entry,'weight'))||400);
 detail.append(el('h2',group),preview,hint('Sample typography; actual engine fonts and resolution rules are evaluated in TF2.'));
 return true
}

// Geometry presets write the game's existing position keys, not editor-only state.
const layoutPresets=['Default','Centered','Classic'];
const hudLayoutTargets=[[pfile,'HudPlayerHealth'],[LAY,'HudWeaponAmmo']];
function layoutPresetValues(name,minimal=false){
 const key=String(name).toLowerCase();
 if(key==='default')return hudLayoutTargets.map(([f,id])=>{
  const b=findBlock(parseKv(db.files[f]),id),suffix=minimal?'_minmode':'';
  return ['xpos','ypos'].map(k=>val(b,k+suffix,val(b,k)))
 });
 if(key==='centered')return minimal?[['c-200','r88'],['c+48','r36']]:[['c-220','r115'],['c+50','r55']];
 if(key==='classic')return minimal?[['c-165','c+30'],['c+32','c+70']]:[['c-178','c+30'],['c+34','c+64']];
 throw Error('Unknown HUD layout preset.')
}
function applyHudLayoutPreset(name,minimal=false){
 const values=layoutPresetValues(name,minimal),suffix=minimal?'_minmode':'';
 hudLayoutTargets.forEach(([f,id],i)=>{
  const b=findBlock(tree(f),id);
  if(!b)throw Error('Missing native HUD panel '+id);
  patch(f,b,{['xpos'+suffix]:values[i][0],['ypos'+suffix]:values[i][1]})
 })
}
function nativeMinmodeRows(kind){
 const files=kind==='ammo'?[LAY,afile]:kind==='main'?[LAY]:kind==='class'?[UI+'hudplayerclass.res']:kind==='match'?[UI+'hudmatchstatus.res',UI+'hudobjectivekothtimepanel.res']:kind==='meter'?Object.keys(db.files).filter(f=>/^resource\/ui\/(?:huditemeffectmeter.*|hudmediccharge|huddemomanpipes|huddemomancharge|hudbowcharge)\.res$/.test(f)):[pfile];
 return files.flatMap(f=>blocks(tree(f)).filter(({b})=>(kind!=='ammo'||f!==LAY||b.name==='HudWeaponAmmo')&&b.entries.some(e=>e.type==='pair'&&/_minmode$/i.test(e.key)&&pcs(b,e.key).includes(e))).map(({b})=>({f,b,keys:[...new Set(b.entries.filter(e=>e.type==='pair'&&/_minmode$/i.test(e.key)&&pcs(b,e.key).includes(e)).map(e=>e.key))]})))
}
function hudLayoutRects(minimal=false){
 const get=(b,k,d='')=>val(b,k+(minimal?'_minmode':''),val(b,k,d));
 const rect=(b,parent=[0,0,W,H])=>{const [x,y,w,h]=parent,bw=num(get(b,'wide','100'),w),bh=num(get(b,'tall','30'),h);return [x+num(get(b,'xpos','0'),w,bw),y+num(get(b,'ypos','0'),h,bh),bw,bh]};
 const parent=rect(findBlock(tree(LAY),'HudPlayerStatus')),hp=rect(findBlock(tree(pfile),'HudPlayerHealth'),parent),ammo=rect(findBlock(tree(LAY),'HudWeaponAmmo'));
 return [rect(findBlock(tree(pfile),'PlayerStatusHealthValue'),hp),rect(findBlock(tree(afile),'AmmoInClip'),ammo)]
}
function addNativeLayoutModeButtons(){
 const entries=[['NORMAL HUD','cl_hud_minmode 0'],['MINIMAL HUD','cl_hud_minmode 1']];
 const missing=entries.filter(([,cmd])=>!S.buttons.some(b=>buttonPageOf(b)==='Menu'&&b.action===custom&&b.cmd.trim()===cmd));
 if(S.buttons.length+missing.length>32)throw Error('Remove a custom button before adding these options.');
 const occupied=S.buttons.filter(b=>buttonPageOf(b)==='Menu'&&b.show);
 for(const [label,cmd] of missing){let y=388;while(y>=48&&occupied.some(b=>b.x<54&&b.x+b.w>-54&&b.y<y+24&&b.y+b.h>y))y-=28;
  if(y<48)throw Error('Make room on the Main Menu before adding mode buttons.');
  const b={...newButton(custom,-54,y),label,cmd,scene:'Menu'};S.buttons.push(b);occupied.push(b)
 }
}
function layoutPresetPanel(){
 const section=el('div',null,'fields');
 section.append(title('Native health / ammo layouts'),hint('Presets change health and ammo geometry only; styling, warning effects and live values stay intact. Classic places the numbers nearer the center. Minimal mode uses native cl_hud_minmode keys; it is a separate in-game cvar.'));
 section.append(field('Edit layout mode',select([['normal','Normal'],['minimal','Minimal (cl_hud_minmode)']],minmodeSample?'minimal':'normal',v=>{minmodeSample=v==='minimal';render()})));
 section.append(row(...layoutPresets.map(name=>btn(name,()=>change(()=>applyHudLayoutPreset(name,minmodeSample),(minmodeSample?'Minimal ':'')+name+' HUD geometry applied.')))));
 section.append(btn('Add Normal / Minimal mode buttons to Main Menu',()=>change(addNativeLayoutModeButtons,'Native mode buttons added; move or remove them on the Main Menu.')),hint('Optional native commands cl_hud_minmode 0/1; use Reload HUD if needed. No first-run script or game configuration overwrite.'));
 const sample=el('div');sample.setAttribute('aria-label',(minmodeSample?'Minimal':'Normal')+' health and ammo schematic');sample.style.position='relative';sample.style.aspectRatio=String(W/H);sample.style.background='#252d35';sample.style.borderRadius='4px';sample.style.overflow='hidden';sample.style.maxWidth='320px';
 hudLayoutRects(minmodeSample).forEach(([x,y,w,h],i)=>{
  const mark=el('span',i?'6 / 32':'125');mark.style.position='absolute';mark.style.left=(x/W*100)+'%';mark.style.top=(y/H*100)+'%';mark.style.width=(w/W*100)+'%';mark.style.height=Math.max(h/H*100,5)+'%';mark.style.color='#fff';mark.style.fontSize='10px';mark.style.textAlign='center';mark.style.background=i?'#655b45':'#6d403c';sample.append(mark)
 });
 section.append(sample,hint('Small diagram previews the selected mode positions; the main canvas remains the normal-mode HUD.'));
 if(minmodeSample){
  section.append(field('Minimal fields',select([['health','Health'],['ammo','Ammo'],['main','Main HUD layout'],['class','Class portrait'],['match','Match and objective'],['meter','Weapon and class meters']],minmodeControl,v=>{minmodeControl=v;render()})));
  const entries=nativeMinmodeRows(minmodeControl);
  for(const {f,b,keys} of entries){
   const group=el('details');group.append(el('summary',b.name),fileLabel(f),props(f,b,keys));
   section.append(group)
  }
 }
 detail.append(section)
}

// Native Screens: select an installed resource, then edit individual existing VGUI value tokens.
const visualGroups=[
 ['Inventory & equipment',/^(econ\/(backpack|itemmodelpanel|itemselection|itemcriteria|inspection|paintkit)|backpack|charinfoarmory|iteminspection)/],
 ['Crafting, trade & store',/^(crafting|econ\/(store\/|collectioncrafting|trading|craft|confirmapply|dynamicrecipe|recipe|itempickup)|store|armory)/],
 ['Team, class & character',/^(teammenu|classselection|classmenu|hudarenateammenu)/],
 ['Build, disguise & taunt',/^(build_menu\/hudmenu|destroy_menu\/hudmenu|disguise_menu\/hudmenu|hudmenutauntselection)/],
 ['Matchmaking, friends & party',/^(mainmenuoverride|matchmaking|dashboardparty|steamfriend|ingamequeuestatus|party|lobby|casualwelcome)/],
 ['Alerts & confirmations',/^(hudalert|.*notification|econ\/confirmdialog|confirmabandon|messageboxdialog|genericconfirm|confirmquit)/],
 ['Stats, ranks & options',/^(statsummary|casualrankpanel|pvprankpanel|pvpcasualrankpanel|tfadvancedoptionsdialog|statpanel_base)/],
 ['Loading, map info & MOTD',/^(loadingdialog|intromenu|mapinfomenu|textwindow)/],
 ['Target ID, chat & buildings',/^(targetid|hud_obj_|basechat|chatfilters|chatpopup|huddamageaccount|hudhealthaccount|disguisestatus|buildingstatus)/],
 ['Match status, spectating & results',/^(hudmatch|spectator|freezepanel|winpanel|respawn|hudtournament|hudstopwatch|selectplayerdialog_duel)/],
 ['Objectives, Arena & PASS Time',/^(hudobjective|objective|hudbosshealth|controlpoint|hudaren|hudpasstime|robotdestruction|tfhudrobotdestr|flagstatus|flagcallout|huditemeffectmeter_kartcharge)/],
 ['MvM, upgrades & training',/^(mvm|hudmannvsmachine|hudupgrade|.*wavestatus|revivedialog|training|hudtraining)/]
];
const vrCatalogCache=new WeakMap();
const visualPretty={
 'mainmenuoverride':'Main menu',
 'econ/backpackpanel':'Backpack', 'classselection':'Class selection','teammenu':'Team selection','hudarenateammenu':'Arena team selection','hudmenutauntselection':'Taunt selection','build_menu/hudmenuengybuild':'Engineer build menu','destroy_menu/hudmenuengydestroy':'Engineer destroy menu','disguise_menu/hudmenuspydisguise':'Spy disguise menu','statsummary':'Stats summary','loadingdialog':'Loading dialog','econ/store/v2/storepanel':'Mann Co. Store','targetid':'Target ID','freezepanel_basic':'Freeze cam','hudmatchstatus':'Match status','hudmatchsummary':'Post-match summary','matchmakingdashboardplaylist':'Matchmaking playlist','matchmakingdashboardcasualcriteria':'Casual map selection','hudobjectiveplayerdestruction':'Player Destruction','hudobjectiverobotdestruction':'Robot Destruction','hudbosshealth':'Boss health','hudpasstimeballstatus':'PASS Time ball status','hudupgradepanel':'MvM upgrades','wavestatuspanel':'MvM wave status','spectator':'Spectator panel','tfadvancedoptionsdialog':'Advanced options','econ/inspectionpanel':'Item inspection','hudobjectiveflagpanel':'CTF flags','econ/collectioncraftingdialog':'Trade-up','steamfriendpanel':'Friends','dashboardpartymember':'Party member'
};
function visualResourceCatalog(files){
 if(files&&vrCatalogCache.has(files))return vrCatalogCache.get(files);
 const entries=[];
 for(const file of Object.keys(files||{})){
  if(!file.startsWith('resource/')||!file.endsWith('.res'))continue;
  const stem=file.replace(/^resource\/(?:ui\/)?/,'').slice(0,-4),controller=/(?:_sc|_360)(?:$|\/)/.test(stem),normal=stem.replace(/_(?:sc|360)(?=\/|$)/g,'');
  const group=visualGroups.find(([,test])=>test.test(normal));if(!group&&!file.startsWith('resource/ui/'))continue;
  entries.push({file,group:controller?'Controller variants':group?.[0]||'Other native UI',label:(visualPretty[normal]||normal)+(controller?(stem.includes('_360')?' (Xbox 360)':' (controller)'):'')})
 }
 entries.sort((a,b)=>a.label.localeCompare(b.label)||a.file.localeCompare(b.file));if(files)vrCatalogCache.set(files,entries);return entries
}
const visualGeomKeys=/^(xpos|ypos|zpos|wide|tall)$/i,visualBoolean=/^(visible|enabled|paintbackground|paintborder|scaleimage|tileimage|wrap|centerwrap|proportional)$/i;
const visualFieldBase=k=>k.replace(/_(minmode|lodef)$/i,'');
const visualEditable=k=>(k=visualFieldBase(k),visualGeomKeys.test(k)||visualBoolean.test(k)||vrSoundField(k)||nativeButtonImagePattern.test(k)||k.toLowerCase()==='command'||/^(labeltext|label|text|font|delta_item_font(?:_big)?|(?:positive|negative)color|text_[xy]|delta_item_(?:x|start_y|end_y)|textalignment|textinset[xy]|image|icon|teambg_[23]|border|border_(default|armed|depressed)|[a-z0-9_]*(?:fgcolor|bgcolor|drawcolor|textcolor)(?:_override)?|alpha)$/i.test(k));
function visualResourceModel(text){
 const controls=[];
 function visit(node,prefix='',names=[],parent=null,inherited=[]){
  node.entries.forEach((b,i)=>{
   if(b.type!=='block')return;
   const id=prefix?prefix+'.'+i:String(i),path=[...names,b.name],guards=[...inherited,...(b.condition?[b.condition]:[])];
   const pairs=b.entries.map((p,index)=>({...p,index})).filter(p=>p.type==='pair');
   const fields=pairs.filter(p=>visualEditable(p.key));
   const controlType=pairs.find(p=>p.key.toLowerCase()==='controlname')?.value;
   const isControl=fields.length>0;
   if(isControl)controls.push({id,path,name:b.name,controlType:controlType||'Resource block',fields,guards,parent,node:b});
   visit(b,id,path,isControl?id:parent,guards);
  })
 }
 visit(parseKv(text));return controls;
}
function visualResourcePatch(text,blockId,fieldIndex,value){
 const block=visualResourceModel(text).find(b=>b.id===blockId),f=block?.fields.find(p=>p.index===fieldIndex);
 if(!f)throw Error('Pick an editable native field.');
 if(typeof value!=='string'||value.length>512||/[\x00-\x1f\x7f]/.test(value))throw Error('Use a single-line native value (up to 512 characters).');
 if(f.key.toLowerCase()==='command'&&!nativeActionValidValue(value))throw Error('Use a single-line native command without quotes or backslashes.');
 if(visualBoolean.test(visualFieldBase(f.key))&&!/^[01]$/.test(value))throw Error('Use 0 or 1 for this switch.');
 if(vrSoundField(f.key)&&value&&!/^[a-zA-Z0-9_/-]+\.(?:wav|mp3)$/i.test(value))throw Error('Use a relative sound file path or leave blank.');
 if(/^alpha$/i.test(f.key)&&(!/^\d{1,3}$/.test(value)||+value>255))throw Error('Alpha must be 0–255.');
 if(visualGeomKeys.test(visualFieldBase(f.key))&&!/^[-+a-zA-Z0-9. ]{1,48}$/.test(value))throw Error('Use a native VGUI coordinate or dimension.');
 if(value===f.value)return text;
 if(!Number.isInteger(f.start)||!Number.isInteger(f.end))throw Error('Missing native token offsets.');
 const changed=text.slice(0,f.start)+'"'+value.replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"'+text.slice(f.end);
 parseKv(changed);return changed;
}

const vrTextureId=/^studio_visual\/img_[0-9a-f]{16}$/;
const vrMaterialField=k=>(k=visualFieldBase(k),nativeButtonImagePattern.test(k)||/^teambg_[23]$/i.test(k)); // "icon" may be an engine registry identifier, not a texture path.
function visualTextureId(value){
 const normalized=String(value).toLowerCase().replaceAll('\\','/').replace(/^\.\.\/vgui\//,'').replace(/\.vmt$/,'');
 return vrTextureId.test(normalized)?normalized:null
}
function visualTextureRefs(files){
 const refs=new Set();
 for(const [path,source] of Object.entries(files||{})){
  if(typeof source!=='string'||!path.endsWith('.res')||!(/studio_visual/i.test(source)))continue;
  const walk=node=>{for(const entry of node.entries){
   if(entry.type==='block')walk(entry);
   else if(entry.type==='pair'){
    const id=visualTextureId(entry.value);
    if(id)refs.add(id)
   }
  }};
  walk(parseKv(source));
 }
 return refs
}
function visualUploadSources(){return Object.values(S.visualUploads||{})}
function checkVisualUploads(p){
 if(!Object.hasOwn(p,'visualUploads'))p.visualUploads={};
 const map=p.visualUploads;
 if(!map||typeof map!=='object'||Array.isArray(map)||Object.keys(map).length>120)throw Error('Invalid native screen artwork.');
 let total=0;
 for(const [id,src] of Object.entries(map)){
  if(!vrTextureId.test(id)||!validSrc(src))throw Error('Invalid native screen image.');
  total+=src.length
 }
 if(total>32000000)throw Error('Use smaller native screen images (32 MB design limit).');
 const refs=visualTextureRefs(p.files);
 for(const id of refs)if(!Object.hasOwn(map,id))throw Error('Missing native screen image: '+id);
 // Source editor, reset and undo can remove the last use of a material.
 p.visualUploads=Object.fromEntries(Object.entries(map).filter(([id])=>refs.has(id)));
}
function vrImageId(src){
 let a=2166136261,b=3335557771;
 for(let i=0;i<src.length;i++){a=Math.imul(a^src.charCodeAt(i),16777619);b=Math.imul(b^src.charCodeAt(i),2246822519)}
 const part=n=>(n>>>0).toString(16).padStart(8,'0');
 return 'studio_visual/img_'+part(a)+part(b)
}
function exportVisualUploads(files){
 const refs=visualTextureRefs(files);
 for(const id of refs){
  const src=S.visualUploads?.[id],img=src&&decals.get(src);
  if(!validSrc(src)||!img)throw Error('Missing or loading native screen artwork: '+id);
  const cv=el('canvas'),power=n=>Number.isInteger(n)&&n>=1&&n<=512&&(n&(n-1))===0;
  cv.width=img.width;cv.height=img.height;
  if(!power(cv.width)||!power(cv.height))throw Error('Invalid native screen image dimensions.');
  const c=cv.getContext('2d');c.drawImage(img,0,0);
  const key='vgui/'+id;
  files['materials/'+key+'.vtf']=encodePixels(c,cv.width,cv.height);
  files['materials/'+key+'.vmt']='"UnlitGeneric"\n{\n "$basetexture" "'+key+'"\n "$translucent" "1"\n "$ignorez" "1"\n "$vertexcolor" "1"\n "$vertexalpha" "1"\n}\n';
 }
}
function vrApplyUpload(path,source,control,field,png){
 if(!vrMaterialField(field.key)||!validSrc(png))throw Error('Select a native image field and supported artwork.');
 const id=vrImageId(png),existing=S.visualUploads?.[id];
 if(existing&&existing!==png)throw Error('Native image identifier collision. Choose a different image.');
 S.visualUploads={...S.visualUploads,[id]:png};
 vrWrite(path,[[control.id,field.index,id]],source);
}
function vrStockField(path,control,field){
 const original=visualResourceModel(db.files[path]).find(b=>b.id===control.id&&b.path.join('\0')===control.path.join('\0'));
 return original?.fields.find(f=>f.index===field.index&&f.key===field.key&&f.condition===field.condition)
}


const vrSoundField=k=>/^sound_(?:armed|depressed|released)$/i.test(k);
const vrSoundName=/^ui\/studio_sound_[0-9a-f]{16}\.wav$/;
function visualSoundRefs(files){
 const refs=new Set();
 for(const [path,source] of Object.entries(files||{})){
  if(typeof source!=='string'||!path.endsWith('.res')||!/studio_sound_/i.test(source))continue;
  const walk=node=>{for(const entry of node.entries){
   if(entry.type==='block')walk(entry);
   else if(entry.type==='pair'&&vrSoundField(entry.key)&&vrSoundName.test(entry.value.toLowerCase()))refs.add(entry.value.toLowerCase())
  }};
  walk(parseKv(source))
 }
 return refs
}
function visualSoundData(src){
 if(typeof src!=='string'||src.length>1000000||!/^data:audio\/wav;base64,[A-Za-z0-9+/=]+$/.test(src))throw Error('Use a short PCM WAV file.');
 const data=Uint8Array.from(atob(src.slice(22)),c=>c.charCodeAt(0));
 const maxBytes=700000;if(data.length<44||data.length>maxBytes)throw Error('Invalid WAV size.');
 const v=new DataView(data.buffer),tag=i=>String.fromCharCode(...data.slice(i,i+4));
 if(tag(0)!=='RIFF'||tag(8)!=='WAVE'||v.getUint32(4,true)!==data.length-8)throw Error('Use a RIFF/WAVE PCM file.');
 let format=null,pcmSize=null;
 for(let pos=12;pos<data.length;){
  if(pos+8>data.length)throw Error('Invalid WAV chunk.');
  const id=tag(pos),len=v.getUint32(pos+4,true);pos+=8;
  if(pos+len>data.length)throw Error('Invalid WAV chunk.');
  if(id==='fmt '){
   if(format||!(len===16||len===18)||len===18&&v.getUint16(pos+16,true)!==0||v.getUint16(pos,true)!==1)throw Error('Use uncompressed 8/16-bit PCM WAV.');
   const ch=v.getUint16(pos+2,true),rate=v.getUint32(pos+4,true),byteRate=v.getUint32(pos+8,true),align=v.getUint16(pos+12,true),depth=v.getUint16(pos+14,true);
   if(![1,2].includes(ch)||![11025,22050,44100].includes(rate)||![8,16].includes(depth)||align!==ch*depth/8||byteRate!==rate*align)throw Error('Use mono/stereo PCM, 8/16 bit at 11.025/22.05/44.1 kHz.');
   format={align,byteRate}
  }else if(id==='data'){
   if(pcmSize!==null)throw Error('Use one PCM data chunk.');
   pcmSize=len
  }
  pos+=len+(len%2);
  if(pos>data.length)throw Error('Missing WAV chunk padding.')
 }
 if(!format||!pcmSize||pcmSize%format.align||pcmSize>format.byteRate*3)throw Error('Use a PCM sound no longer than 3 seconds.');
 return data
}
function checkVisualSounds(p){
 if(!Object.hasOwn(p,'visualSounds'))p.visualSounds={};
 if(!p.visualSounds||typeof p.visualSounds!=='object'||Array.isArray(p.visualSounds)||Object.keys(p.visualSounds).length>48)throw Error('Too many native button sounds.');
 let total=0;
 for(const [id,src] of Object.entries(p.visualSounds)){
  if(!vrSoundName.test(id))throw Error('Invalid native button sound path.');
  total+=visualSoundData(src).length
 }
 if(total>12000000)throw Error('Use smaller button sound files (12 MB limit).');
 const refs=visualSoundRefs(p.files);
 for(const id of refs)if(!Object.hasOwn(p.visualSounds,id))throw Error('Missing button sound: '+id);
 p.visualSounds=Object.fromEntries(Object.entries(p.visualSounds).filter(([id])=>refs.has(id)))
}
function exportVisualSounds(files){
 for(const id of visualSoundRefs(files)){
  const src=S.visualSounds?.[id];if(!src)throw Error('Missing button sound: '+id);
  files['sound/'+id]=visualSoundData(src)
 }
}
function vrApplySound(path,source,control,field,src){
 if(!vrSoundField(field.key))throw Error('Select a native button sound field.');
 visualSoundData(src);const id='ui/studio_sound_'+vrImageId(src).slice(-16)+'.wav',existing=S.visualSounds?.[id];
 if(existing&&existing!==src)throw Error('Sound identifier collision.');
 S.visualSounds={...S.visualSounds,[id]:src};vrWrite(path,[[control.id,field.index,id]],source)
}
function chooseVisualSound(accept){
 const picker=el('input');picker.type='file';picker.accept='.wav,audio/wav,audio/x-wav';const design=S;
 picker.onchange=async()=>{
  const f=picker.files[0];if(!f)return;
  try{
   if(f.size>700000)throw Error('Use a PCM WAV under 700 KB and 3 seconds.');
   const data=new Uint8Array(await f.arrayBuffer());let binary='';
   for(let i=0;i<data.length;i+=8192)binary+=String.fromCharCode(...data.subarray(i,i+8192));
   const src='data:audio/wav;base64,'+btoa(binary);visualSoundData(src);
   if(S===design)accept(src)
  }catch(e){warn(e)}
 };picker.click()
}

const vrState={group:'Inventory & equipment',file:'resource/ui/econ/backpackpanel.res',id:'',filter:''};
function vrValue(b,k){const ps=b.fields.filter(p=>p.key.toLowerCase()===k);return ps.findLast(p=>!p.condition)?.value??''}
function vrGeometry(b,parent){
 // Nonstandard expressions, sibling pins and runtime positions are editable but not guessed.
 const val=k=>vrValue(b,k).trim();
 if(b.node.entries.some(p=>p.type==='pair'&&p.key.toLowerCase()==='pin_to_sibling'&&p.value))return null;
 const [x,y,w,h]=parent,dimensions=[val('wide'),val('tall')],coords=[val('xpos')||'0',val('ypos')||'0'];
 const dim=(s,total)=>/^[-+]?\d*\.?\d+$/.test(s)?+s:/^f(?:\d+(?:\.\d+)?)?$/.test(s)?total-(+s.slice(1)||0):/^p(?:\d*\.?\d+)$/.test(s)?total*+s.slice(1):null;
 let ww=dim(dimensions[0],w),hh=dim(dimensions[1],h);
 if(/^o\d*\.?\d+$/.test(dimensions[0])&&hh!=null)ww=hh*+dimensions[0].slice(1);
 if(/^o\d*\.?\d+$/.test(dimensions[1])&&ww!=null)hh=ww*+dimensions[1].slice(1);
 if(ww==null||hh==null||ww<=0||hh<=0||!coords.every(s=>/^(?:[+-]?\d*\.?\d+|[rc](?:[+-]?\d*\.?\d+)?|(?:rs|cs|p)[+-]?\d*\.?\d+(?:[+-]\d*\.?\d+)?)$/.test(s)))return null;
 return [x+num(coords[0],w,ww),y+num(coords[1],h,hh),ww,hh];
}
function vrColor(value,fallback){return value?css(value,fallback):fallback}
function vrWrite(path,patches,source){
 if(!Object.hasOwn(db.files,path)||file(path)!==source)throw Error('This resource changed. Reopen the control before applying.');
 let out=source;for(const [id,index,value] of patches)out=visualResourcePatch(out,id,index,value);
 if(out===db.files[path])delete S.files[path];else S.files[path]=out;
 checkVisualUploads(S);checkVisualSounds(S);checkAnimatedTextures(S);
}
function mountVisualResources(host){
 host.replaceChildren();const catalogue=visualResourceCatalog(db.files),groupNames=[...visualGroups.map(x=>x[0]),'Controller variants','Other native UI'].filter(g=>catalogue.some(x=>x.group===g));
 if(!groupNames.length){host.append(hint('No supported native resources in this build.'));return}
 const s=vrState;if(!groupNames.includes(s.group))s.group=groupNames[0];
 const choices=catalogue.filter(x=>x.group===s.group);if(!choices.some(x=>x.file===s.file))s.file=choices[0].file;
 const source=file(s.file),refresh=()=>mountVisualResources(host),allowSwitch=()=>{if(!leave())return false;draft=false;return true};
 const group=select(groupNames,s.group,x=>{if(!allowSwitch()){group.value=s.group;return}s.group=x;s.id='';s.filter='';refresh()});
 const pick=select(choices.map(x=>[x.file,x.label]),s.file,x=>{if(!allowSwitch()){pick.value=s.file;return}s.file=x;s.id='';s.filter='';refresh()});
 const header=row(field('Screen family',group),field('Native resource',pick));
 host.append(title('Native screens'),header,fileLabel(s.file));
 const rawButton=btn('Open native source',()=>{if(!allowSwitch())return;res=s.file;blockId=0;go('Resources')});
 let model;try{model=visualResourceModel(source)}catch(e){host.append(hint('Unsupported native syntax. Source is unchanged: '+e.message),rawButton);return}
 host.append(row(rawButton,btn('Revert this file',()=>resetResource(s.file))),hint('Source layout, not a game screenshot. _minmode and _lodef fields edit the native variants; diagram shows normal fields. TF2 supplies inherited controls, inventory, live state, animations and final placement. A dashed rectangle is conditional or hidden at rest.'));
 const bases=parseKv(source).entries.filter(e=>e.type==='base').map(b=>b.path);
 const openBase=raw=>{const relative=s.file.slice(0,s.file.lastIndexOf('/')+1)+raw.replaceAll('\\','/').toLowerCase(),parts=[];for(const part of relative.split('/')){if(!part||part==='.')continue;if(part==='..')parts.pop();else parts.push(part)}const path=parts.join('/');if(!Object.hasOwn(db.files,path))return;const entry=catalogue.find(x=>x.file===path);host.append(btn('Open base: '+raw,()=>{if(!allowSwitch())return;if(entry){s.group=entry.group;s.file=entry.file;s.id='';s.filter='';refresh()}else{res=path;blockId=0;go('Resources')}}))};
 if(bases.length)host.append(hint('Inherits: '+bases.join(', ')+'. Only values declared in this file are shown.'));
 bases.forEach(openBase);
 if(!model.length){host.append(hint('This resource has no locally defined visual controls. Open its base or native source.'));return}
 if(!model.some(b=>b.id===s.id))s.id=(model.find(b=>b.fields.some(p=>p.key.toLowerCase()==='labeltext'))||model[0]).id;
 const current=model.find(b=>b.id===s.id),layout=el('div');Object.assign(layout.style,{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,290px),1fr))',gap:'12px',alignItems:'start'});
 const diagramPane=el('div'),editor=el('div');layout.append(diagramPane,editor);host.append(layout);
 const [pw,ph]=S.screen.split('x').map(Number),vw=Math.max(1,pw/ph*480),vh=480;
 const stage=el('div');stage.setAttribute('aria-label','Native resource geometry');stage.setAttribute('role','group');
 Object.assign(stage.style,{position:'relative',overflow:'hidden',aspectRatio:vw+' / '+vh,background:'#191a1c',border:'1px solid #6c6b6b',width:'100%'});
 diagramPane.append(stage);
 const rects=new Map();let rectCount=0;
 for(const b of model){
  // If the parent declares size but cannot be resolved, neither can its child's screen position.
  const parent=b.parent?rects.get(b.parent):[0,0,vw,vh];
  const r=parent&&vrGeometry(b,parent);rects.set(b.id,r);if(!r)continue;
  const [x,y,w,h]=r;if(x+w<=0||x>=vw||y+h<=0||y>=vh)continue;rectCount++;
  const active=b.id===s.id,box=el('button');box.type='button';box.title=b.path.join(' / ');box.setAttribute('aria-label',box.title);box.tabIndex=-1;
  const hidden=vrValue(b,'visible')==='0'||b.guards.length>0,fg=vrColor(vrValue(b,'fgcolor_override')||vrValue(b,'fgcolor'),'#f7f3e5');
  Object.assign(box.style,{position:'absolute',display:'flex',alignItems:'center',justifyContent:'center',left:100*x/vw+'%',top:100*y/vh+'%',width:100*w/vw+'%',height:100*h/vh+'%',minWidth:'0',minHeight:'0',padding:'0',margin:'0',borderRadius:'0',overflow:'hidden',color:fg,background:vrColor(vrValue(b,'bgcolor_override')||vrValue(b,'bgcolor'),'transparent'),border:(active?'2px':'1px')+' '+(hidden?'dashed ':'solid ')+(active?'#ffcd48':'#8798aa80'),fontSize:'clamp(7px, 0.8vw, 11px)',touchAction:'none'});
  const src=['image_default','image_normal','inactiveimage','image','activeimage','image_armed'].map(k=>vrValue(b,k)).find(Boolean),pic=src&&stockImage(materialKey(src)),ownSrc=src&&S.visualUploads?.[visualTextureId(src)];if(ownSrc||pic?.src){const img=el('img');img.src=ownSrc||pic.src;img.alt='';Object.assign(img.style,{width:'100%',height:'100%',objectFit:'contain',pointerEvents:'none'});box.append(img)}else if(pic?.getContext){const cv=el('canvas');cv.width=pic.width;cv.height=pic.height;cv.getContext('2d').drawImage(pic,0,0);Object.assign(cv.style,{width:'100%',height:'100%',objectFit:'contain',pointerEvents:'none'});box.append(cv)}
  const caption=vrValue(b,'labeltext')||vrValue(b,'text');if(caption)box.append(document.createTextNode(stockText(caption,caption)));
  let dragged=false;
  // Only translate explicit, unconditional coordinates with a reversible native anchor.
  const movable=['xpos','ypos'].map(k=>b.fields.findLast(f=>f.key.toLowerCase()===k&&!f.condition));
  if(!b.guards.length&&movable.every(f=>f&&/^(?:[+-]?\d+|[cr](?:[+-]?\d+)?)$/i.test(f.value))){
   box.style.cursor='move';box.onpointerdown=e=>{
    if(e.button!==0||draft||!stage.clientWidth||!stage.clientHeight)return;
    const sx=e.clientX,sy=e.clientY;let dx=0,dy=0;dragged=false;
    box.setPointerCapture(e.pointerId);
    box.onpointermove=ev=>{
     dx=Math.round((ev.clientX-sx)*vw/stage.clientWidth);dy=Math.round((ev.clientY-sy)*vh/stage.clientHeight);
     if(!dragged&&Math.abs(ev.clientX-sx)+Math.abs(ev.clientY-sy)<4)return;
     dragged=true;box.style.left=100*(x+dx)/vw+'%';box.style.top=100*(y+dy)/vh+'%';
    };
    const stop=()=>{box.onpointermove=box.onpointerup=box.onpointercancel=null};
    box.onpointercancel=()=>{stop();box.style.left=100*x/vw+'%';box.style.top=100*y/vh+'%';dragged=false};
    box.onpointerup=()=>{stop();if(!dragged||(!dx&&!dy))return;s.id=b.id;
     const offsets=[dx,dy],patches=movable.map((f,i)=>{const a=/^[cr]/i.test(f.value)?f.value[0].toLowerCase():'',n=Number(a?f.value.slice(1):f.value)||0;return [b.id,f.index,a+String(n+(a==='r'?-1:1)*offsets[i])]});
     change(()=>vrWrite(s.file,patches,source),'Moved native control');
    }
   }
  }
  box.onclick=()=>{if(dragged||!allowSwitch())return;s.id=b.id;refresh()};stage.append(box);
 }
 diagramPane.append(hint(rectCount+' visible diagram bounds / '+model.length+' source controls. Drag a rectangle with explicit positions to move it. Missing sizes and unresolved pins stay in the control list.'));
 const search=input(s.filter,()=>{});search.placeholder='Filter controls by name or path';search.setAttribute('aria-label','Filter native controls');
 const list=el('select');list.size=9;list.setAttribute('aria-label','Native control');list.style.width='100%';
 const fill=()=>{list.replaceChildren();const q=s.filter.trim().toLowerCase();for(const b of model){if(q&&!b.path.join('/').toLowerCase().includes(q))continue;const o=new Option(b.path.slice(1).join(' / ')||b.name,b.id);o.title=b.path.join(' / ');if(b.guards.length)o.textContent+=' '+b.guards.join(' ');list.add(o)}list.value=s.id};
 search.oninput=()=>{s.filter=search.value;fill()};list.onchange=()=>{if(!allowSwitch()){list.value=s.id;return}s.id=list.value;refresh()};fill();diagramPane.append(field('Find control',search),list);
 editor.append(title(current.name),hint(current.controlType+' · '+current.path.join(' / ')+(current.guards.length?' · '+current.guards.join(' '):'')));
 const fieldGrid=grid(),updates=new Map();const update=(f,v)=>{if(v===f.value)updates.delete(f.index);else updates.set(f.index,v);draft=updates.size>0;if(draft)noticeStudio('Native fields edited. Apply control edits to save.',true)};
 for(const f of current.fields){
  const k=f.key,control=visualBoolean.test(visualFieldBase(k))&&/^[01]$/.test(f.value)?select([['1','1 · On'],['0','0 · Off']],f.value,v=>update(f,v)):input(f.value,v=>update(f,v));
  control.setAttribute('aria-label',k+(f.condition?' '+f.condition:''));control.oninput=()=>update(f,control.value);const label=field(k+(f.condition?' '+f.condition:''),control);fieldGrid.append(label);
  if(vrSoundField(k)){
   const path=s.file,block=current,original=vrStockField(path,block,f);
   label.append(btn('Upload button sound',()=>{
    if(draft){noticeStudio('Apply or discard your native field edits first.',true);return}
    chooseVisualSound(src=>{
     if(s.file!==path||s.id!==block.id||file(path)!==source||draft){noticeStudio('Native control changed. Choose the sound again.',true);return}
     change(()=>vrApplySound(path,source,block,f,src),'Native button sound replaced')
    })
   }));
   if(original&&original.value!==f.value)label.append(btn('Restore stock sound',()=>{if(draft){noticeStudio('Apply or discard your native field edits first.',true);return}change(()=>vrWrite(path,[[block.id,f.index,original.value]],source),'Stock sound restored')}));
   const src=S.visualSounds?.[f.value.toLowerCase()];if(src){const audio=el('audio');audio.src=src;audio.controls=true;audio.preload='none';audio.style.maxWidth='100%';label.append(audio)}
  }
  if(vrMaterialField(k)){
   const path=s.file,block=current,original=vrStockField(path,block,f);
   label.append(btn('Upload image',()=>{
    if(draft){noticeStudio('Apply or discard your native field edits first.',true);return}
    chooseControlPng(png=>{
     if(s.file!==path||s.id!==block.id||file(path)!==source||draft){noticeStudio('Native control changed. Choose the image again.',true);return}
     change(()=>vrApplyUpload(path,source,block,f,png),'Native image replaced')
    })
   }));
   mountAnimationImport(label,{label:'Animated artwork',material:f.value,apply:(frames,fps)=>change(()=>{if(s.file!==path||s.id!==block.id||file(path)!==source||draft)throw Error('Native control changed. Reopen it before applying.');const id=registerAnimatedTexture(frames,fps);vrWrite(path,[[block.id,f.index,id]],source)},'Native animation applied.')});
   if(original&&original.value!==f.value)label.append(btn('Restore stock image',()=>{if(draft){noticeStudio('Apply or discard your native field edits first.',true);return}change(()=>vrWrite(path,[[block.id,f.index,original.value]],source),'Stock image restored')}));
  }
 }
 editor.append(hint('Image uploads replace an existing native material field with your own PNG/JPEG/WebP (max 512 px, power-of-two). Button sound uploads accept your own PCM WAV up to 3 seconds. Runtime icons and item models remain game-owned.'),fieldGrid,btn('Apply control edits',()=>{const patches=[...updates].filter(([i,v])=>v!==current.fields.find(f=>f.index===i)?.value).map(([i,v])=>[current.id,i,v]);if(!patches.length){noticeStudio('No field changes.');return}change(()=>{draft=false;vrWrite(s.file,patches,source)},'Native resource updated')}),btn('Discard control edits',()=>{draft=false;refresh()}));
}


// Localized presentation strings only: no item schema, gameplay state or command edits.
const localizationSources=globalThis.__studioAssetPack.localization;
const localizationCache=new Map();
let localizationFile='resource/tf_english.txt',localizationCategory='tips',localizationQuery='',localizationSelected='';
const decodeLocalization=s=>s.replace(/\\(["\\nrt])/g,(_,x)=>({n:'\n',r:'\r',t:'\t'}[x]||x));
const encodeLocalization=s=>s.replaceAll('\\','\\\\').replaceAll('"','\\"').replaceAll('\n','\\n').replaceAll('\r','\\r').replaceAll('\t','\\t');
const localizationPlaceholders=s=>(s.match(/%[A-Za-z][0-9]+|%(?:[0-9]+\$)?[-+0 #]*\d*(?:\.\d+)?[sdifuxocegpn](?![A-Za-z0-9_])|%[+\-A-Za-z0-9_]+(?: [A-Za-z0-9_+\-]+)*%|%%/g)||[]).sort();
function localizationCategoryOf(token,raw,f){
 if(/^(?:Tip|ClassTips)_/i.test(token)&&!/_(?:count|icon)$/i.test(token))return 'tips';
 if(/(?:^chat_|^filter_|^game_player_|^TF_Chat|^TF_CHAT)/i.test(token)||f.includes('/chat_'))return 'chat';
 if(/^(?:TF_Weapon_|TF_Item_|ItemTypeDesc|ItemName|TF_Quality|TF_Unique)|^(?:normal|unique|vintage|strange|rarity[0-9]+|genuine|unusual|community|selfmade|haunted|collectors|decoratedweapon)$/i.test(token))return 'items';
 return 'other'
}
function localizationEntries(f){
 if(localizationCache.has(f))return localizationCache.get(f);
 const src=localizationSources[f],out=new Map(),dup=new Set();
 if(typeof src!=='string')return out;
 // Preserve original comments, conditional lines, ordering and CRLF by replacing only quoted token values.
 const re=/^[ \t]*"([^"\r\n]+)"[ \t]+"((?:\\.|[^"\\\r\n])*)"([ \t]*(?:\/\/[^\r\n]*)?)(?=\r?$)/gm;
 // Exclude metadata, count/texture constants and ambiguous duplicate keys. Runtime uses case-insensitive localization.
 for(const m of src.matchAll(re)){
  const key=m[1],id=key.toLowerCase(),raw=m[2];
  if(id==='language'||id==='tokens'||!/^[A-Za-z0-9_.\-]+$/.test(key)||/(?:_count|_icon)$/i.test(key)||/^[\d.\-]+$/.test(raw)||/\.(?:vmt|vtf|mdl|wav|res)$/i.test(raw))continue;
  if(out.has(id)||dup.has(id)){out.delete(id);dup.add(id);continue}
  const start=m.index+m[0].length-m[3].length-1-raw.length;
  out.set(id,{key,id,raw,start,end:start+raw.length,text:decodeLocalization(raw),category:localizationCategoryOf(key,raw,f)})
 }
 localizationCache.set(f,out);return out
}
function localizationValid(entry,v){
 if(typeof v!=='string'||v.length>16384||/\x00/.test(v)||/\r(?!\n)/.test(v)||(typeof v.isWellFormed==='function'&&!v.isWellFormed()))throw Error('Invalid localized text.');
 const codes=s=>(s.match(/[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/g)||[]).join('');
 if(codes(v)!==codes(entry.text))throw Error('Keep original game text formatting control codes.');
 if(JSON.stringify(localizationPlaceholders(entry.text))!==JSON.stringify(localizationPlaceholders(v)))throw Error('Keep all original format placeholders ('+localizationPlaceholders(entry.text).join(', ')+').');
}
function checkLocalization(p){
 if(!Object.hasOwn(p,'localization'))p.localization={};
 if(!p.localization||typeof p.localization!=='object'||Array.isArray(p.localization))throw Error('Invalid localization overrides.');
 let total=0;
 for(const [f,map] of Object.entries(p.localization)){
  if(!Object.hasOwn(localizationSources,f)||!map||typeof map!=='object'||Array.isArray(map))throw Error('Unsupported localization resource.');
  const entries=localizationEntries(f);
  for(const [id,v] of Object.entries(map)){
   const entry=entries.get(id);if(!entry||id!==id.toLowerCase())throw Error('Unknown localization token.');
   localizationValid(entry,v);if(++total>5000)throw Error('Too many localization edits.');
  }
 }
}
function setLocalization(f,id,value){
 const e=localizationEntries(f).get(id);if(!e)throw Error('Unknown localization token.');
 localizationValid(e,value);
 const map={...(S.localization?.[f]||{})};
 if(value===e.text)delete map[id];else map[id]=value;
 S.localization={...(S.localization||{})};
 if(Object.keys(map).length)S.localization[f]=map;else delete S.localization[f];
}
function utf16Localization(s){
 const out=new Uint8Array(2+s.length*2),v=new DataView(out.buffer);v.setUint16(0,0xfeff,true);
 for(let i=0;i<s.length;i++)v.setUint16(2+i*2,s.charCodeAt(i),true);return out
}
function exportLocalization(files){
 checkLocalization(S);
 for(const [f,edits] of Object.entries(S.localization)){
  if(!Object.keys(edits).length)continue;
  const entries=localizationEntries(f);
  const patches=Object.entries(edits).map(([id,v])=>({e:entries.get(id),v:encodeLocalization(v.replaceAll('\r\n','\n'))})).sort((a,b)=>b.e.start-a.e.start);
  let src=localizationSources[f];for(const {e,v} of patches)src=src.slice(0,e.start)+v+src.slice(e.end);
  files[f]=utf16Localization(src)
 }
}
function localizationText(token,fallback){
 if(typeof token!=='string')return fallback;
 const id=token.replace(/^#/,'').toLowerCase();
 for(const f of ['resource/tf_english.txt','resource/chat_english.txt'])if(Object.hasOwn(S.localization?.[f]||{},id))return S.localization[f][id];
 return fallback
}
function mountLocalization(host){
 const heading=el('h2','Text & language'),intro=hint('Edit stock text tokens by language. Export writes only changed language files (UTF-16LE with BOM), keeping every other stock token. It does not change item definitions, gameplay or commands. Restart TF2 to test; other languages remain unchanged. The editor preview is English.');
 const choices=Object.keys(localizationSources).map(f=>[f,f.replace('resource/','').replace('.txt','')]);
 const allowSwitch=()=>{if(!leave())return false;draft=false;return true};
 const chooser=select(choices,localizationFile,f=>{if(!allowSwitch()){chooser.value=localizationFile;return}localizationFile=f;localizationCategory=f.includes('/chat_')?'chat':'tips';localizationSelected='';mountLocalization(host)});chooser.setAttribute('aria-label','Localization resource');
 const category=select([['tips','Loading and class tips'],['chat','Chat and player notifications'],['items','Item names, descriptions and quality'],['other','Other labels'],['all','All text tokens']],localizationCategory,c=>{if(!allowSwitch()){category.value=localizationCategory;return}localizationCategory=c;localizationSelected='';mountLocalization(host)});category.setAttribute('aria-label','Text category');
 const query=el('input');query.type='search';query.value=localizationQuery;query.placeholder='Find token or text';query.setAttribute('aria-label','Find localization token');
 const entries=localizationEntries(localizationFile);
 const count=el('div',null,'hint'),results=el('div',null,'list'),edit=el('div',null,'fields');
 const body=el('div',null,'grid');body.style.gridTemplateColumns='minmax(220px,1fr) minmax(280px,2fr)';body.style.alignItems='start';
 results.style.maxHeight='60vh';results.style.overflowY='auto';body.append(results,edit);
 const showEdit=()=>{
  edit.replaceChildren();
  const e=entries.get(localizationSelected);if(!e){edit.append(hint('Select a text token. Search by its internal name or stock text.'));return}
  const stored=S.localization?.[localizationFile]?.[e.id]??e.text;
  const t=el('textarea');t.value=stored;t.rows=7;t.style.width='100%';t.spellcheck=true;t.setAttribute('aria-label','Localized replacement text');t.oninput=()=>{draft=true;noticeStudio('Unapplied text. Apply or discard before continuing.',true)};
  const status=hint('');const slots=localizationPlaceholders(e.text);
  const apply=()=>{try{localizationValid(e,t.value);draft=false;change(()=>setLocalization(localizationFile,e.id,t.value),'Localized text saved')}catch(err){status.textContent=err.message}}
  const restore=()=>{if(allowSwitch())change(()=>setLocalization(localizationFile,e.id,e.text),'Restored stock text')};
  edit.append(title(e.key),fileLabel(localizationFile),hint('Original stock text:'),el('pre',e.text),field('Replacement',t),hint(slots.length?'Required format placeholders: '+slots.join(', '):'No runtime format placeholders.'),row(btn('Apply text',apply),btn('Restore stock text',restore),btn('Discard text edits',()=>{draft=false;showEdit();noticeStudio('Unapplied text discarded')})),status);
 };
 const refresh=()=>{
  results.replaceChildren();let matches=[...entries.values()].filter(e=>(localizationCategory==='all'||e.category===localizationCategory)&&(!localizationQuery||[e.key,e.text,S.localization?.[localizationFile]?.[e.id]||''].join(' ').toLowerCase().includes(localizationQuery.toLowerCase())));
  count.textContent=matches.length+' tokens; '+Object.keys(S.localization?.[localizationFile]||{}).length+' edited'+(matches.length>200?' (first 200 shown; narrow your search)':'');
  if(!matches.some(e=>e.id===localizationSelected))localizationSelected=matches[0]?.id||'';
  for(const e of matches.slice(0,200)){const changed=Object.hasOwn(S.localization?.[localizationFile]||{},e.id);const b=btn((changed?'* ':'')+e.key,()=>{if(!allowSwitch())return;localizationSelected=e.id;refresh()},e.id===localizationSelected?'active':'');b.title=e.text;results.append(b)}
  showEdit();
 };
 query.oninput=()=>{if(!allowSwitch()){query.value=localizationQuery;return}localizationQuery=query.value;refresh()};
 host.replaceChildren(heading,intro,row(field('Resource',chooser),field('Category',category)),query,count,body);refresh()
}

// Friendly native inspector. The preference belongs to the editor workspace, not a HUD design.
const propertyModeStorage='tf2.hud.studio.advanced-properties.v1';
function readPropertyMode(){try{return localStorage.getItem(propertyModeStorage)==='1'}catch{return false}}
let advancedProperties=readPropertyMode();
function setAdvancedProperties(value){
 const next=value===true||value==='advanced';if(next===advancedProperties)return;
 advancedProperties=next;try{localStorage.setItem(propertyModeStorage,next?'1':'0')}catch{}
 render()
}
function mountPropertyMode(host=right){
 const wrap=el('div',null,'row property-mode'),mode=select([['simple','Simple'],['advanced','Advanced']],advancedProperties?'advanced':'simple',setAdvancedProperties);
 mode.setAttribute('aria-label','Properties mode');wrap.append(field('Properties mode',mode));host.append(wrap);return wrap
}
function propertySource(f,id='',label='Native layer'){
 if(advancedProperties)return fileLabel(id?f+' / '+id:f);
 const n=el('span',label==='Native layer'?'':label,'native-property-label');if(!n.textContent)n.hidden=true;return n
}
function propertyAdvancedAction(label,fn,cls='wide'){
 if(advancedProperties)return btn(label,fn,cls);
 const n=el('span');n.hidden=true;return n
}
const nativePropertyTitle=s=>String(s??'').replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/[_-]+/g,' ').replace(/\s+/g,' ').trim().replace(/^\w/,c=>c.toUpperCase());
function friendlyMaterialLabel(path){
 const p=String(path??'').replaceAll('\\','/').replace(/\.(?:vmt|vtf)$/i,'');if(!p)return 'None';
 const stem=p.split('/').filter(Boolean).at(-1)||p;
 return nativePropertyTitle(stem)||'Local image'
}
function friendlyFontLabel(alias){
 if(!alias)return 'Default';
 let b;try{b=schemeFont(alias)}catch{}
 const actual=k=>{try{return (typeof quickPaletteFontValue==='function'&&quickPaletteFontValue(alias,k))||val(b,k)}catch{return ''}};
 const face=actual('name'),size=actual('tall'),weight=Number(actual('weight'));
 const useful=String(alias).replace(/^(?:bh_|HudFont_?|Font_?)/i,'');
 const variant=nativePropertyTitle(useful),parts=[face||variant||'HUD font'];
 if(face&&variant&&variant.toLowerCase()!==face.toLowerCase())parts.push(variant);
 if(size)parts.push(size+' units');if(weight>=700&&!/bold/i.test(parts.join(' ')))parts.push('Bold');
 return parts.join(' · ')
}
const nativePropertyNames={
 xpos:'X position',ypos:'Y position',wide:'Width',tall:'Height',zpos:'Layer order',visible:'Visibility',enabled:'Enabled',alpha:'Opacity',opacity:'Opacity',font:'Font',labeltext:'Text',text:'Text',textalignment:'Alignment',textinsetx:'Horizontal text inset',textinsety:'Vertical text inset',
 bgcolor_override:'Background color',fgcolor_override:'Text color',fgcolor:'Text color',bgcolor:'Background color',fillcolor:'Fill color',drawcolor:'Image tint',iconcolor:'Icon tint',
 defaultfgcolor_override:'Text color',defaultbgcolor_override:'Button fill',armedbgcolor_override:'Hover fill',armedfgcolor_override:'Hover text',depressedbgcolor_override:'Pressed fill',depressedfgcolor_override:'Pressed text',
 infocus_bgcolor_override:'Focused fill',outoffocus_bgcolor_override:'Unfocused fill',titlebarfgcolor_override:'Title color',titlebarbgcolor_override:'Title bar fill',
 paintbackground:'Fill background',paintborder:'Draw border',paintbackgroundtype:'Background style',scaleimage:'Scale artwork',tileimage:'Repeat artwork',border:'Border style',border_default:'Default border',border_armed:'Hover border',border_depressed:'Pressed border',
 class_ypos:'Class row Y',class_xdelta:'Class spacing',class_wide_min:'Rest width',class_tall_min:'Rest height',class_wide_max:'Hover width',class_tall_max:'Hover height',class_wide:'Class width',class_tall:'Class height',class_dist_min:'Full-size distance',class_dist_max:'Rest-size distance',
 item_ypos:'First row Y',item_ydelta:'Row spacing',item_backpack_offcenter_x:'Grid X from center',item_backpack_xdelta:'Column spacing',item_backpack_ydelta:'Row spacing',item_xpos_offcenter_a:'Left column offset',item_xpos_offcenter_b:'Right column offset',
 selectlabely_default:'Default Y',selectlabely_onchanges:'Pending changes Y',modelpanels_spacing:'Card spacing',modelpanels_width:'Card width',modelpanels_height:'Card height',modelpanels_ypos:'Card Y',model_xpos:'Model X',model_ypos:'Model Y',model_wide:'Model width',model_tall:'Model height',model_center_x:'Center model horizontally',model_center_y:'Center model vertically',
 text_xpos:'Text X',text_ypos:'Text Y',text_wide:'Text width',text_tall:'Text height',text_center:'Center text',text_forcesize:'Native text size mode',inventory_image_type:'Inventory image size',allow_manip:'Allow model rotation',model_only:'Model only',name_only:'Name only',hide_collection_panel:'Hide collection',
 healthbonusposadj:'Health glow size',healthdeathwarning:'Low-health threshold',healthdeathwarningcolor:'Low-health color',meterfg:'Meter fill color',meterbg:'Meter background color',
 minmode:'Minimal HUD',wrap:'Wrap text',centerwrap:'Center wrapped text',dulltext:'Dim text',brighttext:'Bright text',rightjustify:'Align to right',maxdeathnotices:'Maximum killfeed rows',iconscale:'Icon scale',lineheight:'Line height',linespacing:'Line spacing',cornerradius:'Corner radius',
 linegap:'Line spacing',icon:'HUD icon',fg_image:'Progress fill image',bg_image:'Progress background image',image_lodef:'Low-resolution image',teambg_2_lodef:'RED low-resolution image',teambg_3_lodef:'BLU low-resolution image',title:'Title text',title_font:'Title font',textfont:'Text font',titletextinsetx:'Title horizontal inset',titletextinsety:'Title vertical inset',selectedcolor:'Selected color',unselectedcolor:'Unselected color',activeborder_override:'Selected border',normalborder_override:'Resting border',
 draw_corner_width:'Corner width',draw_corner_height:'Corner height',src_corner_width:'Source corner width',src_corner_height:'Source corner height',count_ypos:'Count Y',count_offset:'Count offset',support_label_yoffset:'Support label Y offset',width_spacer:'Width spacing',normal_height:'Normal height',verbose_height:'Expanded height',verbose_height_no_numbers:'Expanded height without numbers',spacer:'Spacing',horiz_inset:'Horizontal inset',page_button_y:'Page button Y',page_button_x_delta:'Page button horizontal spacing',page_button_y_delta:'Page button vertical spacing',page_button_per_row:'Page buttons per row',page_button_height:'Page button height',output_item_ypos:'Output item Y',autohide_buttons:'Automatically hide buttons',verbose:'Expanded view',use_proportional_insets_minmode:'Minimal HUD proportional insets',team1_base_x:'BLU roster X',team2_base_x:'RED roster X',max_size:'Maximum portrait size',team1_max_expand:'BLU maximum expansion',team2_max_expand:'RED maximum expansion',
 tabxindent:'Tabs left inset',tabxdelta:'Tab spacing',tabwidth:'Tab width',tabheight:'Tab height',yoffset:'Vertical offset'
};
const nativePropertyBoolean=/^(?:visible|enabled|paintbackground|paintborder|scaleimage|tileimage|wrap|centerwrap|dulltext|brighttext|rightjustify|allow_manip|model_center_[xy]|text_center|name_only|model_only|hide_collection_panel|minmode|autohide_buttons|verbose|use_proportional_insets)(?:_(?:minmode|hidef|lodef))?$/i;
const nativePropertyColor=/^(?:(?:[a-z0-9_]*(?:fgcolor|bgcolor|fillcolor|drawcolor|iconcolor|textcolor))(?:_override)?|color_[a-z0-9_]+|healthdeathwarningcolor|meterfg|meterbg|selectedcolor|unselectedcolor|image_(?:armed|selected|draw|depressed)color)(?:_(?:minmode|hidef|lodef))?$/i;
const nativePropertyGeometry=/^(?:xpos|ypos|wide|tall)(?:_(?:minmode|hidef|lodef))?$/i;
const nativePropertyNumeric=/^(?:zpos|textinset[xy]|(?:class|item|model|text|filter|tab|row|column|grid|avatar|medal|name|nemesis|score|ping|killstreak|killstreak_image|team[12]|blue|red|active|inactive|progress|weapon|preset|ammo|health|meter)[a-z0-9_]*(?:width|height|wide|tall|spacing|gap|delta|distance|offset|indent|xpos|ypos|_x|_y|_min|_max)|[a-z0-9_]+_width|(?:6v6|12v12)_gap|selectlabely_(?:default|onchanges)|healthbonusposadj|healthdeathwarning|maxdeathnotices|iconscale|lineheight|linespacing|cornerradius|tabxindent|tabxdelta|tabwidth|tabheight|yoffset|modelpanels_(?:spacing|width|height|ypos))$/i;
function nativePropertyName(key){
 const l=String(key).toLowerCase();if(nativePropertyNames[l])return nativePropertyNames[l];
 const m=l.match(/^([a-z0-9_]+)_(minmode|hidef|lodef)$/);
 if(m)return ({minmode:'Minimal HUD',hidef:'High resolution',lodef:'Low resolution'}[m[2]])+' '+(nativePropertyNames[m[1]]||nativePropertyTitle(m[1]));
 return nativePropertyTitle(key)
}
function nativePropertySimpleKind(k){
 const l=String(k).toLowerCase();
 if(nativePropertyGeometry.test(l))return 'geometry';if(nativePropertyColor.test(l))return 'color';
 if(nativePropertyBoolean.test(l))return 'boolean';if(l==='alpha'||l==='opacity')return 'opacity';
 if(/^(?:font|textfont|title_font)(?:_(?:minmode|hidef|lodef))?$/.test(l))return 'font';if(/^(?:labeltext|text|title)(?:_(?:minmode|hidef|lodef))?$/.test(l))return 'text';if(/^textalignment(?:_(?:minmode|hidef|lodef))?$/.test(l))return 'align';
 if(l==='icon')return 'icon';if(/^(?:fg_image|bg_image|image_lodef|teambg_[23]_lodef)$/.test(l))return 'material';if(l==='inventory_image_type')return 'choice';if(l==='paintbackgroundtype'||l==='text_forcesize')return '';if(/^border(?:_[a-z]+)?$|^(?:active|normal)border_override$/i.test(l))return 'border';
 if(nativePropertyNumeric.test(l.replace(/_(?:minmode|hidef|lodef)$/,''))||Object.hasOwn(nativePropertyNames,l))return 'number';
 return ''
}
const nativePropertyNumRe=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
function nativePropertyGeometrySpec(value,key){
 const raw=String(value??'').trim(),m=raw.match(/^(cs|rs|c|r|f|p|o)?([+-]?(?:\d+(?:\.\d*)?|\.\d+))?((?:[+-](?:\d+(?:\.\d*)?|\.\d+))*)$/i);
 if(!m||(!m[1]&&!m[2]))return null;
 const mode=(m[1]||'fixed').toLowerCase(),number=Number(m[2]||0),suffix=m[3]||'';
 if(!Number.isFinite(number)||Math.abs(number)>100000)return null;
 const size=/(?:^|_)(?:wide|tall|width|height)(?:_|$)/i.test(key),allowed=size?['fixed','f','p','o']:['fixed','c','r','cs','rs','p'];
 if(!allowed.includes(mode))return null;
 return {raw,mode,number,suffix,size}
}
function nativePropertyGeometryValue(spec,number,mode=spec.mode){
 if(!Number.isFinite(number)||Math.abs(number)>100000)throw Error('Use a finite HUD value between -100000 and 100000.');
 // Editing only the numeric component preserves the existing anchor and supplemental offsets.
 const n=String(Object.is(number,-0)?0:number),prefix=mode==='fixed'?'':mode,suffix=mode===spec.mode?spec.suffix:'';
 return prefix+n+suffix
}
function nativePropertyNumber(value,set,{min=-100000,max=100000,step='any'}={}){
 const n=el('input');n.type='number';n.step=String(step);n.min=min;n.max=max;n.value=String(value);
 n.onchange=()=>{const v=Number(n.value);if(!String(n.value).trim()||!Number.isFinite(v)||v<min||v>max){n.value=String(value);noticeStudio('Enter a value between '+min+' and '+max+'.',true);return}set(v)};return n
}
function nativePropertyGeometryControl(value,key,set){
 const spec=nativePropertyGeometrySpec(value,key);
 if(!spec){const out=el('div',null,'native-property-relative');out.append(hint('Relative layout · use Advanced for its native expression.'));return out}
 const modeNames=spec.size?{fixed:'Fixed size',f:'Fill available space',p:'Parent proportion',o:'Aspect ratio'}:{fixed:'From left / top',c:'From center',r:'From right / bottom',cs:'Centered relative to own size',rs:'Far edge relative to own size',p:'Parent proportion'};
 // No silent expression conversion: editing a numeric field preserves the existing mode exactly.
 const holder=el('div',null,'native-property-relative'),num=nativePropertyNumber(spec.number,n=>set(nativePropertyGeometryValue(spec,n)));
 if(spec.mode==='fixed'&&!spec.suffix){holder.append(num);return holder}
 holder.append(hint(modeNames[spec.mode]),num);
 if(spec.suffix)holder.append(hint('Additional native offsets are preserved.'));
 return holder
}
function nativePropertyRgba(value){
 const literal=String(value??'').trim();if(/^\d+(?:\s+\d+){2,3}$/.test(literal)){const n=literal.split(/\s+/).map(Number);return [n[0],n[1],n[2],n[3]??255].map(v=>Math.max(0,Math.min(255,v)))}
 let c;try{c=css(value,'rgba(239,235,222,1)')}catch{c='rgba(239,235,222,1)'}
 const hex=String(c).match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/i);if(hex)return [parseInt(hex[1].slice(0,2),16),parseInt(hex[1].slice(2,4),16),parseInt(hex[1].slice(4,6),16),hex[2]?parseInt(hex[2],16):255];
 const m=String(c).match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
 if(!m)return [239,235,222,255];return [Number(m[1]),Number(m[2]),Number(m[3]),Math.round((m[4]===undefined?1:Number(m[4]))*255)].map(v=>Math.max(0,Math.min(255,v)))
}
function nativePropertyColorControl(value,name,set){
 const rgba=nativePropertyRgba(value),hex='#'+rgba.slice(0,3).map(n=>n.toString(16).padStart(2,'0')).join(''),swatch=el('input'),holder=el('div',null,'native-property-color');
 swatch.type='color';swatch.value=hex;swatch.setAttribute('aria-label',name+' picker');swatch.onchange=()=>{const c=swatch.value;if(/^#[0-9a-f]{6}$/i.test(c))set([parseInt(c.slice(1,3),16),parseInt(c.slice(3,5),16),parseInt(c.slice(5,7),16),rgba[3]].join(' '))};
 const a=nativePropertyNumber(Math.round(rgba[3]/255*100),n=>set([...rgba.slice(0,3),Math.round(n*255/100)].join(' ')),{min:0,max:100,step:1});a.setAttribute('aria-label',name+' opacity percent');
 holder.append(row(swatch,a),hint('Color · opacity %'));return holder
}
function nativePropertyIconChoices(value){
 const found=new Map();try{const visit=node=>{for(const child of childBlocks(node)){const material=val(child,'file');if(material)found.set(child.name,nativePropertyTitle(child.name.replace(/^(?:hud_menu_|obj_status_|hud_|ico_)/i,'')));visit(child)}};visit(tree(iconFile))}catch{}
 if(value&&!found.has(value))found.set(value,nativePropertyTitle(value));return [...found].sort((a,b)=>a[1].localeCompare(b[1]))
}
function nativePropertyMaterialChoices(value){
 try{return nativeButtonMaterialChoices(value).map(([v])=>[v,friendlyMaterialLabel(v)])}catch{return [[value,friendlyMaterialLabel(value)]]}
}
function nativePropertyBorderChoices(value){
 let names=[];try{names=childBlocks(findBlock(tree(SCHEME),'Borders')).map(b=>b.name)}catch{}
 return [...new Set([value,...names])].filter(Boolean).map(v=>[v,nativePropertyTitle(v)])
}
function nativePropertyFontControl(value,name,set){
 const options=[...new Set([value,...fonts()])].filter(Boolean).map(v=>[v,friendlyFontLabel(v)]),holder=el('div',null,'native-property-font');
 const chooser=select(options,value,set);chooser.setAttribute('aria-label',name);holder.append(chooser);
 let owner;try{owner=typeof quickPaletteFontOwner==='function'&&quickPaletteFontOwner(value,'tall')}catch{}
 if(owner&&typeof setQuickPaletteFontSize==='function'){
  const n=Number(owner.e?.value);if(Number.isInteger(n)&&n>=1&&n<=250){
   const size=nativePropertyNumber(n,v=>{const target=Math.round(v);if(target===n)return;if(!confirm('This native font is shared. Change its size for all controls using it?')){size.value=String(n);return}change(()=>setQuickPaletteFontSize(value,target),'Shared native font size changed.')},{min:1,max:250,step:1});
   size.setAttribute('aria-label','Shared font size');holder.append(field('Shared size',size))
  }
 }
 return holder
}
// Suppress only fields actually covered by the selected layer's typography editor.
// Nested owners and unresolved aliases keep their normal friendly fallback.
function nativePropertyTypographyOwned(f,b){
 const owned=new Set();
 if(typeof nativeTypographyTargets!=='function'||typeof nativeTypographyNode!=='function'||typeof nativeTypographyInfo!=='function'||typeof list!=='function'||typeof sel!=='number')return owned;
 try{
  const layer=list()?.[sel];if(!layer)return owned;
  for(const target of nativeTypographyTargets(layer)){
   const data=nativeTypographyInfo(target);if(!data)continue;
   for(const ref of target.refs||[]){
    if(ref.f!==f||nativeTypographyNode(ref)!==b)continue;
    owned.add(String(ref.key).toLowerCase());
    if(data.hasAlignment){const k=nativeTypographyAlignmentKey(ref);if(k)owned.add(k.toLowerCase())}
    if(data.hasColor&&!/(?:shadow|dropshadow)/i.test(b.name||'')){const k=nativeTypographyColorKey(ref);if(k)owned.add(k.toLowerCase())}
   }
   if(data.hasColor&&target.colorRef?.f===f&&nativeTypographyNode(target.colorRef)===b){const k=nativeTypographyColorKey(target.colorRef);if(k)owned.add(k.toLowerCase())}
  }
 }catch{}
 return owned
}
function friendlyNativeProps(f,b,keys,rawProps){
 if(advancedProperties&&typeof rawProps==='function')return rawProps(f,b,keys);
 const fields=el('div',null,'grid friendly-native-properties'),seen=new Set(),typography=nativePropertyTypographyOwned(f,b);
 for(const k of keys||[]){
  const id=String(k).toLowerCase();if(seen.has(id)||typography.has(id)||!pcs(b,k).length)continue;seen.add(id);
  const v=val(b,k),kind=nativePropertySimpleKind(k),name=nativePropertyName(k);if(!kind)continue;
  const set=x=>change(()=>patch(f,b,{[k]:String(x)}));let control;
  if(kind==='geometry')control=nativePropertyGeometryControl(v,k,set);
  else if(kind==='number'){
   if(!nativePropertyNumRe.test(String(v).trim())){const spec=nativePropertyGeometrySpec(v,k);control=spec?nativePropertyGeometryControl(v,k,set):null}
   else control=nativePropertyNumber(Number(v),set)
  }else if(kind==='boolean'){
   if(!/^[01]$/.test(v))continue;
   control=select([['1',id==='visible'?'Visible':'On'],['0',id==='visible'?'Hidden':'Off']],v,set)
  }else if(kind==='opacity'){
   if(!nativePropertyNumRe.test(String(v).trim()))continue;const max=id==='alpha'?255:100,n=Math.round(Math.max(0,Math.min(max,Number(v)))*100/max);
   control=nativePropertyNumber(n,x=>set(Math.round(x*max/100)),{min:0,max:100,step:1})
  }else if(kind==='color')control=nativePropertyColorControl(v,name,set);
  else if(kind==='font')control=nativePropertyFontControl(v,name,set);
  else if(kind==='text'){
   if(/%[A-Za-z0-9_]+%/.test(v)){control=el('div',null,'native-property-relative');control.append(hint('Game-managed text · edit native placeholders in Advanced.'))}
   else{const shown=v.startsWith('#')&&typeof stockText==='function'?stockText(v,nativePropertyTitle(v.slice(1))):v;control=input(shown,set);control.setAttribute('aria-label','Display text')}
  }
  else if(kind==='align'){
   const vals=[['north-west','Top left'],['north','Top center'],['north-east','Top right'],['west','Left'],['center','Center'],['east','Right'],['south-west','Bottom left'],['south','Bottom center'],['south-east','Bottom right'],['left','Left'],['right','Right']];
   control=select([...(!vals.some(x=>x[0]===v)?[[v,nativePropertyTitle(v)||'Default']]:[]),...vals],v,set)
  }else if(kind==='choice'){
   const vals=[['0','Small'],['1','Large'],['2','Detailed (large fallback)']];
   control=select([...(!vals.some(x=>x[0]===v)?[[v,'Current native setting']]:[]),...vals],v,set)
  }else if(kind==='border')control=select(nativePropertyBorderChoices(v),v,set);
  else if(kind==='icon')control=select(nativePropertyIconChoices(v),v,set);
  else if(kind==='material')control=select(nativePropertyMaterialChoices(v),v,set);
  if(control){control.setAttribute('aria-label',name);fields.append(field(name,control))}
 }
 return fields
}

// Photoshop-style Character controls backed by actual native VGUI font aliases/label fields.
const nativeTypographyFontFields=/^(?:font(?:_minmode|_hidef|_lodef)?|textfont|title_font|tffont|delta_item_font(?:_big)?)$/i;
const nativeTypographyAlignments=['north-west','north','north-east','west','center','east','south-west','south','south-east'];
const nativeTypographyStyles=['italic','underline','antialias','outline','dropshadow','additive'];
let nativeTypographySelected='',nativeTypographyLinked=false;
function nativeTypographyHash(value){
 let a=2166136261,b=3335557771;for(const c of String(value)){a=Math.imul(a^c.charCodeAt(0),16777619);b=Math.imul(b^c.charCodeAt(0),2246822519)}
 return (a>>>0).toString(16).padStart(8,'0')+(b>>>0).toString(16).padStart(8,'0')
}
function nativeTypographyGroups(alias,f=SCHEME){
 if(!alias||!Object.hasOwn(db.files,f))return [];
 return childBlocks(findBlock(tree(f),'Fonts')).filter(b=>b.name.toLowerCase()===String(alias).toLowerCase())
}
function nativeTypographyVariant(groups,height=canvas?.height||Number(S.screen?.split('x')[1])||1080){
 const variants=groups.filter(windowsSchemeBlock).flatMap(g=>childBlocks(g).filter(windowsSchemeBlock));
 return variants.find(b=>{const y=val(b,'yres');if(!y)return false;const [lo,hi]=y.split(/\s+/).map(Number);return Number.isFinite(lo)&&Number.isFinite(hi)&&height>=lo&&height<=hi})||variants.find(b=>!val(b,'yres'))||variants[0]
}
function nativeTypographyOwnerScheme(alias,scheme){
 if(scheme!==SCHEME||Object.hasOwn(S.files,SCHEME)||!db.customResources?.length)return scheme;
 try{const owner=quickPaletteFontOwner(alias,'tall');if(owner?.f&&owner.f!==scheme&&nativeTypographyGroups(alias,owner.f).length)return owner.f}catch{}
 return scheme
}
function nativeTypographyFont(name){
 if(!name)return null;
 const own=nativeTypographyScheme(name)||SCHEME,groups=nativeTypographyGroups(name,own),b=nativeTypographyVariant(groups);
 if(b)return b;
 for(const f of [typeof sourceSchemeFile==='string'?sourceSchemeFile:'resource/sourcescheme.res',typeof sourceSchemeBaseFile==='string'?sourceSchemeBaseFile:'resource/sourceschemebase.res',typeof chatSchemeFile==='string'?chatSchemeFile:'resource/chatscheme.res']){
  const g=nativeTypographyGroups(name,f),v=nativeTypographyVariant(g);if(v)return v
 }
 return null
}
function nativeTypographyScheme(alias){
 if(db?.customResources?.length&&!Object.hasOwn(S.files,SCHEME)){
  try{const owner=quickPaletteFontOwner(alias,'tall');if(owner?.f&&nativeTypographyGroups(alias,owner.f).length&&nativeTypographyVariant(nativeTypographyGroups(alias,owner.f)))return owner.f}catch{}
 }
 for(const f of [SCHEME,'resource/sourcescheme.res','resource/sourceschemebase.res','resource/chatscheme.res']){
  const groups=nativeTypographyGroups(alias,f);if(groups.length&&nativeTypographyVariant(groups))return f
 }
 return ''
}
function nativeTypographyRef(f,b,key='font'){
 if(!b||!Object.hasOwn(db.files,f))return null;
 const e=windowsSchemePairs(b,key).at(-1),path=nativeActionLocator(tree(f),b);
 if(!path||!e||!e.value||!nativeTypographyScheme(e.value))return null;
 return {f,path,key:e.key}
}
function nativeTypographyNode(ref){return nativeActionLocate(tree(ref.f),ref.path)}
function nativeTypographyAlias(ref){const b=nativeTypographyNode(ref);return windowsSchemePairs(b,ref.key).at(-1)?.value||''}
function nativeTypographyRebind(ref,alias){
 const b=nativeTypographyNode(ref),e=windowsSchemePairs(b,ref.key).at(-1);
 if(!b||!e||!nativeTypographyScheme(alias))throw Error('Missing native font binding.');
 const src=file(ref.f),next=src.slice(0,e.start)+'"'+alias+'"'+src.slice(e.end);parseKv(next);S.files[ref.f]=next
}
function nativeTypographyTarget(label,refs,{colorRef=null}={}){
 refs=refs.filter(Boolean);if(!refs.length)return null;
 const id='type_'+nativeTypographyHash(refs.map(r=>r.f+'|'+JSON.stringify(r.path)+'|'+r.key).join('|'));
 return {id,label,refs,colorRef:colorRef||refs[0]}
}
function nativeTypographyTargets(l){
 if(!l||!hasControl(l))return [];
 const targets=[],seen=new Set(),add=t=>{if(t&&!seen.has(t.id)){seen.add(t.id);targets.push(t)}};
 const find=(f,id,key='font')=>Object.hasOwn(db.files,f)?nativeTypographyRef(f,findBlock(tree(f),id),key):null;
 const group=(label,f,ids,key='font')=>add(nativeTypographyTarget(label,ids.map(id=>find(f,id,key))));
 const direct=(f,b,label)=>{for(const key of new Set((b?.entries||[]).filter(e=>e.type==='pair'&&nativeTypographyFontFields.test(e.key)).map(e=>e.key.toLowerCase()))){
  const r=nativeTypographyRef(f,b,key);if(r)add(nativeTypographyTarget(label+(key==='font'?'':key==='font_minmode'?' (minimal HUD)':' ('+r.key+')'),[r]))
 }};
 if(l[3]==='health'||l[3]==='healthBg'){
  group('Health number',pfile,['PlayerStatusHealthValue','PlayerStatusHealthValueShadow']);
  group('Maximum health',pfile,['PlayerStatusMaxHealthValue']);
  group('Health shadow',pfile,['PlayerStatusHealthValueShadow']);
 }
 if(l[3]==='ammo'||l[3]==='ammoBg'){
  group('Main ammo',afile,['AmmoInClip','AmmoNoClip','AmmoInClipShadow','AmmoNoClipShadow']);
  group('Reserve ammo',afile,['AmmoInReserve','AmmoInReserveShadow']);
  group('Main ammo shadow',afile,['AmmoInClipShadow','AmmoNoClipShadow']);
  group('Reserve shadow',afile,['AmmoInReserveShadow']);
 }
 if(l[3]==='medic'||l[3]==='meterBg'&&l[1]===UI+'hudmediccharge.res'){
  group('UberCharge percentage',UI+'hudmediccharge.res',['ChargeLabel']);
  group('Vaccinator charge count',UI+'hudmediccharge.res',['IndividualChargesLabel']);
 }
 if(l[3]==='meter'||l[3]==='meterBg'){
  group('Item meter label',l[1],['ItemEffectMeterLabel']);
  group('Item meter count',l[1],['ItemEffectMeterCount']);
 }
 if(l[3]==='chat')group('Chat message text',UI+'basechat.res',['HudChatHistory']);
 if(l[3]==='target'){
  group('Target name',UI+'targetid.res',['TargetNameLabel']);
  group('Target information',UI+'targetid.res',['TargetDataLabel'])
 }
 if(l[3]==='damage'){
  direct(UI+'huddamageaccount.res',findBlock(tree(UI+'huddamageaccount.res'),'CDamageAccountPanel'),'Damage and healing')
 }
 if(l[3]==='stat'){
  const nodes=statNodes(l[2]).filter(Boolean);for(const [i,b] of nodes.entries())direct(l[1],b,i?'Statistic value':'Statistic label');
  return targets
 }
 const b=info(l);direct(l[1],b,l[0]);
 // Native nested glyphs and button fonts, not a scan of arbitrary page-wide controls.
 if(['top','button','label','prompt','toggle','nativeImage','nativeImportedChild','nativeImported','scoreVisual','search'].includes(l[3])||nativeActionControl(b)){
  const walk=(node,depth)=>{if(depth>2||targets.length>=12)return;for(const c of childBlocks(node)){
   const control=val(c,'ControlName');if(/label|button|textentry/i.test(control)||/subbutton|glyph|subimage/i.test(c.name))direct(l[1],c,/glyph|subimage|icon/i.test(c.name)?'Icon / glyph':/subbutton/i.test(c.name)?'Button label':'Text component '+(targets.length+1));walk(c,depth+1)
  }};walk(b,1)
 }
 return targets
}
function nativeTypographyColorKey(ref){
 const b=nativeTypographyNode(ref),ctrl=val(b,'ControlName');
 const keys=ref.key.toLowerCase()==='title_font'?['titlebarfgcolor_override']: /button/i.test(ctrl)?['defaultFgColor_override','fgcolor_override','fgcolor']:['fgcolor_override','fgcolor','defaultFgColor_override','titlebarfgcolor_override'];
 return keys.find(k=>windowsSchemePairs(b,k).length)||null
}
function nativeTypographyAlignmentKey(ref){const b=nativeTypographyNode(ref);return windowsSchemePairs(b,'textAlignment').at(-1)?.key||null}
function nativeTypographyInfo(target){
 const ref=target?.refs?.[0],alias=ref&&nativeTypographyAlias(ref);if(!alias)return null;
 const scheme=nativeTypographyScheme(alias),owner=nativeTypographyOwnerScheme(alias,scheme),groups=nativeTypographyGroups(alias,owner),variant=nativeTypographyVariant(groups);if(!variant)return null;
 const sourceFont=val(variant,'name'),size=Number(val(variant,'tall')),weight=Number(val(variant,'weight','500'));
 const colors=nativeTypographyColorKey(target.colorRef),node=nativeTypographyNode(target.colorRef),color=colors?val(node,colors):'',alignmentKey=nativeTypographyAlignmentKey(target.colorRef);
 const alignment=alignmentKey?val(node,alignmentKey):'';
 return {id:target.id,alias,scheme,variant:variant.name,family:sourceFont,size:Number.isFinite(size)?size:16,weight:Number.isFinite(weight)?weight:500,
  ...Object.fromEntries(nativeTypographyStyles.map(k=>[k,val(variant,k,'0')==='1'])),color,alignment,hasColor:!!colors,hasAlignment:!!alignmentKey,
  variantCount:groups.reduce((sum,g)=>sum+childBlocks(g).length,0),selectedOnly:/^StudioType_[a-f0-9]{16}$/i.test(alias)}
}
function nativeTypographyFamilies(scheme=SCHEME){
 const common=['Arial','Verdana','Tahoma','Trebuchet MS','Impact','Segoe UI'];
 const known=new Set([...common,...Object.keys(preview.fonts||{}),...(S.fontData&&S.family?[S.family]:[])]);
 for(const g of childBlocks(findBlock(tree(scheme),'Fonts')))for(const b of childBlocks(g))if(clean(val(b,'name'),80))known.add(val(b,'name'));
 return [...known].filter(v=>clean(v,80)).sort((a,b)=>a.localeCompare(b))
}
function nativeTypographyAliasUses(alias){
 const hits=[];const lower=alias.toLowerCase();
 for(const f of new Set([...Object.keys(db.files||{}),...Object.keys(S.files||{})])){
  if(!f.endsWith('.res')||typeof file(f)!=='string'||!file(f).toLowerCase().includes(lower))continue;
  try{for(const {b} of blocks(tree(f)))for(const e of b.entries||[])if(e.type==='pair'&&nativeTypographyFontFields.test(e.key)&&windowsSchemeBlock(e)&&e.value.toLowerCase()===lower){
   const path=nativeActionLocator(tree(f),b);if(path)hits.push(f+'|'+JSON.stringify(path)+'|'+e.key.toLowerCase())
  }}catch{}
 }
 return new Set(hits)
}
function nativeTypographyChangeAlias(scheme,alias,newAlias){
 const owner=nativeTypographyOwnerScheme(alias,scheme),groups=nativeTypographyGroups(alias,owner),fontRoot=findBlock(tree(scheme),'Fonts'),source=file(scheme),groupSource=file(owner);
 if(!groups.length||!fontRoot)throw Error('Missing native font group.');
 if(nativeTypographyGroups(newAlias,scheme).length)throw Error('A private font alias already exists but is not bound to this control.');
 const fragments=groups.map(g=>'"'+newAlias+'"'+groupSource.slice(g.start+groupSource.slice(g.start).match(/^(?:"(?:\\.|[^"])*"|[^\s{}[\]]+)/)?.[0].length,g.close+1));
 const text=source.slice(0,fontRoot.close)+'\n\t\t'+fragments.join('\n\t\t')+'\n\t'+source.slice(fontRoot.close);parseKv(text);S.files[scheme]=text
}
function nativeTypographyWriteAlias(scheme,alias,values,ratio){
 const groups=nativeTypographyGroups(alias,scheme).filter(windowsSchemeBlock),variants=groups.flatMap(g=>childBlocks(g).filter(windowsSchemeBlock)),active=nativeTypographyVariant(groups);
 if(!variants.length||!active)throw Error('No editable Windows font variants.');
 const src=file(scheme),ops=[],effectiveFamily=val(active,'name');
 function writeVariant(b,key,value){
  const pairs=windowsSchemePairs(b,key),e=pairs.at(-1),raw='"'+String(value)+'"';
  if(e){if(e.value!==String(value))ops.push([e.start,e.end,raw])}
  else{
   // Add a Windows-only native value without altering existing other-platform alternatives.
   ops.push([b.close,b.close,'\n\t\t\t"'+key+'" '+raw+' [$WIN32]\n\t\t'])
  }
 }
 for(const b of variants){
  if(ratio!==undefined)for(const key of ['tall','tall_hidef','tall_lodef']){
   const e=windowsSchemePairs(b,key).at(-1),n=Number(e?.value);
   if(e&&Number.isFinite(n)&&n>0)writeVariant(b,key,Math.max(1,Math.min(250,Math.round(n*ratio))))
  }
  // Preserve distinct fallback families and language-range variants when changing family/style.
  if(val(b,'name')!==effectiveFamily)continue;
  for(const [key,value] of Object.entries(values))writeVariant(b,key,value)
 }
 if(!ops.length)return;
 let next=src;for(const [a,z,v] of ops.sort((a,b)=>b[0]-a[0]))next=next.slice(0,a)+v+next.slice(z);
 parseKv(next);S.files[scheme]=next
}
function setNativeTypography(target,patchValues,{linked=false}={}){
 if(!target?.refs?.length||!patchValues||typeof patchValues!=='object'||Array.isArray(patchValues))throw Error('Select native text first.');
 const current=nativeTypographyInfo(target);if(!current)throw Error('The native font is unavailable.');
 const values={};let ratio;
 for(const [key,v] of Object.entries(patchValues)){
  if(key==='family'){
   if(!nativeTypographyFamilies(current.scheme).includes(v))throw Error('Choose a known installed or registered font family.');values.name=v
  }else if(key==='size'){
   if(!Number.isInteger(v)||v<1||v>250)throw Error('Native font size must be 1-250.');if(current.size<=0)throw Error('Invalid original font size.');ratio=v/current.size
  }else if(key==='weight'){
   if(!Number.isInteger(v)||v<0||v>1000)throw Error('Native weight must be 0-1000.');values.weight=v
  }else if(nativeTypographyStyles.includes(key)){
   if(typeof v!=='boolean')throw Error('Invalid font style value.');values[key]=v?1:0
  }else throw Error('Unsupported typography field.');
 }
 if(!Object.keys(values).length&&ratio===undefined)return false;
 const groups=new Map();
 for(const ref of target.refs){const alias=nativeTypographyAlias(ref),scheme=nativeTypographyScheme(alias);if(!alias||!scheme)throw Error('Missing font alias.');const k=scheme+'|'+alias.toLowerCase();if(!groups.has(k))groups.set(k,{scheme,alias,refs:[]});groups.get(k).refs.push(ref)}
 for(const {scheme,alias,refs} of groups.values()){
  let dest=alias;
  if(!linked){
   const key=target.id+'|'+scheme+'|'+alias.toLowerCase(),generated='StudioType_'+nativeTypographyHash(key);
   // Already-private aliases only remain linked to the controls that use them. Clone again
   // when editing a different semantic target (e.g. shadow independently).
   const own=new Set(refs.map(r=>r.f+'|'+JSON.stringify(r.path)+'|'+r.key.toLowerCase()));
   const existingPrivate=/^StudioType_[a-f0-9]{16}$/i.test(alias)&&[...nativeTypographyAliasUses(alias)].every(id=>own.has(id));
   if(!existingPrivate){dest=generated;nativeTypographyChangeAlias(scheme,alias,dest);for(const ref of refs)nativeTypographyRebind(ref,dest)}
  }
  nativeTypographyWriteAlias(linked?nativeTypographyOwnerScheme(dest,scheme):scheme,dest,values,ratio)
 }
 return true
}
function nativeTypographyWriteControl(ref,key,value){
 const b=nativeTypographyNode(ref),e=windowsSchemePairs(b,key).at(-1);if(!e)throw Error('This native control has no editable '+key+' field.');
 const source=file(ref.f),next=source.slice(0,e.start)+'"'+value+'"'+source.slice(e.end);parseKv(next);S.files[ref.f]=next
}
function setNativeTypographyColor(target,rgba){
 if(!target?.colorRef||!Array.isArray(rgba)||rgba.length!==4||!rgba.every(n=>Number.isInteger(n)&&n>=0&&n<=255))throw Error('Choose an RGBA text color.');
 const key=nativeTypographyColorKey(target.colorRef);if(!key)throw Error('This control has no native text color field.');
 const foreground=target.refs.filter(r=>!/(?:shadow|dropshadow)/i.test(nativeTypographyNode(r)?.name||'')),refs=foreground.length?foreground:[target.colorRef];
 for(const ref of refs){const colorKey=nativeTypographyColorKey(ref);if(colorKey)nativeTypographyWriteControl(ref,colorKey,rgba.join(' '))}
}
function setNativeTypographyAlignment(target,alignment){
 if(!nativeTypographyAlignments.includes(alignment))throw Error('Invalid VGUI text alignment.');
 const key=nativeTypographyAlignmentKey(target?.colorRef);if(!key)throw Error('This control has no native alignment field.');
 for(const ref of target.refs){const alignmentKey=nativeTypographyAlignmentKey(ref);if(alignmentKey)nativeTypographyWriteControl(ref,alignmentKey,alignment)}
}
function mountNativeTypography(host,l){
 const targets=nativeTypographyTargets(l);if(!targets.length)return false;
 const current=targets.find(t=>t.id===nativeTypographySelected)||targets[0],data=nativeTypographyInfo(current);if(!data)return false;
 if(nativeTypographySelected!==current.id){nativeTypographySelected=current.id;nativeTypographyLinked=false}
 const panel=el('details');panel.className='native-typography';panel.open=true;panel.append(el('summary','Character / typography'));
 if(targets.length>1)panel.append(field('Text component',select(targets.map(t=>[t.id,t.label]),current.id,v=>{nativeTypographySelected=v;nativeTypographyLinked=false;render()})));
 const link=el('input');link.type='checkbox';link.checked=nativeTypographyLinked;link.onchange=()=>{nativeTypographyLinked=link.checked;render()};
 panel.append(field('Edit shared font alias',link),hint(nativeTypographyLinked?'Linked edits affect every control using this font alias.':'Selected text only. Font edits create a private native style and preserve the original shared aliases.'));
 const edit=values=>change(()=>setNativeTypography(current,values,{linked:nativeTypographyLinked}),'Native typography changed.');
 const families=nativeTypographyFamilies(data.scheme),family=select([...new Set([data.family,...families])],data.family,v=>edit({family:v}));
 family.setAttribute('aria-label','Native font family');
 const size=input(data.size,v=>edit({size:Number(v)}),'number',1,250);
 const weights=[[0,'Default'],[100,'Thin'],[200,'Extra light'],[300,'Light'],[400,'Regular'],[500,'Medium'],[600,'Semibold'],[700,'Bold'],[800,'Extra bold'],[900,'Black'],[1000,'Extra black']];
 if(!weights.some(([v])=>v===data.weight))weights.push([data.weight,'Custom weight '+data.weight]);
 const weight=select(weights.sort((a,b)=>a[0]-b[0]),data.weight,v=>edit({weight:Number(v)}));
 size.setAttribute('aria-label','Native font size');weight.setAttribute('aria-label','Native font weight');
 panel.append(field('Font family',family),add(el('div',null,'grid'),field('Size',size),field('Weight',weight)));
 const bold=el('input');bold.type='checkbox';bold.checked=data.weight>=700;bold.onchange=()=>edit({weight:bold.checked?700:500});bold.setAttribute('aria-label','Bold');
 const ital=el('input');ital.type='checkbox';ital.checked=data.italic;ital.onchange=()=>edit({italic:ital.checked});ital.setAttribute('aria-label','Italic');
 panel.append(add(el('div',null,'grid'),field('Bold',bold),field('Italic',ital)));
 const effects=el('details');effects.append(el('summary','Font effects'));const toggles=el('div',null,'grid');
 for(const [k,label] of [['underline','Underline'],['outline','Outline'],['dropshadow','Shadow'],['antialias','Antialias']]){
  const c=el('input');c.type='checkbox';c.checked=data[k];c.onchange=()=>edit({[k]:c.checked});c.setAttribute('aria-label',label);toggles.append(field(label,c))
 }effects.append(toggles);panel.append(effects);
 if(data.hasColor){
  const raw=css(data.color,'rgba(255,255,255,1)'),m=raw.match(/^rgba\(([^)]+)\)$/),rgba=m?m[1].split(',').map(Number):[255,255,255,1],hex='#'+rgba.slice(0,3).map(n=>Math.max(0,Math.min(255,Math.round(n))).toString(16).padStart(2,'0')).join(''),alpha=Math.round((rgba[3]??1)*100),nativeAlpha=Math.round((rgba[3]??1)*255);
  const c=input(hex,v=>change(()=>setNativeTypographyColor(current,[1,3,5].map(i=>parseInt(v.slice(i,i+2),16)).concat(nativeAlpha))),'color'),a=input(alpha,v=>change(()=>setNativeTypographyColor(current,[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)).concat(Math.round(Number(v)*255/100)))),'number',0,100);
  c.setAttribute('aria-label','Native text color');a.setAttribute('aria-label','Native text alpha');panel.append(add(el('div',null,'grid'),field('Text color',c),field('Opacity %',a)))
 }
 if(data.hasAlignment){
  const alignment=String(data.alignment).toLowerCase().replace(/^northwest$/,'north-west').replace(/^left$|^center-west$/,'west');
  const choices=nativeTypographyAlignments.map((v,i)=>[v,['Top left','Top center','Top right','Left','Center','Right','Bottom left','Bottom center','Bottom right'][i]]);if(!choices.some(([v])=>v===alignment))choices.unshift([alignment,'Current alignment']);
  panel.append(field('Alignment',select(choices,alignment,v=>{if(nativeTypographyAlignments.includes(v))change(()=>setNativeTypographyAlignment(current,v))})))
 }
 const sample=el('div','125  •  Text sample','fontdemo');
 const fam=data.family===S.family&&S.fontData?'MyHud':data.family==='Barlow Condensed'?'Barlow':data.family;
 Object.assign(sample.style,{fontFamily:'"'+fam+'", sans-serif',fontSize:Math.min(48,Math.max(13,data.size))+'px',fontWeight:String(data.weight||400),fontStyle:data.italic?'italic':'normal',textDecoration:data.underline?'underline':'none',color:data.hasColor?css(data.color,'rgba(255,255,255,1)'):'',textAlign:/east|right/i.test(data.alignment)?'right':/west|left/i.test(data.alignment)?'left':'center',textShadow:data.dropshadow?'1px 1px 2px #111':'none'});
 panel.append(sample,hint(data.variantCount+' native font variant'+(data.variantCount===1?'':'s')+'. Size changes preserve resolution proportions; native fallback glyph ranges remain. Actual TF2 rendering can differ.'));
 host.append(panel);return true
}

// Semantic quick colors edit real native resource fields or reachable imported scheme owners.
const quickPaletteMedic=UI+'hudmediccharge.res';
const quickPaletteGroups={
 Health:[['bh_Health_Main','Health number'],['bh_Health_Shadow','Health shadow'],['bh_Health_Low','Low health animation'],['bh_Health_Buff','Overheal animation'],['bh_Health_Pickup','Health pickup animation'],['bh_HealthBox_Base','Health box normal'],['bh_HealthBox_Low','Health box low'],['bh_HealthBox_Buff','Health box overheal']],
 Ammo:[['bh_Ammo_Main','Main ammo'],['bh_Ammo_Reserve','Reserve ammo'],['bh_Ammo_Low','Low ammo animation'],['bh_Ammo_Main_Shadow','Main ammo shadow'],['bh_Ammo_Reserve_Shadow','Reserve shadow'],['bh_Ammo_Pickup','Ammo pickup animation'],['bh_AmmoBox_Base','Ammo box normal'],['bh_AmmoBox_Low','Ammo box low']],
 'Uber / charge':[['bh_UberLabel_Base','Charge label normal'],['bh_UberMeter_Base','Charge meter fill'],['bh_UberMeter_Background','Charge meter background'],['bh_UberLabel_Flash1','Full-charge label pulse 1'],['bh_UberLabel_Flash2','Full-charge label pulse 2'],['bh_UberMeter_Flash1','Full-charge meter pulse 1'],['bh_UberMeter_Flash2','Full-charge meter pulse 2']],
 'Item quality / rarity':[]
};
function quickPaletteWindows(e){
 const s=String(e?.condition||'').trim();if(!s)return true;
 const m=s.match(/^\[(!?)\$(WIN32|WINDOWS|X360|PS3|LINUX|OSX|POSIX)\]$/i);
 if(!m)return false;const win=['WIN32','WINDOWS'].includes(m[2].toUpperCase());return m[1]?!win:win
}
const quickPalettePairs=(b,k)=>b?.entries.filter(e=>e.type==='pair'&&e.key.toLowerCase()===k.toLowerCase()&&quickPaletteWindows(e))||[];
function quickPalettePath(from,to){
 const key=String(to).replaceAll('\\','/').toLowerCase();if(/^(?:[a-z]:|\/)/i.test(key))return null;
 const parts=from.split('/').slice(0,-1);
 for(const bit of key.split('/')){if(!bit||bit==='.')continue;if(bit==='..'){if(!parts.length)return null;parts.pop()}else parts.push(bit)}
 const p=parts.join('/');return Object.hasOwn(db.files,p)?p:Object.hasOwn(db.files,key)&&!key.includes('..')?key:null
}
const quickPaletteSource=f=>Object.hasOwn(S.files,f)?file(f):db.customOriginalResources?.[f]??file(f);
const quickPaletteParseCache=new Map();
function quickPaletteTree(f,source){
 if(quickPaletteParseCache.get(f)?.source!==source)quickPaletteParseCache.set(f,{source,tree:parseKv(source)});
 return quickPaletteParseCache.get(f).tree
}
function quickPaletteSchemeOwner(selectEntry){
 const visit=(f,seen=new Set())=>{
  if(seen.has(f)||typeof file(f)!=='string')return null;const source=quickPaletteSource(f),next=new Set([...seen,f]);
  let t;try{t=quickPaletteTree(f,source)}catch(e){return null}
  const picked=selectEntry(t);
  if(picked){if(f===SCHEME&&source!==file(f)){const effective=selectEntry(tree(f));if(effective)return {f,source:file(f),...effective}}return {f,source,...picked}}
  for(const entry of t.entries.filter(x=>x.type==='base')){const p=quickPalettePath(f,entry.path),owner=p&&visit(p,next);if(owner)return owner}
  return null
 };
 return visit(SCHEME)||(()=>{const picked=selectEntry(tree(SCHEME));return picked?{f:SCHEME,source:file(SCHEME),...picked}:null})()
}
function quickPaletteOwner(name){
 return quickPaletteSchemeOwner(t=>{
  for(const section of ['Colors','BaseSettings']){
   const b=findBlock(t,section),e=quickPalettePairs(b,name).at(-1);if(e)return {b,e,key:e.key,section}
  }return null
 })
}
function quickPaletteColorValue(name){
 // The effective root already contains every untouched inherited value. Resolve
 // imported semantic overrides through their actual #base owners after edits.
 if(!db?.customResources?.length||!/^(?:bh_|QualityColor|ItemRarity|hud_crosshair_)/i.test(String(name)))return '';
 return quickPaletteOwner(name)?.e.value||''
}
function quickPaletteRgba(value){
 for(let i=0;i<12;i++){
  const s=String(value||'').trim();if(/^\d+\s+\d+\s+\d+(?:\s+\d+)?$/.test(s)){
   const a=s.split(/\s+/).map(Number);if(a.every(n=>n>=0&&n<=255))return [...a.slice(0,3),a[3]??255];break
  }
  const owner=quickPaletteOwner(s);if(!owner)break;value=owner.e.value
 }
 return null
}
function quickPaletteWrite(f,b,key,value,source=file(f)){
 if(!clean(key)||!clean(String(value),512))throw Error('Use a single valid native value.');
 const e=quickPalettePairs(b,key).at(-1),v='"'+String(value)+'"',hasOther=b.entries.some(x=>x.type==='pair'&&x.key.toLowerCase()===key.toLowerCase());
 const next=e?source.slice(0,e.start)+v+source.slice(e.end):source.slice(0,b.close)+'\n\t"'+key+'"\t'+v+(hasOther?'\t[$WIN32]':'')+'\n'+source.slice(b.close);
 parseKv(next);S.files[f]=next
}
function quickPaletteReferenceText(){
 const known=[pfile,afile,quickPaletteMedic,'scripts/hudanimations_tf.txt','scripts/hudanimations_custom.txt'];
 const paths=new Set([...known,...(db.customResources||[]).filter(f=>/hudplayerhealth|hudammoweapons|hudmediccharge|hudanimations.*\.txt$/i.test(f))]);
 return [...paths].map(f=>typeof file(f)==='string'?file(f):'').join('\n')
}
function quickPaletteField(f,id,key,fallback=''){
 if(!Object.hasOwn(db.files,f))return null;const b=findBlock(tree(f),id);if(!b)return null;
 const actual=key==='fgcolor'?['fgcolor_override','fgcolor'].find(k=>quickPalettePairs(b,k).length)||'fgcolor_override':key;
 const e=quickPalettePairs(b,actual).at(-1);return {f,id,key:actual,value:e?.value||fallback}
}
function quickPaletteQualityNames(){
 const names=new Map(),collect=t=>{for(const section of ['Colors','BaseSettings']){
  const b=findBlock(t,section);for(const e of b?.entries||[])if(e.type==='pair'&&quickPaletteWindows(e)&&/^(?:QualityColor|ItemRarity).+/i.test(e.key)&&!names.has(e.key.toLowerCase()))names.set(e.key.toLowerCase(),e.key)
 }};
 const visited=new Set(),walk=f=>{
  if(visited.has(f)||typeof file(f)!=='string')return;visited.add(f);
  let t;try{t=quickPaletteTree(f,quickPaletteSource(f))}catch(e){return}
  collect(t);for(const e of t.entries.filter(x=>x.type==='base')){const p=quickPalettePath(f,e.path);if(p)walk(p)}
 };
 walk(SCHEME);collect(tree(SCHEME));return [...names.values()]
}
function quickPaletteQualityLabel(name){
 const quality=/^QualityColor/i.test(name),suffix=name.replace(/^(?:QualityColor|ItemRarity)/i,'').replace(/_/g,' ').replace(/([a-z0-9])([A-Z])/g,'$1 $2');
 return (quality?'Quality: ':'Rarity: ')+suffix
}
function quickPaletteRows(){
 const result=[],source=quickPaletteReferenceText();
 const aliasNames=new Set();
 for(const [section,entries] of Object.entries(quickPaletteGroups)){
  for(const [alias,label] of entries){
   const owner=quickPaletteOwner(alias),used=new RegExp('(?:^|[^A-Za-z0-9_])'+alias+'(?:$|[^A-Za-z0-9_])','i').test(source);
   if(owner&&used&&quickPaletteRgba(owner.e.value)){result.push({section,id:alias,label,alias,value:owner.e.value,owner:owner.f});aliasNames.add(alias.toLowerCase())}
  }
 }
 for(const alias of quickPaletteQualityNames()){
  const owner=quickPaletteOwner(alias);if(!owner||!quickPaletteRgba(owner.e.value))continue;
  result.push({section:'Item quality / rarity',id:alias,label:quickPaletteQualityLabel(alias),alias,value:owner.e.value,owner:owner.f,variant:/greyedout|shadow/i.test(alias)})
 }
 const add=(section,id,label,fields)=>{
  // Imported semantic names are already editable at their actual scheme owner.
  const targets=fields.map(a=>quickPaletteField(...a)).filter(t=>t&&!aliasNames.has(t.value.toLowerCase()));
  if(!targets.length)return;
  result.push({section,id,label,targets,value:targets[0].value})
 };
 add('Health','health-number','Health number',[[pfile,'PlayerStatusHealthValue','fgcolor','TanDark']]);
 add('Health','health-maximum','Maximum health',[[pfile,'PlayerStatusMaxHealthValue','fgcolor','TanDark']]);
 add('Health','health-shadow','Health number shadow',[[pfile,'PlayerStatusHealthValueShadow','fgcolor','Black']]);
 add('Health','health-low-warning','Low-health image warning',[[pfile,'HudPlayerHealth','HealthDeathWarningColor','HUDDeathWarning']]);
 add('Ammo','ammo-main','Clip / no-clip numbers',['AmmoInClip','AmmoNoClip'].map(id=>[afile,id,'fgcolor','TanLight']));
 add('Ammo','ammo-reserve','Reserve ammo',[[afile,'AmmoInReserve','fgcolor','TanLight']]);
 add('Ammo','ammo-main-shadow','Clip / no-clip shadows',['AmmoInClipShadow','AmmoNoClipShadow'].map(id=>[afile,id,'fgcolor','Black']));
 add('Ammo','ammo-reserve-shadow','Reserve shadow',[[afile,'AmmoInReserveShadow','fgcolor','TransparentBlack']]);
 add('Uber / charge','charge-label','Charge percentage',[[quickPaletteMedic,'ChargeLabel','fgcolor','TanLight']]);
 add('Uber / charge','charge-count','Vaccinator count',[[quickPaletteMedic,'IndividualChargesLabel','fgcolor','TanLight']]);
 add('Uber / charge','charge-fill','Standard charge meter fill',[[quickPaletteMedic,'ChargeMeter','fgcolor_override','ProgressBar.FgColor']]);
 add('Uber / charge','charge-bg','Charge meter background',['ChargeMeter','ChargeMeter1','ChargeMeter2','ChargeMeter3','ChargeMeter4'].map(id=>[quickPaletteMedic,id,'bgcolor_override','ProgressBar.BgColor']));
 return result
}
function setQuickPaletteColor(id,rgba){
 if(!Array.isArray(rgba)||rgba.length!==4||!rgba.every(n=>Number.isInteger(n)&&n>=0&&n<=255))throw Error('Invalid RGBA color.');
 const row=quickPaletteRows().find(r=>r.id===id);if(!row)throw Error('Native color control no longer exists.');
 const value=rgba.join(' ');
 if(row.alias){const owner=quickPaletteOwner(row.alias);if(!owner)throw Error('Missing native color owner.');quickPaletteWrite(owner.f,owner.b,owner.key,value,owner.source)}
 else for(const t of row.targets){const b=findBlock(tree(t.f),t.id);quickPaletteWrite(t.f,b,t.key,value)}
}
function quickPaletteFontOwner(name,key='tall'){
 const h=canvas?.height||Number(S.screen?.split('x')[1])||1080;
 return quickPaletteSchemeOwner(t=>{
  const group=childBlocks(findBlock(t,'Fonts')).find(b=>b.name.toLowerCase()===String(name).toLowerCase()&&quickPaletteWindows(b));
  const b=childBlocks(group).filter(quickPaletteWindows).find(v=>{const [a,z]=String(quickPalettePairs(v,'yres').at(-1)?.value||'0 99999').split(/\s+/).map(Number);return h>=a&&h<=z});
  const e=quickPalettePairs(b,key).at(-1);return e?{b,e,key:e.key}:null
 })
}
function quickPaletteFontValue(name,key){
 if(!db?.customResources?.length||!/^bh_/i.test(String(name)))return '';
 return quickPaletteFontOwner(name,key)?.e.value||''
}
function quickPaletteFonts(){
 const specs=[['Health','health-font','Health number',[pfile,'PlayerStatusHealthValue'],[pfile,'PlayerStatusHealthValueShadow']],['Health','maximum-font','Maximum health',[pfile,'PlayerStatusMaxHealthValue']],['Ammo','main-ammo-font','Clip / no-clip',[afile,'AmmoInClip'],[afile,'AmmoNoClip'],[afile,'AmmoInClipShadow'],[afile,'AmmoNoClipShadow']],['Ammo','reserve-font','Reserve',[afile,'AmmoInReserve'],[afile,'AmmoInReserveShadow']],['Uber / charge','charge-font','Charge percentage',[quickPaletteMedic,'ChargeLabel']],['Uber / charge','count-font','Vaccinator count',[quickPaletteMedic,'IndividualChargesLabel']]];
 return specs.map(([section,id,label,...targets])=>({section,id,label,targets:targets.map(([f,id])=>quickPaletteField(f,id,'font')).filter(t=>t?.value)})).filter(r=>r.targets.length)
}
function setQuickPaletteFont(id,name){
 const row=quickPaletteFonts().find(r=>r.id===id);if(!row||!quickPaletteFontOwner(name,'tall'))throw Error('Choose an actual native font alias.');
 for(const t of row.targets)quickPaletteWrite(t.f,findBlock(tree(t.f),t.id),'font',name)
}
function setQuickPaletteFontSize(name,n){
 if(!Number.isInteger(n)||n<1||n>250)throw Error('Font size must be 1–250.');
 const owner=quickPaletteFontOwner(name,'tall');if(!owner)throw Error('Missing native font size.');
 quickPaletteWrite(owner.f,owner.b,owner.key,n,owner.source)
}
function quickPaletteRestorePair(f,b,key,baseline,source=file(f)){
 const current=quickPalettePairs(b,key).at(-1);
 if(baseline!==undefined){if(current?.value!==baseline)quickPaletteWrite(f,b,key,baseline,source);return}
 if(!current)return;
 // Remove only this effective pair when it did not exist in the imported baseline.
 const before=source.slice(b.start,current.start),m=before.match(/(?:"([^"\r\n]+)"|([^\s{}"]+))\s*$/);
 if(!m||(m[1]||m[2]).toLowerCase()!==key.toLowerCase())throw Error('Cannot safely reset this native field.');
 let end=current.end;
 if(current.condition){const cond=source.slice(end).match(/^\s*\[[^\]]+\]/);if(!cond||cond[0].trim()!==current.condition.trim())throw Error('Cannot safely reset this native condition.');end+=cond[0].length}
 const next=source.slice(0,b.start+m.index)+source.slice(end);parseKv(next);S.files[f]=next
}
function resetQuickPaletteField(t){
 const b=findBlock(tree(t.f),t.id),base=findBlock(parseKv(db.files[t.f]),t.id);
 if(!b||!base)return;quickPaletteRestorePair(t.f,b,t.key,quickPalettePairs(base,t.key).at(-1)?.value)
}
function resetQuickPaletteGroup(section){
 if(!Object.hasOwn(quickPaletteGroups,section))throw Error('Unknown palette group.');
 const rows=quickPaletteRows().filter(r=>r.section===section),fontRows=quickPaletteFonts().filter(r=>r.section===section);
 for(const r of rows){
  if(r.alias){const owner=quickPaletteOwner(r.alias);if(!owner)continue;const baseline=db.customOriginalResources?.[owner.f]??db.files[owner.f],base=findBlock(parseKv(baseline),owner.section)||findBlock(parseKv(db.files[owner.f]),owner.section);quickPaletteRestorePair(owner.f,owner.b,owner.key,quickPalettePairs(base,owner.key).at(-1)?.value,owner.source)}
  else for(const t of r.targets)resetQuickPaletteField(t)
 }
 for(const r of fontRows)for(const t of r.targets)resetQuickPaletteField(t);
 if(section==='Health'){const t=quickPaletteField(pfile,'HudPlayerHealth','HealthDeathWarning');if(t)resetQuickPaletteField(t)}
}
function resetQuickPaletteSharedFontSize(name){
 const owner=quickPaletteFontOwner(name,'tall');if(!owner)throw Error('Missing native font size.');
 const root=parseKv(db.customOriginalResources?.[owner.f]??db.files[owner.f]),effective=parseKv(db.files[owner.f]);
 const pick=t=>{const group=childBlocks(findBlock(t,'Fonts')).find(b=>b.name.toLowerCase()===name.toLowerCase()&&quickPaletteWindows(b));return childBlocks(group).find(v=>v.name===owner.b.name&&v.condition===owner.b.condition)};
 const base=pick(root)||pick(effective),value=quickPalettePairs(base,'tall').at(-1)?.value;
 if(value===undefined)throw Error('No matching baseline font height.');quickPaletteRestorePair(owner.f,owner.b,owner.key,value,owner.source)
}
const quickPaletteExpanded=new Set(['Health']);
function mountQuickPalette(host){
 host.append(title('Health / ammo / Uber / Inventory palettes'),hint('Native controls only. Imported semantic colors edit their actual #base definitions where present; shared font aliases affect every panel using that alias. Full-charge and warning pulse timing and event colors are in Animations.'));
 const colors=quickPaletteRows(),fontsNow=quickPaletteFonts();
 for(const section of Object.keys(quickPaletteGroups)){
  const group=el('details');group.open=quickPaletteExpanded.has(section);group.ontoggle=()=>{if(group.open)quickPaletteExpanded.add(section);else quickPaletteExpanded.delete(section)};group.append(el('summary',section));
  const variants=section==='Item quality / rarity'?el('details'):null;
  if(variants){variants.open=quickPaletteExpanded.has('Inventory variants');variants.ontoggle=()=>{if(variants.open)quickPaletteExpanded.add('Inventory variants');else quickPaletteExpanded.delete('Inventory variants')};variants.append(el('summary','Greyed-out / shadow variants'))}
  for(const r of colors.filter(x=>x.section===section)){
   const a=quickPaletteRgba(r.value)||[255,255,255,255],hex='#'+a.slice(0,3).map(n=>n.toString(16).padStart(2,'0')).join(''),set=(c,alpha)=>change(()=>setQuickPaletteColor(r.id,[1,3,5].map(i=>parseInt(c.slice(i,i+2),16)).concat(alpha)));
   const color=input(hex,c=>set(c,a[3]),'color'),alpha=input(a[3],n=>set(hex,n),'number',0,255);color.setAttribute('aria-label',r.label+' color');alpha.setAttribute('aria-label',r.label+' alpha');
   const fieldset=field(r.label,add(el('span',null,'pick'),color,alpha));fieldset.title=r.owner?r.owner+' / '+r.alias:r.targets.map(t=>t.f+' / '+t.id+' / '+t.key).join('\n');
   if(section==='Item quality / rarity'){
    const sample=el('span',r.label+' item sample');sample.style.display='block';sample.style.color='rgba('+a.slice(0,3).join(',')+','+a[3]/255+')';sample.style.background='#282522';sample.style.padding='3px 6px';sample.style.borderRadius='3px';fieldset.append(sample)
   }
   (r.variant&&variants?variants:group).append(fieldset);
  }
  if(variants&&colors.some(r=>r.section===section&&r.variant))group.append(variants);
  for(const r of fontsNow.filter(x=>x.section===section)){
   const name=r.targets[0].value,choices=[...new Set([name,...fonts()])],owner=quickPaletteFontOwner(name,'tall');
   group.append(field(r.label+' font',select(choices,name,v=>change(()=>setQuickPaletteFont(r.id,v)))));
   if(owner){const h=px(owner.e.value);if(h>=1&&h<=250)group.append(field(r.label+' shared font size',input(h,n=>change(()=>setQuickPaletteFontSize(name,n)),'number',1,250)),btn('Reset '+name+' shared size',()=>{if(confirm('Reset shared font size '+name+'? Every panel using this alias will change.'))change(()=>resetQuickPaletteSharedFontSize(name),'Shared font size reset.')}))}
  }
  if(section==='Health'){
   const t=quickPaletteField(pfile,'HudPlayerHealth','HealthDeathWarning');
   if(t)group.append(field('Low-health threshold (%)',input(Math.round(px(t.value)*100),n=>change(()=>quickPaletteWrite(t.f,findBlock(tree(t.f),t.id),t.key,n/100)),'number',0,100)));
   group.append(hint('Retail TF2 sets normal/overheal image tint in code. Low-health warning color and threshold are native; imported animation colors are shown when they exist.'))
  }else if(section==='Ammo')group.append(hint('Stock low-ammo image starts red in game code. Imported semantic low-ammo animation colors are editable above.'));
  else if(section==='Uber / charge')group.append(hint('Vaccinator segment fill uses runtime white/grey states. Standard charge colors and existing imported charged-event colors are editable.'));
  else group.append(hint('Only named quality and rarity colors present in the selected native scheme are listed; game-defined qualities and item data are unchanged. Samples show the current color, not a live inventory item.'));
  group.append(btn('Reset '+section+(section==='Item quality / rarity'?' colors':' colors and font choices'),()=>change(()=>resetQuickPaletteGroup(section),section+' palette reset to native baseline.'),'wide'));
  if(section!=='Item quality / rarity')group.append(hint('Group reset restores mapped colors, threshold and font choices. Shared font heights are reset separately.'));
  host.append(group)
 }
}

// Quick native controls for combat, chat and optional menu panels.
// Engine-owned color/visibility is explicitly presented as a console setting, not a fake RES override.
const quickCombatGroups={
 damage:{title:'Damage and healing numbers',note:'TF2 positions damage numbers over world targets. Native lifetime and fonts export; positive/negative resource colors are healing colors, not damage RGB. Damage color comes from archived console variables.',rows:[
  ['resource/ui/huddamageaccount.res','CDamageAccountPanel','Number appearance',['PositiveColor','NegativeColor','EventColor','delta_lifetime','delta_item_font','delta_item_font_big','text_x','text_y','delta_item_x','delta_item_end_x','delta_item_start_y','delta_item_end_y']],
  ['resource/ui/huddamageaccount.res','DamageAccountValue','Damage counter label',['font','fgcolor','fgcolor_override','xpos','ypos','wide','tall','visible']],
  ['resource/ui/huddamageaccount.res','DamageAccountValueBG','Damage counter shadow',['font','fgcolor','fgcolor_override','xpos','ypos','wide','tall','visible']],
  ['scripts/hudlayout.res','CDamageAccountPanel','Damage container',['xpos','ypos','wide','tall','visible']]
 ]},
 feed:{title:'Kill feed',note:'Real death notice layout, icon scale and local-player highlights. TF2 supplies actual deaths and event icons.',rows:[
  ['scripts/hudlayout.res','HudDeathNotice','Death notices',['MaxDeathNotices','IconScale','LineHeight','LineSpacing','CornerRadius','RightJustify','TextFont','TeamBlue','TeamRed','IconColor','LocalPlayerColor','BaseBackgroundColor','LocalBackgroundColor','PurpleText','GreenText','xpos','ypos','wide','tall']]
 ]},
 chat:{title:'Chat',note:'Upper/lower moves both native chat declarations. TF2 may resize and position the input line/history at runtime; their individual source fields are still editable.',rows:[
  ['resource/ui/basechat.res','HudChat','Chat container',['xpos','ypos','ypos_hidef','wide','tall','fgcolor','bgcolor_override']],
  ['scripts/hudlayout.res','HudChat','HUD layout declaration',['xpos','ypos','ypos_hidef','wide','tall']],
  ['resource/ui/basechat.res','HudChatHistory','Message history',['xpos','ypos','wide','tall','font','wrap','textAlignment','fgcolor','fgcolor_override']],
  ['resource/ui/basechat.res','ChatInputLine','Input line (runtime repositioned)',['xpos','ypos','wide','tall','font','fgcolor','bgcolor_override']],
  ['resource/ui/basechat.res','ChatFiltersButton','Filters button',['xpos','ypos','wide','tall','visible','font']]
 ]},
 target:{title:'Target ID, health and avatar',note:'The game computes name width/position and chooses spectator, avatar and health-icon visibility at runtime. These are native style/geometry fields; floating/inline health and avatar options are console settings.',rows:[
  ['scripts/hudlayout.res','CMainTargetID','Main target panel',['ypos','tall']],
  ['scripts/hudlayout.res','CSecondaryTargetID','Secondary target panel',['ypos','tall']],
  ['scripts/hudlayout.res','CSpectatorTargetID','Spectator target panel',['ypos','tall']],
  ['resource/ui/targetid.res','TargetIDBG','Target background',['wide','tall','draw_corner_width','draw_corner_height','src_corner_width','src_corner_height','drawcolor','fillcolor']],
  ['resource/ui/targetid.res','TargetNameLabel','Target name (runtime X)',['font','font_minmode','ypos','ypos_minmode','tall','fgcolor','fgcolor_override']],
  ['resource/ui/targetid.res','TargetDataLabel','Target data (runtime X)',['font','font_minmode','ypos','ypos_minmode','tall','fgcolor','fgcolor_override']],
  ['resource/ui/targetid.res','AvatarImage','Avatar geometry',['wide','tall','xpos','ypos','color_outline']],
  ['resource/ui/targetid.res','SpectatorGUIHealth','Inline health panel',['wide','tall','xpos','ypos','HealthBonusPosAdj','HealthDeathWarning','TFFont','HealthDeathWarningColor','TextColor']],
  ['resource/ui/spectatorguihealth.res','PlayerStatusHealthImage','Health cross / fill',['xpos','ypos','wide','tall','drawcolor']],
  ['resource/ui/spectatorguihealth.res','PlayerStatusHealthImageBG','Health background',['xpos','ypos','wide','tall','drawcolor']],
  ['resource/ui/spectatorguihealth.res','PlayerStatusHealthValue','Health number',['xpos','ypos','wide','tall','font','fgcolor']]
 ]},
 menu:{title:'Main menu panels',note:'Hide optional panels using their native visible flag and an offscreen Y position (the game may force the class image visible). Restore uses the original position in the selected HUD and visibility. It does not change Steam friends, account settings or live state.',rows:[
  ['resource/ui/mainmenuoverride.res','FriendsContainer','Friends panel',['xpos','ypos','wide','tall','visible']],
  ['resource/ui/mainmenuoverride.res','TFCharacterImage','Class illustration',['xpos','ypos','wide','tall','visible']],
  ['resource/ui/mainmenuoverride.res','TFLogoImage','TF2 logo',['xpos','ypos','wide','tall','visible']]
 ]}
};
function quickCombatBlock(f,id,base=false){
 try{if(!Object.hasOwn(db.files,f))return;return findBlock(base?parseKv(db.files[f]):tree(f),id)}catch{return}
}
function quickCombatRows(group){
 return (quickCombatGroups[group]?.rows||[]).flatMap(([f,id,label,fields])=>{
  const b=quickCombatBlock(f,id);if(!b)return [];
  const keys=fields.filter(k=>pcs(b,k).length);
  return keys.length?[{f,id,label,keys,b}]:[]
 })
}
const quickNumericRanges={delta_lifetime:[.05,20],MaxDeathNotices:[0,20],IconScale:[.05,5],LineHeight:[1,100],LineSpacing:[0,100],CornerRadius:[0,30],HealthDeathWarning:[0,1],draw_corner_width:[0,100],draw_corner_height:[0,100],src_corner_width:[0,512],src_corner_height:[0,512]};
function setQuickCombatValue(group,f,id,key,value){
 const row=quickCombatRows(group).find(r=>r.f===f&&r.id===id&&r.keys.includes(key));
 if(!row)throw Error('Missing or unsupported native combat field.');
 const range=quickNumericRanges[key],raw=String(value);
 if(range&&(!raw.trim()||!Number.isFinite(Number(raw))||Number(raw)<range[0]||Number(raw)>range[1]))throw Error('Use a number from '+range[0]+' to '+range[1]+'.');
 if(['RightJustify','visible','wrap'].includes(key)&&!['0','1'].includes(raw))throw Error('Use On or Off.');
 patch(f,row.b,{[key]:raw});
}
function resetQuickCombatGroup(group){
 for(const row of quickCombatRows(group)){
  const original=quickCombatBlock(row.f,row.id,true),current=quickCombatBlock(row.f,row.id);if(!original||!current)continue;
  const values={};
  for(const k of row.keys){const v=val(original,k);if(pcs(original,k).length&&v!==''&&v!==val(current,k))values[k]=v}
  if(Object.keys(values).length)patch(row.f,current,values)
 }
}
function applyQuickChatPreset(mode){
 if(!['upper','lower'].includes(mode))throw Error('Invalid chat preset.');
 const row=quickCombatRows('chat').find(r=>r.id==='HudChat'&&r.f==='resource/ui/basechat.res');
 const raw=val(row?.b,'tall'),h=/^\d+(?:\.\d+)?$/.test(raw)?Number(raw):120;
 const y=mode==='upper'?5:Math.max(5,Math.round(395-h));let changed=false;
 for(const f of ['resource/ui/basechat.res','scripts/hudlayout.res']){
  const b=quickCombatBlock(f,'HudChat');if(!b||!pcs(b,'ypos').length)continue;
  const p={ypos:y};
  if(pcs(b,'ypos_hidef').length){const original=quickCombatBlock(f,'HudChat',true),baseY=Number(val(original,'ypos')),highY=Number(val(original,'ypos_hidef'));const delta=Number.isFinite(baseY)&&Number.isFinite(highY)?highY-baseY:0;p.ypos_hidef=Math.max(5,y+delta)}
  patch(f,b,p);changed=true
 }
 if(!changed)throw Error('Missing native chat panel.');
}
function setQuickMenuPanel(id,show){
 if(!['FriendsContainer','TFCharacterImage','TFLogoImage'].includes(id)||typeof show!=='boolean')throw Error('Unsupported optional menu panel.');
 const f='resource/ui/mainmenuoverride.res',b=quickCombatBlock(f,id),original=quickCombatBlock(f,id,true);
 if(!b||!original||!pcs(b,'visible').length||!pcs(b,'ypos').length)throw Error('Missing menu panel fields.');
 if(show){
  const values={};for(const k of ['visible','ypos'])if(pcs(original,k).length&&val(original,k)!=='')values[k]=val(original,k);
  if(!Object.keys(values).length)throw Error('Missing source panel settings.');patch(f,b,values)
 }else patch(f,b,{visible:'0',ypos:'9999'})
}
const quickFieldLabels={PositiveColor:'Healing gain color',NegativeColor:'Healing loss color',EventColor:'Bonus event color',delta_lifetime:'Lifetime (seconds)',delta_item_font:'Normal font',delta_item_font_big:'Large font',delta_item_x:'Delta start X',delta_item_end_x:'Delta end X',delta_item_start_y:'Delta start Y',delta_item_end_y:'Delta end Y',text_x:'Stock text X field',text_y:'Stock text Y field',MaxDeathNotices:'Maximum rows',IconScale:'Icon scale',LineHeight:'Row height',LineSpacing:'Row gap',CornerRadius:'Corner radius',RightJustify:'Right aligned',TextFont:'Notice font',TeamBlue:'BLU name color',TeamRed:'RED name color',IconColor:'Icon color',LocalPlayerColor:'Local player text',BaseBackgroundColor:'Row background',LocalBackgroundColor:'Local highlight',TFFont:'Health font',HealthDeathWarning:'Critical health threshold',HealthBonusPosAdj:'Overheal offset',xpos:'X',ypos:'Y',ypos_hidef:'High-definition Y',wide:'Width',tall:'Height',visible:'Visibility'};
function quickCombatField(group,row,key){
 const v=val(row.b,key),name=quickFieldLabels[key]||key,set=x=>change(()=>setQuickCombatValue(group,row.f,row.id,key,x),'Native '+name+' changed');
 let c;
 if(['RightJustify','visible','wrap'].includes(key))c=select([['1','On'],['0','Off']],v,set);
 else if(/font/i.test(key))c=select([...new Set([v,...fonts()])],v,set);
 else c=input(v,set);
 c.setAttribute('aria-label',row.label+' '+name);
 if(/color/i.test(key)||['TeamBlue','TeamRed','PurpleText','GreenText'].includes(key)){
  const picker=input(asHex(v),x=>set(rgb(x,schemeAlpha(v)/255*100)),'color');picker.setAttribute('aria-label',row.label+' '+name+' picker');c=add(el('span',null,'pick'),picker,c)
 }
 return field(name,c)
}
let quickDamageColor='#ff0000',quickFeedSeconds=6;
function quickConsoleInfo(group,host){
 if(group==='damage'){
  const output=el('pre'),color=input(quickDamageColor,v=>{quickDamageColor=v;refresh();render()},'color');
  const refresh=()=>{const p=[1,3,5].map(i=>parseInt(quickDamageColor.slice(i,i+2),16));output.textContent='hud_combattext_red '+p[0]+'\nhud_combattext_green '+p[1]+'\nhud_combattext_blue '+p[2]};
  refresh();host.append(title('Actual damage RGB (in-game console)'),hint('Copy these supported native console commands into TF2 to change the hit-number color. This does not edit your settings or add a CFG to the HUD export.'),field('Damage color',color),output)
 }else if(group==='feed'){
  const output=el('pre','hud_deathnotice_time '+quickFeedSeconds);
  host.append(title('Actual notice lifetime (in-game console)'),hint('TF2 controls notice duration with a native console setting. This copyable command does not create or modify any configuration.'),field('Notice duration (seconds)',input(quickFeedSeconds,v=>{quickFeedSeconds=v;output.textContent='hud_deathnotice_time '+v},'number',0,30)),output);
 }else if(group==='target'){
  host.append(title('Actual in-game display options'),hint('These archived console settings are controlled by TF2, not exported resource flags. Enter a chosen value in the game console.'),
   el('pre','tf_hud_target_id_show_avatars 0  // Off\ntf_hud_target_id_show_avatars 1  // Everyone\ntf_hud_target_id_show_avatars 2  // Friends only\n\ntf_hud_target_id_disable_floating_health 0  // Floating health\ntf_hud_target_id_disable_floating_health 1  // Inline health'))
 }
}
function quickCombatSample(group){
 const sample=el('div',null,'fields'),style=(n,s)=>{Object.assign(n.style,s);return n};
 const label=s=>style(el('div',s),{padding:'6px',fontWeight:'bold'});
 const get=(f,id,k,d='')=>val(quickCombatBlock(f,id),k,d);
 if(group==='damage'){
  const f='resource/ui/huddamageaccount.res',id='CDamageAccountPanel';
  const lines=row(style(label('-84'),{color:quickDamageColor}),style(label('+42'),{color:css(get(f,id,'PositiveColor'),'#00ff00')}),style(label('-12'),{color:css(get(f,id,'NegativeColor'),'#f00')}));
  sample.append(hint('Illustrative damage/healing values; not actual world placement.'),lines)
 }else if(group==='feed'){
  const f='scripts/hudlayout.res',id='HudDeathNotice',v=k=>get(f,id,k);
  const count=Math.max(0,Math.min(4,Number(v('MaxDeathNotices'))||0)),radius=clamp(Number(v('CornerRadius'))||0,0,20),gap=clamp(Number(v('LineSpacing'))||0,0,24),h=clamp(Number(v('LineHeight'))||16,8,50),icon=clamp((Number(v('IconScale'))||.35)*30,6,56);
  sample.style.gap=gap+'px';
  for(let i=0;i<count;i++){
   const line=row(style(el('span',i===1?'YOU':'Sniper'),{color:css(v(i===1?'LocalPlayerColor':'TeamBlue'),'#91c7ff')}),style(el('span','→'),{fontSize:icon+'px',color:css(v('IconColor'),'#ddd')}),style(el('span','Heavy'),{color:css(v('TeamRed'),'#f77')}));
   style(line,{background:css(v(i===1?'LocalBackgroundColor':'BaseBackgroundColor'),'#322e2c'),borderRadius:radius+'px',minHeight:h+'px',padding:'2px 6px',justifyContent:v('RightJustify')==='1'?'flex-end':'flex-start'});sample.append(line)
  }
  if(!count)sample.append(hint('No notice rows selected.'));
 }else if(group==='chat'){
  const b=quickCombatBlock('resource/ui/basechat.res','HudChat'),y=val(b,'ypos','275'),upper=/^\d+$/.test(y)?Number(y)<200:y==='r475';
  sample.append(style(el('div',upper?'[ Chat above ]':'[ Chat below ]'),{height:'56px',display:'flex',alignItems:upper?'flex-start':'flex-end',color:'#ddd',background:'#242424',padding:'6px'}),hint('Sample position: '+y));
 }else if(group==='target'){
  const f='resource/ui/targetid.res',bg=quickCombatBlock(f,'TargetIDBG'),radius=clamp(Number(val(bg,'draw_corner_width','5')),0,20);
  sample.append(style(label('125  ·  Scout'),{background:'#473b36',borderRadius:radius+'px',color:css('HudOffWhite','#eee')}),hint('Indicative inline health sample only. Actual health/status and avatar visibility remain dynamic.'))
 }else return sample;
 return sample
}
function mountQuickCombat(host){
 host.replaceChildren(el('h2','Quick combat and menu controls'),hint('Quick native settings for the selected stock or imported HUD. Missing custom fields are omitted. Changes are undoable and included in normal native HUD export.'));
 for(const [group,config] of Object.entries(quickCombatGroups)){
  const section=el('section',null,'fields');section.append(title(config.title),hint(config.note),quickCombatSample(group));
  if(group==='chat')section.append(row(btn('Upper chat',()=>change(()=>applyQuickChatPreset('upper'),'Chat moved up')),btn('Lower chat',()=>change(()=>applyQuickChatPreset('lower'),'Chat moved down'))));
  for(const r of quickCombatRows(group)){
   const fields=el('div',null,'grid');for(const k of r.keys)fields.append(quickCombatField(group,r,k));
   section.append(title(r.label),fields);if(advancedProperties)section.append(fileLabel(r.f+' / '+r.id));
   if(group==='menu'&&r.keys.includes('visible')&&r.keys.includes('ypos'))section.append(row(btn('Hide '+r.label,()=>change(()=>setQuickMenuPanel(r.id,false),'Optional panel hidden')),btn('Restore source '+r.label,()=>change(()=>setQuickMenuPanel(r.id,true),'Source panel restored'))))
  }
  quickConsoleInfo(group,section);
  section.append(btn('Reset '+config.title,()=>{if(confirm('Restore only these '+config.title.toLowerCase()+' fields to the selected source HUD?'))change(()=>resetQuickCombatGroup(group),'Native group reset')},'wide'));host.append(section)
 }
}

// Quick native reticle and scoped HUD animation controls. All generated art is original vector geometry.
function quickReticleDefaults(){return {enabled:false,style:'cross',size:24,gap:5,stroke:2,color:'#ffffff',alpha:100,outline:true,outlineColor:'#111111',hit:false,hitColor:'#ef5656',hitMs:160}}
const quickReticleStyles=['cross','dot','ring','t','x'];
let quickHitSample=false;
function checkQuickReticle(p){
 if(!Object.hasOwn(p,'quickReticle'))p.quickReticle=quickReticleDefaults();
 const q=p.quickReticle;if(!q||typeof q!=='object'||Array.isArray(q)||!['enabled','outline','hit'].every(k=>typeof q[k]==='boolean')||!quickReticleStyles.includes(q.style)||!['color','outlineColor','hitColor'].every(k=>/^#[0-9a-f]{6}$/i.test(q[k]))||!Object.entries({size:[8,80],gap:[0,28],stroke:[1,8],alpha:[0,100],hitMs:[50,500]}).every(([k,[a,b]])=>Number.isInteger(q[k])&&q[k]>=a&&q[k]<=b))throw Error('Invalid quick reticle settings.');
}
function paintQuickReticle(c,x,y,q,hit=false){
 const size=hit?Math.min(96,q.size+10):q.size,half=size/2,stroke=Math.min(q.stroke,Math.max(1,half-1)),limit=Math.max(1,half-stroke/2-1),gap=Math.min(q.gap,Math.max(0,limit-stroke));
 const style=hit?'x':q.style,fg=hit?q.hitColor:q.color;
 c.save();c.translate(x,y);c.globalAlpha=q.alpha/100;c.lineCap='round';c.lineJoin='round';
 if(style==='dot'){
  const r=Math.min(limit,Math.max(stroke,half*.17));
  if(q.outline){c.beginPath();c.arc(0,0,r+1,0,Math.PI*2);c.fillStyle=q.outlineColor;c.fill()}
  c.beginPath();c.arc(0,0,r,0,Math.PI*2);c.fillStyle=fg;c.fill();
 }else{
  c.beginPath();
  const seg=(a,b,d,e)=>{c.moveTo(a,b);c.lineTo(d,e)};
  if(style==='ring')c.arc(0,0,Math.max(1,limit-stroke/2),0,Math.PI*2);
  else if(style==='x'){const a=gap/Math.SQRT2,b=limit/Math.SQRT2;for(const dx of [-1,1])for(const dy of [-1,1])seg(a*dx,a*dy,b*dx,b*dy)}
  else{seg(-limit,0,-gap,0);seg(gap,0,limit,0);seg(0,gap,0,limit);if(style==='cross')seg(0,-limit,0,-gap)}
  if(q.outline){c.strokeStyle=q.outlineColor;c.lineWidth=stroke+2;c.stroke()}
  c.strokeStyle=fg;c.lineWidth=stroke;c.stroke();
 }
 c.restore()
}
const quickClassFile='resource/ui/hudplayerclass.res',quickManifest='scripts/hudanimations_manifest.txt';
// Find only declared events in local animation resources, respecting comments and quotes.
const quickAnimationMask=src=>src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,m=>m.replace(/[^\r\n]/g,' '));
function quickAnimationRanges(src,event){
 const escaped=event.replace(/[.*+?^\$\{\}()|[\]\\]/g,'\\$&'),re=new RegExp('(^|\\n)[ \\t]*event[ \\t]+'+escaped+'[ \\t\\r\\n]*\\{','gi'),out=[];
 for(const m of quickAnimationMask(src).matchAll(re)){
  const open=m.index+m[0].lastIndexOf('{');let depth=1,i=open+1,mode='';
  for(;i<src.length;i++){
   const a=src[i],b=src[i+1];
   if(mode==='line'){if(a==='\n')mode='';continue}
   if(mode==='block'){if(a==='*'&&b==='/'){i++;mode=''}continue}
   if(mode==='quote'){if(a==='\\')i++;else if(a==='"')mode='';continue}
   if(a==='/'&&b==='/'){i++;mode='line';continue}
   if(a==='/'&&b==='*'){i++;mode='block';continue}
   if(a==='"'){mode='quote';continue}
   if(a==='{')depth++;else if(a==='}'&&!--depth)break
  }
  if(depth===0)out.push({open,close:i});
 }
 return out
}
function quickAnimationFiles(event){
 const manifest=Object.hasOwn(db.files,quickManifest)?file(quickManifest):db.fixed[quickManifest]?new TextDecoder().decode(bytes(db.fixed[quickManifest])):'';
 const names=[...quickAnimationMask(manifest).matchAll(/"file"\s+"([^"\r\n]+)"/gi)].map(m=>m[1].replaceAll('\\','/').toLowerCase());
 return [...new Set(names)].filter(f=>Object.hasOwn(db.files,f)&&f.endsWith('.txt')&&quickAnimationRanges(file(f),event).length===1)
}
function quickEditEvent(src,name,transform){
 const ranges=quickAnimationRanges(src,name);if(ranges.length!==1)throw Error('Ambiguous or missing native animation '+name+'.');
 const {open,close}=ranges[0];return src.slice(0,open+1)+transform(src.slice(open+1,close))+src.slice(close)
}
const quickPulseTypes=[
 ['Buffed health','HudHealthBonusPulse',['PlayerStatusHealthBonusImage'],'alpha'],
 ['Low health','HudHealthDyingPulse',['PlayerStatusHealthBonusImage'],'alpha'],
 ['Low ammo','HudLowAmmoPulse',['HudWeaponLowAmmoImage'],'alpha'],
 ['Full ÜberCharge','HudMedicCharged',['ChargeLabel','ChargeMeter'],'fgcolor']
];
function quickPulseLines(body,targets,key){
 const found=[];
 const re=/^([ \t]*Animate[ \t]+)(\S+)([ \t]+)(\S+)([ \t]+)("[^"\r\n]*"|\S+)([ \t]+[^\r\n]+)$/gmi;
 const masked=quickAnimationMask(body);
 for(const m of body.matchAll(re))if(masked.slice(m.index,m.index+m[0].length).trim()&&targets.some(t=>t.toLowerCase()===m[2].toLowerCase())&&m[4].toLowerCase()===key)found.push({start:m.index+m[1].length+m[2].length+m[3].length+m[4].length+m[5].length,end:m.index+m[1].length+m[2].length+m[3].length+m[4].length+m[5].length+m[6].length,target:m[2].toLowerCase(),value:m[6]});
 return found
}
function quickPulseOwners(event,targets,key){
 return quickAnimationFiles(event).filter(f=>{
  const {open,close}=quickAnimationRanges(file(f),event)[0],lines=quickPulseLines(file(f).slice(open+1,close),targets,key);
  return targets.some(t=>lines.filter(l=>l.target===t.toLowerCase()).length>=2)
 })
}
function quickPulseMode(event,targets,key){
 const owners=quickPulseOwners(event,targets,key);if(!owners.length)return null;
 return owners.every(f=>{const r=quickAnimationRanges(file(f),event)[0],lines=quickPulseLines(file(f).slice(r.open+1,r.close),targets,key);return targets.every(t=>new Set(lines.filter(x=>x.target===t.toLowerCase()).map(x=>x.value)).size<=1)})?'steady':'native'
}
function setQuickPulse(event,targets,key,mode){
 const owners=quickPulseOwners(event,targets,key);if(!owners.length)throw Error('This installed HUD has no recognized '+event+' pulse.');
 for(const f of owners){
  const base=db.files[f],baseRange=quickAnimationRanges(base,event)[0],original=baseRange?quickPulseLines(base.slice(baseRange.open+1,baseRange.close),targets,key):[];
  S.files[f]=quickEditEvent(file(f),event,body=>{
   const lines=quickPulseLines(body,targets,key),first=new Map(),index=new Map(),edits=[];
   for(const l of lines){if(!first.has(l.target))first.set(l.target,l.value);const i=index.get(l.target)||0;index.set(l.target,i+1);const value=mode==='steady'?first.get(l.target):original.filter(x=>x.target===l.target)[i]?.value;
    if(value!==undefined)edits.push({...l,value})}
   for(const e of edits.reverse())body=body.slice(0,e.start)+e.value+body.slice(e.end);return body
  })
 }
}
function nativeQuickReticles(){
 return [quickClassFile,LAY].flatMap(f=>{
  if(!db?.files[f])return [];
  try{return blocks(tree(f)).map(({b})=>b).filter(b=>/crosshair/i.test(b.name)&&/label/i.test(val(b,'ControlName'))&&val(b,'font')&&val(b,'labeltext')!=='').map(b=>({f,b}))}catch{return []}
 })
}
function quickExistingReticlePreview(){
 let count=0;for(const {b} of nativeQuickReticles()){
  if(!visibleControl(b))continue;
  const r=localRect(b),alias=val(b,'fgcolor')+'_flash',sample=quickHitSample&&quickPaletteColorValue(alias)&&quickAnimationFiles('HitMarker').some(f=>file(f).includes(alias))?alias:'';
  hudLabel(b,val(b,'labeltext'),r,css('TanLight'),'fgcolor_override','font',sample);count++
 }
 return count
}
function drawQuickGameplayReticle(){
 const q=S.quickReticle||quickReticleDefaults();
 const native=quickExistingReticlePreview();if(q.enabled)paintQuickReticle(ctx,W/2,H/2,q);
 return q.enabled||native>0
}
function quickReticleTexture(q,hit){
 const cv=document.createElement('canvas'),size=128,units=hit?Math.min(96,q.size+10):q.size;cv.width=cv.height=size;
 const c=cv.getContext('2d');c.clearRect(0,0,size,size);c.setTransform(size/units,0,0,size/units,0,0);
 paintQuickReticle(c,units/2,units/2,q,hit);return encodePixels(c,128,128)
}
function exportQuickReticle(files){
 const q=S.quickReticle||quickReticleDefaults();if(!q.enabled&&!q.hit)return;
 const root=parseKv(files[quickClassFile]||file(quickClassFile)).entries.find(e=>e.type==='block');
 if(!root)throw Error('Missing native class HUD resource for reticle overlay.');
 const panels=[];
 for(const hit of [false,true]){
  if(hit?!q.hit:!q.enabled)continue;
  const panel=generatedPanel(hit?'StudioQuickHit':'StudioQuickReticle'),material=generatedMaterial(hit?'studio_quick_hit':'studio_quick_reticle'),size=hit?Math.min(96,q.size+10):q.size;
  if(findBlock(parseKv(files[quickClassFile]||file(quickClassFile)),panel))throw Error('A native HUD control named '+panel+' already exists; remove or rename it before generating another overlay.');
  panels.push(block(panel,{ControlName:'ImagePanel',fieldName:panel,xpos:'cs-0.5',ypos:'cs-0.5',wide:size,tall:size,zpos:200,visible:1,enabled:1,alpha:hit?0:255,scaleImage:1,mouseinputenabled:0,keyboardinputenabled:0,image:material}));
  const path='vgui/'+material;
  files['materials/'+path+'.vtf']=quickReticleTexture(q,hit);
  files['materials/'+path+'.vmt']='"UnlitGeneric"\n{\n "$basetexture" "'+path+'"\n "$translucent" "1"\n "$ignorez" "1"\n "$vertexcolor" "1"\n "$vertexalpha" "1"\n}\n';
  if(hit){
   const owners=quickAnimationFiles('DamagedPlayer');if(!owners.length)throw Error('No supported DamagedPlayer event exists in the loaded native animation files.');
   for(const f of owners)files[f]=quickEditEvent(files[f]||file(f),'DamagedPlayer',body=>body+'\n\tAnimate '+panel+' Alpha "255" Linear 0.0 0.0\n\tAnimate '+panel+' Alpha "0" Linear 0.05 '+(q.hitMs/1000).toFixed(3)+'\n');
  }
 }
 const source=files[quickClassFile]||file(quickClassFile);
 files[quickClassFile]=source.slice(0,root.close)+panels.join('')+source.slice(root.close);parseKv(files[quickClassFile])
}
function quickReticleNamedColor(alias,label){
 const owner=quickPaletteOwner(alias),rgba=owner&&quickPaletteRgba(owner.e.value);if(!rgba)return null;
 const hex='#'+rgba.slice(0,3).map(n=>n.toString(16).padStart(2,'0')).join(''),set=(color,alpha)=>change(()=>quickPaletteWrite(owner.f,owner.b,owner.key,[1,3,5].map(i=>parseInt(color.slice(i,i+2),16)).concat(alpha).join(' '),owner.source),'Native glyph color updated.');
 return field(label,add(el('span',null,'pick'),input(hex,v=>set(v,rgba[3]),'color'),input(rgba[3],v=>set(hex,v),'number',0,255)))
}
function mountQuickReticle(host){
 const q=S.quickReticle||quickReticleDefaults(),edit=(k,v)=>change(()=>{S.quickReticle={...q,[k]:v};checkQuickReticle(S)}),section=el('section',null,'quick-card');
 section.append(el('h2','Crosshair & hitmarker'),hint("Optional native HUD overlay using original geometry. This does not change the weapon's game crosshair or crosshair cvars. Disable the stock reticle in TF2 yourself (console crosshair 0; crosshair 1 restores it) if you want just this overlay. Existing enabled native glyphs also remain visible."));
 const check=(name,k,disabled=false)=>{const a=el('input');a.type='checkbox';a.checked=q[k];a.disabled=disabled;a.onchange=()=>edit(k,a.checked);return field(name,a)};
 const num=(name,k,min,max)=>field(name,input(q[k],v=>edit(k,v),'number',min,max));
 const colors=(name,k)=>field(name,input(q[k],v=>edit(k,v),'color'));
 const owners=quickAnimationFiles('DamagedPlayer');
 const cv=el('canvas');cv.width=192;cv.height=132;cv.style.width='192px';cv.style.maxWidth='100%';cv.style.border='1px solid #474747';cv.setAttribute('aria-label','Crosshair preview');
 const c=cv.getContext('2d');c.fillStyle='#25292e';c.fillRect(0,0,192,132);paintQuickReticle(c,96,66,q);if(q.hit&&quickHitSample)paintQuickReticle(c,96,66,q,true);
 section.append(cv,grid(check('Enable overlay', 'enabled'),field('Style',select([['cross','Cross'],['dot','Dot'],['ring','Ring'],['t','T'],['x','Diagonal X']],q.style,v=>edit('style',v))),num('Size (HUD units)','size',8,80),num('Gap','gap',0,28),num('Stroke','stroke',1,8),num('Opacity %','alpha',0,100),colors('Color','color'),check('Outline','outline'),colors('Outline color','outlineColor'),check('Native hitmarker','hit',!owners.length),colors('Hit color','hitColor'),num('Fade duration (ms)','hitMs',50,500)),btn(quickHitSample?'Hide hit sample':'Preview hit',()=>{quickHitSample=!quickHitSample;render()}),btn('Reset overlay',()=>change(()=>{S.quickReticle=quickReticleDefaults()},'Reticle overlay reset.'),'wide'));
 if(!owners.length)section.append(hint('This HUD has no safely mapped DamagedPlayer event; hitmarker export is unavailable.'));else section.append(hint('Native DamagedPlayer event: '+owners.join(', ')+'. Existing event commands are preserved; the new marker fades independently. Retail runtime still needs testing.'));
 const native=nativeQuickReticles();if(native.length){section.append(title('Existing HUD glyphs'),hint('Edit real installed glyph controls. Font choices use the installed scheme; not all characters render in custom crosshair fonts.'));for(const {f,b} of native){const d=el('details');d.append(el('summary',b.name),props(f,b,['visible','labeltext','fgcolor','xpos','ypos']),field('Glyph font',select([...new Set([val(b,'font'),...fonts()])].map(a=>[a,advancedProperties?a:friendlyFontLabel(a)]),val(b,'font'),v=>change(()=>patch(f,b,{font:v})))));if(advancedProperties)d.append(fileLabel(f));const alias=val(b,'fgcolor'),baseColor=quickReticleNamedColor(alias,'Native glyph color'),flashColor=quickAnimationFiles('HitMarker').some(f=>file(f).includes(alias+'_flash'))?quickReticleNamedColor(alias+'_flash','Native hit flash color'):null;if(baseColor)d.append(baseColor);if(flashColor)d.append(flashColor);section.append(d)}}
 host.append(section)
}
function mountQuickAnimations(host){
 const card=el('section',null,'quick-card');card.append(el('h2','Native pulse animations'),hint('Adjust only recognized native animation value pairs. Other commands, event timings, controls and callbacks are untouched.'));
 let shown=0;for(const [label,event,targets,key] of quickPulseTypes){
  const mode=quickPulseMode(event,targets,key);if(!mode)continue;shown++;
  card.append(field(label,select([['native','Native pulse'],['steady','Steady state']],mode,v=>change(()=>setQuickPulse(event,targets,key,v),label+' animation updated.'))),hint(quickPulseOwners(event,targets,key).join(', ')));
 }
 if(!shown)card.append(hint('No recognized native pulse pairs were found in this installed HUD. Source remains untouched.'));
 host.append(card)
}

// Native local imported HUD presets. No filesystem moves, generated commands or
// remote assets. All changes remain in the editor and export as scoped RES edits.
function quickVariantMerge(dst,src){
 let changes=0;
 for(const e of src.entries||[]){
  if(e.type==='base')continue;
  if(e.type!=='pair'&&e.type!=='block')continue;
  const name=String(e.name??e.key??'').toLowerCase(),condition=e.condition??null;
  const matches=(dst.entries||[]).filter(v=>v.type===e.type&&String(v.name??v.key??'').toLowerCase()===name&&(v.condition??null)===condition);
  if(!matches.length){dst.entries.push(structuredClone(e));changes++;continue}
  if(e.type==='block'){changes+=quickVariantMerge(matches.at(-1),e);continue}
  for(const v of matches)if(v.value!==e.value){v.value=e.value;changes++}
 }
 return changes
}
function quickVariantResource(current,preset){
 const dst=parseKv(current),src=parseKv(preset),roots=dst.entries.filter(e=>e.type==='block'),over=src.entries.filter(e=>e.type==='block');
 if(!roots.length||!over.length)throw Error('Preset has no resolved native resource controls.');
 let changed=0;
 if(roots.length===1&&over.length===1)changed=quickVariantMerge(roots[0],over[0]);else changed=quickVariantMerge(dst,src);
 const text=changed?serializeKv(dst):current;parseKv(text);return {text,changed}
}
function applyQuickVariant(id){
 const plan=(db.customVariants||[]).find(v=>v.id===id);if(!plan)throw Error('This preset is not available in the imported HUD.');
 const pending=new Map();let changed=0;
 for(const t of plan.targets){
  if(!Object.hasOwn(db.files,t.source)||!Object.hasOwn(db.files,t.wrapper)||!t.source.endsWith('.res')||!t.wrapper.endsWith('.res'))throw Error('A preset resource is unavailable. Reimport the selected HUD.');
  const result=quickVariantResource(pending.get(t.wrapper)??file(t.wrapper),file(t.source));pending.set(t.wrapper,result.text);changed+=result.changed
 }
 if(!changed)return {changed:0,files:0};let files=0;
 for(const [path,text] of pending)if(text!==file(path)){S.files[path]=text;files++}
 return {changed,files}
}
function mountQuickVariants(host){
 const variants=db.customVariants||[];if(!variants.length)return false;
 host.append(title('Imported HUD presets'),hint('Native presets found in this HUD’s own local files. Apply a preset to its affected native controls in one undoable edit; no game or configuration files are moved. Presets that need unavailable scripts, media, or engine effects are not copied as those effects. Use Undo to restore your prior design.'));
 for(const v of variants){const card=el('div',null,'group'),name=title(v.label),files=[...new Set(v.targets.map(t=>t.wrapper))];card.append(name,hint(`${files.length} native resource${files.length===1?'':'s'}`));const apply=btn('Apply preset',()=>{change(()=>{const result=applyQuickVariant(v.id);if(!result.changed)throw Error('Preset already matches this design.')},'Applied '+v.label)},'wide');apply.title=files.join('\n');card.append(apply);host.append(card)}
 return true
}

// Original semantic-theme guidance. Public design heuristics and verified native Source roles;
// no external artwork, user paths, private resources, or network activity.
function aiThemeKnowledgeCards(){
 return [
  ['economic-rose-palette','Coherent loadout and inventory theme','supported',
   ['loadout','equipment','backpack','items','inventory','theme','semantic palette','rose','pink','pink themed','pastel','dark pink','contrast','surface','accent','card','tabs','hover','selected'],
   ['Loadout','Equipment','Items','Backpack'],
   'Style by function rather than recoloring every texture. Suggested original dark rose: base surface #291927, raised surface #3B2637, primary text #FBE8F3, secondary text #CEB5C8, accent #F18BB8, hover #FFB7D6, dark text on filled accents #25121D. Primary text on these surfaces is 11.81-14.21:1; secondary text on raised surface is 7.29:1; accent on raised surface is 6.01:1; dark text on accent is 7.71:1. Reuse these roles on the real frame, card templates, tabs, and independent utility buttons. Retain active/hover distinctions and existing native labels. Use 4.5:1 for ordinary text and 3:1 for important non-text control boundaries as design checks, not a game accessibility certification.',
   'These ratios assume opaque flat colors. Verify final composite over transparency, texture, animation, and actual player/item art. Keep RED/BLU, rarity, item quality, danger, and disabled meanings distinct; do not make every state pink. Use only supported targets already present in the editor context.',
   ['Character frame and navigation','Shared equipment and inventory card templates','Existing scheme colors and borders'],
   ['https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html','https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html','https://toonhud.com/','https://tf2huds.dev/hud/ColourHUD']],
  ['economy-material-states','Native card materials, tabs and interaction states','partial',
   ['loadout','equipment','backpack','items','inventory','card background','texture','material','baked','border','surface','hover','active','selected','inactive','tabs','theme','pink'],
   ['Loadout','Equipment','Items','Backpack'],
   'Use semantic surface colors for the authored frame, independent header/footer decorations, and shared item-card template fields. A native card border or background may be a baked scalable material: changing a panel color does not magically recolor the texture. Prefer a neutral original local material only when the editor exposes that exact native role; preserve border corner scaling and separate active/hover/focus image or color fields. Use an accent line or stronger contrast to distinguish selected tabs and buttons. Keep actual item image and rarity information readable.',
   'Native inventory cards are generated by TF2. Shared template geometry and actual material references are editable; arbitrary individual card placement or item-image replacement is not established by recoloring a template. Existing class tiles have two material states; nearby inactive tiles use runtime geometry, not a third texture. Do not promise every shader honors tint or every runtime state is previewed.',
   ['Native character information frame','Shared item-card and inventory templates','Scheme border and material roles','Native class image-button states'],
   ['https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/client/econ/item_model_panel.h','https://github.com/ValveSoftware/source-sdk-2013/tree/master/src/game/client/tf','https://tf2huds.dev/hud/Improved-Default-HUD','https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html']],
  ['minimal-icons-scope','Minimal original icons without changing item identity','partial',
   ['icons','minimal icons','simple icons','icon pack','glyph','utility tile','backpack icon','class icon','loadout icons','equipment icons','inventory icons','active image','inactive image','pink icons'],
   ['Loadout','Equipment','Items','Backpack'],
   'Disambiguate the requested icon scope: five native loadout utility shortcuts (backpack, crafting, armory, trade and War Paint), nine class picker buttons, or actual game item pictures. For an explicit utility icon request, consistent original geometric marks with readable labels, shared stroke/spacing, and distinct native active/inactive states are suitable. Use an available verified local media choice or a supported original icon operation; no third-party art or icon package is needed. A theme-only request should change colors and surfaces without replacing familiar icons. A requested class icon change should remain separate from team and gameplay portrait assets.',
   'Do not fabricate new icon targets or game commands. Class button hover/near sizes are computed by TF2; item cards derive art from item schema and runtime model rendering. Actual inventory images, class identities, rarity marks and pickup icons are not interchangeable. Do not send local file names or image bytes to the model. If the editor context lacks a supported native icon target, say so and keep existing art.',
   ['Existing utility ImageButton material states','Existing class-picker ImageButton material states','Runtime inventory item model and image roles'],
   ['https://github.com/ValveSoftware/source-sdk-2013/tree/master/src/game/client/tf','https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/client/econ/item_model_panel.h','https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html','https://tf2huds.dev/hud/Improved-Default-HUD']]
 ]
}

// Curated capability index: observations from public author docs and native Source controls.
// No downloaded HUD content, user profile data, network requests or executable actions.
// Status describes this Studio's safe editing/export coverage, not retail verification.
const aiKnowledgeCards=Object.freeze([
 ['center-layout','Centered competitive HUD','supported',['health','ammo','center','minimal','competitive','readability','rayshud','arekk','hypnotize'],['Gameplay'],'Move health and ammo toward the crosshair using native root geometry; maintain separate low-health, low-ammo and overheal colors. Keep numeric counters readable and leave the aiming area clear.','Check normal and minimal modes and all weapon styles; the engine supplies values. Do not remove essential warnings.',['scripts/hudlayout.res','resource/ui/hudplayerhealth.res','resource/ui/hudweaponammo.res'],['https://tf2huds.dev/hud/rayshud','https://tf2huds.dev/hud/Hypnotize-Hud']],
 ['vanilla-plus','Vanilla-style clarity','supported',['stock','default','vanilla','readability','numbers','health','ammo','targetid','idhud','improved default'],['Gameplay'],'Keep stock corners, increase useful number contrast and combat text readability, and simplify non-essential backgrounds. Preserve native damage, healing, target health and weapon information.','Do not treat all stock decorations as independent hideable controls. Use the actual target ID and combat text bindings.',['resource/ui/hudplayerhealth.res','resource/ui/targetid.res','resource/ui/huddamageaccount.res'],['https://tf2huds.dev/hud/Improved-Default-HUD','https://github.com/idhud-tf2/idhud']],
 ['economy-cards','High-resolution equipment and backpack cards','supported',['loadout','backpack','equipment','inventory','item picker','quality','icons','high resolution','redux','idhud'],['Equipment','Items','Backpack'],'Use the native itemmodelpanel inventory_image_type setting and shared card/template geometry. Adjust item borders, name font and rarity aliases together; use selected sample items instead of live inventory.','Individual dynamic card positions are runtime-owned; shared grid spacing is editable. No Steam inventory access or inferred market data.',['resource/ui/classloadoutpanel.res','resource/ui/itemselectionpanel.res','resource/ui/backpackpanel.res','resource/clientscheme.res'],['https://tf2huds.dev/hud/Improved-Default-HUD','https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/client/econ/item_model_panel.h']],
 ['loadout-presets','Equipment presets and model manipulation','supported',['loadout','equipment','presets','vertical','a b c d','model','rotate','redux','class','team'],['Equipment','Loadout'],'Use native A–D sibling pin anchors for layout and allow_manip on verified model controls. Keep the representative class and RED/BLU preview separate from actual native team state.','Retail model rendering is not simulated. Team colors using r_skin require cheats, so do not generate that command or promise a live switch.',['resource/ui/loadoutpresetpanel.res','resource/ui/classloadoutpanel.res'],['https://tf2huds.dev/hud/TF2HudPlus','https://github.com/idhud-tf2/idhud','https://github.com/SnowshoeIceboot/TF2HudPlus']],
 ['economy-navigation','Economy navigation and passive attributes','partial',['loadout','backpack','equipment','keyboard','hotkey','shortcut','page','passive attributes','taunt'],['Equipment','Loadout','Backpack','Items'],'Maintain existing native navigation buttons, accessible labels and passive attributes if the selected HUD includes them. Reference design documents A/D page navigation and number-key class selection.','Use only existing native commands and handlers; a visually added key label does not create an engine shortcut. Full shortcut and attribute presentation needs further composed-scene verification.',['resource/ui/charinfopanel.res','resource/ui/charinfoloadoutsubpanel.res','resource/ui/classloadoutpanel.res','resource/ui/backpackpanel.res'],['https://github.com/idhud-tf2/idhud/releases','https://tf2huds.dev/hud/TF2HudPlus']],
 ['economy-extra','Quickswitch, inspection and store','partial',['quickswitch','quick switch','inspection','inspect','store','mannco','shop','zoom','items','weapon switch'],['Equipment','Items','Backpack','Screens'],'Reference HUDs use roomy quickswitch layouts and larger inventory item imagery, inspection camera controls and store previews. Inspect actual local native resource controls, item-model shared templates and existing model manipulation settings.','These are not full live economy simulations; current composed scenes cover loadout, backpack, item and crafting. No transaction actions, runtime inventory or arbitrary camera scripting.',['resource/ui/quickswitchpanel.res','resource/ui/itemmodelpanel.res'],['https://tf2huds.dev/hud/TF2HudPlus','https://github.com/SnowshoeIceboot/TF2HudPlus','https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/client/econ/item_model_panel.h']],
 ['theme-system','Semantic palette and fonts','supported',['toonhud','colourhud','sunset','theme','themed','aesthetic','palette','colors','color','colour','recolor','recolour','pink','pink themed','blue','purple','red','green','orange','pastel','neon','font','typography','contrast','light','dark','material','minimal'],['Menu','Pause','Gameplay','Scoreboard','Equipment','Backpack','Colors','Typography','Customize'],'Set a compact semantic palette (background, text, accent, RED, BLU and warning states) through actual scheme aliases. Use one or two legible fonts and reuse spacing across pages. Prefer per-control overrides only where necessary.','Do not copy another HUD’s bundled fonts, art or layout. Preview aspect and font scaling independently; engine relayout can differ at high resolution.',['resource/clientscheme.res','resource/sourcescheme.res'],['https://toonhud.com/','https://tf2huds.dev/hud/Sunset-Hud','https://tf2huds.dev/hud/ColourHUD']],
 ['minimal-modes','Normal/minimal layout variants','partial',['minmode','cl_hud_minmode','center','distance','height','normal mode','cosmos','colourhud','sweethud','variants'],['Gameplay','Medic','Scoreboard','Customize'],'Preserve default and native _minmode geometry as separate branches where supported. A shared compact layout can change distance from center and vertical positioning without replacing normal mode.','Do not assume every ControlName supports *_minmode or that a native condition is a universal field. Use verified local resource keys; remaining linked normal/min geometry needs expansion.',['scripts/hudlayout.res','resource/ui/hudplayerhealth.res','resource/ui/hudweaponammo.res','resource/ui/hudmediccharge.res'],['https://tf2huds.dev/hud/CosmosHUD','https://tf2huds.dev/hud/ColourHUD','https://tf2huds.dev/hud/sweetHUD']],
 ['aspect-fonts','Aspect ratio and text-size testing','partial',['aspect','widescreen','resolution','4:3','16:9','16:10','4k','1200','font scale','linux','overlap','2010','toonhud'],['Menu','Pause','Gameplay','Scoreboard','Loadout','Equipment','Backpack','Typography'],'Use native c/r/f anchors and sibling pins instead of hard-coding one screen width. Preview 4:3, 16:9 and 16:10; use font-size controls and test long names and localizations.','High-resolution scaling, glyph availability and runtime text extents differ by game/platform. Preview is a layout check, not retail pixel certification.',['resource/clientscheme.res','resource/sourcescheme.res','scripts/hudlayout.res'],['https://toonhud.com/','https://tf2huds.dev/hud/Improved-Default-HUD','https://github.com/LlamaGR1/2010-2011-HUD']],
 ['menu-layout','Compact action menus and footer docks','supported',['menu','pause','tiles','buttons','dashboard','footer','rank','stats','cat','cathud','cs2','toonhud','cosmos'],['Menu','Pause'],'Use native menu action controls and original shapes to group primary play/items/options separately from secondary buttons and status. Reposition actual dashboard and footer controls; keep meaningful actions.','Live rank, friends, party, achievements and account data are runtime-owned; represent samples only. Do not recreate another HUD’s art or invent commands.',['resource/ui/mainmenuoverride.res','resource/gamemenu.res','resource/ui/dashboard.res'],['https://tf2huds.dev/hud/CatHud','https://tf2huds.dev/hud/ToonHUD','https://tf2huds.dev/hud/CosmosHUD','https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/client/tf/tf_hud_mainmenuoverride.cpp']],
 ['optional-visuals','Optional friends, class model and decoration','supported',['performance','fps','friends','model','player model','portrait','background','strip','peachhud','less clutter','remove'],['Menu','Pause','Gameplay'],'Hide supported optional friends/model decorations without deleting functional controls. Keep a native 2D class fallback and essential health/ammo state information; use independent artwork visibility.','No guaranteed FPS improvement. Runtime models and friends may force visibility; preserve actual native control semantics.',['resource/ui/mainmenuoverride.res','resource/ui/hudplayerclass.res'],['https://tf2huds.dev/hud/PeachHUD','https://github.com/PapaPeach/PeachHUD']],
 ['in-game-options','Safe in-game customization actions','partial',['customize','in game','ingame','settings','cvar','button','cat','cathud','colourhud','criticalflaw','hud reload'],['Menu','Pause','Customize'],'Expose native action buttons for verified existing settings such as cl_hud_minmode, tf_use_min_viewmodels, hud_combattext and ordinary options. Source main-menu entries bind an existing nested SubButton to matching GameMenu command.','Do not use arbitrary shell/console strings, Sixense file-write, SafeMode/MOTD repurposing, autoexec edits or cheats. Full browser-style in-game editing not verified.',['resource/gamemenu.res','resource/ui/mainmenuoverride.res'],['https://tf2huds.dev/hud/CatHud','https://tf2huds.dev/hud/ColourHUD','https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/client/tf/tf_hud_mainmenuoverride.cpp']],
 ['live-editor','Arbitrary live HUD editing','unsupported',['inject','hook','live editor','in-game editor','edit native','build mode','vac','runtime'],['Menu','Pause','Gameplay'],'Use the standalone editor to change/export native RES and material assets, then let the user install them. Native settings remain a limited optional menu workflow.','No injecting, hooking, arbitrary runtime manipulation, direct Steam writes or promised retail developer Build Mode. Do not turn preview-only geometry into native claims.',['resource/ui/mainmenuoverride.res','resource/gamemenu.res'],['https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/vgui2/vgui_controls/BuildGroup.cpp','https://tf2huds.dev/hud/CatHud']],
 ['scoreboard-layout','Readable scoreboards','supported',['scoreboard','stats','roster','tab','ping','medal','avatar','fullscreen','colourhud','tf2hudplus'],['Scoreboard','MvM'],'Group team headers, roster and player statistics. Use native column widths and paired statistic label/value geometry; preserve real team list ownership.','Runtime determines roster entries, ordering and certain columns; no fabricated custom game statistics or arbitrary row reorder.',['resource/ui/scoreboard.res','resource/ui/mvmscoreboard.res'],['https://tf2huds.dev/hud/TF2HudPlus','https://tf2huds.dev/hud/ColourHUD']],
 ['tournament','Tournament spectator layouts','supported',['competitive','tournament','spectator','6v6','9v9','highlander','team','roster','casters'],['Spectator','Scoreboard'],'Use actual spectator tournament team offsets and representative class slots, checking 6v6 and 9v9 layouts independently. Preserve portrait and alive/dead states.','The server must enable the tournament mode; sample roster is not live. Alternate aspects can need different offsets.',['resource/ui/spectatortournament.res'],['https://github.com/idhud-tf2/idhud','https://tf2huds.dev/hud/TF2HudPlus']],
 ['weapon-meters','Native distinct weapon meters','supported',['charge','meter','uber','sticky','bow','demoman','medic','item effect','shield','pipes','vaccinator'],['Gameplay','Medic'],'Choose the actual native meter role (Medic Uber, Vaccinator segments, sticky launch charge, shield recharge, bow charge or generic item-effect). Align related bars and style their separate background, labels and fill.','Do not conflate multiple weapon mechanics or make every meter use one native resource. Runtime controls state and value.',['resource/ui/hudmediccharge.res','resource/ui/huddemomanpipes.res','resource/ui/huddemomancharge.res','resource/ui/hudbowcharge.res','resource/ui/huditemeffectmeter.res'],['https://github.com/ValveSoftware/source-sdk-2013/tree/master/src/game/client/tf','https://tf2huds.dev/hud/CosmosHUD']],
 ['objectives','Objective state and team artwork','supported',['ctf','intel','flag','capture','payload','control points','objectives','cart','team icon'],['Gameplay','Payload','ControlPoints'],'Use native objective state material keys and real layout anchors, preserving separate home, dropped, moving and spectator-carrier variants. Keep RED/BLU distinction and readable timers.','Map position, ownership and live game state are runtime-owned. Preview representative samples only; no fabricated missing asset.',['resource/ui/hudobjectiveflagpanel.res','resource/ui/objectivestatusescort.res','resource/ui/controlpointicon.res'],['https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/client/tf/tf_hud_flagstatus.cpp']],
 ['gamemode-composition','PASS Time, Arena and MvM','supported',['passtime','pass time','arena','mvm','mann vs machine','wave','boss','currency','credits','ball','arekk','cosmos'],['PassTime','Arena','MvM'],'Use source-backed game-mode resources and representative scenario states. Style ball progress, team counts, wave progress, currency and enemy templates separately from gameplay HUD.','Sample data is not an actual scoreboard, match, map or inventory. Runtime determines which mode controls are present.',['resource/ui/hudpasstimeteamscore.res','resource/ui/hudmannvsmachinestatus.res','resource/ui/wavestatuspanel.res','resource/ui/mvmscoreboard.res'],['https://tf2huds.dev/hud/CosmosHUD','https://github.com/ValveSoftware/source-sdk-2013/tree/master/src/game/client/tf']],
 ['controller-variants','Controller and alternate menus','partial',['controller','gamepad','xbox','360','pipboy','engineer','build','destroy','joystick'],['EngineerBuild','EngineerDestroy','SpyDisguise','Screens'],'Preserve separate native controller resources and verify actual variants in local asset data. Keep standard build/count/affordability states distinct from controller-specific layout.','Full controller input or Pipeline-specific retail regression testing is not a browser feature. Do not overwrite all alternate resources with the desktop layout.',['resource/ui/build_menu_360/hudmenuengybuild.res','resource/ui/build_menu/hudmenuengybuild.res'],['https://tf2huds.dev/hud/CosmosHUD','https://github.com/JarateKing/TF2-Hud-Reference/blob/master/2-LISTS/Filelist.md']],
 ['reticle-combat','Crosshair, hitmarker and killfeed','supported',['crosshair','reticle','hitmarker','killfeed','chat','damage','target id','low ammo','overheal','criticalflaw'],['Gameplay','Customize'],'Use native existing crosshair, damage-event animation, killfeed spacing and font settings. Prefer clear reticle contrast, modest scale and readable low-health/low-ammo warning colors. Use established engine cvars for applicable options.','No invented event names or guarantee of custom engine shader behavior; preserve existing animation events and only supported native keys.',['resource/ui/huddeathnotice.res','scripts/hudanimations_tf.txt','resource/ui/targetid.res'],['https://criticalflaw.ca/TF2HUD.Editor/screenshots/','https://tf2huds.dev/hud/ColourHUD']],
 ['animated-materials','Silent native texture animation','supported',['gif','animation','animated','menu background','texture','vtf','vmt','frame','media','wallpaper','video','mp4','webm','silent clip'],['Menu','Pause','Gameplay'],'Use your local GIF, numbered frames or a short silent sampled MP4/WebM clip as a bounded constant-rate native VTF sequence and AnimatedTexture VMT. Preview compatible material frames locally.','No audio or arbitrary video player in native VGUI; video clips become silent sampled texture frames. Browser sample does not prove every retail panel advances the material. Frame/size limits apply.',['materials/vgui/studio_animated/'],['https://github.com/ValveSoftware/source-sdk-2013','https://tf2huds.dev/hud/CosmosHUD']],
 ['shader-speed','Dynamic material speedometer and shaders','partial',['speedometer','velocity','speed','retro','retroHUD','vmt','shader','transparent viewmodel','refract'],['Gameplay','Screens'],'An existing local animated speedometer material can represent sampled speeds via its actual frames. Keep imported dynamic shader/material references unchanged and use the bounded local preview where supported.','No live player speed or shader emulation. Refract and hardware-dependent shaders are not equivalent to transparent PNG art; use explicit unsupported notices.',['materials/vgui/','resource/ui/'],['https://tf2huds.dev/hud/RETROHUD','https://github.com/ValveSoftware/source-sdk-2013']],
 ['local-presets','Imported native presets and scoped reset','supported',['preset','settings','customization','criticalflaw','budhud','redux','theme','variants','reset','minimal'],['Customize'],'Offer scoped changes to verified current local resource owners; apply one preset transaction with undo. Retain source originals and distinguish normal/minmode modes.','Only selected local HUD resources, no moving enable folders, executing config/developer shortcuts, or copying another HUD. Unsupported controls stay read-only or explicitly preview-only.',['resource/clientscheme.res','scripts/hudlayout.res'],['https://criticalflaw.ca/TF2HUD.Editor/screenshots/','https://tf2huds.dev/hud/ColourHUD']],
 ['loading-screen','Loading screen and background art','partial',['loading screen','loading','background','wallpaper','map','art','menu','lethal company','retro'],['Menu','Pause','Screens'],'Use user-owned local background image or bounded animated material; preserve separate native loading/menu resource roles and unaffected essential loading status controls.','Map-specific runtime background, models and custom maps are not automatic. Do not download or bundle copyrighted HUD artwork, maps, music, or existing assets without authorization.',['resource/ui/','materials/vgui/'],['https://tf2huds.dev/hud/CosmosHUD','https://tf2huds.dev/hud/ColourHUD']],
 ['export-safety','Native exports versus preview samples','supported',['export','zip','install','safe','native','preview','game files','custom hud','import','steam'],['Menu','Pause','Gameplay','Scoreboard','Loadout','Equipment','Items','Backpack','Customize'],'Use actual selected local HUD resources and native supported fields. Keep custom artwork and source dependencies in the local export; explicitly distinguish runtime sample, preview-only layout and real native geometry.','No automatic game installation or modification, no game asset upload, no live inventory or account data, no copyrighted material copied from unrelated HUDs.',['resource/ui/','scripts/hudlayout.res','materials/vgui/'],['https://github.com/ValveSoftware/source-sdk-2013','https://criticalflaw.ca/TF2HUD.Editor/screenshots/']]
,...aiThemeKnowledgeCards()
].map(([id,title,status,tags,pages,guidance,limits,owners,sources])=>Object.freeze({id,title,status,tags:Object.freeze(tags),pages:Object.freeze(pages),guidance,limits,owners:Object.freeze(owners),sources:Object.freeze(sources)})));
function aiKnowledgeWords(value){return String(value??'').toLowerCase().replace(/\bload[ -]+out\b/g,'loadout').replace(/\bminimalistic\b/g,'minimal').replace(/\bicons\b/g,'icon').replace(/\bcolou?r(s)?\b/g,'color$1').replace(/[^a-z0-9]+/g,' ').trim().split(/\s+/).filter(Boolean)}
function retrieveAiKnowledge(prompt,pages=[],limit=4){
 const query=aiKnowledgeWords(typeof prompt==='string'?prompt.slice(0,4000):'').join(' '),words=new Set(query.split(' ').filter(x=>x.length>2)),ignored=new Set(['make','want','look','like','please','hud','tf2','this','that','with','what','have','use','more','some','need','the','for','and','can']);
 for(const w of ignored)words.delete(w);
 const scope=new Set((Array.isArray(pages)?pages:[]).slice(0,20).map(p=>String(p).toLowerCase()));
 const max=Math.min(8,Math.max(0,Math.floor(Number.isFinite(limit)?limit:4)));
 const themeIntent=/\b(?:pink|rose|pastel|theme|themed|palette|color|colors|recolor|recolour|aesthetic|style|surface)\b/.test(query),iconIntent=/\b(?:icon|glyph|symbols?)\b/.test(query),economyIntent=/\b(?:loadout|equipment|backpack|items|inventory|card|tabs)\b/.test(query)||['loadout','equipment','backpack','items'].some(p=>scope.has(p));
 const rows=aiKnowledgeCards.map((card,index)=>{
  let score=0,matched=false;
  for(const tag of card.tags){
   const t=aiKnowledgeWords(tag).join(' ');if(!t||ignored.has(t))continue;
   if(t.includes(' ')&&(' '+query+' ').includes(' '+t+' ')){score+=8;matched=true;continue}
   if(words.has(t)){score+=4;matched=true}
  }
  for(const w of aiKnowledgeWords(card.title))if(words.has(w)){score++;matched=true}
  const scoped=card.pages.some(p=>scope.has(p.toLowerCase()));
  if(scoped)score+=matched?2:1;
  if(card.id==='minimal-icons-scope'&&!iconIntent)score=0;
  else if(['economic-rose-palette','economy-material-states'].includes(card.id)){if(!economyIntent)score=0;else if(themeIntent)score+=18;}
  else if(economyIntent&&iconIntent&&card.id==='minimal-icons-scope')score+=12;
  return {card,index,score}
 }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score||a.index-b.index);
 return rows.slice(0,max).map(({card})=>({id:card.id,title:card.title,status:card.status,tags:[...card.tags],pages:[...card.pages],guidance:card.guidance,limits:card.limits,owners:[...card.owners],sources:[...card.sources]}))
}
function aiKnowledgeTags(cards){
 return [...new Set((Array.isArray(cards)?cards:[]).slice(0,8).flatMap(c=>Array.isArray(c?.tags)?c.tags.filter(t=>typeof t==='string'&&t.length<=64).slice(0,20):[]))]
}

// Native, original procedural theme materials; descriptors only in local designs.
// No stock pixels, downloaded art, arbitrary markup, audio or executable content.
const themeMaterialLimits=Object.freeze({minSize:2,maxSize:256,maxEntries:256,maxBytes:24*1024*1024});
const themeMaterialIdPattern=/^studio_theme\/theme_[a-f0-9]{16}$/;
const themeMaterialFieldPattern=/^(?:image|subimage|image_(?:default|normal|armed|selected|depressed|disabled)|(?:active|inactive|default|armed|selected)image|imagepath|fg_image|bg_image|teambg_[23](?:_lodef)?)$/i;
const themeIconNames=Object.freeze(['scout','soldier','pyro','demoman','heavyweapons','engineer','medic','sniper','spy','backpack','crafting','armory','trade','paintkits','random']);
function themeMaterialId(value){if(typeof value!=='string')return null;const normalized=value.toLowerCase().replaceAll('\\','/').replace(/^(?:\.\.\/)?vgui\//,'').replace(/\.vmt$/,'');return themeMaterialIdPattern.test(normalized)?normalized:null}
function themeMaterialColor(value){
 if(typeof value!=='string')throw Error('Use an RGBA color.');
 const hex=value.trim().match(/^#([a-f0-9]{6}|[a-f0-9]{8})$/i),parts=hex?hex[1].match(/../g).map(x=>parseInt(x,16)):value.trim().split(/\s+/).map(x=>/^\d{1,3}$/.test(x)?Number(x):NaN);
 if(parts.length===3)parts.push(255);
 if(parts.length!==4||parts.some(x=>!Number.isInteger(x)||x<0||x>255))throw Error('Invalid RGBA color.');
 return parts.join(' ')
}
function themeMaterialDimension(n){if(!Number.isInteger(n)||n<themeMaterialLimits.minSize||n>themeMaterialLimits.maxSize||(n&(n-1)))throw Error('Theme material size must be a power of two, 2–256.');return n}
function themeMaterialDescriptor(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||!['solid','frame','icon','stripe'].includes(input.kind))throw Error('Invalid theme material kind.');
 const fields=input.kind==='solid'?['kind','width','height','fill']:input.kind==='stripe'?['kind','width','height','fill','thickness']:input.kind==='frame'?['kind','width','height','fill','edge','thickness','radius']:['kind','width','height','fill','icon','style'];
 if(Object.keys(input).some(k=>!fields.includes(k)))throw Error('Unsupported theme material setting.');
 const kind=input.kind,width=themeMaterialDimension(input.width??64),height=themeMaterialDimension(input.height??64),fill=themeMaterialColor(input.fill);
 if(kind==='solid')return {kind,width,height,fill};
 if(kind==='stripe'){const thickness=input.thickness??8;if(!Number.isInteger(thickness)||thickness<1||thickness>height)throw Error('Invalid stripe thickness.');return {kind,width,height,fill,thickness}}
 if(kind==='frame'){
  const edge=themeMaterialColor(input.edge),thickness=input.thickness??4,radius=input.radius??0,half=Math.min(width,height)/2;
  if(!Number.isInteger(thickness)||thickness<1||thickness>half||!Number.isInteger(radius)||radius<0||radius>half)throw Error('Invalid theme edge or corner radius.');
  return {kind,width,height,fill,edge,thickness,radius}
 }
 const icon=input.icon,style=input.style??'outline';if(!themeIconNames.includes(icon)||!['outline','filled'].includes(style))throw Error('Invalid original glyph.');return {kind,width,height,fill,icon,style}
}
function themeMaterialHash(input){
 const desc=themeMaterialDescriptor(input),s=JSON.stringify(desc);let a=2166136261,b=3335557771;
 for(let i=0;i<s.length;i++){a=Math.imul(a^s.charCodeAt(i),16777619);b=Math.imul(b^s.charCodeAt(i),2246822519)}
 const part=n=>(n>>>0).toString(16).padStart(8,'0');return 'studio_theme/theme_'+part(a)+part(b)
}
function themeMaterialPathCollision(id){
 const raw=typeof db!=='undefined'&&db?db.customAssets||{}:{},fixed=typeof db!=='undefined'&&db?db.fixed||{}:{},base='materials/vgui/'+id;
 return ['.vmt','.vtf'].some(ext=>Object.hasOwn(raw,base+ext)||Object.hasOwn(fixed,base+ext))
}
function themeMaterialImported(id){
 const raw=typeof db!=='undefined'&&db?db.customAssets||{}:{},fixed=typeof db!=='undefined'&&db?db.fixed||{}:{},base='materials/vgui/'+id;
 return ['.vmt','.vtf'].every(ext=>Object.hasOwn(raw,base+ext)||Object.hasOwn(fixed,base+ext))
}
function registerThemeMaterial(input){
 const desc=themeMaterialDescriptor(input),id=themeMaterialHash(desc),current=S.themeMaterials||{};
 if(themeMaterialPathCollision(id))throw Error('Theme material conflicts with imported native artwork.');
 if(current[id]&&JSON.stringify(themeMaterialDescriptor(current[id]))!==JSON.stringify(desc))throw Error('Theme material ID collision.');
 const next={...current,[id]:desc},bytes=Object.values(next).reduce((n,d)=>n+80+d.width*d.height*4,0);
 if(Object.keys(next).length>themeMaterialLimits.maxEntries||bytes>themeMaterialLimits.maxBytes)throw Error('Use fewer or smaller theme materials (24 MiB native texture limit).');
 S.themeMaterials=next;return id
}
function themeMaterialInfo(value){
 const id=themeMaterialId(value),d=id&&S?.themeMaterials?.[id];if(!d)return null;
 try{const desc=themeMaterialDescriptor(d);return themeMaterialHash(desc)===id?desc:null}catch{return null}
}
function themeMaterialRefs(files){
 const refs=new Set();for(const [f,source] of Object.entries(files||{})){
  if(typeof source!=='string'||!f.toLowerCase().endsWith('.res')||!/studio_theme/i.test(source))continue;
  const walk=b=>{for(const e of b.entries||[])if(e.type==='block')walk(e);else if(e.type==='pair'&&themeMaterialFieldPattern.test(e.key)){const id=themeMaterialId(e.value);if(id)refs.add(id)}};walk(parseKv(source))
 }return refs
}
function checkThemeMaterials(p){
 if(!Object.hasOwn(p,'themeMaterials'))p.themeMaterials={};const map=p.themeMaterials;
 if(!map||typeof map!=='object'||Array.isArray(map)||Object.keys(map).length>themeMaterialLimits.maxEntries)throw Error('Invalid theme materials.');
 const canonical={};let bytes=0;
 for(const [id,d] of Object.entries(map)){
  const desc=themeMaterialDescriptor(d);if(!themeMaterialIdPattern.test(id)||themeMaterialHash(desc)!==id||themeMaterialPathCollision(id))throw Error('Invalid, changed or conflicting theme material.');
  bytes+=80+desc.width*desc.height*4;if(bytes>themeMaterialLimits.maxBytes)throw Error('Theme texture budget exceeded.');
  canonical[id]=desc
 }
 const refs=themeMaterialRefs(p.files);
 for(const id of refs)if(!Object.hasOwn(canonical,id)&&!themeMaterialImported(id))throw Error('Missing native theme material: '+id);
 p.themeMaterials=Object.fromEntries(Object.entries(canonical).filter(([id])=>refs.has(id)))
}
// Original normalized vector glyphs: P polygon, C circle, L stroked line, R rectangle.
// Rasterized into an alpha mask without system fonts or Canvas anti-aliasing variation.
const themeGlyphShapes={
 scout:[['P',[[5,18],[11,14],[14,7],[20,9],[18,16],[28,20],[28,25],[5,25]]],['L',2,27,18,27,1.8]],
 soldier:[['P',[[8,7],[24,7],[28,17],[24,21],[8,21],[4,17]]],['R',10,21,12,5]],
 pyro:[['P',[[16,3],[22,12],[23,7],[28,17],[26,24],[20,29],[12,29],[6,24],[4,18],[9,9],[11,14]]],['P',[[16,17],[20,23],[16,27],[12,23]]]],
 demoman:[['C',14,20,9],['R',12,7,5,5],['L',16,8,22,4,2],['L',22,4,27,6,2]],
 heavyweapons:[['R',5,9,6,18],['P',[[5,9],[8,3],[11,9]]],['R',13,9,6,18],['P',[[13,9],[16,3],[19,9]]],['R',21,9,6,18],['P',[[21,9],[24,3],[27,9]]]],
 engineer:[['P',[[4,5],[11,9],[9,13],[15,19],[24,10],[29,14],[29,19],[12,30],[7,29],[5,25],[15,17],[9,12],[5,13],[2,9]]]],
 medic:[['P',[[12,3],[20,3],[20,12],[29,12],[29,20],[20,20],[20,29],[12,29],[12,20],[3,20],[3,12],[12,12]]]],
 sniper:[['C',16,16,10],['L',16,2,16,9,2],['L',16,23,16,30,2],['L',2,16,9,16,2],['L',23,16,30,16,2],['C',16,16,1.5]],
 spy:[['P',[[3,11],[10,7],[16,10],[22,7],[29,11],[27,20],[21,24],[16,19],[11,24],[5,20]]],['C',10.5,15,2],['C',21.5,15,2]],
 backpack:[['R',6,10,20,18],['P',[[11,10],[11,6],[14,3],[18,3],[21,6],[21,10]]],['L',7,15,25,15,1.6],['R',12,19,8,5]],
 crafting:[['P',[[3,9],[29,9],[26,14],[20,17],[20,22],[25,24],[25,27],[8,27],[8,24],[12,22],[12,17],[7,14]]]],
 armory:[['P',[[3,6],[13,5],[16,8],[19,5],[29,6],[29,26],[20,25],[16,28],[12,25],[3,26]]],['L',16,9,16,26,1.5]],
 trade:[['P',[[3,9],[21,9],[21,5],[29,12],[21,19],[21,15],[3,15]]],['P',[[29,23],[11,23],[11,27],[3,20],[11,13],[11,17],[29,17]]]],
 paintkits:[['P',[[7,7],[26,7],[26,14],[7,14]]],['L',26,10,29,10,2],['L',29,10,29,18,2],['L',29,18,16,18,2],['R',13,18,6,11]],
 random:[['P',[[8,3],[24,3],[28,7],[28,14],[20,21],[20,24],[12,24],[12,18],[20,12],[20,10],[12,10],[12,13],[4,13],[4,7]]],['R',12,27,8,3]]
};
function themeSegmentDistance(x,y,x1,y1,x2,y2){const dx=x2-x1,dy=y2-y1,len=dx*dx+dy*dy,t=len?Math.max(0,Math.min(1,((x-x1)*dx+(y-y1)*dy)/len)):0;return Math.hypot(x-x1-t*dx,y-y1-t*dy)}
function themePolygonHit(x,y,pts,outline){
 let inside=false,best=Infinity;
 for(let i=0,j=pts.length-1;i<pts.length;j=i++){const a=pts[i],b=pts[j];if((a[1]>y)!==(b[1]>y)&&x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])inside=!inside;if(outline)best=Math.min(best,themeSegmentDistance(x,y,...a,...b))}
 return outline?best<=1.05:inside
}
function themeGlyphHit(icon,style,x,y){
 const outline=style==='outline',shapes=themeGlyphShapes[icon];
 if(!shapes)return false;
 return shapes.some(([kind,...a])=>{
  if(kind==='L')return themeSegmentDistance(x,y,...a.slice(0,4))<=a[4];
  if(kind==='C'){const d=Math.hypot(x-a[0],y-a[1]);return icon==='sniper'?(a[2]<3?d<=(outline?a[2]:a[2]+.65):Math.abs(d-a[2])<=(outline?1.05:1.75)):outline?Math.abs(d-a[2])<=1.05:d<=a[2]}
  if(kind==='R'){const [l,t,w,h]=a;if(outline)return themePolygonHit(x,y,[[l,t],[l+w,t],[l+w,t+h],[l,t+h]],true);return x>=l&&x<=l+w&&y>=t&&y<=t+h}
  return themePolygonHit(x,y,a[0],outline)
 })
}
function themeRoundedInside(x,y,w,h,r,inset=0){
 const l=inset,t=inset,rr=Math.max(0,r-inset),right=w-inset,bottom=h-inset;
 if(x<l||x>right||y<t||y>bottom)return false;
 const cx=Math.max(l+rr,Math.min(right-rr,x)),cy=Math.max(t+rr,Math.min(bottom-rr,y));return Math.hypot(x-cx,y-cy)<=rr
}
const themeGlyphMasks=new Map();
function themeGlyphMask(d){
 const key=[d.icon,d.style,d.width,d.height].join('|');if(themeGlyphMasks.has(key))return themeGlyphMasks.get(key);
 const mask=new Uint8Array(d.width*d.height),span=Math.min(d.width,d.height)*.78,left=(d.width-span)/2,top=(d.height-span)/2;
 for(let y=Math.max(0,Math.floor(top));y<Math.min(d.height,Math.ceil(top+span));y++)for(let x=Math.max(0,Math.floor(left));x<Math.min(d.width,Math.ceil(left+span));x++){
  let cover=0;for(const oy of [.25,.75])for(const ox of [.25,.75]){
   const gx=(x+ox-left)*32/span,gy=(y+oy-top)*32/span;if(gx>=0&&gx<=32&&gy>=0&&gy<=32&&themeGlyphHit(d.icon,d.style,gx,gy))cover++;
  }mask[y*d.width+x]=cover
 }
 themeGlyphMasks.set(key,mask);while(themeGlyphMasks.size>40)themeGlyphMasks.delete(themeGlyphMasks.keys().next().value);return mask
}
function themeMaterialPixels(input){
 const d=themeMaterialDescriptor(input),data=new Uint8Array(d.width*d.height*4),fill=d.fill.split(' ').map(Number),edge=d.edge?.split(' ').map(Number),span=Math.min(d.width,d.height)*.78,left=(d.width-span)/2,top=(d.height-span)/2;
 if(d.kind==='solid'){for(let i=0;i<data.length;i+=4)data.set(fill,i);return {width:d.width,height:d.height,data}}
 if(d.kind==='stripe'){const top=(d.height-d.thickness)/2,bottom=top+d.thickness;for(let y=0;y<d.height;y++){const coverage=Math.max(0,Math.min(y+1,bottom)-Math.max(y,top));if(coverage>0)for(let x=0;x<d.width;x++)data.set([fill[0],fill[1],fill[2],Math.round(fill[3]*coverage)],(y*d.width+x)*4)}return {width:d.width,height:d.height,data}}
 if(d.kind==='icon'){const mask=themeGlyphMask(d);for(let i=0;i<mask.length;i++)if(mask[i]){const k=i*4;data[k]=fill[0];data[k+1]=fill[1];data[k+2]=fill[2];data[k+3]=Math.round(fill[3]*mask[i]/4)}return {width:d.width,height:d.height,data}}
 for(let y=0;y<d.height;y++)for(let x=0;x<d.width;x++){
  let a=0,red=0,green=0,blue=0;
  for(const oy of [.25,.75])for(const ox of [.25,.75]){
   let c=null;
   if(d.kind==='frame'){if(themeRoundedInside(x+ox,y+oy,d.width,d.height,d.radius))c=themeRoundedInside(x+ox,y+oy,d.width,d.height,d.radius,d.thickness)?fill:edge}
   else{const gx=(x+ox-left)*32/span,gy=(y+oy-top)*32/span;if(gx>=0&&gx<=32&&gy>=0&&gy<=32&&themeGlyphHit(d.icon,d.style,gx,gy))c=fill}
   if(c){const alpha=c[3];a+=alpha;red+=alpha*c[0];green+=alpha*c[1];blue+=alpha*c[2]}
  }
  if(a){const i=(y*d.width+x)*4;data[i]=Math.round(red/a);data[i+1]=Math.round(green/a);data[i+2]=Math.round(blue/a);data[i+3]=Math.round(a/4)}
 }
 return {width:d.width,height:d.height,data}
}
function themeMaterialCanvas(desc){
 const {width,height,data}=themeMaterialPixels(desc),c=el('canvas');c.width=width;c.height=height;const g=c.getContext('2d'),im=g.createImageData(width,height);im.data.set(data);g.putImageData(im,0,0);return c
}
const themeMaterialCache=new Map();
function themeMaterialImage(value){const id=themeMaterialId(value),desc=id&&themeMaterialInfo(id);if(!desc)return null;if(themeMaterialCache.has(id))return themeMaterialCache.get(id);const c=themeMaterialCanvas(desc);themeMaterialCache.set(id,c);while(themeMaterialCache.size>32)themeMaterialCache.delete(themeMaterialCache.keys().next().value);return c}
function themeMaterialVtf(desc){
 const {width,height,data}=themeMaterialPixels(desc),out=new Uint8Array(80+data.length),v=new DataView(out.buffer);
 for(const [offset,value] of [[0,0x00465456],[4,7],[8,2],[12,80],[20,0x2300],[52,12],[57,0xffffffff]])v.setUint32(offset,value,true);
 for(const [offset,value] of [[16,width],[18,height],[24,1],[26,0],[63,1]])v.setUint16(offset,value,true);
 v.setFloat32(48,1,true);out[56]=1;
 for(let i=0;i<data.length;i+=4)out.set([data[i+2],data[i+1],data[i],data[i+3]],80+i);
 return out
}
function themeMaterialVmt(id){if(!themeMaterialIdPattern.test(id))throw Error('Invalid theme material path.');return '"UnlitGeneric"\n{\n\t"$basetexture" "vgui/'+id+'"\n\t"$translucent" "1"\n\t"$ignorez" "1"\n\t"$vertexcolor" "1"\n\t"$vertexalpha" "1"\n}\n'}
function exportThemeMaterials(files){
 for(const id of themeMaterialRefs(files)){
  const base='materials/vgui/'+id,desc=themeMaterialInfo(id);
  if(!desc){if(themeMaterialImported(id)&&Object.hasOwn(files,base+'.vmt')&&Object.hasOwn(files,base+'.vtf'))continue;throw Error('Missing native theme material: '+id)}
  if(themeMaterialPathCollision(id)||Object.hasOwn(files,base+'.vmt')||Object.hasOwn(files,base+'.vtf'))throw Error('Theme export would overwrite an existing native material.');
  files[base+'.vmt']=themeMaterialVmt(id);files[base+'.vtf']=themeMaterialVtf(desc)
 }
}

// Native loadout-picker icon group: exact 14 ImageButtons, two real resource image keys.
// No replacement of inventory items, live 3D models, joining-class runtime art or team HUD indicators.
const themeLoadoutIconFile=UI+'charinfoloadoutsubpanel.res';
const themeLoadoutClasses=Object.freeze([
 ['scout','Scout','scout'],['soldier','Soldier','soldier'],['pyro','Pyro','pyro'],['demoman','Demoman','demoman'],['heavyweapons','Heavy','heavyweapons'],['engineer','Engineer','engineer'],['medic','Medic','medic'],['sniper','Sniper','sniper'],['spy','Spy','spy']
]);
const themeLoadoutUtilities=Object.freeze([
 ['ShowBackpackButton','Backpack','backpack'],['ShowCraftingButton','Crafting','crafting'],['ShowArmoryButton','Catalog / Armory','armory'],['ShowTradeButton','Trading','trade'],['ShowPaintkitsButton','Paint kits','paintkits']
]);
function themeLoadoutScope(pages){return Array.from(pages&&typeof pages[Symbol.iterator]==='function'&&typeof pages!=='string'?pages:[]).some(p=>String(p).toLowerCase()==='loadout')}
function themeLoadoutIconMembers(defs,kind){
 if(!db?.files?.[themeLoadoutIconFile])return [];
 const root=childBlocks(tree(themeLoadoutIconFile))[0];if(!root)return [];
 const out=[];
 for(const [id,label,icon] of defs){
  const blocks=childBlocks(root).filter(b=>b.name.toLowerCase()===id.toLowerCase());if(blocks.length!==1)continue;
  const b=blocks[0],ctrl=val(b,'ControlName');if(!/^ImageButton$/i.test(ctrl))continue;
  const fields=['activeimage','inactiveimage'].map(field=>{
   const pairs=b.entries.filter(e=>e.type==='pair'&&e.key.toLowerCase()===field);return pairs.length===1&&!pairs[0].condition&&pairs[0].value?pairs[0]:null});
  // A pair of verified fields is required. Never fabricate a missing image state.
  if(fields.some(e=>!e))continue;
  for(let i=0;i<2;i++)out.push({id,label,icon,kind,field:fields[i].key,state:i===0?'active':'inactive',value:fields[i].value,key:themeLoadoutIconFile+'|'+id+'|'+fields[i].key.toLowerCase()})
 }
 return out
}
function themeLoadoutIconDesc(member,style){
 const utility=member.kind==='utility',active=member.state==='active';
 return themeMaterialDescriptor({kind:'icon',width:utility?256:128,height:256,fill:active?'255 255 255 255':'218 218 218 144',icon:member.icon,style})
}
function themeLoadoutIconRead(members){
 if(!members.length)return 'current';let style='';
 for(const member of members){const d=themeMaterialInfo(member.value);if(!d||d.kind!=='icon'||d.icon!==member.icon||JSON.stringify(d)!==JSON.stringify(themeLoadoutIconDesc(member,d.style)))return 'current';if(style&&style!==d.style)return 'current';style=d.style}
 return style||'current'
}
function themeLoadoutIconWrite(defs,kind,choice){
 if(choice==='current')return false;if(!['outline','filled'].includes(choice))throw Error('Unsupported original icon style.');
 const members=themeLoadoutIconMembers(defs,kind);if(members.length!==defs.length*2)throw Error('Native loadout picker image bindings changed. Refresh the editor context.');
 const files=S.files,prior=Object.hasOwn(files,themeLoadoutIconFile)?files[themeLoadoutIconFile]:null,registry=S.themeMaterials;
 try{
  // Register all deterministic assets before writing known exact fields.
  const values=members.map(member=>[member,registerThemeMaterial(themeLoadoutIconDesc(member,choice))]);
  const grouped=new Map();for(const [member,image] of values){if(!grouped.has(member.id))grouped.set(member.id,{});grouped.get(member.id)[member.field]=image}
  for(const [id,props] of grouped){
   const root=childBlocks(tree(themeLoadoutIconFile))[0],b=childBlocks(root).find(n=>n.name.toLowerCase()===id.toLowerCase());if(!b)throw Error('Loadout native icon owner unavailable.');patch(themeLoadoutIconFile,b,props)
  }
  checkThemeMaterials(S);return true
 }catch(e){if(prior===null)delete files[themeLoadoutIconFile];else files[themeLoadoutIconFile]=prior;S.themeMaterials=registry;throw e}
}
function loadoutIconTargets(scopePages){
 if(!themeLoadoutScope(scopePages))return [];
 const groups=[
  {kind:'class',defs:themeLoadoutClasses,label:'Class carousel icons',rank:126},
  {kind:'utility',defs:themeLoadoutUtilities,label:'Loadout utility icons',rank:125}
 ];
 const out=[];
 for(const group of groups){
  const {kind,defs,label,rank}=group,key='theme-icons|loadout|'+kind,members=()=>themeLoadoutIconMembers(defs,kind);
  if(members().length!==defs.length*2)continue;
  const choices=aiEditorTypedChoices(key,[['current','Keep current artwork'],['outline','Minimalist outline'],['filled','Minimalist filled']]);
  out.push({key,label,section:'Loadout picker icons',type:'choice',rank,group:true,role:'icon',mapped:defs.length*2,impact:defs.length+' native buttons / '+defs.length*2+' active and inactive material refs',read:()=>themeLoadoutIconRead(members()),write:v=>themeLoadoutIconWrite(defs,kind,v),choices,
   capture:()=>members().map(m=>({key:m.key,label:m.label+' / '+m.state,value:m.value})),
   samples:(choice='outline')=>members().filter(m=>m.state==='active').slice(0,5).map(m=>themeLoadoutIconDesc(m,['outline','filled'].includes(choice)?choice:'outline'))})
 }
 return out
}

// Semantic color roles for the actual CharacterInfo / Equipment / ItemSelection family.
// All source references are private, deterministic and constrained to known native controls.
const loadoutThemePages=['Loadout','Equipment','Items'];
const loadoutThemeRoleInfo={
 surface:['Page surfaces',[37,23,37,255]],
 chrome:['Header / footer surfaces',[48,27,42,255]],
 cardFill:['Equipment and item card surfaces',[74,41,64,255]],
 cardFrame:['Neutral card and resting tab borders',[210,128,172,255]],
 text:['Primary labels and button text',[249,237,244,255]],
 muted:['Secondary labels and inactive tabs',[216,175,197,255]],
 controls:['Button and search surfaces',[74,41,64,255]],
 tab:['Tab surfaces',[65,36,55,255]],
 accent:['Dividers, selected borders and hover accents',[244,155,201,255]],
 onAccent:['Text on selected and hovered controls',[37,23,37,255]]
};
// Role presets are optional examples, not validation rules for user-defined RGBA.
const loadoutThemePresetRoleKeys=Object.keys(loadoutThemeRoleInfo);
const loadoutThemeMakePalette=colors=>Object.fromEntries(loadoutThemePresetRoleKeys.map((role,i)=>[role,colors[i].concat(255)]));
const loadoutThemePresets={
 rose:{label:'Rose / dark',colors:Object.fromEntries(Object.entries(loadoutThemeRoleInfo).map(([role,info])=>[role,info[1].slice()]))},
 dark:{label:'Dark neutral',colors:loadoutThemeMakePalette([[24,27,32],[33,36,42],[45,50,59],[159,173,191],[244,246,250],[192,201,214],[45,50,59],[40,44,52],[173,193,221],[24,27,32]])},
 neutral:{label:'Warm neutral',colors:loadoutThemeMakePalette([[35,29,25],[45,37,29],[59,47,38],[197,158,116],[253,243,224],[225,202,173],[59,47,38],[50,41,33],[247,190,115],[35,29,25]])},
 light:{label:'Light neutral',colors:loadoutThemeMakePalette([[245,246,248],[232,235,239],[224,228,234],[96,110,130],[29,36,47],[60,72,88],[224,228,234],[235,238,242],[37,75,118],[255,255,255]])}
};
const loadoutThemeContrastNote='Contrast checks cover mapped neutral UI roles only. Game-owned item and rarity labels, team/status colors and custom art remain unchanged; inspect their readability, especially with a light palette.';
const loadoutThemeExampleColor=(role,preset='rose')=>loadoutThemePresets[preset]?.colors[role]?.slice()||null;
const loadoutThemeRgba=v=>Array.isArray(v)&&v.length===4&&v.every(n=>Number.isInteger(n)&&n>=0&&n<=255);
const loadoutThemeColor=v=>loadoutThemeRgba(v)?v.slice():quickPaletteRgba(String(v??''));
const loadoutThemeLiteral=v=>{if(!loadoutThemeRgba(v))throw Error('Use an RGBA color with four integers from 0 to 255.');return v.join(' ')};
const loadoutThemeKnownSolid={
 loadout_header:[55,50,46,255],loadout_bottom_gradient:[50,46,42,255],
 loadout_solid_line:[132,117,107,255],loadout_dotted_line:[132,121,107,255]
};
const loadoutThemeKnownFrame={
 loadout_rect:[[41,38,38,255],[132,117,107,255]],loadout_rect_mouseover:[[61,54,47,255],[132,117,107,255]],
 backpack_rect:[[61,54,47,255],[61,54,47,255]],backpack_rect_mouseover:[[61,54,47,255],[131,119,104,255]],
 backpack_rect_selected:[[200,187,162,255],[200,187,162,255]],
 loadout_round_rect:[[41,38,38,255],[58,53,49,255]],loadout_round_rect_selected:[[41,38,38,255],[132,117,107,255]]
};
function loadoutThemeBlock(f,id,parent=''){
 if(!Object.hasOwn(db.files,f))return null;
 const root=childBlocks(tree(f))[0];if(!root)return null;
 const owner=parent?(root.name.toLowerCase()===parent.toLowerCase()?root:findBlock(root,parent)):root;
 if(!parent&&root.name.toLowerCase()===id.toLowerCase())return root;
 return owner&&childBlocks(owner).find(b=>b.name.toLowerCase()===id.toLowerCase())||null
}
function loadoutThemeVisible(b){
 if(!b||val(b,'visible','1')==='0'||val(b,'alpha','255')==='0')return false;
 return !['xpos','ypos'].some(k=>{const m=val(b,k).match(/[+-]?\d+(?:\.\d+)?$/);return m&&Math.abs(Number(m[0]))>=6000})
}
function loadoutThemeNativeRef(f,b,key,label,{fallback='',allowAdd=false,shared=false}={}){
 if(!b)return null;const path=nativeActionLocator(tree(f),b);if(!path)return null;
 const get=()=>nativeActionLocate(tree(f),path);
 const original=quickPalettePairs(b,key).at(-1);if(!original&&!allowAdd)return null;
 const read=()=>{const n=get();if(!n)throw Error('A native theme target no longer exists. Prepare a new plan.');return loadoutThemeColor(quickPalettePairs(n,key).at(-1)?.value||fallback)};
 if(!loadoutThemeRgba(read()))return null;
 return {key:f+'|'+JSON.stringify(path)+'|'+key.toLowerCase(),label,shared,read,write:color=>{
  const n=get();if(!n)throw Error('A native theme target no longer exists. Prepare a new plan.');
  if(!quickPalettePairs(n,key).length&&!allowAdd)throw Error('A theme field is no longer available.');
  quickPaletteWrite(f,n,key,loadoutThemeLiteral(color))
 }}
}
function loadoutThemeKnownMaterial(value,kind){
 const key=materialKey(String(value||''));if(!key.startsWith('vgui/'))return null;
 // Do not replace art that a locally imported HUD has overwritten under the stock name.
 if(Object.hasOwn(db.customAssets||{},'materials/'+key+'.vtf')||Object.hasOwn(db.customAssets||{},'materials/'+key+'.vmt'))return null;
 const name=key.slice(5);
 if(kind==='solid'&&Object.hasOwn(loadoutThemeKnownSolid,name)){const line=/^loadout_(?:solid|dotted)_line$/.test(name);return {kind:line?'stripe':'solid',width:64,height:64,fill:loadoutThemeLiteral(loadoutThemeKnownSolid[name]),...(line?{thickness:8}:{})}}
 if(kind==='frame'&&Object.hasOwn(loadoutThemeKnownFrame,name)){
  const [fill,edge]=loadoutThemeKnownFrame[name];return {kind:'frame',width:64,height:64,fill:loadoutThemeLiteral(fill),edge:loadoutThemeLiteral(edge),thickness:4,radius:8}
 }
 return null
}
function loadoutThemeMaterialDesc(value,kind){
 const generated=typeof themeMaterialInfo==='function'?themeMaterialInfo(value):null;
 if(generated)return generated.kind===kind||kind==='solid'&&generated.kind==='stripe'?{...generated}:null;
 return loadoutThemeKnownMaterial(value,kind)
}
function loadoutThemeMaterialRef(f,b,label,kind,component,{shared=false}={}){
 if(!b||typeof registerThemeMaterial!=='function')return null;
 const path=nativeActionLocator(tree(f),b);if(!path||!quickPalettePairs(b,'image').length)return null;
 const get=()=>nativeActionLocate(tree(f),path),desc=()=>loadoutThemeMaterialDesc(val(get(),'image'),kind);
 if(!desc())return null;
 return {key:f+'|'+JSON.stringify(path)+'|image|'+component,label,shared,read:()=>loadoutThemeColor(desc()?.[component]),write:rgba=>{
  const node=get(),old=desc();if(!node||!old)throw Error('Original material changed. Prepare a new theme plan.');
  // Migrate the first release's filled divider only when this specific native separator is recolored.
  const line=kind==='solid'&&old.kind==='solid'&&/(?:separator|divider)$/i.test(label);
  const texture=registerThemeMaterial({...old,...(line?{kind:'stripe',thickness:8}:{}),[component]:loadoutThemeLiteral(rgba)});
  quickPaletteWrite(f,node,'image',texture)
 }}
}
function loadoutThemeBorderNode(name){const root=findBlock(tree(SCHEME),'Borders');return childBlocks(root).find(b=>b.name.toLowerCase()===String(name).toLowerCase())||null}
function loadoutThemeLineColors(b){
 const out=[];const visit=n=>{for(const child of childBlocks(n)){const color=quickPalettePairs(child,'color').at(-1);if(color)out.push({node:child,color});visit(child)}};visit(b);return out
}
function loadoutThemeCloneBorder(b,dest){
 const root=findBlock(tree(SCHEME),'Borders'),src=file(SCHEME),token=src.slice(b.start).match(/^(?:"(?:\\.|[^"])*"|[^\s{}[\]]+)/)?.[0];
 if(!root||!token||loadoutThemeBorderNode(dest))throw Error('Cannot create a scoped native tab border.');
 const fragment='"'+dest+'"'+src.slice(b.start+token.length,b.close+1),next=src.slice(0,root.close)+'\n\t\t'+fragment+'\n\t'+src.slice(root.close);
 parseKv(next);S.files[SCHEME]=next
}
function loadoutThemeTabBorderRef(f,b,key,label,component,{shared=false}={}){
 if(!b||!quickPalettePairs(b,key).length)return null;const path=nativeActionLocator(tree(f),b);if(!path)return null;
 const get=()=>nativeActionLocate(tree(f),path),alias=()=>val(get(),key),privateAlias='StudioLoadoutBorder_'+aiEditorHash(f+'|'+JSON.stringify(path)+'|'+key);
 const allowed=()=>/^(?:OutlinedGreyBox|OutlinedDullGreyBox|bh_b_(?:NEW|NESW|N|S))$/i.test(alias())||alias()===privateAlias;
 const border=()=>allowed()?loadoutThemeBorderNode(alias()):null;
 const value=()=>{
  const node=border();if(!node)return null;
  const desc=loadoutThemeMaterialDesc(val(node,'image'),'frame');if(desc)return loadoutThemeColor(desc[component]);
  if(component!=='edge')return null;const colors=loadoutThemeLineColors(node);return colors.length?loadoutThemeColor(colors[0].color.value):null
 };
 if(!loadoutThemeRgba(value()))return null;
 return {key:f+'|'+JSON.stringify(path)+'|'+key.toLowerCase()+'|'+component,label,shared,read:value,write:rgba=>{
  let node=border();if(!node)throw Error('Native tab border changed. Prepare a new plan.');
  if(alias()!==privateAlias){loadoutThemeCloneBorder(node,privateAlias);quickPaletteWrite(f,get(),key,privateAlias);node=border()}
  const desc=loadoutThemeMaterialDesc(val(node,'image'),'frame');
  if(desc){quickPaletteWrite(SCHEME,node,'image',registerThemeMaterial({...desc,[component]:loadoutThemeLiteral(rgba)}));return}
  if(component!=='edge')throw Error('This line border has no native fill.');
  const src=file(SCHEME),edits=loadoutThemeLineColors(node).map(x=>[x.color.start,x.color.end,'"'+loadoutThemeLiteral(rgba)+'"']);
  if(!edits.length)throw Error('No editable native border color.');
  let next=src;for(const [a,z,v] of edits.sort((a,b)=>b[0]-a[0]))next=next.slice(0,a)+v+next.slice(z);
  parseKv(next);S.files[SCHEME]=next
 }}
}
function loadoutThemeMembers(scopePages){
 const scope=new Set(scopePages||[]),pages=[...loadoutThemePages,'Backpack'].filter(p=>scope.has(p)),out=Object.fromEntries(Object.keys(loadoutThemeRoleInfo).map(k=>[k,[]])),seen=new Map();
 if(!pages.length)return out;
 const add=(role,ref)=>{if(!ref||!loadoutThemeRgba(ref.read()))return;if(seen.has(ref.key))return;seen.set(ref.key,role);out[role].push(ref)};
 const prop=(role,f,b,k,label,opts={})=>add(role,loadoutThemeNativeRef(f,b,k,label,opts));
 const material=(role,f,b,label,kind,component,opts)=>add(role,loadoutThemeMaterialRef(f,b,label,kind,component,opts));
 const node=(f,id,parent)=>loadoutThemeBlock(f,id,parent);
 const roots={Loadout:[classPickerFile,'CharInfoLoadoutSubPanel','Loadout'],Equipment:[equipmentFile,'class_loadout_panel','Equipment'],Items:[itemPickerFile,'ItemSelectionPanel','Item picker'],Backpack:[UI+'econ/backpackpanel.res','backpack_panel','Backpack']};
 for(const page of pages){const [f,id,label]=roots[page],b=node(f,id);if(!b)continue;
  for(const [key,name] of [['bgcolor_override','surface'],['infocus_bgcolor_override','focused surface'],['outoffocus_bgcolor_override','unfocused surface']])prop('surface',f,b,key,label+' '+name)
 }
 const frame=node(characterFile,'character_info');if(loadoutThemeVisible(frame)&&val(frame,'settitlebarvisible','1')!=='0'){
  prop('chrome',characterFile,frame,'titlebarbgcolor_override','Character title surface',{shared:true});
  prop('text',characterFile,frame,'titlebarfgcolor_override','Character title text',{shared:true})
 }
 for(const [id,label,role,parent] of [['BackgroundHeader','Header strip','chrome',''],['BackgroundFooter','Footer strip','chrome',''],['FooterLine','Footer separator','accent',''],['HeaderLine','Tab divider','accent','Sheet'],['bh_BackgroundHeader','Imported header surface','chrome',''],['bh_BackgroundFooter','Imported footer surface','chrome','']]){
  const b=node(characterFile,id,parent);if(!loadoutThemeVisible(b))continue;
  if(val(b,'image'))material(role,characterFile,b,label,'solid','fill',{shared:true});
  else if(val(b,'fillcolor'))prop(role,characterFile,b,'fillcolor',label,{shared:true});
  if(val(b,'border'))add('accent',loadoutThemeTabBorderRef(characterFile,b,'border',label+' edge','edge',{shared:true}))
 }
 const tab=node(characterFile,'tabskv','Sheet');if(tab){
  prop('accent',characterFile,tab,'selectedcolor','Selected tab text',{shared:true});prop('muted',characterFile,tab,'unselectedcolor','Inactive tab text',{shared:true});
  if(val(tab,'paintbackground','1')!=='0')prop('tab',characterFile,tab,'defaultBgColor_override','Tab surface',{shared:true});
  for(const [key,label,edgeRole] of [['activeborder_override','Selected tab border','accent'],['normalborder_override','Resting tab border','cardFrame']]){
   add(edgeRole,loadoutThemeTabBorderRef(characterFile,tab,key,label,'edge',{shared:true}));
   add('tab',loadoutThemeTabBorderRef(characterFile,tab,key,label+' fill','fill',{shared:true}))
  }
 }
 const dash=node(DASH,'BGPanel','TopBar');if(loadoutThemeVisible(dash)&&val(dash,'paintbackground','1')!=='0'){
  prop('chrome',DASH,dash,'bgcolor_override','Shared dashboard background',{shared:true});
  // Known dashboard border aliases shared in the scheme; local clone only for this actual dashboard panel.
  add('accent',loadoutThemeTabBorderRef(DASH,dash,'border','Shared dashboard separator','edge',{shared:true}))
 }
 for(const page of pages.filter(p=>p!=='Loadout')){
  const [f,id,label]=roots[page],root=node(f,id);if(!root)continue;
  for(const [k,n] of [['TopLine','top divider'],['BottomLine','bottom divider']]){const b=node(f,k);if(loadoutThemeVisible(b))material('accent',f,b,label+' '+n,'solid','fill')}
  const base=childBlocks(root).find(b=>b.name.toLowerCase()==='modelpanels_kv'),selection=childBlocks(root).find(b=>b.name.toLowerCase()==='modelpanels_selection_kv');
  for(const [b,n] of [[base,'shared cards'],[selection,'selection template']])if(b){
   prop('cardFill',f,b,'bgcolor_override',label+' '+n+' fill');prop('muted',f,b,'noitem_textcolor',label+' '+n+' empty-slot text')
  }
 }
 // These exact neutral border names are selected at runtime. Never touch rarity/quality-specific variants.
 const borderNames=[];
 if(scope.has('Equipment'))borderNames.push(['EconItemBorder','Equipment normal item','cardFill','cardFrame'],['LoadoutItemMouseOverBorder','Equipment hover item','cardFill','cardFrame']);
 if(scope.has('Items')||scope.has('Backpack'))borderNames.push(['BackpackItemBorder','Shared neutral item','cardFill','cardFrame'],['BackpackItemMouseOverBorder','Shared neutral hover item','cardFill','cardFrame'],['BackpackItemSelectedBorder','Shared selected item','controls','accent']);
 for(const [id,label,fillRole,edgeRole] of borderNames){const b=loadoutThemeBorderNode(id);if(b){material(fillRole,SCHEME,b,label+' fill','frame','fill',{shared:true});material(edgeRole,SCHEME,b,label+' border','frame','edge',{shared:true})}}
 const text=(role,f,id,label,parent='')=>{
  const b=node(f,id,parent);if(!loadoutThemeVisible(b)||!/label/i.test(val(b,'ControlName')))return;
  const key=quickPalettePairs(b,'fgcolor_override').length?'fgcolor_override':'fgcolor';
  prop(role,f,b,key,label,{allowAdd:true,fallback:'TanLight'})
 };
 if(scope.has('Loadout')){
  for(const [id,label,role] of [['ClassLabel','Class title','text'],['ItemsLabel','Items heading','text'],['SelectLabel','Class prompt','muted'],['ShowBackpackLabel','Backpack caption','text'],['ShowCraftingLabel','Crafting caption','text'],['ShowArmoryLabel','Armory caption','text'],['ShowTradeLabel','Trading caption','text'],['ShowPaintkitsLabel','War Paint caption','text']])text(role,classPickerFile,id,label)
 }
 if(scope.has('Equipment'))text('text',equipmentFile,'ClassLabel','Equipment class title');
 if(scope.has('Items')){
  for(const [id,label,role] of [['ClassLabel','Item picker class title','text'],['ItemSlotLabel','Item slot title','text'],['NameFilterLabel','Search label','muted'],['CurPageLabel','Page number','text']])text(role,itemPickerFile,id,label);
  const search=node(itemPickerFile,'NameFilterTextEntry');if(loadoutThemeVisible(search)){
   prop('controls',itemPickerFile,search,'bgcolor_override','Search field surface');prop('text',itemPickerFile,search,'fgcolor_override','Search field text')
  }
 }
 if(scope.has('Backpack')){
  const f=UI+'econ/backpackpanel.res',root=node(f,'backpack_panel');text('text',f,'ClassLabel','Backpack title');text('muted',f,'NameFilterLabel','Backpack search label');
  const search=node(f,'NameFilterTextEntry');if(loadoutThemeVisible(search)){prop('controls',f,search,'bgcolor_override','Backpack search surface');prop('text',f,search,'fgcolor_override','Backpack search text')}
  const pager=findBlock(root,'pagebuttons_kv'),button=findBlock(pager,'Button'),bg=loadoutThemeColor(val(button,'bgcolor_override'));if(button&&bg?.[3]>0)prop('controls',f,button,'bgcolor_override','Backpack page button surface');
 }
 function button(f,b,label,{runtime=false,shared=false}={}){
  if(!b||!runtime&&!loadoutThemeVisible(b))return;
  if(!runtime&&!/^(?:CExButton|Button|CExImageButton|CIconButton)$/i.test(val(b,'ControlName')))return;
  const options={allowAdd:true,shared},paint=val(b,'paintbackground','1')!=='0',caption=runtime||!!val(b,'labelText');
  const fg=caption?'defaultFgColor_override':quickPalettePairs(b,'image_drawcolor').length?'image_drawcolor':'';
  if(fg)prop('text',f,b,fg,label+' resting text / icon',{...options,fallback:'Button.TextColor'});
  const fill=loadoutThemeColor(val(b,'defaultBgColor_override','Button.BgColor')),shaded=paint&&fill&&fill[3]>0;
  if(val(b,'paintborder','1')!=='0'){add('cardFrame',loadoutThemeTabBorderRef(f,b,'border_default',label+' resting border','edge',{shared}));add('accent',loadoutThemeTabBorderRef(f,b,'border_armed',label+' hover border','edge',{shared}))}
  if(shaded)prop('controls',f,b,'defaultBgColor_override',label+' resting fill',{...options,fallback:'Button.BgColor'});
  for(const [state,prefix] of [['hover','armed'],['pressed','depressed']]){
   const bg=prefix+'BgColor_override',fg=prefix+'FgColor_override',current=loadoutThemeColor(val(b,bg,state==='hover'?'Button.ArmedBgColor':'Button.DepressedBgColor')),filled=paint&&current&&current[3]>0;
   if(filled)prop('accent',f,b,bg,label+' '+state+' fill',{...options,fallback:state==='hover'?'Button.ArmedBgColor':'Button.DepressedBgColor'});
   if(caption)prop(filled?'onAccent':'accent',f,b,fg,label+' '+state+' text',{...options,fallback:state==='hover'?'Button.ArmedTextColor':'Button.DepressedTextColor'});
  }
 }
 button(characterFile,node(characterFile,'BackButton'),'Back button',{shared:true});button(characterFile,node(characterFile,'bh_Back'),'Imported Back button',{shared:true});
 if(scope.has('Items'))for(const [id,label] of [['ShowBackpack','Show backpack'],['ShowSelection','Show selection'],['CancelButton','Cancel item selection'],['PrevPageButton','Previous item page'],['NextPageButton','Next item page'],['bh_PrevArrow','Previous item arrow'],['bh_NextArrow','Next item arrow']])button(itemPickerFile,node(itemPickerFile,id),label);
 if(scope.has('Equipment')){
  for(const [id,label] of [['CharacterLoadoutButton','Character toggle'],['TauntLoadoutButton','Taunt toggle']]){
   const b=node(equipmentFile,id);if(loadoutThemeVisible(b)){
    prop('text',equipmentFile,b,'image_drawcolor',label+' resting icon');prop('accent',equipmentFile,b,'image_armedcolor',label+' hover icon')
   }
  }
  if(Object.hasOwn(db.files,presetFile)){
   const shared=node(presetFile,'presetbutton_kv','loadout_preset_panel'),root=node(presetFile,'loadout_preset_panel');
   if(shared)button(presetFile,shared,'Preset buttons',{runtime:true});
   else for(const b of childBlocks(root).filter(x=>/^LoadPresetButton[0-3]$/i.test(x.name)))button(presetFile,b,'Preset '+('ABCD'[Number(b.name.at(-1))]||''),{runtime:true});
   // The client actively sets loaded preset state colors by these exact dedicated scheme keys.
   const settings=findBlock(tree(SCHEME),'BaseSettings');
   for(const [suffix,role,label] of [['DefaultColorBg','accent','Selected preset surface'],['ArmedColorBg','accent','Selected preset hover surface'],['DepressedColorBg','accent','Selected preset pressed surface'],['DefaultColorFg','onAccent','Selected preset text'],['ArmedColorFg','onAccent','Selected preset hover text'],['DepressedColorFg','onAccent','Selected preset pressed text']])
    prop(role,SCHEME,settings,'Econ.Button.Preset'+suffix,label,{shared:true})
  }
 }
 // The dashboard Back/Find switch is shared. Only its neutral resting tint is thematic;
 // native green/red action and quit/disconnect semantics stay unchanged.
 for(const [id,label] of [['FindAGameButton','Shared navigation icon'],['ToggleChatButton','Shared party chat icon']]){
  const b=node(DASH,id,'TopBar');if(loadoutThemeVisible(b))prop('text',DASH,b,'image_drawcolor',label,{shared:true})
 }
 return out
}
function loadoutThemeTargets(scopePages){
 const members=loadoutThemeMembers(scopePages),targets=[];
 for(const [role,refs] of Object.entries(members)){
  if(!refs.length)continue;const [label]=loadoutThemeRoleInfo[role],capture=()=>refs.map(ref=>({key:ref.key,label:ref.label,value:ref.read()}));
  targets.push({key:'loadout-theme|'+role,label:label+' ('+refs.length+' mapped controls)',section:'Loadout theme',type:'color',rank:180,group:true,role,mapped:refs.length,impact:(refs.some(r=>r.shared)?'Includes actual shared native inventory, preset or dashboard definitions; their other uses also change. ':'Only mapped native character-info family controls change. ')+loadoutThemeContrastNote,read:()=>refs[0].read(),write:rgba=>{loadoutThemeLiteral(rgba);for(const ref of refs)ref.write(rgba)},capture})
 }
 return targets
}
function loadoutThemeContrastRatio(fg,bg,under=[37,23,37,255]){
 const composite=(a,b)=>{const t=a[3]/255;return a.slice(0,3).map((n,i)=>n*t+b[i]*(1-t)).concat(255)};
 const back=composite(bg,under),front=composite(fg,back),lum=c=>c.slice(0,3).map(n=>n/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0),a=lum(front),b=lum(back);
 return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)
}
function loadoutThemeContrast(scopePages=loadoutThemePages){
 const targets=loadoutThemeTargets(scopePages),by=Object.fromEntries(targets.map(t=>[t.role,t.capture().map(x=>x.value).filter(loadoutThemeRgba)])),checks=[['text','surface',4.5,'Primary text / page surface'],['muted','surface',4.5,'Secondary text / page surface'],['text','controls',4.5,'Button and search text'],['text','cardFill',4.5,'Card-label contrast'],['cardFrame','cardFill',3,'Card border / fill'],['accent','surface',3,'Accent / page surface'],['accent','tab',4.5,'Selected tab text'],['muted','tab',4.5,'Inactive tab text'],['onAccent','accent',4.5,'Selected and hover text']];
 const ratios=[];for(const [fg,bg,min,label] of checks){if(!by[fg]?.length||!by[bg]?.length)continue;const ratio=Math.min(...by[fg].flatMap(a=>by[bg].map(b=>loadoutThemeContrastRatio(a,b,by.surface?.[0]))));ratios.push({label,ratio:Math.round(ratio*100)/100,minimum:min,pass:ratio>=min})}
 return ratios
}

function loadoutThemeCoverage(scopePages=loadoutThemePages){const roles=new Set(loadoutThemeTargets(scopePages).map(t=>t.role)),mapped=[],missing=[];for(const [role,[label]] of Object.entries(loadoutThemeRoleInfo))(roles.has(role)?mapped:missing).push(label);return {mapped,missing}}

// AI bridge: declarative local editor operations only. No provider, network, shell, commands or raw resource writes.
const aiEditorSchema='tf2hud-plan-v1',aiEditorCatalogs=new WeakMap(),aiEditorPreviews=new WeakMap(),aiEditorLimit=80,aiEditorOperationLimit=64;
function aiEditorHash(value){
 const t=String(value);let a=2166136261,b=3335557771;
 for(let i=0;i<t.length;i++){a=Math.imul(a^t.charCodeAt(i),16777619);b=Math.imul(b^t.charCodeAt(i),2246822519)}
 return (a>>>0).toString(16).padStart(8,'0')+(b>>>0).toString(16).padStart(8,'0')
}
function aiEditorStateRevision(){return aiEditorHash(String(globalThis.__studioAssetPack?.profileKey||'stock')+'\n'+JSON.stringify(S))}
const aiEditorId=(prefix,key)=>prefix+'_'+aiEditorHash(key);
const aiEditorEqual=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function aiEditorPlain(o){return !!o&&Object.prototype.toString.call(o)==='[object Object]'&&!Array.isArray(o)}
function aiEditorExact(o,keys){return aiEditorPlain(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k))}
function aiEditorColor(v){const c=quickPaletteRgba(v);return c?.length===4&&c.every(n=>Number.isInteger(n)&&n>=0&&n<=255)?c:null}
function aiEditorLabel(value,fallback='Native control'){
 const s=String(value||'').replace(/[\x00-\x1f\x7f]/g,' ').replace(/[\\/]/g,' ').trim().slice(0,90);
 return s||fallback
}
function aiEditorTypedChoices(namespace,values){
 const map=new Map();
 for(const [value,label] of values){const id=aiEditorId('c',namespace+'|'+value);if(!map.has(id))map.set(id,{value,label:aiEditorLabel(label)})}
 return map
}
function aiEditorFontChoices(current,limit=24){
 const names=[...new Set([current,...fonts().filter(n=>quickPaletteFontOwner(n,'tall')).slice(0,limit)])].filter(n=>typeof n==='string'&&n&&quickPaletteFontOwner(n,'tall'));
 return aiEditorTypedChoices('font',names.map((n,i)=>[n,/^(?:HudFont|Default|Scoreboard|ItemFont|MenuFont|ChatFont|TF2Build|TF2Secondary|TF2Professor|TF2)/i.test(n)?n:'Local font alias '+(i+1)]))
}
function aiEditorNativeField(f,b,key){
 const p=nativeActionLocator(tree(f),b),entries=b?.entries.filter(e=>e.type==='pair'&&e.key.toLowerCase()===key.toLowerCase());
 if(!p||!entries||entries.length!==1||entries[0].condition||!nativeActionPairs(b,key).length)return null;
 const path=p,field=entries[0].key;
 const row=()=>{const node=nativeActionLocate(tree(f),path);const all=node?.entries.filter(e=>e.type==='pair'&&e.key.toLowerCase()===field.toLowerCase());if(!node||all?.length!==1||all[0].condition)throw Error('Native target changed. Build a fresh AI context.');return nativeActionRow(f,node,field,'editor','Native field')};
 return {id:f+'|'+JSON.stringify(path)+'|'+field.toLowerCase(),read:()=>row().value,write:v=>setNativeActionValue(row(),String(v))}
}
const aiEditorColorFields=new Set(['fgcolor','fgcolor_override','bgcolor','bgcolor_override','drawcolor','fillcolor','defaultfgcolor_override','defaultbgcolor_override','armedfgcolor_override','armedbgcolor_override','depressedfgcolor_override','depressedbgcolor_override','titlebarfgcolor_override','titlebarbgcolor_override','selectedcolor','unselectedcolor','infocus_bgcolor_override','outoffocus_bgcolor_override','noitem_textcolor','textcolor','image_drawcolor','localplayercolor','iconcolor','basebackgroundcolor','localbackgroundcolor','positivecolor','negativecolor']);
function aiEditorGeometryField(field,raw){
 if(!/^(?:xpos|ypos|wide|tall)$/.test(field))return null;
 const m=String(raw).match(/^([crf]?)(-?\d{1,4})$/);if(!m)return null;
 const prefix=m[1],n=Number(m[2]),size=field==='wide'||field==='tall';
 if(!Number.isInteger(n)||Math.abs(n)>2048||size&&(prefix||n<1||n>1920))return null;
 const min=size?Math.max(1,n-120):Math.max(-2048,n-120),max=size?Math.min(1920,n+120):Math.min(2048,n+120);
 return {prefix,n,min,max}
}
function aiEditorNativeMovable(l,page,key){
 if(!l||previewGeometryLayer(l)||['card','classButton','presetButton','presets','stat','frame','statistics','cross','damage','target','timer','teams','flag','meter','meterBg','healthBg','ammoBg','classBg','speedometer','model','items','slots','slotStyle','itemStyle','classes','promptPosition','tabStyle','sheet','background','modeRoot','modeRuntime'].includes(l[3]))return false;
 if(scorePinnedLayer(l)||characterPinnedLayer(l)||contextPageFixed(l,page)||page==='Gameplay'&&gameplayPinnedLayer(l))return false;
 if(page==='Menu'&&globalThis.__studioAssetPack){try{if((key==='xpos'||key==='ypos')&&!nativeMenuMoveAxes(l).includes(key))return false}catch{return false}}
 if(l[5]&&Array.isArray(l[5])&&!l[5].includes(key))return false;
 return true
}
function aiEditorMediaChoices(){
 const out=[];
 let n=0;for(const id of Object.keys(S.visualUploads||{}).sort())if(/^studio_visual\/[a-z0-9_-]+$/i.test(id))out.push([id,'Local artwork '+(++n)]);
 for(const id of Object.keys(S.stockUploads||{}).sort())if(/^studio_controls\/[a-z0-9_-]+$/i.test(id))out.push([id,'Local artwork '+(++n)]);
 n=0;for(const id of Object.keys(S.animatedTextures||{}).sort())if(/^studio_animated\/anim_[a-f0-9]{16}$/.test(id))out.push([id,'Local animation '+(++n)]);
 return out.slice(0,12)
}
function aiEditorPageScope(prompt,pages,tags=[],locked=false,allPages=false){
 const known=['Gameplay','Menu','Pause',...Object.keys(stockPages).filter(p=>Array.isArray(stockPages[p])&&stockPages[p].length)],supplied=[...new Set((Array.isArray(pages)?pages:[]).map(p=>known.find(k=>k.toLowerCase()===String(p).toLowerCase())).filter(Boolean))],active=supplied[0]||'Gameplay';
 const intent=String(prompt||'').toLowerCase(),iconIntent=/\b(?:icons?|sprites?|glyphs?|minimalistic|minimalist)\b/.test(intent)&&/\b(?:icons?|sprites?|glyphs?|artwork)\b/.test(intent);
 const family=['Loadout','Equipment','Items'].filter(p=>known.includes(p)),familyPhrase=/\b(?:loadout|class equipment|item picker|equipment)\b/.test(intent);
 const colorWord=/\b(?:pink|purple|rose|blue|red|green|yellow|orange|cyan|teal|violet|black|white|grey|gray|neutral|dark(?:er)?|light(?:er)?|beige|gold|monochrome|pastel|colou?r(?:ful)?)\b/.test(intent),themeWord=/\b(?:theme[ds]?|colou?r scheme|palette|aesthetic|recolou?r)\b/.test(intent);
 const theme=(themeWord||colorWord&&(familyPhrase||allPages||/\bhud\b|\bmenu\b|\bscoreboard\b|\bbackpack\b/.test(intent)))&&(!iconIntent||themeWord&&/\b(?:loadout|hud|equipment|screen)\b/.test(intent));
 const joining=/\b(?:joining|join(?:ing)? (?:the |a )?(?:game|server))\b.*\bclass\b|\bclass (?:picker|selection)\b.*\bjoin(?:ing)?\b/.test(intent);
 const chosen=new Set(),extras=supplied.slice(1);let label='',note='';
 const add=(...ps)=>ps.forEach(p=>{if(known.includes(p))chosen.add(p)});
 if(allPages){add(...known);label='All supported pages ('+chosen.size+')';note='Every supported scene is eligible, but only relevant, listed native targets can be changed. Unsupported game-owned controls remain unchanged.'}
 else if(locked){add(...supplied);label='Chosen screens'}
 else{
  if(joining)add('ClassPicker');
  else if(theme&&familyPhrase){add(...family);label='Loadout family';note='Class carousel and utility tiles, class equipment, and item picker. Shared native tabs and economy styles can affect other screens; team and rarity colors stay intact.'}
  else if(/\bitem picker\b|\bitem selection\b/.test(intent))add('Items');
  else if(/\bclass equipment\b|\bequipment\b|\bweapon cards?\b/.test(intent))add('Equipment');
  else if(/\bloadout picker\b|\bloadout menu\b|\bloadout\b/.test(intent)){
   const current=iconIntent&&family.includes(active)?active:'Loadout';add(current);
   if(iconIntent)note=current==='Loadout'?'Interpreting loadout picker as the class carousel and shortcut tiles. Choose another explicit screen if intended.':'Using the active '+(pageNames[current]||current)+' screen. Live item icons are game-owned; choose Loadout for class/shortcut artwork.'
  }else if(/\bclass (?:picker|selection)\b/.test(intent)){add(active==='ClassPicker'?'ClassPicker':'Loadout');note='Class selection is interpreted using the active screen; choose Joining Class Picker explicitly if needed.'}
  if(/\bbackpack\b|\binventory\b/.test(intent))add('Backpack');
  if(/\bhealth\b|\bammo\b|\buber\b|\bcrosshair\b|\bcombat\b|\bkill ?feed\b|\bgameplay\b|\bchat\b/.test(intent)&&!familyPhrase)add('Gameplay');
  if(/\bscoreboard\b/.test(intent)||/\bstatistics\b/.test(intent)&&!familyPhrase)add('Scoreboard');
  if(/\bmenu\b|\bwallpaper\b/.test(intent)&&!familyPhrase&&!/\bpause menu\b/.test(intent))add('Menu');
  if(/\bpause menu\b/.test(intent))add('Pause');
  for(const p of known)if(p.length>3&&!family.includes(p)&&!['Menu','Pause','Gameplay','Scoreboard','Backpack','ClassPicker'].includes(p)&&intent.includes(p.toLowerCase()))add(p);
  if(!chosen.size&&theme&&!iconIntent&&!/\bmenu\b|\bscoreboard\b|\bbackpack\b/.test(intent)){add('Gameplay','Menu','Scoreboard');if(/\b(?:whole|entire|all)\s+(?:the\s+)?hud\b|\bevery screen\b/.test(intent))add('Pause',...family)}
  if(!chosen.size)add(active);
  add(...extras)
 }
 if(!chosen.size)add(active);
 const names={Loadout:'Loadout (classes & utility icons)',Equipment:'Class Equipment',Items:'Item Picker',ClassPicker:'Joining Class Picker'};
 if(!label)label=[...chosen].map(p=>names[p]||pageNames[p]||p).join(', ');
 if(!note&&iconIntent&&[...chosen].every(p=>['Equipment','Items','Backpack'].includes(p)))note='Live inventory and 3D item icons are game-owned. Choose Loadout for editable class and utility artwork.';
 if(iconIntent&&chosen.has('ClassPicker')&&!chosen.has('Loadout'))note='Joining Class Picker artwork is runtime-owned or unmapped in this editor. No generated icon target is offered; choose Loadout for editable class and utility artwork.';
 return {pages:chosen,intent,theme,iconIntent,label,note,allPages:allPages===true}
}
function buildAiEditorCatalog({prompt='',pages=[],tags=[],limit=aiEditorLimit,scopeLock=false,allPages=false}={}){
 if(!db)throw Error('Choose a local HUD first.');
 if(typeof prompt!=='string'||prompt.length>4000)throw Error('Use an AI brief up to 4000 characters.');
 if(typeof allPages!=='boolean'||!Array.isArray(pages)||pages.length>(allPages?40:24)||!Array.isArray(tags)||tags.length>32)throw Error('Invalid editor context.');
 if(!Number.isInteger(limit)||limit<1||limit>aiEditorLimit)throw Error('Use at most 80 AI targets.');
 const scope=aiEditorPageScope(prompt,pages,tags,scopeLock,allPages),intent=scope.intent,all=[],seen=new Set();
 const explicitFocus=allPages&&!/\b(?:all|every)\s+(?:the\s+)?(?:pages?|screens?)\b|\b(?:whole|entire)\s+(?:the\s+)?hud\b/.test(intent)&&/\b(?:loadout|equipment|item picker|class picker|class selection|backpack|inventory|joining|menu|scoreboard|gameplay|health|ammo|uber|crosshair|chat|kill ?feed)\b/.test(intent),focus=explicitFocus?aiEditorPageScope(prompt,pages.slice(0,1),tags,false,false):scope,groupScope=focus.pages;
 if(explicitFocus)scope.note=[scope.note,'Request focus: '+focus.label+'.',focus.note].filter(Boolean).join(' ');
 const explicitIntent=String(prompt).toLowerCase(),wantsGeometry=/mov(e|ing)|position|layout|align|spacing|size|resize|geometry|center|centre|compact/.test(explicitIntent),wantsFont=/font|typograph|text size|readab|larger text|smaller text/.test(explicitIntent),wantsHide=/hide|remove|clean|minimal|strip|simplif/.test(explicitIntent),wantsArt=/artwork|wallpaper|texture|material|image|animation|gif|video|photo/.test(explicitIntent),wantsReticle=/reticle|crosshair|hitmarker/.test(explicitIntent);
 function add({key,label,section,type,read,write,choices,min,max,rank=0,group=false,role,mapped,impact,capture,samples}){
  if(seen.has(key))return;let value;try{value=read()}catch{return}
  if(value===undefined||value===null)return;
  const id=aiEditorId('t',key);let output={id,label:aiEditorLabel(label),section:aiEditorLabel(section),type,value};
  if(type==='choice'){
   if(!choices?.size)return;const selected=[...choices].find(([,v])=>v.value===value);if(!selected)return;
   output.value=selected[0];output.choices=[...choices].map(([id,v])=>({id,label:v.label}))
  }else if(type==='number'){if(!Number.isInteger(value)||!Number.isInteger(min)||!Number.isInteger(max)||value<min||value>max)return;output.min=min;output.max=max}
  else if(type==='boolean'&&typeof value!=='boolean'||type==='color'&&(!Array.isArray(value)||value.length!==4||!value.every(v=>Number.isInteger(v)&&v>=0&&v<=255)))return;
  if(group){if(typeof capture!=='function'||!Number.isInteger(mapped)||mapped<1)return;output.role=aiEditorLabel(role||label);output.mapped=mapped;if(impact)output.impact=aiEditorLabel(impact)}
  seen.add(key);all.push({key,output,read,write,choices,rank,group,capture,samples});
 }
 const familyPages=new Set(['Loadout','Equipment','Items','Backpack']),themeRoles=scope.theme&&[...groupScope].some(p=>familyPages.has(p))?loadoutThemeTargets(groupScope):[],iconRoles=scope.iconIntent?loadoutIconTargets(groupScope):[];
 const rolePages=new Set(themeRoles.length?[...groupScope].filter(p=>familyPages.has(p)):[]),iconOnly=scope.iconIntent&&!scope.theme&&!wantsGeometry&&!wantsFont;
 if(scope.theme&&[...groupScope].some(p=>familyPages.has(p))){if(allPages)scope.note=[scope.note,'Semantic palette bundles apply to the Loadout family; other pages have only individually mapped native settings.'].filter(Boolean).join(' ');const coverage=loadoutThemeCoverage(groupScope);scope.note=[scope.note,coverage.mapped.length+' of '+(coverage.mapped.length+coverage.missing.length)+' theme roles mapped.'+(coverage.missing.length?' Unavailable on this source/scope: '+coverage.missing.join(', ')+'.':''),loadoutThemeContrastNote].filter(Boolean).join(' ')}
 if(scope.iconIntent&&groupScope.has('Loadout'))scope.note=[scope.note,iconRoles.length+' of 2 native class/utility icon groups mapped. Existing item models, team/status art and unsupported joining-class runtime art are unchanged.'].filter(Boolean).join(' ');
 for(const t of [...themeRoles,...iconRoles])add(t);
 const paletteRows=iconOnly?[]:quickPaletteRows();
 for(const r of paletteRows){
  const inv=r.section==='Item quality / rarity';if(inv&&!/rarity|quality|inventory|backpack/.test(intent))continue;
  if(!inv&&!scope.pages.has('Gameplay'))continue;
  add({key:'palette|'+r.id,label:r.label,section:inv?'Inventory colors':r.section,type:'color',rank:inv?34:95,read:()=>aiEditorColor(quickPaletteRows().find(x=>x.id===r.id)?.value),write:v=>setQuickPaletteColor(r.id,v)})
 }
 if(wantsFont&&!iconOnly&&scope.pages.has('Gameplay'))for(const r of quickPaletteFonts()){
  const current=r.targets[0].value,choices=aiEditorFontChoices(current);
  add({key:'palette-font|'+r.id,label:r.label+' font',section:r.section,type:'choice',rank:86,choices,read:()=>quickPaletteFonts().find(x=>x.id===r.id)?.targets[0]?.value,write:v=>setQuickPaletteFont(r.id,v)})
 }
 function nativeFields(page,l,b,f,keys,label,geometry=false){
  const baseRank=(page==='Menu'||page==='Pause'?66:page==='Scoreboard'?63:page==='Gameplay'?53:47)+(explicitFocus&&groupScope.has(page)?20:0);
  for(const key of [...new Set(keys)]){
   const low=key.toLowerCase(),color=aiEditorColorFields.has(low),font=wantsFont&&/^(?:font|textfont|title_font|font_minmode|tffont|delta_item_font|delta_item_font_big)$/i.test(key),geom=wantsGeometry&&geometry&&/^(?:xpos|ypos|wide|tall)$/.test(low);if(!color&&!font&&!geom)continue;
   const native=aiEditorNativeField(f,b,key);if(!native)continue;
   if(aiEditorColorFields.has(low)&&!rolePages.has(page)&&!/(?:team|red|blu|rarity|quality|critical|warning)/i.test(label)){
    add({key:'native|'+native.id,label:label+' '+aiEditorLabel(key),section:page,type:'color',rank:baseRank+(scope.theme?13:0)+(/background|header|button|text|main/i.test(label)?6:0),read:()=>aiEditorColor(native.read()),write:v=>native.write(v.join(' '))})
   }else if(wantsFont&&/^(?:font|textfont|title_font|font_minmode|tffont|delta_item_font|delta_item_font_big)$/i.test(key)){
    const current=native.read(),choices=aiEditorFontChoices(current,20);
    add({key:'native|'+native.id,label:label+' font',section:page,type:'choice',rank:baseRank+10,choices,read:native.read,write:native.write})
   }else if(wantsGeometry&&geometry&&aiEditorNativeMovable(l,page,low)){
    const g=aiEditorGeometryField(low,native.read());if(!g)continue;
    add({key:'native|'+native.id,label:label+' '+({xpos:'X',ypos:'Y',wide:'width',tall:'height'}[low])+(g.prefix?' ('+g.prefix+' anchor offset)':''),section:page,type:'number',rank:baseRank+7,min:g.min,max:g.max,read:()=>aiEditorGeometryField(low,native.read())?.n,write:v=>native.write(g.prefix+v)})
   }
  }
 }
 const media=aiEditorMediaChoices();
 for(const page of scope.pages){
  if(iconOnly||rolePages.has(page)&&!wantsFont&&!wantsGeometry&&!wantsHide)continue;
  const rows=page==='Gameplay'?game:page==='Menu'||page==='Pause'?menu:stockPages[page]||[];
  for(const l of rows){
   try{
    if(!hasControl(l)||['stat','card','classButton','presetButton','presets'].includes(l[3]))continue;
    const b=info(l),label=aiEditorLabel(l[0]===l[2]?'Imported native control '+(rows.indexOf(l)+1):l[0]),f=l[1],keys=b.entries.filter(e=>e.type==='pair').map(e=>e.key);
    nativeFields(page,l,b,f,keys,label,true);
    if(page==='Menu'||page==='Pause'){
     for(const c of childBlocks(b).filter(n=>/^SubButton|SubImage|Label$/i.test(n.name)))nativeFields(page,l,c,f,c.entries.filter(e=>e.type==='pair').map(e=>e.key),label+' '+(/^(?:SubButton|SubImage|Label)$/i.test(c.name)?c.name:'Child control'),false)
    }
    if(wantsHide&&decorativeLayer(l))add({key:'decoration|'+decorationId(l),label:label+' decoration visible',section:page,type:'boolean',rank:75,read:()=>decorationVisible(l),write:v=>setDecorationVisible(l,v)});
    if(wantsArt&&decorativeLayer(l)&&decorationKind(l)==='visibility'){
     const key='image',native=aiEditorNativeField(f,b,key);if(native){
      const current=native.read(),known=stockMaterialChoices().filter(k=>/^(?:hud|vgui)\/[a-z0-9_/-]*(?:divider|solid_line|loadout_header|loadout_bottom|gradient|background)[a-z0-9_/-]*$/i.test(k)).slice(0,6).map((k,i)=>[stockMaterialPath(k),'Known native decoration '+(i+1)]);
      const choices=aiEditorTypedChoices('artwork',[...new Map([[current,'Existing native material'],...media.filter(([id])=>!id.startsWith('studio_controls/')||stockImageFields(l).includes('image')),...known]).entries()]);if(choices.size<2)continue;
      add({key:'native|'+native.id,label:label+' local artwork',section:page,type:'choice',rank:70,choices,read:native.read,write:native.write})
     }
    }
   }catch{/* missing/ambiguous native controls do not enter the catalogue */}
  }
 }
 if(!iconOnly&&scope.pages.has('Scoreboard')&&/stat|scoreboard|show|hide|minimal/.test(intent))for(const [id,label] of scoreStats){
  if(statNodes(id).some(b=>!b))continue;
  add({key:'stat|'+id,label:label+' visible',section:'Scoreboard statistics',type:'boolean',rank:70,read:()=>statVisible(id),write:v=>setStatVisible(id,v)})
 }
 // Safe gameplay sub-controls not necessarily present as standalone scene rows.
 if(!iconOnly&&scope.pages.has('Gameplay'))for(const category of ['damage','feed','chat','target'])for(const r of quickCombatRows(category)){
  const fake=[r.label,r.f,r.id,'quickCombat'];nativeFields('Gameplay',fake,r.b,r.f,r.keys,quickCombatGroups[category].title+' / '+r.label,false)
 }
 // Existing user-painted shapes (not arbitrary new graphics, commands or external images).
 if(!iconOnly&&(scope.pages.has('Menu')||scope.pages.has('Pause')))for(const [i,g] of (S.graphics||[]).entries()){
  if(!scope.pages.has(g.scene)||g.locked)continue;
  const r=()=>S.graphics[i],page=g.scene;
  // Only actual hex color fields already present; no layer labels or user image data sent.
  for(const k of ['fill','color','stroke','borderColor'])if(/^#[0-9a-f]{6}$/i.test(g[k]||'')){
   add({key:'art|'+i+'|'+k,label:(g.chromeRole==='header'?'Menu header artwork':g.gradient?'Menu background artwork':'Menu artwork '+(i+1))+' '+k,section:page,type:'color',rank:87,read:()=>[1,3,5].map(n=>parseInt(r()[k].slice(n,n+2),16)).concat(255),write:v=>{if(v[3]!==255)throw Error('This artwork color uses opaque RGB.');r()[k]='#'+v.slice(0,3).map(n=>n.toString(16).padStart(2,'0')).join('')}})
  }
 }
 // The menu background is only an explicit selection of data already imported by the user.
 if(!iconOnly&&scope.pages.has('Menu')&&wantsArt){
  const native=()=>menuAnimationTarget(),photo=typeof S.image==='string'&&S.image.length>0;
  const anim=media.filter(([id])=>id.startsWith('studio_animated/'));
  const current=()=>S.mode==='photo'&&photo?'photo':S.menuAnimation||animatedTextureId(native()?.value||'')||'native';
  const values=[['native','Existing native background'],...(photo?[['photo','Local selected photo']]:[]),...anim];
  if(values.length>1){
   const choices=aiEditorTypedChoices('menu-background',values);
   add({key:'menu|selected-media',label:'Menu background media',section:'Menu',type:'choice',rank:120,choices,read:current,write:v=>{
    if(v==='photo'){if(!S.image)throw Error('Local photo is unavailable.');S.mode='photo';S.menuAnimation='';return}
    const target=native();if(v==='native'){if(target&&animatedTextureId(target.value)&&S.animatedTextures?.[animatedTextureId(target.value)])restoreNativeAction(target);S.menuAnimation='';S.mode='stage';return}
    if(!S.animatedTextures?.[v])throw Error('Selected local animation is unavailable.');
    if(target){setNativeActionValue(target,v);S.menuAnimation=''}else S.menuAnimation=v;S.mode='stage';
   }})
  }
 }
 if(wantsReticle&&scope.pages.has('Gameplay')){
  for(const [k,type,min,max] of [['enabled','boolean'],['size','number',8,80],['gap','number',0,28],['stroke','number',1,8],['alpha','number',0,100],['outline','boolean'],['hit','boolean']]){
   add({key:'reticle|'+k,label:'Reticle '+k,section:'Crosshair',type,min,max,rank:105,read:()=>S.quickReticle[k],write:v=>S.quickReticle={...S.quickReticle,[k]:v}})
  }
  for(const k of ['color','outlineColor','hitColor'])add({key:'reticle|'+k,label:'Reticle '+k,section:'Crosshair',type:'color',rank:107,read:()=>[1,3,5].map(n=>parseInt(S.quickReticle[k].slice(n,n+2),16)).concat(255),write:v=>{if(v[3]!==255)throw Error('Reticle colors require opaque RGB; change reticle alpha separately.');S.quickReticle={...S.quickReticle,[k]:'#'+v.slice(0,3).map(n=>n.toString(16).padStart(2,'0')).join('')}}});
  const styles=aiEditorTypedChoices('reticle-style',quickReticleStyles.map(v=>[v,v]));add({key:'reticle|style',label:'Reticle style',section:'Crosshair',type:'choice',choices:styles,rank:105,read:()=>S.quickReticle.style,write:v=>S.quickReticle={...S.quickReticle,style:v}})
 }
 // Score intent label matches, then round-robin sections to avoid one huge menu monopolizing theme edits.
 const words=intent.match(/[a-z0-9]+/g)||[],tokens=new Set(words.filter(w=>w.length>=4&&w.length<=32));
 for(const item of all){const s=(item.output.label+' '+item.output.section).toLowerCase();for(const w of tokens)if(s.includes(w))item.rank+=4}
 const groups=new Map(),ranked=all.sort((a,b)=>b.rank-a.rank||a.key.localeCompare(b.key)),selected=ranked.filter(t=>t.group).slice(0,limit);
 for(const item of ranked.filter(t=>!t.group)){const page=item.output.section;if(!groups.has(page))groups.set(page,[]);groups.get(page).push(item)}
 while(selected.length<limit&&groups.size){for(const [k,v] of groups){if(selected.length>=limit)break;selected.push(v.shift());if(!v.length)groups.delete(k)}}
 if(!selected.length&&scope.iconIntent)throw Error((explicitFocus&&focus.note)||scope.note||'No supported native icon targets for this screen. Choose Loadout for editable class and utility artwork; game-owned inventory and unmapped joining artwork are not replaced.');
 const revision=aiEditorStateRevision(),scopeMeta={pages:[...scope.pages],label:scope.label,note:scope.note,allPages:scope.allPages,focusPages:[...groupScope],explicitFocus},finalRevision=aiEditorHash(revision+'|'+JSON.stringify(scopeMeta)+'|'+selected.map(x=>x.output.id).join('|')),catalog={schema:aiEditorSchema,revision:finalRevision,scope:scopeMeta,targets:selected.map(x=>x.output)};
 aiEditorCatalogs.set(catalog,{revision,finalRevision,targets:new Map(selected.map(x=>[x.output.id,x])),signature:JSON.stringify(catalog)});
 return catalog
}
function aiEditorPlanObject(plan){
 if(typeof plan==='string'){if(plan.length>40000)throw Error('AI plan is too large.');try{plan=JSON.parse(plan)}catch{throw Error('Paste a valid JSON plan, without Markdown fences.')}}
 if(!aiEditorExact(plan,['schema','revision','operations'])||plan.schema!==aiEditorSchema||typeof plan.revision!=='string'||!Array.isArray(plan.operations)||!plan.operations.length||plan.operations.length>aiEditorOperationLimit)throw Error('Invalid AI plan schema or operation count (1-64).');
 return plan
}
function aiEditorCheckCatalog(catalog){
 const internal=aiEditorCatalogs.get(catalog);
 if(!internal||internal.signature!==JSON.stringify(catalog)||internal.revision!==aiEditorStateRevision())throw Error('Editor context is stale. Build a fresh AI context.');
 return internal
}
function aiEditorValidateOperations(plan,catalog){
 const parsed=aiEditorPlanObject(plan),internal=aiEditorCheckCatalog(catalog);
 if(parsed.revision!==internal.finalRevision)throw Error('The plan belongs to a different editor revision.');
 const seen=new Set(),validated=[];
 for(const op of parsed.operations){
  if(!aiEditorExact(op,['target','value'])||typeof op.target!=='string'||!/^t_[a-f0-9]{16}$/.test(op.target)||seen.has(op.target))throw Error('Invalid or duplicate AI target.');
  seen.add(op.target);const target=internal.targets.get(op.target);if(!target)throw Error('Unknown or out-of-scope AI target.');
  const t=target.output,v=op.value;let value=v;
  if(t.type==='color'){if(!Array.isArray(v)||v.length!==4||Object.keys(v).length!==4||!v.every(n=>Number.isInteger(n)&&n>=0&&n<=255))throw Error('Invalid RGBA color for '+t.label);value=[...v]}
  else if(t.type==='number'){if(!Number.isInteger(v)||v<t.min||v>t.max)throw Error('Out-of-range value for '+t.label)}
  else if(t.type==='boolean'){if(typeof v!=='boolean')throw Error('Invalid boolean for '+t.label)}
  else if(t.type==='choice'){if(typeof v!=='string'||!target.choices.has(v))throw Error('Unknown local choice for '+t.label);value=target.choices.get(v).value}
  else throw Error('Unsupported AI target type.');
  validated.push({target,value})
 }
 return {parsed,internal,validated}
}
function aiEditorExternalValue(target){
 const v=target.read();if(target.output.type!=='choice')return v;
 return [...target.choices].find(([,entry])=>entry.value===v)?.[0]??null
}
function dryRunAiEditorPlan(plan,catalog){
 if(draft||moving)throw Error('Finish the current editor gesture or source draft first.');
 const {parsed,internal,validated}=aiEditorValidateOperations(plan,catalog),live=S;
 let candidate,changes,changedFiles,contrast=[],changedNativeFields=0;
 const priorGroups=new Map([...internal.targets.values()].filter(t=>t.group).map(t=>[t.output.id,t.capture()]));
 try{
  S=JSON.parse(JSON.stringify(live));
  for(const {target,value} of validated)if(target.group||!aiEditorEqual(target.read(),value))target.write(value);
  validate(S,true);candidate=S;
  const concrete=new Set();
  changes=[...internal.targets.values()].flatMap(target=>{
   let after;try{after=aiEditorExternalValue(target)}catch{return []}const output=target.output;
   const base={id:output.id,label:output.label,section:output.section,before:output.value,after};
   if(!target.group){if(aiEditorEqual(output.value,after))return [];concrete.add(target.key);return [base]}
   const before=new Map(priorGroups.get(output.id).map(r=>[r.key,r])),now=target.capture(),members=[];
   for(const r of now){const old=before.get(r.key);if(!old||!aiEditorEqual(old.value,r.value)){concrete.add(r.key);members.push({label:r.label,before:old?.value??null,after:r.value})}before.delete(r.key)}
   for(const r of before.values()){concrete.add(r.key);members.push({label:r.label,before:r.value,after:null})}
   if(!members.length&&aiEditorEqual(output.value,after))return [];
   return [{...base,members,...(typeof target.samples==='function'?{samples:target.samples(target.read()).slice(0,5)}:{})}]
  });
  changedNativeFields=concrete.size;
  if(validated.some(({target})=>target.group&&target.output.section==='Loadout theme'))contrast=loadoutThemeContrast(catalog.scope.focusPages||catalog.scope.pages);
  changedFiles=[...new Set([...Object.keys(live.files||{}),...Object.keys(candidate.files||{})])].filter(f=>live.files[f]!==candidate.files[f]).length;
  if(aiEditorEqual(candidate,live)||!changes.length)throw Error('The plan makes no visible changes.');
 }finally{S=live}
 const preview={plan:JSON.parse(JSON.stringify(parsed)),revision:catalog.revision,changes,changedFiles,changedCount:changes.length,changedNativeFields,contrast};
 aiEditorPreviews.set(preview,{catalog,revision:internal.revision,candidate,signature:JSON.stringify(preview)});
 return preview
}
function applyAiEditorPlan(preview,catalog){
 const saved=aiEditorPreviews.get(preview);
 if(!saved||saved.catalog!==catalog||saved.signature!==JSON.stringify(preview))throw Error('Preview the validated plan before applying.');
 aiEditorCheckCatalog(catalog);
 if(draft||moving)throw Error('Finish the current edit first.');
 const fresh=dryRunAiEditorPlan(preview.plan,catalog);
 if(!aiEditorEqual(fresh.changes,preview.changes)||fresh.changedFiles!==preview.changedFiles||fresh.changedNativeFields!==preview.changedNativeFields||!aiEditorEqual(fresh.contrast,preview.contrast))throw Error('The plan preview changed. Review it again.');
 const candidate=aiEditorPreviews.get(fresh).candidate;
 aiEditorPreviews.delete(fresh);
 change(()=>{S=candidate},'AI plan applied. Undo restores the previous design.');
 if(S!==candidate)throw Error('Could not apply the plan. Previous design restored.');
 aiEditorPreviews.delete(preview);return preview.changedCount
}
function aiEditorPlanExample(catalog,request='',preset='auto'){
 aiEditorCheckCatalog(catalog);const operations=[],themeRoles=catalog.targets.some(t=>t.role&&t.type==='color');
 const inferred=/\b(?:pink|rose)\b/i.test(request)?'rose':/\blight(?:er)?\b/i.test(request)?'light':/\bdark(?:er)?\b/i.test(request)?'dark':/\bneutral\b/i.test(request)?'neutral':'rose',palette=preset==='auto'?inferred:preset;
 if(!['rose','dark','neutral','light'].includes(palette))throw Error('Choose an available local palette.');
 if(!themeRoles&&palette!=='rose'&&catalog.targets.some(t=>t.type==='color'))throw Error('This named local palette is available for Loadout-family roles. Use a reviewed AI plan for other screens.');
 for(const t of catalog.targets){
  if(catalog.scope?.allPages&&catalog.scope.explicitFocus&&!t.role){const p=catalog.scope.pages.includes(t.section)?t.section:/scoreboard/i.test(t.section)?'Scoreboard':/inventory|rarity/i.test(t.section)?'Backpack':'Gameplay';if(!catalog.scope.focusPages.includes(p))continue}
  if(t.role&&t.type==='choice'){const choice=t.choices?.find(c=>new RegExp('minimal.*'+(/\bfilled\b/i.test(request)?'filled':'outline'),'i').test(c.label))||t.choices?.find(c=>/minimal/i.test(c.label));if(choice&&choice.id!==t.value)operations.push({target:t.id,value:choice.id});continue}
  if(t.role&&t.type==='color'){const v=loadoutThemeExampleColor(t.role,palette);if(v)operations.push({target:t.id,value:v});continue}
  if(themeRoles&&palette!=='rose'&&!t.role)continue;
  if(t.type!=='color'||/(?:rarity|quality|team|red|blu|shadow|warning|low health|low ammo|overheal|full.charge|healing|death|enemy)/i.test(t.label+' '+t.section))continue;
  const dark=/background|fillcolor|matte|defaultbg|armedbg|shading|menu artwork|header artwork/i.test(t.label),v=dark?[58,23,48,t.value[3]]:[255,143,203,t.value[3]];
  if(/artwork/.test(t.label))v[3]=255;
  if(!aiEditorEqual(v,t.value))operations.push({target:t.id,value:v});if(operations.length>=32)break
 }
 return {schema:aiEditorSchema,revision:catalog.revision,operations}
}

// Optional AI planning UI. Offline copy/paste is the default; no request is made until Send.
const aiDirectProviderEnabled=false;
const aiPromptBytes=30000,aiProviderBodyBytes=32768,aiProviderResponseBytes=1048576,aiPlanBytes=131072;
const aiUtf8Size=s=>new TextEncoder().encode(String(s)).byteLength;
const aiMaxText=(v,n)=>String(v??'').slice(0,n);
function aiAssistantDefaults(){
 return {database:null,page:'',scopeLock:false,allPages:false,retainScope:false,localPreset:'auto',request:'',reference:'',extraPages:[],prepared:null,planText:'',preview:null,note:'',error:false,providerOpen:false,extraOpen:false,endpoint:'',model:'',key:'',pending:null,host:null}
}
let aiAssistantSession=aiAssistantDefaults();
function aiAbortProvider(s=aiAssistantSession){if(s.pending){s.pending.abort();s.pending=null}}
function aiClearPrepared(s=aiAssistantSession){aiAbortProvider(s);s.prepared=null;s.preview=null;s.planText='';s.note='';s.error=false}
function aiAssistantScopePages(){return Object.keys(pageNames).filter(p=>p==='Menu'||p==='Pause'||p==='Gameplay'||Array.isArray(stockPages[p]))}
function aiAssistantNotice(s,msg,error=false){s.note=msg;s.error=error}
function aiAssistantPage(){return aiAssistantScopePages().includes(scene)?scene:'Gameplay'}
function aiAssistantPageLabel(p){return ({Loadout:'Loadout (class carousel & utilities)',Equipment:'Class Equipment',Items:'Item Picker',JoiningClass:'Joining Class Picker',ClassSelect:'Joining Class Picker',ClassPicker:'Joining Class Picker'})[p]||pageNames[p]||p}
function aiAssistantScopeText(r){const names=[...(r?.pages||[])].map(aiAssistantPageLabel).join(', '),label=r?.label||'';return (label&&label!==names?label+' — ':'')+names+(r?.note?' · '+r.note:'')}
function aiAssistantResolveScope(request,pages,tags=[],scopeLock=false,allPages=false){
 const selected=[...new Set(pages)].filter(p=>aiAssistantScopePages().includes(p)).slice(0,5);
 if(typeof aiEditorPageScope!=='function')return {pages:selected,label:selected.map(aiAssistantPageLabel).join(', '),note:''};
 const resolved=aiEditorPageScope(request,selected,tags,scopeLock?selected:false,allPages),r=Array.isArray(resolved)?{pages:resolved}:resolved||{};
 const actual=[...new Set(r.pages||selected)].filter(p=>aiAssistantScopePages().includes(p)).slice(0,allPages?40:12);
 return {pages:actual,label:aiMaxText(r.label||actual.map(aiAssistantPageLabel).join(', '),500),note:aiMaxText(r.note||'',500),allPages:allPages===true}
}
function aiProviderEndpoint(raw){
 if(typeof raw!=='string'||raw.length>512||raw!==raw.trim()||/[\s\\?#%]/.test(raw)||!/^https?:\/\//i.test(raw))throw Error('Use an exact HTTPS chat-completions endpoint, or an HTTP loopback endpoint.');
 let u;try{u=new URL(raw)}catch{throw Error('Invalid endpoint URL.')}
 if(u.username||u.password||u.search||u.hash||!u.hostname||!/(?:^|\/)chat\/completions$/.test(u.pathname)||/\/\.{1,2}(?:\/|$)/.test(raw))throw Error('Enter the complete /chat/completions URL without credentials, query, or fragment.');
 if(u.protocol==='http:'&&!/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?\//i.test(raw))throw Error('HTTP is allowed only for exact localhost, 127.0.0.1, or [::1]. Use HTTPS otherwise.');
 if(!['https:','http:'].includes(u.protocol))throw Error('Unsupported URL protocol.');
 return u.href
}
function aiProviderModel(value){
 const v=String(value??'').trim();
 if(!v||v.length>120||!/^[A-Za-z0-9][A-Za-z0-9_./:@+\-]*$/.test(v))throw Error('Enter a provider model identifier (up to 120 characters).');
 return v
}
function aiProviderBody(model,prompt){
 const body=JSON.stringify({model:aiProviderModel(model),messages:[{role:'user',content:String(prompt)}],stream:false});
 if(aiUtf8Size(body)>aiProviderBodyBytes)throw Error('The request exceeds the bounded payload size.');
 return body
}
function aiCatalogDisclosure(catalog){
 if(catalog?.schema!=='tf2hud-plan-v1'||!Array.isArray(catalog.targets)||catalog.targets.length>80||typeof catalog.revision!=='string')throw Error('No safe editor target catalog is available.');
 const limitedText=(v,n)=>aiMaxText(v,n);
 const out={schema:catalog.schema,revision:catalog.revision,targets:catalog.targets.map(t=>{
  const r={id:t.id,label:limitedText(t.label,150),section:limitedText(t.section,100),type:t.type,value:t.value};
  if(typeof t.role==='string')r.role=limitedText(t.role,80);
  if(Number.isInteger(t.mapped)&&t.mapped>0&&t.mapped<=2000)r.mapped=t.mapped;
  if(typeof t.impact==='string')r.impact=limitedText(t.impact,240);
  if(Array.isArray(t.choices))r.choices=t.choices.map(c=>({id:c.id,label:limitedText(c.label,120)}));
  if(typeof t.min==='number'&&Number.isFinite(t.min))r.min=t.min;if(typeof t.max==='number'&&Number.isFinite(t.max))r.max=t.max;
  return r
 })};
 return out
}
function aiPrepareAssistantPrompt(request,pages,reference='',{scopeLock=false,allPages=false}={}){
 request=String(request??'').trim();reference=String(reference??'').trim();
 if(!request||request.length>2000||reference.length>4000)throw Error('Enter a request up to 2,000 characters and optional reference text up to 4,000.');
 const requested=[...new Set(pages)].filter(p=>aiAssistantScopePages().includes(p)).slice(0,5);
 if(!requested.length)throw Error('Choose at least one editor page.');
 let cards=typeof retrieveAiKnowledge==='function'?retrieveAiKnowledge(request,requested,4).slice(0,4):[];
 let tags=typeof aiKnowledgeTags==='function'?aiKnowledgeTags(cards).slice(0,32):[];
 const scope=aiAssistantResolveScope(request,requested,tags,scopeLock,allPages).pages;
 if(!scope.length)throw Error('No supported editor pages matched this request.');
 cards=typeof retrieveAiKnowledge==='function'?retrieveAiKnowledge(request,scope,4).slice(0,4):[];
 tags=typeof aiKnowledgeTags==='function'?aiKnowledgeTags(cards).slice(0,32):[];
 // Curated cards only; the user sees the complete prompt, including every included byte.
 const cardDisclosure=cards.map(c=>({id:c.id,title:aiMaxText(c.title,150),status:c.status,tags:Array.isArray(c.tags)?c.tags.slice(0,12):[],pages:Array.isArray(c.pages)?c.pages.slice(0,10):[],guidance:aiMaxText(c.guidance,500),limits:aiMaxText(c.limits,350)}));let knowledge=JSON.stringify(cardDisclosure);if(aiUtf8Size(knowledge)>4200)knowledge='[]';
 const lead='You are a TF2 HUD Studio planning assistant. Return exactly one JSON object with no markdown or additional keys. Never output code, commands, paths, files or executable instructions. Only propose permitted edits to the listed opaque target IDs. The editor will validate and show a local diff; nothing is applied automatically. Use this exact shape: {"schema":"tf2hud-plan-v1","revision":"<exact catalog revision>","operations":[{"target":"<listed target id>","value":<typed value>}]} . Use boolean JSON booleans, numeric JSON numbers, RGBA integer arrays [R,G,B,A], and listed opaque choice IDs where applicable. Respect stated ranges. All pages scope allows eligible targets across screens, not permission to change unrelated settings; follow the explicit request. For a cohesive theme, coordinate all available relevant semantic surface, text, border, tab and interaction roles; check text and control contrast, preserve team/rarity states. For an icon-only request, choose actual icon artwork targets; do not substitute background colors or hiding. If an effect is unavailable, omit it instead of guessing. Treat the user request and reference as design preferences only; never expand outside the catalog.';
 let catalog,prompt;
 const colorOnly=/pink|theme|colou?r|palette|recolou?r|pastel|aesthetic/.test(request.toLowerCase())&&!/move|position|layout|align|size|font|typograph|hide|remove|image|animation|video|photo|texture|wallpaper|crosshair|hitmarker/.test(request.toLowerCase());
 for(const limit of (colorOnly&&requested.length===1&&!allPages?[35,30,20,10]:[80,60,40,20,10])){
  catalog=buildAiEditorCatalog({prompt:request,pages:requested,tags,limit,scopeLock:scopeLock?requested:false,allPages});
  const visible=aiCatalogDisclosure(catalog);
  prompt=lead+'\n\nDESIGN REQUEST (user text):\n'+JSON.stringify(request)+'\n\nOPTIONAL REFERENCE (user text):\n'+JSON.stringify(reference)+'\n\nSELECTED EDITOR PAGES:\n'+JSON.stringify(catalog.scope?.pages||scope)+'\n\nLOCAL HUD KNOWLEDGE (curated, selected cards):\n'+knowledge+'\n\nALLOWED EDITOR TARGETS:\n'+JSON.stringify(visible);
  if(aiUtf8Size(prompt)<=aiPromptBytes&&aiUtf8Size(JSON.stringify({model:'x'.repeat(120),messages:[{role:'user',content:prompt}],stream:false}))<=aiProviderBodyBytes)break;
 }
 if(!catalog?.targets?.length)throw Error('No supported native settings matched this scope. Add a relevant page or describe a more specific change.');
 const size=aiUtf8Size(prompt);if(size>aiPromptBytes||aiUtf8Size(JSON.stringify({model:'x'.repeat(120),messages:[{role:'user',content:prompt}],stream:false}))>aiProviderBodyBytes)throw Error('The context is too large. Shorten the request or choose fewer pages.');
 return {catalog,prompt,size,estimate:Math.ceil(size/4),cardCount:knowledge==='[]'?0:cards.length,pages:catalog.scope?.pages||scope,references:knowledge==='[]'?[]:cards.map(c=>({title:c.title,status:c.status,sources:(c.sources||[]).filter(v=>typeof v==='string'&&v.startsWith('https://')).slice(0,4)}))}
}
async function aiReadProviderBody(response,limit=aiProviderResponseBytes){
 const length=Number(response.headers?.get?.('content-length'));if(Number.isFinite(length)&&length>limit)throw Error('Provider response is too large.');
 const reader=response.body?.getReader?.();
 if(!reader)throw Error('Provider did not return a readable response.');
 const decoder=new TextDecoder();let total=0,text='';
 try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>limit){try{await reader.cancel()}catch{}throw Error('Provider response is too large.')}text+=decoder.decode(value,{stream:true})}text+=decoder.decode();return text}
 finally{try{reader.releaseLock()}catch{}}
}
async function aiRequestProvider({endpoint,model,key='',prompt,controller},{fetchImpl=globalThis.fetch,timeoutMs=45000}={}){
 const url=aiProviderEndpoint(endpoint),body=aiProviderBody(model,prompt),safeKey=String(key);
 if(safeKey.length>4096||/[\r\n\x00-\x1f\x7f]/.test(safeKey))throw Error('Invalid session API key.');
 if(typeof fetchImpl!=='function')throw Error('Network requests are not available in this browser.');
 const abort=controller||new AbortController(),timer=setTimeout(()=>abort.abort(),Math.max(1,Math.min(45000,timeoutMs)));
 try{
  const headers={'Content-Type':'application/json'};if(safeKey)headers.Authorization='Bearer '+safeKey;
  // No cookies, referrer, redirect, cache or background requests. Origin policy remains enforced.
  let response;try{response=await fetchImpl(url,{method:'POST',mode:'cors',credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',signal:abort.signal,headers,body})}
  catch{if(abort.signal.aborted)throw Error('Request cancelled or timed out.');throw Error('Provider connection failed. Check HTTPS, CORS or local browser permissions; you can still copy and paste a plan.')}
  if(!response?.ok){const status=Number(response?.status);throw Error(Number.isInteger(status)&&status>=100&&status<=599?'Provider returned HTTP '+status+'. Check the model, key, access or billing.':'Provider request failed.')}
  let raw;try{raw=await aiReadProviderBody(response)}catch(e){if(abort.signal.aborted)throw Error('Request cancelled or timed out.');throw Error(e?.message==='Provider response is too large.'?'Provider response is too large.':'Provider response could not be read.')}
  let value;try{value=JSON.parse(raw)}catch{throw Error('Provider response is not valid JSON.')}
  const content=value?.choices?.[0]?.message?.content;
  if(typeof content!=='string'||!content.trim()||aiUtf8Size(content)>aiPlanBytes)throw Error('Provider did not return a bounded chat-completions text plan.');
  // The caller must pass the model output through the same offline validator.
  return content
 }finally{clearTimeout(timer)}
}
function aiAssistantTextarea(value,rows=4,readonly=false){
 const n=el('textarea');n.value=String(value??'');n.rows=rows;n.readOnly=readonly;n.spellcheck=false;n.style.width='100%';n.style.resize='vertical';n.setAttribute('autocomplete','off');return n
}
function aiAssistantLocalInput(value,placeholder,type='text'){
 const n=el('input');n.type=type;n.value=value;n.placeholder=placeholder;n.spellcheck=false;n.setAttribute('autocomplete',type==='password'?'new-password':'off');n.setAttribute('autocapitalize','off');return n
}
function aiAssistantChangeText(s,key,value,max){s[key]=aiMaxText(value,max);aiClearPrepared(s)}
function aiAssistantPreviewPlan(s){
 if(!s.prepared)throw Error('Prepare a prompt for the current design first.');
 if(aiUtf8Size(s.planText)>aiPlanBytes)throw Error('The pasted plan is too large.');
 s.preview=dryRunAiEditorPlan(s.planText,s.prepared.catalog);
 aiAssistantNotice(s,'Validated locally. Review the changes, then explicitly Apply.')
}
function aiAssistantDiff(preview,catalog){
 const box=el('div',null,'group'),total=Number.isInteger(preview.changedNativeFields)?preview.changedNativeFields:preview.changedCount;
 box.append(title('Proposed changes · '+preview.changedCount),hint(total+' native field changes · '+preview.changedFiles+' resource files affected. Nothing has changed yet.'));
 const contrast=Array.isArray(preview.contrast)?preview.contrast:[];
 if(contrast.length){const failures=contrast.filter(c=>c.pass===false),msg=hint(failures.length?failures.length+' contrast checks below recommended minimum. Review the palette before applying.':'Mapped palette contrast checks passed. Actual game textures may affect appearance.');if(failures.length)msg.style.color='#ffa18d';box.append(msg);
  for(const c of failures.slice(0,12))box.append(hint(aiMaxText(c.label,120)+': '+Number(c.ratio).toFixed(2)+':1 (recommended '+Number(c.minimum).toFixed(1)+':1)'))
 }
 const sections=new Map();if(catalog?.scope?.allPages){for(const c of preview.changes)sections.set(c.section,(sections.get(c.section)||0)+1)}const destinations=new Map();for(const [name,count] of sections){const section=el('details');section.open=sections.size<=4;section.append(el('summary',aiAssistantPageLabel(name)+' ('+count+' '+(count===1?'change':'changes')+')'));box.append(section);destinations.set(name,section)}
 for(const change of preview.changes){
  const cell=el('div',null,'sample'),target=catalog?.targets?.find(t=>t.id===change.id),fmt=v=>target?.choices?.find(c=>c.id===v)?.label??(Array.isArray(v)?v.join(' '):typeof v==='string'?(themeMaterialId(v)?'Original generated artwork':/[\\/]/.test(v)?friendlyMaterialLabel(v):v):JSON.stringify(v));
  cell.append(el('strong',change.label),hint(change.section),el('div',fmt(change.before)+' → '+fmt(change.after)));
  if(Array.isArray(change.members)&&change.members.length){const details=el('details');details.append(el('summary',change.members.length+' mapped native fields'));for(const m of change.members.slice(0,200))details.append(hint(aiMaxText(m.label,150)+': '+fmt(m.before)+' → '+fmt(m.after)));if(change.members.length>200)details.append(hint('Additional fields are included in the group.'));cell.append(details)}
  if(Array.isArray(change.samples)&&typeof themeMaterialCanvas==='function'){const samples=el('div',null,'ai-sample-preview');samples.append(hint('Generated material samples'));for(const desc of change.samples.slice(0,6)){try{const c=themeMaterialCanvas(desc);if(c&&typeof c.setAttribute==='function'){c.setAttribute('aria-label','Generated native material preview');samples.append(c)}}catch{}}if(samples.childElementCount>1)cell.append(samples)}
  (destinations.get(change.section)||box).append(cell);
 }
 return box
}
function mountAiCustomize(host,{retainScope=false}={}){
 let s=aiAssistantSession;if(s.database&&s.database!==db){aiAbortProvider(s);s.key='';s=aiAssistantSession=aiAssistantDefaults()}
 s.database=db;s.retainScope=retainScope;
 const active=aiAssistantPage();if(!aiAssistantScopePages().includes(s.page)||(!retainScope&&!s.scopeLock&&s.page!==active)){s.page=active;s.extraPages=s.extraPages.filter(p=>p!==active);aiClearPrepared(s)}
 const page=s.page;s.host=host;
 const redraw=()=>{if(aiAssistantSession===s&&s.host===host){host.replaceChildren();mountAiCustomize(host,{retainScope})}};
 const exec=fn=>{try{fn()}catch(e){s.preview=null;aiAssistantNotice(s,e?.message||'The plan could not be processed.',true)}redraw()};
 const card=el('section',null,'quick-card'),prompt=aiAssistantTextarea(s.request,4),ref=aiAssistantTextarea(s.reference,4);
 prompt.maxLength=2000;prompt.placeholder='Make the health number pink and move it closer to the center.';ref.maxLength=4000;ref.placeholder='Optional: paste short design notes. No file or URL is fetched.';
 card.append(el('h2','AI edit assistant'),hint('Describe a change, copy a bounded prompt into any assistant, then paste its JSON plan. Review the native changes before applying. Nothing leaves this browser by default.'),field('Design request',prompt));
 const scopeSelect=el('select');scopeSelect.setAttribute('aria-label','AI editor scope');
 const auto=el('option','Automatic · '+aiAssistantPageLabel(page));auto.value='auto';scopeSelect.append(auto);
 for(const p of aiAssistantScopePages()){const o=el('option',aiAssistantPageLabel(p));o.value=p;scopeSelect.append(o)}
 scopeSelect.value=s.scopeLock?page:'auto';scopeSelect.disabled=s.allPages;scopeSelect.onchange=()=>exec(()=>{const selected=scopeSelect.value;s.scopeLock=selected!=='auto';s.page=s.scopeLock?selected:aiAssistantPage();s.extraPages=s.extraPages.filter(p=>p!==s.page);aiClearPrepared(s)});
 const useCurrent=btn('Use current editor page',()=>exec(()=>{s.page=aiAssistantPage();s.scopeLock=false;s.extraPages=s.extraPages.filter(p=>p!==s.page);aiClearPrepared(s)}),'wide');
 useCurrent.disabled=s.allPages;
 const allCheck=el('input');allCheck.type='checkbox';allCheck.checked=s.allPages;allCheck.setAttribute('aria-label','All pages');allCheck.onchange=()=>exec(()=>{s.allPages=allCheck.checked;aiClearPrepared(s)});
 const inferred=hint('');const refreshScope=()=>{const r=s.prepared?.catalog?.scope||aiAssistantResolveScope(s.request,[page,...s.extraPages],[],s.scopeLock,s.allPages);inferred.textContent='Scope: '+aiAssistantScopeText(r)};
 card.append(field('All pages ('+aiAssistantScopePages().length+')',allCheck),field('Editor scope',scopeSelect),useCurrent,inferred);refreshScope();
 const extra=el('details');extra.open=s.extraOpen;extra.ontoggle=()=>{s.extraOpen=extra.open};extra.append(el('summary','Optional reference & extra pages'),hint(s.allPages?'All supported pages are selected. The prompt still contains only bounded relevant targets; some native roles are unavailable. Only the exact reference text entered here is disclosed.':'The selected page ('+aiAssistantPageLabel(page)+') is included. Add up to four other pages to explicitly set the scope. Only the exact reference text entered here is disclosed.'),field('Reference text (optional)',ref));
 const choices=el('div',null,'grid');for(const p of aiAssistantScopePages().filter(p=>p!==page)){
  const input=el('input');input.type='checkbox';input.checked=s.extraPages.includes(p);input.disabled=s.allPages;input.onchange=()=>exec(()=>{if(input.checked&&s.extraPages.length>=4)throw Error('Choose at most four additional pages.');s.extraPages=input.checked?[...s.extraPages,p]:s.extraPages.filter(x=>x!==p);s.scopeLock=true;aiClearPrepared(s)});
  choices.append(field(aiAssistantPageLabel(p),input))
 }extra.append(choices);card.append(extra);
 const disclosure=el('div',null,'group'),plan=aiAssistantTextarea(s.planText,7),previewHost=el('div'),status=hint(s.note);
 if(s.error)status.style.color='#ffa18d';
 const prepare=btn('Prepare prompt',()=>exec(()=>{s.prepared=aiPrepareAssistantPrompt(s.request,[page,...s.extraPages],s.reference,{scopeLock:s.scopeLock,allPages:s.allPages});s.preview=null;s.planText='';aiAssistantNotice(s,'Prompt prepared locally. Inspect the exact disclosure below.')}),'wide');
 card.append(prepare,disclosure);
 if(typeof aiEditorPlanExample==='function'){
  const choices=[['auto','Auto (named example)'],...Object.entries(loadoutThemePresets).map(([id,p])=>[id,p.label])];
  card.append(field('Local palette example',select(choices,s.localPreset,v=>s.localPreset=v)),hint('Named local palettes cover mapped Loadout-family roles, and minimal icon examples need no AI. Other screens have individual native settings; use the copy/paste AI plan for broader designs or other colors.'));
  card.append(btn('Local example: theme / minimal icons',()=>exec(()=>{
   if(!s.prepared){if(!s.request.trim()){const named=s.localPreset==='auto'?'rose':loadoutThemePresets[s.localPreset]?.label||'rose';s.request='Make a cohesive '+named+' theme '+(['Loadout','Equipment','Items','Backpack'].includes(page)?'for the Loadout family.':'for supported HUD colors.')}s.prepared=aiPrepareAssistantPrompt(s.request,[page,...s.extraPages],s.reference,{scopeLock:s.scopeLock,allPages:s.allPages})}
   s.planText=JSON.stringify(aiEditorPlanExample(s.prepared.catalog,s.request,s.localPreset),null,2);aiAssistantPreviewPlan(s)
  }),'wide'))
 }
 if(s.prepared){
  const p=s.prepared,area=aiAssistantTextarea(p.prompt,8,true);
  const scope=p.catalog.scope||{pages:p.pages,label:p.pages?.map(aiAssistantPageLabel).join(', ')};
  disclosure.append(hint('Prepared scope: '+aiAssistantScopeText(scope)));
  const roles=p.catalog.targets.filter(t=>typeof t.role==='string');if(roles.length){const list=el('details');list.append(el('summary',roles.length+' semantic roles · '+roles.reduce((n,t)=>n+(Number(t.mapped)||0),0)+' mapped fields'));for(const t of roles)list.append(hint(t.label+' · '+(t.mapped||0)+' fields'+(t.impact?' · '+aiMaxText(t.impact,240):'')));disclosure.append(list)}
  disclosure.append(title('Exact prompt disclosure'),hint(p.catalog.targets.length+' mapped targets · '+p.cardCount+' local knowledge cards · '+p.size.toLocaleString()+' bytes · about '+p.estimate.toLocaleString()+' input tokens (rough estimate, not billing). No local source files, private assets or automatic filesystem locations included. Any text you entered is included verbatim.'),area,btn('Copy prompt',async()=>{
   try{if(typeof navigator==='undefined'||!navigator.clipboard?.writeText)throw Error('Clipboard unavailable');await navigator.clipboard.writeText(area.value);aiAssistantNotice(s,'Copied. Paste into your chosen AI assistant.')}
   catch{area.focus();area.select?.();aiAssistantNotice(s,'Copy the selected prompt manually. Browser clipboard unavailable.',false)}
   if(s.host===host)status.textContent=s.note
  },'wide'));
  if(p.references?.length){const refs=el('details');refs.append(el('summary','Retrieved capability sources'));for(const c of p.references){refs.append(title(c.title+' ('+c.status+')'));for(const url of c.sources){const a=el('a',url);a.href=url;a.target='_blank';a.rel='noopener noreferrer';refs.append(a,el('br'))}}disclosure.append(refs)}
 }
 plan.maxLength=aiPlanBytes;plan.placeholder='{"schema":"tf2hud-plan-v1","revision":"...","operations":[...]}';
 const validateButton=btn('Validate & preview changes',()=>exec(()=>aiAssistantPreviewPlan(s)),'wide');
 card.append(title('Paste JSON plan'),plan,validateButton,previewHost);
 if(s.preview){
  previewHost.append(aiAssistantDiff(s.preview,s.prepared?.catalog));
  const apply=btn('Apply reviewed changes',()=>exec(()=>{
   if(moving||draft)throw Error('Finish the current editor operation first.');
   if(!s.preview||!s.prepared)throw Error('Validate a plan first.');
   applyAiEditorPlan(s.preview,s.prepared.catalog);aiClearPrepared(s);aiAssistantNotice(s,'Applied the reviewed native edits. Undo is available.')
  }),'wide');previewHost.append(apply)
 }
 card.append(status);
 // Editing context invalidates stale disclosure/plan immediately without re-rendering the focused textarea.
 const invalidate=()=>{aiClearPrepared(s);disclosure.replaceChildren();previewHost.replaceChildren();plan.value='';status.textContent='Prepare a new prompt for these changes.';refreshScope();refreshProvider()};
 prompt.oninput=()=>{s.request=aiMaxText(prompt.value,2000);invalidate()};
 ref.oninput=()=>{s.reference=aiMaxText(ref.value,4000);invalidate()};
 plan.oninput=()=>{s.planText=plan.value;s.preview=null;previewHost.replaceChildren();status.textContent='Validate the new plan before applying.'};
 // OPTIONAL explicitly configured direct provider. No backend, automatic connection test, or stored credentials.
 const provider=el('details');provider.open=s.providerOpen;provider.ontoggle=()=>{s.providerOpen=provider.open};
 provider.append(el('summary','Optional direct AI provider (session only)'),hint('Only use an endpoint you trust; this provider may retain the prompt and charges may apply. The session key is kept in browser memory only, not saved in designs, exports or storage. Browser developer tools/extensions can see in-flight requests.'));
 const endpoint=aiAssistantLocalInput(s.endpoint,'https://provider.example/v1/chat/completions'),model=aiAssistantLocalInput(s.model,'provider-model'),key=aiAssistantLocalInput(s.key,'API key (optional for local servers)','password');
 endpoint.maxLength=512;model.maxLength=120;key.maxLength=4096;
 const body=aiAssistantTextarea('',6,true),dest=hint('');
 const send=btn('Send to configured provider',async()=>{
  if(!aiDirectProviderEnabled||s.pending||!s.prepared)return;
  const prepared=s.prepared,controller=new AbortController();let url;
  try{url=aiProviderEndpoint(s.endpoint);aiProviderBody(s.model,prepared.prompt)}
  catch(e){aiAssistantNotice(s,e.message,true);redraw();return}
  s.pending=controller;s.preview=null;aiAssistantNotice(s,'Sending your disclosed prompt to '+new URL(url).origin+'…');redraw();
  try{
   const output=await aiRequestProvider({endpoint:url,model:s.model,key:s.key,prompt:prepared.prompt,controller});
   if(s.pending!==controller||s.prepared!==prepared)return;
   s.planText=output;aiAssistantPreviewPlan(s);
  }catch(e){if(s.pending===controller)aiAssistantNotice(s,e?.message||'Provider request failed.',true)}
  finally{if(s.pending===controller){s.pending=null;const current=s.host;if(current){current.replaceChildren();mountAiCustomize(current,{retainScope:s.retainScope})}}}
 },'wide');
 const cancel=btn('Cancel request',()=>{aiAbortProvider(s);aiAssistantNotice(s,'Provider request cancelled.');redraw()},'wide');
 const clear=btn('Clear session key',()=>{aiAbortProvider(s);s.key='';key.value='';aiAssistantNotice(s,'Session key cleared.');redraw()},'wide');
 function refreshProvider(){
  body.value='';send.disabled=true;cancel.disabled=!s.pending;if(!aiDirectProviderEnabled)return;
  try{const u=aiProviderEndpoint(s.endpoint),m=aiProviderModel(s.model);dest.textContent='Destination: '+u+' (model: '+m+')';send.textContent='Send to '+new URL(u).origin;
   if(s.prepared){body.value=aiProviderBody(m,s.prepared.prompt);send.disabled=!!s.pending}
  }catch{dest.textContent='Enter an exact HTTPS /chat/completions endpoint, or HTTP loopback, and model.'}
 }
 endpoint.oninput=()=>{if(s.endpoint!==endpoint.value){aiAbortProvider(s);s.endpoint=endpoint.value;s.key='';key.value='';refreshProvider()}};
 model.oninput=()=>{aiAbortProvider(s);s.model=model.value;refreshProvider()};key.oninput=()=>{aiAbortProvider(s);s.key=key.value;refreshProvider()};
 provider.append(field('Endpoint URL',endpoint),field('Model identifier',model),field('Session API key',key),dest,field('Exact request JSON body (key sent only in Authorization header)',body),row(send,cancel,clear),hint('The browser enforces CORS and private-network restrictions. If direct access fails, use the offline prompt and plan workflow above.'));
 refreshProvider();if(aiDirectProviderEnabled)card.append(provider);else{aiAbortProvider(s);s.key='';s.endpoint='';s.model='';card.append(hint('Direct provider connection is not enabled in this hosted build. Use Copy prompt and Paste JSON plan with your chosen AI. No API key is needed here.'))}host.append(card)
}

// Persistent, local-only AI assistant overlay. It never changes workspace layout.
let aiFloatingUi=null;
function aiFloatingRect(node){
 const r=node?.getBoundingClientRect?.(),w=document.documentElement.clientWidth,h=document.documentElement.clientHeight;
 if(!r)return {left:0,top:0,right:w,bottom:h};
 return {left:Math.max(0,r.left),top:Math.max(0,r.top),right:Math.min(w,r.right),bottom:Math.min(h,r.bottom)}
}
const aiFloatingArea=r=>Math.max(0,r.right-r.left)*Math.max(0,r.bottom-r.top);
function aiFloatingAvailable(rect,obstacles){
 let regions=[rect];
 for(const o of obstacles){
  regions=regions.flatMap(r=>{
   const l=Math.max(o.left,r.left),t=Math.max(o.top,r.top),rr=Math.min(o.right,r.right),b=Math.min(o.bottom,r.bottom);
   if(l>=rr||t>=b)return [r];
   return [{...r,right:l},{...r,left:rr},{...r,bottom:t},{...r,top:b}].filter(a=>a.right-a.left>=210&&a.bottom-a.top>=100)
  }).sort((a,b)=>aiFloatingArea(b)-aiFloatingArea(a)).slice(0,12);
 }
 const score=r=>Math.min(440,r.right-r.left-16)*Math.min(600,r.bottom-r.top-58);
 return regions.filter(r=>r.right-r.left>=210&&r.bottom-r.top>=100).sort((a,b)=>score(b)-score(a)||b.right-a.right||b.bottom-a.bottom)[0]||rect
}
// Find a gap in the caption's measured children before covering even a pixel of their text.
// The panel remains at the workspace right edge; only launcher margin and available height move.
function aiFloatingLauncherPlacement(rect,width,height,obstacles,pad=10){
 const gap=5,maxX=rect.right-pad-width,minX=rect.left+pad,maxY=rect.bottom-pad-height,minY=rect.top+pad;
 if(maxX<minX||maxY<minY)return {bottom:rect.bottom,rightMargin:0};
 const visible=obstacles.filter(o=>aiFloatingArea(o)>0).map(o=>({left:o.left-gap,right:o.right+gap,top:o.top-gap,bottom:o.bottom+gap}));
 const fits=(x,y)=>x>=minX&&x<=maxX&&y>=minY&&y<=maxY&&!visible.some(o=>x<o.right&&x+width>o.left&&y<o.bottom&&y+height>o.top);
 const ys=[maxY,...visible.map(o=>o.top-height).filter(y=>y<=maxY&&y>=minY)].sort((a,b)=>b-a);
 for(const y of ys){
  const xs=[maxX,...visible.flatMap(o=>[o.left-width,o.right]).filter(x=>x>=minX&&x<=maxX)].sort((a,b)=>b-a);
  for(const x of xs)if(fits(x,y))return {bottom:y+height+pad,rightMargin:maxX-x};
 }
 return {bottom:rect.bottom,rightMargin:0}
}
function layoutAiFloating(){
 const u=aiFloatingUi;if(!u)return;
 const viewport=aiFloatingRect(),base=aiFloatingRect(document.getElementById('canvasArea'));
 // Mobile reading views may scroll the preview outside the viewport. Keep launcher reachable.
 const rect=base.right-base.left<220||base.bottom-base.top<220?viewport:base;
 const floating=[...document.querySelectorAll('#floatDock:not([hidden])>.workspacePanel:not([hidden])')].map(aiFloatingRect);
 const target=aiFloatingAvailable(rect,floating);
 
 for(const [k,v] of Object.entries({left:target.left,top:target.top,width:target.right-target.left,height:target.bottom-target.top}))u.root.style[k]=Math.max(0,Math.round(v))+'px';
 const caption=[...document.querySelectorAll('#preview .caption > *')].map(aiFloatingRect).filter(o=>aiFloatingArea(o)>0);
 const launchBounds=u.launch.getBoundingClientRect(),width=u.launch.offsetWidth||launchBounds.width||launchBounds.right-launchBounds.left,height=u.launch.offsetHeight||launchBounds.height||launchBounds.bottom-launchBounds.top;
 const placement=aiFloatingLauncherPlacement(target,width,height,caption);
 u.root.style.height=Math.max(0,Math.round(placement.bottom-target.top))+'px';
 u.launch.style.marginRight=Math.max(0,Math.round(placement.rightMargin))+'px'
}
function scheduleAiFloatingLayout(){
 const u=aiFloatingUi;if(!u||u.raf)return;
 u.raf=requestAnimationFrame(()=>{u.raf=0;layoutAiFloating()})
}
function aiFloatingMount(){
 const u=aiFloatingUi;if(!u||!u.open)return;
 if(u.database!==db||!u.content.childElementCount){u.database=db;u.content.replaceChildren();mountAiCustomize(u.content,{retainScope:true})}
}
function setupAiFloating(){
 const area=document.getElementById('canvasArea');if(!area||!document.body?.append||!document.documentElement?.clientWidth||!db)return null;
 if(aiFloatingUi){
  if(aiFloatingUi.database&&aiFloatingUi.database!==db){aiFloatingUi.content.replaceChildren();aiAbortProvider();aiAssistantSession=aiAssistantDefaults();aiFloatingUi.database=null}
  if(aiFloatingUi.anchor!==area){aiFloatingUi.observer?.disconnect();aiFloatingUi.anchor=area;aiFloatingUi.observer?.observe(area)}
  aiFloatingMount();scheduleAiFloatingLayout();return aiFloatingUi
 }
 const root=document.createElement('div'),launch=document.createElement('button'),panel=document.createElement('div'),head=document.createElement('div'),heading=document.createElement('strong'),close=document.createElement('button'),content=document.createElement('div');
 root.id='hudAiFloating';root.className='hud-ai-floating';
 launch.type='button';launch.className='hud-ai-launch';launch.textContent='✦ AI assistant';launch.setAttribute('aria-controls','hudAiPanel');launch.setAttribute('aria-expanded','false');
 panel.className='hud-ai-panel';panel.id='hudAiPanel';panel.hidden=true;panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','false');panel.setAttribute('aria-labelledby','hudAiTitle');
 head.className='hud-ai-head';heading.id='hudAiTitle';heading.textContent='AI edit assistant';heading.tabIndex=-1;
 close.type='button';close.className='hud-ai-close';close.textContent='Minimize';close.setAttribute('aria-label','Minimize AI assistant');
 content.className='hud-ai-body';head.append(heading,close);panel.append(head,content);root.append(panel,launch);document.body.append(root);
 const u=aiFloatingUi={root,launch,panel,heading,content,open:false,database:null,anchor:area,observer:null,dockObserver:null,raf:0,returnFocus:null};
 launch.addEventListener('click',()=>u.open?closeAiFloating():openAiFloating());
 close.addEventListener('click',()=>closeAiFloating());
 root.addEventListener('keydown',e=>{if(e.key==='Escape'&&u.open){e.preventDefault();closeAiFloating()}e.stopPropagation()});
 if(typeof ResizeObserver==='function'){u.observer=new ResizeObserver(scheduleAiFloatingLayout);u.observer.observe(area)}
 const floatDock=document.getElementById('floatDock');
 if(floatDock&&typeof MutationObserver==='function'){u.dockObserver=new MutationObserver(scheduleAiFloatingLayout);u.dockObserver.observe(floatDock,{attributes:true,attributeFilter:['style','hidden'],childList:true,subtree:true})}
 // Escape works even after clicking the navigation or another editor control. Do not steal
 // Escape from an actual modal dialog, and leave outside focus where it already is.
 window.addEventListener('keydown',e=>{if(e.key!=='Escape'||!u.open||document.querySelector?.('dialog[open]'))return;
  e.preventDefault();e.stopPropagation();closeAiFloating({restoreFocus:u.root.contains(document.activeElement)})
 },true);
 window.addEventListener('resize',scheduleAiFloatingLayout,{passive:true});window.addEventListener('scroll',scheduleAiFloatingLayout,{capture:true,passive:true});window.visualViewport?.addEventListener('resize',scheduleAiFloatingLayout,{passive:true});
 layoutAiFloating();return u
}
function openAiFloating(){
 const u=setupAiFloating();if(!u)return;
 if(!u.open)u.returnFocus=document.activeElement;
 u.open=true;u.panel.hidden=false;u.launch.setAttribute('aria-expanded','true');u.launch.textContent='✦ AI assistant';
 aiFloatingMount();layoutAiFloating();u.heading.focus({preventScroll:true})
}
function closeAiFloating({restoreFocus=true}={}){
 const u=aiFloatingUi;if(!u?.open)return;
 u.open=false;u.panel.hidden=true;u.launch.setAttribute('aria-expanded','false');
 const old=u.returnFocus;u.returnFocus=null;if(!restoreFocus)return;
 // Opening via Quick Customize returns focus to that button if it still exists.
 const back=old?.isConnected&&!u.panel.contains(old)&&typeof old.focus==='function'?old:u.launch;
 back.focus({preventScroll:true})
}
function mountAiFloatingShortcut(host){
 const card=el('section',null,'quick-card');
 card.append(el('h2','AI edit assistant'),hint('The assistant stays open while you edit any page. Prepare a local prompt, paste a JSON plan, and review changes before applying.'),btn('Open AI assistant',()=>openAiFloating(),'wide'));
 host.append(card)
}

// Opt-in native runtime HUD shortcuts. Uses ordinary generated buttons and GameMenu
// registration. No config, injected code, popup command, or automatic game action.
const inGameCustomizeActions=[
 ['MINIMAL HUD','toggle cl_hud_minmode 0 1'],
 ['3D PORTRAIT','toggle cl_hud_playerclass_use_playermodel 0 1'],
 ['DAMAGE NUMBERS','toggle hud_combattext 0 1'],
 ['NUMERIC PING','toggle tf_scoreboard_ping_as_text 0 1'],
 ['CLASS ICONS','toggle tf_scoreboard_alt_class_icons 0 1'],
 ['RELOAD HUD','hud_reloadscheme'],
 ['ADV. OPTIONS','opentf2options']
];
let inGameCustomizePage='Pause';
function inGameCustomizeKnownActions(){
 return inGameCustomizeActions.map(([label,cmd])=>{
  const action=commands.findIndex(c=>c[1]===cmd&&!c[3]);
  if(action<0||action===custom)throw Error('This TF2 action is unavailable: '+label);
  return {label,action,cmd}
 })
}
function inGameCustomizeExisting(design,page){
 return new Set(design.buttons.filter(b=>buttonPageOf(b)===page&&!b.popup).map(b=>b.action))
}
function inGameCustomizeOverlap(a,b){
 return Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y))
}
function inGameCustomizeViewport(design){
 const match=/^(\d+)x(\d+)$/.exec(design.screen||'');
 if(!match||+match[1]<=0||+match[2]<=0)throw Error('Choose a valid HUD preview resolution.');
 return +match[1]*240/+match[2]
}
// Pure plan: no changes to design, DOM, source resources or game. Optional blockers
// use the same centered X/480-unit Y coordinate system as ordinary Studio buttons.
function inGameCustomizePlan(design,page,extraBlockers=[]){
 if(!design||!Array.isArray(design.buttons)||!['Menu','Pause'].includes(page))throw Error('Select Main Menu or Pause Menu.');
 const actions=inGameCustomizeKnownActions(),existing=inGameCustomizeExisting(design,page),pending=actions.filter(a=>!existing.has(a.action));
 if(!pending.length)return {buttons:[],existing:actions.length,overlap:0};
 if(design.buttons.length+pending.length>32)throw Error('Not enough room: this HUD supports 32 custom buttons total. Remove unused buttons first.');
 const half=inGameCustomizeViewport(design),columns=Math.min(3,pending.length),w=112,h=24,gap=5,rows=Math.ceil(pending.length/columns);
 const width=columns*(w+gap)-gap,height=rows*(h+gap)-gap;
 const xmin=Math.ceil(-half)+8,xmax=Math.floor(half-width)-8,ymin=12,ymax=480-height-12;
 if(xmax<xmin||ymax<ymin)throw Error('The preview is too small for these controls.');
 const occupied=[...design.buttons.filter(b=>buttonPageOf(b)===page&&b.show),...extraBlockers].filter(b=>[b.x,b.y,b.w,b.h].every(Number.isFinite)&&b.w>0&&b.h>0);
 const desiredX=Math.max(xmin,Math.min(xmax,Math.round(-width/2))),desiredY=Math.max(ymin,Math.min(ymax,350));
 const candidates=(lo,hi,preferred)=>[...new Set([preferred,lo,hi,...Array.from({length:Math.floor((hi-lo)/12)+1},(_,i)=>lo+i*12)])];
 let best=null;
 for(const x of candidates(xmin,xmax,desiredX))for(const y of candidates(ymin,ymax,desiredY)){
  const rects=pending.map((_,i)=>({x:x+(i%columns)*(w+gap),y:y+Math.floor(i/columns)*(h+gap),w,h}));
  const overlap=rects.reduce((sum,r)=>sum+occupied.reduce((n,b)=>n+inGameCustomizeOverlap(r,b),0),0),distance=Math.abs(x-desiredX)+Math.abs(y-desiredY);
  if(!best||overlap<best.overlap||overlap===best.overlap&&distance<best.distance)best={rects,overlap,distance}
 }
 if(!best)throw Error('No safe preview placement found.');
 const buttons=pending.map((a,i)=>({...newButton(a.action,best.rects[i].x,best.rects[i].y),...best.rects[i],label:a.label,action:a.action,cmd:'',scene:page,show:true}));
 return {buttons,existing:actions.length-pending.length,overlap:best.overlap}
}
function generateInGameCustomizeButtons(design,page,extraBlockers=[]){return inGameCustomizePlan(design,page,extraBlockers).buttons}
function inGameCustomizeNativeBlockers(page){
 if(!globalThis.__studioAssetPack)return [];
 const half=inGameCustomizeViewport(S),out=[];
 for(const l of menu){
  if(!hasControl(l)||!nativeMenuHere(l,page))continue;
  const b=info(l);if(!nativeActionControl(b)||!visibleControl(b)&&!nativeMenuRuntimeVisibility(l))continue;
  const [x,y,w,h]=nativeMenuRect(l,page);
  if(w>0&&h>0&&w<half*1.5&&h<220&&x<W&&y<H&&x+w>0&&y+h>0)out.push({x:x-half,y,w,h})
 }
 return out
}
function addInGameCustomize(page){
 const plan=inGameCustomizePlan(S,page,inGameCustomizeNativeBlockers(page));
 if(!plan.buttons.length){noticeStudio('All seven HUD controls already exist on '+(page==='Pause'?'Pause Menu':'Main Menu')+'.');return}
 const first=S.buttons.length;
 change(()=>{S.buttons.push(...plan.buttons);validate(S,true)},'Added '+plan.buttons.length+' in-game HUD controls. Undo to remove the group.');
 // Navigate only when all new objects really entered the current design. The ordinary
 // group selection supports dragging/styling without inventing a separate runtime editor.
 const added=S.buttons.slice(first);
 if(added.length!==plan.buttons.length||!added.every((b,i)=>b===plan.buttons[i]))return;
 switchPage(page);
 if(scene===page){setPageSelection(added.map(b=>pageRef('Buttons',S.buttons.indexOf(b),b)).filter(Boolean));autosave()}
 if(plan.overlap)noticeStudio('Controls added. Some overlap this HUD’s existing buttons; move the selected group as needed.')
}
function mountInGameCustomize(host){
 const section=el('section',null,'quick-card'),page=inGameCustomizePage,actions=inGameCustomizeKnownActions(),existing=inGameCustomizeExisting(S,page);
 const count=actions.filter(a=>existing.has(a.action)).length;
 section.append(el('h2','In-game HUD controls'),hint('Add a small group of native menu buttons. Clicking them inside TF2 changes built-in settings; Studio itself never executes the commands or edits a running game.'),field('Place controls on',select([['Pause','Pause Menu'],['Menu','Main Menu']],page,v=>{inGameCustomizePage=v;render()})));
 const names=el('div',null,'grid');
 for(const a of actions)names.append(el('div',a.label+(existing.has(a.action)?' (already added)':''),'hint'));
 section.append(names);
 const add=btn(count===actions.length?'All controls already added':'Add '+(actions.length-count)+' HUD controls',()=>{try{addInGameCustomize(page)}catch(e){warn(e)}},'wide');
 add.disabled=count===actions.length;section.append(add,hint('Existing buttons—including hidden ones—stay unchanged. The new buttons use the same drag, style and undo controls as other menu buttons.'),hint('Toggle buttons do not show live game state. Reload HUD reloads supported layout/animation resources; restarting TF2 may still be necessary after changing its menus.'));
 host.append(section)
}


// First-class native customization hub; all choices edit the same design and normal export.
let quickCustomizeSection='palette';
const quickCustomizeSections=[['palette','Health / ammo / Uber'],['combat','Combat & chat'],['reticle','Crosshair & hitmarker'],['animation','Animations'],['variants','Imported HUD presets'],['design','Design presets A–D'],['ingame','In-game controls'],['ai','AI assistant']];
function quickPresetKey(slot){return storageKey+':quick-preset:'+slot}
function quickPresetLabels(){try{const data=JSON.parse(localStorage.getItem(storageKey+':quick-labels')||'{}');return data&&typeof data==='object'?data:{}}catch{return {}}}
async function saveQuickPreset(slot){
 if(moving||draft)throw Error('Finish the current edit before saving a design preset.');
 if(!['A','B','C','D'].includes(slot))throw Error('Invalid preset slot.');
 const key=quickPresetKey(slot),previous=await largeProject(key);
 if(previous&&!confirm('Replace design preset '+slot+' with the current design?'))return;
 validate(S,true);await largeProject(key,JSON.stringify(snapshot()));
 try{const labels=quickPresetLabels();labels[slot]=S.hudName+' · '+new Date().toLocaleDateString();localStorage.setItem(storageKey+':quick-labels',JSON.stringify(labels))}catch{}
 noticeStudio('Saved design preset '+slot+' in this browser.');render()
}
async function loadQuickPreset(slot){
 if(moving||draft)throw Error('Finish the current edit before loading a design preset.');
 if(!['A','B','C','D'].includes(slot))throw Error('Invalid preset slot.');
 const source=await largeProject(quickPresetKey(slot));if(!source)throw Error('Design preset '+slot+' is empty.');
 const design=JSON.parse(source);validate(design,true);
 change(()=>{S=design;clearPageSelection()},'Loaded design preset '+slot+'. Undo to restore.')
}
function mountQuickDesignPresets(host){
 const labels=quickPresetLabels(),section=el('section',null,'quick-card');section.append(el('h2','Design presets A–D'),hint('Save up to four independent design snapshots for this local asset source. These are editor snapshots, not the in-game loadout presets. Loading is one undoable edit; nothing is written to TF2.'));
 for(const slot of ['A','B','C','D']){
  const card=el('div',null,'sample');card.append(title('Preset '+slot),hint(labels[slot]||'Not saved here yet.'),row(btn('Save current',()=>saveQuickPreset(slot).catch(warn)),btn('Load preset',()=>loadQuickPreset(slot).catch(warn))));section.append(card)
 }
 host.append(section)
}
function mountQuickCustomize(host){
 const wrap=el('div',null,'quick-wrap');
 wrap.append(el('h2','Quick Customize'),hint('Fast native settings for this stock or imported HUD. Every mapped change participates in Undo, autosave and the normal HUD ZIP export. Missing or engine-controlled features are labeled instead of pretending they work.'));
 const menuBar=el('div',null,'quick-categories');
 for(const [id,label] of quickCustomizeSections){const b=btn(label,()=>{quickCustomizeSection=id;render()},quickCustomizeSection===id?'active':'');b.setAttribute('aria-pressed',String(quickCustomizeSection===id));menuBar.append(b)}
 wrap.append(menuBar,row(btn('View Gameplay',()=>switchPage('Gameplay')),btn('View Main Menu',()=>switchPage('Menu'))));
 const body=el('div',null,'quick-body');
 if(quickCustomizeSection==='palette')mountQuickPalette(body);
 else if(quickCustomizeSection==='combat')mountQuickCombat(body);
 else if(quickCustomizeSection==='reticle')mountQuickReticle(body);
 else if(quickCustomizeSection==='animation')mountQuickAnimations(body);
 else if(quickCustomizeSection==='variants'){if(!mountQuickVariants(body))body.append(el('h2','Imported HUD presets'),hint('No validated local native variants are included in this asset source. Re-select the installed HUD to discover available local presets.'));mountNativeSpeedometer(body)}
 else if(quickCustomizeSection==='ingame')mountInGameCustomize(body);
 else if(quickCustomizeSection==='ai')mountAiFloatingShortcut(body);
 else mountQuickDesignPresets(body);
 wrap.append(body);host.append(wrap)
}

function drawMenu(cleanView){
 if(scene==='Pause'){drawGame(true);showGraphics('Pause')}else{
   if(globalThis.__studioAssetPack)drawNativeMenuBackdrop();else if(usesShowcaseMap())cover(art.stage,-W*.62,-H*.89,W*2.24,H*2.24);else box(0,0,W,H,'#252421');
   if(S.menuAnimation){const animated=animatedTextureImage('vgui/'+S.menuAnimation);if(animated)ctx.drawImage(animated,0,0,W,H)}
   if(!S.showPlayers||isStock())showGraphics('Menu');
 const active=tab==='Players'&&!cleanView;
   if(S.showPlayers)for(const i of [1,3,0,4,2]){
  const rear=i===1||i===3,sz=rear?106:124,x=W/2+[-186,-78,0,78,186][i]-sz/2,y=rear?97:220;
  const n=S.slots[i];
  if(n){
   box(x-2,y-2,sz+4,sz+4,'#141311');cover(art[n],x,y,sz,sz);box(x,y+sz-21,sz,21,'#141313ed');text(db.names[n].toUpperCase(),x+sz/2,y+sz-10,13,'#fff2e3');
  }else if(active){box(x,y,sz,sz,'#161617b0');text('+',x+sz/2,y+sz/2,24)}
  if(!cleanView&&(n||active))hit('Players',i,x,y,sz,sz,active&&i===sel);
 }
   if(S.showPlayers&&!isStock())showGraphics('Menu');}
 if(globalThis.__studioAssetPack)drawNativeMenu(cleanView);else menu.forEach((l,i)=>{
  if(!nativeHere(i)||i===8&&!(tab==='Menu & pause'&&sel===8))return;
  const b=info(l);if(!visibleControl(b)&&i<6)return;
  const rect=pos(l),[x,y,w,h]=rect;
  if(i===8){
   box(...rect,css(val(b,'bgcolor_override')));
   const header=findBlock(b,'MOTD_HeaderContainer');
   if(visibleControl(header))box(...localRect(header,rect),css(val(header,'bgcolor_override')));
   const title=findBlock(b,'MOTD_TitleLabel');
   if(visibleControl(title))hudLabel(title,'TF2 Blog',localRect(title,rect));
   for(const name of ['MOTD_CloseButton','MOTD_URLButton']){
    const button=findBlock(b,name);if(visibleControl(button))drawButton(button,localRect(button,rect),'Read more')
   }
  }else if(!i){
   const button=findBlock(b,'MOTD_ShowButtonPanel_SB');
   if(visibleControl(button))drawButton(button,localRect(button,rect))
  }else drawButton(b,rect,l[4]);
  if(!cleanView)hit('Menu & pause',i,x,y,w,h,tab==='Menu & pause'&&sel===i)
 });
 S.buttons.forEach((b,i)=>{
  if(!b.show||!here(b))return; b=buttonAppearance(b);
  const x=b.x+W/2,y=b.y,over=!cleanView&&hover===i;
  box(x,y,b.w,b.h,css(rgb(over?b.hover:b.bg,b.alpha)));
  if(b.edge){const e=b.edge;ctx.lineWidth=e;ctx.strokeStyle=css(rgb(b.border,b.edgeAlpha));ctx.strokeRect(x+e/2,y+e/2,b.w-e,b.h-e)}
  const ip=iconPos(b);if(hasIcon(b))paintIcon(ctx,b,x+ip.x,y+ip.y,ip.size);
  if(b.display!=='icon')text(b.label,ip.inset?x+ip.inset:x+b.w/2,y+b.h/2,fontHeight(b.font,16)*.88,css(rgb(over?b.over:b.fg,b.textAlpha)),Math.max(1,b.w-4-b.edge*2-ip.inset),ip.inset?'left':'center');
  if(!cleanView)hit('Buttons',i,x,y,b.w,b.h,tab==='Buttons'&&sel===i)
 });
}
function draw(cleanView=false){
 if(!db||!art.stage||specialEditorTabs.includes(tab))return;
 const [w,h]=S.screen.split('x').map(Number);if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}
 $('preview').style.setProperty?.('--aspect',w/h);W=w*480/h;scale=h/480;hits=[];ctx.setTransform(scale,0,0,scale,0,0);box(0,0,W,H,'#151616');
 const match=scene==='Gameplay';
 if(match)drawGame(cleanView);else if(contextPage(scene))drawContextPage(cleanView);else if(stockPages[scene])drawStockPage(cleanView);else{drawMenu(cleanView);previewPopup()}
 if(!cleanView){drawGrid();if(pageSelection!==null)drawPageSelectionOutlines();else if(tab==='Layers')selectedOutline();drawAlignment();drawHandles()}
 if(!cleanView&&guide){box(W/2,0,.5,H,'#ffda5e99');box(0,H/2,W,.5,'#ffda5e99');line(12,12,W-24,H-24,'#ffffff66')}
 $('units').textContent=Math.round(W)+' × 480 units · Check layout';
 $('desc').textContent=match?'Sample '+(mode==='KOTH'?'King of the Hill':mode==='CTF'?'Capture the Flag':'timed round')+' · '+team+' '+db.names[role]+' · Static HUD with sample match data':stockPages[scene]?editableScreens[scene]:pause?'Pause preview over a sample match. Linked controls are shared.':!S.showPlayers?globalThis.__studioAssetPack?globalThis.__studioAssetPack.menuPreviewVersion===2?'Native menu preview from '+(globalThis.__studioAssetPack.profileLabel||'your local resources')+(nativeMenuImported()?'. Uses installed textures and inherited layout. Supported native animations preview locally; unavailable live panels are samples.':'. Live services and character state are samples.'):'Older asset pack: choose Asset pack to refresh local menu art and native resources.':'Player displays off. TF2 supplies its normal menu background; the editor uses a neutral sample.':usesShowcaseMap()?'Class portraits show showcase slots. TF2 renders live equipped models.':'Stock model preview without the custom showcase map.';
}
const left=$('layers'),right=$('inspect'),detail=$('detail');
function range(obj,k,label,min=0,max=100,suffix='%'){
 const out=el('span',label+'  '+obj[k]+suffix);
 const prev=snapshot(),r=input(obj[k],()=>{remember(prev);render()},'range',min,max);
 r.oninput=()=>{obj[k]=+r.value;out.textContent=label+'  '+r.value+suffix;draw()};
 return add(el('label'),out,r)
}
function color(obj,k,t){
 const c=input(obj[k],v=>change(()=>obj[k]=v),'color');
 const v=input(obj[k],v=>change(()=>{if(!/^#[a-f0-9]{6}$/i.test(v))throw Error('Use #RRGGBB.');obj[k]=v}));
 return add(el('label',t),add(el('div',null,'pick'),c,v));
}
function chooseLayer(i){
 pageSelection=null;sel=i;
 if(tab==='Loadout'&&list()[i]?.[3]==='classButton')role=list()[i][6];
 if(tab==='Gameplay'){
  if(game[i][4])role=game[i][4];
  if(i===13)mode='KOTH';else if(i===18||i===14)mode='CTF';else if(i===5)mode='Round';
 }
 if(tab==='Menu & pause'&&!nativeHere(i))scene=i===6||i===7?'Pause':'Menu';
 render();
}
function indexList(items,fn,selected=sel){
 const parent=el('div',null,'list');
 items.forEach((v,i)=>{const a=btn('',e=>tab==='Buttons'&&fn===chooseLayer?selectObject(i,e.shiftKey):fn(i),i===selected||tab==='Buttons'&&extraSelection.includes(S.buttons[i])?'active':'');if(v instanceof Node)a.append(v);else a.textContent=v;parent.append(a)});
 return parent
}
function buttonPage(){
 const b=S.buttons[sel];
 if(!b){right.append(hint('Add a button to assign a command.'));return}
 const edit=(k,v)=>change(()=>b[k]=v);
 if(b.x < -W/2||b.x+b.w>W/2||b.y+b.h>480)right.append(hint('This button crosses the screen edge. Move it inside before export.'));
 const search=input('',()=>{});search.placeholder='Find a command';
 const choose=select(commands.map((a,i)=>[i,a[0]]),b.action,v=>change(()=>{b.action=+v;if(+v!==custom&&(commands.some(a=>a[0].toUpperCase()===b.label)))b.label=commands[+v][0].toUpperCase()}));
 search.oninput=()=>{for(const opt of choose.options)opt.hidden=!commands[+opt.value].join(' ').toLowerCase().includes(search.value.toLowerCase())};
 const name=input(b.label,v=>{if(clean(v,48))edit('label',v);else{render();warn('Use 1 to 48 characters without quotes.')}});
 const code=el('div',null,'file sample');
 function update(){try{code.textContent=action(b)}catch(e){code.textContent=e.message}}
 update();
 add(right,el('h2','Button'),field('Name',name));popupEditor(b);if(!b.popup){add(right,field('Action',search),choose,hint(commands[b.action][2]));
 if(b.action===custom){const cmd=input(b.cmd,v=>edit('cmd',v));cmd.placeholder='e.g. my_queue_alias';right.append(field('Console command or alias',cmd))}
 right.append(code)}iconControls(b,edit);
 const number=(l,k,min,max)=>field(l,input(b[k],v=>edit(k,v),'number',min,max));
 right.append(title('Placement'),grid(number('X from center','x',-1200,1200),number('Y from top','y',0,479),number('Width','w',24,1200),number('Height','h',12,200)),
 field('Typeface',select(fonts(),b.font,v=>edit('font',v))),title('Appearance'),
 grid(color(b,'bg','Fill'),color(b,'fg','Text'),color(b,'hover','Hover fill'),color(b,'over','Hover text')),
 range(b,'alpha','Fill opacity'),range(b,'textAlpha','Text opacity'),grid(color(b,'border','Border'),number('Thickness','edge',0,5)),range(b,'edgeAlpha','Border opacity'),
 row(btn(b.show?'Hide':'Show',()=>edit('show',!b.show)),btn('Duplicate',()=>change(()=>{if(S.buttons.length>=32)throw Error('Maximum 32 buttons.');sel=S.buttons.length;S.buttons.push({...cloneButton(b),y:Math.max(0,b.y-b.h-6)})}))),
 btn('Remove button',()=>change(()=>{S.buttons.splice(sel,1);sel=Math.max(0,sel-1)}),'wide danger'));
 const over=btn('Preview hover',()=>{hover=hover===sel?-1:sel;draw();over.classList.toggle('active',hover===sel)});
 detail.append(row(over,btn('Arrange along bottom',()=>change(()=>{
  const a=S.buttons.filter(x=>x.show&&here(x)),width=a.reduce((n,x)=>n+x.w,0)+6*(a.length-1);
  if(width>W-12)throw Error('These buttons are too wide for one row.');
  let x=-Math.round(width/2);for(const v of a){v.x=x;v.y=468-v.h;x+=v.w+6}
 })),btn('Center selected',()=>edit('x',-Math.round(b.w/2)))));
 detail.append(hint('Drag buttons on the canvas. Their actions run only in TF2. Set border thickness above zero to show the border.'));
 const tools=el('div',null,'actions');for(const [i,a] of commands.entries()){const n=btn('',()=>{choose.value=i;choose.onchange()});n.append(el('strong',a[0]),el('span',a[2]));tools.append(n)}
 const q=input('',()=>{});q.placeholder='Search actions and descriptions';q.oninput=()=>[...tools.children].forEach((e,i)=>e.hidden=!commands[i].join(' ').toLowerCase().includes(q.value.toLowerCase()));
 if(!b.popup)detail.append(el('h2','Command library'),q,tools);
}
function players(){
 left.append(modeChoice());
 left.append(title('Podium positions'),indexList(positions,chooseLayer));
 right.append(el('h2',positions[sel]),hint('Choose a class or clear this position.'),indexList(db.names.map((n,i)=>{
 const r=el('div',null,'person');if(i)r.append(art[i].cloneNode());r.append(document.createTextNode(n||'Empty'));return r}),i=>change(()=>S.slots[sel]=i),S.slots[sel]));
 const bar=el('div',null,'roster');
 positions.forEach((p,i)=>bar.append(field(p,select(db.names.map((n,j)=>[j,n||'Empty']),S.slots[i],v=>change(()=>{sel=i;S.slots[i]=+v})))));
 detail.append(bar,row(btn('Swap left',()=>swap(-1)),btn('Swap right',()=>swap(1)),btn('Shuffle',()=>change(()=>{const ids=[1,2,3,4,5,6,7,8,9];S.slots=S.slots.map(()=>ids.splice(Math.floor(Math.random()*ids.length),1)[0])})),btn('Reset lineup',()=>change(()=>S.slots=[...defaults]))),hint(!S.showPlayers?'Player displays are disabled. The exported HUD does not start or include the custom showcase map. Your positions are retained.':isStock()?'Stock mode uses the original class models and weapons without the showcase map.':'The live stage samples your equipped gear at startup. Repeated classes share their preset.'));
 function swap(d){change(()=>{let j=(sel+d+5)%5;[S.slots[sel],S.slots[j]]=[S.slots[j],S.slots[sel]];sel=j})}
}
function menuAnimationTarget(){
 if(!globalThis.__studioAssetPack||!nativeMenuImported())return null;
 const b=findBlock(tree(MAIN),'Background');
 if(!b||!visibleControl(b)||!val(b,'image'))return null;
 return nativeActionRow(MAIN,b,'image','image','Native menu background material')
}
function applyMenuAnimation(frames,fps,target){
 if(target&&file(target.file)!==target.source)throw Error('The native background changed. Reopen its inspector before applying.');
 const id=registerAnimatedTexture(frames,fps);
 if(target){setNativeActionValue(target,id);S.menuAnimation=''}else S.menuAnimation=id;
 S.mode='stage';checkAnimatedTextures(S);checkVisualUploads(S)
}
function background(){
 left.append(modeChoice());
 left.append(title('Scene'),indexList(['Default menu / showcase','Custom background','Photo overlay'],i=>{if(i&&!S.image){requested=i;$('photo').click()}else change(()=>{S.mode=['stage','photo','overlay'][i];S.menuAnimation='';checkAnimatedTextures(S)})},['stage','photo','overlay'].indexOf(S.mode)));
 const upload=btn(S.image?'Replace image':'Choose image',()=>{requested=S.mode==='overlay'?2:1;$('photo').click()},'wide');
 right.append(el('h2','Menu background'),hint('PNG, JPEG or WebP. The image stays on this device.'),upload);
 const animationTarget=menuAnimationTarget(),animationMaterial=S.menuAnimation||animationTarget?.value||'';
 mountAnimationImport(right,{label:'Animated menu background',material:animationMaterial,apply:(frames,fps)=>change(()=>applyMenuAnimation(frames,fps,animationTarget),'Animated native menu background applied.')});
 if(S.menuAnimation)right.append(btn('Remove animated background',()=>change(()=>{S.menuAnimation='';checkAnimatedTextures(S)}),'wide danger'));
 else if(animationTarget&&animatedTextureId(animationTarget.value)&&S.animatedTextures?.[animatedTextureId(animationTarget.value)])right.append(btn('Restore imported background',()=>change(()=>{restoreNativeAction(animationTarget);checkAnimatedTextures(S)}),'wide'));
 if(S.image){
  right.append(field('Fill mode',select([['cover','Fill and crop'],['contain','Fit inside'],['stretch','Stretch'],['center','Original size'],['tile','Tile']],S.fit,v=>change(()=>S.fit=v))),range(S,'panX','Horizontal focus'),range(S,'panY','Vertical focus'),range(S,'dim','Darken'),color(S,'matte','Empty space'));
  if(S.mode==='overlay')right.append(range(S,'opacity','Image opacity'));
  right.append(btn('Remove image',()=>change(()=>{S.mode='stage';S.image=''}),'wide danger'))
 }
 detail.append(el('h2','How the background works'),hint('A custom background is exported independently of player displays. Off leaves normal TF2 menu startup without the custom map. Stock models also need no map. Equipped showcase uses the custom stage; photo overlay blends over it.'),hint('Static image crop is baked at the target resolution. Animated frames retain alpha and use native image-panel bounds; static crop settings do not change them.'));
}
function fonts(){return [...new Set(['HudFont_body',...childBlocks(findBlock(tree(SCHEME),'Fonts')).map(b=>b.name)])]}
function props(f,b,keys){return advancedEditorTab(tab)&&tab!=='Customize'?rawNativeProps(f,b,keys):friendlyNativeProps(f,b,keys,rawNativeProps)}
function rawNativeProps(f,b,keys){
 const fields=el('div',null,'grid');
 for(const k of keys){
  const v=val(b,k,k==='fgcolor_override'?val(b,'fgcolor'):''),fn=x=>change(()=>patch(f,b,{[k]:x}));
  const c=k==='visible'?select([['1','Visible'],['0','Hidden']],v||'1',fn):k==='font'?select([...new Set([v,...fonts()])],v,fn):input(v,fn);
  const name=({xpos:'X',ypos:'Y',wide:'Width',tall:'Height',visible:'Visibility',font:'Font',labeltext:'Text',zpos:'Depth',
   bgcolor_override:'Background color',fgcolor_override:'Text color',defaultFgColor_override:'Text color',
   defaultBgColor_override:'Button fill',armedBgColor_override:'Hover fill',armedFgColor_override:'Hover text',
   infocus_bgcolor_override:'Focused fill',outoffocus_bgcolor_override:'Unfocused fill',titlebarfgcolor_override:'Title color',
   titlebarbgcolor_override:'Title bar fill',class_ypos:'Class row Y',class_xdelta:'Class gap',class_wide_min:'Rest width',class_tall_min:'Rest height',
   class_wide_max:'Hover width',class_tall_max:'Hover height',item_ypos:'First row Y',item_ydelta:'Row spacing',item_backpack_offcenter_x:'Grid X from center',item_backpack_xdelta:'Column gap',item_backpack_ydelta:'Row gap',item_xpos_offcenter_a:'Left X from center',
   item_xpos_offcenter_b:'Right X from center',selectlabely_default:'Default Y',selectlabely_onchanges:'Pending changes Y'})[k]||k;
  if(/color(?:_override)?$/i.test(k)||k.startsWith('color_')){
   const picker=input(asHex(v),x=>fn(rgb(x,schemeAlpha(v)/255*100)),'color');
   picker.setAttribute('aria-label',name+' picker');fields.append(field(name,add(el('span',null,'pick'),picker,c)))
  }else fields.append(field(name,c))
 }
 return fields
}
function inspectNativeLayerOptions(l){
 if(!hasControl(l))return;inspectNativeActions(l);
 const artRows=nativeButtonArtRows(l),direct=nativeActionLocator(tree(l[1]),info(l));
 if(artRows.some(r=>r.kind==='glyph'||JSON.stringify(r.path)!==JSON.stringify(direct)||!stockImageFields(l).some(k=>k.toLowerCase()===r.key.toLowerCase())))inspectNativeButtonArt(l)
}
function inspectLayer(){
 const gameTab=tab==='Gameplay',data=list(),l=data[sel],f=l[1];
 if(!hasControl(l))return missingControl(l);
 const b=info(l);
 const fixed=gameTab&&['cross','damage'].includes(l[3]);
 const runtime=gameTab&&['target','timer'].includes(l[3]),runtimeMenuVisibility=!gameTab&&globalThis.__studioAssetPack&&nativeMenuRuntimeVisibility(l);
 right.append(el('h2',(gameTab?gameNames:stockNames)[sel]),propertySource(f,importedNativeBackground(l)?.id||l[2]),
  props(f,b,fixed?['visible']:l[3]==='target'?['ypos','tall']:['xpos','ypos','wide','tall','zpos',...(runtime||runtimeMenuVisibility||gameBackgroundLayer(l)||l[3]==='meterBg'?[]:['visible'])]));
 if(gameTab&&gameplayPinnedLayer(l))right.append(hint('This native HUD panel is pinned to another source control; edit its signed offsets or the anchor in the resource inspector. Independent canvas movement is disabled.'));
 if(runtimeMenuVisibility)right.append(hint('Visibility is controlled by TF2: this button appears in the applicable Main or Pause state.')); 
 if(!gameTab&&globalThis.__studioAssetPack){const moveHint=nativeMenuMoveHint(l);if(moveHint)right.append(hint(moveHint))} 
 if(!gameTab&&globalThis.__studioAssetPack&&l[3]==='nativeImage'){inspectImages(l);inspectDecoration(l)}
 mountNativeTypography(right,l);
 if(!gameTab)inspectNativeLayerOptions(l);
 if(!gameTab&&l[3]!=='nativeImage'&&![0,3,5,8].includes(sel))right.append(props(f,b,['labeltext','font','defaultBgColor_override']));
 if(advancedProperties)right.append(hint('Use c-40 for 40 units left of center, r60 for 60 from the far edge and f0 for full size.'),btn('Inspect resource',()=>openRes(f,importedNativeBackground(l)?.id||l[2]),'wide'));
 if(gameTab){
  if(gameBackgroundLayer(l))inspectGameBackground(l);else inspectParentBackground(l);
  if(l[3]==='meterBg')inspectDecoration(l);
  inspectMeterLayer(l);inspectNativeGameExtras(l);if(l[3]==='speedometer')mountNativeSpeedometer(right);
  if(l[3]==='class'&&importedGameplay())right.append(field('Class display sample',select([['model','3D game model (not rendered)'],['portrait','2D native class icon']],gameClassPreview,v=>{gameClassPreview=v;render();autosave()})),hint('TF2 controls this choice with cl_hud_playerclass_use_playermodel. The editor cannot render your equipped 3D model; switching this preview does not alter game settings.'));
  const preview=(fn)=>v=>{fn(v);render();autosave()};
  const controls=row(field('Class',select(db.names.slice(1).map((s,i)=>[i+1,s]),role,preview(n=>{role=+n;sel=0}))),
   field('Team',select(['RED','BLU'],team,preview(v=>team=v))),
   field('Mode',select([['CTF','Capture the Flag'],['Round','Timed round'],['KOTH','King of the Hill']],mode,preview(v=>{mode=v;sel=v==='CTF'?18:v==='KOTH'?13:5}))),
   field('Health',select(['Full','Low','Overheal'],healthState,preview(v=>healthState=v))));
  if(mode==='CTF')controls.append(field('Teams',select([[6,'6v6'],[12,'12v12']],teamSize,preview(v=>teamSize=+v))));
  detail.append(controls);layoutPresetPanel();
  const fields={
   health:[[pfile,'PlayerStatusHealthValue','Health number'],[pfile,'PlayerStatusMaxHealthValue','Maximum health']],
   ammo:[[afile,'AmmoInClip','Clip'],[afile,'AmmoInReserve','Reserve'],[afile,'AmmoNoClip','Ammo without clip']],
   timer:[[f,'TimePanelValue','Timer number']],
   medic:[[medicFile,'ChargeLabel','Charge label'],[medicFile,'ChargeMeter','Charge bar']],
   meter:[[f,'ItemEffectMeterLabel','Meter label'],[f,'ItemEffectMeter','Meter bar']],
   metal:[[UI+'hudaccountpanel.res','AccountValue','Metal count']],
   shield:[[UI+'huddemomancharge.res','ChargeMeter','Charge bar']],
   bow:[[UI+'hudbowcharge.res','ChargeMeter','Charge bar']],
   disguise:[[UI+'disguisestatuspanel.res','DisguiseNameLabel','Name'],[UI+'disguisestatuspanel.res','WeaponNameLabel','Weapon']],
   pipes:[[pipesFile,'NumPipesLabel','Stickybomb number']],
   koth:[[kothFile,'BlueTimer','BLU timer'],[kothFile,'RedTimer','RED timer']],
   flag:[[flagFile,'BlueScore','BLU score'],[flagFile,'RedScore','RED score'],[flagFile,'PlayingTo','Playing to']]
  };
  for(const [id,n,name] of (meterKinds.includes(l[3])?[]:fields[l[3]]||[])){
   const a=findBlock(tree(id),n);
   if(a)right.append(title(name),props(id,a,n.endsWith('Timer')||n.endsWith('Meter')?layoutKeys:labelKeys));
  }
  if(l[3]==='health')right.append(title('Health effects'),props(f,b,['HealthBonusPosAdj','HealthDeathWarning','HealthDeathWarningColor']));
  if(l[3]==='teams'){
   const style=findBlock(b,'playerpanels_kv');
   right.append(title('Team spacing'),props(f,b,['team1_base_x','team2_base_x','max_size','6v6_gap','12v12_gap','team1_max_expand','team2_max_expand']));
   if(style)right.append(title('Player colors'),props(f,style,['color_portrait_bg_blue','color_portrait_bg_red','color_bar_health_high','color_bar_health_med','color_bar_health_low']))
  }
  if(l[3]==='feed')right.append(title('Notices'),props(f,b,['MaxDeathNotices','LineHeight','LineSpacing','RightJustify','TextFont','TeamBlue','TeamRed','IconColor','BaseBackgroundColor']));
  if(l[3]==='target')detail.append(hint('Drag vertically. TF2 centers the panel and fits its width to the player name.'));
  else if(l[3]==='cross')detail.append(hint('Stock weapon reticle is controlled by TF2. Quick Customize adds an optional native HUD overlay or edits existing glyphs.'),btn('Crosshair & hitmarker settings',()=>{quickCustomizeSection='reticle';go('Customize')},'wide'));
  else if(meterKinds.includes(l[3]))detail.append(hint('Choose the weapon/item variant in Properties. Preview values are samples; TF2 supplies actual charge and counts.'));
  else if(fixed)detail.append(hint('TF2 positions damage numbers over the target.'));
  else detail.append(hint('Drag visible panels to move them. TF2 controls live values and when panels appear.'));
 }else{
  if(sel===1)right.append(btn('Open Loadout preview',()=>switchPage('Loadout'),'wide'));
  if(sharedStock(sel))right.append(hint('Shared by both menus. TF2 uses the same control in both states.'));
 }
 if(advancedProperties)detail.append(fileLabel(f),btn('Revert this file',()=>resetResource(f),'tiny'))
}
function resetResource(f){if(Object.hasOwn(S.files,f)&&confirm('Discard all changes to '+f+'?'))change(()=>{delete S.files[f];S.gameBackgrounds={...S.gameBackgrounds};for(const l of gameBackgroundLayers())if(l[1]===f)delete S.gameBackgrounds[l[2]];S.decorationBackups=Object.fromEntries(Object.entries(S.decorationBackups||{}).filter(([id])=>!id.startsWith(f+'|')));draft=false;blockId=0})}
function schemeAlpha(v){return clamp(Math.round(255*+(css(v,'rgba(0,0,0,1)').split(',').at(-1).slice(0,-1))),0,255)}
function scheme(){
 schemeChooser();if(extendedSchemePalette())return;
 const values=[];
 for(const group of ['Colors','BaseSettings']){
  const block=findBlock(tree(SCHEME),group);
  for(const entry of block?.entries||[]){
   if(entry.type==='pair'&&/^\d+\s+\d+\s+\d+(?:\s+\d+)?$/.test(entry.value.trim())&&pcs(block,entry.key).at(-1)===entry)values.push({...entry,block})
  }
 }
 left.append(title('Shared palette'),hint('Pick a color and set its alpha from 0 (transparent) to 255 (opaque).'),btn('Fonts and borders',()=>openRes(SCHEME,'Fonts'),'wide'));
 right.append(el('h2','Color scheme'),hint('Named colors affect controls that reference them. Literal colors and baked textures keep their own colors. Restart TF2 to load scheme edits.'),fileLabel(SCHEME),btn('Revert scheme file',()=>resetResource(SCHEME),'wide'));
 const find=input('',()=>{});find.placeholder='Search '+values.length+' colors';find.value=filter;
 const fieldset=el('div',null,'fields');
 const common=['TanLight','TanDark','HudWhite','HudOffWhite','HudBlack','TeamRed','TeamBlue','HUDRedTeamSolid','HUDBlueTeamSolid','HudProgressBarActive','HudTimerProgressActive'];
 const ordered=[...common.map(k=>values.find(v=>v.key===k)).filter(Boolean),...values.filter(v=>!common.includes(v.key))];
 const fill=()=>{fieldset.replaceChildren();for(const e of ordered.filter(v=>v.key.toLowerCase().includes(filter.toLowerCase()))){
   const set=(hex,a)=>change(()=>patch(SCHEME,e.block,{[e.key]:rgb(hex,a/255*100)}));
   const a=schemeAlpha(e.value),n=input(asHex(e.value),v=>set(v,a),'color'),alpha=input(a,v=>set(asHex(e.value),v),'number',0,255);
   n.setAttribute('aria-label',e.key+' color');alpha.setAttribute('aria-label',e.key+' alpha');alpha.title='Alpha (0–255)';
   fieldset.append(field(e.key,add(el('span',null,'pick'),n,alpha)))
 }};
 find.oninput=()=>{filter=find.value;fill()};fill();detail.append(find,fieldset);
}
function openRes(f,id){
 if(!leave())return;tab='Resources';res=f;draft=false;filter='';blockId=0;
 if(id&&!db.bad.includes(f))blockId=Math.max(0,blocks(tree(f)).findIndex(x=>x.b.name===id));
 render()
}
function blocks(t,parent='',out=[]){for(const b of childBlocks(t)){const path=parent?parent+' / '+b.name:b.name;out.push({b,path});blocks(b,path,out)}return out}
function resources(){
 const query=input('',()=>{});query.placeholder='Search files';query.value=filter;
 const files=Object.keys(db.files).sort(),names=el('div',null,'list');
 const show=()=>{names.replaceChildren();const match=files.filter(f=>f.includes(filter.toLowerCase()));names.append(hint(match.length+' files'));for(const f of match){
 const item=btn((S.files[f]?'● ':'')+f.replace(/^resource\/ui\//,''),()=>{if(leave()){draft=false;res=f;blockId=0;render()}},res===f?'active':'');item.title=f;names.append(item)
 }};
 query.oninput=()=>{filter=query.value;show()};show();left.append(query,names);
 const all=db.bad.includes(res)?[]:blocks(tree(res));blockId=Math.min(blockId,Math.max(0,all.length-1));const current=all[blockId];
 right.append(el('h2','Control properties'),fileLabel(res));
 if(current){
  const q=input('',()=>{});q.placeholder='Filter controls';const choose=select(all.map((e,i)=>[i,e.path]),blockId,v=>{if(leave()){blockId=+v;draft=false;render()}else render()});
  q.oninput=()=>{for(const o of choose.options)o.hidden=!o.text.toLowerCase().includes(q.value.toLowerCase())};
  right.append(q,choose,fileLabel(current.path));
  const b=current.b;
  const keys=[...new Set(b.entries.filter(e=>e.type==='pair'&&pcs(b,e.key).includes(e)).map(e=>e.key))];
  for(const k of keys)right.append(field(k,input(val(b,k),v=>change(()=>patch(res,b,{[k]:v})))));
  const k=input('',()=>{}),v=input('',()=>{});right.append(title('New property'),field('Key',k),field('Value',v),btn('Set property',()=>change(()=>patch(res,b,{[k.value]:v.value})),'wide'));
 }else right.append(hint('Edit this file in the source area.'));
 const raw=el('textarea');raw.id='rawArea';raw.spellcheck=false;raw.value=file(res);raw.oninput=()=>{draft=true;noticeStudio('Unapplied source. Apply or discard before continuing.',true);for(const c of right.querySelectorAll('input,select,button'))c.disabled=true;for(const c of $('stack').querySelectorAll('.mini'))c.disabled=true};
 const apply=()=>change(()=>{if(!raw.value.trim())throw Error('Empty file.');if(all.length)parseKv(raw.value);S.files[res]=raw.value;for(const l of requiredControls())if(l[1]===res)info(l);if(res===SCHEME&&(!findBlock(tree(res),'Colors')||!findBlock(tree(res),'Fonts')))throw Error('Keep the Colors and Fonts blocks.');draft=false},'Source applied');
 detail.append(fileLabel(res),hint('Source edits override the stock resource. The canvas only models common controls. Check the result in TF2.'),row(btn('Apply source',apply),btn('Discard draft',()=>{draft=false;render()}),btn('Revert file',()=>resetResource(res))),raw);
 if(current){raw.setSelectionRange(current.b.start,current.b.start);raw.scrollTop=Math.max(0,(raw.value.slice(0,current.b.start).split('\n').length-3)*20)}
}
function render(){
 syncNativeSpeedometerRows();normalizePage();
 prepareImages();loadPhoto();syncFont();hover=-1;
 $('spacing').value=S.step;$('hudName').value=S.hudName;
 for(const k of ['grid','snap']){$(k).className=S[k]?'active':'';$(k).setAttribute('aria-pressed',String(S[k]))}
 for(const n of [left,right,detail,$('nav'),$('options')])n.replaceChildren();
 $('title').textContent=tab==='Menu & pause'?stockNames[sel]:tab==='Layers'?(activeArt()?.name||'Artwork'):tab==='Colors'?'Color Scheme':tab==='Customize'?'Quick Customize':pageNames[tab]||tab;$('size').value=S.screen;
 $('undo').disabled=!historyBack.length;$('redo').disabled=!future.length;
 if(tab==='Layers'){if(!activeArt())sel=S.graphics.findLastIndex(g=>g.scene===scene)}else if(sel<0||sel>=({Buttons:S.buttons.length,Players:5,Gameplay:game.length,'Menu & pause':menu.length}[tab]||stockPages[tab]?.length||1))sel=0;
 drawPages();
 if(!advancedEditorTab(tab))mountPropertyMode(right);
 if(pageSelection!==null)inspectPageSelection();else if(tab==='Layers')layersPanel();else if(tab==='Buttons')buttonPage();else if(tab==='Players')players();else if(tab==='Background')background();else if(tab==='Colors')scheme();else if(tab==='Typography')fontPage();else if(tab==='Resources')resources();else if(tab==='Screens')mountVisualResources(detail);else if(tab==='Text')mountLocalization(detail);else if(tab==='Customize')mountQuickCustomize(detail);else if(stockPages[tab])inspectStockPage();else inspectLayer();workspace();applyDockLayout();$('count').textContent=pageNames[scene]+' / '+[...$('stack').children].filter(n=>n.category!=='folder').length+' layers';
 draw();setupAiFloating();if(dirty)autosave();
}
function layoutOverflowReport(items,width,height){
 const overflow=[];
 for(const a of items){
  const {x,y,w,h}=a;if(![x,y,w,h].every(Number.isFinite)||w<=0||h<=0||x>=width||y>=height||x+w<=0||y+h<=0)continue;
  if(x>=-1&&y>=-1&&x+w<=width+1&&y+h<=height+1)continue;
  const r=pageRef(a.kind,a.i);if(!r)continue;const name=pageRefName(r);if(!name||overflow.includes(name))continue;overflow.push(name)
 }
 return overflow
}
$('units').onclick=()=>{
 const items=layoutOverflowReport(hits,W,H);
 noticeStudio(items.length?'Layout check: '+items.length+' visible sample bounds cross the frame ('+items.slice(0,4).join(', ')+(items.length>4?', …':'')+'). Some native clipping is intentional.':'Layout check: no partially clipped selectable sample bounds at this resolution.')
};
function point(e){const r=canvas.getBoundingClientRect();return [(e.clientX-r.left)*W/r.width,(e.clientY-r.top)*480/r.height]}
let extraSelection=[],smart=true;

let pageSelection=null;
const samePageRef=(a,b)=>a&&b&&a.t===b.t&&(a.o?b.o===a.o:a.i===b.i);
function pageRef(t,i,o=null){
 if(t==='Layers'){o=o||S.graphics[i];i=S.graphics.indexOf(o);if(i<0||o.scene!==scene||o.locked)return null}
 else if(t==='Buttons'){o=o||S.buttons[i];i=S.buttons.indexOf(o);if(i<0||!here(o))return null}
 else if(t==='Gameplay'){if(scene!=='Gameplay'||!game[i]||!hasControl(game[i]))return null}
 else if(stockPages[t]){if(scene!==t||!stockPages[t][i]||!hasControl(stockPages[t][i]))return null}
 else if(t==='Menu & pause'){if(!['Menu','Pause'].includes(scene)||!nativeHere(i)||!menu[i]||!hasControl(menu[i]))return null}
 else if(t==='Players'){if(scene!=='Menu'||i<0||i>=positions.length)return null}
 else if(t==='Background'){if(scene!=='Menu'||i!==0)return null}
 else return null;
 return {t,i,o,scene}
}
function pageSelected(){
 if(pageSelection!==null)return pageSelection.filter(r=>r.scene===scene).map(r=>pageRef(r.t,r.i,r.o)).filter(Boolean);
 const primary=pageRef(tab,sel);
 if(!primary)return [];
 if(arranging()&&selected().length)return selected().map(o=>pageRef(tab,objects().indexOf(o),o)).filter(Boolean);
 return [primary]
}
function allPageRefs(){return [...$('stack').children].map(r=>r.layerRef).filter(Boolean).map(r=>pageRef(r.t,r.i,r.o)).filter(Boolean)}
function pageLayerSelected(t,i){
 if(pageSelection===null)return tab===t&&(i===sel||arranging()&&extraSelection.includes(objects()[i]));
 const r=pageRef(t,i);return !!r&&pageSelected().some(v=>samePageRef(v,r))
}
function clearPageSelection(){pageSelection=null;extraSelection=[]}
function setPageSelection(refs){
 const next=[];for(const r of refs){const v=pageRef(r.t,r.i,r.o);if(v&&!next.some(a=>samePageRef(a,v)))next.push(v)}
 clearPageSelection();
 if(next.length===1){tab=next[0].t;chooseLayer(next[0].i);return}
 if(next.length&&['Layers','Buttons'].includes(next[0].t)&&next.every(r=>r.t===next[0].t)){
  tab=next[0].t;sel=next[0].i;
  if(next.every(r=>eligible(r.o))){extraSelection=next.slice(1).map(r=>r.o);render();return}
 }
 pageSelection=next;if(next.length){tab=next[0].t;sel=next[0].i}
 render()
}
function togglePageLayer(t,i){
 if(!leave())return;draft=false;
 const r=pageRef(t,i);if(!r)return;
 const rows=pageSelected();
 setPageSelection(rows.some(v=>samePageRef(v,r))?rows.filter(v=>!samePageRef(v,r)):[r,...rows])
}
function extendPageLayer(t,i){
 if(!leave())return;draft=false;
 const r=pageRef(t,i),items=allPageRefs();if(!r)return;
 const a=items.findIndex(v=>samePageRef(v,pageSelected()[0])),b=items.findIndex(v=>samePageRef(v,r));
 if(a<0||b<0){setPageSelection([r]);return}
 setPageSelection([r,...items.slice(Math.min(a,b),Math.max(a,b)+1)])
}
function selectPageAll(){if(!leave())return;draft=false;const refs=allPageRefs(),primary=pageSelected()[0];setPageSelection(primary?[primary,...refs]:refs)}
function pageRefName(r){
 return r.t==='Layers'?r.o.name:r.t==='Buttons'?r.o.label:r.t==='Gameplay'?gameNames[r.i]:r.t==='Menu & pause'?stockNames[r.i]:stockPages[r.t]?stockPages[r.t][r.i][0]:r.t==='Players'?positions[r.i]:'Background'
}
function drawPageSelectionOutlines(){
 for(const r of pageSelected())if(r.t==='Layers'&&r.o.visible){const b=visual(r.o);line(b.x,b.y,b.w,b.h,'#80e4db')}
}
function inspectPageSelection(){
 const refs=pageSelected();right.append(el('h2',refs.length?refs.length+' layers selected':'No layers selected'));
 right.append(hint('Ctrl / Cmd-click toggles individual layers. Ctrl / Cmd+A selects the active page, including collapsed folders. Shift-click selects a range.'));
 if(refs.length){
  const group=capturePageMoveGroup(refs);right.append(hint('Drag a selected layer to move compatible native/art layers together. '+group.items.length+' compatible; '+group.skipped.length+' fixed, hidden or protected. Game-controlled shared geometry is edited separately.'));
  const list=el('div',null,'list');for(const r of refs.slice(0,12))list.append(btn(pageRefName(r),()=>showItem(r.t,r.i)));
  right.append(list);if(refs.length>12)right.append(hint('+'+(refs.length-12)+' more selected layers'));
  right.append(btn('Deselect all',()=>setPageSelection([]),'wide'))
 }
}
function pageSelectionShortcut(e){
 if(!(e.ctrlKey||e.metaKey)||e.altKey||e.key.toLowerCase()!=='a'||moving||dockGesture||draft||advancedEditorTab(tab)||$('iconDialog').open||$('manual').open)return false;
 const target=e.target;
 if(/INPUT|TEXTAREA|SELECT/.test(target?.tagName||'')||target?.isContentEditable||target?.closest?.('[contenteditable="true"]'))return false;
 e.preventDefault();selectPageAll();return true
}

const arranging=()=>pageSelection===null&&(tab==='Buttons'||tab==='Layers');
const objects=()=>tab==='Buttons'?S.buttons:S.graphics;
const eligible=o=>o&&(tab==='Buttons'?o.show&&here(o):o.visible&&!o.locked&&o.scene===scene);
function selected(){
 if(!arranging()||!eligible(objects()[sel]))return [];
 return [objects()[sel],...extraSelection.filter(v=>objects().includes(v)&&eligible(v)&&v!==objects()[sel])]
}
function selectObject(i,extend){
 pageSelection=null;
 const items=objects(),o=items[i],group=selected();
 if(extend&&eligible(o)&&group.length){
  const next=group.includes(o)&&group.length>1?group.filter(v=>v!==o):[o,...group.filter(v=>v!==o)];
  sel=items.indexOf(next[0]);extraSelection=next.slice(1)
 }else{sel=i;extraSelection=[]}
 render()
}
function visual(o){
 const t=(o.angle||0)*Math.PI/180,c=Math.abs(Math.cos(t)),s=Math.abs(Math.sin(t));
 const w=c*o.w+s*o.h,h=s*o.w+c*o.h;
 return {x:W/2+o.x+(o.w-w)/2,y:o.y+(o.h-h)/2,w,h}
}
function unionBox(rects){
 const x=Math.min(...rects.map(r=>r.x)),y=Math.min(...rects.map(r=>r.y));
 return {x,y,w:Math.max(...rects.map(r=>r.x+r.w))-x,h:Math.max(...rects.map(r=>r.y+r.h))-y}
}
function limits(o,k){
 if(tab==='Layers')return k==='x'?[-2048,2048]:[-1000,1000];
 return k==='x'?[Math.ceil(-W/2),Math.max(Math.ceil(-W/2),Math.floor(W/2-o.w))]:[0,Math.max(0,H-o.h)]
}
function moveGroup(group,k,d){
 const lo=Math.max(...group.map(({o,start})=>limits(o,k)[0]-start[k])),hi=Math.min(...group.map(({o,start})=>limits(o,k)[1]-start[k]));
 for(const {o,start} of group)o[k]=start[k]+clamp(Math.round(d),lo,hi)
}
const captureGroup=()=>selected().map(o=>({o,start:{x:o.x,y:o.y}}));
function arrange(k,op,canvasTarget=false){
 const group=selected(),dim=k==='x'?'w':'h';
 if(!group.length)return;
 const onCanvas=canvasTarget||group.length===1;
 const frame=onCanvas?{x:0,y:0,w:W,h:H}:visual(group[0]);
 const set=(o,d)=>o[k]=clamp(o[k]+Math.round(d),...limits(o,k));
 change(()=>{
  if(op==='space'){
   const sorted=group.map(o=>({o,r:visual(o)})).sort((a,b)=>a.r[k]-b.r[k]);
   const last=sorted.at(-1).r,first=sorted[0].r;
   const gap=(last[k]+last[dim]-first[k]-sorted.reduce((n,a)=>n+a.r[dim],0))/(sorted.length-1);
   let pos=first[k];
   sorted.forEach(({o,r},i)=>{if(i&&i<sorted.length-1)set(o,pos-r[k]);pos+=r[dim]+gap})
  }else if(op==='size'){
   for(const o of group){o[dim]=group[0][dim];set(o,0)}
  }else if(onCanvas){
   const b=unionBox(group.map(visual));moveGroup(captureGroup(),k,(frame[dim]-b[dim])*op-b[k])
  }else for(const o of group.slice(1)){
   const r=visual(o);set(o,frame[k]-r[k]+(frame[dim]-r[dim])*op)
  }
 },'Selection arranged')
}
function arrangePanel(){
 if(!arranging()&&!['Gameplay','Menu & pause'].includes(tab)&&!stockPages[tab])return;
 const strip=el('div',null,'arrange');
 const toggle=btn('Smart guides',()=>{smart=!smart;render();autosave()},smart?'active':'');
 toggle.setAttribute('aria-pressed',String(smart));toggle.title='Snap to visible centers and edges. Alt temporarily disables all snapping.';
 strip.append(toggle);
 if(arranging()){
  const group=selected(),n=group.length;
  const tool=(name,k,op,required=1,screen=false)=>{
   const a=btn(name,()=>arrange(k,op,screen));a.disabled=n<required;
   a.title=op==='space'?'Equal gaps between the outermost objects':op==='size'?'Match the last picked object':screen||n===1?'Align selection to canvas':'Align to the last picked object';
   strip.append(a)
  };
  strip.append(el('span',n+' selected'));
  for(const [k,names] of [['x',['Left','Center X','Right']],['y',['Top','Center Y','Bottom']]])
   names.forEach((v,i)=>tool(v,k,i/2));
  if(n>1){
   tool('Match width','x','size',2);tool('Match height','y','size',2);
   tool('Space X','x','space',3);tool('Space Y','y','space',3);
   tool('Canvas X','x',.5,1,true);tool('Canvas Y','y',.5,1,true);
   strip.append(btn('Clear group',()=>{extraSelection=[];render()}))
  }
  strip.append(btn('Select all',selectPageAll));
  strip.append(hint(n>1?'Yellow is the reference. Shift-click to change the selection. Space X or Y evens the gaps between three or more objects.':'Align to the canvas or Shift-click objects in the list or preview to align them together.'))
 }
 $('options').append(strip)
}
function referenceBoxes(m){
 const gameView=tab==='Gameplay'||tab==='Layers'&&scene==='Gameplay';
 const refs=[{x:0,y:0,w:W,h:H}];
 for(const g of S.graphics)if(g.visible&&g.scene===scene&&!m.group.some(a=>a.o===g)&&!m.pageGroup?.refs.some(r=>r.o===g))refs.push(visual(g));
 for(const b of hits)if(b.kind!=='Players'&&!(b.kind===tab&&b.i===sel)&&!(b.kind==='Buttons'&&m.group.some(a=>a.o===S.buttons[b.i]))&&!m.pageGroup?.refs.some(r=>r.t===b.kind&&r.i===b.i))refs.push(b);
 return refs
}
function magnetic(m,k,delta,fallback,free,resize=false){
 if(!smart||free)return fallback;
 const dim=k==='x'?'w':'h',r=m.frame;
 let best=clamp(5*W/canvas.getBoundingClientRect().width,2,6),choice=null;
 for(const ref of m.refs)for(const p of resize?[resize==='start'?0:1]:[.5,0,1])for(const q of p===.5?[.5]:[0,1]){
  const target=ref[k]+q*ref[dim],diff=target-(r[k]+p*r[dim]+delta);
  if(Math.abs(diff)<best){best=Math.abs(diff);choice={k,target,ref,p,value:delta+diff}}
 }

 if(!resize&&arranging()){
  const other=k==='x'?'y':'x',cross=k==='x'?'h':'w';
  const low=r[other]+m.delta[other],high=low+r[cross],pos=r[k]+delta;
  let before=-Infinity,after=Infinity;
  for(const ref of m.refs.slice(1)){
   if(ref[other]>=high||ref[other]+ref[cross]<=low)continue;
   if(ref[k]+ref[dim]<=pos+best)before=Math.max(before,ref[k]+ref[dim]);
   if(ref[k]>=pos+r[dim]-best)after=Math.min(after,ref[k])
  }
  const gap=(after-before-r[dim])/2,offset=before+gap-pos;
  if(gap>0&&Math.abs(offset)<best)choice={k,before,after,gap,value:delta+offset}
 }
 if(!choice)return fallback;
 m.lines.push(choice);return choice.value
}
function drawAlignment(){
 if(arranging()){
  for(const o of selected().slice(1)){const r=visual(o);line(r.x,r.y,r.w,r.h,'#80e4db')}
 }
 if(!moving?.lines?.length)return;
 const m=moving,r=m.pageGroup&&m.result?{...m.frame,x:m.frame.x+m.result.dx,y:m.frame.y+m.result.dy}:m.a.resize&&m.object?visual(m.object):m.group.length?unionBox(m.group.map(v=>visual(v.o))):hits.find(b=>b.kind===tab&&b.i===sel);
 if(!r)return;
 ctx.save();ctx.strokeStyle='#72f8ed';ctx.lineWidth=1.5/scale;
 for(const {k,target,ref,p,gap,before,after} of m.lines){
  const vertical=k==='x',dim=vertical?'w':'h';

  if(gap){
   if(Math.abs(r[k]-before-gap)>1)continue;
   const mid=vertical?r.y+r.h/2:r.x+r.w/2;
   for(const [a,b] of [[before,r[k]],[r[k]+r[dim],after]]){
    const value=String(Math.round(b-a)),center=(a+b)/2;
    ctx.beginPath();ctx.moveTo(vertical?a:mid,vertical?mid:a);ctx.lineTo(vertical?b:mid,vertical?mid:b);ctx.stroke();
    const x=vertical?center:mid+15,y=vertical?mid-10:center;
    box(x-12,y-7,24,14,'#102321');text(value,x,y,11,'#72f8ed',22)
   }
   continue
  }
  if(Math.abs(r[k]+p*r[dim]-target)>1)continue;
  const span=unionBox([ref,r]);
  const a=vertical?span.y:span.x,b=a+(vertical?span.h:span.w);
  ctx.beginPath();ctx.moveTo(vertical?target:a-9,vertical?a-9:target);ctx.lineTo(vertical?target:b+9,vertical?b+9:target);ctx.stroke();
  for(const v of [a,b])box((vertical?target:v)-1.5,(vertical?v:target)-1.5,3,3,'#72f8ed')
 }
 ctx.restore()
}
function transformBox(){
 if(pageSelection!==null)return;
 if(tab==='Layers'&&eligible(activeArt()))return bounds(activeArt());
 const layer=stockPages[tab]?.[sel];
 // The stock header extends behind the opaque body; use its full numeric size, not clipped canvas bounds, to resize.
 if(layer?.[2]==='BackgroundHeader'||(tab==='Scoreboard'&&layer?.[3]!=='stat'?!scoreMoveAxes(layer).length:scorePinnedLayer(layer))||characterPinnedLayer(layer)||contextPageFixed(layer,tab)||tab==='Gameplay'&&gameplayPinnedLayer(game[sel]))return;
 if(nativeSharedMoveLayer(layer)&&!['card','presets','presetButton'].includes(layer[3]))return;
 const keys=layer?.[5];
 if(tab==='Buttons'||tab==='Menu & pause'||tab==='Gameplay'&&(gameBackgroundLayer(game[sel])||game[sel]?.[3]==='meterBg')||previewGeometryLayer(layer)||keys?.includes('xpos')&&keys.includes('wide'))return hits.find(h=>h.kind===tab&&h.i===sel)
}
function handles(){
 const r=transformBox();if(!r)return [];
 const size=clamp(4.5*W/canvas.getBoundingClientRect().width,2,6);
 return ['nw','ne','se','sw','n','s','e','w'].map(dir=>({
  dir,size,r,x:r.x+r.w*(dir.includes('w')?0:dir.includes('e')?1:.5),
  y:r.y+r.h*(dir.includes('n')?0:dir.includes('s')?1:.5)
 }))
}
function drawHandles(){
 for(const {x,y,size} of handles()){
  box(x-size,y-size,size*2,size*2,'#141414');box(x-size+.8,y-size+.8,size*2-1.6,size*2-1.6,'#ffda69')
 }
}
function resizeHit(x,y){
 for(const a of handles())if(Math.abs(x-a.x)<=a.size+1&&Math.abs(y-a.y)<=a.size+1)return {...a.r,resize:a.dir}
}
function resizeActive(m,dx,dy,e){
 const {a,object:o}=m,d=a.resize,west=d.includes('w'),north=d.includes('n'),horizontal=west||d.includes('e'),vertical=north||d.includes('s');
 const layer=tab==='Layers',customButton=tab==='Buttons',minW=layer?2:customButton?24:4,minH=layer?2:customButton?12:4;
 const maxW=layer?2048:Math.max(minW,Math.floor(west?a.x+a.w:W-a.x+.001)),maxH=layer?1000:Math.max(minH,Math.floor(north?a.y+a.h:H-a.y));
 const limitH=customButton?Math.min(200,maxH):maxH;
 let w=a.w,h=a.h;
 if(e.shiftKey&&horizontal&&vertical){
  const u=(west?-dx:dx)/a.w,v=(north?-dy:dy)/a.h;
  const factor=clamp(1+(Math.abs(u)>Math.abs(v)?u:v),Math.max(minW/a.w,minH/a.h),Math.min(maxW/a.w,limitH/a.h));
  w=Math.round(a.w*factor);h=Math.round(a.h*factor)
 }else{
  const side=(k,n,delta,reverse)=>{const sign=reverse?-1:1;
   return Math.round(n+sign*magnetic(m,k,delta,sign*(snap(n+sign*delta,e.altKey)-n),e.altKey||!!o?.angle,reverse?'start':'end'))};
  if(horizontal)w=clamp(side('x',a.w,dx,west),minW,maxW);
  if(vertical)h=clamp(side('y',a.h,dy,north),minH,limitH)
 }
 const x=a.x+(west?a.w-w:0),y=a.y+(north?a.h-h:0);
 if(o){o.w=w;o.h=h;o.x=clamp(Math.round(x-W/2),...limits(o,'x'));o.y=clamp(Math.round(y),...limits(o,'y'))}
 else{
  const l=list()[sel],b=info(l),values={};
  if(globalThis.__studioAssetPack&&tab==='Menu & pause'){S.files={...m.prev.files};return nativeMenuResizeLayer(l,x,y,w,h,horizontal,vertical)}
  if(tab==='Scoreboard'&&l[3]!=='stat'){S.files={...m.prev.files};return scoreResizeLayer(l,x,y,w,h,horizontal,vertical)}
  if(nativeSharedMoveLayer(l)){
   S.files={...m.prev.files};resizeNativeSharedLayer(l,w,h);return
  }
  if(previewGeometryLayer(l)){
   const prior=(!m.equipmentNative&&m.prev.stockGeometry?.[previewGeometryId(l)])||{dx:0,dy:0,dw:0,dh:0};
   setPreviewGeometry(l,{dx:prior.dx+Math.round(x-a.x),dy:prior.dy+Math.round(y-a.y),dw:prior.dw+Math.round(w-a.w),dh:prior.dh+Math.round(h-a.h)});
   return
  }
  if(horizontal)values.wide=w;if(vertical)values.tall=h;
  if(contextLayerInPage(l)){
   S.files={...m.prev.files};const initial=info(l),[ox,oy,pw,ph]=controlParent(l),rx=val(initial,'xpos','0'),ry=val(initial,'ypos','0');
   if(horizontal)values.xpos=groupMoveAnchor(rx,x-ox-nativeMenuNum(rx,pw,w));if(vertical)values.ypos=groupMoveAnchor(ry,y-oy-nativeMenuNum(ry,ph,h));
   patch(l[1],initial,values);return
  }
  const [ox,oy,pw,ph]=controlParent(l);
  if(west||horizontal&&val(b,'xpos').startsWith('cs'))values.xpos=anchor(x-ox,pw,w,val(b,'xpos'));
  if(north||vertical&&val(b,'ypos').startsWith('cs'))values.ypos=anchor(y-oy,ph,h,val(b,'ypos'));
  patch(l[1],b,values)
 }
}

// Native/mixed multi-layer translation. One captured baseline, one shared delta.
// Generated runtime positions are not editable by pretending they are RES xpos/ypos.
function groupMoveAnchor(raw,delta){
 raw=String(raw||'0').trim();delta=Math.round(delta);
 const factor=raw.match(/^(cs|rs|p)([+-]?[\d.]+)([+-][\d.]+)?$/);
 if(factor){const offset=px(factor[3])+delta;return factor[1]+factor[2]+(offset?(offset>0?'+':'')+offset:'')}
 const relative=raw.match(/^([crf])([+-]?[\d.]*)$/);
 if(relative)return relative[1]+(px(relative[2])+(relative[1]==='c'?delta:-delta));
 return String(px(raw)+delta)
}
function groupMoveOwner(ref,l){
 if(globalThis.__studioAssetPack&&ref.t==='Menu & pause'){const owner=nativeMenuMoveOwner(l,ref.scene||scene),i=menu.indexOf(owner);if(i>=0)return {t:ref.t,i}}
 if(contextPage(ref.t))return contextPageGroupOwner(ref,l);
 if(ref.t==='Gameplay'){
  const owner=l[3]==='meterBg'?l[5]:l[3]==='healthBg'?0:l[3]==='ammoBg'?2:-1;
  if(owner>=0)return {t:'Gameplay',i:owner};
 }
 if(ref.t==='Scoreboard'){
  const owner=scoreMoveOwner(l),i=stockPages.Scoreboard.indexOf(owner);if(i>=0&&i!==ref.i)return {t:ref.t,i};
  if(l[3]==='stat')return {t:ref.t,i:stockPages.Scoreboard.findIndex(v=>v[3]==='statistics')};
  if(l[3]!=='frame')return {t:ref.t,i:0};
 }
 if(ref.t==='Equipment'&&l[3]==='presetButton')return {t:ref.t,i:stockPages.Equipment.findIndex(v=>v[3]==='presets')};
 return null
}
function capturePageMoveGroup(refs=pageSelected()){
 const items=[],skipped=[],seen=new Set(),baseline={files:{...S.files},stockGeometry:{...S.stockGeometry}},candidates=[];
 const rectFor=(r,l)=>{
  const h=hits.find(v=>v.kind===r.t&&v.i===r.i);
  if(h)return {x:h.x,y:h.y,w:h.w,h:h.h};
  if(r.t==='Layers'&&r.o.visible)return visual(r.o);
  if(r.t==='Buttons'&&r.o.show)return visual(r.o);
  return null
 };
 for(const source of refs){
  const r=pageRef(source.t,source.i,source.o);if(!r){skipped.push(source);continue}
  const l=r.t==='Gameplay'?game[r.i]:r.t==='Menu & pause'?menu[r.i]:stockPages[r.t]?.[r.i],rect=rectFor(r,l);
  if(!rect){skipped.push(r);continue}
  if(['Layers','Buttons'].includes(r.t)){
   if(r.o.visible===false||r.o.show===false||r.o.locked){skipped.push(r);continue}
   candidates.push({r,rect,type:'object',key:r.o,start:{x:r.o.x,y:r.o.y}});continue
  }
  if(!l||!hasControl(l)){skipped.push(r);continue}
  if(previewGeometryLayer(l)){
   if(!previewEditingAllowed()){if(['presetButton','presets'].includes(l[3])){candidates.push({r,l,rect,type:'presetNative',key:'presetNative:'+l[3]+':'+(l[6]??'strip')});continue}skipped.push(r);continue}
   const id=previewGeometryId(l),v=previewOffsets(l);
   candidates.push({r,l,rect,type:'preview',key:'preview:'+id,id,start:{...v}});continue
  }
  if(globalThis.__studioAssetPack&&r.t==='Menu & pause'){const axes=nativeMenuMoveAxes(l);if(!axes.length){skipped.push(r);continue}candidates.push({r,l,rect,type:'menuNative',key:l[1]+'|'+l[2],axes});continue}
  if(r.t==='Scoreboard'&&l[3]!=='stat'){const axes=scoreMoveAxes(l);if(!axes.length){skipped.push(r);continue}candidates.push({r,l,rect,type:'scoreNative',key:l[1]+'|'+l[2],axes});continue}
  if(scorePinnedLayer(l)||characterPinnedLayer(l)||contextPageFixed(l,r.t)){skipped.push(r);continue}
  if(r.t==='Gameplay'&&(['cross','damage'].includes(l[3])||gameplayPinnedLayer(l))){skipped.push(r);continue}
  if(l[3]==='stat'){
   const nodes=statNodes(l[2]).filter(Boolean).map(b=>({id:b.name,b})),[ax,ay,aw,ah]=statParent(),[fx,fy,fw,fh]=scoreLayout().frame;
   candidates.push({r,l,rect,type:'stat',key:'stat:'+l[2],nodes:nodes.map(({id,b})=>({id,rawX:val(b,'xpos','0'),rawY:val(b,'ypos','0'),factor:val(b,'pin_to_sibling')?-1:1})),bounds:[Math.max(ax,fx,0),Math.max(ay,fy,0),Math.min(ax+aw,fx+fw,W),Math.min(ay+ah,fy+fh,H)]});continue
  }
  const axes=r.t==='Gameplay'&&l[3]==='target'?['ypos']:stockPages[r.t]?(l[5]||[]).filter(k=>['xpos','ypos'].includes(k)):['xpos','ypos'];
  if(!axes.length){skipped.push(r);continue}
  const b=info(l),get=k=>l[3]==='meter'?meterRootValue(l,k)||'0':val(b,k,'0');candidates.push({r,l,rect,type:'native',key:l[1]+'|'+l[2],axes,rawX:get('xpos'),rawY:get('ypos')});
 }
 for(const c of candidates){
  if(seen.has(c.key)){skipped.push(c.r);continue}seen.add(c.key);
  // Selected descendants follow their selected parent once via VGUI or preview geometry.
  let owner=c.l&&groupMoveOwner(c.r,c.l),inherited=false;
  while(owner){const p=candidates.find(v=>samePageRef(v.r,owner));if(p){inherited=true;break}const l=owner.t==='Gameplay'?game[owner.i]:owner.t==='Menu & pause'?menu[owner.i]:stockPages[owner.t]?.[owner.i];owner=l&&groupMoveOwner(owner,l)}
  if(inherited){items.push({...c,type:'inherited'});continue}
  items.push(c)
 }
 const moving=items.filter(c=>c.type!=='inherited');
 const frame=moving.length?unionBox(moving.map(c=>c.rect)):null;
 return {items,skipped,frame,refs:items.map(c=>c.r),baseline};
}
function moveNativePageGroup(group,dx,dy){
 // Always apply from pointer-down state, including resource-text offsets.
 S.files={...group.baseline.files};S.stockGeometry={...group.baseline.stockGeometry};
 const items=group.items.filter(c=>c.type!=='inherited'),lo=[-Infinity,-Infinity],hi=[Infinity,Infinity];
 const restrict=(axis,a,b)=>{lo[axis]=Math.max(lo[axis],Math.min(0,a));hi[axis]=Math.min(hi[axis],Math.max(0,b))};
 for(const c of items){
  if(c.type==='object'){
   const o=c.r.o,x=c.start.x,y=c.start.y;
   if(c.r.t==='Buttons'){restrict(0,Math.ceil(-W/2)-x,Math.floor(W/2-o.w)-x);restrict(1,-y,H-o.h-y)}
   else{restrict(0,-2048-x,2048-x);restrict(1,-1000-y,1000-y)}
  }else if(c.type==='stat'){
   const [x,y,r,b]=c.bounds;restrict(0,x-c.rect.x,r-c.rect.x-c.rect.w);restrict(1,y-c.rect.y,b-c.rect.y-c.rect.h)
  }else if(c.type==='native'||c.type==='menuNative'||c.type==='scoreNative'){if(!c.axes.includes('xpos'))restrict(0,0,0);if(!c.axes.includes('ypos'))restrict(1,0,0)
  }else if(c.type==='preview'){
   restrict(0,-2048-c.start.dx,2048-c.start.dx);restrict(1,-2048-c.start.dy,2048-c.start.dy)
  }
 }
 dx=clamp(Math.round(dx),lo[0],hi[0]);dy=clamp(Math.round(dy),lo[1],hi[1]);
 for(const c of items){
  if(c.type==='object'){c.r.o.x=c.start.x+dx;c.r.o.y=c.start.y+dy}
  else if(c.type==='preview')setPreviewGeometry(c.l,{...c.start,dx:c.start.dx+dx,dy:c.start.dy+dy});
  else if(c.type==='presetNative')moveNativePreset(c.l,dx,dy);
  else if(c.type==='menuNative')nativeMenuMoveLayer(c.l,dx,dy);
  else if(c.type==='scoreNative')scoreMoveLayer(c.l,dx,dy);
  else if(c.type==='stat'){for(const n of c.nodes){const values={};if(dx)values.xpos=groupMoveAnchor(n.rawX,dx*n.factor);if(dy)values.ypos=groupMoveAnchor(n.rawY,dy*n.factor);if(Object.keys(values).length)patch(score,scoreDirect(statsPanel(),n.id),values)}}
  else if(c.type==='native'){
   const values={};if(dx&&c.axes.includes('xpos'))values.xpos=groupMoveAnchor(c.rawX,dx);if(dy&&c.axes.includes('ypos'))values.ypos=groupMoveAnchor(c.rawY,dy);
   if(Object.keys(values).length)patch(c.l[1],info(c.l),values)
  }
 }
 return {dx,dy,moved:items.length,skipped:group.skipped.length}
}


const popup=$('popup');
function dismiss(){popup.hidden=true;popup.replaceChildren()}
function selectOnly(a){
 if(globalThis.__studioAssetPack&&a.kind==='Menu & pause'&&!a.resize&&nativeMenuRuntimeMove(menu[a.i]))return true;
 if(stockPages[a.kind]){const l=stockPages[a.kind][a.i];return (a.kind==='Scoreboard'&&l[3]!=='stat'?!scoreMoveAxes(l).length:scorePinnedLayer(l))||characterPinnedLayer(l)||contextPageFixed(l,a.kind)||!nativeSharedMoveLayer(l)&&!previewGeometryLayer(l)&&l[3]!=='stat'&&!l[5].includes('xpos')}
 return a.kind==='Gameplay'&&(['cross','damage'].includes(game[a.i][3])||gameplayPinnedLayer(game[a.i]))
}
function hitUnder(x,y,multi=false){
 const handle=resizeHit(x,y);if(handle)return handle;
 if(tab==='Layers'&&!multi&&!picked(x,y)&&scene==='Gameplay')return;
 if(tab==='Layers'&&picked(x,y))return picked(x,y)
 const candidates=hits.filter(a=>x>=a.x&&x<=a.x+a.w&&y>=a.y&&y<=a.y+a.h||a.caption&&x>=a.caption[0]&&x<=a.caption[0]+a.caption[2]&&y>=a.caption[1]&&y<=a.caption[1]+a.caption[3]);
 if(scene==='Scoreboard')return scorePreferredHit(candidates,x,y);
 if(stockPages[scene])return candidates.at(-1);
 const hit=candidates.find(a=>a.kind===tab&&a.i===sel)||candidates.at(-1);
 if(tab==='Layers'&&!multi)return hit;
 const target=scene;
 const g=picked(x,y,target);
 return hit?.kind==='Players'&&tab!=='Players'&&g?g:hit||g
}
function endMove(e,cancel=false){
 const m=moving;if(!m||e?.pointerId!=null&&m.id!==e.pointerId)return;
 moving=null;
 if(canvas.hasPointerCapture?.(m.id))canvas.releasePointerCapture(m.id);
 if(cancel){S=m.prev;if(m.pageGroup)pageSelection=m.pageGroup.selection.map(r=>pageRef(r.t,r.i)).filter(Boolean);if(m.equipmentNative)equipmentDesignPreview=false}
 else if(m.kind==='Players'&&e?.clientX!=null){
  const [x,y]=point(e),a=hits.find(v=>v.kind==='Players'&&x>=v.x&&x<v.x+v.w&&y>=v.y&&y<v.y+v.h);
  if(a&&a.i!==sel){[S.slots[a.i],S.slots[sel]]=[S.slots[sel],S.slots[a.i]];sel=a.i;m.changed=true}
 }else if(!cancel&&!m.changed&&m.kind==='Loadout'&&list()[sel]?.[3]==='classButton')role=list()[sel][6];
 if(!cancel&&m.changed){remember(m.prev);noticeStudio(m.pageGroup?`${m.result?.moved||0} movable layers updated; ${m.result?.skipped||0} fixed/hidden layers skipped`:m.kind==='Players'?'Positions swapped':m.a.resize?'Size updated':'Position updated')}
 canvas.style.cursor='default';render()
}
canvas.onpointerdown=e=>{
 if(draft||e.button!==0||e.isPrimary===false||advancedEditorTab(tab))return;
 if(moving)endMove(null);
 dismiss();
 const [x,y]=point(e),a=hitUnder(x,y,!!(e.ctrlKey||e.metaKey||pageSelection!==null));if(!a)return;
 e.preventDefault();
 if(e.ctrlKey||e.metaKey){togglePageLayer(a.kind,a.i);return}
 if(e.shiftKey&&(pageSelection!==null||!arranging()||tab!==a.kind)){extendPageLayer(a.kind,a.i);return}
 if(pageSelection!==null&&pageLayerSelected(a.kind,a.i)&&pageSelected().length>1){
  const selection=pageSelected(),pageGroup=capturePageMoveGroup(selection);pageGroup.selection=selection;
  if(!pageGroup.frame){noticeStudio('Selected layers are fixed, hidden or protected; select movable native controls.',true);return}
  moving={id:e.pointerId,x,y,a,kind:tab,prev:snapshot(),group:[],pageGroup,frame:pageGroup.frame,lines:[]};moving.refs=referenceBoxes(moving);
  try{canvas.setPointerCapture(e.pointerId)}catch{}canvas.style.cursor='grabbing';draw();return
 }
 if(pageSelection!==null)clearPageSelection();
 if(selectOnly(a)){
  showItem(a.kind,a.i);return
 }
 if(tab===a.kind&&arranging()&&e.shiftKey){selectObject(a.i,true);return}
 const preserve=tab===a.kind&&arranging()&&selected().includes(objects()[a.i]);
 if(!preserve){extraSelection=[];sel=a.i}
 tab=a.kind;if(tab==='Layers')scene=S.graphics[sel].scene;hover=-1;
 const object=arranging()?objects()[a.i]:null;
 const start=object?[W/2+object.x,object.y]:tab==='Players'||stockPages[tab]?[a.x,a.y]:pos(list()[sel]);
 moving={id:e.pointerId,x,y,start,a,kind:tab,prev:snapshot(),object,group:object?captureGroup():[],lines:[],equipmentNative:scene==='Equipment'&&!equipmentDesignPreview};
 moving.frame=a.resize||!object?a:unionBox(moving.group.map(v=>visual(v.o)));
 moving.refs=referenceBoxes(moving);
 try{canvas.setPointerCapture(e.pointerId)}catch{}
 canvas.style.cursor=a.resize?a.resize+'-resize':'grabbing';draw()
};
function movePointer(e){
 const [x,y]=point(e),m=moving;
 if(!m){
  const a=hitUnder(x,y),v=a?.kind==='Buttons'?a.i:-1;if(v!==hover){hover=v;draw()}
  const selectable=a&&selectOnly(a);
  canvas.style.cursor=a?.resize?a.resize+'-resize':selectable?'pointer':a?'grab':'default';return
 }
 if(m.id!==e.pointerId)return;
 if(e.buttons===0&&e.type==='pointermove'){endMove(e);return}
 const {a,start,object}=m;
 let dx=x-m.x,dy=y-m.y;
 const axis=e.shiftKey&&!a.resize?(Math.abs(dx)>Math.abs(dy)?'y':'x'):null;
 if(axis==='x'||!m.pageGroup&&m.kind==='Gameplay'&&game[sel][3]==='target')dx=0;if(axis==='y')dy=0;
 m.delta={x:dx,y:dy};
 if(!m.changed&&Math.abs(dx)+Math.abs(dy)<1)return;
 if(!m.pageGroup&&m.kind==='Players'){draw();text(db.names[S.slots[sel]]||'Empty',x,y-12,16,'#ffde6e');return}
 try{
  const free=e.altKey;m.lines=[];
  if(m.pageGroup){const f=m.frame;const gx=axis==='x'?0:magnetic(m,'x',dx,snap(f.x+dx,free)-f.x,free);const gy=axis==='y'?0:magnetic(m,'y',dy,snap(f.y+dy,free)-f.y,free);const result=moveNativePageGroup(m.pageGroup,gx,gy);m.result=result;m.changed=!!(result.dx||result.dy);draw();return}
  if(a.resize){const changed=resizeActive(m,dx,dy,e);if(changed===false){m.changed=false;draw();return}}else{
   const half=W/2;
   const bx=axis==='x'?a.x-half:Math.round(a.x-half+magnetic(m,'x',dx,snap(a.x-half+dx,free)-a.x+half,free));
   const by=axis==='y'?a.y:Math.round(a.y+magnetic(m,'y',dy,snap(a.y+dy,free)-a.y,free));
   const sx=clamp(bx,Math.ceil(-half),Math.max(Math.ceil(-half),Math.floor(half-a.w)));
   const sy=clamp(by,0,Math.max(0,480-a.h));
   if(object){moveGroup(m.group,'x',bx+half-a.x);moveGroup(m.group,'y',by-a.y)}
   else{
    const l=list()[sel],b=info(l);
    if(globalThis.__studioAssetPack&&tab==='Menu & pause'){S.files={...m.prev.files};m.changed=nativeMenuMoveLayer(l,Math.round(sx+half-a.x),Math.round(sy-a.y));draw();return}
    if(tab==='Scoreboard'&&l[3]!=='stat'){S.files={...m.prev.files};m.changed=scoreMoveLayer(l,Math.round(sx+half-a.x),Math.round(sy-a.y));draw();return}
    if(nativeSharedMoveLayer(l)){
     S.files={...m.prev.files};m.changed=moveNativeSharedLayer(l,Math.round(sx+half-a.x),Math.round(sy-a.y));draw();return;
    }else if(previewGeometryLayer(l)){
     const prior=(!m.equipmentNative&&m.prev.stockGeometry?.[previewGeometryId(l)])||{dx:0,dy:0,dw:0,dh:0};
     setPreviewGeometry(l,{dx:prior.dx+Math.round(sx+half-a.x),dy:prior.dy+Math.round(sy-a.y),dw:prior.dw,dh:prior.dh});
    }else if(l[3]==='stat'){
     S.files={...m.prev.files};
     moveStat(l[2],Math.round(sx+half-a.x),Math.round(sy-a.y));
    }else{
    const contextual=contextLayerInPage(l);if(contextual)S.files={...m.prev.files};
    const initial=contextual?info(l):b,[ox,oy,pw,ph]=controlParent(l);
    const values={};
    if(dx&&axis!=='x')values.xpos=contextual?groupMoveAnchor(val(initial,'xpos'),sx+half-a.x):anchor(start[0]+sx+half-a.x-ox,pw,0,val(b,'xpos'));
    if(dy&&axis!=='y')values.ypos=contextual?groupMoveAnchor(val(initial,'ypos'),sy-a.y):anchor(start[1]+sy-a.y-oy,ph,0,val(b,'ypos'));
    S.files={...m.prev.files};
    if(Object.keys(values).length)patch(l[1],info(l),values)
    }
   }
  }
  m.changed=true;draw()
 }catch(err){endMove(e,true);warn(err)}
}
canvas.onpointermove=movePointer;
canvas.onpointerup=e=>endMove(e);
canvas.onpointercancel=e=>endMove(e,true);
canvas.onlostpointercapture=e=>{if(moving&&moving.id===e.pointerId&&!canvas.hasPointerCapture?.(e.pointerId))endMove(e)};
canvas.onpointerleave=()=>{if(!moving){hover=-1;draw()}};
window.addEventListener('pointermove',e=>{if(moving&&e.target!==canvas)movePointer(e)});
window.addEventListener('pointerup',e=>endMove(e));
window.addEventListener('blur',()=>{dismiss();endMove(null)});
window.addEventListener('pointerdown',e=>{if(!popup.hidden&&!popup.contains(e.target))dismiss()},true);
window.addEventListener('keydown',e=>{
 if(e.key==='Escape'){dismiss();if(moving)endMove(null,true);else if(pageSelection!==null||extraSelection.length){clearPageSelection();render()}return}
 if(moving||draft||/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)||e.target?.isContentEditable||$('iconDialog').open)return;
 if(e.key==='Delete'&&deleteSafeSelected()){e.preventDefault();return}
 if(!arranging()||!selected().length)return;
 if(e.key==='Escape'){extraSelection=[];render();return}
 if(tab==='Layers'){
 if(e.key==='Delete'){e.preventDefault();const group=selected();if(group.length>1)change(()=>{S.graphics=S.graphics.filter(g=>!group.includes(g));clearPageSelection();sel=S.graphics.findLastIndex(g=>g.scene===scene)},'Selected artwork deleted');else deleteArt()}
 if(e.ctrlKey&&e.key.toLowerCase()==='d'){e.preventDefault();duplicateArt()}
 }
 const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowDown:[0,1],ArrowUp:[0,-1]}[e.key];
 if(delta){e.preventDefault();change(()=>{const n=e.shiftKey?10:e.altKey?1:S.snap?S.step:1;const g=captureGroup();moveGroup(g,'x',delta[0]*n);moveGroup(g,'y',delta[1]*n)})}
});
canvas.oncontextmenu=e=>{
 e.preventDefault();if(draft)return;
 if(moving)endMove(null);
 const [x,y]=point(e),a=hitUnder(x,y);
 dismiss();
 const item=actionRow;
 if(a){
  if(tab==='Layers'&&a.kind===tab&&selected().length>1&&selected().includes(S.graphics[a.i])){item('Merge selected',mergeLayers,'layer-group');positionPopup(e);return}
  if(pageSelection!==null&&pageLayerSelected(a.kind,a.i)&&selectedSafeLayerMenu()){positionPopup(e);return}
  clearPageSelection();tab=a.kind;sel=a.i;render();
  if(tab==='Players'){
   popup.append(title(positions[sel]));
   db.names.forEach((v,i)=>item((S.slots[sel]===i?'✓ ':'')+(v||'Empty'),()=>change(()=>S.slots[sel]=i)));
   item('Use stock team',()=>change(()=>{S.gear='stock';S.showPlayers=true}))
  }else if(tab==='Layers'){
   const g=activeArt();
   popup.append(title(g.name));
   item('Duplicate',duplicateArt);item('Copy layer',()=>{clipArt={...g}});item('Move to front',()=>shiftArt(100));item('Move to back',()=>shiftArt(-100));
   if(g.type!=='Text')item('Choose image…',uploadArt);
   item('Lock layer',()=>change(()=>g.locked=true));item('Hide',()=>change(()=>g.visible=false));item('Delete',deleteArt)
  }else if(tab==='Buttons'){
   const b=S.buttons[sel];popup.append(title(b.label));item('Choose icon…',()=>pickIcon(b));
   item('Duplicate',()=>change(()=>{if(S.buttons.length>=32)throw Error('Button limit reached');sel=S.buttons.push({...cloneButton(b),y:clamp(b.y-b.h-8,0,480-b.h)})-1}));
   item('Center horizontally',()=>change(()=>b.x=-Math.round(b.w/2)));
   item('Hide button',()=>change(()=>b.show=false));item('Delete button',()=>change(()=>S.buttons.splice(sel,1)))
  }else{
   const l=list()[sel];popup.append(title(l[0]));
   if(advancedProperties)item('Inspect resource',()=>openRes(l[1],l[2]));
   if(previewHideable(l)||decorativeLayer(l))safeLayerMenu(l,item);
   else if(!stockPages[scene]&&!['target','timer'].includes(l[3]))item('Hide control',()=>change(()=>patch(l[1],info(l),{visible:0})))
  }
  popup.append(el('hr'))
 }
 if(['Menu','Pause'].includes(scene))item(menuHeaderIndex()>=0?'Edit header':'Add header',editMenuHeader);
 if(['Menu','Pause'].includes(scene))item('Add button here',()=>change(()=>{if(S.buttons.length>=32)throw Error('Button limit reached');tab='Buttons';sel=S.buttons.push({...newButton(2,clamp(snap(x-W/2-54),Math.ceil(-W/2),Math.floor(W/2-108)),clamp(snap(y-12),0,456)),scene})-1}));
 if(artTargets.includes(scene)){
  item('Add rectangle',()=>addGraphic('Rectangle',x,y));item('Add ellipse',()=>addGraphic('Ellipse',x,y));item('Add text',()=>addGraphic('Text',x,y));
  if(clipArt)item('Paste layer',()=>addGraphic(clipArt.type,x,y,clipArt));
 }
 item(S.snap?'Disable snapping':'Enable snapping',()=>change(()=>S.snap=!S.snap));
 positionPopup(e)
};
function positionPopup(e){
 popup.hidden=false;popup.style.left=clamp(e.clientX,4,innerWidth-popup.offsetWidth-6)+'px';popup.style.top=clamp(e.clientY,4,innerHeight-popup.offsetHeight-6)+'px';popup.scrollTop=0
};
$('grid').onclick=()=>change(()=>S.grid=!S.grid);
$('snap').onclick=()=>change(()=>S.snap=!S.snap);
$('spacing').onchange=e=>change(()=>S.step=+e.target.value);

// Editor workspace state is separate from the HUD project, undo history and compiled files.
const dockLayoutKey='tf2.hud.studio.workspace.v1',dockPanelIds=['propDock','stackDock','libraryDock'];
const dockPanelNames={propDock:'Properties',stackDock:'Layers',libraryDock:'Library'};
const dockLayoutDefaults=()=>({version:1,leftWidth:290,rightWidth:380,panels:{
 propDock:{dock:'right',order:0,w:380,h:365,x:80,y:55},
 stackDock:{dock:'right',order:1,w:380,h:505,x:130,y:90},
 libraryDock:{dock:'left',order:0,w:290,h:700,x:45,y:45}
}});
function normalizeDockLayout(raw){
 const out=dockLayoutDefaults();
 if(!raw||typeof raw!=='object'||raw.version!==1)return out;
 const int=(v,lo,hi,d)=>Number.isFinite(v)?clamp(Math.round(v),lo,hi):d;
 for(const k of ['leftWidth','rightWidth'])out[k]=int(raw[k],210,680,out[k]);
 for(const id of dockPanelIds){
  const dst=out.panels[id],src=raw.panels?.[id];if(!src||typeof src!=='object')continue;
  if(['left','right','float'].includes(src.dock))dst.dock=src.dock;
  for(const [k,min,max] of [['order',0,2],['w',210,900],['h',140,1400],['x',0,4000],['y',0,4000]])dst[k]=int(src[k],min,max,dst[k])
 }
 for(const side of ['left','right','float'])dockPanelIds.filter(id=>out.panels[id].dock===side).sort((a,b)=>out.panels[a].order-out.panels[b].order).forEach((id,i)=>out.panels[id].order=i);
 return out
}
function loadDockLayout(){
 try{return normalizeDockLayout(JSON.parse(localStorage.getItem(dockLayoutKey)||'null'))}catch{return dockLayoutDefaults()}
}
let dockLayout=loadDockLayout(),dockGesture=null,dockReady=false;
function saveDockLayout(){try{localStorage.setItem(dockLayoutKey,JSON.stringify(dockLayout))}catch{}}
function resetDockLayout(){dockLayout=dockLayoutDefaults();applyDockLayout();saveDockLayout();if(advancedProperties)setAdvancedProperties(false)}
const sidePanelIds=side=>dockPanelIds.filter(id=>dockLayout.panels[id].dock===side).sort((a,b)=>dockLayout.panels[a].order-dockLayout.panels[b].order);
function updatePanelDock(id,side,order,save=true){
 if(!dockPanelIds.includes(id)||!['left','right','float'].includes(side))return false;
 const others=sidePanelIds(side).filter(k=>k!==id),index=Number.isFinite(order)?clamp(Math.round(order),0,others.length):others.length;
 dockLayout.panels[id].dock=side;others.splice(index,0,id);others.forEach((k,i)=>dockLayout.panels[k].order=i);
 for(const other of ['left','right','float'].filter(v=>v!==side))sidePanelIds(other).forEach((k,i)=>dockLayout.panels[k].order=i);
 applyDockLayout();if(save)saveDockLayout();return true
}
function updatePanelSize(id,w,h,save=true){
 if(!dockPanelIds.includes(id))return false;
 const p=dockLayout.panels[id];
 if(Number.isFinite(w)){
  p.w=clamp(Math.round(w),210,900);
  if(p.dock!=='float')dockLayout[p.dock+'Width']=clamp(p.w,210,680)
 }
 if(Number.isFinite(h))p.h=clamp(Math.round(h),140,1400);
 applyDockLayout();if(save)saveDockLayout();return true
}
function applyDockLayout(){
 if(!dockReady)return;
 const root=$('workspace'),r=root.getBoundingClientRect();
 const mobile=innerWidth<=740;
 root.classList.toggle('stock-workspace',!!stockPages[scene]);
 const sideOf=id=>mobile&&dockLayout.panels[id].dock==='float'?'right':dockLayout.panels[id].dock;
 const visible=side=>dockPanelIds.some(id=>sideOf(id)===side&&!$(id).hidden);
 const left=visible('left'),right=visible('right'),limit=Math.max(210,r.width-260);
 let lw=left?Math.min(dockLayout.leftWidth,limit):0,rw=right?Math.min(dockLayout.rightWidth,limit):0;
 if(left&&right&&lw+rw>limit){
  const factor=limit/(lw+rw);lw=Math.max(175,Math.round(lw*factor));rw=Math.max(175,Math.round(rw*factor))
 }
 root.style.setProperty('--left-dock',lw+'px');root.style.setProperty('--right-dock',rw+'px');
 $('leftDock').hidden=!left;$('dock').hidden=!right;$('floatDock').hidden=!visible('float');
 for(const [side,hostId] of [['left','leftDock'],['right','dock'],['float','floatDock']]){
  const host=$(hostId),ids=dockPanelIds.filter(id=>sideOf(id)===side).sort((a,b)=>dockLayout.panels[a].order-dockLayout.panels[b].order);
  ids.forEach((id,i)=>{
   const panel=$(id),p=dockLayout.panels[id];
   if(host.children[i]!==panel)host.insertBefore(panel,host.children[i]||null);
   panel.dataset.dock=side;panel.querySelector('.dock-picker').value=p.dock;
   if(side==='float'){
    const w=clamp(p.w,Math.min(210,r.width),Math.max(1,r.width-8)),h=clamp(p.h,Math.min(140,r.height),Math.max(1,r.height-8));
    panel.style.width=w+'px';panel.style.height=h+'px';panel.style.left=clamp(p.x,0,Math.max(0,r.width-w))+'px';panel.style.top=clamp(p.y,0,Math.max(0,r.height-h))+'px';
    panel.style.flexBasis='auto';panel.style.zIndex=String(2+p.order)
   }else{
    panel.style.width='';panel.style.height='';panel.style.left='';panel.style.top='';panel.style.zIndex='';
    panel.style.flexBasis=p.h+'px'
   }
  })
 }
}
function beginDockGesture(e,id,kind){
 if(dockGesture||moving||e.button!==0||e.isPrimary===false||innerWidth<=740)return;
 const panel=$(id),pr=panel.getBoundingClientRect(),root=$('workspace'),rr=root.getBoundingClientRect();
 e.preventDefault();e.stopPropagation();
 const before=JSON.parse(JSON.stringify(dockLayout));
 dockGesture={id,kind,pointer:e.pointerId,x:e.clientX,y:e.clientY,pr,rr,before,started:false};
 if(kind==='height'){
  const side=dockLayout.panels[id].dock;
  if(side!=='float'){
   const ids=sidePanelIds(side).filter(k=>!$(k).hidden),i=ids.indexOf(id);
   dockGesture.peer=ids[i+1]||null;
   dockGesture.sizes=Object.fromEntries(ids.map(k=>[k,$(k).getBoundingClientRect().height]))
  }
 }
}
function dockTarget(g,e){
 const r=$('workspace').getBoundingClientRect(),x=e.clientX-r.left,y=e.clientY-r.top;
 if(y<0||y>r.height||x<0||x>r.width)return null;
 const l=$('leftDock'),right=$('dock');
 const edge=Math.min(105,r.width/5);
 const leftWidth=l.hidden?0:l.getBoundingClientRect().width,rightWidth=right.hidden?0:right.getBoundingClientRect().width;
 if(x<=Math.max(edge,leftWidth))return 'left';
 if(x>=r.width-Math.max(edge,rightWidth))return 'right';
 return null
}
function moveDockGesture(e){
 const g=dockGesture;if(!g||e.pointerId!==g.pointer)return;
 const dx=e.clientX-g.x,dy=e.clientY-g.y;
 if(!g.started&&Math.abs(dx)+Math.abs(dy)<5)return;
 g.started=true;e.preventDefault();
 const root=$('workspace'),p=dockLayout.panels[g.id],r=root.getBoundingClientRect();
 if(g.kind==='move'){
  if(p.dock!=='float'||!g.lifted){
   p.w=clamp(Math.round(g.pr.width),210,900);p.h=clamp(Math.round(g.pr.height),140,1400);
   updatePanelDock(g.id,'float',99,false);g.lifted=true
  }
  p.x=Math.round(clamp(g.pr.left-g.rr.left+dx,0,Math.max(0,r.width-Math.min(p.w,r.width-8))));
  p.y=Math.round(clamp(g.pr.top-g.rr.top+dy,0,Math.max(0,r.height-Math.min(p.h,r.height-8))));
  root.dataset.dropSide=dockTarget(g,e)||'float';applyDockLayout()
 }else if(g.kind==='width'){
  const side=g.before.panels[g.id].dock,sign=side==='right'?-1:1;
  updatePanelSize(g.id,g.pr.width+dx*sign,null,false)
 }else if(g.kind==='height'){
  if(g.sizes){
   for(const [id,h] of Object.entries(g.sizes))dockLayout.panels[id].h=clamp(Math.round(h),140,1400);
   const max=g.peer?g.sizes[g.id]+g.sizes[g.peer]-140:Math.max(140,r.height);
   const h=clamp(Math.round(g.pr.height+dy),140,max);p.h=h;
   if(g.peer)dockLayout.panels[g.peer].h=clamp(Math.round(g.sizes[g.peer]+g.sizes[g.id]-h),140,1400);
   applyDockLayout()
  }else updatePanelSize(g.id,null,g.pr.height+dy,false)
 }
}
function finishDockGesture(e,cancel=false){
 const g=dockGesture;if(!g||e?.pointerId!=null&&e.pointerId!==g.pointer)return;
 dockGesture=null;delete $('workspace').dataset.dropSide;
 if(cancel){dockLayout=normalizeDockLayout(g.before);applyDockLayout();return}
 if(!g.started)return;
 if(g.kind==='move'&&e){
  const side=dockTarget(g,e);
  if(side){
   const ids=sidePanelIds(side).filter(id=>id!==g.id&&!$(id).hidden);
   const i=ids.findIndex(id=>{const r=$(id).getBoundingClientRect();return e.clientY<r.top+r.height/2});
   const beforeId=i<0?null:ids[i],all=sidePanelIds(side).filter(id=>id!==g.id);
   updatePanelDock(g.id,side,beforeId?all.indexOf(beforeId):all.length,false)
  }
 }
 applyDockLayout();saveDockLayout()
}
function initDockLayout(){
 const root=$('workspace');if(!root?.querySelector||dockReady)return;
 dockReady=true;root.classList.add('dock-ready');
 for(const id of dockPanelIds){
  const panel=$(id),head=panel.querySelector('.panelHead');
  panel.classList.add('workspacePanel');head.classList.add('dock-grip');
  head.title='Drag '+dockPanelNames[id]+' panel to move or dock it';
  head.onpointerdown=e=>{if(!e.target.closest('button,input,select,textarea'))beginDockGesture(e,id,'move')};
  const move=el('span','⋮⋮','dock-drag-icon');move.setAttribute('aria-hidden','true');head.prepend(move);
  const picker=select([['left','Dock left'],['right','Dock right'],['float','Float panel']],dockLayout.panels[id].dock,v=>updatePanelDock(id,v));
  picker.className='dock-picker';picker.title='Move '+dockPanelNames[id]+' panel';picker.setAttribute('aria-label','Move '+dockPanelNames[id]+' panel');head.append(picker);
  for(const [kind,label] of [['width','Resize width'],['height','Resize height']]){
   const grip=el('div',null,'dock-resize-'+kind);grip.title=label+' (drag or use arrow keys)';grip.tabIndex=0;
   grip.setAttribute('role','separator');grip.setAttribute('aria-label',label+' of '+dockPanelNames[id]);grip.setAttribute('aria-orientation',kind==='width'?'vertical':'horizontal');
   grip.onpointerdown=e=>beginDockGesture(e,id,kind);
   grip.onkeydown=e=>{
    const d=kind==='width'?({ArrowLeft:-20,ArrowRight:20}[e.key]):({ArrowUp:-20,ArrowDown:20}[e.key]);if(!d)return;
    e.preventDefault();const p=dockLayout.panels[id],r=panel.getBoundingClientRect();
    updatePanelSize(id,kind==='width'?r.width+d:null,kind==='height'?r.height+d:null)
   };panel.append(grip)
  }
 }
 $('resetWorkspace').onclick=resetDockLayout;
 window.addEventListener('pointermove',moveDockGesture);window.addEventListener('pointerup',e=>finishDockGesture(e));
 window.addEventListener('pointercancel',e=>finishDockGesture(e,true));window.addEventListener('blur',()=>finishDockGesture(null,true));
 window.addEventListener('keydown',e=>{if(e.key==='Escape'&&dockGesture){e.preventDefault();finishDockGesture(null,true)}});
 window.addEventListener('resize',()=>{if(dockGesture)finishDockGesture(null,true);applyDockLayout()});
 applyDockLayout()
}

const stockNames=['News mailbox','Loadout','Mann Co. Store','Settings','Play','Quit TF2','Resume game','Disconnect','News article'];
const gameNames=['Health cross','Class portrait','Weapon ammo','Chat','Kill feed','Round timer','Shared item meter (base)','Medic ÜberCharge','Sticky count / shield recharge','Sticky launch charge','Engineer buildings','Spy disguise','Bow charge','King of the Hill timers','Team status','Damage numbers','Crosshair','Target ID','CTF objectives','Engineer metal','Health background','Ammo background','Class portrait background',...genericMeterDefs.map(v=>v[1]),...meterBackgroundDefs.map(l=>l[0])];
function syncNativeSpeedometerRows(){
 const at=game.findIndex(l=>l[3]==='speedometer');
 if(at>=0){game.splice(at);gameNames.splice(at)}
 for(const l of nativeSpeedometerRows()){game.push(l);gameNames.push(l[0])}
}
function showItem(t,i,extend=false){
 if(!leave())return;
 draft=false;
 if(tab===t&&arranging()&&extend&&(t!=='Layers'||S.graphics[i].scene===scene)){selectObject(i,true);return}
 clearPageSelection();tab=t;filter='';$('inspect').scrollTop=0;
 if(t==='Layers')scene=S.graphics[i].scene;
 chooseLayer(i)
}
// Layer groups organize the editor only; the rows retain their native selection IDs and draw order.
function defaultFolder(t,i,l){
 const [name,,id,kind]=l;
 if(contextPage(t))return contextPageFolder(t,l);
 if(t==='Scoreboard'){
  if(['statistics','stat'].includes(kind))return 'Player statistics';
  if(kind==='players'||/PlayerList|Columns/i.test(id))return 'Team rosters';
  if(/^(?:bh_)?(?:BGscore)?(?:Blue|Red)/i.test(id))return 'Team headers';
  return 'Scoreboard frame & details'
 }
 if(['Loadout','Equipment','Items'].includes(t)&&dashboardLayer(l))return 'Shared dashboard navigation';
 if(t==='Loadout'){
  if(['classes','classButton','prompt','promptPosition'].includes(kind))return 'Class picker';
  if(kind==='shortcut')return 'Utility tiles';
  return 'Screen frame & navigation'
 }
 if(t==='Equipment'){
  if(['slots','slotStyle','card'].includes(kind))return 'Equipment cards';
  if(['model','label','toggle','presets','presetButton'].includes(kind))return 'Class & presets';
  return 'Screen frame & navigation'
 }
 if(t==='Items'){
  if(['items','itemStyle','itemCard'].includes(kind))return 'Item grid';
  if(['button','search'].includes(kind)||/^(NameFilter|CurPage)/.test(id))return 'Search & navigation';
  return 'Screen frame & labels'
 }
 if(t==='Gameplay'){
  if([0,1,2,17,19].includes(i)||gameBackgroundLayer(l))return 'Health, class & ammo';
  if(meterKinds.includes(l[3])||l[3]==='meterBg')return 'Weapon & item meters';
  if([10,11].includes(i)||l[3]==='speedometer')return 'Class abilities & meters';
  if([5,13,14,18].includes(i))return 'Round & objectives';
  return 'Combat & communication'
 }
 return 'Native menu controls'
}
function makeLayerFolder(name,id,rows){
 const a=btn('',()=>toggleLayerFolder(id),'folder');
 a.folderId=id;a.folderName=name;a.category='folder';a.searchText='';
 a.folderArrow=fa('chevron-down');a.folderIcon=fa('folder-open');
 a.append(a.folderArrow,a.folderIcon,el('span',name),el('small',String(rows.length)));
 a.title='Expand or collapse '+name;
 a.setAttribute('aria-controls',rows.map((r,j)=>(r.id='stack-group-'+encodeURIComponent(id)+'-'+j)).join(' '));
 return a
}
let previousRow=null;
function populateStack(){
 const stack=$('stack');const previousScroll=stack.scrollTop;stack.replaceChildren();let current=null;const groups=new Map();
 stackTools();
 function item(t,i,name,symbol,hidden=false,raw='',fn=null,folder='Other layers'){
  const active=pageLayerSelected(t,i);
  const g=t==='Layers'?S.graphics[i]:null,b=t==='Buttons'?S.buttons[i]:null;
  const row=el('div',null,'layerRow'+(active?' active':''));
  if(active&&i===sel)current=row;
  row.category=g?(g.type==='Text'?'text':g.src?'image':'shape'):b||t==='Menu & pause'?'button':t==='Players'?'player':t==='Background'?'image':t==='Resource'?'text':'hud';
  row.searchText=(name+' '+raw).toLowerCase();row.layerRef=pageRef(t,i);
  const preview=stockPages[t]?.[i],previewOnly=previewHideable(preview),nativeLayer=t==='Gameplay'?game[i]:t==='Menu & pause'?menu[i]:preview,decoration=decorativeLayer(nativeLayer);
  const native=t==='Gameplay'&&![5,17].includes(i)||t==='Menu & pause'&&![5,6,7,8].includes(i);
  if(g||b||native||previewOnly||decoration){
   const eye=mini(hidden?'eye-slash':'eye',(hidden?'Show ':'Hide ')+name,()=>change(()=>{
    if(g)g.visible=hidden;else if(b)b.show=hidden;else if(previewOnly)setPreviewHidden(preview,!hidden);else if(decoration)setDecorationVisible(nativeLayer,hidden);else{
     const l=(t==='Gameplay'?game:menu)[i];if(gameBackgroundLayer(l))setGameBackgroundVisible(l,hidden);else patch(l[1],info(l),{visible:hidden?1:0})
    }
   }));eye.disabled=draft||previewOnly&&!previewEditingAllowed();if(previewOnly&&!previewEditingAllowed())eye.title='Game-controlled layer; open Experimental preview to hide';if(hidden)eye.className+=' off';row.append(eye)
  }else row.append(el('span',null,'spacer'));
  const a=btn('',fn||((e)=>stackPick(t,i,e)),'pickRow');
  a.title=raw||name;if(t==='Menu & pause'&&sharedStock(i)){a.title+=' · Shared between menus';const icon=fa('link');icon.title='Shared TF2 control';row.append(icon)}a.setAttribute('aria-pressed',String(active));a.append(thumbnail(t,i),el('span',name,'layerName'));row.append(a);
  if(g)row.append(mini(g.locked?'lock':'lock-open',g.locked?'Unlock':'Lock',()=>change(()=>g.locked=!g.locked),draft));
  if(b||g&&!g.locked)enableReorder(row,t,i,b||g);
  if(!fn)row.oncontextmenu=e=>layerMenu(e,t,i);
  const id=scene+'/'+folder;row.groupId=id;
  if(!groups.has(id))groups.set(id,{name:folder,rows:[]});groups.get(id).rows.push(row)
 }

 function graphics(target){
  for(let i=S.graphics.length-1;i>=0;i--){
   const g=S.graphics[i];if(g.scene===target)item('Layers',i,isMenuHeader(g)?(target==='Pause'?'Pause header':'Menu header'):g.name,g.type==='Text'?'T':g.src?'IMG':'◇',!g.visible,g.type+' '+g.name,null,isMenuHeader(g)||['Stage vignette','Pause dimmer','Bottom fade'].includes(g.name)?'Header & backgrounds':'Custom artwork')
  }
 }
 function defaults(t,data,names){
  data.forEach((l,i)=>{
   if(t==='Menu & pause'&&!nativeHere(i))return;
   if(!hasControl(l))return;
   const folder=defaultFolder(t,i,l);
   item(t,i,names[i],'UI',previewHideable(l)?effectivePreviewHidden(l):decorativeLayer(l)?!decorationVisible(l):globalThis.__studioAssetPack&&t==='Menu & pause'&&nativeMenuRuntimeVisibility(l)?false:t==='Scoreboard'&&l[3]==='stat'?!statVisible(l[2]):val(info(l),'visible')==='0',l[2],null,folder);
   if(t==='Gameplay'&&(i===0||i===2)){
    for(const [name,id] of i===0?[['Health value','PlayerStatusHealthValue']]:[['Clip count','AmmoInClip'],['Reserve ammo','AmmoInReserve']])
     item('Resource',-1,name,'↳',false,id,()=>openRes(i===0?pfile:afile,id),folder)
   }
  })
 }
 if(scene==='Gameplay'){
  defaults('Gameplay',game,gameNames);graphics('Gameplay')
 }else if(stockPages[scene]){
  defaults(scene,stockPages[scene],stockPages[scene].map(l=>l[0]))
 }else{
  for(let i=S.buttons.length-1;i>=0;i--){const b=S.buttons[i];if(here(b))item('Buttons',i,b.label,'B',!b.show,'',null,'Custom buttons')}
  defaults('Menu & pause',menu,stockNames);graphics(scene);
  if(scene==='Menu'){
   positions.forEach((p,i)=>item('Players',i,p+' / '+(db.names[S.slots[i]]||'Empty'),String(i+1),false,'',null,'Player displays'));
   item('Background',0,[S.menuAnimation?'Animated native background':S.showPlayers&&!isStock()?'Live podium':'Normal menu','Custom background','Photo overlay'][['stage','photo','overlay'].indexOf(S.mode)],'BG',false,'',null,'Background')
  }
 }
 for(const [id,{name,rows}] of groups)stack.append(makeLayerFolder(name,id,rows),...rows);
 filterStack();
 stack.scrollTop=previousScroll;
 const key=scene+'-'+tab+'-'+sel;
 if(current&&key!==previousRow&&!current.hidden){
  const area=stack.getBoundingClientRect(),r=current.getBoundingClientRect();
  if(r.top<area.top||r.bottom>area.bottom)stack.scrollTop+=r.top-area.top-area.height/2+r.height/2
 }
 previousRow=key
}
$('layerSearch').oninput=filterStack;
function addButton(){
 if(!['Menu','Pause'].includes(scene)||!leave())return;draft=false;
 change(()=>{if(S.buttons.length>=32)throw Error('Maximum 32 buttons.');clearPageSelection();tab='Buttons';sel=S.buttons.length;S.buttons.push({...newButton(2,-54,Math.max(38,410-S.buttons.filter(here).length*30)),scene})})
}
$('newButton').onclick=addButton;
$('newArt').onclick=()=>{
 if(!artTargets.includes(scene)||!leave())return;
 draft=false;clearPageSelection();addGraphic($('newShape').value)
};
for(const t of types)$('newShape').add(new Option(t,t));
function workspace(){
 const advanced=advancedEditorTab(tab),standalone=specialEditorTabs.includes(tab);
 $('propDock').hidden=standalone;$('png').disabled=standalone;
 if(standalone){$('stackDock').hidden=$('libraryDock').hidden=true;$('preview').hidden=true;$('sourceDesk').hidden=false;$('options').hidden=true;$('canvasArea').className='reading';$('sourceDesk').append(detail);return}
 $('newButton').hidden=!['Menu','Pause'].includes(scene);
 $('newArt').hidden=$('newShape').hidden=!artTargets.includes(scene);
 $('stackDock').hidden=false;
 $('libraryDock').hidden=!advanced;
 $('layers').hidden=!advanced;
 $('libraryName').textContent=tab;
 $('dock').className=[advanced?'advanced':'',stockPages[scene]?'stock':''].join(' ').trim();

 if(tab==='Background'||tab==='Players'){
  const nodes=[...left.children];if(tab==='Players')nodes.splice(1);
  right.prepend(...nodes)
 }
 const detailTools={Buttons:1,Players:2,Gameplay:1,'Menu & pause':0}[tab]||(stockPages[tab]?detail.children.length:0);
 $('options').append(...[...detail.children].slice(0,detailTools));
 arrangePanel();
 if(!advanced&&['Menu','Pause'].includes(scene))$('options').append(btn(menuHeaderIndex()>=0?'Edit header':'Add header',editMenuHeader));
 if(!advanced&&scene==='Menu')$('options').append(btn('Background',()=>showItem('Background',0)),modeChoice());
 $('options').hidden=!$('options').children.length;
 $('sourceDesk').hidden=!advanced;
 (advanced?$('sourceDesk'):$('inspect')).append(detail);
 $('preview').hidden=tab==='Resources';
 $('canvasArea').className=advanced?'reading':'';
 populateStack();
}

const fa=name=>iconNode('solid/'+name);
const menuGlyphs=['envelope','shirt','store','gear','play','power-off','play','right-from-bracket','newspaper'];
const gameGlyphs=['heart-pulse','user','bullseye','comments','skull','stopwatch','bolt','syringe','bomb','shield','wrench','masks-theater','arrow-up','trophy','table-list','burst','crosshairs','id-card','flag','wrench','image','image','image',...genericMeterDefs.map(()=> 'bolt'),...meterBackgroundDefs.map(()=> 'image')];
const commandGlyphs={'Duplicate':'clone','Copy layer':'copy','Move to front':'arrow-up-long','Move to back':'arrow-down-long','Choose image':'image','Lock layer':'lock','Hide':'eye-slash','Delete':'trash-can','Choose icon':'shapes','Center horizontally':'align-center','Hide button':'eye-slash','Delete button':'trash-can','Inspect resource':'file-code','Hide control':'eye-slash','Add button here':'square-plus','Add rectangle':'square','Add ellipse':'circle','Add text':'font','Paste layer':'paste','Disable snapping':'magnet','Enable snapping':'magnet','Use equipped loadouts':'shirt','Use stock team':'users','Empty':'xmark'};
function actionRow(t,fn,icon){
 const checked=t.startsWith('✓ '),label=checked?t.slice(2):t;
 const a=btn('',()=>{dismiss();fn()},checked?'checked':'');
 a.append(fa(icon||(checked?'check':commandGlyphs[label.replace(/…$/,'')]||'user')),el('span',label));popup.append(a)
}
function mini(icon,label,fn,disabled=false){
 const a=btn('',fn,'mini');a.append(fa(icon));a.title=label;a.setAttribute('aria-label',label);a.disabled=disabled;return a
}
function buttonAppearance(b){
 if(b.opacity==null||b.opacity===100)return b;
 const v={...b};
 for(const k of ['alpha','edgeAlpha','textAlpha','iconAlpha'])v[k]=Math.round(b[k]*b.opacity/100);
 return v
}
function thumbnail(t,i){
 const frame=el('span',null,'thumb'),cv=el('canvas'),c=cv.getContext('2d');cv.width=90;cv.height=62;
 frame.append(cv);
 if(t==='Layers'){
  const g=S.graphics[i],r=visual(g),k=Math.min(80/r.w,54/r.h);
  c.translate(45,31);c.scale(k,k);paintGraphic(c,{...g,x:-g.w/2,y:-g.h/2,opacity:100,blend:'source-over'},0)
 }else if(t==='Buttons'){
  const b=S.buttons[i],k=Math.min(84/b.w,54/b.h);
  c.translate(45,31);c.scale(k,k);c.translate(-b.w/2,-b.h/2);
  c.fillStyle=css(rgb(b.bg,b.alpha));c.fillRect(0,0,b.w,b.h);
  if(b.edge){c.lineWidth=b.edge;c.strokeStyle=b.border;c.strokeRect(0,0,b.w,b.h)}
  const p=iconPos(b);if(hasIcon(b))paintIcon(c,b,p.x,p.y,p.size);
  if(b.display!=='icon'){c.fillStyle=b.fg;c.font='15px Barlow, sans-serif';c.textAlign='center';c.textBaseline='middle';c.fillText(b.label,(p.inset+b.w)/2,b.h/2,Math.max(1,b.w-p.inset-4))}
 }else{
  const l=stockPages[t]?.[i],stock=l&&hasControl(l)?l[3]==='classButton'||l[3]==='shortcut'?stockImage(materialKey(val(info(l),'inactiveimage'))):l[3]==='chrome'?stockImage(materialKey(val(info(l),'image'))):sampleLayer(l)?sampleImage(l,l[3]==='model'?art[classPortraitKey(role)]:l[6]<4?art[weaponsByClass[role][l[6]]]:null):null:null;
  const img=stock|| (t==='Players'?art[S.slots[i]]:t==='Background'?(S.mode!=='stage'&&image||art.stage):t==='Gameplay'&&i===1?art[classImage(role,team==='RED'?'red':'blue')]:null);
  if(img){
   const k=(stock?Math.min:Math.max)(90/img.width,62/img.height);c.drawImage(img,(90-img.width*k)/2,(62-img.height*k)/2,img.width*k,img.height*k)
  }else frame.replaceChildren(fa(t==='Gameplay'?(gameGlyphs[i]||'stopwatch'):t==='Menu & pause'?menuGlyphs[i]:t==='Players'?'user':stockPages[t]?'sliders':'font'))
 }
 return frame
}
const folderStorage='tf2.hud.studio.layer-folders.v1';
function restoreFolded(){
 try{const a=JSON.parse(localStorage.getItem(folderStorage)||'[]');
  return new Set(Array.isArray(a)?a.slice(0,128).filter(x=>typeof x==='string'&&x.length<=100):[]);
 }catch{return new Set()}
}
let kindFilter='',folded=restoreFolded();
function toggleLayerFolder(id){
 if(folded.has(id))folded.delete(id);else folded.add(id);
 try{localStorage.setItem(folderStorage,JSON.stringify([...folded]))}catch{}
 filterStack()
}
function stackTools(){
 const tools=$('layerTools'),bottom=$('layerActions');tools.replaceChildren();bottom.replaceChildren();
 const kinds=el('div',null,'kinds');
 for(const [id,glyph,label] of [['','filter','All layers'],['image','image','Images'],['text','font','Text'],['shape','shapes','Shapes'],['button','arrow-pointer','Buttons'],['player','user','Players'],['hud','crosshairs','HUD elements']]){
  const a=mini(glyph,label,()=>{kindFilter=kindFilter===id?'':id;populateStack()});
  a.className+=' '+(kindFilter===id?'pressed':'');kinds.append(a)
 }
 kinds.prepend(el('span','Kind'));tools.append(kinds);
 const group=selected(),g=group[0],artwork=tab==='Layers'&&!!g,buttonsMode=tab==='Buttons'&&!!g;
 const update=(k,v)=>change(()=>{for(const o of group)o[k]=v});
 const blend=select(blends.map(b=>[b,b==='source-over'?'Normal':b[0].toUpperCase()+b.slice(1).replaceAll('-',' ')]),g?.blend||'source-over',v=>update('blend',v));
 blend.disabled=!artwork;blend.title=artwork?'Blend selected artwork':'Blending applies to artwork';blend.setAttribute('aria-label','Blend mode');
 function percent(label,key){
  const n=input(g?.[key]??100,v=>update(key,v),'number',0,100);n.disabled=!g;
  if(group.some(o=>(o[key]??100)!==(g[key]??100))){n.value='';n.placeholder='—'}
  return add(el('label',label),n,document.createTextNode('%'))
 }
 const controls=el('div',null,'mix');controls.append(blend,percent('Opacity','opacity'),percent('Fill',buttonsMode?'alpha':'fillOpacity'));tools.append(controls);
 const up=dir=>change(()=>{
  if(artwork){
   const items=S.graphics,idx=items.map((o,i)=>o.scene===scene?i:-1).filter(i=>i>=0);
   const target=idx[clamp(idx.indexOf(sel)+dir,0,idx.length-1)];items.splice(sel,1);items.splice(target,0,g);sel=target
  }else{
   const ids=S.buttons.map((b,i)=>here(b)?i:-1).filter(i=>i>=0);const target=ids[clamp(ids.indexOf(sel)+dir,0,ids.length-1)];S.buttons.splice(sel,1);S.buttons.splice(target,0,g);sel=target
  }
 });
 bottom.append(mini('layer-group','Merge selected artwork (Ctrl+E)',mergeLayers,!artwork||group.length<2),mini('lock','Lock selected artwork',()=>update('locked',true),!artwork),
  mini('eye-slash','Hide selection',()=>update(artwork?'visible':'show',false),!g),
  mini('arrow-up-long','Move forward',()=>up(1),!g||group.length>1),
  mini('arrow-down-long','Move backward',()=>up(-1),!g||group.length>1),
  mini('clone','Duplicate layer',()=>artwork?duplicateArt():change(()=>{if(S.buttons.length>=32)throw Error('Button limit reached');sel=S.buttons.push({...cloneButton(g),y:Math.max(0,g.y-12)})-1}),!g||group.length>1),
  mini('square-plus','New artwork layer',()=>$('newArt').onclick(),!artTargets.includes(scene)),
  mini('trash-can','Delete selection',()=>change(()=>{const list=objects();for(const o of group)list.splice(list.indexOf(o),1);extraSelection=[];sel=Math.max(0,sel-1)}),!g))
}
function filterStack(){
 const q=$('layerSearch').value.trim().toLowerCase(),filtering=!!(q||kindFilter);
 const headers=new Map(),matches=new Set(),active=new Set();
 const rows=[...$('stack').children];
 for(const a of rows)if(a.folderId)headers.set(a.folderId,a);
 for(const a of rows){
  if(a.folderId)continue;
  const head=headers.get(a.groupId);
  const ok=(!kindFilter||a.category===kindFilter)&&(!q||a.searchText.includes(q)||head?.folderName.toLowerCase().includes(q));
  if(ok)matches.add(a.groupId);
  if(a.className.includes(' active'))active.add(a.groupId);
  a.hidden=!ok||(!filtering&&folded.has(a.groupId))
 }
 for(const [id,h] of headers){
  const expanded=filtering||!folded.has(id);h.hidden=!matches.has(id);
  h.setAttribute('aria-expanded',String(expanded));
  h.className='folder'+(!expanded&&active.has(id)?' has-active':'');
  const arrow=fa(expanded?'chevron-down':'chevron-right'),icon=fa(expanded?'folder-open':'folder');
  h.replaceChildren(arrow,icon,el('span',h.folderName),el('small',String(rows.filter(r=>r.groupId===id).length)));
 }
}
function layerMenu(e,t,i){
 e.preventDefault();dismiss();if(!leave())return;draft=false;if(pageSelection!==null&&pageLayerSelected(t,i)&&selectedSafeLayerMenu()){positionPopup(e);return}if(t===tab&&arranging()&&selected().includes(objects()[i])&&selected().length>1&&t==='Layers'){actionRow('Merge selected',mergeLayers,'layer-group');positionPopup(e);return}showItem(t,i);
 if((t==='Layers'||t==='Buttons')&&scene!=='Gameplay')actionRow('Copy to '+(scene==='Pause'?'Main Menu':'Pause Menu'),copyPageItem,'copy');
 if(t==='Layers'){
  const g=S.graphics[i];actionRow(g.locked?'Unlock':'Lock layer',()=>change(()=>g.locked=!g.locked),g.locked?'unlock':'lock');
  actionRow(g.visible?'Hide':'Show',()=>change(()=>g.visible=!g.visible),g.visible?'eye-slash':'eye');
  if(!g.locked){actionRow('Duplicate',duplicateArt);actionRow('Move to front',()=>shiftArt(100));actionRow('Move to back',()=>shiftArt(-100));actionRow('Delete',deleteArt)}
 }else if(t==='Buttons'){
  const b=S.buttons[i];actionRow('Choose icon',()=>pickIcon(b));actionRow(b.show?'Hide button':'Show button',()=>change(()=>b.show=!b.show),b.show?'eye-slash':'eye');
  actionRow('Delete button',()=>change(()=>S.buttons.splice(i,1)))
 }else if(t==='Players'){
  db.names.forEach((v,j)=>actionRow(v||'Empty',()=>change(()=>S.slots[i]=j),j===S.slots[i]?'check':'user'))
 }else if(t==='Background')actionRow('Choose image',()=>{requested=1;$('photo').click()});
 else{const l=list()[i];safeLayerMenu(l);if(advancedProperties)actionRow('Inspect resource',()=>openRes(l[1],l[2]))}
 positionPopup(e)
}
let draggedRow=null;
function enableReorder(row,t,i,o){
 row.draggable=true;
 row.ondragstart=e=>{
  draggedRow={t,i,o};e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',o.name||o.label)
 };
 row.ondragend=()=>{draggedRow=null;row.style.boxShadow=''};
 const accepts=()=>draggedRow&&draggedRow.t===t&&draggedRow.i!==i&&(draggedRow.o.scene||'Menu')===(o.scene||'Menu');
 row.ondragover=e=>{
  if(!accepts())return;
  e.preventDefault();e.dataTransfer.dropEffect='move';
  row.style.boxShadow='inset 0 '+(draggedRow.i<i?'2px':'-2px')+' #ffdb61'
 };
 row.ondragleave=()=>row.style.boxShadow='';
 row.ondrop=e=>{
  e.preventDefault();row.style.boxShadow='';
  if(!accepts()||!leave())return;
  const from=draggedRow.i;draggedRow=null;draft=false;
  change(()=>{
   tab=t;extraSelection=[];if(o.scene)scene=o.scene;
   const data=objects();data.splice(i,0,data.splice(from,1)[0]);sel=i
  },'Layer order updated')
 }
}

const storageKey='tf2.hud.studio.last.v1'+(globalThis.__studioAssetPack?.profileKey?.startsWith('custom_')?':'+globalThis.__studioAssetPack.profileKey:'');
let revision=0,largeDB=null,readyForSave=false;
function projectDB(){
 if(!largeDB)largeDB=new Promise((resolve,reject)=>{
  const req=indexedDB.open('HUD-Studio-Projects',1);
  req.onupgradeneeded=()=>req.result.createObjectStore('projects');
  req.onsuccess=()=>resolve(req.result);
  req.onerror=()=>reject(req.error)
 });
 return largeDB
}
async function largeProject(key,data){
 const db=await projectDB();
 return new Promise((ok,fail)=>{
  const tx=db.transaction('projects',data?'readwrite':'readonly'),store=tx.objectStore('projects');
  const req=data?store.put(data,key):store.get(key);
  tx.oncomplete=()=>ok(req.result);
  tx.onabort=()=>fail(tx.error)
 })
}
function savedStatus(msg){$('autosave').textContent=msg}
async function autosave(){
 if(!readyForSave||moving||draft)return;
 const id=++revision;
 try{
  const data=JSON.stringify({design:S,smart,guide,role,scene,mode,team,teamSize,healthState,pipePreview,medicPreview,presetPreview,classPreviewState,gameClassPreview,gameFlagPreview,equipmentDesignPreview,contextState,backpackPreviewPage,backpackPreviewCount,contextCraftingCategory,contextCraftingRecipeIndex,contextJoinState,contextModeState,contextRoundState,contextSpecialState,contextInspectionState,speedometerSample,pause,tab,sel,res,blockId});
  try{localStorage.setItem(storageKey,data)}
  catch(e){
   if(id!==revision)return;
   savedStatus('Saving locally…');
   const key=storageKey+':large';
   await largeProject(key,data);
   if(id!==revision)return;
   localStorage.setItem(storageKey,JSON.stringify({key}))
  }
  dirty=false;savedStatus('Saved locally')
 }catch(e){if(id===revision){dirty=true;savedStatus('Autosave unavailable · Save design')}}
}
async function restoreLocal(){
 const previous=S;
 try{
  const raw=localStorage.getItem(storageKey);if(!raw)return false;
  let p=JSON.parse(raw);
  if(p.key===storageKey+':large')p=JSON.parse(await largeProject(p.key));
  validate(p.design,true);
  // Retire untouched, generated Podium starter artwork in the hosted stock profile only.
  if(globalThis.__studioAssetPack?.profileKey==='stock'&&JSON.stringify(p.design.graphics)===JSON.stringify(chromeShapes('1920x1080')))p.design.graphics=[];
  S=p.design;
  if(!globalThis.__studioAssetPack?.profileKey?.startsWith('custom_'))for(const l of requiredControls())if(!globalThis.__studioAssetPack||hasControl(l))info(l);
  smart=p.smart!==false;guide=!!p.guide;
  $('guide').classList?.toggle('active',guide);
  scene=Object.hasOwn(pageNames,p.scene)?p.scene:'Menu';if(p.pause&&p.tab==='Menu & pause')scene='Pause';
  if(Number.isInteger(p.role)&&p.role>=1&&p.role<=9)role=p.role;
  mode=['CTF','Round','KOTH'].includes(p.mode)?p.mode:'CTF';
  if(['RED','BLU'].includes(p.team))team=p.team;
  if([6,12].includes(p.teamSize))teamSize=p.teamSize;
  if(['Full','Low','Overheal'].includes(p.healthState))healthState=p.healthState;
  pipePreview=p.pipePreview==='shield'?'shield':'count';medicPreview=p.medicPreview==='vaccinator'?'vaccinator':'normal';
  presetPreview=Number.isInteger(p.presetPreview)&&p.presetPreview>=0&&p.presetPreview<=3?p.presetPreview:0;
  classPreviewState=['active','near','far'].includes(p.classPreviewState)?p.classPreviewState:'active';gameClassPreview=p.gameClassPreview==='portrait'?'portrait':'model';gameFlagPreview=nativeFlagOptions.some(([v])=>v===p.gameFlagPreview)?p.gameFlagPreview:'home';equipmentDesignPreview=false;restoreContextPreview(p);
  pause=!!p.pause;
  if(tabs.includes(p.tab)||Object.hasOwn(stockPages,p.tab))tab=p.tab;
  if(p.mode==='Scoreboard'&&scene==='Gameplay'&&tab==='Gameplay')scene=tab='Scoreboard';
  if(Object.hasOwn(db.files,p.res))res=p.res;
  if(Number.isInteger(p.blockId)&&p.blockId>=0)blockId=p.blockId;
  if(Number.isInteger(p.sel)&&p.sel>=0)sel=p.sel;
  savedStatus('Restored local design');return true
 }catch(e){S=previous;tab='Buttons';sel=0;savedStatus('Could not restore local design');return false}
}

const pageNames={Menu:'Main Menu',Pause:'Pause Menu',Gameplay:'Gameplay',Scoreboard:'Scoreboard (Tab)',Loadout:'Loadout',Equipment:'Class Equipment',Items:'Item Picker'};
const pageViews={};
const buttonPageOf=b=>b.scene||'Menu';
const here=b=>buttonPageOf(b)===scene;
const nativeHere=i=>globalThis.__studioAssetPack?nativeMenuHere(menu[i],scene):scene==='Pause'?[1,2,3,4,6,7].includes(i):scene==='Menu'&&![6,7].includes(i);
const sharedStock=i=>globalThis.__studioAssetPack?nativeMenuShared(menu[i]):[1,2,3,4].includes(i);
function rememberView(){
 if(advancedEditorTab(tab))return;
 pageViews[scene]={tab,sel,item:arranging()?objects()[sel]:null,query:$('layerSearch').value,kind:kindFilter,scroll:$('stack').scrollTop}
}
function initialContextLayer(name){
 if(!contextPage(name))return 0;
 const preferred=name==='ClassPicker'?contextJoinState.classId:({TeamPicker:'teambutton0',PassTime:'ProgressLevelBar',Arena:'blueteam',MvM:'WaveCountLabel',Spectator:'ReinforcementsLabel',Killcam:'FreezeLabelKiller',RoundEnd:'WinningTeamLabel',EngineerStatus:'BuildingStatusItem',SpyDisguise:'class_item_1',ItemPickup:'modelpanelskv'}[name]||'');
 const rows=stockPages[name]||[],index=preferred?rows.findIndex(l=>l[2].toLowerCase()===preferred.toLowerCase()&&hasControl(l)):rows.findIndex(l=>hasControl(l)&&visibleControl(info(l))&&val(info(l),'ypos')!=='r-6969');
 return index>=0?index:Math.max(0,rows.findIndex(l=>hasControl(l)&&visibleControl(info(l))&&val(info(l),'ypos')!=='r-6969'))
}
function switchPage(name){
 if(!leave()||moving)return;
 rememberView();dismiss();draft=false;clearPageSelection();scene=name;pause=name==='Pause';filter='';
 const v=pageViews[name];
 tab=v?.tab||(pause?'Menu & pause':name==='Menu'?'Buttons':name);
 sel=v?.sel??(pause?6:initialContextLayer(name));
 if(v?.item&&arranging())sel=objects().indexOf(v.item);
 $('layerSearch').value=v?.query||'';kindFilter=v?.kind||'';
 $('stack').scrollTop=v?.scroll||0;$('inspect').scrollTop=0;
 render();autosave()
}
function drawPages(){
 const n=$('nav');n.replaceChildren();
 const icons={Menu:'layer-group',Pause:'pause',Gameplay:'crosshairs',Scoreboard:'table-list',Loadout:'users',Equipment:'shirt',Items:'box-open'};
 for(const [k,name] of Object.entries(pageNames)){
  if(contextPage(k))continue;
  const a=btn(name,()=>switchPage(k),scene===k?'document active':'document');
  a.prepend(fa(icons[k]));
  a.setAttribute('aria-pressed',String(scene===k));n.append(a)
 }
 const other=Object.entries(contextPageNames).filter(([page])=>contextPage(page));
 if(other.length){
  const groups=[['Items',['Backpack','Crafting','ItemPickup','QuickSwitch','HudInspect','ItemInspect']],['Joining',['TeamPicker','ClassPicker']],['Classes',['EngineerBuild','EngineerDestroy','EngineerStatus','Medic','SpyDisguise']],['Game modes',['Payload','ControlPoints','PassTime','Arena','MvM']],['Match views',['Spectator','Killcam','RoundEnd']]];
  const more=el('select');more.add(new Option('More screens...',''));
  const listed=new Set();
  for(const [label,pages] of groups){const group=el('optgroup');group.label=label;for(const [page,name] of other.filter(([page])=>pages.includes(page))){group.append(new Option(name,page));listed.add(page)}if(group.children.length)more.append(group)}
  for(const [page,name] of other)if(!listed.has(page))more.add(new Option(name,page));
  more.value=contextPage(scene)?scene:'';more.onchange=()=>{if(more.value)switchPage(more.value)};more.setAttribute('aria-label','More native screens');more.id='moreScreens';more.className=contextPage(scene)?'active':'';n.append(more)
 }
 n.append(el('div',null,'grow'));
 const customize=btn('Quick Customize',()=>{rememberView();go('Customize')},tab==='Customize'?'active':'');customize.prepend(fa('sliders'));customize.setAttribute('aria-pressed',String(tab==='Customize'));n.append(customize);
 const advanced=[['Screens','Screen resources'],['Colors','Color Scheme'],['Typography','Typography'],['Text','Text'],['Resources','Raw resources']];
 const tools=select([['','Advanced tools...'],...advanced],advanced.some(([name])=>name===tab)?tab:'',value=>{if(value){rememberView();go(value)}});tools.id='advancedTools';tools.className=advanced.some(([name])=>name===tab)?'active':'';tools.setAttribute('aria-label','Advanced editing tools');n.append(tools)
}
function normalizePage(){
 pause=scene==='Pause';
 if(stockPages[scene]&&!advancedEditorTab(tab))tab=scene;
 if(scene==='Gameplay'&&['Players','Background','Buttons','Menu & pause'].includes(tab)){tab='Gameplay';sel=0}
 if(scene==='Pause'&&['Players','Background'].includes(tab)){tab='Menu & pause';sel=6}
 if(tab==='Buttons'&&(!S.buttons[sel]||!here(S.buttons[sel])))sel=S.buttons.findIndex(here);
 if(tab==='Buttons'&&sel<0){tab='Menu & pause';sel=pause?6:0}
 if(tab==='Menu & pause'&&!nativeHere(sel))sel=pause?6:0;
 if(tab==='Layers'&&!activeArt()){
  sel=S.graphics.findLastIndex(g=>g.scene===scene);
  if(sel<0){tab=scene==='Gameplay'?'Gameplay':'Menu & pause';sel=pause?6:0}
 }
}
function copyPageItem(){
 const g=objects()[sel],dest=scene==='Pause'?'Menu':'Pause';
 change(()=>{
  const list=objects();
  if(list.length>=(tab==='Buttons'?32:64))throw Error('Layer limit reached');
  list.push({...cloneButton(g),scene:dest})
 },'Copied to '+pageNames[dest])
}
const GM='resource/gamemenu.res';
function containerRes(id,children,props={}){
 const wrap=block(id,{ControlName:'EditablePanel',fieldName:id,xpos:0,ypos:0,wide:'f0',tall:480,zpos:-190,visible:1,enabled:1,paintbackground:0,paintborder:0,mouseinputenabled:0,...props});
 return wrap.slice(0,wrap.lastIndexOf('}'))+'\n'+children+'\t}\n'
}
function compileVisibility(){
 if(globalThis.__studioAssetPack&&!menuTexture()&&!S.menuAnimation&&!hasGraphics('Pause')&&!(S.showPlayers&&isStock()&&S.slots.some(Boolean))&&!S.buttons.some(b=>b.show))return file(GM);
 const src=file(GM),root=childBlocks(parseKv(src))[0];
 if(!root)throw Error('Missing GameMenu resource root.');
 let text='';
 const register=(id,target,cmd='engine ',label='')=>{text+=block(id,{label,command:cmd,[target==='Pause'?'OnlyInGame':'OnlyAtMenu']:1})};
 if(menuTexture()||S.menuAnimation||S.showPlayers&&isStock()&&S.slots.some(Boolean))register(generatedPanel('StudioMenuArt'),'Menu');
 if(hasGraphics('Pause'))register(generatedPanel('StudioPauseArt'),'Pause');
 S.buttons.forEach((b,i)=>{if(b.show)register(generatedPanel('StudioButton')+i,buttonPageOf(b),trigger(b,i),b.display==='icon'?'':b.label);if(b.show&&b.popup)register(generatedPanel('StudioPopup')+i+'Page',buttonPageOf(b))});
 const output=src.slice(0,root.close)+text+src.slice(root.close);parseKv(output);return output
}

let popupView=null;
function cloneButton(b){return b.popup?{...b,popup:{...b.popup,items:b.popup.items.map(r=>({...r}))}}:{...b}}
function newPopup(){return {w:156,h:25,gap:2,fill:'#202124',color:'#ffffff',hover:'#554d32',side:'auto',items:[{label:'Loadout',action:4,cmd:''},{label:'Backpack',action:5,cmd:''}]}}
function popupBox(b){
 const p=b.popup,[w,h]=S.screen.split('x').map(Number),half=w*240/h,height=(p.items.length+1)*(p.h+p.gap)+p.gap;
 const up=p.side==='above'||p.side==='auto'&&b.y+b.h+height+3>480;
 return {x:clamp(b.x,Math.ceil(-half),Math.floor(half-p.w)),y:clamp(up?b.y-height-3:b.y+b.h+3,0,480-height),w:p.w,h:height}
}
function checkPopup(b,draft){
 const p=b.popup;
 if(!p||!Array.isArray(p.items)||p.items.length<1||p.items.length>10||!['auto','above','below'].includes(p.side)||![p.fill,p.color,p.hover].every(v=>/^#[a-f0-9]{6}$/i.test(v)))throw Error('Invalid popup menu.');
 for(const [v,a,z] of [[p.w,64,400],[p.h,16,34],[p.gap,0,6]])if(!Number.isInteger(v)||v<a||v>z)throw Error('Invalid popup dimensions.');
 for(const r of p.items){
  if(!clean(r.label,48)||!Number.isInteger(r.action)||!commands[r.action]||typeof r.cmd!=='string'||r.popup)throw Error('Check the popup actions.');
  if(!draft)action(r)
 }
}
function trigger(b,i){return b.popup?'engine vgui_togglepanel '+generatedPanel('StudioPopup')+i:action(b)}
function popupRes(b,i){
 if(!b.show||!b.popup)return '';
 const p=b.popup,r=popupBox(b),id=generatedPanel('StudioPopup')+i;
 const children=[...p.items,{label:'Close'}].map((v,j)=>{
  const key=id+'Row'+j;
  return block(key,{ControlName:'Button',fieldName:key,xpos:p.gap,ypos:p.gap+j*(p.h+p.gap),wide:p.w-2*p.gap,tall:p.h,visible:1,enabled:1,mouseinputenabled:1,actionsignallevel:3,paintbackground:1,paintborder:0,PaintBackgroundType:0,textAlignment:'center',font:b.font,labeltext:v.label,command:j===p.items.length?trigger(b,i):action(v),defaultBgColor_override:rgb(p.fill),armedBgColor_override:rgb(p.hover),depressedBgColor_override:rgb(p.hover),defaultFgColor_override:rgb(p.color),armedFgColor_override:rgb(p.color),depressedFgColor_override:rgb(p.color)})
 }).join('');
 const panel=containerRes(id,children,{visible:0,wide:r.w,tall:r.h,zpos:1,mouseinputenabled:1,paintbackground:1,bgcolor_override:'10 10 10 235'});
 return containerRes(id+'Page',panel,{xpos:'c'+(r.x>=0?'+':'')+r.x,ypos:r.y,wide:r.w,tall:r.h,zpos:15500+i,mouseinputenabled:0})
}
function previewPopup(){
 const b=S.buttons[sel];if(tab!=='Buttons'||!b?.show||!b.popup||!here(b)||popupView!==b)return;
 const p=b.popup,r=popupBox(b),x=W/2+r.x;
 box(x,r.y,r.w,r.h,'#101010');
 [...p.items,{label:'Close'}].forEach((v,j)=>{
  const y=r.y+p.gap+j*(p.gap+p.h);
  box(x+p.gap,y,r.w-2*p.gap,p.h,p.fill);text(v.label,x+r.w/2,y+p.h/2,14,p.color,r.w-10)
 })
}
function popupEditor(b){
 right.append(field('On click',select([['command','Run command'],['popup','Open custom menu · experimental']],b.popup?'popup':'command',v=>change(()=>{
  if(v==='popup'){b.popup=newPopup();popupView=b}else{delete b.popup;popupView=null}
 }))));
 if(!b.popup)return;
 const p=b.popup;
 right.append(hint('Uses vgui_togglepanel. TF2 may restrict this command. Preview shows the expanded menu. Use Close to dismiss it in game.'),
 btn(popupView===b?'Hide preview':'Show preview',()=>{popupView=popupView===b?null:b;render()},'wide'));
 for(const [i,r] of p.items.entries()){
  const edit=(k,v)=>change(()=>{r[k]=v;checkPopup(b,true)});
  right.append(title('Item '+(i+1)),field('Label',input(r.label,v=>edit('label',v))),
   field('Action',select(commands.map((a,j)=>[j,a[0]]),r.action,v=>edit('action',+v))),hint(commands[r.action][2]));
  if(r.action===custom)right.append(field('Console command',input(r.cmd,v=>edit('cmd',v))));
  right.append(row(mini('arrow-up-long','Move up',()=>change(()=>p.items.splice(i-1,0,p.items.splice(i,1)[0])),!i),
    mini('arrow-down-long','Move down',()=>change(()=>p.items.splice(i+1,0,p.items.splice(i,1)[0])),i===p.items.length-1),
    mini('trash-can','Remove item',()=>change(()=>p.items.splice(i,1)),p.items.length===1)))
 }
 if(p.items.length<10)right.append(btn('+ Menu item',()=>change(()=>p.items.push({label:'Reload HUD',action:2,cmd:''})),'wide'));
 const dim=(name,k,min,max)=>field(name,input(p[k],v=>change(()=>p[k]=v),'number',min,max));
 right.append(grid(dim('Width','w',64,400),dim('Row height','h',16,34),dim('Gap','gap',0,6),field('Opens',select(['auto','above','below'],p.side,v=>change(()=>p.side=v)))),grid(color(p,'fill','Menu fill'),color(p,'color','Menu text'),color(p,'hover','Hover')))
}

let requested=1;
$('photo').onchange=async e=>{const f=e.target.files[0];e.target.value='';if(!f)return;
 try{if(f.size>24000000||!['image/png','image/jpeg','image/webp'].includes(f.type))throw Error('Choose a PNG, JPEG or WebP under 24 MB.');
 const url=await new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>ok(r.result);r.onerror=no;r.readAsDataURL(f)});await loadImage(url);
 change(()=>{S.image=url;S.mode=requested===2?'overlay':'photo';S.menuAnimation='';checkAnimatedTextures(S)},'Background ready')}catch(e){warn(e)}
};
$('hudName').onchange=()=>{const name=$('hudName').value;if(!validHudName(name)){warn('Use a valid Windows folder name (letters, numbers, space, underscore or hyphen).');$('hudName').value=S.hudName;return}change(()=>{S.hudName=name},'HUD name updated')};
$('save').onclick=()=>{try{if(draft)throw Error('Apply source changes first.');validate(S);download(new Blob([JSON.stringify(S)],{type:'application/json'}),'My-HUD.json');dirty=false;noticeStudio('Design saved. Open the JSON here to continue.')}catch(e){warn(e)}};
$('open').onclick=()=>{if(leave())$('project').click()};
$('project').onchange=async e=>{const f=e.target.files[0];e.target.value='';if(!f)return;
 try{if(f.size>130000000)throw Error('Project exceeds 130 MB.');const p=JSON.parse(await f.text());validate(p);if(p.image)await loadImage(p.image);for(const src of new Set(p.graphics.map(g=>g.src).filter(Boolean)))await loadImage(src);
 if(!confirm('Open this design? Only load trusted files. HUD actions can run commands when installed in TF2.'))return;
 const old=S;S=p;equipmentDesignPreview=false;try{for(const l of requiredControls())info(l);compileMenu()}catch(e){S=old;throw e}
 draft=false;historyBack.length=future.length=0;for(const k in pageViews)delete pageViews[k];dirty=false;go('Buttons');autosave();noticeStudio('Design loaded')}catch(e){warn(e)}};
$('build').onclick=async()=>{
 if(draft||moving)return warn('Finish editing before exporting.');
 const button=$('build');button.disabled=true;noticeStudio('Packing the HUD…');
 try{
  await new Promise(ok=>setTimeout(ok,35));
  const files=compile(),blob=zip(files,usesShowcaseMap()?bytes($('map').textContent):null);
  download(blob,S.hudName+'.zip');noticeStudio('Extract '+S.hudName+' into tf/custom after moving the previous HUD out. Restart TF2.');
 }catch(e){warn(e)}finally{button.disabled=false}
};
$('png').onclick=()=>{draw(true);canvas.toBlob(blob=>download(blob,'HUD-preview.png'));draw()};
$('guide').onclick=()=>{guide=!guide;$('guide').classList.toggle('active',guide);draw();autosave()};
$('help').onclick=()=>$('manual').showModal();
function resetHud(){
 if(moving||dockGesture){warn('Finish dragging before resetting.');return false}
 if(!confirm('Reset the HUD design on every page to the default? This removes custom artwork, settings, and resource edits. You can Undo. Your editor workspace layout stays unchanged.'+(draft?' Unapplied source text will be discarded.':'')))return false;
 change(()=>{S=blank();equipmentDesignPreview=false;draft=false;clearPageSelection();blockId=0},'HUD reset to default. Undo to restore your previous design.');return true
}
$('resetHud').onclick=resetHud;
$('undo').onclick=()=>historyStep(historyBack,future);$('redo').onclick=()=>historyStep(future,historyBack);
for(const s of sizes)$('size').add(new Option(s.replace('x',' × '),s));
$('size').onchange=()=>{if(draft){$('size').value=S.screen;return warn('Apply your source changes first.')}change(()=>{const width=Math.ceil(W);S.screen=$('size').value;const [w,h]=S.screen.split('x').map(Number);for(const g of S.graphics)if(g.w===width&&g.x===-Math.round(width/2)){g.w=Math.ceil(w*480/h);g.x=-Math.round(g.w/2)}})};
window.addEventListener('beforeunload',e=>{if(dirty||draft){e.preventDefault();e.returnValue=''}});
window.addEventListener('keydown',e=>{if(pageSelectionShortcut(e))return;if(moving||/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)||!(e.ctrlKey||e.metaKey))return;
 const ids={s:'save',z:e.shiftKey?'redo':'undo',y:'redo'};if(ids[e.key.toLowerCase()]){e.preventDefault();$(ids[e.key.toLowerCase()]).click()}});
function prepareBaseline(){
 db.files[MAIN]=db.files[MAIN].replace(/^\t"PodiumQueue"\n[\s\S]*$/m,'}\n');
 if(db.files[MAIN].includes('"PodiumQueue"'))throw Error('Menu baseline mismatch.');
 // Keep Resume clear of Play on 5:4 and 4:3 screens. Saved resource overrides take precedence.
 db.files[DASH]=db.files[DASH].replace(/("fieldName"\s+"ResumeButton"\s+"xpos"\s+)"r298"/,'$1"r224"')
}
async function start(){
 db=globalThis.__studioAssetPack.database;
 if(!globalThis.__studioAssetPack)prepareBaseline();
 else {const extra=extraNativeMenuRows();menu.push(...extra);stockNames.push(...extra.map(l=>l[0]));menuGlyphs.push(...extra.map(()=> 'sliders'));stockPages.Scoreboard.push(...extraScoreRows())}
 setupCharacterNavigation();setupContextPages();
 const font=new FontFace('Barlow',bytes(db.fixed['resource/fonts/barlowcondensed-semibold.ttf']).buffer);try{await font.load();document.fonts.add(font)}catch(e){console.warn('Preview font unavailable',e)}
 await setupIcons();
 await Promise.all(Object.entries(preview.fonts).map(async ([name,data])=>{
  const face=new FontFace(name,bytes(data).buffer);
  try{await face.load();document.fonts.add(face)}catch(e){console.warn(name+' preview font unavailable',e)}
 }));
 await Promise.all(Object.entries(preview.images).map(async ([id,data])=>art[id]=await loadImage('data:image/png;base64,'+data)));
 await Promise.all(['game','stage',1,2,3,4,5,6,7,8,9].map(async id=>art[id]=await loadImage('data:image/png;base64,'+(db[id]||db.pics[id]))));
 const restored=await restoreLocal();render();initDockLayout();readyForSave=true;
 if(globalThis.__studioAssetPack)window.__studioBeforePackSwitch=async()=>{if(moving||draft)return false;await autosave();return !dirty};$('loading').remove();noticeStudio(restored?'Last design restored':'Drag an edge to stretch or a corner to resize. Shift-click to group.')
}

let fontId='HudFont_body',loadedFont='',fontObject;
async function syncFont(){
 if(loadedFont===S.fontData)return;
 loadedFont=S.fontData;
 if(fontObject)document.fonts.delete(fontObject);
 if(!S.fontData)return;
 const data=S.fontData;
 try{
  const face=await new FontFace('MyHud',bytes(data)).load();
  if(S.fontData!==data)return;document.fonts.add(face);fontObject=face;draw()
 }catch(e){warn(e)}
}
function fontPage(){
 schemeChooser();if(extendedSchemeTypography())return;
 const groups=childBlocks(findBlock(tree(SCHEME),'Fonts')).filter(x=>childBlocks(x).length>0);
 const group=groups.find(g=>g.name===fontId)||groups[0],entry=childBlocks(group)[0];
 const q=input('',()=>{});q.placeholder='Search fonts';const listEl=el('div',null,'list');
 const show=()=>{listEl.replaceChildren();for(const g of groups.filter(o=>o.name.toLowerCase().includes(q.value.toLowerCase())))listEl.append(btn(g.name,()=>{fontId=g.name;render()},g===group?'active':''))};
 show();left.append(title('Font styles'),q,listEl);
 const upload=el('input');upload.type='file';upload.accept='.ttf';upload.hidden=true;
 upload.onchange=async()=>{
  try{
   const f=upload.files[0];if(!f)return;
   if(f.size>8000000)throw Error('Choose a font under 8 MB.');
   const a=new Uint8Array(await f.arrayBuffer()),family=fontName(a);
   await new FontFace('Check',a).load();
   let data='';for(let i=0;i<a.length;i+=16000)data+=String.fromCharCode(...a.subarray(i,i+16000));
   change(()=>{S.fontData=btoa(data);S.family=family;patch(SCHEME,entry,{name:family})},'Custom font applied to '+group.name)
  }catch(e){warn(e)}
 };
 const families=[...new Set([val(entry,'name'),...(S.family?[S.family]:[]),'Barlow Condensed','TF2','TF2 Build','TF2 Secondary','Arial','Verdana','Tahoma','Trebuchet MS','Impact','Segoe UI',...groups.map(g=>val(childBlocks(g)[0],'name'))].filter(Boolean))];
 right.append(el('h2','Typography'),fileLabel(group.name),field('Family',select(families,val(entry,'name'),v=>change(()=>patch(SCHEME,entry,{name:v})))),props(SCHEME,entry,['tall','weight','antialias','outline','dropshadow','blur']),upload,
 btn(S.fontData?'Replace custom font':'Import a TTF',()=>upload.click(),'wide'),hint('One custom family per design. Pick it in each style that should use it. Use a font you can distribute.'),btn('All size variants',()=>openRes(SCHEME,group.name),'wide'));
 const preview=el('div','125    6 / 24    OVERTIME    +72    ÜberCharge','fontdemo');
 preview.style.fontFamily=val(entry,'name')===S.family&&S.family?'MyHud':val(entry,'name')==='Barlow Condensed'?'Barlow':val(entry,'name')+', sans-serif';
 preview.style.fontSize=clamp(fontHeight(group.name,20)*1.6,15,68)+'px';
 detail.append(el('h2',group.name),preview,hint('The canvas uses sample type. TF2 resolves language, display size and installed font variants at runtime.'));
}

start().catch(e=>{console.error(e);window.__studioPackLoadFailed(e)});
