'use strict';

require('dotenv').config();
const twilio = require('twilio');
const { logger, maskPhoneNumber } = require('../utils/logger');

const client = twilio(
  process.env.TWILIO_ACCOUNT_SID,
  process.env.TWILIO_AUTH_TOKEN
);

const WHATSAPP_FROM = process.env.TWILIO_WHATSAPP_NUMBER;

// WhatsApp messages can be up to 4096 chars, but splitting at 1500 keeps
// messages comfortable to read and avoids edge cases near the limit
const MAX_CHUNK_LENGTH = 1500;

/**
 * Sends a single WhatsApp message via Twilio REST API.
 * @param {string} to - Recipient, e.g. "whatsapp:+12345678901"
 * @param {string} body - Message text
 * @returns {Promise<string>} Twilio message SID
 */
async function sendMessage(to, body) {
  const message = await client.messages.create({
    from: WHATSAPP_FROM,
    to,
    body,
  });
  logger.info(`Message sent to ${maskPhoneNumber(to)} — SID: ${message.sid}`);
  return message.sid;
}

/**
 * Splits a long response at word boundaries and sends each chunk sequentially.
 * Sequential sends preserve ordering — concurrent sends can arrive out of order.
 * @param {string} to - Recipient phone number
 * @param {string} longMessage - Full response text
 * @returns {Promise<string[]>} Array of message SIDs
 */
async function splitAndSend(to, longMessage) {
  if (longMessage.length <= MAX_CHUNK_LENGTH) {
    const sid = await sendMessage(to, longMessage);
    return [sid];
  }

  const chunks = [];
  let remaining = longMessage;

  while (remaining.length > MAX_CHUNK_LENGTH) {
    let splitAt = remaining.lastIndexOf(' ', MAX_CHUNK_LENGTH);
    if (splitAt === -1) splitAt = MAX_CHUNK_LENGTH; // no space — hard split
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining.length > 0) chunks.push(remaining);

  const sids = [];
  for (const chunk of chunks) {
    const sid = await sendMessage(to, chunk);
    sids.push(sid);
  }
  return sids;
}

/**
 * Validates the Twilio webhook signature to prevent spoofed requests.
 * Requires app.set('trust proxy', 1) in Express when behind ngrok/reverse proxy.
 * @param {object} req - Express request object
 * @returns {boolean}
 */
function validateSignature(req) {
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  // Use explicit WEBHOOK_URL env var to avoid URL reconstruction issues behind proxies
  const webhookUrl = process.env.WEBHOOK_URL ||
    `${req.protocol}://${req.get('host')}${req.originalUrl}`;

  const twilioSignature = req.headers['x-twilio-signature'] || '';

  return twilio.validateRequest(
    authToken,
    twilioSignature,
    webhookUrl,
    req.body || {}
  );
}

module.exports = { sendMessage, splitAndSend, validateSignature };
