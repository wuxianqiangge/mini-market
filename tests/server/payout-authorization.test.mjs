import test from 'node:test';import assert from 'node:assert/strict';import {authorizationMatches} from '../../server/src/payoutAuthorization.js';
const a={out_authorization_no:'A1',appid:'wx1',openid:'o1',scene_id:'1009'};
test('official query may omit the optional scene while mandatory identity remains strict',()=>{
 const r={out_authorization_no:'A1',appid:'wx1',openid:'o1',state:'TAKING_EFFECT',authorization_id:'123'};
 assert.equal(authorizationMatches(r,a),true);
 for(const key of ['out_authorization_no','appid','openid']){assert.equal(authorizationMatches({...r,[key]:'other'},a),false);const missing={...r};delete missing[key];assert.equal(authorizationMatches(missing,a),false);}
 for(const transfer_scene_id of ['1000',null,'',1009])assert.equal(authorizationMatches({...r,transfer_scene_id},a),false);
 assert.equal(authorizationMatches({...r,authorization_id:undefined},a),false);
});
test('only matching provider authorization binds to the account',()=>{assert.equal(authorizationMatches({...a,transfer_scene_id:'1009',state:'TAKING_EFFECT',authorization_id:'123'},a),true);assert.equal(authorizationMatches({...a,transfer_scene_id:'1009',state:'TAKING_EFFECT',authorization_id:'123',openid:'other'},a),false);assert.equal(authorizationMatches({...a,transfer_scene_id:'1000',state:'TAKING_EFFECT',authorization_id:'123'},a),false);assert.equal(authorizationMatches({state:'success'},a),false);});
