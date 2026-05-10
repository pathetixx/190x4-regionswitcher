# RegionSwitcher

> A [BetterDiscord](https://betterdiscord.app/) plugin — switch a voice channel's region from the "Voice Connected" tray, no menus, no detours.

[**English**](#english) · [**Русский**](#русский)

[![version](https://img.shields.io/badge/version-4.2.0-ff1a3a?style=flat-square)](#changelog)
[![BetterDiscord](https://img.shields.io/badge/BetterDiscord-%E2%89%A5%201.10-ff1a3a?style=flat-square)](https://betterdiscord.app/)
[![License](https://img.shields.io/badge/license-MIT-ff1a3a?style=flat-square)](../../LICENSE)

---

## English

### What it does

Discord lets you change a voice channel's region — but only by opening that channel's settings, scrolling to **Region Override**, and clicking around. **RegionSwitcher** drops a tiny region picker straight into the **"Voice Connected"** panel at the bottom-left:

- See the current region (with country flag) at a glance.
- Click any region in the dropdown to set it instantly.
- Click **Auto** while you're already on Auto and the plugin **re-rolls** — it briefly forces a fixed region, then flips back to `null`, which makes Discord recompute the optimal region for the call. Useful when the auto-pick lands on a slow node.

### Requirements

- [BetterDiscord](https://betterdiscord.app/) **≥ 1.10**
- Manage Channel permission on the channel you want to switch (this is a Discord-side rule, not the plugin's).

### Install

1. Download [`RegionSwitcher.plugin.js`](RegionSwitcher.plugin.js) (raw, single file).
2. Drop it into your BetterDiscord **plugins** folder:
   - **Windows**: `%AppData%\BetterDiscord\plugins\`
   - **macOS**: `~/Library/Application Support/BetterDiscord/plugins/`
   - **Linux**: `~/.config/BetterDiscord/plugins/`
3. In Discord → **Settings → BetterDiscord → Plugins**, toggle **RegionSwitcher** on.

### Settings

| Key | Default | What it controls |
| --- | --- | --- |
| `Show country flag` (`showFlag`) | `on` | Emoji flag next to the region name in the tray. |
| `Re-roll delay (ms)` (`rerollDelayMs`) | `600` | Pause between the two PATCH calls (`<region> → null`) when you re-roll Auto. Lower = snappier; too low and Discord may not register the change. Range: 200–3000. |

### How re-roll works (under the hood)

When you click **Auto** while already on Auto, the plugin:

1. PATCHes `rtc_region` to a temporary fixed region.
2. Waits `rerollDelayMs`.
3. PATCHes back to `null`.

Discord re-runs its region selection, so if the auto-pick was previously stuck on a slow node, you usually land on a different (better) one. No guarantees — it's the same algorithm Discord runs the first time you join.

### Auto-updates

The plugin self-updates from this repository. On every start it fetches the raw `RegionSwitcher.plugin.js` from `main`, compares `@version` with the local one, and if a newer version exists it shows a confirmation modal: **Update / Later**. Confirming overwrites the file in your BetterDiscord `plugins/` folder; BD's file watcher picks it up and reloads the plugin automatically — no Discord restart needed.

Update check is fire-and-forget — if you're offline or GitHub is unreachable, the plugin just logs a warning and works as usual.

### Troubleshooting

- **Nothing appears in the tray** — make sure you actually have **BetterDiscord ≥ 1.10**, the plugin is enabled, and you're in a voice channel. Reload Discord (Ctrl+R).
- **Click does nothing** — you probably don't have **Manage Channel** on that channel. The dropdown is shown for everyone, but Discord rejects the PATCH if you don't have permission.
- **`ContextMenu` errors in console** — see the BetterDiscord notes about webpack changes; usually solved by reloading the client.

### License

[MIT](../../LICENSE) © 2026 PathetiX

---

## Русский

### Что делает

Discord позволяет менять регион голосового канала — но только через настройки канала, прокручивая до **Переопределение региона** и кликая по меню. **RegionSwitcher** ставит мини-переключатель региона прямо в плашку **«Голосовая связь подключена»** слева внизу:

- На глаз видишь текущий регион (с флагом страны).
- Клик по любому региону в выпадашке — мгновенно ставит его.
- Клик по **Auto**, когда ты уже на Auto, делает **re-roll** — плагин коротко ставит фиксированный регион и тут же возвращает `null`, и Discord пересчитывает оптимальный регион. Полезно, когда auto-выбор сел на тормозной нод.

### Требования

- [BetterDiscord](https://betterdiscord.app/) **≥ 1.10**
- Право **Управлять каналом** на канале, который ты переключаешь (это правило Discord, а не плагина).

### Установка

1. Скачай [`RegionSwitcher.plugin.js`](RegionSwitcher.plugin.js) (один файл, raw).
2. Положи его в папку **plugins** BetterDiscord:
   - **Windows**: `%AppData%\BetterDiscord\plugins\`
   - **macOS**: `~/Library/Application Support/BetterDiscord/plugins/`
   - **Linux**: `~/.config/BetterDiscord/plugins/`
3. В Discord → **Настройки → BetterDiscord → Plugins** включи **RegionSwitcher**.

### Настройки

| Ключ | По умолчанию | Что делает |
| --- | --- | --- |
| `Показывать флаг страны` (`showFlag`) | `вкл` | Эмодзи-флаг рядом с названием региона в плашке. |
| `Задержка re-roll (мс)` (`rerollDelayMs`) | `600` | Пауза между двумя PATCH (`<регион> → null`) при re-roll Auto. Меньше — быстрее; слишком мало — Discord может не успеть. Диапазон: 200–3000. |

### Как работает re-roll (под капотом)

При клике по **Auto**, когда уже стоит Auto, плагин:

1. PATCHит `rtc_region` на временный фиксированный регион.
2. Ждёт `rerollDelayMs`.
3. PATCHит обратно в `null`.

Discord перезапускает выбор региона — если до этого auto сел на медленный нод, обычно попадаешь на другой (лучший). Без гарантий — это тот же алгоритм, что Discord гоняет при первом входе.

### Авто-обновления

Плагин сам обновляется из этого репо. На каждом старте он тянет raw `RegionSwitcher.plugin.js` из ветки `main`, сравнивает `@version` с локальной, и если есть новее — показывает модалку: **Обновить / Позже**. На «Обновить» файл в папке `plugins/` BetterDiscord перезаписывается; BD-watcher сам подхватывает изменение и перезагружает плагин — Discord перезапускать не нужно.

Проверка фоновая, fire-and-forget: если ты офлайн или GitHub недоступен, плагин просто пишет варнинг в консоль и работает как обычно.

### Если не работает

- **В плашке ничего не появилось** — убедись, что у тебя реально **BetterDiscord ≥ 1.10**, плагин включён, и ты в голосовом канале. Перезагрузи Discord (Ctrl+R).
- **Клик ничего не делает** — у тебя скорее всего нет **Управления каналом** на этом канале. Выпадашка видна всем, но Discord отклоняет PATCH, если нет права.
- **Ошибки `ContextMenu` в консоли** — известная штука с изменениями webpack в BetterDiscord; чаще всего лечится перезагрузкой клиента.

### Лицензия

[MIT](../../LICENSE) © 2026 PathetiX
