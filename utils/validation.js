'use strict';

const MAX_MESSAGE_LENGTH = 4096;
const WHATSAPP_PREFIX = 'whatsapp:+';

/**
 * Validates and returns cleaned phone number.
 * @param {string} phone
 * @returns {string}
 * @throws {Error} if invalid
 */
function validatePhoneNumber(phone) {
  if (typeof phone !== 'string') throw new Error('Phone number must be a string');
  const cleaned = phone.trim();
  if (!cleaned.startsWith(WHATSAPP_PREFIX)) {
    throw new Error(`Phone number must start with "${WHATSAPP_PREFIX}"`);
  }
  const digits = cleaned.slice(WHATSAPP_PREFIX.length);
  if (!/^\d{7,15}$/.test(digits)) {
    throw new Error('Phone number digits portion must be 7-15 digits');
  }
  return cleaned;
}

/**
 * Sanitizes a user message: trims whitespace, enforces max length.
 * @param {string} text
 * @returns {string}
 */
function sanitizeMessage(text) {
  if (typeof text !== 'string') return '';
  return text.trim().slice(0, MAX_MESSAGE_LENGTH);
}

/**
 * Checks that required Twilio webhook fields are present on req.body.
 * @param {object} req - Express request object
 * @returns {boolean}
 */
function isValidWebhookRequest(req) {
  if (!req || !req.body) return false;
  const { Body, From } = req.body;
  return typeof From === 'string' && From.length > 0 && typeof Body === 'string';
}

module.exports = { validatePhoneNumber, sanitizeMessage, isValidWebhookRequest };
