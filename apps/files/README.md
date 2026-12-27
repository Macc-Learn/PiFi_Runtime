# Files

Browse, send, receive and manage files on your Pi from the PiFi shell. Every
operation reports how it went: live progress while it runs, then a sentence in the
status bar and in the Activity list (which survives restarts).

## Install

From a checkout of this repo, on the Pi, as the user PiFi runs as:

```bash
npm ci && npm run build
PIFI_HOME=/var/lib/pifi npm run files:install
pifi reload && pifi start files
```

Run `files:install` again to update; your settings and files are kept.
The page is served from `frontend` in `pifi.json`: publish it with the Pages
workflow, or build it with `node apps/files/frontend/build.mjs <outDir>` and host it.

## Settings

In `env` of the **installed** `pifi.json`. Restart the app after changing them.

| Setting | Default | Meaning |
|---|---|---|
| `FILES_ROOTS` | `Storage=@data;Disk=/:ro` | What the app can see: `Name=/path`, separated by `;`. `:ro` makes one read-only. `@data` is the app's private folder, `app-data/files/storage`. |
| `FILES_TRASH_DAYS` | `30` | Deleted items are removed for good after this many days; `0` keeps them. |

By default the whole disk is visible but **read-only**, and only `Storage` can be
changed. Remove `Disk=/:ro` to hide it. To add a USB disk:

```json
"FILES_ROOTS": "Storage=@data;USB=/mnt/usb"
```

The user PiFi runs as needs write permission there, and under systemd the path must
be in `ReadWritePaths=` ([docs](../../docs/deploy-pi-systemd.md)). With
`ProtectHome=yes`, `/home` looks empty.

## Commands

Open **Commands** in the status bar. Paths can be relative; quote names with spaces.

`ls` `cd` `pwd` `tree` `find` `stat` `cat` `mkdir` `touch` `write` `cp` `mv` `rm`
`get` `put` `trash` `restore` `df` `du` `free` `jobs` `cancel` `clear` `help`

`rm` moves to the trash; `rm -f` deletes for good. `cp` and `mv` never overwrite.

The same operations work from a terminal on the Pi:

```bash
pifi send files '{"op":"list","payload":{"path":"/Storage"}}'
pifi send files '{"op":"mkdir","payload":{"path":"/Storage/Photos"}}'
```

## What it protects

- Nothing leaves its storage location, not with `..` and not through a symbolic link.
- PiFi's own folder (identity key, admin token, paired phones), `/proc`, `/sys`,
  `/dev`, `/run` and any `.ssh` or `.gnupg` folder can't be opened or changed.
- An upload gets its real name only once every byte is on disk. An interrupted one
  leaves nothing behind.
- Uploads and copies keep both files when a name is taken. Saving a text file is
  refused if someone else changed it meanwhile.

**Every paired phone can read everything the PiFi user can read** in the configured
locations: PiFi has no per-phone permissions yet.

## Limits

- Folders are sent as a ZIP: at most 4 GB and 65,000 files at once.
- A download is collected in the browser before it is saved, so very large files
  depend on the phone's memory.
- A move to the trash can't cross disks; delete permanently instead.
