const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
test('merchant permissions are shown on release and admin has separate audited configuration',()=>{
 assert.match(fs.readFileSync('pages/release/index.wxml','utf8'),/merchantPermission.active/);
 const admin=fs.readFileSync('server/admin.html','utf8');
 assert.match(admin,/经营与发布权限/);assert.match(admin,/feeDay/);assert.match(admin,/feeMonth/);assert.match(admin,/\/fee-periods\?/);assert.match(admin,/record\.withdrawalRequested/);assert.match(admin,/record\.net/);assert.match(admin,/record\.fee/);assert.match(admin,/merchantVersion/);
});
