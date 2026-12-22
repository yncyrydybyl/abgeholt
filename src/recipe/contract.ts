/**
 * Rezept-Vertrag: Was ein Rezept unter recipes/<land>/<name>/recipe.ts exportiert und was die App ihm gibt.
 *
 * Ein Rezept läuft deterministisch, ohne LLM. Jeder Schritt hat einen Namen (`ctx.step`), damit ein
 * Fehlerbericht sagt, wo es bricht: Rezept, Version, Schritt.
 */
import type { BrowserContext, Page } from "playwright";

/** Wonach `ctx.mail.code` im Postfach sucht. */
export interface MailCodeOptions {
  /** Absender (Adresse oder Teil davon, ohne Groß-/Kleinschreibung), z. B. "noreply@github.com" */
  from?: string;
  /** Muss im Betreff vorkommen */
  subject?: RegExp;
  /** Wie der Code aussieht; Vorgabe: 4 bis 8 Ziffern, als eigenes Wort */
  pattern?: RegExp;
  /** Frage im Dialog, falls kein Postfach hinterlegt ist oder keine Mail kommt */
  label: string;
  /** Wie lange auf die Mail gewartet wird; Vorgabe 120 s */
  timeoutMs?: number;
}

/** Eine Rechnung, wie das Portal sie auflistet. */
export interface InvoiceRef {
  /** Kennung im Portal, stabil über Abrufe hinweg (Rechnungsnummer o. Ä.). */
  id: string;
  /** Rechnungsdatum als JJJJ-MM-TT. */
  date: string;
  /** Betrag in ganzen Cent, wenn die Liste ihn zeigt. */
  total?: number;
  /** Währung (ISO 4217), Vorgabe EUR. */
  currency?: string;
  /** Kurzer Titel, etwa „Bestellung 302-…“ oder „Mobilfunk November“. */
  title?: string;
  /** Was das Rezept für `download` braucht (URL, interne Kennung …). Bleibt in der App. */
  data?: unknown;
}

/** Die heruntergeladene Datei: PDF oder E-Rechnungs-XML (XRechnung, ZUGFeRD). */
export interface InvoiceFile {
  bytes: Uint8Array;
  /** Name, unter dem das Portal die Datei liefert (optional). */
  filename?: string;
}

export interface SecretSpec {
  /** Schlüssel, unter dem der Wert in `ctx.secrets` steht. */
  name: string;
  /** Beschriftung im Formular. */
  label: string;
  /** Darf leer bleiben (Einstellung statt Pflicht-Geheimnis); das Rezept muss ohne den Wert auskommen. */
  optional?: boolean;
}

export interface BaseContext {
  /** Führt einen benannten Schritt aus; ein Fehler darin nennt den Schritt. */
  step<T>(name: string, fn: () => Promise<T> | T): Promise<T>;
  /** Zeile ins Protokoll des Abrufs (keine persönlichen Daten). */
  log(message: string): void;
  /** Geheimnisse des Kontos (API-Token …), nie im Protokoll. */
  secrets: Readonly<Record<string, string>>;
  /**
   * Bricht ab, wenn der Abruf abgebrochen wird. Im Login-Fenster (`isLoggedIn`): wenn die Frist des Fensters abläuft
   * oder der Aufrufer von `interactiveLogin` abbricht; das Schließen des Fensters bricht es nicht ab.
   */
  signal: AbortSignal;
  /** Ist am Konto ein TOTP-Geheimnis hinterlegt? */
  hasTotp: boolean;
  /** Aktueller TOTP-Code (6 Ziffern) aus dem hinterlegten Geheimnis; ohne Geheimnis ein Fehler. */
  totp(): string;
  /** Fragt den Nutzer in der Abgeholt-UI, etwa nach einem Code per SMS oder E-Mail. */
  ask: {
    /** Wartet bis zu 10 Minuten auf die Eingabe; danach scheitert der Schritt. */
    code(label: string): Promise<string>;
  };
  /**
   * Einmalcode aus einer E-Mail: wartet im hinterlegten Postfach auf eine neue Mail des Absenders
   * und liest den Code heraus. Ohne Postfach, oder wenn keine Mail kommt, fragt es wie `ask.code`.
   * Erst aufrufen, nachdem das Portal die Mail ausgelöst hat.
   */
  mail: {
    code(options: MailCodeOptions): Promise<string>;
  };
}

/** Am Konto hinterlegte Zugangsdaten für den automatischen Login. */
export interface Credentials {
  username: string;
  password: string;
}

export interface ApiContext extends BaseContext {
  fetch: typeof fetch;
}

export interface BrowserContextForRecipe extends BaseContext {
  /** Eigener Tab im Browserprofil des Nutzers; die App schließt ihn nach dem Abruf. */
  page: Page;
  /** Kontext des Profils: Cookies der Anmeldung, `context.request` für Downloads mit Sitzung. */
  context: BrowserContext;
  /**
   * Löst `trigger` aus (etwa einen Klick auf „PDF“) und liefert die Datei, die der Browser
   * daraufhin herunterlädt. Wartet `timeoutMs` auf den Download (Standard 30 Sekunden, höchstens 5 Minuten; größere
   * Werte gelten als 5 Minuten, ungültige als 30 Sekunden); danach scheitert der Schritt.
   */
  download(trigger: () => Promise<unknown>, options?: { timeoutMs?: number }): Promise<InvoiceFile>;
  /** Lädt eine URL mit der Sitzung des Kontos (Cookies), ohne Download-Dialog. */
  fetchFile(url: string): Promise<InvoiceFile & { status: number; contentType: string }>;
}

export interface ListOptions {
  /** Nur Rechnungen ab diesem Datum (JJJJ-MM-TT); das Rezept darf mehr liefern. */
  since: string;
}

interface RecipeMeta {
  /** Aus dem Ordner gebildet (src/recipe/recipe-path.ts), z. B. `amazon-de` für recipes/de/amazon/. */
  id: string;
  /** Anzeigename, z. B. „Amazon.de“. */
  name: string;
  /** Wird bei jeder Reparatur erhöht (semver). */
  version: string;
  /** Geheimnisse, die das Konto braucht (Token …). */
  secrets?: SecretSpec[];
  /**
   * Domains, die das Rezept aufruft, etwa `["www.tesla.com", "auth.tesla.com"]`: für Nutzer und Review sichtbar.
   * Keine Sperre; ein Rezept läuft mit den Rechten der App.
   */
  hosts?: string[];
}

export interface ApiRecipe extends RecipeMeta {
  kind: "api";
  listInvoices(ctx: ApiContext, options: ListOptions): Promise<InvoiceRef[]>;
  download(ctx: ApiContext, invoice: InvoiceRef): Promise<InvoiceFile>;
}

export interface BrowserRecipe extends RecipeMeta {
  kind: "browser";
  /**
   * Ist die Sitzung angemeldet? Die App fragt das vor jedem Abruf und, während das Login-Fenster
   * offen ist, nach jedem Seitenwechsel. Darf navigieren. Wann dabei abgebrochen wird, steht an `ctx.signal`.
   */
  isLoggedIn(ctx: BrowserContextForRecipe): Promise<boolean>;
  /** Login-Seite des Portals; das Login-Fenster öffnet sie. */
  loginUrl: string;
  /**
   * Automatischer Login mit den am Konto hinterlegten Zugangsdaten (optional). Captchas löst er
   * nicht: dann einen Fehler werfen, der Nutzer meldet sich im Login-Fenster an.
   */
  login?(ctx: BrowserContextForRecipe, credentials: Credentials): Promise<void>;
  /** false, wenn das Portal headless blockt: Dann läuft der Abruf in einem Fenster. */
  headless?: boolean;
  listInvoices(ctx: BrowserContextForRecipe, options: ListOptions): Promise<InvoiceRef[]>;
  download(ctx: BrowserContextForRecipe, invoice: InvoiceRef): Promise<InvoiceFile>;
}

export type Recipe = ApiRecipe | BrowserRecipe;

export function defineApiRecipe(recipe: Omit<ApiRecipe, "kind">): ApiRecipe {
  return { ...recipe, kind: "api" };
}

export function defineBrowserRecipe(recipe: Omit<BrowserRecipe, "kind">): BrowserRecipe {
  return { ...recipe, kind: "browser" };
}

/**
 * Fehler in einem benannten Schritt: der Fehlerbericht für die Reparatur. Die Meldung ist ohne Sprache, weil der
 * Schritt in der Sprache des Rezepts heißt und der Vertrag nichts importiert.
 */
export class RecipeStepError extends Error {
  constructor(
    readonly recipeId: string,
    readonly recipeVersion: string,
    readonly step: string,
    override readonly cause: unknown,
  ) {
    super(`${recipeId} ${recipeVersion} › ${step}: ${errorMessage(cause)}`);
    this.name = "RecipeStepError";
  }
}

/**
 * Das Portal will mitten im Abruf eine neue Anmeldung (Sitzung abgelaufen), obwohl `isLoggedIn` vorher ja gesagt
 * hat: in `listInvoices` oder `download` werfen, direkt oder in einem `ctx.step`, etwa
 * `throw new LoginRequiredError("Sitzung abgelaufen")`. Ein Browser-Rezept endet dann mit „Anmeldung nötig“ statt
 * „fehlgeschlagen“, mit der Meldung und dem Schritt im Fehlerbericht; der Abruf lädt danach nichts mehr, schon
 * geladene Rechnungen bleiben gespeichert. Die Sitzung dieses Abrufs wird nicht gespeichert, die gespeicherte
 * bleibt. Ein API-Rezept hat kein Login-Fenster: Dort ist es ein gewöhnlicher Fehler („fehlgeschlagen“). Erkannt
 * wird der Fehler an seinem Namen, weil eigene Rezepte eine Kopie des Vertrags importieren.
 */
export class LoginRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LoginRequiredError";
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message.split("\n")[0] ?? error.name;
  return String(error);
}
