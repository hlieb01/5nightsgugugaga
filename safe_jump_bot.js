(function () {
    "use strict";

    const BOT_ID = "safe-jump-bot";
    const BOT_NAME = "Safe Jump Bot";
    const VERSION = "1.0.0";
    const JUMP_COOLDOWN = 175;
    const POLL_INTERVAL = 400;

    let lastJumpTime = 0;
    let registered = false;

    function safe(fn, fallback) {
        try {
            return fn();
        } catch (e) {
            return fallback;
        }
    }

    function num(val, fallback = 0) {
        const n = Number(val);
        return Number.isFinite(n) ? n : fallback;
    }

    function notify(api, msg, color = "#34d399") {
        safe(() => {
            if (typeof api.notify === "function") {
                api.notify("[Safe Jump] " + msg, color);
            }
        });
    }

    function getDist(obj, playerX) {
        if (!obj) return Infinity;
        if (typeof obj.distance === "number") return obj.distance;
        if (typeof obj.x === "number") return obj.x - playerX;
        return Infinity;
    }

    function hasCeilingAbove(obstacles, playerX, playerY) {
        if (!Array.isArray(obstacles)) return false;

        for (const obj of obstacles) {
            if (!obj) continue;
            const kind = String(obj.kind || obj.type || "").toLowerCase();
            const isCeiling =
                kind.includes("ceiling") ||
                kind.includes("roof") ||
                kind.includes("tunnel");

            if (!isCeiling) continue;

            const dist = getDist(obj, playerX);
            const objY = num(obj.y, 0);
            if (dist >= -2 && dist <= 4.5 && objY > playerY) {
                return true;
            }
        }

        return false;
    }

    function shouldJumpForHazard(state) {
        const x = num(state.x, 0);
        const y = num(state.y, 0);
        const vy = num(state.vy, 0);
        const speed = Math.max(0, num(state.speed, 0));
        const grounded = state.onGround === true;
        const coyote = num(state.coyoteTimer, 0);

        if (!grounded && coyote <= 0) return false;
        if (!grounded && vy > 1.5) return false;

        const obstacles = Array.isArray(state.obstacles) ? state.obstacles : [];
        if (hasCeilingAbove(obstacles, x, y)) return false;

        let nearest = null;

        for (const obj of obstacles) {
            if (!obj) continue;
            const dist = getDist(obj, x);
            if (dist < -0.5 || dist > 25) continue;

            const kind = String(obj.kind || obj.type || "").toLowerCase();
            const h = num(obj.height ?? obj.h, 1);
            const w = num(obj.width ?? obj.w, 1);
            const objY = num(obj.y, 0);

            const isHazard =
                kind.includes("spike") ||
                kind.includes("thorn") ||
                kind.includes("hazard") ||
                obj.danger === true;

            const isStepBlock =
                (kind.includes("block") || kind.includes("obstacle")) &&
                dist > 0.2 &&
                objY + h > y + 0.35;

            if (!isHazard && !isStepBlock) continue;

            if (!nearest || dist < nearest.dist) {
                nearest = { dist, h, w };
            }
        }

        if (!nearest) return false;

        const baseDist = Math.max(2.6, speed * 0.24);
        const heightDist = 2.5 + nearest.h * 0.9 + speed * 0.14;
        const widthBonus = Math.min(nearest.w * 0.25, 3);
        const triggerDist = Math.max(baseDist, heightDist) + widthBonus;

        return nearest.dist <= triggerDist;
    }

    function shouldJumpForOrb(state) {
        const x = num(state.x, 0);
        const y = num(state.y, 0);
        const speed = Math.max(0, num(state.speed, 0));
        const obstacles = Array.isArray(state.obstacles) ? state.obstacles : [];
        const orbs = Array.isArray(state.orbs) ? state.orbs : [];

        if (hasCeilingAbove(obstacles, x, y)) return false;

        const triggerDist = Math.max(2.2, speed * 0.16);

        for (const orb of orbs) {
            if (!orb) continue;
            const dist = getDist(orb, x);
            const orbY = num(orb.y, y);
            if (dist >= -1 && dist <= triggerDist && Math.abs(orbY - y) <= 3.6) {
                return true;
            }
        }

        return false;
    }

    function onTick(api, state) {
        if (!api || !state) return false;

        return safe(() => {
            if (state.dead === true || state.alive === false) {
                return false;
            }

            const now = Date.now();
            if (now - lastJumpTime <= JUMP_COOLDOWN) {
                return false;
            }

            if (shouldJumpForHazard(state) || shouldJumpForOrb(state)) {
                if (typeof api.jump === "function") {
                    api.jump();
                    lastJumpTime = now;
                    return true;
                }
            }

            return false;
        }, false);
    }

    function init() {
        if (registered) return true;

        return safe(() => {
            if (!window.NeonDashAPI || typeof window.NeonDashAPI.registerBot !== "function") {
                return false;
            }

            window.NeonDashAPI.registerBot({
                id: BOT_ID,
                name: BOT_NAME,
                version: VERSION,
                description: "Простой безопасный автобот для прыжков через препятствия и орбы",
                onTick
            });

            registered = true;
            notify(window.NeonDashAPI, "активен");
            return true;
        }, false);
    }

    function waitForApi() {
        if (!init()) {
            safe(() => window.setTimeout(waitForApi, POLL_INTERVAL));
        }
    }

    waitForApi();
})();
