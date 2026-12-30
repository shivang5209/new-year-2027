# New Year Party Ticketing — v3

Complete mobile-friendly event registration, ₹300 direct UPI payment, Veg/Non-Veg food selection, organizer review, QR ticket email and one-time entry control. Runs on Node.js 24+ with SQLite. 

## Run locally

1. Install Node.js 24 or newer.
2. Run `npm install`.
3. Copy `.env.example` to `.env`. Enter your actual recipient UPI_ID, event details and a strong unique organizer password (at least 16 characters). Configure SMTP to send QR ticket emails. Keep these values private. Generate a password locally with `node -e "console.log(require('crypto').randomBytes(18).toString('base64url'))"`.
4. Run `npm start`.
5. Visit http://localhost:3000 for registration and http://localhost:3000/organizer for organizer access.

## Test

Run `npm test`. Tests use a temporary SQLite database. Email and QR adapters are simulated in the email test. Verify the real email, payment and scanning flow before accepting public bookings.

## Payment and admission

Payment requests are ₹300. Customers submit a UPI reference; the organizer must verify the actual credit, amount, reference and payer in their bank or UPI app before approval. Only then does the app generate a unique ticket and attempt email delivery. The entry checker verifies the registered phone/name and atomically marks admission. Duplicate phone bookings and duplicate verified references are blocked. QR backup and retries use the same ticket. Phone/email ownership is not OTP-verified; QR tickets may be forwarded so identity confirmation is necessary. Real payments, email delivery and app launch depend on external services. 

## Deployment and private data

The app binds to localhost (127.0.0.1); both the server and tunnel must run for temporary public access. A GitHub repository stores source code; publishing to GitHub does not host the Node server. Use private repository visibility. Customer data and organizer credentials do not belong in GitHub. SQLite data, exported CSV, .env, backup folders and tokens are ignored. Migrate or back up the database separately and securely. The example configuration has no real payment recipient or login credentials. 

See README-UPGRADE.md for detailed guest and organizer instructions. The included upgrade installer is for existing Mac installations, not required for a fresh checkout; after using it, set UPI_ID in .env before starting.
