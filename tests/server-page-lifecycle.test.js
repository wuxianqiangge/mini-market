const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
test('a delayed page entry cannot restart realtime polling after hide or unload',async()=>{
 let finish,started=0;const module={exports:{}};
 const market={hasSession:()=>true,refresh:()=>new Promise(r=>finish=r),errorToast:error=>{throw error;}};
 vm.runInNewContext(fs.readFileSync('utils/serverPage.js','utf8'),{module,require:name=>name==='./marketConfig'?{mode:'server'}:market});
 const page=module.exports({onShow(){started++;},onHide(){},data:{},setData(){}});
 const old=page.onShow();page.onHide();finish();await old;assert.equal(started,0);
 const current=page.onShow();finish();await current;assert.equal(started,1);
 const unloading=page.onShow();page.onUnload();finish();await unloading;assert.equal(started,1);
});
function lifecycleFixture(){
 let finish,loaded=0,shown=0;const module={exports:{}};let pending;
 const market={hasSession:()=>true,refresh:()=>pending||(pending=new Promise(r=>finish=()=>{pending=null;r();})),errorToast:e=>{throw e;}};
 vm.runInNewContext(fs.readFileSync('utils/serverPage.js','utf8'),{module,require:n=>n==='./marketConfig'?{mode:'server'}:market});
 const page=module.exports({data:{},setData(){},onLoad(options){loaded++;this.id=options.id;},onShow(){shown++;assert.equal(this.id,'item');}});
 return {page,finish:()=>finish(),counts:()=>({loaded,shown})};
}
test('initial onShow does not cancel the required onLoad initialization',async()=>{
 const f=lifecycleFixture(),load=f.page.onLoad({id:'item'}),show=f.page.onShow();f.finish();await Promise.all([load,show]);assert.deepEqual(f.counts(),{loaded:1,shown:1});
});
test('hidden delayed onLoad is deferred until returning and unload discards it',async()=>{
 for(const event of ['onHide','onUnload']){
  const f=lifecycleFixture(),load=f.page.onLoad({id:'item'});f.page[event]();f.finish();await load;assert.equal(f.counts().loaded,0);
  if(event==='onHide'){const show=f.page.onShow();f.finish();await show;assert.deepEqual(f.counts(),{loaded:1,shown:1});}
 }
});
