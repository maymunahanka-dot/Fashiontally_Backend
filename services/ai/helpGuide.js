/**
 * FashionTally how-to guide for the AI assistant, split by topic.
 * The assistant fetches ONE topic at a time (get_help tool), so only that section
 * is sent to the AI, never the whole guide. Keep each section short.
 *
 * Web = www.fashiontally.com (menu on the left). App = the mobile app (menu/tabs).
 */
const { PLAN_PRICES, YEARLY_PLAN_PRICES } = require('../flutterwavePayment.service');
const { TRIAL_DAYS } = require('../../config/trial');

const naira = (n) => `₦${Number(n).toLocaleString('en-US')}`;
const price = (plan) => `${naira(PLAN_PRICES[plan])} a month or ${naira(YEARLY_PLAN_PRICES[plan])} a year`;

const HELP = {
  clients: `Clients
- Add: open Clients, tap the + button at the top, fill in name and phone (email, address, notes optional), then Save.
- Measurements: open a client, go to Measurements, add or edit sizes, then Save.
- Edit or delete: open the client, use Edit or Delete.
- Import many at once from Excel/CSV: see the "import" guide.
- Search: use the search box at the top of Clients (name or phone).`,

  orders: `Orders
- New order: open Orders, tap + at the top, pick or add the client, fill in garment type, quantity, price, deposit and due date, then Save.
- Update status: open the order and change Order Status (Pending, Confirmed, In progress, Completed, Delivered, Cancelled).
- Balance = price minus deposit paid. Record more payments by editing the order.
- Invoice for an order: after saving an order the app asks "Create an invoice for this order?". For an older order, open it and tap Create invoice (or pick an invoice the client already has). Once an order has an invoice, record payments on the invoice: the order's balance updates by itself.
- Start from a saved design: pick it under Design when adding an order; it goes on the invoice too.`,

  designs: `Designs
- Add: open Designs, tap + at the top, add up to 3 photos (the first is the cover), name, category and (optional) client, then Save.
- Open a design to see details, edit or delete it.`,

  invoices: `Invoices
- Create: open Invoices, tap + at the top, choose the client, add items (description, quantity, price), optional discount and tax, due date, then Save.
- Mark paid: open the invoice and set status to Paid or Partially Paid (enter the amount paid).
- Share: open the invoice and use Download/Share to send the PDF to the client.
- Bank details on invoices come from Settings > Brand.`,

  appointments: `Appointments
- Book: open Appointments, tap + (Schedule) at the top, pick client, date, time and purpose (fitting, pickup, consultation...), then Save.
- Change or cancel: open the appointment and edit its status or time.
- Block days (days nobody can be booked): open Appointments and tap Block days. Tap a day to block it, tap it again to open it. Turn on "Block every weekend" to close Saturdays and Sundays.`,

  inventory: `Inventory
- Add stock: open Inventory, tap + at the top, enter item name, category, quantity, unit, price and reorder point, then Save.
- Low stock: items at or below their reorder point show as low stock.
- Put a QR code or barcode on an item: when adding or editing the item, scan the code already on the product, type it, or make a new one with the "Make" button. Then save.
- Find an item by its code: use Smart Scan (see the "smart_scan" guide).
- Print or download labels: see the "labels" guide.
- Select many items: on Inventory tap Select, tick the items (or Select all), then tap Print codes or Delete. Deleting cannot be undone.
- Import many at once from Excel/CSV: see the "import" guide.`,

  smart_scan: `Smart Scan (scan a code to see or sell an item)
1. Open Smart Scan from the menu and start the camera. Allow the camera the first time.
2. Point it at the QR code or barcode. You can also use a USB/Bluetooth barcode scanner, type the code, or scan from a photo.
3. The item shows with its price and stock. Then choose:
   - Record sale: pick the quantity; it comes off stock now.
   - Create invoice: makes a bill for the customer; stock goes down when the invoice is saved.
   - Add 1 to stock.
- If no item has that code: tap "Add new item with this code", or link the code to an item you already have.
- Camera does not start: allow the camera in the browser or phone settings and close other apps using it. In the mobile app, camera scanning needs the newest version of the app.`,

  labels: `Print or download QR / barcode labels
1. Open Inventory and tap Select, tick the items, then tap Print codes. For one item: open it and tap Print label.
2. Items with no code are skipped; tap "Make codes for them" first.
3. Choose the paper: A4 sticker sheet with 24 labels (70 × 37 mm) or 40 labels (52.5 × 29.7 mm), or a label printer roll 50 × 25 mm or 40 × 30 mm.
4. Choose QR code or Barcode, how many labels per item, and what to show on the label (name, price, SKU, code number).
5. Tap Print, or Download as a PDF or a picture (PNG).
- A4: set Scale to 100%, and test on plain paper first.
- Label printer (Niimbot, Xprinter...): set the paper to the label size, Scale 100% and Margins None; or download the labels and print them from the printer's own app.`,

  growth_partner: `Growth Partner (also called Refer & Earn)
Earn cash when designers you invite subscribe.
1. Open Settings > Growth Partner (web) or More > Growth Partner (app).
2. Copy your referral code or link and share it. On the web the link fills in the code; in the app your friend types it when signing up.
3. You earn when that person pays for two months in a row, or one year. The amount depends on the plan they pay for.
4. New rewards wait some days before they are ready. When your ready rewards reach the minimum, add your bank details on that page and tap Request payout. The FashionTally team checks it and sends the money to your bank.
For the person's own code, earnings, reward amounts and minimum payout, call account_info with "referral".`,

  ai_assistant: `The FashionTally AI assistant (this chat)
- Open it with the AI button (web dashboard or app).
- Ask about clients, orders, designs, invoices, appointments, stock, money, loyalty, feedback and staff; the account owner can also ask about the plan, referral earnings and team. Or ask how to do something in FashionTally.
- Voice note: tap the microphone and speak (allow the microphone once). Your words become text; then send.
- Make changes: say what to add or edit, e.g. "Add client Ada, 0803...". It can add or edit clients, measurements, orders, appointments, stock items and invoices, and in the newest version also designs, feedback, income and expenses, loyalty members, blocked days, staff and team members. A card shows the change; nothing is saved until you tap Confirm.
- It cannot delete anything.
- New chat starts a fresh chat. There is a daily message limit that depends on the plan and resets the next day.`,

  finance: `Finance
- Record income or expense: open Finance, tap + at the top, choose Income or Expense, amount, category, date, then Save.
- The Finance page shows totals for income, expenses and profit.
- Invoices, orders and stock can be added for you: when an invoice is paid (fully or partly), an order has a deposit, or stock is added, the app shows a box with "Add to Finance" ticked. Choose Income or Expense and tap Add, or Not now. The same payment is never added twice, and later payments add only the new money.`,

  import: `Import from Excel or CSV (Clients, Inventory, Orders, Invoices)
Steps:
1. Open the page you want to fill (Clients, Inventory, Orders or Invoices) and tap the Import button at the top (next to +).
2. Optional: tap "Template" to download a CSV with the right column headings, fill it in Excel or Google Sheets, and save it.
3. Drop your file in the box or tap it to choose a file. Accepted: CSV or Excel .xlsx (old .xls: open in Excel and "Save as" .xlsx or CSV). The FIRST ROW must be the column headings. Up to 5,000 rows.
4. If the Excel file has several sheets, pick the sheet.
5. Match columns: FashionTally matches your headings automatically (e.g. "Mobile" or "WhatsApp" → Phone). Check each field; change any wrong match with the dropdown, or choose "Don't import". Required fields must be matched before you can continue.
6. Review: you see how many rows are ready, how many have problems (they are skipped, with the reason shown) and how many already exist in FashionTally. For existing ones choose "Skip them" or "Add them anyway".
7. Tap "Import N clients" (or orders, items, invoices) and wait until it finishes. At the end, "Download rows not imported" gives a CSV of rows that were skipped or failed, with the reason, so you can fix them and import again.

Columns (* = required):
- Clients: Name*, Phone* (at least 6 digits), Email, Address, Status (Active/Inactive), Notes, and measurements as numbers: Neck, Chest/Bust, Waist, Hips, Shoulder, Sleeve length, Shirt/top length, Trouser length, Inseam, Thigh. Duplicate = same phone number.
- Inventory: Item name*, SKU*, Category*, Quantity*, Price per unit*, Unit (yards, meters, pieces…), Re-order point, Subcategory, Supplier, Supplier contact, Color, Description. Duplicate = same SKU.
- Orders: Client name*, Design/style*, Delivery date*, Price*, Client phone, Client email, Order type, Fabric, Quantity, Deposit paid, Status, Notes. Duplicate = same client, design and delivery date.
- Invoices: Client name*, Item description*, Quantity*, Unit price*, Due date*, Invoice number, Invoice date, Client email, Client phone, Client address, Status (Paid/Unpaid/Partially Paid), Amount paid, Discount %, Tax %, Payment method, Notes. Rows with the same invoice number become ONE invoice with several items. Duplicate = same invoice number.

Tips:
- Dates: use 2026-12-05 or 05/12/2026 (day first).
- Numbers and prices: digits only, no ₦ sign needed (commas are fine).
- Phone numbers: keep the leading 0 or use +234…; in Excel format the column as Text so the 0 is not removed.
- Free plan accounts can hold at most 10 clients and 10 invoices; subscribe to import more.`,

  crm: `CRM / Loyalty
- Open CRM to see loyalty members, points and total spent.
- Add a member: tap + on CRM, pick the client and set points.
- Change a payment: open the order or invoice and tap Update on the Payment line, then choose Unpaid, Partially Paid or Paid. An order and its invoice change together.
- Points for sales: points are given only when an invoice or order is fully paid. When a payment is saved, one box shows what can be done, already ticked: create the invoice, add to Finance, give loyalty points (a client who is not a member yet is added). Untick what you don't want and tap Add. The same payment never gives points twice.
- Points settings: CRM > Loyalty > Points settings. Choose how much money gives 1 point, how much a client must spend for Silver, Gold and Platinum, and whether to be asked at all. Levels go up by themselves.
- Feedback and ratings: open CRM > Feedback to see reviews and ratings. To add one, tap Add Feedback, pick the client, choose 1-5 stars, write the comment (optional: product, order, invoice, photo), choose if it is public, then save.`,

  settings: `Settings
- Profile: Settings (web) or More > Edit Profile (app) to change name, phone, photo.
- Brand: Settings > Brand (web) or More > Brand (app). There you set the business name, logo, phone, address, brand color, currency, invoice footer text, terms and conditions, and bank details (up to two accounts) shown on invoices. The terms and the footer text are at the bottom of every invoice and its PDF.
- Currency: choose it in Brand. Money is shown in that currency; amounts are saved in Naira.
- Team: see the "team" guide. Notifications, password, deleting the account: see the "notifications", "security" and "delete_account" guides.
- Language: on the sign-in screen, or in the app More > Appearance.`,

  staff: `Staff (your workers: tailors, apprentices and others)
- Open Staff: in the menu on the left on the web, or in the app's side menu, under CRM.
- Add: tap Add staff, enter the name (photo, phone, job title, start date, pay, bank details, next of kin and notes are optional), then save. You can also ask this assistant to do it.
- Pay can be monthly, weekly or per piece. Only the account owner sees pay and bank details.
- Tap a person to open their page. It has four tabs: Info, Attendance, Orders and Login. There you can also change their status (Active, On leave, Left), edit or delete them.
- Clock in login: type a username when adding the person (or later on their page). A code is made and shown once: copy it and give it to them. No email is sent. If it is lost, tap New code on their page. You can also turn the login off there.
- The person uses the normal login page of the web or app: the username goes in the email box and the code in the password box. They get their own small dashboard: clock in and clock out (as many times a day as they need, for example for a break; only the time between clock in and clock out counts as worked, and only the first clock in can be late), My orders (the orders given to them, without prices or client contacts), Attendance (their own days) and Settings (theme and language). It works from anywhere.
- Give an order to a staff member: open Staff, tap the person, open the Orders tab, pick an order in the box and tap Add. To take it back, tap the x beside it (web) or Take back (app). Who has an order shows only on the staff member's page, not on the Orders page.
- Their page has a round Clock in button. While they are clocked in, a timer on top counts the time.
- See attendance: open Staff, then the Attendance tab. It shows who came, is late, absent or on leave, with the time in, time out and hours worked. Tap the date to open a calendar and pick any past day, or use the arrows; Today goes back to today. Tap a person to see their month; tap the pencil there to correct, add or remove times. You can also ask this assistant, for example "who is absent today?".
- Clock in time: set Clock in time and Clock out time for each person when adding or editing them. They are marked late when they come more than the allowed minutes after it (normally 15). Without one, the normal start time is used (9:00 AM unless the business saved another before). There is no shared Work hours setting any more.
- Work days are normally Monday to Saturday. They cannot be changed in the app.
- This login does not open the business account. To let someone use FashionTally itself, add them as a team member (see the "team" guide).`,

  team: `Team members and what they can do
- Only the account owner manages the team, on the web: Settings > Team. (In the app, More > Team opens the website.)
- Invite: tap Add Admin, enter name and email, tick what they may open, then save. They get an email link to set their own password.
- Permissions you can tick: Dashboard, Clients, Designs, Appointments, Inventory (includes Smart Scan), Invoices, Finances, CRM, Order Management, Settings, Staff (HR). They only open the pages you tick.
- Change or remove: in Settings > Team, edit or delete the person.
- Team members use the owner's plan and business data. Most team members allowed: Starter 2, Growth 3, Professional 5.`,

  notifications: `Notifications
- Web: Settings > Notifications, turn Push Notifications on or off (allow it in the browser if asked).
- App: More > Notifications, tap to turn on or off. If the phone blocks them, allow FashionTally in the phone's settings.`,

  security: `Password
- Change: Settings > Security (web) or More > Security (app). Enter the current password, the new one twice, then Update Password.
- Forgot it: tap Forgot password on the sign-in screen.
- If you sign in with Google, your password is managed by Google.`,

  delete_account: `Delete your account
- In the app: More, scroll down, tap Delete Account, then confirm. This permanently deletes the account and its business data and cannot be undone. A team member who does this only removes their own login.
- Without the app: email support@fashiontally.com from your FashionTally email address and ask for the account to be deleted.`,

  support: `Contact support
- Ticket: tap Tickets at the bottom of the menu (web), or open support tickets from the menu (app). Choose the topic and the issue, say when you noticed it, describe it, add a picture if you like, then submit. Replies show under My Tickets.
- WhatsApp: tap the support button at the bottom of the web menu.
- Email: support@fashiontally.com. Phone: +234 912 312 4709 (Mon-Fri, 9am-5pm).`,

  subscription: `Subscription
- New accounts get a ${TRIAL_DAYS}-day free trial. After it ends, only Dashboard, Clients and Invoices stay open (up to 10 clients and 10 invoices).
- To subscribe: open Settings > Subscription (web) or More > Subscription (app), pick Starter, Growth or Professional, monthly or yearly, and pay. It does not renew by itself.
- Starter: ${price('STARTER')}. Clients, measurements, orders, designs, invoices, inventory, appointments, finance reports and CRM. Up to 2 team members.
- Growth: ${price('GROWTH')}. Everything in Starter, plus notifications, calendar sync and enhanced CRM. Up to 3 team members.
- Professional: ${price('PROFESSIONAL')}. Everything in Growth, plus full workflow, priority notifications and priority support. Up to 5 team members.
- Past payments: Settings > Subscription (web), payment history tab.
- Cancel: on the web, Settings > Subscription > Cancel Subscription, give a reason and confirm. Premium features stop at once and there are no refunds, so suggest letting the plan run out instead, since it does not renew.
For the person's own plan and days left, call account_info with "subscription".`,
};

const TOPICS = Object.keys(HELP);

const getHelp = (topic) => {
  const key = String(topic || '').toLowerCase().trim();
  return HELP[key] || `No guide for "${topic}". Topics: ${TOPICS.join(', ')}.`;
};

module.exports = { getHelp, TOPICS };
