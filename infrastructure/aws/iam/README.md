# IAM policies, ready to paste

The click-by-click steps are in `../NEW_ACCOUNT_SETUP.md` (Steps 9, 10 and 22). This page says what each
file is for and what to fill in.

## Fill in the placeholders first

| Placeholder | What | Example |
|---|---|---|
| `<ACCOUNT_ID>` | The 12-digit AWS account ID (top right of the console) | `123456789012` |
| `<DB_INSTANCE_ID>` | The RDS instance's "DB identifier" (also `RDS_INSTANCE_ID` in `deploy.env`) | `smartfleet-db` |
| `<INSTANCE_ID>` | The server's instance ID | `i-0abc123def4567890` |
| `<GITHUB_OWNER>` / `<GITHUB_REPO>` | The repository on GitHub, exactly as in its address (capital letters count) | `owner-name` / `repo-name` |
| `<GITHUB_OWNER_ID>` / `<GITHUB_REPO_ID>` | The numeric IDs of the owner and the repository: `gh api repos/<owner>/<repo> --jq '.owner.id, .id'` | `1234567` / `987654321` |

- The region `ap-southeast-1` is written into the ARNs. For another region, replace it everywhere.
- The bucket names follow S3's account regional namespace: `<prefix>-<account id>-<region>-an`. Only
  this account can ever own those names.
- One way to fill everything in at once, in CloudShell or any shell (then paste each file):

  ```bash
  sed -e 's/<ACCOUNT_ID>/123456789012/g' -e 's/<DB_INSTANCE_ID>/smartfleet-db/g' \
      -e 's/<INSTANCE_ID>/i-0abc123def4567890/g' \
      -e 's/<GITHUB_OWNER_ID>/1234567/g' -e 's/<GITHUB_REPO_ID>/987654321/g' \
      -e 's/<GITHUB_OWNER>/owner-name/g' -e 's/<GITHUB_REPO>/repo-name/g' server-role-policy.json
  ```

## The files

| File | Goes on | What it allows |
|---|---|---|
| `s3-app-prod-policy.json` | IAM user `smartfleet-s3-prod`, inline policy | The live API's files: put, get and delete under `uploads/` in the live bucket, and list the bucket (the API's boot-time bucket check, HeadBucket, needs it). Nothing else. |
| `s3-app-staging-policy.json` | IAM user `smartfleet-s3-staging`, inline policy | The same, on the staging bucket. |
| `server-role-policy.json` | Role `smartfleet-server-role`, inline policy | The API logs (the two log groups), and the pre-deploy RDS snapshot: create, tag and delete only on the database instance and on snapshots named `smartfleet-predeploy-*`; read the snapshot list (read-only) to wait for one and to find old ones. |
| `server-offsite-dump-policy.json` | Role `smartfleet-server-role`, a second inline policy `smartfleet-offsite-dump` | `offsite-dump.sh`: add files under `backups/` in the ops bucket. Nothing else: no list, read or delete. (It reads the backup passphrase through AmazonSSMManagedInstanceCore, below.) |
| `github-deploy-trust-policy.json` | Role `smartfleet-github-deploy`, trust policy | Who may use the role: only jobs of this repository in the GitHub environments `staging` and `production`, through GitHub's OIDC provider. |
| `github-deploy-policy.json` | Role `smartfleet-github-deploy`, inline policy | Run Command with `AWS-RunShellScript` on this one server, and reading the result. |

## The server role (`smartfleet-server-role`)

Make it as an **AWS service → EC2** role: the console adds the EC2 trust policy and the instance profile.
Attach these AWS managed policies, then add `server-role-policy.json` as an inline policy:

| Managed policy | ARN | Why |
|---|---|---|
| AmazonSSMManagedInstanceCore | `arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore` | Session Manager (the browser shell) and Run Command (the GitHub deploys). It also lets the server read **every** Parameter Store parameter (below) |
| CloudWatchAgentServerPolicy | `arn:aws:iam::aws:policy/CloudWatchAgentServerPolicy` | The CloudWatch agent: memory, swap and disk metrics, and the setup and deploy logs (`/smartfleet/system`) |

- AmazonSSMManagedInstanceCore grants `ssm:GetParameter` and `ssm:GetParameters` on every parameter
  (`"Resource": "*"`), so root on the server, or anything else that can use the role, can read every
  `/smartfleet/*` parameter: the backup passphrase (`/smartfleet/backup/PASSPHRASE`), the database master
  password (`/smartfleet/db/MASTER_PASSWORD`) and any environment secret kept there. For the off-site dump
  this means: the passphrase keeps the copies outside the server (the ops bucket, the lead's `D:` copy and
  the owner's USB stick) unreadable to anyone without it, and the server can't change the `D:` and USB
  copies (their integrity). It does **not** keep them secret from someone who breaks into the server: they
  can read the passphrase, and old copies can't be given a new one. A later option, neither set up nor
  tested: envelope encryption, where each dump is encrypted with a fresh random key and only that key,
  encrypted with a public RSA key, is stored next to it; the private key stays offline in the vault, and
  `/smartfleet/backup/PASSPHRASE` is removed from Parameter Store.
- The managed CloudWatch agent policy already lets the server write to any log group. The inline `ApiLogs`
  statement names the two API log groups anyway, so the API logs keep working if that policy is removed.
- Who uses the role: Docker's `awslogs` driver (the API logs), the CloudWatch agent, the SSM agent and
  `deploy.sh` (snapshots and log retention). All of them run on the server itself.
- The containers can't use it: the server requires IMDSv2 with a hop limit of 1, so a request from a
  container never reaches the metadata service. The API reaches S3 with its own key pair instead.
- S3: only `s3:PutObject` under `backups/` in the ops bucket (`server-offsite-dump-policy.json`), for the weekly
  encrypted database copy. The server can't list, read or delete what it wrote there. It **can** overwrite a
  dump under the same name (the names are in its journal): the bucket then keeps the old version, but only for
  30 days (its lifecycle rule). So a break-in on the server could spoil the copies in the bucket; the copies it
  can't reach are the lead's weekly download to `D:` and the owner's USB stick. Blocking overwrites (S3 Object
  Lock on the ops bucket, or a bucket policy that allows only conditional writes) is possible later; it is
  neither set up nor tested. The office website is built on the server, not fetched from S3. An interrupted upload leaves parts the server can't abort (`s3:AbortMultipartUpload` isn't granted):
  the bucket's lifecycle rule drops them after 7 days.
- `rds:DescribeDBSnapshots` has `"Resource": "*"`. It is read-only, and `deploy.sh` calls it two ways: by
  snapshot name (the wait) and by database (the tidy-up). AWS doesn't document which ARN each form is
  checked against, so a narrower resource could stop a live deploy at the wait. Creating, tagging and
  deleting stay limited to `smartfleet-predeploy-*`.

## The GitHub deploy role (`smartfleet-github-deploy`)

1. Once per account: **IAM → Identity providers → Add provider → OpenID Connect**, provider URL
   `https://token.actions.githubusercontent.com`, audience `sts.amazonaws.com`.
2. Make the role, paste `github-deploy-trust-policy.json` as its trust policy and `github-deploy-policy.json`
   as an inline policy.
3. Set the role's **Maximum session duration** to **2 hours** (the role's page → **Edit**). The workflows ask
   for 2 hours (`role-duration-seconds: 7200`): a first build can keep a deploy running past the default
   1 hour, and the workflow must still be able to read the result. With 1 hour here, the workflows stop at
   "Sign in to AWS" before anything runs on the server.
4. Put its ARN in the GitHub repository variable `AWS_DEPLOY_ROLE_ARN` (with `AWS_REGION` and
   `EC2_INSTANCE_ID`; see `../README.md`).

About the trust policy:
- The deploy jobs name a GitHub environment (`staging` or `production`). The token's `sub` claim then names
  the environment, not the branch.
- Repositories created after 15 July 2026, or renamed or moved since, get a `sub` claim with IDs:
  `repo:<owner>@<owner-id>/<repo>@<repo-id>:environment:staging`. The last two patterns accept that form,
  with the real IDs filled in. Fill them in even for an older repository: a rename switches it to this form.
  No wildcards here: GitHub creates an environment with any name a workflow asks for, so a `*` could let a
  workflow in another repository of the same owner match.
- Keep the `aud` condition `sts.amazonaws.com`.

Know the risk: `AWS-RunShellScript` runs any command as root on the server. So whoever can run these
workflows, that is anyone with write access to the repository, controls the server. Keep that list of
people short, and keep the trust policy to this repository and these two environments.
- **Required reviewers** on `production` would add a second person to every live deploy, but GitHub offers
  them for a private repository only on GitHub Enterprise. On Free, Pro and Team they work only in public
  repositories.
- **Deployment branches and tags** (which branches may deploy to an environment) work in a private
  repository on GitHub Pro, Team and Enterprise. Allow the branch you deploy from.
- On GitHub Free, environments can be configured only in public repositories. GitHub doesn't say whether a
  private repository's job still gets `environment:` in its `sub` claim there. If "Sign in to AWS" fails
  with "Not authorized to perform sts:AssumeRoleWithWebIdentity", check the plan and the names first.
- Sources: https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments ,
  https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments ,
  https://docs.github.com/en/actions/reference/security/oidc

A later hardening: a custom SSM document that can only run `deploy.sh` with a commit SHA, and a policy that
allows only that document.

## Sources

Read on 2026-12-09.
- Run Command and Session Manager permissions:
  https://docs.aws.amazon.com/systems-manager/latest/userguide/setup-instance-permissions.html
- Action and resource types: https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonrds.html ,
  https://docs.aws.amazon.com/service-authorization/latest/reference/list_awssystemsmanager.html ,
  https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazoncloudwatchlogs.html
- HeadBucket needs `s3:ListBucket`: https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadBucket.html
- Bucket names in the account regional namespace:
  https://docs.aws.amazon.com/AmazonS3/latest/userguide/bucketnamingrules.html
- Docker's awslogs driver (`logs:CreateLogStream`, `logs:PutLogEvents`, and `logs:CreateLogGroup` with
  `awslogs-create-group`): https://docs.docker.com/engine/logging/drivers/awslogs/
- GitHub OIDC with AWS, and the `sub` claim formats:
  https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws ,
  https://docs.github.com/en/actions/reference/security/oidc
- Creating a role for an OIDC provider: https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-idp_oidc.html
- IMDSv2 and the hop limit on Amazon Linux 2023: https://docs.aws.amazon.com/linux/al2023/ug/imdsv2.html
