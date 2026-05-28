'use strict';

require('dotenv').config();
const { google } = require('googleapis');
const { logger } = require('../utils/logger');
const { saveGmailTokens, getGmailTokens, updateHistoryId } = require('./database');

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.modify',
];

function createOAuthClient() {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
  );
}

function getAuthUrl(phoneNumber) {
  const oauth2Client = createOAuthClient();
  return oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    prompt: 'consent',
    state: encodeURIComponent(phoneNumber),
  });
}

async function exchangeCodeForTokens(code, phoneNumber) {
  const oauth2Client = createOAuthClient();
  const { tokens } = await oauth2Client.getToken(code);
  oauth2Client.setCredentials(tokens);

  const gmail = google.gmail({ version: 'v1', auth: oauth2Client });
  const profile = await gmail.users.getProfile({ userId: 'me' });
  const email = profile.data.emailAddress;

  await saveGmailTokens(
    phoneNumber,
    email,
    tokens.access_token,
    tokens.refresh_token,
    tokens.expiry_date ? new Date(tokens.expiry_date).toISOString() : null,
    null
  );

  logger.info('Gmail tokens saved', { email });
  return { oauth2Client, email };
}

async function getOAuthClient(phoneNumber) {
  const tokens = await getGmailTokens(phoneNumber);
  if (!tokens) return null;

  const oauth2Client = createOAuthClient();
  oauth2Client.setCredentials({
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
    expiry_date: tokens.token_expiry ? new Date(tokens.token_expiry).getTime() : null,
  });

  // Auto-save refreshed tokens
  oauth2Client.on('tokens', async (newTokens) => {
    await saveGmailTokens(
      phoneNumber,
      tokens.email,
      newTokens.access_token || tokens.access_token,
      newTokens.refresh_token || tokens.refresh_token,
      newTokens.expiry_date ? new Date(newTokens.expiry_date).toISOString() : tokens.token_expiry,
      tokens.history_id
    );
  });

  return oauth2Client;
}

function decodeEmailBody(payload) {
  let body = '';
  if (payload.parts) {
    for (const part of payload.parts) {
      if (part.mimeType === 'text/plain' && part.body?.data) {
        body += Buffer.from(part.body.data, 'base64').toString('utf-8');
      }
    }
  } else if (payload.body?.data) {
    body = Buffer.from(payload.body.data, 'base64').toString('utf-8');
  }
  return body.slice(0, 2000); // cap at 2000 chars for AI context
}

function parseHeaders(headers) {
  const get = (name) => headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || '';
  return {
    from: get('From'),
    to: get('To'),
    subject: get('Subject'),
    date: get('Date'),
    messageId: get('Message-ID'),
  };
}

async function readEmails(phoneNumber, query = 'is:unread', limit = 5) {
  const auth = await getOAuthClient(phoneNumber);
  if (!auth) throw new Error('Gmail not connected. Send "connect gmail" to link your account.');

  const gmail = google.gmail({ version: 'v1', auth });
  const list = await gmail.users.messages.list({ userId: 'me', q: query, maxResults: limit });
  const messages = list.data.messages || [];

  const emails = await Promise.all(
    messages.map(async (m) => {
      const msg = await gmail.users.messages.get({ userId: 'me', id: m.id, format: 'full' });
      const headers = parseHeaders(msg.data.payload.headers);
      const body = decodeEmailBody(msg.data.payload);
      return { id: m.id, threadId: msg.data.threadId, ...headers, body };
    })
  );

  return emails;
}

async function fetchEmailById(phoneNumber, messageId) {
  const auth = await getOAuthClient(phoneNumber);
  if (!auth) throw new Error('Gmail not connected.');

  const gmail = google.gmail({ version: 'v1', auth });
  const msg = await gmail.users.messages.get({ userId: 'me', id: messageId, format: 'full' });
  const headers = parseHeaders(msg.data.payload.headers);
  const body = decodeEmailBody(msg.data.payload);
  return { id: messageId, threadId: msg.data.threadId, ...headers, body };
}

async function sendEmail(phoneNumber, to, subject, body, threadId = null, replyToMessageId = null) {
  const auth = await getOAuthClient(phoneNumber);
  if (!auth) throw new Error('Gmail not connected.');

  const tokens = await getGmailTokens(phoneNumber);
  const from = tokens.email;

  let raw = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
  ];

  if (replyToMessageId) raw.push(`In-Reply-To: ${replyToMessageId}`, `References: ${replyToMessageId}`);
  raw.push('', body);

  const encoded = Buffer.from(raw.join('\r\n')).toString('base64url');
  const gmail = google.gmail({ version: 'v1', auth });

  const params = { userId: 'me', requestBody: { raw: encoded } };
  if (threadId) params.requestBody.threadId = threadId;

  await gmail.users.messages.send(params);
  logger.info('Email sent', { to, subject });
}

async function watchInbox(phoneNumber) {
  const auth = await getOAuthClient(phoneNumber);
  if (!auth) return;

  const gmail = google.gmail({ version: 'v1', auth });
  const res = await gmail.users.watch({
    userId: 'me',
    requestBody: {
      topicName: process.env.GOOGLE_PUBSUB_TOPIC,
      labelIds: ['INBOX'],
    },
  });

  const historyId = res.data.historyId;
  await updateHistoryId(phoneNumber, historyId);
  logger.info('Gmail watch registered', { historyId });
  return historyId;
}

async function getNewEmailsSinceHistory(phoneNumber, startHistoryId) {
  const auth = await getOAuthClient(phoneNumber);
  if (!auth) return [];

  const gmail = google.gmail({ version: 'v1', auth });
  try {
    const res = await gmail.users.history.list({
      userId: 'me',
      startHistoryId,
      historyTypes: ['messageAdded'],
      labelId: 'INBOX',
    });

    const history = res.data.history || [];
    const messageIds = [];
    for (const h of history) {
      for (const m of h.messagesAdded || []) {
        if (!messageIds.includes(m.message.id)) messageIds.push(m.message.id);
      }
    }

    const emails = await Promise.all(messageIds.map((id) => fetchEmailById(phoneNumber, id)));
    return emails;
  } catch (err) {
    logger.warn('Failed to fetch Gmail history', { error: err.message });
    return [];
  }
}

module.exports = {
  getAuthUrl,
  exchangeCodeForTokens,
  getOAuthClient,
  readEmails,
  fetchEmailById,
  sendEmail,
  watchInbox,
  getNewEmailsSinceHistory,
};
