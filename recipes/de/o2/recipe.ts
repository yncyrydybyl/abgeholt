/**
 * o2 (Telefónica Deutschland): Rechnungen aus „Mein o2“ (Rechnung › Übersicht), für Mobilfunk und o2 Home (DSL). Die
 * Seite lädt sie über JSON-Endpunkte unter www.o2online.de, die nur die Cookies der Sitzung brauchen:
 *
 * - `/ecareng/api/startupinfo`: Kundenkonten und ihre Verträge
 * - `/vt-billing/api/invoiceinfo`: Rechnungen des Kundenkontos, zu dem der Vertrag im Header
 *   `ecareng-selected-subscription` gehört (die letzten 24 Monate)
 * - `/vt-billing/api/billdocument?billNumber=…&documentType=BILL`: das PDF
 *
 * Ohne Sitzung leitet Mein o2 auf login.o2online.de um und die Endpunkte antworten mit 403.
 */
import type { Page } from "playwright";
import {
  type BrowserContextForRecipe,
  defineBrowserRecipe,
  type InvoiceRef,
} from "../../../src/recipe/contract.ts";

const SITE = "https://www.o2online.de";
const SITE_HOST = "www.o2online.de";
const LOGIN_HOST = "login.o2online.de";
const BILLING_PAGE = `${SITE}/ecareng/billing/uebersicht`;
const LOGIN_URL = `https://${LOGIN_HOST}/signin/?goto=${encodeURIComponent(BILLING_PAGE)}`;
const STARTUP_INFO = `${SITE}/ecareng/api/startupinfo`;
const INVOICE_INFO = `${SITE}/vt-billing/api/invoiceinfo`;

/** Antwort von `startupinfo` (nur die Felder, die das Rezept liest) */
export interface O2StartupInfo {
  customerData?: {
    customerInfo?: {
      accountInfos?:
        | {
            subscriptionInfos?: { subscriptionId?: number | string | null }[] | null;
          }[]
        | null;
    } | null;
  } | null;
}

/** Eine Rechnung aus `invoiceinfo` */
export interface O2Invoice {
  /** Bruttobetrag in Euro, etwa 39.99 */
  total?: { amount?: number | null; currency?: string | null } | null;
  /** [Jahr, Monat, Tag] */
  date?: (number | null)[] | null;
  billDocuments?: { billNumber?: string | null; documentType?: string | null }[] | null;
}

/** Antwort von `invoiceinfo` */
export interface O2InvoiceInfo {
  invoices?: O2Invoice[] | null;
}

/**
 * Je Kundenkonto ein Vertrag: Mein o2 liefert die Rechnungen eines Kundenkontos zu jedem seiner Verträge. Ein
 * Kundenkonto mit ausdrücklich leerer Vertragsliste fällt weg; fehlt die Liste oder die Kennung, ist das ein Fehler
 * statt einer stillen Lücke.
 */
export function subscriptionsPerAccount(info: O2StartupInfo): string[] {
  const accounts = info.customerData?.customerInfo?.accountInfos;
  if (!Array.isArray(accounts)) throw new Error("Mein o2: keine Kundenkonten in der Antwort");
  return accounts.flatMap((account, index) => {
    const subscriptions = account?.subscriptionInfos;
    if (Array.isArray(subscriptions) && subscriptions.length === 0) return [];
    const id = subscriptions?.find((s) => s?.subscriptionId != null)?.subscriptionId;
    if (id == null || !/^\d+$/.test(String(id))) {
      throw new Error(`Kundenkonto ${index + 1}: kein Vertrag`);
    }
    return [String(id)];
  });
}

/** [2026, 11, 13] → "2026-11-13"; alles andere, auch ein 30. Februar, ist kein Datum */
function isoDate(parts: O2Invoice["date"]): string | null {
  if (!Array.isArray(parts) || parts.length !== 3) return null;
  const [y, m, d] = parts;
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  const date = new Date(Date.UTC(y as number, (m as number) - 1, d as number));
  if ((y as number) < 2000 || date.getUTCMonth() !== (m as number) - 1) return null;
  if (date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

/**
 * Rechnungen ab `since` aus den Antworten von `invoiceinfo` (eine je Kundenkonto), je Rechnungsnummer einmal. Fehlen
 * einer Rechnung im Zeitraum Datum, Betrag oder das Rechnungsdokument, ist das ein Fehler statt einer stillen Lücke.
 * Eine Rechnung mit negativem Betrag (Guthaben) bleibt negativ.
 */
export function toInvoices(
  answers: O2InvoiceInfo[],
  since: string,
  subscriptions: string[] = [],
): InvoiceRef[] {
  const invoices = new Map<string, InvoiceRef>();
  for (const [account, answer] of answers.entries()) {
    const where = `Kundenkonto ${account + 1}`;
    if (!Array.isArray(answer?.invoices)) throw new Error(`${where}: keine Rechnungsliste`);
    for (const [index, invoice] of answer.invoices.entries()) {
      const date = isoDate(invoice?.date);
      if (!date) throw new Error(`${where}, Rechnung ${index + 1}: kein Datum`);
      if (date < since) continue;
      const amount = invoice.total?.amount;
      if (typeof amount !== "number" || !Number.isFinite(amount)) {
        throw new Error(`Rechnung vom ${date}: kein Betrag`);
      }
      const currency = invoice.total?.currency;
      if (currency !== "€" && currency !== "EUR") {
        throw new Error(`Rechnung vom ${date}: unbekannte Währung`);
      }
      const doc = (invoice.billDocuments ?? []).find((d) => d?.documentType === "BILL");
      if (!doc) {
        // Die gefundenen Typen helfen bei der Reparatur, etwa wenn o2 eine Gutschrift als eigenes Dokument liefert
        const types = (invoice.billDocuments ?? []).map((d) => String(d?.documentType)).join(", ");
        throw new Error(
          `Rechnung vom ${date}: kein Rechnungsdokument${types ? ` (nur ${types})` : ""}`,
        );
      }
      const id = doc.billNumber?.trim();
      if (!id) throw new Error(`Rechnung vom ${date}: keine Rechnungsnummer`);
      const total = Math.round(amount * 100);
      invoices.set(id, {
        id,
        date,
        total,
        title: `o2 ${total < 0 ? "Gutschrift" : "Rechnung"} ${date.slice(5, 7)}/${date.slice(0, 4)}`,
        ...(subscriptions[account]
          ? { data: { subscription: subscriptions[account] } satisfies O2InvoiceData }
          : {}),
      });
    }
  }
  return [...invoices.values()];
}

/** Was das Rezept zu einer Rechnung mitgibt: der Vertrag des Kundenkontos, über den Mein o2 sie geliefert hat */
export interface O2InvoiceData {
  subscription: string;
}

/** Adresse des PDFs einer Rechnung */
export function documentUrl(billNumber: string): string {
  const query = new URLSearchParams({ billNumber, documentType: "BILL" });
  return `${SITE}/vt-billing/api/billdocument?${query}`;
}

/** Dateiname mit der Rechnungsnummer; der Schrägstrich darin wird zum Bindestrich */
export function fileName(billNumber: string): string {
  return `o2-${billNumber.replace(/[^\w-]+/g, "-")}.pdf`;
}

/**
 * Was eine Antwort von Mein o2 über die Sitzung sagt: 401/403 oder eine Weiterleitung zum Login heißt abgemeldet,
 * jede andere Weiterleitung oder jeder andere Status ist ein Fehler (Weiterleitungen folgt das Rezept nie).
 */
export function sessionState(status: number, location?: string): "ok" | "loggedOut" | "error" {
  if (status === 200) return "ok";
  if (status === 401 || status === 403) return "loggedOut";
  if (status >= 300 && status < 400 && location) {
    try {
      if (new URL(location, SITE).host === LOGIN_HOST) return "loggedOut";
    } catch {
      // Keine gültige Adresse: ein Fehler
    }
  }
  return "error";
}

const LOGGED_OUT = "Nicht bei o2 angemeldet: bitte erneut anmelden";

/** Ruft eine Adresse von Mein o2 mit den Cookies der Sitzung ab, ohne Weiterleitungen */
async function get(
  { context }: BrowserContextForRecipe,
  url: string,
  accept: string,
  subscription?: string,
) {
  const headers: Record<string, string> = { accept };
  if (subscription) headers["ecareng-selected-subscription"] = subscription;
  const response = await context.request.get(url, { headers, maxRedirects: 0 });
  return { response, state: sessionState(response.status(), response.headers().location) };
}

/** JSON-Endpunkt von Mein o2; abgemeldet oder ein anderer Status ist ein Fehler */
async function getJson<T>(ctx: BrowserContextForRecipe, url: string, subscription?: string) {
  const { response, state } = await get(ctx, url, "application/json", subscription);
  if (state === "loggedOut") throw new Error(LOGGED_OUT);
  if (state === "error") throw new Error(`Mein o2: HTTP ${response.status()}`);
  return (await response.json()) as T;
}

/** Lehnt das Cookie-Banner ab, falls es erscheint; es liegt sonst über den Knöpfen */
async function declineCookies(page: Page): Promise<void> {
  const decline = page.getByRole("button", { name: "Verweigern", exact: true });
  await decline
    .waitFor({ timeout: 5000 })
    .then(() => decline.click())
    .catch(() => {});
}

/** Zugangsdaten und Code gehen nur an die Login-Seite von o2, nie an eine Seite, auf die sie umgeleitet hat */
function assertLoginPage(page: Page): void {
  const url = new URL(page.url());
  if (url.protocol !== "https:" || url.host !== LOGIN_HOST) {
    throw new Error(`Login: unerwartete Seite ${url.host}, Zugangsdaten nicht eingegeben`);
  }
}

const onSite = (page: Page) => new URL(page.url()).host === SITE_HOST;
const onLogin = (page: Page) => new URL(page.url()).host === LOGIN_HOST;
const toSite = (page: Page) =>
  page
    .waitForURL((url) => url.host === SITE_HOST, { timeout: 30_000 })
    .then(
      () => true,
      () => false,
    );

export default defineBrowserRecipe({
  id: "o2-de",
  name: "o2",
  version: "1.2.0",
  secrets: [
    {
      name: "smsNummer",
      label:
        "Sicherheitscode per SMS statt E-Mail: letzte zwei Ziffern der o2-Rufnummer (leer: E-Mail)",
      optional: true,
    },
  ],
  loginUrl: LOGIN_URL,
  hosts: [SITE_HOST, LOGIN_HOST],

  async isLoggedIn(ctx) {
    const page = await ctx.page.goto(BILLING_PAGE);
    if (onLogin(ctx.page)) return false;
    // Ein Ausfall oder eine fremde Seite ist ein Fehler, keine Abmeldung
    if (!onSite(ctx.page) || (page && page.status() >= 400)) {
      throw new Error(`Mein o2 nicht erreichbar: HTTP ${page?.status() ?? "?"}`);
    }
    const { response, state } = await get(ctx, STARTUP_INFO, "application/json");
    if (state === "loggedOut") return false;
    if (state === "error") throw new Error(`Anmeldung prüfen: HTTP ${response.status()}`);
    const info = (await response.json().catch(() => null)) as O2StartupInfo | null;
    if (!info?.customerData) throw new Error("Anmeldung prüfen: unerwartete Antwort");
    return true;
  },

  async login({ page, step, mail, ask, secrets }, { username, password }) {
    await step("Login-Seite öffnen", async () => {
      await page.goto(LOGIN_URL);
      await declineCookies(page);
    });
    await step("Nutzername eingeben", async () => {
      const field = page.getByLabel("Rufnummer, Nutzername oder E-Mail-Adresse");
      await field.waitFor({ timeout: 20_000 });
      assertLoginPage(page);
      await field.fill(username);
      // Die Knöpfe sind <one-button> ohne Rolle „button“: deshalb über ihren Text
      await page.getByText("Weiter", { exact: true }).click();
    });
    await step("Kennwort eingeben", async () => {
      const field = page.getByLabel("Kennwort", { exact: true });
      await field.waitFor({ timeout: 20_000 }).catch(() => {
        throw new Error(
          "o2 fragt nicht nach dem Kennwort (Captcha?): bitte im Login-Fenster anmelden",
        );
      });
      assertLoginPage(page);
      await field.fill(password);
      await page.getByText("Einloggen", { exact: true }).click();
    });
    await step("Anmeldung abschließen", async () => {
      // Entweder zurück zu Mein o2 oder die Sicherheitsabfrage mit Code per E-Mail
      const sendMail = page.getByText("Jetzt E-Mail senden", { exact: true });
      // Seit 12/2026 fragt o2 zuerst nach einer SMS; „SMS Empfang nicht möglich … Weiter“ führt zum Code per E-Mail
      const sendSms = page.getByText("Jetzt SMS senden", { exact: true });
      await Promise.race([
        toSite(page),
        sendMail.waitFor({ timeout: 30_000 }),
        sendSms.waitFor({ timeout: 30_000 }),
      ]).catch(() => {});
      if (onSite(page)) return;
      let code: string;
      // SMS nur, wenn das Konto es will (Einstellung „smsNummer“: Endziffern der Rufnummer); sonst Code per E-Mail
      const smsSuffix = (secrets.smsNummer ?? "").replace(/\D/g, "").slice(-2);
      let viaSms = false;
      if (await sendSms.isVisible()) {
        if (smsSuffix) {
          // <one-select> mit verstecktem <select>: über die Rolle öffnen, „Bitte auswählen“ ist nur Platzhalter
          await page.getByRole("combobox").first().click();
          const options = page.getByRole("option", { name: /^49\d+\*+\d+$/ });
          await options.first().waitFor({ timeout: 10_000 });
          const names = await options.allTextContents();
          const index = names.findIndex((n) => n.trim().endsWith(smsSuffix));
          if (index < 0) throw new Error(`Keine o2-Rufnummer in der Liste endet auf ${smsSuffix}`);
          await options.nth(index).click();
          await sendSms.click();
          viaSms = true;
        } else {
          // „SMS Empfang nicht möglich … Weiter“ führt zum Code per E-Mail
          await page.getByText("Weiter", { exact: true }).last().click();
          await sendMail.waitFor({ timeout: 20_000 }).catch(() => {});
        }
      }
      if (viaSms) {
        code = (await ask.code("SMS-Code von o2 (an deine o2-Rufnummer)")).replace(/\D/g, "");
      } else {
        if (!(await sendMail.isVisible())) {
          throw new Error("o2 hat die Anmeldung nicht angenommen: bitte im Login-Fenster anmelden");
        }
        await sendMail.click();
        code = (
          await mail.code({
            // Absender wechselt (noreply@, no-reply@); es zählen ohnehin nur Mails ab dem Absenden
            from: "o2.de",
            pattern: /\b\d{6}\b/,
            label: "Sicherheitscode aus der E-Mail von o2",
          })
        ).replace(/\D/g, "");
      }
      // Ein Feld je Ziffer; mit der letzten Ziffer schickt o2 den Code selbst ab
      const digits = page.locator('input[inputmode="numeric"]');
      await digits
        .nth(Math.max(code.length - 1, 0))
        .waitFor({ timeout: 20_000 })
        .catch(() => {});
      const count = await digits.count();
      if (count !== code.length) {
        throw new Error(`o2 erwartet ${count} Ziffern, der Code hat ${code.length}`);
      }
      assertLoginPage(page);
      for (const [i, digit] of [...code].entries()) await digits.nth(i).fill(digit);
      if (await toSite(page)) return;
      const next = page.getByText("Weiter", { exact: true });
      if (await next.isVisible()) await next.click();
      if (!(await toSite(page))) {
        throw new Error("o2 hat den Code nicht angenommen: bitte im Login-Fenster anmelden");
      }
    });
  },

  async listInvoices(ctx, { since }) {
    const { page, step, log } = ctx;
    await step("Rechnungen öffnen", async () => {
      await page.goto(BILLING_PAGE);
      if (!onSite(page)) throw new Error(LOGGED_OUT);
    });
    const subscriptions = await step("Kundenkonten lesen", async () => {
      const info = await getJson<O2StartupInfo>(ctx, STARTUP_INFO);
      const ids = subscriptionsPerAccount(info);
      // Ein gekündigtes Kundenkonto ohne Verträge fällt weg, aber nicht ohne Hinweis im Protokoll
      const skipped = (info.customerData?.customerInfo?.accountInfos?.length ?? 0) - ids.length;
      if (skipped > 0)
        log(
          `${skipped} ${skipped === 1 ? "Kundenkonto" : "Kundenkonten"} ohne Vertrag übersprungen`,
        );
      return ids;
    });
    const answers = await step("Rechnungen lesen", async () => {
      const list: O2InvoiceInfo[] = [];
      for (const subscription of subscriptions) {
        list.push(await getJson<O2InvoiceInfo>(ctx, INVOICE_INFO, subscription));
      }
      return list;
    });
    const invoices = toInvoices(answers, since, subscriptions);
    log(`${invoices.length} Rechnungen`);
    return invoices;
  },

  async download(ctx, invoice) {
    return ctx.step("Rechnung herunterladen", async () => {
      // Mit dem Vertrag des Kundenkontos, wie beim Abruf der Liste
      const { subscription } = (invoice.data ?? {}) as Partial<O2InvoiceData>;
      const url = documentUrl(invoice.id);
      const { response, state } = await get(ctx, url, "application/pdf", subscription);
      if (state === "loggedOut") throw new Error(LOGGED_OUT);
      if (state === "error") throw new Error(`Rechnung: HTTP ${response.status()}`);
      const bytes = new Uint8Array(await response.body());
      if (new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-") {
        throw new Error("Rechnung: Antwort ist kein PDF");
      }
      return { bytes, filename: fileName(invoice.id) };
    });
  },
});
