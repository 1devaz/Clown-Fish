/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import ErrorBoundary from "@components/ErrorBoundary";
import { copyToClipboard } from "@utils/clipboard";
import { ModalRoot as ModalRootRaw, ModalSize } from "@utils/modal";
import type { RenderModalProps, User } from "@vencord/discord-types";
import {
    ChannelStore, GuildMemberStore, IconUtils, openModal, ReactDOM, SelectedChannelStore,
    Tooltip, useEffect, useRef, UserStore, UserUtils, useState, VoiceStateStore
} from "@webpack/common";

const ModalRoot = ModalRootRaw as any;

import { logger, settings, useHubTheme } from "./settings";
import { Modal, Text, toast } from "./ui";

// ---------- Data Model (keyed by immutable Discord userId) ----------

export interface AvatarSnapshot {
    hash: string;
    url: string;
    firstSeen: number;
    lastSeen: number;
}

export interface AboutProfile {
    userId: string;
    note?: string;
    noteUpdatedAt?: number;
    meetCount: number;
    lastMet?: number;
    lastChannel?: string;
    currentName?: string;
    currentUsername?: string;
    previousNames: string[];
    avatars: AvatarSnapshot[];
    updatedAt: number;
}

interface LegacySeen { count: number; last: number; channel: string; }

const ABOUT_KEY = "ClownFish_about";
const LEGACY_SEEN_KEY = "VcQuickKick_meets";
const MEET_MS = 2 * 60 * 1000;
const MAX_PREV_NAMES = 15;
const MAX_AVATARS = 6;

let storeData: Record<string, AboutProfile> = {};
let dirty = false;
let saveTimer: ReturnType<typeof setInterval> | null = null;
const togetherTimers = new Map<string, ReturnType<typeof setTimeout>>();

const aboutListeners = new Set<() => void>();
const notifyAbout = () => aboutListeners.forEach(fn => fn());

export function useAboutLive() {
    const [, force] = useState(0);
    useEffect(() => {
        const fn = () => force(x => x + 1);
        aboutListeners.add(fn);
        return () => void aboutListeners.delete(fn);
    }, []);
}

export function ago(time: number): string {
    const s = Math.max(0, Date.now() - time) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86_400)}d ago`;
}

function defaultAvatarUrl(userId: string): string {
    try {
        return `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(userId) >> 22n) % 6n)}.png`;
    } catch {
        return "https://cdn.discordapp.com/embed/avatars/0.png";
    }
}

export function userAvatarUrl(userId: string, size = 64): string {
    const u = UserStore.getUser(userId) as any;
    if (u?.getAvatarURL) return u.getAvatarURL(undefined, size, false);
    const saved = storeData[userId]?.avatars?.[0]?.url;
    return saved || defaultAvatarUrl(userId);
}

export function currentUserDisplayName(userId: string, guildId?: string | null): string {
    const u = UserStore.getUser(userId) as any;
    const nick = guildId ? GuildMemberStore.getNick(guildId, userId) : null;
    return nick || u?.globalName || u?.username || storeData[userId]?.currentName || userId;
}

function ensureProfile(userId: string): AboutProfile {
    let p = storeData[userId];
    if (!p) {
        p = {
            userId,
            meetCount: 0,
            previousNames: [],
            avatars: [],
            updatedAt: Date.now()
        };
        storeData[userId] = p;
    }
    return p;
}

// ---------- Init / Persist / Migrate ----------

export async function initAbout() {
    storeData = (await DataStore.get<Record<string, AboutProfile>>(ABOUT_KEY)) ?? {};
    // Migrate legacy VcQuickKick meet counts once cleanly
    const legacy = await DataStore.get<Record<string, LegacySeen>>(LEGACY_SEEN_KEY);
    if (legacy && typeof legacy === "object") {
        let migrated = false;
        for (const [uid, s] of Object.entries(legacy)) {
            if (!s) continue;
            const cur = storeData[uid];
            if (!cur) {
                storeData[uid] = {
                    userId: uid,
                    meetCount: s.count ?? 0,
                    lastMet: s.last,
                    lastChannel: s.channel,
                    previousNames: [],
                    avatars: [],
                    updatedAt: Date.now()
                };
                migrated = true;
            } else if ((cur.meetCount ?? 0) < (s.count ?? 0)) {
                cur.meetCount = s.count;
                cur.lastMet = Math.max(cur.lastMet ?? 0, s.last ?? 0) || undefined;
                cur.lastChannel = cur.lastChannel ?? s.channel;
                migrated = true;
            }
        }
        if (migrated) dirty = true;
    }
    notifyAbout();

    saveTimer = setInterval(() => {
        if (!dirty) return;
        dirty = false;
        DataStore.set(ABOUT_KEY, storeData).catch(e => logger.error("about save failed", e));
    }, 8_000);
}

export function stopAbout() {
    if (saveTimer) { clearInterval(saveTimer); saveTimer = null; }
    stopAllTogether();
    if (dirty) {
        dirty = false;
        DataStore.set(ABOUT_KEY, storeData).catch(() => {});
    }
}

export function getAbout(userId: string): AboutProfile | undefined {
    return storeData[userId];
}

export function getAllAboutProfiles(): AboutProfile[] {
    return Object.values(storeData);
}

export function getMeetCount(userId: string): number {
    return storeData[userId]?.meetCount ?? 0;
}

export function seenText(userId: string): string {
    const p = storeData[userId];
    if (!p || !p.meetCount) return "Meet: 0";
    return p.lastMet
        ? `Meet: ${p.meetCount} · last ${ago(p.lastMet)} in ${p.lastChannel ?? "?"}`
        : `Meet: ${p.meetCount}`;
}

export function setAboutNote(userId: string, note: string) {
    const clean = note.trim();
    const p = ensureProfile(userId);
    if (clean) {
        p.note = clean;
        p.noteUpdatedAt = Date.now();
    } else {
        delete p.note;
        delete p.noteUpdatedAt;
    }
    p.updatedAt = Date.now();
    dirty = true;
    DataStore.set(ABOUT_KEY, storeData).catch(e => logger.error("note save failed", e));
    notifyAbout();
}

// ---------- Profile History Tracking (Nicknames & PFPs per immutable userId) ----------

export function recordUserSighting(userId?: string | null, guildId?: string | null) {
    if (!userId || !settings.store.trackProfileHistory) return;
    if (userId === UserStore.getCurrentUser()?.id) return;
    const u = UserStore.getUser(userId) as any;
    if (!u) return;

    const now = Date.now();
    const nick = guildId ? (GuildMemberStore.getNick(guildId, userId) ?? undefined) : undefined;
    const observedName = nick || u.globalName || u.username;
    const existing = storeData[userId];

    // Only materialize a record automatically if we already track this user OR when they have a meaningful event / existing entry;
    // Actually recording active VC/chat peers stays very compact, and lets previousNames + previousPfps work seamlessly!
    const p = ensureProfile(userId);
    let changed = !existing;

    // 1) Track current + previous names/nicknames
    const candidates = [nick, u.globalName, u.username].filter((v): v is string => !!v && v.trim().length > 0);
    if (p.currentName && observedName && p.currentName !== observedName) {
        if (!p.previousNames.includes(p.currentName)) {
            p.previousNames = [p.currentName, ...p.previousNames].slice(0, MAX_PREV_NAMES);
            changed = true;
        }
    }
    for (const c of candidates) {
        if (observedName && c !== observedName && !p.previousNames.includes(c)) {
            // keep distinct historical aliases observed (global vs server nick vs username)
            if (p.currentName && p.currentName !== c && !p.previousNames.includes(p.currentName)) {
                p.previousNames = [c, ...p.previousNames].slice(0, MAX_PREV_NAMES);
                changed = true;
            }
        }
    }
    if (observedName && p.currentName !== observedName) {
        p.currentName = observedName;
        changed = true;
    }
    if (u.username && p.currentUsername !== u.username) {
        if (p.currentUsername && !p.previousNames.includes(`@${p.currentUsername}`)) {
            p.previousNames = [`@${p.currentUsername}`, ...p.previousNames].slice(0, MAX_PREV_NAMES);
        }
        p.currentUsername = u.username;
        changed = true;
    }

    // 2) Track avatar / PFP history
    const hash: string | undefined = u.avatar || undefined;
    if (hash) {
        const idx = p.avatars.findIndex(a => a.hash === hash);
        const url = IconUtils?.getUserAvatarURL?.(u, false, 128)
            ?? `https://cdn.discordapp.com/avatars/${userId}/${hash}.webp?size=128`;
        if (idx === 0) {
            p.avatars[0].lastSeen = now;
        } else {
            const firstSeen = idx > 0 ? p.avatars[idx].firstSeen : now;
            const filtered = p.avatars.filter(a => a.hash !== hash);
            p.avatars = [{ hash, url, firstSeen, lastSeen: now }, ...filtered].slice(0, MAX_AVATARS);
            changed = true;
        }
    }

    if (changed) {
        p.updatedAt = now;
        dirty = true;
    }
}

// ---------- 2-minute VC Meet tracker ----------

export function startTogether(userId: string, channelId: string) {
    if (!userId || userId === UserStore.getCurrentUser()?.id) return;
    const ch = ChannelStore.getChannel(channelId);
    recordUserSighting(userId, ch?.guild_id);
    if (togetherTimers.has(userId)) return;

    togetherTimers.set(userId, setTimeout(() => {
        togetherTimers.delete(userId);
        if (SelectedChannelStore.getVoiceChannelId() !== channelId) return;
        if (!VoiceStateStore.getVoiceStatesForChannel(channelId)?.[userId]) return;
        const p = ensureProfile(userId);
        p.meetCount = (p.meetCount ?? 0) + 1;
        p.lastMet = Date.now();
        p.lastChannel = ChannelStore.getChannel(channelId)?.name ?? "?";
        p.updatedAt = Date.now();
        dirty = true;
        notifyAbout();
    }, MEET_MS));
}

export function stopTogether(userId: string) {
    const t = togetherTimers.get(userId);
    if (t) clearTimeout(t);
    togetherTimers.delete(userId);
}

export function stopAllTogether() {
    togetherTimers.forEach(t => clearTimeout(t));
    togetherTimers.clear();
}

// ---------- Shared Info / Tooltip Body ----------

function PreviousAvatarThumb({ snap }: { snap: AvatarSnapshot; }) {
    const [broken, setBroken] = useState(false);
    if (broken) return null;
    return (
        <img
            className="vc-cf-pfp-thumb"
            src={snap.url}
            alt=""
            title={`Seen ${ago(snap.firstSeen)}`}
            onError={() => setBroken(true)}
        />
    );
}

function AboutTooltipBody({ userId }: { userId: string; }) {
    const p = storeData[userId];
    const u = UserStore.getUser(userId) as any;
    const curName = currentUserDisplayName(userId);
    const prevNames = (p?.previousNames ?? []).filter(n => n !== curName);
    const meet = p?.meetCount ?? 0;

    return (
        <div className="vc-cf-about-tip">
            <div className="vc-cf-about-tip-row">
                <span className="vc-cf-about-tip-k">Note:</span>
                <span className="vc-cf-about-tip-v">{p?.note || "No note yet (click ⓘ to add)"}</span>
            </div>
            <div className="vc-cf-about-tip-row">
                <span className="vc-cf-about-tip-k">Meet:</span>
                <span className="vc-cf-about-tip-v">
                    {meet}{p?.lastMet ? ` · last ${ago(p.lastMet)} in ${p.lastChannel ?? "?"}` : ""}
                </span>
            </div>
            <div className="vc-cf-about-tip-row">
                <span className="vc-cf-about-tip-k">Nickname:</span>
                <span className="vc-cf-about-tip-v">
                    {curName}{u?.username && u.username !== curName ? ` (@${u.username})` : ""}
                    {prevNames.length > 0 ? ` · Prev: ${prevNames.slice(0, 4).join(", ")}` : ""}
                </span>
            </div>
            <div className="vc-cf-about-tip-row">
                <span className="vc-cf-about-tip-k">User ID:</span>
                <span className="vc-cf-about-tip-v">{userId}</span>
            </div>
            {(p?.avatars?.length ?? 0) > 1 && (
                <div className="vc-cf-about-tip-row">
                    <span className="vc-cf-about-tip-k">Prev PFPs:</span>
                    <span className="vc-cf-about-tip-v">{(p!.avatars.length - 1)} saved · click ⓘ to view</span>
                </div>
            )}
        </div>
    );
}

// ---------- Inline Left-Side Card Badges (Meet: N + (i) icon) & Anchored Click Card Under Meet ----------

interface AnchoredCardState { userId: string; left: number; top: number; }
let currentAnchored: AnchoredCardState | null = null;
const cardListeners = new Set<(st: AnchoredCardState | null) => void>();

function emitAnchoredCard(next: AnchoredCardState | null) {
    currentAnchored = next;
    cardListeners.forEach(fn => fn(next));
}

export function toggleAnchoredAboutCard(userId: string, anchorEl: HTMLElement) {
    if (cardListeners.size === 0) {
        openAboutModal(userId);
        return;
    }
    if (currentAnchored?.userId === userId) {
        emitAnchoredCard(null);
        return;
    }
    recordUserSighting(userId);
    const rect = anchorEl.getBoundingClientRect();
    const left = Math.min(window.innerWidth - 316, Math.max(8, rect.left));
    const top = Math.min(window.innerHeight - 250, Math.max(8, rect.bottom + 6));
    emitAnchoredCard({ userId, left, top });
}

export function AboutCardBadges({ userId, compact, showInfo = true }: { userId: string; compact?: boolean; showInfo?: boolean; }) {
    useAboutLive();
    const { showMeetOnCard, showAboutInfoOnCard } = settings.use(["showMeetOnCard", "showAboutInfoOnCard"]);
    const rowRef = useRef<HTMLSpanElement>(null);
    if (!showMeetOnCard && !(showInfo && showAboutInfoOnCard)) return null;

    const meet = getMeetCount(userId);
    const hasNote = !!storeData[userId]?.note;

    return (
        <span ref={rowRef} className={"vc-cf-inline-about" + (compact ? " vc-cf-inline-compact" : "")} onClick={e => e.stopPropagation()}>
            {showMeetOnCard && (
                <Tooltip text={<AboutTooltipBody userId={userId} />}>
                    {props => (
                        <span
                            {...props}
                            className={"vc-cf-meet-pill" + (meet > 0 ? " vc-cf-meet-pos" : "")}
                            style={{ cursor: "pointer" }}
                            role="button"
                            onMouseDown={e => e.stopPropagation()}
                            onClick={e => {
                                e.preventDefault();
                                e.stopPropagation();
                                openAboutModal(userId);
                            }}
                        >
                            Meet: {meet}
                        </span>
                    )}
                </Tooltip>
            )}
            {showInfo && showAboutInfoOnCard && (
                <button
                    type="button"
                    className={"vc-cf-info-btn" + (hasNote ? " vc-cf-info-noted" : "")}
                    title="Click to show About info under Meet"
                    aria-label="Show About info (Note, Meet, Nicknames, User ID)"
                    onMouseDown={e => e.stopPropagation()}
                    onClick={e => {
                        e.preventDefault();
                        e.stopPropagation();
                        toggleAnchoredAboutCard(userId, rowRef.current ?? e.currentTarget);
                    }}
                >
                    i
                </button>
            )}
        </span>
    );
}

export function AboutTileHoverPortal() {
    const [card, setCard] = useState<AnchoredCardState | null>(currentAnchored);
    const [editing, setEditing] = useState(false);
    const [draftNote, setDraftNote] = useState("");
    const [theme] = useHubTheme();
    const popRef = useRef<HTMLDivElement>(null);
    useAboutLive();

    useEffect(() => {
        const fn = (st: AnchoredCardState | null) => {
            setCard(st);
            setEditing(false);
            setDraftNote(st ? (storeData[st.userId]?.note ?? "") : "");
        };
        cardListeners.add(fn);
        return () => { cardListeners.delete(fn); };
    }, []);

    useEffect(() => {
        if (!card) return;
        const onDown = (e: MouseEvent) => {
            const target = e.target as HTMLElement | null;
            if (!target) return;
            if (popRef.current?.contains(target)) return;
            if (target.closest(".vc-cf-tile-info, .vc-cf-info-btn")) return;
            emitAnchoredCard(null);
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") emitAnchoredCard(null);
        };
        document.addEventListener("mousedown", onDown, true);
        window.addEventListener("keydown", onKey, true);
        return () => {
            document.removeEventListener("mousedown", onDown, true);
            window.removeEventListener("keydown", onKey, true);
        };
    }, [card]);

    if (!card) return null;
    const { userId, left, top } = card;
    const p = storeData[userId];
    const u = UserStore.getUser(userId) as any;
    const curName = currentUserDisplayName(userId);
    const prevNames = (p?.previousNames ?? []).filter(n => n !== curName);
    const avatars = p?.avatars ?? [];
    const meet = p?.meetCount ?? 0;

    const saveInlineNote = () => {
        setAboutNote(userId, draftNote);
        setEditing(false);
        toast("Note saved", "success");
    };

    const portalNode = (
        <div
            ref={popRef}
            className="vc-hub-cp vc-cf-tile-popover"
            data-theme={theme}
            style={{ top, left }}
            onMouseDown={e => e.stopPropagation()}
            onClick={e => e.stopPropagation()}
        >
            <div className="vc-cf-popover-head">
                <span className="vc-cf-popover-title">{curName}</span>
                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <button
                        type="button"
                        className="vc-cf-popover-mini"
                        onClick={() => { emitAnchoredCard(null); openAboutModal(userId); }}
                    >
                        Full About
                    </button>
                    <button
                        type="button"
                        className="vc-cf-popover-close"
                        aria-label="Close"
                        onClick={() => emitAnchoredCard(null)}
                    >
                        ✕
                    </button>
                </div>
            </div>

            <div className="vc-cf-about-tip">
                <div className="vc-cf-about-tip-row">
                    <span className="vc-cf-about-tip-k">Note:</span>
                    {editing ? (
                        <div className="vc-cf-inline-edit">
                            <textarea
                                className="vc-cf-about-textarea"
                                style={{ padding: "5px 7px", fontSize: 11.5 }}
                                rows={2}
                                value={draftNote}
                                onChange={e => setDraftNote(e.currentTarget.value)}
                                placeholder="Add note…"
                                autoFocus
                            />
                            <div style={{ display: "flex", gap: 5, justifyContent: "flex-end" }}>
                                <button type="button" className="vc-cf-popover-mini" onClick={() => setEditing(false)}>Cancel</button>
                                <button type="button" className="vc-cf-primary-btn" style={{ padding: "3px 9px", fontSize: 11 }} onClick={saveInlineNote}>Save</button>
                            </div>
                        </div>
                    ) : (
                        <span className="vc-cf-about-tip-v" style={{ flex: 1 }}>
                            {p?.note || <span style={{ opacity: 0.6 }}>None</span>}{" "}
                            <button
                                type="button"
                                className="vc-cf-popover-link"
                                onClick={() => { setDraftNote(p?.note ?? ""); setEditing(true); }}
                            >
                                {p?.note ? "Edit" : "+ Add"}
                            </button>
                        </span>
                    )}
                </div>

                <div className="vc-cf-about-tip-row">
                    <span className="vc-cf-about-tip-k">Meet:</span>
                    <span className="vc-cf-about-tip-v">
                        {meet}{p?.lastMet ? ` · last ${ago(p.lastMet)} in ${p.lastChannel ?? "?"}` : ""}
                    </span>
                </div>

                <div className="vc-cf-about-tip-row">
                    <span className="vc-cf-about-tip-k">Nickname:</span>
                    <span className="vc-cf-about-tip-v">
                        {curName}{u?.username && u.username !== curName ? ` (@${u.username})` : ""}
                        {prevNames.length > 0 ? ` · Prev: ${prevNames.slice(0, 5).join(", ")}` : ""}
                    </span>
                </div>

                <div className="vc-cf-about-tip-row">
                    <span className="vc-cf-about-tip-k">User ID:</span>
                    <button
                        type="button"
                        className="vc-cf-popover-id"
                        title="Click to copy User ID"
                        onClick={() => { copyToClipboard(userId); toast("User ID copied", "success"); }}
                    >
                        {userId} · Copy
                    </button>
                </div>
            </div>

            {avatars.length > 0 && (
                <div className="vc-cf-pfp-block">
                    <span className="vc-cf-about-tip-k">Previous PFPs:</span>
                    <div className="vc-cf-pfp-strip" style={{ marginTop: 4 }}>
                        {avatars.map(a => <PreviousAvatarThumb key={a.hash} snap={a} />)}
                    </div>
                </div>
            )}
        </div>
    );

    return ReactDOM.createPortal(portalNode, document.body);
}

/** Attach/refresh the left-side 'Meet: N' + '(i)' badge inside a call card's .vc-cf-tile-left wrapper */
export function updateTileAboutDom(leftWrap: HTMLElement, userId: string) {
    const meet = getMeetCount(userId);
    const p = storeData[userId];
    const showMeet = !!settings.store.showMeetOnCard;
    const showInfo = !!settings.store.showAboutInfoOnCard;

    let row = leftWrap.querySelector<HTMLElement>(":scope > .vc-cf-tile-about-row");
    if (!showMeet && !showInfo) { row?.remove(); return; }

    if (!row) {
        row = document.createElement("div");
        row.className = "vc-cf-tile-about-row";
        const stop = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
        row.addEventListener("mousedown", e => e.stopPropagation());
        row.addEventListener("dblclick", stop);

        const meetEl = document.createElement("span");
        meetEl.className = "vc-cf-tile-meet";
        row.appendChild(meetEl);

        const infoEl = document.createElement("button");
        infoEl.type = "button";
        infoEl.className = "vc-cf-tile-info";
        infoEl.textContent = "i";
        infoEl.title = "Click to show info under Meet";
        infoEl.setAttribute("aria-label", "About user — click to toggle info under Meet");
        infoEl.addEventListener("pointerdown", e => e.stopPropagation());
        infoEl.addEventListener("mousedown", e => e.stopPropagation());
        infoEl.addEventListener("click", e => {
            stop(e);
            toggleAnchoredAboutCard(infoEl.dataset.uid!, row!);
        });
        row.appendChild(infoEl);

        leftWrap.appendChild(row);
    }

    const meetEl = row.querySelector<HTMLElement>(".vc-cf-tile-meet")!;
    const infoEl = row.querySelector<HTMLElement>(".vc-cf-tile-info")!;

    meetEl.style.display = showMeet ? "" : "none";
    meetEl.textContent = `Meet: ${meet}`;
    meetEl.classList.toggle("vc-cf-tile-meet-pos", meet > 0);
    meetEl.title = seenText(userId);

    infoEl.style.display = showInfo ? "" : "none";
    infoEl.dataset.uid = userId;
    infoEl.classList.toggle("vc-cf-tile-info-noted", !!p?.note);
}

// ---------- User About Detail Modal & Note Editor ----------

function AboutUserModal({ modalProps, userId }: { modalProps: RenderModalProps; userId: string; }) {
    const [theme, toggleTheme] = useHubTheme();
    useAboutLive();
    const p = storeData[userId];
    const [note, setNote] = useState(p?.note ?? "");
    const u = UserStore.getUser(userId) as any;

    useEffect(() => {
        recordUserSighting(userId);
        if (!u) UserUtils.getUser(userId).then(() => recordUserSighting(userId)).catch(() => {});
    }, [userId]);

    const curName = currentUserDisplayName(userId);
    const prevNames = (p?.previousNames ?? []).filter(n => n !== curName);
    const avatars = p?.avatars ?? [];
    const meet = p?.meetCount ?? 0;

    const save = () => {
        setAboutNote(userId, note);
        toast("Note saved", "success");
        modalProps.onClose();
    };

    return (
        <ModalRoot {...modalProps} size={ModalSize.SMALL} className="vc-fm-modal-root">
            <div className="vc-hub-cp vc-fm-shell vc-cf-about-modal" data-theme={theme}>
                <div className="vc-fm-topbar">
                    <span className="vc-fm-top-title">About User</span>
                    <div className="vc-fm-top-right">
                        <button className="vc-hub-theme-btn" onClick={toggleTheme} title="Switch Dark / White mode">
                            {theme === "dark" ? "☀ Light" : "🌙 Dark"}
                        </button>
                        <button className="vc-fm-icon-circle" onClick={modalProps.onClose} aria-label="Close">✕</button>
                    </div>
                </div>

                <div className="vc-cf-about-body">
                    <div className="vc-cf-about-userhead">
                        <img className="vc-cf-about-ava" src={userAvatarUrl(userId, 128)} alt="" />
                        <div className="vc-cf-about-idcol">
                            <div className="vc-cf-about-name">{curName}</div>
                            <div className="vc-cf-about-uname">
                                {u?.username ? `@${u.username}` : "Cached / offline user"}
                            </div>
                        </div>
                        <span className={"vc-cf-meet-pill" + (meet > 0 ? " vc-cf-meet-pos" : "")}>
                            Meet: {meet}
                        </span>
                    </div>

                    <div className="vc-cf-about-field">
                        <div className="vc-cf-about-flabel">Note (shown on user card ⓘ icon)</div>
                        <textarea
                            className="vc-cf-about-textarea"
                            value={note}
                            onChange={e => setNote(e.currentTarget.value)}
                            placeholder="Write private notes about this user…"
                            rows={3}
                            autoFocus
                        />
                    </div>

                    <div className="vc-cf-about-grid">
                        <div className="vc-cf-about-kv">
                            <span className="vc-cf-about-k">Meet</span>
                            <span className="vc-cf-about-v">
                                {meet} time{meet === 1 ? "" : "s"}
                                {p?.lastMet ? ` · last ${ago(p.lastMet)} in ${p.lastChannel ?? "?"}` : ""}
                            </span>
                        </div>
                        <div className="vc-cf-about-kv">
                            <span className="vc-cf-about-k">Nickname</span>
                            <span className="vc-cf-about-v">
                                {curName}{prevNames.length ? "" : " (no previous names recorded yet)"}
                            </span>
                        </div>
                        {prevNames.length > 0 && (
                            <div className="vc-cf-about-kv">
                                <span className="vc-cf-about-k">Previous names</span>
                                <div className="vc-cf-prev-chips">
                                    {prevNames.map(n => <span key={n} className="vc-cf-prev-chip">{n}</span>)}
                                </div>
                            </div>
                        )}
                        <div className="vc-cf-about-kv">
                            <span className="vc-cf-about-k">User ID</span>
                            <button
                                className="vc-cf-id-copy"
                                title="Click to copy User ID"
                                onClick={() => { copyToClipboard(userId); toast("User ID copied", "success"); }}
                            >
                                <span>{userId}</span>
                                <span style={{ opacity: .65 }}>Copy</span>
                            </button>
                        </div>
                        <div className="vc-cf-about-kv">
                            <span className="vc-cf-about-k">Previous PFPs</span>
                            {avatars.length > 0 ? (
                                <div className="vc-cf-pfp-strip">
                                    {avatars.map(a => <PreviousAvatarThumb key={a.hash} snap={a} />)}
                                </div>
                            ) : (
                                <span className="vc-cf-about-v">Will be recorded automatically when seen</span>
                            )}
                        </div>
                    </div>
                </div>

                <div className="vc-hub-footer">
                    <button
                        className="vc-hub-pill"
                        onClick={() => { setAboutNote(userId, ""); setNote(""); toast("Note cleared", "message"); }}
                        disabled={!p?.note && !note.trim()}
                    >
                        Clear note
                    </button>
                    <button className="vc-cf-primary-btn" onClick={save}>Save Note</button>
                </div>
            </div>
        </ModalRoot>
    );
}

export function openAboutModal(userId: string) {
    openModal(p => <ErrorBoundary><AboutUserModal modalProps={p} userId={userId} /></ErrorBoundary>);
}

// ---------- Hub Tab: Browse & Add Notes in About ----------

type AboutFilter = "all" | "noted" | "met" | "renamed";

export function AboutHubView({ close }: { close: () => void; }) {
    useAboutLive();
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState<AboutFilter>("all");

    const all = getAllAboutProfiles();
    const q = query.trim().toLowerCase();
    const idMatch = q.match(/^\d{15,21}$/)?.[0];

    const list = all
        .filter(p => {
            if (filter === "noted" && !p.note) return false;
            if (filter === "met" && !(p.meetCount > 0)) return false;
            if (filter === "renamed" && !(p.previousNames.length > 0)) return false;
            if (!q) return true;
            const cur = currentUserDisplayName(p.userId).toLowerCase();
            return (
                p.userId.includes(q) ||
                cur.includes(q) ||
                (p.note?.toLowerCase().includes(q) ?? false) ||
                p.previousNames.some(n => n.toLowerCase().includes(q))
            );
        })
        .sort((a, b) => (Number(!!b.note) - Number(!!a.note)) || (b.meetCount - a.meetCount) || (b.updatedAt - a.updatedAt))
        .slice(0, 60);

    return (
        <div className="vc-cf-about-hub">
            <div className="vc-cf-about-hub-top">
                <input
                    className="vc-cf-about-search"
                    value={query}
                    onChange={e => setQuery(e.currentTarget.value)}
                    placeholder="Filter by name, note, previous nick, or paste User ID…"
                />
                {idMatch && (
                    <button
                        className="vc-hub-pill vc-hub-badge-on"
                        onClick={() => { close(); openAboutModal(idMatch); }}
                    >
                        + Add Note
                    </button>
                )}
            </div>

            <div className="vc-cf-about-filters">
                {([
                    { id: "all", label: `All (${all.length})` },
                    { id: "noted", label: `Notes (${all.filter(x => !!x.note).length})` },
                    { id: "met", label: `Met (${all.filter(x => x.meetCount > 0).length})` },
                    { id: "renamed", label: `Nick History (${all.filter(x => x.previousNames.length > 0).length})` }
                ] as { id: AboutFilter; label: string; }[]).map(f => (
                    <button
                        key={f.id}
                        className={"vc-hub-pill" + (filter === f.id ? " vc-hub-pill-on" : "")}
                        onClick={() => setFilter(f.id)}
                    >
                        {f.label}
                    </button>
                ))}
            </div>

            <div className="vc-cf-about-list">
                {list.length === 0 ? (
                    <div className="vc-hub-empty" style={{ padding: "24px 12px" }}>
                        <div className="vc-hub-empty-title">No profiles yet</div>
                        <div className="vc-hub-empty-sub">
                            {idMatch
                                ? "Click + Add Note above to add a note for this User ID."
                                : "Meet users in VC, click any (i) card icon, or paste a User ID above to add a Note."}
                        </div>
                    </div>
                ) : (
                    list.map(p => {
                        const name = currentUserDisplayName(p.userId);
                        const prev = p.previousNames.filter(n => n !== name);
                        return (
                            <div key={p.userId} className="vc-cf-about-row" onClick={() => { close(); openAboutModal(p.userId); }}>
                                <img className="vc-fm-recent-avatar" src={userAvatarUrl(p.userId, 64)} alt="" />
                                <div className="vc-fm-result-main">
                                    <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                                        <span className="vc-fm-result-title">{name}</span>
                                        <span className={"vc-cf-meet-pill" + (p.meetCount > 0 ? " vc-cf-meet-pos" : "")}>
                                            Meet: {p.meetCount}
                                        </span>
                                        {prev.length > 0 && (
                                            <span className="vc-cf-prev-tag" title={`Previous: ${prev.join(", ")}`}>
                                                prev: {prev[0]}
                                            </span>
                                        )}
                                    </div>
                                    <div className="vc-fm-result-sub">
                                        {p.note ? `Note: ${p.note}` : `ID: ${p.userId}`}
                                    </div>
                                </div>
                                <span className="vc-hub-pill">{p.note ? "Edit Note" : "+ Note"}</span>
                            </div>
                        );
                    })
                )}
            </div>
        </div>
    );
}
