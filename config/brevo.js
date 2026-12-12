/**
 * config/brevo.js
 *
 * Brevo (formerly Sendinblue) transactional email client.
 * Uses Brevo's REST API directly via axios — no extra SDK needed.
 *
 * Two Brevo accounts, each with its own 300 a day:
 *   old — BREVO_API_KEY / BREVO_SENDER_EMAIL: admin campaigns and automated emails
 *   new — NEW_BREVO_API_KEY / NEW_BREVO_SENDER_EMAIL: codes, password resets, welcome,
 *         receipts, plan reminders and the other account emails
 * If the new account isn't set up, its emails go through the old one.
 */

const axios = require('axios');

/** { apiKey, senderEmail, name } for 'old' or 'new' (falls back to old) */
const brevoAccount = (account = 'old') => {
  if (account === 'new' && process.env.NEW_BREVO_API_KEY && process.env.NEW_BREVO_SENDER_EMAIL) {
    return { name: 'new', apiKey: process.env.NEW_BREVO_API_KEY, senderEmail: process.env.NEW_BREVO_SENDER_EMAIL };
  }
  return { name: 'old', apiKey: process.env.BREVO_API_KEY, senderEmail: process.env.BREVO_SENDER_EMAIL };
};

/** True when the account (or the old one it falls back to) has a key */
const brevoConfigured = (account = 'old') => Boolean(brevoAccount(account).apiKey);

/**
 * Optional: account ('old' default, or 'new'), senderName (default "FashionTally"), replyTo (email),
 * tags (array, shown in Brevo's logs), headers (e.g. List-Unsubscribe).
 * Returns Brevo's response, which includes the messageId.
 */
async function sendBrevoEmail({ to, subject, html, text, senderName, replyTo, tags, headers, account = 'old' }) {
  const { apiKey, senderEmail } = brevoAccount(account);
  const res = await axios.post(
    'https://api.brevo.com/v3/smtp/email',
    {
      sender:   { name: senderName || 'FashionTally', email: senderEmail },
      to:       [{ email: to }],
      subject,
      htmlContent: html,
      // A plain-text copy alongside the HTML makes spam filters trust the email more
      ...(text ? { textContent: text } : {}),
      ...(replyTo ? { replyTo: { email: replyTo } } : {}),
      ...(tags?.length ? { tags } : {}),
      ...(headers ? { headers } : {}),
    },
    {
      headers: {
        'api-key':      apiKey,
        'Content-Type': 'application/json',
      },
    }
  );
  return res.data;
}

module.exports = { sendBrevoEmail, brevoAccount, brevoConfigured };
