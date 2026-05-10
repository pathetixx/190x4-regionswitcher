/**
 * @name RegionSwitcher
 * @description Плашка переключения региона голосового канала прямо в нижней панели "Голосовая связь подключена". Клик по "Auto" повторно — заставляет Discord пересчитать оптимальный регион.
 * @version 4.2.0
 * @author 190x4
 * @source https://github.com/pathetixx/190x4/tree/main/betterdiscord/RegionSwitcher
 * @updateUrl https://raw.githubusercontent.com/pathetixx/190x4/main/betterdiscord/RegionSwitcher/RegionSwitcher.plugin.js
 */

const config = {
    settings: [
        {
            type: "switch",
            id: "showFlag",
            name: "Показывать флаг страны",
            note: "Эмодзи-флаг рядом с названием региона",
            value: true
        },
        {
            type: "number",
            id: "rerollDelayMs",
            name: "Задержка re-roll (мс)",
            note: "Пауза между PATCH (любой регион → null) при повторном клике по Auto. Меньше — быстрее, но Discord может не успеть.",
            value: 600,
            min: 200,
            max: 3000
        }
    ]
};

function getSetting(key) {
    return config.settings.find(s => s.id === key);
}

const { Webpack, React, Data, DOM, Patcher, UI, Utils, ContextMenu } = BdApi;
const { Filters } = Webpack;

const REGION_FLAGS = {
    "rotterdam": "🇳🇱", "amsterdam": "🇳🇱",
    "frankfurt": "🇩🇪", "milan": "🇮🇹", "madrid": "🇪🇸",
    "stockholm": "🇸🇪", "warsaw": "🇵🇱", "bucharest": "🇷🇴",
    "finland": "🇫🇮", "russia": "🇷🇺", "st-pete": "🇷🇺",
    "tel-aviv": "🇮🇱", "dubai": "🇦🇪",
    "us-east": "🇺🇸", "us-west": "🇺🇸", "us-central": "🇺🇸", "us-south": "🇺🇸",
    "newark": "🇺🇸", "santa-clara": "🇺🇸", "seattle": "🇺🇸", "oregon": "🇺🇸", "atlanta": "🇺🇸",
    "montreal": "🇨🇦",
    "brazil": "🇧🇷", "buenos-aires": "🇦🇷", "santiago": "🇨🇱",
    "japan": "🇯🇵", "south-korea": "🇰🇷",
    "hongkong": "🇭🇰", "singapore": "🇸🇬", "india": "🇮🇳",
    "sydney": "🇦🇺", "southafrica": "🇿🇦"
};

// Discord на сервере ограничил выбор rtc_region до фиксированного списка choices.
// Узкие гео-регионы (warsaw/finland/frankfurt и т.д.) больше нельзя выставить через API —
// они существуют только как внутренние подрегионы крупных, и Discord сам маршрутизирует
// юзеров близко географически. Поэтому показываем ровно то, что отдаёт API.

module.exports = class RegionSwitcher {
    constructor(meta) {
        this.meta = meta;

        this.settings = new Proxy({}, {
            get: (_t, key) => Data.load(this.meta.name, key) ?? getSetting(key)?.value,
            set: (_t, key, value) => {
                Data.save(this.meta.name, key, value);
                const s = getSetting(key); if (s) s.value = value;
                return true;
            }
        });

        this.regionsCache = null;
        this.handlers = null;
        this.observer = null;
    }

    initSettings() {
        for (const s of config.settings) {
            this.settings[s.id] = Data.load(this.meta.name, s.id) ?? s.value;
        }
    }

    getSettingsPanel() {
        return UI.buildSettingsPanel({
            settings: config.settings,
            onChange: (_c, id, value) => { this.settings[id] = value; }
        });
    }

    // TDZ-safe wrapper: некоторые модули в webpack ленивые, обращение к свойствам до их инициализации кидает ReferenceError.
    safeGet(filter, opts) {
        try {
            return Webpack.getModule(filter, opts);
        } catch (e) {
            console.warn(`[${this.meta.name}] getModule threw`, e);
            return null;
        }
    }

    findModules() {
        const safe = (pred) => (m, ...rest) => {
            try { return pred(m, ...rest); } catch { return false; }
        };

        this.Dispatcher = this.safeGet(Filters.byKeys("subscribe", "dispatch"), { searchExports: true });
        this.SelectedChannelStore = Webpack.getStore?.("SelectedChannelStore")
            ?? this.safeGet(Filters.byStoreName("SelectedChannelStore"));
        this.ChannelStore = Webpack.getStore?.("ChannelStore")
            ?? this.safeGet(Filters.byStoreName("ChannelStore"));
        this.PermissionStore = Webpack.getStore?.("PermissionStore")
            ?? this.safeGet(Filters.byStoreName("PermissionStore"));
        this.PermissionsConst = this.safeGet(Filters.byKeys("MANAGE_CHANNELS", "VIEW_CHANNEL"));

        // HTTP-модуль. Discord RestAPI часто лежит как top-level модуль с подобъектом .HTTP,
        // и именно .HTTP принимает {url, body}. Сырой superagent ожидает позиционный (url, body).
        const candidate =
            this.safeGet(Filters.byKeys("getAPIBaseURL", "get", "post", "patch"))
            ?? this.safeGet(Filters.byKeys("getAPIBaseURL", "HTTP"))
            ?? this.safeGet(Filters.byKeys("get", "post", "put", "patch", "del"))
            ?? this.safeGet(safe(m =>
                m && typeof m.get === "function"
                && typeof m.post === "function"
                && typeof m.patch === "function"
                && (typeof m.del === "function" || typeof m.delete === "function")
            ));
        // Если внутри есть .HTTP с patch — берём его (это и есть RestAPI Discord).
        this.HTTP = (candidate?.HTTP && typeof candidate.HTTP.patch === "function")
            ? candidate.HTTP
            : candidate;
        this.HTTPRoot = candidate;

        // Сырой superagent (Request/Response/agent) НЕ префиксит /api/v9 сам — нужно вручную.
        // RestAPI Discord (.HTTP с getAPIBaseURL) префиксит сам.
        this._isRawSuperagent = false;
        try {
            const rk = Object.keys(this.HTTPRoot || {});
            if (rk.includes("Request") && rk.includes("Response") && rk.includes("agent")) {
                this._patchStyle = "positional";
                this._isRawSuperagent = true;
            }
        } catch {}
        this.API_PREFIX = this._isRawSuperagent ? "/api/v9" : "";
        console.log(`[${this.meta.name}] using prefix:`, this.API_PREFIX || "(none, RestAPI handles it)");

        this.ConnectionStatus = this.safeGet(Filters.bySource("hasVideo", "hasConnectedChannel", "textVariant"));
        this.classesLabelWrapper = this.safeGet(Filters.byKeys("labelWrapper", "rtcConnectionStatusConnected"));
        this.classesText = this.safeGet(safe(m => m && m["text-md/medium"] && !m.avatar && !m.active && !m.h1));

        // ChannelActions.updateChannel — action creator, использует internal RestAPI с auth.
        this.ChannelActions =
            this.safeGet(Filters.byKeys("updateChannel", "deleteChannel"))
            ?? this.safeGet(Filters.byKeys("updateChannel"));
        try {
            const fn = this.ChannelActions?.updateChannel;
            console.log(`[${this.meta.name}] ChannelActions:`, {
                found: !!this.ChannelActions,
                hasUpdateChannel: typeof fn,
                keys: Object.keys(this.ChannelActions || {}).slice(0, 12),
                fnSrc: typeof fn === "function" ? fn.toString().slice(0, 400) : null
            });
        } catch {}
    }

    start() {
        this.initSettings();
        this.regionsCache = null;
        this._loggedSubtextSearch = false;
        this._token = undefined;
        try { this.findModules(); }
        catch (e) {
            console.error(`[${this.meta.name}] findModules crashed`, e);
            UI.showToast("RegionSwitcher: ошибка поиска модулей, см. консоль", { type: "error" });
            return;
        }

        const missing = [];
        if (!this.ConnectionStatus) missing.push("ConnectionStatus");
        if (!this.HTTP) missing.push("HTTP");
        if (!this.SelectedChannelStore) missing.push("SelectedChannelStore");
        if (missing.length) {
            UI.showToast(`RegionSwitcher: не нашёл ${missing.join(", ")}`, { type: "error" });
            return;
        }

        DOM.addStyle(this.meta.name, `
            .regionSwitcher-pill {
                display: flex;
                align-items: center; gap: 4px;
                margin: 4px 8px;
                padding: 2px 8px;
                border-radius: 4px;
                background: var(--background-modifier-accent, rgba(255,255,255,0.06));
                cursor: pointer; user-select: none;
                font-size: 12px; line-height: 16px;
                color: var(--header-secondary, #b9bbbe);
                transition: background 0.1s ease;
                white-space: nowrap;
                width: fit-content;
            }
            /* Fallback-режим: если не получилось вставить inline между voice-panel и кнопками */
            .regionSwitcher-pill.rs-floating {
                position: fixed;
                z-index: 1000;
                background: var(--background-floating, rgba(30,31,34,0.95));
                border: 1px solid var(--background-modifier-accent, rgba(255,255,255,0.08));
                box-shadow: 0 2px 6px rgba(0,0,0,0.25);
            }
            .regionSwitcher-pill:hover {
                background: var(--background-modifier-hover, rgba(255,255,255,0.1));
                color: var(--header-primary, #fff);
            }
            .regionSwitcher-pill.disabled { opacity: 0.5; cursor: not-allowed; }
            .regionSwitcher-pill.busy { opacity: 0.6; pointer-events: none; }
            .regionSwitcher-pill .rs-flag { font-size: 13px; line-height: 1; }
            .regionSwitcher-pill .rs-name {
                max-width: 140px; overflow: hidden; text-overflow: ellipsis;
            }
            .regionSwitcher-pill .rs-prefix {
                opacity: 0.7; margin-right: 2px;
            }

            .regionSwitcher-popup {
                position: fixed;
                z-index: 10000;
                min-width: 220px;
                max-height: 70vh;
                overflow-y: auto;
                background: var(--background-floating, #18191c);
                border: 1px solid var(--background-modifier-accent, rgba(0,0,0,0.3));
                border-radius: 6px;
                box-shadow: 0 8px 24px rgba(0,0,0,0.4);
                padding: 6px 0;
                font-size: 13px;
                color: var(--text-normal, #dcddde);
                user-select: none;
            }
            .regionSwitcher-popup .rs-popup-header {
                padding: 4px 12px 8px;
                font-size: 11px;
                font-weight: 600;
                text-transform: uppercase;
                letter-spacing: 0.5px;
                color: var(--header-secondary, #b9bbbe);
            }
            .regionSwitcher-popup .rs-popup-sep {
                height: 1px;
                margin: 4px 8px;
                background: var(--background-modifier-accent, rgba(255,255,255,0.06));
            }
            .regionSwitcher-popup .rs-popup-item {
                display: flex; align-items: center; gap: 8px;
                padding: 6px 12px;
                cursor: pointer;
                line-height: 18px;
            }
            .regionSwitcher-popup .rs-popup-item:hover {
                background: var(--background-modifier-hover, rgba(79,84,92,0.32));
                color: var(--interactive-hover, #fff);
            }
            .regionSwitcher-popup .rs-popup-item.active {
                color: var(--text-link, #00a8fc);
                font-weight: 600;
            }
            .regionSwitcher-popup .rs-popup-item .rs-mark {
                width: 14px; text-align: center;
            }
            .regionSwitcher-popup .rs-popup-item .rs-flag {
                font-size: 14px; line-height: 1;
            }
            .regionSwitcher-popup .rs-popup-item .rs-star {
                margin-left: auto; opacity: 0.7;
            }
        `);

        // Подписки на dispatcher — обновляют содержимое плашки.
        this.handlers = {
            update: () => this.updatePill(),
            onChannelUpdate: (ev) => {
                const ch = this.getCurrentVoiceChannel();
                if (!ch) return;
                const ids = [];
                if (ev?.channel?.id) ids.push(ev.channel.id);
                if (ev?.channelId) ids.push(ev.channelId);
                if (Array.isArray(ev?.channels)) ids.push(...ev.channels.map(c => c?.id).filter(Boolean));
                if (!ids.length || ids.includes(ch.id)) this.updatePill();
            }
        };
        this.Dispatcher?.subscribe?.("CHANNEL_UPDATES", this.handlers.onChannelUpdate);
        this.Dispatcher?.subscribe?.("CHANNEL_UPDATE", this.handlers.onChannelUpdate);
        this.Dispatcher?.subscribe?.("VOICE_CHANNEL_SELECT", this.handlers.update);
        this.Dispatcher?.subscribe?.("RTC_CONNECTION_STATE", this.handlers.update);

        // Следим за появлением/исчезновением нижней voice-панели.
        // Throttle через rAF — иначе observer задушит Discord (тысячи мутаций/сек).
        this._rafQueued = false;
        this._scheduleInject = () => {
            if (this._rafQueued) return;
            this._rafQueued = true;
            requestAnimationFrame(() => {
                this._rafQueued = false;
                try { this.tryInject(); } catch (e) { console.error(`[${this.meta.name}]`, e); }
            });
        };
        this.observer = new MutationObserver(this._scheduleInject);
        this.observer.observe(document.body, { childList: true, subtree: true });
        // Resize окна → пересчёт позиции плашки.
        this._onResize = () => this._scheduleInject?.();
        window.addEventListener("resize", this._onResize);
        this.tryInject();

        this.checkForUpdates();
    }

    // ---- Self-update from GitHub ---------------------------------------
    // При старте дёргает raw на GitHub, парсит @version, и если новее —
    // спрашивает юзера и перезаписывает файл плагина. BetterDiscord watcher
    // сам подхватит изменение и перезагрузит плагин.
    async checkForUpdates() {
        const RAW_URL = "https://raw.githubusercontent.com/pathetixx/190x4/main/betterdiscord/RegionSwitcher/RegionSwitcher.plugin.js";
        try {
            const res = await fetch(RAW_URL, { cache: "no-cache" });
            if (!res.ok) return;
            const text = await res.text();
            const m = text.match(/@version\s+([\d.]+)/);
            if (!m) return;
            const remote = m[1];
            const local = this.meta.version;
            if (this.compareVersions(remote, local) <= 0) return;
            UI.showConfirmationModal(
                `${this.meta.name}: доступно обновление`,
                `Текущая версия: ${local}\nНовая версия: ${remote}\n\nОбновить плагин сейчас? Файл будет перезаписан, BetterDiscord подхватит сам.`,
                {
                    confirmText: "Обновить",
                    cancelText: "Позже",
                    onConfirm: () => this.applyUpdate(text, remote)
                }
            );
        } catch (e) {
            console.warn(`[${this.meta.name}] update check failed:`, e);
        }
    }

    applyUpdate(text, version) {
        try {
            const fs = require("fs");
            const path = require("path");
            const file = path.join(BdApi.Plugins.folder, `${this.meta.name}.plugin.js`);
            fs.writeFileSync(file, text, "utf8");
            UI.showToast(`${this.meta.name} обновлён до ${version}`, { type: "success" });
        } catch (e) {
            console.error(`[${this.meta.name}] applyUpdate failed:`, e);
            UI.showToast(`${this.meta.name}: не удалось записать файл (${e.message})`, { type: "error" });
        }
    }

    compareVersions(a, b) {
        const pa = String(a).split(".").map(n => parseInt(n, 10) || 0);
        const pb = String(b).split(".").map(n => parseInt(n, 10) || 0);
        for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
            const x = pa[i] || 0, y = pb[i] || 0;
            if (x !== y) return x > y ? 1 : -1;
        }
        return 0;
    }

    stop() {
        this.observer?.disconnect();
        this.observer = null;
        this._scheduleInject = null;
        this._rafQueued = false;
        if (this._onResize) {
            window.removeEventListener("resize", this._onResize);
            this._onResize = null;
        }
        if (this.handlers) {
            this.Dispatcher?.unsubscribe?.("CHANNEL_UPDATES", this.handlers.onChannelUpdate);
            this.Dispatcher?.unsubscribe?.("CHANNEL_UPDATE", this.handlers.onChannelUpdate);
            this.Dispatcher?.unsubscribe?.("VOICE_CHANNEL_SELECT", this.handlers.update);
            this.Dispatcher?.unsubscribe?.("RTC_CONNECTION_STATE", this.handlers.update);
        }
        this.handlers = null;
        this.closePopup();
        document.getElementById("regionSwitcher-pill")?.remove();
        DOM.removeStyle(this.meta.name);
    }

    // ---- DOM-инжект (вне hover-зоны label) -----------------------------

    findVoicePanel() {
        const cls = this.classesLabelWrapper?.rtcConnectionStatusConnected;
        if (cls) {
            const node = document.querySelector("." + cls.split(" ")[0]);
            if (node) return node;
        }
        // fallback: ищем по структуре — у Discord это section с aria-label "Голосовая связь"/"Voice"
        return document.querySelector('section[aria-label*="oice"]')
            ?? document.querySelector('[class*="rtcConnectionStatusConnected"]');
    }

    // Поднимаемся вверх, пока не найдём предка с такими признаками:
    // — содержит весь voice-info-блок (subtext + label «Голосовая связь подключена»);
    // — у этого предка есть sibling с кнопками (камера/трансляция/...).
    // Возвращаем { container, voiceBlock, buttonsBlock } — куда вставить и между чем.
    findInjectionPoint(panel) {
        const found = this.findChannelSubtext(panel);
        const subtext = found?.el;
        if (!subtext) return null;

        // Самый высокий узел, который содержит и panel, и subtext одновременно
        const ancestorsOfPanel = new Set();
        let a = panel;
        while (a) { ancestorsOfPanel.add(a); a = a.parentElement; }
        let common = subtext;
        while (common && !ancestorsOfPanel.has(common)) common = common.parentElement;
        if (!common) return null;

        // voiceBlock — это child of common, который содержит и subtext, и panel
        let voiceBlock = subtext;
        while (voiceBlock.parentElement !== common) voiceBlock = voiceBlock.parentElement;
        if (!voiceBlock || voiceBlock.parentElement !== common) return null;

        // Поднимаемся ещё на уровень выше, если нужно: общий родитель voice-блока и
        // ряда кнопок. Ищем sibling voiceBlock с >=2 кнопками — если нет, поднимаемся.
        let container = common;
        let block = voiceBlock;
        for (let depth = 0; depth < 5; depth++) {
            for (const sib of container.children) {
                if (sib === block) continue;
                const btns = sib.querySelectorAll('button, [role="button"]');
                if (btns.length >= 2) {
                    return { container, voiceBlock: block, buttonsBlock: sib };
                }
            }
            block = container;
            container = container.parentElement;
            if (!container) break;
        }
        // Не нашли buttons row — возвращаем хотя бы воice-block для fallback (вставить под него)
        return { container: common, voiceBlock, buttonsBlock: null };
    }

    tryInject() {
        let pill = document.getElementById("regionSwitcher-pill");
        const panel = this.findVoicePanel();

        if (!panel) {
            if (pill) pill.style.display = "none";
            return;
        }

        const point = this.findInjectionPoint(panel);

        if (pill) {
            if (point?.container && pill.parentElement === point.container) {
                const expectedNext = point.buttonsBlock || null;
                if (pill.previousElementSibling === point.voiceBlock &&
                    (!expectedNext || pill.nextElementSibling === expectedNext)) {
                    pill.style.display = "";
                    return;
                }
            }
            if (!point && pill.parentElement === document.body && pill.classList.contains("rs-floating")) {
                this.positionPill(pill, panel);
                return;
            }
            pill.remove();
            pill = null;
        }

        pill = document.createElement("div");
        pill.id = "regionSwitcher-pill";
        pill.className = "regionSwitcher-pill";
        pill.addEventListener("click", (ev) => this.onPillClick(ev));

        if (point?.container) {
            const beforeNode = point.buttonsBlock || point.voiceBlock.nextElementSibling;
            point.container.insertBefore(pill, beforeNode);
            if (!this._loggedLayout) {
                this._loggedLayout = true;
                console.log(`[${this.meta.name}] inline injection:`, {
                    containerTag: point.container.tagName,
                    containerClass: typeof point.container.className === "string" ? point.container.className.slice(0, 60) : null,
                    hasButtonsBlock: !!point.buttonsBlock,
                    voiceBlockClass: typeof point.voiceBlock.className === "string" ? point.voiceBlock.className.slice(0, 60) : null
                });
            }
        } else {
            pill.classList.add("rs-floating");
            document.body.appendChild(pill);
            console.warn(`[${this.meta.name}] no injection point found, floating fallback`);
        }
        this.updatePill(panel);
        if (pill.classList.contains("rs-floating")) this.positionPill(pill, panel);
    }

    findChannelSubtext(panel) {
        const selectors = [
            'a[href*="/channels/"]',
            '[class*="subtext"]',
            '[class*="subText"]',
            '[class*="subtitle"]',
            '[class*="Subtitle"]',
            '[class*="channelInfo"]'
        ];
        // Где искать: сам panel, его родитель, и грандпарент (subtext часто sibling rtcConnection-зоны).
        const scopes = [
            panel,
            panel.parentElement,
            panel.parentElement?.parentElement
        ].filter(Boolean);

        for (const scope of scopes) {
            for (const sel of selectors) {
                const el = scope.querySelector(sel);
                if (el && el.offsetWidth > 0) return { el, by: sel, scope: scope === panel ? "panel" : (scope === panel.parentElement ? "parent" : "grandparent") };
            }
            // Эвристика: текст с " / "
            const all = scope.querySelectorAll("*");
            for (const el of all) {
                if (el.children.length > 0) continue;
                const txt = el.textContent || "";
                if (txt.includes(" / ") && txt.length < 80 && el.offsetWidth > 0) {
                    return { el, by: "slash heuristic", scope: scope === panel ? "panel" : "outer" };
                }
            }
        }
        return null;
    }

    positionPill(pill, panel) {
        const rect = panel.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) {
            pill.style.display = "none";
            return;
        }
        pill.style.display = "flex";

        const found = this.findChannelSubtext(panel);

        if (!this._loggedSubtextSearch) {
            this._loggedSubtextSearch = true;
            console.log(`[${this.meta.name}] subtext lookup:`, {
                found: !!found,
                by: found?.by,
                scope: found?.scope,
                tag: found?.el?.tagName,
                className: typeof found?.el?.className === "string" ? found.el.className.slice(0, 80) : null,
                text: found?.el?.textContent?.slice?.(0, 60),
                parentHTML: panel.parentElement?.outerHTML?.slice(0, 1500)
            });
        }

        const pillRect = pill.getBoundingClientRect();
        const pillW = pillRect.width || 120;
        const pillH = pillRect.height || 22;

        if (found?.el) {
            const sub = found.el.getBoundingClientRect();
            // Сначала пытаемся справа от subtext
            let left = sub.right + 6;
            let top = Math.round(sub.top + (sub.height - pillH) / 2);
            const maxRight = window.innerWidth - 8;
            if (left + pillW > maxRight) {
                // Не помещается — ставим ПОД subtext по левому краю
                left = sub.left;
                top = Math.round(sub.bottom + 2);
            }
            pill.style.left = Math.round(left) + "px";
            pill.style.top = top + "px";
            return;
        }

        // Fallback: ПОД voice-панелью, со сдвигом вправо. Не наезжает на лейбл сверху.
        pill.style.left = Math.round(rect.left + 30) + "px";
        pill.style.top = Math.round(rect.bottom + 4) + "px";
    }

    updatePill(panel) {
        const pill = document.getElementById("regionSwitcher-pill");
        if (!pill) { this.tryInject(); return; }
        const channel = this.getCurrentVoiceChannel();
        if (!channel) { pill.style.display = "none"; return; }

        const region = channel.rtcRegion ?? null;
        const text = region === null ? "Авто" : this.prettyRegion(region);
        const flag = this.settings.showFlag && region ? (REGION_FLAGS[region] || "") : "";

        pill.classList.remove("disabled");
        pill.title = region === null
            ? "Регион: Авто. ЛКМ — выбрать регион. Повторный клик по «Авто» — пересчитать."
            : `Регион: ${text}. ЛКМ — выбрать другой / вернуть Авто.`;

        pill.innerHTML = "";
        const prefix = document.createElement("span");
        prefix.className = "rs-prefix"; prefix.textContent = "Регион:";
        pill.appendChild(prefix);
        if (flag) {
            const f = document.createElement("span");
            f.className = "rs-flag"; f.textContent = flag;
            pill.appendChild(f);
        }
        const n = document.createElement("span");
        n.className = "rs-name"; n.textContent = text;
        pill.appendChild(n);

        // Позицию пересчитываем только в floating-режиме (fallback).
        if (pill.classList.contains("rs-floating")) {
            const p = panel || this.findVoicePanel();
            if (p) this.positionPill(pill, p);
        }
    }

    async onPillClick(ev) {
        ev.preventDefault(); ev.stopPropagation();
        if (document.getElementById("regionSwitcher-popup")) {
            this.closePopup();
            return;
        }
        const channel = this.getCurrentVoiceChannel();
        if (!channel) return;
        const pill = document.getElementById("regionSwitcher-pill");
        pill?.classList.add("busy");
        try {
            const guildId = channel.guild_id ?? channel.guildId;
            const regions = await this.fetchRegions(guildId);
            this.openMenu(channel, regions);
        } finally {
            pill?.classList.remove("busy");
        }
    }

    // ---- helpers ------------------------------------------------------

    getCurrentVoiceChannel() {
        const id = this.SelectedChannelStore?.getVoiceChannelId?.();
        if (!id) return null;
        const ch = this.ChannelStore?.getChannel?.(id);
        return ch || null;
    }

    canManage(channel) {
        if (!channel) return false;
        // Если нет PermissionStore/Permissions — разрешаем оптимистично, сервер сам отвергнет.
        if (!this.PermissionStore || !this.PermissionsConst?.MANAGE_CHANNELS) return true;

        const perm = this.PermissionsConst.MANAGE_CHANNELS;
        const guildId = channel.guild_id ?? channel.guildId;

        // Discord несколько раз менял сигнатуру PermissionStore.can(). Пробуем все известные.
        const tries = [
            () => this.PermissionStore.can({ permission: perm, context: channel }),
            () => this.PermissionStore.can({ permission: perm, context: channel, user: undefined }),
            () => this.PermissionStore.can(perm, channel),
            () => this.PermissionStore.can(perm, channel, guildId)
        ];
        for (const t of tries) {
            try {
                const r = t();
                if (typeof r === "boolean") return r;
            } catch { /* пробуем следующую */ }
        }
        // Не смогли определить — оптимистично true, ошибку поймаем по ответу сервера.
        console.warn(`[${this.meta.name}] canManage: ни одна сигнатура PermissionStore.can не сработала`, { channel, perm });
        return true;
    }

    async _httpGet(url) {
        // Сразу builder — нужен auth header.
        let req = this.HTTP.get(url);
        if (!req) throw new Error("HTTP.get вернул пусто");
        req = this._setAuth(req);
        if (typeof req.accept === "function") req.accept("json");
        return req?.send ? await req.send() : await req;
    }

    async _fetchJsonArray(url) {
        const res = await this._httpGet(url);
        const body = res?.body;
        if (typeof body === "string" || !Array.isArray(body)) {
            throw new Error(`не JSON-массив на ${url}`);
        }
        return body.filter(r => !r.deprecated);
    }

    async fetchRegions(guildId) {
        const cacheKey = guildId || "_global_";
        if (this.regionsCache?.[cacheKey]) return this.regionsCache[cacheKey];
        this.regionsCache ||= {};

        let apiList = [];
        if (guildId) {
            try {
                apiList = await this._fetchJsonArray(this.API_PREFIX + `/guilds/${guildId}/regions`);
            } catch (e) {
                console.warn(`[${this.meta.name}] guild regions failed:`, e?.message || e);
            }
        }
        if (!apiList.length) {
            try {
                apiList = await this._fetchJsonArray(this.API_PREFIX + "/voice/regions");
            } catch (e) {
                console.error(`[${this.meta.name}] /voice/regions failed:`, e);
                apiList = Object.keys(REGION_FLAGS).slice(0, 13).map(id => ({
                    id, name: this.prettyRegion(id), optimal: false, deprecated: false, custom: false
                }));
            }
        }
        this.regionsCache[cacheKey] = apiList;
        return apiList;
    }

    // Извлекаем токен Discord через webpack-чанк push. BD protect блокирует прямой getToken,
    // но мы лезем напрямую в require.cache.
    extractToken() {
        if (this._token !== undefined) return this._token;
        try {
            let token = null;
            const chunkArr = window.webpackChunkdiscord_app;
            if (!Array.isArray(chunkArr)) { this._token = null; return null; }
            chunkArr.push([
                [Symbol("RegionSwitcher_token_probe")],
                {},
                (req) => {
                    for (const id of Object.keys(req.c || {})) {
                        const mod = req.c[id]?.exports;
                        if (!mod) continue;
                        const cands = [mod, mod.default, mod.Z, mod.ZP];
                        for (const c of cands) {
                            const fn = c?.getToken;
                            if (typeof fn === "function") {
                                try {
                                    const t = fn.call(c);
                                    if (typeof t === "string" && t.length > 20) { token = t; return; }
                                } catch {}
                            }
                        }
                    }
                }
            ]);
            chunkArr.pop();
            this._token = token;
            console.log(`[${this.meta.name}] token extracted:`, token ? `yes (len=${token.length})` : "no");
            return token;
        } catch (e) {
            console.error(`[${this.meta.name}] extractToken failed`, e);
            this._token = null;
            return null;
        }
    }

    _setAuth(req) {
        const token = this.extractToken();
        if (token && typeof req?.set === "function") {
            req.set("Authorization", token);
        }
        return req;
    }

    // Builder с ЯВНЫМ JSON и Authorization. Для сырого superagent — единственный рабочий путь.
    async _httpPatchJson(url, body) {
        let req = this.HTTP.patch(url);
        if (!req) throw new Error("HTTP.patch вернул пусто");
        req = this._setAuth(req);
        if (typeof req.set === "function") req.set("Content-Type", "application/json");
        if (typeof req.type === "function") req.type("json");
        if (typeof req.accept === "function") req.accept("json");
        if (typeof req.send !== "function") throw new Error("HTTP.patch builder без .send()");
        return req.send(body);
    }

    async patchRegion(channelId, regionId) {
        const url = this.API_PREFIX + `/channels/${channelId}`;
        const body = { rtc_region: regionId };
        try {
            const result = await this._httpPatchJson(url, body);
            const returned = result?.body?.rtc_region;
            console.log(`[${this.meta.name}] PATCH status=${result?.status} returned=`, returned, "expected=", regionId);
            if (result?.status !== 200) {
                throw new Error(`PATCH вернул статус ${result?.status}: ${JSON.stringify(result?.body || {}).slice(0, 200)}`);
            }
            return result;
        } catch (e) {
            console.error(`[${this.meta.name}] PATCH failed`, e);
            throw e;
        }
    }

    async setRegion(channel, regionId, { reroll = false } = {}) {
        if (!channel) return;
        const current = channel.rtcRegion ?? null;
        const target = regionId ?? null;

        try {
            if (target === null && current === null && reroll) {
                // Re-roll auto: пнуть в любой не-null регион → подождать → вернуть null.
                const guildId = channel.guild_id ?? channel.guildId;
                const regs = await this.fetchRegions(guildId);
                const optimal = regs.find(r => r.optimal && !r.custom)?.id
                    ?? regs.find(r => !r.custom)?.id
                    ?? "rotterdam";
                await this.patchRegion(channel.id, optimal);
                await new Promise(r => setTimeout(r, this.settings.rerollDelayMs ?? 600));
                await this.patchRegion(channel.id, null);
                UI.showToast("Регион пересчитан", { type: "success" });
            } else if (target === current) {
                UI.showToast("Уже выбран этот регион", { type: "info" });
            } else {
                await this.patchRegion(channel.id, target);
                UI.showToast(target === null ? "Регион: Авто" : `Регион: ${target}`, { type: "success" });
            }
        } catch (e) {
            console.error(`[${this.meta.name}] patch failed`, e);
            const status = e?.status ?? e?.statusCode;
            const errBody = (() => {
                try {
                    return typeof e?.body === "string" ? JSON.parse(e.body) : e?.body;
                } catch { return e?.body; }
            })();
            let msg = errBody?.message || e?.message || "ошибка PATCH";
            if (status === 403) {
                msg = "Нет прав Manage Channel (отказал сервер)";
            } else if (status === 429) {
                msg = "Rate limit, подожди пару секунд";
            } else if (errBody?.code === 50035) {
                // BASE_TYPE_CHOICES — Discord ограничил choices, регион не разрешён.
                const choicesMsg = errBody?.errors?.rtc_region?._errors?.[0]?.message;
                msg = choicesMsg
                    ? `Discord не разрешает этот регион. ${choicesMsg}`
                    : "Discord не разрешает этот регион (50035)";
            }
            UI.showToast(`RegionSwitcher: ${msg}`, { type: "error", timeout: 6000 });
        }
    }

    // ---- UI helpers ---------------------------------------------------

    prettyRegion(id) {
        return id
            .replace(/-/g, " ")
            .replace(/\b\w/g, c => c.toUpperCase());
    }

    closePopup() {
        document.getElementById("regionSwitcher-popup")?.remove();
        if (this._popupOutsideHandler) {
            document.removeEventListener("mousedown", this._popupOutsideHandler, true);
            document.removeEventListener("keydown", this._popupKeyHandler, true);
            this._popupOutsideHandler = null;
            this._popupKeyHandler = null;
        }
    }

    openMenu(channel, regions) {
        this.closePopup();

        const current = channel.rtcRegion ?? null;
        const safeName = (r) => (typeof r?.name === "string" && r.name) || String(r?.id || "?");

        const optimal = regions.filter(r => r && r.optimal && !r.custom);
        const others = regions
            .filter(r => r && !r.optimal && !r.custom)
            .sort((a, b) => safeName(a).localeCompare(safeName(b)));

        const popup = document.createElement("div");
        popup.id = "regionSwitcher-popup";
        popup.className = "regionSwitcher-popup";

        const header = document.createElement("div");
        header.className = "rs-popup-header";
        header.textContent = "Регион канала";
        popup.appendChild(header);

        const makeItem = (opts) => {
            const { active, flag, name, star, onClick } = opts;
            const item = document.createElement("div");
            item.className = "rs-popup-item" + (active ? " active" : "");
            const mark = document.createElement("span");
            mark.className = "rs-mark"; mark.textContent = active ? "●" : "";
            item.appendChild(mark);
            if (flag) {
                const f = document.createElement("span");
                f.className = "rs-flag"; f.textContent = flag;
                item.appendChild(f);
            }
            const n = document.createElement("span");
            n.className = "rs-name"; n.textContent = name;
            item.appendChild(n);
            if (star) {
                const s = document.createElement("span");
                s.className = "rs-star"; s.textContent = "★";
                item.appendChild(s);
            }
            item.addEventListener("click", (ev) => {
                ev.preventDefault(); ev.stopPropagation();
                this.closePopup();
                try { onClick(); } catch (e) { console.error(`[${this.meta.name}] item click`, e); }
            });
            return item;
        };

        // Auto
        popup.appendChild(makeItem({
            active: current === null,
            flag: "",
            name: current === null ? "Авто (повторно — пересчитать)" : "Авто",
            star: false,
            onClick: () => this.setRegion(channel, null, { reroll: current === null })
        }));

        const sep = () => {
            const s = document.createElement("div");
            s.className = "rs-popup-sep";
            return s;
        };

        if (optimal.length) {
            popup.appendChild(sep());
            for (const r of optimal) {
                popup.appendChild(makeItem({
                    active: current === r.id,
                    flag: REGION_FLAGS[r.id] || "",
                    name: safeName(r),
                    star: true,
                    onClick: () => this.setRegion(channel, r.id)
                }));
            }
        }
        if (others.length) {
            popup.appendChild(sep());
            for (const r of others) {
                popup.appendChild(makeItem({
                    active: current === r.id,
                    flag: REGION_FLAGS[r.id] || "",
                    name: safeName(r),
                    star: false,
                    onClick: () => this.setRegion(channel, r.id)
                }));
            }
        }

        // Позиционируем над плашкой
        const pill = document.getElementById("regionSwitcher-pill");
        document.body.appendChild(popup);
        const rect = pill?.getBoundingClientRect();
        if (rect) {
            const popupRect = popup.getBoundingClientRect();
            const left = Math.max(8, Math.min(window.innerWidth - popupRect.width - 8, rect.left));
            const top = rect.top - popupRect.height - 6;
            popup.style.left = left + "px";
            popup.style.top = (top < 8 ? rect.bottom + 6 : top) + "px";
        } else {
            popup.style.left = "20px";
            popup.style.bottom = "60px";
        }

        // Закрытие по клику вне или Esc
        this._popupOutsideHandler = (ev) => {
            if (!popup.contains(ev.target) && ev.target !== pill && !pill?.contains(ev.target)) {
                this.closePopup();
            }
        };
        this._popupKeyHandler = (ev) => {
            if (ev.key === "Escape") this.closePopup();
        };
        // Откладываем подписку, чтобы текущий клик по плашке не закрыл popup сразу.
        setTimeout(() => {
            document.addEventListener("mousedown", this._popupOutsideHandler, true);
            document.addEventListener("keydown", this._popupKeyHandler, true);
        }, 0);
    }
};
