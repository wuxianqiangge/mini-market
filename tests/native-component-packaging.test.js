const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
test('native filtering cannot remove transitive components already selected by the dependency packer',()=>{
 const project=JSON.parse(fs.readFileSync('project.config.json','utf8'));
 const local=fs.existsSync('project.private.config.json')?JSON.parse(fs.readFileSync('project.private.config.json','utf8')):{};
 const effective={...project.setting,...local.setting};
 assert.equal(project.setting.ignoreUploadUnusedFiles,false);assert.equal(project.setting.ignoreDevUnusedFiles,false);assert.equal(effective.ignoreDevUnusedFiles,false);assert.equal(effective.ignoreUploadUnusedFiles,false);
});
test('bottom navigation component closure is present and never excluded from upload',()=>{
 const p=JSON.parse(fs.readFileSync('project.config.json','utf8'));const seen=new Set();
 function component(base){if(seen.has(base))return;seen.add(base);for(const ext of ['.js','.json','.wxml','.wxss']){if(base==='custom-tab-bar/index'&&ext==='.wxss'&&!fs.existsSync(base+ext))continue;const f=base+ext;if(!fs.existsSync(f)&&ext==='.wxss'&&fs.existsSync(base+'.less'))continue;assert.ok(fs.existsSync(f),'missing '+f);assert.ok(!p.packOptions.ignore.some(r=>r.type==='folder'?(f===r.value||f.startsWith(r.value+'/')):r.type==='file'&&r.value===f),'excluded '+f);}
  const config=JSON.parse(fs.readFileSync(base+'.json','utf8'));for(const spec of Object.values(config.usingComponents||{})){const target=spec.startsWith('.')?path.posix.join(path.posix.dirname(base),spec):spec.startsWith('/')?spec.slice(1):'miniprogram_npm/'+spec;component(path.posix.normalize(target));}
 }
 component('custom-tab-bar/index');assert.ok(seen.has('miniprogram_npm/tdesign-miniprogram/icon/icon'));assert.ok(seen.has('miniprogram_npm/tdesign-miniprogram/badge/badge'));
});
