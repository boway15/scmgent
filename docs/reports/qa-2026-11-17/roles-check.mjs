import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
const base='http://127.0.0.1:8081'; const results=[];
async function req(label,path,method='GET',body,cookie,expected=[200]) {
 const start=performance.now(); const response=await fetch(base+path,{method,headers:{...(body!==undefined?{'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{})},body:body!==undefined?JSON.stringify(body):undefined,signal:AbortSignal.timeout(20000)});
 const text=await response.text(); let data;try{data=JSON.parse(text);}catch{}
 const result={label,path,status:response.status,expected,pass:expected.includes(response.status),ms:Math.round(performance.now()-start),contentType:response.headers.get('content-type'),message:data?.message}; results.push(result); console.log(JSON.stringify(result));
 return {data,cookie:response.headers.get('set-cookie')?.split(';')[0]};
}
const password=fs.readFileSync('docker-compose.yml','utf8').match(/BOOTSTRAP_ADMIN_PASSWORD:\s*"([^"]+)"/)?.[1];
const admin=await req('admin login','/api/auth/login','POST',{email:'admin@scm.local',password});
let testId;
try{
 const account=await req('register QA pending','/api/auth/register','POST',{email:`qa-acceptance-${Date.now()}@example.invalid`,password:randomBytes(24).toString('hex'),name:'QA临时验收账户-20261117'});
 testId=account.data?.user?.id; if(!testId) throw new Error('No test account id');
 for(const path of ['/api/skus','/api/users','/api/reorder/suggestions','/api/sales-forecast-versions']) await req('pending denied',path,'GET',undefined,account.cookie,[403]);
 const roles=await req('roles','/api/roles','GET',undefined,admin.cookie);
 const list=Array.isArray(roles.data)?roles.data:roles.data?.items??roles.data?.roles??[];
 const viewer=list.find(r=>r.code==='viewer'); if(viewer){
  await req('assign test viewer',`/api/users/${testId}`,'PATCH',{roleId:viewer.id},admin.cookie);
  await req('viewer admin denied','/api/users','GET',undefined,account.cookie,[403]);
  await req('viewer mutation denied','/api/skus/00000000-0000-0000-0000-000000000000','PATCH',{name:'QA should be rejected'},account.cookie,[403]);
  await req('viewer task denied','/api/tasks/stock-alert','POST',{},account.cookie,[401,403]);
 }
 await req('actual forecast list','/api/sales-forecast-versions?page=1&pageSize=5','GET',undefined,admin.cookie);
 await req('unknown API JSON 404','/api/qa-nonexistent-route','GET',undefined,admin.cookie,[404]);
 await req('invalid SKU ID','/api/skus/not-a-uuid','GET',undefined,admin.cookie,[400,404]);
 await req('invalid forecast ID','/api/sales-forecast-versions/not-a-uuid','GET',undefined,admin.cookie,[400,404]);
 for(let i=0;i<12;i++) await req('invalid login bounded burst '+(i+1),'/api/auth/login','POST',{email:'qa-nonexistent@example.invalid',password:'invalid-test'},undefined,[401,429]);
}finally{
 if(testId) await req('deactivate QA account',`/api/users/${testId}`,'PATCH',{isActive:false},admin.cookie);
 fs.writeFileSync('docs/reports/qa-2026-11-17/roles-results.json',JSON.stringify(results,null,2));
}
