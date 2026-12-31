# New Year Party 2027 app requirements

## Purpose

Guests register for the New Year party, pay for one ticket, and receive a QR entry pass by email. Organizers use the pass to verify the guest and record one admission. The first release runs on AWS EC2 and uses Razorpay Test Mode.

## Event and pricing

| Item | Requirement |
| --- | --- |
| Event | New Year Party 2027 |
| Date | 31 December 2026 |
| Venue | Organizer-configured venue and address |
| Ticket | One entry ticket with food included |
| Price | ₹300 per person, charged in INR |
| Booking limit | One active booking per normalized mobile number |

The site shows one price. Guests can choose vegetarian or non-vegetarian food at the same price. The server sets the order amount to 30,000 paise.

## Guest experience

1. The registration page shows the event name, date, venue, ticket price, and a clear indication that checkout is in test mode.
2. The guest provides their full name, email address, mobile number, gender preference, and food choice. The form includes “Prefer not to say” and asks for consent to use these details for booking and admission.
3. The server validates the form and normalizes the phone number. Equivalent formats such as a ten-digit Indian mobile number and the same number with +91 count as the same number. Duplicate submissions cannot create a second active booking.
4. The guest continues to Razorpay Checkout. The site shows the booking ID and allows the guest to check payment status. Closing checkout or returning to the page must allow the guest to resume the same booking from the original browser.
5. Once the server verifies a captured payment, the site confirms the booking and reports the email status. At the event, the guest opens the QR ticket from their email or presents a saved copy.

Design the registration page for phones first. Use a compact event header, a single-column form with full-width actions, readable text, and touch targets at least 48 px high for checkout and food selection. The page must fit a 320 px viewport without horizontal scrolling. Use wider layouts for laptops and large screens, with event details beside the form and a capped content width. Keep field labels, keyboard navigation, and payment feedback accessible at every size. Prioritize QR scanning on mobile and booking management on laptops.

## Razorpay payment

- New bookings use Razorpay Checkout. Guests do not enter a UPI transaction reference or wait for manual approval.
- The backend creates and stores one Razorpay order per booking. A retry reuses the stored order. The browser receives the public test key ID, order ID, amount, and currency.
- For a checkout callback, the server validates the Razorpay signature using its stored order ID. The server then checks that the payment belongs to that order, is captured, and matches ₹300 INR before issuing a ticket.
- The HTTPS deployment supports a signed Razorpay test webhook for captured payments. The server verifies the signature against the raw request body. The webhook recovers a capture even if a guest closed their browser. A guest can also check the booking status to recover a missed callback.
- Failed, abandoned, and authorized-but-uncaptured payments leave bookings pending. Duplicate callbacks, webhook retries, and repeated status checks must preserve one confirmed booking and one entry QR.
- The first release accepts Razorpay test credentials only. Test checkouts must be clearly labeled, and the test deployment must use its own data. Live payment activation requires separate approval and testing.

## QR ticket and email

- The app generates one unique, unpredictable entry token after payment is verified. The QR encodes that token. The token contains no guest contact details.
- The app sends the QR to the email address supplied at registration via SMTP. Gmail recipients can open the ticket in Gmail and save the attached image. The app requires no access to the guest’s Gmail account.
- The email includes the event name, date, venue, booking ID, meal choice, and QR. It tells guests to bring the QR and their registered details to the entrance.
- If delivery fails, the booking stays confirmed. The organizer can retry email or download the existing QR and share it privately with the registered guest. Email retries reuse the same QR. The organizer view distinguishes email accepted by SMTP from email pending, failed, or unconfigured.

## Organizer and entrance

- Organizer access requires an authenticated account. The dashboard shows booking status, contact details, food choice, payment reference or payment ID, email status, and admission status.
- The organizer can search records, filter by booking status, view counts, export bookings as CSV, retry ticket email, and download a guest’s existing QR ticket.
- Entrance staff can scan a QR with the organizer camera tool or enter the token manually. The app shows the booking details so staff can confirm the guest’s identity before admitting them.
- Looking up a ticket does not consume it. Confirming entry records admission atomically. Duplicate scans, concurrent attempts, and replays must allow one admission total.
- Invalid, unpaid, cancelled, and already-used tickets must show a clear result. Cancelled bookings free the mobile number. Bookings with a Razorpay order require payment reconciliation before cancellation, since an outstanding order could still be paid.
- Existing manual UPI records may still be visible to organizers if the app is deployed over an older database. They must remain distinguishable from new Razorpay bookings.

## Hosting and data

- Run Node.js 24 or newer as a single service on the existing AWS EC2 instance, behind an HTTPS reverse proxy. The Node process binds to localhost. Configure the service to restart after failures and reboots.
- Store SQLite data on persistent storage outside the source checkout. Back it up before replacing code or migrating a deployment. Preserve booking IDs, payment IDs, ticket tokens, and admission records across restarts and updates.
- Use the GitHub fork as the source of versioned changes. Keep the deployment configuration and database independent of the code checkout so the app can be updated without overwriting either.
- Keep the Razorpay key secret, webhook secret, SMTP credentials, and organizer password in server-side configuration. Exclude secrets, private keys, databases, and booking exports from GitHub. If the Razorpay account has IP allowlisting enabled, configure the actual public outbound IP of EC2.
- Protect organizer routes and guest booking lookups. A booking ID alone must not grant access to booking status. Keep booking secrets, payment credentials, and raw ticket tokens out of public responses and logs.

## Acceptance checks

| Scenario | Expected result |
| --- | --- |
| Open the site on a phone and desktop | Event details, ₹300 price, checkout test status, and form are readable and usable. |
| Register the same number in two formats or submit concurrently | Only one active booking is created. |
| Close checkout or fail a test payment | No ticket is issued. The original booking can resume without a new order. |
| Submit an invalid signature or payment from another order | The booking stays unpaid and no QR is issued. |
| Capture the correct ₹300 INR test payment | The booking is confirmed, one QR is generated, and email is attempted. |
| Close the browser after a successful checkout | The signed webhook can confirm the booking and trigger email. |
| Repeat the payment callback or webhook | The original ticket remains valid and no new QR is created. |
| Deliver to a controlled Gmail address | The guest receives an email and can open or save the QR. |
| Simulate an SMTP failure and retry | The guest stays confirmed. The organizer retries the same ticket. |
| Preview then admit a valid ticket | Preview leaves it unused. Only the first admission succeeds. |
| Restart the service or update the deployed code | Existing booking, ticket, and admission records remain available. |

## Release status and pending decisions

Local tests passed for payment verification, duplicate callbacks, email behavior, and one-time QR admission with simulated services. The EC2 deployment, Razorpay test credentials and webhook, and delivery to a real inbox still need end-to-end verification. The organizer needs to confirm the final venue and sender address. Live payments, self-service refunds, and SMS delivery are outside the test release.

## Google sign-up and registration export

- Guests can choose Google sign-up or fill in the registration form manually. When Google sign-up is used, verify the Google credential server-side and use its email for the ticket. Guests still provide the mobile number used for the duplicate booking check.
- Save bookings in SQLite at registration and update the same record as payment status changes. The organizer can download a CSV only after signing in.
- Optionally mirror the booking ID, name, email, meal, status, and registration time to a dedicated private Google Sheet. Refresh automatically without adding duplicate rows or blocking bookings if Google Sheets is unavailable.
- Restrict Sheet access to approved organizers. Organizers can download the Sheet as Excel. Publish no guest details, Sheet credentials, or entry tokens.
- Before enabling these integrations on AWS, confirm Google sign-up works for the deployed HTTPS origin and private Sheet sync updates an existing row from pending to paid.

## Individual admin access

- Provide /admin as the organizer sign-in page. Each admin signs in with an approved Gmail account and enters a unique private access key. Guest Google sign-up does not grant admin permissions.
- Store the allowlist and key hashes outside the repository. Verify the Google credential and the key on the server before issuing an admin session. Support revoking individual access by removing the account and restarting the app.
- Authorized admins share access to the same bookings, exports, and admission records. Show the current signed-in identity and recent successful or denied key checks for approved accounts. Never record an access key or Google token.
- Guests can retrieve paid QR tickets from any device by signing in with the Google account matching the booking email. The server verifies that identity before showing the original QR. A browser with the original booking can also show the QR. Unpaid bookings and other accounts cannot retrieve it.

## Group ticket checkout

- One buyer can purchase one to eight tickets. The price stays ₹300 per person. Four tickets total ₹1,200 in a single Razorpay order.
- For a group, collect the buyer email and each guest's name, email, mobile number, gender preference, and meal choice. The buyer does not need to be a guest. Keep the one-active-booking-per-mobile rule for each guest, and reject the whole submission if any mobile number is a duplicate.
- Only after verifying the full captured order amount, confirm all guest tickets together. Email each guest a different QR and admit each guest separately. Replayed payment events must not send duplicate tickets.
- When signed in with the buyer's verified Google email, show all their group's paid tickets. A guest who signs in with their own verified Google email can see only their own tickets unless they are also the buyer.

## Manual payment QR

- Show the organizer-supplied payment QR unchanged and the total based on the selected ticket quantity. Keep payment and attendee entry QR codes distinct.
- Collect the guest details and the 12-digit reference after payment. Show that the booking is awaiting review. QR confirmation emails are sent only after an organizer verifies the transfer amount and reference in the receiving account and approves the booking.
- Treat manual QR payments as a separate booking dataset. Keep the registration and Google ticket lookup optional and preserve per-guest one-time admission. A static QR by itself does not produce a payment webhook.
