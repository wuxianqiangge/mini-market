const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
test('public health locations rate-limit requests and overwrite untrusted client IP',()=>{
 for(const file of ['deploy/nginx-native.conf.template']){
  const text=fs.readFileSync(file,'utf8'),block=text.match(/location = \/health \{([^}]+)\}/)?.[1];assert.ok(block,file);assert.match(block,/limit_req zone=market burst=10 nodelay;/);assert.match(block,/limit_req_status 429;/);assert.match(block,/proxy_set_header X-Real-IP \$remote_addr;/);assert.match(block,/proxy_read_timeout 10s;/);
 }
});
