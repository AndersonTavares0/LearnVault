# Desktop installation and updates

LearnVault desktop runs locally and can study local course folders offline. Download desktop
packages only from the project's [GitHub Releases](https://github.com/AndersonTavares0/LearnVault/releases).
The installers do not copy or change course files.

## Install and start

### Windows

1. Download `learnvault-windows-vX.Y.Z.exe` from the release you want.
2. Verify the download as described in [Check the Windows download](#check-the-windows-download).
3. Run the installer. It installs for your Windows user under `%LOCALAPPDATA%\LearnVault`; administrator
   access is not needed. If WebView2 is missing, setup downloads its runtime.
4. Start LearnVault and choose the folder that contains your courses when the folder picker opens.
   LearnVault reads that folder in place. Your catalog, notes, cards and progress are stored separately
   in the app's data directory.

### Linux desktop

Download `learnvault-linux-desktop-amd64.flatpak` for x86-64 or
`learnvault-linux-desktop-arm64.flatpak` for ARM64 from GitHub Releases. Install it for your user:

```sh
flatpak install --user ./learnvault-linux-desktop-amd64.flatpak
```

Start LearnVault from your application menu and choose your course folder in the file picker. The
Flatpak uses the desktop file chooser portal and does not have broad access to your home folder.
Its GNOME runtime is downloaded by Flatpak. See the [Flatpak notes](flatpak.md) for sandbox details.

## Check the Windows download

Because the NSIS `.exe` is not Authenticode-signed, Windows may identify its publisher as unknown
and SmartScreen may show **Windows protected your PC**. SmartScreen warnings can also appear for
signed applications with little download reputation; signing does not guarantee that a warning
disappears. Do not proceed if the file came from somewhere other than this project's GitHub release,
or if any verification below fails. On a managed Windows device, policy may prevent running an
unsigned installer.

Download these three files from the **same release**: the installer, `SHA256SUMS`, and
`SHA256SUMS.sigstore.json`. Install the current [Cosign](https://docs.sigstore.dev/cosign/system_config/installation/)
and [GitHub CLI](https://cli.github.com/) tools. In PowerShell, verify the checksum manifest's
Sigstore signature and the installer provenance:

```powershell
cosign verify-blob .\SHA256SUMS `
  --bundle .\SHA256SUMS.sigstore.json `
  --certificate-oidc-issuer https://token.actions.githubusercontent.com `
  --certificate-identity-regexp '^https://github[.]com/AndersonTavares0/LearnVault/[.]github/workflows/release[.]yml@refs/(tags/v[0-9]+[.][0-9]+[.][0-9]+|heads/main)$'

$file = 'learnvault-windows-v1.0.0.exe' # replace with the exact downloaded filename
gh attestation verify ".\$file" `
  -R AndersonTavares0/LearnVault `
  --signer-workflow AndersonTavares0/LearnVault/.github/workflows/release.yml

$expected = (Get-Content .\SHA256SUMS |
  Where-Object { $_ -match "  $([regex]::Escape($file))$" } |
  ForEach-Object { ($_ -split '\s+')[0] })
$actual = (Get-FileHash ".\$file" -Algorithm SHA256).Hash.ToLowerInvariant()
if (-not $expected -or $actual -ne $expected) { throw 'Checksum mismatch; do not run this installer.' }
```

Replace the example filename with the exact asset name, including its release version. All three
commands must succeed. The signed manifest authenticates the expected hashes; the hash check
confirms the downloaded installer matches it; the attestation links the installer to the release
workflow. A checksum by itself only detects changes relative to the manifest you have. These checks
verify origin and integrity, not that software is free of vulnerabilities.

## Windows signing options checked

As of December 30, 2026, the release workflow creates the Windows NSIS installer without an
Authenticode signing step. It separately signs the Tauri updater bundle and publishes a Sigstore
signature for `SHA256SUMS` plus GitHub artifact attestations. Those protect the updater payload,
checksum manifest and build provenance; they do not make the standalone `.exe` Authenticode-signed.

- [SignPath Foundation](https://signpath.org/) offers code signing at no charge to accepted open
  source projects. Its [eligibility terms](https://signpath.org/terms) require a maintained,
  released open source project, defined author/reviewer/approver roles, multi-factor authentication,
  manual approval for each signing request, and a code-signing policy on the project home/download
  page. The project also needs a verifiable reputation, and Windows would show SignPath Foundation as
  the publisher. LearnVault has not integrated or been accepted into this program; adoption would require a
  separate application and project signing-policy changes.
- [Certum's Open Source Code Signing certificate](https://shop.certum.eu/open-source-code-signing-code.html?___store=certum_en)
  is listed at €25 on its current shop page and requires a compatible cryptographic card and reader.
  It is not a free option.
- Microsoft's [Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/faq)
  does not support free, trial or sponsored Azure subscriptions. Microsoft says the
  [Microsoft Store developer account](https://learn.microsoft.com/en-us/windows/apps/publish/prepare-developer-account)
  registration is free, and Store apps are re-signed by Microsoft, but LearnVault is not currently
  distributed through the Store; that would be a separate distribution change.

Microsoft's [SmartScreen guidance](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)
says unsigned downloads can warn, and valid signatures do not guarantee that reputation warnings
will stop. A self-signed certificate behaves like an unsigned file for SmartScreen.

## Updates and rollback

On Windows, the desktop checks for updates when it starts and at most once per day. Use **Download
update** in the update banner or Settings → Updates, then choose **Restart to update** when ready.
The app does not restart on its own. The update bundle is signed and checked before application.
You can also install a newer release's `.exe` over the existing per-user install. Both paths keep
the desktop data and selected library.

The Linux Flatpak does not use the desktop updater. Download the new bundle from its release and
install it for your user with `flatpak install --user --or-update ./learnvault-linux-desktop-<arch>.flatpak`.
See the [Flatpak command reference](https://docs.flatpak.org/en/latest/flatpak-command-reference.html)
for these install options.

Before updating, keep a separate copy of the desktop data directory if the study database is
important to you. LearnVault makes a best-effort copy next to the database before a schema migration
and retains the three newest copies. A backup failure is reported to stderr and does not stop the
app, so it is not a substitute for your own copy. On Windows, the database is
`%APPDATA%\app.learnvault.desktop\learnvault.sqlite`; on Flatpak it is under
`~/.var/app/app.learnvault.desktop/data/learnvault.sqlite`.

To roll back after a database migration:

1. Quit LearnVault. Copy the entire app data directory somewhere safe, including the current database
   and any `-wal` sidecar. This preserves progress made since the upgrade.
2. Install the earlier Windows installer from GitHub Releases. For Flatpak, use the earlier bundle
   with `flatpak install --user --reinstall ./learnvault-linux-desktop-<arch>.flatpak`; omit
   `--delete-data` so Flatpak keeps the app data directory.
3. In the same app data directory, rename `learnvault.sqlite`, and `learnvault.sqlite-wal` and
   `learnvault.sqlite-shm` if they exist. An old `-wal` left beside a restored database can damage it.
   Then copy the newest `learnvault.sqlite.backup-<schema>-<time>` made by the upgrade to
   `learnvault.sqlite`, and its `-wal` copy, if there is one, to `learnvault.sqlite-wal`.
4. Start the earlier version. The restored database loses changes made after that backup. If no
   pre-migration backup exists, keep the copied current data and contact the project before trying
   further database changes.

## What was not tested

- Screen readers (NVDA, Orca, VoiceOver, TalkBack) were not used with LearnVault. Automated checks
  cover labels, contrast and keyboard focus only.
- Physical phones and tablets were not used. Narrow layouts are checked in a desktop browser at phone
  sizes.
- The installers are tested automatically on Windows x86-64 and Linux x86-64: a clean install and an
  upgrade that keeps the data. The ARM64 Flatpak is built but not started by those tests.

The [accessibility checklist](../design/accessibility.md) lists the manual checks still to do.
