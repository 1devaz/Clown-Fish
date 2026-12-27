/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import ErrorBoundary from "@components/ErrorBoundary";
import { insertTextIntoChatInputBox, openUserProfile, sendMessage } from "@utils/discord";
import { IconProps } from "@utils/types";
import type { RenderModalProps, User } from "@vencord/discord-types";
import { findStoreLazy } from "@webpack";
import {
    ChannelStore, ContextMenuApi, GuildStore, Menu, MessageActions, openModal,
    PermissionsBits, PermissionStore, Popout, RestAPI, SelectedChannelStore,
    Tooltip, useEffect, UserStore, useRef, useState, useStateFromStores, VoiceStateStore
} from "@webpack/common";

const ApplicationStreamingStore = findStoreLazy("ApplicationStreamingStore");

import { AboutCardBadges, recordUserSighting, seenText, startTogether, stopAllTogether, stopTogether, updateTileAboutDom } from "./about";
import { getTag, getTagAsync, setTag, updateTileAutoKickDom } from "./autokick";
import { inputText, logger, plain, ServerConfig, settings } from "./settings";
import { confirmDialog, Modal, Text, TextInput, toast } from "./ui";

export const triggerOpenFinder = () => window.dispatchEvent(new CustomEvent("vc-cf-open-finder"));
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const displayName = (user?: User | null, fallback = "?") => (user as any)?.globalName ?? user?.username ?? fallback;

export const currentGuildId = () => ChannelStore.getChannel(SelectedChannelStore.getVoiceChannelId()!)?.guild_id ?? null;

type UserAction = "kick" | "reject" | "mute" | "unmute" | "permit" | "cowner";
type ChannelAction = "lock" | "unlock" | "hide" | "unhide" | "claim" | "name" | "limit";

const USER_ACTIONS: { id: UserAction; label: string; danger?: boolean; }[] = [
    { id: "reject", label: "Reject", danger: true },
    { id: "kick", label: "Kick", danger: true },
    { id: "mute", label: "Text mute (chat)" },
    { id: "unmute", label: "Text unmute (chat)" },
    { id: "permit", label: "Permit (allow in)" },
    { id: "cowner", label: "Add co-owner" }
];

const PAST: Record<UserAction, string> = {
    kick: "Kicked",
    reject: "Rejected",
    mute: "Text-muted",
    unmute: "Text-unmuted",
    permit: "Permitted",
    cowner: "Made co-owner:"
};

const COMMAND_KEYS: { key: string; label: string; }[] = [
    { key: "kick", label: "Kick" }, { key: "reject", label: "Reject" }, { key: "mute", label: "Text mute" }, { key: "unmute", label: "Text unmute" },
    { key: "permit", label: "Permit" }, { key: "cowner", label: "Add co-owner" }, { key: "lock", label: "Lock" }, { key: "unlock", label: "Unlock" },
    { key: "hide", label: "Hide" }, { key: "unhide", label: "Unhide" }, { key: "claim", label: "Claim" }, { key: "name", label: "Rename" }, { key: "limit", label: "User limit" }
];

// ---------- Bot Dialects ----------

interface Dialect {
    id: string;
    label: string;
    prefix?: string;
    match(cmds: string[]): boolean;
    commands: Partial<Record<string, string>>;
    unsupported: string[];
}

const DIALECTS: Dialect[] = [
    {
        id: "socialize",
        label: "Socialize (!voice)",
        prefix: "!v",
        match: cmds => cmds.includes("voice size") && cmds.includes("voice permit") && cmds.includes("voice ban"),
        commands: {
            reject: "{p} ban {id}",
            limit: "{p} size {text}"
        },
        unsupported: ["mute", "unmute", "hide", "unhide", "cowner"]
    }
];

const dialectById = (id?: string): Dialect | undefined => DIALECTS.find(d => d.id === id);
const guildDialect = (guildId = currentGuildId()): Dialect | undefined => dialectById((guildId ? settings.store.serverCommands?.[guildId] : undefined)?.dialect);
const isUnsupported = (key: string): boolean => guildDialect()?.unsupported.includes(key) ?? false;

interface BotInfo { id: string; name: string; commands: string[]; }
const VOICE_HINT = /voice|vc|reject|permit|lock|unlock|claim|kick|limit|channel|room|temp/i;
const botCache = new Map<string, BotInfo[]>();

function detectDialect(guildId: string, bots: BotInfo[]) {
    const hit = DIALECTS.find(d => bots.some(b => d.match(b.commands)));
    const current = settings.store.serverCommands?.[guildId]?.dialect;
    if ((hit?.id ?? undefined) === (current ?? undefined)) return;
    const all: Record<string, ServerConfig> = plain(settings.store.serverCommands);
    const next: ServerConfig = { ...(all[guildId] ?? {}) };
    if (hit) next.dialect = hit.id; else delete next.dialect;
    all[guildId] = next;
    settings.store.serverCommands = all;
}

export async function fetchVoiceBots(guildId: string): Promise<BotInfo[]> {
    if (botCache.has(guildId)) return botCache.get(guildId)!;
    try {
        const { body } = await RestAPI.get({ url: `/guilds/${guildId}/application-command-index` });
        const apps = new Map<string, string>((body?.applications ?? []).map((a: any) => [a.id, a.name]));
        const byApp = new Map<string, string[]>();
        for (const c of body?.application_commands ?? []) {
            if (c.type && c.type !== 1) continue;
            const names: string[] = [];
            const subs = (c.options ?? []).filter((o: any) => o.type === 1 || o.type === 2);
            if (!subs.length) names.push(c.name);
            for (const o of subs) {
                if (o.type === 1) names.push(`${c.name} ${o.name}`);
                else for (const so of o.options ?? []) names.push(`${c.name} ${o.name} ${so.name}`);
            }
            byApp.set(c.application_id, [...(byApp.get(c.application_id) ?? []), ...names]);
        }
        const bots = [...byApp]
            .filter(([id, cmds]) => VOICE_HINT.test(apps.get(id) ?? "") || cmds.filter(n => VOICE_HINT.test(n)).length >= 2)
            .map(([id, cmds]) => ({ id, name: apps.get(id) ?? "Unknown bot", commands: cmds.filter(n => VOICE_HINT.test(n)).concat(cmds.filter(n => !VOICE_HINT.test(n))) }));
        botCache.set(guildId, bots);
        detectDialect(guildId, bots);
        return bots;
    } catch (e) {
        logger.warn("couldn't load slash commands", e);
        return [];
    }
}

function getCommand(key: string, guildId = currentGuildId()): string {
    const cfg: ServerConfig = (guildId && settings.store.serverCommands?.[guildId]) || {};
    const dia = dialectById(cfg.dialect);
    const tpl = cfg.commands?.[key]?.trim() || dia?.commands[key] || ((settings.store as any)[`${key}Command`] as string);
    const prefix = cfg.prefix?.trim() || cfg.detected || dia?.prefix || settings.store.defaultPrefix?.trim() || ".v";
    return tpl.replace(/^(\{p\}|\.v)(?=\s|$)/, prefix).replaceAll("{p}", prefix);
}

const pendingDeletes = new Map<string, number>();

function sendCommand(content: string): boolean {
    const channelId = SelectedChannelStore.getVoiceChannelId();
    if (!channelId) {
        toast("You're not in a voice channel", "failure");
        return false;
    }
    const now = Date.now();
    pendingDeletes.forEach((expiry, key) => { if (expiry < now) pendingDeletes.delete(key); });
    pendingDeletes.set(`${channelId}|${content}`, now + 30_000);
    sendMessage(channelId, { content });
    return true;
}

// ---------- Prefix Auto-Detect ----------

const VC_VERBS = "kick|reject|permit|lock|unlock|hide|unhide|claim|unclaim|limit|name|rename|tmute|tunmute|cowner|owner|transfer|ban|unban|mute|unmute|invite|sb|soundboard|activity|activities|status|bitrate";
const CANDIDATE_RE = new RegExp(`^(\\S{1,6})\\s+(?:${VC_VERBS})\\b`, "i");
const candidates = new Map<string, { prefix: string; until: number; }>();
const notifiedGuilds = new Set<string>();

function learnPrefix(message: any) {
    const channel = ChannelStore.getChannel(message.channel_id);
    const guildId = channel?.guild_id;
    if (!guildId) return;

    const existing: ServerConfig | undefined = settings.store.serverCommands?.[guildId];
    if (existing?.prefix || existing?.detected) return;

    if (!message.author?.bot) {
        const prefix = message.content?.match(CANDIDATE_RE)?.[1];
        if (prefix && /[^a-z0-9]/i.test(prefix) && !/^<[@#]/.test(prefix)) candidates.set(message.channel_id, { prefix, until: Date.now() + 8000 });
        return;
    }

    const cand = candidates.get(message.channel_id);
    if (!cand || cand.until < Date.now()) return;
    candidates.delete(message.channel_id);

    const all: Record<string, ServerConfig> = plain(settings.store.serverCommands);
    all[guildId] = { ...(all[guildId] ?? {}), detected: cand.prefix, detectedBot: message.author.id };
    settings.store.serverCommands = all;

    if (!notifiedGuilds.has(guildId)) {
        notifiedGuilds.add(guildId);
        toast(`Detected ${cand.prefix} as the VC bot prefix for ${GuildStore.getGuild(guildId)?.name ?? "this server"}`, "success");
    }
}

export function onVcControlsMessageCreate({ message, optimistic }: { message: any; optimistic?: boolean; }) {
    if (optimistic || !message?.id || !message.channel_id) return;
    try { learnPrefix(message); } catch (e) { logger.error("prefix detect failed", e); }
    if (message.author?.id !== UserStore.getCurrentUser()?.id) return;

    const key = `${message.channel_id}|${message.content}`;
    const expiry = pendingDeletes.get(key);
    if (!expiry) return;
    pendingDeletes.delete(key);
    if (expiry < Date.now()) return;

    setTimeout(() => MessageActions.deleteMessage(message.channel_id, message.id), Math.max(0, settings.store.deleteDelay) * 1000);
}

// ---------- User & Channel Actions ----------

const removed = new Map<string, { kind: "kick" | "reject"; time: number; }>();
const permitted = new Map<string, number>();
let ownedChannel: string | null = null;
const iOwnThisVc = (channelId: string) => ownedChannel === channelId;

function noteRemoved(kind: "kick" | "reject", id: string, tag: boolean) {
    permitted.delete(id);
    removed.delete(id);
    removed.set(id, { kind, time: Date.now() });
    if (removed.size > 25) removed.delete(removed.keys().next().value!);

    if (tag && settings.store.alsoTag && !getTag(id)) {
        setTag(id, kind === "kick" ? "KICKED" : "REJECTED");
    }
}

function permitId(id: string): boolean {
    const template = getCommand("permit");
    if (!sendCommand(template.replaceAll("{id}", id))) return false;
    removed.delete(id);
    permitted.set(id, Date.now());
    const msg = (settings.store.permitMessage as string)?.trim();
    const channelId = SelectedChannelStore.getVoiceChannelId();
    if (msg && channelId) setTimeout(() => sendMessage(channelId, { content: msg.replaceAll("{id}", id) }), 800);
    toast(`Permitted ${displayName(UserStore.getUser(id), id)}`, "success");
    return true;
}

function runUserAction(kind: UserAction, user: User, auto = false) {
    if (kind === "permit") { permitId(user.id); return; }
    const template = getCommand(kind);
    if (!sendCommand(template.replaceAll("{id}", user.id))) return;
    if (kind === "kick" || kind === "reject") noteRemoved(kind, user.id, !auto);
    toast(`${auto ? "Auto-" : ""}${PAST[kind].toLowerCase().replace(/^./, c => auto ? c : c.toUpperCase())} ${displayName(user)}`, auto ? "failure" : "success");
}

function runChannelAction(kind: ChannelAction, text?: string) {
    const content = getCommand(kind).replaceAll("{text}", text ?? "");
    if (!sendCommand(content)) return;
    if (kind === "claim") ownedChannel = SelectedChannelStore.getVoiceChannelId() ?? null;
    toast(`Sent: ${content}`, "success");
}

function quickAction(user: User) {
    const kind = settings.store.action === "kick" ? "kick" : "reject";
    if (!settings.store.confirmClick) return runUserAction(kind, user);
    confirmDialog({
        title: `${kind === "kick" ? "Kick" : "Reject"} ${displayName(user)}?`,
        body: kind === "kick"
            ? "They are removed from your VC but can join again."
            : "They are removed from your VC and can't come back until you permit them.",
        confirmText: kind === "kick" ? "Kick" : "Reject",
        danger: true,
        onConfirm: () => runUserAction(kind, user)
    });
}

// ---------- Join Log ----------

interface LogEntry { userId: string; type: "join" | "leave"; time: number; channel: string; }
const joinLog: LogEntry[] = [];
const logListeners = new Set<() => void>();
const addLog = (e: LogEntry) => {
    joinLog.unshift(e);
    if (joinLog.length > 300) joinLog.pop();
    logListeners.forEach(f => f());
};
export const getJoinLogLength = () => joinLog.length;

const LOG_PAGE_SIZE = 15;
type LogFilter = "all" | "join" | "leave";
const LOG_FILTERS: { id: LogFilter; label: string; }[] = [{ id: "all", label: "All" }, { id: "join", label: "Joined" }, { id: "leave", label: "Left" }];

function avatarUrl(userId: string) {
    const u = UserStore.getUser(userId) as any;
    if (u?.getAvatarURL) return u.getAvatarURL(undefined, 64, false);
    return `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(userId) >> 22n) % 6n)}.png`;
}

export function JoinLogModal({ modalProps }: { modalProps: RenderModalProps; }) {
    const [, force] = useState(0);
    const [page, setPage] = useState(0);
    const [filter, setFilter] = useState<LogFilter>("all");
    const [query, setQuery] = useState("");
    useEffect(() => {
        const f = () => force(x => x + 1);
        logListeners.add(f);
        return () => void logListeners.delete(f);
    }, []);

    const q = query.trim().toLowerCase();
    const filtered = joinLog.filter(e => {
        if (filter !== "all" && e.type !== filter) return false;
        if (!q) return true;
        const u = UserStore.getUser(e.userId);
        return e.userId.includes(q) || displayName(u, "").toLowerCase().includes(q) || !!u?.username?.toLowerCase().includes(q);
    });
    const pages = Math.max(1, Math.ceil(filtered.length / LOG_PAGE_SIZE));
    const cur = Math.min(page, pages - 1);
    const rows = filtered.slice(cur * LOG_PAGE_SIZE, (cur + 1) * LOG_PAGE_SIZE);
    const clear = () => { joinLog.length = 0; logListeners.forEach(f => f()); };

    return (
        <Modal {...modalProps} title="VC join log" subtitle={`${joinLog.length} event${joinLog.length === 1 ? "" : "s"} this session · newest first`} size="md">
            {joinLog.length === 0
                ? <Text variant="text-md/normal">Nothing yet. Joins and leaves while you're in a VC appear here.</Text>
                : (
                    <>
                        <div className="vc-qk-log-tools">
                            <TextInput value={query} onChange={v => { setQuery(inputText(v)); setPage(0); }} placeholder="Filter by name or ID…" autoFocus />
                            <div className="vc-qk-log-pills">
                                {LOG_FILTERS.map(f => (
                                    <button key={f.id} className={"vc-qk-pill" + (filter === f.id ? " vc-qk-pill-on" : "")} onClick={() => { setFilter(f.id); setPage(0); }}>{f.label}</button>
                                ))}
                            </div>
                            <button className="vc-qk-pill vc-qk-pill-danger" onClick={clear}>Clear log</button>
                        </div>
                        {rows.length === 0 ? (
                            <Text variant="text-md/normal" style={{ padding: "12px 0" }}>Nothing matches.</Text>
                        ) : (
                            <table className="vc-qk-table">
                                <thead>
                                    <tr>
                                        <th>User</th>
                                        <th>Event</th>
                                        <th>Channel</th>
                                        <th>Time</th>
                                        <th>ID</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {rows.map((e, i) => {
                                        const u = UserStore.getUser(e.userId);
                                        const tag = getTag(e.userId);
                                        return (
                                            <tr key={`${e.time}-${e.userId}-${i}`}>
                                                <td>
                                                    <div className="vc-qk-table-user">
                                                        <img
                                                            className="vc-qk-table-avatar"
                                                            src={avatarUrl(e.userId)}
                                                            alt=""
                                                            loading="lazy"
                                                            title="Click to view profile"
                                                            onClick={() => openUserProfile(e.userId)}
                                                        />
                                                        <div className="vc-qk-table-namecol">
                                                            <span
                                                                className="vc-quickkick-log-name vc-qk-table-link"
                                                                title={`Click to view profile · ${seenText(e.userId)}`}
                                                                onClick={() => openUserProfile(e.userId)}
                                                            >{displayName(u, e.userId)}</span>
                                                            {tag && <span className="vc-vctagger-badge vc-vctagger-compact">⚠ {tag.label}</span>}
                                                        </div>
                                                        <AboutCardBadges userId={e.userId} compact />
                                                    </div>
                                                </td>
                                                <td><span className={e.type === "join" ? "vc-quickkick-in" : "vc-quickkick-out"}>{e.type === "join" ? "→ joined" : "← left"}</span></td>
                                                <td className="vc-quickkick-log-meta">{e.channel}</td>
                                                <td className="vc-quickkick-log-time" title={new Date(e.time).toLocaleString()}>{new Date(e.time).toLocaleTimeString()}</td>
                                                <td>
                                                    <span
                                                        className="vc-quickkick-log-id"
                                                        title="Click to mention them in chat"
                                                        onClick={() => {
                                                            insertTextIntoChatInputBox(`<@${e.userId}> `);
                                                            modalProps.onClose();
                                                            toast(`Added @${displayName(u, e.userId)} to the chat box`, "success");
                                                        }}
                                                    >{e.userId}</span>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        )}
                        {pages > 1 && (
                            <div className="vc-quickkick-pager">
                                <button disabled={cur === 0} onClick={() => setPage(0)}>«</button>
                                <button disabled={cur === 0} onClick={() => setPage(cur - 1)}>‹ Prev</button>
                                <span>Page {cur + 1} / {pages}</span>
                                <button disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)}>Next ›</button>
                                <button disabled={cur >= pages - 1} onClick={() => setPage(pages - 1)}>»</button>
                            </div>
                        )}
                    </>
                )}
        </Modal>
    );
}

export const openJoinLogModal = () => openModal(p => <ErrorBoundary><JoinLogModal modalProps={p} /></ErrorBoundary>);

// ---------- Bulk Kick / Reject / Permit ----------

let bulkRunning = false;
let bulkStop = false;

async function runBulk(kind: "kick" | "reject", ids: string[]) {
    if (bulkRunning) return toast("A bulk action is already running", "failure");
    bulkRunning = true;
    bulkStop = false;
    try {
        const per = Math.max(1, Math.floor(settings.store.bulkPerCommand));
        const template = getCommand(kind);
        for (let i = 0; i < ids.length; i += per) {
            if (bulkStop) return toast(`Stopped after ${i} of ${ids.length}`, "failure");
            const chunk = ids.slice(i, i + per);
            if (!sendCommand(template.replaceAll("{id}", chunk.join(" ")))) return;
            chunk.forEach(id => noteRemoved(kind, id, true));
            if (i + per < ids.length) await sleep(Math.max(0.5, settings.store.bulkDelay) * 1000);
        }
        toast(`${PAST[kind]} ${ids.length} user${ids.length === 1 ? "" : "s"}`, "success");
    } finally {
        bulkRunning = false;
    }
}

async function runBulkPermit(ids: string[]) {
    if (bulkRunning) return toast("A bulk action is already running", "failure");
    bulkRunning = true;
    bulkStop = false;
    try {
        for (let i = 0; i < ids.length; i++) {
            if (bulkStop) return toast(`Stopped after ${i} of ${ids.length}`, "failure");
            if (!permitId(ids[i])) return;
            if (i < ids.length - 1) await sleep(Math.max(0.5, settings.store.bulkDelay) * 1000);
        }
        toast(`Permitted ${ids.length} user${ids.length === 1 ? "" : "s"}`, "success");
    } finally {
        bulkRunning = false;
    }
}

function BulkModal({ modalProps }: { modalProps: RenderModalProps; }) {
    const me = UserStore.getCurrentUser()?.id;
    const myChan = useStateFromStores([SelectedChannelStore], () => SelectedChannelStore.getVoiceChannelId());
    const inVcKey = useStateFromStores([VoiceStateStore], () => Object.keys((myChan && VoiceStateStore.getVoiceStatesForChannel(myChan)) ?? {}).filter(id => id !== me).join(","), [myChan]);
    const inVc = inVcKey ? inVcKey.split(",") : [];
    const recent = [...removed.keys()].reverse().filter(id => !inVc.includes(id));
    const [picked, setPicked] = useState<Set<string>>(new Set());
    const [extra, setExtra] = useState("");

    const extraIds = [...new Set(extra.match(/\d{15,21}/g) ?? [])].filter(id => id !== me);
    const ids = [...new Set([...inVc, ...recent].filter(id => picked.has(id)).concat(extraIds))];
    const flip = (id: string) => setPicked(p => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
    const go = (kind: "kick" | "reject" | "permit") => {
        if (!ids.length) return;
        modalProps.onClose();
        kind === "permit" ? runBulkPermit(ids) : runBulk(kind, ids);
    };
    const row = (id: string, note?: string) => (
        <label key={id} className="vc-quickkick-bulk-row">
            <input type="checkbox" checked={picked.has(id)} onChange={() => flip(id)} />
            <img className="vc-quickkick-log-avatar" src={avatarUrl(id)} alt="" />
            <span className="vc-quickkick-log-name">{displayName(UserStore.getUser(id), id)}</span>
            <span className="vc-quickkick-log-meta">{note ?? id}</span>
        </label>
    );

    return (
        <Modal
            {...modalProps}
            title={`Bulk kick / reject / permit (${ids.length} selected)`}
            size="md"
            actions={[
                { text: `Reject ${ids.length}`, variant: "critical-primary", onClick: () => go("reject"), disabled: !ids.length },
                { text: `Kick ${ids.length}`, variant: "secondary", onClick: () => go("kick"), disabled: !ids.length },
                { text: `Permit ${ids.length}`, variant: "primary", onClick: () => go("permit"), disabled: !ids.length }
            ] as any}
        >
            <div className="vc-quickkick-bulk">
                <Text variant="text-sm/semibold">In your VC</Text>
                {inVc.length === 0
                    ? <Text variant="text-md/normal">Nobody else is in your VC.</Text>
                    : (
                        <>
                            <div className="vc-quickkick-bulk-tools">
                                <button onClick={() => setPicked(p => new Set([...p, ...inVc]))}>Select all</button>
                                <button onClick={() => setPicked(p => new Set([...p].filter(id => !inVc.includes(id))))}>Clear</button>
                            </div>
                            {inVc.map(id => row(id))}
                        </>
                    )}
                {recent.length > 0 && (
                    <>
                        <Text variant="text-sm/semibold" style={{ marginTop: 10 }}>Recently removed (for permit)</Text>
                        <div className="vc-quickkick-bulk-tools">
                            <button onClick={() => setPicked(p => new Set([...p, ...recent]))}>Select all</button>
                            <button onClick={() => setPicked(p => new Set([...p].filter(id => !recent.includes(id))))}>Clear</button>
                        </div>
                        {recent.map(id => {
                            const rm = removed.get(id)!;
                            return row(id, `${rm.kind === "kick" ? "kicked" : "rejected"} ${new Date(rm.time).toLocaleTimeString()}`);
                        })}
                    </>
                )}
                <Text variant="text-sm/normal" style={{ marginTop: 8 }}>Extra user IDs or @mentions:</Text>
                <textarea className="vc-quickkick-bulk-extra" value={extra} onChange={e => setExtra(e.currentTarget.value)} placeholder={"123456789012345678\n<@987654321098765432>"} />
            </div>
        </Modal>
    );
}

export const openBulk = () => openModal(p => <ErrorBoundary><BulkModal modalProps={p} /></ErrorBoundary>);

// ---------- Server Commands Modal ----------

function ServerCommandsModal({ modalProps, guildId }: { modalProps: RenderModalProps; guildId: string; }) {
    const saved: ServerConfig = settings.store.serverCommands?.[guildId] ?? {};
    const [prefix, setPrefix] = useState(saved.prefix ?? "");
    const [cmds, setCmds] = useState<Record<string, string>>(saved.commands ?? {});
    const guildName = GuildStore.getGuild(guildId)?.name ?? "this server";
    const [, rerender] = useState(0);
    const forgetDetected = () => {
        const all: Record<string, ServerConfig> = plain(settings.store.serverCommands);
        if (all[guildId]) {
            delete all[guildId].detected;
            delete all[guildId].detectedBot;
        }
        settings.store.serverCommands = all;
        notifiedGuilds.delete(guildId);
        rerender(x => x + 1);
        toast("Forgot detected prefix — it will re-learn on the next command", "success");
    };
    const usedPrefix = prefix.trim() || saved.detected || settings.store.defaultPrefix || ".v";
    const dia = dialectById(saved.dialect);
    const [bots, setBots] = useState<BotInfo[] | null>(null);
    useEffect(() => { fetchVoiceBots(guildId).then(setBots); }, [guildId]);
    const detectedBotName = saved.detectedBot && displayName(UserStore.getUser(saved.detectedBot), "a bot");

    const save = () => {
        try {
            const commands = Object.fromEntries(Object.entries(cmds).map(([k, v]) => [k, inputText(v).trim()]).filter(([, v]) => v));
            const all: Record<string, ServerConfig> = plain(settings.store.serverCommands);
            const cleanPrefix = inputText(prefix).trim();
            const next: ServerConfig = { ...all[guildId], prefix: cleanPrefix || undefined, commands };
            if (!next.prefix && !Object.keys(commands).length && !next.detected) delete all[guildId];
            else all[guildId] = next;
            settings.store.serverCommands = all;
            toast(`Saved commands for ${guildName}`, "success");
        } catch (e) {
            logger.error("saving server commands failed", e);
            toast("Couldn't save, see console", "failure");
        }
        modalProps.onClose();
    };

    return (
        <Modal {...modalProps} title={`Bot commands · ${guildName}`} size="md" actions={[{ text: "Save", variant: "primary", onClick: save }]}>
            <div className="vc-quickkick-srv">
                <div className="vc-quickkick-srv-detect">
                    {saved.detected
                        ? <>🔍 Auto-detected prefix: <b>{saved.detected}</b>{detectedBotName ? <> (answered by <b>{detectedBotName}</b>)</> : null} <button className="vc-quickkick-srv-forget" onClick={forgetDetected}>Forget</button></>
                        : <>🔍 No prefix detected yet. Use any VC command once (e.g. <b>!v lock</b>) and it learns from the bot reply.</>}
                </div>
                {dia && <div className="vc-quickkick-srv-detect">✅ Recognised bot: <b>{dia.label}</b>.</div>}
                {bots === null
                    ? <Text variant="text-xs/normal">Looking for voice bots…</Text>
                    : bots.length > 0 && (
                        <div className="vc-quickkick-srv-bots">
                            {bots.map(b => (
                                <div key={b.id}>
                                    <b>{b.name}</b>: {b.commands.slice(0, 20).map(c => <code key={c}>/{c}</code>)}
                                </div>
                            ))}
                        </div>
                    )}
                <Text variant="text-sm/normal" style={{ marginTop: 6 }}>Prefix override (default <b>{saved.detected || settings.store.defaultPrefix || ".v"}</b>)</Text>
                <TextInput value={prefix} onChange={v => setPrefix(inputText(v))} placeholder={saved.detected || settings.store.defaultPrefix || ".v"} />
                {COMMAND_KEYS.map(({ key, label }) => (
                    <div key={key} className="vc-quickkick-srv-row">
                        <span>{label}</span>
                        <TextInput
                            value={cmds[key] ?? ""}
                            onChange={v => setCmds(c => ({ ...c, [key]: inputText(v) }))}
                            placeholder={(dia?.commands[key] || ((settings.store as any)[`${key}Command`] as string)).replace(/^(\{p\}|\.v)(?=\s|$)/, usedPrefix)}
                        />
                    </div>
                ))}
            </div>
        </Modal>
    );
}

export function openServerCommands() {
    const guildId = currentGuildId();
    if (!guildId) return toast("Join a voice channel in the server first", "failure");
    openModal(p => <ErrorBoundary><ServerCommandsModal modalProps={p} guildId={guildId} /></ErrorBoundary>);
}

function PromptModal({ modalProps, title, placeholder, initial, onSubmit }: { modalProps: RenderModalProps; title: string; placeholder: string; initial?: string; onSubmit(v: string): boolean | void; }) {
    const [value, setValue] = useState(initial ?? "");
    const submit = () => {
        const v = inputText(value).trim();
        if (!v) return toast("Type something first", "failure");
        if (onSubmit(v) !== false) modalProps.onClose();
    };
    return (
        <Modal {...modalProps} title={title} actions={[{ text: "Send", variant: "primary", onClick: submit }]}>
            <div style={{ padding: "8px 0" }}>
                <TextInput value={value} onChange={v => setValue(inputText(v))} onEnter={submit} placeholder={placeholder} autoFocus />
            </div>
        </Modal>
    );
}

const prompt = (title: string, placeholder: string, onSubmit: (v: string) => boolean | void, initial?: string) =>
    openModal(p => <ErrorBoundary><PromptModal modalProps={p} title={title} placeholder={placeholder} initial={initial} onSubmit={onSubmit} /></ErrorBoundary>);

// ---------- Force Mute / Deafen + KickButton + Call Tiles ----------

function canVoiceMod(bit: bigint) {
    const chan = ChannelStore.getChannel(SelectedChannelStore.getVoiceChannelId()!);
    return !!chan && PermissionStore.can(bit, chan);
}

async function setVoiceFlag(user: User, flag: "mute" | "deaf", value: boolean) {
    const chan = ChannelStore.getChannel(SelectedChannelStore.getVoiceChannelId()!);
    if (!chan?.guild_id) return;
    try {
        await RestAPI.patch({ url: `/guilds/${chan.guild_id}/members/${user.id}`, body: { [flag]: value } });
        toast(`${value ? "Force " : "Un-"}${flag === "mute" ? "muted" : "deafened"} ${displayName(user)}`, "success");
    } catch (e: any) {
        toast(`Discord refused: ${e?.body?.message ?? e?.status ?? "no permission"}`, "failure");
    }
}

function openUserMenu(e: React.MouseEvent, user: User) {
    const voice = VoiceStateStore.getVoiceStateForUser(user.id) as any;
    const canMute = canVoiceMod(PermissionsBits.MUTE_MEMBERS);
    const canDeaf = canVoiceMod(PermissionsBits.DEAFEN_MEMBERS);
    ContextMenuApi.openContextMenu(e as any, () => (
        <Menu.Menu navId="vc-cf-vc-user" onClose={ContextMenuApi.closeContextMenu} aria-label="VC actions">
            <Menu.MenuGroup label={displayName(user)}>
                {USER_ACTIONS.filter(a => !isUnsupported(a.id)).map(a => (
                    <Menu.MenuItem key={a.id} id={`vc-cf-${a.id}`} label={a.label} color={a.danger ? "danger" : undefined} action={() => runUserAction(a.id, user)} />
                ))}
            </Menu.MenuGroup>
            <Menu.MenuGroup label={canMute || canDeaf ? "Voice (everyone)" : "Voice — no permission"}>
                <Menu.MenuItem id="vc-cf-forcemute" label={voice?.mute ? "Force unmute" : "Force mute"} color="danger" disabled={!canMute} action={() => setVoiceFlag(user, "mute", !voice?.mute)} />
                <Menu.MenuItem id="vc-cf-forcedeaf" label={voice?.deaf ? "Force undeafen" : "Force deafen"} color="danger" disabled={!canDeaf} action={() => setVoiceFlag(user, "deaf", !voice?.deaf)} />
            </Menu.MenuGroup>
        </Menu.Menu>
    ));
}

export function KickButton({ user }: { user: User; }) {
    const myChan = useStateFromStores([SelectedChannelStore], () => SelectedChannelStore.getVoiceChannelId());
    const inMyVc = useStateFromStores([VoiceStateStore], () => !!myChan && !!VoiceStateStore.getVoiceStatesForChannel(myChan)?.[user.id], [myChan, user.id]);
    const { action } = settings.use(["action"]);

    if (!inMyVc || user.id === UserStore.getCurrentUser()?.id) return null;

    const label = action === "kick" ? "Kick" : "Reject";
    return (
        <>
            <AboutCardBadges userId={user.id} compact />
            <Tooltip text={<>{label} {displayName(user)} · right-click for more<br />{seenText(user.id)}</>}>
                {props => (
                    <span
                        {...props}
                        className="vc-quickkick-btn"
                        role="button"
                        tabIndex={0}
                        aria-label={`${label} ${displayName(user)}`}
                        onMouseDown={e => e.stopPropagation()}
                        onClick={e => { e.preventDefault(); e.stopPropagation(); quickAction(user); }}
                        onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); quickAction(user); } }}
                        onContextMenu={e => { e.preventDefault(); e.stopPropagation(); openUserMenu(e, user); }}
                    >
                        ✕
                    </span>
                )}
            </Tooltip>
        </>
    );
}

const TILE_SEL = "[data-selenium-video-tile]";

interface TileInfo { id: string | null; isStream: boolean; }

function isUserCurrentlyStreaming(userId: string, guildId?: string | null): boolean {
    try {
        if (ApplicationStreamingStore?.getActiveStreamForUser?.(userId, guildId ?? undefined)) return true;
        const all = ApplicationStreamingStore?.getAllActiveStreams?.();
        if (Array.isArray(all) && all.some((s: any) => s?.ownerId === userId)) return true;
    } catch { /* store shape */ }
    return false;
}

/**
 * Resolve the user behind a video/participant tile AND detect whether it is a
 * screenshare/Go Live stream tile (both focused viewer stage & LIVE preview card).
 */
function inspectTile(tile: HTMLElement, guildId?: string | null): TileInfo {
    const attr = (tile.getAttribute("data-selenium-video-tile") ?? "").trim();
    const attrStream = attr.includes(":") || /stream|screen|application/i.test(attr);
    const attrMatch = attr.match(/\d{15,21}/)?.[0] ?? null;

    let id: string | null = attrMatch;
    let isStream = attrStream;

    // Discord's own user avatar inside a voice tile (must exclude our plugin's .vc-cf-tile-pfp!)
    const hasUserAvatarImg = Boolean(
        tile.querySelector('img[src*="/avatars/"]:not(.vc-cf-tile-pfp), img[src*="/embed/avatars/"]:not(.vc-cf-tile-pfp), img[src*="/guilds/"][src*="/avatars/"]:not(.vc-cf-tile-pfp)')
    );
    const hasVideo = Boolean(tile.querySelector("video"));

    if (!isStream && tile.querySelector('[class*="liveBadge"], [class*="liveIndicator"], [class*="streamPreview"], [class*="watchStream"], [class*="qualityIndicator"]')) {
        isStream = true;
    }

    // Case-insensitive check because Discord often renders "Live" with CSS text-transform: uppercase
    if (!isStream) {
        for (const el of tile.querySelectorAll("div, span")) {
            if (el.closest(".vc-cf-tile-left, .vc-quickkick-tile-btn")) continue;
            if (el.childElementCount === 0 && el.textContent?.trim().toUpperCase() === "LIVE") {
                isStream = true;
                break;
            }
        }
    }

    // Walk up only to the nearest fiber that owns this tile's `participant` prop (max 10 levels)
    const key = Object.keys(tile).find(k => k.startsWith("__reactFiber$"));
    let fiber = key ? (tile as any)[key] : null;
    for (let i = 0; fiber && i < 10; i++, fiber = fiber.return) {
        const p = fiber.memoizedProps;
        if (!p) continue;
        const part = p.participant;
        if (part) {
            if (part.stream) isStream = true;
            if (typeof part.id === "string" && (part.id.includes(":") || /stream|screen/i.test(part.id))) isStream = true;
            if (typeof part.type === "string" && /stream|screen|activity/i.test(part.type)) isStream = true;
            if (!id) {
                const cand = part.user?.id;
                if (typeof cand === "string" && /^\d{15,21}$/.test(cand)) id = cand;
            }
            break;
        }
        if (!id) {
            const cand = p.participantUserId ?? p.userId ?? p.user?.id;
            if (typeof cand === "string" && /^\d{15,21}$/.test(cand)) id = cand;
        }
    }

    // Focused screenshare/stream stage: renders <video> with NO Discord avatar <img> for a user who is actively streaming.
    // Normal voice user avatar tiles ALWAYS have hasUserAvatarImg === true and hasVideo === false.
    if (!isStream && hasVideo && !hasUserAvatarImg && id && isUserCurrentlyStreaming(id, guildId)) {
        isStream = true;
    }

    // Also detect stream preview card with a stream-preview image and NO Discord user avatar image
    if (!isStream && !hasUserAvatarImg && tile.querySelector('img[src*="stream-previews"], img[src*="preview"]')) {
        isStream = true;
    }

    return { id, isStream };
}

const quickLabel = () => settings.store.action === "kick" ? "Kick" : "Reject";

export function decorateTiles() {
    const myChan = SelectedChannelStore.getVoiceChannelId();
    const me = UserStore.getCurrentUser()?.id;
    const inVc = (myChan && VoiceStateStore.getVoiceStatesForChannel(myChan)) || {};
    const guildId = myChan ? ChannelStore.getChannel(myChan)?.guild_id : undefined;

    document.querySelectorAll<HTMLElement>(TILE_SEL).forEach(tile => {
        const { id, isStream } = inspectTile(tile, guildId);
        const isPeer = !!id && !isStream && id !== me && !!inVc[id];
        if (isPeer) recordUserSighting(id, guildId);

        // 1) Top-right ✕ Kick/Reject button (user tiles only, never streams/screenshares)
        const oldBtn = tile.querySelector<HTMLElement>(":scope > .vc-quickkick-tile-btn");
        if (!isPeer || !settings.store.tileButton) {
            oldBtn?.remove();
        } else {
            const title = `${quickLabel()} · right-click for more · ${seenText(id!)}`;
            if (oldBtn?.dataset.uid === id) {
                if (oldBtn.title !== title) oldBtn.title = title;
            } else {
                oldBtn?.remove();
                const btn = document.createElement("span");
                btn.className = "vc-quickkick-tile-btn";
                btn.dataset.uid = id!;
                btn.textContent = "✕";
                btn.title = title;
                btn.setAttribute("role", "button");
                const stop = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
                btn.addEventListener("mousedown", e => e.stopPropagation());
                btn.addEventListener("dblclick", stop);
                btn.addEventListener("click", e => {
                    stop(e);
                    const user = UserStore.getUser(id!);
                    if (user) quickAction(user);
                });
                btn.addEventListener("contextmenu", e => {
                    stop(e);
                    const user = UserStore.getUser(id!);
                    if (user) openUserMenu(e as any, user);
                });
                tile.appendChild(btn);
            }
        }

        // 2) Left-side stack: AutoKick tag pill + Meet: N + (i) + boxless About text (never on streams/screenshares)
        let leftWrap = tile.querySelector<HTMLElement>(":scope > .vc-cf-tile-left");
        if (!id || id === me || isStream) {
            leftWrap?.remove();
            return;
        }
        if (!leftWrap) {
            leftWrap = document.createElement("div");
            leftWrap.className = "vc-cf-tile-left";
            tile.appendChild(leftWrap);
        }
        updateTileAutoKickDom(leftWrap, id);
        updateTileAboutDom(leftWrap, id, guildId);
    });
}

let tileObserver: MutationObserver | null = null;
let tileQueued = false;
export function queueDecorate() {
    if (tileQueued) return;
    tileQueued = true;
    requestAnimationFrame(() => { tileQueued = false; decorateTiles(); });
}

const onTileRefresh = () => queueDecorate();

export function startTiles() {
    window.addEventListener("vc-cf-refresh-tiles", onTileRefresh);
    tileObserver = new MutationObserver(queueDecorate);
    tileObserver.observe(document.body, { childList: true, subtree: true });
    queueDecorate();
}

export function stopTiles() {
    window.removeEventListener("vc-cf-refresh-tiles", onTileRefresh);
    tileObserver?.disconnect();
    tileObserver = null;
    document.querySelectorAll(".vc-quickkick-tile-btn, .vc-cf-tile-left").forEach(b => b.remove());
}

// ---------- VC Controls Panel & Auto-Reject ----------

const PANEL_ICONS: Record<string, string[]> = {
    lock: ["M6 11h12v9H6z", "M8 11V8a4 4 0 0 1 8 0v3"],
    unlock: ["M6 11h12v9H6z", "M8 11V8a4 4 0 0 1 7-2.6"],
    hide: ["M3 3l18 18", "M10.6 10.6a2 2 0 0 0 2.8 2.8", "M9.9 5.2A9 9 0 0 1 21 12a9.3 9.3 0 0 1-2.2 3M6.6 6.6A9 9 0 0 0 3 12s3 6 9 6a8.6 8.6 0 0 0 2.3-.3"],
    unhide: ["M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z", "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"],
    claim: ["M4 7l4 5 4-7 4 7 4-5v10H4z"],
    rename: ["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"],
    limit: ["M17 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M9.5 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M22 21v-2a4 4 0 0 0-3-3.9"],
    bulk: ["M3 6h18", "M8 6V4h8v2", "M6 6l1 14h10l1-14"],
    cowner: ["M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2", "M19 8v6M22 11h-6"],
    permit: ["M9 12l2 2 4-4", "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z"],
    recent: ["M3 12a9 9 0 1 0 3-6.7L3 8", "M3 3v5h5", "M12 8v4l3 2"],
    gear: ["M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z", "M19.4 13.5a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1v.2a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-2.7-1.1l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0-1.1-2.7H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.1-2.7l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H23a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z"],
    log: ["M8 6h13M8 12h13M8 18h13", "M3 6h.01M3 12h.01M3 18h.01"],
    stop: ["M6 6h12v12H6z"],
    search: ["M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15z", "M21 21l-4.35-4.35"]
};

function PanelIcon({ name }: { name: string; }) {
    return (
        <svg viewBox="0 0 24 24" width={22} height={22} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
            {PANEL_ICONS[name].map((d, i) => <path key={i} d={d} />)}
        </svg>
    );
}

type Tool = { icon: string; name: string; key?: string; keep?: boolean; on?: boolean; badge?: number; danger?: boolean; run(): void; };

function useVcStatus(channelId: string) {
    const key = useStateFromStores([ChannelStore, VoiceStateStore], () => {
        const ch = ChannelStore.getChannel(channelId) as any;
        if (!ch) return "";
        let deny = 0n;
        try { deny = BigInt(ch.permissionOverwrites?.[ch.guild_id]?.deny ?? 0); } catch { /* */ }
        const count = Object.keys(VoiceStateStore.getVoiceStatesForChannel(channelId) ?? {}).length;
        return [ch.name ?? "", count, ch.userLimit ?? 0, (deny & PermissionsBits.CONNECT) !== 0n ? 1 : 0, (deny & PermissionsBits.VIEW_CHANNEL) !== 0n ? 1 : 0].join("\n");
    }, [channelId]);
    const [name = "", count = "0", limit = "0", locked, hidden] = key.split("\n");
    return { name, count: Number(count), limit: Number(limit), locked: locked === "1", hidden: hidden === "1" };
}

export function VcManagerFallback({ close }: { close: () => void; }) {
    return (
        <div className="vc-hub-vc-empty">
            <div className="vc-hub-vc-msg">Not currently in a voice channel.</div>
            <div className="vc-hub-vc-btns">
                <button className="vc-hub-pill" onClick={() => { close(); openBulk(); }}>Bulk kick / permit</button>
                <button className="vc-hub-pill" onClick={() => { close(); openJoinLogModal(); }}>VC join log ({joinLog.length})</button>
                <button className="vc-hub-pill" onClick={() => { close(); openServerCommands(); }}>Server commands</button>
            </div>
        </div>
    );
}

export function VcPanelContent({ channelId, close }: { channelId: string; close: () => void; }) {
    const st = useVcStatus(channelId);
    const idPrompt = (title: string, onId: (id: string) => void) => prompt(title, "User ID or @mention", v => {
        const id = v.match(/\d{15,21}/)?.[0];
        if (!id) { toast("That's not a user ID", "failure"); return false; }
        onId(id);
    });

    const sections: { label: string; tools: Tool[]; }[] = [
        {
            label: "Channel",
            tools: [
                { icon: "lock", name: "Lock", keep: true, on: st.locked, run: () => runChannelAction("lock") },
                { icon: "unlock", name: "Unlock", keep: true, run: () => runChannelAction("unlock") },
                { icon: "hide", name: "Hide", key: "hide", keep: true, on: st.hidden, run: () => runChannelAction("hide") },
                { icon: "unhide", name: "Unhide", key: "unhide", keep: true, run: () => runChannelAction("unhide") },
                { icon: "rename", name: "Rename", run: () => prompt("Rename VC", "New channel name", v => runChannelAction("name", v), st.name) },
                {
                    icon: "limit", name: "User limit", run: () => prompt("User limit", "0 to 99 (0 = no limit)", v => {
                        const n = Number(v);
                        if (!Number.isInteger(n) || n < 0 || n > 99) { toast("Type a number from 0 to 99", "failure"); return false; }
                        runChannelAction("limit", String(n));
                    }, st.limit ? String(st.limit) : "")
                },
                { icon: "claim", name: "Claim", keep: true, run: () => runChannelAction("claim") }
            ]
        },
        {
            label: "People",
            tools: [
                bulkRunning
                    ? { icon: "stop", name: "Stop bulk action", danger: true, run: () => { bulkStop = true; } }
                    : { icon: "bulk", name: "Bulk kick / reject / permit", run: openBulk },
                ...(removed.size > 0 && !bulkRunning ? [{ icon: "recent", name: "Permit removed", badge: removed.size, run: openBulk }] : []),
                { icon: "permit", name: "Permit by ID", run: () => idPrompt("Permit user", id => permitId(id)) },
                { icon: "cowner", name: "Add co-owner", key: "cowner", run: () => idPrompt("Add co-owner", id => runUserAction("cowner", UserStore.getUser(id) ?? ({ id, username: id } as any as User))) },
                { icon: "search", name: "Find member", run: triggerOpenFinder }
            ]
        },
        {
            label: "More",
            tools: [
                { icon: "log", name: "Join log", badge: joinLog.length || undefined, run: openJoinLogModal },
                { icon: "gear", name: "Server commands", run: openServerCommands }
            ]
        }
    ];

    return (
        <div className="vc-qk-popout" role="menu" aria-label="VC controls">
            <div className="vc-qk-head">
                <span className="vc-qk-head-name" title={st.name}>{st.name || "Voice channel"}</span>
                <span className="vc-qk-chip">{st.count}{st.limit ? ` / ${st.limit}` : ""} in VC</span>
                {st.locked && <span className="vc-qk-chip vc-qk-chip-on">Locked</span>}
                {st.hidden && <span className="vc-qk-chip vc-qk-chip-on">Hidden</span>}
            </div>
            {sections.map(s => ({ ...s, tools: s.tools.filter(t => !(t.key && isUnsupported(t.key))) })).filter(s => s.tools.length).map(s => (
                <div key={s.label}>
                    <div className="vc-qk-label">{s.label}</div>
                    <div className="vc-qk-grid">
                        {s.tools.map(t => (
                            <button
                                key={t.icon}
                                role="menuitem"
                                className={"vc-qk-tool" + (t.on ? " vc-qk-on" : "") + (t.danger ? " vc-qk-danger" : "")}
                                onClick={() => { t.run(); if (!t.keep) close(); }}
                            >
                                <PanelIcon name={t.icon} />
                                <span>{t.name}</span>
                                {t.badge ? <span className="vc-qk-badge">{t.badge}</span> : null}
                            </button>
                        ))}
                    </div>
                </div>
            ))}
        </div>
    );
}

export function VcMixerIcon({ height = 22, width = 22, className }: IconProps) {
    return (
        <svg width={width} height={height} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" className={(className ? className + " " : "") + "vc-qk-ctrl-icon"}>
            <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" />
        </svg>
    );
}

export const VcControlsChatButton: ChatBarButtonFactory = ({ channel }) => {
    const myChan = useStateFromStores([SelectedChannelStore], () => SelectedChannelStore.getVoiceChannelId());
    const buttonRef = useRef(null);
    const [show, setShow] = useState(false);
    if (!channel || channel.id !== myChan) return null;
    return (
        <Popout
            position="top"
            align="right"
            animation={Popout.Animation.SCALE}
            spacing={8}
            shouldShow={show}
            onRequestClose={() => setShow(false)}
            targetElementRef={buttonRef}
            renderPopout={({ closePopout }) => <ErrorBoundary><VcPanelContent channelId={channel.id} close={closePopout} /></ErrorBoundary>}
        >
            {() => (
                <ChatBarButton tooltip="VC Controls" onClick={() => setShow(v => !v)}>
                    <span ref={buttonRef} className="vc-qk-ctrl-btn"><VcMixerIcon /></span>
                </ChatBarButton>
            )}
        </Popout>
    );
};

// ---------- AutoReject + Voice Events ----------

const autoRejectCooldown = new Map<string, number>();

export async function maybeAutoReject(userId: string, channelId: string) {
    if (!settings.store.autoReject) return;
    if (settings.store.autoRejectOnlyWhenOwner && !iOwnThisVc(channelId)) return;
    if ((autoRejectCooldown.get(userId) ?? 0) > Date.now()) return;

    const tag = await getTagAsync(userId);
    if (!tag) return;
    const permittedAt = permitted.get(userId);
    if (permittedAt && (tag.date ?? 0) < permittedAt) return;
    if (SelectedChannelStore.getVoiceChannelId() !== channelId) return;
    if (!VoiceStateStore.getVoiceStatesForChannel(channelId)?.[userId]) return;

    autoRejectCooldown.set(userId, Date.now() + 20_000);
    const user = UserStore.getUser(userId);
    if (user) runUserAction("reject", user, true);
}

export function onVcControlsVoiceUpdate(voiceStates: { userId: string; channelId?: string; oldChannelId?: string; }[]) {
    const myChan = SelectedChannelStore.getVoiceChannelId();
    const me = UserStore.getCurrentUser()?.id;
    if (!me) return;
    queueDecorate();

    for (const { userId, channelId, oldChannelId } of voiceStates) {
        try {
            if (userId === me) {
                if (channelId && channelId !== oldChannelId) {
                    stopAllTogether();
                    const others = Object.keys(VoiceStateStore.getVoiceStatesForChannel(channelId) ?? {}).filter(id => id !== me);
                    ownedChannel = others.length === 0 ? channelId : null;
                    const g = ChannelStore.getChannel(channelId)?.guild_id;
                    if (g) void fetchVoiceBots(g).catch(() => {});
                    others.forEach(id => {
                        startTogether(id, channelId);
                        maybeAutoReject(id, channelId);
                    });
                }
                continue;
            }
            if (!myChan) continue;

            const chanName = ChannelStore.getChannel(myChan)?.name ?? "?";
            const guildId = ChannelStore.getChannel(myChan)?.guild_id;
            if (channelId === myChan && oldChannelId !== myChan) {
                recordUserSighting(userId, guildId);
                addLog({ userId, type: "join", time: Date.now(), channel: chanName });
                startTogether(userId, myChan);
                maybeAutoReject(userId, myChan);
            } else if (oldChannelId === myChan && channelId !== myChan) {
                addLog({ userId, type: "leave", time: Date.now(), channel: chanName });
                stopTogether(userId);
            }
        } catch (e) {
            logger.error("voice update failed", e);
        }
    }
}

export const vcContextPatch: NavContextMenuPatchCallback = (children, { user }: { user?: User; }) => {
    if (!user || user.id === UserStore.getCurrentUser()?.id || !SelectedChannelStore.getVoiceChannelId()) return;
    children.push(
        <Menu.MenuGroup>
            <Menu.MenuItem id="vc-cf-vc-ctx" label="VC actions">
                {USER_ACTIONS.filter(a => !isUnsupported(a.id)).map(a => (
                    <Menu.MenuItem key={a.id} id={`vc-cf-vc-${a.id}`} label={a.label} color={a.danger ? "danger" : undefined} action={() => runUserAction(a.id, user)} />
                ))}
            </Menu.MenuItem>
        </Menu.MenuGroup>
    );
};

export function stopVcControls() {
    stopTiles();
    pendingDeletes.clear();
    candidates.clear();
    notifiedGuilds.clear();
    removed.clear();
    permitted.clear();
    autoRejectCooldown.clear();
    botCache.clear();
    ownedChannel = null;
    bulkStop = true;
}
