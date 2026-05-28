'use strict';

const express = require('express');
const router = express.Router();
const { logger } = require('../utils/logger');
const { getAuthUrl, exchangeCodeForTokens, watchInbox } = require('../services/gmail');
const { splitAndSend } = require('../services/twilio');

// Redirects user to Google OAuth consent screen
// Called when user sends "connect gmail" — bot sends this URL via WhatsApp
router.get('/gmail', (req, res) => {
  const phoneNumber = req.query.phone;
  if (!phoneNumber) return res.status(400).send('Missing phone number');

  const url = getAuthUrl(phoneNumber);
  res.redirect(url);
});

// Google redirects here after user grants permission
router.get('/gmail/callback', async (req, res) => {
  const { code, state, error } = req.query;

  if (error) {
    logger.warn('Gmail OAuth denied by user', { error });
    return res.send('Gmail connection cancelled. You can try again from WhatsApp.');
  }

  if (!code || !state) return res.status(400).send('Invalid OAuth callback');

  let phoneNumber;
  try {
    phoneNumber = decodeURIComponent(state);
    const { email } = await exchangeCodeForTokens(code, phoneNumber);
    await watchInbox(phoneNumber);

    // Notify the user on WhatsApp
    await splitAndSend(
      phoneNumber,
      `Gmail connected ✅\n\nAccount: ${email}\n\nI'll notify you when important emails arrive. You can also ask me to check, search, or reply to emails anytime.`
    );

    res.send('✅ Gmail connected! You can close this tab and return to WhatsApp.');
    logger.info('Gmail OAuth complete', { phoneNumber, email });
  } catch (err) {
    logger.error('Gmail OAuth callback failed', { error: err.message });
    if (phoneNumber) {
      await splitAndSend(phoneNumber, "Gmail connection failed. Please try again by sending 'connect gmail'.").catch(() => {});
    }
    res.status(500).send('Connection failed. Please try again from WhatsApp.');
  }
});

module.exports = router;
