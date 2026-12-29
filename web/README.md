# FutureBridge Web Dashboard (Optional Package)

The PHP 8.3 web dashboard (`futurebridge-web`) is an **optional** Docker Compose service under the `web` profile. Operators who prefer managing FutureBridge exclusively in-game (`/sten` / `/futurebridge:sten` → **My API**) or via terminal CLIs can run the stack without it.

## Enabling / Disabling
```bash
# Start WITH the optional web dashboard:
docker compose --profile web up -d

# Start WITHOUT the web dashboard (API + DB + Minecraft only):
docker compose up -d
```

When enabled, Node proxies `/login`, `/register`, `/logout`, `/dashboard`, and `/assets/*` directly to `http://futurebridge-web:80` so the dashboard works at `<api_url>/login`, `<api_url>/register`, and `<api_url>/dashboard` (and also locally at `http://127.0.0.1:8089`).

## Security Defaults
- Zero direct database access from PHP (communicates solely with `futurebridge-api` over the internal Docker network).
- `HttpOnly`, `SameSite=Lax` sessions (`Secure` auto-enabled behind HTTPS), 30-minute idle timeout, and `session_regenerate_id(true)`.
- CSRF tokens (`hash_equals`) on every POST form, strict `htmlspecialchars` escaping, and strict Content Security Policy (`default-src 'self'`).
- Public status check reveals only `{ configured: true|false }` — never usernames or secrets.
