'use strict';
const $=id=>document.getElementById(id);
const form=$('bookingForm'), claim=$('claimForm');
const KEY='nyp-v3-booking';
let creds=null, current=null, busy=false;
try{creds=JSON.parse(localStorage.getItem(KEY)||'null');}catch{}
const say=(s,type='')=>{$('status').textContent=s;$('status').className='status '+type;};
async function api(url,data){
 const opt=data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-Party-Request':'1'},body:JSON.stringify(data)};
 const r=await fetch(url,{...opt,cache:'no-store'});const d=await r.json();if(!r.ok)throw Error(d.error||'Request failed.');return d;
}
function display(d){
 current=d; $('registration').hidden=true;$('payment').hidden=d.status!=='PENDING';$('bookingStatus').hidden=d.status==='PENDING';
 if(d.status==='PENDING'){
   $('bookingId').textContent=d.id;$('bookingFood').textContent=d.food;$('upiId').textContent=d.upiId;
   $('paymentQr').hidden=!d.qr;$('noQr').hidden=!!d.qr;if(d.qr)$('paymentQr').src=d.qr;
   return;
 }
 $('stateLabel').textContent=d.status==='PAID'?'PAYMENT CONFIRMED':d.status==='REVIEW'?'AWAITING VERIFICATION':'BOOKING CLOSED';
 $('stateTitle').textContent=d.status==='PAID'?'You’re booked!':d.status==='REVIEW'?'Payment submitted':'Booking cancelled';
 $('stateId').textContent=d.id;
 $('stateMessage').textContent=d.status==='REVIEW'?'The organizer must verify your ₹300 receipt. Do not pay again. Refresh this page to check the result.':d.status==='PAID'?(d.emailState==='SENT'?'Your unique entry QR was accepted by the email service. Check your inbox and spam folder. Do not share the QR.':'Your payment is confirmed. Email delivery is pending; contact the organizer if the pass has not arrived.'):'Contact the organizer if money was deducted.';
 $('newBooking').hidden=!['PAID','CANCELLED'].includes(d.status);
}
async function resume(){if(!creds)return;try{display(await api('/api/booking/status',creds));say('');}catch(e){say(e.message,'error');}}
(async()=>{ $('payButton').disabled=true;try{const d=await api('/api/config');$('eventName').textContent=d.event.name;$('eventDate').textContent=d.event.date;$('eventVenue').textContent=[d.event.venue,d.event.address].filter(Boolean).join(' · ');if(creds)await resume();}catch(e){say('Could not connect to the booking server. Refresh and try again.','error');}finally{$('payButton').disabled=false;}})();
form.addEventListener('submit',async e=>{
 e.preventDefault();if(busy||!form.reportValidity())return;
 if(creds)return resume();busy=true;$('payButton').disabled=true;say('Saving your booking…','wait');
 try{
   const d=Object.fromEntries(new FormData(form));d.consent=form.elements.consent.checked;
   const result=await api('/api/bookings',d);creds={id:result.id,secret:result.secret};
   try{localStorage.setItem(KEY,JSON.stringify(creds));}catch{say('Keep this page open; this browser could not save your booking.','wait');}
   display(result);if(localStorageAvailable())say('Booking saved. Complete the payment below.','success');
   $('payment').scrollIntoView({behavior:'smooth'});
 }catch(err){say(err.message,'error');}finally{busy=false;$('payButton').disabled=false;}
});
function localStorageAvailable(){try{return !!localStorage.getItem(KEY);}catch{return false;}}
$('copyUpi').onclick=async()=>{try{await navigator.clipboard.writeText(current.upiId);say('UPI ID copied.','success');}catch{say('Copy the UPI ID shown above manually.','wait');}};
document.querySelectorAll('[data-app]').forEach(el=>el.addEventListener('click',()=>{
 if(!current?.upi||current.status!=='PENDING')return;
 const android=/Android/i.test(navigator.userAgent),ios=/iPhone|iPad|iPod/i.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
 const kind=el.dataset.app,params=current.upi.split('?')[1],packages={gpay:'com.google.android.apps.nbu.paisa.user',paytm:'net.one97.paytm',phonepe:'com.phonepe.app'};
 say('If the app does not open, use the QR or copy the UPI ID. Return here after payment.','wait');
 if(android&&packages[kind])location.href='intent://pay?'+params+'#Intent;scheme=upi;package='+packages[kind]+';end';
 else if(ios&&kind==='gpay')location.href='gpay://upi/pay?'+params;
 else if((android||ios)&&kind==='upi')location.href=current.upi;
 else say('Open '+el.textContent+' on your phone and use the QR or copy the UPI ID.','wait');
}));
claim.addEventListener('submit',async e=>{e.preventDefault();if(busy||!claim.reportValidity())return;busy=true;const btn=claim.querySelector('button');btn.disabled=true;say('Submitting reference…','wait');try{display(await api('/api/booking/claim',{...creds,reference:claim.elements.reference.value}));say('Submitted for organizer review.','success');}catch(e){say(e.message,'error');}finally{busy=false;btn.disabled=false;}});
$('refresh').onclick=resume;
$('newBooking').onclick=()=>{if(!confirm('Only start another booking for a different attendee. Keep your existing booking ID.'))return;try{localStorage.removeItem(KEY);}catch{}creds=null;current=null;form.reset();claim.reset();$('registration').hidden=false;$('payment').hidden=true;$('bookingStatus').hidden=true;say('');};
window.addEventListener('pageshow',()=>{if(creds&&current?.status==='REVIEW')resume();});
