import fs from 'node:fs';
const base = 'http://127.0.0.1:8081';
const results = [];
async function check(name, path, options = {}, expected) {
  const started = performance.now();
  try {
    const response = await fetch(base + path, { ...options, signal: AbortSignal.timeout(20000) });
    const text = await response.text();
    let data; try { data = JSON.parse(text); } catch { data = null; }
    const row = { name, path, status: response.status, ms: Math.round(performance.now()-started), expected, pass: expected ? expected.includes(response.status) : null, message: data?.message, contentType: response.headers.get('content-type') };
    results.push(row); console.log(JSON.stringify(row));
    return { response, data, text };
  } catch (e) { const row = { name, path, error: e.message }; results.push(row); console.log(JSON.stringify(row)); return {}; }
}
const health = await check('health', '/api/health', {}, [200]);
results.push({name:'security_headers', headers:Object.fromEntries(['content-security-policy','x-frame-options','x-content-type-options','referrer-policy'].map(k=>[k,health.response?.headers.get(k)]))});
for (const path of ['/api/skus','/api/inventory','/api/users','/api/sales-forecasts/versions','/api/downloads']) await check('anonymous denied',path,{},[401]);
await check('cron invalid secret','/api/tasks/stock-alert',{method:'POST',headers:{'X-Cron-Secret':'qa-invalid-secret'}},[401]);
await check('login invalid JSON','/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{'},[400]);
await check('login invalid field type','/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:123,password:'qa-invalid'})},[400]);
await check('register short password','/api/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'qa-invalid@example.invalid',password:'123'})},[400]);
// Only use the local Docker development bootstrap password; never write credentials or session cookies to artifacts.
const compose=fs.readFileSync('docker-compose.yml','utf8');
const password=compose.match(/BOOTSTRAP_ADMIN_PASSWORD:\s*"([^"]+)"/)?.[1];
const login=await check('local bootstrap admin login','/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@scm.local',password})},[200]);
const cookie=login.response?.headers.get('set-cookie')?.split(';')[0];
if(cookie && login.response.status===200){
  results.push({name:'cookie_attributes',httpOnly:/httponly/i.test(login.response.headers.get('set-cookie')),secure:/;\s*secure/i.test(login.response.headers.get('set-cookie')),sameSiteLax:/samesite=lax/i.test(login.response.headers.get('set-cookie'))});
  for(const path of ['/api/me','/api/menus','/api/skus?page=1&pageSize=5','/api/skus?page=abc&pageSize=-1','/api/users?page=1&pageSize=5','/api/sales-forecasts/versions?page=1&pageSize=5','/api/reorder/suggestions?page=1&pageSize=5','/api/downloads?page=1&pageSize=5']) await check('admin read',path,{headers:{Cookie:cookie}},[200]);
  await check('logout','/api/auth/logout',{method:'POST',headers:{Cookie:cookie}},[200]);
  await check('old cookie after logout','/api/me',{headers:{Cookie:cookie}},[401]);
}
fs.writeFileSync('docs/reports/qa-2026-11-17/http-results.json',JSON.stringify(results,null,2));
