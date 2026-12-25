# Airbnb

Service fee invoices, credit notes and the yearly earnings statement as PDF.

Fetches Airbnb's host service fee invoices and credit notes for hosts – not the stay itself, which Airbnb doesn't
invoice, and no receipts of your guests – and the **earnings statement** of the previous year.

Airbnb shows each invoice only as a web page, under
**Account › Taxes › Tax documents › Invoices** (“Steuerdokumente › Rechnungen” in German); the recipe prints it as
PDF. A credit note (Airbnb books it with a negative amount) is saved as a document of its own, alongside its invoice.

The earnings statement is the PDF from **Earnings › Reports › Create custom statement** (“Einkünfte › Berichte ›
Benutzerdefinierte Aufstellung”), period “Last year”, all listings: gross earnings, adjustments, service fees,
pass-through tax (city tax) and payouts, per listing and month. It is a document of its own kind
(“Earnings statement”), dated the last day of the year, and is fetched once per year. This is what a tax return
needs: the invoices only reach 12 months back (see “Period”), the statement covers the whole year.

- **Sign-in:** in the login window. Automatic login is not built in. If Airbnb sends you to its sign-in or its
  security check in the middle of a fetch, the fetch ends with “sign-in required”. Airbnb's puzzle (“Security
  check”) may not load in a browser that Playwright controls; in the login window it does.
- **Second confirmation for earnings:** before it shows earnings, Airbnb often asks again, by **SMS or call** to
  the phone number of the account, even with a valid session. The recipe never triggers it: the fetch ends with
  “Airbnb wants a second confirmation (SMS or call) for earnings: please log in again”. The login window then
  leads through the earnings page, so the confirmation appears there; the code goes to the account holder's phone.
  Invoices fetched before that stay saved.
- **Period:** Airbnb offers only the last 12 **completed** months, by booking date, and every fetch reads all of
  them. Bookings of the current month are therefore not there yet. Credit notes for bookings made more than 12 months
  ago can be missing, and so can invoices issued more than 31 days after their booking.
- **How it reads:** for every offered month the recipe downloads the table export (CSV, by booking date), as you
  would by hand. The export names the booking date, not the issue date; for the issue date the recipe opens the
  invoice. A fetch takes a few minutes, longer with many bookings, and Airbnb is slow at times.
- **Guest data:** the export also lists booking codes, listings and addresses. The recipe keeps none of it; only
  the invoice as Airbnb shows it (which names the booking code) is saved.
- **An entry without a link** to its invoice in the export, an export of a different layout, or a document that
  turns up in two monthly exports makes the fetch fail with a message, so nothing is left out unnoticed.
- **Read only:** in the download dialog the recipe only chooses reference date, file type and month.
- **Fails rather than finds nothing:** for a host who has no completed month yet, the fetch fails with a message.
  If the account settings show no tab for tax documents, the fetch fails with “This account has no tax documents
  for hosts, or the page did not load”.
- **Earnings statement, limits:** only “Last year” – the period Airbnb offers as a fixed choice; the current year
  and older years are not fetched. Listings and optional details stay as Airbnb preselects them (all listings). If
  the form names another year than the fetch expected (a fetch over New Year), the fetch fails instead of saving
  the wrong year. The recipe only downloads; it never chooses “Send by email”.
- **Co-hosts:** an account can be co-host of other people's listings. Earnings and their statement belong to the
  owner's account: fetch with that one.
- **Not covered:** documents you get as a co-host, monthly reports and the transaction CSV (it lists guest names
  and phone numbers), and your own trips as a guest.

Last checked: 2026-12-25
