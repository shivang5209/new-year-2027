'use strict';

const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim() || '';
const firebaseSettings = {
  apiKey: process.env.FIREBASE_API_KEY?.trim(),
  authDomain: process.env.FIREBASE_AUTH_DOMAIN?.trim(),
  projectId: process.env.FIREBASE_PROJECT_ID?.trim(),
  appId: process.env.FIREBASE_APP_ID?.trim()
};
const firebaseConfig = Object.values(firebaseSettings).every(Boolean) ? firebaseSettings : null;
const spreadsheetId = process.env.GOOGLE_SHEETS_ID?.trim() || '';
const sheetName = process.env.GOOGLE_SHEETS_TAB?.trim() || 'Registrations';
const sheetsReady = Boolean(spreadsheetId && process.env.GOOGLE_APPLICATION_CREDENTIALS);
let identityClient;
let firebaseAuth;

async function googleProfile(credential) {
  if ((!firebaseConfig && !googleClientId) || typeof credential !== 'string' || credential.length > 12000) {
    return null;
  }
  try {
    if (firebaseConfig) {
      if (!firebaseAuth) {
        const {initializeApp} = require('firebase-admin/app');
        const {getAuth} = require('firebase-admin/auth');
        firebaseAuth = getAuth(initializeApp({projectId: firebaseConfig.projectId}, 'party-auth'));
      }
      const profile = await firebaseAuth.verifyIdToken(credential);
      if (profile.firebase?.sign_in_provider !== 'google.com' || !profile.email_verified || !profile.email) return null;
      return {name: profile.name || '', email: profile.email};
    }
    const {OAuth2Client} = require('google-auth-library');
    identityClient ??= new OAuth2Client(googleClientId);
    const ticket = await identityClient.verifyIdToken({idToken: credential, audience: googleClientId});
    const profile = ticket.getPayload();
    if (!profile?.sub || !profile.email_verified || !profile.email) return null;
    return {name: profile.name || '', email: profile.email};
  } catch {
    return null;
  }
}

function startSheetSync(readRegistrations) {
  if (!sheetsReady) return;
  const {GoogleAuth} = require('google-auth-library');
  const auth = new GoogleAuth({scopes: ['https://www.googleapis.com/auth/spreadsheets']});
  const endpoint = 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(spreadsheetId);
  const range = "'" + sheetName.replaceAll("'", "''") + "'!A1:F";
  let previousSnapshot;
  let syncing = false;

  async function sync() {
    if (syncing) return;
    syncing = true;
    try {
      const values = [['Booking ID', 'Name', 'Email', 'Meal', 'Booking status', 'Registered (UTC)']];
      for (const row of readRegistrations()) {
        values.push([row.id, row.name, row.email, row.food, row.status, row.created_at]);
      }
      const snapshot = JSON.stringify(values);
      if (snapshot === previousSnapshot) return;
      const client = await auth.getClient();
      const {data} = await client.request({
        url: endpoint,
        params: {fields: 'sheets(properties(sheetId,title,gridProperties(rowCount)))'},
        timeout: 8000
      });
      const properties = data.sheets?.find(sheet => sheet.properties.title === sheetName)?.properties;
      if (!properties) throw new Error('Registrations tab not found');
      const rowCount = properties.gridProperties.rowCount;
      if (rowCount < values.length) {
        await client.request({
          url: endpoint + ':batchUpdate',
          method: 'POST',
          data: {requests: [{appendDimension: {
            sheetId: properties.sheetId, dimension: 'ROWS', length: values.length - rowCount
          }}]},
          timeout: 8000
        });
      }
      await client.request({
        url: endpoint + '/values/' + encodeURIComponent(range),
        method: 'PUT',
        params: {valueInputOption: 'RAW'},
        data: {values},
        timeout: 8000
      });
      previousSnapshot = snapshot;
    } catch (error) {
      console.error('Registration sheet sync failed:', error.response?.status || error.code || error.name);
    } finally {
      syncing = false;
    }
  }

  void sync();
  setInterval(sync, 60000).unref();
}

module.exports = {googleClientId, firebaseConfig, googleProfile, startSheetSync};
