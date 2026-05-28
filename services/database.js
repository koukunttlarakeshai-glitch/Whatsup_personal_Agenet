'use strict';

require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const { logger } = require('../utils/logger');

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_KEY
);

const TABLE = 'conversation_history';

/**
 * Saves a single message to the conversation history.
 * Triggers async cleanup to keep history bounded at 50 messages per user.
 * @param {string} phoneNumber
 * @param {'user'|'assistant'} role
 * @param {string} message
 */
async function saveMessage(phoneNumber, role, message) {
  const { error } = await supabase
    .from(TABLE)
    .insert({ phone_number: phoneNumber, role, message });

  if (error) {
    logger.error('Failed to save message to database', { error: error.message });
    throw new Error(`Database insert failed: ${error.message}`);
  }

  // Fire-and-forget cleanup — never blocks the response
  cleanupOldMessages(phoneNumber, 50).catch((err) =>
    logger.warn('Old message cleanup failed (non-critical)', { error: err.message })
  );
}

/**
 * Retrieves the last N messages for a phone number in chronological order.
 * @param {string} phoneNumber
 * @param {number} limit
 * @returns {Promise<Array<{role: string, message: string, created_at: string}>>}
 */
async function getHistory(phoneNumber, limit = 10) {
  const { data, error } = await supabase
    .from(TABLE)
    .select('role, message, created_at')
    .eq('phone_number', phoneNumber)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    logger.error('Failed to retrieve history from database', { error: error.message });
    throw new Error(`Database select failed: ${error.message}`);
  }

  // Reverse to restore chronological order (oldest first) for Claude
  return (data || []).reverse();
}

/**
 * Deletes messages beyond keepLast for a given phone number.
 * @param {string} phoneNumber
 * @param {number} keepLast
 */
async function cleanupOldMessages(phoneNumber, keepLast = 50) {
  const { data, error } = await supabase
    .from(TABLE)
    .select('id')
    .eq('phone_number', phoneNumber)
    .order('created_at', { ascending: false });

  if (error || !data || data.length <= keepLast) return;

  const idsToDelete = data.slice(keepLast).map((row) => row.id);

  const { error: deleteError } = await supabase
    .from(TABLE)
    .delete()
    .in('id', idsToDelete);

  if (deleteError) {
    logger.warn('Failed to delete old messages', { error: deleteError.message });
  } else {
    logger.debug(`Cleaned up ${idsToDelete.length} old messages for user`);
  }
}

/**
 * Deletes all conversation history for a phone number (used on "Hello Ricky" reset).
 * @param {string} phoneNumber
 */
async function deleteHistory(phoneNumber) {
  const { error } = await supabase
    .from(TABLE)
    .delete()
    .eq('phone_number', phoneNumber);

  if (error) {
    logger.error('Failed to delete conversation history', { error: error.message });
    throw new Error(`Database delete failed: ${error.message}`);
  }

  logger.info('Conversation history cleared for user');
}

const GMAIL_TABLE = 'gmail_accounts';

async function saveGmailTokens(phoneNumber, email, accessToken, refreshToken, expiry, historyId) {
  const { error } = await supabase
    .from(GMAIL_TABLE)
    .upsert({
      phone_number: phoneNumber,
      email,
      access_token: accessToken,
      refresh_token: refreshToken,
      token_expiry: expiry,
      history_id: historyId || null,
    }, { onConflict: 'phone_number' });

  if (error) {
    logger.error('Failed to save Gmail tokens', { error: error.message });
    throw new Error(`Gmail token save failed: ${error.message}`);
  }
}

async function getGmailTokens(phoneNumber) {
  const { data, error } = await supabase
    .from(GMAIL_TABLE)
    .select('email, access_token, refresh_token, token_expiry, history_id')
    .eq('phone_number', phoneNumber)
    .single();

  if (error) return null;
  return data;
}

async function updateHistoryId(phoneNumber, historyId) {
  const { error } = await supabase
    .from(GMAIL_TABLE)
    .update({ history_id: historyId })
    .eq('phone_number', phoneNumber);

  if (error) {
    logger.warn('Failed to update Gmail history ID', { error: error.message });
  }
}

module.exports = {
  saveMessage, getHistory, cleanupOldMessages, deleteHistory,
  saveGmailTokens, getGmailTokens, updateHistoryId,
};
