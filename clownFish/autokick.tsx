/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { showNotification } from "@api/Notifications";
import ErrorBoundary from "@components/ErrorBoundary";
import { copyToClipboard } from "@utils/clipboard";
import { openUserProfile } from "@utils/discord";
import type { RenderModalProps, User } from "@vencord/discord-types";
import { findStoreLazy } from "@webpack";
import {
    Menu, openModal, RestAPI, SelectedChannelStore, Tooltip,
    useEffect, UserStore, UserUtils, useState, VoiceStateStore
} from "@webpack/common";

import { ago } from "./about";
import { inputText, logger, plain, settings, Tag } from "./settings";
import { confirmDialog, Modal, Text, TextInput, toast } from "./ui";

const NoteStore = findStoreLazy("NoteStore");
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const triggerTileRefresh = () => window.dispatchEvent(new CustomEvent("vc-cf-refresh-tiles"));

export const AUTOKICK_COLORS: { name: string; css: string; dark?: boolean; }[] = [
    { name: "Red", css: "#ed4245" },
    { name: "Orange", css: "#e67e22" },
    { name: "Yellow", css: "#f0b232", dark: true },
    { name: "Green", css: "#23a55a" },
    { name: "Blue", css: "#5865f2" },
    { name: "Purple", css: "#9b59b6" },
    { name: "Gray", css: "#4e5058" }
];
const DEFAULT_COLOR = AUTOKICK_COLORS[0].css;
const MAX_LABEL = 24;

export const badgeStyle = (tag: Tag) => {
    const c = AUTOKICK_COLORS.find(c => c.css === tag.color);
    return c ? { background: c.css, color: c.dark ? "#111214" : "#fff" } : undefined;
};

const nameOf = (userId: string) => {
    const u = UserStore.getUser(userId) as any;
    return u?.globalName ?? u?.username ?? userId;
};

// ---------- Data ----------

export function getManualTag(userId: string): Tag | undefined {
    return settings.store.tags?.[userId];
}

const tagListeners = new Set<() => void>();
const notifyTagChange = () => {
    tagListeners.forEach(fn => fn());
    triggerTileRefresh();
};

export function setTag(userId: string, label: string, note?: string, color?: string) {
    const tag: Tag = {
        label: label.slice(0, MAX_LABEL),
        note: note || undefined,
        date: Date.now(),
        color: color && color !== DEFAULT_COLOR ? color : undefined
    };
    settings.store.tags = { ...plain(settings.store.tags), [userId]: tag };
    notifyTagChange();
}

export function removeTag(userId: string) {
    const { [userId]: _, ...rest } = plain(settings.store.tags);
    settings.store.tags = rest;
    notifyTagChange();
}

export function getAutoKickCount(): number {
    return Object.keys(settings.store.tags ?? {}).length;
}

function keywords() {
    return (settings.store.noteKeywords ?? "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
}

const fetchedNotes = new Map<string, string>();

function getNoteText(userId: string): string | undefined {
    try {
        return NoteStore.getNote(userId)?.note || fetchedNotes.get(userId) || undefined;
    } catch {
        return fetchedNotes.get(userId);
    }
}

function getNoteTag(userId: string): Tag | undefined {
    const note = getNoteText(userId);
    if (!note) return;
    const lower = note.toLowerCase();
    const hit = keywords().find(k => lower.includes(k));
    if (!hit) return;
    return { label: hit.toUpperCase(), note, date: 0 };
}

export function getTag(userId: string): Tag | undefined {
    return getManualTag(userId) ?? getNoteTag(userId);
}

// Discord only loads notes when you open a profile: fetch missing notes gently one at a time
const noteChecked = new Set<string>();
const noteWaiters = new Map<string, (() => void)[]>();
let notePumping = false;

const noteKnown = (userId: string) => !keywords().length || noteChecked.has(userId) || getNoteText(userId) !== undefined;

export function ensureNoteLoaded(userId: string): Promise<void> {
    if (noteKnown(userId)) return Promise.resolve();
    return new Promise(resolve => {
        const waiting = noteWaiters.get(userId);
        if (waiting) return void waiting.push(resolve);
        noteWaiters.set(userId, [resolve]);
        pumpNotes();
    });
}

export async function getTagAsync(userId: string): Promise<Tag | undefined> {
    if (!getManualTag(userId)) await ensureNoteLoaded(userId);
    return getTag(userId);
}

async function pumpNotes() {
    if (notePumping) return;
    notePumping = true;
    try {
        while (noteWaiters.size) {
            const [userId, waiters] = noteWaiters.entries().next().value!;
            try {
                const { body } = await RestAPI.get({ url: `/users/@me/notes/${userId}` });
                if (body?.note) {
                    fetchedNotes.set(userId, body.note);
                    notifyTagChange();
                }
                noteChecked.add(userId);
            } catch (e: any) {
                if (e?.status === 404) noteChecked.add(userId);
            }
            noteWaiters.delete(userId);
            waiters.forEach(f => f());
            await sleep(350);
        }
    } finally {
        notePumping = false;
    }
}

export function stopAutoKick() {
    noteWaiters.forEach(waiters => waiters.forEach(f => f()));
    noteWaiters.clear();
    lastAlert.clear();
}

export function migrateLegacyTags() {
    try {
        const legacy = (Vencord.Settings.plugins as any)?.VcTagger;
        if (legacy?.tags && Object.keys(legacy.tags).length) {
            const cur = plain(settings.store.tags ?? {}) as Record<string, Tag>;
            let added = false;
            for (const [uid, t] of Object.entries<any>(legacy.tags)) {
                if (!cur[uid] && t?.label) {
                    cur[uid] = plain(t);
                    added = true;
                }
            }
            if (added) settings.store.tags = cur;
            if (!settings.store.noteKeywords && typeof legacy.noteKeywords === "string") settings.store.noteKeywords = legacy.noteKeywords;
            if (!settings.store.defaultLabel && typeof legacy.defaultLabel === "string") settings.store.defaultLabel = legacy.defaultLabel;
        }
    } catch { /* ignore */ }
}

function useTag(userId: string, fetchNote: boolean) {
    const { tags } = settings.use(["tags", "noteKeywords"]);
    const [, force] = useState(0);
    const manual = tags?.[userId] ?? settings.store.tags?.[userId];
    const hasManual = !!manual;

    useEffect(() => {
        const fn = () => force(x => x + 1);
        tagListeners.add(fn);
        return () => void tagListeners.delete(fn);
    }, []);

    useEffect(() => {
        if (hasManual || !fetchNote || noteKnown(userId)) return;
        let alive = true;
        ensureNoteLoaded(userId).then(() => alive && force(x => x + 1));
        return () => { alive = false; };
    }, [userId, hasManual, fetchNote]);

    return manual ?? getNoteTag(userId);
}

export function tagTooltip(tag: Tag): string {
    const when = tag.date ? `tagged ${ago(tag.date)}` : "from your note";
    return tag.note ? `${tag.label} — ${tag.note} (${when})` : `${tag.label} (${when})`;
}

// ---------- UI Badges & Modals ----------

export function AutoKickBadge({ userId, compact, prefix }: { userId: string; compact?: boolean; prefix?: boolean; }) {
    const tag = useTag(userId, !!prefix);
    if (!tag) return null;

    return (
        <Tooltip text={tagTooltip(tag)}>
            {props => (
                <span
                    {...props}
                    className={"vc-vctagger-badge" + (compact ? " vc-vctagger-compact" : "") + (prefix ? " vc-vctagger-prefix" : "")}
                    style={badgeStyle(tag)}
                    role="button"
                    aria-label={`AutoKick tag: ${tag.label}. Click to edit`}
                    onClick={e => { e.stopPropagation(); openTagModal(userId); }}
                >
                    ⚠ {tag.label}
                </span>
            )}
        </Tooltip>
    );
}

function commonLabels() {
    const counts = new Map<string, number>();
    for (const t of Object.values(settings.store.tags ?? {}) as Tag[]) counts.set(t.label, (counts.get(t.label) ?? 0) + 1);
    const sorted = [...counts].sort((a, b) => b[1] - a[1]).map(([l]) => l);
    return [...new Set([settings.store.defaultLabel, ...sorted])].filter(Boolean).slice(0, 6);
}

function TagModal({ userId, modalProps }: { userId: string; modalProps: RenderModalProps; }) {
    const existing = getManualTag(userId);
    const noteTag = existing ? undefined : getNoteTag(userId);
    const [label, setLabel] = useState(existing?.label ?? settings.store.defaultLabel);
    const [note, setNote] = useState(existing?.note ?? "");
    const [color, setColor] = useState(existing?.color ?? DEFAULT_COLOR);
    const name = nameOf(userId);
    const cleanLabel = inputText(label).trim();

    const save = () => {
        if (!cleanLabel) return toast("Type a tag first", "failure");
        try {
            setTag(userId, cleanLabel, inputText(note).trim(), color);
            toast(`AutoKick tagged ${name} as ${cleanLabel}`, "success");
        } catch (e) {
            logger.error("saving autokick tag failed", e);
            toast("Couldn't save the tag, see console (Ctrl+Shift+I)", "failure");
        }
        modalProps.onClose();
    };

    const actions: any[] = [{ text: existing ? "Save changes" : "Save tag", variant: "primary", onClick: save, disabled: !cleanLabel }];
    if (existing) actions.push({
        text: "Remove tag",
        variant: "secondary",
        onClick: () => { removeTag(userId); toast(`Removed AutoKick tag from ${name}`, "success"); modalProps.onClose(); }
    });

    return (
        <Modal {...modalProps} title={`AutoKick · ${existing ? "Edit tag" : "Tag"} · ${name}`} subtitle={existing ? `Tagged ${ago(existing.date)}` : undefined} actions={actions}>
            <div className="vc-vctagger-modal">
                {noteTag && (
                    <div className="vc-vctagger-hint">
                        Already flagged as <b>{noteTag.label}</b> from your Discord note. Saving a tag here overrides it.
                    </div>
                )}
                <Text variant="text-sm/semibold">AutoKick Tag (triggers auto-reject & badge)</Text>
                <TextInput value={label} onChange={v => setLabel(inputText(v))} onEnter={save} placeholder="KICKED ME" maxLength={MAX_LABEL} autoFocus />
                <div className="vc-vctagger-chips">
                    {commonLabels().map(l => (
                        <button key={l} className={"vc-vctagger-chip" + (l === cleanLabel ? " vc-vctagger-chip-on" : "")} onClick={() => setLabel(l)}>{l}</button>
                    ))}
                </div>
                <Text variant="text-sm/semibold">Color</Text>
                <div className="vc-vctagger-chips">
                    {AUTOKICK_COLORS.map(c => (
                        <button
                            key={c.css}
                            className={"vc-vctagger-swatch" + (c.css === color ? " vc-vctagger-swatch-on" : "")}
                            style={{ background: c.css }}
                            title={c.name}
                            aria-label={c.name}
                            aria-pressed={c.css === color}
                            onClick={() => setColor(c.css)}
                        />
                    ))}
                    <span className="vc-vctagger-preview">
                        <span className="vc-vctagger-badge" style={badgeStyle({ label: "", date: 0, color })}>⚠ {cleanLabel || "TAG"}</span>
                    </span>
                </div>
                <Text variant="text-sm/semibold">Details (optional, shown on hover)</Text>
                <TextInput value={note} onChange={v => setNote(inputText(v))} onEnter={save} placeholder="e.g. kicked me from Gaming VC" maxLength={200} />
            </div>
        </Modal>
    );
}

export function openTagModal(userId: string | undefined) {
    if (!userId) return;
    openModal(props => <ErrorBoundary><TagModal userId={userId} modalProps={props} /></ErrorBoundary>);
}

const MANAGE_PAGE = 8;
const ID_RE = /^\d{15,21}$/;

function importTags(text: string): number {
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("not a tag list");
    const next: Record<string, Tag> = plain(settings.store.tags);
    let added = 0;
    for (const [id, raw] of Object.entries<any>(data)) {
        const label = typeof raw?.label === "string" ? raw.label.trim().slice(0, MAX_LABEL) : "";
        if (!ID_RE.test(id) || !label) continue;
        next[id] = {
            label,
            note: typeof raw.note === "string" && raw.note ? raw.note.slice(0, 200) : undefined,
            date: typeof raw.date === "number" ? raw.date : Date.now(),
            color: AUTOKICK_COLORS.some(c => c.css === raw.color) && raw.color !== DEFAULT_COLOR ? raw.color : undefined
        };
        added++;
    }
    settings.store.tags = next;
    triggerTileRefresh();
    return added;
}

function AutoKickManageModal({ modalProps }: { modalProps: RenderModalProps; }) {
    const { tags, autoReject } = settings.use(["tags", "autoReject"]);
    const [query, setQuery] = useState("");
    const [page, setPage] = useState(0);
    const [importing, setImporting] = useState(false);
    const [importText, setImportText] = useState("");
    const [, force] = useState(0);

    const q = query.trim().toLowerCase();
    const all = (Object.entries(tags ?? {}) as [string, Tag][]).sort((a, b) => b[1].date - a[1].date);
    const filtered = all.filter(([id, t]) => !q || id.includes(q) || t.label.toLowerCase().includes(q) || !!t.note?.toLowerCase().includes(q) || nameOf(id).toLowerCase().includes(q));
    const pages = Math.max(1, Math.ceil(filtered.length / MANAGE_PAGE));
    const cur = Math.min(page, pages - 1);
    const rows = filtered.slice(cur * MANAGE_PAGE, (cur + 1) * MANAGE_PAGE);
    const rowIds = rows.map(([id]) => id).join(",");

    useEffect(() => {
        let alive = true;
        (async () => {
            for (const id of rowIds ? rowIds.split(",") : []) {
                if (!alive) return;
                if (UserStore.getUser(id)) continue;
                try { await UserUtils.getUser(id); } catch { /* deleted account */ }
                if (alive) force(x => x + 1);
                await sleep(300);
            }
        })();
        return () => { alive = false; };
    }, [rowIds]);

    const doExport = async () => {
        await copyToClipboard(JSON.stringify(plain(tags), null, 2));
        toast(`Copied ${all.length} AutoKick tag${all.length === 1 ? "" : "s"}`, "success");
    };
    const doImport = () => {
        try {
            const n = importTags(importText);
            toast(n ? `Imported ${n} tag${n === 1 ? "" : "s"}` : "No valid tags found", n ? "success" : "failure");
            if (n) { setImporting(false); setImportText(""); }
        } catch {
            toast("Invalid AutoKick export JSON", "failure");
        }
    };
    const removeAll = () => confirmDialog({
        title: `Remove all ${all.length} AutoKick tags?`,
        body: "Every manual AutoKick tag is removed. Tags matched from Discord profile notes stay.",
        confirmText: "Remove all",
        danger: true,
        onConfirm: () => { settings.store.tags = {}; triggerTileRefresh(); toast("All AutoKick tags removed", "success"); }
    });

    return (
        <Modal {...modalProps} title="AutoKick Manager" subtitle={`${all.length} tagged user${all.length === 1 ? "" : "s"} · Auto-reject is ${autoReject ? "ON" : "OFF"}`} size="md">
            <div className="vc-vctagger-toolbar">
                <TextInput value={query} onChange={v => { setQuery(inputText(v)); setPage(0); }} placeholder="Search name, tag, note or ID…" autoFocus />
                <button
                    className={"vc-vctagger-tool" + (autoReject ? " vc-vctagger-chip-on" : "")}
                    onClick={() => { settings.store.autoReject = !autoReject; }}
                    title="Automatically reject tagged users when they join your VC"
                >
                    AutoKick: {autoReject ? "ON" : "OFF"}
                </button>
                <button className="vc-vctagger-tool" onClick={doExport} disabled={!all.length}>Export</button>
                <button className="vc-vctagger-tool" onClick={() => setImporting(v => !v)}>Import</button>
                <button className="vc-vctagger-tool vc-vctagger-tool-danger" onClick={removeAll} disabled={!all.length}>Remove all</button>
            </div>
            {importing && (
                <div className="vc-vctagger-import">
                    <textarea value={importText} onChange={e => setImportText(e.currentTarget.value)} placeholder="Paste JSON from Export here." />
                    <button className="vc-vctagger-tool" onClick={doImport} disabled={!importText.trim()}>Import tags</button>
                </div>
            )}
            {all.length === 0 && <div className="vc-vctagger-empty">No AutoKick tags yet. Right-click anyone and pick <b>AutoKick Tag</b>.</div>}
            {all.length > 0 && rows.length === 0 && <div className="vc-vctagger-empty">Nothing matches “{query.trim()}”.</div>}
            {rows.map(([id, t]) => {
                const u = UserStore.getUser(id);
                return (
                    <div key={id} className="vc-vctagger-row">
                        {u
                            ? <img className="vc-vctagger-avatar" src={u.getAvatarURL(undefined, 64, false)} alt="" loading="lazy" onClick={() => openUserProfile(id)} title="View profile" />
                            : <div className="vc-vctagger-avatar vc-vctagger-avatar-none" />}
                        <div className="vc-vctagger-row-main">
                            <div className="vc-vctagger-row-line">
                                <span className="vc-vctagger-row-name">{nameOf(id)}</span>
                                <span className="vc-vctagger-badge vc-vctagger-compact vc-vctagger-static" style={badgeStyle(t)}>⚠ {t.label}</span>
                            </div>
                            <div className="vc-vctagger-row-meta">{t.note ? `${t.note} · ` : ""}{ago(t.date)} · {id}</div>
                        </div>
                        <button className="vc-vctagger-tool" onClick={() => openTagModal(id)}>Edit</button>
                        <button className="vc-vctagger-tool vc-vctagger-tool-danger" onClick={() => removeTag(id)} aria-label={`Remove AutoKick from ${nameOf(id)}`}>Remove</button>
                    </div>
                );
            })}
            {pages > 1 && (
                <div className="vc-vctagger-pager">
                    <button className="vc-vctagger-tool" disabled={cur === 0} onClick={() => setPage(cur - 1)}>‹ Prev</button>
                    <span>Page {cur + 1} / {pages}</span>
                    <button className="vc-vctagger-tool" disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)}>Next ›</button>
                </div>
            )}
        </Modal>
    );
}

export function openAutoKickManage() {
    openModal(props => <ErrorBoundary><AutoKickManageModal modalProps={props} /></ErrorBoundary>);
}

export const autoKickContextPatch: NavContextMenuPatchCallback = (children, { user }: { user?: User; }) => {
    if (!user || user.id === UserStore.getCurrentUser()?.id) return;
    const tagged = !!getManualTag(user.id);
    const name = nameOf(user.id);

    children.push(
        <Menu.MenuSeparator />,
        <Menu.MenuItem id="vc-cf-autokick" label={tagged ? "Edit AutoKick Tag" : "AutoKick Tag"}>
            {!tagged && (
                <Menu.MenuItem
                    id="vc-cf-autokick-quick"
                    label={`Quick tag: "${settings.store.defaultLabel}"`}
                    action={() => { setTag(user.id, settings.store.defaultLabel); toast(`AutoKick tagged ${name} as ${settings.store.defaultLabel}`, "success"); }}
                />
            )}
            <Menu.MenuItem id="vc-cf-autokick-edit" label={tagged ? "Edit tag…" : "Custom tag…"} action={() => openTagModal(user.id)} />
            {tagged && (
                <Menu.MenuItem id="vc-cf-autokick-remove" label="Remove tag" color="danger" action={() => { removeTag(user.id); toast(`Removed AutoKick tag from ${name}`, "success"); }} />
            )}
            <Menu.MenuItem id="vc-cf-autokick-manage" label="Manage AutoKick tags…" action={openAutoKickManage} />
        </Menu.MenuItem>
    );
};

// ---------- Join Alerts ----------

const lastAlert = new Map<string, number>();

function alertTagged(userId: string, tag: Tag, what: string) {
    if ((lastAlert.get(userId) ?? 0) > Date.now() - 10_000) return;
    lastAlert.set(userId, Date.now());

    const name = nameOf(userId);
    if (document.hasFocus()) {
        toast(`⚠ ${name} ${what} · ${tag.label}`, "failure");
        return;
    }
    showNotification({
        title: `⚠ ${name} ${what}`,
        body: tag.note ? `${tag.label} — ${tag.note}` : tag.label,
        icon: UserStore.getUser(userId)?.getAvatarURL?.(undefined, 128),
        color: tag.color ?? DEFAULT_COLOR,
        noPersist: true,
        onClick: () => openTagModal(userId)
    });
}

export async function onAutoKickVoiceUpdate(voiceStates: { userId: string; channelId?: string; oldChannelId?: string; }[]) {
    if (!settings.store.notifyOnJoin) return;
    const myChanId = SelectedChannelStore.getVoiceChannelId();
    const me = UserStore.getCurrentUser();
    if (!myChanId || !me) return;

    for (const { userId, channelId, oldChannelId } of voiceStates) {
        if (channelId !== myChanId || oldChannelId === myChanId) continue;
        try {
            if (userId === me.id) {
                const present = Object.keys(VoiceStateStore.getVoiceStatesForChannel(myChanId) ?? {}).filter(id => id !== me.id);
                await Promise.all(present.map(id => getManualTag(id) ? null : ensureNoteLoaded(id)));
                for (const id of present) {
                    const tag = getTag(id);
                    if (tag) alertTagged(id, tag, "is in this VC");
                }
                continue;
            }
            if (!getManualTag(userId)) await ensureNoteLoaded(userId);
            const tag = getTag(userId);
            if (tag) alertTagged(userId, tag, "joined your VC");
        } catch (e) {
            logger.error("AutoKick voice check failed", e);
        }
    }
}

export function updateTileAutoKickDom(leftWrap: HTMLElement, userId: string) {
    if (!getManualTag(userId) && !noteKnown(userId)) {
        void ensureNoteLoaded(userId);
    }
    const tag = getTag(userId);
    let badge = leftWrap.querySelector<HTMLElement>(":scope > .vc-vctagger-tile");
    if (!tag) { badge?.remove(); return; }
    if (!badge) {
        badge = document.createElement("div");
        badge.className = "vc-vctagger-badge vc-vctagger-tile";
        badge.setAttribute("role", "button");
        const el = badge;
        el.addEventListener("pointerdown", e => e.stopPropagation());
        el.addEventListener("mousedown", e => e.stopPropagation());
        el.addEventListener("dblclick", e => { e.preventDefault(); e.stopPropagation(); });
        el.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); openTagModal(el.dataset.uid); });
        leftWrap.prepend(badge);
    }
    const text = `⚠ ${tag.label}`;
    const style = badgeStyle(tag);
    if (badge.textContent !== text) badge.textContent = text;
    badge.dataset.uid = userId;
    badge.title = `${tagTooltip(tag)} · click to edit`;
    badge.style.background = style?.background ?? "";
    badge.style.color = style?.color ?? "";
}
