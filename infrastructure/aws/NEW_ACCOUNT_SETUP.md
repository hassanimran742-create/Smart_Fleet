# New AWS account: setup guide

For the technical person who builds the live system on a new, empty AWS account.
Do the steps in order. Each step says where to click, what to choose and how to check it.
The console wording was checked against the AWS docs on 2026-12-09. If a label has moved, search the
page for the words in bold.

| | |
|---|---|
| Time | About one working day of clicks. Plus waits: account activation (minutes, up to 24 hours), the database (10-20 minutes), DNS, and the first image build. |
| Cost | About $44-46 a month for Option A. The AWS credits pay the first months. |
| The owner's part | Steps 1-3. The owner has a one-page version in plain words (`OWNER_STEPS.md`). |
| The deploy itself | `infrastructure/aws/README.md` and `docs/pilot/DEPLOY_RUNBOOK.md` (the "fresh start on a new account" section). |
| Launch day | `GO_LIVE_CHECKLIST.md`: the tick-list and the restore drill. |

Parts: [1 Account](#part-1-the-account) ·
[2 Storage and access](#part-2-storage-and-access) ·
[3 Database](#part-3-the-database-option-a) ·
[4 Server](#part-4-the-server) ·
[5 Watching](#part-5-watching-it) ·
[6 DNS and GitHub](#part-6-dns-and-github) ·
[7 Go live](#part-7-go-live-pointers) ·
[8 Monthly](#part-8-running-it-monthly) ·
[9 Commitments](#part-9-when-the-credits-are-nearly-used-about-month-4) ·
[10 Other choices](#part-10-if-the-owner-chooses-differently) ·
[11 Problems](#part-11-troubleshooting) ·
[Sources](#sources)

## What you will build

```
            Phones, office website, customer link page
                            |  HTTPS (ports 80 and 443 only, no SSH)
  +------------ EC2 t4g.small "smartfleet-server", Singapore, Elastic IP ------------+
  |  Caddy (certificates + office website) | api-prod | api-staging | redis           |
  |  server role: Session Manager, logs, metrics, pre-deploy RDS snapshot             |
  +-----------------------------------------------------------------------------------+
           | port 5432, only from the server's group       | HTTPS, one key pair per environment
           v                                               v
  RDS PostgreSQL 16, db.t4g.micro "smartfleet-db"      S3: files-prod, files-staging, ops
  smartfleet_prod + smartfleet_staging                 private, encrypted, old versions kept 30 days
  backups kept 14 days, restore to any minute
```

## Before you start

### Settings in one place

These are the plan's defaults. The owner has not confirmed all of them yet. If one changes, change it in
this table first, then use the new value in every step.

| Setting | Default | Also set in |
|---|---|---|
| `<domain>` | The owner's domain. The repo's example is `smartfleetpk.com`. | DNS; `DOMAIN` in `deploy.env` (the website builds use it); `infrastructure/aws/Caddyfile`; the env files (`PUBLIC_LINK_BASE_URL`, `CORS_ORIGINS`); `apps/mobile/eas.json` |
| Hostnames | `api.<domain>`, `staging.<domain>`, `admin.<domain>`, `admin-staging.<domain>`, and the bare `<domain>` (the public site: the company page at `/`, the Android download page at `/app/`) | DNS, Caddyfile, env files (`APP_UPDATE_URL=https://<domain>/app/`) |
| Region | `ap-southeast-1`, Asia Pacific (Singapore) | every step; `AWS_REGION` in `deploy.env` (the compose file takes the log region from it); `S3_REGION` and the bucket names in the env files; the ARNs in `infrastructure/aws/iam/*.json`; the GitHub variable `AWS_REGION` |
| Zone | `ap-southeast-1a`. Pick one zone and use it for both the server and the database. | Steps 12 and 13 |
| Setup | Option A: one server plus an RDS database | Part 3. For Option B see Part 10. |
| Staging (a test copy) | Yes | buckets, S3 users, database, DNS |
| Server size | `t4g.small` (Graviton, arm64). Fallback: `t3a.small` (x86). | Step 13 |
| Alert email | A group mailbox that the tech lead also reads, for example `ops@<domain>` | Steps 2, 6, 19, 20 |
| Monthly budget | $55, credits excluded | Step 6 |

### Times: Pakistan and UTC

Pakistan time (PKT) is UTC+5 all year. The AWS console asks for UTC.

| What | Pakistan time | Type in the console (UTC) |
|---|---|---|
| Database backup window | 01:00-01:30 every day | start 20:00, 0.5 hours |
| Database maintenance window | Monday 02:00-02:30 | Sunday, start 21:00, 0.5 hours |
| Daily server snapshot | about 00:30 every day | 19:30 |
| The app's night jobs (for reference) | 03:00 and 03:30 | 22:00 and 22:30 |

### Names

| Thing | Name |
|---|---|
| Admin group / your login | `admins` / one IAM user per person, for example `tech-lead` |
| S3 buckets (name prefix; the console adds `-<account-id>-ap-southeast-1-an`) | `smartfleet-files-prod`, `smartfleet-files-staging`, `smartfleet-ops` |
| S3 users (the app's keys) | `smartfleet-s3-prod`, `smartfleet-s3-staging` |
| Server role | `smartfleet-server-role` |
| Security groups | `sf-web` (the server), `sf-db` (the database) |
| Database instance / databases / master user | `smartfleet-db` / `smartfleet_prod`, `smartfleet_staging` / `smartfleet_admin` |
| Server | `smartfleet-server`, with the tag `Backup` = `daily` |
| Alert topics | `smartfleet-alerts` (Singapore), `smartfleet-alerts-us-east-1` (for the uptime check) |
| Budget | `smartfleet-monthly` |
| GitHub deploy role | `smartfleet-github-deploy` |

### Password manager

Make one shared vault, for example "Smart Fleet AWS". Add each item the moment you create it:
- the account ID (12 digits), the Elastic IP, the server ID (`i-...`), the database endpoint, the full bucket names;
- the database master password;
- the two S3 key pairs (prod and staging);
- later, every secret in the server's env files (Part 7).

The root password and its MFA app stay with the owner, outside this vault.

---

## Part 1. The account

### Step 1. Sign up (owner)

1. Open <https://signin.aws.amazon.com/signup?request_type=register>. This is **Sign up for AWS (advanced)**.
   It asks for a **Root user email address** and an **AWS account name**.
   - If the page offers logins with Google, Apple, GitHub or Amazon, it is the new sign-up. Don't use it.
     It puts a Pakistani address in the Sydney Region, it can't buy Savings Plans, it joins AWS Organizations
     by itself, and its spend limit stops every server.
2. **Root user email address**: a company group mailbox, not one person's address. Whoever reads it can
   reset the account.
3. **Choose your account plan**: **Paid plan**.
   - Not the Free plan: it closes the account after 6 months or when the credits run out, and it can't buy
     Savings Plans or reservations.
   - Both plans get $100 of credits at sign-up, plus up to $100 from activities (Step 5). On the Paid plan the
     credits are used first, and the card pays only what is left.
4. Contact information: a business account, with a company phone number.
5. Billing: a business Visa or Mastercard with international online payments switched on. Virtual cards are
   refused. AWS holds USD 1 for a few days to check the card.
6. Phone check by SMS. Support plan: **Basic** (free). **Complete sign up**.
7. Wait for the "account activated" email. It usually takes minutes, sometimes up to 24 hours.

Docs: https://docs.aws.amazon.com/accounts/latest/reference/getting-started.html ,
https://docs.aws.amazon.com/accounts/latest/reference/sign-up-for-aws.html ,
https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html

### Step 2. Lock the root user (owner, signed in as root)

1. **MFA** (a second code from an app on a phone): account name (top right) → **Security credentials** →
   **Multi-factor authentication (MFA)** → **Assign MFA device** → **Device name** `owner-phone` →
   **Authenticator app** → **Next** → **Show QR code** → scan it in the app → type **MFA code 1**, wait, type
   **MFA code 2** → **Add MFA**.
   - Add a second device (a backup phone kept in the office) the same way.
   - AWS requires root MFA within 14 days of the first sign-in anyway.
2. **Never create access keys for root.**
3. **IAM access to billing** (only root can do this): account name → **Account** → **IAM user and role access
   to Billing information** → **Edit** → tick **Activate IAM access** → **Update**. Without it, no admin login
   can open budgets, bills or credits.
4. **Alternate contacts** (root, or your admin login later): the **Account** page → **Alternate contacts** →
   **Edit** → **Billing**, **Operations** and **Security**: the alert mailbox and a company phone → **Update**.
   AWS sends security, abuse and outage notices there.

Docs: https://docs.aws.amazon.com/IAM/latest/UserGuide/enable-virt-mfa-for-root.html ,
https://docs.aws.amazon.com/IAM/latest/UserGuide/root-user-best-practices.html ,
https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/billing-getting-started.html#activating-iam-access-to-billing-console ,
https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-update-contact-alternate.html

### Step 3. An admin login for daily work (owner creates it, you finish it)

The owner, signed in as root:
1. **IAM** → **Users** → **Create user** → **User name** `tech-lead` (one user per person; never share one).
2. Tick **Provide user access to the AWS Management Console** → **I want to create an IAM user**.
   - The console suggests IAM Identity Center. Not now: it is normally set up with AWS Organizations, which
     would end the activity credits. Move people to it after the credits.
3. **Console password**: **Autogenerated password**. Tick **User must create a new password at next sign-in
   (recommended)**. **Next**.
4. **Set permissions** → **Add user to group** → **Create group** → **User group name** `admins` → tick
   **AdministratorAccess** → **Create user group** → tick `admins` → **Next** → **Create user**.
5. **Download .csv file** (sign-in URL, user name, password). Send the URL and user name in one message and
   the password another way, for example on a call.

You, at your first sign-in:
6. Set your new password.
7. Account name → **Security credentials** → **Assign MFA device** → **Authenticator app**, as in Step 2.
8. Optional: **IAM** → **Dashboard** → **AWS Account** → **Account Alias** → **Create**, for an easier sign-in
   link.

From now on, use this login. Root stays in the drawer.

Docs: https://docs.aws.amazon.com/IAM/latest/UserGuide/getting-started-emergency-iam-user.html (same console
steps), https://docs.aws.amazon.com/IAM/latest/UserGuide/id_users_create.html

### Step 4. Singapore, and the server quota

1. Region menu (top right) → **Asia Pacific (Singapore) ap-southeast-1**. Check the Region on every page.
   Most setup mistakes happen in the wrong Region.
2. **Service Quotas** → **AWS services** → **Amazon Elastic Compute Cloud (Amazon EC2)** → search
   `Running On-Demand Standard` → **Running On-Demand Standard (A, C, D, H, I, M, R, T, Z) instances**.
   The value is in vCPUs. The usual default is 5; new accounts can start lower.
3. If it is below 4: **Request increase at account level** → **8** → **Request**. The server needs 2 vCPUs,
   and the credit test server in Step 5 needs 2 more for a short while.

Docs: https://docs.aws.amazon.com/ec2/latest/instancetypes/ec2-instance-quotas.html

### Step 5. Earn the activity credits

- Each activity earns $20, up to $100, on top of the $100 sign-up credit.
- Start each one from the **Explore AWS** widget on **Console Home**. Doing the same thing elsewhere may not
  count.
- Do them in the first weeks, and always within 6 months of sign-up.
- **Before anyone turns on AWS Organizations, IAM Identity Center or Control Tower.** Joining an organization
  ends the activities for good.
- Use throw-away resources, then delete them. A guided flow must never choose the settings of the real
  database or server.

| Activity, as named in the widget | What to do | Clean-up |
|---|---|---|
| Set up a cost budget using AWS Budgets | Make the real budget here, as in Step 6. | Keep it. |
| Launch an instance using Amazon EC2 | Launch the smallest suggested instance, named `activity-test`. When it shows Running, **Instance state → Terminate instance** (the activity asks for this). | Delete the `launch-wizard-*` security group and any key pair the flow made. |
| Create an Amazon RDS database | **Easy create**, PostgreSQL, the **Sandbox** size, named `activity-test-db`. Wait until it is Available. | **Actions → Delete**: clear **Create final snapshot?** and **Retain automated backups**, confirm. |
| Create a table using Amazon DynamoDB | Any table, named `activity-test`. | Delete the table. |
| Create a web app using AWS Lambda | Follow the flow (a function with a function URL). | Delete the function, its IAM role and its log group `/aws/lambda/...`. |

- Two more activities exist (Amplify and Bedrock). Five are enough for the $100 cap.
- After each one, open **Billing and Cost Management → Credits**. A new line can take up to 30 minutes.
- Write the expiry dates in the password manager. AWS's FAQ says 6 months in one answer and 12 in another:
  plan on 6 for the sign-up credit.
- Cost: a few cents, paid by the credits.

Docs: https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans-activities.html ,
https://aws.amazon.com/free/free-tier-faqs/

### Step 6. A budget that ignores credits

Why: a cost budget counts credits by default. While credits pay, it sees about $0 and warns only after the
card starts paying. Also, forecast alerts need about 5 weeks of data before they can fire.

1. Start from the Explore AWS budget activity (Step 5), or open **Billing and Cost Management → Budgets →
   Create budget**.
2. **Budget setup**: **Customize (advanced)**. **Budget types**: **Cost budget**. **Next**.
3. **Budget name** `smartfleet-monthly`. **Period** Monthly. **Budget renewal type** **Recurring budget**.
   Start: this month. **Budgeting method** **Fixed**. Amount **55.00**.
   - The amount sits a little above the expected spend (about $45), so it warns only when something is wrong.
4. **Budget scope** → **Filters** → **Add filter** → **Charge type** → choose to **exclude** → **Credit** →
   apply.
   - Some screens show a list of charge types under **Advanced options** instead. There, clear **Credits**.
5. Leave cost aggregation on **unblended costs** (the default). **Next**.
6. **Add an alert threshold**: **100**, **% of budgeted amount**, **Actual**. **Email recipients**: the alert
   mailbox. **Next** → **Next** → **Create budget**.
7. **Verify the email.** AWS Budgets sends a verification email from an `@aws.com` address.
   - The link only works for someone signed in to this AWS account (your admin login is fine).
   - It expires after 12 hours (**Resend verification** sends a new one).
   - On the budget's page the recipient must show **Active**, not Pending. A pending address gets nothing.
8. Check the next day: the budget's **Actual** cost shows real usage, not $0, and its scope shows Credit
   excluded.
9. Put a reminder in the calendar for week 5: edit the budget and add a second alert, **100 %**,
   **Forecasted**.

Optional early warning: a second budget, `smartfleet-daily-guard`, **Period** Daily, amount **3.00**, the same
Credit filter, alert at 100 % Actual. It warns within about a day if something expensive is left running.

Docs: https://docs.aws.amazon.com/cost-management/latest/userguide/create-cost-budget.html ,
https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-create-filters.html ,
https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-email-recipients.html ,
https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-best-practices.html ,
https://docs.aws.amazon.com/aws-cost-management/latest/APIReference/API_budgets_CostTypes.html

---

## Part 2. Storage and access

### Step 7. Encrypt new disks by default

**EC2** (Singapore) → **Settings** → **Data protection and security** tab → **EBS encryption** → **Manage** →
tick **Enable** → keep the key `aws/ebs` → **Update EBS encryption**.

- Do it before you launch the server. It only affects disks made later.
- The server's disk and its snapshots will hold the env files with every secret.
- Optional, same page: **IMDS defaults** → **Manage** → **Metadata version** **V2 only (token required)**,
  **Metadata response hop limit** **1** → **Update**. A server launched later then starts safe even if someone
  forgets Step 13's setting.

Docs: https://docs.aws.amazon.com/ebs/latest/userguide/encryption-by-default.html ,
https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-IMDS-new-instances.html

### Step 8. Three private S3 buckets

**S3** → Region Singapore → **General purpose buckets** → **Create bucket**, three times:

| Name prefix | Holds | Bucket Versioning | Lifecycle rule |
|---|---|---|---|
| `smartfleet-files-prod` | live photos and day-end sheets | **Enable** | yes |
| `smartfleet-files-staging` | test files | **Disable** | no |
| `smartfleet-ops` | `backups/`: the weekly encrypted database copy (`offsite-dump.sh`; the server may only write there, not list, read or delete). `app/` and `pilot/`: APKs and setup files on their way to the server, for minutes, through short-lived links (no SSH) | **Enable** | yes |

For each bucket:
1. Bucket namespace: choose the **account regional namespace**. The console adds
   `-<account-id>-ap-southeast-1-an` to the prefix. Only this account can ever own that name. Plain names
   like `smartfleet-files-prod` are global and may already belong to someone else.
2. **Object Ownership**: **ACLs disabled**, **Bucket owner enforced** (the default). The app sends no ACLs.
3. **Block Public Access settings for this bucket**: all four on (the default). Add no bucket policy and no
   CORS. The app hands out only 1-hour signed links.
4. **Bucket Versioning**: as in the table.
5. **Default encryption**: **Server-side encryption with Amazon S3 managed keys (SSE-S3)** (the default, no
   extra cost).
6. **Create bucket**. Copy the full name, with its suffix, into the password manager.

Lifecycle rule, on the prod and ops buckets: open the bucket → **Management** → **Create lifecycle rule**:
1. **Lifecycle rule name** `expire-old-versions`.
2. Scope: **This rule applies to all objects in the bucket** → tick **I acknowledge that this rule applies to
   all objects in the bucket**.
3. **Lifecycle rule actions**: tick **Permanently delete previous (noncurrent) versions of objects** and
   **Delete expired delete markers or incomplete multipart uploads**. The console says "previous" or
   "noncurrent"; both mean old versions.
4. **Days after objects become noncurrent**: **30**.
5. Tick **Delete expired object delete markers** and **Delete incomplete multipart uploads**; **Number of
   days** **7**.
6. **Create rule**.

- Result: a file deleted or overwritten by mistake can be brought back for 30 days (the restore drill shows
  how).
- **Never add a rule that expires current versions.** The app keeps each file as long as its database row
  exists.

Docs: https://docs.aws.amazon.com/AmazonS3/latest/userguide/create-bucket-overview.html ,
https://docs.aws.amazon.com/AmazonS3/latest/userguide/gpbucketnamespaces.html ,
https://docs.aws.amazon.com/AmazonS3/latest/userguide/how-to-set-lifecycle-configuration-intro.html ,
https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html

### Step 9. One S3 user per environment (the app's keys)

Why keys and not the server role: the app's S3 code only reads `S3_ACCESS_KEY` and `S3_SECRET_KEY`, and its
boot check requires them. The server role stays out of the containers (Step 13).

For prod, then again for staging with the staging bucket:
1. **IAM → Users → Create user** → **User name** `smartfleet-s3-prod`. Leave console access off. **Next** →
   **Next** → **Create user**.
2. Open the user → **Permissions** → **Add permissions** → **Create inline policy** → **JSON**.
   - Paste `infrastructure/aws/iam/s3-app-prod-policy.json` (staging: `s3-app-staging-policy.json`). It allows
     only `s3:PutObject`, `s3:GetObject` and `s3:DeleteObject` under `uploads/` in that bucket, and
     `s3:ListBucket` on the bucket (the app's boot-time bucket check needs it).
   - Replace `<ACCOUNT_ID>` with the 12-digit account ID. The bucket name in the policy must then equal the
     full bucket name from Step 8. **Next** → name `uploads-only` → **Create policy**.
3. **Security credentials** → **Access keys** → **Create access key** → use case **Other** → **Next** →
   description `api-prod` → **Create access key**.
4. On **Retrieve access keys**, copy the **Access key** and the **Secret access key** into the password manager
   (or **Download .csv file**). AWS never shows the secret again. **Done**.

They go into `.env.prod` as `S3_ACCESS_KEY` and `S3_SECRET_KEY`, with `S3_BUCKET` (the full name) and
`S3_REGION=ap-southeast-1`. Rotate them once a year (Part 8).

Docs: https://docs.aws.amazon.com/IAM/latest/UserGuide/getting-started-workloads.html ,
https://docs.aws.amazon.com/IAM/latest/UserGuide/access-key-self-managed.html ,
https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadBucket.html

### Step 10. The server role

1. **IAM → Roles → Create role** → **Trusted entity type** **AWS service** → **Service or use case** **EC2** →
   use case **EC2** → **Next**.
2. Tick the AWS managed policies **AmazonSSMManagedInstanceCore** (Session Manager) and
   **CloudWatchAgentServerPolicy** (the memory and disk metrics and the system log). **Next**.
3. **Role name** `smartfleet-server-role` → **Create role**. The console also makes an instance profile with
   the same name.
4. Open the role → **Add permissions → Create inline policy → JSON** → paste
   `infrastructure/aws/iam/server-role-policy.json`. It allows:
   - the API logs: the `/smartfleet/prod` and `/smartfleet/staging` log groups, their streams, events and
     retention (Docker's `awslogs` driver and `deploy.sh`);
   - the snapshot `deploy.sh` takes before each live deploy: `rds:CreateDBSnapshot` on the database and on
     `smartfleet-predeploy-*` snapshots, `rds:AddTagsToResource` and `rds:DeleteDBSnapshot` (its tidy-up)
     on those snapshots only, and the read-only `rds:DescribeDBSnapshots` to wait for one and find old ones.
5. Replace `<ACCOUNT_ID>` (the 12-digit account ID) and `<DB_INSTANCE_ID>` (`smartfleet-db`). **Next** → name
   `smartfleet-server` → **Create policy**.
6. A second inline policy, the same way: paste `infrastructure/aws/iam/server-offsite-dump-policy.json`, replace
   `<ACCOUNT_ID>` → name `smartfleet-offsite-dump`. It allows only `s3:PutObject` under `backups/` in the ops
   bucket, for the weekly encrypted database copy (`offsite-dump.sh`). Check with the IAM policy simulator:
   `s3:PutObject` on `<ops bucket>/backups/x` is allowed, on `<ops bucket>/other/x` it is denied.

The role can't touch the app's file buckets, and can only write under `backups/` in the ops bucket: it can't
list, read or delete what is there, but it could overwrite a dump (the bucket keeps the old version 30 days;
`iam/README.md`). Containers can't borrow it (Step 13).

Docs: https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-service.html

### Step 11. Two security groups (firewalls)

**EC2 → Network & Security → Security Groups → Create security group**, in the default VPC:

| Name | Inbound rules | Outbound rules |
|---|---|---|
| `sf-web` | **HTTP** (80) from **Anywhere-IPv4**; **HTTPS** (443) from **Anywhere-IPv4**. Optional: **Custom UDP** 443 from Anywhere-IPv4, for HTTP/3. | keep the default (all) |
| `sf-db` | **PostgreSQL** (5432) from **Custom** → the `sf-web` group | keep the default |

- No rule for port 22, anywhere. Session Manager needs no inbound port.
- The server needs the open outbound rule: updates, Docker images, GitHub, S3, Session Manager and
  Let's Encrypt.

---

## Part 3. The database (Option A)

### Step 12. Create the RDS database

**RDS** (Singapore) → **Databases → Create database** → **Standard create**:

| Section | Setting |
|---|---|
| Engine options | **PostgreSQL**. **Engine version**: the newest **PostgreSQL 16.x**. Not 17: the app was tested on PostGIS 3.4, which comes with 16. If **Enable RDS Extended Support** is shown, clear it (no surprise fees later; plan the major upgrade before standard support ends, which is years away). |
| Templates | **Dev/Test**. Not **Production**: it pre-selects Multi-AZ, io1 storage and other paid options. Not Sandbox or Free tier. |
| Availability and durability | **Single-AZ DB instance deployment (1 instance)**. Newer screens may call it **Single DB instance**. |
| DB instance identifier | `smartfleet-db` |
| Master username | `smartfleet_admin` |
| Credentials management | **Self managed**. Clear **Auto generate a password**. Paste a 40-character password of letters and digits only (symbols break the database address). Save it in the password manager first. |
| **Manage master credentials in AWS Secrets Manager** | **Never tick it.** It rotates the password every 7 days by default, and the app would lose its database. |
| Instance configuration | **Burstable classes (includes t classes)** → `db.t4g.micro` |
| Storage | **General Purpose SSD (gp3)**, **20** GiB. **Storage autoscaling**: on, **Maximum storage threshold** **50** GiB. The cap stops a runaway from growing the bill. |
| Connectivity | **Don't connect to an EC2 compute resource**. **Network type** IPv4. VPC: the default VPC. DB subnet group: the default. **Public access**: **No**. **VPC security group**: **Choose existing** → `sf-db`, and remove `default`. **Availability Zone**: `ap-southeast-1a`, the server's zone (traffic inside one zone is free). Port 5432. |
| Database authentication | **Password authentication** |
| Monitoring | **Database Insights - Standard** (no extra cost). **Enhanced Monitoring**: off. |
| Additional configuration | **Initial database name** `smartfleet_prod`. **Backup retention period** **14 days**. **Backup window**: **Choose a window**, start **20:00** UTC, **0.5** hours. **Copy tags to snapshots**: on. **Encryption**: **Enable encryption**, key **(default) aws/rds** (it can't be turned on later). **Log exports**: none. **Enable auto minor version upgrade**: on. **Maintenance window**: **Choose a window**, **Sunday**, **21:00** UTC, **0.5** hours. **Enable deletion protection**: on. |

**Create database**. The cost panel should show about $21 a month. It takes 10-20 minutes.
Then open `smartfleet-db` → **Connectivity & security** → copy the **Endpoint** into the password manager.

- Backups: AWS keeps 14 days and saves the change logs every 5 minutes, so the database can be restored to
  almost any minute. Backup storage is free up to the size of the database disk.
- TLS: RDS for PostgreSQL 15 and later requires it by default. The env templates already add
  `sslmode=require`.
- The master user has `rds_superuser`, which PostGIS needs.

Docs: https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_CreateDBInstance.html ,
https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_CreateDBInstance.Settings.html ,
https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_CreateDBInstance.html (windows are in UTC, at
least 30 minutes, no overlap),
https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-secrets-manager.html ,
https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Overview.Encryption.html ,
https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Appendix.PostgreSQL.CommonDBATasks.PostGIS.html

---

## Part 4. The server

### Step 13. Launch the server

**EC2** (Singapore) → **Instances → Launch instances**:

| Section | Setting |
|---|---|
| Name and tags | **Name** `smartfleet-server`. **Add additional tags**: `Backup` = `daily` (the snapshot policy finds the server by this tag). |
| Application and OS Images | **Quick Start → Amazon Linux → Amazon Linux 2023 AMI**, **Architecture** **64-bit (Arm)** |
| Instance type | `t4g.small` |
| Key pair (login) | **Proceed without a key pair (Not recommended)**. We use Session Manager. |
| Network settings → **Edit** | VPC: the default. **Subnet**: the one in `ap-southeast-1a`. **Auto-assign public IP**: **Enable** (needed until the Elastic IP is attached). **Firewall (security groups)**: **Select existing security group** → `sf-web`. |
| Configure storage | **30** GiB, **gp3**. Under **Advanced**, **Encrypted** shows **Yes** (Step 7). |
| Advanced details | **IAM instance profile** `smartfleet-server-role`. **Termination protection** **Enable**. **Credit specification**: leave the default (Unlimited; Step 19 has an alarm for the extra charge). **Metadata accessible** **Enabled**. **Metadata version** **V2 only (token required)**. **Metadata response hop limit** **1**. **Allow tags in metadata** **Disable**. **User data**: paste the whole of `infrastructure/aws/bootstrap.sh`, from the commit you will deploy, as plain text. |

**Launch instance**.

- What `bootstrap.sh` does on first boot: updates the OS, installs Docker, the Compose plugin for the
  server's CPU type at a pinned version (checksum checked), git, the AWS CLI and the CloudWatch agent; makes
  a 2 GB swap file; creates `/srv/smartfleet` with its folders (`src`, `site/admin`, `site/admin-staging`,
  `backups`, `pilot`, `logs`), empty `deploy.env`, `.env.prod` and `.env.staging` (mode 0600) and the
  `sf-compose` helper. It starts no app.
- Why hop limit 1: Amazon Linux 2023 defaults to 2 so that containers can reach the server role. With 1,
  only programs on the server itself can: Session Manager, the CloudWatch agent, Docker's log driver and
  `deploy.sh`. The app doesn't need the role.

Docs: https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-launch-parameters.html ,
https://docs.aws.amazon.com/linux/al2023/ug/imdsv2.html ,
https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-recover.html (automatic recovery is on by
default)

### Step 14. The Elastic IP (the fixed address)

1. Wait until the first boot has finished (5-10 minutes; Step 15 shows how to check). Changing the address in
   the middle can break its downloads.
2. **EC2 → Network & Security → Elastic IPs → Allocate Elastic IP address** → network border group
   `ap-southeast-1` → **Allocate**. Tag it `Name` = `smartfleet-ip`.
3. Select it → **Actions → Associate Elastic IP address** → **Resource type** **Instance** →
   `smartfleet-server` → **Associate**.
4. Save the address in the password manager. DNS will point here (Step 21).

It costs about $3.65 a month, used or idle. Release it only when the server is gone for good.

Docs: https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/working-with-eips.html

### Step 15. The first shell, and checks

**From the lead's PC instead (Run Command).** Steps 15 and 16, and the server prep, can also run as scripts
through Run Command, with no browser shell: put the commands in a file, turn it into Run Command parameters with
`jq` (strip Windows line endings first), send it with `aws ssm send-command --document-name AWS-RunShellScript`,
and read the result with `aws ssm get-command-invocation`. Rules for these scripts:
- no `-it`, no `psql` prompt, no editor: Run Command has no keyboard. `psql` takes the password from
  `PGPASSWORD`, read from Parameter Store inside the script (`aws ssm get-parameter --with-decryption`);
- never print a secret: Run Command keeps the output in its history. Print counts, not values;
- start with `set -u`, not `set -eu`, where a command is expected to fail: the container check below *should*
  time out (exit 28), and `cloud-init status --wait` returns non-zero on a degraded boot. Write
  `... || echo "exit=$? (28 = good)"` and `cloud-init status --wait || echo "cloud-init exit=$?"`.

In the browser: **EC2 → Instances** → select `smartfleet-server` → **Connect** → **Session Manager** → **Connect**. A terminal
opens in the browser as `ssm-user`. If Session Manager isn't ready, wait 5-10 minutes, then check the role is
attached and the server has a public address.

`docker` needs root, so start every session with `sudo -i`:

```bash
sudo -i
cloud-init status --wait            # status: done
cat /srv/smartfleet/bootstrap.log   # the "complete" line
docker --version && docker compose version && git --version && aws --version
swapon --show && free -h            # a 2 GB swap file; about 2 GB of memory
aws sts get-caller-identity         # ...assumed-role/smartfleet-server-role/i-...
# A container must NOT reach the server role (hop limit 1). This must time out:
docker run --rm curlimages/curl -s -m 5 -X PUT http://169.254.169.254/latest/api/token \
  -H "X-aws-ec2-metadata-token-ttl-seconds: 60"; echo "exit code $? (28 = timed out = good)"
```

- Session Manager closes an idle window after about 20 minutes. Run long jobs with `nohup` and follow
  their log (the runbook shows how).
- If the first boot failed: read `/var/log/cloud-init-output.log`, fix the cause, then run
  `bash /var/lib/cloud/instance/scripts/part-001` again.

Docs: https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-sessions-start.html

### Step 16. The staging database, and the PostGIS check

In the root shell on the server (`<rds-endpoint>` is the endpoint from Step 12). Through Run Command, run the
same SQL with `psql -v ON_ERROR_STOP=1 -tAc "<sql>"` in `postgres:16-alpine`, with `-e PGPASSWORD` taken from
Parameter Store (`/smartfleet/db/MASTER_PASSWORD`) inside the script, and print only `postgis_full_version()` and
`SHOW ssl`:

```bash
docker run --rm -it postgres:16-alpine psql \
  "host=<rds-endpoint> port=5432 dbname=smartfleet_prod user=smartfleet_admin sslmode=require"
```

Type the master password. The banner must say `SSL connection`. Then:

```sql
CREATE DATABASE smartfleet_staging;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
SELECT postgis_full_version();      -- must start with POSTGIS="3.4
\c smartfleet_staging
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
\q
```

- The first migration creates the same three extensions (`CREATE EXTENSION IF NOT EXISTS`). Doing it now
  proves, before deploy day, that the master user can. It doesn't upset the migration script's "baselined"
  check, which only looks for the app's `users` table.
- Both databases now hold the extensions and no app tables. The first deploy applies every migration from
  zero. The runbook's old "release 1, then release 2" order was only for the old server; it doesn't apply
  here.
- No staging: skip `smartfleet_staging`.

### Step 17. Daily server snapshots

**EC2 → Elastic Block Store → Lifecycle Manager → Create lifecycle policy** → **EBS snapshot policy** →
**Next**:
1. **Target resource types** **Instance**. **Target resource tags** `Backup` = `daily`.
2. **Description** `smartfleet server daily`. **IAM role** **Default role**. **Policy status** **Enable**.
   **Next**.
3. Schedule: **Frequency** Daily, every **24** hours, **Starting at** **19:30** UTC (00:30 in Pakistan; the run
   starts within the hour after). **Retention type** **Count**, **7**. **Tagging**: tick **Copy tags from
   source**.
4. **Review policy** → **Create policy**.

- Check the next morning: **EC2 → Snapshots** shows one new snapshot.
- The tool is free. The snapshots cost about $0.50-1.00 a month.
- If the server is ever terminated, the policy stops managing its old snapshots. Delete those by hand.

Docs: https://docs.aws.amazon.com/ebs/latest/userguide/snapshot-ami-policy.html

---

## Part 5. Watching it

### Step 18. Keep logs 30 days

CloudWatch keeps logs forever unless a retention is set.

1. **CloudWatch** → **Log groups** (under **Logs** or **Log Management**) → **Actions → Create log group**,
   once for each group named in `docker-compose.aws.yml` and `bootstrap.sh` (today `/smartfleet/prod`,
   `/smartfleet/staging` and `/smartfleet/system`).
2. In the **Retention** column of each, choose **Never expire** → **Expire events after** **1 month (30 days)**
   → **Save**. If the server made a group already, just set its retention.

Optional, one command in CloudShell. An account-level policy sets 30 days on every `/smartfleet` group,
including groups made later. It takes effect after 24 hours:

```bash
aws logs put-account-policy --policy-name smartfleet-30d --policy-type RETENTION_POLICY \
  --policy-document '{"retentionInDays":30,"enforcementMode":"RETROACTIVE"}' \
  --selection-criteria 'LogGroupNamePrefix="/smartfleet"'
```

Docs: https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/Working-with-log-groups-and-streams.html

### Step 19. Email alarms

The alert topic first (Singapore):
1. **SNS → Topics → Create topic** → **Standard** → **Name** `smartfleet-alerts` → **Create topic**.
2. **Create subscription** → **Protocol** **Email** → **Endpoint**: the alert mailbox → **Create subscription**.
3. In the mailbox, open "AWS Notification - Subscription Confirmation" and click **Confirm subscription**.
   The subscription must show **Confirmed**. An unconfirmed subscription gets nothing.

Then the alarms: **CloudWatch → Alarms → All alarms → Create alarm → Select metric**, once per row. Under
**Notification**, choose **In alarm** → `smartfleet-alerts`. Use the first column as the alarm name.

| Alarm name | Metric | Statistic, period | Condition | Datapoints to alarm | Missing data |
|---|---|---|---|---|---|
| `sf-server-status` | **EC2 → Per-Instance Metrics** → `StatusCheckFailed` (smartfleet-server) | Maximum, 1 minute | >= 1 | 2 out of 2 | treat as bad (breaching) |
| `sf-server-memory` | the agent's namespace set in `bootstrap.sh` (today `Smartfleet/EC2`) → `mem_used_percent` | Average, 5 minutes | > 85 | 3 out of 3 | treat as bad (breaching) |
| `sf-server-disk` | the same namespace → `disk_used_percent`, path `/` | Average, 5 minutes | > 80 | 1 out of 1 | treat as missing |
| `sf-server-cpu-charged` | **EC2 → Per-Instance Metrics** → `CPUSurplusCreditsCharged` | Sum, 1 hour | > 0 | 1 out of 1 | treat as missing |
| `sf-db-free-storage` | **RDS → Per-Database Metrics** → `FreeStorageSpace` (smartfleet-db) | Minimum, 5 minutes | < 4000000000 (bytes, about 4 GB) | 1 out of 1 | treat as missing |
| `sf-db-cpu` | **RDS → Per-Database Metrics** → `CPUUtilization` (smartfleet-db) | Average, 5 minutes | > 80 | 3 out of 3 | treat as missing |

- Six alarms here plus the two of Step 20 (uptime, web check) and the API error alarm fit inside the free 10.
- `sf-server-cpu-charged` means the server ran above its included CPU for long enough to be charged
  ($0.04 per vCPU-hour).
- The memory and disk metrics appear a few minutes after the CloudWatch agent starts. If they don't, check
  `systemctl status amazon-cloudwatch-agent` on the server.
- Check: within about 15 minutes every alarm moves from **Insufficient data** to **OK**.
- EC2 moves the server off broken hardware by itself. `sf-server-status` tells you it happened.

Docs: https://docs.aws.amazon.com/sns/latest/dg/sns-create-subscribe-endpoint-to-topic.html ,
https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/ConsoleAlarms.html ,
https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/metrics-collected-by-CloudWatch-agent.html

### Step 20. Uptime check and certificate watch (after DNS and Caddy are live)

Let's Encrypt stopped its expiry emails on 4 June 2025, so nobody warns us before a certificate runs out.
The EC2 alarms also can't see an API crash. This step adds both checks.

Uptime, with a Route 53 health check (about $1 a month for the HTTPS option; the basic check is free):
1. **Route 53 → Health checks → Create health check**. **Name** `sf-api-uptime`. **What to monitor**
   **Endpoint**. **Specify endpoint by** **Domain name**. **Protocol** **HTTPS**. **Domain name**
   `api.<domain>`. **Port** 443. **Path** `/api/v1/health` (it answers 503 when the database is down).
2. **Advanced configuration**: **Request interval** **Standard (30 seconds)**. **Failure threshold** **3**.
   **String matching** **No**. **Latency graphs** off. **Enable SNI** on. **Health checker regions** →
   **Customize** → keep three, for example Singapore, Tokyo and Sydney (fewer check requests in the logs).
   **Next**.
3. **Create alarm** **Yes** → **Send notification to** **New SNS topic** → **Topic name**
   `smartfleet-alerts-us-east-1` → **Recipient email addresses**: the alert mailbox → **Create health check**.
4. Confirm the new subscription email. This topic and its alarm live in US East (N. Virginia).
5. Check: after a few minutes the health check shows **Healthy**.

Each check request writes one short line to the API log. With three regions that stays far inside the free
5 GB of logs.

Certificates, with the server's own web check (mandatory):
6. HTTPS health checks don't validate certificates ("checks don't fail if a certificate is invalid or
   expired"), so they don't catch an expiring one. The server checks itself instead: install `web-check.sh` and
   its hourly timer (`infrastructure/aws/README.md`, "Web check"). Each hour it checks the certificate (14 days
   or more left) and the HTTPS answer of all five names, and sends `Smartfleet/Web WebCheckOK` (1 = all good).
7. The alarm: **CloudWatch → Alarms → Create alarm → Select metric** → **Smartfleet/Web** → **Metrics with no
   dimensions** → `WebCheckOK`. **Statistic** **Minimum**, **Period** **1 hour**. **Lower than** **1**. **Datapoints
   to alarm** **1 out of 1**. **Missing data** **treat as bad (breaching)**, so a stopped timer or a server that is
   down alarms too. Notification **In alarm** → `smartfleet-alerts`. **Name** `sf-web-check`. The metric appears
   after the first run.
8. Check: `systemctl start sf-web-check.service` on the server; within the hour the alarm moves to **OK**.

Caddy renews certificates by itself, well before they expire. This check catches the day it doesn't (a DNS or
registrar change, port 80 closed, a rate limit). It needs no outside account.

Docs: https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/health-checks-creating-values.html ,
https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/dns-failover-determining-health-of-endpoints.html ,
https://aws.amazon.com/route53/pricing/ ,
https://letsencrypt.org/2025/06/26/expiration-notification-service-has-ended/

---

## Part 6. DNS and GitHub

### Step 21. DNS (a Route 53 hosted zone)

The domain is registered at GoDaddy. Its DNS moves to a **Route 53 hosted zone in this account** ($0.50 a
month): the lead changes records with the same audited AWS login, and there is no other DNS account to keep.
Only the owner can change the name servers at GoDaddy (about 5 minutes, once).

Before the switch:
1. Make sure the owner controls the GoDaddy login, with 2-step sign-in and the domain lock on, and auto-renew
   on (the domain expires on 2027-06-15). Whoever holds that login can point the domain anywhere.
2. **Route 53 → Hosted zones → Create hosted zone** → **Domain name** `<domain>` → **Public hosted zone** →
   **Create**. Note the four name servers of its `NS` record (`ns-….awsdns-….com`, `.net`, `.org`, `.co.uk`).
   Never delete this zone while GoDaddy points at it.

   **2b. Copy what GoDaddy serves today, then settle mail, before item 3.** From the moment GoDaddy points at
   Route 53, only this zone answers for the domain: a record that isn't in it is gone (mail stops; a site
   verification fails).
   - In GoDaddy's DNS page for the domain, list every record: export the zone file if the page offers it,
     else a screenshot of the whole list.
   - Recreate in this zone every record that isn't one of the five web names: `MX`, `TXT` (SPF `v=spf1 …`,
     DMARC on `_dmarc`, site verifications), DKIM and other `CNAME`s, `SRV`. Leave out GoDaddy's own `NS` and
     `SOA`, and the bare domain, `api`, `staging`, `admin` and `admin-staging`: they get the Elastic IP in
     item 7. A `www` or any other web name that points somewhere today: ask the owner whether it is still
     used before leaving it out (GoDaddy's parking page isn't).
   - In the same change, item 8's mail records (a provider's set, or the no-mail set). Then mail keeps
     working through the switch, and the domain is never without SPF and DMARC while shops and drivers are
     being told to install apps from it.
   - Check before item 3: `nslookup -type=MX <domain> <one of the four Route 53 name servers>` (and `-type=TXT`)
     gives the same answers as GoDaddy's list, plus item 8's.
3. The owner, in GoDaddy: the domain → **DNS** → **Nameservers** → **Change** → **I'll use my own
   nameservers** → the four names → **Save**.
4. Check: `nslookup -type=NS <domain> a.gtld-servers.net` shows the four new names within about an hour (the
   `.com` registry). If it still shows the old ones an hour after the owner's "done", the change didn't save.
   Public resolvers (1.1.1.1, 8.8.8.8) can keep the old answer for up to 2 days, so do this at least a day
   before Caddy starts.
5. CAA: none is needed. If one is ever added, it must allow `letsencrypt.org`.
6. No `AAAA` (IPv6) records: the server has no IPv6, and Let's Encrypt prefers IPv6 when one exists.

Then, as soon as the Elastic IP exists (Step 14):
7. In the hosted zone, **Create record**, five **A** records pointing at the Elastic IP, TTL 300: `api`,
   `staging`, `admin`, `admin-staging`, and the bare domain (leave **Record name** empty), which serves the
   public site and the Android download page.
8. Email (put in with item 2b, before the name servers change). The company page gives the office help number
   as its contact, not an email address: each live deploy fills it in from the live settings Office phone and
   Office WhatsApp (DEPLOY_RUNBOOK, "The public site and the APKs"), and the repository never holds the number.
   So the domain needs mail only if the owner wants an address. One of:
   - **A mail provider**, for an address such as `hello@<domain>` (the owner chooses it; forwarding to a mailbox
     the owner reads is enough). Publish only that provider's records: its `MX`, its SPF `TXT` and its DKIM
     records, and `TXT` on `_dmarc` `"v=DMARC1; p=none"` until its DKIM passes, then `p=quarantine`. Check: a
     mail from an outside mailbox to that address arrives.
   - **No mail at all.** Tell other servers to refuse mail that claims to come from the domain: `MX` `0 .`,
     `TXT` `"v=spf1 -all"`, and `TXT` on `_dmarc` `"v=DMARC1; p=reject"`. Mail to any address at the domain
     then bounces at once.
   Never both: a null `MX` (`0 .`) next to a provider's `MX` breaks the provider's mail.
9. Check each name from two public resolvers, for example `nslookup api.<domain> 1.1.1.1` and
   `nslookup api.<domain> 8.8.8.8`. All five must return the Elastic IP before Caddy starts.
   - If Let's Encrypt can't reach the server, Caddy retries with longer and longer waits.
   - Let's Encrypt allows 5 certificates for the same set of names per 7 days, with no override, and 5
     failed checks per name per hour.
   - Never delete Caddy's `caddy_data` volume. It holds the certificates: a wiped volume asks for every
     certificate again.

A week after launch:
10. Raise the TTLs to 3600.
11. Turn off the old hosting (the old server, and the Cloudflare Pages or R2 items in `docs/deployment.md`)
    once nothing uses them.

Docs: https://letsencrypt.org/docs/caa/ , https://letsencrypt.org/docs/rate-limits/ ,
https://caddyserver.com/docs/automatic-https

### Step 22. GitHub

This needs the code on GitHub, which needs the owner's OK to push.

**a. No deploy key.** The repository is public, so the server clones and fetches it over HTTPS with no key
and no GitHub login: `git clone https://github.com/<owner>/<repo>.git /srv/smartfleet/src` (the runbook).
`deploy.sh` and `ssm-run.sh` then fetch each commit by its SHA from `origin`. Nothing secret may ever go into
the repository: env files, keys, `deploy.env` and pilot data files stay on the server and in the vaults. If
the repository is ever made private, add a read-only deploy key then (GitHub → **Settings → Deploy keys**).

**b. Deploys from GitHub with no SSH and no AWS keys stored in GitHub (OIDC).** Do this after the server
exists, because the policy names its instance ID. Until then, deploy by hand from Session Manager.
1. **IAM → Identity providers → Add provider** → **OpenID Connect** → **Provider URL**
   `https://token.actions.githubusercontent.com` → **Audience** `sts.amazonaws.com` → **Add provider**.
2. **IAM → Roles → Create role** → **Web identity** → **Identity provider**
   `token.actions.githubusercontent.com` → **Audience** `sts.amazonaws.com` → **GitHub organization**: the
   repository's owner → **GitHub repository**: the repository → leave **GitHub branch** empty → **Next**.
3. Skip the permissions page (**Next**). **Role name** `smartfleet-github-deploy` → **Create role**.
4. Open the role → **Add permissions → Create inline policy → JSON** → paste
   `infrastructure/aws/iam/github-deploy-policy.json`. It allows `ssm:SendCommand` on this server and on the
   `AWS-RunShellScript` document, and reading the result (`ssm:GetCommandInvocation`,
   `ssm:ListCommandInvocations`). Replace `<ACCOUNT_ID>` and `<INSTANCE_ID>` → name `deploy-by-run-command` →
   **Create policy**.
5. **Trust relationships → Edit trust policy** → paste `infrastructure/aws/iam/github-deploy-trust-policy.json`.
   - Replace `<ACCOUNT_ID>`, `<GITHUB_OWNER>`, `<GITHUB_REPO>` (exactly as in the repository's address) and
     `<GITHUB_OWNER_ID>`, `<GITHUB_REPO_ID>` (the numeric IDs; `infrastructure/aws/iam/README.md` shows how).
   - Its `token.actions.githubusercontent.com:sub` condition names this repository and the two GitHub
     environments the workflows use, for example `repo:<owner>/<repo>:environment:production`.
   - Keep the `aud` condition `sts.amazonaws.com`. **Update policy**.
6. On the role's page → **Summary** → **Edit** → **Maximum session duration** **2 hours** (not "Sign-in
   duration") → **Save changes**. The workflows ask for 2 hours, so they can still read the result of a long
   first build. With the default 1 hour they stop at "Sign in to AWS".
   https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_update-role-settings.html
7. GitHub → **Settings → Environments**: create `staging` and `production` (a workflow run also creates them).
   - **Deployment branches and tags**: allow the branch you deploy from (normally `main`, once the new code is
     merged there). In a private repository this needs GitHub Pro, Team or Enterprise.
   - **Required reviewers** on `production` (the owner or the tech lead) work in a private repository only on
     GitHub Enterprise. Without them, anyone with write access can deploy to live: keep that list short.
8. GitHub → **Settings → Secrets and variables → Actions → Variables** → **New repository variable**, one per
   row. The names must match the `vars.` lines in `.github/workflows/deploy-staging.yml` and
   `promote-prod.yml`. If they differ from this table, the workflow files win.

   | Variable | Value |
   |---|---|
   | `AWS_REGION` | `ap-southeast-1` |
   | `AWS_DEPLOY_ROLE_ARN` | `arn:aws:iam::<account>:role/smartfleet-github-deploy` |
   | `EC2_INSTANCE_ID` | the server's ID, `i-...` |
   | `STAGING_API_URL` | `https://staging.<domain>` |
   | `STAGING_WEBSITE_ORIGIN` | `https://admin-staging.<domain>` |
   | `PROD_API_URL` | `https://api.<domain>` |

9. Delete the old SSH secrets if they exist: `EC2_SSH_KEY`, `EC2_HOST`, `EC2_USER`. Port 22 is closed.

Docs: https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys ,
https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_create_oidc.html ,
https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-idp_oidc.html ,
https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws ,
https://docs.github.com/en/actions/reference/security/oidc (the `sub` formats) ,
https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments (which plans
get which environment rules)

---

## Part 7. Go live (pointers)

The deploy steps live in the repo docs. This guide only points to them and lists what they need from it.

1. **The server files and the env files**: `infrastructure/aws/README.md` and `docs/pilot/DEPLOY_RUNBOOK.md`
   ("fresh start on a new account").
   - Make every secret on the server with `openssl rand -hex 32` (hex only: no `$`, `#`, quotes or spaces).
   - Copy each secret into the password manager the moment you make it.
   - Give the owner a sealed paper copy of the live `ENCRYPTION_KEY` and `BLIND_INDEX_KEY`. If they are lost or
     changed, the stored CNICs can't be read.
   - **The staging template:** its secret placeholders end in `_STAGING` (`REPLACE_ENCRYPTION_KEY_STAGING`). A
     script that fills the files must replace **whole lines**, one per key (`s|^ENCRYPTION_KEY=.*|ENCRYPTION_KEY=<value>|`).
     Replacing only `REPLACE_ENCRYPTION_KEY` leaves `<value>_STAGING`: no `REPLACE_` is left to warn you, but
     the boot guards refuse a key that isn't exactly 64 hex characters. The README lists the checks.
2. **Values from this guide, and where they go:**

   | From this guide | Goes into |
   |---|---|
   | Database endpoint and master password | `DATABASE_URL` in `.env.prod` (database `smartfleet_prod`) and `.env.staging` (`smartfleet_staging`), with `sslmode=require` |
   | Full bucket names | `S3_BUCKET` in each env file |
   | The S3 key pair of each environment | `S3_ACCESS_KEY`, `S3_SECRET_KEY` |
   | The Region | `S3_REGION=ap-southeast-1` |
   | `smartfleet-db` | `RDS_INSTANCE_ID` in `/srv/smartfleet/deploy.env` (with `AWS_REGION=ap-southeast-1`). Without it, a live deploy is refused. |
   | `<domain>` and the alert mailbox | `DOMAIN` and `ACME_EMAIL` in `/srv/smartfleet/deploy.env`. Without them, every deploy is refused. |
   | The ops bucket | nothing: the off-site dump works out `smartfleet-ops-<account id>-ap-southeast-1-an`. Only a bucket with another name needs `OPS_BUCKET` in `/srv/smartfleet/deploy.env` |
   | `production` | `APP_ENV=production` in `.env.prod`, exactly that one line: a live deploy refuses anything else |
   | The hostnames | `PUBLIC_LINK_BASE_URL` (`https://api.<domain>`; staging `https://staging.<domain>`) and `CORS_ORIGINS` (`https://admin.<domain>`; staging `https://admin-staging.<domain>`) |

3. **The first deploy**: one deploy of the latest commit, staging first, then live. It applies every
   migration to the empty databases (runbook).
4. **The first office login**: inside the deployed image, run
   `node dist/modules/users/cli/create-office-user.js --name "<name>" --phone <phone>`. It prints the password
   once: put it in the password manager, then give it to the person (runbook).
5. **The office website**: each deploy builds it on the server for its environment and publishes it. Start
   Caddy only after Step 21's DNS check (runbook).
6. **The phones**: the 1.0.0 Android apps call `https://api.<domain>/api/v1` (`apps/mobile/eas.json`; if the
   domain isn't the example one, change it before the build). They take no over-the-air updates. Before Caddy
   starts, set the lowest app versions to 1.0.0, so the old pilot apps are refused. The new apps are Smart Fleet
   Shop (`com.smartfleetpk.shop`) and Smart Fleet Driver (`com.smartfleetpk.driver`): new Android ids, so they
   install next to the old "LPG Management" apps, never over them. Each phone deletes the old app and installs
   the new one from `https://<domain>/app/` (the runbook, "The public site and the APKs").
7. **The public site**: `https://<domain>/` is a one-page company page (what Smart Fleet does, and the office
   help number to call or WhatsApp), which also serves as the company website an AWS Activate credit application
   asks for; `https://<domain>/app/` is the download page. Both come from `infrastructure/aws/site/` with each
   live deploy, which fills in the help number from the live settings Office phone and Office WhatsApp (never
   from the repository). **Before the AWS Activate application** (or any other use of the page), Office phone is
   set on live and the page shows it (after setting it, `deploy.sh prod <the live SHA> site`).
8. Then Step 20 (uptime check and the web check), the off-site dump (`infrastructure/aws/README.md`), and
   `GO_LIVE_CHECKLIST.md`, including the restore drill.

---

## Part 8. Running it (monthly)

About 30 minutes a month. Do it in a quiet hour, for example Sunday 23:00 in Pakistan. Not between 03:00
and 03:45, when the night jobs run.

| When | Task | How |
|---|---|---|
| Monthly | OS updates | Root shell: `dnf check-release-update`, then `dnf upgrade --releasever=latest -y`, then `dnf needs-restarting -r` (install `dnf-utils` once if the command is missing) and `reboot` if it says so. The containers start again by themselves; then check `https://api.<domain>/api/v1/health`. Amazon Linux 2023 doesn't install security updates by itself, and a plain `dnf update` stays on the old release. |
| Monthly | Disk space | `df -h /` should stay below 70 %. Run `docker builder prune -f`. `deploy.sh` keeps the last 3 app images. |
| Monthly | Old database snapshots | **RDS → Snapshots → Manual**: `deploy.sh` keeps its newest 5 `smartfleet-predeploy-*` snapshots and deletes older ones after each live deploy. Check that there are no more than about 5 (a live deploy log with "could not delete" or "could not list" means the tidy-up failed: delete the extra ones by hand). Snapshots made by hand are never deleted by the script: delete them yourself when no longer needed, as manual snapshots are kept (and billed) forever. |
| Monthly | Server snapshots | **EC2 → Snapshots**: about 7 recent daily snapshots, the newest from last night. |
| Monthly | Money | **Billing and Cost Management → Credits**: balance and expiry dates. **Bills**: cost by service. Any budget email? |
| Monthly | Alarms and watches | Every alarm **OK** (`sf-web-check` included), the uptime check **Healthy**. |
| Weekly | Off-site dump | Download the newest `backups/smartfleet_prod-<time>.dump.enc` and its `.sha256` from the ops bucket to `D:\smart-fleet\backups\`; `sha256sum -c` it. Monthly, copy one to the owner's USB stick. |
| Monthly | Logins | **IAM → Users**: every person has MFA; no unused access keys (see **Last used**). Root unused. |
| Every 1-3 months | Caddy and Redis images | Root shell: `sf-compose pull caddy redis`, then `sf-compose up -d caddy redis`. The API images are built on the server and never pulled. |
| Every 3 months | Restore drill | `GO_LIVE_CHECKLIST.md`, "Restore drill". |
| Yearly | Rotate the S3 keys | Make a second key for each S3 user, put it in the env file, deploy the same commit, then deactivate and delete the old key. |
| Week 5 only | Forecast alert | Step 6, item 9. |

Docs: https://docs.aws.amazon.com/linux/al2023/ug/deterministic-upgrades.html

---

## Part 9. When the credits are nearly used (about month 4)

What: commit for one year to the two biggest lines. Option A then costs about $35 a month instead of $44.

When: the **Credits** page shows little left (about month 4 for Option A), and the server size is settled
(the memory alarm has been quiet for a month). Not earlier:
- credits never pay upfront fees;
- AWS doesn't say whether credits pay the fees of no-upfront commitments;
- so buying early could mean paying cash while the credits would have paid.

1. **The server**: **Billing and Cost Management → Savings Plans → Purchase Savings Plans** →
   **EC2 Instance Savings Plans** → **Region** Asia Pacific (Singapore) → **Instance family** `t4g` → **Term**
   1 year → **Hourly commitment** `0.0134` (USD: the Savings Plan rate for one t4g.small) → **Payment option**
   **No upfront** → **Add to cart** → **Submit order**. The server then costs about $9.78 a month instead of
   $15.48.
2. **The database**: **RDS → Reserved instances → Purchase reserved DB instance** → **Product description**
   postgresql → **DB instance class** `db.t4g.micro` → Single-AZ (Multi-AZ: No) → **Term** 1 year →
   **Offering type** **No Upfront** → 1 instance → **Submit**. About $14.67 a month instead of $18.25.

- Both bind you for 12 months, even if the server is switched off.
- If you moved to the x86 fallback (`t3a.small`), a t4g plan doesn't cover it. Buy for the family you run.

Docs: https://docs.aws.amazon.com/savingsplans/latest/userguide/purchase-sp-direct.html ,
https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_WorkingWithReservedDBInstances.WorkingWith.html ,
https://aws.amazon.com/awscredits/

---

## Part 10. If the owner chooses differently

| Choice | What changes |
|---|---|
| Option B: the database on the server | Not built yet: the repo has no `postgres` service, backup timer or `pg_dump` mode today. The plan for it: skip Step 12, the `sf-db` group, Step 16's `psql` and the two RDS alarms; a `postgres` service in `docker-compose.aws.yml`; `s3:PutObject` on `<ops-bucket>/backups/*` for the server role; a `pg_dump` before each live deploy instead of the RDS snapshot. On Graviton the PostGIS image is built on the server (untested); the `t3a.small` fallback uses the official image. Budget $30. |
| No staging | Skip the staging bucket and S3 user, `smartfleet_staging`, the `staging` and `admin-staging` DNS names and `/smartfleet/staging`. |
| Mumbai instead of Singapore | Use `ap-south-1` and `ap-south-1a` everywhere (the settings table). The console adds the new bucket suffix by itself. Then change `AWS_REGION` in `deploy.env` (it also sets the log region), `S3_REGION` and the bucket names in the env files, `ap-southeast-1` in the ARNs of `infrastructure/aws/iam/*.json`, and the GitHub variable `AWS_REGION`. |
| x86 instead of Graviton (if the arm64 build fails) | Launch a new server: the **64-bit (x86)** AMI, `t3a.small` (check that the zone offers it), the same settings. Move the Elastic IP to it. Redo Step 15, Step 22a and the runbook's server setup. The server holds no data, so nothing is lost. |

---

## Part 11. Troubleshooting

| Problem | What to do |
|---|---|
| The card is declined at sign-up | The bank must allow international online payments on that card. Use a business card, not a virtual one. Don't retry many times: wait a day, then open an AWS Support case. |
| Session Manager can't connect | Wait 10 minutes after launch. Check the server has `smartfleet-server-role` and a public address. If it still fails, reboot the server from the console. |
| `bootstrap.sh` failed | Session Manager → `/var/log/cloud-init-output.log` → fix → `bash /var/lib/cloud/instance/scripts/part-001`. |
| The server can't reach the database | `sf-db` must allow 5432 from `sf-web`. Same VPC. The password has letters and digits only. `sslmode=require` is set. |
| The budget email stays Pending | Open the verification link while signed in to this account, within 12 hours. Or **Resend verification**. |
| An alarm shows Insufficient data | The memory and disk metrics need the CloudWatch agent running; check the namespace in `bootstrap.sh`. |
| Caddy can't get a certificate | DNS doesn't point at the Elastic IP yet; port 80 is closed; Cloudflare is proxying; a CAA record blocks Let's Encrypt; or a rate limit (wait an hour). Never delete `caddy_data`. |
| The arm64 image build fails or runs out of memory | Check that swap is on. If it still fails, use the x86 fallback (Part 10). |
| A GitHub deploy stops at "Sign in to AWS" | "Not authorized to perform sts:AssumeRoleWithWebIdentity": the trust policy's owner, repository or IDs don't match (capital letters count), or the job's environment isn't `staging`/`production`. "DurationSeconds exceeds the MaxSessionDuration": Step 22b, item 6. |
| A GitHub deploy says "Could not read the status" | The workflow's AWS sign-in can't read the Run Command result (the AWS error is printed above it). The deploy may still be running: read the newest log in `/srv/smartfleet/logs` on the server. |

---

## Sources

All read on 2026-12-09. The choices come from the deployment plan and its fact-check of the same date (kept
outside the repo).

- Sign-up and plans: https://docs.aws.amazon.com/accounts/latest/reference/getting-started.html ,
  https://docs.aws.amazon.com/accounts/latest/reference/sign-up-for-aws.html ,
  https://docs.aws.amazon.com/accounts/latest/reference/sign-in-new.html ,
  https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html ,
  https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans-activities.html ,
  https://aws.amazon.com/free/free-tier-faqs/
- Root, users and billing access: https://docs.aws.amazon.com/IAM/latest/UserGuide/enable-virt-mfa-for-root.html ,
  https://docs.aws.amazon.com/IAM/latest/UserGuide/root-user-best-practices.html ,
  https://docs.aws.amazon.com/IAM/latest/UserGuide/getting-started-emergency-iam-user.html ,
  https://docs.aws.amazon.com/IAM/latest/UserGuide/getting-started-workloads.html ,
  https://docs.aws.amazon.com/IAM/latest/UserGuide/access-key-self-managed.html ,
  https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-service.html ,
  https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/billing-getting-started.html ,
  https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-update-contact-alternate.html
- Budgets: https://docs.aws.amazon.com/cost-management/latest/userguide/create-cost-budget.html ,
  https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-create-filters.html ,
  https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-email-recipients.html ,
  https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-best-practices.html
- EC2 and EBS: https://docs.aws.amazon.com/ec2/latest/instancetypes/ec2-instance-quotas.html ,
  https://docs.aws.amazon.com/ebs/latest/userguide/encryption-by-default.html ,
  https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-launch-parameters.html ,
  https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-IMDS-new-instances.html ,
  https://docs.aws.amazon.com/linux/al2023/ug/imdsv2.html ,
  https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/working-with-eips.html ,
  https://docs.aws.amazon.com/ebs/latest/userguide/snapshot-ami-policy.html ,
  https://docs.aws.amazon.com/linux/al2023/ug/deterministic-upgrades.html
- S3: https://docs.aws.amazon.com/AmazonS3/latest/userguide/create-bucket-overview.html ,
  https://docs.aws.amazon.com/AmazonS3/latest/userguide/gpbucketnamespaces.html ,
  https://docs.aws.amazon.com/AmazonS3/latest/userguide/bucketnamingrules.html ,
  https://docs.aws.amazon.com/AmazonS3/latest/userguide/how-to-set-lifecycle-configuration-intro.html
- RDS: https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_CreateDBInstance.html ,
  https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_CreateDBInstance.Settings.html ,
  https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_PIT.html ,
  https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_RestoreFromSnapshot.html
- Session Manager: https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-sessions-start.html
- CloudWatch and SNS: https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/Working-with-log-groups-and-streams.html ,
  https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/ConsoleAlarms.html ,
  https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/metrics-collected-by-CloudWatch-agent.html ,
  https://docs.aws.amazon.com/sns/latest/dg/sns-create-subscribe-endpoint-to-topic.html
- Route 53 health checks: https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/health-checks-creating-values.html ,
  https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/dns-failover-determining-health-of-endpoints.html ,
  https://aws.amazon.com/route53/pricing/
- Certificates: https://letsencrypt.org/2025/06/26/expiration-notification-service-has-ended/ ,
  https://letsencrypt.org/docs/caa/ , https://letsencrypt.org/docs/rate-limits/
- GitHub: https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys ,
  https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_create_oidc.html ,
  https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-idp_oidc.html ,
  https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_update-role-settings.html ,
  https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws ,
  https://docs.github.com/en/actions/reference/security/oidc ,
  https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments
- Commitments: https://docs.aws.amazon.com/savingsplans/latest/userguide/purchase-sp-direct.html ,
  https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_WorkingWithReservedDBInstances.WorkingWith.html

Not verified to the exact label: the Budgets console's control for excluding the Credit charge type. AWS
documents that budgets can exclude credits and dimension values; Step 6 gives both forms of the screen.
