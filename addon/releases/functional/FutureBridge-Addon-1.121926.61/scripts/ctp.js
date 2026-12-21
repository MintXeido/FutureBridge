// Pure parser for FutureBridge /ctp supporting all 12 argument layouts:
//   <dest:target> <victim:target> [server|@h|@d]
//   <dest:x y z>  <victim:target> [server|@h|@d]
//   <victim:target> <dest:x y z>  [server|@h|@d]
//   <victim:target> <dest:target> [server|@h|@d]
// Supports ~ / ~offset coordinates, @s/@p/@a/@r selectors, @h (home), and @d (portal drop-off).

const COORD_RE = /^~([+-]?\d+(?:\.\d+)?)?$|^[+-]?\d+(?:\.\d+)?$/;

export function isCoordToken(tok) {
  return typeof tok === "string" && COORD_RE.test(tok.trim());
}

export function resolveCoordToken(tok, baseVal) {
  const s = String(tok || "").trim();
  if (s.startsWith("~")) {
    const rest = s.slice(1);
    const offset = rest ? Number(rest) : 0;
    return baseVal + (Number.isFinite(offset) ? offset : 0);
  }
  return Number(s);
}

export function isConnectionFlag(tok) {
  const l = String(tok || "").trim().toLowerCase();
  return l === "@h" || l === "@d";
}

export function parseCtpArgs(rawTokens) {
  const tokens = (Array.isArray(rawTokens) ? rawTokens : [])
    .map(t => String(t ?? "").trim())
    .filter(Boolean);
  if (tokens.length < 2) return null;

  // Case 1: <x> <y> <z> <victim> [server|@h|@d]
  if (tokens.length >= 4 && isCoordToken(tokens[0]) && isCoordToken(tokens[1]) && isCoordToken(tokens[2])) {
    const conn = tokens[4] || null;
    return {
      victimToken: tokens[3],
      destType: "coords",
      coordTokens: [tokens[0], tokens[1], tokens[2]],
      destTargetToken: null,
      serverToken: conn && !isConnectionFlag(conn) ? conn : null,
      connectionFlag: conn && isConnectionFlag(conn) ? conn.toLowerCase() : null
    };
  }

  // Case 2: <victim> <x> <y> <z> [server|@h|@d]
  if (tokens.length >= 4 && isCoordToken(tokens[1]) && isCoordToken(tokens[2]) && isCoordToken(tokens[3])) {
    const conn = tokens[4] || null;
    return {
      victimToken: tokens[0],
      destType: "coords",
      coordTokens: [tokens[1], tokens[2], tokens[3]],
      destTargetToken: null,
      serverToken: conn && !isConnectionFlag(conn) ? conn : null,
      connectionFlag: conn && isConnectionFlag(conn) ? conn.toLowerCase() : null
    };
  }

  // Case 3: <victim> <dest> [server|@h|@d]  (also handles <dest> <victim> when first is @h/@d or symmetric)
  if (tokens.length >= 2 && tokens.length <= 3) {
    const conn = tokens[2] || null;
    const flag = conn && isConnectionFlag(conn) ? conn.toLowerCase() : null;
    const srv = conn && !isConnectionFlag(conn) ? conn : null;
    // Allow shorthand /ctp <victim> @h or /ctp <victim> @d
    if (isConnectionFlag(tokens[1]) && !conn) {
      return {
        victimToken: tokens[0],
        destType: tokens[1].toLowerCase() === "@h" ? "home" : "portal",
        coordTokens: null,
        destTargetToken: null,
        serverToken: null,
        connectionFlag: tokens[1].toLowerCase()
      };
    }
    return {
      victimToken: tokens[0],
      destType: flag === "@h" ? "home" : (flag === "@d" ? "portal" : "target"),
      coordTokens: null,
      destTargetToken: tokens[1],
      serverToken: srv,
      connectionFlag: flag
    };
  }

  return null;
}

export function resolveLocalPlayers(selector, originPlayer, allPlayers) {
  const s = String(selector || "").trim();
  const list = Array.isArray(allPlayers) ? allPlayers : [];
  if (!s) return [];
  const lower = s.toLowerCase();
  if (lower.startsWith("@s")) return originPlayer ? [originPlayer] : [];
  if (lower.startsWith("@a")) return [...list];
  if (lower.startsWith("@r")) return list.length ? [list[Math.floor(Math.random() * list.length)]] : [];
  if (lower.startsWith("@p")) {
    if (!originPlayer || !list.length) return list.slice(0, 1);
    const o = originPlayer.location;
    let best = list[0];
    let bestD = Infinity;
    for (const p of list) {
      const dx = p.location.x - o.x, dy = p.location.y - o.y, dz = p.location.z - o.z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bestD) { bestD = d; best = p; }
    }
    return [best];
  }
  return list.filter(p => (p.name || "").toLowerCase() === lower || (p.nameTag || "").toLowerCase() === lower);
}
