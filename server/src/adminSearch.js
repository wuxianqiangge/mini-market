// SQL identifiers come only from each route's static field map; values stay bound.
export function adminSearchPlan(search,{codes={},references={},ids=[],text=[]},parameter){
 if(!Number.isInteger(parameter) || parameter<1)throw Error('Invalid search parameter');
 const p='$'+parameter;
 if(!search)return {sql:p+"::text=''",value:''};
 const code=search.match(/^(MM|U|G)([0-9]+)$/i),prefix=code?.[1].toUpperCase();
 if(code && codes[prefix]){
  const value=code[2].replace(/^0+/,'') || '0';
  if(value.length>19 || BigInt(value)>9223372036854775807n)throw Object.assign(Error('业务编号超出有效范围'),{status:400});
  const target=references[prefix]?'(SELECT id FROM '+references[prefix]+' WHERE public_no='+p+'::bigint)':p+'::bigint';
  return {sql:'('+codes[prefix].map(c=>c+'='+target).join(' OR ')+')',value};
 }
 if(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(search))return {sql:'('+ids.map(c=>c+'='+p+'::uuid').join(' OR ')+')',value:search.toLowerCase()};
 return {sql:'('+[...ids.map(c=>'strpos('+c+'::text,'+p+')>0'),...text.map(c=>"strpos(lower(coalesce("+c+",'')),lower("+p+'))>0')].join(' OR ')+')',value:search};
}
