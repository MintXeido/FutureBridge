import { world } from "@minecraft/server";
import { ActionFormData, ModalFormData } from "@minecraft/server-ui";
import { HttpRequestMethod } from "@minecraft/server-net";

function parseJson(resp) {
  try { return JSON.parse(resp.body); } catch { return { error: resp.body }; }
}

function kickAllOnlinePlayers(reason) {
  for (const p of world.getAllPlayers()) {
    try { p.dimension.runCommand(`kick "${p.name.replace(/"/g, "")}" ${reason}`); } catch {}
  }
}

export async function openMyApiMenu(player, { apiRequest, tell, isPlayerValid, kickPlayerById, onResetServerConfig, onForceAutoIfSyncChanged, onSharedPcdChanged }) {
  // 1. Check whether permanent API Admin credentials exist in the database.
  const statusRes = await apiRequest('/v1/api-admin/status', HttpRequestMethod.Get);
  const statusBody = parseJson(statusRes);
  if (statusRes.status < 200 || statusRes.status >= 300) {
    tell(player, statusBody.message || statusBody.error || `Could not check My API status (HTTP ${statusRes.status}).`);
    return;
  }

  let sessionToken = "";
  if (!statusBody.configured) {
    // First-time registration form (pre-filled with server-generated password; operator can customize it).
    const regForm = await new ModalFormData()
      .title("My API — First-Time Register")
      .textField("API Username (3-64 chars)", "admin", { defaultValue: statusBody.suggestedUsername || "admin" })
      .textField("API Password (8-128 chars, editable)", "Auto-generated password", { defaultValue: statusBody.suggestedPassword || "" })
      .show(player);
    if (regForm.canceled || !Array.isArray(regForm.formValues)) return;
    const username = String(regForm.formValues[0] || "").trim();
    const password = String(regForm.formValues[1] || "").trim();
    if (!username || !password) { tell(player, "API username and password are required."); return; }

    const regRes = await apiRequest('/v1/api-admin/register', HttpRequestMethod.Post, { username, password });
    const regBody = parseJson(regRes);
    if (regRes.status < 200 || regRes.status >= 300 || !regBody.apiSessionToken) {
      tell(player, regBody.message || regBody.error || `API registration failed (HTTP ${regRes.status}).`);
      return;
    }
    sessionToken = regBody.apiSessionToken;
    // Deliver a private one-time copy to the operator in chat (never logged!).
    tell(player, "§aMy API credentials registered permanently! Save these privately:");
    tell(player, `§eUsername: §f${regBody.username}§r`);
    tell(player, `§eAPI Key: §f${regBody.apiKey}§r`);
    tell(player, `§ePassword: §f${regBody.password}§r`);
    tell(player, "§7These cannot be changed in-game. To rotate/reset, run reset-admin from the API server terminal.");
  } else {
    // Login with API Username OR API Key + Password.
    // Pre-fill the registered username so gray placeholder text is never mistaken for an entered value.
    const loginForm = await new ModalFormData()
      .title("My API — Login")
      .textField("API Username or API Key", statusBody.username || "admin", { defaultValue: statusBody.username || "admin" })
      .textField("API Password", "Enter your API password", { defaultValue: "" })
      .show(player);
    if (loginForm.canceled || !Array.isArray(loginForm.formValues)) return;
    const rawVals = loginForm.formValues;
    const shapes = rawVals.map(v => `${typeof v}:${String(v ?? "").length}`).join(",");
    console.warn(`[FutureBridge MyAPI] Login form received len=${rawVals.length} shapes=[${shapes}]`);
    const username = String(rawVals[0] ?? "").trim();
    const password = String(rawVals[1] ?? "").trim();
    if (!username) { tell(player, "API username or API key is required."); return; }
    if (!password) { tell(player, "API password is required."); return; }

    const loginRes = await apiRequest('/v1/api-admin/login', HttpRequestMethod.Post, { username, password }, { auth: false });
    const loginBody = parseJson(loginRes);
    if (loginRes.status < 200 || loginRes.status >= 300 || !loginBody.apiSessionToken) {
      tell(player, loginBody.message || loginBody.error || `API login failed (HTTP ${loginRes.status}).`);
      return;
    }
    sessionToken = loginBody.apiSessionToken;
  }

  const adminReq = (path, method = HttpRequestMethod.Get, body = undefined) =>
    apiRequest(path, method, body, { bearerToken: sessionToken });

  async function openResetMenu() {
    while (isPlayerValid(player)) {
      const res = await new ActionFormData()
        .title("Manage DB — Reset")
        .body("Every reset action requires re-entering the API password.")
        .button("Factory Reset DB")
        .button("Wipe PDSes")
        .button("Wipe PCDs")
        .button("Wipe PPIs")
        .button("Wipe SPIs")
        .button("Back")
        .show(player);
      if (res.canceled || res.selection === 5) return;
      const actions = ["factory", "pds", "pcd", "ppi", "spi"];
      const labels = ["Factory Reset DB (IRREVERSIBLE)", "Wipe PDSes", "Wipe PCDs", "Wipe PPIs", "Wipe SPIs"];
      const action = actions[res.selection];
      if (action === "factory") {
        const warn = await new ActionFormData()
          .title("Factory Reset DB — WARNING")
          .body("IRREVERSIBLE: All PPIs, PCDs, entries, snapshots, portals, and SPI server registrations will be wiped. All players will be kicked and servers must be re-enrolled via /futurebridge:setup.")
          .button("I Understand — Continue")
          .button("Cancel")
          .show(player);
        if (warn.canceled || warn.selection !== 0) continue;
      }
      const pwForm = await new ModalFormData()
        .title(labels[res.selection])
        .textField("Re-enter API Password to confirm", "API password", { defaultValue: "" })
        .show(player);
      if (pwForm.canceled || !Array.isArray(pwForm.formValues)) continue;
      const r = await adminReq('/v1/api-admin/db/reset', HttpRequestMethod.Post, {
        action, confirmPassword: String(pwForm.formValues[0] || "")
      });
      const b = parseJson(r);
      if (r.status >= 200 && r.status < 300) {
        tell(player, `Completed: ${labels[res.selection]}.`);
        if (action === "factory" || action === "spi") onResetServerConfig?.();
        if (b.requiresRejoin) {
          kickAllOnlinePlayers("FutureBridge database reset completed. Please rejoin.");
          return;
        }
      } else {
        tell(player, b.message || b.error || "Reset failed.");
      }
    }
  }

  async function openRefactorMenu() {
    while (isPlayerValid(player)) {
      const res = await new ActionFormData()
        .title("Manage DB — Refactor IDs")
        .body("Regenerates opaque IDs. Blocked while that category is frozen. PPI/SPI refactors require players to rejoin.")
        .button("Refactor PDS IDs")
        .button("Refactor PCD IDs")
        .button("Refactor PPI IDs")
        .button("Refactor SPI IDs")
        .button("Back")
        .show(player);
      if (res.canceled || res.selection === 4) return;
      const scopes = ["PDS", "PCD", "PPI", "SPI"];
      const scope = scopes[res.selection];
      const r = await adminReq('/v1/api-admin/db/refactor', HttpRequestMethod.Post, { scope });
      const b = parseJson(r);
      if (r.status >= 200 && r.status < 300) {
        tell(player, `Refactored ${b.count} ${scope} record(s).`);
        if (b.requiresRejoin) {
          kickAllOnlinePlayers(`FutureBridge ${scope} IDs refactored. Please rejoin.`);
          return;
        }
      } else {
        tell(player, b.message || b.error || "Refactor failed.");
      }
    }
  }

  async function openFreezeMenu() {
    while (isPlayerValid(player)) {
      const sumRes = await adminReq('/v1/api-admin/summary');
      const sum = parseJson(sumRes);
      const f = sum.freezes || {};
      const res = await new ActionFormData()
        .title("Manage DB — Freeze")
        .body(`PDS: ${f.PDS ? "FROZEN" : "Active"} | PCD: ${f.PCD ? "FROZEN" : "Active"}\nPPI: ${f.PPI ? "FROZEN" : "Active"} | SPI: ${f.SPI ? "FROZEN" : "Active"}`)
        .button(`${f.PDS ? "Unfreeze" : "Freeze"} PDS`)
        .button(`${f.PCD ? "Unfreeze" : "Freeze"} PCD`)
        .button(`${f.PPI ? "Unfreeze" : "Freeze"} PPI`)
        .button(`${f.SPI ? "Unfreeze" : "Freeze"} SPI`)
        .button("Back")
        .show(player);
      if (res.canceled || res.selection === 4) return;
      const scopes = ["PDS", "PCD", "PPI", "SPI"];
      const scope = scopes[res.selection];
      const r = await adminReq('/v1/api-admin/db/freeze', HttpRequestMethod.Post, { scope, frozen: !f[scope] });
      const b = parseJson(r);
      tell(player, r.status < 300 ? `${scope} is now ${!f[scope] ? "FROZEN" : "unfrozen"}.` : (b.message || b.error || "Failed."));
    }
  }

  async function openManageDbMenu() {
    while (isPlayerValid(player)) {
      const res = await new ActionFormData()
        .title("My API — Manage DB")
        .body("Database maintenance, resets, ID refactors, and global freezes.")
        .button("Reset...")
        .button("Refactor...")
        .button("Freeze...")
        .button("Back")
        .show(player);
      if (res.canceled || res.selection === 3) return;
      if (res.selection === 0) await openResetMenu();
      else if (res.selection === 1) await openRefactorMenu();
      else if (res.selection === 2) await openFreezeMenu();
    }
  }

  async function openManagePpiMenu() {
    while (isPlayerValid(player)) {
      const prompt = await new ModalFormData()
        .title("Manage PPI — Lookup")
        .textField("PPI Player ID (UUID)", "xxxxxxxx-xxxx-...", { defaultValue: "" })
        .textField("Player's Minecraft Username", "Exact MC username", { defaultValue: "" })
        .show(player);
      if (prompt.canceled || !Array.isArray(prompt.formValues)) return;
      const playerId = String(prompt.formValues[0] || "").trim();
      const username = String(prompt.formValues[1] || "").trim();
      const ins = await adminReq('/v1/api-admin/ppi/inspect', HttpRequestMethod.Post, { playerId, username });
      const ib = parseJson(ins);
      if (ins.status < 200 || ins.status >= 300) {
        tell(player, ib.message || ib.error || "Lookup failed.");
        continue;
      }
      let current = ib.ppi;
      while (isPlayerValid(player)) {
        const res = await new ActionFormData()
          .title("Manage PPI")
          .body(`ID: ${current.playerId}\nFB User: ${current.fbUsername || "none"}\nStatus: ${current.status} | Frozen: ${current.frozen ? "YES" : "No"}\nActive Export: ${current.hasActiveExport ? "YES" : "No"}`)
          .button("Request Immediate Deletion")
          .button("Request Deletion (24h grace)")
          .button("Refactor ID")
          .button(current.frozen ? "Unfreeze PPI" : "Freeze PPI")
          .button("Delete Privacy Export")
          .button("Back")
          .show(player);
        if (res.canceled || res.selection === 5) break;
        const actions = ["delete_now", "delete_grace", "refactor_id", "toggle_freeze", "delete_export"];
        const action = actions[res.selection];
        const act = await adminReq('/v1/api-admin/ppi/action', HttpRequestMethod.Post, { playerId: current.playerId, action });
        const ab = parseJson(act);
        if (act.status < 200 || act.status >= 300) {
          tell(player, ab.message || ab.error || "Action failed.");
          continue;
        }
        if (action === "toggle_freeze") { current.frozen = ab.frozen; tell(player, `PPI ${ab.frozen ? "frozen" : "unfrozen"}.`); }
        else if (action === "delete_export") { current.hasActiveExport = false; tell(player, ab.message || "Privacy export deleted."); }
        else if (action === "delete_grace") tell(player, "24h deletion scheduled for this PPI.");
        else {
          tell(player, action === "delete_now" ? "PPI deleted immediately." : `PPI refactored to ${ab.newPlayerId}.`);
          if (ab.requiresRejoin) {
            const targetId = ab.oldPlayerId || ab.playerId;
            if (typeof kickPlayerById === "function" && targetId) {
              kickPlayerById(targetId, action === "delete_now" ? "Your FutureBridge account was deleted. Please rejoin." : "Your FutureBridge identity was updated. Please rejoin.");
            }
          }
          break;
        }
      }
    }
  }

  async function openManagePcdMenu() {
    while (isPlayerValid(player)) {
      const prompt = await new ModalFormData()
        .title("Manage PCD — Lookup")
        .textField("PCD ID (UUID)", "xxxxxxxx-xxxx-...", { defaultValue: "" })
        .textField("Host's FutureBridge Username", "Exact FB username", { defaultValue: "" })
        .show(player);
      if (prompt.canceled || !Array.isArray(prompt.formValues)) return;
      const pcdId = String(prompt.formValues[0] || "").trim();
      const hostFbUsername = String(prompt.formValues[1] || "").trim();

      while (isPlayerValid(player)) {
        const ins = await adminReq('/v1/api-admin/pcd/inspect', HttpRequestMethod.Post, { pcdId, hostFbUsername });
        const ib = parseJson(ins);
        if (ins.status < 200 || ins.status >= 300) {
          const errNotice = await new ActionFormData()
            .title("Manage PCD — Denied")
            .body(ib.message || ib.error || `PCD lookup failed (HTTP ${ins.status}).`)
            .button("Request Management Access")
            .button("Try Again")
            .button("Back")
            .show(player);
          if (errNotice.canceled || errNotice.selection === 2) return;
          if (errNotice.selection === 0) {
            const rq = await adminReq('/v1/api-admin/pcd/request-management', HttpRequestMethod.Post, { pcdId });
            const rqb = parseJson(rq);
            tell(player, rq.status < 300 ? (rqb.message || "Management request sent!") : (rqb.message || rqb.error || "Could not send request."));
          }
          break;
        }
        const { pcd, entries = [], blocked = [], members = [] } = ib;
        const form = new ActionFormData()
          .title("Manage PCD")
          .body(`PCD: ${pcd.pcdName || "Unnamed"} (${pcd.pcdId.slice(0, 8)}...)\nOwner: ${pcd.ownerFbUsername}\nStatus: ${pcd.status} | Frozen: ${pcd.frozen ? "YES" : "No"} | Entries: ${entries.length}\nShared PCD: ${pcd.sharingEnabled ? "Enabled (Pool)" : "Disabled"}`)
          .button("Remove Entry")
          .button(pcd.frozen ? "Unfreeze PCD" : "Freeze PCD")
          .button("Freeze / Unfreeze Entry")
          .button("Reset PIN")
          .button("Blocklist");
        if (pcd.sharingEnabled) form.button("Memberlist");
        form.button("Back");
        const memberIdx = pcd.sharingEnabled ? 5 : -1;
        const backIdx = pcd.sharingEnabled ? 6 : 5;
        const res = await form.show(player);
        if (res.canceled || res.selection === backIdx) break;

        if (res.selection === 0 || res.selection === 2) {
          const ef = await new ModalFormData()
            .title(res.selection === 0 ? "Remove Entry" : "Freeze / Unfreeze Entry")
            .textField("Entry ID (UUID)", "xxxxxxxx-xxxx-...", { defaultValue: "" })
            .show(player);
          if (ef.canceled || !Array.isArray(ef.formValues)) continue;
          const ar = await adminReq('/v1/api-admin/pcd/action', HttpRequestMethod.Post, {
            pcdId: pcd.pcdId,
            action: res.selection === 0 ? "remove_entry" : "toggle_entry_freeze",
            entryId: String(ef.formValues[0] || "").trim()
          });
          const ab = parseJson(ar);
          tell(player, ar.status < 300 ? (ab.status === "entry_removed" ? "Entry removed." : `Entry ${ab.frozen ? "frozen" : "unfrozen"}.`) : (ab.message || ab.error || "Action failed."));
        } else if (res.selection === 1) {
          const ar = await adminReq('/v1/api-admin/pcd/action', HttpRequestMethod.Post, { pcdId: pcd.pcdId, action: "toggle_freeze" });
          const ab = parseJson(ar);
          tell(player, ar.status < 300 ? `PCD ${ab.frozen ? "frozen" : "unfrozen"}.` : (ab.error || "Failed."));
        } else if (res.selection === 3) {
          const ar = await adminReq('/v1/api-admin/pcd/action', HttpRequestMethod.Post, { pcdId: pcd.pcdId, action: "reset_pin" });
          const ab = parseJson(ar);
          tell(player, ar.status < 300
            ? "§ePIN reset. Communicate with the player so they set a new 4-digit PIN in My Cloud."
            : (ab.message || ab.error || "Could not reset PIN."));
        } else if (res.selection === 4) {
          const bf = new ActionFormData().title("PCD Blocklist").body(blocked.length ? "Select a player to inspect/unblock:" : "No blocked players.");
          for (const u of blocked) bf.button(u.fbUsername || u.playerId.slice(0, 8));
          bf.button("Include player");
          bf.button("Back");
          const pick = await bf.show(player);
          if (pick.canceled || pick.selection === blocked.length + 1) continue;
          if (pick.selection === blocked.length) {
            const inc = await new ModalFormData().title("Block Player").textField("Player ID (UUID)", "xxxxxxxx-xxxx-...", { defaultValue: "" }).show(player);
            if (inc.canceled || !Array.isArray(inc.formValues)) continue;
            const ar = await adminReq('/v1/api-admin/pcd/action', HttpRequestMethod.Post, { pcdId: pcd.pcdId, action: "block_player", targetPlayerId: String(inc.formValues[0] || "").trim() });
            const ab = parseJson(ar);
            tell(player, ar.status < 300 ? "Player added to blocklist." : (ab.message || ab.error || "Could not block player."));
          } else {
            const target = blocked[pick.selection];
            const sub = await new ActionFormData().title("Blocked User PPI")
              .body(`Player ID: ${target.playerId}\nFB User: ${target.fbUsername || "none"}\nStatus: ${target.profileStatus}`)
              .button("Unblock")
              .button("Back").show(player);
            if (!sub.canceled && sub.selection === 0) {
              const ar = await adminReq('/v1/api-admin/pcd/action', HttpRequestMethod.Post, { pcdId: pcd.pcdId, action: "unblock_player", targetPlayerId: target.playerId });
              const ab = parseJson(ar);
              tell(player, ar.status < 300 ? "Player unblocked." : (ab.message || ab.error || "Could not unblock player."));
            }
          }
        } else if (res.selection === memberIdx) {
          const mf = new ActionFormData().title("PCD Memberlist").body("Select a member to manage:");
          for (const m of members) mf.button(`${m.fbUsername || m.playerId.slice(0, 8)} (${m.role})`);
          mf.button("Include member");
          mf.button("Back");
          const pick = await mf.show(player);
          if (pick.canceled || pick.selection === members.length + 1) continue;
          if (pick.selection === members.length) {
            const inc = await new ModalFormData().title("Include Member").textField("Player ID (UUID)", "xxxxxxxx-xxxx-...", { defaultValue: "" }).show(player);
            if (inc.canceled || !Array.isArray(inc.formValues)) continue;
            const warn = await new ActionFormData().title("Confirm Include Member")
              .body("WARNING: Adding this player will make their own PCD dormant.")
              .button("Confirm Include").button("Cancel").show(player);
            if (!warn.canceled && warn.selection === 0) {
              const ar = await adminReq('/v1/api-admin/pcd/action', HttpRequestMethod.Post, { pcdId: pcd.pcdId, action: "add_member", targetPlayerId: String(inc.formValues[0] || "").trim() });
              const ab = parseJson(ar);
              tell(player, ar.status < 300 ? "Member added; their own PCD is now dormant." : (ab.message || ab.error || "Could not include member."));
            }
          } else {
            const target = members[pick.selection];
            const subForm = new ActionFormData().title("Member PPI Summary")
              .body(`Player ID: ${target.playerId}\nFB User: ${target.fbUsername || "none"}\nRole: ${target.role}`)
              .button("Set PCD Ownership");
            if (target.role !== "owner") subForm.button("Kick Member");
            subForm.button("Back");
            const subBack = target.role !== "owner" ? 2 : 1;
            const sub = await subForm.show(player);
            if (sub.canceled || sub.selection === subBack) continue;
            if (sub.selection === 0) {
              const warn = await new ActionFormData().title("Transfer PCD Ownership — WARNING")
                .body("WARNING: This may overwrite the target's existing dormant PCD and moves ownership to them.")
                .button("Confirm Transfer").button("Cancel").show(player);
              if (!warn.canceled && warn.selection === 0) {
                const tr = await adminReq('/v1/api-admin/pcd/action', HttpRequestMethod.Post, { pcdId: pcd.pcdId, action: "transfer_ownership", targetPlayerId: target.playerId });
                const tb = parseJson(tr);
                tell(player, tr.status < 300 ? "PCD ownership transferred." : (tb.message || tb.error || "Ownership transfer failed."));
                if (tr.status < 300) break;
              }
            } else if (sub.selection === 1 && target.role !== "owner") {
              const kr = await adminReq('/v1/api-admin/pcd/action', HttpRequestMethod.Post, { pcdId: pcd.pcdId, action: "kick_member", targetPlayerId: target.playerId });
              const kb = parseJson(kr);
              tell(player, kr.status < 300 ? "Member kicked." : (kb.message || kb.error || "Could not kick member."));
            }
          }
        }
      }
    }
  }

  // Main My API menu
  while (isPlayerValid(player)) {
    const sumRes = await adminReq('/v1/api-admin/summary');
    if (sumRes.status < 200 || sumRes.status >= 300) { tell(player, "API admin session expired."); return; }
    const sum = parseJson(sumRes);
    const s = sum.stats || {};
    const f = sum.freezes || {};
    const forceAuto = sum.settings?.forceAutoIfSync !== false;
    const sharedPcdOn = sum.settings?.sharedPcdEnabled !== false;
    const crossMsgOn = sum.settings?.crossMessagingEnabled !== false;
    const panicOn = sum.settings?.panicMode === true;
    const lockdownOn = sum.settings?.lockdownMode === true;
    const body = [
      `Operator: ${sum.username}${sum.apiKeyPrefix ? ` (${sum.apiKeyPrefix})` : ""}`,
      `PPIs: ${s.ppi} | PCDs: ${s.pcd} | PCDC Entries: ${s.entries}`,
      `PDS Snapshots: ${s.pds} | SPIs: ${s.spi} | Portals: ${s.portals}`,
      `Force Auto IF-Sync: ${forceAuto ? "ENABLED (manual /store & /restore ops-only)" : "DISABLED"}`,
      `Shared PCD: ${sharedPcdOn ? "ENABLED" : "DISABLED"} | Cross-Msg: ${crossMsgOn ? "ENABLED" : "DISABLED"}`,
      `Panic Mode: ${panicOn ? "ACTIVE" : "off"} | Lockdown Mode: ${lockdownOn ? "ACTIVE" : "off"}`,
      `Freezes: PDS=${f.PDS ? "ON" : "off"} PCD=${f.PCD ? "ON" : "off"} PPI=${f.PPI ? "ON" : "off"} SPI=${f.SPI ? "ON" : "off"}`
    ].join("\n");
    const res = await new ActionFormData()
      .title("FutureBridge — My API")
      .body(body)
      .button(forceAuto ? "Disable Force Auto IF-Sync" : "Enable Force Auto IF-Sync")
      .button(sharedPcdOn ? "Disable Shared PCD" : "Enable Shared PCD")
      .button(crossMsgOn ? "Disable Cross-Messaging" : "Enable Cross-Messaging")
      .button("Manage DB...")
      .button("Manage PPI...")
      .button("Manage PCD...")
      .button("Back")
      .show(player);
    if (res.canceled || res.selection === 6) return;
    if (res.selection === 0) {
      const nextVal = !forceAuto;
      const tr = await adminReq('/v1/api-admin/settings/force-auto-if-sync', HttpRequestMethod.Post, { enabled: nextVal });
      const tb = parseJson(tr);
      if (tr.status >= 200 && tr.status < 300) {
        onForceAutoIfSyncChanged?.(tb.forceAutoIfSync);
        tell(player, tb.forceAutoIfSync
          ? "Force Auto IF-Sync ENABLED. Manual /store and /restore are now disabled for non-operators."
          : "Force Auto IF-Sync DISABLED. Players may now use manual /store and /restore and toggle Auto IF-Sync.");
      } else {
        tell(player, tb.message || tb.error || "Could not update Force Auto IF-Sync.");
      }
    } else if (res.selection === 1) {
      const nextVal = !sharedPcdOn;
      if (!nextVal) {
        const warn = await new ActionFormData()
          .title("Disable Shared PCD — WARNING")
          .body("Disabling Shared PCD resets ALL shared Clouds to their default private state and kicks ALL active secondary members. Continue?")
          .button("Disable Shared PCD")
          .button("Cancel")
          .show(player);
        if (warn.canceled || warn.selection !== 0) continue;
      }
      const tr = await adminReq('/v1/api-admin/settings/shared-pcd', HttpRequestMethod.Post, { enabled: nextVal });
      const tb = parseJson(tr);
      if (tr.status >= 200 && tr.status < 300) {
        onSharedPcdChanged?.(tb.sharedPcdEnabled);
        tell(player, tb.sharedPcdEnabled
          ? "Shared PCD feature ENABLED."
          : `Shared PCD feature DISABLED. Reset ${tb.resetPcdCount || 0} cloud(s) and kicked ${tb.kickedCount || 0} member(s).`);
      } else {
        tell(player, tb.message || tb.error || "Could not update Shared PCD setting.");
      }
    } else if (res.selection === 2) {
      const tr = await adminReq('/v1/api-admin/settings/cross-messaging', HttpRequestMethod.Post, { enabled: !crossMsgOn });
      const tb = parseJson(tr);
      tell(player, tr.status < 300 ? `Cross-Messaging ${tb.crossMessagingEnabled ? "ENABLED" : "DISABLED"} server-wide.` : (tb.error || "Failed."));
    } else if (res.selection === 3) await openManageDbMenu();
    else if (res.selection === 4) await openManagePpiMenu();
    else if (res.selection === 5) await openManagePcdMenu();
  }
}
