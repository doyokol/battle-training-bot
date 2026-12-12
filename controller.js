// xiaomiu-prime controller for battle.training Armor, Season 3 (s3.0.1).
// Draft: mbt + apc + engineer + scout (12 pts).
// Tactics: BFS distance-field navigation in hello(); focus fire on the weakest visible
// enemy with shell-flight lead; range-band positioning (strafe while reloading, halt to
// fire for accuracy under s3 move dispersion); low-hp retreat; engineer mines its flank
// and smokes under pressure; APC holds the centre once it opens (tick 500), MBT guards it.

const FP = 65536;
const FULL = 4096;

let rules, map, side, W, H;
let passGrid = null;          // Uint8 per tile
let objectives = [];          // from hello, Q16.16 coords
let centreIdx = -1;
let fields = [];              // per-objective BFS distance field (Int32, tiles)
let spawnField = null;
let spawnPt = null;           // Q16.16
let mem = {};                 // enemy id -> {x,y,vx,vy,hpFrac,kind,last}
let roles = {};               // unit id -> role string
let minedFlank = false;
let smokeAt = {};             // unit id -> last smoke tick
let strafeDir = {};           // unit id -> +/-1

function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function angleTo(ax, ay, bx, by) { return Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * FULL) & (FULL - 1); }
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function tileOf(v) { return Math.floor(v / FP); }
function passableTile(tx, ty) {
  if (tx < 0 || ty < 0 || tx >= W || ty >= H) return false;
  return passGrid[ty * W + tx] === 1;
}
function bfsField(tx0, ty0) {
  const f = new Int32Array(W * H).fill(-1);
  if (!passableTile(tx0, ty0)) { // objective on odd tile: seed nearest passable
    outer: for (let r = 1; r < 6; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++)
      if (passableTile(tx0 + dx, ty0 + dy)) { tx0 += dx; ty0 += dy; break outer; }
  }
  const q = new Int32Array(W * H); let qh = 0, qt = 0;
  f[ty0 * W + tx0] = 0; q[qt++] = ty0 * W + tx0;
  while (qh < qt) {
    const cur = q[qh++], cx = cur % W, cy = (cur / W) | 0, d = f[cur] + 1;
    if (cx > 0 && f[cur - 1] < 0 && passGrid[cur - 1]) { f[cur - 1] = d; q[qt++] = cur - 1; }
    if (cx < W - 1 && f[cur + 1] < 0 && passGrid[cur + 1]) { f[cur + 1] = d; q[qt++] = cur + 1; }
    if (cy > 0 && f[cur - W] < 0 && passGrid[cur - W]) { f[cur - W] = d; q[qt++] = cur - W; }
    if (cy < H - 1 && f[cur + W] < 0 && passGrid[cur + W]) { f[cur + W] = d; q[qt++] = cur + W; }
  }
  return f;
}
// waypoint (Q16.16) one step down the gradient of field f from unit position
function gradientStep(u, f) {
  const tx = tileOf(u.x), ty = tileOf(u.y);
  let best = f[ty * W + tx], bx = tx, by = ty;
  const nb = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  for (const [dx, dy] of nb) {
    const nx = tx + dx, ny = ty + dy;
    if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
    const v = f[ny * W + nx];
    if (v >= 0 && (best < 0 || v < best)) { best = v; bx = nx; by = ny; }
  }
  return [(bx + 0.5) * FP, (by + 0.5) * FP];
}
function driveTo(order, u, spec, wx, wy, speedFrac) {
  const want = angleTo(u.x, u.y, wx, wy);
  const d = angDiff(u.heading, want);
  order.steer = Math.max(-FP, Math.min(FP, Math.round((d / spec.turnRate) * FP)));
  let th = Math.abs(d) > 512 ? Math.round(FP * 0.25) : Math.round(FP * (speedFrac ?? 1));
  if (u.blocked) { th = -FP; order.steer = FP; }
  order.throttle = th;
}
// friendly-fire lane check: any friendly within 1.3 tiles of the shot segment (not near target)
function laneClear(u, ax, ay, myUnits) {
  const dx = ax - u.x, dy = ay - u.y, len2 = dx * dx + dy * dy;
  if (len2 === 0) return true;
  for (const f of myUnits) {
    if (!f.alive || f.id === u.id) continue;
    let t = ((f.x - u.x) * dx + (f.y - u.y) * dy) / len2;
    if (t < 0.08 || t > 0.92) continue;
    const px = u.x + dx * t, py = u.y + dy * t;
    if (dist(f.x, f.y, px, py) < 1.3 * FP) return false;
  }
  return true;
}

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    const pick = ["mbt", "apc", "engineer", "scout"];
    const cost = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return cost <= d.budget && pick.every(k => d.roster.includes(k)) ? pick : undefined;
  },

  hello(h) {
    rules = h.rules; map = h.map; side = h.side; W = map.width; H = map.height;
    passGrid = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) passGrid[i] = (rules.terrainSpeed[map.terrain[i]] ?? 0) > 0 ? 1 : 0;
    objectives = h.objectives || [];
    const cx = (W / 2) * FP, cy = (H / 2) * FP;
    centreIdx = -1; let bd = Infinity;
    objectives.forEach((o, i) => { const d = dist(o.x, o.y, cx, cy); if (d < bd) { bd = d; centreIdx = i; } });
    fields = objectives.map(o => bfsField(tileOf(o.x), tileOf(o.y)));
    const sp = map.spawns[side];
    spawnPt = [(sp[0] + 0.5) * FP, (sp[1] + 0.5) * FP];
    spawnField = bfsField(sp[0], sp[1]);
    mem = {}; roles = {}; minedFlank = false; smokeAt = {}; strafeDir = {};
    // roles: apc caps centre, mbt guards centre, engineer takes our flank, scout takes enemy flank
    const flanks = objectives.map((o, i) => i).filter(i => i !== centreIdx);
    flanks.sort((a, b) => dist(objectives[a].x, objectives[a].y, spawnPt[0], spawnPt[1]) - dist(objectives[b].x, objectives[b].y, spawnPt[0], spawnPt[1]));
    const ourFlank = flanks[0], enemyFlank = flanks[flanks.length - 1];
    for (const u of h.units) {
      if (u.kind === "apc") roles[u.id] = { role: "cap", obj: centreIdx };
      else if (u.kind === "mbt") roles[u.id] = { role: "guard", obj: centreIdx };
      else if (u.kind === "engineer") roles[u.id] = { role: "hold", obj: ourFlank };
      else if (u.kind === "scout") roles[u.id] = { role: "raid", obj: enemyFlank };
      else roles[u.id] = { role: "guard", obj: centreIdx };
    }
  },

  tick(o) {
    const out = [];
    const myUnits = o.units;
    // update contact memory (velocity from last sighting)
    const seen = {};
    for (const c of o.contacts) {
      const p = mem[c.id];
      let vx = 0, vy = 0;
      if (p && o.tick > p.last) { vx = (c.x - p.x) / (o.tick - p.last); vy = (c.y - p.y) / (o.tick - p.last); }
      mem[c.id] = { x: c.x, y: c.y, vx, vy, hpFrac: c.hpFrac, kind: c.kind, last: o.tick };
      seen[c.id] = true;
    }
    for (const id in mem) if (!seen[id] && o.tick - mem[id].last > 100) delete mem[id];

    // squad focus target: weakest (then nearest to squad centroid) visible enemy
    let cenX = 0, cenY = 0, nAlive = 0;
    for (const u of myUnits) if (u.alive) { cenX += u.x; cenY += u.y; nAlive++; }
    if (nAlive) { cenX /= nAlive; cenY /= nAlive; }
    let focus = null, focusScore = Infinity;
    for (const c of o.contacts) {
      const s = dist(c.x, c.y, cenX, cenY) / FP + (c.hpFrac / FP) * 12;
      if (s < focusScore) { focusScore = s; focus = c; }
    }

    for (const u of myUnits) {
      if (!u.alive) continue;
      const spec = rules.units[u.kind];
      const gun = spec.gun;
      const order = { id: u.id };
      const R = roles[u.id] || { role: "guard", obj: centreIdx };
      const hpFrac = u.hp / u.maxHp;

      // pick my target: the focus target if I can engage it, else nearest engageable
      const canHit = (c) => {
        if (gun.mode === "direct") return !(c.kind === "drone" && gun.antiAir === false);
        if (gun.mode === "none") return spec.secondary ? !(c.kind === "drone" && spec.secondary.antiAir === false) : false;
        return true;
      };
      let target = null;
      if (focus && canHit(focus)) target = focus;
      if (!target) {
        let bd = Infinity;
        for (const c of o.contacts) { if (!canHit(c)) continue; const d = dist(u.x, u.y, c.x, c.y); if (d < bd) { bd = d; target = c; } }
      }
      const tm = target ? mem[target.id] : null;
      const tDist = target ? dist(u.x, u.y, target.x, target.y) / FP : Infinity;

      // artillery dodge
      let dodge = null;
      for (const inc of o.incoming || []) {
        if (inc.ticks <= 30 && dist(u.x, u.y, inc.x, inc.y) < 3.5 * FP) { dodge = inc; break; }
      }

      // ---- movement ----
      let moved = false;
      const band = u.kind === "mbt" ? [13, 24] : u.kind === "apc" ? [7.5, 12] : u.kind === "scout" ? [11.5, 16.5] : [4.5, 7.2];
      const holdingObj = R.obj >= 0 && objectives[R.obj] &&
        dist(u.x, u.y, objectives[R.obj].x, objectives[R.obj].y) < (objectives[R.obj].radius || 4 * FP) * 0.9;
      const retreat = hpFrac < 0.3 && target && tDist < 26;
      if (dodge) {
        const a = angleTo(dodge.x, dodge.y, u.x, u.y);
        const rad = (a / FULL) * 2 * Math.PI;
        driveTo(order, u, spec, u.x + Math.cos(rad) * 6 * FP, u.y + Math.sin(rad) * 6 * FP, 1);
        moved = true;
      } else if (retreat && u.kind !== "apc") {
        const wp = gradientStep(u, spawnField);
        driveTo(order, u, spec, wp[0], wp[1], 1);
        moved = true;
      } else if (u.kind === "mbt" && u.ammo === 0) {
        if (dist(u.x, u.y, spawnPt[0], spawnPt[1]) > 2.5 * FP) { const wp = gradientStep(u, spawnField); driveTo(order, u, spec, wp[0], wp[1], 1); }
        else order.throttle = 0;
        moved = true;
      } else if (target && tDist <= band[1] + 6) {
        // local force balance: fragile units rally to a heavy friend when heavies close in
        let foes = 0, friends = 0, heavyClose = Infinity;
        for (const c of o.contacts) {
          const d = dist(u.x, u.y, c.x, c.y) / FP;
          if (d < 24) { foes++; if (c.kind === "mbt" || c.kind === "missile" || c.kind === "apc") heavyClose = Math.min(heavyClose, d); }
        }
        for (const f of myUnits) if (f.alive && f.id !== u.id && dist(u.x, u.y, f.x, f.y) < 24 * FP) friends++;
        const kite = (u.kind === "scout" && heavyClose < 16) || (u.kind === "engineer" && heavyClose < 13) ||
                     (u.kind !== "mbt" && foes >= 2 && friends <= 1 && heavyClose < 20);
        if (kite) {
          let rally = null, rd = Infinity;
          for (const f of myUnits) {
            if (!f.alive || f.id === u.id || (f.kind !== "mbt" && f.kind !== "apc")) continue;
            const d = dist(u.x, u.y, f.x, f.y); if (d < rd) { rd = d; rally = f; }
          }
          if (rally && rd > 2.5 * FP) { driveTo(order, u, spec, rally.x, rally.y, 1); moved = true; }
          else if (!rally) { const wp = gradientStep(u, spawnField); driveTo(order, u, spec, wp[0], wp[1], 1); moved = true; }
          else { order.throttle = 0; moved = true; }
        }
        // combat positioning
        else if (tDist > band[1]) {
          driveTo(order, u, spec, target.x, target.y, 1); moved = true;
        } else if (tDist < band[0] && !holdingObj) {
          driveTo(order, u, spec, u.x * 2 - target.x, u.y * 2 - target.y, 0.85); moved = true;
        } else if (!holdingObj && u.reload > 0) {
          // strafe while the gun reloads; flip direction every ~3 s
          if ((o.tick >> 6) % 2 === 0) strafeDir[u.id] = strafeDir[u.id] || 1; else strafeDir[u.id] = -(strafeDir[u.id] || 1);
          const a = angleTo(u.x, u.y, target.x, target.y) + strafeDir[u.id] * 1024;
          const rad = (a / FULL) * 2 * Math.PI;
          driveTo(order, u, spec, u.x + Math.cos(rad) * 5 * FP, u.y + Math.sin(rad) * 5 * FP, 0.45);
          moved = true;
        } else {
          order.throttle = 0; moved = true; // halt: accurate fire
        }
      }
      if (!moved && o.canMove) {
        // travel to role objective via BFS gradient
        let goalObj = R.obj, staging = false;
        if (R.role === "cap" && o.tick < 480 && centreIdx >= 0) staging = true;
        if (goalObj >= 0 && objectives[goalObj]) {
          const ob = objectives[goalObj];
          let gx = ob.x, gy = ob.y, stopR = 1.2;
          if (R.role === "guard") { // offset towards the enemy spawn
            const es = map.spawns[1 - side];
            const ex = (es[0] + 0.5) * FP, ey = (es[1] + 0.5) * FP;
            const d = dist(ob.x, ob.y, ex, ey) || 1;
            const off = (ob.radius || 4 * FP) + 2.5 * FP;
            gx = ob.x + (ex - ob.x) / d * off; gy = ob.y + (ey - ob.y) / d * off; stopR = 1.6;
          }
          if (staging) { // wait ~11 tiles short of the centre on the spawn side
            const d = dist(spawnPt[0], spawnPt[1], ob.x, ob.y) || 1;
            gx = ob.x - (ob.x - spawnPt[0]) / d * 11 * FP; gy = ob.y - (ob.y - spawnPt[1]) / d * 11 * FP; stopR = 1.6;
          }
          const gd = dist(u.x, u.y, gx, gy) / FP;
          if (gd > stopR) {
            const wp = gradientStep(u, fields[goalObj]);
            driveTo(order, u, spec, wp[0], wp[1], gd < 4 ? 0.55 : 1);
          } else order.throttle = 0;
          moved = true;
        }
      }

      // ---- engineer abilities ----
      if (u.kind === "engineer") {
        const ob = R.obj >= 0 ? objectives[R.obj] : null;
        if (ob && !minedFlank && u.charges && u.charges.mine > 0 && dist(u.x, u.y, ob.x, ob.y) < 4 * FP) {
          order.ability = "mine"; minedFlank = true;
        } else if (u.charges && u.charges.smoke > 0 && target && tDist < 7.5 && hpFrac < 0.62 && o.tick - (smokeAt[u.id] || -9999) > 320) {
          order.ability = "smoke"; smokeAt[u.id] = o.tick;
        }
      }

      // ---- weapons ----
      if (target && tm) {
        const w = gun.mode === "direct" ? gun : (gun.mode === "none" ? spec.secondary : gun);
        if (w && w.mode === "direct") {
          const shellT = w.shellSpeed > 0 ? (tDist * FP) / w.shellSpeed : 0;
          const ax = target.x + tm.vx * shellT, ay = target.y + tm.vy * shellT;
          order.aimAt = [Math.round(ax), Math.round(ay)];
          const aimed = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, ax, ay))) <= w.aimTolerance;
          const reload = gun.mode === "direct" ? u.reload : u.reload2;
          if (reload === 0 && aimed && tDist <= w.maxRange / FP * 0.99 && laneClear(u, ax, ay, myUnits)) order.fire = true;
        } else if (gun.mode === "indirect") {
          if (u.reload === 0 && tDist >= gun.minRange / FP && tDist <= gun.maxRange / FP) order.fire = [target.x, target.y];
        }
      }
      out.push(order);
    }
    return { units: out };
  },
};
