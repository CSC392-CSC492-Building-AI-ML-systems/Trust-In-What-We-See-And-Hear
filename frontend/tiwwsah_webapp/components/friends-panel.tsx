"use client";

// AI-assisted code (written with Codex), cited per the CSC398 AI policy.

import { apiFetch } from "@/lib/api-fetch";
import {
  Check,
  BellRing,
  CircleCheck,
  Clock3,
  Flag,
  LoaderCircle,
  MoreHorizontal,
  NotebookPen,
  Search,
  UserMinus,
  UserPlus,
  UsersRound,
  X,
} from "lucide-react";
import { FormEvent, useCallback, useEffect, useState } from "react";

type PublicUser = {
  user_id: string;
  username: string;
  first_name: string;
  last_name: string;
  verified: boolean;
};

type Friend = PublicUser & { friends_since: string; notes: string | null };

type FriendRequest = {
  id: string;
  direction: "incoming" | "outgoing";
  user: PublicUser;
  created_at: string;
};

type ConsentRequest = {
  id: string;
  direction: "incoming" | "outgoing";
  user: PublicUser;
  status: "pending" | "accepted" | "declined" | "revoked";
  requested_at: string;
  responded_at: string | null;
  expires_at: string | null;
  used_at: string | null;
  usable: boolean;
};

type Page<T> = { items: T[]; limit: number; offset: number };
type ApiError = { detail?: { code?: string; message?: string } };
type ReportResponse = {
  id: string;
  reporter_id: string;
  reported_user_id: string;
  reason: string;
  created_at: string;
};
type FriendsTab = "friends" | "incoming" | "outgoing";

const API_URL = process.env.NEXT_PUBLIC_API_URL;
const PAGE_SIZE = 100;

async function readResponse<T>(response: Response): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const error = await response.json().catch(() => null) as ApiError | null;
  throw new Error(error?.detail?.message ?? `Request failed (${response.status}).`);
}

function displayName(user: PublicUser) {
  return `${user.first_name} ${user.last_name}`.trim();
}

function initials(user: PublicUser) {
  return `${user.first_name[0] ?? ""}${user.last_name[0] ?? ""}`.toUpperCase();
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(value));
}

function formatDateTime(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

async function fetchFriendsData() {
  if (!API_URL) throw new Error("NEXT_PUBLIC_API_URL is not configured.");

  const params = `limit=${PAGE_SIZE}&offset=0`;
  const [friendsResponse, incomingResponse, outgoingResponse, consentResponse] = await Promise.all([
    apiFetch(`${API_URL}/api/v1/friends?${params}`, "GET"),
    apiFetch(`${API_URL}/api/v1/friend-requests?direction=incoming&${params}`, "GET"),
    apiFetch(`${API_URL}/api/v1/friend-requests?direction=outgoing&${params}`, "GET"),
    apiFetch(`${API_URL}/api/v1/consents/requests?direction=incoming&${params}`, "GET"),
  ]);

  const [friendsPage, incomingPage, outgoingPage, consentPage] = await Promise.all([
    readResponse<Page<Friend>>(friendsResponse),
    readResponse<Page<FriendRequest>>(incomingResponse),
    readResponse<Page<FriendRequest>>(outgoingResponse),
    readResponse<Page<ConsentRequest>>(consentResponse),
  ]);

  return {
    friends: friendsPage.items,
    incoming: incomingPage.items,
    outgoing: outgoingPage.items,
    consents: consentPage.items,
  };
}

export function FriendsPanel() {
  const [activeTab, setActiveTab] = useState<FriendsTab>("friends");
  const [friends, setFriends] = useState<Friend[]>([]);
  const [incoming, setIncoming] = useState<FriendRequest[]>([]);
  const [outgoing, setOutgoing] = useState<FriendRequest[]>([]);
  const [consents, setConsents] = useState<ConsentRequest[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [busyAction, setBusyAction] = useState("");
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [openConsentId, setOpenConsentId] = useState<string | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [reportingFriend, setReportingFriend] = useState<Friend | null>(null);
  const [reportReason, setReportReason] = useState("");
  const [reportError, setReportError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadFriends = useCallback(async () => {
    setError("");
    setIsLoading(true);

    try {
      const data = await fetchFriendsData();
      setFriends(data.friends);
      setIncoming(data.incoming);
      setOutgoing(data.outgoing);
      setConsents(data.consents);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load friends.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;

    void fetchFriendsData()
      .then((data) => {
        if (!active) return;
        setFriends(data.friends);
        setIncoming(data.incoming);
        setOutgoing(data.outgoing);
        setConsents(data.consents);
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load friends.");
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    return () => { active = false; };
  }, []);

  useEffect(() => {
    function closeMenu(event: PointerEvent) {
      const target = event.target;
      if (target instanceof Element && !target.closest("[data-friend-menu]")) {
        setOpenMenuId(null);
      }
      if (target instanceof Element && !target.closest("[data-consent-popover]")) {
        setOpenConsentId(null);
      }
    }

    function closeMenuWithKeyboard(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpenMenuId(null);
        setOpenConsentId(null);
        setReportingFriend(null);
        setReportReason("");
        setReportError("");
      }
    }

    document.addEventListener("pointerdown", closeMenu);
    document.addEventListener("keydown", closeMenuWithKeyboard);
    return () => {
      document.removeEventListener("pointerdown", closeMenu);
      document.removeEventListener("keydown", closeMenuWithKeyboard);
    };
  }, []);

  async function sendRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!API_URL) return;
    const form = event.currentTarget;
    const username = String(new FormData(form).get("username")).trim();
    if (!username) return;

    setBusyAction("send");
    setError("");
    setNotice("");
    try {
      const response = await apiFetch(`${API_URL}/api/v1/friend-requests`, "POST", { username });
      const request = await readResponse<FriendRequest>(response);
      setOutgoing((current) => [request, ...current]);
      setNotice(`Friend request sent to @${request.user.username}.`);
      setActiveTab("outgoing");
      form.reset();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to send request.");
    } finally {
      setBusyAction("");
    }
  }

  async function acceptRequest(request: FriendRequest) {
    if (!API_URL) return;
    setBusyAction(`accept:${request.id}`);
    setError("");
    setNotice("");
    try {
      const response = await apiFetch(`${API_URL}/api/v1/friend-requests/${request.id}/accept`, "POST");
      const friend = await readResponse<Friend>(response);
      setIncoming((current) => current.filter((item) => item.id !== request.id));
      setFriends((current) => [friend, ...current]);
      setNotice(`${displayName(friend)} is now your friend.`);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to accept request.");
    } finally {
      setBusyAction("");
    }
  }

  async function declineRequest(request: FriendRequest) {
    if (!API_URL) return;
    setBusyAction(`decline:${request.id}`);
    setError("");
    setNotice("");
    try {
      const response = await apiFetch(`${API_URL}/api/v1/friend-requests/${request.id}/decline`, "POST");
      if (!response.ok) await readResponse<never>(response);
      setIncoming((current) => current.filter((item) => item.id !== request.id));
      setNotice(`Request from @${request.user.username} declined.`);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to decline request.");
    } finally {
      setBusyAction("");
    }
  }

  async function removeFriend(friend: Friend) {
    if (!API_URL || !window.confirm(`Remove ${displayName(friend)} from your friends?`)) return;
    setBusyAction(`remove:${friend.user_id}`);
    setError("");
    setNotice("");
    try {
      const response = await apiFetch(`${API_URL}/api/v1/friends/${friend.user_id}`, "DELETE");
      if (!response.ok) await readResponse<never>(response);
      setFriends((current) => current.filter((item) => item.user_id !== friend.user_id));
      setNotice(`${displayName(friend)} was removed from your friends.`);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to remove friend.");
    } finally {
      setBusyAction("");
    }
  }

  async function saveFriendNote(event: FormEvent<HTMLFormElement>, friend: Friend) {
    event.preventDefault();
    if (!API_URL) return;
    setBusyAction(`note:${friend.user_id}`);
    setError("");
    setNotice("");
    try {
      const response = await apiFetch(`${API_URL}/api/v1/friends/${friend.user_id}/notes`, "PUT", {
        notes: noteDraft.trim() || null,
      });
      const updated = await readResponse<Friend>(response);
      setFriends((current) => current.map((item) => item.user_id === updated.user_id ? updated : item));
      setEditingNoteId(null);
      setNoteDraft("");
      setNotice(updated.notes ? `Private note saved for ${displayName(updated)}.` : `Private note cleared for ${displayName(updated)}.`);
    } catch (noteError) {
      setError(noteError instanceof Error ? noteError.message : "Unable to save the private note.");
    } finally {
      setBusyAction("");
    }
  }

  async function submitFriendReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reportingFriend || !reportReason.trim()) return;
    if (!API_URL) {
      setReportError("NEXT_PUBLIC_API_URL is not configured.");
      return;
    }
    setBusyAction(`report:${reportingFriend.user_id}`);
    setReportError("");
    setNotice("");

    try {
      const response = await apiFetch(`${API_URL}/api/v1/reports`, "POST", {
        reported_user_id: reportingFriend.user_id,
        reason: reportReason.trim(),
      });
      await readResponse<ReportResponse>(response);
      setNotice(`Your report about ${displayName(reportingFriend)} was submitted.`);
      setReportingFriend(null);
      setReportReason("");
      setReportError("");
    } catch (reportRequestError) {
      setReportError(reportRequestError instanceof Error ? reportRequestError.message : "Unable to submit this report.");
    } finally {
      setBusyAction("");
    }
  }

  async function respondToConsent(request: ConsentRequest, action: "accept" | "decline") {
    if (!API_URL) return;
    setBusyAction(`${action}-consent:${request.id}`);
    setError("");
    setNotice("");
    try {
      const response = await apiFetch(`${API_URL}/api/v1/consents/${request.id}/${action}`, "POST");
      await readResponse<ConsentRequest>(response);
      setConsents((current) => current.filter((item) => item.id !== request.id));
      setOpenConsentId(null);
      setNotice(`${action === "accept" ? "Consent granted to" : "Consent request declined from"} ${displayName(request.user)}.`);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : `Unable to ${action} consent request.`);
    } finally {
      setBusyAction("");
    }
  }

  const tabs: Array<{ id: FriendsTab; label: string; count: number }> = [
    { id: "friends", label: "Friends", count: friends.length },
    { id: "incoming", label: "Incoming", count: incoming.length },
    { id: "outgoing", label: "Sent", count: outgoing.length },
  ];
  const consentByFriendId = new Map(consents.map((request) => [request.user.user_id, request]));

  return (
    <section className="page friends-page">
      <header className="page-header friends-header">
        <div>
          <p className="eyebrow">Trusted contacts</p>
          <h1>Friends</h1>
          <p>Connect with people you trust before requesting permission for voice-based simulations.</p>
        </div>
      </header>

      <div className="friends-list-card">
        <div className="friends-add-section">
          <div><h2>Add a friend</h2><p>Search using their exact username. They will need to accept your request.</p></div>
          <form className="friends-search" onSubmit={sendRequest}>
            <label htmlFor="friend-username">Username</label>
            <div><Search aria-hidden="true" /><input id="friend-username" name="username" type="text" placeholder="e.g. alexmorgan" autoComplete="off" required /></div>
            <button type="submit" disabled={busyAction === "send"}>
              {busyAction === "send" ? <LoaderCircle className="spin" aria-hidden="true" /> : <UserPlus aria-hidden="true" />}
              {busyAction === "send" ? "Sending…" : "Send request"}
            </button>
          </form>
        </div>

          <div className="friends-tabs" role="tablist" aria-label="Friend lists">
            {tabs.map((tab) => (
              <button key={tab.id} type="button" role="tab" aria-selected={activeTab === tab.id} className={activeTab === tab.id ? "friends-tab-active" : ""} onClick={() => setActiveTab(tab.id)}>
                {tab.label}<span>{tab.count}</span>
              </button>
            ))}
          </div>

          {error && <div className="friends-alert friends-alert-error" role="alert"><X aria-hidden="true" /><p>{error}</p><button type="button" onClick={() => void loadFriends()}>Try again</button></div>}
          {notice && <div className="friends-alert friends-alert-success" role="status"><CircleCheck aria-hidden="true" /><p>{notice}</p></div>}

          {isLoading ? (
            <div className="friends-empty"><LoaderCircle className="spin" aria-hidden="true" /><h2>Loading your connections…</h2></div>
          ) : activeTab === "friends" ? (
            friends.length ? <div className="friends-rows">{friends.map((friend) => {
              const consentRequest = consentByFriendId.get(friend.user_id);
              return <article className={`friend-row ${consentRequest ? "friend-row-with-consent-slot friend-row-consent" : ""}`} key={friend.user_id}>
                {consentRequest && <div className="friend-consent-slot">
                  <div className="friend-consent-popover" data-consent-popover>
                    <button className="consent-request-trigger" type="button" title="Review consent request" aria-label={`Review consent request from ${displayName(friend)}`} aria-expanded={openConsentId === consentRequest.id} onClick={() => setOpenConsentId((current) => current === consentRequest.id ? null : consentRequest.id)}>
                      <BellRing aria-hidden="true" />
                    </button>
                    {openConsentId === consentRequest.id && <div className="consent-request-bubble" role="dialog" aria-label={`Consent request from ${displayName(friend)}`}>
                      <div className="friend-consent-copy">
                        <strong>Consent request</strong>
                        <span>Requested access to your profile and voice</span>
                        <time dateTime={consentRequest.requested_at}>{formatDateTime(consentRequest.requested_at)}</time>
                      </div>
                      <div className="friend-actions">
                        <button className="friend-primary-action" type="button" onClick={() => void respondToConsent(consentRequest, "accept")} disabled={busyAction !== ""}><Check aria-hidden="true" />{busyAction === `accept-consent:${consentRequest.id}` ? "Accepting…" : "Accept"}</button>
                        <button className="friend-secondary-action" type="button" onClick={() => void respondToConsent(consentRequest, "decline")} disabled={busyAction !== ""}><X aria-hidden="true" />{busyAction === `decline-consent:${consentRequest.id}` ? "Declining…" : "Decline"}</button>
                      </div>
                    </div>}
                  </div>
                </div>}
                <div className="friend-avatar">{initials(friend)}</div>
                <UserIdentity user={friend} detail={`Friends since ${formatDate(friend.friends_since)}`} note={friend.notes} />
                <div className="friend-row-controls">
                  <div className="friend-menu" data-friend-menu>
                    <button
                      className="friend-menu-trigger"
                      type="button"
                      aria-label={`Actions for ${displayName(friend)}`}
                      aria-haspopup="menu"
                      aria-expanded={openMenuId === friend.user_id}
                      onClick={() => setOpenMenuId((current) => current === friend.user_id ? null : friend.user_id)}
                    >
                      <MoreHorizontal aria-hidden="true" />
                    </button>
                    {openMenuId === friend.user_id && (
                      <div className="friend-menu-popover" role="menu">
                        <button
                          className="friend-note-menu-item"
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenuId(null);
                            setEditingNoteId(friend.user_id);
                            setNoteDraft(friend.notes ?? "");
                          }}
                        >
                          <NotebookPen aria-hidden="true" />
                          {friend.notes ? "Edit private note" : "Add private note"}
                        </button>
                        <button
                          className="friend-remove-menu-item"
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenuId(null);
                            void removeFriend(friend);
                          }}
                          disabled={busyAction === `remove:${friend.user_id}`}
                        >
                          <UserMinus aria-hidden="true" />
                          {busyAction === `remove:${friend.user_id}` ? "Removing…" : "Remove friend"}
                        </button>
                        <button
                          className="friend-report-menu-item"
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenuId(null);
                            setReportingFriend(friend);
                            setReportReason("");
                            setReportError("");
                          }}
                        >
                          <Flag aria-hidden="true" />
                          Report user
                        </button>
                      </div>
                    )}
                  </div>
                </div>
                {editingNoteId === friend.user_id && <form className="friend-note-editor" onSubmit={(event) => void saveFriendNote(event, friend)}>
                  <div><label htmlFor={`friend-note-${friend.user_id}`}>Private call context</label><small>This gives the AI more context about the peple you know. Only you can see this, the AI caller may use it when simulating this friend.</small></div>
                  <textarea id={`friend-note-${friend.user_id}`} value={noteDraft} onChange={(event) => setNoteDraft(event.target.value)} maxLength={100} rows={2} placeholder="e.g. We met at UofT, they are my best friend, etc." autoFocus />
                  <span className="friend-note-count">{noteDraft.length}/100</span>
                  <div className="friend-note-actions"><button type="button" onClick={() => { setEditingNoteId(null); setNoteDraft(""); }} disabled={busyAction === `note:${friend.user_id}`}>Cancel</button><button type="submit" disabled={busyAction === `note:${friend.user_id}`}>{busyAction === `note:${friend.user_id}` ? <LoaderCircle className="spin" aria-hidden="true" /> : <Check aria-hidden="true" />}{busyAction === `note:${friend.user_id}` ? "Saving…" : "Save note"}</button></div>
                </form>}
              </article>;
            })}</div> : <EmptyList icon={UsersRound} title="No friends yet" description="Send a request by username to start building your trusted circle." />
          ) : activeTab === "incoming" ? (
            incoming.length ? <div className="friends-rows">{incoming.map((request) => (
              <article className="friend-row" key={request.id}>
                <div className="friend-avatar">{initials(request.user)}</div>
                <UserIdentity user={request.user} detail={`Requested ${formatDate(request.created_at)}`} />
                <div className="friend-actions">
                  <button className="friend-primary-action" type="button" onClick={() => void acceptRequest(request)} disabled={busyAction !== ""}><Check aria-hidden="true" />{busyAction === `accept:${request.id}` ? "Accepting…" : "Accept"}</button>
                  <button className="friend-secondary-action" type="button" onClick={() => void declineRequest(request)} disabled={busyAction !== ""}><X aria-hidden="true" />{busyAction === `decline:${request.id}` ? "Declining…" : "Decline"}</button>
                </div>
              </article>
            ))}</div> : <EmptyList icon={Clock3} title="No incoming requests" description="New requests from other users will appear here." />
          ) : outgoing.length ? <div className="friends-rows">{outgoing.map((request) => (
            <article className="friend-row" key={request.id}>
              <div className="friend-avatar">{initials(request.user)}</div>
              <UserIdentity user={request.user} detail={`Sent ${formatDate(request.created_at)}`} />
              <span className="pending-badge"><Clock3 aria-hidden="true" />Pending</span>
            </article>
          ))}</div> : <EmptyList icon={UserPlus} title="No sent requests" description="Requests you send will stay here until they are accepted or declined." />}
      </div>

      {reportingFriend && <div className="report-user-backdrop" role="presentation" onPointerDown={() => {
        if (busyAction !== `report:${reportingFriend.user_id}`) {
          setReportingFriend(null);
          setReportReason("");
          setReportError("");
        }
      }}>
        <section className="report-user-dialog" role="dialog" aria-modal="true" aria-labelledby="report-user-title" onPointerDown={(event) => event.stopPropagation()}>
          <button className="report-user-close" type="button" aria-label="Close report form" onClick={() => { setReportingFriend(null); setReportReason(""); setReportError(""); }} disabled={busyAction === `report:${reportingFriend.user_id}`}><X aria-hidden="true" /></button>
          <span className="report-user-icon"><Flag aria-hidden="true" /></span>
          <p className="eyebrow">Report user</p>
          <h2 id="report-user-title">Report {displayName(reportingFriend)}</h2>
          <p>Tell us why you are reporting this account. A reason is required before you can submit.</p>
          <form onSubmit={submitFriendReport}>
            <label htmlFor="report-user-reason">Reason</label>
            <textarea id="report-user-reason" value={reportReason} onChange={(event) => { setReportReason(event.target.value); setReportError(""); }} rows={5} maxLength={1000} placeholder="Describe the issue…" required autoFocus aria-describedby={reportError ? "report-user-error" : undefined} />
            <span className="report-user-count">{reportReason.length}/1000</span>
            {reportError && <p className="report-user-error" id="report-user-error" role="alert">{reportError}</p>}
            <div className="report-user-actions">
              <button type="button" onClick={() => { setReportingFriend(null); setReportReason(""); setReportError(""); }} disabled={busyAction === `report:${reportingFriend.user_id}`}>Cancel</button>
              <button type="submit" disabled={!reportReason.trim() || busyAction === `report:${reportingFriend.user_id}`}>{busyAction === `report:${reportingFriend.user_id}` ? <LoaderCircle className="spin" aria-hidden="true" /> : <Flag aria-hidden="true" />}{busyAction === `report:${reportingFriend.user_id}` ? "Submitting…" : "Submit report"}</button>
            </div>
          </form>
        </section>
      </div>}
    </section>
  );
}

function UserIdentity({ user, detail, note }: { user: PublicUser; detail: string; note?: string | null }) {
  return <div className="friend-identity"><div><h2>{displayName(user)}</h2></div><p>@{user.username}</p><small>{detail}</small>{note && <small className="friend-note-preview"><NotebookPen aria-hidden="true" />{note}</small>}</div>;
}

function EmptyList({ icon: Icon, title, description }: { icon: typeof UsersRound; title: string; description: string }) {
  return <div className="friends-empty"><span><Icon aria-hidden="true" /></span><h2>{title}</h2><p>{description}</p></div>;
}
