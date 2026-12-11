# The database follows the server

Owner request, 2026-12-11: before launch, the server and the database are switched off when nobody tests, to save money. The
database should follow the server by itself.

```
 server switched on  (pending / running)   ──► the database is started  (about 5-10 minutes until the apps work)
 server switched off (stopped 10+ minutes) ──► the database is paused (a quick restart or resize doesn't cycle it)
 RDS wakes a database paused for 7 days    ──► paused again, if the server is off
 a server reboot                           ──► nothing (EC2 sends no state change for a reboot)
```

A small Lambda function (`lambda_function.py`) does it. Three EventBridge rules on the default bus call it: the server's
state changes, every event of the database itself, and a safety run every 5 minutes (AWS delivers both kinds of event on a
best-effort basis). It reads the live state every time and never waits: a busy database (starting, stopping, backing-up...)
is left alone, and its next event or the next 5-minute run finishes the job. Running it twice, late or out of order is
harmless. When only a person can help (the server is gone or terminated, the fixed address is on another server, the
database is failed or full) it leaves the database alone and fails, so the alarm `sf-dbfollow-errors` fires; the alarm
`sf-dbfollow-not-running` fires if it hasn't run for an hour (rules disabled and forgotten). It is outside the server on purpose: a script on the server can't run when the server is force-stopped or
crashes, would pause the database on every reboot, and can't react while the server is off.

Cost: about $0 (about 9,000 Lambda runs a month, inside the always-free 1M requests; AWS-service and scheduled events are
free; the 2 alarms are within or near CloudWatch's 10 free alarms).

**After the launch, when real clients use the system, the server runs all the time, so this changes nothing. Delete the
rules then if you like.**

## Names

| Thing | Name |
|---|---|
| Function | `smartfleet-db-follows-server` (python3.13, arm64, 128 MB, 30 s; settings `SF_INSTANCE_ID`, `SF_DB_ID`, `SF_EIP_ALLOCATION_ID`, `SF_GRACE_MINUTES`=10) |
| Its role | `smartfleet-db-follows-server-role`: its own log stream, `ec2:DescribeInstances` and `ec2:DescribeAddresses` (read only), and `rds:DescribeDBInstances`, `rds:StartDBInstance`, `rds:StopDBInstance` on the one database ARN only. No KMS permission is needed |
| Log group | `/aws/lambda/smartfleet-db-follows-server`, 30 days |
| Rules | `smartfleet-dbfollow-server` (EC2 state change of the one instance), `smartfleet-dbfollow-db` (RDS DB Instance Event whose `resources` hold the database ARN), `smartfleet-dbfollow-every-5-min` (`rate(5 minutes)`) |
| Alarms | `sf-dbfollow-errors` (Errors ≥ 1 in 5 minutes) and `sf-dbfollow-not-running` (no run for an hour), both to the `smartfleet-alerts` topic |

## Keep the database running while the server is off

For a restore or an inspection: `aws events disable-rule --name <rule>` for the three rules, start the database, and enable
them again afterwards (the next 5-minute run then pauses the database if the server is still off). The alarm
`sf-dbfollow-not-running` reminds you after an hour.

## A new server (x86 fallback, rebuild)

Disable the three rules first. After the fixed address has moved to the new server, set `SF_INSTANCE_ID` on the function
and the instance id in the rule `smartfleet-dbfollow-server`, then enable the rules. Until then the function refuses to act
(the fixed address is on another server) and the alarm fires.

## What the server does about it

- The weekly off-site dump (`offsite-dump.sh`) waits up to an hour for the database after a boot.
- The API exits when its boot fails (`apps/api/src/main.ts`), so Docker restarts it until the database answers.
- A live deploy right after switching the server on fails at its snapshot step until the database is available: wait for
  "available" first.
- RDS takes backups (20:00-20:30 UTC) and does maintenance (Sun 21:00-21:30 UTC) only while the database runs, so only while
  the server is on. Fine while the server runs day and night; if it is ever off nightly, move those windows.

## Tests

`python -m unittest -v` in this folder (no AWS, no boto3 needed).
