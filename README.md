# New Year Party 2027

Guests can book one or more tickets at ₹300 per guest. The app supports manual UPI payments and Razorpay checkout, which defaults to Test Mode. After payment is confirmed, each guest receives a single-use entry QR by email. The organizer page handles attendee records, email retries and admission.

## Run the test site

1. Use Node.js 24 or newer and run `npm install`.
2. Copy `.env.example` to `.env`. Set the event details, Razorpay test key ID and secret from the same key pair, and an organizer password of at least 16 characters. Configure SMTP to send test tickets to addresses you control.
3. Run `npm start`. Open http://localhost:3000 for registration and http://localhost:3000/organizer for organizer access.
4. Run `npm test` for local tests with simulated payments and email.

## AWS EC2

Run the app as a single service on EC2, with a persistent SQLite database outside the checkout directory and an HTTPS reverse proxy forwarding to `127.0.0.1:3000`. Keep `.env` and the database out of GitHub. Back up the database before deploying over an existing installation. Keep test data separate from any live event database.

In Razorpay Test Mode, set up the `payment.captured` webhook at `https://YOUR_HOST/api/razorpay/webhook` and configure the same webhook secret in `RAZORPAY_WEBHOOK_SECRET`. The webhook recovers captures even when guests close their browsers. Test successful, failed and closed checkout flows, ticket email delivery and one-time admission on the deployed instance. Test credentials must match Test Mode.

## Optional Google sign-up

Create a Google OAuth Web client. Register the exact local origin used for testing (for example, http://localhost:3001) and the production HTTPS origin. Open the site using an origin registered with Google. Set GOOGLE_CLIENT_ID to the web client's ID in .env and restart the app. The site shows a Google sign-up button when configured. It verifies the credential on the server and uses the signed-in email for the ticket. Users still enter their mobile number and meal choice and confirm their booking. Manual registration remains available.

## Organizer records and private Google Sheet

SQLite is the primary database. Sign in at /organizer to search the bookings or download the CSV, which opens in Excel. No spreadsheet account is required to use this export.

To mirror registration details into a private Sheet:

1. In the organizer's Google account, create a private spreadsheet and add a dedicated tab named Registrations.
2. Enable the Google Sheets API in the Google Cloud project. Give the app's service account Editor access to this spreadsheet only. Keep general access Restricted and share it only with approved organizers.
3. Set GOOGLE_SHEETS_ID from the spreadsheet URL. Set GOOGLE_APPLICATION_CREDENTIALS to the absolute path of the service-account credential JSON kept outside the repository. Set GOOGLE_SHEETS_TAB only if using another dedicated tab.
4. Restart the app. It refreshes the report about once a minute and updates booking status in place. The dedicated tab is an export and should be left for the app to write. Download it from Google Sheets as an Excel workbook when needed.

The Sheet contains booking ID, name, email, meal, booking status, and registration time. It excludes phone numbers, credentials, payment secrets, and entry QR tokens. A Sheet sync failure does not block registration, payment, or QR delivery. Review the service logs and Google permissions if the report stops updating.

## Individual admin accounts

Open /admin for organizer sign-in. All authorized admins see the same SQLite booking data and can manage admission or export the guest list. The dashboard displays the signed-in identity. Recent admin sign-ins lists successful and denied key checks for approved Gmail accounts.

1. Configure GOOGLE_CLIENT_ID with the registered site origin.
2. Make a private JSON file outside the checkout, with one object per admin. Each object contains email and keyHash. Use the exact Gmail address the admin will sign in with.
3. Run the following command once per admin to generate an unpredictable key and its hash. Send the key privately to that admin. Save only keyHash alongside their email in the allowlist.

```powershell
node -e "const c=require('node:crypto'),key=c.randomBytes(32).toString('hex'); console.log(JSON.stringify({key,keyHash:c.createHash('sha256').update(key).digest('hex')},null,2))"
```

4. Set ADMIN_ACCOUNTS_FILE to the file's absolute path in .env. Restart the server. The individual admin setup takes precedence over the previous username and password.
5. To revoke access, remove that email from the file or replace its hash with a newly generated one, then restart. Existing admin sessions are invalidated by a restart. Keep the allowlist, keys, and credentials out of GitHub.

The allowlist is a JSON array. Each admin has a different key. All admins currently share the same dashboard permissions.

## Google sign-in with Firebase Authentication

1. Create a Firebase project and register a Web app. In Firebase Authentication, enable Google as a sign-in provider and choose a project support email. Add your exact local hostname and the site's production hostname in Authentication settings under Authorized domains.
2. Copy the Firebase web app's apiKey, authDomain, projectId, and appId to FIREBASE_API_KEY, FIREBASE_AUTH_DOMAIN, FIREBASE_PROJECT_ID, and FIREBASE_APP_ID in .env.
3. Run npm install from this checkout, then restart the server. The registration form uses Firebase Google sign-in when all four settings are present. Admins use the same sign-in and still need their individual access keys. Without Firebase settings, the previously documented direct Google sign-in remains available.
4. Verify Google sign-in in the local browser, then test it again on the deployed HTTPS hostname.

Firebase is used for identity verification. SQLite remains the booking database, and the server checks that the ID token came from this Firebase project, used the Google provider, and has a verified email.

## Live Razorpay checkout

After Razorpay approves the public site, configure the live key pair on the server and set RAZORPAY_MODE=live. The app enables checkout only if the key ID matches the selected mode. Configure a separate Live Mode payment.captured webhook and secret for recovery when guests close their browsers. The app uses party-live.sqlite beside the test database by default. If setting PARTY_LIVE_DB_PATH explicitly, use a separate persistent path. Keep the previous test database for testing and retain the same Firebase, SMTP and admin settings.

## Manual UPI payments

Set PAYMENT_METHOD=manual and PAYMENT_QR_PATH to the original PNG or JPG supplied by the organizer. Keep it outside the Git checkout in a location readable by the service. Manual bookings use a separate SQLite file named party-manual.sqlite beside the existing test database. Set PARTY_MANUAL_DB_PATH to override that location. Deploy the original QR image unchanged. The QR must allow a payer to enter the full checkout total if group purchases are enabled.

Guests choose a quantity, scan the payment QR, pay the listed total and submit their booking details with the 12-digit UPI reference. On the same phone, they can select **Download payment QR**, then open the saved image from the gallery or downloads picker in a UPI app that supports QR import. They can enter a corrected reference if the organizer returns the claim to pending. In /admin, first verify the actual incoming payment, reference and full amount in the receiving account. Approve the booking to issue and email a separate QR to each guest. The submitted reference alone does not verify a payment.

The browser does not load Razorpay in manual mode. Orders and Razorpay webhooks are disabled in that mode. A static UPI QR does not send a payment event to the app. If the receiving bank offers a webhook, an integration would need its documented event format and verification credentials.
