const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const config=JSON.parse(fs.readFileSync(path.join(__dirname,'../app.json'),'utf8'));
const routes=[...config.pages,...(config.subpackages || []).flatMap(s=>s.pages.map(p=>s.root+'/'+p))];
test('merchant reminder styles and templates are present and not excluded from the WeChat package',()=>{
 const project=JSON.parse(fs.readFileSync('project.config.json','utf8'));
 for(const ext of ['wxml']){
  const file='components/merchant-reminder-prompt/index.'+ext;assert.ok(fs.existsSync(file),file);
  assert.ok(!project.packOptions.ignore.some(rule=>rule.type==='folder'?(file===rule.value||file.startsWith(rule.value+'/')):rule.type==='file'&&rule.value===file),file+' excluded from package');
 }
 for(const file of ['pages/points/index.wxss','pages/release/index.less']){
  const style=fs.readFileSync(file,'utf8');assert.doesNotMatch(style,/@import[^;]*merchant-reminder-prompt/);
  for(const selector of ['merchant-reminder-mask','merchant-reminder-dialog','merchant-reminder-title','merchant-reminder-description','merchant-reminder-progress','merchant-reminder-note','merchant-reminder-skip'])assert.ok(style.includes('.'+selector),file+' missing '+selector);
 }
});
test('every registered page has JS, JSON, WXML and a supported style file',()=>{
 for(const route of routes){const base=path.join(__dirname,'..',route);for(const ext of ['.js','.json','.wxml'])assert.ok(fs.existsSync(base+ext),route+ext+' missing');assert.ok(fs.existsSync(base+'.wxss') || fs.existsSync(base+'.less'),route+' style missing');}
});
test('primary page static WXML event handlers exist in the page source',()=>{
 for(const route of config.pages){const base=path.join(__dirname,'..',route);const xml=fs.readFileSync(base+'.wxml','utf8'),js=fs.readFileSync(base+'.js','utf8');for(const m of xml.matchAll(/\b(?:bind|catch)(?::?[a-zA-Z]+)="([a-zA-Z_]\w*)"/g))assert.match(js+(js.includes('/serverPage')?fs.readFileSync('utils/serverPage.js','utf8'):''),new RegExp('\\b'+m[1]+'\\s*(?:\\(|=\\s*(?:async\\s+)?function\\s*\\()'),route+' handler '+m[1]+' missing');}
});
test('registered primary-page JSON files parse',()=>{
 for(const route of config.pages)JSON.parse(fs.readFileSync(path.join(__dirname,'..',route+'.json'),'utf8'));
});

test('homepage prominently offers selling monsters',()=>{const xml=fs.readFileSync(path.join(__dirname,'../pages/home/index.wxml'),'utf8');assert.match(xml,/出售怪物/);assert.doesNotMatch(xml,/发布闲置/);});
