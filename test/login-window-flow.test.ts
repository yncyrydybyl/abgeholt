/**
 * Login-Fenster: Seiten, auf denen der Login noch läuft, prüft das Fenster nicht (sonst bricht die
 * Prüfung ihn ab). Amazon zeigt den Passkey-Schritt unter /ax/claim/… (Pfade erfunden, Muster von amazon.de).
 */
import { describe, expect, it } from "vitest";
import { loginFlow } from "../src/recipe/login-window.ts";

describe("Login-Fenster: laufender Login", () => {
  it("erkennt Amazons Passkey-Schritt unter /ax/", () => {
    expect(loginFlow.test("/ax/claim/webauthn")).toBe(true);
    expect(loginFlow.test("/ax/claim/intent")).toBe(true);
  });

  it("erkennt die bisherigen Anmeldeseiten weiter", () => {
    expect(loginFlow.test("/ap/signin")).toBe(true);
    expect(loginFlow.test("/login")).toBe(true);
  });

  it("prüft Kontoseiten nach der Anmeldung", () => {
    expect(loginFlow.test("/your-orders/orders")).toBe(false);
    expect(loginFlow.test("/gp/css/homepage.html")).toBe(false);
  });
});
