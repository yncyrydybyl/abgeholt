---
description: The recipes of Abgeholt – Bitwarden and Cloudflare via API, Airbnb, AliExpress, Amazon.de, Amazon Seller Central – Verkaufsgebühren, Bambu Lab, Booking.com, CHECK24, Claude, ddownload, eBay.de, freenet, GitHub, Google, handyvertrag.de, o2, Proton, Setapp, Skool, smartmobil.de, Temu, Tesla and Xentra in the browser – with requirements.
---

# Recipes

A recipe fetches the invoices of one portal. Each one lives in its own folder under
[`recipes/`](https://github.com/Speicherstadt/abgeholt/tree/main/recipes) with a README on the requirements: under
`de/` the ones that need a portal's German page (their ID ends in `-de`), under `global/` the others.

```mermaid
flowchart LR
  Portal["🌐 Portal"] -->|"API or browser"| Rezept["📜 Recipe"]
  Rezept --> App["📥 Abgeholt<br/>Invoices in the data folder"]
  App -->|"File webhook"| Ziele["🗄️ Belegt, 📒 Haben …"]
  Du(["👤 you"]) -.->|"sign in once"| Portal
```

In the app, **Recipes** shows a catalog: search, a filter by country (from the recipe's folder, “Global” for
`recipes/global/`), filters (All, In use, Own, Browser, API), one card per portal with its country, and in the
details the README and “Add account”. On top come your own recipes from your data folder ([Developing recipes › From the app](rezepte-entwickeln.md#aus-der-app)); the same ID overrides a built-in one.

![Recipes in Abgeholt as a catalog: search, filters and one card per portal](assets/screenshots/rezepte-hell.png#only-light)
![Recipes in Abgeholt as a catalog: search, filters and one card per portal](assets/screenshots/rezepte-dunkel.png#only-dark)

## Global { #global }

For accounts from any country: these recipes don't depend on the language of the portal.

| Portal | Type | What is fetched | Sign-in |
|---|---|---|---|
| [Airbnb](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/global/airbnb) | Browser | For hosts: invoices and credit notes for Airbnb's service fee (none for the stay itself), printed as PDF, up to 12 months back, and the earnings statement of the previous year | Login window; SMS or call for earnings |
| [Bitwarden](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/global/bitwarden) | API | Invoices of the subscription | Personal API key (client_id, client_secret), no master password |
| [Booking.com](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/global/booking) | Browser | The commission invoices from the extranet (Finance), not yet the payout statements and payouts | Login window; needs the Finance permission |
| [Claude](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/global/claude) | Browser | Invoices of the Claude subscription (Pro, Max), PDF from Stripe | Login window |
| [Cloudflare](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/global/cloudflare) | API | Invoices of all accounts the token can see | API token with “Read billing info” (Account › Billing › Read) |
| [GitHub](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/global/github) | Browser | Invoices from the payment history of the personal account and of the organizations it owns, the receipt for refunds | Login window or automatically with password and TOTP |
| [Proton](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/global/proton) | Browser | Paid invoices of the subscription (Proton VPN, Mail, Pass, Drive) from Account › Subscription › Invoices | Login window |
| [Setapp](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/global/setapp) | Browser | Receipts of the membership (Paddle invoices), printed as PDF | Login window or automatically with email (any text as password) and the code from Setapp's email |
| [Skool](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/global/skool) | Browser | Invoices of paid community memberships from the payment history, printed as PDF | Login window |
| [Xentra](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/global/xentra) | Browser | Invoices Xentra issues to you (subscription, insurance) and credit notes | Login window |

## Germany { #de }

For German accounts: these recipes read the German page of their portal (ID ending in `-de`) and may not work with an
account from another country.

| Portal | Type | What is fetched | Sign-in |
|---|---|---|---|
| [AliExpress](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/de/aliexpress) | Browser | Receipt for every paid order (payment, taxes, customs), printed as PDF | Login window |
| [Amazon.de](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/de/amazon) | Browser | Invoices and credit notes per order; the Amazon account may be set to German or English | Login window |
| [Amazon Seller Central – Verkaufsgebühren](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/de/amazon-seller-central) | Browser | Seller fee invoices, credit notes and CSV breakdowns from Tax Documents | Login window |
| [Bambu Lab](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/de/bambulab) | Browser | Invoices and credit notes from the EU Store | Login window |
| [CHECK24](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/de/check24) | Browser | Insurance policy and premium invoice (car), invoices and installments (electricity, gas) | Login window |
| [ddownload](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/de/ddownload) | Browser | Invoices for premium purchases | Login window |
| [eBay.de](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/de/ebay) | Browser | Invoices from business sellers, printed as PDF | Login window |
| [freenet](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/de/freenet) | Browser | Monthly mobile invoices and credit notes from the Online-Service (Mein Konto › Meine Rechnungen), for all customer accounts of the login | Login window or automatically with email and password (second factor by TOTP, email code, SMS or call) |
| [Google](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/de/google) | Browser | Invoices from the payments center (pay.google.com): Google One with Gemini, Play, Store | Login window |
| [handyvertrag.de](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/de/handyvertrag) | Browser | Monthly invoices from the customer account | Login window |
| [o2](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/de/o2) | Browser | Monthly invoices from Mein o2 (mobile and o2 Home), up to 24 months back | Login window or automatically with password and security code by email |
| [smartmobil.de](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/de/smartmobil) | Browser | Monthly invoices from the Servicewelt | Login window (Servicewelt login) |
| [Temu](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/de/temu) | Browser | Receipt for every paid order, printed as PDF | Login window |
| [Tesla](https://github.com/Speicherstadt/abgeholt/tree/main/recipes/de/tesla) | Browser | Deposit and final invoice, credit note, subscription invoices per vehicle | Login window |

**API recipes** use an interface of the portal and rarely break. **Browser recipes** go where you would click
yourself; if the portal changes its page, the recipe has to follow – the fetch then tells you in which step.

Your portal or your country is missing? Under **Recipes › Create recipe**, your agent builds the recipe with you
([Developing recipes](rezepte-entwickeln.md#aus-der-app)); a recipe for another country goes into a folder of its own
(`recipes/uk/…`).
