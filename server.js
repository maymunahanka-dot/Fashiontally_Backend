const express = require('express');
const cors = require('cors');
const swaggerUi = require('swagger-ui-express');
const swaggerSpec = require('./config/swagger');
require('dotenv').config();

const app = express();
// One nginx in front: the visitor's real address is the one nginx adds (req.ip), not one a client can fake
app.set('trust proxy', 1);

// ── Middleware ────────────────────────────────────────────────
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));
app.options(/.*/, cors());
app.use(express.json({
  limit: '10mb',
  // Paystack signs the exact bytes it sends, so keep them for the webhook signature check.
  verify: (req, _res, buf) => {
    if (req.originalUrl.startsWith('/api/payment/paystack/webhook')) req.rawBody = buf;
  },
}));
app.use(express.urlencoded({ limit: '10mb', extended: true }));

// Images used inside emails (e.g. the welcome email's demo-video thumbnail), served from public/email
app.use('/email', express.static(require('path').join(__dirname, 'public', 'email'), { maxAge: '7d' }));

// ── Swagger ───────────────────────────────────────────────────
app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec, {
  swaggerOptions: { persistAuthorization: true },
}));

// ── MongoDB ───────────────────────────────────────────────────
const connectMongoDB = require('./config/mongodb');

// No Firebase Admin — auth is fully MongoDB-based
console.log('✅ Auth: MongoDB-based (no Firebase)');

// ── Firebase Admin (FCM push notifications) ───────────────────
require('./firebase/firebase-admin');

// ── Daily notification scheduler ─────────────────────────────
const { startDailyNotificationScheduler } = require('./services/dailyNotifications.service');
startDailyNotificationScheduler();

// ── Trial / plan ending reminder emails ──────────────────────
const { startBillingReminderScheduler } = require('./services/billingReminders.service');
startBillingReminderScheduler();

// ── "Appointment starting soon" pushes ───────────────────────
const { startAppointmentReminderScheduler } = require('./services/appointmentReminders.service');
startAppointmentReminderScheduler();

// ── Admin email campaigns (sent in daily batches) ─────────────
const { startAdminEmailScheduler } = require('./services/adminEmailQueue.service');
startAdminEmailScheduler();

// ── Automated emails (activation, free-to-paid, renewal...) ──
// Test the Turnstile secret once at start-up (logs whether the human check is on)
require('./middleware/turnstile').checkSecret().catch(() => {});
const { startEmailAutomationScheduler } = require('./services/emailAutomation');
startEmailAutomationScheduler();

// ── Automated push notifications (short form of the automated emails) ──
const { startPushAutomationScheduler } = require('./services/pushAutomation');
startPushAutomationScheduler();

// Meta ads: hourly TrialExpired + first client/invoice/appointment/order events (needs META_CAPI_TOKEN)
require('./services/metaEventsJob').startMetaEventsScheduler();

// ── Refer & Earn: release rewards after their hold period ─────
const { startReferralScheduler } = require('./services/referral.service');
startReferralScheduler();

// ── Firebase ↔ MongoDB two-way sync ──────────────────────────
const { startSyncScheduler } = require('./services/syncScheduler.service');

// ── MongoDB → Firebase sync middleware ───────────────────────
// Must be registered BEFORE routes so it wraps all route handlers.
const { firebaseSyncMiddleware } = require('./middleware/firebaseSync');
app.use(firebaseSyncMiddleware);

// ── Routes ────────────────────────────────────────────────────
const signupRoutes                  = require('./routes/signup');
const loginRoutes                   = require('./routes/login');
const googleAuthRoutes              = require('./routes/googleAuth');
const sendEmailOtpRoutes            = require('./routes/sendEmailOtp');
const forgotPasswordRoutes          = require('./routes/forgotPassword');
const resetPasswordRoutes           = require('./routes/resetPassword');
const changePasswordRoutes          = require('./routes/changePassword');
const dashboardRoutes               = require('./routes/dashboard');
const userRoutes                    = require('./routes/user');
const subAdminRoutes                = require('./routes/subAdmin');
const campaignRoutes                = require('./routes/campaign');
const demoRequestRoutes             = require('./routes/demoRequest');
const paymentLinkRoutes             = require('./routes/paymentLink');
const adminAuthRoutes               = require('./routes/adminAuth');
const adminDashboardRoutes          = require('./routes/adminDashboard');
const adminUsersRoutes              = require('./routes/adminUsers');
const adminSubscriptionsRoutes      = require('./routes/adminSubscriptions');
const adminMetaAdsRoutes           = require('./routes/adminMetaAds');
const adminInboxRoutes              = require('./routes/adminInbox');
const appointmentRoutes             = require('./routes/appointment');
const brandSettingRoutes            = require('./routes/brandSetting');
const clientRoutes                  = require('./routes/client');
const designRoutes                  = require('./routes/design');
const inventoryRoutes               = require('./routes/inventory');
const invoiceRoutes                 = require('./routes/invoice');
const orderRoutes                   = require('./routes/order');
const settingRoutes                 = require('./routes/setting');
const smsRoutes                     = require('./routes/sms');
const transactionRoutes             = require('./routes/transaction');
const feedbackRoutes                = require('./routes/feedback');
const loyaltyMemberRoutes           = require('./routes/loyaltyMember');
const paymentRoutes                 = require('./routes/payment');
const subscriptionCancelationRoutes = require('./routes/subscriptionCancelation');
const uploadRoutes                  = require('./routes/upload');
const rewardRoutes                  = require('./routes/reward');
const systemSettingRoutes           = require('./routes/systemSetting');
const contactRoutes                 = require('./routes/contact');
const measurementRoutes             = require('./routes/measurement');
const supportTicketRoutes           = require('./routes/supportTicket');
const adminSupportTicketRoutes      = require('./routes/adminSupportTicket');
const customerServiceAuthRoutes     = require('./routes/customerServiceAuth');
const fcmTokenRoutes                 = require('./routes/fcmToken');
const adminNotificationRoutes        = require('./routes/adminNotification');
const emailBlastRoutes               = require('./routes/emailBlast');

app.use('/api/auth', signupRoutes);
app.use('/api/auth', loginRoutes);
app.use('/api/auth', googleAuthRoutes);
app.use('/api/auth', sendEmailOtpRoutes);
app.use('/api/auth', forgotPasswordRoutes);
app.use('/api/auth', resetPasswordRoutes);
app.use('/api/auth', changePasswordRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/user', userRoutes);
app.use('/api/sub-admin', subAdminRoutes);
app.use('/api/campaign', campaignRoutes);
app.use('/api/appointment', appointmentRoutes);
app.use('/api/brand-setting', brandSettingRoutes);
app.use('/api/client', clientRoutes);
app.use('/api/design', designRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/invoice', invoiceRoutes);
app.use('/api/order', orderRoutes);
app.use('/api/setting', settingRoutes);
app.use('/api/sms', smsRoutes);
app.use('/api/transaction', transactionRoutes);
app.use('/api/feedback', feedbackRoutes);
app.use('/api/loyalty-member', loyaltyMemberRoutes);
app.use('/api/staff', require('./routes/staff'));                  // HR: people who work for the business
app.use('/api/staff-clock', require('./routes/staffClock'));        // staff sign in to clock in and out
app.use('/api/payment', paymentRoutes);
app.use('/api/subscription-cancelation', subscriptionCancelationRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/reward', rewardRoutes);
app.use('/api/system-setting', systemSettingRoutes);
app.use('/api/contact', contactRoutes);
app.use('/api/measurement', measurementRoutes);
app.use('/api/demo-request', demoRequestRoutes);
// Not under /api/payment so the Firebase sync middleware leaves it alone
app.use('/api/pay-link', paymentLinkRoutes);
app.use('/api/admin', adminAuthRoutes);
app.use('/api/admin', adminDashboardRoutes);
app.use('/api/admin/users', adminUsersRoutes);
app.use('/api/admin/subscriptions', adminSubscriptionsRoutes);
app.use('/api/admin/meta-ads', adminMetaAdsRoutes);
app.use('/api/admin/ai-usage', require('./routes/adminAiUsage')); // AI assistant cost/use
app.use('/api/ai', require('./routes/aiAssistant'));                // AI assistant chat
app.use('/api/admin/inbox', adminInboxRoutes);
app.use('/api/support-ticket', supportTicketRoutes);
app.use('/api/admin/support-tickets', adminSupportTicketRoutes);
app.use('/api/cs-auth', customerServiceAuthRoutes);
app.use('/api/user', fcmTokenRoutes);       // PUT /api/user/fcm-token
app.use('/api/admin/notifications', adminNotificationRoutes); // POST /send  GET /
app.use('/api/admin/emails', require('./routes/adminEmail'));    // email campaigns (daily batches)
app.use('/api/admin/email-automation', require('./routes/adminEmailAutomation')); // automated emails
app.use('/api/admin/push-automation', require('./routes/adminPushAutomation'));   // automated push notifications
app.use('/api/email/unsubscribe', require('./routes/emailUnsubscribe'));          // unsubscribe link in emails
app.use('/api/refab', require('./routes/refab'));
app.use('/api/referral', require('./routes/referral').user);                    // Refer & Earn
app.use('/api/admin/referrals', require('./routes/referral').admin);            // Refer & Earn admin                                  // Fashion Refab (leftover fabric marketplace)
app.use('/api/email-blast', emailBlastRoutes);               // GET /users  POST /send

// ── Sync control & monitoring ─────────────────────────────
const syncControlRoutes = require('./routes/syncControl');
app.use('/api/sync', syncControlRoutes);

// ── Protected test route ──────────────────────────────────────
const { verifyToken } = require('./middleware/auth');

app.get('/api/test-auth', verifyToken, (req, res) => {
  res.json({
    success: true,
    message: 'Token is valid',
    user: req.user.email,
    effectiveEmail: req.effectiveEmail,
  });
});

// ── Start ─────────────────────────────────────────────────────
const PORT = process.env.PORT || 5000;

async function boot() {
  try {
    // 1. Connect MongoDB FIRST — everything else depends on it
    console.log('[boot] Connecting to MongoDB...');
    await connectMongoDB();

    // 2. Start HTTP server
    app.listen(PORT, () => {
      console.log(`✅ Server running on http://localhost:${PORT}`);
      console.log(`✅ Auth: MongoDB-based (no Firebase)`);
    });

    // 3. Start Firebase ↔ MongoDB sync AFTER MongoDB is ready
    console.log('[boot] Starting Firebase ↔ MongoDB sync...');
    await startSyncScheduler();

  } catch (err) {
    console.error('[boot] ❌ Fatal startup error:', err.message);
    console.error(err.stack);
    process.exit(1);
  }
}

boot();

module.exports = {};
