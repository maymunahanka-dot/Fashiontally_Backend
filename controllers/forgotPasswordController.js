/**
 * forgotPasswordController.js  — no Firebase
 *
 * Flow:
 *   1. Validate email
 *   2. Check user exists in fashiontally_users
 *   3. Ensure AuthUser record exists in auth_users
 *   4. Generate secure token, store with 1-hour expiry in auth_users
 *   5. Send email with link to our own reset page
 */

const User = require('../models/User');
const AuthUser = require('../models/AuthUser');
const { sendBrevoEmail } = require('../config/brevo');
const { appBadges } = require('../services/emailBadges');
const { generateToken, tokenExpiry } = require('../utils/tokenUtils');
const { claimEmail, refundEmail, budgetStatus } = require('../services/emailBudget');

const RESET_COOLDOWN_MS = 2 * 60 * 1000; // one reset email per account every 2 minutes
const LIMIT_MESSAGE = "We've sent the most password reset emails we can today. Please try again tomorrow.";

/** Thrown when today's reset emails are used up */
class ResetLimitError extends Error {
  constructor() {
    super(LIMIT_MESSAGE);
    this.limited = true;
  }
}

/**
 * Emails a 1-hour password reset link. Also used by the admin panel
 * ("Send password reset" on a user).
 */
const sendResetLink = async (user, authUser) => {
  if (!(await claimEmail('reset'))) throw new ResetLimitError();
  // ── Step 3: Generate token ───────────────────────────────
  console.log('[forgotPassword] Step 3: generating reset token');
  const token  = generateToken();
  const expiry = tokenExpiry(60);

  authUser.resetToken       = token;
  authUser.resetTokenExpiry = expiry;
  await authUser.save();
  console.log(`[forgotPassword] Token saved, expires: ${expiry.toISOString()}`);

  // ── Step 4: Build reset link ─────────────────────────────
  // Points to the backend GET /api/auth/reset-password?token=xxx
  // which serves an HTML form — no frontend dependency
  const backendBase = process.env.BACKEND_URL || `http://localhost:${process.env.PORT || 5000}`;
  const resetLink   = `${backendBase}/api/auth/reset-password?token=${token}`;
  console.log(`[forgotPassword] Reset link built`);

  // ── Step 5: Send email ───────────────────────────────────
  console.log('[forgotPassword] Step 5: sending email via Brevo');
  try {
  await sendBrevoEmail({
    account: 'new',
    // The account's own email (normalizedEmail only exists in forgotPassword, so using it here crashed)
    to:      user.email,
    subject: 'Reset Your FashionTally Password',
    html: `
      <div style="font-family: Inter, Arial, sans-serif; max-width: 560px; margin: 0 auto; background: #ffffff; border-radius: 12px; overflow: hidden; border: 1px solid #e5e7eb;">
        <div style="background: #16988d; padding: 32px 40px; text-align: center;">
          <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 700;">FashionTally</h1>
        </div>
        <div style="padding: 40px;">
          <h2 style="color: #111827; font-size: 20px; margin: 0 0 12px 0;">Reset Your Password</h2>
          <p style="color: #6b7280; font-size: 15px; line-height: 1.6; margin: 0 0 24px 0;">
            Hi ${user.name || 'there'},<br/><br/>
            We received a request to reset the password for your FashionTally account.
            Click the button below to choose a new password.
          </p>
          <div style="text-align: center; margin: 32px 0;">
            <a href="${resetLink}" style="background: #16988d; color: #ffffff; text-decoration: none; padding: 14px 32px; border-radius: 8px; font-size: 15px; font-weight: 600; display: inline-block;">
              Reset Password
            </a>
          </div>
          <p style="color: #9ca3af; font-size: 13px; line-height: 1.6; margin: 0;">
            This link will expire in <strong>1 hour</strong>. If you didn't request a password reset, you can safely ignore this email.
          </p>
        </div>
        <div style="background: #f9fafb; padding: 20px 40px; text-align: center; border-top: 1px solid #e5e7eb;">
          ${appBadges()}
          <p style="color: #9ca3af; font-size: 12px; margin: 0;">© ${new Date().getFullYear()} FashionTally. All rights reserved.</p>
        </div>
      </div>
    `,
  });
  } catch (error) {
    await refundEmail('reset');
    throw error;
  }
};

const forgotPassword = async (req, res) => {
  console.log('[forgotPassword] ── FORGOT PASSWORD ──────────────────');
  try {
    const { email } = req.body;

    if (!email || !String(email).trim()) {
      return res.status(400).json({ success: false, error: 'Email is required' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    console.log(`[forgotPassword] email: ${normalizedEmail}`);

    // Checked before looking up the account, so the answer never shows whether an email is registered
    if ((await budgetStatus('reset')).leftToday <= 0) {
      return res.status(429).json({ success: false, error: LIMIT_MESSAGE });
    }

    // ── Step 1: Check user profile ───────────────────────────
    console.log('[forgotPassword] Step 1: checking fashiontally_users');
    const user = await User.findOne({ email: normalizedEmail });
    if (!user) {
      console.warn(`[forgotPassword] No user profile: ${normalizedEmail}`);
      // Always return generic message — prevent email enumeration
      return res.json({ success: true, message: 'If this email exists, a reset link has been sent.' });
    }

    // ── Step 2: Find auth record ─────────────────────────────
    console.log('[forgotPassword] Step 2: checking auth_users');
    const authUser = await AuthUser.findOne({ email: normalizedEmail });
    if (!authUser) {
      console.warn(`[forgotPassword] No auth record: ${normalizedEmail}`);
      return res.json({ success: true, message: 'If this email exists, a reset link has been sent.' });
    }

    // A link sent in the last 2 minutes is still on its way: don't send another
    const issuedAt = authUser.resetTokenExpiry ? new Date(authUser.resetTokenExpiry).getTime() - 60 * 60 * 1000 : 0;
    if (Date.now() - issuedAt < RESET_COOLDOWN_MS) {
      console.warn(`[forgotPassword] reset already sent in the last 2 minutes: ${normalizedEmail}`);
      return res.json({ success: true, message: 'If this email exists, a reset link has been sent.' });
    }

    await sendResetLink(user, authUser);

    console.log('[forgotPassword] Email sent ✅');
    res.json({ success: true, message: 'If this email exists, a reset link has been sent.' });

  } catch (error) {
    if (error.limited) return res.status(429).json({ success: false, error: error.message });
    console.error('[forgotPassword] Error:', error.message, error.stack);
    res.status(500).json({ success: false, error: 'Failed to send reset email. Please try again.' });
  }
};

module.exports = { forgotPassword, sendResetLink };
