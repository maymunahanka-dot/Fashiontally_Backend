/**
 * FashionTally how-to guide for the AI assistant, split by topic.
 * The assistant fetches ONE topic at a time (get_help tool), so only that section
 * is sent to the AI, never the whole guide. Keep each section short.
 *
 * Web = www.fashiontally.com (menu on the left). App = the mobile app (menu/tabs).
 */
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
- Balance = price minus deposit paid. Record more payments by editing the order.`,

  designs: `Designs
- Add: open Designs, tap + at the top, add photos, name, category and (optional) client, then Save.
- Open a design to see details, edit or delete it.`,

  invoices: `Invoices
- Create: open Invoices, tap + at the top, choose the client, add items (description, quantity, price), optional discount and tax, due date, then Save.
- Mark paid: open the invoice and set status to Paid or Partially Paid (enter the amount paid).
- Share: open the invoice and use Download/Share to send the PDF to the client.
- Bank details on invoices come from Settings > Brand.`,

  appointments: `Appointments
- Book: open Appointments, tap + (Schedule) at the top, pick client, date, time and purpose (fitting, pickup, consultation...), then Save.
- Change or cancel: open the appointment and edit its status or time.`,

  inventory: `Inventory
- Add stock: open Inventory, tap + at the top, enter item name, category, quantity, unit, price and reorder point, then Save.
- Low stock: items at or below their reorder point show as low stock.
- Import many at once from Excel/CSV: see the "import" guide.`,

  finance: `Finance
- Record income or expense: open Finance, tap + at the top, choose Income or Expense, amount, category, date, then Save.
- The Finance page shows totals for income, expenses and profit.`,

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
- Add a member: tap + on CRM, pick the client and set points.`,

  settings: `Settings
- Profile: Settings (web) or More > Edit Profile (app) to change name, phone, photo.
- Brand: Settings > Brand (web) or More > Brand Details (app) for business name, logo, phone, address and bank details shown on invoices.
- Team: invite staff from Settings > Admins (they use your business data).
- Language: change it in Settings or on the sign-in screen.`,

  subscription: `Subscription
- New accounts get a free trial. After it ends, only Dashboard, Clients and Invoices stay open (up to 10 clients and 10 invoices).
- To subscribe: open Settings > Subscription (web) or More > Subscription (app), pick Starter, Growth or Professional, monthly or yearly, and pay.`,
};

const TOPICS = Object.keys(HELP);

const getHelp = (topic) => {
  const key = String(topic || '').toLowerCase().trim();
  return HELP[key] || `No guide for "${topic}". Topics: ${TOPICS.join(', ')}.`;
};

module.exports = { getHelp, TOPICS };
