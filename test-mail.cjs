'use strict';
// Integrates the real booking server with mock QR/SMTP adapters; no email or money moves.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'party-mail-test-')),port=32196;
 fs.copyFileSync(path.join(__dirname,'server.js'),path.join(dir,'server.js'));
 fs.copyFileSync(path.join(__dirname,'google-integrations.js'),path.join(dir,'google-integrations.js'));
 for(const dep of ['qrcode','nodemailer'])fs.mkdirSync(path.join(dir,'node_modules',dep),{recursive:true});
 fs.writeFileSync(path.join(dir,'node_modules/qrcode/index.js'),`module.exports={toDataURL:async s=>'data:image/png;base64,'+Buffer.from(s).toString('base64'),toBuffer:async s=>Buffer.from(s)}`);
 fs.writeFileSync(path.join(dir,'node_modules/nodemailer/index.js'),`const fs=require('fs');module.exports={createTransport:()=>({verify:async()=>true,sendMail:async m=>{fs.appendFileSync(process.env.MAIL_LOG,JSON.stringify({to:m.to,qr:m.attachments[0].content.toString()})+'\\n');return {accepted:[m.to]}}})}`);
 const env={...process.env,RAZORPAY_KEY_ID:'rzp_test_mock',RAZORPAY_KEY_SECRET:'mock-secret',RAZORPAY_WEBHOOK_SECRET:'mock-webhook',PARTY_DB_PATH:path.join(dir,'party.sqlite'),PORT:String(port),ORGANIZER_USERNAME:'organizer',ORGANIZER_PASSWORD:'Test-only-strong-pass-2026',SMTP_HOST:'smtp.test.local',SMTP_USER:'sender@test.local',SMTP_PASS:'mock-only-secret',MAIL_LOG:path.join(dir,'mail.log')};
 const child=cp.spawn(process.execPath,['--require',path.join(__dirname,'test-razorpay.cjs'),path.join(dir,'server.js')],{env,stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);let cookie='';
 async function post(route,b,expected=200){const r=await fetch('http://127.0.0.1:'+port+route,{method:'POST',headers:{'Content-Type':'application/json','X-Party-Request':'1',Cookie:cookie},body:JSON.stringify(b)});const d=await r.json();assert.equal(r.status,expected,JSON.stringify(d));if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return d;}
 try{
  for(let i=0;i<60&&!output.includes('app running');i++)await new Promise(r=>setTimeout(r,100));
  assert.match(output,/app running/);
  const b=await post('/api/bookings',{name:'Test Guest',email:'guest@test.local',phone:'9876543210',food:'Non-Veg',gender:'Other',consent:true},201);
  const order=await post('/api/booking/order',{id:b.id,secret:b.secret});
  assert(!fs.existsSync(env.MAIL_LOG),'No email before verified payment');
  await post('/api/organizer/login',{username:'organizer',password:env.ORGANIZER_PASSWORD});
  await post('/api/organizer/test-email',{});
  const raw=JSON.stringify({event:'payment.captured',payload:{payment:{entity:{id:'pay_1OK',order_id:order.orderId}}}});
  const sign=require('node:crypto').createHmac('sha256',env.RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex');
  const notify=signature=>fetch('http://127.0.0.1:'+port+'/api/razorpay/webhook',{
    method:'POST',headers:{'X-Razorpay-Signature':signature},body:raw
  });
  assert.equal((await notify('invalid')).status,401);
  assert(!fs.existsSync(env.MAIL_LOG));
  assert.equal((await notify(sign)).status,200);
  assert.equal((await notify(sign)).status,200);
  await post('/api/organizer/resend',{id:b.id});
  const sent=fs.readFileSync(env.MAIL_LOG,'utf8').trim().split('\n').map(JSON.parse);assert.equal(sent.length,1);assert.equal(sent[0].to,'guest@test.local');assert.match(sent[0].qr,/^NYP3:[a-f0-9]{64}$/);
  const qr=await fetch('http://127.0.0.1:'+port+'/api/organizer/ticket?id='+b.id,{headers:{Cookie:cookie}});assert.equal(qr.status,200);assert.equal(await qr.text(),sent[0].qr);
  console.log('PASS (mock SMTP/QR adapters): no email before capture; email to registered recipient; one send; admin QR backup contains the same token.');
  const guests=Array.from({length:4},(_,i)=>({
    name:'Group Guest '+(i+1),email:'guest'+i+'@test.local',phone:'987654323'+i,food:i%2?'Veg':'Non-Veg',gender:'Other'
  }));
  await post('/api/bookings',{buyerEmail:'buyer@test.local',consent:true,tickets:[guests[0],guests[0]]},400);
  await post('/api/bookings',{buyerEmail:'buyer@test.local',consent:true,tickets:[guests[0],{...guests[1],phone:'9876543210'}]},409);
  const group=await post('/api/bookings',{buyerEmail:'buyer@test.local',consent:true,tickets:guests},201);
  assert.equal(group.quantity,4);assert.equal(group.amount,1200);assert.equal(group.tickets.length,4);
  const checkout=await post('/api/booking/order',{id:group.id,secret:group.secret});
  assert.equal(checkout.amount,120000);
  assert.equal((await post('/api/booking/order',{id:group.tickets[3].id,secret:group.secret})).orderId,checkout.orderId);
  await post('/api/booking/ticket',{id:group.id,secret:group.secret},404);
  const groupNotify=paymentId=>{
    const body=JSON.stringify({event:'payment.captured',payload:{payment:{entity:{id:paymentId,order_id:checkout.orderId}}}});
    const signature=require('node:crypto').createHmac('sha256',env.RAZORPAY_WEBHOOK_SECRET).update(body).digest('hex');
    return fetch('http://127.0.0.1:'+port+'/api/razorpay/webhook',{
      method:'POST',headers:{'X-Razorpay-Signature':signature},body
    });
  };
  assert.equal((await groupNotify('pay_2WRONG')).status,503);
  assert.equal((await groupNotify('pay_2OK')).status,200);
  assert.equal((await groupNotify('pay_2OK')).status,200);
  const paid=await post('/api/booking/status',{id:group.id,secret:group.secret});
  assert.equal(paid.status,'PAID');
  assert(paid.tickets.every(ticket=>ticket.status==='PAID' && ticket.emailState==='SENT'));
  const groupMail=fs.readFileSync(env.MAIL_LOG,'utf8').trim().split('\n').map(JSON.parse).slice(1);
  assert.equal(groupMail.length,4);
  assert.equal(new Set(groupMail.map(mail=>mail.qr)).size,4);
  assert.deepEqual(groupMail.map(mail=>mail.to).sort(),guests.map(guest=>guest.email).sort());
  const scanned=await post('/api/organizer/scan',{token:groupMail[0].qr,admit:true});
  assert.equal(scanned.status,'ADMITTED');
  await post('/api/organizer/scan',{token:groupMail[0].qr,admit:true},409);
  const second=await post('/api/organizer/scan',{token:groupMail[1].qr,admit:true});
  assert.equal(second.status,'ADMITTED');
  console.log('PASS: group booking rejects duplicates without partial records, one ₹1,200 capture, four unique QR emails, and individual one-time admission.');
 }finally{child.kill();await new Promise(r=>child.once('exit',r));fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
