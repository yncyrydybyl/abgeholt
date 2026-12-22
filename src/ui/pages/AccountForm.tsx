/** Formular „Konto anlegen“ und „Konto bearbeiten“, mit Geheimnissen und Zugangsdaten. */
import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import { type Account, api, type Recipe } from "../api.ts";
import { Button } from "../components/button.tsx";
import { Dialog } from "../components/dialog.tsx";
import { Input } from "../components/input.tsx";
import { Select } from "../components/select.tsx";
import { m } from "../paraglide/messages.js";
import { getLocale } from "../paraglide/runtime.js";
import { Markdown } from "./Markdown.tsx";
import { ConfirmDialog, createAction, ErrorMessage, LoadingArea, LoadingText } from "./Shared.tsx";

/** Felder ohne Rechtschreibprüfung und Großschreibung: Namen, Tokens, Codes */
const RAW_INPUT = { spellcheck: "false", autocapitalize: "off" } as const;

const AutoLogin = (props: { savedHint: (name: string) => string | undefined }) => (
  <fieldset class="flex flex-col gap-3 rounded-lg border border-border p-4">
    <legend class="px-1 font-medium">{m.auto_login_title()}</legend>
    <p class="text-muted-foreground">{m.auto_login_hint()}</p>
    <Input
      label={m.field_user()}
      name="secret:login.username"
      autocomplete="off"
      {...RAW_INPUT}
      hint={props.savedHint("login.username")}
    />
    <Input
      label={m.field_password()}
      name="secret:login.password"
      type="password"
      autocomplete="new-password"
      hint={props.savedHint("login.password")}
    />
    <Input
      label={m.field_totp()}
      name="secret:login.totp"
      type="password"
      autocomplete="off"
      {...RAW_INPUT}
      hint={props.savedHint("login.totp") ?? m.totp_hint()}
    />
  </fieldset>
);

/**
 * Wie CREDENTIAL_REF_PATTERN in src/server/credential-sources.ts, als pattern-Attribut (v-Flag: - maskiert);
 * Leerzeichen am Rand erlaubt, weil credentialFrom den Verweis vor dem Senden kürzt.
 */
const CREDENTIAL_REF_PATTERN = "\\s*[A-Za-z0-9._:][A-Za-z0-9._:\\-]{0,199}\\s*";

const local = (text: { de: string; en: string }) => (getLocale() === "en" ? text.en : text.de);

/** Vorlage und Verweis für „Aus einer Quelle“; der Verweis wird aus den hosts des Rezepts nur vorgeschlagen. */
const SourceTemplates = (props: { account: Account | null; recipe: Recipe | undefined }) => {
  const templates = createMemo(() => api.credentialSources());
  const [templateId, setTemplateId] = createSignal(props.account?.credentialTemplate ?? "");
  const [ref, setRef] = createSignal(props.account?.credentialRef ?? props.recipe?.hosts[0] ?? "");
  // Beim Anlegen folgt der Vorschlag dem gewählten Rezept; beim Bearbeiten bleibt der bestätigte Verweis stehen
  createEffect(
    () => (props.account ? null : (props.recipe ?? null)),
    (recipe) => {
      if (recipe) setRef(recipe.hosts[0] ?? "");
    },
  );
  const activeId = () => templateId() || templates()[0]?.id || "";
  const active = () => templates().find((t) => t.id === activeId());
  return (
    <div class="flex flex-col gap-3 rounded-lg border border-border p-4">
      <p class="text-muted-foreground">{m.credential_source_hint()}</p>
      <LoadingArea fallback={<LoadingText />}>
        <Show
          when={templates().length > 0}
          fallback={<p class="text-muted-foreground">{m.credential_source_none()}</p>}
        >
          <Select
            label={m.credential_source_select()}
            name="credentialTemplate"
            onChange={(e) => setTemplateId(e.currentTarget.value)}
          >
            <For each={templates()}>
              {(s) => (
                <option value={s.id} selected={s.id === activeId()}>
                  {s.name}
                </option>
              )}
            </For>
          </Select>
          <Show when={active()?.description}>
            {(description) => <p class="text-muted-foreground">{local(description())}</p>}
          </Show>
          <Input
            label={m.credential_source_ref()}
            name="credentialRef"
            required
            {...RAW_INPUT}
            pattern={CREDENTIAL_REF_PATTERN}
            value={ref()}
            hint={m.credential_source_ref_hint()}
            onInput={(event) => {
              event.currentTarget.setCustomValidity("");
              setRef(event.currentTarget.value);
            }}
            // Die Regel des Servers schon hier, damit die Meldung am Feld steht und nicht oben außer Sicht
            onInvalid={(event) => {
              if (event.currentTarget.validity.patternMismatch)
                event.currentTarget.setCustomValidity(m.error_credential_ref_invalid());
            }}
          />
          <Show when={active()?.readme}>
            {(readme) => (
              <details class="rounded-lg border border-border px-4 py-3">
                <summary class="cursor-pointer font-medium">
                  {m.credential_source_requirements()}
                </summary>
                <Markdown text={readme()} class="mt-3 text-muted-foreground" />
              </details>
            )}
          </Show>
        </Show>
      </LoadingArea>
    </div>
  );
};

/** Wahl „gespeichert“ oder „aus einer Quelle“ für Rezepte mit automatischer Anmeldung. */
const CredentialFields = (props: { account: Account | null; recipe: Recipe | undefined }) => {
  const [mode, setMode] = createSignal<"stored" | "source">(
    props.account?.credentialMode ?? "stored",
  );
  const savedHint = (name: string) =>
    props.account?.secretNames.includes(name) ? m.saved_deletable() : undefined;
  return (
    <>
      <Select
        label={m.credential_mode_label()}
        name="credentialMode"
        onChange={(e) => setMode(e.currentTarget.value === "source" ? "source" : "stored")}
      >
        <option value="stored" selected={mode() === "stored"}>
          {m.credential_mode_stored()}
        </option>
        <option value="source" selected={mode() === "source"}>
          {m.credential_mode_source()}
        </option>
      </Select>
      <Show when={mode() === "source"} fallback={<AutoLogin savedHint={savedHint} />}>
        <SourceTemplates account={props.account} recipe={props.recipe} />
      </Show>
    </>
  );
};

/** Tag als YYYY-MM-DD in Ortszeit, `daysBack` Tage vor heute */
function localDay(daysBack = 0) {
  const d = new Date();
  d.setDate(d.getDate() - daysBack);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Startdatum aus der Auswahl „Rechnungen abholen“; ein Jahr wie beim ersten Abruf ohne Startdatum (365 Tage) */
function startDateFrom(form: FormData) {
  const choice = form.get("start");
  if (choice === "today") return localDay();
  if (choice === "date") return String(form.get("startDate"));
  return localDay(365);
}

/** Zugangsdaten-Felder der Änderung aus dem Formular; nur für Rezepte mit automatischer Anmeldung. */
function credentialFrom(form: FormData, autoLogin: boolean) {
  if (!autoLogin) return {};
  if (form.get("credentialMode") !== "source") return { credentialMode: "stored" as const };
  return {
    credentialMode: "source" as const,
    credentialTemplate: String(form.get("credentialTemplate") ?? ""),
    credentialRef: String(form.get("credentialRef") ?? "").trim(),
  };
}

/**
 * Auswahl „Rechnungen abholen“, nur beim Anlegen: ab wann der erste Abruf holt und spätere nie früher. Der Hinweis
 * steht unter dem Datumsfeld, wenn es da ist, damit sein „hier“ auf das Datum zeigt; er gehört trotzdem zur Auswahl.
 */
const StartChoice = () => {
  const [choice, setChoice] = createSignal("year");
  const hintId = createUniqueId();
  return (
    <div class="flex flex-col gap-1.5">
      <Select
        label={m.start_label()}
        name="start"
        aria-describedby={hintId}
        onChange={(e) => setChoice(e.currentTarget.value)}
      >
        <option value="today">{m.start_today()}</option>
        <option value="year" selected>
          {m.start_year()}
        </option>
        <option value="date">{m.start_date()}</option>
      </Select>
      <Show when={choice() === "date"}>
        <Input
          class="mt-2.5"
          label={m.field_start_date()}
          name="startDate"
          type="date"
          required
          max={localDay()}
        />
      </Show>
      <p id={hintId} class="text-meta text-muted-foreground">
        {m.start_hint()}
      </p>
    </div>
  );
};

export const AccountForm = (props: {
  recipes: Recipe[];
  account: Account | null;
  /** Aus dem Katalog vorgewählt */
  recipeId?: string;
  onDone: () => void;
}) => {
  /** Nach Namen sortiert, wie die Seite „Rezepte“; ihr erstes Rezept ist die Vorauswahl */
  const byName = createMemo(() => [...props.recipes].sort((a, b) => a.name.localeCompare(b.name)));
  const [recipeId, setRecipeId] = createSignal(
    props.account?.recipeId ?? props.recipeId ?? byName()[0]?.id ?? "",
  );
  const recipe = () => props.recipes.find((r) => r.id === recipeId());
  const [confirmDelete, setConfirmDelete] = createSignal(false);
  const save = createAction();

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget as HTMLFormElement);
    const secrets = Object.fromEntries(
      [...form.entries()]
        .filter(([k]) => k.startsWith("secret:"))
        .map(([k, v]) => [k.slice("secret:".length), String(v)]),
    );
    const name = String(form.get("name")).trim();
    const credential = credentialFrom(form, recipe()?.autoLogin === true);
    const ok = await save.run(() =>
      props.account
        ? api.updateAccount(props.account.id, { name, secrets, ...credential })
        : api.createAccount({
            recipeId: recipeId(),
            name,
            secrets,
            ...credential,
            startDate: startDateFrom(form),
          }),
    );
    if (ok) props.onDone();
  };

  return (
    <Dialog
      open
      title={props.account ? m.account_edit() : m.account_add()}
      onClose={props.onDone}
      actions={
        <>
          <Show when={props.account}>
            <Button
              variant="ghost"
              class="me-auto text-danger"
              onClick={() => setConfirmDelete(true)}
            >
              {m.delete()}
            </Button>
          </Show>
          <Button variant="outline" onClick={props.onDone}>
            {m.cancel()}
          </Button>
          <Button type="submit" form="account-form" disabled={save.running()}>
            {m.save()}
          </Button>
        </>
      }
    >
      <form id="account-form" class="flex flex-col gap-4" onSubmit={submit}>
        <ErrorMessage text={save.error()} />
        <Select
          label={m.field_recipe()}
          name="recipeId"
          disabled={Boolean(props.account)}
          onChange={(e) => setRecipeId(e.currentTarget.value)}
        >
          <For each={byName()}>
            {(r) => (
              <option value={r.id} selected={r.id === recipeId()}>
                {r.name} ({r.kind === "api" ? m.kind_api() : m.kind_browser()})
              </option>
            )}
          </For>
        </Select>
        <Input
          label={m.field_name()}
          name="name"
          required
          {...RAW_INPUT}
          value={props.account?.name ?? recipe()?.name ?? ""}
        />
        <Show when={recipe()?.kind === "browser"}>
          <p class="text-muted-foreground">{m.browser_hint()}</p>
        </Show>
        <Show when={recipe()?.autoLogin}>
          <CredentialFields account={props.account} recipe={recipe()} />
        </Show>
        <For each={recipe()?.secrets ?? []}>
          {(s) => (
            <Input
              label={s.label}
              name={`secret:${s.name}`}
              type="password"
              autocomplete="off"
              {...RAW_INPUT}
              required={!props.account && !s.optional}
              hint={props.account?.secretNames.includes(s.name) ? m.saved() : undefined}
            />
          )}
        </For>
        <Show when={!props.account}>
          <StartChoice />
        </Show>
        <Show when={recipe()?.readme}>
          {(readme) => (
            <details class="rounded-lg border border-border px-4 py-3">
              <summary class="cursor-pointer font-medium">{m.requirements()}</summary>
              <Markdown text={readme()} class="mt-3 text-muted-foreground" />
            </details>
          )}
        </Show>
      </form>
      <Show when={confirmDelete() && props.account}>
        {(account) => (
          <ConfirmDialog
            title={m.account_delete_title()}
            text={m.account_delete_question({ name: account().name })}
            confirmLabel={m.delete()}
            onCancel={() => setConfirmDelete(false)}
            onConfirm={async () => {
              await api.deleteAccount(account().id);
              props.onDone();
            }}
          />
        )}
      </Show>
    </Dialog>
  );
};
