/**
 * Send ONE test event to Meta (Events Manager → Test Events). Same as the button on the
 * admin Meta Ads page.
 *
 *   node scripts/metaTestEvent.js TEST12345
 *
 * The TEST code is required, so this never sends a real event. The token (META_CAPI_TOKEN
 * in .env) is never printed. Made-up person; nothing is saved in the database.
 */
require('dotenv').config();
const meta = require('../services/metaCapi');

(async () => {
  const r = await meta.sendTestEvent(process.argv[2]);
  console.log('Event name :', r.eventName);
  console.log('Dataset    :', r.dataset);
  console.log('Test code  :', r.testCode || '—');
  if (!r.sent) {
    console.log('\nNOT SENT:', r.reason);
    process.exit(1);
  }
  console.log('\nMeta response:', JSON.stringify(r.response, null, 2));
  console.log('\nOK — look under "Server" events in Test Events (it can take a few seconds).');
})();
