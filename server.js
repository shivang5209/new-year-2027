'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
try { process.loadEnvFile(path.join(__dirname,'.env')); } catch (err) { if(err.code !== 'ENOENT') throw err; }
const {googleClientId, googleProfile, startSheetSync} = require('./google-integrations');
const PRICE = 30000;
const keyId = process.env.RAZORPAY_KEY_ID || '';
const keySecret = process.env.RAZORPAY_KEY_SECRET || '';
const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || '';
const checkoutReady = /^rzp_test_[a-zA-Z0-9]+$/.test(keyId) && !!keySecret;
const EVENT = {name:process.env.EVENT_NAME || 'NEW YEAR PARTY 2027', date:process.env.EVENT_DATE || '31 December 2026', venue:process.env.EVENT_VENUE || 'Venue to be announced', address:process.env.EVENT_ADDRESS || ''};
const PORT = Number(process.env.PORT || 3000);
const adminUser = process.env.ORGANIZER_USERNAME || 'organizer';
const adminPassword = process.env.ORGANIZER_PASSWORD || '';
const adminsFile = process.env.ADMIN_ACCOUNTS_FILE?.trim();
const adminAccounts = new Map();
if (adminsFile) {
  if (!googleClientId) throw new Error('Set GOOGLE_CLIENT_ID before enabling individual admin accounts.');
  const accounts = JSON.parse(fs.readFileSync(adminsFile,'utf8'));
  if (!Array.isArray(accounts)) throw new Error('Admin accounts file must contain an array.');
  const assignedKeys = new Set();
  for (const account of accounts) {
    const email = typeof account.email === 'string' ? account.email.trim().toLowerCase() : '';
    if (!/^[^\s@]+@gmail\.com$/.test(email) || !/^[a-f0-9]{64}$/.test(account.keyHash) || adminAccounts.has(email) || assignedKeys.has(account.keyHash)) {
      throw new Error('Admin accounts require distinct Gmail addresses and SHA-256 key hashes.');
    }
    adminAccounts.set(email, account.keyHash);
    assignedKeys.add(account.keyHash);
  }
}
const legacyAdminReady = !adminsFile && adminPassword.length >= 16 && !/replace|change-this|choose-a|your.password/i.test(adminPassword);
const adminReady = adminsFile ? adminAccounts.size > 0 : legacyAdminReady;
const mailReady = !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS && !/your-|replace|example\.com/i.test(process.env.SMTP_USER+' '+process.env.SMTP_PASS));
process.umask(0o077);
const db = new DatabaseSync(process.env.PARTY_DB_PATH || path.join(__dirname,'party.sqlite'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS party_bookings_v3(
 id TEXT PRIMARY KEY, access_hash TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL,
 phone TEXT NOT NULL, gender TEXT NOT NULL, food TEXT NOT NULL CHECK(food IN ('Veg','Non-Veg')),
 amount INTEGER NOT NULL CHECK(amount=30000), status TEXT NOT NULL DEFAULT 'PENDING'
 CHECK(status IN ('PENDING','REVIEW','PAID','CANCELLED')),
 claimed_ref TEXT, verified_ref TEXT UNIQUE, qr_token TEXT UNIQUE,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, claimed_at TEXT, paid_at TEXT, used_at TEXT,
 email_state TEXT NOT NULL DEFAULT 'NOT_SENT', email_sent_at TEXT, cancelled_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS party_v3_active_phone ON party_bookings_v3(phone) WHERE status != 'CANCELLED';
CREATE INDEX IF NOT EXISTS party_v3_status ON party_bookings_v3(status);
CREATE TABLE IF NOT EXISTS party_admin_login (
 id INTEGER PRIMARY KEY,
 email TEXT NOT NULL,
 outcome TEXT NOT NULL CHECK(outcome IN ('ALLOWED','DENIED')),
 attempted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS party_razorpay_orders (
 booking_id TEXT PRIMARY KEY REFERENCES party_bookings_v3(id),
 order_id TEXT NOT NULL UNIQUE
);
`);
const get = id => db.prepare('SELECT * FROM party_bookings_v3 WHERE id=?').get(id);
const random = (n=32) => crypto.randomBytes(n).toString('hex');
const hash = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const same = (a,b) => {const x=Buffer.from(hash(a)),y=Buffer.from(hash(b));return crypto.timingSafeEqual(x,y);};
const err = (status,message) => Object.assign(new Error(message),{status});
function normalizePhone(value){
 const raw = String(value||'').trim().replace(/[\s().-]/g,'');
 if(/^\+91[6-9]\d{9}$/.test(raw))return raw;
 if(/^91[6-9]\d{9}$/.test(raw))return '+'+raw;
 if(/^[6-9]\d{9}$/.test(raw))return '+91'+raw;
 if(/^0[6-9]\d{9}$/.test(raw))return '+91'+raw.slice(1);
 if(/^\+[1-9]\d{7,14}$/.test(raw))return raw;
 throw err(400,'Enter a valid mobile number with country code (e.g. +91…).');
}
function normalizeRef(value){const s=String(value||'').trim().replace(/\s/g,''); if(!/^\d{12}$/.test(s))throw err(400,'Enter the 12-digit UPI transaction reference (UTR/RRN) from your receipt.');return s;}
function validated(b){
 const name=String(b.name||'').trim(), email=String(b.email||'').trim().toLowerCase(), phone=normalizePhone(b.phone);
 if(name.length<2||name.length>100||/[\u0000-\u001f]/.test(name))throw err(400,'Enter a valid full name.');
 if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||/[\r\n]/.test(email))throw err(400,'Enter a valid email address.');
 if(!['Male','Female','Other','Prefer not to say'].includes(b.gender))throw err(400,'Select gender.');
 if(!['Veg','Non-Veg'].includes(b.food))throw err(400,'Select Veg or Non-Veg.');
 if(b.consent!==true)throw err(400,'Please agree to the booking data notice.');
 return {name,email,phone,gender:b.gender,food:b.food};
}
function checkBooking(b){const row=get(String(b.id||''));if(!row||!same(row.access_hash,hash(b.secret||'')))throw err(404,'Booking not found on this device. Contact the organizer.');return row;}
function publicStatus(row){return {id:row.id,status:row.status,amount:300,food:row.food,emailState:row.email_state,claimedRef:row.claimed_ref};}
const orderFor = id => db.prepare('SELECT order_id FROM party_razorpay_orders WHERE booking_id=?').get(id)?.order_id;
const creatingOrders = new Map();

async function razorpay(endpoint, data) {
 if (!checkoutReady) throw err(503,'Test checkout is being set up. Please try again later.');
 const response = await fetch('https://api.razorpay.com/v1/' + endpoint, {
   method: data ? 'POST' : 'GET',
   headers: {
     Authorization: 'Basic ' + Buffer.from(keyId + ':' + keySecret).toString('base64'),
     'Content-Type': 'application/json'
   },
   body: data ? JSON.stringify(data) : undefined,
   signal: AbortSignal.timeout(8000),
   redirect: 'error'
 }).catch(() => null);
 if (!response?.ok) throw err(502,'Could not reach Razorpay checkout. Please try again.');
 return response.json();
}

async function createOrder(row) {
 if (row.status !== 'PENDING') throw err(409,'This booking is no longer awaiting payment.');
 const saved = orderFor(row.id);
 if (saved) return saved;
 if (!creatingOrders.has(row.id)) {
   const creation = (async () => {
     const order = await razorpay('orders', {amount:row.amount,currency:'INR',receipt:row.id});
     if (!/^order_[a-zA-Z0-9]+$/.test(order.id) || order.amount !== row.amount || order.currency !== 'INR') {
       throw err(502,'Razorpay returned an invalid order.');
     }
     db.prepare('INSERT INTO party_razorpay_orders(booking_id,order_id) VALUES(?,?)').run(row.id,order.id);
     return order.id;
   })().finally(() => creatingOrders.delete(row.id));
   creatingOrders.set(row.id, creation);
 }
 return creatingOrders.get(row.id);
}

const signature = (secret, content) => crypto.createHmac('sha256',secret).update(content).digest('hex');

async function confirmCapture(row, paymentId) {
 const orderId = orderFor(row.id);
 if (row.status === 'PAID') return publicStatus(row);
 if (row.status !== 'PENDING' || !orderId) return publicStatus(row);
 const payments = paymentId
   ? [await razorpay('payments/' + paymentId)]
   : (await razorpay('orders/' + orderId + '/payments')).items;
 const payment = payments.find(p => p.order_id === orderId && p.amount === row.amount &&
   p.currency === 'INR' && p.status === 'captured' && /^pay_[a-zA-Z0-9]+$/.test(p.id) &&
   (!paymentId || p.id === paymentId));
 if (!payment) return publicStatus(get(row.id));
 db.prepare("UPDATE party_bookings_v3 SET status='PAID',verified_ref=?,qr_token=?,paid_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'")
   .run(payment.id,random(),row.id);
 await deliver(row.id);
 return publicStatus(get(row.id));
}
function issue(b){
 const row=get(String(b.id||''));
 if(!row)throw err(404,'Booking does not exist.');
 if(row.status!=='REVIEW')throw err(409,'Only a booking awaiting review can be approved.');
 const ref=normalizeRef(b.reference);
 if(ref!==row.claimed_ref||b.amount!==300||b.confirmed!==true)throw err(400,'Confirm the exact reference, received ₹300, and payer match in your own bank/UPI app.');
 try{
   const result=db.prepare("UPDATE party_bookings_v3 SET status='PAID',verified_ref=?,qr_token=?,paid_at=CURRENT_TIMESTAMP,email_state='NOT_SENT' WHERE id=? AND status='REVIEW'").run(ref,random(),row.id);
   if(result.changes!==1)throw err(409,'Booking already changed.');
 }catch(e){if(String(e.message).includes('UNIQUE constraint failed'))throw err(409,'This payment reference has already been used for another ticket.');throw e;}
 return get(row.id);
}
const sending=new Set();
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function ticketText(row){return 'NYP3:'+row.qr_token;}
function mailTransport(){
 return require('nodemailer').createTransport({host:process.env.SMTP_HOST,port:Number(process.env.SMTP_PORT||465),secure:String(process.env.SMTP_SECURE||'true')==='true',auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASS.replace(/\s/g,'')},connectionTimeout:12000,greetingTimeout:12000,socketTimeout:20000});
}
async function deliver(id){
 const row=get(id);
 if(!row||row.status!=='PAID')throw err(409,'Only approved bookings have tickets.');
 if(row.email_state==='SENT')return 'SENT';
 if(sending.has(id))return 'SENDING';
 if(!mailReady){db.prepare("UPDATE party_bookings_v3 SET email_state='NOT_CONFIGURED' WHERE id=?").run(id);return 'NOT_CONFIGURED';}
 sending.add(id);
 db.prepare("UPDATE party_bookings_v3 SET email_state='SENDING' WHERE id=?").run(id);
 try{
   const png=await require('qrcode').toBuffer(ticketText(row),{width:380,margin:3});
   const mail=mailTransport();
   const msg=await mail.sendMail({
     from:process.env.EMAIL_FROM||process.env.SMTP_USER,to:row.email,
     subject:EVENT.name+' – confirmed entry pass '+row.id,
     text:`Hi ${row.name}, your ₹300 payment is confirmed. Booking: ${row.id}. Food: ${row.food}. Date: ${EVENT.date}. Venue: ${EVENT.venue}. Present the attached QR and your registered details at entry. One entry only; do not share this pass.`,
     html:`<h1>${escape(EVENT.name)}</h1><h2>Payment confirmed · ₹300</h2><p>Hello ${escape(row.name)}, your entry pass is confirmed.</p><p>Booking: <b>${row.id}</b><br>Food: ${escape(row.food)}<br>Date: ${escape(EVENT.date)}<br>Venue: ${escape(EVENT.venue)}<br>${escape(EVENT.address)}</p><img alt="Your unique entry QR" width="280" src="cid:entryqr"><p>Present your QR and registered details. Only one entry is allowed. Do not share this pass.</p>`,
     attachments:[{filename:row.id+'.png',content:png,cid:'entryqr'}]
   });
   if(!msg.accepted?.length)throw new Error('SMTP did not accept recipient');
   db.prepare("UPDATE party_bookings_v3 SET email_state='SENT',email_sent_at=CURRENT_TIMESTAMP WHERE id=?").run(id);
   return 'SENT';
 }catch(e){console.error('Ticket email failure for '+id+': '+(e.code||e.name));db.prepare("UPDATE party_bookings_v3 SET email_state='FAILED' WHERE id=?").run(id);return 'FAILED';}
 finally{sending.delete(id);}
}
// A process interruption may leave SENDING; a retry uses the same ticket.
db.prepare("UPDATE party_bookings_v3 SET email_state='FAILED' WHERE email_state='SENDING'").run();
const sessions=new Map(), limits=new Map();
function rate(key, max, ms){const now=Date.now();let item=limits.get(key);if(!item||item.until<now){item={count:0,until:now+ms};limits.set(key,item);}if(++item.count>max)throw err(429,'Too many requests. Please try again later.');}
function session(req){const token=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('party_session='))?.slice(14);const s=token&&sessions.get(token);if(!s||s.expires<=Date.now())throw err(401,'Organizer login required.');return token;}
setInterval(()=>{const n=Date.now();for(const [k,v] of sessions)if(v.expires<=n)sessions.delete(k);for(const [k,v] of limits)if(v.until<=n)limits.delete(k);},60000).unref();
const assets={'/':'index.html','/index.html':'index.html','/admin':'organizer.html','/admin/':'organizer.html','/organizer':'organizer.html','/organizer.html':'organizer.html','/style.css':'style.css','/event.css':'event.css','/app.js':'app.js','/organizer.js':'organizer.js'};
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8'};
function json(res,code,data){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));}
async function rawBody(req, limit) {
 const chunks=[];
 let size=0;
 for await(const chunk of req){
   size+=chunk.length;
   if(size>limit)throw err(413,'Request too large.');
   chunks.push(chunk);
 }
 return Buffer.concat(chunks);
}
async function body(req){
 if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')||req.headers['x-party-request']!=='1')throw err(415,'Use the website form.');
 let b;
 const raw = await rawBody(req,20000);
 try{b=JSON.parse(raw.toString('utf8'));}catch{throw err(400,'Invalid JSON.');}if(!b||typeof b!=='object'||Array.isArray(b))throw err(400,'Invalid request.');return b;
}
const server=http.createServer(async(req,res)=>{
 res.setHeader('Cross-Origin-Opener-Policy','same-origin-allow-popups');
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
 res.setHeader('X-Frame-Options','DENY');res.setHeader('Cross-Origin-Resource-Policy','same-origin');
 res.setHeader('Cache-Control','no-store');
 res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' https://unpkg.com https://checkout.razorpay.com https://accounts.google.com/gsi/client; style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' https://*.razorpay.com https://accounts.google.com/gsi/; frame-src https://*.razorpay.com https://accounts.google.com/gsi/; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
 try{
   const url=new URL(req.url,'http://localhost'), p=url.pathname, method=req.method;
   if((method==='GET'||method==='HEAD')&&assets[p]){
     const name=assets[p],file=path.join(__dirname,'public',name);res.writeHead(200,{'Content-Type':mime[path.extname(name)]});if(method==='HEAD')return res.end();return res.end(fs.readFileSync(file));
   }
   if(method==='GET'&&p==='/api/config')return json(res,200,{event:EVENT,price:PRICE/100,checkoutReady,googleClientId});
   if(method==='GET'&&p==='/api/health')return json(res,200,{ok:true});
   if(method==='POST'&&p==='/api/google/profile'){
     rate('google-profile',600,900000);
     const {credential}=await body(req);
     const profile=await googleProfile(credential);
     if (!profile) throw err(401,'Google sign-in could not be verified. Please try again.');
     return json(res,200,profile);
   }
   if(method==='POST'&&p==='/api/bookings'){
     if(!checkoutReady)throw err(503,'Test checkout is being set up. Please try again later.');
     rate('bookings',600,15*60000);
     const b=await body(req);
     if (b.googleCredential !== undefined) {
       const profile=await googleProfile(b.googleCredential);
       if (!profile) throw err(401,'Google sign-in expired. Sign in again or enter your details manually.');
       b.email=profile.email;
     }
     const v=validated(b),id='NYP-'+random(6).toUpperCase(),secret=random();
     try{db.prepare('INSERT INTO party_bookings_v3(id,access_hash,name,email,phone,gender,food,amount) VALUES(?,?,?,?,?,?,?,?)').run(id,hash(secret),v.name,v.email,v.phone,v.gender,v.food,PRICE);}
     catch(e){if(String(e.message).includes('UNIQUE constraint failed'))throw err(409,'An active booking already exists for this number. Use the original browser or contact the organizer.');throw e;}
     return json(res,201,{...publicStatus(get(id)),secret});
   }
   if(method==='POST'&&p==='/api/booking/status'){
     rate('status',3000,15*60000);const row=checkBooking(await body(req));
     return json(res,200,await confirmCapture(row));
   }
   if(method==='POST'&&p==='/api/booking/order'){
     rate('orders',1200,900000);
     const row=checkBooking(await body(req)), orderId=await createOrder(row);
     return json(res,200,{orderId,keyId,amount:row.amount,currency:'INR'});
   }
   if(method==='POST'&&p==='/api/booking/verify'){
     rate('verify',1200,900000);
     const b=await body(req), row=checkBooking(b), orderId=orderFor(row.id);
     if (!orderId || b.razorpay_order_id !== orderId || !/^pay_[a-zA-Z0-9]+$/.test(b.razorpay_payment_id) ||
       !same(signature(keySecret,orderId+'|'+b.razorpay_payment_id),b.razorpay_signature)) {
       throw err(400,'Payment verification failed.');
     }
     return json(res,200,await confirmCapture(row,b.razorpay_payment_id));
   }
   if(method==='POST'&&p==='/api/razorpay/webhook'){
     if(!webhookSecret || !checkoutReady)throw err(404,'Not found.');
     const raw=await rawBody(req,100000);
     if(!same(signature(webhookSecret,raw),req.headers['x-razorpay-signature']))throw err(401,'Invalid webhook signature.');
     let event;
     try { event=JSON.parse(raw); } catch { throw err(400,'Invalid webhook.'); }
     const payment=event?.payload?.payment?.entity;
     if(event?.event==='payment.captured' && /^pay_[a-zA-Z0-9]+$/.test(payment?.id)){
       const order=db.prepare('SELECT booking_id FROM party_razorpay_orders WHERE order_id=?').get(payment.order_id);
       if(order){
         const result=await confirmCapture(get(order.booking_id),payment.id);
         if(result.status!=='PAID')throw err(503,'Waiting for captured payment.');
         if(result.emailState!=='SENT')await deliver(order.booking_id);
       }
     }
     return json(res,200,{ok:true});
   }
   if(method==='GET'&&p==='/api/organizer/config'){
     return json(res,200,{googleClientId:adminsFile ? googleClientId : '',legacy:legacyAdminReady,ready:adminReady});
   }
   if(method==='POST'&&p==='/api/organizer/login'){
     rate('login',120,15*60000);
     const b=await body(req);
     if(!adminReady)throw err(503,'Admin access has not been set up.');
     let identity=adminUser;
     if (adminsFile) {
       const profile=await googleProfile(b.credential);
       const email=profile?.email.toLowerCase();
       if (!email || !adminAccounts.has(email)) throw err(401,'Google account or admin access key is incorrect.');
       rate('admin-key:'+email,12,15*60000);
       const valid=typeof b.accessKey==='string' && /^[a-f0-9]{64}$/.test(b.accessKey) && same(hash(b.accessKey),adminAccounts.get(email));
       db.prepare('INSERT INTO party_admin_login(email,outcome) VALUES(?,?)').run(email,valid?'ALLOWED':'DENIED');
       if (!valid) throw err(401,'Google account or admin access key is incorrect.');
       identity=email;
     } else {
       rate('legacy-login',30,15*60000);
       if(!same(b.username,adminUser)||!same(b.password,adminPassword))throw err(401,'Incorrect username or password.');
     }
     const token=random();
     sessions.set(token,{expires:Date.now()+8*60*60000,identity});
     const secure=req.headers['x-forwarded-proto']==='https'||req.socket.encrypted;
     res.setHeader('Set-Cookie','party_session='+token+'; Path=/; Max-Age=28800; HttpOnly; SameSite=Strict'+(secure?'; Secure':''));
     return json(res,200,{ok:true});
   }
   if(p.startsWith('/api/organizer/')){
     const admin=sessions.get(session(req));
     if(method==='GET'&&p==='/api/organizer/login-activity'){
       const attempts=db.prepare('SELECT email,outcome,attempted_at FROM party_admin_login ORDER BY id DESC LIMIT 30').all();
       return json(res,200,{identity:admin.identity,attempts});
     }
     if(method==='GET'&&p==='/api/organizer/records'){
       const rows=db.prepare('SELECT id,name,email,phone,gender,food,amount,status,claimed_ref,verified_ref,created_at,paid_at,used_at,email_state FROM party_bookings_v3 ORDER BY created_at DESC').all();
       const stats=db.prepare("SELECT count(*) total, coalesce(sum(status='PAID'),0) paid,coalesce(sum(status='REVIEW'),0) review,coalesce(sum(status='PENDING'),0) pending,coalesce(sum(used_at IS NOT NULL),0) entered,coalesce(sum(status='PAID' AND food='Veg'),0) veg,coalesce(sum(status='PAID' AND food='Non-Veg'),0) nonveg FROM party_bookings_v3 WHERE status!='CANCELLED'").get();
       return json(res,200,{rows:rows.map(row=>({...row,has_razorpay_order:!!orderFor(row.id)})),stats,mailReady,adminReady,identity:admin.identity});
     }
     if(method==='GET'&&p==='/api/organizer/ticket'){
       const row=get(url.searchParams.get('id')||'');
       if(!row||row.status!=='PAID')throw err(404,'No verified ticket for this booking.');
       const png=await require('qrcode').toBuffer(ticketText(row),{width:380,margin:3});
       res.writeHead(200,{'Content-Type':'image/png','Content-Disposition':'attachment; filename="'+row.id+'.png"'});return res.end(png);
     }
     if(method==='POST'){
       const b=await body(req);
       if(p==='/api/organizer/test-email'){
         if(!mailReady)throw err(503,'Configure SMTP_USER and SMTP_PASS in .env, then restart.');
         try{await mailTransport().verify();}catch(e){console.error('SMTP check failure:',e.code||e.name);throw err(502,'SMTP verification failed. Check your app password, email address and network.');}
         return json(res,200,{ok:true});
       }
       if(p==='/api/organizer/logout'){sessions.delete(session(req));res.setHeader('Set-Cookie','party_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict');return json(res,200,{ok:true});}
       if(p==='/api/organizer/approve'){const row=issue(b);const emailState=await deliver(row.id);return json(res,200,{id:row.id,status:'PAID',emailState});}
       if(p==='/api/organizer/resend'){return json(res,200,{emailState:await deliver(String(b.id||''))});}
       if(p==='/api/organizer/reject'){
         if(db.prepare("UPDATE party_bookings_v3 SET status='PENDING',claimed_ref=NULL,claimed_at=NULL WHERE id=? AND status='REVIEW'").run(String(b.id||'')).changes!==1)throw err(409,'Only unapproved payment claims can be returned to pending.');
         return json(res,200,{ok:true});
       }
       if(p==='/api/organizer/cancel'){
         if(creatingOrders.has(String(b.id||'')) || orderFor(String(b.id||'')))throw err(409,'Bookings with an open Razorpay order cannot be cancelled here.');
         if(b.confirmed!==true)throw err(400,'Confirm no payment was received before cancelling.');
         if(db.prepare("UPDATE party_bookings_v3 SET status='CANCELLED',cancelled_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('PENDING','REVIEW')").run(String(b.id||'')).changes!==1)throw err(409,'Only unpaid bookings can be cancelled.');
         return json(res,200,{ok:true});
       }
       if(p==='/api/organizer/scan'){
         const token=String(b.token||'').trim().replace(/^NYP3:/,'');
         if(!/^[a-f0-9]{64}$/.test(token))throw err(400,'Invalid entry QR.');
         const row=db.prepare("SELECT * FROM party_bookings_v3 WHERE qr_token=? AND status='PAID'").get(token);
         if(!row)throw err(404,'Invalid QR: no verified paid booking.');
         if(row.used_at)throw err(409,'ALREADY USED — '+row.id+' at '+row.used_at+' UTC');
         // Preview first, then check attendee identity before consuming the QR.
         if(b.admit!==true)return json(res,200,{status:'VALID',id:row.id,name:row.name,phone:row.phone,food:row.food});
         const result=db.prepare("UPDATE party_bookings_v3 SET used_at=CURRENT_TIMESTAMP WHERE id=? AND status='PAID' AND used_at IS NULL").run(row.id);
         if(result.changes!==1)throw err(409,'ALREADY USED — entry denied.');
         return json(res,200,{status:'ADMITTED',id:row.id,name:row.name,phone:row.phone,food:row.food});
       }
     }
   }
   return json(res,404,{error:'Not found.'});
 }catch(e){if(!e.status)console.error('Request failed:',e.code||e.name);if(!res.headersSent)json(res,e.status||500,{error:e.status?e.message:'Server error. Contact the organizer.'});else res.end();}
});
server.requestTimeout=45000;server.headersTimeout=15000;
startSheetSync(() => db.prepare('SELECT id,name,email,food,status,created_at FROM party_bookings_v3 ORDER BY created_at,id').all());
server.listen(PORT,'127.0.0.1',()=>console.log('Party ticketing app running on http://localhost:'+PORT+' | Razorpay test checkout '+(checkoutReady?'configured':'NOT configured')+' | email '+(mailReady?'configured':'NOT configured')+' | organizer '+(adminReady?'configured':'NOT configured')));
