import { world, EquipmentSlot } from "@minecraft/server";

const PREFIX = "§b[FutureBridge Diagnostic]§r ";

function inspectPlayer(player) {
  const results = {
    inventoryComponent: false,
    inventorySlots: 0,
    occupiedSlots: 0,
    equipmentComponent: false,
    equippedSlots: 0,
  };

  try {
    const inventory = player.getComponent("minecraft:inventory");
    if (inventory && inventory.container) {
      results.inventoryComponent = true;
      results.inventorySlots = inventory.container.size;
      for (let slot = 0; slot < inventory.container.size; slot++) {
        if (inventory.container.getItem(slot)) results.occupiedSlots++;
      }
    }
  } catch (error) {
    console.warn(`[FutureBridge Diagnostic] Inventory inspection failed: ${String(error)}`);
  }

  try {
    const equipment = player.getComponent("minecraft:equippable");
    if (equipment) {
      results.equipmentComponent = true;
      const slots = [
        EquipmentSlot.Head,
        EquipmentSlot.Chest,
        EquipmentSlot.Legs,
        EquipmentSlot.Feet,
        EquipmentSlot.Offhand,
      ];
      for (const slot of slots) {
        if (equipment.getEquipment(slot)) results.equippedSlots++;
      }
    }
  } catch (error) {
    console.warn(`[FutureBridge Diagnostic] Equipment inspection failed: ${String(error)}`);
  }

  return results;
}

world.afterEvents.playerSpawn.subscribe((event) => {
  if (!event.initialSpawn) return;

  const player = event.player;
  const result = inspectPlayer(player);
  const inventoryStatus = result.inventoryComponent ? "§aaccessible" : "§cnot accessible";
  const equipmentStatus = result.equipmentComponent ? "§aaccessible" : "§cnot accessible";

  player.sendMessage(`${PREFIX}Script API is running.`);
  player.sendMessage(`${PREFIX}Inventory: ${inventoryStatus}§r; slots: ${result.inventorySlots}; occupied: ${result.occupiedSlots}.`);
  player.sendMessage(`${PREFIX}Equipment: ${equipmentStatus}§r; equipped slots: ${result.equippedSlots}/5.`);
  player.sendMessage(`${PREFIX}This test only reads item slots; it does not move, change, or save items.`);

  console.warn(`[FutureBridge Diagnostic] ${player.name}: ${JSON.stringify(result)}`);
});

console.warn("[FutureBridge Diagnostic] Script loaded. Waiting for player joins.");
