'use strict';
// Intercept only calls to Razorpay in the test server.
const fetchActual = global.fetch;
let sequence = 0;
const orders = new Map();
global.fetch = async (url, options) => {
  if (!String(url).startsWith('https://api.razorpay.com/v1/')) return fetchActual(url, options);
  const route = new URL(url).pathname.replace('/v1/', '');
  if (route === 'orders') {
    const order = {...JSON.parse(options.body), id: 'order_' + ++sequence};
    orders.set(order.id, order);
    return Response.json(order);
  }
  if (route.endsWith('/payments')) {
    return Response.json({items: []});
  }
  const [, id] = route.split('/');
  const [, number, state] = /^pay_(\d+)([A-Z]+)$/.exec(id) || [];
  const order = orders.get('order_' + number);
  if (!order) return new Response(null, {status: 404});
  return Response.json({
    id, order_id: order.id, amount: state === 'WRONG' ? 100 : order.amount,
    currency: order.currency, status: state === 'WAIT' ? 'authorized' : 'captured'
  });
};
