# WhatsApp AI Agent

A production-ready WhatsApp AI agent that connects Twilio webhooks to the Claude API with conversation memory via Supabase.

```
WhatsApp → Twilio Webhook → Express.js → Claude API → Twilio REST → WhatsApp
```

## Prerequisites

- Node.js 18+
- A Twilio account with a WhatsApp-enabled number (or Sandbox)
- An Anthropic API key
- A Supabase project

---

## 1. Database Setup (Supabase)

Run this SQL in your Supabase project's **SQL Editor**:

```sql
CREATE TABLE conversation_history (
  id BIGSERIAL PRIMARY KEY,
  phone_number TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  message TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX idx_phone_number ON conversation_history(phone_number);
CREATE INDEX idx_created_at ON conversation_history(created_at DESC);
```

Use your **service role key** (not the anon key) in `SUPABASE_KEY` — it runs server-side only and bypasses Row Level Security.

---

## 2. Environment Variables

```bash
cp .env.example .env
```

Fill in `.env`:

| Variable | Where to find it |
|---|---|
| `TWILIO_ACCOUNT_SID` | Twilio Console → Account Info |
| `TWILIO_AUTH_TOKEN` | Twilio Console → Account Info |
| `TWILIO_WHATSAPP_NUMBER` | Twilio Console → Phone Numbers (format: `whatsapp:+1415...`) |
| `ANTHROPIC_API_KEY` | console.anthropic.com → API Keys |
| `SUPABASE_URL` | Supabase Dashboard → Settings → API |
| `SUPABASE_KEY` | Supabase Dashboard → Settings → API → service_role key |
| `WEBHOOK_URL` | Your ngrok URL + `/whatsapp-webhook` (see step 4) |
| `PORT` | `3000` (default) |
| `NODE_ENV` | `development` (disables signature validation locally) |

---

## 3. Install & Run

```bash
npm install
npm run dev        # development (with nodemon auto-reload)
npm start          # production
```

---

## 4. Local Testing with ngrok

**Step 1:** Install ngrok
```bash
brew install ngrok/ngrok/ngrok
ngrok authtoken YOUR_NGROK_AUTH_TOKEN
```

**Step 2:** Start the server
```bash
npm run dev
```

**Step 3:** Start ngrok in a second terminal
```bash
ngrok http 3000
```
Note the `https://abc123.ngrok.io` forwarding URL.

**Step 4:** Update `.env`
```
WEBHOOK_URL=https://abc123.ngrok.io/whatsapp-webhook
NODE_ENV=development
```
Restart the server after changing `.env`.

**Step 5:** Configure Twilio Webhook

For **WhatsApp Sandbox** (fastest to test):
1. Twilio Console → Messaging → Try it out → Send a WhatsApp message
2. Follow the sandbox join instructions
3. Set "When a message comes in" to `https://abc123.ngrok.io/whatsapp-webhook` (POST)

For a **production number**:
1. Twilio Console → Phone Numbers → Manage → Active Numbers
2. Click your number → Messaging Configuration
3. Set webhook URL and method to POST

**Step 6:** Verify with curl (simulates an inbound message)
```bash
curl -X POST http://localhost:3000/whatsapp-webhook \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "From=whatsapp%3A%2B12345678901&Body=Hello%2C+can+you+help+me+find+a+job%3F"
```
Expected: `<?xml version="1.0" encoding="UTF-8"?><Response></Response>`

Then check logs — Claude's reply will be sent via Twilio REST within a few seconds.

**Step 7:** Check health endpoint
```bash
curl http://localhost:3000/health
```

---

## 5. Verify Database

In Supabase SQL Editor:
```sql
SELECT * FROM conversation_history ORDER BY created_at DESC LIMIT 20;
```

---

## Project Structure

```
Whatsup_Agent/
├── server.js              # Express app entry point
├── routes/
│   └── webhook.js         # POST /whatsapp-webhook handler
├── services/
│   ├── claude.js          # Anthropic API client & message processing
│   ├── twilio.js          # Twilio send/validate helpers
│   └── database.js        # Supabase conversation history
├── utils/
│   ├── logger.js          # Winston logger with phone masking
│   └── validation.js      # Input sanitization
├── logs/                  # Auto-created on startup
├── .env.example           # Environment variable template
└── README.md
```

---

## Architecture Notes

**Why respond immediately with empty TwiML?**
Twilio expects a response within 5 seconds or it retries the webhook, causing duplicate messages. The server immediately returns `200 + empty TwiML`, then processes the Claude API call and sends the reply via Twilio's REST API asynchronously.

**Why `app.set('trust proxy', 1)`?**
Behind ngrok or any reverse proxy, Express sees `req.protocol = 'http'`. Twilio signed the request against the HTTPS URL. Setting `trust proxy` makes Express read `X-Forwarded-Proto` so `req.protocol` returns `'https'`, allowing signature validation to succeed.

**Conversation history ordering**
History is fetched with `ORDER BY created_at DESC LIMIT 10` (newest first), then reversed before being sent to Claude so messages are in chronological order.

---

## Deployment (Production)

Recommended platforms: **Railway**, **Render**, or **Fly.io**

1. Set all environment variables in the platform dashboard
2. Set `NODE_ENV=production` (enables Twilio signature validation)
3. Set `WEBHOOK_URL` to your permanent production domain
4. Update Twilio webhook URL to your production domain
5. Ensure HTTPS — Twilio only sends webhooks to HTTPS URLs in production

---

## Phase 2: Enabling MCP Tools

To enable Claude's access to Gmail, Google Drive, Dice, Indeed, and Zapier:

1. Uncomment `MCP_SERVERS` in `services/claude.js`
2. Fill in your actual MCP server URLs and tokens
3. Add `mcp_servers: MCP_SERVERS` to the `anthropic.messages.create()` call
4. Implement the tool execution loop: handle `tool_use` content blocks, call MCP servers, send `tool_result` messages back to Claude
5. Increase `MAX_TOKENS` to `4096` for tool-heavy responses
