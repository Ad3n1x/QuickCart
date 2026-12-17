# Backup and restore

A backup you have never restored is a hypothesis, not a backup. This document
covers what is automated, what an operator must do, and how to prove a restore
actually works.

## What is automated

`.github/workflows/backup.yml` runs every Monday at 02:17 UTC (and on demand):

1. Fails immediately if the `MONGODB_BACKUP_URI` repository secret is missing, so a
   silent no-op is impossible.
2. Takes a logical dump with `mongodump --gzip --archive`.
3. **Parses the archive with `mongorestore --dryRun` before uploading.** A
   truncated or corrupt dump fails the job instead of sitting in storage.
4. Encrypts the archive with AES-256 when `BACKUP_PASSPHRASE` is set, then
   records a SHA-256 checksum.
5. Uploads the archive and checksum as an artifact retained for 90 days.

If `BACKUP_PASSPHRASE` is not set the job still succeeds but prints a warning:
the artifact then contains unencrypted customer records and is readable by
anyone with repository admin access. Set the secret.

## Required and optional secrets

| Secret | Required | Purpose |
| --- | --- | --- |
| `MONGODB_BACKUP_URI` | yes | Connection string for a dedicated Atlas backup user with only `read` on `quickcart` |
| `BACKUP_PASSPHRASE` | strongly recommended | Encrypts the artifact at rest |

Store these under **Settings → Secrets and variables → Actions**. The backup identity must have only the built-in `read` role on the `quickcart` database and must be separate from the runtime application identity. For the restore drill, create a temporary user with `readWrite` only on `quickcart_restore_test`, place its URI in your local `MONGODB_RESTORE_URI` environment variable, and revoke that temporary user after the drill. Do not use an Atlas project-owner or database-administrator credential.

## Restore drill — run this once now, then quarterly

Never drill against the live database name. Restore into a scratch database and
delete it afterwards.

```bash
# 1. Get the newest artifact
gh run list --workflow=backup.yml --limit 1
gh run download <run-id> -n quickcart-db-backup-<stamp> -D ./restore

# 2. Decrypt if the artifact was encrypted
openssl enc -d -aes-256-cbc -pbkdf2 -in ./restore/quickcart-*.gz.enc \
  -out ./restore/backup.gz -pass env:BACKUP_PASSPHRASE

# 3. Confirm integrity before trusting it
sha256sum -c ./restore/*.sha256   # or compare manually

# 4. Restore into a scratch database, never the live one
mongorestore --uri="$MONGODB_RESTORE_URI" --archive=./restore/backup.gz --gzip \
  --nsFrom='quickcart.*' --nsTo='quickcart_restore_test.*'

# 5. Prove the data is really there
mongosh "$MONGODB_RESTORE_URI" --eval '
  const d = db.getSiblingDB("quickcart_restore_test");
  ["stores","orders","users","customer_users","payment_events","order_refunds"]
    .forEach(c => print(c.padEnd(18), d.getCollection(c).countDocuments()));
  d.dropDatabase(); print("scratch database dropped");
'
```

The drill passes when the counts are non-zero and plausible relative to the live
database. An empty restore means you have just discovered a broken backup at the
cheapest possible moment — treat it as an incident and fix it before taking more
money.

## Recovery targets to agree on

Decide these before an incident, not during one:

- **RPO (how much data may be lost):** with weekly dumps, up to seven days. If
  that is unacceptable, move to a MongoDB tier with continuous backups and
  point-in-time recovery, and reduce the dump interval.
- **RTO (how long recovery may take):** time to download, decrypt, restore and
  verify. Measure it once during the drill and write the number down.

## Restoring for real

1. Announce to affected users only after the restore is verified.
2. Take a dump of the *current* database first, even if it is damaged — it may
   contain orders placed after the backup.
3. Restore into a new database, verify, then point the application at it by
   changing `MONGODB_URI` in Render. Do not restore over the live database.
4. Reconcile payments against the provider after any lossy restore: provider
   records are the financial source of truth.
5. Write a short post-incident note: what was lost, what was restored, and which
   RPO assumption turned out to be wrong.
