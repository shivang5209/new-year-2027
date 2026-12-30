'use strict';
// Integrates the real booking server with mock QR/SMTP adapters; no email or money moves.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'party-mail-test-')),port=32196;
 fs.copyFileSync(path.join(__dirname,'server.js'),path.join(dir,'server.js'));
 for(const dep of ['qrcode','nodemailer'])fs.mkdirSync(path.join(dir,'node_modules',dep),{recursive:true});
 fs.writeFileSync(path.join(dir,'node_modules/qrcode/index.js'),`module.exports={toDataURL:async s=>'data:image/png;base64,'+Buffer.from(s).toString('base64'),toBuffer:async s=>Buffer.from(s)}`);
 fs.writeFileSync(path.join(dir,'node_modules/nodemailer/index.js'),`const fs=require('fs');module.exports={createTransport:()=>({verify:async()=>true,sendMail:async m=>{fs.appendFileSync(process.env.MAIL_LOG,JSON.stringify({to:m.to,qr:m.attachments[0].content.toString()})+'\\n');return {accepted:[m.to]}}})}`);
 const env={...process.env,UPI_ID:'test-merchant@example',PARTY_DB_PATH:path.join(dir,'party.sqlite'),PORT:String(port),ORGANIZER_USERNAME:'organizer',ORGANIZER_PASSWORD:'Test-only-strong-pass-2026',SMTP_HOST:'smtp.test.local',SMTP_USER:'sender@test.local',SMTP_PASS:'mock-only-secret',MAIL_LOG:path.join(dir,'mail.log')};
 const child=cp.spawn(process.execPath,[path.join(dir,'server.js')],{env,stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);let cookie='';
 async function post(route,b,expected=200){const r=await fetch('http://127.0.0.1:'+port+route,{method:'POST',headers:{'Content-Type':'application/json','X-Party-Request':'1',Cookie:cookie},body:JSON.stringify(b)});const d=await r.json();assert.equal(r.status,expected,JSON.stringify(d));if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return d;}
 try{
  for(let i=0;i<60&&!output.includes('app running');i++)await new Promise(r=>setTimeout(r,100));
  assert.match(output,/app running/);
  const b=await post('/api/bookings',{name:'Test Guest',email:'guest@test.local',phone:'9876543210',food:'Non-Veg',gender:'Other',consent:true},201);assert.match(Buffer.from(b.qr.split(',')[1],'base64').toString(),/upi:\/\/pay\?/);
  await post('/api/booking/claim',{id:b.id,secret:b.secret,reference:'123456789012'});
  assert(!fs.existsSync(env.MAIL_LOG),'No email before verified payment');
  await post('/api/organizer/login',{username:'organizer',password:env.ORGANIZER_PASSWORD});
  await post('/api/organizer/test-email',{});
  const confirmed=await post('/api/organizer/approve',{id:b.id,reference:'123456789012',amount:300,confirmed:true});assert.equal(confirmed.emailState,'SENT');
  await post('/api/organizer/resend',{id:b.id});
  const sent=fs.readFileSync(env.MAIL_LOG,'utf8').trim().split('\n').map(JSON.parse);assert.equal(sent.length,1);assert.equal(sent[0].to,'guest@test.local');assert.match(sent[0].qr,/^NYP3:[a-f0-9]{64}$/);
  const qr=await fetch('http://127.0.0.1:'+port+'/api/organizer/ticket?id='+b.id,{headers:{Cookie:cookie}});assert.equal(qr.status,200);assert.equal(await qr.text(),sent[0].qr);
  console.log('PASS (mock SMTP/QR adapters): no email before approval; email to registered recipient; one send; admin QR backup contains the same token.');
 }finally{child.kill();await new Promise(r=>child.once('exit',r));fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
