'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
try { process.loadEnvFile(path.join(__dirname,'.env')); } catch (err) { if(err.code !== 'ENOENT') throw err; }
const {googleClientId, firebaseConfig, googleProfile, startSheetSync} = require('./google-integrations');
const PRICE = 30000;
const MAX_TICKETS = 8;
const paymentMethod = process.env.PAYMENT_METHOD || 'razorpay';
if (!['manual','razorpay'].includes(paymentMethod)) throw new Error('PAYMENT_METHOD must be manual or razorpay.');
const manualMode = paymentMethod === 'manual';
const paymentQr = manualMode && process.env.PAYMENT_QR_PATH ? fs.readFileSync(process.env.PAYMENT_QR_PATH) : null;
const paymentQrType = paymentQr?.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) ? 'image/png'
  : paymentQr?.subarray(0,3).equals(Buffer.from('ffd8ff','hex')) ? 'image/jpeg' : null;
if (paymentQr && !paymentQrType) throw new Error('PAYMENT_QR_PATH must point to a PNG or JPEG image.');
const paymentQrName = paymentQrType ? 'new-year-payment-qr.' + (paymentQrType === 'image/png' ? 'png' : 'jpg') : null;
const keyId = process.env.RAZORPAY_KEY_ID || '';
const keySecret = process.env.RAZORPAY_KEY_SECRET || '';
const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || '';
const paymentMode = process.env.RAZORPAY_MODE || 'test';
if (!['test','live'].includes(paymentMode)) throw new Error('RAZORPAY_MODE must be test or live.');
const keyPattern = paymentMode === 'live' ? /^rzp_live_[a-zA-Z0-9]+$/ : /^rzp_test_[a-zA-Z0-9]+$/;
const razorpayReady = !manualMode && keyPattern.test(keyId) && !!keySecret;
const checkoutReady = manualMode ? !!paymentQrType : razorpayReady;
const EVENT = {name:process.env.EVENT_NAME || 'NEW YEAR PARTY 2027', date:process.env.EVENT_DATE || '31 December 2026', venue:process.env.EVENT_VENUE || 'Venue to be announced', address:process.env.EVENT_ADDRESS || ''};
const PORT = Number(process.env.PORT || 3000);
const adminUser = process.env.ORGANIZER_USERNAME || 'organizer';
const adminPassword = process.env.ORGANIZER_PASSWORD || '';
const adminsFile = process.env.ADMIN_ACCOUNTS_FILE?.trim();
const adminAccounts = new Map();
if (adminsFile) {
  if (!googleClientId && !firebaseConfig) throw new Error('Configure Google sign-in before enabling individual admin accounts.');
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
const testDatabase = process.env.PARTY_DB_PATH || path.join(__dirname,'party.sqlite');
const liveDatabase = process.env.PARTY_LIVE_DB_PATH || path.join(path.dirname(testDatabase),'party-live.sqlite');
if (paymentMode === 'live' && path.resolve(testDatabase) === path.resolve(liveDatabase)) {
  throw new Error('Live checkout requires a database path separate from test checkout.');
}
const manualDatabase = process.env.PARTY_MANUAL_DB_PATH || path.join(path.dirname(testDatabase),'party-manual.sqlite');
if (manualMode && [testDatabase,liveDatabase].some(other=>path.resolve(other)===path.resolve(manualDatabase))) {
  throw new Error('Manual payments require a database path separate from Razorpay.');
}
const db = new DatabaseSync(manualMode ? manualDatabase : paymentMode === 'live' ? liveDatabase : testDatabase);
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
CREATE INDEX IF NOT EXISTS party_v3_paid_email ON party_bookings_v3(email) WHERE status='PAID';
CREATE TABLE IF NOT EXISTS party_admin_login (
 id INTEGER PRIMARY KEY,
 email TEXT NOT NULL,
 outcome TEXT NOT NULL CHECK(outcome IN ('ALLOWED','DENIED')),
 attempted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS party_ticket_groups (
 checkout_id TEXT PRIMARY KEY REFERENCES party_bookings_v3(id),
 buyer_email TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS party_group_tickets (
 ticket_id TEXT PRIMARY KEY REFERENCES party_bookings_v3(id),
 checkout_id TEXT NOT NULL REFERENCES party_ticket_groups(checkout_id),
 position INTEGER NOT NULL,
 UNIQUE(checkout_id,position)
);
CREATE INDEX IF NOT EXISTS party_ticket_group_buyer ON party_ticket_groups(buyer_email);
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
function validEmail(value) {
 const email=String(value||'').trim().toLowerCase();
 if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||/[\r\n]/.test(email))throw err(400,'Enter a valid email address.');
 return email;
}
function validated(b){
 const name=String(b.name||'').trim(), email=validEmail(b.email), phone=normalizePhone(b.phone);
 if(name.length<2||name.length>100||/[\u0000-\u001f]/.test(name))throw err(400,'Enter a valid full name.');
 if(!['Male','Female','Other','Prefer not to say'].includes(b.gender))throw err(400,'Select gender.');
 if(!['Veg','Non-Veg'].includes(b.food))throw err(400,'Select Veg or Non-Veg.');
 if(b.consent!==true)throw err(400,'Please agree to the booking data notice.');
 return {name,email,phone,gender:b.gender,food:b.food};
}
function checkBooking(b){const row=get(String(b.id||''));if(!row||!same(row.access_hash,hash(b.secret||'')))throw err(404,'Booking not found on this device. Contact the organizer.');return row;}
function publicStatus(row){return {id:row.id,status:row.status,amount:300,food:row.food,emailState:row.email_state,claimedRef:row.claimed_ref};}
const groupFor = id => db.prepare('SELECT checkout_id FROM party_group_tickets WHERE ticket_id=?').get(id)?.checkout_id;
const buyerFor = id => db.prepare('SELECT buyer_email FROM party_ticket_groups WHERE checkout_id=?').get(groupFor(id) || null)?.buyer_email;

function checkoutRow(data) {
 const row=checkBooking(data);
 return get(groupFor(row.id) || row.id);
}
function ticketsFor(id) {
 const grouped=db.prepare('SELECT b.* FROM party_group_tickets g JOIN party_bookings_v3 b ON b.id=g.ticket_id WHERE g.checkout_id=? ORDER BY g.position').all(id);
 return grouped.length ? grouped : [get(id)];
}
function checkoutStatus(row) {
 const tickets=ticketsFor(row.id);
 if (tickets.length===1) return publicStatus(row);
 return {...publicStatus(row),amount:PRICE*tickets.length/100,quantity:tickets.length,
   emailState:tickets.every(ticket=>ticket.email_state==='SENT') ? 'SENT' : row.email_state==='SENT' ? 'PARTIAL' : row.email_state,
   tickets:tickets.map(ticket=>({id:ticket.id,name:ticket.name,food:ticket.food,status:ticket.status,emailState:ticket.email_state}))};
}
function transaction(work) {
 db.exec('BEGIN IMMEDIATE');
 try {
   const result=work();
   db.exec('COMMIT');
   return result;
 } catch (error) {
   db.exec('ROLLBACK');
   throw error;
 }
}
function registerBooking(body, profile) {
 if (body.consent!==true) throw err(400,'Please agree to the booking data notice.');
 const isGroup=body.tickets!==undefined;
 if (isGroup && (!Array.isArray(body.tickets) || body.tickets.length<2 || body.tickets.length>MAX_TICKETS)) {
   throw err(400,'Select between 2 and '+MAX_TICKETS+' tickets for a group booking.');
 }
 const guests=isGroup ? body.tickets : [{...body,email:profile?.email || body.email}];
 const details=Array.from(guests,(guest,index)=>{
   try {
     if (!guest || typeof guest!=='object' || Array.isArray(guest)) throw err(400,'Enter guest details.');
     return validated({...guest,consent:true});
   } catch (error) {
     if (isGroup && error.status===400) throw err(400,'Guest '+(index+1)+': '+error.message);
     throw error;
   }
 });
 if (new Set(details.map(guest=>guest.phone)).size!==details.length) throw err(400,'Enter a different mobile number for each guest.');
 const buyer=isGroup ? validEmail(profile?.email || body.buyerEmail) : undefined;
 const reference=manualMode ? normalizeRef(body.reference) : null;
 const ids=details.map(()=> 'NYP-'+random(6).toUpperCase());
 const secret=random(),accessHash=hash(secret);
 try {
   transaction(()=>{
     if (reference && db.prepare('SELECT id FROM party_bookings_v3 WHERE verified_ref=?').get(reference)) {
       throw err(409,'This payment reference has already been approved.');
     }
     const insert=db.prepare('INSERT INTO party_bookings_v3(id,access_hash,name,email,phone,gender,food,amount,status,claimed_ref,claimed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
          const claimedAt=reference ? new Date().toISOString() : null;
     details.forEach((guest,index)=>insert.run(ids[index],accessHash,guest.name,guest.email,guest.phone,guest.gender,guest.food,PRICE,reference?'REVIEW':'PENDING',reference,claimedAt));
     if (isGroup) {
       db.prepare('INSERT INTO party_ticket_groups(checkout_id,buyer_email) VALUES(?,?)').run(ids[0],buyer);
       const link=db.prepare('INSERT INTO party_group_tickets(ticket_id,checkout_id,position) VALUES(?,?,?)');
       ids.forEach((id,index)=>link.run(id,ids[0],index));
     }
   });
 } catch (error) {
   if (String(error.message).includes('UNIQUE constraint failed: party_bookings_v3.phone')) {
     throw err(409,'One of these mobile numbers already has an active booking. Use the existing booking or contact the organizer.');
   }
   throw error;
 }
 return {...checkoutStatus(get(ids[0])),secret};
}
const orderFor = id => db.prepare('SELECT order_id FROM party_razorpay_orders WHERE booking_id=?').get(id)?.order_id;
const creatingOrders = new Map();

async function razorpay(endpoint, data) {
 if (!razorpayReady) throw err(503,'Razorpay checkout is unavailable.');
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
     const amount=PRICE*ticketsFor(row.id).length;
     const order = await razorpay('orders', {amount,currency:'INR',receipt:row.id});
     if (!/^order_[a-zA-Z0-9]+$/.test(order.id) || order.amount !== amount || order.currency !== 'INR') {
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
 const orderId=orderFor(row.id);
 if (row.status!=='PENDING' || !orderId) return checkoutStatus(row);
 const guests=ticketsFor(row.id), amount=PRICE*guests.length;
 const payments=paymentId
   ? [await razorpay('payments/'+paymentId)]
   : (await razorpay('orders/'+orderId+'/payments')).items;
 const payment=payments.find(p=>p.order_id===orderId && p.amount===amount &&
   p.currency==='INR' && p.status==='captured' && /^pay_[a-zA-Z0-9]+$/.test(p.id) &&
   (!paymentId || p.id===paymentId));
 if (!payment) return checkoutStatus(get(row.id));
 const issued=markPaid(row,guests,payment.id,'PENDING');
 if (issued) await Promise.all(guests.map(guest=>deliver(guest.id)));
 return checkoutStatus(get(row.id));
}
function markPaid(row, guests, reference, previousStatus) {
 return transaction(()=>{
   if (get(row.id).status==='PAID') return false;
   const update=db.prepare("UPDATE party_bookings_v3 SET status='PAID',verified_ref=?,qr_token=?,paid_at=CURRENT_TIMESTAMP WHERE id=? AND status=?");
   for(const guest of guests) {
     if(update.run(guest.id===row.id ? reference : null,random(),guest.id,previousStatus).changes!==1) {
       throw err(409,'Booking status changed. Refresh and try again.');
     }
   }
   return true;
 });
}
async function issue(b){
 const id=String(b.id||''), row=get(groupFor(id)||id);
 if(!row)throw err(404,'Booking does not exist.');
 if(row.status!=='REVIEW')throw err(409,'Only a booking awaiting review can be approved.');
 const guests=ticketsFor(row.id), reference=normalizeRef(b.reference);
 const total=guests.length*PRICE/100;
 if(reference!==row.claimed_ref||b.amount!==total||b.confirmed!==true) {
   throw err(400,'Verify the exact transaction reference and the full amount of ₹'+total+' in your payment account.');
 }
 try {
   markPaid(row,guests,reference,'REVIEW');
 } catch(error) {
   if(String(error.message).includes('UNIQUE constraint failed: party_bookings_v3.verified_ref')) {
     throw err(409,'This payment reference has already been approved for another booking.');
   }
   throw error;
 }
 await Promise.all(guests.map(guest=>deliver(guest.id)));
 return checkoutStatus(get(row.id));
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
     text:`Hi ${row.name}, your ₹300 entry ticket is confirmed. Booking: ${row.id}. Food: ${row.food}. Date: ${EVENT.date}. Venue: ${EVENT.venue}. Present the attached QR and your registered details at entry. One entry only; do not share this pass.`,
     html:`<h1>${escape(EVENT.name)}</h1><h2>Entry ticket confirmed · ₹300</h2><p>Hello ${escape(row.name)}, your entry pass is confirmed.</p><p>Booking: <b>${row.id}</b><br>Food: ${escape(row.food)}<br>Date: ${escape(EVENT.date)}<br>Venue: ${escape(EVENT.venue)}<br>${escape(EVENT.address)}</p><img alt="Your unique entry QR" width="280" src="cid:entryqr"><p>Present your QR and registered details. Only one entry is allowed. Do not share this pass.</p>`,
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
const assets={'/':'index.html','/index.html':'index.html','/admin':'organizer.html','/admin/':'organizer.html','/organizer':'organizer.html','/organizer.html':'organizer.html','/style.css':'style.css','/event.css':'event.css','/app.js':'app.js','/firebase-signin.js':'firebase-signin.js','/organizer.js':'organizer.js'};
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
 res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' https://unpkg.com https://checkout.razorpay.com https://accounts.google.com/gsi/client https://www.gstatic.com/firebasejs/ https://apis.google.com; style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' https://*.razorpay.com https://accounts.google.com/gsi/ https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://*.firebaseapp.com; frame-src https://*.razorpay.com https://accounts.google.com/gsi/ https://*.firebaseapp.com; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
 try{
   const url=new URL(req.url,'http://localhost'), p=url.pathname, method=req.method;
   if((method==='GET'||method==='HEAD')&&assets[p]){
     const name=assets[p],file=path.join(__dirname,'public',name);res.writeHead(200,{'Content-Type':mime[path.extname(name)]});if(method==='HEAD')return res.end();return res.end(fs.readFileSync(file));
   }
   if((method==='GET'||method==='HEAD')&&p==='/payment-qr'&&paymentQrType){
     res.writeHead(200,{'Content-Type':paymentQrType,'Content-Length':paymentQr.length,'Content-Disposition':'inline; filename="'+paymentQrName+'"'});
     return res.end(method==='HEAD' ? undefined : paymentQr);
   }
   if(method==='GET'&&p==='/api/config')return json(res,200,{event:EVENT,price:PRICE/100,checkoutReady,paymentMethod,paymentMode,paymentQrUrl:paymentQrType?'/payment-qr':null,paymentQrName,maxTickets:MAX_TICKETS,googleClientId,firebaseConfig});
   if(method==='GET'&&p==='/api/health')return json(res,200,{ok:true});
   if(method==='POST'&&p==='/api/google/profile'){
     rate('google-profile',600,900000);
     const {credential,includeTickets}=await body(req);
     const profile=await googleProfile(credential);
     if (!profile) throw err(401,'Google sign-in could not be verified. Please try again.');
     if (!includeTickets) return json(res,200,profile);
     const tickets=db.prepare("SELECT b.id,b.name,b.food,b.status,b.email_state AS emailState FROM party_bookings_v3 b WHERE b.status='PAID' AND (b.email=? OR EXISTS (SELECT 1 FROM party_group_tickets g JOIN party_ticket_groups p ON p.checkout_id=g.checkout_id WHERE g.ticket_id=b.id AND p.buyer_email=?)) ORDER BY b.paid_at DESC,b.id")
       .all(profile.email.toLowerCase(),profile.email.toLowerCase());
     return json(res,200,{...profile,tickets});
   }
   if(method==='POST'&&p==='/api/bookings'){
     if(!checkoutReady)throw err(503,'Checkout is being set up. Please try again later.');
     rate('bookings',600,15*60000);
     const b=await body(req);
     const profile=b.googleCredential===undefined ? undefined : await googleProfile(b.googleCredential);
     if (b.googleCredential!==undefined && !profile) throw err(401,'Google sign-in expired. Sign in again or enter your details manually.');
     return json(res,201,registerBooking(b,profile));
   }
   if(method==='POST'&&p==='/api/booking/ticket'){
     rate('guest-ticket',1200,900000);
     const b=await body(req);
     let row;
     if (b.credential !== undefined) {
       const profile=await googleProfile(b.credential);
       if (!profile) throw err(401,'Sign in with Google again to open your ticket.');
       row=get(String(b.id||''));
       if (row?.email !== profile.email.toLowerCase() && buyerFor(String(b.id||'')) !== profile.email.toLowerCase()) row=null;
     } else {
       row=checkBooking(b);
     }
     if (!row || row.status!=='PAID' || !row.qr_token) throw err(404,'No paid ticket found for this booking.');
     const png=await require('qrcode').toBuffer(ticketText(row),{width:380,margin:3});
     return json(res,200,{qr:'data:image/png;base64,'+png.toString('base64'),used:!!row.used_at});
   }
   if(method==='POST'&&p==='/api/booking/status'){
     rate('status',3000,15*60000);const row=checkoutRow(await body(req));
     return json(res,200,manualMode ? checkoutStatus(row) : await confirmCapture(row));
   }
   if(method==='POST'&&p==='/api/booking/claim'){
     if(!manualMode)throw err(404,'Not found.');
     rate('manual-claim',1200,900000);
     const b=await body(req),row=checkoutRow(b),reference=normalizeRef(b.reference);
     if(row.status!=='PENDING')throw err(409,'Only a booking awaiting a reference can be updated.');
     if(db.prepare('SELECT id FROM party_bookings_v3 WHERE verified_ref=?').get(reference))throw err(409,'This payment reference has already been approved.');
     transaction(()=>{
       const update=db.prepare("UPDATE party_bookings_v3 SET status='REVIEW',claimed_ref=?,claimed_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'");
       for (const ticket of ticketsFor(row.id)){
         if(update.run(reference,ticket.id).changes!==1)throw err(409,'Booking status changed. Refresh and try again.');
       }
     });
     return json(res,200,checkoutStatus(get(row.id)));
   }
   if(method==='POST'&&p==='/api/booking/order'){
     if(manualMode)throw err(404,'Not found.');
     rate('orders',1200,900000);
     const row=checkoutRow(await body(req)), orderId=await createOrder(row);
     return json(res,200,{orderId,keyId,amount:PRICE*ticketsFor(row.id).length,currency:'INR'});
   }
   if(method==='POST'&&p==='/api/booking/verify'){
     if(manualMode)throw err(404,'Not found.');
     rate('verify',1200,900000);
     const b=await body(req), row=checkoutRow(b), orderId=orderFor(row.id);
     if (!orderId || b.razorpay_order_id !== orderId || !/^pay_[a-zA-Z0-9]+$/.test(b.razorpay_payment_id) ||
       !same(signature(keySecret,orderId+'|'+b.razorpay_payment_id),b.razorpay_signature)) {
       throw err(400,'Payment verification failed.');
     }
     return json(res,200,await confirmCapture(row,b.razorpay_payment_id));
   }
   if(method==='POST'&&p==='/api/razorpay/webhook'){
     if(!webhookSecret || !razorpayReady)throw err(404,'Not found.');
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
         await Promise.all(ticketsFor(order.booking_id).filter(ticket=>ticket.email_state!=='SENT').map(ticket=>deliver(ticket.id)));
       }
     }
     return json(res,200,{ok:true});
   }
   if(method==='GET'&&p==='/api/organizer/config'){
     return json(res,200,{googleClientId:adminsFile ? googleClientId : '',firebaseConfig:adminsFile ? firebaseConfig : null,legacy:legacyAdminReady,ready:adminReady});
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
       return json(res,200,{rows:rows.map(row=>{const root=groupFor(row.id);return {...row,verified_ref:row.verified_ref||(root ? get(root).verified_ref : null),checkoutQuantity:root?ticketsFor(root).length:1,has_razorpay_order:!!orderFor(root||row.id)};}),stats,mailReady,adminReady,identity:admin.identity});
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
       if(p==='/api/organizer/approve')return json(res,200,await issue(b));
       if(p==='/api/organizer/resend'){return json(res,200,{emailState:await deliver(String(b.id||''))});}
       if(p==='/api/organizer/reject'){
         const id=String(b.id||''), checkout=groupFor(id)||id;
         if (!get(checkout)) throw err(404,'Booking does not exist.');
         transaction(()=>{
           const update=db.prepare("UPDATE party_bookings_v3 SET status='PENDING',claimed_ref=NULL,claimed_at=NULL WHERE id=? AND status='REVIEW'");
           for (const ticket of ticketsFor(checkout)){
             if(update.run(ticket.id).changes!==1)throw err(409,'Only unapproved claims can be returned to pending.');
           }
         });
         return json(res,200,{ok:true});
       }
       if(p==='/api/organizer/cancel'){
         const id=String(b.id||''), checkout=groupFor(id)||id;
         if(creatingOrders.has(checkout)||orderFor(checkout))throw err(409,'Bookings with an open Razorpay order cannot be cancelled here.');
         if(b.confirmed!==true)throw err(400,'Confirm no payment was received before cancelling.');
         if (!get(checkout)) throw err(404,'Booking does not exist.');
         transaction(()=>{
           const update=db.prepare("UPDATE party_bookings_v3 SET status='CANCELLED',cancelled_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('PENDING','REVIEW')");
           for (const ticket of ticketsFor(checkout)){
             if(update.run(ticket.id).changes!==1)throw err(409,'Only unpaid bookings can be cancelled.');
           }
         });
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
server.listen(PORT,'127.0.0.1',()=>console.log('Party ticketing app running on http://localhost:'+PORT+' | '+paymentMethod+' checkout '+(checkoutReady?'configured':'NOT configured')+' | email '+(mailReady?'configured':'NOT configured')+' | organizer '+(adminReady?'configured':'NOT configured')));
