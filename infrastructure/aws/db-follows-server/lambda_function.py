"""The database follows the server (owner request, 2026-12-11).

    server pending or running                  -> the database should run
    server stopped for at least GRACE minutes  -> the database should be paused (RDS "stopped")

EventBridge calls this function on:
  1. the server's state changes (EC2 "pending", "running", "stopping", "stopped"; a reboot sends none),
  2. every event of the database itself, including RDS starting a database that has been stopped for
     7 days (RDS-EVENT-0154) and the end of each start (0088) or stop (0087),
  3. every 5 minutes, as a safety net: AWS delivers both kinds of event on a best-effort basis.

It reads the live state every time and never waits. A busy database (starting, stopping, backing-up,
modifying...) is left alone; its next event or the next 5-minute run finishes the job. Running it twice,
late, or out of order is harmless.

The grace period (SF_GRACE_MINUTES, default 10): a server that was only stopped for a moment (a resize, a
quick restart) doesn't cycle the database, which takes 5-15 minutes to come back. The stop time is read from
EC2's StateTransitionReason, "User initiated (2026-12-11 00:51:19 GMT)"; if that can't be read, the database
is paused at once.

It reads one server and starts or stops one database, both named in the function's settings
(SF_INSTANCE_ID, SF_DB_ID). It never touches anything else. It raises (so the Errors alarm fires) and leaves
the database alone when something needs a person: the server is gone or terminated, the fixed address
(SF_EIP_ALLOCATION_ID) is on another server (a replaced server: update SF_INSTANCE_ID and the rule), or the
database is in a state that won't fix itself (failed, storage-full, incompatible-...).

To keep the database running while the server is off (a restore, an inspection), disable the three
EventBridge rules named smartfleet-dbfollow-* first (README.md in this folder).
"""
import datetime
import json
import logging
import os
import re

log = logging.getLogger()
log.setLevel(logging.INFO)

SERVER_UP = ("pending", "running")
SERVER_GONE = ("shutting-down", "terminated", "missing")
DB_NEEDS_A_PERSON = {
    "failed", "incompatible-network", "incompatible-option-group", "incompatible-parameters",
    "incompatible-restore", "insufficient-capacity", "inaccessible-encryption-credentials",
    "inaccessible-encryption-credentials-recoverable", "restore-error", "storage-full",
}
STOP_TIME = re.compile(r"\((\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) GMT\)")


class NeedsAttention(Exception):
    """Something only a person can fix. The database is left as it is."""


def error_code(err):
    return getattr(err, "response", {}).get("Error", {}).get("Code", "")


def minutes_since_stop(reason, now):
    """Minutes since EC2 stopped the server, from StateTransitionReason; None if it can't be read."""
    match = STOP_TIME.search(reason or "")
    if not match:
        return None
    stopped_at = datetime.datetime.strptime(match.group(1), "%Y-%m-%d %H:%M:%S").replace(tzinfo=datetime.timezone.utc)
    return (now - stopped_at).total_seconds() / 60


def decide(server_state, db_status, stopped_minutes=None, grace=10):
    """What to do with the database now: 'start', 'stop', or None (nothing, for now)."""
    if server_state in SERVER_UP and db_status == "stopped":
        return "start"
    if server_state == "stopped" and db_status == "available":
        if stopped_minutes is not None and stopped_minutes < grace:
            return None  # a quick restart or resize: wait; the 5-minute run comes back
        return "stop"
    return None


def read_server(ec2, instance_id):
    """(state, StateTransitionReason). 'missing' when EC2 no longer knows the instance."""
    try:
        reservations = ec2.describe_instances(InstanceIds=[instance_id]).get("Reservations", [])
    except Exception as err:  # botocore's ClientError; duck-typed so the tests need no boto3
        if error_code(err) == "InvalidInstanceID.NotFound":
            return "missing", ""
        raise
    instances = reservations[0].get("Instances", []) if reservations else []
    if not instances:
        return "missing", ""
    return instances[0]["State"]["Name"], instances[0].get("StateTransitionReason", "")


def read_db(rds, db_id):
    return rds.describe_db_instances(DBInstanceIdentifier=db_id)["DBInstances"][0]["DBInstanceStatus"]


def check_fixed_address(ec2, allocation_id, instance_id):
    if not allocation_id:
        return
    addresses = ec2.describe_addresses(AllocationIds=[allocation_id]).get("Addresses", [])
    holder = addresses[0].get("InstanceId") if addresses else None
    if holder and holder != instance_id:
        raise NeedsAttention(
            "the fixed address is on {}, not on {}: a replaced server? Update SF_INSTANCE_ID and the rule "
            "smartfleet-dbfollow-server (README.md in infrastructure/aws/db-follows-server)".format(holder, instance_id))


def sync(ec2, rds, instance_id, db_id, allocation_id=None, grace=10, now=None):
    now = now or datetime.datetime.now(datetime.timezone.utc)
    server_state, reason = read_server(ec2, instance_id)
    if server_state in SERVER_GONE:
        raise NeedsAttention("the server {} is {}: the database is left alone. Update SF_INSTANCE_ID and the rule, "
                             "or delete the rules".format(instance_id, server_state))
    check_fixed_address(ec2, allocation_id, instance_id)
    db_status = read_db(rds, db_id)
    if db_status in DB_NEEDS_A_PERSON:
        raise NeedsAttention("the database {} is '{}', which won't fix itself".format(db_id, db_status))
    stopped_minutes = minutes_since_stop(reason, now) if server_state == "stopped" else None
    action = decide(server_state, db_status, stopped_minutes, grace)
    result = {"server": server_state, "db": db_status, "action": action or "none"}
    if stopped_minutes is not None:
        result["server_stopped_minutes"] = round(stopped_minutes, 1)
    if action is None:
        return result
    try:
        if action == "start":
            rds.start_db_instance(DBInstanceIdentifier=db_id)
        else:
            rds.stop_db_instance(DBInstanceIdentifier=db_id)
    except Exception as err:
        if error_code(err) != "InvalidDBInstanceState":
            raise
        now_status = read_db(rds, db_id)
        if now_status == db_status:
            raise  # it refuses although nothing moved: a person should look
        result.update(action="none", note="the database moved to '{}' meanwhile; its next event retries".format(now_status))
    return result


def lambda_handler(event, context):
    import boto3  # in the Lambda runtime; imported here so the tests run without it

    region = os.environ.get("AWS_REGION", "ap-southeast-1")
    trigger = "{} / {}".format((event or {}).get("source", "?"), (event or {}).get("detail-type", "?"))
    try:
        result = sync(boto3.client("ec2", region_name=region), boto3.client("rds", region_name=region),
                      os.environ["SF_INSTANCE_ID"], os.environ["SF_DB_ID"],
                      allocation_id=os.environ.get("SF_EIP_ALLOCATION_ID") or None,
                      grace=int(os.environ.get("SF_GRACE_MINUTES", "10")))
    except NeedsAttention as problem:
        log.error(json.dumps({"trigger": trigger, "needs_attention": str(problem)}))
        raise
    log.info(json.dumps({"trigger": trigger, **result}))
    return result
