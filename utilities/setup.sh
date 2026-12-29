#!/usr/bin/env bash
# FutureBridge Interactive Setup & Operations Wizard (Linux & macOS)
# Sets up, configures, manages, backs up, and updates the FutureBridge API stack.
#
# Usage:
#   ./utilities/setup.sh [options]
#
# Options:
#   -h, --help                 Show this help message and exit
#   -V, --version              Show wizard version and exit
#   --check                    Run prerequisite & environment checks and exit
#   --dry-run                  Simulate actions without mutating files or containers
#   --action <name>            Run a non-interactive action:
#                                setup | db-mode | start | stop | restart | rebuild |
#                                health | backup | update | logs
#   --mode <communal|individual> Database architecture mode (for setup / db-mode)
#   --tag <vX.Y.Z>             Release tag for --action update (defaults to latest)
#   --web                      Include optional PHP Web Dashboard (--profile web)
#   --db-console               Include optional Adminer DB console (--profile db-console)
#   --app-dir <path>           Override FutureBridge project directory (default: repo root)
#   --force                    Allow non-interactive .env overwrite (still creates backup)

set -euo pipefail

SCRIPT_VERSION="1.0.0"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="${FB_APP_DIR:-$(cd "${SCRIPT_DIR}/.." && pwd)}"
REPO="${FB_GITHUB_REPO:-MintXeido/FutureBridge}"
HEALTH_URL="${FB_HEALTH_URL:-http://127.0.0.1:3000/health}"

DRY_RUN=0
CHECK_ONLY=0
FORCE_OVERWRITE=0
ACTION=""
TARGET_TAG=""
TARGET_DB_MODE=""
PROFILE_WEB=0
PROFILE_DB_CONSOLE=0

# ---------------------------------------------------------------------------
# Output & Logging Helpers
# ---------------------------------------------------------------------------
if [[ -t 1 ]]; then
  C_RESET='\033[0m'
  C_BOLD='\033[1m'
  C_CYAN='\033[0;36m'
  C_GREEN='\033[0;32m'
  C_YELLOW='\033[0;33m'
  C_RED='\033[0;31m'
else
  C_RESET=''
  C_BOLD=''
  C_CYAN=''
  C_GREEN=''
  C_YELLOW=''
  C_RED=''
fi

info()  { printf "%b[fb-setup]%b %s\n" "${C_CYAN}" "${C_RESET}" "$*"; }
ok()    { printf "%b[fb-setup]%b %s\n" "${C_GREEN}" "${C_RESET}" "$*"; }
warn()  { printf "%b[fb-setup] WARNING:%b %s\n" "${C_YELLOW}" "${C_RESET}" "$*" >&2; }
err()   { printf "%b[fb-setup] ERROR:%b %s\n" "${C_RED}" "${C_RESET}" "$*" >&2; }

usage() {
  cat <<EOF
FutureBridge Setup & Operations Wizard v${SCRIPT_VERSION} (Linux / macOS)

Usage:
  ./utilities/setup.sh [options]

Options:
  -h, --help                     Show this help message and exit
  -V, --version                  Show wizard version and exit
  --check                        Check prerequisites and workspace configuration
  --dry-run                      Preview changes without modifying files or containers
  --action <action>              Run a specific action non-interactively:
                                   setup | db-mode | start | stop | restart |
                                   rebuild | health | backup | update | logs
  --mode <communal|individual>   Database architecture mode (used with setup / db-mode)
  --tag <release-tag>            GitHub release tag for update (e.g. v0.9.18)
  --web                          Enable optional PHP Web Dashboard (--profile web)
  --db-console                   Enable optional Adminer console (--profile db-console)
  --app-dir <path>               Override FutureBridge root directory (env: FB_APP_DIR)
  --force                        Permit overwriting existing .env after backup

Environment overrides:
  FB_APP_DIR                     FutureBridge root directory
  FB_GITHUB_REPO                 GitHub repository (default: MintXeido/FutureBridge)
  FB_HEALTH_URL                  Health endpoint URL (default: http://127.0.0.1:3000/health)

Examples:
  ./utilities/setup.sh
  ./utilities/setup.sh --check
  ./utilities/setup.sh --dry-run --action setup --mode individual --web
  ./utilities/setup.sh --dry-run --action update --tag v0.9.18
EOF
}

# ---------------------------------------------------------------------------
# Portable Cross-Platform Helpers (Linux + macOS)
# ---------------------------------------------------------------------------
now_stamp() {
  date +%Y%m%d-%H%M%S
}

make_temp_dir() {
  local base="${TMPDIR:-/tmp}"
  base="${base%/}"
  mktemp -d "${base}/fb-setup-XXXXXX"
}

compute_sha256() {
  local file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  else
    err "Neither sha256sum nor shasum is available for SHA-256 verification."
    return 1
  fi
}

generate_secret() {
  local num_bytes="${1:-32}"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$num_bytes"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c "import secrets, sys; print(secrets.token_hex(int(sys.argv[1])))" "$num_bytes"
  elif [[ -r /dev/urandom ]]; then
    od -An -tx1 -N "$num_bytes" /dev/urandom | tr -d ' \n'
    printf '\n'
  else
    err "Unable to generate cryptographic random bytes (need openssl, python3, or /dev/urandom)."
    return 1
  fi
}

has_docker_compose() {
  command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1
}

validate_release_tag() {
  local tag="$1"
  [[ "$tag" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9._-]+)?$ ]]
}

validate_db_identifier() {
  local name="$1"
  [[ "$name" =~ ^[a-zA-Z0-9_]+$ ]]
}

prompt_with_default() {
  local prompt_text="$1"
  local default_val="${2:-}"
  local reply=""
  if [[ -n "$default_val" ]]; then
    printf "%s [%s]: " "$prompt_text" "$default_val" >&2
  else
    printf "%s: " "$prompt_text" >&2
  fi
  read -r reply || true
  if [[ -z "$reply" ]]; then
    printf '%s' "$default_val"
  else
    printf '%s' "$reply"
  fi
}

prompt_confirm() {
  local prompt_text="$1"
  local default_no="${2:-yes}"
  local hint="[y/N]"
  if [[ "$default_no" == "no" ]]; then
    hint="[Y/n]"
  fi
  printf "%s %s: " "$prompt_text" "$hint" >&2
  local reply=""
  read -r reply || true
  case "$reply" in
    y|Y|yes|YES) return 0 ;;
    n|N|no|NO)   return 1 ;;
    "")
      [[ "$default_no" == "no" ]] && return 0 || return 1
      ;;
    *) return 1 ;;
  esac
}

# Read a single key from .env without sourcing/executing arbitrary shell code.
read_env_value() {
  local env_file="$1"
  local key="$2"
  if [[ ! -f "$env_file" ]]; then
    return 0
  fi
  awk -F= -v k="$key" '
    $0 ~ "^[[:space:]]*" k "=" {
      val = substr($0, index($0, "=") + 1)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", val)
      gsub(/^["'\'']|["'\'']$/, "", val)
      out = val
    }
    END { if (out != "") print out }
  ' "$env_file"
}

# Safely set or append KEY=VALUE in .env using an atomic temp file (portable BSD/GNU).
upsert_env_key() {
  local env_file="$1"
  local key="$2"
  local value="$3"

  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] Would set ${key} in ${env_file}"
    return 0
  fi

  local tmp_file
  tmp_file="$(mktemp "${env_file}.tmp.XXXXXX")"
  if [[ -f "$env_file" ]]; then
    awk -v k="$key" -v v="$value" '
      BEGIN { updated = 0 }
      $0 ~ "^[[:space:]]*" k "=" {
        print k "=" v
        updated = 1
        next
      }
      { print }
      END {
        if (!updated) print k "=" v
      }
    ' "$env_file" > "$tmp_file"
  else
    printf '%s=%s\n' "$key" "$value" > "$tmp_file"
  fi
  chmod 600 "$tmp_file"
  mv "$tmp_file" "$env_file"
}

backup_env_file() {
  local env_file="${APP_DIR}/.env"
  if [[ ! -f "$env_file" ]]; then
    return 0
  fi
  local backup_dir="${APP_DIR}/backups"
  local backup_path="${backup_dir}/.env.backup-$(now_stamp)"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] Would back up ${env_file} to ${backup_path} (mode 600)."
    return 0
  fi
  mkdir -p "$backup_dir"
  cp "$env_file" "$backup_path"
  chmod 600 "$backup_path"
  ok "Backed up existing .env to ${backup_path}"
}

compose_profile_args() {
  local args=()
  local env_file="${APP_DIR}/.env"
  if [[ "$PROFILE_WEB" -eq 1 ]]; then
    args+=(--profile web)
  fi
  local adminer_enabled
  adminer_enabled="$(read_env_value "$env_file" "FB_DB_ADMINER_ENABLED" || true)"
  if [[ "$PROFILE_DB_CONSOLE" -eq 1 || "$adminer_enabled" == "true" ]]; then
    args+=(--profile db-console)
  fi
  if [[ "${#args[@]}" -gt 0 ]]; then
    printf '%s\n' "${args[@]}"
  fi
}

compose_services_list() {
  local services=(futurebridge-mariadb futurebridge-api)
  if [[ "$PROFILE_WEB" -eq 1 ]]; then
    services+=(futurebridge-web)
  fi
  local env_file="${APP_DIR}/.env"
  local adminer_enabled
  adminer_enabled="$(read_env_value "$env_file" "FB_DB_ADMINER_ENABLED" || true)"
  if [[ "$PROFILE_DB_CONSOLE" -eq 1 || "$adminer_enabled" == "true" ]]; then
    services+=(futurebridge-adminer)
  fi
  printf '%s\n' "${services[@]}"
}

run_compose() {
  local profile_flags=()
  while IFS= read -r line; do
    [[ -n "$line" ]] && profile_flags+=("$line")
  done < <(compose_profile_args)

  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] Would run: (cd ${APP_DIR} && docker compose ${profile_flags[*]:-} $*)"
    return 0
  fi

  (
    cd "$APP_DIR"
    if [[ "${#profile_flags[@]}" -gt 0 ]]; then
      docker compose "${profile_flags[@]}" "$@"
    else
      docker compose "$@"
    fi
  )
}

# ---------------------------------------------------------------------------
# 0. Prerequisite & Environment Check
# ---------------------------------------------------------------------------
check_prerequisites() {
  local strict="${1:-0}"
  local missing=0
  info "Checking prerequisites in ${APP_DIR}..."

  if [[ -f "${APP_DIR}/compose.yml" ]]; then
    ok "Found compose.yml"
  else
    warn "compose.yml not found in ${APP_DIR}"
    missing=1
  fi

  if [[ -d "${APP_DIR}/api" ]]; then
    ok "Found api/ directory"
  else
    warn "api/ directory not found in ${APP_DIR}"
    missing=1
  fi

  if command -v docker >/dev/null 2>&1; then
    ok "docker: $(docker --version 2>/dev/null | head -n1)"
  else
    warn "docker not found in PATH"
    missing=1
  fi

  if has_docker_compose; then
    ok "docker compose: $(docker compose version 2>/dev/null | head -n1)"
  else
    warn "docker compose v2 plugin not available"
    missing=1
  fi

  for tool in curl unzip; do
    if command -v "$tool" >/dev/null 2>&1; then
      ok "${tool}: available"
    else
      warn "${tool} not found in PATH"
      missing=1
    fi
  done

  if command -v sha256sum >/dev/null 2>&1; then
    ok "SHA-256 tool: sha256sum"
  elif command -v shasum >/dev/null 2>&1; then
    ok "SHA-256 tool: shasum -a 256"
  else
    warn "Neither sha256sum nor shasum found"
    missing=1
  fi

  if command -v openssl >/dev/null 2>&1; then
    ok "Secret generator: openssl"
  elif command -v python3 >/dev/null 2>&1; then
    ok "Secret generator: python3"
  elif [[ -r /dev/urandom ]]; then
    ok "Secret generator: /dev/urandom"
  else
    warn "No cryptographic secret generator found"
    missing=1
  fi

  if [[ -f "${APP_DIR}/.env" ]]; then
    local mode
    mode="$(read_env_value "${APP_DIR}/.env" "FB_DB_MODE" || true)"
    ok ".env present (FB_DB_MODE=${mode:-communal})"
  else
    info ".env not created yet (run Full First-Time Setup to generate one)"
  fi

  if [[ "$strict" -eq 1 && "$missing" -ne 0 ]]; then
    err "One or more required prerequisites are missing."
    return 1
  fi
  return 0
}

# ---------------------------------------------------------------------------
# 1. Full First-Time Setup / Install
# ---------------------------------------------------------------------------
action_setup() {
  info "Starting FutureBridge First-Time Setup..."
  check_prerequisites 0

  local env_file="${APP_DIR}/.env"
  if [[ -f "$env_file" ]]; then
    if [[ "$DRY_RUN" -eq 1 ]]; then
      info "[dry-run] Existing .env detected at ${env_file}; would prompt for confirmation and back up before overwriting."
    elif [[ "$FORCE_OVERWRITE" -eq 1 ]]; then
      backup_env_file
    else
      warn "An existing .env file was found at ${env_file}."
      if ! prompt_confirm "Back up and overwrite existing .env with newly generated secrets?" "yes"; then
        info "Keeping existing .env untouched."
        return 0
      fi
      backup_env_file
    fi
  fi

  local db_mode="${TARGET_DB_MODE:-communal}"
  local db_name="futurebridge"
  local db_user="futurebridge"
  local db_pen_name=""
  local db_sten_name=""
  local mc_api_key=""
  local xuid_lookup_enabled=""
  local wake_webhook_url=""
  local wake_webhook_token=""
  local adminer_enabled="false"

  if [[ -z "$ACTION" ]]; then
    echo ""
    echo "Database Architecture:"
    echo "  1) Communal (default single MariaDB database)"
    echo "  2) Individual (dual-DB isolation: PEN + STEN)"
    local arch_choice
    arch_choice="$(prompt_with_default "Select database architecture (1 or 2)" "1")"
    if [[ "$arch_choice" == "2" ]]; then
      db_mode="individual"
      db_pen_name="$(prompt_with_default "PEN database name" "futurebridge_pen")"
      db_sten_name="$(prompt_with_default "STEN database name" "futurebridge_sten")"
    else
      db_mode="communal"
      db_name="$(prompt_with_default "MariaDB database name" "futurebridge")"
    fi

    db_user="$(prompt_with_default "MariaDB user" "futurebridge")"

    if prompt_confirm "Configure optional Minecraft XUID lookup API (FB_MC_API_KEY)?" "yes"; then
      mc_api_key="$(prompt_with_default "FB_MC_API_KEY (leave blank to skip)" "")"
      if [[ -n "$mc_api_key" ]]; then
        xuid_lookup_enabled="true"
      fi
    fi

    if prompt_confirm "Configure optional Server Wake Webhook (FB_SERVER_WAKE_WEBHOOK_URL)?" "yes"; then
      wake_webhook_url="$(prompt_with_default "FB_SERVER_WAKE_WEBHOOK_URL" "")"
      if [[ -n "$wake_webhook_url" ]]; then
        wake_webhook_token="$(prompt_with_default "FB_SERVER_WAKE_WEBHOOK_TOKEN (optional)" "")"
      fi
    fi

    if prompt_confirm "Enable optional PHP Web Dashboard (--profile web)?" "yes"; then
      PROFILE_WEB=1
    fi
    if prompt_confirm "Enable optional Adminer DB Console (--profile db-console)?" "yes"; then
      PROFILE_DB_CONSOLE=1
      adminer_enabled="true"
    fi
  else
    if [[ "$db_mode" == "individual" ]]; then
      db_pen_name="futurebridge_pen"
      db_sten_name="futurebridge_sten"
    fi
    if [[ "$PROFILE_DB_CONSOLE" -eq 1 ]]; then
      adminer_enabled="true"
    fi
  fi

  if [[ "$db_mode" != "communal" && "$db_mode" != "individual" ]]; then
    err "Invalid database mode: ${db_mode} (expected communal or individual)"
    return 1
  fi
  if ! validate_db_identifier "$db_name" || ! validate_db_identifier "$db_user"; then
    err "Database name and user must be alphanumeric/underscore only."
    return 1
  fi
  if [[ "$db_mode" == "individual" ]]; then
    if ! validate_db_identifier "$db_pen_name" || ! validate_db_identifier "$db_sten_name"; then
      err "PEN and STEN database names must be alphanumeric/underscore only."
      return 1
    fi
  fi

  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] Would generate cryptographically random secrets and write ${env_file} (mode 600):"
    info "[dry-run]   FB_DB_MODE=${db_mode}, MARIADB_DATABASE=${db_name}, DB_PEN_NAME=${db_pen_name}, DB_STEN_NAME=${db_sten_name}"
    info "[dry-run]   Secrets: MARIADB_PASSWORD, MARIADB_ROOT_PASSWORD, IDENTITY_BRIDGE_TOKEN, FB_USERNAME_HASH_KEY, FB_XUID_HASH_KEY, STEN_ADMIN_TOKEN, SPI_ENROLLMENT_TOKEN"
    info "[dry-run]   FB_DB_ADMINER_ENABLED=${adminer_enabled}, PROFILE_WEB=${PROFILE_WEB}, PROFILE_DB_CONSOLE=${PROFILE_DB_CONSOLE}"
    return 0
  fi

  info "Generating cryptographically random secrets..."
  local mariadb_pw mariadb_root_pw identity_token username_hash_key xuid_hash_key sten_admin_token spi_token
  mariadb_pw="$(generate_secret 24)"
  mariadb_root_pw="$(generate_secret 24)"
  identity_token="$(generate_secret 32)"
  username_hash_key="$(generate_secret 32)"
  xuid_hash_key="$(generate_secret 32)"
  sten_admin_token="$(generate_secret 32)"
  spi_token="$(generate_secret 24)"

  local tmp_env
  tmp_env="$(mktemp "${APP_DIR}/.env.tmp.XXXXXX")"
  chmod 600 "$tmp_env"
  cat > "$tmp_env" <<EOF
# FutureBridge Environment Configuration
# Generated by utilities/setup.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ)
# NEVER commit this file to version control.

# MariaDB Core
MARIADB_DATABASE=${db_name}
MARIADB_USER=${db_user}
MARIADB_PASSWORD=${mariadb_pw}
MARIADB_ROOT_PASSWORD=${mariadb_root_pw}

# Database Architecture (communal | individual)
FB_DB_MODE=${db_mode}
DB_PEN_NAME=${db_pen_name}
DB_STEN_NAME=${db_sten_name}

# Identity & Security Tokens (cryptographically generated)
IDENTITY_BRIDGE_TOKEN=${identity_token}
FB_USERNAME_HASH_KEY=${username_hash_key}
FB_USERNAME_HASH_KEY_VERSION=v1
FB_XUID_HASH_KEY=${xuid_hash_key}
FB_XUID_HASH_KEY_VERSION=v1
STEN_ADMIN_TOKEN=${sten_admin_token}
SPI_ENROLLMENT_TOKEN=${spi_token}

# Optional XUID Lookup
FB_MC_API_KEY=${mc_api_key}
FB_XUID_LOOKUP_ENABLED=${xuid_lookup_enabled}
FB_MC_API_TIMEOUT_MS=3000

# Admin & Optional Services
FB_API_ADMIN_USER=admin
FB_API_ADMIN_PASSWORD=
FB_DB_ADMINER_ENABLED=${adminer_enabled}

# Optional Server Wake Webhook
FB_SERVER_WAKE_WEBHOOK_URL=${wake_webhook_url}
FB_SERVER_WAKE_WEBHOOK_TOKEN=${wake_webhook_token}
EOF

  mv "$tmp_env" "$env_file"
  chmod 600 "$env_file"
  ok "Created ${env_file} with restrictive permissions (600). Secrets were not echoed to terminal logs."

  if [[ -z "$ACTION" ]]; then
    if prompt_confirm "Build and start FutureBridge containers now?" "no"; then
      action_stack_manage "rebuild"
      action_health_check
    fi
  fi
}

# ---------------------------------------------------------------------------
# 2. Database Architecture Configuration (Communal vs Individual)
# ---------------------------------------------------------------------------
action_db_architecture() {
  local env_file="${APP_DIR}/.env"
  if [[ ! -f "$env_file" && "$DRY_RUN" -eq 0 ]]; then
    err ".env not found at ${env_file}. Run First-Time Setup first."
    return 1
  fi

  local current_mode
  current_mode="$(read_env_value "$env_file" "FB_DB_MODE" || true)"
  info "Current FB_DB_MODE: ${current_mode:-communal}"

  local new_mode="${TARGET_DB_MODE:-}"
  local pen_name="futurebridge_pen"
  local sten_name="futurebridge_sten"

  if [[ -z "$new_mode" ]]; then
    echo "Choose FutureBridge Database Architecture:"
    echo "  1) Communal   (single database containing PEN + STEN tables)"
    echo "  2) Individual (dual-DB isolation: futurebridge_pen + futurebridge_sten)"
    local choice
    choice="$(prompt_with_default "Selection (1 or 2)" "1")"
    if [[ "$choice" == "2" ]]; then
      new_mode="individual"
      pen_name="$(prompt_with_default "DB_PEN_NAME" "futurebridge_pen")"
      sten_name="$(prompt_with_default "DB_STEN_NAME" "futurebridge_sten")"
    else
      new_mode="communal"
      pen_name=""
      sten_name=""
    fi
  else
    if [[ "$new_mode" == "communal" ]]; then
      pen_name=""
      sten_name=""
    fi
  fi

  if [[ "$new_mode" != "communal" && "$new_mode" != "individual" ]]; then
    err "Invalid mode '${new_mode}'. Expected 'communal' or 'individual'."
    return 1
  fi

  if [[ "$new_mode" == "individual" ]]; then
    if ! validate_db_identifier "$pen_name" || ! validate_db_identifier "$sten_name"; then
      err "PEN and STEN database names must be alphanumeric/underscore only."
      return 1
    fi
  fi

  backup_env_file
  upsert_env_key "$env_file" "FB_DB_MODE" "$new_mode"
  upsert_env_key "$env_file" "DB_PEN_NAME" "$pen_name"
  upsert_env_key "$env_file" "DB_STEN_NAME" "$sten_name"

  ok "Database architecture updated to '${new_mode}'."
  warn "If /setup was already completed, unlock architecture via reset-admin-cli.js --unlock-architecture before switching modes."
}

# ---------------------------------------------------------------------------
# 3. Stack Management (Start / Stop / Restart / Rebuild + Profiles)
# ---------------------------------------------------------------------------
action_stack_manage() {
  local sub="${1:-}"

  if [[ -z "$sub" ]]; then
    echo ""
    echo "Stack Management:"
    echo "  1) Start stack"
    echo "  2) Stop stack"
    echo "  3) Restart stack"
    echo "  4) Rebuild & start stack (--build)"
    echo "  5) Toggle --profile web (current: $([[ "$PROFILE_WEB" -eq 1 ]] && echo ON || echo OFF))"
    echo "  6) Toggle --profile db-console / Adminer (current: $([[ "$PROFILE_DB_CONSOLE" -eq 1 ]] && echo ON || echo OFF))"
    echo "  0) Back"
    local choice
    choice="$(prompt_with_default "Select action" "1")"
    case "$choice" in
      1) sub="start" ;;
      2) sub="stop" ;;
      3) sub="restart" ;;
      4) sub="rebuild" ;;
      5)
        PROFILE_WEB=$((1 - PROFILE_WEB))
        ok "PHP Web Dashboard profile is now $([[ "$PROFILE_WEB" -eq 1 ]] && echo ENABLED || echo DISABLED)."
        return 0
        ;;
      6)
        PROFILE_DB_CONSOLE=$((1 - PROFILE_DB_CONSOLE))
        if [[ "$PROFILE_DB_CONSOLE" -eq 1 ]]; then
          upsert_env_key "${APP_DIR}/.env" "FB_DB_ADMINER_ENABLED" "true"
          ok "Adminer DB Console profile ENABLED (FB_DB_ADMINER_ENABLED=true)."
        else
          upsert_env_key "${APP_DIR}/.env" "FB_DB_ADMINER_ENABLED" "false"
          ok "Adminer DB Console profile DISABLED (FB_DB_ADMINER_ENABLED=false)."
        fi
        return 0
        ;;
      0) return 0 ;;
      *) err "Unknown choice: ${choice}"; return 1 ;;
    esac
  fi

  local services=()
  while IFS= read -r svc; do
    [[ -n "$svc" ]] && services+=("$svc")
  done < <(compose_services_list)

  if [[ "$PROFILE_DB_CONSOLE" -eq 1 && -f "${APP_DIR}/.env" ]]; then
    upsert_env_key "${APP_DIR}/.env" "FB_DB_ADMINER_ENABLED" "true"
  fi

  case "$sub" in
    start)
      info "Starting FutureBridge services: ${services[*]}..."
      run_compose up -d "${services[@]}"
      ;;
    stop)
      info "Stopping FutureBridge services..."
      run_compose stop "${services[@]}"
      ;;
    restart)
      info "Restarting FutureBridge services: ${services[*]}..."
      run_compose restart "${services[@]}"
      ;;
    rebuild)
      info "Rebuilding and starting FutureBridge services: ${services[*]}..."
      run_compose up -d --build "${services[@]}"
      ;;
    *)
      err "Unknown stack action: ${sub}"
      return 1
      ;;
  esac
  ok "Stack action '${sub}' completed."
}

# ---------------------------------------------------------------------------
# 4. Health & Status Check
# ---------------------------------------------------------------------------
action_health_check() {
  info "Checking container status..."
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] Would run 'docker compose ps' and poll ${HEALTH_URL}."
    return 0
  fi

  if has_docker_compose && [[ -f "${APP_DIR}/compose.yml" ]]; then
    run_compose ps || warn "Could not query docker compose ps."
  else
    warn "Docker Compose not available or compose.yml missing."
  fi

  info "Polling ${HEALTH_URL}..."
  local attempt
  for attempt in 1 2 3 4 5; do
    local body
    if body="$(curl -fsS --max-time 5 "$HEALTH_URL" 2>/dev/null)"; then
      ok "API healthy at ${HEALTH_URL}: ${body}"
      return 0
    fi
    sleep 2
  done

  err "Health check failed for ${HEALTH_URL}."
  return 1
}

# ---------------------------------------------------------------------------
# 5. Backup MariaDB
# ---------------------------------------------------------------------------
action_backup_db() {
  local label="${1:-manual}"
  local backup_dir="${APP_DIR}/backups"
  local stamp
  stamp="$(now_stamp)"
  local env_file="${APP_DIR}/.env"
  local db_mode
  db_mode="$(read_env_value "$env_file" "FB_DB_MODE" || true)"
  local pen_db
  pen_db="$(read_env_value "$env_file" "DB_PEN_NAME" || true)"
  local sten_db
  sten_db="$(read_env_value "$env_file" "DB_STEN_NAME" || true)"
  local backup_file="${backup_dir}/${label}-${stamp}.sql"

  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] Would dump MariaDB (mode=${db_mode:-communal}) to ${backup_file}."
    return 0
  fi

  mkdir -p "$backup_dir"
  info "Backing up MariaDB to ${backup_file}..."

  if [[ "$db_mode" == "individual" && -n "$pen_db" && -n "$sten_db" ]]; then
    docker exec -e FB_PEN_DB="$pen_db" -e FB_STEN_DB="$sten_db" futurebridge-mariadb \
      sh -c 'mariadb-dump -uroot -p"$MARIADB_ROOT_PASSWORD" --databases "$FB_PEN_DB" "$FB_STEN_DB"' > "$backup_file"
  else
    docker exec futurebridge-mariadb \
      sh -c 'mariadb-dump -uroot -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE"' > "$backup_file"
  fi

  chmod 600 "$backup_file"
  local size_h
  size_h="$(du -h "$backup_file" | awk '{print $1}')"
  ok "MariaDB backup saved to ${backup_file} (${size_h})."
}

# ---------------------------------------------------------------------------
# 6. Safe Update FutureBridge API (mirrors vps/fb-update.sh)
# ---------------------------------------------------------------------------
parse_release_json() {
  local json_file="$1"
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$json_file" <<'PY'
import json, re, sys
data = json.load(open(sys.argv[1], encoding="utf-8"))
tag = data.get("tag_name") or "-"
assets = data.get("assets") or []
api = next((a for a in assets if re.search(r"FutureBridge-API-.*\.zip$", a.get("name", ""), re.I)), None)
chk = next((a for a in assets if re.match(r"^(checksums\.txt|SHA256SUMS(\.txt)?)$", a.get("name", ""), re.I)), None)
print(
    tag,
    (api or {}).get("name", "-"),
    (api or {}).get("browser_download_url", "-"),
    (chk or {}).get("name", "-"),
    (chk or {}).get("browser_download_url", "-"),
)
PY
  elif command -v node >/dev/null 2>&1; then
    node -e '
      const fs = require("fs");
      const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const assets = Array.isArray(data.assets) ? data.assets : [];
      const api = assets.find((a) => /FutureBridge-API-.*\.zip$/i.test(a.name || "")) || {};
      const chk = assets.find((a) => /^(checksums\.txt|SHA256SUMS(\.txt)?)$/i.test(a.name || "")) || {};
      console.log([data.tag_name || "-", api.name || "-", api.browser_download_url || "-", chk.name || "-", chk.browser_download_url || "-"].join(" "));
    ' "$json_file"
  else
    err "python3 or node is required to parse GitHub release metadata."
    return 1
  fi
}

action_update_api() {
  local tag="${TARGET_TAG:-}"
  if [[ -z "$tag" && -z "$ACTION" ]]; then
    tag="$(prompt_with_default "Release tag to install (leave blank for latest)" "")"
  fi

  if [[ -n "$tag" ]] && ! validate_release_tag "$tag"; then
    err "Invalid release tag format: ${tag}"
    return 1
  fi

  if [[ "$DRY_RUN" -eq 1 ]]; then
    local target_desc="${tag:-latest}"
    info "[dry-run] Would query GitHub release '${target_desc}' for ${REPO}, validate tag, download FutureBridge-API-*.zip, verify SHA-256 (checksums.txt/SHA256SUMS), back up MariaDB + previous api/, preserve .env and api/api.properties, rebuild containers, poll ${HEALTH_URL}, and auto-rollback on failure."
    return 0
  fi

  for cmd in curl unzip docker; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
      err "Missing required tool for update: ${cmd}"
      return 1
    fi
  done

  local tmp_dir
  tmp_dir="$(make_temp_dir)"
  trap 'rm -rf "$tmp_dir"' RETURN

  local meta_url
  if [[ -n "$tag" ]]; then
    meta_url="https://api.github.com/repos/${REPO}/releases/tags/${tag}"
  else
    meta_url="https://api.github.com/repos/${REPO}/releases/latest"
  fi

  info "Fetching GitHub release metadata from ${meta_url}..."
  local meta_json="${tmp_dir}/release.json"
  local http_code
  http_code="$(curl -sSL -o "$meta_json" -w "%{http_code}" -H "Accept: application/vnd.github+json" "$meta_url")"
  if [[ "$http_code" != "200" ]]; then
    err "Could not fetch release metadata (HTTP ${http_code})."
    return 1
  fi

  local resolved_tag api_name api_url checksum_name checksum_url
  read -r resolved_tag api_name api_url checksum_name checksum_url < <(parse_release_json "$meta_json")

  if [[ -z "$tag" ]]; then
    tag="$resolved_tag"
  fi
  if ! validate_release_tag "$tag"; then
    err "Resolved release tag has invalid format: ${tag}"
    return 1
  fi
  if [[ "$api_url" == "-" ]]; then
    err "Release ${tag} does not include a FutureBridge-API-*.zip asset."
    return 1
  fi

  info "Downloading ${api_name} (${tag})..."
  curl -fsSL "$api_url" -o "${tmp_dir}/${api_name}"

  if [[ "$checksum_url" != "-" ]]; then
    info "Verifying SHA-256 checksum from ${checksum_name}..."
    curl -fsSL "$checksum_url" -o "${tmp_dir}/${checksum_name}"
    local expected actual
    expected="$(grep -E "[[:space:]]${api_name}\$" "${tmp_dir}/${checksum_name}" | awk '{print $1}' | head -n1 || true)"
    if [[ -z "$expected" ]]; then
      err "${checksum_name} was published, but no entry matched ${api_name}. Aborting."
      return 1
    fi
    actual="$(compute_sha256 "${tmp_dir}/${api_name}")"
    if [[ "$actual" != "$expected" ]]; then
      err "SHA-256 mismatch! expected=${expected} actual=${actual}. Aborting."
      return 1
    fi
    ok "SHA-256 verified OK."
  else
    warn "No checksums.txt or SHA256SUMS attached to release ${tag}; proceeding without checksum check."
  fi

  # Back up MariaDB before touching containers
  action_backup_db "pre-update-${tag}"

  local stamp
  stamp="$(now_stamp)"
  local backup_dir="${APP_DIR}/backups"
  local prev_api="${backup_dir}/api-prev-${stamp}"
  local stage_dir="${tmp_dir}/stage"
  mkdir -p "$stage_dir" "$backup_dir"

  unzip -q "${tmp_dir}/${api_name}" -d "$stage_dir"

  info "Backing up previous api/ to ${prev_api}..."
  cp -a "${APP_DIR}/api" "$prev_api"

  if [[ -f "${APP_DIR}/api/api.properties" ]]; then
    cp -a "${APP_DIR}/api/api.properties" "${tmp_dir}/api.properties.keep"
  fi

  rollback_update() {
    err "ROLLBACK: Restoring previous api/ directory from ${prev_api}..."
    rm -rf "${APP_DIR}/api"
    mv "$prev_api" "${APP_DIR}/api"
    run_compose up -d --build futurebridge-api || true
    err "ROLLBACK complete. Inspect logs with: docker logs futurebridge-api --tail 50"
    return 1
  }

  info "Installing new API files (preserving .env and api/api.properties)..."
  if [[ -f "${stage_dir}/package.json" ]]; then
    cp -Rf "${stage_dir}/." "${APP_DIR}/api/"
  else
    local top_dir
    top_dir="$(find "$stage_dir" -mindepth 1 -maxdepth 1 -type d | head -n1)"
    if [[ -z "$top_dir" ]]; then
      rollback_update
      return 1
    fi
    cp -Rf "${top_dir}/." "${APP_DIR}/api/"
  fi

  if [[ -f "${tmp_dir}/api.properties.keep" ]]; then
    cp -a "${tmp_dir}/api.properties.keep" "${APP_DIR}/api/api.properties"
  fi

  info "Rebuilding futurebridge-api container..."
  local rebuild_targets=(futurebridge-api)
  if [[ "$PROFILE_WEB" -eq 1 ]]; then
    rebuild_targets+=(futurebridge-web)
  fi
  if ! run_compose up -d --build "${rebuild_targets[@]}"; then
    rollback_update
    return 1
  fi

  info "Waiting for ${HEALTH_URL} (up to 30s)..."
  local i
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    if curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null 2>&1; then
      ok "SUCCESS: FutureBridge API updated to ${tag} and healthy!"
      rm -rf "$prev_api"
      return 0
    fi
    sleep 2
  done

  err "Health check did not pass within 30 seconds."
  rollback_update
  return 1
}

# ---------------------------------------------------------------------------
# 7. Admin / Maintenance Shortcuts & Logs
# ---------------------------------------------------------------------------
action_logs() {
  local svc="${1:-futurebridge-api}"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] Would stream logs for ${svc} via docker compose logs --tail 100 -f ${svc}"
    return 0
  fi
  run_compose logs --tail 100 -f "$svc"
}

action_admin_shortcuts() {
  echo ""
  echo "Admin & Maintenance Shortcuts:"
  echo "  1) SPI CLI: list pending S-to-A requests (spi-cli.js list)"
  echo "  2) SPI CLI: approve request (spi-cli.js approve <id>)"
  echo "  3) SPI CLI: decline request (spi-cli.js decline <id>)"
  echo "  4) Reset Admin CLI: clear admin credentials (reset-admin-cli.js --clear)"
  echo "  5) Reset Admin CLI: unlock DB architecture (reset-admin-cli.js --unlock-architecture)"
  echo "  6) Panic CLI: show status (panic-cli.js status)"
  echo "  7) Panic CLI: toggle panic or lockdown mode"
  echo "  8) View API container logs"
  echo "  0) Back"

  local choice
  choice="$(prompt_with_default "Select shortcut" "0")"
  case "$choice" in
    1)
      if [[ "$DRY_RUN" -eq 1 ]]; then
        info "[dry-run] Would run: docker exec -it futurebridge-api node api/src/spi-cli.js list"
      else
        docker exec -it futurebridge-api node api/src/spi-cli.js list
      fi
      ;;
    2)
      local req_id
      req_id="$(prompt_with_default "SPI Request ID to approve" "")"
      [[ -z "$req_id" ]] && { err "Request ID is required."; return 1; }
      if [[ "$DRY_RUN" -eq 1 ]]; then
        info "[dry-run] Would run: docker exec -it futurebridge-api node api/src/spi-cli.js approve ${req_id}"
      else
        docker exec -it futurebridge-api node api/src/spi-cli.js approve "$req_id"
      fi
      ;;
    3)
      local req_id
      req_id="$(prompt_with_default "SPI Request ID to decline" "")"
      [[ -z "$req_id" ]] && { err "Request ID is required."; return 1; }
      if [[ "$DRY_RUN" -eq 1 ]]; then
        info "[dry-run] Would run: docker exec -it futurebridge-api node api/src/spi-cli.js decline ${req_id}"
      else
        docker exec -it futurebridge-api node api/src/spi-cli.js decline "$req_id"
      fi
      ;;
    4)
      if prompt_confirm "Clear API admin credentials and active sessions?" "yes"; then
        if [[ "$DRY_RUN" -eq 1 ]]; then
          info "[dry-run] Would run: docker exec -it futurebridge-api node api/src/reset-admin-cli.js --clear"
        else
          docker exec -it futurebridge-api node api/src/reset-admin-cli.js --clear
        fi
      fi
      ;;
    5)
      if prompt_confirm "Clear admin credentials AND unlock DB architecture?" "yes"; then
        if [[ "$DRY_RUN" -eq 1 ]]; then
          info "[dry-run] Would run: docker exec -it futurebridge-api node api/src/reset-admin-cli.js --unlock-architecture"
        else
          docker exec -it futurebridge-api node api/src/reset-admin-cli.js --unlock-architecture
        fi
      fi
      ;;
    6)
      if [[ "$DRY_RUN" -eq 1 ]]; then
        info "[dry-run] Would run: docker exec -it futurebridge-api node api/src/panic-cli.js status"
      else
        docker exec -it futurebridge-api node api/src/panic-cli.js status
      fi
      ;;
    7)
      local p_mode p_state
      p_mode="$(prompt_with_default "Mode (panic or lockdown)" "panic")"
      p_state="$(prompt_with_default "State (on or off)" "off")"
      if [[ "$p_mode" != "panic" && "$p_mode" != "lockdown" ]] || [[ "$p_state" != "on" && "$p_state" != "off" ]]; then
        err "Invalid panic-cli arguments. Expected (panic|lockdown) (on|off)."
        return 1
      fi
      if [[ "$DRY_RUN" -eq 1 ]]; then
        info "[dry-run] Would run: docker exec -it futurebridge-api node api/src/panic-cli.js ${p_mode} ${p_state}"
      else
        docker exec -it futurebridge-api node api/src/panic-cli.js "$p_mode" "$p_state"
      fi
      ;;
    8)
      action_logs "futurebridge-api"
      ;;
    0) return 0 ;;
    *) err "Unknown option: ${choice}"; return 1 ;;
  esac
}

# ---------------------------------------------------------------------------
# Interactive Main Menu
# ---------------------------------------------------------------------------
show_menu() {
  while true; do
    echo ""
    printf "%b======================================================%b\n" "${C_BOLD}" "${C_RESET}"
    printf "%b  FutureBridge Setup & Operations Wizard (v%s)%b\n" "${C_BOLD}" "${SCRIPT_VERSION}" "${C_RESET}"
    printf "%b======================================================%b\n" "${C_BOLD}" "${C_RESET}"
    echo "  Project Dir: ${APP_DIR}"
    echo "  Profiles:    web=$([[ "$PROFILE_WEB" -eq 1 ]] && echo ON || echo OFF), db-console=$([[ "$PROFILE_DB_CONSOLE" -eq 1 ]] && echo ON || echo OFF)"
    [[ "$DRY_RUN" -eq 1 ]] && echo "  Mode:        DRY-RUN (no changes will be applied)"
    echo ""
    echo "  1) Full First-Time Setup / Install"
    echo "  2) Database Architecture Configuration (Communal / Individual)"
    echo "  3) Stack Management (Start / Stop / Restart / Rebuild / Profiles)"
    echo "  4) Health & Status Check"
    echo "  5) Backup MariaDB"
    echo "  6) Update FutureBridge API (GitHub Release)"
    echo "  7) Admin & Maintenance Shortcuts (SPI / Reset Admin / Panic / Logs)"
    echo "  8) Check Prerequisites"
    echo "  0) Exit"
    echo ""

    local selection
    selection="$(prompt_with_default "Choose an option" "0")"
    case "$selection" in
      1) action_setup || true ;;
      2) action_db_architecture || true ;;
      3) action_stack_manage || true ;;
      4) action_health_check || true ;;
      5) action_backup_db "manual" || true ;;
      6) action_update_api || true ;;
      7) action_admin_shortcuts || true ;;
      8) check_prerequisites 0 || true ;;
      0|q|Q|exit)
        info "Goodbye."
        return 0
        ;;
      *)
        warn "Invalid selection: ${selection}"
        ;;
    esac
  done
}

# ---------------------------------------------------------------------------
# CLI Argument Parsing
# ---------------------------------------------------------------------------
parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      -h|--help)
        usage
        exit 0
        ;;
      -V|--version)
        printf 'FutureBridge setup.sh v%s\n' "${SCRIPT_VERSION}"
        exit 0
        ;;
      --check)
        CHECK_ONLY=1
        shift
        ;;
      --dry-run)
        DRY_RUN=1
        shift
        ;;
      --force)
        FORCE_OVERWRITE=1
        shift
        ;;
      --web)
        PROFILE_WEB=1
        shift
        ;;
      --db-console)
        PROFILE_DB_CONSOLE=1
        shift
        ;;
      --action)
        if [[ $# -lt 2 ]]; then
          err "--action requires a value."
          exit 1
        fi
        ACTION="$2"
        shift 2
        ;;
      --mode)
        if [[ $# -lt 2 ]]; then
          err "--mode requires a value (communal or individual)."
          exit 1
        fi
        TARGET_DB_MODE="$2"
        shift 2
        ;;
      --tag)
        if [[ $# -lt 2 ]]; then
          err "--tag requires a release tag value."
          exit 1
        fi
        TARGET_TAG="$2"
        shift 2
        ;;
      --app-dir)
        if [[ $# -lt 2 ]]; then
          err "--app-dir requires a directory path."
          exit 1
        fi
        APP_DIR="$2"
        shift 2
        ;;
      *)
        err "Unknown option: $1 (use --help for usage)"
        exit 1
        ;;
    esac
  done
}

main() {
  parse_args "$@"

  if [[ "$CHECK_ONLY" -eq 1 ]]; then
    check_prerequisites 0
    exit 0
  fi

  if [[ -n "$ACTION" ]]; then
    case "$ACTION" in
      setup)   action_setup ;;
      db-mode) action_db_architecture ;;
      start|stop|restart|rebuild) action_stack_manage "$ACTION" ;;
      health)  action_health_check ;;
      backup)  action_backup_db "manual" ;;
      update)  action_update_api ;;
      logs)    action_logs "futurebridge-api" ;;
      *)
        err "Unsupported --action '${ACTION}'. Use --help for valid actions."
        exit 1
        ;;
    esac
    exit 0
  fi

  show_menu
}

main "$@"
