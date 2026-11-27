# N16 private submission boundary

This service is an internal dependency of the `n16-video` task plugin, not a public API. Run one Linux process per persistent state directory, without published ports, as a non-root user. Keep the state directory mode 0700 and its files mode 0600. The process and offline recovery command take the same kernel advisory lock; overlapping writers are rejected.

For a reproducible private image, build this module with `GOWORK=off CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -o n16-safe-upstream .`, then use `docker build -f Dockerfile.runtime --build-arg RUNTIME_IMAGE=<verified-fixed-gateway-image> -t <versioned-private-image> .`. The runtime must include trusted CA roots and wget. Use UID/GID 65532 for its writable state directory and a read-only config mount; pin the resulting image ID in the deployment. Never expose port 8080 on the host.

Mount the executable, `/app/config.json` with the administrator-managed HTTPS API prefix, and durable `/app/state`. The channel credential is supplied only by the gateway on the private network. Do not copy another supplier's credential, log headers or publish this service's address. Requests staged at rest are encrypted with account-bound AES-GCM; prompts, signed media URLs and bearer keys are not stored as plaintext.

POST validates and saves a staged receipt, returns the gateway's public task ID, and makes no supplier request. Only a later GET from the host's persisted-task poller commits preparation and creation. All media must become ACTIVE first. Before paid creation the receipt is fsynced in `submitting`; an ambiguous reply or restart in that phase never automatically creates a second task. Use one persistent volume; losing it requires operator investigation, never silent recreation of a paid job.

The plugin requires the host capability `task-billing-hold@1`. Do not enable it on an older gateway. Its private reservation stays held until a definite result with measured usage, a confirmed generation failure, or administrator reconciliation. Hold is not a final charge. Monitor private task state for `reconciliation_required`/`billing_usage_pending`, inspect failed query warnings, and investigate long-held tasks. Do not delete the channel or uninstall the plugin while tasks need polling/recovery. The public task shows only public status/model/ID and authenticated gateway content URLs.

For an uncertain paid creation, first stop this boundary process. Independently confirm the supplier's accepted task ID or that no paid task exists. Back up the restricted receipt, read its digest locally, then invoke exactly one outcome:

```
n16-safe-upstream --reconcile-receipt /app/state/<receipt>.json --expected-digest <digest> --confirmed-task <confirmed-task-id>
n16-safe-upstream --reconcile-receipt /app/state/<receipt>.json --expected-digest <digest> --confirmed-not-created
```

The command refuses mismatched digests, already resolved receipts and concurrent service ownership. It accepts no supplier URL, diagnostic body or guessed usage. Restart the boundary and let the original host task poll: an accepted ID resumes normal query/usage settlement; a confirmed absence follows ordinary failure/refund. Never mark “not created” merely because a request timed out. Preserve receipt backups and the host's reservation until the result is confirmed.

The encrypted staging payload is removed after preparation failure or paid submit resolution. Receipts and fences are not automatically expired: deleting an unresolved fence can recreate a paid job. Establish retention only after all linked host tasks are terminal and their accounting is reconciled. No receipt-cleanup job is installed by this change.
