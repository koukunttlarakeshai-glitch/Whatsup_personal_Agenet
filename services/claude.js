'use strict';

require('dotenv').config();
const { logger } = require('../utils/logger');

// Handle both ESM default export and CJS export shapes across SDK versions
const AnthropicModule = require('@anthropic-ai/sdk');
const Anthropic = AnthropicModule.default || AnthropicModule;

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});

const MODEL = 'claude-sonnet-4-6';
const MAX_TOKENS = 1024;

const SYSTEM_PROMPT = `You are a personal AI assistant accessible via WhatsApp. You help users with:
- Job searching and career advice (using Indeed and Dice job boards)
- Resume writing, optimization, and tailoring to specific job descriptions
- Professional email drafting and inbox management (Gmail)
- Document organization and file management (Google Drive)
- Workflow automation and productivity (Zapier)
- General productivity, scheduling, and task management

Communication style:
- Be conversational, warm, and concise — WhatsApp messages are read on a phone screen
- Ask clarifying questions when user intent is unclear before taking action
- Break long responses into short paragraphs with blank lines between them
- Use plain text; avoid heavy markdown (no # headers, minimal bullet points)
- Reference previous messages in the conversation when relevant

You have access to tools including Gmail, Google Drive, Dice Jobs, Indeed Jobs, and Zapier automations. When a user asks you to take an action involving these services, let them know you can help and ask for any details you need.`;

// Phase 2: MCP server configuration
// Uncomment and fill in real URLs when enabling tool execution
/*
const MCP_SERVERS = [
  {
    type: 'url',
    url: 'https://mcp.zapier.com/api/mcp/s/YOUR_ZAPIER_MCP_TOKEN/mcp',
    name: 'zapier',
  },
  {
    type: 'url',
    url: 'https://mcp.dice.com/mcp',
    name: 'dice',
  },
  {
    type: 'url',
    url: 'https://mcp.indeed.com/mcp',
    name: 'indeed',
  },
];
*/

/**
 * Processes a user message with conversation history and returns Claude's text response.
 * @param {string} userMessage - The incoming message text
 * @param {Array<{role: string, message: string}>} conversationHistory - Prior messages, chronological
 * @returns {Promise<string>} Claude's response as plain text
 */
async function processMessage(userMessage, conversationHistory) {
  // Build the messages array from history + new user message
  const messages = conversationHistory.map((item) => ({
    role: item.role,        // 'user' or 'assistant'
    content: item.message,  // plain text string
  }));
  messages.push({ role: 'user', content: userMessage });

  logger.debug(`Calling Claude API with ${messages.length} message(s) in context`);

  const response = await anthropic.messages.create({
    model: MODEL,
    max_tokens: MAX_TOKENS,
    system: SYSTEM_PROMPT,
    messages,
    // Phase 2: uncomment to enable MCP tool access
    // mcp_servers: MCP_SERVERS,
  });

  logger.debug('Claude API response received', {
    stopReason: response.stop_reason,
    inputTokens: response.usage?.input_tokens,
    outputTokens: response.usage?.output_tokens,
  });

  // Extract text from content blocks; log any tool_use blocks for Phase 2 readiness
  let textResponse = '';
  for (const block of response.content) {
    if (block.type === 'text') {
      textResponse += block.text;
    } else if (block.type === 'tool_use') {
      logger.info(`Claude requested tool: ${block.name}`, {
        inputPreview: JSON.stringify(block.input).slice(0, 200),
      });
    }
  }

  // Fallback messages for edge cases
  if (!textResponse && response.stop_reason === 'tool_use') {
    textResponse = "I can help with that! Tool execution is coming in a future update. For now, let me know what information you need and I'll assist manually.";
  }

  if (!textResponse) {
    textResponse = "I'm sorry, I wasn't able to generate a response. Please try rephrasing your message.";
  }

  return textResponse;
}

module.exports = { processMessage };
