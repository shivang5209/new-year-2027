'use strict';
const $ = id => document.getElementById(id);
const storageKey = 'newyear-razorpay-booking';
let booking;
let eventName;
let ready = false;
let googleCredential;

function initGoogle(clientId) {
  const loader = document.createElement('script');
  loader.src = 'https://accounts.google.com/gsi/client';
  loader.onload = () => {
    const google = window.google?.accounts?.id;
    if (!google) return;
    google.initialize({
      client_id: clientId,
      callback: async ({credential}) => {
        try {
          const profile = await api('google/profile', {credential});
          const form = $('bookingForm');
          googleCredential = credential;
          if (!form.elements.name.value && profile.name) form.elements.name.value = profile.name;
          form.elements.email.value = profile.email;
          form.elements.email.readOnly = true;
          $('googleAccount').textContent = 'Signed in as ' + profile.email;
          $('googleAccount').hidden = false;
          $('googleReset').hidden = false;
          $('googleButton').hidden = true;
          notice('');
        } catch (error) {
          notice(error.message, 'error');
        }
      }
    });
    $('googleSignUp').hidden = false;
    google.renderButton($('googleButton'), {
      theme: 'outline', size: 'large', text: 'signup_with',
      width: Math.min(320, $('googleSignUp').clientWidth)
    });
  };
  document.head.append(loader);
}

$('googleReset').addEventListener('click', () => {
  googleCredential = undefined;
  const email = $('bookingForm').elements.email;
  email.readOnly = false;
  email.value = '';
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
  if (!response.ok) throw new Error(result.error);
  return result;
}

function showBooking(result) {
  $('bookingForm').hidden = true;
  $('bookingStatus').hidden = false;
  $('bookingId').textContent = result.id;
  const paid = result.status === 'PAID';
  const pending = result.status === 'PENDING';
  $('bookingTitle').textContent = paid ? 'Your ticket is confirmed' : pending ? 'Complete your booking' : 'Booking status';
  $('pay').hidden = !pending;
  $('pay').disabled = !ready;
  $('refresh').hidden = !pending && (!paid || result.emailState === 'SENT');
  $('reset').hidden = result.status !== 'CANCELLED';
  const messages = {
    PENDING: 'Pay for one ticket through Razorpay test checkout.',
    PAID: result.emailState === 'SENT' ? 'Your entry QR ticket was sent to your registered email.' :
      'Your entry ticket is confirmed. Contact the organizer if the ticket email hasn’t arrived.',
    REVIEW: 'Contact the organizer about this booking.',
    CANCELLED: 'This booking was cancelled.'
  };
  $('paymentMessage').textContent = messages[result.status];
}

async function refresh() {
  const result = await api('booking/status', booking);
  showBooking(result);
  return result;
}

$('bookingForm').addEventListener('submit', async event => {
  event.preventDefault();
  $('register').disabled = true;
  const data = Object.fromEntries(new FormData(event.currentTarget));
  try {
    const result = await api('bookings', {...data, consent: data.consent === 'on', googleCredential});
    booking = {id: result.id, secret: result.secret};
    try {
      localStorage.setItem(storageKey, JSON.stringify(booking));
    } catch {
      notice('Keep this tab open to return to your booking.', 'wait');
    }
    showBooking(result);
  } catch (error) {
    notice(error.message, 'error');
  } finally {
    $('register').disabled = !ready;
  }
});

$('pay').addEventListener('click', async () => {
  const button = $('pay');
  button.disabled = true;
  notice('');
  try {
    if (!window.Razorpay) throw new Error('Checkout could not load. Refresh this page and try again.');
    if ((await refresh()).status !== 'PENDING') return;
    button.disabled = true;
    const order = await api('booking/order', booking);
    const checkout = new window.Razorpay({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amount,
      currency: order.currency,
      name: eventName,
      description: 'New Year entry ticket',
      theme: {color: '#25332b'},
      handler: async response => {
        try {
          const result = await api('booking/verify', {...booking, ...response});
          showBooking(result);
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
    $('price').textContent = '₹' + config.price;
    ready = config.checkoutReady;
    $('register').disabled = !ready;
    if (!ready) notice('Test checkout is being set up.', 'wait');
    try { booking = JSON.parse(localStorage.getItem(storageKey)); } catch {}
    if (booking) await refresh();
    else if (config.googleClientId) initGoogle(config.googleClientId);
  } catch (error) {
    notice(error.message, 'error');
  }
})();
