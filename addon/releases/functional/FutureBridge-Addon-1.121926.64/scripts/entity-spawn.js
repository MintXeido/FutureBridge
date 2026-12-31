// Pure, testable footprint-aware safe entity exit solver for FutureBridge portals (4x5 to 23x23).
// Zero @minecraft/server imports so Node's built-in test runner can import it directly.

export const PORTAL_MIN_WIDTH = 4;
export const PORTAL_MAX_WIDTH = 23;
export const PORTAL_MIN_HEIGHT = 5;
export const PORTAL_MAX_HEIGHT = 23;
export const PORTAL_DEFAULT_WIDTH = 4;
export const PORTAL_DEFAULT_HEIGHT = 5;

const DEFAULT_FOOTPRINT = Object.freeze({ width: 0.9, height: 1.8 });

const ENTITY_FOOTPRINTS = Object.freeze({
  "minecraft:wolf": { width: 0.6, height: 0.85 },
  "minecraft:cat": { width: 0.6, height: 0.7 },
  "minecraft:ocelot": { width: 0.6, height: 0.7 },
  "minecraft:parrot": { width: 0.5, height: 0.9 },
  "minecraft:fox": { width: 0.6, height: 0.7 },
  "minecraft:allay": { width: 0.35, height: 0.6 },
  "minecraft:axolotl": { width: 0.75, height: 0.42 },
  "minecraft:rabbit": { width: 0.4, height: 0.5 },
  "minecraft:chicken": { width: 0.4, height: 0.7 },
  "minecraft:bee": { width: 0.7, height: 0.6 },
  "minecraft:frog": { width: 0.5, height: 0.55 },
  "minecraft:pig": { width: 0.9, height: 0.9 },
  "minecraft:sheep": { width: 0.9, height: 1.3 },
  "minecraft:cow": { width: 0.9, height: 1.4 },
  "minecraft:mooshroom": { width: 0.9, height: 1.4 },
  "minecraft:goat": { width: 0.9, height: 1.3 },
  "minecraft:armadillo": { width: 0.7, height: 0.65 },
  "minecraft:horse": { width: 1.396, height: 1.6 },
  "minecraft:donkey": { width: 1.396, height: 1.6 },
  "minecraft:mule": { width: 1.396, height: 1.6 },
  "minecraft:skeleton_horse": { width: 1.396, height: 1.6 },
  "minecraft:zombie_horse": { width: 1.396, height: 1.6 },
  "minecraft:llama": { width: 0.9, height: 1.87 },
  "minecraft:trader_llama": { width: 0.9, height: 1.87 },
  "minecraft:camel": { width: 1.7, height: 2.375 },
  "minecraft:strider": { width: 0.9, height: 1.7 },
  "minecraft:panda": { width: 1.3, height: 1.25 },
  "minecraft:polar_bear": { width: 1.4, height: 1.4 },
  "minecraft:sniffer": { width: 1.9, height: 1.75 },
  "minecraft:iron_golem": { width: 1.4, height: 2.7 },
  "minecraft:snow_golem": { width: 0.7, height: 1.9 },
  "minecraft:ravager": { width: 1.95, height: 2.2 },
  "minecraft:happy_ghast": { width: 4.0, height: 4.0 }
});

const HAZARD_BLOCK_IDS = new Set([
  "minecraft:lava",
  "minecraft:flowing_lava",
  "minecraft:fire",
  "minecraft:soul_fire",
  "minecraft:magma",
  "minecraft:cactus",
  "minecraft:sweet_berry_bush",
  "minecraft:wither_rose",
  "minecraft:powder_snow",
  "minecraft:campfire",
  "minecraft:soul_campfire",
  "minecraft:portal",
  "minecraft:end_portal"
]);

const PASSABLE_NON_AIR_IDS = new Set([
  "minecraft:tallgrass",
  "minecraft:tall_grass",
  "minecraft:short_grass",
  "minecraft:grass",
  "minecraft:fern",
  "minecraft:large_fern",
  "minecraft:deadbush",
  "minecraft:snow_layer",
  "minecraft:dandelion",
  "minecraft:poppy",
  "minecraft:torch",
  "minecraft:soul_torch",
  "minecraft:redstone_torch",
  "minecraft:light_block",
  "minecraft:vine",
  "minecraft:glow_lichen"
]);

export function clampPortalWidth(raw) {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n)) return PORTAL_DEFAULT_WIDTH;
  return Math.max(PORTAL_MIN_WIDTH, Math.min(PORTAL_MAX_WIDTH, n));
}

export function clampPortalHeight(raw) {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n)) return PORTAL_DEFAULT_HEIGHT;
  return Math.max(PORTAL_MIN_HEIGHT, Math.min(PORTAL_MAX_HEIGHT, n));
}

export function getPortalAabb(portal) {
  const width = clampPortalWidth(portal?.width);
  const height = clampPortalHeight(portal?.height);
  const axis = portal?.axis === "z" ? "z" : "x";
  const ox = Math.floor(Number(portal?.originX || 0));
  const oy = Math.floor(Number(portal?.originY || 0));
  const oz = Math.floor(Number(portal?.originZ || 0));
  return {
    axis,
    width,
    height,
    minX: ox,
    maxX: axis === "x" ? ox + width - 1 : ox,
    minY: oy,
    maxY: oy + height - 1,
    minZ: oz,
    maxZ: axis === "z" ? oz + width - 1 : oz
  };
}

export function isPointInPortalAabb(loc, portal, margin = 0) {
  if (!loc || !portal) return false;
  const aabb = getPortalAabb(portal);
  const m = Number.isFinite(margin) && margin > 0 ? margin : 0;
  return (
    loc.x >= aabb.minX - m && loc.x <= aabb.maxX + 1 + m &&
    loc.y >= aabb.minY - m && loc.y <= aabb.maxY + 1 + m &&
    loc.z >= aabb.minZ - m && loc.z <= aabb.maxZ + 1 + m
  );
}

export function getEntityFootprint(typeId) {
  const key = typeof typeId === "string" ? typeId.trim().toLowerCase() : "";
  const fp = ENTITY_FOOTPRINTS[key] || DEFAULT_FOOTPRINT;
  const width = fp.width;
  const height = fp.height;
  return {
    width,
    height,
    radiusBlocks: Math.max(0, Math.ceil(width / 2) - 1),
    heightBlocks: Math.max(1, Math.ceil(height))
  };
}

export function isPortalBlockId(typeId) {
  return typeof typeId === "string" && typeId.startsWith("futurebridge:portal_");
}

export function isHazardBlock(block) {
  if (!block || typeof block.typeId !== "string") return false;
  const id = block.typeId.toLowerCase();
  return HAZARD_BLOCK_IDS.has(id) || isPortalBlockId(id);
}

export function isPassableBlock(block) {
  if (!block) return false;
  if (isHazardBlock(block)) return false;
  if (block.isAir === true) return true;
  if (block.isLiquid === true) return false;
  const id = typeof block.typeId === "string" ? block.typeId.toLowerCase() : "";
  if (id === "minecraft:air" || id === "minecraft:cave_air" || id === "minecraft:void_air") return true;
  if (PASSABLE_NON_AIR_IDS.has(id)) return true;
  if (id.endsWith("_carpet") || id.endsWith("_pressure_plate") || id.endsWith("_button")) return true;
  return false;
}

export function isSolidFloorBlock(block) {
  if (!block) return false;
  if (isHazardBlock(block)) return false;
  if (block.isAir === true || block.isLiquid === true) return false;
  if (isPassableBlock(block)) return false;
  return block.isSolid !== false;
}

function safeGetBlock(dim, x, y, z) {
  if (!dim || typeof dim.getBlock !== "function") return null;
  try {
    return dim.getBlock({ x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) });
  } catch {
    return null;
  }
}

export function isFootprintSafe(dim, x, y, z, footprint, { requireSolidFloor = true } = {}) {
  const bx = Math.floor(x);
  const by = Math.floor(y);
  const bz = Math.floor(z);
  const half = Math.max(0, Math.ceil((footprint.width || 0.9) / 2) - 1);
  const hBlocks = Math.max(1, Math.ceil(footprint.height || 1.8));

  for (let dx = -half; dx <= half; dx++) {
    for (let dz = -half; dz <= half; dz++) {
      if (requireSolidFloor) {
        const floor = safeGetBlock(dim, bx + dx, by - 1, bz + dz);
        if (!isSolidFloorBlock(floor)) return false;
      }
      for (let dy = 0; dy < hBlocks; dy++) {
        const body = safeGetBlock(dim, bx + dx, by + dy, bz + dz);
        if (!isPassableBlock(body)) return false;
      }
    }
  }
  return true;
}

function buildLateralOffsets(width) {
  // Prefer center of the portal interior (1..width-2), expanding outward symmetrically.
  const innerMin = 1;
  const innerMax = Math.max(1, width - 2);
  const center = Math.floor((innerMin + innerMax) / 2);
  const offsets = [];
  const seen = new Set();
  const push = (v) => {
    if (v >= innerMin && v <= innerMax && !seen.has(v)) {
      seen.add(v);
      offsets.push(v);
    }
  };
  push(center);
  for (let d = 1; d <= width; d++) {
    push(center + d);
    push(center - d);
  }
  return offsets;
}

export function findSafeEntityExit(dim, portal, {
  typeId = "minecraft:wolf",
  maxDistance = 6,
  verticalOffsets = [0, 1, -1, 2, -2],
  preferredSide = 1,
  requireSolidFloor = true
} = {}) {
  const aabb = getPortalAabb(portal);
  const footprint = getEntityFootprint(typeId);
  const baseY = aabb.minY + 1;
  const lateralOffsets = buildLateralOffsets(aabb.width);
  const sides = preferredSide < 0 ? [-1, 1] : [1, -1];
  const minDist = Math.max(2, Math.ceil(footprint.width / 2) + 1);
  const maxDist = Math.max(minDist, Math.floor(maxDistance));

  for (let dist = minDist; dist <= maxDist; dist++) {
    for (const side of sides) {
      for (const lat of lateralOffsets) {
        for (const dy of verticalOffsets) {
          const cx = aabb.axis === "x" ? aabb.minX + lat : aabb.minX + side * dist;
          const cz = aabb.axis === "z" ? aabb.minZ + lat : aabb.minZ + side * dist;
          const cy = baseY + dy;

          // Never spawn inside the portal AABB itself.
          if (isPointInPortalAabb({ x: cx + 0.5, y: cy, z: cz + 0.5 }, portal, 0.25)) continue;

          if (isFootprintSafe(dim, cx, cy, cz, footprint, { requireSolidFloor })) {
            return {
              x: cx + 0.5,
              y: cy,
              z: cz + 0.5,
              safe: true,
              side,
              distance: dist,
              footprint
            };
          }
        }
      }
    }
  }

  // Fallback coordinate outside the portal plane, explicitly marked safe: false
  const fallbackLat = lateralOffsets[0] ?? 1;
  const fx = aabb.axis === "x" ? aabb.minX + fallbackLat : aabb.minX + sides[0] * minDist;
  const fz = aabb.axis === "z" ? aabb.minZ + fallbackLat : aabb.minZ + sides[0] * minDist;
  return {
    x: fx + 0.5,
    y: baseY,
    z: fz + 0.5,
    safe: false,
    reason: "no_safe_exit",
    footprint
  };
}
