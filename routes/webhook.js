'use strict';

const express = require('express');
const router = express.Router();
const { logger, maskPhoneNumber } = require('../utils/logger');
const { validatePhoneNumber, sanitizeMessage, isValidWebhookRequest } = require('../utils/validation');
const { getHistory, saveMessage, deleteHistory } = require('../services/database');
const { processMessage } = require('../services/ai');
const { splitAndSend, validateSignature } = require('../services/twilio');
const { getAuthUrl } = require('../services/gmail');

// Empty TwiML response — we reply via REST API, not TwiML body.
// This pattern avoids Twilio's 5-second webhook timeout when Claude takes longer.
const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

/**
 * POST /whatsapp-webhook
 *
 * Flow:
 * 1. Validate Twilio signature (skipped in development)
 * 2. Validate & sanitize inputs
 * 3. Immediately respond 200 + empty TwiML to satisfy Twilio's 5s timeout
 * 4. Async: fetch history → call Claude → save both messages → send reply via REST
 */
router.post('/', async (req, res) => {
  // Validate Twilio signature in production to prevent spoofed requests
  if (process.env.NODE_ENV !== 'development') {
    const isValid = validateSignature(req);
    if (!isValid) {
      logger.warn('Rejected webhook — invalid Twilio signature');
      return res.status(403).send('Forbidden');
    }
  }

  // Check required fields are present
  if (!isValidWebhookRequest(req)) {
    logger.warn('Webhook missing required fields (From or Body)');
    res.set('Content-Type', 'text/xml');
    return res.status(200).send(EMPTY_TWIML);
  }

  const { Body: rawBody, From: rawFrom } = req.body;

  // Validate and sanitize
  let phoneNumber, userMessage;
  try {
    phoneNumber = validatePhoneNumber(rawFrom);
    userMessage = sanitizeMessage(rawBody);
  } catch (err) {
    logger.warn('Input validation failed', { error: err.message });
    res.set('Content-Type', 'text/xml');
    return res.status(200).send(EMPTY_TWIML);
  }

  // Respond immediately — Twilio requires a response within 5 seconds.
  // All heavy work (AI API, DB, Twilio REST) happens after this.
  res.set('Content-Type', 'text/xml');
  res.status(200).send(EMPTY_TWIML);

  // Process asynchronously after the HTTP response has been flushed
  setImmediate(async () => {
    logger.info(`Processing message from ${maskPhoneNumber(phoneNumber)}`);

    try {
      // "Hello Ricky" / "Hey Ricky" → clear history and greet fresh
      if (/^(hello|hey)\s+ricky\b/i.test(userMessage)) {
        await deleteHistory(phoneNumber);
        await splitAndSend(phoneNumber, "Hey! Rakesh 😊 — how can I help?");
        logger.info(`Conversation reset for ${maskPhoneNumber(phoneNumber)}`);
        return;
      }

      // "connect gmail" → send OAuth link
      if (/connect\s+gmail/i.test(userMessage)) {
        const url = getAuthUrl(phoneNumber);
        await splitAndSend(phoneNumber, `Tap the link below to connect your Gmail:\n\n${url}\n\nAfter authorizing, I'll confirm here on WhatsApp.`);
        logger.info(`Gmail OAuth link sent to ${maskPhoneNumber(phoneNumber)}`);
        return;
      }

      // Fetch last 10 messages for conversation context
      const history = await getHistory(phoneNumber, 10);

      // Call AI with Gmail tool support
      const claudeResponse = await processMessage(userMessage, history, phoneNumber);

      // Persist both sides of the exchange in parallel
      await Promise.all([
        saveMessage(phoneNumber, 'user', userMessage),
        saveMessage(phoneNumber, 'assistant', claudeResponse),
      ]);

      // Send reply via Twilio (splits if > 1500 chars)
      await splitAndSend(phoneNumber, claudeResponse);

      logger.info(`Completed message exchange for ${maskPhoneNumber(phoneNumber)}`);
    } catch (err) {
      logger.error('Error during message processing', {
        error: err.message,
        stack: err.stack,
      });

      // Best-effort error notification to user
      try {
        await splitAndSend(
          phoneNumber,
          "I'm having a technical issue right now. Please try again in a moment — sorry for the trouble!"
        );
      } catch (sendErr) {
        logger.error('Failed to send error notification to user', { error: sendErr.message });
      }
    }
  });
});

module.exports = router;
