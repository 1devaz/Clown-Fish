/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { addChatBarButton, removeChatBarButton } from "@api/ChatButtons";
import ErrorBoundary from "@components/ErrorBoundary";
import definePlugin from "@utils/types";
import type { User } from "@vencord/discord-types";
import { findComponentByCodeLazy } from "@webpack";
import { ChannelStore, FluxDispatcher, Popout, SelectedChannelStore, useEffect, useRef, UserStore, useState, useStateFromStores, VoiceStateStore } from "@webpack/common";

import { AboutCardBadges, AboutHubView, AboutTileHoverPortal, getAllAboutProfiles, initAbout, recordUserSighting, startTogether, stopAbout } from "./about";
import {
    AutoKickBadge, autoKickContextPatch, getAutoKickCount, migrateLegacyTags,
    onAutoKickVoiceUpdate, openAutoKickManage, stopAutoKick
} from "./autokick";
import { openSearchMembers } from "./findMember";
import {
    getSafeSendPendingCount, LockIcon, onSafeSendMessageCreate, resumeSafeSend,
    SafeSendButton, SafeSendPanel, stopSafeSend, confirmSafeSendEdit
} from "./safeSend";
import { logger, settings, useHubTheme } from "./settings";
import { migrateLegacyTextColor, PaletteIcon, TextColorButton, TextColorPanel } from "./textColor";
import {
    getJoinLogLength, onVcControlsMessageCreate, onVcControlsVoiceUpdate,
    openBulk, openJoinLogModal, openServerCommands, startTiles, stopVcControls,
    vcContextPatch, VcControlsChatButton, VcManagerFallback, VcMixerIcon, VcPanelContent
} from "./vcControls";

const HeaderBarIcon = findComponentByCodeLazy(".HEADER_BAR_BADGE_BOTTOM,", 'position:"bottom"');

// Clownfish Hub Toolbar Icon (64x64 transparent base64 PNG)
const CLOWNFISH_ICON = "data:image/png;base64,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";

function ClownfishIcon() {
    return <img className="vc-hub-fish" src={CLOWNFISH_ICON} alt="" />;
}

type ToolKind = "find" | "vc" | "autokick" | "about" | "safesend" | "textcolor";
type HubView = "hub" | "vc" | "about" | "safesend" | "textcolor";
type HubCategory = "all" | "voice" | "privacy" | "utility";

function ToolIcon({ kind, size = 16 }: { kind: ToolKind; size?: number; }) {
    const paths: Record<ToolKind, React.ReactNode> = {
        find: (
            <>
                <circle cx="11" cy="11" r="7" />
                <path d="M21 21l-4.3-4.3" />
            </>
        ),
        vc: <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" />,
        autokick: <path d="M13 2 4 14h7l-1 8 9-12h-7z" />,
        about: (
            <>
                <circle cx="12" cy="12" r="9" />
                <path d="M12 16v-4M12 8h.01" />
            </>
        ),
        safesend: (
            <>
                <rect x="4" y="11" width="16" height="10" rx="2" />
                <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </>
        ),
        textcolor: (
            <>
                <path d="M12 3a9 9 0 0 0 0 18c1 0 1.7-.8 1.7-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.4-.7-.4-1.2 0-1 .8-1.7 1.7-1.7H16a5 5 0 0 0 5-5c0-4-4-7.2-9-7.2z" />
                <path d="M7.5 12h.01M9.5 8h.01M14.5 8h.01M17 12h.01" />
            </>
        )
    };
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            {paths[kind]}
        </svg>
    );
}

function ClownfishPopout({ close }: { close: () => void; }) {
    const [theme, toggleTheme] = useHubTheme();
    const [view, setView] = useState<HubView>("hub");
    const [cat, setCat] = useState<HubCategory>("all");
    const [query, setQuery] = useState("");
    const [selectedIdx, setSelectedIdx] = useState(0);
    const [, tick] = useState(0);
    const myChan = useStateFromStores([SelectedChannelStore], () => SelectedChannelStore.getVoiceChannelId());
    const curChan = useStateFromStores([SelectedChannelStore], () => SelectedChannelStore.getChannelId());

    useEffect(() => {
        const t = setInterval(() => tick(x => x + 1), 1000);
        return () => clearInterval(t);
    }, []);

    const vcName = myChan ? (ChannelStore.getChannel(myChan) as any)?.name || "Voice" : null;
    const akCount = getAutoKickCount();
    const aboutProfiles = getAllAboutProfiles();
    const noteCount = aboutProfiles.filter(p => !!p.note).length;
    const pendingSafeSend = getSafeSendPendingCount();

    const tools: Array<{
        id: string;
        cat: Exclude<HubCategory, "all">;
        icon: ToolKind;
        name: string;
        desc: string;
        badge?: string;
        badgeKind?: "on" | "live" | "warn" | "off";
        modal?: boolean;
        onClick(): void;
    }> = [
        {
            id: "vc",
            cat: "voice",
            icon: "vc",
            name: "VC Controls",
            desc: "Lock, hide, kick, bulk & join log",
            badge: vcName ? vcName : "Standby",
            badgeKind: vcName ? "on" : undefined,
            onClick: () => setView("vc")
        },
        {
            id: "find",
            cat: "utility",
            icon: "find",
            name: "Find Member",
            desc: "Search users across all servers",
            modal: true,
            onClick: () => { close(); openSearchMembers(); }
        },
        {
            id: "autokick",
            cat: "voice",
            icon: "autokick",
            name: "AutoKick",
            desc: "Tagged users & auto-reject on join",
            badge: settings.store.autoReject ? `${akCount} tagged` : "Off",
            badgeKind: settings.store.autoReject ? "warn" : "off",
            modal: true,
            onClick: () => { close(); openAutoKickManage(); }
        },
        {
            id: "about",
            cat: "utility",
            icon: "about",
            name: "About",
            desc: "User notes, Meet count, previous names & PFPs",
            badge: noteCount ? `${noteCount} notes` : `${aboutProfiles.length} seen`,
            badgeKind: noteCount ? "on" : undefined,
            onClick: () => setView("about")
        },
        {
            id: "safesend",
            cat: "privacy",
            icon: "safesend",
            name: "SafeSend",
            desc: "Self-destruct timer, edit warn & bulk delete",
            badge: settings.store.safeSendTimer ? `${settings.store.safeSendTimer}s` : pendingSafeSend ? `${pendingSafeSend} pending` : undefined,
            badgeKind: settings.store.safeSendTimer ? "warn" : undefined,
            onClick: () => setView("safesend")
        },
        {
            id: "textcolor",
            cat: "utility",
            icon: "textcolor",
            name: "TextColor",
            desc: "ANSI colors, rainbow & Send as image",
            onClick: () => setView("textcolor")
        }
    ];

    const quickActions = [
        {
            id: "qa-bulk",
            cat: "voice" as const,
            icon: "vc" as const,
            name: "Bulk Kick / Permit",
            desc: "Act on multiple VC users or IDs",
            badge: "Modal",
            onClick: () => { close(); openBulk(); }
        },
        {
            id: "qa-log",
            cat: "voice" as const,
            icon: "vc" as const,
            name: "VC Join Log",
            desc: "View everyone who joined or left VC",
            badge: `${getJoinLogLength()}`,
            onClick: () => { close(); openJoinLogModal(); }
        },
        {
            id: "qa-srv",
            cat: "voice" as const,
            icon: "vc" as const,
            name: "Server VC Commands",
            desc: "Bot prefix & command templates",
            badge: "Config",
            onClick: () => { close(); openServerCommands(); }
        }
    ];

    const q = query.trim().toLowerCase();
    const filteredTools = tools.filter(t => (cat === "all" || t.cat === cat) && (!q || t.name.toLowerCase().includes(q) || t.desc.toLowerCase().includes(q)));
    const filteredQuick = quickActions.filter(a => (cat === "all" || a.cat === cat) && (!q || a.name.toLowerCase().includes(q) || a.desc.toLowerCase().includes(q)));
    const combined = [...filteredTools, ...filteredQuick];
    const clampedIdx = combined.length ? Math.min(selectedIdx, combined.length - 1) : 0;

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (view !== "hub") {
            if (e.key === "Escape") { e.stopPropagation(); setView("hub"); }
            return;
        }
        if (e.key === "ArrowDown" && combined.length) {
            e.preventDefault();
            setSelectedIdx(i => (i + 1) % combined.length);
        } else if (e.key === "ArrowUp" && combined.length) {
            e.preventDefault();
            setSelectedIdx(i => (i - 1 + combined.length) % combined.length);
        } else if (e.key === "Enter" && combined.length) {
            e.preventDefault();
            combined[clampedIdx]?.onClick();
        }
    };

    const topTabs: Array<{ id: HubView | "find" | "autokick"; label?: string; icon?: ToolKind; tooltip: string; dot?: "on" | "live"; onClick(): void; }> = [
        { id: "hub", label: "All", tooltip: "All Clown Fish tools", onClick: () => setView("hub") },
        { id: "vc", icon: "vc", tooltip: "VC Controls", dot: vcName ? "on" : undefined, onClick: () => setView("vc") },
        { id: "find", icon: "find", tooltip: "Find Member", onClick: () => { close(); openSearchMembers(); } },
        { id: "autokick", icon: "autokick", tooltip: "AutoKick Manager", dot: settings.store.autoReject && akCount > 0 ? "live" : undefined, onClick: () => { close(); openAutoKickManage(); } },
        { id: "about", icon: "about", tooltip: "About (Notes, Meet, Nicknames, PFPs)", dot: noteCount > 0 ? "on" : undefined, onClick: () => setView("about") },
        { id: "safesend", icon: "safesend", tooltip: "SafeSend", dot: settings.store.safeSendTimer ? "live" : undefined, onClick: () => setView("safesend") },
        { id: "textcolor", icon: "textcolor", tooltip: "TextColor", onClick: () => setView("textcolor") }
    ];

    const viewTitle =
        view === "vc" ? "VC Controls"
            : view === "about" ? "About Users"
                : view === "safesend" ? "SafeSend"
                    : view === "textcolor" ? "TextColor"
                        : "Clown Fish";

    return (
        <div className="vc-hub-cp vc-hub-popout" data-theme={theme} role="dialog" aria-label="Clown Fish" onKeyDown={onKeyDown}>
            <div className="vc-hub-searchbar">
                <ClownfishIcon />
                {view === "hub" ? (
                    <input
                        className="vc-hub-search-input"
                        value={query}
                        onChange={e => { setQuery(e.currentTarget.value); setSelectedIdx(0); }}
                        placeholder="Search Clown Fish tools…"
                        autoFocus
                    />
                ) : (
                    <span className="vc-hub-search-input" style={{ fontWeight: 600 }}>{viewTitle}</span>
                )}
                {view === "hub" && query && (
                    <button className="vc-hub-clear-x" onClick={() => setQuery("")} aria-label="Clear">✕</button>
                )}
                {view !== "hub" && (
                    <button className="vc-hub-theme-btn" onClick={() => setView("hub")}>← All</button>
                )}
                <button className="vc-hub-theme-btn" onClick={toggleTheme} title="Switch Dark / White mode">
                    {theme === "dark" ? "☀ Light" : "🌙 Dark"}
                </button>
            </div>

            <div className="vc-hub-tabs" role="tablist" aria-label="Tools">
                {topTabs.map(t => (
                    <button
                        key={t.id}
                        role="tab"
                        aria-selected={view === t.id}
                        title={t.tooltip}
                        className={"vc-hub-tab" + (view === t.id ? " vc-hub-tab-on" : "")}
                        onClick={t.onClick}
                    >
                        {t.icon ? <ToolIcon kind={t.icon} size={15} /> : <span>{t.label}</span>}
                        {t.dot && <span className={"vc-hub-tab-dot" + (t.dot === "live" ? " vc-hub-tab-dot-live" : "")} />}
                    </button>
                ))}
            </div>

            {view === "hub" && (
                <div className="vc-hub-pills" role="group" aria-label="Filter category">
                    {([
                        { id: "all", label: "All" },
                        { id: "voice", label: "Voice" },
                        { id: "privacy", label: "Privacy" },
                        { id: "utility", label: "Utility" }
                    ] as const).map(p => (
                        <button
                            key={p.id}
                            className={"vc-hub-pill" + (cat === p.id ? " vc-hub-pill-on" : "")}
                            onClick={() => { setCat(p.id); setSelectedIdx(0); }}
                        >
                            {p.label}
                        </button>
                    ))}
                </div>
            )}

            <div className={"vc-hub-body" + (view !== "hub" ? " vc-hub-subview" : "")}>
                {view === "hub" ? (
                    combined.length === 0 ? (
                        <div className="vc-hub-empty">
                            <div className="vc-hub-empty-title">No matches found</div>
                            <div className="vc-hub-empty-sub">No tools match "{query.trim()}".</div>
                            <button className="vc-hub-pill" onClick={() => { setQuery(""); setCat("all"); }}>Clear filters</button>
                        </div>
                    ) : (
                        <>
                            {filteredTools.length > 0 && (
                                <>
                                    <div className="vc-hub-sec"><span>Clown Fish Tools</span><span className="vc-hub-sec-cnt">{filteredTools.length}</span></div>
                                    {filteredTools.map((it, i) => (
                                        <button
                                            key={it.id}
                                            role="menuitem"
                                            className={"vc-hub-item" + (i === clampedIdx ? " vc-hub-item-sel" : "")}
                                            onMouseEnter={() => setSelectedIdx(i)}
                                            onClick={it.onClick}
                                        >
                                            <span className="vc-hub-item-icon"><ToolIcon kind={it.icon} /></span>
                                            <span className="vc-hub-item-line">
                                                <span className="vc-hub-item-name">{it.name}</span>
                                                <span className="vc-hub-item-desc">· {it.desc}</span>
                                            </span>
                                            {it.badge && (
                                                <span className={"vc-hub-badge" + (it.badgeKind ? ` vc-hub-badge-${it.badgeKind}` : "")}>
                                                    {it.badge}
                                                </span>
                                            )}
                                            <span className="vc-hub-arrow">{it.modal ? "↗" : "›"}</span>
                                        </button>
                                    ))}
                                </>
                            )}
                            {filteredQuick.length > 0 && (
                                <>
                                    <div className="vc-hub-sec"><span>Quick actions</span><span className="vc-hub-sec-cnt">{filteredQuick.length}</span></div>
                                    {filteredQuick.map((it, j) => {
                                        const idx = filteredTools.length + j;
                                        return (
                                            <button
                                                key={it.id}
                                                role="menuitem"
                                                className={"vc-hub-item" + (idx === clampedIdx ? " vc-hub-item-sel" : "")}
                                                onMouseEnter={() => setSelectedIdx(idx)}
                                                onClick={it.onClick}
                                            >
                                                <span className="vc-hub-item-icon"><ToolIcon kind={it.icon} /></span>
                                                <span className="vc-hub-item-line">
                                                    <span className="vc-hub-item-name">{it.name}</span>
                                                    <span className="vc-hub-item-desc">· {it.desc}</span>
                                                </span>
                                                <span className="vc-hub-badge">{it.badge}</span>
                                            </button>
                                        );
                                    })}
                                </>
                            )}
                        </>
                    )
                ) : (
                    <>
                        {view === "vc" && (myChan ? <VcPanelContent channelId={myChan} close={close} /> : <VcManagerFallback close={close} />)}
                        {view === "about" && <AboutHubView close={close} />}
                        {view === "safesend" && <SafeSendPanel channelId={curChan} close={close} embedded />}
                        {view === "textcolor" && <TextColorPanel channelId={curChan} close={close} embedded />}
                    </>
                )}
            </div>

            <div className="vc-hub-footer">
                <div className="vc-hub-footer-hints">
                    {view === "hub" ? (
                        <>
                            <span className="vc-hub-hint"><span className="vc-hub-kbd">↑↓</span> Select</span>
                            <span className="vc-hub-hint"><span className="vc-hub-kbd">↵</span> Open</span>
                        </>
                    ) : (
                        <span className="vc-hub-hint"><span className="vc-hub-kbd">ESC</span> Back</span>
                    )}
                </div>
                <span>{theme === "dark" ? "Dark" : "White"} mode</span>
            </div>
        </div>
    );
}

function ClownfishToolbarButton() {
    const buttonRef = useRef(null);
    const [show, setShow] = useState(false);

    return (
        <Popout
            position="bottom"
            align="right"
            animation={Popout.Animation.SCALE}
            spacing={8}
            shouldShow={show}
            onRequestClose={() => setShow(false)}
            targetElementRef={buttonRef}
            renderPopout={({ closePopout }) => <ErrorBoundary><ClownfishPopout close={closePopout} /></ErrorBoundary>}
        >
            {(_, { isShown }) => (
                <HeaderBarIcon
                    ref={buttonRef}
                    className="vc-qk-toolbar-btn"
                    onClick={() => setShow(v => !v)}
                    tooltip={isShown ? null : "Clown Fish: VC Controls, Find Member, AutoKick, About, SafeSend & TextColor"}
                    icon={ClownfishIcon}
                    selected={isShown}
                />
            )}
        </Popout>
    );
}

function onUnifiedMessageCreate(payload: { message: any; optimistic?: boolean; }) {
    try {
        const msg = payload?.message;
        if (!payload?.optimistic && msg?.author?.id) {
            const ch = ChannelStore.getChannel(msg.channel_id);
            recordUserSighting(msg.author.id, ch?.guild_id);
        }
    } catch { /* ignore */ }
    onVcControlsMessageCreate(payload);
    onSafeSendMessageCreate(payload);
}

const onOpenFinderEvt = () => openSearchMembers();

export default definePlugin({
    name: "ClownFish",
    description: "All-in-one Discord suite: VC Controls, Find Member, AutoKick, About (notes, meet count, nickname & PFP history), SafeSend & TextColor",
    authors: [{ name: "you", id: 0n }],
    settings,

    patches: [
        {
            find: "#{intl::GUEST_NAME_SUFFIX})]",
            replacement: {
                match: /(?=\i\?\?\i\.\i\.getName\((\i)\),.{0,80}?#{intl::GUEST_NAME_SUFFIX})/,
                replace: "$self.renderVcUserExtras($1),"
            }
        },
        {
            // Non-colliding prepend into the header trailing children array so ClownFish, ChatTranscript,
            // NotificationBlocker, and VencordToolbox can all appear side-by-side in Discord's top bar.
            find: '?"BACK_FORWARD_NAVIGATION":',
            replacement: {
                match: /(trailing:.{0,140}?\{children:\[)/,
                replace: "$1$self.renderClownfishHeaderBtn(),"
            }
        }
    ],

    contextMenus: {
        "user-context": (children, data) => {
            vcContextPatch(children, data);
            autoKickContextPatch(children, data);
        },
        "user-profile-actions": autoKickContextPatch
    },

    toolboxActions: {
        "Find Member": openSearchMembers,
        "AutoKick Manager": openAutoKickManage,
        "VC Join Log": openJoinLogModal
    },

    chatBarButton: {
        icon: VcMixerIcon,
        render: VcControlsChatButton
    },

    async onBeforeMessageEdit(channelId: string, messageId: string, msg: { content: string; }) {
        if (!settings.store.warnOnEdit || !msg.content?.trim()) return;
        if (await confirmSafeSendEdit(channelId, messageId, msg.content)) return { cancel: true };
    },

    renderVcUserExtras(user: User) {
        if (!user?.id) return null;
        return (
            <>
                {user.id !== UserStore.getCurrentUser()?.id && (
                    <ErrorBoundary noop key="vc-clownfish-vc-meet">
                        <AboutCardBadges userId={user.id} compact showInfo={false} showMeetLabel={false} />
                    </ErrorBoundary>
                )}
                <ErrorBoundary noop key="vc-clownfish-vc-tag">
                    <AutoKickBadge userId={user.id} compact prefix />
                </ErrorBoundary>
            </>
        );
    },

    renderMemberListDecorator({ user }) {
        if (!user || !settings.store.showInMemberList) return null;
        return <AutoKickBadge userId={user.id} compact />;
    },

    renderMessageDecoration({ message }) {
        if (!message?.author || !settings.store.showInChat) return null;
        return <AutoKickBadge userId={message.author.id} compact />;
    },

    renderClownfishHeaderBtn() {
        return (
            <ErrorBoundary key="vc-clownfish-bar" noop>
                <>
                    <ClownfishToolbarButton />
                    <AboutTileHoverPortal />
                </>
            </ErrorBoundary>
        );
    },

    getHubTheme() {
        return settings.store.hubTheme === "light" ? "light" : "dark";
    },

    setHubTheme(next: "dark" | "light") {
        settings.store.hubTheme = next;
        window.dispatchEvent(new CustomEvent("vc-cp-theme", { detail: next }));
    },

    async start() {
        migrateLegacyTags();
        migrateLegacyTextColor();

        addChatBarButton("SafeSend", SafeSendButton, LockIcon);
        addChatBarButton("TextColor", TextColorButton, PaletteIcon);

        window.addEventListener("vc-cf-open-finder", onOpenFinderEvt);
        FluxDispatcher.subscribe("MESSAGE_CREATE", onUnifiedMessageCreate);

        await initAbout().catch(e => logger.error("about init failed", e));
        await resumeSafeSend().catch(e => logger.error("safesend resume failed", e));
        startTiles();

        const chan = SelectedChannelStore.getVoiceChannelId();
        if (chan) {
            Object.keys(VoiceStateStore.getVoiceStatesForChannel(chan) ?? {}).forEach(id => startTogether(id, chan));
        }
    },

    stop() {
        window.removeEventListener("vc-cf-open-finder", onOpenFinderEvt);
        FluxDispatcher.unsubscribe("MESSAGE_CREATE", onUnifiedMessageCreate);
        removeChatBarButton("SafeSend");
        removeChatBarButton("TextColor");

        stopAbout();
        stopAutoKick();
        stopSafeSend();
        stopVcControls();
    },

    flux: {
        VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: { userId: string; channelId?: string; oldChannelId?: string; }[]; }) {
            onVcControlsVoiceUpdate(voiceStates);
            void onAutoKickVoiceUpdate(voiceStates);
        },
        GUILD_MEMBER_UPDATE({ guildId, user }: { guildId?: string; user?: { id?: string; }; }) {
            if (user?.id) recordUserSighting(user.id, guildId);
        },
        USER_UPDATE({ user }: { user?: { id?: string; }; }) {
            if (user?.id) recordUserSighting(user.id);
        }
    }
});
