/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import { OptionType } from "@utils/types";
import { useEffect, useState } from "@webpack/common";

export const logger = new Logger("ClownFish");

/** deep plain copy: settings.store hands out live proxies, and proxies can't be saved to disk */
export const plain = <T,>(v: T): T => JSON.parse(JSON.stringify(v ?? {}));

/** Discord's newer TextInput sometimes calls onChange with an event instead of the text */
export const inputText = (v: any): string => typeof v === "string" ? v : v?.currentTarget?.value ?? v?.target?.value ?? "";

export type HubTheme = "dark" | "light";

export interface Tag {
    label: string;
    note?: string;
    date: number;
    color?: string;
}

export interface ServerConfig {
    prefix?: string;
    commands?: Record<string, string>;
    detected?: string;
    detectedBot?: string;
    dialect?: string;
}

export interface RecentSearchItem {
    id: string;
    username: string;
    globalName?: string;
    avatar?: string;
    when: number;
    context?: string;
}

export type ColorMode = "solid" | "rainbow-words" | "rainbow-letters";
export type TextStyle = "none" | "bold" | "mono" | "wide" | "smallcaps";

export interface TextColorPrefs {
    fg: number;
    bg: number;
    bold: boolean;
    underline: boolean;
    mode: ColorMode;
    textStyle: TextStyle;
    imgSize: number;
    customColors: boolean;
    imgFg: string;
    imgBg: string;
}

export const DEFAULT_TEXTCOLOR_PREFS: TextColorPrefs = {
    fg: 31,
    bg: 0,
    bold: true,
    underline: false,
    mode: "solid",
    textStyle: "none",
    imgSize: 26,
    customColors: false,
    imgFg: "#ffffff",
    imgBg: "#2b2d31"
};

export const SAFESEND_TIMERS: { label: string; value: number; }[] = [
    { label: "Off", value: 0 },
    { label: "10 seconds", value: 10 },
    { label: "1 minute", value: 60 },
    { label: "5 minutes", value: 300 },
    { label: "1 hour", value: 3600 },
    { label: "24 hours", value: 86_400 }
];

const cmd = (description: string, def: string) => ({ type: OptionType.STRING as const, description, default: def });

export const settings = definePluginSettings({
    // ---------- About & Card Badges ----------
    showMeetOnCard: {
        type: OptionType.BOOLEAN,
        description: "Show 'Meet: N' badge on the left side of call cards & Find Member rows",
        default: true
    },
    showAboutInfoOnCard: {
        type: OptionType.BOOLEAN,
        description: "Show the interactive (i) About info icon on call cards & member rows",
        default: true
    },
    trackProfileHistory: {
        type: OptionType.BOOLEAN,
        description: "Automatically remember previous nicknames and previous PFPs per user ID",
        default: true
    },

    // ---------- VC Controls & Quick Action ----------
    action: {
        type: OptionType.SELECT,
        description: "What a left-click on the ✕ button does (right-click it for all actions)",
        options: [
            { label: "Reject (kick + can't rejoin)", value: "reject", default: true },
            { label: "Kick", value: "kick" }
        ]
    },
    autoReject: {
        type: OptionType.BOOLEAN,
        description: "AutoKick: automatically reject tagged users when they join your VC",
        default: true
    },
    autoRejectOnlyWhenOwner: {
        type: OptionType.BOOLEAN,
        description: "Only AutoKick in VCs you created (where you're first in / claimed it). Turn off to always try",
        default: false
    },
    deleteDelay: {
        type: OptionType.NUMBER,
        description: "Seconds before your VC command message is deleted",
        default: 2
    },
    confirmClick: {
        type: OptionType.BOOLEAN,
        description: "Ask before a left-click on the ✕ button kicks/rejects",
        default: false
    },
    tileButton: {
        type: OptionType.BOOLEAN,
        description: "Show the ✕ button in the top-right corner of call cards",
        default: true
    },
    alsoTag: {
        type: OptionType.BOOLEAN,
        description: "When you reject/kick someone with ✕, also add them to AutoKick tags",
        default: false
    },
    defaultPrefix: cmd("Default VC bot prefix ({p} in commands below)", ".v"),
    serverCommands: {
        type: OptionType.CUSTOM,
        default: {} as Record<string, ServerConfig>
    },
    kickCommand: cmd("Kick command ({p} = prefix, {id} = user ID)", "{p} kick {id}"),
    rejectCommand: cmd("Reject command", "{p} reject {id}"),
    muteCommand: cmd("Text-mute command", "{p} tmute {id}"),
    unmuteCommand: cmd("Text-unmute command", "{p} tunmute {id}"),
    permitCommand: cmd("Permit command", "{p} permit {id}"),
    permitMessage: cmd("Message sent after permitting someone ({id} = user ID, empty to disable)", "<@{id}> you've been permitted, you can rejoin the VC now 👋"),
    cownerCommand: cmd("Add co-owner command", "{p} cowner add {id}"),
    bulkDelay: {
        type: OptionType.NUMBER,
        description: "Seconds between commands when bulk kicking/rejecting",
        default: 1.5
    },
    bulkPerCommand: {
        type: OptionType.NUMBER,
        description: "Max user IDs per bulk kick/reject command",
        default: 3
    },
    lockCommand: cmd("Lock command", "{p} lock"),
    unlockCommand: cmd("Unlock command", "{p} unlock"),
    hideCommand: cmd("Hide command", "{p} hide"),
    unhideCommand: cmd("Unhide command", "{p} unhide"),
    claimCommand: cmd("Claim command", "{p} claim"),
    nameCommand: cmd("Rename command ({text} = new name)", "{p} name {text}"),
    limitCommand: cmd("User limit command ({text} = number)", "{p} limit {text}"),

    // ---------- AutoKick (formerly Voice Tagger) ----------
    defaultLabel: {
        type: OptionType.STRING,
        description: "AutoKick: default tag text when quick-tagging someone",
        default: "KICKED ME"
    },
    noteKeywords: {
        type: OptionType.STRING,
        description: "AutoKick: comma-separated words matched against your Discord notes (empty to disable)",
        default: "kick,kicked,rejected,reject"
    },
    notifyOnJoin: {
        type: OptionType.BOOLEAN,
        description: "AutoKick: show a popup alert when a tagged user joins your VC",
        default: true
    },
    showInMemberList: {
        type: OptionType.BOOLEAN,
        description: "AutoKick: show the tag badge in server member lists",
        default: true
    },
    showInChat: {
        type: OptionType.BOOLEAN,
        description: "AutoKick: show the tag badge next to names in chat",
        default: false
    },
    tags: {
        type: OptionType.CUSTOM,
        default: {} as Record<string, Tag>
    },

    // ---------- SafeSend ----------
    safeSendTimer: {
        type: OptionType.SELECT,
        description: "SafeSend self-destruct: delete your messages this long after sending",
        options: SAFESEND_TIMERS.map(t => ({ label: t.label, value: t.value, default: t.value === 0 }))
    },
    warnOnEdit: {
        type: OptionType.BOOLEAN,
        description: "SafeSend: warn before editing a message and offer delete + resend",
        default: true
    },

    // ---------- TextColor ----------
    textColorPrefs: {
        type: OptionType.CUSTOM,
        default: DEFAULT_TEXTCOLOR_PREFS
    },

    // ---------- UI ----------
    hubTheme: {
        type: OptionType.CUSTOM,
        default: "dark" as HubTheme
    },
    recentSearches: {
        type: OptionType.CUSTOM,
        default: [] as RecentSearchItem[]
    }
});

export const getHubTheme = (): HubTheme => settings.store.hubTheme === "light" ? "light" : "dark";

export function setHubTheme(next: HubTheme) {
    settings.store.hubTheme = next;
    window.dispatchEvent(new CustomEvent("vc-cp-theme", { detail: next }));
}

export function useHubTheme(): [HubTheme, () => void] {
    const [theme, setTheme] = useState<HubTheme>(getHubTheme);
    useEffect(() => {
        const onTheme = (e: Event) => setTheme((e as CustomEvent<HubTheme>).detail ?? getHubTheme());
        window.addEventListener("vc-cp-theme", onTheme);
        return () => window.removeEventListener("vc-cp-theme", onTheme);
    }, []);
    return [theme, () => setHubTheme(theme === "dark" ? "light" : "dark")];
}
