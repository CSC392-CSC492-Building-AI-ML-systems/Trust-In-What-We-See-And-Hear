"use client";

import { ArrowRight, ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api-fetch";
import {
    buildOnboardingAnswers,
    buildProfileFields,
    noteFieldName,
    parseSavedAnswer,
    ONBOARDING_QUESTIONS,
    type OnboardingQuestion,
    usernameFromName,
    withRandomSuffix,
} from "@/lib/onboarding";
import {
    clearPrivacyPolicyAcceptance,
    hasAcceptedPrivacyPolicy,
} from "@/lib/privacy-policy";
import { createClient } from "@/lib/supabase/client";

const API_URL = process.env.NEXT_PUBLIC_API_URL;
const MAX_USERNAME_ATTEMPTS = 5;

type MaybeNames = {
    first_name?: unknown;
    last_name?: unknown;
};

type SavedAnswers = Record<string, unknown>;

async function getSignUpNames() {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();

    const metadata = (user?.user_metadata ?? {}) as
        MaybeNames & { display_name?: MaybeNames };

    const names = metadata.display_name ?? metadata;

    return {
        firstName:
            typeof names.first_name === "string" ? names.first_name : "",
        lastName:
            typeof names.last_name === "string" ? names.last_name : "",
    };
}

async function errorCode(response: Response): Promise<string | undefined> {
    try {
        const body = await response.json();
        return body?.detail?.code;
    } catch {
        return undefined;
    }
}

function getSavedAnswers(data: any): SavedAnswers {
    return data.answers ?? data.onboarding_answers ?? {};
}

export function OnboardingForm({ isEditing = false, onFinish,}: { isEditing?: boolean; onFinish: () => void;}) {
    const router = useRouter();

    const [isContinuing, setIsContinuing] = useState(false);
    const [isLoading, setIsLoading] = useState(isEditing);
    const [error, setError] = useState("");
    const [savedAnswers, setSavedAnswers] = useState<SavedAnswers>({});
    const [savedProfile, setSavedProfile] = useState<Record<string, unknown>>({});

    // Load the previously saved answers when editing.
    useEffect(() => {
        if (!isEditing) return;

        async function loadAnswers() {
            try {
                const response = await apiFetch(`${API_URL}/api/v1/users/me`, "GET" );

                if (!response.ok) { throw new Error("Unable to load profile."); }

                const data = await response.json();

                setSavedProfile(data);
                setSavedAnswers(getSavedAnswers(data));
            }
            catch (error) { setError("Unable to load your previous answers."); }
            finally { setIsLoading(false); }
        }

        loadAnswers();
    }, [isEditing]);

    async function handleSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();

        setError("");
        setIsContinuing(true);

        try {
            if (!API_URL) {
                throw new Error("NEXT_PUBLIC_API_URL is not configured.");
            }

            if (!isEditing && !hasAcceptedPrivacyPolicy()) {
                router.replace("/onboarding/privacy");
                return;
            }

            const formData = new FormData(event.currentTarget);
            const answers = buildOnboardingAnswers(formData);
            const profileFields = buildProfileFields(formData);

            if (isEditing) {
                console.log("Submitting profile update");
                console.log("Editing mode:", isEditing);
                console.log("Answer keys:", Object.keys(answers));
                const response = await apiFetch(
                    `${API_URL}/api/v1/users/me`,
                    "PATCH",
                    {
                        ...profileFields,
                        onboarding_answers: answers,
                    }
                );

                if (!response.ok) {
                    throw new Error("Unable to update profile.");
                }

                onFinish();
                router.refresh();
                return;
            }
            else {
                // Create the profile during initial onboarding.
                const { firstName, lastName } = await getSignUpNames();
                const baseUsername = usernameFromName(firstName, lastName);

                let username = baseUsername;
                let created = false;
                let profileAlreadyExists = false;

                for (
                    let attempt = 0;
                    attempt < MAX_USERNAME_ATTEMPTS && !created;
                    attempt++
                ) {
                    const response = await apiFetch(
                        `${API_URL}/api/v1/users/me/onboarding`,
                        "POST",
                        {
                            username,
                            accept_privacy_policy: true,
                            answers,
                        }
                    );

                    if (response.ok) {
                        created = true;
                        break;
                    }

                    const code = await errorCode(response);

                    if (code === "username_taken") {
                        username = withRandomSuffix(baseUsername);
                        continue;
                    }

                    if (code === "profile_exists") {
                        created = true;
                        profileAlreadyExists = true;
                        break;
                    }

                    if (code === "invalid_names") {
                        throw new Error(
                            "Your account is missing a first or last name. Please contact support."
                        );
                    }

                    throw new Error(
                        "We couldn't save your answers. Please try again."
                    );
                }

                if (!created) {
                    throw new Error(
                        "We couldn't create your username. Please try again."
                    );
                }

                // If the profile already existed, update its answers instead.
                if (profileAlreadyExists) {
                    const response = await apiFetch(
                        `${API_URL}/api/v1/users/me/onboarding`,
                        "PATCH",
                        { answers }
                    );

                    if (!response.ok) {
                        throw new Error(
                            "We couldn't update your existing answers."
                        );
                    }
                }
            }

            // Save fields stored separately in the users table.
            if (Object.keys(profileFields).length > 0) {
                const response = await apiFetch(
                    `${API_URL}/api/v1/users/me`,
                    "PATCH",
                    profileFields
                );

                if (!response.ok) {
                    throw new Error(
                        "We couldn't save your profile information."
                    );
                }
            }

            if (isEditing) {
                // Stay on the profile page.
                router.refresh();
            } else {
                clearPrivacyPolicyAcceptance();
                router.replace("/verify-identity");
                router.refresh();
            }
        } catch (ex) {
            setError(
                ex instanceof Error && !(ex instanceof TypeError)
                    ? ex.message
                    : "Unable to reach the server. Please try again."
            );

            setIsContinuing(false);
        }
    }

    if (isLoading) {
        return <p>Loading your saved answers...</p>;
    }

    return (
        <form className="onboarding-card" onSubmit={handleSubmit}>
            <div className="onboarding-fields">
                {ONBOARDING_QUESTIONS.map((question) => (
                    <QuestionField
                        key={question.id}
                        question={question}
                        answers={savedAnswers}
                        savedProfile={savedProfile}
                    />
                ))}
            </div>

            {!isEditing && (
                <div className="onboarding-privacy">
                    <ShieldCheck aria-hidden="true" />
                    <div>
                        <strong>Your privacy matters</strong>
                        <p>
                            Your answers are used to personalize your training
                            and may be shared with the AI caller in your own
                            practice calls. You can skip any question marked
                            Optional.
                        </p>
                    </div>
                </div>
            )}

            {error && (
                <p className="onboarding-error" role="alert">
                    {error}
                </p>
            )}

            <div className="onboarding-actions">
                <div className="spacing">
                <button type="submit">
                    {isContinuing ? "Canceling..." : isEditing ? "Cancel" : "Cancel & Retract"}
                </button>
                </div>
                <button type="submit" disabled={isContinuing}>
                    {isContinuing
                        ? "Saving..."
                        : isEditing
                            ? "Save Changes"
                            : "Save & Continue"}
                    <ArrowRight aria-hidden="true" />
                </button>
            </div>
        </form>
    );
}

function QuestionField({
                           question,
                           answers,
                           savedProfile,
                       }: {
    question: OnboardingQuestion;
    answers: SavedAnswers;
    savedProfile: Record<string, unknown>;
}) {
    const Icon = question.icon;

    const className =
        `onboarding-field${question.wide ? " onboarding-field-wide" : ""}`;

    const heading = (
        <>
            {question.label}
            {!question.required && <small>Optional</small>}
        </>
    );

    const parsedAnswer = parseSavedAnswer(
        question.profileField
            ? savedProfile[question.profileField]
            : answers[question.id]
    );

    const savedValue = question.profileField
        ? savedProfile[question.profileField]
        : answers[question.id];

    const savedNote = answers[noteFieldName(question)];

    if (question.kind === "multiselect") {
        const selectedOptions = Array.isArray(savedValue)
            ? savedValue.filter((value) =>
                question.options.some((option) => option.value === value)
            )
            : [];

        const savedNote = Array.isArray(savedValue)
            ? savedValue.find((value) =>
            !question.options.some((option) => option.value === value)
        ) ?? ""
            : "";

        return (
            <fieldset className={className}>
                <legend>{heading}</legend>

                <div className="onboarding-options">
                    {question.options.map((option) => (
                        <label
                            className="onboarding-option"
                            key={option.value}
                        >
                            <input
                                type="checkbox"
                                name={question.id}
                                value={option.value}
                                defaultChecked={selectedOptions.includes(
                                    option.value
                                )}
                            />
                            <span>{option.label}</span>
                        </label>
                    ))}
                </div>

                {question.note && (
                    <NoteInput
                        question={question}
                        note={question.note}
                        defaultValue={typeof savedNote === "string" ? savedNote : ""}
                    />
                )}
            </fieldset>
        );
    }

    if (question.kind !== "select") {
        return (
            <label className={className}>
                <span>{heading}</span>

                <LimitedInput
                    icon={Icon}
                    name={question.id}
                    label={`question.label{question.required ? "" : " (optional)"}`}
                    placeholder={question.placeholder}
                    maxLength={question.maxLength}
                    required={question.required}
                    defaultValue={
                        Array.isArray(savedValue)
                            ? savedValue.join(", ")
                            : typeof savedValue === "string"
                                ? savedValue
                                : ""
                    }
                />
            </label>
        );
    }

    const savedSelectValue =
        typeof savedValue === "string"
            ? savedValue.match(/^(.*?)\s+\((.*)\)$/)
            : null;

    const selectedValue = savedSelectValue ? savedSelectValue[1] : savedValue;
    const savedSelectNote = savedSelectValue ? savedSelectValue[2] : "";

    const field = (
        <label className={className}>
            <span>{heading}</span>

            <div className="onboarding-control">
                <Icon aria-hidden="true" />

                <select
                    name={question.id}
                    defaultValue={typeof selectedValue === "string" ? selectedValue : ""}
                    required={question.required}>
                    <option
                        value=""
                        disabled={question.required}>
                        {question.placeholder}
                    </option>

                    {question.options.map((option) => (
                        <option
                            key={option.value}
                            value={option.value}>
                            {option.label}
                        </option>
                    ))}
                </select>
            </div>
        </label>
    );

    if (!question.note) return field;

    return (
        <div
            className={`onboarding-question${question.wide ? " onboarding-field-wide" : ""}`}>
            {field}
            <NoteInput
                question={question}
                note={question.note}
                defaultValue={savedSelectNote}/>
        </div>
    );
}

function NoteInput({
                       question,
                       note,
                       defaultValue,
                   }: {
    question: OnboardingQuestion;
    note: { placeholder: string; maxLength: number };
    defaultValue?: unknown;
}) {
    return (
        <LimitedInput
            name={noteFieldName(question)}
            label={`${question.label}: short description (optional)`}
            placeholder={note.placeholder}
            maxLength={note.maxLength}
            defaultValue={defaultValue}
        />
    );
}

/** A text input that shows a message once its character limit is reached. */
function LimitedInput({
                          icon: Icon,
                          name,
                          label,
                          placeholder,
                          maxLength,
                          required,
                          defaultValue,
                      }: {
    icon?: OnboardingQuestion["icon"];
    name: string;
    label: string;
    placeholder: string;
    maxLength: number;
    required?: boolean;
    defaultValue?: unknown;
}) {
    const [atLimit, setAtLimit] = useState(
        typeof defaultValue === "string" &&
        defaultValue.length >= maxLength
    );

    return (
        <div className="onboarding-limited">
            <div
                className={`onboarding-control${atLimit ? " onboarding-control-limit" : ""}`}>
                {Icon && <Icon aria-hidden="true" />}

                <input
                    name={name}
                    type="text"
                    aria-label={label}
                    placeholder={placeholder}
                    maxLength={maxLength}
                    required={required}
                    defaultValue={
                        typeof defaultValue === "string"
                            ? defaultValue
                            : ""
                    }
                    onChange={(event) =>
                        setAtLimit(
                            event.target.value.length >= maxLength
                        )
                    }
                />
            </div>

            {atLimit && (
                <p className="onboarding-limit-message" role="alert">
                    Character limit reached ({maxLength}/{maxLength})
                </p>
            )}
        </div>
    );
}


/*

AI-assisted code (written with ChatGPT), cited per the CSC398 AI policy.

*/