/* Read the actual client dependency graph; preserve local sources and exclude unused files from upload. */
const fs=require('node:fs');
const path=require('node:path');
const {validateWxmlExpressions}=require('./wxml-expressions.cjs');
const root=path.resolve(__dirname,'..');
// npm ci installs the pinned pre-built TDesign mini-program files.
const libraryDir=path.join(root,'node_modules/tdesign-miniprogram/miniprogram_dist');
if(!fs.existsSync(libraryDir)) throw Error('Please run npm ci --ignore-scripts in the project root first.');
fs.cpSync(libraryDir,path.join(root,'miniprogram_npm/tdesign-miniprogram'),{recursive:true,filter:f=>!['.DS_Store','.wechatide.ib.json'].includes(path.basename(f))});
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const exists=p=>fs.existsSync(path.join(root,p));
const normalize=p=>path.posix.normalize(p.replaceAll('\\','/'));
const app=JSON.parse(read('app.json'));
const pages=[...app.pages,...(app.subpackages||[]).flatMap(s=>s.pages.map(p=>s.root+'/'+p))];
let needed=new Set(),pending=[];
function add(p){p=normalize(p);if(p.startsWith('../')||path.isAbsolute(p))throw Error('Invalid client path '+p);if(!exists(p))throw Error('Missing client dependency '+p);if(!needed.has(p)){needed.add(p);pending.push(p);}}
function resolve(from,spec,extensions=['','.js','.wxs','.wxss','.wxml','/index.js']){
 if(/^(https?:|data:|wxfile:|plugin:)/.test(spec))return null;
 const base=normalize(spec.startsWith('/')?spec.slice(1):spec.startsWith('.')?path.posix.join(path.posix.dirname(from),spec):'miniprogram_npm/'+spec);
 for(const ext of extensions)if(exists(base+ext)&&fs.statSync(path.join(root,base+ext)).isFile())return base+ext;
 throw Error('Unresolved '+spec+' in '+from);
}
function component(from,spec){const base=resolve(from,spec,['.json']).slice(0,-5);for(const ext of ['.json','.js','.wxml','.wxss','.less'])if(exists(base+ext))add(base+ext);}
function drain(){while(pending.length){
 const file=pending.pop();if(!/\.(js|json|wxml|wxs|less|wxss)$/.test(file))continue;const text=read(file);
 if(file.endsWith('.wxml'))validateWxmlExpressions(text,file);
 if(file.endsWith('.json'))for(const spec of Object.values(JSON.parse(text).usingComponents||{}))component(file,spec);
 if(/\.(js|wxs)$/.test(file))for(const match of text.matchAll(/(?:\brequire\s*\(\s*|\bfrom\s+|\bimport\s+)["']([^"']+)["']/g)){const p=resolve(file,match[1]);if(p)add(p);}
 if(file.endsWith('.wxml'))for(const match of text.matchAll(/<(?:wxs|import|include)\b[^>]*\bsrc=["']([^"']+)["']/g)){const p=resolve(file,match[1]);if(p)add(p);}
 if(/\.(less|wxss)$/.test(file))for(const match of text.matchAll(/@import\s+["']([^"']+)["']/g)){const p=resolve(file,match[1]);if(p)add(p);}
 for(const match of text.matchAll(/["'(](\/static\/[^"')\s]+\.(?:png|jpg|jpeg|gif|svg|webp|mp3|mp4))["')]/g))add(match[1].slice(1));
}}
// Components used only inside a subpackage belong there. Copy their precise npm closure,
// including WXS/style dependencies; page URLs and UI remain unchanged.
for(const subpackage of app.subpackages||[]){
 needed=new Set();pending=[];const updates=[];
 for(const name of subpackage.pages){
  const configPath=subpackage.root+'/'+name+'.json',config=JSON.parse(read(configPath));
  for(const [tag,spec] of Object.entries(config.usingComponents||{})){
   let library=resolve(configPath,spec.replace('/'+subpackage.root+'/vendor/miniprogram_npm/','/miniprogram_npm/'),['.json']).slice(0,-5);
   const previousPrefix=subpackage.root+'/vendor/';if(library.startsWith(previousPrefix))library=library.slice(previousPrefix.length);
   if(!library.startsWith('miniprogram_npm/'))continue;
   component('app.json','/'+library);
   config.usingComponents[tag]='/'+subpackage.root+'/vendor/'+library;
  }
  updates.push([configPath,config]);
 }
 drain();
 for(const file of needed){if(!file.startsWith('miniprogram_npm/'))continue;const destination=path.join(root,subpackage.root,'vendor',file);fs.mkdirSync(path.dirname(destination),{recursive:true});fs.copyFileSync(path.join(root,file),destination);}
 for(const [file,config] of updates)fs.writeFileSync(path.join(root,file),JSON.stringify(config,null,2)+'\n');
}
needed=new Set();pending=[];
add('app.json');add('app.js');add('app.less');add('sitemap.json');
for(const base of [...pages,'custom-tab-bar/index'])for(const ext of ['.js','.json','.wxml','.wxss','.less'])if(exists(base+ext))add(base+ext);
drain();
const ignore=[];
function excludeTree(directory){
 if(!exists(directory))return;
 const prefix=directory+'/';if(![...needed].some(p=>p===directory||p.startsWith(prefix))){ignore.push({type:'folder',value:directory});return;}
 for(const item of fs.readdirSync(path.join(root,directory),{withFileTypes:true})){
  const p=directory+'/'+item.name;
  if(item.isDirectory())excludeTree(p);else if(!needed.has(p))ignore.push({type:'file',value:p});
 }
}
for(const directory of ['miniprogram_npm','static','utils','components'])excludeTree(directory);
for(const subpackage of app.subpackages||[])excludeTree(subpackage.root+'/vendor');
for(const directory of ['server','deploy','docs','tests','mock','api','behaviors','config','node_modules','scripts','.git','.github','.superpowers','.agents','.codex','.vscode'])if(exists(directory))ignore.push({type:'folder',value:directory});
for(const file of ['config.js','README.md','LICENSE','NOTICE.md','SECURITY.md','.env','.env.local','server.env','package-lock.json','package.json','.eslintrc.js','.eslintignore','.prettierrc.yml','.prettierignore','.gitignore','.gitattributes','project.private.config.json'])if(exists(file))ignore.push({type:'file',value:file});
const project=JSON.parse(read('project.config.json'));
for(const file of needed)if(ignore.some(rule=>rule.type==='folder'?(file===rule.value||file.startsWith(rule.value+'/')):rule.type==='file'&&rule.value===file))throw Error('Required client file excluded from package: '+file);
project.packOptions={...project.packOptions,ignore,include:project.packOptions.include||[]};
// We already exclude files from the complete dependency closure above.
// A second heuristic filter can drop indirect/template component dependencies
// (for example tab-bar-item -> icon/badge) despite their usingComponents edges.
project.setting.ignoreUploadUnusedFiles=false;
project.setting.ignoreDevUnusedFiles=false;
fs.writeFileSync(path.join(root,'project.config.json'),JSON.stringify(project,null,2)+'\n');
const privatePath=path.join(root,'project.private.config.json');
if(fs.existsSync(privatePath)){
 const local=JSON.parse(fs.readFileSync(privatePath,'utf8'));
 local.setting={...local.setting,ignoreDevUnusedFiles:false,ignoreUploadUnusedFiles:false};
 fs.writeFileSync(privatePath,JSON.stringify(local,null,2)+'\n');
}
const total=[...needed].reduce((n,p)=>n+fs.statSync(path.join(root,p)).size,0);
const mainFiles=[...needed].filter(p=>!(app.subpackages||[]).some(s=>p.startsWith(s.root+'/')));
const media=[...needed].filter(p=>/\.(png|jpg|jpeg|gif|svg|webp|mp3|mp4)$/i.test(p));
const sum=files=>files.reduce((n,p)=>n+fs.statSync(path.join(root,p)).size,0);
const unusedDeclarations=[];
for(const base of [...pages,'custom-tab-bar/index']){const config=JSON.parse(read(base+'.json')),xml=read(base+'.wxml');for(const tag of Object.keys(config.usingComponents||{}))if(!new RegExp('<'+tag+'(?=[\\s/>])').test(xml))unusedDeclarations.push(base+':'+tag);}
const report={estimatedSourceBytes:total,estimatedMainSourceBytes:sum(mainFiles),mediaBytes:sum(media),mediaFiles:media,dependencyFiles:needed.size,excludedEntries:ignore.length,lazyCodeLoading:app.lazyCodeLoading,unusedDeclarations,notes:'Source estimate only; final compiled package size and WeChat code-quality checks must be confirmed in Developer Tools.'};
fs.mkdirSync(path.join(root,'deploy/artifacts'),{recursive:true});fs.writeFileSync(path.join(root,'deploy/artifacts/wechat-package-audit.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
if(unusedDeclarations.length||app.lazyCodeLoading!=='requiredComponents'||sum(media)>200*1024||sum(mainFiles)>1.5*1024*1024)process.exitCode=1;
