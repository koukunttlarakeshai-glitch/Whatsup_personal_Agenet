'use strict';

const express = require('express');
const router = express.Router();
const { logger } = require('../utils/logger');
const { getNewEmailsSinceHistory, watchInbox } = require('../services/gmail');
const { getGmailTokens, updateHistoryId } = require('../services/database');
const { splitAndSend } = require('../services/twilio');
const { OpenAI } = require('openai');

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// POST /webhooks/gmail — receives Google Pub/Sub push notifications
router.post('/gmail', async (req, res) => {
  // Acknowledge immediately — Pub/Sub retries if we don't respond fast
  res.status(204).send();

  try {
    const message = req.body?.message;
    if (!message?.data) return;

    const decoded = JSON.parse(Buffer.from(message.data, 'base64').toString('utf-8'));
    const { emailAddress, historyId: newHistoryId } = decoded;

    if (!emailAddress || !newHistoryId) return;

    // Find which user owns this Gmail address
    // We look up by email in the gmail_accounts table
    const { createClient } = require('@supabase/supabase-js');
    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
    const { data: account } = await supabase
      .from('gmail_accounts')
      .select('phone_number, history_id')
      .eq('email', emailAddress)
      .single();

    if (!account) return;

    const { phone_number: phoneNumber, history_id: lastHistoryId } = account;
    if (!lastHistoryId) return;

    // Fetch emails added since last known historyId
    const newEmails = await getNewEmailsSinceHistory(phoneNumber, lastHistoryId);
    await updateHistoryId(phoneNumber, newHistoryId);

    if (!newEmails.length) return;

    for (const email of newEmails) {
      // Ask OpenAI to score importance and summarize
      const judgement = await openai.responses.create({
        model: 'gpt-4o-mini',
        instructions: `You are an email importance filter. Given an email, respond with JSON only:
{"score": <1-10>, "summary": "<2-3 sentence summary>", "action_needed": <true|false>}

Score 8-10: job offers, interviews, payments, invoices, urgent messages, emails from real people needing a reply
Score 4-7: newsletters from people user knows, order confirmations, informational emails
Score 1-3: newsletters, promotions, automated notifications, social media alerts, spam

Return ONLY the JSON, no other text.`,
        input: `From: ${email.from}\nSubject: ${email.subject}\nDate: ${email.date}\n\nBody:\n${email.body}`,
      });

      let score = 0;
      let summary = '';
      try {
        const parsed = JSON.parse(judgement.output_text);
        score = parsed.score || 0;
        summary = parsed.summary || '';
      } catch {
        logger.warn('Failed to parse importance judgement JSON');
        continue;
      }

      logger.info('Email importance scored', { from: email.from, subject: email.subject, score });

      if (score < 7) continue;

      const notification = `📧 New email from ${email.from}
Subject: ${email.subject}

${summary}

Reply? Just say: "reply to that email — [your message]"`;

      await splitAndSend(phoneNumber, notification);
    }

    // Re-register watch every ~24h (Gmail watch expires after 7 days)
    // Pub/Sub will call this frequently enough that occasional re-registration is fine
  } catch (err) {
    logger.error('Gmail webhook processing failed', { error: err.message, stack: err.stack });
  }
});

module.exports = router;
