// Bound decoded bytes even when an upstream omits or misreports Content-Length.
export async function discardResponseBody(response){
 try{await response.body?.cancel();}catch{/* Already closed/errored; never mask the original failure. */}
}
export async function readResponseText(response,maxBytes){
 if(!Number.isSafeInteger(maxBytes)||maxBytes<=0)throw new TypeError('Invalid response byte limit');
 const tooLarge=()=>Object.assign(new Error('Response body exceeds byte limit'),{code:'RESPONSE_TOO_LARGE'});
 if(Number(response.headers?.get('content-length'))>maxBytes){await discardResponseBody(response);throw tooLarge();}
 if(!response.body?.getReader){
  const text=await response.text();if(Buffer.byteLength(text)>maxBytes)throw tooLarge();return text;
 }
 const reader=response.body.getReader(),chunks=[];let size=0,complete=false;
 try{
  for(;;){const part=await reader.read();if(part.done){complete=true;break;}size+=part.value.byteLength;if(size>maxBytes)throw tooLarge();chunks.push(part.value);}
  return new TextDecoder().decode(Buffer.concat(chunks,size));
 }finally{
  if(!complete)try{await reader.cancel();}catch{}
  reader.releaseLock?.();
 }
}
