/**
 * Airbnb für Gastgeber: die Rechnungen und Gutschriften, die Airbnb dem Gastgeber über die Servicegebühr stellt.
 * Konto › Steuern › Steuerdokumente › Rechnungen (`/account-settings/taxes/tax-documents/`): Der Dialog liefert je
 * Monat eine CSV mit einer Zeile je Dokument; die erste Spalte verlinkt die Einzelrechnung (`/invoice/<Kennung>`).
 * Sie ist eine Webseite, das Rezept druckt sie als PDF.
 *
 * Monat und Datum der CSV meinen die Buchung. Ausgestellt wird eine Rechnung manchmal Tage, eine Gutschrift auch
 * später; das Ausstellungsdatum steht nur auf der Einzelrechnung, auf Deutsch wie auf Englisch als JJJJ-MM-TT (am
 * echten Konto gesehen, 12/2026).
 *
 * Ohne Sprache: Das Rezept wählt über IDs und Werte der Felder und liest die CSV nach Spaltenposition. Welche
 * Airbnb-Adresse (airbnb.de, airbnb.co.uk …) und welche Sprache das Konto bekommt, ist damit egal.
 *
 * Die CSV enthält auch Buchungscode, Inserat und Anschriften; davon verlässt nichts diese Datei.
 *
 * Nur lesen: Das Rezept öffnet den Dialog, wählt darin Referenzdatum, Dateiart und Monat und lädt herunter.
 *
 * Dazu die Aufstellung der Einkünfte des Vorjahrs (Einkünfte › Berichte › benutzerdefinierte Aufstellung,
 * `/earnings/custom-report`): ein PDF mit Brutto, Anpassungen, Servicegebühren, Durchlaufsteuer und Auszahlung je
 * Inserat und Monat. Die Servicegebühr-Rechnungen reichen nur zwölf Monate zurück; wer die Steuererklärung Monate
 * nach dem Jahr macht, findet sie für den Anfang des Jahres nicht mehr, die Aufstellung schon (am echten Konto
 * gesehen, 12/2026). Für Einkünfte will Airbnb oft eine zweite Bestätigung per SMS oder Anruf (`/airlock/…`),
 * auch mit gültiger Sitzung: Das Rezept löst sie nicht aus, der Abruf endet mit „Anmeldung nötig“, und das
 * Login-Fenster führt über die Einkünfte, damit die Bestätigung dort erscheint.
 */
import type { Locator, Page } from "playwright";
import type { BrowserContextForRecipe, InvoiceRef } from "../../../src/recipe/contract.ts";
import { defineBrowserRecipe, LoginRequiredError } from "../../../src/recipe/contract.ts";

const START = "https://www.airbnb.com";
const DOCUMENTS = "/account-settings/taxes/tax-documents/";
/** Seiten, auf die Airbnb ohne gültige Sitzung umleitet */
const SIGNED_OUT = /^\/(login|signup_login|authenticate|account-verification|airlock)/;
const MONTH_TOGGLE = "#bulk-vat-download_month-select_selector-toggle-button";
const DIALOG = `[role='dialog']:has(${MONTH_TOGGLE})`;
/** Monatsauswahl nach Buchungsdatum: Jedes Dokument steht im Monat seiner Buchung */
const BY_BOOKING_DATE = "input[name='dateType'][value='HOST_RESPONDED_AT']";
const AS_CSV = "input[name='fileType'][value='CSV']";

/** So lange darf eine Seite brauchen, bis sie bedienbar ist */
const PAGE_MS = 30_000;
/** So lange darf Airbnb für die CSV eines Monats brauchen; sie wird in eine Warteschlange gestellt */
const EXPORT_MS = 90_000;
/** So viele Tage nach der Buchung kann eine Rechnung ausgestellt sein; Gutschriften werden immer nachgesehen */
const ISSUED_LATE_DAYS = 31;

/** Airbnbs Cookie-Hinweis liegt über der Rechnung: nur im Druck ausblenden, nichts anklicken oder zustimmen */
const PRINT_STYLE =
  "@media print { [data-testid='main-cookies-banner-container'] { display: none !important; } }";

/** Formular der benutzerdefinierten Aufstellung; ohne Nutzerkennung im Pfad, Airbnb nimmt das angemeldete Konto */
const EARNINGS_FORM = "/earnings/custom-report";
/** Zweite Bestätigung (SMS oder Anruf), die Airbnb vor Einkünften und Auszahlungen verlangt */
const STEP_UP = /^\/airlock\//;
const LAST_YEAR = "input[type='radio'][value='LAST_YEAR']";
const STATEMENT_BUTTON = "[data-testid='get-earnings-report-pdf']";
/** Im Dialog danach: herunterladen statt per E-Mail senden */
const AS_DOWNLOAD = "[role='dialog'] input[type='radio'][data-testid='download-pdf-radio']";
const STATEMENT_DOWNLOAD = "[role='dialog'] [data-testid='get-earnings-report-pdf-button']";
/** Dokumentart der Aufstellung, neben den Rechnungen */
const STATEMENT_KIND = "earnings-statement";
/** Meldung, wenn Airbnb für die Einkünfte die zweite Bestätigung will */
const STEP_UP_REQUIRED =
  "Airbnb wants a second confirmation (SMS or call) for earnings: please log in again";

interface AirbnbInvoiceData {
  url: string;
  number: string;
}

interface AirbnbStatementData {
  /** Jahr der Aufstellung */
  year: number;
  /** Airbnb-Adresse der Sitzung; nur dort gelten ihre Cookies */
  origin: string;
}

function isAirbnbHost(host: string): boolean {
  // Länderadressen (airbnb.co.uk) und Sprach-Subdomains (de.airbnb.ch, nl.airbnb.be)
  return /^(www|[a-z]{2}(-[a-z]+)?)\.airbnb\.(com?\.)?[a-z]{2,3}$/.test(host);
}

/** CSV → Zeilen mit Feldern; Felder in Anführungszeichen dürfen Kommas und Zeilenumbrüche enthalten */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const input = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < input.length; i++) {
    const char = input[i]!;
    if (quoted) {
      if (char !== '"') field += char;
      else if (input[i + 1] === '"') field += input[++i];
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      rows.push([...row, field]);
      row = [];
      field = "";
    } else if (char !== "\r") field += char;
  }
  if (field !== "" || row.length > 0) rows.push([...row, field]);
  return rows;
}

/** Spalten der CSV, gezählt ab 0; die Überschriften stehen in der Sprache des Kontos */
const COLUMN = { number: 0, booked: 2, gross: 16, currency: 17, type: 19 };

/**
 * Zeile der CSV → Rechnung oder Gutschrift, `date` ist hier noch der Buchungstag. Passen Datum, Betrag, Währung oder
 * die Link-Formel nicht oder fehlt der Link, hat Airbnb die CSV umgebaut (oder es ist ein alter Eintrag, den wir
 * nicht davon unterscheiden können): Fehler statt falscher Werte oder stillem „keine Rechnungen“.
 */
export function toInvoiceRef(row: string[], origin: string): InvoiceRef {
  const date = row[COLUMN.booked] ?? "";
  const gross = row[COLUMN.gross] ?? "";
  const currency = row[COLUMN.currency] ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^-?\d+(\.\d+)?$/.test(gross)) {
    throw new Error("The export has an unexpected layout (date or amount column)");
  }
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new Error("The export has an unexpected layout (currency column)");
  }
  const link = (row[COLUMN.number] ?? "").match(/^=HYPERLINK\("([^"]+)",\s*"([^"]+)"\)$/i);
  if (!link) throw new Error("The export has an unexpected layout (link column)");
  const url = new URL(link[1]!);
  const key = url.pathname.match(/^\/invoice\/([\w-]+)$/)?.[1];
  if (url.protocol !== "https:" || !isAirbnbHost(url.host) || !key) {
    throw new Error("The export links to an unexpected address");
  }
  const number = link[2]!;
  // Eine Gutschrift ist, was Airbnb negativ führt: Ihr Betrag ist immer negativ, der einer Rechnung immer positiv.
  // Eine zweite Quelle dafür ist die Dokumentart (readExports): je Vorzeichen genau eine, je Art genau ein Vorzeichen
  const cents = Math.round(Math.abs(Number(gross)) * 100);
  const total = Number(gross) < 0 ? -cents : cents;
  return {
    // Der Link ist je Dokument eigen, auch wenn Rechnung und Gutschrift dieselbe Nummer tragen
    id: key,
    date,
    total,
    currency,
    title: `Airbnb host service fee ${total < 0 ? "credit note" : "invoice"} ${number}`,
    // Geöffnet wird die Rechnung auf der Airbnb-Adresse der Sitzung; nur dort gelten ihre Cookies
    data: { url: `${origin}${url.pathname}`, number } satisfies AirbnbInvoiceData,
  };
}

/** Lädt eine Seite; Airbnb braucht manchmal lange und hält Verbindungen offen, „load“ ist deshalb keine Pflicht */
async function open(page: Page, url: string) {
  const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForLoadState("load", { timeout: PAGE_MS }).catch(() => {});
  return response;
}

/** Fehler, den ein zweiter Versuch nicht ändert (das Konto hat keine Steuerdokumente: schon im ersten Monat) */
const final = (message: string) => Object.assign(new Error(message), { final: true });

/** Airbnb leitet mitten im Abruf zur Anmeldung */
const SESSION_EXPIRED = "Session expired: please log in again";

/**
 * Zweiter Versuch von vorn, wenn Airbnb hängt oder die Seite einen Klick verschluckt; nicht bei abgelaufener Sitzung,
 * die findet auch ein zweiter Versuch nur wieder die Anmeldung
 */
async function twice<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    if (signal.aborted || error instanceof LoginRequiredError) throw error;
    if (error instanceof Error && "final" in error) throw error;
    return task();
  }
}

/** Rahmen der Kontoseiten: Airbnb zeigt ihn nur Angemeldeten, auch auf Seiten ohne Reiter für Steuerdokumente */
const ACCOUNT = "[data-testid='account-settings-container']";
const TAX_TAB = "[data-testid='tax-documents']";

/**
 * Lädt die Steuerdokumente und wartet bis `pageMs`, bis `done` etwas meldet. Gibt es das nicht, ist es kein
 * Anmeldeergebnis: nicht auf Airbnb oder ohne Kontoseite wirft die Seite „did not load“ (eine Zwischenseite, ein
 * Captcha). Eine Umleitung auf die Anmeldung zählt auch noch in der letzten Wartezeit.
 */
async function waitForPage<T>(
  page: Page,
  pageMs: number,
  done: (onAirbnb: boolean, last: boolean) => Promise<T | undefined>,
): Promise<T | "signed-out"> {
  await open(page, `${START}${DOCUMENTS}`);
  for (let waited = 0; ; waited += 250) {
    const url = new URL(page.url());
    if (SIGNED_OUT.test(url.pathname)) return "signed-out";
    const result = await done(isAirbnbHost(url.host), waited >= pageMs);
    if (result !== undefined) return result;
    if (waited >= pageMs) throw new Error("The tax documents page did not load");
    await page.waitForTimeout(250);
  }
}

/**
 * Öffnet die Steuerdokumente. `signed-out`, wenn Airbnb zur Anmeldung leitet; `missing`, wenn das Konto angemeldet
 * ist (Kontoseite da), die Seite aber den Reiter nicht zeigt (etwa ohne Gastgeber-Bereich); sonst `available`.
 */
export async function openTaxDocuments(
  page: Page,
  pageMs = PAGE_MS,
): Promise<"signed-out" | "missing" | "available"> {
  // Der Reiter braucht Zeit nach der Kontoseite: erst in der letzten Wartezeit ohne ihn heißt es „missing“
  return waitForPage(page, pageMs, async (onAirbnb, last) => {
    if (!onAirbnb) return undefined;
    if ((await page.locator(TAX_TAB).count()) > 0) return "available" as const;
    return last && (await page.locator(ACCOUNT).count()) > 0 ? ("missing" as const) : undefined;
  });
}

/** Nur die Anmeldung: die Kontoseite oder der Reiter ist da. Ob das Konto Steuerdokumente hat, merkt erst das Lesen */
export async function isSignedIn(page: Page, pageMs = PAGE_MS): Promise<boolean> {
  const found = await waitForPage(page, pageMs, async (onAirbnb) =>
    onAirbnb &&
    ((await page.locator(ACCOUNT).count()) > 0 || (await page.locator(TAX_TAB).count()) > 0)
      ? true
      : undefined,
  );
  return found !== "signed-out";
}

/** Öffnet den Dialog „Steuerrechnungen“: der einzige Knopf der Seite, der kein Reiter ist */
async function openDialog(page: Page, pageMs: number): Promise<Locator> {
  const button = page.locator("main button:not([role='tab'])");
  await button.first().waitFor({ timeout: pageMs });
  if ((await button.count()) !== 1) {
    throw new Error("There is no unambiguous button for the invoice download");
  }
  const dialog = page.locator(DIALOG);
  // Direkt nach dem Laden nimmt die Seite Klicks noch nicht an: bis zu dreimal versuchen
  for (let attempt = 1; ; attempt++) {
    await button.click();
    try {
      await dialog.waitFor({ timeout: pageMs / 3 });
      return dialog;
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
}

/** Lädt die CSV des Monats an Stelle `index` der Auswahl; liefert auch die Zahl der angebotenen Monate */
async function readMonth(
  ctx: BrowserContextForRecipe,
  index: number,
  pageMs: number,
): Promise<{ months: number; csv: string }> {
  const { page } = ctx;
  const documents = await openTaxDocuments(page, pageMs);
  if (documents === "signed-out") throw new LoginRequiredError(SESSION_EXPIRED);
  if (documents === "missing") {
    const message =
      "This account has no tax documents for hosts, or the page did not load: Airbnb shows them only to hosts";
    // Ab dem zweiten Monat hat der Reiter schon einmal gezeigt, dass es die Dokumente gibt: Dann hängt nur die Seite
    throw index === 0 ? final(message) : new Error(message);
  }
  const dialog = await openDialog(page, pageMs);
  await dialog.locator(BY_BOOKING_DATE).check();
  await dialog.locator(AS_CSV).check();
  await dialog.locator(MONTH_TOGGLE).click();
  const options = page.getByRole("option");
  await options.first().waitFor({ timeout: pageMs });
  const months = await options.count();
  await options.nth(index).click();

  // Die Seite lässt Airbnb die CSV erzeugen und lädt sie dann selbst herunter
  const file = await ctx.download(
    () => dialog.locator("footer button[data-variant='primary']").click(),
    { timeoutMs: EXPORT_MS },
  );
  return { months, csv: Buffer.from(file.bytes).toString("utf8") };
}

/**
 * Alle Monate, die Airbnb anbietet (die letzten zwölf abgeschlossenen), neueste zuerst. Auch Monate vor `since`:
 * Eine später ausgestellte Gutschrift steht im Monat ihrer Buchung.
 */
async function readExports(ctx: BrowserContextForRecipe, pageMs: number): Promise<InvoiceRef[]> {
  const invoices = new Map<string, InvoiceRef>();
  // Der Wortlaut der Dokumentart hängt von der Sprache ab, ihre Zuordnung zum Vorzeichen nicht: Je Art ein
  // Vorzeichen und je Vorzeichen eine Art, sonst hat Airbnb etwas umgebaut
  const creditByType = new Map<string, boolean>();
  const typeByCredit = new Map<boolean, string>();
  // Ein Dokument gehört zu genau einem Buchungsmonat: Steht es in zwei Exporten, kam ein Monat doppelt an
  const monthByKey = new Map<string, number>();
  let months = 1;
  for (let index = 0; index < months; index++) {
    await ctx.step(`Read invoice export, month ${index + 1}`, async () => {
      const month = await twice(ctx.signal, () => readMonth(ctx, index, pageMs));
      months = month.months;
      const [header, ...rows] = parseCsv(month.csv);
      if ((header?.length ?? 0) <= COLUMN.type) {
        throw new Error("The export has an unexpected layout (header)");
      }
      for (const row of rows.filter((r) => r.length > 1 || r[0] !== "")) {
        const invoice = toInvoiceRef(row, new URL(ctx.page.url()).origin);
        const type = row[COLUMN.type] ?? "";
        const credit = (invoice.total ?? 0) < 0;
        if (
          !type ||
          (creditByType.get(type) ?? credit) !== credit ||
          (typeByCredit.get(credit) ?? type) !== type
        ) {
          throw new Error("The export has an unexpected layout (document type column)");
        }
        creditByType.set(type, credit);
        typeByCredit.set(credit, type);
        if ((monthByKey.get(invoice.id) ?? index) !== index) {
          throw new Error("The export lists a document in two months");
        }
        monthByKey.set(invoice.id, index);
        invoices.set(invoice.id, invoice);
      }
    });
  }
  return [...invoices.values()];
}

/**
 * Das Ausstellungsdatum steht im Kopf der Rechnung neben ihrer Nummer: das Datum höchstens zwei Ebenen über der
 * Nummer. Der Buchungstag steht außerhalb, in der Beschreibung. Steht die Nummer mehrmals da (Verweis, zweites Layout),
 * müssen alle Stellen dasselbe Datum ergeben. Fehlt es, sind es mehrere oder liegt es vor der Buchung oder nach
 * morgen, ist das ein Fehler: Nie wird ein anderes Datum still zum Belegdatum.
 */
async function readIssueDate(page: Page, url: string, number: string, booked: string) {
  await openInvoice(page, url, number);
  const hits = page.getByText(number, { exact: true }).filter({ visible: true });
  const dates = await hits.evaluateAll((elements) => {
    const found = elements.flatMap((element) => {
      let block: HTMLElement | null = element as HTMLElement;
      for (let level = 0; block && level <= 2; level++, block = block.parentElement) {
        // biome-ignore lint/performance/useDomNodeTextContent: nur sichtbarer Text, mit Umbrüchen zwischen den Spalten
        const near = block.innerText.match(/\b\d{4}-\d{2}-\d{2}\b/g);
        if (near) return [...near];
      }
      // Eine Nennung ohne Datum zählt mit: Sonst gäbe allein eine andere (ein Verweis) das Datum vor
      return [""];
    });
    return [...new Set(found)];
  });
  const [issued] = dates;
  // Ein Tag Spielraum: Airbnb kann in einer Zeitzone datieren, in der schon der nächste Tag ist
  // Nach Kalender gerechnet: An Tagen mit Zeitumstellung sind 24 Stunden nicht ein Tag
  const next = new Date();
  next.setDate(next.getDate() + 1);
  const tomorrow = new Intl.DateTimeFormat("en-CA").format(next);
  if (dates.length !== 1 || !issued || issued < booked || issued > tomorrow) {
    throw new Error("The invoice page has an unexpected layout (issue date)");
  }
  return issued;
}

/**
 * Rechnungen und Gutschriften, die seit `since` ausgestellt wurden. Dafür öffnet das Rezept jede Gutschrift und jede
 * Rechnung, deren Buchung höchstens `ISSUED_LATE_DAYS` vor `since` liegt.
 */
export async function loadInvoices(
  ctx: BrowserContextForRecipe,
  since: string,
  pageMs = PAGE_MS,
): Promise<InvoiceRef[]> {
  const entries = await readExports(ctx, pageMs);
  const earliest = new Date(Date.parse(since) - ISSUED_LATE_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const invoices: InvoiceRef[] = [];
  await ctx.step("Read issue dates", async () => {
    for (const entry of entries) {
      if (entry.total! >= 0 && entry.date < earliest) continue;
      const { url, number } = entry.data as AirbnbInvoiceData;
      const date = await twice(ctx.signal, () => readIssueDate(ctx.page, url, number, entry.date));
      if (date >= since) invoices.push({ ...entry, date });
    }
  });
  return invoices;
}

/** Öffnet die Einzelrechnung; nie eine Anmelde-, Fehler- oder Zwischenseite drucken */
async function openInvoice(page: Page, url: string, number: string): Promise<void> {
  const response = await open(page, url);
  if (SIGNED_OUT.test(new URL(page.url()).pathname)) throw new LoginRequiredError(SESSION_EXPIRED);
  if (response && !response.ok()) throw new Error(`Airbnb answered ${response.status()}`);
  await page.getByText(number).filter({ visible: true }).first().waitFor({ timeout: PAGE_MS });
}

/**
 * Die Aufstellung des Vorjahrs, wenn `since` in das Vorjahr oder davor fällt. Airbnb bietet „Letztes Jahr“ als
 * festen Zeitraum an; datiert wird sie auf den letzten Tag des Jahres, das sie abdeckt. Ihre Kennung ist das Jahr:
 * Abgeholt lädt sie einmal.
 */
export function earningsStatementRef(
  since: string,
  today: string,
  origin: string,
): InvoiceRef | undefined {
  const year = Number(today.slice(0, 4)) - 1;
  if (since > `${year}-12-31`) return undefined;
  return {
    id: `earnings-statement-${year}`,
    date: `${year}-12-31`,
    documentKind: STATEMENT_KIND,
    title: `Airbnb earnings statement ${year}`,
    data: { year, origin } satisfies AirbnbStatementData,
  };
}

/**
 * Öffnet das Formular der Aufstellung und wartet, bis „Letztes Jahr“ wählbar ist. Die zweite Bestätigung und die
 * Anmeldung enden in „Anmeldung nötig“; eine fremde Adresse oder ein Formular, das nicht lädt, sind Fehler.
 */
export async function openStatementForm(page: Page, origin: string, pageMs = PAGE_MS) {
  await open(page, `${origin}${EARNINGS_FORM}`);
  const deadline = Date.now() + pageMs;
  for (;;) {
    const url = new URL(page.url());
    // Vor SIGNED_OUT: Auch die Bestätigung liegt unter /airlock, die Meldung soll aber sagen, was Airbnb will
    if (STEP_UP.test(url.pathname)) throw new LoginRequiredError(STEP_UP_REQUIRED);
    if (SIGNED_OUT.test(url.pathname)) throw new LoginRequiredError(SESSION_EXPIRED);
    if (isAirbnbHost(url.host) && (await page.locator(LAST_YEAR).count()) > 0) return;
    if (Date.now() >= deadline) throw new Error("The earnings statement form did not load");
    await page.waitForTimeout(250);
  }
}

/**
 * Lädt die Aufstellung des Jahres `year`. „Letztes Jahr“ meint bei Airbnb das Vorjahr von heute: Nennt die Auswahl
 * ein anderes Jahr (der Abruf lief über Silvester), ist das ein Fehler statt einer Aufstellung des falschen Jahres.
 * Inserate und Zusatzangaben bleiben, wie Airbnb sie vorwählt (alle Inserate).
 */
async function downloadStatement(ctx: BrowserContextForRecipe, data: AirbnbStatementData) {
  const { page, step } = ctx;
  await step("Open earnings statement form", () => openStatementForm(page, data.origin));
  await step("Choose last year", async () => {
    const option = page.locator(LAST_YEAR);
    const label =
      (await page.locator(`label:has(${LAST_YEAR}), label[for='LAST_YEAR']`).textContent()) ?? "";
    if (!new RegExp(`\\b${data.year}\\b`).test(label)) {
      throw new Error(`The earnings statement form does not offer ${data.year} as last year`);
    }
    await option.check({ force: true });
  });
  return step("Download earnings statement", async () => {
    await page.locator(STATEMENT_BUTTON).click();
    await page.locator(AS_DOWNLOAD).check({ force: true });
    // Nur herunterladen: Bleibt ein anderer Weg (per E-Mail senden) gewählt, nicht weiterklicken
    if ((await page.locator(`[role='dialog'] input[type='radio']:checked`).count()) !== 1) {
      throw new Error("The earnings statement dialog would send by email");
    }
    const file = await ctx.download(() => page.locator(STATEMENT_DOWNLOAD).click(), {
      timeoutMs: EXPORT_MS,
    });
    return { bytes: file.bytes, filename: `airbnb-earnings-${data.year}.pdf` };
  });
}

/** Rechnungen der Servicegebühr und die Aufstellung des Vorjahrs, auf der Airbnb-Adresse der Sitzung */
export async function listDocuments(
  ctx: BrowserContextForRecipe,
  since: string,
  today = new Intl.DateTimeFormat("en-CA").format(new Date()),
  pageMs = PAGE_MS,
): Promise<InvoiceRef[]> {
  const invoices = await loadInvoices(ctx, since, pageMs);
  const url = new URL(ctx.page.url());
  const statement = earningsStatementRef(since, today, isAirbnbHost(url.host) ? url.origin : START);
  return statement ? [...invoices, statement] : invoices;
}

export default defineBrowserRecipe({
  id: "airbnb",
  name: "Airbnb",
  version: "1.1.0",
  documentKinds: [
    { id: STATEMENT_KIND, label: { de: "Aufstellung der Einkünfte", en: "Earnings statement" } },
  ],
  // Über die Einkünfte: Will Airbnb dafür die zweite Bestätigung, erscheint sie im Login-Fenster
  loginUrl: `${START}/login?redirect_url=${encodeURIComponent(EARNINGS_FORM)}`,
  // Außerdem die Länderdomains (airbnb.de, de.airbnb.ch …); bei Amazon liegen CSV und Aufstellung
  hosts: [
    "www.airbnb.com",
    "airbnb-ender-chest-public.s3.amazonaws.com",
    "airbnb-payments.s3.amazonaws.com",
  ],

  async isLoggedIn({ page }) {
    return isSignedIn(page);
  },

  async listInvoices(ctx, { since }) {
    return listDocuments(ctx, since);
  },

  async download(ctx, invoice) {
    if (invoice.documentKind === STATEMENT_KIND) {
      return downloadStatement(ctx, invoice.data as AirbnbStatementData);
    }
    const { page, step, signal } = ctx;
    const { url, number } = invoice.data as AirbnbInvoiceData;
    await step("Open invoice", () => twice(signal, () => openInvoice(page, url, number)));
    return step("Print invoice as PDF", async () => {
      await page.addStyleTag({ content: PRINT_STYLE });
      await page.emulateMedia({ media: "print" });
      // page.pdf() geht nur headless; Abgeholt ruft headless ab
      const pdf = await page.pdf({ format: "A4", printBackground: true });
      await page.emulateMedia({ media: null });
      return { bytes: new Uint8Array(pdf), filename: `airbnb-${number}.pdf` };
    });
  },
});
