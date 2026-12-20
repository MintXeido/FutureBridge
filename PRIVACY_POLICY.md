# FutureBridge Privacy Policy

**Effective Date:** December 20, 2026  
**Version:** `2026-12-20-beta-1` (Beta Release)  
**Operator / Project:** FutureBridge (DynaMint Crafts Team)

> **Beta Notice:** FutureBridge is currently in **beta development** connecting participating Minecraft Bedrock servers (such as CocoaSMP and Gildma). Features, retention intervals, and security safeguards may evolve as we prepare for production release.

## 1. Core Privacy Principles
- **No Minecraft XUIDs:** FutureBridge does **not** collect, store, or associate identities using Minecraft XUIDs.
- **No Raw Minecraft Usernames Stored:** Minecraft usernames are used temporarily in memory during onboarding and confirmation checks. Only a keyed, server-independent **HMAC-SHA-256 digest** is stored for lookup — raw usernames are never persisted in the database.
- **Player Autonomy:** You can inspect, export, or request deletion of your data at any time through `/futurebridge:pendashboard` (**My Profile**), even if you decline updated mandatory terms.
- **Opt-In Operator Management:** Server operators cannot inspect or modify your Profile or Cloud through operator tools unless you explicitly enable **Operator Management** on your Profile or Cloud.

## 2. Information We Process
When you accept mandatory consent, FutureBridge may store:
1. **FutureBridge Identity (Profile / PPI):**
   - An opaque, randomly generated **FutureBridge Player ID (UUID)**.
   - Your chosen custom **FutureBridge username** (independent of your Minecraft username).
   - A keyed **HMAC-SHA-256 digest** of your normalized Minecraft username (not plaintext).
   - Account preferences (Auto IF-Sync, Cross-Messaging, Operator Management opt-in).
2. **Consent Records:**
   - The consent document key, version accepted, timestamp, and originating server ID.
3. **Player Cloud Data (PCD) & Extended State:**
   - Stored inventory, hotbar layout, armor, offhand items, writable/signed book contents, bundle contents, shulker box contents, enchantments, lore, durability, and supported item components.
   - Extended player state (health, hunger, saturation, experience, active effects, gamemode, tags, and server-specific location metadata where enabled).
   - Shared Pool Cloud memberships and blocklists (no per-player item ownership tags in Pool mode).
   - Cloud **4-digit PIN** and **recovery code** stored **only as salted scrypt hashes** (never plaintext).
4. **Operational & Security Data:**
   - Current server presence (`active`/`inactive`), portal registration coordinates and link status.
   - Ephemeral cross-server chat messages relayed between portal-linked servers.
   - Security audit events (action type, timestamps, opaque IDs — never PINs, recovery codes, API passwords, or raw Minecraft usernames).
   - Rate-limit counters to prevent PIN/recovery/login brute-forcing.

## 3. Why We Process Your Data
We process this data strictly to:
- Provide cross-server identity without relying on XUIDs.
- Synchronize inventory, equipment, and player state safely across linked servers (preventing item duplication and data loss).
- Enable optional shared Pool Clouds and portal-linked cross-server chat.
- Support account recovery, abuse prevention, rate limiting, and security auditing.

## 4. Retention & Deletion
- **Data Export Requests:** Generated export links expire automatically after **12 hours**.
- **Account Deletion Requests:** Trigger a **24-hour grace period** so you can cancel accidental requests. After 24 hours, your Profile, Cloud (if not shared with other active members), snapshots, presence, and identity links are permanently deleted.
- **Unowned Shared Clouds:** If a primary owner deletes their account while active secondary members remain, the shared Cloud enters a **48-hour grace period** before permanent deletion so members can transition safely.
- **Cross-Server Chat Buffer:** Ephemeral messages are automatically purged after **2 minutes**.
- **Backups:** Encrypted or local operator database backups taken prior to migrations may retain historical snapshots briefly until rotated out by the server operator.

## 5. Security Protocols
- Cryptographic hashing secrets (`FB_USERNAME_HASH_KEY`) and database credentials are stored outside the database in server environment configuration.
- PINs, recovery codes, and API administrator passwords are hashed using salted `scrypt`.
- Server-to-API authentication uses per-server opaque bearer tokens (stored only as SHA-256 hashes).
- Web dashboard access uses server-side sessions, `HttpOnly` / `SameSite=Lax` cookies, CSRF tokens, strict output escaping, Content Security Policy headers, and idle session timeouts.
- If a configured server loses connectivity to the FutureBridge API, non-operator players are disconnected as a safety measure to prevent Cloud desynchronization or data loss.
- Operators can temporarily **freeze** Profiles, Clouds, entries, or global data categories during a suspected security incident, and refactor opaque IDs if required.

## 6. Changes & Declining Terms
If FutureBridge updates its mandatory consent terms, you will be asked to review and accept the new version. If you decline:
- You remain in **Visitor Mode** for protected FutureBridge services (Cloud sync, portals, cross-chat).
- You retain full access to `/futurebridge:pendashboard` to export or delete your data.

## 7. Contact
For privacy inquiries, data issues, or security disclosures during the beta, contact your participating server operator (CocoaSMP / Gildma) or the FutureBridge / DynaMint Crafts Team administrators.
