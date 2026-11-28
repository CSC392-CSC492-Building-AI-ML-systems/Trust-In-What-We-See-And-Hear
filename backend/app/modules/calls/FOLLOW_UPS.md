# Call integration issue drafts

These are local drafts for the two issues requested in PR #7. They have not
been published to GitHub.

## Decide and implement the source of `scenario.ask` (done)

Resolved in KAN-18: `scam_scenarios.ask` (migration 0005), required when a
scenario is created. Built-in scenarios added before it need an ask set before
they can start a call.

The call context requires an explicit `scenario.ask`, but `scam_scenarios` has
no column for it. The call endpoint cannot assemble a valid context until the
team chooses where that request comes from. The parser must not invent a
default money request.

Acceptance criteria:

- Agree on the source of the ask with the scenario and call integration owners.
- Document the mapping and add any necessary schema, API and seed-data changes.
- Test that call assembly supplies the chosen ask and refuses to start the
  agent when it is missing or invalid.

## Decide whose onboarding answers populate call-context `details` (done)

Resolved: every onboarding answer of the target (the user starting the call)
is passed on as stored, each as `<key>: <answer>`. The persona's answers are
never read. See "Trust boundary and integration decisions" in README.md, and
`onboarding_details` in `service.py`.

Why every answer:

- **The onboarding questions are not decided yet.** The form asks only for an
  age range and optional interests, with a note to add more questions "once
  the final set has been decided", and the backend stores the answers as
  free-form JSON with no fixed keys. Choosing fields now would mean revisiting
  the list every time a question changes. Passing every answer keeps calls in
  step with onboarding without that.
- **The answers are the user's own, used for their own training.** The form
  says they are used "only to personalize your training", and a call to the
  user is their training.
- **Only the target's answers.** The persona's would be their data used in
  someone else's training, so they are never read.

What this means:

- **Every question reaches the caller.** That includes `age_range` (so the
  caller can learn that a user is under 18) and any question added later. When
  adding an onboarding question, assume the caller will see the answer; if one
  should not, exclude it in `onboarding_details`.
- **The call context's limits still apply.** At most 8 details (the note about
  the persona takes one), keys cut to 30 characters and values to 100. Long or
  many answers are cut or dropped, with warnings in the logs.
- **The question keys are what the caller sees** (underscores become spaces),
  so keys should be readable (`favourite_sport`, not `q7`).

The call context accepts optional personal facts in `details`. The mapping from
`users.onboarding_answers` is unresolved: the call has both a target (`user_id`)
and a persona (`persona_user_id`). Selecting the wrong person's answers could
give the agent inappropriate personal facts.

Acceptance criteria:

- Agree with the profile and call integration owners whose answers may be used
  and which facts may be passed to the agent.
- Document and implement the mapping after the call authorization checks.
- Test with distinct target/persona answers to verify that only the intended
  facts are included, and cover absent or removed onboarding answers.

AI-assisted documentation (Codex and Claude Code), cited per the CSC398 AI policy.
