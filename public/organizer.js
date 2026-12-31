'use strict';
const $=id=>document.getElementById(id);
let rows=[],candidate=null,scanner=null,scanning=false,busy=false;
let adminCredential;
const say=(s,type='')=>{$('status').textContent=s;$('status').className='status '+type;};
async function api(url,data){
 const opt=data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-Party-Request':'1'},body:JSON.stringify(data)};
 const path=url==='google-profile'?'/api/google/profile':'/api/organizer/'+url;
 const r=await fetch(path,{...opt,cache:'no-store'});const d=await r.json();if(!r.ok){if(r.status===401&&url!=='login')showLogin();throw Error(d.error||'Request failed.');}return d;
}
function showLogin(){$('loginPanel').hidden=false;$('dashboard').hidden=true;rows=[];candidate=null;stopCamera();}
function cell(tr,text){const td=document.createElement('td');td.textContent=text??'—';tr.append(td);return td;}
function action(parent,label,fn,kind='secondary'){const b=document.createElement('button');b.type='button';b.className=kind;b.textContent=label;b.onclick=fn;parent.append(b);}
async function change(endpoint,data,success){
 if(busy)return;busy=true;say('Processing…','wait');
 try{const result=await api(endpoint,data);say(typeof success==='function'?success(result):success,'success');await refresh();}catch(e){say(e.message,'error');}finally{busy=false;}
}
function mailMessage(r){return r.emailState==='SENT'?'Ticket saved; email accepted by SMTP.':r.emailState==='SENDING'?'Ticket saved; email is being sent.':'Ticket saved, email '+r.emailState.toLowerCase().replaceAll('_',' ')+'. Configure SMTP or retry.';}
function renderRows(){
 const query=$('search').value.toLowerCase(),filter=$('filter').value;
 const list=rows.filter(r=>(!filter||r.status===filter)&&[r.id,r.name,r.phone,r.email,r.claimed_ref,r.verified_ref].some(v=>String(v||'').toLowerCase().includes(query)));
 $('rows').replaceChildren();
 for(const r of list){
  const tr=document.createElement('tr');cell(tr,r.id);cell(tr,[r.name,r.phone,r.email,r.gender].join(' · '));cell(tr,r.food);
  const p=cell(tr,'');const tag=document.createElement('span');tag.className='pill '+r.status.toLowerCase();tag.textContent=r.status;p.append(tag);
  const ref=document.createElement('small');ref.textContent=r.verified_ref||r.claimed_ref||'No reference';p.append(ref);
  cell(tr,r.email_state);cell(tr,r.used_at?'Used at '+r.used_at+' UTC':'Not used');const actions=cell(tr,'');actions.className='row-actions';
  if(r.status==='REVIEW'){
    const count=r.checkoutQuantity||1, amount=r.amount/100*count, total='₹'+amount.toLocaleString('en-IN');
    action(actions,'Approve '+total,()=>{
      const reference=prompt('Find the '+total+' credit in the receiving account. Enter the exact 12-digit UPI reference.');if(!reference)return;
      const label=count===1 ? 'this entry ticket' : 'all '+count+' entry tickets';
      if(!confirm('I verified the full '+total+' credit and matched the reference '+reference+' to this booking. Issue '+label+'?'))return;
      change('approve',{id:r.id,reference,amount,confirmed:true},mailMessage);
    });
    action(actions,'Return to pending',()=>{if(confirm('Return this unverified claim to pending?'))change('reject',{id:r.id},'Claim returned to pending.');});
  }
  if(['PENDING','REVIEW'].includes(r.status) && !r.has_razorpay_order)action(actions,'Cancel unpaid',()=>{if(confirm('Cancel this unpaid booking and release its mobile numbers? For a group checkout, this cancels all tickets in that checkout.'))change('cancel',{id:r.id,confirmed:true},'Unpaid booking cancelled.');},'danger');
  if(r.status==='PAID'){
    if(r.email_state!=='SENT')action(actions,'Retry email',()=>change('resend',{id:r.id},mailMessage));
    action(actions,'QR backup',()=>{if(confirm('Download the existing entry QR for '+r.name+'? Send it only to the registered attendee.'))location.href='/api/organizer/ticket?id='+encodeURIComponent(r.id);});
  }
  $('rows').append(tr);
 }
 if(!list.length){const tr=document.createElement('tr'),td=cell(tr,'No matching bookings.');td.colSpan=7;$('rows').append(tr);}
}
async function refresh(){
 const d=await api('records');rows=d.rows;$('loginPanel').hidden=true;$('dashboard').hidden=false;$('mailNotice').hidden=d.mailReady;
 $('stats').replaceChildren();
 for(const [label,value] of [['Active bookings',d.stats.total],['Paid',d.stats.paid],['Awaiting review',d.stats.review],['Entered',d.stats.entered],['Recorded payments','₹'+d.stats.paid*300],['Veg paid',d.stats.veg],['Non-Veg paid',d.stats.nonveg]]){const div=document.createElement('div');div.className='stat';const b=document.createElement('b'),span=document.createElement('span');b.textContent=value;span.textContent=label;div.append(b,span);$('stats').append(div);}
 renderRows();
}
$('loginForm').addEventListener('submit',async e=>{e.preventDefault();const b=e.target.querySelector('button');b.disabled=true;try{await api('login',Object.fromEntries(new FormData(e.target)));e.target.reset();await refresh();say('','');}catch(e){say(e.message,'error');}finally{b.disabled=false;}});
$('refresh').onclick=()=>refresh().then(()=>say('Records updated.','success')).catch(e=>say(e.message,'error'));
$('logout').onclick=async()=>{try{await api('logout',{});showLogin();say('Signed out.');}catch(e){say(e.message,'error');}};
$('search').oninput=renderRows;$('filter').onchange=renderRows;
$('testEmail').onclick=()=>change('test-email',{},'SMTP connection and login verified. This does not test inbox delivery.');
$('export').onclick=()=>{
 const keys=['id','name','email','phone','gender','food','status','claimed_ref','verified_ref','created_at','paid_at','email_state','used_at'];
 const csv=v=>{let s=String(v??'');if(/^[=+@\-\t\r\n]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
 const blob=new Blob([[keys.join(','),...rows.map(r=>keys.map(k=>csv(r[k])).join(','))].join('\r\n')],{type:'text/csv;charset=utf-8'});
 const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='party-bookings.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
function scanText(s,type=''){const box=$('scanResult');box.textContent=s;box.className='scan-result '+type;}
async function checkTicket(token){
 candidate=null;$('admit').hidden=true;
 try{const d=await api('scan',{token,admit:false});candidate=token;scanText('VALID — identity check required\n'+d.name+' · '+d.phone+'\n'+d.food+' · '+d.id,'valid');$('admit').hidden=false;}catch(e){scanText(e.message,'error');}
}
$('manualForm').onsubmit=e=>{e.preventDefault();checkTicket(e.target.elements.token.value);};
$('admit').onclick=async()=>{if(!candidate)return;const t=candidate;candidate=null;$('admit').hidden=true;try{const d=await api('scan',{token:t,admit:true});scanText('ENTRY ALLOWED · Ticket used\n'+d.name+' · '+d.phone+'\n'+d.food+' · '+d.id,'valid');await refresh();}catch(e){scanText(e.message,'error');}};
async function stopCamera(){if(scanner&&scanning){scanning=false;try{await scanner.stop();scanner.clear();}catch{}}}
function newScanner(){if(typeof Html5Qrcode==='undefined')throw Error('QR scanner library could not load. Use manual token entry.');return new Html5Qrcode('reader');}
$('startCamera').onclick=async()=>{if(scanning)return;try{scanner=newScanner();let handled=false;await scanner.start({facingMode:'environment'},{fps:10,qrbox:{width:230,height:230}},async decoded=>{if(handled)return;handled=true;await stopCamera();await checkTicket(decoded);});scanning=true;}catch(e){scanText('Camera unavailable. Allow camera permission or use QR image/manual entry.','error');}};
$('stopCamera').onclick=stopCamera;
$('scanImage').onclick=()=>$('qrFile').click();
$('qrFile').onchange=async e=>{const f=e.target.files[0];if(!f)return;try{await stopCamera();scanner=newScanner();const decoded=await scanner.scanFile(f,true);await checkTicket(decoded);scanner.clear();}catch{scanText('Unable to read image. Try a clear QR image or manual token.','error');}finally{e.target.value='';}};
async function useAdminGoogleCredential({credential}) {
 try {
  const profile=await api('google-profile',{credential});
  adminCredential=credential;
  $('adminGoogleEmail').textContent=profile.email;
  $('adminKeyForm').hidden=false;
  $('adminKeyForm').elements.accessKey.focus();
  say('');
 } catch(error) {
  adminCredential=undefined;
  $('adminKeyForm').hidden=true;
  say(error.message,'error');
 }
}

async function setupAdminLogin() {
 const config=await api('config');
 $('adminSetup').hidden=config.ready;
 $('loginForm').hidden=!config.legacy;
 if ((!config.googleClientId && !config.firebaseConfig) || !config.ready) return;
 $('adminGoogle').hidden=false;
 $('loginActivity').hidden=false;
 if (config.firebaseConfig) {
  const {mountGoogleButton}=await import('/firebase-signin.js');
  mountGoogleButton($('adminGoogleButton'),config.firebaseConfig,'Sign in with Google',
    useAdminGoogleCredential,message=>say(message,'error'));
  return;
 }
 const loader=document.createElement('script');
 loader.src='https://accounts.google.com/gsi/client';
 loader.onerror=()=>say('Google sign-in could not load. Refresh to retry.','error');
 loader.onload=()=>{
  const google=window.google?.accounts?.id;
  if (!google) return;
  google.initialize({
   client_id:config.googleClientId,
   callback:useAdminGoogleCredential
  });
  google.renderButton($('adminGoogleButton'),{theme:'outline',size:'large',text:'signin_with'});
 };
 document.head.append(loader);
}

$('adminKeyForm').addEventListener('submit',async event=>{
 event.preventDefault();
 const form=event.currentTarget;
 const button=form.querySelector('button');
 button.disabled=true;
 try {
  await api('login',{credential:adminCredential,accessKey:form.elements.accessKey.value.trim()});
  adminCredential=undefined;
  form.reset();
  form.hidden=true;
  await refresh();
  say('');
 } catch(error) {
  say(error.message,'error');
 } finally {
  button.disabled=false;
 }
});

$('loginActivity').addEventListener('toggle',async event=>{
 if (!event.currentTarget.open) return;
 try {
  const {attempts}=await api('login-activity');
  const list=$('loginAttempts');
  list.replaceChildren();
  for(const attempt of attempts){
   const item=document.createElement('li');
   item.textContent=attempt.email+' · '+attempt.outcome+' · '+attempt.attempted_at+' UTC';
   list.append(item);
  }
  if(!attempts.length)list.textContent='No individual admin sign-ins have been recorded.';
 } catch(error) {
  say(error.message,'error');
 }
});
setupAdminLogin().catch(error=>say(error.message,'error'));
refresh().catch(()=>showLogin());
