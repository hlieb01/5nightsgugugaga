(function () {
    "use strict";

    const BOT_ID = "neon-dash-macro-bot";
    const BOT_NAME = "Neon Dash Macro Bot";
    const VERSION = "1.0.1";

    const MODES = ["RECORD", "AUTO", "REPLAY"];
    const STORAGE_PREFIX = "neondash_macro_v1:";
    const TTL = 24 * 60 * 60 * 1000;

    const CONFIG = {
        startTolerance: 3,
        finishProgress: 99.5,
        xTolerance: 1.6,
        speedTolerance: 0.35,
        emergencyDistance: 9,
        jumpCooldown: 170,
        saveInterval: 1500,
        pollInterval: 400
    };

    let mode = "AUTO";
    let currentKey = null;
    let macro = null;
    let draft = null;

    let lastX = null;
    let lastProgress = null;
    let lastJumpTime = 0;
    let lastSaveTime = 0;
    let lastResetTime = 0;
    let replayIndex = 0;
    let initialized = false;
    let previousDead = false;
    let previousFinished = false;

    function safe(fn, fallback) {
        try {
            return fn();
        } catch (e) {
            return fallback;
        }
    }

    function number(value, fallback = 0) {
        const n = Number(value);
        return Number.isFinite(n) ? n : fallback;
    }

    function getValue(obj, names, fallback = undefined) {
        if (!obj) return fallback;
        for (const name of names) {
            if (obj[name] !== undefined && obj[name] !== null) {
                return obj[name];
            }
        }
        return fallback;
    }

    function notify(api, message, color = "#38bdf8") {
        safe(() => {
            if (typeof api.notify === "function") {
                api.notify("[Macro Bot] " + message, color);
            }
        });
    }

    function getStorageKey(api) {
        const seed = safe(() => String(api.getSeed()), "default");
        const difficulty = safe(() => String(api.getDifficulty()), "normal");
        return STORAGE_PREFIX + encodeURIComponent(seed) + ":" + encodeURIComponent(difficulty);
    }

    function readStorage(key) {
        return safe(() => {
            const raw = localStorage.getItem(key);
            if (!raw) return null;
            const data = JSON.parse(raw);
            if (!data || !Array.isArray(data.events)) return null;
            if (Date.now() - number(data.timestamp, 0) > TTL) {
                localStorage.removeItem(key);
                return null;
            }
            return data;
        }, null);
    }

    function writeStorage(key, data) {
        return safe(() => {
            localStorage.setItem(key, JSON.stringify(data));
            return true;
        }, false);
    }

    function removeStorage(key) {
        safe(() => localStorage.removeItem(key));
    }

    function getX(state) {
        return number(getValue(state, ["x", "positionX"], 0));
    }

    function getY(state) {
        return number(getValue(state, ["y", "positionY"], 0));
    }

    function getProgress(state) {
        return number(state.progress, 0);
    }

    function getSpeed(state) {
        return Math.max(0, number(getValue(state, ["speed", "velocity"], 0)));
    }

    function getElapsed(state) {
        return number(getValue(state, ["elapsed", "time", "t"], Date.now()));
    }

    function getDistance(obj, playerX) {
        const direct = getValue(obj, ["distance", "dist", "relativeX"], null);
        if (direct !== null) return number(direct, Infinity);

        const objectX = getValue(obj, ["x", "positionX", "worldX"], null);
        if (objectX !== null) return number(objectX, Infinity) - playerX;

        return Infinity;
    }

    function getObjects(state, names) {
        for (const name of names) {
            if (Array.isArray(state[name])) return state[name];
        }
        return [];
    }

    function analyzeLevel(state) {
        const x = getX(state);
        const y = getY(state);
        const speed = getSpeed(state);

        const obstacles = getObjects(state, ["obstacles", "hazards", "blocks"]);
        const orbs = getObjects(state, ["orbs"]);
        const pads = getObjects(state, ["pads", "jumpPads"]);
        const portals = getObjects(state, ["portals"]);

        const result = {
            danger: [],
            orbs: [],
            pads: [],
            portals: [],
            ceilingOverPlayer: false,
            finish: false,
            speed
        };

        for (const obj of obstacles) {
            const distance = getDistance(obj, x);
            if (distance < -3 || distance > 50) continue;

            const kind = String(getValue(obj, ["kind", "type", "name"], "")).toLowerCase();
            const height = number(getValue(obj, ["height", "h", "sizeY"], 1), 1);
            const width = number(getValue(obj, ["width", "w", "sizeX"], 1), 1);
            const objY = number(getValue(obj, ["y", "bottomY"], 0), 0);

            const isCeiling =
                kind.includes("ceiling") ||
                kind.includes("roof") ||
                kind.includes("overhead") ||
                kind.includes("tunnel");

            if (isCeiling && distance >= -2 && distance <= 4.5 && objY > y) {
                result.ceilingOverPlayer = true;
            }

            const isHazard =
                kind.includes("spike") ||
                kind.includes("thorn") ||
                kind.includes("hazard") ||
                obj.danger === true;

            // Блок считаем препятствием, если он выше уровня ног игрока и впереди
            const isBlockingStep =
                (kind.includes("block") || kind.includes("obstacle")) &&
                distance > 0.2 &&
                objY + height > y + 0.35;

            if (isHazard || isBlockingStep) {
                result.danger.push({
                    distance,
                    height,
                    width,
                    kind,
                    y: objY,
                    object: obj
                });
            }
        }

        for (const orb of orbs) {
            const distance = getDistance(orb, x);
            if (distance >= -1.5 && distance <= 25) {
                const orbY = number(getValue(orb, ["y"], y), y);
                result.orbs.push({
                    distance,
                    y: orbY,
                    dy: Math.abs(orbY - y),
                    object: orb
                });
            }
        }

        for (const pad of pads) {
            const distance = getDistance(pad, x);
            if (distance >= -1 && distance <= 35) {
                result.pads.push({ distance, object: pad });
            }
        }

        for (const portal of portals) {
            const distance = getDistance(portal, x);
            if (distance >= -1 && distance <= 40) {
                result.portals.push({ distance, object: portal });
            }
        }

        result.danger.sort((a, b) => a.distance - b.distance);
        result.orbs.sort((a, b) => a.distance - b.distance);
        result.pads.sort((a, b) => a.distance - b.distance);
        result.portals.sort((a, b) => a.distance - b.distance);

        result.finish =
            state.finished === true ||
            state.complete === true ||
            getProgress(state) >= CONFIG.finishProgress;

        return result;
    }

    function shouldJump(state, analysis) {
        if (analysis.ceilingOverPlayer) return false;

        const speed = getSpeed(state);
        const grounded = state.onGround === true;
        const vy = number(state.vy, 0);
        const coyote = number(state.coyoteTimer, 0);

        const danger = analysis.danger[0];
        if (!danger) return false;

        if (!grounded && coyote <= 0) return false;
        if (!grounded && vy > 1.5) return false;
        if (danger.distance < -0.5) return false;

        const reactionDistance = Math.max(2.6, speed * 0.24);
        const jumpDistance = Math.max(
            reactionDistance,
            2.5 + danger.height * 0.9 + speed * 0.14
        );
        const requiredDistance = jumpDistance + Math.min(danger.width * 0.25, 3);

        return danger.distance <= requiredDistance;
    }

    function shouldActivateOrb(state, analysis) {
        if (analysis.ceilingOverPlayer) return false;
        const orb = analysis.orbs[0];
        if (!orb) return false;

        const speed = getSpeed(state);
        const triggerDist = Math.max(2.2, speed * 0.16);
        return orb.distance <= triggerDist && orb.dy <= 3.6;
    }

    function safeJump(api) {
        return safe(() => {
            if (typeof api.jump === "function") {
                api.jump();
                return true;
            }
            return false;
        }, false);
    }

    function createDraft(api, state) {
        return {
            version: VERSION,
            seedKey: currentKey,
            timestamp: Date.now(),
            successful: false,
            events: [],
            metadata: {
                difficulty: safe(() => String(api.getDifficulty()), "unknown"),
                startX: getX(state),
                createdAt: new Date().toISOString()
            }
        };
    }

    function recordEvent(state, type) {
        if (!draft) return;
        const x = getX(state);
        const previous = draft.events[draft.events.length - 1];
        if (previous && previous.type === type && Math.abs(previous.x - x) < 0.8) {
            return;
        }
        draft.events.push({
            type,
            x,
            t: getElapsed(state),
            speed: getSpeed(state),
            progress: getProgress(state)
        });
    }

    function saveDraft() {
        if (!draft || !currentKey) return;
        draft.timestamp = Date.now();
        writeStorage(currentKey + ":draft", draft);
    }

    function saveSuccessfulMacro(api) {
        if (!draft || !currentKey || draft.events.length === 0) return;
        draft.successful = true;
        draft.timestamp = Date.now();
        draft.completedAt = new Date().toISOString();

        if (writeStorage(currentKey, draft)) {
            macro = draft;
            notify(api, "Успешный макрос сохранён на 24ч (" + draft.events.length + " прыжков)", "#4ade80");
        }
        draft = null;
    }

    function handleDeath(api) {
        if (draft && draft.events.length > 0) {
            draft.successful = false;
            draft.timestamp = Date.now();
            saveDraft();
        }
        notify(api, "Смерть обнаружена. Черновик сохранён.", "#f87171");
    }

    function loadMacro(api) {
        const key = getStorageKey(api);
        if (key !== currentKey) {
            currentKey = key;
            macro = readStorage(currentKey);
            replayIndex = 0;
            if (macro) {
                notify(api, "Загружен макрос (" + macro.events.length + " точек)", "#38bdf8");
            }
        }
        return macro;
    }

    function replayMacro(api, state, now) {
        if (!macro || !Array.isArray(macro.events)) return false;
        if (now - lastJumpTime <= CONFIG.jumpCooldown) return false;

        const x = getX(state);
        const speed = getSpeed(state);

        while (replayIndex < macro.events.length) {
            const event = macro.events[replayIndex];

            if (x < event.x - CONFIG.xTolerance) {
                break;
            }

            replayIndex++;
            if (event.type !== "jump") continue;

            const speedDifference = Math.abs(speed - number(event.speed, speed));
            const tolerance = CONFIG.speedTolerance * Math.max(1, speed);
            if (speedDifference > tolerance * 2.5) {
                continue;
            }

            if (safeJump(api)) {
                lastJumpTime = now;
                return true;
            }
        }

        return false;
    }

    function resetRun(api, state) {
        const now = Date.now();
        if (now - lastResetTime < 500) return;
        lastResetTime = now;

        loadMacro(api);
        draft = createDraft(api, state);
        replayIndex = 0;
        previousDead = false;
        previousFinished = false;
        lastJumpTime = 0;

        if (mode !== "REPLAY") {
            notify(api, "Новая попытка: запись активна.", "#94a3b8");
        }
    }

    function checkReset(api, state) {
        const x = getX(state);
        const progress = getProgress(state);

        const returnedToStart =
            lastX !== null &&
            lastX > CONFIG.startTolerance * 2 &&
            x <= CONFIG.startTolerance;

        const progressReset =
            lastProgress !== null &&
            lastProgress > 1 &&
            progress <= 0.1;

        if (!initialized || returnedToStart || progressReset) {
            resetRun(api, state);
            initialized = true;
        }

        lastX = x;
        lastProgress = progress;
    }

    function installHotkeys(api) {
        safe(() => {
            window.addEventListener("keydown", function (event) {
                if (event.repeat) return;

                if (event.code === "F8") {
                    event.preventDefault();
                    const index = MODES.indexOf(mode);
                    mode = MODES[(index + 1) % MODES.length];
                    replayIndex = 0;
                    notify(api, "Режим: " + mode, "#fbbf24");
                }

                if (event.code === "F9") {
                    event.preventDefault();
                    const key = currentKey || getStorageKey(api);
                    removeStorage(key);
                    removeStorage(key + ":draft");
                    macro = null;
                    draft = null;
                    replayIndex = 0;
                    notify(api, "Локальный макрос очищен.", "#f87171");
                }
            });
        });
    }

    function tryJumpAction(api, state, now, shouldRecord) {
        if (now - lastJumpTime <= CONFIG.jumpCooldown) return false;
        if (!safeJump(api)) return false;

        lastJumpTime = now;
        if (shouldRecord) {
            recordEvent(state, "jump");
        }
        return true;
    }

    function onTick(api, state) {
        if (!api || !state) return false;

        return safe(() => {
            checkReset(api, state);

            const dead = state.dead === true || state.alive === false;
            if (dead) {
                if (!previousDead) {
                    handleDeath(api);
                }
                previousDead = true;
                return false;
            }
            previousDead = false;

            const analysis = analyzeLevel(state);
            if (analysis.finish) {
                if (!previousFinished) {
                    saveSuccessfulMacro(api);
                    notify(api, "Уровень пройден!", "#4ade80");
                }
                previousFinished = true;
                return false;
            }
            previousFinished = false;

            loadMacro(api);
            const now = Date.now();

            if (mode === "RECORD") {
                if (shouldJump(state, analysis) || shouldActivateOrb(state, analysis)) {
                    if (tryJumpAction(api, state, now, true)) return true;
                }
            } else if (mode === "AUTO") {
                if (macro && replayMacro(api, state, now)) {
                    return true;
                }
                if (shouldJump(state, analysis) || shouldActivateOrb(state, analysis)) {
                    if (tryJumpAction(api, state, now, true)) return true;
                }
            } else if (mode === "REPLAY") {
                if (replayMacro(api, state, now)) {
                    return true;
                }
            }

            // Экстренная подстраховка перед близким препятствием
            const emergency =
                analysis.danger.length > 0 &&
                analysis.danger[0].distance <= CONFIG.emergencyDistance;

            if (emergency && (shouldJump(state, analysis) || shouldActivateOrb(state, analysis))) {
                if (tryJumpAction(api, state, now, mode !== "REPLAY")) {
                    return true;
                }
            }

            if (draft && now - lastSaveTime > CONFIG.saveInterval) {
                saveDraft();
                lastSaveTime = now;
            }

            return false;
        }, false);
    }

    function initialize() {
        return safe(() => {
            if (!window.NeonDashAPI || typeof window.NeonDashAPI.registerBot !== "function") {
                return false;
            }

            const api = window.NeonDashAPI;
            installHotkeys(api);

            api.registerBot({
                id: BOT_ID,
                name: BOT_NAME,
                version: VERSION,
                description: "Local Macro Recorder / Analyzer / Replay Bot",
                onTick
            });

            notify(api, "Бот подключён. Режим: " + mode, "#38bdf8");
            return true;
        }, false);
    }

    function waitForGame() {
        if (!initialize()) {
            safe(() => {
                window.setTimeout(waitForGame, CONFIG.pollInterval);
            });
        }
    }

    waitForGame();
})();
