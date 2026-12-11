"""Run: python -m unittest -v (in this folder). No AWS, no boto3 needed."""
import datetime
import sys
import types
import unittest
import unittest.mock

import lambda_function as lf

NOW = datetime.datetime(2026, 12, 11, 12, 0, 0, tzinfo=datetime.timezone.utc)


class AwsError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.response = {"Error": {"Code": code}}


def reason(minutes_ago):
    t = NOW - datetime.timedelta(minutes=minutes_ago)
    return "User initiated ({} GMT)".format(t.strftime("%Y-%m-%d %H:%M:%S"))


class FakeEC2:
    def __init__(self, state, reason_text="", eip_holder="i-1"):
        self.state, self.reason, self.eip_holder = state, reason_text, eip_holder

    def describe_instances(self, InstanceIds):
        if self.state == "notfound":
            raise AwsError("InvalidInstanceID.NotFound")
        return {"Reservations": [{"Instances": [{"InstanceId": InstanceIds[0], "State": {"Name": self.state},
                                                 "StateTransitionReason": self.reason}]}]}

    def describe_addresses(self, AllocationIds):
        return {"Addresses": [{"AllocationId": AllocationIds[0], **({"InstanceId": self.eip_holder} if self.eip_holder else {})}]}


class FakeRDS:
    def __init__(self, statuses, fail_with=None):
        self.statuses = list(statuses) if isinstance(statuses, (list, tuple)) else [statuses]
        self.calls, self.fail_with = [], fail_with

    def describe_db_instances(self, DBInstanceIdentifier):
        status = self.statuses.pop(0) if len(self.statuses) > 1 else self.statuses[0]
        return {"DBInstances": [{"DBInstanceIdentifier": DBInstanceIdentifier, "DBInstanceStatus": status}]}

    def _act(self, what, db):
        if self.fail_with:
            raise self.fail_with
        self.calls.append((what, db))

    def start_db_instance(self, DBInstanceIdentifier):
        self._act("start", DBInstanceIdentifier)

    def stop_db_instance(self, DBInstanceIdentifier):
        self._act("stop", DBInstanceIdentifier)


def run(server, db, reason_text="", eip_holder="i-1", rds=None):
    rds = rds or FakeRDS(db)
    result = lf.sync(FakeEC2(server, reason_text, eip_holder), rds, "i-1", "smartfleet-db",
                     allocation_id="eipalloc-1", grace=10, now=NOW)
    return result, rds.calls


class Decide(unittest.TestCase):
    def test_table(self):
        self.assertEqual(lf.decide("pending", "stopped"), "start")
        self.assertEqual(lf.decide("running", "stopped"), "start")
        self.assertEqual(lf.decide("stopped", "available", None), "stop")
        self.assertEqual(lf.decide("stopped", "available", 10.0), "stop")
        self.assertIsNone(lf.decide("stopped", "available", 9.9))
        self.assertIsNone(lf.decide("stopping", "available"))      # wait for "stopped": the API drains first
        for db in ("starting", "stopping", "backing-up", "modifying", "maintenance", "rebooting", "upgrading"):
            for s in ("pending", "running", "stopping", "stopped"):
                self.assertIsNone(lf.decide(s, db), (s, db))
        self.assertIsNone(lf.decide("running", "available"))
        self.assertIsNone(lf.decide("stopped", "stopped"))

    def test_minutes_since_stop(self):
        self.assertAlmostEqual(lf.minutes_since_stop(reason(12), NOW), 12.0)
        self.assertIsNone(lf.minutes_since_stop("", NOW))
        self.assertIsNone(lf.minutes_since_stop("Server.SpotInstanceTermination: something", NOW))


class Sync(unittest.TestCase):
    def test_server_up_starts_a_stopped_database(self):
        self.assertEqual(run("pending", "stopped")[1], [("start", "smartfleet-db")])
        self.assertEqual(run("running", "stopped")[1], [("start", "smartfleet-db")])

    def test_server_stopped_long_enough_pauses_the_database(self):
        result, calls = run("stopped", "available", reason(11))
        self.assertEqual(calls, [("stop", "smartfleet-db")])
        self.assertEqual(result["server_stopped_minutes"], 11.0)

    def test_quick_restart_does_not_cycle_the_database(self):
        result, calls = run("stopped", "available", reason(3))
        self.assertEqual((calls, result["action"]), ([], "none"))

    def test_unreadable_stop_time_pauses_at_once(self):
        self.assertEqual(run("stopped", "available", "Server.InternalError")[1], [("stop", "smartfleet-db")])

    def test_stopping_server_waits_for_stopped(self):
        self.assertEqual(run("stopping", "available")[1], [])

    def test_busy_database_is_left_alone(self):
        for db in ("starting", "stopping", "backing-up", "modifying"):
            for server, why in (("running", ""), ("stopped", reason(60))):
                result, calls = run(server, db, why)
                self.assertEqual((calls, result["action"]), ([], "none"), (server, db))

    def test_gone_server_raises_and_leaves_the_database(self):
        for server in ("notfound", "terminated", "shutting-down"):
            rds = FakeRDS("available")
            with self.assertRaises(lf.NeedsAttention):
                run(server, "available", rds=rds)
            self.assertEqual(rds.calls, [], server)

    def test_fixed_address_on_another_server_raises(self):
        rds = FakeRDS("available")
        with self.assertRaises(lf.NeedsAttention):
            run("stopped", "available", reason(60), eip_holder="i-NEW", rds=rds)
        self.assertEqual(rds.calls, [])

    def test_detached_fixed_address_is_not_an_error(self):
        self.assertEqual(run("running", "stopped", eip_holder=None)[1], [("start", "smartfleet-db")])

    def test_database_that_needs_a_person_raises(self):
        for db in ("failed", "storage-full", "incompatible-parameters", "inaccessible-encryption-credentials"):
            with self.assertRaises(lf.NeedsAttention):
                run("running", db)

    def test_race_where_the_database_moved_is_not_an_error(self):
        rds = FakeRDS(["stopped", "starting"], fail_with=AwsError("InvalidDBInstanceState"))
        result, _ = run("running", "stopped", rds=rds)
        self.assertEqual(result["action"], "none")
        self.assertIn("starting", result["note"])

    def test_refusal_while_nothing_moved_is_raised(self):
        rds = FakeRDS(["stopped", "stopped"], fail_with=AwsError("InvalidDBInstanceState"))
        with self.assertRaises(AwsError):
            run("running", "stopped", rds=rds)

    def test_other_errors_are_raised(self):
        rds = FakeRDS("stopped", fail_with=AwsError("AccessDenied"))
        with self.assertRaises(AwsError):
            run("running", "stopped", rds=rds)


class Handler(unittest.TestCase):
    def setUp(self):
        self.ec2, self.rds = FakeEC2("running"), FakeRDS("stopped")
        boto3 = types.ModuleType("boto3")
        boto3.client = lambda name, region_name=None: self.ec2 if name == "ec2" else self.rds
        self.saved = sys.modules.get("boto3")
        sys.modules["boto3"] = boto3
        self.env = unittest.mock.patch.dict("os.environ", {"SF_INSTANCE_ID": "i-1", "SF_DB_ID": "smartfleet-db",
                                                           "SF_EIP_ALLOCATION_ID": "eipalloc-1"})
        self.env.start()

    def tearDown(self):
        self.env.stop()
        if self.saved is None:
            sys.modules.pop("boto3", None)
        else:
            sys.modules["boto3"] = self.saved

    def test_handler_starts_the_database(self):
        result = lf.lambda_handler({"source": "aws.ec2", "detail-type": "EC2 Instance State-change Notification"}, None)
        self.assertEqual((result["action"], self.rds.calls), ("start", [("start", "smartfleet-db")]))

    def test_handler_raises_when_a_person_is_needed(self):
        self.ec2.state = "terminated"
        with self.assertRaises(lf.NeedsAttention):
            lf.lambda_handler({}, None)
        self.assertEqual(self.rds.calls, [])


if __name__ == "__main__":
    unittest.main()
