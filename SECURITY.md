# Security Policy

> **Pre-Release Notice:** FutureBridge is currently in **Open Beta** (`0.9.x` / `1.122326 Beta`). While security controls are actively implemented and tested, the project is still undergoing hardening and audits. Do not deploy FutureBridge on production servers without regular backups and isolated testing first.

---

## Supported Versions

Security fixes are applied to the latest Open Beta release line only. Older prototype and pre-beta builds do not receive backported security patches.

| Component / Version | Supported |
| --- | --- |
| API `0.9.18+` (Open Beta) | :white_check_mark: Yes |
| Behavior Pack `1.121926.64+` / Resource Pack `1.121926.48+` | :white_check_mark: Yes |
| Web Dashboard (latest `main`) | :white_check_mark: Yes |
| `< 0.9.18` / archived prototypes | :x: No |

---

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub Issues, Discussions, or Pull Requests.**

Instead, report vulnerabilities privately using **GitHub Security Advisories**:

1. Go to the **Security** tab of this repository: `https://github.com/MintXeido/FutureBridge/security`
2. Click **Report a vulnerability** (Private Vulnerability Reporting).
3. Include as much of the following as possible:
   - Affected component(s) and exact version(s) (API, Web Dashboard, Behavior Pack, Resource Pack, or deployment config).
   - Clear reproduction steps or a minimal proof of concept.
   - Potential impact (e.g., item duplication, authentication bypass, unauthorized PPI/PCD access, privilege escalation, or data exposure).
   - Any suggested remediation or mitigation, if you have one.

### Response Expectations

- **Acknowledgement:** Within **72 hours** of receiving a report.
- **Triage & Assessment:** Within **7 days** (confirming severity, scope, and reproduction).
- **Fix & Disclosure:** Critical and high-severity issues are prioritized for the next beta patch release. We ask for coordinated disclosure until a fix is published and server operators have had a reasonable window to update.

---

## Scope

### In Scope
- **FutureBridge API (`api/`):** authentication, SPI enrollment (`S-to-A` / `A-to-S`), rate limiting, session handling, PEN/STEN database isolation, consent enforcement, PCD/PPI authorization, and portal/transfer endpoints.
- **Web Dashboard (`web/`):** session security, CSRF protection, CSP/XSS protections, input validation, and operator authorization.
- **Bedrock Add-on (`addon/`):** Visitor Mode enforcement, item duplication prevention, command permission checks, and credential/log hygiene.
- **Updater & Deployment Config (`compose.yml`, `releases/checksums.txt`):** integrity verification and secret handling.

### Out of Scope
- Vulnerabilities in Minecraft Bedrock Edition, Bedrock Dedicated Server (BDS), third-party add-ons, MariaDB, PHP, Node.js, Caddy, or Docker themselves (report those upstream).
- Social engineering, phishing, or credential stuffing against operators' personal accounts.
- Denial-of-service (DoS/DDoS) or automated scanning directed at live public servers (such as participating community servers or `fb.dynamintworks.com`). **All security testing must be performed strictly on your own local or isolated test instance.**

---

## Security & Privacy Architecture

FutureBridge is built around the following non-negotiable security commitments:

- **No XUIDs & No Raw Usernames in DB:** FutureBridge never uses Minecraft XUIDs and never persists raw Minecraft usernames in MariaDB. Lookups use keyed HMAC-SHA-256 digests (`FB_USERNAME_HASH_KEY`).
- **Hashed Credentials Only:** Player 4-digit PINs, recovery codes, and API admin passwords are stored as salted `scrypt` hashes. API keys, session tokens, and enrollment tokens are stored as SHA-256 digests and never logged in plaintext.
- **Server-Side Authority:** Identity, consent, freezes, blocks, and PCD authorization are enforced by the API — the Bedrock add-on fails closed for protected services if consent or enrollment cannot be verified.
- **Least Exposure in Deployment:** MariaDB (`3306`) and internal backend services are bound to `127.0.0.1` behind HTTPS reverse proxy; the optional `/db` web console is disabled by default.
- **Incident Response Controls:** Operators can activate **Panic Mode** or **Lockdown Mode** (freezing all `PDS`/`PCD`/`PPI`/`SPI` scopes and halting sync) from the Web Dashboard or via `api/api/src/panic-cli.js`.

---

## Operator Hardening Checklist

If you self-host FutureBridge API:
1. Generate unique, high-entropy random secrets in `.env` (never reuse example or development keys).
2. Keep MariaDB bound to `127.0.0.1:3306` and use an SSH tunnel for DBeaver/admin access; leave `FB_DB_ADMINER_ENABLED=false` unless protected behind HTTPS + additional authentication.
3. Run the API behind HTTPS (e.g., Caddy with TLS + HSTS) and restrict your VPS firewall (`ufw`) to SSH, `80/tcp`, and `443/tcp`.
4. Use SSH key-only authentication (`PasswordAuthentication no`, `PermitRootLogin no`) on your API host.
5. Verify release archives against `releases/checksums.txt` (SHA-256) before updating.
