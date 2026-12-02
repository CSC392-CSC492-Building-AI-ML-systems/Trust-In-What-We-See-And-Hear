"use client";

// AI-assisted code (written with Claude Code), cited per the CSC398 AI policy.

import { apiFetch } from "@/lib/api-fetch";
import { CircleCheck, LibraryBig, LoaderCircle, Pencil, Plus, Save, Trash2, X } from "lucide-react";
import { type SubmitEvent, useEffect, useState } from "react";

const CATEGORIES = {
  grandparent_emergency: "Family or friend emergency",
  executive_impersonation: "Executive impersonation",
  bank_fraud_alert: "Bank fraud alert",
  government_agency: "Government agency",
  tech_support: "Tech support",
  romance: "Romance",
  prize_lottery: "Prize or lottery",
  other: "Other",
};
const DIFFICULTIES = { easy: "Easy", medium: "Medium", hard: "Hard" };

// The system prompt's scam type, and the tone and story for the caller.
const PROMPT_STYLES: Record<keyof typeof CATEGORIES, { type: string; style: string }> = {
  grandparent_emergency: { type: "family or friend emergency scam", style: "Be distressed, describe a sudden emergency" },
  executive_impersonation: { type: "executive-impersonation scam", style: "Be authoritative, describe a confidential work matter" },
  bank_fraud_alert: { type: "bank-impersonation scam", style: "Be calm but urgent, describe suspicious account activity" },
  government_agency: { type: "government-impersonation scam", style: "Be stern and official, describe an urgent legal or tax problem" },
  tech_support: { type: "tech-support scam", style: "Be patient and technical, describe a serious device problem" },
  romance: { type: "romance scam", style: "Be warm and affectionate, describe a personal crisis" },
  prize_lottery: { type: "prize scam", style: "Be upbeat, describe an unexpected prize" },
  other: { type: "phone scam", style: "Be persuasive, describe the situation in this scenario" },
};

type Scenario = {
  id: string;
  built_in: boolean;
  title: string;
  category: keyof typeof CATEGORIES;
  difficulty: keyof typeof DIFFICULTIES;
  description: string;
  ask: string | null;
  system_prompt: string | null;
  red_flags: string[];
};

type ScenarioValues = Omit<Scenario, "id" | "built_in" | "system_prompt">;

type ApiError = { detail?: { message?: string } };

const API_URL = process.env.NEXT_PUBLIC_API_URL;
const SCENARIOS_URL = `${API_URL}/api/v1/scenarios`;
const PAGE_SIZE = 100;

// The API's limits (backend/app/modules/scenarios/schemas.py).
const MAX_TITLE = 80;
const MAX_DESCRIPTION = 500;
const MAX_ASK = 160;
const MAX_RED_FLAGS = 6;
const MAX_RED_FLAG = 40;

async function checkResponse(response: Response): Promise<Response> {
  if (response.ok) return response;
  const error = await response.json().catch(() => null) as ApiError | null;
  throw new Error(error?.detail?.message ?? `Request failed (${response.status}).`);
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && !(error instanceof TypeError) ? error.message : fallback;
}

async function fetchScenarios(): Promise<Scenario[]> {
  if (!API_URL) throw new Error("NEXT_PUBLIC_API_URL is not configured.");
  const response = await apiFetch(`${SCENARIOS_URL}?limit=${PAGE_SIZE}&offset=0`, "GET");
  const page = await (await checkResponse(response)).json() as { items: Scenario[] };
  return page.items;
}

function buildSystemPrompt({ category, title, ask }: ScenarioValues): string {
  const { type, style } = PROMPT_STYLES[category];
  const story = category === "other" ? `${style} (“${title}”)` : style;
  const request = (ask ?? "").replace(/[.!?\s]+$/, "");
  return `Run a safe educational ${type} simulation. ${story}, and make this fictional request: “${request}”. `
    + "Do not collect genuine sensitive information or provide real payment destinations.";
}

/** Whether this page wrote the prompt (it used to save just the description). */
function hasGeneratedPrompt(scenario: Scenario): boolean {
  return scenario.system_prompt === buildSystemPrompt(scenario)
    || scenario.system_prompt === scenario.description;
}

function readForm(form: HTMLFormElement): ScenarioValues {
  const formData = new FormData(form);
  const text = (name: string) => String(formData.get(name) ?? "").trim();
  return {
    title: text("title"),
    category: text("category") as Scenario["category"],
    difficulty: text("difficulty") as Scenario["difficulty"],
    description: text("description"),
    ask: text("ask"),
    red_flags: text("red_flags").split("\n").map((flag) => flag.trim()).filter(Boolean),
  };
}

function validate(values: ScenarioValues): string {
  if (!values.title || !values.description || !values.ask) {
    return "Enter a title, what happened and what the caller asks for.";
  }
  if (values.red_flags.length > MAX_RED_FLAGS) {
    return `Enter at most ${MAX_RED_FLAGS} red flags.`;
  }
  if (values.red_flags.some((flag) => flag.length > MAX_RED_FLAG)) {
    return `Keep each red flag to ${MAX_RED_FLAG} characters or fewer.`;
  }
  return "";
}

export function ScenariosPanel() {
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [editing, setEditing] = useState<Scenario | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "loaded" | "failed">("loading");
  // "save", or the ID of the scenario being deleted.
  const [busyAction, setBusyAction] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const isBusy = busyAction !== "";

  useEffect(() => {
    if (loadState !== "loading") return;
    let active = true;

    void fetchScenarios()
      .then((items) => {
        if (!active) return;
        setScenarios(items);
        setLoadState("loaded");
      })
      .catch((loadError: unknown) => {
        if (!active) return;
        setError(errorMessage(loadError, "Unable to load scenarios."));
        setLoadState("failed");
      });

    return () => { active = false; };
  }, [loadState]);

  function retryLoad() {
    setError("");
    setLoadState("loading");
  }

  function startEditing(scenario: Scenario | null) {
    setError("");
    setNotice("");
    setEditing(scenario);
    if (scenario) window.scrollTo({ top: 0 });
  }

  async function saveScenario(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = readForm(form);
    const problem = validate(values);
    setNotice("");
    setError(problem);
    if (problem) return;

    setBusyAction("save");
    try {
      // Calls don't use system_prompt yet. Edits keep a custom one set through the API.
      const body = !editing || hasGeneratedPrompt(editing)
        ? { ...values, system_prompt: buildSystemPrompt(values) }
        : values;
      const response = editing
        ? await apiFetch(`${SCENARIOS_URL}/${editing.id}`, "PUT", body)
        : await apiFetch(SCENARIOS_URL, "POST", body);
      const saved = await (await checkResponse(response)).json() as Scenario;

      if (editing) {
        setScenarios((current) => current.map((item) => (item.id === saved.id ? saved : item)));
        setEditing(null);
      } else {
        setScenarios((current) => [...current, saved]);
        form.reset();
      }
      setNotice(`“${saved.title}” was ${editing ? "updated" : "created"}.`);
    } catch (saveError) {
      setError(errorMessage(saveError, "Unable to save the scenario. Please try again."));
    } finally {
      setBusyAction("");
    }
  }

  async function deleteScenario(scenario: Scenario) {
    if (!window.confirm(`Delete “${scenario.title}”?`)) return;
    setBusyAction(scenario.id);
    setError("");
    setNotice("");
    try {
      await checkResponse(await apiFetch(`${SCENARIOS_URL}/${scenario.id}`, "DELETE"));
      setScenarios((current) => current.filter((item) => item.id !== scenario.id));
      if (editing?.id === scenario.id) setEditing(null);
      setNotice(`“${scenario.title}” was deleted.`);
    } catch (deleteError) {
      setError(errorMessage(deleteError, "Unable to delete the scenario. Please try again."));
    } finally {
      setBusyAction("");
    }
  }

  return (
    <section className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Practice library</p>
          <h1>Scenarios</h1>
          <p>Create your own scam scenarios to practise with. Only you can see the ones you create.</p>
        </div>
      </header>

      <div className="friends-list-card">
        <div className="friends-add-section">
          <div>
            <h2>{editing ? "Edit scenario" : "Create a scenario"}</h2>
            <p>The caller plays your friend, who is in trouble and needs your help. Describe what happened and what they ask for.</p>
          </div>

          <form key={editing?.id ?? "new"} onSubmit={saveScenario}>
            <fieldset className="scenario-fieldset" disabled={isBusy || loadState !== "loaded"}>
              <div className="onboarding-fields">
                <label className="onboarding-field onboarding-field-wide">
                  <span>Title</span>
                  <div className="onboarding-control">
                    <input name="title" type="text" defaultValue={editing?.title} placeholder="e.g. Stranded at the airport" maxLength={MAX_TITLE} required />
                  </div>
                </label>
                <label className="onboarding-field">
                  <span>Category</span>
                  <div className="onboarding-control">
                    <select name="category" defaultValue={editing?.category ?? ""} required>
                      <option value="" disabled>Select a category</option>
                      {Object.entries(CATEGORIES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </div>
                </label>
                <label className="onboarding-field">
                  <span>Difficulty</span>
                  <div className="onboarding-control">
                    <select name="difficulty" defaultValue={editing?.difficulty ?? "medium"}>
                      {Object.entries(DIFFICULTIES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </div>
                </label>
                <label className="onboarding-field onboarding-field-wide">
                  <span>What happened?</span>
                  <div className="onboarding-control">
                    <textarea name="description" rows={4} defaultValue={editing?.description} placeholder="e.g. Your friend lost their wallet and phone while travelling." maxLength={MAX_DESCRIPTION} required />
                  </div>
                </label>
                <label className="onboarding-field onboarding-field-wide">
                  <span>What does the caller ask for?</span>
                  <div className="onboarding-control">
                    <input name="ask" type="text" defaultValue={editing?.ask ?? ""} placeholder="e.g. Send $300 by e-transfer" maxLength={MAX_ASK} required />
                  </div>
                </label>
                <label className="onboarding-field onboarding-field-wide">
                  <span>Red flags <small>Optional</small></span>
                  <div className="onboarding-control">
                    <textarea name="red_flags" rows={3} defaultValue={editing?.red_flags.join("\n")} placeholder={`One per line, up to ${MAX_RED_FLAGS}, e.g. urgency`} />
                  </div>
                </label>
              </div>

              <div className="onboarding-actions scenario-actions">
                {editing && <button className="scenario-cancel" type="button" onClick={() => startEditing(null)}>Cancel</button>}
                <button type="submit">
                  {busyAction === "save" ? <LoaderCircle className="spin" aria-hidden="true" /> : editing ? <Save aria-hidden="true" /> : <Plus aria-hidden="true" />}
                  {busyAction === "save" ? "Saving…" : editing ? "Save changes" : "Create scenario"}
                </button>
              </div>
            </fieldset>
          </form>

          {error && (
            <div className="friends-alert friends-alert-error scenario-alert" role="alert">
              <X aria-hidden="true" /><p>{error}</p>
              {loadState === "failed" && <button type="button" onClick={retryLoad}>Try again</button>}
            </div>
          )}
          {notice && <div className="friends-alert friends-alert-success scenario-alert" role="status"><CircleCheck aria-hidden="true" /><p>{notice}</p></div>}
        </div>

        {loadState === "loading" ? (
          <div className="friends-empty"><LoaderCircle className="spin" aria-hidden="true" /><h2>Loading scenarios…</h2></div>
        ) : loadState === "loaded" && (scenarios.length ? (
          <div className="friends-rows">{scenarios.map((scenario) => (
            <article className="friend-row" key={scenario.id}>
              <div className="friend-avatar"><LibraryBig aria-hidden="true" /></div>
              <div className="friend-identity">
                <div><h2>{scenario.title}</h2></div>
                <p>{CATEGORIES[scenario.category]} · {DIFFICULTIES[scenario.difficulty]}</p>
                <small>{scenario.description}</small>
              </div>
              {/* Changing a built-in scenario returns 403, and apiFetch signs the user out on any 403. */}
              {scenario.built_in ? <span className="pending-badge">Built-in</span> : (
                <div className="friend-actions">
                  <button className="friend-secondary-action" type="button" aria-label={`Edit ${scenario.title}`} onClick={() => startEditing(scenario)} disabled={isBusy}><Pencil aria-hidden="true" />Edit</button>
                  <button className="friend-secondary-action" type="button" aria-label={`Delete ${scenario.title}`} onClick={() => void deleteScenario(scenario)} disabled={isBusy}><Trash2 aria-hidden="true" />{busyAction === scenario.id ? "Deleting…" : "Delete"}</button>
                </div>
              )}
            </article>
          ))}</div>
        ) : (
          <div className="friends-empty"><span><LibraryBig aria-hidden="true" /></span><h2>No scenarios yet</h2><p>Create your first scenario with the form above.</p></div>
        ))}
      </div>
    </section>
  );
}
