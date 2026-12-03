import {
  Baby,
  Briefcase,
  Building2,
  CalendarDays,
  Coffee,
  Globe,
  GraduationCap,
  History,
  Languages,
  type LucideIcon,
  MapPin,
  MonitorSmartphone,
  PawPrint,
  ShieldCheck,
  ShoppingCart,
  Smartphone,
  Tag,
  Trophy,
  User,
  Utensils,
  Wallet,
} from "lucide-react";

/*
 * Onboarding questions and the helpers that turn the form into API request bodies.
 *
 * To add a question, add an entry to ONBOARDING_QUESTIONS. The form renders it
 * and its answer is saved automatically:
 * - Answers are stored in `users.onboarding_answers` under the question's `id`.
 * - A question with `profileField` is saved to that `users` column instead
 *   (through PATCH /api/v1/users/me), not into the answers JSON.
 * - A question's `note` is an optional short description, saved in the same answer.
 *
 * Keep each answer within 100 characters: the call context cuts off longer ones.
 *
 * AI-assisted code (written with Claude Code), cited per the CSC398 AI policy.
 */

type Option = { value: string; label: string };
type Note = { placeholder: string; maxLength: number };

type BaseQuestion = {
  id: string;
  label: string;
  icon: LucideIcon;
  required: boolean;
  /** Saves the answer to this `users` column instead of `onboarding_answers`. */
  profileField?: "preferred_language";
  /** Spans the full width of the form. */
  wide?: boolean;
};

export type OnboardingQuestion =
  // With a note, stored as "value (note)".
  | (BaseQuestion & { kind: "select"; placeholder: string; options: Option[]; note?: Note })
  // Free text, stored as a string.
  | (BaseQuestion & { kind: "text"; placeholder: string; maxLength: number })
  // Comma-separated text, stored as an array of strings.
  | (BaseQuestion & { kind: "list"; placeholder: string; maxLength: number })
  // Checkboxes, stored as an array of the selected values, then the note if there is one.
  | (BaseQuestion & { kind: "multiselect"; options: Option[]; note?: Note });

export const ONBOARDING_QUESTIONS: OnboardingQuestion[] = [
  {
    id: "age_range",
    kind: "select",
    label: "Age range",
    icon: CalendarDays,
    required: true,
    placeholder: "Select your age range",
    options: [
      { value: "under-18", label: "Under 18" },
      { value: "18-24", label: "18–24" },
      { value: "25-34", label: "25–34" },
      { value: "35-49", label: "35–49" },
      { value: "50-64", label: "50–64" },
      { value: "65-plus", label: "65+" },
    ],
  },
  {
    id: "tech_literacy",
    kind: "select",
    label: "Comfort with technology",
    icon: MonitorSmartphone,
    required: true,
    placeholder: "How comfortable are you online?",
    options: [
      { value: "beginner", label: "Beginner — I use a few apps and need help sometimes" },
      { value: "comfortable", label: "Comfortable — I use email, apps and social media daily" },
      { value: "advanced", label: "Advanced — I'm very confident with technology" },
    ],
    note: { placeholder: "e.g. my kids help with updates", maxLength: 40 },
  },
  {
    id: "preferred_language",
    kind: "select",
    label: "Preferred language",
    icon: Languages,
    required: true,
    profileField: "preferred_language",
    placeholder: "Select a language",
    // Values are language tags (e.g. `en`, `fr-CA`), as the API requires.
    options: [
      { value: "en", label: "English" },
      { value: "fr", label: "Français" },
      { value: "es", label: "Español" },
      { value: "pt", label: "Português" },
      { value: "zh", label: "中文" },
      { value: "ar", label: "العربية" },
      { value: "hi", label: "हिन्दी" },
      { value: "pa", label: "ਪੰਜਾਬੀ" },
      { value: "ur", label: "اردو" },
      { value: "tl", label: "Tagalog" },
    ],
  },
  {
    id: "industry",
    kind: "select",
    label: "Industry",
    icon: Briefcase,
    required: false,
    placeholder: "Select your industry",
    options: [
      { value: "arts", label: "Arts & media" },
      { value: "technology", label: "Technology" },
      { value: "engineering", label: "Engineering" },
      { value: "science", label: "Science & research" },
      { value: "healthcare", label: "Healthcare" },
      { value: "education", label: "Education" },
      { value: "finance", label: "Finance & business" },
      { value: "trades", label: "Trades & services" },
      { value: "student", label: "Student" },
      { value: "retired", label: "Retired" },
      { value: "other", label: "Other" },
    ],
    note: { placeholder: "e.g. front desk at a clinic", maxLength: 40 },
  },
  {
    id: "employer",
    kind: "text",
    label: "What company do you work at?",
    icon: Building2,
    required: false,
    placeholder: "e.g. a local bank, part-time",
    maxLength: 60,
  },
  {
    id: "past_employers",
    kind: "text",
    label: "Company history",
    icon: History,
    required: false,
    placeholder: "Where have you worked before?",
    maxLength: 60,
  },
  {
    id: "income_range",
    kind: "select",
    label: "Annual income range",
    icon: Wallet,
    required: false,
    placeholder: "Select a range",
    options: [
      { value: "student", label: "Student" },
      { value: "under-25k", label: "Under $25,000" },
      { value: "25k-50k", label: "$25,000–$50,000" },
      { value: "50k-100k", label: "$50,000–$100,000" },
      { value: "100k-150k", label: "$100,000–$150,000" },
      { value: "over-150k", label: "Over $150,000" },
    ],
  },
  {
    id: "education",
    kind: "text",
    label: "Education history",
    icon: GraduationCap,
    required: false,
    wide: true,
    placeholder: "Middle school, high school, university, etc.",
    maxLength: 80,
  },
  {
    id: "activities",
    kind: "text",
    label: "Clubs and extracurriculars",
    icon: Trophy,
    required: false,
    placeholder: "e.g. chess club, weekend soccer",
    maxLength: 60,
  },
  {
    id: "city",
    kind: "text",
    label: "City",
    icon: MapPin,
    required: false,
    placeholder: "e.g. Toronto",
    maxLength: 40,
  },
  {
    id: "ethnicity",
    kind: "text",
    label: "Ethnicity",
    icon: Globe,
    required: false,
    placeholder: "Describe in your own words",
    maxLength: 40,
  },
  {
    id: "gender",
    kind: "select",
    label: "Gender",
    icon: User,
    required: false,
    placeholder: "Select your gender",
    options: [
      { value: "woman", label: "Woman" },
      { value: "man", label: "Man" },
      { value: "non-binary", label: "Non-binary" },
      { value: "other", label: "Other" },
    ],
    note: { placeholder: "Describe in your own words", maxLength: 40 },
  },
  {
    id: "going_out",
    kind: "select",
    label: "Do you go out a lot?",
    icon: Coffee,
    required: false,
    placeholder: "Select how often",
    options: [
      { value: "rarely", label: "Rarely" },
      { value: "sometimes", label: "Sometimes" },
      { value: "often", label: "Often" },
    ],
    note: { placeholder: "e.g. mostly weekend dinners", maxLength: 40 },
  },
  {
    id: "online_spending",
    kind: "select",
    label: "How often do you shop online?",
    icon: ShoppingCart,
    required: false,
    placeholder: "Select how often",
    options: [
      { value: "rarely", label: "Rarely" },
      { value: "monthly", label: "Monthly" },
      { value: "weekly", label: "Weekly" },
      { value: "daily", label: "Daily" },
    ],
    note: { placeholder: "e.g. clothes and food delivery", maxLength: 40 },
  },
  {
    id: "scam_caution",
    kind: "select",
    label: "How cautious are you about unexpected calls?",
    icon: ShieldCheck,
    required: false,
    placeholder: "Select the closest match",
    options: [
      { value: "trusting", label: "Trusting — I usually take people at their word" },
      { value: "balanced", label: "Balanced — it depends on the situation" },
      { value: "cautious", label: "Cautious — I often double-check" },
      { value: "very-cautious", label: "Very cautious — I assume it could be a scam" },
    ],
    note: { placeholder: "e.g. I never answer unknown numbers", maxLength: 40 },
  },
  {
    id: "favourite_places",
    kind: "text",
    label: "Places you go often",
    icon: Utensils,
    required: false,
    placeholder: "e.g. restaurants, cafés, gyms",
    maxLength: 60,
  },
  {
    id: "pets",
    kind: "text",
    label: "Pets",
    icon: PawPrint,
    required: false,
    placeholder: "e.g. one dog and two cats",
    maxLength: 40,
  },
  {
    id: "children",
    kind: "text",
    label: "Children",
    icon: Baby,
    required: false,
    placeholder: "Number and ages only, no names",
    maxLength: 40,
  },
  {
    id: "apps_used",
    kind: "multiselect",
    label: "What apps do you use?",
    icon: Smartphone,
    required: false,
    wide: true,
    options: [
      { value: "whatsapp", label: "WhatsApp" },
      { value: "facebook", label: "Facebook" },
      { value: "instagram", label: "Instagram" },
      { value: "tiktok", label: "TikTok" },
      { value: "youtube", label: "YouTube" },
      { value: "snapchat", label: "Snapchat" },
      { value: "discord", label: "Discord" },
    ],
    note: { placeholder: "Other apps", maxLength: 30 },
  },
  {
    id: "interests",
    kind: "list",
    label: "Interests",
    icon: Tag,
    required: false,
    wide: true,
    placeholder: "e.g. technology, travel, shopping",
    maxLength: 65,
  },
];

export type OnboardingAnswers = Record<string, string | string[]>;
export type ProfileFields = Partial<Record<NonNullable<BaseQuestion["profileField"]>, string>>;

/** The form field name of a question's note. */
export function noteFieldName(question: OnboardingQuestion): string {
  return `${question.id}_note`;
}

function readAnswer(question: OnboardingQuestion, formData: FormData): string | string[] | null {
  const note = String(formData.get(noteFieldName(question)) ?? "").trim();
  switch (question.kind) {
    case "select": {
      const value = String(formData.get(question.id) ?? "").trim();
      if (value && note) return `${value} (${note})`;
      return value || note || null;
    }
    case "text": {
      const value = String(formData.get(question.id) ?? "").trim();
      return value || null;
    }
    case "list": {
      const items = String(formData.get(question.id) ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      return items.length ? items : null;
    }
    case "multiselect": {
      const values = formData.getAll(question.id).map(String);
      if (note) values.push(note);
      return values.length ? values : null;
    }
  }
}

/**
 * The answers to store in `users.onboarding_answers`.
 * Unanswered optional questions are left out rather than stored as "" or [].
 * Returns `{}` (never null) when nothing was answered: the API requires an object.
 */
export function buildOnboardingAnswers(formData: FormData): OnboardingAnswers {
  const answers: OnboardingAnswers = {};
  for (const question of ONBOARDING_QUESTIONS) {
    if (question.profileField) continue;
    const answer = readAnswer(question, formData);
    if (answer !== null) answers[question.id] = answer;
  }
  return answers;
}

/** The answers that are saved to `users` columns rather than the answers JSON. */
export function buildProfileFields(formData: FormData): ProfileFields {
  const fields: ProfileFields = {};
  for (const question of ONBOARDING_QUESTIONS) {
    if (!question.profileField) continue;
    const answer = readAnswer(question, formData);
    if (typeof answer === "string") fields[question.profileField] = answer;
  }
  return fields;
}

// The API requires usernames to match ^[a-z0-9_]{3,30}$.
const USERNAME_MAX_LENGTH = 30;
const USERNAME_FALLBACK = "user";

/**
 * Builds a username from the user's name: lowercase letters only, with `_`
 * where spaces were. e.g. "  Zoë O'Brien " -> "zoe_obrien".
 */
export function usernameFromName(firstName: string, lastName: string): string {
  const username = `${firstName} ${lastName}`
    .normalize("NFD") // split accented letters so "ë" becomes "e" + accent
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^a-z_]/g, "")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, USERNAME_MAX_LENGTH)
    .replace(/_$/, "");

  return username.length >= 3 ? username : USERNAME_FALLBACK;
}

/** Adds a random suffix to a taken username, e.g. "alex_morgan" -> "alex_morgan_4821". */
export function withRandomSuffix(username: string): string {
  const suffix = String(Math.floor(1000 + Math.random() * 9000));
  return `${username.slice(0, USERNAME_MAX_LENGTH - suffix.length - 1)}_${suffix}`;
}

// For edit profile
export function parseSavedAnswer(value: unknown): {
  value: string;
  note: string;
} {
  if (typeof value !== "string") {
    return { value: "", note: "" };
  }

  const match = value.match(/^(.*?)\s+\((.*)\)$/);

  if (!match) {
    return { value, note: "" };
  }

  return {
    value: match[1],
    note: match[2],
  };
}
