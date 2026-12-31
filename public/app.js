'use strict';
const $ = id => document.getElementById(id);
let storageKey = 'newyear-razorpay-booking';
let booking;
let eventName;
let ready = false;
let paymentMode;
let manualMode = false;
let checkoutScript;
let googleCredential;
let ticketView = 0;
let shownTickets = [];
let ticketAccess;
let signedInProfile;
let signInConfig;
let ticketPrice = 300;
const currency = amount => '₹' + amount.toLocaleString('en-IN');
const guestEmail = () => $('singleGuest').querySelector('[name="email"]');
const guestName = () => $('singleGuest').querySelector('[name="name"]');
const buyerEmail = () => $('groupFields').querySelector('[name="buyerEmail"]');

function updateQuantity() {
  const quantity = Number($('ticketQuantity').value);
  const isGroup = quantity > 1;
  $('singleGuest').hidden = $('singleGuest').disabled = isGroup;
  $('groupFields').hidden = $('groupFields').disabled = !isGroup;
  $('orderTotal').textContent = currency(ticketPrice * quantity);
  $('manualTotal').textContent = currency(ticketPrice * quantity);
  const guests = $('groupGuests');
  if (!isGroup) return;
  while (guests.children.length < quantity) {
    const guest = $('guestTemplate').content.firstElementChild.cloneNode(true);
    guest.querySelector('legend').textContent = 'Guest ' + (guests.children.length + 1);
    guests.append(guest);
  }
  while (guests.children.length > quantity) guests.lastElementChild.remove();
}
$('ticketQuantity').addEventListener('change', updateQuantity);

function displayTickets(tickets, access) {
  shownTickets = tickets;
  ticketAccess = access;
  $('ticketSelect').replaceChildren(...tickets.map(ticket =>
    new Option((ticket.name ? ticket.name + ' · ' : '') + ticket.id, ticket.id)));
  $('ticketChoice').hidden = tickets.length === 1;
  $('accountReset').hidden = !access.credential;
  $('accountTickets').hidden = tickets.length === 1 && !access.credential;
  showBooking(tickets[0], access);
}

function setCheckout(result) {
  if (result.status === 'PAID' && result.tickets) displayTickets(result.tickets, booking);
  else showBooking(result);
}

async function useGoogleCredential({credential}) {
  try {
    const profile = await api('google/profile', {credential, includeTickets: true});

    googleCredential = credential;
    signedInProfile = profile;
    if (!guestName().value && profile.name) guestName().value = profile.name;
    guestEmail().value = profile.email;
    buyerEmail().value = profile.email;
    guestEmail().readOnly = buyerEmail().readOnly = true;
    $('googleAccount').textContent = 'Signed in as ' + profile.email;
    $('googleAccount').hidden = false;
    $('googleReset').hidden = false;
    $('googleButton').hidden = true;
    if (profile.tickets.length) displayTickets(profile.tickets, {credential});
    notice('');
  } catch (error) {
    notice(error.message, 'error');
  }
}

async function initGoogle(config) {
  if (config.firebaseConfig) {
    const {mountGoogleButton} = await import('/firebase-signin.js');
    $('googleSignUp').hidden = false;
    mountGoogleButton($('googleButton'), config.firebaseConfig, 'Continue with Google',
      useGoogleCredential, message => notice(message, 'error'));
    return;
  }
  const clientId = config.googleClientId;
  const loader = document.createElement('script');
  loader.src = 'https://accounts.google.com/gsi/client';
  loader.onload = () => {
    const google = window.google?.accounts?.id;
    if (!google) return;
    google.initialize({
      client_id: clientId,
      callback: useGoogleCredential
    });
    $('googleSignUp').hidden = false;
    google.renderButton($('googleButton'), {
      theme: 'outline', size: 'large', text: 'continue_with',
      width: Math.min(320, $('googleSignUp').clientWidth)
    });
  };
  document.head.append(loader);
}

$('googleReset').addEventListener('click', () => {
  googleCredential = undefined;
  signedInProfile = undefined;
  const email = guestEmail();
  email.readOnly = false;
  email.value = '';
  buyerEmail().readOnly = false;
  buyerEmail().value = '';
  $('googleAccount').hidden = true;
  $('googleReset').hidden = true;
  $('googleButton').hidden = false;
  email.focus();
});

function notice(message, type = '') {
  $('status').textContent = message;
  $('status').className = 'status ' + type;
}

async function api(route, data) {
  const options = data === undefined ? {} : {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Party-Request': '1'},
    body: JSON.stringify(data)
  };
  const response = await fetch('/api/' + route, options);
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error), {status: response.status});
  return result;
}

function showBooking(result, access = booking) {
  $('bookingForm').hidden = true;
  $('quantityPanel').hidden = true;
  $('bookingStatus').hidden = false;
  $('bookingId').textContent = result.id;
  $('guestTicketName').hidden = !result.name;
  $('guestTicketName').textContent = result.name || '';
  const paid = result.status === 'PAID';
  const pending = result.status === 'PENDING';
  $('bookingTitle').textContent = paid ? 'Your ticket is confirmed' : pending ? 'Complete your booking' : 'Booking status';
  $('pay').hidden = manualMode || !pending;
  $('manualPayment').hidden = !manualMode || !ready || !pending;
  $('manualTotal').textContent = currency(result.amount || ticketPrice);
  $('claimForm').hidden = !manualMode || !pending || !ready;
  $('pay').disabled = !ready;
  $('refresh').hidden = !pending && result.status !== 'REVIEW' && (!paid || result.emailState === 'SENT');
  $('reset').hidden = result.status !== 'CANCELLED';
  $('buyMore').hidden = !paid;
  const messages = {
    PENDING: (result.quantity || 1) + ' ' + (result.quantity ? 'tickets' : 'ticket') + ' · ' + currency(result.amount) +
      (manualMode ? ' · Submit your payment reference' : paymentMode === 'test' ? ' · Razorpay test checkout' : ' · Razorpay'),
    PAID: result.emailState === 'SENT' ? 'Your entry QR ticket was sent to your registered email.' :
      'Your entry ticket is confirmed. Contact the organizer if the ticket email hasn’t arrived.',
    REVIEW: 'Payment reference received. We’ll email your entry ticket after an organizer verifies the payment.',
    CANCELLED: 'This booking was cancelled.'
  };
  $('paymentMessage').textContent = messages[result.status];
  const currentView = ++ticketView;
  $('entryTicket').hidden = true;
  $('entryQr').removeAttribute('src');
  $('ticketHint').hidden = !paid;
  if (paid) {
    $('ticketHint').textContent = 'Loading entry QR…';
    api('booking/ticket', {...access, id: result.id}).then(ticket => {
      if (currentView !== ticketView) return;
      $('entryQr').src = ticket.qr;
      $('entryTicket').hidden = false;
      $('ticketHint').hidden = !ticket.used;
      $('ticketHint').textContent = ticket.used ? 'This ticket has already been used for entry.' : '';
    }).catch(error => {
      if (currentView === ticketView) $('ticketHint').textContent = error.message;
    });
  }
}

$('ticketSelect').addEventListener('change', event => {
  const selected = shownTickets.find(ticket => ticket.id === event.currentTarget.value);
  if (selected) showBooking(selected, ticketAccess);
});

$('accountReset').addEventListener('click', () => location.reload());
$('buyMore').addEventListener('click', () => {
  const form = $('bookingForm');
  form.reset();
  if (signedInProfile) {
    guestName().value = signedInProfile.name;
    guestEmail().value = signedInProfile.email;
    buyerEmail().value = signedInProfile.email;
  }
  $('groupGuests').replaceChildren();
  $('entryQr').removeAttribute('src');
  ticketView++;
  $('accountTickets').hidden = true;
  $('bookingStatus').hidden = true;
  $('bookingTitle').textContent = 'Book your ticket';
  $('bookingForm').hidden = false;
  $('quantityPanel').hidden = false;
  $('manualPayment').hidden = !manualMode || !ready;
  $('register').disabled = !ready;
  updateQuantity();
  notice('');
  if (signInConfig && $('googleSignUp').hidden) initGoogle(signInConfig).catch(error => notice(error.message, 'error'));
});

async function refresh() {
  const result = await api('booking/status', booking);
  setCheckout(result);
  return result;
}

$('bookingForm').addEventListener('submit', async event => {
  event.preventDefault();
  $('register').disabled = true;
  const data = Object.fromEntries(new FormData(event.currentTarget));
  try {
    const consent = data.consent === 'on';
    const quantity = Number($('ticketQuantity').value);
    const payload = quantity === 1
      ? {...data, consent, googleCredential}
      : {
          buyerEmail: data.buyerEmail, reference: data.reference, consent, googleCredential,
          tickets: Array.from($('groupGuests').children, guest =>
            Object.fromEntries(Array.from(guest.querySelectorAll('input,select'), field => [field.name,field.value])))
        };
    const result = await api('bookings', payload);
    booking = {id: result.id, secret: result.secret};
    try {
      localStorage.setItem(storageKey, JSON.stringify(booking));
    } catch {
      notice('Keep this tab open to return to your booking.', 'wait');
    }
    setCheckout(result);
  } catch (error) {
    notice(error.message, 'error');
  } finally {
    $('register').disabled = !ready;
  }
});

$('claimForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const result = await api('booking/claim', {...booking, reference: form.elements.reference.value});
    form.reset();
    setCheckout(result);
    notice('');
  } catch (error) {
    notice(error.message, 'error');
  } finally {
    button.disabled = false;
  }
});

function loadRazorpay() {
  if (window.Razorpay) return Promise.resolve();
  checkoutScript ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = resolve;
    script.onerror = () => {
      script.remove();
      checkoutScript = undefined;
      reject(new Error('Checkout could not load. Please try again.'));
    };
    document.head.append(script);
  });
  return checkoutScript;
}

$('pay').addEventListener('click', async () => {
  const button = $('pay');
  button.disabled = true;
  notice('');
  try {
    if (manualMode) return;
    await loadRazorpay();
    const pending = await refresh();
    if (pending.status !== 'PENDING') return;
    button.disabled = true;
    const order = await api('booking/order', booking);
    const checkout = new window.Razorpay({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amount,
      currency: order.currency,
      name: eventName,
      description: pending.quantity ? pending.quantity + ' New Year entry tickets' : 'New Year entry ticket',
      theme: {color: '#25332b'},
      handler: async response => {
        try {
          const result = await api('booking/verify', {...booking, ...response});
          setCheckout(result);
          notice(result.status === 'PAID' ? '' : 'Payment is processing. Use Check payment status before paying again.', 'wait');
        } catch (error) {
          notice(error.message + ' Use Check payment status before paying again.', 'error');
        } finally {
          button.disabled = !ready;
        }
      },
      modal: {ondismiss: () => {
        button.disabled = !ready;
        refresh().catch(error => notice(error.message, 'error'));
      }}
    });
    checkout.open();
  } catch (error) {
    notice(error.message, 'error');
    button.disabled = !ready;
  }
});

$('refresh').addEventListener('click', async () => {
  $('refresh').disabled = true;
  try {
    const result = await refresh();
    notice(result.status === 'PENDING' ? 'No captured payment yet.' : '', 'wait');
  } catch (error) {
    notice(error.message, 'error');
  } finally {
    $('refresh').disabled = false;
  }
});

$('reset').addEventListener('click', () => {
  try { localStorage.removeItem(storageKey); } catch {}
  location.reload();
});

(async () => {
  try {
    const config = await api('config');
    eventName = config.event.name;
    $('eventName').textContent = eventName === 'NEW YEAR PARTY 2027' ? 'New Year Party 2027' : eventName;
    $('eventDate').textContent = config.event.date;
    $('eventVenue').textContent = config.event.venue;
    $('eventAddress').textContent = config.event.address;
    $('eventAddress').hidden = !config.event.address;
    ticketPrice = config.price;
    $('price').textContent = currency(ticketPrice);
    for (let n=2; n<=config.maxTickets; n++) {
      $('ticketQuantity').add(new Option(n+' tickets',String(n)));
    }
    updateQuantity();
    paymentMode = config.paymentMode;
    manualMode = config.paymentMethod === 'manual';
    if (manualMode) storageKey += '-manual';
    else if (paymentMode === 'live') storageKey += '-live';
    $('checkoutMode').hidden = manualMode || paymentMode !== 'test';
    ready = config.checkoutReady;
    $('register').disabled = !ready;
    if (manualMode) {
      $('register').textContent = 'Submit for verification';
      $('initialReference').hidden = $('initialReference').disabled = !ready;
      if (config.paymentQrUrl) {
        $('paymentQr').src = config.paymentQrUrl;
        $('paymentQrLink').href = config.paymentQrUrl;
        $('paymentQrDownload').href = config.paymentQrUrl;
        $('paymentQrDownload').download = config.paymentQrName;
        $('manualPayment').hidden = false;
      }
    }
    if (!ready) notice(manualMode ? 'The organizer has not posted the payment QR yet.' : 'Checkout is being set up.', 'wait');
    try { booking = JSON.parse(localStorage.getItem(storageKey)); } catch {}
    if (booking) {
      try { await refresh(); } catch (error) {
        if (error.status !== 404) throw error;
        try { localStorage.removeItem(storageKey); } catch {}
        booking = undefined;
      }
    }
    if (config.firebaseConfig || config.googleClientId) signInConfig = config;
    if (!booking && signInConfig) await initGoogle(signInConfig);
  } catch (error) {
    notice(error.message, 'error');
  }
})();
