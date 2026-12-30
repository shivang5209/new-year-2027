# New Year Party 2027 — ₹300 ticketing upgrade (v3)

## Install on your Mac
1. Stop your current Node server with Control+C in its Terminal, but leave ngrok running. Keep your Mac awake. Do not run this upgrade while the database is in use.
2. Download and extract the ZIP in Downloads. It contains the folder `new-year-party-upgrade`.
3. In a fresh Terminal run:
   ```bash
   bash ~/Downloads/new-year-party-upgrade/install-upgrade.sh
   ```
   The script upgrades `~/Downloads/new-year-party-ticketing`, backs up your old source, database files and environment, and creates a strong random organizer password if your current one is missing, weak or a placeholder. Your old sources and original database are preserved; the new application uses its own table within party.sqlite. Legacy registrations are not automatically imported. Keep the printed password private. No npm reinstall is necessary if qrcode and nodemailer are already installed. Node 24+ is required.
4. Set your actual recipient UPI_ID in .env (no placeholder), then start the updated app:
   ```bash
   cd ~/Downloads/new-year-party-ticketing
   npm start
   ```
5. Open http://localhost:3000 and http://localhost:3000/organizer . Refresh the public ngrok URL on your phone to see the new design. Your ngrok agent still needs to be running.
6. Revoke any exposed ngrok authtoken and configure a newly generated token privately before sharing the public URL.

## Set up email first
Use an event email account, preferably a separate account from personal email. For Gmail, turn on 2-Step Verification in your Google account, then visit https://myaccount.google.com/apppasswords to create an app password if your account supports it. Keep it private. In Terminal run:
```bash
cd ~/Downloads/new-year-party-ticketing
nano .env
```
Find and replace the SMTP lines (use your actual address instead of the example):
```env
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=your-address@gmail.com
SMTP_PASS=your-google-app-password
EMAIL_FROM=New Year Party <your-address@gmail.com>
```
Use the generated app password without spaces. Save Control+O, Enter, Control+X. Restart the Node server with Control+C then `npm start`. In organizer dashboard use Test email connection. It verifies SMTP login; run a small controlled end-to-end test to confirm receiving the QR email. SMTP provider availability and actual inbox delivery are not guaranteed. Do not send app passwords or API tokens in chat. If Gmail app passwords are unavailable, use SMTP credentials provided by your authorized email provider instead.

## Guest workflow
- Fill in name, email, country-coded phone number, gender and Veg/Non-Veg choice, and consent to storage. One active booking per normalized phone number.
- Registration is saved before payment. Unique booking ID. ₹300 direct UPI (recipient: UPI_ID set privately in .env). The payment screen provides Android app links, Google Pay iOS best-effort, generic UPI, QR code and manual UPI ID fallback. Not every app/browser supports direct launch. On iPhone Paytm and PhonePe use app/QR/manual instructions. UPI is limited to eligible accounts, not all foreign payment cards. Always check recipient name in the UPI app and pay once.
- After paying, submit the 12-digit UPI reference/RRN/UTR. Booking is awaiting review, not automatically marked paid. The device stores a private booking-resume credential (not a QR ticket), so use the same browser.
- Only the organizer can approve a payment. Once approved, a unique random QR is created and emailed to the recorded address. A failed or unconfigured email can be retried; retries send the same QR. If you need a backup, the organizer can download the existing verified QR; never share it with anyone except the registered guest.
- At the door, organizer scans the QR, checks person/phone and taps Admit. Repeated scans are rejected atomically. No screenshot or payment link is treated as proof. This is not biometric verification: a QR can be copied; confirm attendee identity before admitting. The phone and email are stored but not OTP-verified.

## Organizer workflow
Go to /organizer on the public link or localhost. Sign in with credentials printed/preserved by the upgrade.
- Search/filter all current registrations, food preferences, phone, claimed/verified ref and email status; export CSV if needed.
- Inspect actual received credit in your own Paytm or bank transaction history. Verify the exact ₹300 amount, reference, recipient/credit and payer match. Never approve from a screenshot or customer assertion alone. Click Approve ₹300 and enter the same exact reference seen in your bank app.
- Once verified, a payment reference cannot be used to approve another booking; only one paid pass per phone number. Multiple people may claim a reference pending manual review, but only one can be verified. Review conflicting claims carefully. Return an invalid claim to pending, or cancel an unpaid booking only after confirming no payment was received.
- SMTP automatically attempts delivery after approval. Retry if failed or unconfigured; it does not mint a second ticket. If SMTP accepted the message, inbox delivery is not guaranteed. An email retry after a crash may deliver the same ticket twice, but there is still only one admission.
- Scan using organizer camera on HTTPS/localhost, upload QR image, or manually enter the QR token. The camera library is loaded from a pinned external CDN; manual token entry remains if it cannot load. Check registered name and phone before Admit.

## Privacy & operations
The original SQLite file remains on your Mac. Only the organizer's authenticated session can read customer records. The server exposes only specifically listed frontend assets; .env and database/backups are not publicly served. Keep the Mac and backups private, restrict organizer access, store the strong password securely, and remove personal data when no longer needed. Use a single running Node process with the database on durable storage. Ngrok is temporary; keep laptop online. For long-term public use, use a secured production host and audited payment gateway with automated receipt verification. This direct UPI mode requires manual verification. Do not advertise automatic money verification, credit card support, or guaranteed international UPI compatibility.

## Test
Core backend tests run without real payments or email using a temporary database:
```bash
node test-core.cjs
```
Core checks: normalized unique phone, food storage, private admin data, payment claim/approval, verified reference reused rejection, entry token uniqueness, email state, QR preview/atomic admission/repeat rejection. QR rendering uses the existing qrcode dependency; real UPI launch/transfer, SMTP delivery, camera and phone browser compatibility must be tested on the actual Mac and phone before public use.
