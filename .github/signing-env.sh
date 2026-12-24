# Sourced by the release and Windows workflows just before electron-builder:
#
#   source .github/signing-env.sh <mac|win|linux> <config.json>
#
# Turns the signing secrets the job was given (all empty until they're set up, see docs/code-signing.md) into
# what electron-builder reads, and writes its config to <config.json> with signing on or off
# (tools/signing-config.mjs). Then build with: npx electron-builder --config <config.json> ...
signing_platform="$1"
signing_config="$2"

# a secret that doesn't exist arrives as an empty variable; electron-builder reads some empty ones as set
for v in CSC_LINK CSC_KEY_PASSWORD APPLE_API_KEY_P8 APPLE_API_KEY_ID APPLE_API_ISSUER AZURE_TENANT_ID AZURE_CLIENT_ID AZURE_CLIENT_SECRET AZURE_SIGNING_ENDPOINT AZURE_SIGNING_ACCOUNT AZURE_SIGNING_PROFILE AZURE_SIGNING_PUBLISHER; do
  [ -n "${!v:-}" ] || unset "$v"
done

# notarization reads the App Store Connect key (the .p8 file's text in the secret) from a file
if [ -n "${APPLE_API_KEY_P8:-}" ]; then
  export APPLE_API_KEY="${RUNNER_TEMP:-/tmp}/uriel-notarize.p8"
  printf '%s\n' "$APPLE_API_KEY_P8" > "$APPLE_API_KEY"
  unset APPLE_API_KEY_P8
fi

# electron-builder takes the certificate out of CSC_LINK only when it may look for one; without a certificate it
# must not go looking in the runner's keychain
if [ -n "${CSC_LINK:-}" ]; then export CSC_IDENTITY_AUTO_DISCOVERY=true; else export CSC_IDENTITY_AUTO_DISCOVERY=false; fi

node tools/signing-config.mjs "$signing_platform" "$signing_config"
