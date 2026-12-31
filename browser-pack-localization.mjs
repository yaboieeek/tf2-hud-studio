// Local-only language extraction. No network, Node APIs or writes to game files.
const locales=['brazilian','bulgarian','czech','danish','dutch','english','finnish','french','german','greek','hungarian','italian','japanese','korean','koreana','latam','norwegian','polish','portuguese','romanian','russian','schinese','spanish','swedish','tchinese','thai','turkish','ukrainian','vietnamese'];
const wanted=[['tf','tf_english.txt',true],['tf','tf_russian.txt',false],...locales.map(lang=>['hl2','chat_'+lang+'.txt',false])];
function checkAbort(signal){
 if(signal?.aborted)throw signal.reason??new DOMException('Aborted','AbortError')
}

export async function buildBrowserLocalization(folder,{signal,onProgress}={}){
 const sources={};let done=0;
 for(const [dir,name,required] of wanted){
  checkAbort(signal);
  const localPath=dir+'/resource/'+name;
  try{
   const file=await folder.get(localPath);
   checkAbort(signal);
   if(!file)throw Error('Missing language file');
   if(file.size<4||file.size%2||file.size>20*1024*1024)throw Error('Unexpected language file size');
   const bytes=new Uint8Array(await file.arrayBuffer());
   checkAbort(signal);
   if(bytes.length!==file.size||bytes[0]!==255||bytes[1]!==254)throw Error('Expected stock UTF-16LE BOM');
   const src=new TextDecoder('utf-16le',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(2));
   if(!/^\s*"lang"\s*\{/i.test(src)||!/"Tokens"\s*\{/i.test(src)||typeof src.isWellFormed==='function'&&!src.isWellFormed())throw Error('Invalid stock localization text');
   sources['resource/'+name]=src;
  }catch(error){
   checkAbort(signal);
   if(required)throw Error('Cannot read required TF2 language file '+localPath+': '+error.message);
  }
  onProgress?.({phase:'localization',done:++done,total:wanted.length,file:localPath});
 }
 return sources
}
