# Code signing for Windows and macOS

Uriel's desktop builds are unsigned today, so Windows SmartScreen warns on every download ("More info → Run
anyway") and macOS refuses to open the app until it is cleared by hand. The release and Windows workflows are
ready to sign: they sign as soon as the secrets below exist, and build unsigned exactly as before until then.

This is separate from Uriel's own update signatures (`npm run sign`, `tools/update-signing.mjs`). Those prove an
in-app update came from the maintainer; code signing is what Windows and macOS check when someone opens the
app. Both stay: CI code-signs the files while building, before uploading them, and `npm run sign` afterwards
signs the checksums of those code-signed files, as it does now.

## What it costs (checked December 2026)

| Option | Platform | Yearly cost | What it needs |
|---|---|---|---|
| [Apple Developer Program](https://developer.apple.com/programs/) | macOS | $99 | Apple Account with two-factor sign-in, legal name; enrolling as an individual needs no company. Gives the Developer ID certificate and notarization. |
| [Azure Artifact Signing](https://learn.microsoft.com/azure/artifact-signing/quickstart) (was Trusted Signing), Basic | Windows | $9.99 a month, about $120 | Paid Azure subscription. An individual must be in the United States or Canada, with an Individual billing account whose legal name and address match a government ID, and a Verified ID with Face Check in Microsoft Authenticator. The certificate shows that legal name. No hardware token. |
| [SignPath Foundation](https://signpath.org/terms) | Windows | free | Open source projects only, accepted case by case. Needs a "Code signing policy" page on the site, named roles, manual approval of every release in SignPath, and builds from SignPath's own GitHub integration (a different workflow from this one). |
| [Certum Open Source](https://shop.certum.eu/open-source-code-signing-on-simplysign.html) | Windows | about €49 | Individual open source developers. The key lives in Certum's cloud and each signing needs a code from its phone app, so it doesn't fit unattended CI. |
| OV or EV certificate (SSL.com, Sectigo, DigiCert…) | Windows | from about $129, plus a hardware token or paid cloud signing | Since 2023 the key must sit on a hardware token or a cloud signing service. EV no longer skips SmartScreen. |

Signed Windows builds still start with no SmartScreen reputation: the warning fades as people download them,
whichever option signs them. Keeping the same signer from release to release helps it build up.

The workflows here support Apple's program for macOS and Azure Artifact Signing for Windows.

## macOS: Apple Developer Program

1. Enroll as an individual at developer.apple.com and pay the yearly fee.
2. On a Mac, create a **Developer ID Application** certificate (Xcode → Settings → Accounts → Manage
   Certificates, or the Certificates page of the developer account), then export it from Keychain Access as a
   `.p12` file with a password.
3. In App Store Connect → Users and Access → Integrations, create an **App Store Connect API key** (the
   Developer role is enough) and download its `.p8` file. Note its Key ID and the Issuer ID.
4. Add these as repository secrets (Settings → Secrets and variables → Actions → Secrets):

| Secret | Value |
|---|---|
| `MAC_CERTIFICATE_P12` | the `.p12` file in base64: `base64 -i cert.p12 \| pbcopy` |
| `MAC_CERTIFICATE_PASSWORD` | the `.p12` file's password |
| `APPLE_API_KEY_P8` | the whole text of the `.p8` file |
| `APPLE_API_KEY_ID` | the API key's Key ID |
| `APPLE_API_ISSUER` | the Issuer ID |

With the certificate alone the app is signed but not notarized, and macOS still stops it after download, so
set all five. The signed app runs with the hardened runtime and the entitlements in
`tools/entitlements.mac.plist`, which Electron needs. The in-app updater keeps working: it swaps in the new
app the same way.

## Windows: Azure Artifact Signing

1. Create a pay-as-you-go Azure subscription (free and trial ones aren't accepted). For an individual, the
   billing account's type must be Individual, with your legal name and address exactly as on your ID.
2. Create an **Artifact Signing account** (Basic) and note its region's endpoint, for example
   `https://eus.codesigning.azure.net/` for East US.
3. Start an **individual identity validation** in it and finish it in Microsoft Authenticator.
4. Once it shows Completed, create a **Public Trust certificate profile**. Its subject name is the publisher name.
5. In Microsoft Entra ID, register an app, give it a client secret, and assign it the **Artifact Signing
   Certificate Profile Signer** role on the certificate profile.
6. Add these to the repository (Settings → Secrets and variables → Actions):

| Name | Kind | Value |
|---|---|---|
| `AZURE_TENANT_ID` | secret | the Entra tenant (directory) ID |
| `AZURE_CLIENT_ID` | secret | the app registration's Application (client) ID |
| `AZURE_CLIENT_SECRET` | secret | the client secret's value |
| `AZURE_SIGNING_ENDPOINT` | variable | the account's endpoint |
| `AZURE_SIGNING_ACCOUNT` | variable | the Artifact Signing account's name |
| `AZURE_SIGNING_PROFILE` | variable | the certificate profile's name |
| `AZURE_SIGNING_PUBLISHER` | variable | the certificate's subject name, exactly (for an individual, the legal name) |

Both the installer from releases and the portable `Uriel.exe` from main's Windows build are then signed.

## How the workflows decide

`.github/signing-env.sh` runs just before electron-builder in `release.yml` and `windows.yml`. It hands each job
only its own platform's secrets, then `tools/signing-config.mjs` writes electron-builder's config with signing
on or off:

- **none of a platform's secrets set:** unsigned, as before;
- **all of them set:** signed (and notarized on macOS);
- **only some set:** the build stops and names what's missing, so a typo can't quietly ship an unsigned build.

The job summary of each build says which it did. To check a signed build: on Windows, the file's Properties →
Digital Signatures; on macOS, `spctl -a -vv /Applications/Uriel.app` should say "Notarized Developer ID".
