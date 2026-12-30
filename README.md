# New Year Party 2027

The site sells one ₹300 ticket per booking through Razorpay Test Mode. A captured payment issues a single-use entry QR and triggers the ticket email. The organizer page handles attendee records, email retries and admission.

## Run the test site

1. Use Node.js 24 or newer and run `npm install`.
2. Copy `.env.example` to `.env`. Set the event details, Razorpay test key ID and secret from the same key pair, and an organizer password of at least 16 characters. Configure SMTP to send test tickets to addresses you control.
3. Run `npm start`. Open http://localhost:3000 for registration and http://localhost:3000/organizer for organizer access.
4. Run `npm test` for local tests with simulated payments and email.

## AWS EC2

Run the app as a single service on EC2, with a persistent SQLite database outside the checkout directory and an HTTPS reverse proxy forwarding to `127.0.0.1:3000`. Keep `.env` and the database out of GitHub. Back up the database before deploying over an existing installation. Keep test data separate from any live event database.

In Razorpay Test Mode, set up the `payment.captured` webhook at `https://YOUR_HOST/api/razorpay/webhook` and configure the same webhook secret in `RAZORPAY_WEBHOOK_SECRET`. The webhook recovers captures even when guests close their browsers. Test successful, failed and closed checkout flows, ticket email delivery and one-time admission on the deployed instance. This revision accepts Razorpay test keys only.
