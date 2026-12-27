/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { insertTextIntoChatInputBox, openUserProfile } from "@utils/discord";
import { ModalRoot as ModalRootRaw, ModalSize } from "@utils/modal";
import type { RenderModalProps } from "@vencord/discord-types";
import {
    ChannelMemberStore, ChannelRouter, ChannelStore, GuildMemberStore, GuildStore,
    openModal, RelationshipStore, SelectedChannelStore, UserStore, UserUtils,
    useEffect, useRef, useState, VoiceStateStore
} from "@webpack/common";

import { AboutCardBadges, ago, getAllAboutProfiles, recordUserSighting } from "./about";
import { plain, RecentSearchItem, settings, useHubTheme } from "./settings";
import { toast } from "./ui";
import { currentGuildId, openBulk, openJoinLogModal } from "./vcControls";

const ModalRoot = ModalRootRaw as any;

export interface FoundMember { id: string; username: string; globalName?: string; nick?: string; avatar?: string; }

function apiAvatarUrl(m: FoundMember) {
    if (m.avatar) return `https://cdn.discordapp.com/avatars/${m.id}/${m.avatar}.webp?size=64`;
    try { return `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(m.id) >> 22n) % 6n)}.png`; }
    catch { return "https://cdn.discordapp.com/embed/avatars/0.png"; }
}

const ID_RE = /^\d{15,21}$/;

const memberOf = (guildId: string, id: string): FoundMember | null => {
    const u = UserStore.getUser(id) as any;
    if (!u) return null;
    return { id, username: u.username, globalName: u.globalName, nick: GuildMemberStore.getNick(guildId, id) ?? undefined, avatar: u.avatar };
};

const userToMember = (u: any, guildId?: string): FoundMember => ({
    id: u.id, username: u.username, globalName: u.globalName,
    nick: guildId ? (GuildMemberStore.getNick(guildId, u.id) ?? undefined) : undefined, avatar: u.avatar
});

function localCandidateIds(guildId: string): string[] {
    const ids = new Set<string>();
    try { for (const uid of Object.keys(VoiceStateStore.getVoiceStates(guildId) ?? {})) ids.add(uid); } catch { /* */ }
    try { for (const uid of GuildMemberStore.getMemberIds(guildId)) ids.add(uid); } catch { /* */ }
    for (const cid of [SelectedChannelStore.getChannelId(), SelectedChannelStore.getVoiceChannelId()]) {
        if (!cid) continue;
        try {
            for (const row of (ChannelMemberStore.getRows(guildId, cid) ?? []) as any[]) {
                const id = row?.user?.id ?? row?.userId;
                if (id) ids.add(id);
            }
        } catch { /* */ }
    }
    return [...ids];
}

interface ServerBrief { id: string; name: string; short: string; icon: string | null; }
interface GlobalHit { m: FoundMember; servers: ServerBrief[]; }

function serverBrief(gid: string, guild: any): ServerBrief {
    const name = guild?.name ?? "Unknown server";
    return {
        id: gid,
        name,
        short: name.trim().split(/\s+/)[0] || name,
        icon: guild?.icon ? `https://cdn.discordapp.com/icons/${gid}/${guild.icon}.webp?size=32` : null
    };
}

const nameMatches = (m: FoundMember, lower: string) =>
    m.username.toLowerCase().includes(lower) || m.globalName?.toLowerCase().includes(lower) || m.nick?.toLowerCase().includes(lower);

interface VoiceLoc { channelId: string; name: string; server: string; }

function voiceLocation(userId: string): VoiceLoc | null {
    const cid = VoiceStateStore.getVoiceStateForUser(userId)?.channelId;
    if (!cid) return null;
    const ch = ChannelStore.getChannel(cid) as any;
    if (!ch) return null;
    const server = ch.guild_id ? (GuildStore.getGuild(ch.guild_id)?.name ?? "") : "";
    return { channelId: cid, name: ch.name ?? "voice", server };
}

const goToChannel = (channelId: string, close: () => void) => { ChannelRouter.transitionToChannel(channelId); close(); };

async function searchAllServers(query: string): Promise<GlobalHit[]> {
    const raw = query.trim();
    if (!raw) return [];
    const byId = ID_RE.test(raw);
    const lower = raw.toLowerCase();
    const hits = new Map<string, GlobalHit>();
    const guilds = GuildStore.getGuilds();

    const add = (m: FoundMember, server?: ServerBrief) => {
        const hit = hits.get(m.id) ?? { m, servers: [] };
        if (server && !hit.servers.some(s => s.id === server.id)) hit.servers.push(server);
        hits.set(m.id, hit);
    };

    for (const gid in guilds) {
        const brief = serverBrief(gid, guilds[gid]);
        if (byId) {
            if (GuildMemberStore.isMember(gid, raw) || !!VoiceStateStore.getVoiceState(gid, raw)) {
                const m = memberOf(gid, raw);
                if (m) add(m, brief);
            }
        } else {
            for (const id of localCandidateIds(gid)) {
                const m = memberOf(gid, id);
                if (m && nameMatches(m, lower)) add(m, brief);
            }
        }
    }

    if (!byId) {
        const users = (UserStore as any).getUsers?.() ?? {};
        for (const id in users) {
            if (hits.has(id)) continue;
            const m = userToMember(users[id]);
            if (nameMatches(m, lower)) add(m);
            if (hits.size >= 100) break;
        }
    }

    if (byId && !hits.has(raw)) {
        try {
            const u = await UserUtils.getUser(raw) as any;
            if (u) add(userToMember(u));
        } catch { /* */ }
    }

    return [...hits.values()];
}

type QuickPreset = "in_voice" | "tagged" | "recent_met" | "current_guild" | "friends";

let recentMigrated = false;
function loadRecentSearches(): RecentSearchItem[] {
    if (!recentMigrated) {
        recentMigrated = true;
        try {
            const legacy = (Vencord.Settings.plugins as any)?.VcQuickKick?.recentSearches;
            if (Array.isArray(legacy) && legacy.length && !(settings.store.recentSearches?.length)) {
                settings.store.recentSearches = plain(legacy);
            }
        } catch { /* ignore */ }
    }
    const raw = settings.store.recentSearches;
    return Array.isArray(raw) ? raw.slice(0, 12) : [];
}

function saveRecentSearch(m: FoundMember, context?: string) {
    const list = loadRecentSearches().filter(x => x.id !== m.id);
    list.unshift({ id: m.id, username: m.username, globalName: m.globalName, avatar: m.avatar, when: Date.now(), context });
    settings.store.recentSearches = list.slice(0, 12);
}

function gatherSpotlightPeople(): Array<{ m: FoundMember; inVc: boolean; }> {
    const out: Array<{ m: FoundMember; inVc: boolean; }> = [];
    const seenIds = new Set<string>();
    const me = UserStore.getCurrentUser()?.id;
    const push = (id: string, inVc: boolean) => {
        if (!id || id === me || seenIds.has(id) || out.length >= 7) return;
        const u = UserStore.getUser(id) as any;
        if (!u) return;
        seenIds.add(id);
        out.push({ m: userToMember(u), inVc });
    };

    const myVc = SelectedChannelStore.getVoiceChannelId();
    if (myVc) {
        for (const uid of Object.keys(VoiceStateStore.getVoiceStatesForChannel(myVc) ?? {})) push(uid, true);
    }
    for (const gid of Object.keys(GuildStore.getGuilds())) {
        if (out.length >= 7) break;
        for (const uid of Object.keys(VoiceStateStore.getVoiceStates(gid) ?? {})) {
            push(uid, true);
            if (out.length >= 7) break;
        }
    }
    for (const r of loadRecentSearches()) push(r.id, !!voiceLocation(r.id));
    for (const p of getAllAboutProfiles().filter(x => x.meetCount > 0).sort((a, b) => (b.lastMet ?? 0) - (a.lastMet ?? 0))) {
        push(p.userId, !!voiceLocation(p.userId));
    }
    return out;
}

function runQuickPreset(preset: QuickPreset): GlobalHit[] {
    const me = UserStore.getCurrentUser()?.id;
    const guilds = GuildStore.getGuilds();
    const hits = new Map<string, GlobalHit>();
    const addId = (uid: string, gid?: string) => {
        if (!uid || uid === me) return;
        const u = UserStore.getUser(uid) as any;
        if (!u) return;
        const m = gid ? (memberOf(gid, uid) ?? userToMember(u)) : userToMember(u);
        const h = hits.get(uid) ?? { m, servers: [] };
        if (gid && guilds[gid] && !h.servers.some(s => s.id === gid)) h.servers.push(serverBrief(gid, guilds[gid]));
        hits.set(uid, h);
    };

    if (preset === "in_voice") {
        for (const gid of Object.keys(guilds)) {
            for (const uid of Object.keys(VoiceStateStore.getVoiceStates(gid) ?? {})) addId(uid, gid);
        }
    } else if (preset === "tagged") {
        for (const uid of Object.keys(settings.store.tags ?? {})) addId(uid);
    } else if (preset === "recent_met") {
        for (const p of getAllAboutProfiles().filter(x => x.meetCount > 0).sort((a, b) => (b.lastMet ?? 0) - (a.lastMet ?? 0))) addId(p.userId);
    } else if (preset === "current_guild") {
        const gid = ChannelStore.getChannel(SelectedChannelStore.getChannelId()!)?.guild_id ?? currentGuildId();
        if (gid) for (const uid of localCandidateIds(gid).slice(0, 80)) addId(uid, gid);
    } else if (preset === "friends") {
        for (const uid of (RelationshipStore?.getFriendIDs?.() ?? []).slice(0, 80)) addId(uid);
    }
    return [...hits.values()];
}

export function SearchMembersModal({ modalProps }: { modalProps: RenderModalProps; }) {
    const [theme, toggleTheme] = useHubTheme();
    const [query, setQuery] = useState("");
    const [preset, setPreset] = useState<QuickPreset | null>(null);
    const [results, setResults] = useState<GlobalHit[] | null>(null);
    const [loading, setLoading] = useState(false);
    const [selectedIdx, setSelectedIdx] = useState(0);
    const [recents, setRecents] = useState<RecentSearchItem[]>(loadRecentSearches);
    const inputRef = useRef<HTMLInputElement>(null);

    const spotlight = gatherSpotlightPeople();

    useEffect(() => {
        const q = query.trim();
        if (!q && !preset) { setResults(null); setLoading(false); return; }
        if (preset && !q) {
            setResults(runQuickPreset(preset));
            setLoading(false);
            setSelectedIdx(0);
            return;
        }
        setLoading(true);
        let stale = false;
        const timer = setTimeout(async () => {
            const r = await searchAllServers(q);
            if (stale) return;
            for (const hit of r) recordUserSighting(hit.m.id, hit.servers[0]?.id);
            setResults(r);
            setLoading(false);
            setSelectedIdx(0);
        }, 250);
        return () => { stale = true; clearTimeout(timer); };
    }, [query, preset]);

    const sortedResults = results
        ? [...results]
            .map(h => ({ ...h, voice: voiceLocation(h.m.id) }))
            .sort((a, b) => Number(!!b.voice) - Number(!!a.voice))
        : [];

    const mention = (m: FoundMember, voice?: VoiceLoc | null) => {
        saveRecentSearch(m, voice ? `In ${voice.name}` : undefined);
        setRecents(loadRecentSearches());
        insertTextIntoChatInputBox(`<@${m.id}> `);
        modalProps.onClose();
        toast(`Added @${m.globalName ?? m.username} to the chat box`, "success");
    };

    const inspectProfile = (m: FoundMember, voice?: VoiceLoc | null) => {
        recordUserSighting(m.id);
        saveRecentSearch(m, voice ? `In ${voice.name}` : undefined);
        setRecents(loadRecentSearches());
        openUserProfile(m.id);
    };

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (!sortedResults.length) return;
        if (e.key === "ArrowDown") {
            e.preventDefault();
            setSelectedIdx(i => (i + 1) % sortedResults.length);
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setSelectedIdx(i => (i - 1 + sortedResults.length) % sortedResults.length);
        } else if (e.key === "Enter") {
            const hit = sortedResults[Math.min(selectedIdx, sortedResults.length - 1)];
            if (hit) {
                e.preventDefault();
                mention(hit.m, hit.voice);
            }
        }
    };

    const showHome = !query.trim() && !preset;
    const clampedIdx = sortedResults.length ? Math.min(selectedIdx, sortedResults.length - 1) : 0;

    return (
        <ModalRoot {...modalProps} size={ModalSize.SMALL} className="vc-fm-modal-root">
            <div className="vc-hub-cp vc-fm-shell" data-theme={theme} onKeyDown={onKeyDown}>
                <div className="vc-fm-topbar">
                    <button
                        className="vc-fm-icon-circle"
                        title={showHome ? "Jump to Join Log" : "Back to Discover"}
                        onClick={() => {
                            if (!showHome) { setQuery(""); setPreset(null); }
                            else { modalProps.onClose(); openJoinLogModal(); }
                        }}
                    >
                        {showHome ? (
                            <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                                <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                                <path d="M3 3v5h5" />
                                <path d="M12 7v5l3 2" />
                            </svg>
                        ) : (
                            <span style={{ fontSize: 12, fontWeight: 600 }}>←</span>
                        )}
                    </button>
                    <span className="vc-fm-top-title">Find Member</span>
                    <div className="vc-fm-top-right">
                        <button className="vc-hub-theme-btn" onClick={toggleTheme} title="Switch Dark / White mode">
                            {theme === "dark" ? "☀ Light" : "🌙 Dark"}
                        </button>
                        <button className="vc-fm-icon-circle" onClick={modalProps.onClose} aria-label="Close">✕</button>
                    </div>
                </div>

                <div className="vc-fm-hero">
                    {showHome && (
                        <div className="vc-fm-hero-sub">Search across every server — voice users appear first</div>
                    )}
                    <div className="vc-fm-pill-search">
                        <svg className="vc-hub-search-icon" width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                            <circle cx="11" cy="11" r="7" />
                            <path d="M21 21l-4.3-4.3" />
                        </svg>
                        <input
                            ref={inputRef}
                            className="vc-hub-search-input"
                            value={query}
                            onChange={e => { setQuery(e.currentTarget.value); if (preset) setPreset(null); }}
                            placeholder="Name, nickname, or user ID…"
                            autoFocus
                        />
                        {(query || preset) && (
                            <button className="vc-hub-clear-x" onClick={() => { setQuery(""); setPreset(null); }} aria-label="Clear search">✕</button>
                        )}
                    </div>
                </div>

                <div className="vc-fm-body">
                    {showHome ? (
                        <>
                            {spotlight.length > 0 && (
                                <>
                                    <div className="vc-fm-section-label">Active in Voice &amp; Recent</div>
                                    <div className="vc-fm-avatars">
                                        {spotlight.slice(0, 6).map(({ m, inVc }) => (
                                            <button
                                                key={m.id}
                                                className="vc-fm-avatar-btn"
                                                title={`${m.globalName ?? m.username}${inVc ? " (in voice)" : ""}`}
                                                onClick={() => setQuery(m.username)}
                                            >
                                                <span className={"vc-fm-avatar-ring" + (inVc ? " vc-fm-avatar-ring-vc" : "")}>
                                                    <img className="vc-fm-avatar-img" src={apiAvatarUrl(m)} alt="" loading="lazy" />
                                                </span>
                                                <span className="vc-fm-avatar-name">{m.globalName ?? m.username}</span>
                                            </button>
                                        ))}
                                    </div>
                                </>
                            )}

                            <div className="vc-fm-section-label">Quick Filters</div>
                            <div className="vc-fm-prompts">
                                <button className="vc-fm-prompt-chip" onClick={() => setPreset("in_voice")}>
                                    <span style={{ color: "#22c55e" }}>🔊</span> In Voice
                                </button>
                                <button className="vc-fm-prompt-chip" onClick={() => setPreset("tagged")}>
                                    <span style={{ color: "#f43f5e" }}>⚡</span> AutoKick
                                </button>
                                <button className="vc-fm-prompt-chip" onClick={() => setPreset("recent_met")}>
                                    <span style={{ color: "#8b5cf6" }}>🕒</span> Recent
                                </button>
                                <button className="vc-fm-prompt-chip" onClick={() => setPreset("current_guild")}>
                                    <span style={{ color: "#3b82f6" }}>🛡</span> Server
                                </button>
                                <button className="vc-fm-prompt-chip" onClick={() => setPreset("friends")}>
                                    <span style={{ color: "#f59e0b" }}>🤝</span> Friends
                                </button>
                            </div>

                            <div className="vc-fm-features">
                                <button className="vc-fm-feature" onClick={() => inputRef.current?.focus()}>
                                    <span className="vc-fm-feature-ico vc-fm-ico-amber">
                                        <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18" /></svg>
                                    </span>
                                    <span>By ID</span>
                                </button>
                                <button className="vc-fm-feature" onClick={() => setPreset("in_voice")}>
                                    <span className="vc-fm-feature-ico vc-fm-ico-rose">
                                        <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" /><path d="M19 10v2a7 7 0 0 1-14 0v-2" /></svg>
                                    </span>
                                    <span>In VC</span>
                                </button>
                                <button className="vc-fm-feature" onClick={() => { modalProps.onClose(); openBulk(); }}>
                                    <span className="vc-fm-feature-ico vc-fm-ico-violet">
                                        <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /></svg>
                                    </span>
                                    <span>Bulk</span>
                                </button>
                                <button className="vc-fm-feature" onClick={() => { modalProps.onClose(); openJoinLogModal(); }}>
                                    <span className="vc-fm-feature-ico vc-fm-ico-cyan">
                                        <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></svg>
                                    </span>
                                    <span>Join Log</span>
                                </button>
                            </div>

                            {recents.length > 0 && (
                                <>
                                    <div className="vc-fm-recent-head">
                                        <span className="vc-fm-section-label" style={{ margin: 0 }}>Your Searches ›</span>
                                        <button
                                            className="vc-hub-pill"
                                            onClick={() => {
                                                settings.store.recentSearches = [];
                                                setRecents([]);
                                            }}
                                        >
                                            Clear
                                        </button>
                                    </div>
                                    <div className="vc-fm-recent-card">
                                        {recents.slice(0, 3).map(r => (
                                            <div key={r.id} className="vc-fm-recent-row" onClick={() => setQuery(r.id)}>
                                                <img className="vc-fm-recent-avatar" src={apiAvatarUrl(r)} alt="" loading="lazy" />
                                                <div className="vc-fm-result-main">
                                                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                                        <span className="vc-fm-result-title">{r.globalName ?? r.username}</span>
                                                        <AboutCardBadges userId={r.id} compact />
                                                    </div>
                                                    <span className="vc-fm-result-sub">@{r.username}{r.context ? ` · ${r.context}` : ""} · {ago(r.when)}</span>
                                                </div>
                                                <span className="vc-hub-badge">Lookup ↗</span>
                                            </div>
                                        ))}
                                    </div>
                                </>
                            )}
                        </>
                    ) : loading ? (
                        <div className="vc-hub-empty">
                            <div className="vc-hub-empty-title">Searching…</div>
                            <div className="vc-hub-empty-sub">Checking loaded servers and cached members.</div>
                        </div>
                    ) : sortedResults.length === 0 ? (
                        <div className="vc-hub-empty">
                            <div className="vc-hub-empty-title">No matches found</div>
                            <div className="vc-hub-empty-sub">Try their exact user ID or username, or clear the filter.</div>
                            <button className="vc-hub-pill" onClick={() => { setQuery(""); setPreset(null); }}>Clear filters</button>
                        </div>
                    ) : (
                        <>
                            <div className="vc-hub-sec">
                                <span>{preset ? preset.replace("_", " ") : "Matches"}</span>
                                <span className="vc-hub-sec-cnt">{sortedResults.length}</span>
                            </div>
                            {sortedResults.map(({ m, servers, voice }, i) => (
                                <div
                                    key={m.id}
                                    className={"vc-fm-result-row" + (i === clampedIdx ? " vc-fm-result-row-sel" : "")}
                                    onMouseEnter={() => setSelectedIdx(i)}
                                >
                                    <img
                                        className="vc-fm-recent-avatar"
                                        src={apiAvatarUrl(m)}
                                        alt=""
                                        loading="lazy"
                                        style={{ cursor: "pointer" }}
                                        onClick={() => inspectProfile(m, voice)}
                                    />
                                    <div className="vc-fm-result-main">
                                        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flexWrap: "wrap" }}>
                                            <span className="vc-fm-result-title" onClick={() => inspectProfile(m, voice)}>
                                                {m.globalName ?? m.username}
                                            </span>
                                            <AboutCardBadges userId={m.id} compact />
                                            <span className="vc-fm-result-sub">@{m.username}</span>
                                        </div>
                                        <div className="vc-fm-result-sub">
                                            {voice
                                                ? <span className="vc-qk-voice" onClick={() => goToChannel(voice.channelId, modalProps.onClose)}>🔊 {voice.name}{voice.server ? ` · ${voice.server}` : ""}</span>
                                                : <span>{servers.length ? servers.map(s => s.name).slice(0, 3).join(" · ") : m.id}</span>}
                                        </div>
                                    </div>
                                    <div className="vc-fm-result-actions">
                                        {voice && (
                                            <button className="vc-hub-pill vc-hub-badge-on" onClick={() => goToChannel(voice.channelId, modalProps.onClose)}>
                                                Go to VC
                                            </button>
                                        )}
                                        <button className="vc-hub-pill" onClick={() => mention(m, voice)}>Mention</button>
                                        <button className="vc-hub-pill" onClick={() => inspectProfile(m, voice)}>Profile</button>
                                    </div>
                                </div>
                            ))}
                        </>
                    )}
                </div>

                <div className="vc-hub-footer">
                    <div className="vc-hub-footer-hints">
                        <span className="vc-hub-hint"><span className="vc-hub-kbd">↑↓</span> Select</span>
                        <span className="vc-hub-hint"><span className="vc-hub-kbd">↵</span> Mention</span>
                        <span className="vc-hub-hint"><span className="vc-hub-kbd">ESC</span> Close</span>
                    </div>
                    <span>{theme === "dark" ? "Dark" : "White"} mode</span>
                </div>
            </div>
        </ModalRoot>
    );
}

export function openSearchMembers() {
    openModal(p => <ErrorBoundary><SearchMembersModal modalProps={p} /></ErrorBoundary>);
}
