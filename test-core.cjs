'use strict';
// Tests core security workflow with temporary SQLite and no real payment or email.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'party-test-')),dbFile=path.join(dir,'test.sqlite'),port=32195;
 const env={...process.env,UPI_ID:'test-merchant@example',PARTY_DB_PATH:dbFile,PORT:String(port),ORGANIZER_USERNAME:'organizer',ORGANIZER_PASSWORD:'Test-only-strong-pass-2026',SMTP_HOST:'',SMTP_USER:'',SMTP_PASS:''};
 const child=cp.spawn(process.execPath,[path.join(__dirname,'server.js')],{env,stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
 let cookie='';
 async function call(route,data,auth=false,expected=200){const headers={};if(data!==undefined){headers['Content-Type']='application/json';headers['X-Party-Request']='1';}if(auth)headers.Cookie=cookie;const res=await fetch('http://127.0.0.1:'+port+route,{method:data===undefined?'GET':'POST',headers,body:data===undefined?undefined:JSON.stringify(data)});const raw=await res.text();assert.equal(res.status,expected,route+': '+raw);if(res.headers.get('set-cookie'))cookie=res.headers.get('set-cookie').split(';')[0];return JSON.parse(raw);}
 const make=(phone,food='Veg')=>({name:'Test Guest',email:'guest@example.org',phone,food,gender:'Male',consent:true});
 try{
  for(let i=0;i<60&&!output.includes('app running');i++)await new Promise(r=>setTimeout(r,100));
  assert.match(output,/app running/);
  assert.equal((await call('/api/config')).price,300);
  const page=await fetch('http://127.0.0.1:'+port+'/');assert.equal(page.status,200);assert.match(await page.text(),/Food preference/);
  await call('/api/organizer/records',undefined,false,401);
  assert.equal((await fetch('http://127.0.0.1:'+port+'/.env')).status,404);
  await call('/api/bookings',make('9876543210','Bad'),false,400);
  const a=await call('/api/bookings',make('9876543210'),false,201);
  assert.equal(a.status,'PENDING');assert.equal(a.amount,300);assert.match(a.upi,/am=300.00/);assert.equal(a.food,'Veg');
  await call('/api/bookings',make('+919876543210'),false,409);
  const b=await call('/api/bookings',make('9876543211','Non-Veg'),false,201);
  const c=await call('/api/bookings',make('+971501234567'),false,201);
  await call('/api/booking/status',{id:a.id,secret:'incorrect'},false,404);
  const ca={id:a.id,secret:a.secret},cb={id:b.id,secret:b.secret};
  await call('/api/booking/claim',{...ca,reference:'123456789012'},false,200);
  await call('/api/booking/claim',{...cb,reference:'123456789012'},false,200);
  await call('/api/organizer/approve',{id:a.id,reference:'123456789012',confirmed:true,amount:300},false,401);
  await call('/api/organizer/login',{username:'organizer',password:'wrong'},false,401);
  await call('/api/organizer/login',{username:'organizer',password:env.ORGANIZER_PASSWORD});
  await call('/api/organizer/approve',{id:c.id,reference:'123456789099',confirmed:true,amount:300},true,409);
  await call('/api/organizer/approve',{id:a.id,reference:'123456789012',confirmed:true,amount:200},true,400);
  const paid=await call('/api/organizer/approve',{id:a.id,reference:'123456789012',confirmed:true,amount:300},true);
  assert.equal(paid.status,'PAID');assert.equal(paid.emailState,'NOT_CONFIGURED');
  await call('/api/organizer/approve',{id:a.id,reference:'123456789012',confirmed:true,amount:300},true,409);
  await call('/api/organizer/approve',{id:b.id,reference:'123456789012',confirmed:true,amount:300},true,409);
  let db=new DatabaseSync(dbFile);const row=db.prepare('SELECT * FROM party_bookings_v3 WHERE id=?').get(a.id);const unpaid=db.prepare('SELECT * FROM party_bookings_v3 WHERE id=?').get(b.id);assert.equal(unpaid.qr_token,null);assert.equal(row.phone,'+919876543210');assert.equal(row.food,'Veg');const qr='NYP3:'+row.qr_token;
  const stat=await call('/api/booking/status',ca);assert.equal(stat.status,'PAID');assert(!('qr_token' in stat));assert(!('email' in stat));
  await call('/api/organizer/scan',{token:'NYP3:'+'0'.repeat(64),admit:true},true,404);
  const preview=await call('/api/organizer/scan',{token:qr,admit:false},true);assert.equal(preview.status,'VALID');
  assert.equal(db.prepare('SELECT used_at FROM party_bookings_v3 WHERE id=?').get(a.id).used_at,null);
  const admitted=await call('/api/organizer/scan',{token:qr,admit:true},true);assert.equal(admitted.status,'ADMITTED');
  await call('/api/organizer/scan',{token:qr,admit:true},true,409);
  await call('/api/organizer/resend',{id:a.id},true);
  assert.equal(db.prepare('SELECT qr_token FROM party_bookings_v3 WHERE id=?').get(a.id).qr_token,row.qr_token);
  await call('/api/organizer/reject',{id:b.id},true);
  await call('/api/booking/claim',{...cb,reference:'123456789012'},false,409);
  await call('/api/organizer/cancel',{id:c.id,confirmed:true},true);
  await call('/api/bookings',make('+971501234567'),false,201);
  const records=await call('/api/organizer/records',undefined,true);assert.equal(records.stats.paid,1);assert.equal(records.stats.entered,1);assert.equal(records.stats.veg,1);assert(records.rows.every(r=>!('qr_token' in r)&&!('access_hash' in r)));
  db.close();console.log('PASS: registration, food preference, Indian/international phone normalization, duplicate phone prevention, private access, organizer login, pending payment, duplicate reference rejection, ₹300 approval, one unique QR token, email configuration status, same ticket on retry, identity preview, one-time admission, unpaid cancellation, private reports.');
 }finally{child.kill();await new Promise(r=>child.once('exit',r));fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
